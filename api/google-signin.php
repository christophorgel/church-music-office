<?php
/**
 * api/google-signin.php — „Sign in with Google“ und Versand vom eigenen Google-Konto (04.10.2026).
 *
 *   GET ?action=login     → Google-Anmeldung (Login-Seite). Scopes: openid email profile + gmail.send
 *   GET ?action=connect   → angemeldet: eigenes Google-Konto fürs Senden (neu) verbinden (Profil)
 *   GET ?code=…/?error=…  → Rückruf von Google (Umleitungs-URI dieser Datei in der Google Cloud)
 *
 * Zuordnung: Benutzer.GoogleEmail, sonst Benutzer.Email (Groß/Klein egal). Unbekannte Konten kommen
 * nicht hinein. Rechte/Sitzung exakt wie beim Passwort-Login (login-session-lib.php).
 * Logik und Token-Speicher: user-gmail.php.
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
appOAuthSameSiteBounce();   // SameSite=Strict: Sitzungs-Cookie erst beim zweiten, same-site Aufruf
appSessionStart();
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/permissions.php';
require_once __DIR__ . '/tenant-context.php';
require_once __DIR__ . '/user-gmail.php';

function logError($message) {
    @file_put_contents(__DIR__ . '/../logs/login.log', church_log_stamp() . " [google] $message\n", FILE_APPEND);
}

$page = function (string $title, string $html, int $code = 400): never {
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    header('Cache-Control: no-store');
    echo '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
       . '<title>' . htmlspecialchars($title) . '</title>'
       . '<body style="font-family:system-ui,sans-serif;padding:40px 20px;max-width:560px;margin:auto;color:#1f2937">'
       . '<h2>' . htmlspecialchars($title) . '</h2><p>' . $html . '</p>'
       . '<p><a href="/">Back to the sign-in page</a></p></body>';
    exit;
};

if (!gsignin_configured()) $page('Not set up', 'Sign in with Google is not configured for this site yet.', 503);
$client = gsignin_client();
$scope = 'openid email profile ' . USER_GMAIL_SCOPE;
$action = $_GET['action'] ?? (isset($_GET['code']) || isset($_GET['error']) ? 'callback' : '');

$toGoogle = function (string $mode, string $prompt, string $hint = '') use ($client, $scope): never {
    $state = bin2hex(random_bytes(16));
    $_SESSION['gsignin'] = ['state' => $state, 'mode' => $mode, 'at' => time()];
    header('Location: https://accounts.google.com/o/oauth2/v2/auth?' . http_build_query(array_filter([
        'client_id'              => $client['id'],
        'redirect_uri'           => $client['redirect'],
        'response_type'          => 'code',
        'scope'                  => $scope,
        'access_type'            => 'offline',
        'include_granted_scopes' => 'true',
        'prompt'                 => $prompt,
        'login_hint'             => $hint,
        'state'                  => $state,
    ])));
    exit;
};

if ($action === 'login') $toGoogle('login', 'select_account');
if ($action === 'connect') {
    if (empty($_SESSION['user']['id'])) $page('Not signed in', 'Please sign in first.', 401);
    $toGoogle('connect', 'consent select_account');
}
if ($action !== 'callback') $page('Nothing to do', 'Use the “Sign in with Google” button on the sign-in page.');

// ─────────────── Rückruf von Google ───────────────
if (isset($_GET['error'])) {
    $page('Google sign-in cancelled', htmlspecialchars((string)$_GET['error']) === 'access_denied'
        ? 'You cancelled the Google sign-in.' : 'Google reported: ' . htmlspecialchars((string)$_GET['error']));
}
$ctx = $_SESSION['gsignin'] ?? null;
unset($_SESSION['gsignin']);
$state = (string)($_GET['state'] ?? '');
if (!$ctx || $state === '' || !hash_equals((string)$ctx['state'], $state) || time() - (int)$ctx['at'] > 900) {
    $page('Sign-in expired', 'Please start again with “Sign in with Google”.');
}
$mode = $ctx['mode'];

try {
    $tok = gsignin_post_token(['grant_type' => 'authorization_code', 'code' => (string)($_GET['code'] ?? ''), 'redirect_uri' => $client['redirect']]);
    if (empty($tok['access_token'])) throw new Exception($tok['error_description'] ?? $tok['error'] ?? 'no token');
    $ch = curl_init('https://openidconnect.googleapis.com/v1/userinfo');
    curl_setopt_array($ch, [CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $tok['access_token']], CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20]);
    $info = json_decode((string)curl_exec($ch), true) ?: [];
    curl_close($ch);
} catch (Throwable $e) {
    logError('token/userinfo failed: ' . $e->getMessage());
    $page('Google sign-in failed', 'Please try again. (' . htmlspecialchars($e->getMessage()) . ')', 502);
}
$email = strtolower(trim((string)($info['email'] ?? '')));
if ($email === '' || empty($info['email_verified'])) $page('No verified email', 'Google did not confirm an email address for this account.');

$pdo = getDB();
$canSend = in_array(USER_GMAIL_SCOPE, explode(' ', (string)($tok['scope'] ?? '')), true);
$hasRefresh = !empty($tok['refresh_token']);

if ($mode === 'connect') {
    $uid = (int)($_SESSION['user']['id'] ?? 0);
    if (!$uid) $page('Not signed in', 'Please sign in first.', 401);
    $st = $pdo->prepare("SELECT Email, GoogleEmail FROM Benutzer WHERE id = ?");
    $st->execute([$uid]);
    $me = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    $mine = array_filter([strtolower(trim((string)($me['GoogleEmail'] ?? ''))), strtolower(trim((string)($me['Email'] ?? '')))]);
    if (!in_array($email, $mine, true)) {
        $page('Different Google account', 'You chose <b>' . htmlspecialchars($email) . '</b>, but your account here uses <b>'
            . htmlspecialchars(implode(' / ', $mine)) . '</b>. Choose that Google account, or ask the music director to store your Google address.');
    }
    if (!$canSend || !$hasRefresh) {
        $page('Sending not allowed', 'Google did not allow sending. Please connect again and tick “Send email on your behalf”.');
    }
    user_gmail_save($pdo, $uid, $email, (string)$tok['refresh_token'], (string)$tok['scope']);
    logError("connected sending uid=$uid $email");
    header('Location: /?gmail=connected');
    exit;
}

// mode login: Benutzer über Google-Adresse oder Login-Adresse finden
$st = $pdo->prepare("SELECT * FROM Benutzer WHERE LOWER(TRIM(GoogleEmail)) = ? OR LOWER(TRIM(Email)) = ? ORDER BY (LOWER(TRIM(GoogleEmail)) = ?) DESC LIMIT 1");
$st->execute([$email, $email, $email]);
$fields = $st->fetch(PDO::FETCH_ASSOC);
if (!$fields) {
    logError("unknown google account $email");
    $page('No account for this Google address', '<b>' . htmlspecialchars($email) . '</b> is not registered here. Ask the music director to add it to your account (Google account), then try again.', 403);
}
$aktiv = $fields['Aktiv'] ?? 1;
if ($aktiv === 0 || $aktiv === '0' || $aktiv === false || $aktiv === 'false') $page('Account deactivated', 'This account is deactivated.', 403);
if (($fields['AccessRole'] ?? '') === 'contact') $page('No sign-in for this address', 'This address is saved as a contact only and cannot sign in.', 403);

$uid = (int)$fields['id'];
// Sende-Zugang merken (kommt nur bei der ersten Zustimmung bzw. nach einem Widerruf mit)
if ($canSend && $hasRefresh) user_gmail_save($pdo, $uid, $email, (string)$tok['refresh_token'], (string)$tok['scope']);

// Migrations not run yet: only an admin gets in (migration-status.php, wie login.php)
require_once __DIR__ . '/migration-status.php';
if (migrationGate(migrationStatus($pdo)['pending'], !empty(buildPermissions($fields)['Admin'])) === 'blocked') {
    logError("login refused uid=$uid: migrations pending");
    $page('The app is being updated', htmlspecialchars(MIGRATIONS_PENDING_MESSAGE), 503);
}

require_once __DIR__ . '/login-session-lib.php';
appStartUserSession($pdo, $fields);
logError("login uid=$uid $email" . ($canSend && $hasRefresh ? ' (sending connected)' : ''));

// Noch kein (gültiger) Sende-Zugang? Einmal mit Zustimmung nachholen — sonst kommt kein Refresh-Token.
$status = user_gmail_status($pdo, $uid);
if (!$status['connected'] && $canSend !== false) {
    $toGoogle('connect', 'consent', $email);
}
header('Location: /');
exit;
