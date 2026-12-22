<?php
/**
 * api/gdrive-oauth.php — OAuth-Verbindung zu Google Drive (privates Konto).
 *
 *   GET ?action=connect     → leitet zur Google-Zustimmung weiter (nur Admin)
 *   GET ?action=callback     → Google ruft hierher zurück, speichert Refresh-Token (nur Admin)
 *   GET ?action=status       → JSON { configured, connected, email?, quota? } (Login nötig)
 *   GET ?action=disconnect   → Token verwerfen (nur Admin)
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/DriveClient.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }

$drive  = new DriveClient();
$action = $_GET['action'] ?? 'status';

try {
    if ($action === 'status') {
        header('Content-Type: application/json; charset=UTF-8');
        $out = ['configured' => $drive->isConfigured(), 'connected' => false];
        if ($drive->isConnected()) {
            try {
                $about = $drive->about();
                $out['connected'] = true;
                $out['email']     = $about['user']['emailAddress'] ?? null;
                $q = $about['storageQuota'] ?? [];
                $out['quota'] = [
                    'limit' => isset($q['limit']) ? (float)$q['limit'] : null,
                    'usage' => isset($q['usage']) ? (float)$q['usage'] : null,
                ];
            } catch (\Throwable $e) {
                $out['connected'] = true;
                $out['warning']   = $e->getMessage();
            }
        }
        echo json_encode($out);
        exit;
    }

    // Verbinden/Trennen legt fest, in welchem Drive die Noten liegen → nur Admins (wie ms-oauth.php).
    if (empty($_SESSION['user']['permissions']['Admin'])) {
        http_response_code(403);
        die('Nur für Admins');
    }

    if ($action === 'connect') {
        if (!$drive->isConfigured()) { http_response_code(400); die('GDRIVE_CLIENT_ID/SECRET/REDIRECT_URI missing from .secrets/.env'); }
        $state = bin2hex(random_bytes(16));
        $_SESSION['gdrive_oauth_state'] = $state;
        header('Location: ' . $drive->getAuthUrl($state));
        exit;
    }

    if ($action === 'callback') {
        if (isset($_GET['error'])) { die('Google error: ' . htmlspecialchars($_GET['error'])); }
        $state = $_GET['state'] ?? '';
        if (!$state || !hash_equals($_SESSION['gdrive_oauth_state'] ?? '', $state)) {
            http_response_code(400); die('Invalid OAuth state.');
        }
        unset($_SESSION['gdrive_oauth_state']);
        $code = $_GET['code'] ?? '';
        if (!$code) { http_response_code(400); die('No code received.'); }
        $drive->handleCallback($code);
        header('Content-Type: text/html; charset=UTF-8');
        echo '<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px">'
           . '<h2>✅ Google Drive connected</h2><p>You can close this window.</p>'
           . '<script>setTimeout(()=>window.close(),1500)</script></body>';
        exit;
    }

    if ($action === 'disconnect') {
        require_once __DIR__ . '/csrf-helper.php';
        CsrfHelper::validateRequest(true);
        $drive->disconnect();
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode(['ok' => true]);
        exit;
    }

    http_response_code(400);
    die('unknown action');
} catch (\Throwable $e) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=UTF-8');
    echo 'Error: ' . $e->getMessage();
}
