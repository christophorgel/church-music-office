<?php
/**
 * api/GoogleAuth.php — Zentraler Credential-Manager für MEHRERE Google-Profile.
 *
 * Die church-App spricht mit zwei getrennten Google-Welten:
 *
 *   Profil 'drive'        → bestehendes privates Konto (Drive-Storage).
 *                           Delegiert 1:1 an DriveClient (OAuth-Refresh-Token,
 *                           .secrets/gdrive-token.json) — Verhalten UNVERÄNDERT.
 *
 *   Profil 'parish_mail'  → St. Ignatius Parish Google Workspace (Gmail-Versand,
 *                           Scope gmail.send). Drei Modi, auto-erkannt:
 *
 *     OLQA (seit 07.10.2026): NUR der Google-Login. Settings → Email Sending legt fest, wessen Login
 *           sendet (mail-settings.json google_login_user = BenutzerID); dessen Zugang aus „Sign in with
 *           Google" (UserGoogleTokens, api/user-gmail.php) wird bei jeder Anmeldung erneuert. Eine eigene
 *           Gmail-Verbindung („Connect Gmail", gmail-oauth-token.json) und die .env-Modi gibt es nicht mehr —
 *           die alte Verbindung lief im Testmodus nach 7 Tagen ab. (a)/(b) unten gelten nur noch in church-app.
 *
 *     (a) Service-Account mit Domain-Wide Delegation (bevorzugt):
 *           GMAIL_SA_KEY_FILE   = Pfad zur Service-Account-JSON-Key-Datei
 *           GMAIL_IMPERSONATE   = Workspace-User, als der gesendet wird
 *         → RS256-JWT (openssl_sign) gegen https://oauth2.googleapis.com/token
 *
 *     (b) OAuth-Refresh-Token (Alternative ohne Admin-Konsole):
 *           GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN
 *
 *   Access-Tokens werden in .secrets/gmail-token-cache.json gecacht
 *   (pro Modus+User, 60 s Sicherheitsabstand vor Ablauf).
 *
 * Nutzung:
 *   $auth = GoogleAuth::for('parish_mail');
 *   if (!$auth->isConfigured()) { ... }   // "Parish mail credentials not configured"
 *   $token = $auth->getAccessToken();
 *
 * KEINE Secrets im Code — alles aus /.secrets/.env via env-loader.php.
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/mail-credentials.php';

class GoogleAuth {
    const TOKEN_URI   = 'https://oauth2.googleapis.com/token';
    const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

    /** Token-Cache liegt im Secrets-Verzeichnis (portabel, außerhalb Web-Root). */
    private static function cacheFile(): string {
        return church_secret_path('gmail-token-cache.json');
    }

    /** @var array<string,GoogleAuth> */
    private static array $instances = [];

    private string $profile;
    private string $mode = 'unconfigured'; // login | drive_oauth | unconfigured

    private function __construct(string $profile) {
        $this->profile = $profile;
        $this->detectMode();
    }

    /** Profil-Factory (Singleton pro Profil & Request). */
    public static function for(string $profile): GoogleAuth {
        if (!isset(self::$instances[$profile])) {
            if (!in_array($profile, ['drive', 'parish_mail'], true)) {
                throw new Exception("GoogleAuth: unknown profile '$profile'");
            }
            self::$instances[$profile] = new self($profile);
        }
        return self::$instances[$profile];
    }

    private function detectMode(): void {
        if ($this->profile === 'drive') {
            $this->mode = 'drive_oauth';
            return;
        }
        // parish_mail: nur der Google-Login der eingestellten Person
        if ($this->loginRow() !== null) $this->mode = 'login';
    }

    private ?array $loginRowCache = null;
    /** Zugang (UserGoogleTokens) der Person, deren Google-Login das Standardkonto ist — oder null. */
    public function loginRow(): ?array {
        if ($this->loginRowCache !== null) return $this->loginRowCache ?: null;
        $uid = (int)(mail_settings()['google_login_user'] ?? 0);
        $row = null;
        if ($uid > 0) {
            try {
                require_once __DIR__ . '/db.php';
                require_once __DIR__ . '/user-gmail.php';
                $r = gsignin_configured() ? user_gmail_row(getDB(), $uid) : null;
                if ($r && str_contains((string)$r['Scope'], 'gmail.send')) $row = $r;
            } catch (\Throwable $e) {
                error_log('[GoogleAuth] login row: ' . $e->getMessage());
            }
        }
        $this->loginRowCache = $row ?? [];
        return $row;
    }

    public function getProfile(): string { return $this->profile; }
    public function getMode(): string { return $this->mode; }

    public function isConfigured(): bool {
        if ($this->mode === 'drive_oauth') {
            return $this->driveClient()->isConfigured();
        }
        return $this->mode !== 'unconfigured';
    }

    /**
     * Workspace-User, als der gesendet wird (From-Default).
     * SA-Modus: GMAIL_IMPERSONATE. Refresh-Token-Modus: GMAIL_FROM (Konto-Inhaber).
     */
    public function getImpersonatedUser(): string {
        if ($this->mode === 'login') return (string)($this->loginRow()['GoogleEmail'] ?? '');
        return $_ENV['GMAIL_IMPERSONATE'] ?? ($_ENV['GMAIL_FROM'] ?? '');
    }

    /** Absender-Adresse: verbundenes Konto, sonst GMAIL_FROM bzw. der impersonierte User. */
    public function getSenderAddress(): string {
        if ($this->mode === 'login') return $this->getImpersonatedUser();
        return $_ENV['GMAIL_FROM'] ?? $this->getImpersonatedUser();
    }

    /** Gültiges Access-Token für das Profil (auto-refresh + Cache). */
    public function getAccessToken(): string {
        if ($this->profile === 'drive') {
            // Bestehender Drive-Flow — unverändert delegiert.
            return $this->driveClient()->getAccessToken();
        }

        if ($this->mode === 'login') {
            return (new UserGmailAuth(getDB(), $this->loginRow()))->getAccessToken();
        }
        if ($this->mode === 'unconfigured') {
            throw new Exception('Parish mail credentials not configured (set GMAIL_SA_KEY_FILE + GMAIL_IMPERSONATE or GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET + GMAIL_REFRESH_TOKEN in .secrets/.env)');
        }

        $cacheKey = $this->cacheKey();
        $cached = $this->readCache()[$cacheKey] ?? null;
        if ($cached && !empty($cached['access_token']) && ($cached['expires_at'] ?? 0) > time()) {
            return $cached['access_token'];
        }

        $resp = ($this->mode === 'service_account')
            ? $this->fetchTokenServiceAccount()
            : $this->fetchTokenRefresh();

        if (empty($resp['access_token'])) {
            $err = $resp['error_description'] ?? $resp['error'] ?? 'unknown error';
            throw new Exception('Gmail token exchange failed: ' . $err);
        }

        $this->writeCacheEntry($cacheKey, [
            'access_token' => $resp['access_token'],
            'expires_at'   => time() + (int)($resp['expires_in'] ?? 3600) - 60,
            'mode'         => $this->mode,
        ]);
        return $resp['access_token'];
    }

    // ─────────────── Service-Account (JWT, Domain-Wide Delegation) ───────────────

    private function fetchTokenServiceAccount(): array {
        $sa = $this->loadServiceAccountKey();
        $assertion = self::buildJwtAssertion($sa, self::GMAIL_SCOPE, $_ENV['GMAIL_IMPERSONATE'] ?? '', time());
        return self::postToken([
            'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            'assertion'  => $assertion,
        ]);
    }

    private function loadServiceAccountKey(): array {
        $path = $_ENV['GMAIL_SA_KEY_FILE'] ?? '';
        if ($path === '' || !is_file($path)) {
            throw new Exception('Parish mail credentials not configured (GMAIL_SA_KEY_FILE missing or not readable)');
        }
        $sa = json_decode((string)file_get_contents($path), true);
        if (empty($sa['client_email']) || empty($sa['private_key'])) {
            throw new Exception('Service account key file invalid (client_email/private_key missing)');
        }
        return $sa;
    }

    /**
     * Baut die JWT-Claims (separat für Testbarkeit).
     * @param array  $sa    Service-Account-Key (client_email, token_uri)
     * @param string $scope OAuth-Scope(s), space-separated
     * @param string $sub   zu impersonierender Workspace-User
     * @param int    $now   Unix-Timestamp (injizierbar für Tests)
     */
    public static function buildJwtClaims(array $sa, string $scope, string $sub, int $now): array {
        $claims = [
            'iss'   => $sa['client_email'] ?? '',
            'scope' => $scope,
            'aud'   => $sa['token_uri'] ?? self::TOKEN_URI,
            'iat'   => $now,
            'exp'   => $now + 3600,
        ];
        if ($sub !== '') $claims['sub'] = $sub;
        return $claims;
    }

    /**
     * Signierte JWT-Assertion (RS256 via openssl_sign).
     * Pure Funktion: keine Netzwerk-Calls → unit-testbar.
     */
    public static function buildJwtAssertion(array $sa, string $scope, string $sub, int $now): string {
        $header = ['alg' => 'RS256', 'typ' => 'JWT'];
        $claims = self::buildJwtClaims($sa, $scope, $sub, $now);

        $signingInput = self::base64UrlEncode(json_encode($header))
            . '.' . self::base64UrlEncode(json_encode($claims));

        $pkey = openssl_pkey_get_private($sa['private_key'] ?? '');
        if ($pkey === false) {
            throw new Exception('Service account private key could not be parsed');
        }
        $signature = '';
        if (!openssl_sign($signingInput, $signature, $pkey, OPENSSL_ALGO_SHA256)) {
            throw new Exception('JWT signing failed (openssl_sign)');
        }
        return $signingInput . '.' . self::base64UrlEncode($signature);
    }

    // ─────────────── OAuth Refresh-Token-Modus ───────────────

    private function fetchTokenRefresh(): array {
        return self::postToken([
            'client_id'     => $_ENV['GMAIL_CLIENT_ID'] ?? '',
            'client_secret' => $_ENV['GMAIL_CLIENT_SECRET'] ?? '',
            'refresh_token' => $_ENV['GMAIL_REFRESH_TOKEN'] ?? '',
            'grant_type'    => 'refresh_token',
        ]);
    }

    // ─────────────── Helpers ───────────────

    public static function base64UrlEncode(string $data): string {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    private static function postToken(array $fields): array {
        $ch = curl_init(self::TOKEN_URI);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => http_build_query($fields),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $err  = curl_error($ch);
        curl_close($ch);
        if ($err) throw new Exception('Gmail token request cURL: ' . $err);
        return json_decode((string)$resp, true) ?: [];
    }

    private function cacheKey(): string {
        return $this->mode . '|' . ($this->getImpersonatedUser() ?: 'default');
    }

    private function readCache(): array {
        if (!is_file(self::cacheFile())) return [];
        return json_decode((string)file_get_contents(self::cacheFile()), true) ?: [];
    }

    private function writeCacheEntry(string $key, array $entry): void {
        $cache = $this->readCache();
        $cache[$key] = $entry;
        @file_put_contents(self::cacheFile(), json_encode($cache), LOCK_EX);
        @chmod(self::cacheFile(), 0600);
    }

    private function driveClient(): DriveClient {
        require_once __DIR__ . '/DriveClient.php';
        static $client = null;
        if ($client === null) $client = new DriveClient();
        return $client;
    }
}
