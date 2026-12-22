<?php
/**
 * api/user-gmail.php — „Sign in with Google“ + Versand vom EIGENEN Google-Konto (04.10.2026).
 *
 * Eigener OAuth-Client (GSIGNIN_CLIENT_ID/SECRET in der Instanz-.env), getrennt vom Gemeinde-Konto
 * für automatische Mails (gmail-oauth.php / GoogleAuth 'parish_mail'). Umleitungs-URI je Instanz:
 * https://<host>/api/google-signin.php
 *
 * Sende-Zugang je Benutzer in UserGoogleTokens (Migration 156); der Refresh-Token liegt mit
 * AES-256-GCM verschlüsselt, Schlüssel aus dem Auth-Secret der Instanz.
 *
 * Regel (Nutzerwunsch 04.10.2026): Mails, die jemand SELBST schreibt (Mail-Fenster, 📞-Anfragen,
 * Audition-Kontakt), gehen nur vom eigenen Google-Konto raus — ohne verbundenes Konto kein Versand.
 * Automatische Mails (Erinnerungen, Passwort-Links, Benachrichtigungen) bleiben beim Gemeinde-Konto.
 * Ausnahme (Migration 157): Benutzer.SendViaStandardAccount — ohne eigenes Konto geht die Mail über das
 * Standardkonto der Instanz, als „Name via …“ mit Antworten an die eigene Adresse (user_mail_sender()).
 */
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/auth-secret.php';

const USER_GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
/** Fehlertext/-code, wenn jemand ohne verbundenes Google-Konto selbst eine Mail senden will (Oberfläche erkennt ihn). */
const USER_GMAIL_NOT_CONNECTED = 'GOOGLE_NOT_CONNECTED: Connect your Google account to send emails (Dashboard → Edit Profile, or sign in with Google).';

/** OAuth-Client fuer Anmeldung + eigenen Versand. redirect = diese Instanz. */
function gsignin_client(): array {
    $host = preg_replace('/[^a-z0-9.\-:]/i', '', (string)($_SERVER['HTTP_HOST'] ?? ''));
    return [
        'id'       => trim((string)($_ENV['GSIGNIN_CLIENT_ID'] ?? '')),
        'secret'   => trim((string)($_ENV['GSIGNIN_CLIENT_SECRET'] ?? '')),
        'redirect' => 'https://' . $host . '/api/google-signin.php',
    ];
}

function gsignin_configured(): bool {
    $c = gsignin_client();
    return $c['id'] !== '' && $c['secret'] !== '';
}

function gsignin_post_token(array $fields): array {
    $c = gsignin_client();
    $ch = curl_init('https://oauth2.googleapis.com/token');
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => http_build_query($fields + ['client_id' => $c['id'], 'client_secret' => $c['secret']]),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 30,
    ]);
    $resp = curl_exec($ch);
    $err  = curl_error($ch);
    curl_close($ch);
    if ($err) throw new Exception('Google token request: ' . $err);
    return json_decode((string)$resp, true) ?: [];
}

// ─────────────── Verschlüsselung des Refresh-Tokens ───────────────

function user_gmail_key(): string {
    return hash('sha256', churchAuthSecret() . '|user-gmail-token', true);
}

function user_gmail_encrypt(string $plain): string {
    $iv = random_bytes(12);
    $tag = '';
    $ct = openssl_encrypt($plain, 'aes-256-gcm', user_gmail_key(), OPENSSL_RAW_DATA, $iv, $tag);
    return base64_encode($iv . $tag . $ct);
}

function user_gmail_decrypt(string $enc): string {
    $raw = base64_decode($enc, true);
    if ($raw === false || strlen($raw) < 29) return '';
    $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', user_gmail_key(), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
    return $plain === false ? '' : $plain;
}

// ─────────────── Speicher (UserGoogleTokens) ───────────────

