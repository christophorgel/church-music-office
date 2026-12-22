<?php
/**
 * api/mail-helper.php — Zentraler server-seitiger Mailversand (sendChurchMail) über den
 * Mail-Provider der Instanz: Gmail API, Microsoft 365 (Graph) oder ein SMTP-Server.
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/mail-credentials.php';

/**
 * Mail-Provider der Instanz: zuerst die Wahl aus Settings → Email Sending (mail-settings.json),
 * sonst .env MAIL_PROVIDER=microsoft → Microsoft 365, sonst Gmail (Standard, St. Ignatius).
 * Kein stiller Rueckfall: ist ein Provider gewaehlt, aber nicht eingerichtet, schlaegt der Versand
 * fehl — sonst ginge die Mail ueber das Gmail einer anderen Gemeinde raus (OLQA hat die
 * Google-Zugaenge von St. Ignatius mitkopiert).
 */
function churchMailProvider(): string {
    $chosen = mail_chosen_provider();
    if ($chosen !== '') return $chosen;
    return strtolower(trim((string)($_ENV['MAIL_PROVIDER'] ?? ''))) === 'microsoft' ? 'microsoft' : 'google';
}

/** Versand-Client — GmailClient, MsGraphMailClient oder SmtpMailClient (gleiche Schnittstelle). */
function churchMailClient(?string $provider = null): object {
    $client = churchMailClientReal($provider);
    $client = (function_exists('church_is_test') && church_is_test()) ? new TestMailGuard($client) : $client;
    // Außen: Familien-Kopien zuerst ergänzen, damit auch der Testmodus sie im Hinweis aufführt
    return new FamilyCopyMail($client);
}

/**
 * Familien-/Kopie-Adresse (Benutzer.FamilyEmail, seit 30.09.2026 — z. B. Eltern des Choir Scholars):
 * Jede Mail an diese Person geht auch an die Familien-Adresse, im selben Feld (To/Cc/Bcc).
 * Ausnahme: $opts['noFamilyCopy'] (Passwort-/Einladungs-Links gehören nur der Person selbst).
 */
class FamilyCopyMail {
    public function __construct(private object $inner) {}
    public function __call($name, $args) { return $this->inner->$name(...$args); }
    public function sendMessage(array $opts): array {
        $skip = !empty($opts['noFamilyCopy']);
        unset($opts['noFamilyCopy']);
        if (!$skip) {
            try { $opts = mailAddFamilyCopies($opts); }
            catch (\Throwable $e) { error_log('[mail] family copies: ' . $e->getMessage()); }
        }
        return $this->inner->sendMessage($opts);
    }
}

/** Reine Adresse aus „Name <a@b>" oder „a@b" (klein geschrieben). */
function mailBareAddress(string $a): string {
    if (preg_match('/<([^>]+)>/', $a, $m)) $a = $m[1];
    return strtolower(trim($a));
}

function mailAddFamilyCopies(array $opts): array {
    $fields = ['to', 'cc', 'bcc'];
    $all = [];
    foreach ($fields as $f) {
        if (empty($opts[$f])) continue;
        $opts[$f] = array_values(array_filter(is_array($opts[$f]) ? $opts[$f] : preg_split('/\s*,\s*/', (string)$opts[$f])));
        foreach ($opts[$f] as $a) $all[mailBareAddress((string)$a)] = $f;
    }
    if (!$all) return $opts;
    require_once __DIR__ . '/db.php';
    $in = implode(',', array_fill(0, count($all), '?'));
    $st = getDB()->prepare("SELECT LOWER(TRIM(Email)) e, TRIM(FamilyEmail) f FROM Benutzer WHERE LOWER(TRIM(Email)) IN ($in) AND COALESCE(FamilyEmail, '') <> ''");
    $st->execute(array_keys($all));
    foreach ($st->fetchAll(\PDO::FETCH_ASSOC) as $r) {
        foreach (preg_split('/[,;\s]+/', $r['f']) as $fam) {
            if (!filter_var($fam, FILTER_VALIDATE_EMAIL) || isset($all[strtolower($fam)])) continue;
            $field = $all[$r['e']] ?? 'to';
            $opts[$field][] = $fam;
            $all[strtolower($fam)] = $field;
        }
    }
    return $opts;
}

/**
 * Testumgebung: jede Mail geht NUR an TEST_MAIL_TO, Betreff mit „[TEST]", oben ein Hinweis auf die
 * eigentlichen Empfänger. Gilt für alle Wege, weil alle über churchMailClient() versenden.
 */
