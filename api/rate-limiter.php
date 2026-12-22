<?php
/**
 * api/rate-limiter.php
 * File-based rate limiter for login attempts and other guessable public endpoints.
 *
 * Zwei Zähler je Aufruf (seit 18.10.2026, Sicherheitsaudit H-5):
 *   - IP + Name:  5 Fehlversuche in 5 Minuten → 30 s Pause, 10 → 15 Minuten Sperre
 *   - nur Name:  20 Fehlversuche in 15 Minuten → 15 Minuten Sperre (wirkt auch, wenn der
 *                Angreifer die IP wechselt; bewusst höher, damit niemand ein Konto mit ein paar
 *                Falscheingaben für andere sperren kann)
 *
 * Die IP ist IMMER REMOTE_ADDR. X-Forwarded-For wird nicht gelesen: Plesk/nginx hängen den
 * Header nur an, der erste Eintrag kommt vom Client und wäre frei wählbar — damit war der
 * Schutz umgehbar. Kein sleep(): ein wartender PHP-Worker ist ein DoS-Hebel, der Aufrufer
 * bekommt stattdessen 429 mit retry_after.
 *
 * Speichert in /tmp/rate_limits/ (sys_get_temp_dir()).
 */

class RateLimiter {
    private string $storageDir;
    private int $maxAttempts = 5;          // IP+Name: ab hier Pause
    private int $pauseSeconds = 30;        // IP+Name: Pause nach maxAttempts
    private int $lockoutAttempts = 10;     // IP+Name: ab hier Sperre
    private int $lockoutDuration = 900;    // 15 Minuten
    private int $windowDuration = 300;     // 5 Minuten Fenster (IP+Name)
    private int $accountAttempts = 20;     // nur Name: ab hier Sperre
    private int $accountWindow = 900;      // 15 Minuten Fenster (nur Name)

    public function __construct() {
        $this->storageDir = sys_get_temp_dir() . '/rate_limits';
        if (!is_dir($this->storageDir)) {
            @mkdir($this->storageDir, 0700, true);
        }
    }

    /**
     * Prüft, ob dieser Versuch erlaubt ist.
     * @param string $identifier  Wert aus getIdentifier() ("<ipKey>|<accountKey>") oder ein einzelner Schlüssel
     * @return array ['allowed' => bool, 'remaining' => int, 'retry_after' => int, 'message' => string]
     */
    public function check(string $identifier): array {
        [$ipKey, $accountKey] = $this->splitIdentifier($identifier);

        // 1) Konto-Zähler (IP-unabhängig)
        if ($accountKey !== null) {
            $acc = $this->cleanup($this->load($this->getFile($accountKey)), $this->accountWindow);
            if (isset($acc['locked_until']) && $acc['locked_until'] > time()) {
                return $this->denied($acc['locked_until'] - time(), 'Too many attempts for this account. Please try again later.');
            }
            if (count($acc['attempts']) >= $this->accountAttempts) {
                $acc['locked_until'] = time() + $this->lockoutDuration;
                $this->save($this->getFile($accountKey), $acc);
                return $this->denied($this->lockoutDuration, 'Too many attempts for this account. Please try again in 15 minutes.');
            }
        }

        // 2) IP+Name-Zähler
        $file = $this->getFile($ipKey);
        $data = $this->cleanup($this->load($file), $this->windowDuration);
        $attempts = count($data['attempts']);

        if (isset($data['locked_until']) && $data['locked_until'] > time()) {
            return $this->denied($data['locked_until'] - time(), 'Too many login attempts. Please try again later.');
        }
        if ($attempts >= $this->lockoutAttempts) {
            $data['locked_until'] = time() + $this->lockoutDuration;
            $this->save($file, $data);
            return $this->denied($this->lockoutDuration, 'Account temporarily locked. Please try again in 15 minutes.');
        }
        if ($attempts >= $this->maxAttempts) {
            // Pause statt sleep(): erst pauseSeconds nach dem letzten Fehlversuch geht es weiter
            $last = max($data['attempts']);
            $wait = $last + $this->pauseSeconds - time();
            if ($wait > 0) {
                return $this->denied($wait, 'Too many attempts. Please wait ' . $wait . ' seconds.');
            }
        }

        return [
            'allowed' => true,
            'remaining' => $this->lockoutAttempts - $attempts,
            'retry_after' => 0,
        ];
    }

    /** Fehlversuch registrieren (beide Zähler). */
    public function recordFailure(string $identifier): void {
        foreach ($this->splitIdentifier($identifier) as $key) {
            if ($key === null) continue;
            $file = $this->getFile($key);
            $data = $this->load($file);
            $data['attempts'][] = time();
            $this->save($file, $data);
        }
    }

    /**
     * Erfolg: nur den IP+Name-Zähler zurücksetzen. Der Konto-Zähler bleibt stehen, damit ein
     * Angreifer mit wechselnden IPs nicht durch einen Treffer alles löscht; er läuft von selbst aus.
     */
    public function recordSuccess(string $identifier): void {
        [$ipKey] = $this->splitIdentifier($identifier);
        $file = $this->getFile($ipKey);
        if (file_exists($file)) {
            @unlink($file);
        }
    }

    /**
     * Schlüssel aus Client-IP + Name und aus dem Namen allein.
     * Nur REMOTE_ADDR — siehe Kopfkommentar.
     */
    public function getIdentifier(string $username): string {
        $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
        $name = strtolower(trim($username));
        return hash('sha256', $ip . ':' . $name) . '|' . hash('sha256', 'account:' . $name);
    }

    /** "<ipKey>|<accountKey>" → [ipKey, accountKey|null]; ein einzelner Schlüssel bleibt IP-Zähler. */
    private function splitIdentifier(string $identifier): array {
        $parts = explode('|', $identifier, 2);
        return [$parts[0], $parts[1] ?? null];
    }

    private function denied(int $retryAfter, string $message): array {
        return ['allowed' => false, 'remaining' => 0, 'retry_after' => max(1, $retryAfter), 'message' => $message];
    }

    private function getFile(string $key): string {
        return $this->storageDir . '/' . substr(preg_replace('/[^a-f0-9]/', '', $key), 0, 64) . '.json';
    }

    private function load(string $file): array {
        if (!file_exists($file)) {
            return ['attempts' => [], 'locked_until' => null];
        }
        $data = json_decode((string)file_get_contents($file), true);
        return is_array($data) ? $data + ['attempts' => [], 'locked_until' => null] : ['attempts' => [], 'locked_until' => null];
    }

    private function save(string $file, array $data): void {
        @file_put_contents($file, json_encode($data), LOCK_EX);
    }

    private function cleanup(array $data, int $window): array {
        $cutoff = time() - $window;
        $data['attempts'] = array_values(array_filter((array)($data['attempts'] ?? []), fn($t) => $t > $cutoff));

        // Lockout aufheben wenn abgelaufen
        if (isset($data['locked_until']) && $data['locked_until'] <= time()) {
            $data['locked_until'] = null;
            $data['attempts'] = [];
        }

        return $data;
    }

    /**
     * Cleanup alte Rate-Limit-Dateien (für Cron)
     */
    public function cleanupOldFiles(): int {
        $deleted = 0;
        $cutoff = time() - 3600; // 1 Stunde

        foreach (glob($this->storageDir . '/*.json') ?: [] as $file) {
            if (filemtime($file) < $cutoff) {
                @unlink($file);
                $deleted++;
            }
        }

        return $deleted;
    }
}
