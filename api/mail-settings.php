<?php
/**
 * api/mail-settings.php — Mailversand der Instanz verwalten (Settings → Email Sending). Nur Admins.
 * Passwörter und Tokens gehen nie an den Browser zurück.
 *
 * GET                                        → Status (siehe $status)
 * POST { action: 'use', provider }           → Versand auf google|microsoft|smtp umstellen (muss eingerichtet sein)
 * POST { action: 'save_smtp', host, port, security, username, password?, from_email }
 *                                            → Verbindung, Anmeldung + Absender prüfen, speichern, auf SMTP umstellen
 *                                              (password leer = gespeichertes behalten)
 * POST { action: 'remove_smtp' }             → SMTP-Zugang löschen (nicht, solange SMTP benutzt wird)
 * POST { action: 'use_my_google_login' }     → Standardkonto = Google-Login des angemeldeten Admins, Versand auf Gmail
 * POST { action: 'disconnect_gmail' }        → Google-Login nicht mehr als Standardkonto nutzen
 * POST { action: 'from_name', from_name }    → Absendername (Gmail verbunden + SMTP)
 * POST { action: 'reply_to', reply_to?, reply_to_all? }
 *                                            → Antwortadresse aller Mails ('' = keine) und ob sie auch
 *                                              für selbst verschickte Mails gilt (sonst: an den Absender)
 * POST { action: 'test' }                    → Testmail an den angemeldeten Admin → { ok, error?, to }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin only', 'code' => 'ADMIN_ONLY']));
}
require_once __DIR__ . '/mail-helper.php';
require_once __DIR__ . '/GoogleAuth.php';
require_once __DIR__ . '/MsGraphMailClient.php';
require_once __DIR__ . '/SmtpMailClient.php';
require_once __DIR__ . '/user-gmail.php';
require_once __DIR__ . '/db.php';

$fail = static function (int $http, string $error, string $code = ''): never {
    http_response_code($http);
    die(json_encode(['error' => $error] + ($code !== '' ? ['code' => $code] : [])));
};

$u = $_SESSION['user'];
$who = trim(($u['vorname'] ?? '') . ' ' . ($u['nachname'] ?? '')) ?: (string)($u['email'] ?? ('user ' . ($u['id'] ?? '?')));
$myEmail = (string)($u['email'] ?? '');
$myId = (int)($u['id'] ?? 0);

$status = static function () use ($myEmail, $myId): array {
    $settings = mail_settings();
    $google = GoogleAuth::for('parish_mail');
    // Standardkonto = Google-Login einer Person (GoogleAuth); dazu der eigene Login des Admins zum Übernehmen
    $pdo = getDB();
    $loginUid = (int)($settings['google_login_user'] ?? 0);
    $loginRow = $loginUid ? user_gmail_row($pdo, $loginUid) : null;
    $loginName = '';
    if ($loginUid) {
        $st = $pdo->prepare("SELECT TRIM(CONCAT(IFNULL(Vorname,''), ' ', IFNULL(Nachname,''))) FROM Benutzer WHERE id = ?");
        $st->execute([$loginUid]);
        $loginName = (string)$st->fetchColumn();
    }
    $mine = $myId ? user_gmail_row($pdo, $myId) : null;
    $mineOk = $mine && str_contains((string)$mine['Scope'], 'gmail.send');
    $ms = new MsGraphMailClient();
    $msTok = MsGraphMailClient::delegatedToken();
    $smtp = mail_smtp_config();
    return [
        'provider'        => churchMailProvider(),
        'provider_source' => mail_chosen_provider() !== '' ? 'settings' : 'server',
        'from_name'       => mail_from_name(),
        'reply_to'        => mail_reply_to(),
        'reply_to_source' => mail_reply_to_source(),
        'reply_to_all'    => mail_reply_to_all(),
        'me'              => $myEmail,
        'google' => [
            'ready'         => $google->isConfigured(),
            'mode'          => $google->getMode(),   // login | unconfigured
            'sender'        => $google->isConfigured() ? $google->getSenderAddress() : '',
            'login_user'    => $loginUid ?: null,
            'login_name'    => $loginName,
            'login_error'   => ($loginRow['LastError'] ?? '') ?: ($loginUid && !$loginRow ? 'not signed in with Google' : null),
            'my_login'      => $mineOk ? (string)$mine['GoogleEmail'] : null,
            'my_login_used' => $mineOk && $loginUid === $myId,
            'signin_ready'  => gsignin_configured(),
        ],
        'microsoft' => [
            'ready'     => $ms->isConfigured(),
            'mailbox'   => (string)($_ENV['MS_MAIL_FROM'] ?? ''),
            'connected' => !empty($msTok['refresh_token']),
            'account'   => $msTok['account'] ?? null,
        ],
        'smtp' => [
            'ready'        => (new SmtpMailClient($smtp))->isConfigured(),
            'host'         => (string)($smtp['host'] ?? ''),
            'port'         => (int)($smtp['port'] ?? 0) ?: null,
            'security'     => (string)($smtp['security'] ?? ''),
            'username'     => (string)($smtp['username'] ?? ''),
            'has_password' => ($smtp['password'] ?? '') !== '',
            'from_email'   => (string)($smtp['from_email'] ?? ''),
        ],
        'saved_at' => $settings['saved_at'] ?? null,
        'saved_by' => $settings['saved_by'] ?? null,
    ];
};

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    echo json_encode($status());
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') $fail(405, 'Method not allowed');

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$input  = json_decode(file_get_contents('php://input'), true) ?: [];
$action = (string)($input['action'] ?? '');
$labels = ['google' => 'Gmail', 'microsoft' => 'Microsoft 365', 'smtp' => 'the SMTP server'];

try {
    if ($action === 'use') {
        $provider = (string)($input['provider'] ?? '');
        if (!in_array($provider, MAIL_PROVIDERS, true)) $fail(400, 'Unknown provider');
        // Nur auf einen eingerichteten Provider umstellen — sonst ginge ab sofort keine Mail mehr raus.
        // Geprüft unter der Sperre, damit ein gleichzeitiges „Remove" nicht dazwischenkommt.
        mail_update_settings(function () use ($provider, $labels) {
            if (!churchMailClient($provider)->isConfigured()) throw new DomainException('Set up ' . $labels[$provider] . ' first.');
            return ['provider' => $provider];
        }, $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'save_smtp') {
        $old = mail_smtp_config();
        $host = strtolower(trim((string)($input['host'] ?? '')));
        $port = (int)($input['port'] ?? 0);
        $security = (string)($input['security'] ?? '');
        $username = trim((string)($input['username'] ?? ''));
        $password = (string)($input['password'] ?? '');
        $fromEmail = strtolower(trim((string)($input['from_email'] ?? '')));
        if ($host === '' || (!filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) && !filter_var($host, FILTER_VALIDATE_IP))) {
            $fail(400, 'Enter the server name, e.g. smtp.gmail.com.', 'HOST');
        }
        if ($port < 1 || $port > 65535) $fail(400, 'Enter a port between 1 and 65535 (usually 587 or 465).', 'PORT');
        if (!in_array($security, MAIL_SMTP_SECURITY, true)) $fail(400, 'Choose the connection security.', 'SECURITY');
        if (!filter_var($fromEmail, FILTER_VALIDATE_EMAIL)) $fail(400, 'Enter a valid sender address.', 'FROM');
        // Leeres Passwort = das gespeicherte behalten, solange Server und Benutzer gleich bleiben
        if ($password === '' && $username !== '' && ($old['host'] ?? '') === $host && ($old['username'] ?? '') === $username) {
            $password = (string)($old['password'] ?? '');
        }
        if ($username !== '' && $password === '') $fail(400, 'Enter the password for ' . $username . '.', 'PASSWORD');
        if ($username !== '' && $security === 'none') $fail(400, 'A password is only sent over an encrypted connection — choose STARTTLS or SSL/TLS.', 'SECURITY');

        $cfg = [
            'host' => $host, 'port' => $port, 'security' => $security,
            'username' => $username, 'password' => $username !== '' ? $password : '', 'from_email' => $fromEmail,
        ];
        session_write_close();   // Verbindungstest kann dauern — andere Requests nicht blockieren
        $test = (new SmtpMailClient($cfg))->testConnection();
        if (!$test['ok']) $fail(422, $test['error'] ?? 'Could not connect to the SMTP server.', 'SMTP_TEST');
        mail_save_settings(['smtp' => $cfg, 'provider' => 'smtp'], $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'remove_smtp') {
        // Prüfen und Löschen unter derselben Sperre — sonst könnte ein paralleles „Save & use" dazwischenfunken
        mail_update_settings(function (array $s) {
            if (($s['provider'] ?? '') === 'smtp') throw new DomainException('The SMTP server is in use. Switch to another provider first.');
            return ['smtp' => null];
        }, $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'use_my_google_login') {
        $mine = $myId ? user_gmail_row(getDB(), $myId) : null;
        if (!$mine || !str_contains((string)$mine['Scope'], 'gmail.send')) {
            $fail(400, 'Sign in with Google first (log out, then “Sign in with Google” on the login page) and allow sending email.', 'NO_LOGIN');
        }
        mail_save_settings(['google_login_user' => $myId, 'provider' => 'google'], $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'disconnect_gmail') {
        // Nur die Zuordnung lösen — der Login-Zugang der Person bleibt (sie sendet ihre eigenen Mails weiter)
        mail_update_settings(fn(array $s) => ['google_login_user' => null] + (($s['provider'] ?? '') === 'google' ? ['provider' => null] : []), $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'from_name') {
        $name = trim(preg_replace('/[\r\n"<>]+/', '', (string)($input['from_name'] ?? '')) ?? '');
        if (mb_strlen($name) > 100) $fail(400, 'The sender name is too long (100 characters max).', 'FROM_NAME');
        mail_save_settings(['from_name' => $name !== '' ? $name : null], $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'reply_to') {
        $changes = [];
        if (array_key_exists('reply_to', $input)) {
            $addr = strtolower(trim((string)$input['reply_to']));
            if ($addr !== '' && !filter_var($addr, FILTER_VALIDATE_EMAIL)) $fail(400, 'Enter a valid reply-to address, or leave it empty.', 'REPLY_TO');
            $changes['reply_to'] = $addr;   // auch leer speichern: dann gilt die .env nicht mehr
        }
        if (array_key_exists('reply_to_all', $input)) $changes['reply_to_all'] = (bool)$input['reply_to_all'];
        if (!$changes) $fail(400, 'Nothing to save');
        mail_save_settings($changes, $who);
        echo json_encode($status());
        exit;
    }

    if ($action === 'test') {
        if (!filter_var($myEmail, FILTER_VALIDATE_EMAIL)) $fail(400, 'Your user account has no email address.', 'NO_EMAIL');
        session_write_close();
        $church = church_identity()['short'];
        $html = '<p>This is a test email from the ' . htmlspecialchars($church) . ' music app.</p>'
              . '<p>If you can read this, sending via ' . htmlspecialchars($labels[churchMailProvider()]) . ' works.</p>';
        // Obergrenze (nur SMTP wertet sie aus): Antwort vor dem 180-s-Timeout der Seite
        $res = sendChurchMail([$myEmail], 'Test email · ' . $church, $html, '', ['budget' => 150]);
        echo json_encode(['ok' => $res['ok'], 'error' => $res['ok'] ? null : $res['error'], 'to' => $myEmail]);
        exit;
    }

    $fail(400, 'Unknown action');
} catch (DomainException $e) {
    $fail(409, $e->getMessage(), 'CONFLICT');
} catch (Throwable $e) {
    error_log('[mail-settings] ' . $e->getMessage());
    $fail(500, $e->getMessage());
}