class TestMailGuard {
    public function __construct(private object $inner) {}
    public function __call($name, $args) { return $this->inner->$name(...$args); }
    public function sendMessage(array $opts): array {
        $to = trim((string)($_ENV['TEST_MAIL_TO'] ?? getenv('TEST_MAIL_TO') ?: ''));
        if ($to === '') return ['ok' => true, 'id' => null, 'http' => 200, 'error' => null, 'test' => 'suppressed'];
        $list = fn($v) => implode(', ', array_filter(is_array($v) ? $v : [$v]));
        $orig = trim('To: ' . $list($opts['to'] ?? '') . (!empty($opts['cc']) ? ' · Cc: ' . $list($opts['cc']) : '') . (!empty($opts['bcc']) ? ' · Bcc: ' . $list($opts['bcc']) : ''));
        $note = 'TEST SYSTEM — this email would have gone to: ' . $orig;
        $opts['to'] = [$to];
        unset($opts['cc'], $opts['bcc']);
        $opts['subject'] = '[TEST] ' . ($opts['subject'] ?? '');
        if (!empty($opts['html'])) $opts['html'] = '<p style="padding:8px 10px;background:#fee2e2;color:#991b1b;border-radius:6px">' . htmlspecialchars($note, ENT_QUOTES, 'UTF-8') . '</p>' . $opts['html'];
        if (!empty($opts['text'])) $opts['text'] = $note . "\n\n" . $opts['text'];
        return $this->inner->sendMessage($opts);
    }
}

function churchMailClientReal(?string $provider = null): object {
    switch ($provider ?? churchMailProvider()) {
        case 'microsoft':
            require_once __DIR__ . '/MsGraphMailClient.php';
            return new MsGraphMailClient();
        case 'smtp':
            require_once __DIR__ . '/SmtpMailClient.php';
            return new SmtpMailClient();
        default:
            require_once __DIR__ . '/GmailClient.php';
            return new GmailClient(GoogleAuth::for('parish_mail'));
    }
}

/**
 * Versand ueber den Client der Instanz (Gmail, Microsoft 365 oder SMTP, siehe churchMailClient()).
 * $extra: weitere sendMessage-Optionen (z. B. 'budget' fuer die Testmail aus den Settings).
 * @return array ['ok'=>bool, 'http'=>int, 'error'=>?string]
 */
function sendChurchMailViaProvider(array $emails, string $subject, string $html, string $text = '', array $extra = []): array {
    // $extra['asUser'] = BenutzerID: Mail, die diese Person selbst geschrieben hat → von ihrem eigenen
    // Google-Konto oder, falls erlaubt, über das Standardkonto (user_mail_sender()); sonst kein Versand.
    $asUser = (int)($extra['asUser'] ?? 0);
    unset($extra['asUser']);
    try {
        $replyTo = mail_reply_to();
        if ($asUser > 0) {
            require_once __DIR__ . '/db.php';
            require_once __DIR__ . '/user-gmail.php';
            $sender = user_mail_sender(getDB(), $asUser);
            if (!$sender) return ['ok' => false, 'http' => 403, 'error' => USER_GMAIL_NOT_CONNECTED];
            $client = $sender['client'];
            $replyTo = $sender['opts']['replyTo'];   // eigenes Konto: null, Antworten gehen an die eigene Adresse
            $extra = array_diff_key($sender['opts'], ['replyTo' => 1]) + $extra;
        } else {
            $client = churchMailClient();
        }
        if (!$client->isConfigured()) {
            return ['ok' => false, 'http' => 0, 'error' => churchMailProvider() . ' mail credentials not configured'];
        }
        $r = $client->sendMessage($extra + [
            'to'      => $emails,
            'subject' => $subject,
            'html'    => $html,
            'text'    => $text,
            'replyTo' => $replyTo,
        ]);
        return ['ok' => $r['ok'], 'http' => $r['http'], 'error' => $r['error']];
    } catch (\Throwable $e) {
        return ['ok' => false, 'http' => 0, 'error' => $e->getMessage()];
    }
}

/** Gültige Adressen einer Liste, getrimmt, jede nur einmal (Groß-/Kleinschreibung egal). */
function mailValidAddresses(array $list): array {
    $out = [];
    foreach ($list as $e) {
        $e = trim((string)$e);
        if (filter_var($e, FILTER_VALIDATE_EMAIL)) $out[strtolower($e)] ??= $e;
    }
    return array_values($out);
}

/**
 * Verschickt eine Mail an eine oder mehrere Adressen (Gmail, Microsoft 365 oder SMTP je nach Instanz).
 * @param string[] $emails  Empfänger-Adressen
 * @return array ['ok'=>bool, 'http'=>int, 'error'=>?string]
 */
function sendChurchMail(array $emails, string $subject, string $html, string $text = '', array $extra = []): array {
    $emails = mailValidAddresses($emails);
    if (!$emails) return ['ok' => false, 'http' => 0, 'error' => 'no valid recipients'];
    // Jede Adresse nur in einem Feld (To vor Cc vor Bcc), sonst kommt die Mail doppelt an.
    $seen = array_map('strtolower', $emails);
    foreach (['cc', 'bcc'] as $k) {
        if (!isset($extra[$k])) continue;
        $extra[$k] = array_values(array_filter(mailValidAddresses((array)$extra[$k]), fn($e) => !in_array(strtolower($e), $seen, true)));
        $seen = array_merge($seen, array_map('strtolower', $extra[$k]));
    }
    return sendChurchMailViaProvider($emails, $subject, $html, $text, $extra);
}
