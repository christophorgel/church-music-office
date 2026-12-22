<?php
/**
 * api/logout.php - Logout Endpoint
 * 
 * Zerstört PHP Session
 */

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();

// Präsenz sofort beenden: IsOffline setzen → fällt umgehend aus der Online-Liste (nicht erst nach 90s).
// LastSeen bleibt stehen (Settings → Users zeigt es als „Last seen").
$uid = (int)($_SESSION['user']['id'] ?? 0);
if ($uid > 0) {
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/presence.php';
        presenceMarkOffline(getDB(), $uid);
    } catch (\Throwable $t) { /* best effort */ }
}

// Session komplett löschen
$_SESSION = [];

// Session Cookie löschen
if (ini_get("session.use_cookies")) {
    $params = session_get_cookie_params();
    setcookie(session_name(), '', time() - 42000,
        $params["path"], $params["domain"],
        $params["secure"], $params["httponly"]
    );
}

// Session zerstören
session_destroy();

echo json_encode(['success' => true, 'message' => 'Logged out']);