function user_gmail_save(PDO $pdo, int $uid, string $email, string $refreshToken, string $scope): void {
    $pdo->prepare("REPLACE INTO UserGoogleTokens (BenutzerID, GoogleEmail, RefreshTokenEnc, Scope, AccessToken, AccessExpires, ConnectedAt, LastError)
                   VALUES (?, ?, ?, ?, NULL, NULL, NOW(), NULL)")
        ->execute([$uid, strtolower($email), user_gmail_encrypt($refreshToken), $scope]);
}

function user_gmail_row(PDO $pdo, int $uid): ?array {
    $st = $pdo->prepare("SELECT * FROM UserGoogleTokens WHERE BenutzerID = ?");
    $st->execute([$uid]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

function user_gmail_delete(PDO $pdo, int $uid): void {
    $row = user_gmail_row($pdo, $uid);
    if ($row) {
        // Zugang bei Google zurückziehen (Fehler egal — lokal wird trotzdem getrennt)
        $rt = user_gmail_decrypt((string)$row['RefreshTokenEnc']);
        if ($rt !== '') {
            $ch = curl_init('https://oauth2.googleapis.com/revoke');
            curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query(['token' => $rt]), CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
            curl_exec($ch);
            curl_close($ch);
        }
    }
    $pdo->prepare("DELETE FROM UserGoogleTokens WHERE BenutzerID = ?")->execute([$uid]);
}

/** Darf die Person ohne eigenes Google-Konto über das Standardkonto senden? (Benutzerverwaltung, Migration 157) */
function user_may_send_via_standard(PDO $pdo, int $uid): bool {
    try {
        $st = $pdo->prepare("SELECT SendViaStandardAccount FROM Benutzer WHERE id = ?");
        $st->execute([$uid]);
        return (bool)$st->fetchColumn();
    } catch (\Throwable $e) { return false; }   // Spalte fehlt (Migration 157 noch nicht gelaufen)
}

/**
 * Status fürs Profil/die Oberfläche: connected = Sende-Zugang vorhanden und nicht als kaputt markiert;
 * standard = darf ohne eigenes Konto über das Standardkonto senden; canSend = eins von beiden.
 */
function user_gmail_status(PDO $pdo, int $uid): array {
    $row = user_gmail_row($pdo, $uid);
    $standard = user_may_send_via_standard($pdo, $uid);
    $connected = $row && empty($row['LastError']);
    return [
        'connected' => $connected,
        'email'     => $row['GoogleEmail'] ?? null,
        'error'     => ($row['LastError'] ?? '') ?: null,
        'standard'  => $standard,
        'canSend'   => $connected || $standard,
    ];
}

/** Zugang je Benutzer — gleiche Schnittstelle wie GoogleAuth für GmailClient. */
class UserGmailAuth {
    public function __construct(private PDO $pdo, private array $row) {}

    public function isConfigured(): bool { return gsignin_configured() && !empty($this->row['RefreshTokenEnc']); }
    public function getSenderAddress(): string { return (string)$this->row['GoogleEmail']; }

    public function getAccessToken(): string {
        if (!empty($this->row['AccessToken']) && (int)$this->row['AccessExpires'] > time() + 60) {
            return (string)$this->row['AccessToken'];
        }
        $rt = user_gmail_decrypt((string)$this->row['RefreshTokenEnc']);
        $resp = $rt !== '' ? gsignin_post_token(['grant_type' => 'refresh_token', 'refresh_token' => $rt]) : ['error' => 'missing token'];
        if (empty($resp['access_token'])) {
            // invalid_grant = widerrufen oder (Testmodus) nach 7 Tagen abgelaufen → neu verbinden
            $msg = 'Google access expired — sign in with Google again (' . ($resp['error_description'] ?? $resp['error'] ?? 'unknown') . ')';
            $this->pdo->prepare("UPDATE UserGoogleTokens SET LastError = ? WHERE BenutzerID = ?")
                ->execute([mb_substr($msg, 0, 500), (int)$this->row['BenutzerID']]);
            throw new Exception($msg);
        }
        $exp = time() + (int)($resp['expires_in'] ?? 3600);
        $this->pdo->prepare("UPDATE UserGoogleTokens SET AccessToken = ?, AccessExpires = ?, LastError = NULL WHERE BenutzerID = ?")
            ->execute([$resp['access_token'], $exp, (int)$this->row['BenutzerID']]);
        $this->row['AccessToken'] = $resp['access_token'];
        $this->row['AccessExpires'] = $exp;
        return (string)$resp['access_token'];
    }
}

/**
 * Versand-Client für die Mails, die dieser Benutzer selbst schreibt — oder null, wenn kein Google-Konto
 * verbunden ist. Gleiche Hüllen wie churchMailClient(): Testmodus und Familien-Kopie gelten auch hier.
 */
function churchMailClientForUser(PDO $pdo, int $uid): ?object {
    $row = user_gmail_row($pdo, $uid);
    if (!$row || !gsignin_configured()) return null;
    require_once __DIR__ . '/mail-helper.php';
    require_once __DIR__ . '/GmailClient.php';
    $client = new GmailClient(new UserGmailAuth($pdo, $row));
    $client = (function_exists('church_is_test') && church_is_test()) ? new TestMailGuard($client) : $client;
    return new FamilyCopyMail($client);
}

/**
 * Wie eine selbst geschriebene Mail rausgeht — oder null, wenn die Person nicht senden darf.
 * Eigenes Google-Konto hat Vorrang; ist es abgelaufen oder fehlt und die Person darf über das
 * Standardkonto senden, geht die Mail dort raus: Absendername „Vorname Nachname via <Absendername>“,
 * Antworten an die eigene Adresse. Ausnahme: eigenes Konto = Standardkonto der Gemeinde →
 * Antwortadresse aus den Settings (user_own_account_reply_to).
 * @return array{mode:string, client:object, opts:array}  opts: from bzw. fromName + replyTo
 */
function user_mail_sender(PDO $pdo, int $uid): ?array {
    $row = user_gmail_row($pdo, $uid);
    $standard = user_may_send_via_standard($pdo, $uid);
    if ($row && (empty($row['LastError']) || !$standard)) {
        $client = churchMailClientForUser($pdo, $uid);
        if ($client) return ['mode' => 'own', 'client' => $client, 'opts' => ['from' => user_gmail_from($pdo, $uid), 'replyTo' => user_own_account_reply_to($uid)]];
    }
    if (!$standard) return null;
    require_once __DIR__ . '/mail-helper.php';
    $st = $pdo->prepare("SELECT Vorname, Nachname, Email FROM Benutzer WHERE id = ?");
    $st->execute([$uid]);
    $u = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    $name = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? ''));
    $via = mail_from_name() ?: church_identity()['short'];   // ohne Absendername in den Settings: Kurzname der Gemeinde
    $email = trim((string)($u['Email'] ?? ''));
    return ['mode' => 'standard', 'client' => churchMailClient(), 'opts' => [
        'fromName' => $name === '' ? $via : ($via !== '' ? "$name via $via" : $name),
        'replyTo'  => filter_var($email, FILTER_VALIDATE_EMAIL) ? $email : mail_reply_to(),
    ]];
}

/**
 * Antwortadresse für Mails vom eigenen Google-Konto. Normalerweise keine (Antworten gehen an das
 * Konto selbst). Ist das eigene Konto aber zugleich das Standardkonto der Gemeinde
 * (google_login_user), gehen die Mails faktisch vom Gemeindekonto raus — dann gilt die
 * Antwortadresse aus Settings → Mail bzw. MAIL_REPLY_TO (Hauptpostfach), sofern sie
 * „für alle Mails“ gilt. Seit 08.10.2026, Wunsch des Nutzers: alle Mails, die er als Admin
 * verschickt, sollen Antworten ins Hauptpostfach lenken.
 */
function user_own_account_reply_to(int $uid): ?string {
    require_once __DIR__ . '/mail-credentials.php';
    $loginUid = (int)(mail_settings()['google_login_user'] ?? 0);
    if ($loginUid <= 0 || $loginUid !== $uid) return null;
    if (!mail_reply_to_all()) return null;
    $rt = mail_reply_to();
    return $rt !== '' ? $rt : null;
}

/** Absender „Vorname Nachname <eigene@adresse>“ für Mails vom eigenen Konto. */
function user_gmail_from(PDO $pdo, int $uid): string {
    $row = user_gmail_row($pdo, $uid);
    $st = $pdo->prepare("SELECT Vorname, Nachname FROM Benutzer WHERE id = ?");
    $st->execute([$uid]);
    $u = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    $name = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? ''));
    require_once __DIR__ . '/GmailClient.php';
    return GmailClient::withName((string)($row['GoogleEmail'] ?? ''), $name);
}
