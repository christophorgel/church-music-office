<?php
/**
 * api/ms-oauth.php — Microsoft-365-Postfach fuer den Mailversand verbinden („senden in meinem Namen",
 * delegierte Berechtigung Mail.Send). Gegenstueck zu gdrive-oauth.php.
 *
 *   GET ?action=connect    → leitet zur Microsoft-Anmeldung weiter (nur Admins der App)
 *   GET ?action=callback   → Microsoft ruft hierher zurueck, speichert den Refresh-Token
 *   GET ?action=status     → JSON { configured, connected, account? }
 *
 * Angenommen wird NUR das Konto aus MS_MAIL_FROM — meldet sich jemand mit einem anderen
 * Microsoft-Konto an, wird nichts gespeichert (sonst ginge Post ueber ein fremdes Postfach).
 * Token: <Secrets der Instanz>/ms-mail-token.json (MsGraphMailClient nutzt ihn automatisch).
 * Entra-App: delegierte Berechtigungen Mail.Send + offline_access, Plattform „Web" mit
 * Umleitungs-URI = MS_REDIRECT_URI (Standard: https://<Host>/api/ms-oauth.php).
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/MsGraphMailClient.php';
require_once __DIR__ . '/app-session.php';
appOAuthSameSiteBounce();   // SameSite=Strict: Login-Cookie erst beim zweiten, same-site Aufruf
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }

$tenant   = trim((string)($_ENV['MS_TENANT_ID'] ?? ''));
$clientId = trim((string)($_ENV['MS_CLIENT_ID'] ?? ''));
$secret   = trim((string)($_ENV['MS_CLIENT_SECRET'] ?? ''));
$from     = strtolower(trim((string)($_ENV['MS_MAIL_FROM'] ?? '')));
$redirect = trim((string)($_ENV['MS_REDIRECT_URI'] ?? '')) ?: ('https://' . ($_SERVER['HTTP_HOST'] ?? '') . '/api/ms-oauth.php');
$action   = $_GET['action'] ?? (isset($_GET['code']) || isset($_GET['error']) ? 'callback' : 'status');
$page = function (string $title, string $text, bool $ok = false): never {
    header('Content-Type: text/html; charset=UTF-8');
    echo '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;max-width:640px">'
       . '<h2>' . ($ok ? '✅ ' : '⚠️ ') . htmlspecialchars($title) . '</h2><p>' . $text . '</p></body>';
    exit;
};

if ($action === 'status') {
    header('Content-Type: application/json; charset=UTF-8');
    $t = MsGraphMailClient::delegatedToken();
    echo json_encode(['configured' => $tenant !== '' && $clientId !== '' && $secret !== '',
                      'connected' => !empty($t['refresh_token']), 'account' => $t['account'] ?? null]);
    exit;
}

// Verbinden legt fest, als wer die App Mails verschickt → nur Admins der App.
if (empty($_SESSION['user']['permissions']['Admin'])) { http_response_code(403); $page('Admins only', 'Only an admin can connect the mailbox.'); }
if ($tenant === '' || $clientId === '' || $secret === '' || $from === '') {
    http_response_code(400); $page('Not configured', 'MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET / MS_MAIL_FROM are missing from the instance .env.');
}

if ($action === 'connect') {
    $state = bin2hex(random_bytes(16));
    $_SESSION['ms_oauth_state'] = $state;
    header('Location: https://login.microsoftonline.com/' . rawurlencode($tenant) . '/oauth2/v2.0/authorize?' . http_build_query([
        'client_id'     => $clientId,
        'response_type' => 'code',
        'redirect_uri'  => $redirect,
        'response_mode' => 'query',
        'scope'         => MsGraphMailClient::DELEGATED_SCOPE,
        'state'         => $state,
        'login_hint'    => $from,
        'prompt'        => 'select_account',
    ]));
    exit;
}

if ($action === 'callback') {
    if (isset($_GET['error'])) {
        $page('Microsoft declined', htmlspecialchars((string)($_GET['error_description'] ?? $_GET['error'])));
    }
    $state = (string)($_GET['state'] ?? '');
    if ($state === '' || !hash_equals($_SESSION['ms_oauth_state'] ?? '', $state)) {
        http_response_code(400); $page('Invalid callback', 'Please start the connection again.');
    }
    unset($_SESSION['ms_oauth_state']);
    $code = (string)($_GET['code'] ?? '');
    if ($code === '') { http_response_code(400); $page('No code received', 'Please try again.'); }

    try {
        $tok = MsGraphMailClient::tokenRequest([
            'grant_type' => 'authorization_code', 'code' => $code, 'redirect_uri' => $redirect,
            'scope' => MsGraphMailClient::DELEGATED_SCOPE,
        ]);
        // Wer hat sich angemeldet? Nur das Absender-Postfach wird angenommen.
        $ch = curl_init(MsGraphMailClient::GRAPH . '/me?$select=mail,userPrincipalName,displayName');
        curl_setopt_array($ch, [CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $tok['access_token']], CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30]);
        $me = json_decode((string)curl_exec($ch), true) ?: [];
        curl_close($ch);
        $account = strtolower((string)($me['mail'] ?? $me['userPrincipalName'] ?? ''));
        if ($account !== $from) {
            $page('Wrong account', 'Signed in as <b>' . htmlspecialchars($account ?: '?') . '</b>, expected <b>'
                . htmlspecialchars($from) . '</b>. Nothing was saved — please reconnect with the correct account.');
        }
        MsGraphMailClient::saveDelegatedToken($tok, $account);
    } catch (Throwable $e) {
        $page('Connection failed', htmlspecialchars($e->getMessage()));
    }
    $page('Mailbox connected', 'Emails are now sent as <b>' . htmlspecialchars($from) . '</b> via Microsoft 365. You can close this window.', true);
}

http_response_code(400);
echo 'unknown action';
