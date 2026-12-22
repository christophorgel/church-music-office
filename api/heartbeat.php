<?php
/**
 * api/heartbeat.php — Session-Keep-Alive + Presence + Version-Check.
 *
 * Wird vom Client alle ~30s aufgerufen wenn eingeloggt. Aktualisiert
 * `last_seen` für Online-Präsenz und liefert die aktuelle App-Version
 * zurück, sodass der Client einen Hard-Reload triggern kann. Also returns the counter of
 * every table, so a browser that missed a change notice still finds out within one heartbeat.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();

if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/presence.php';
require_once __DIR__ . '/../version.php';
require_once __DIR__ . '/ws-token.php';

$pdo = getDB();
$userId = (int)($_SESSION['user']['id'] ?? 0);

// Presence: dedizierte Spalte LastSeen (NICHT modified_at — das wird auch von Profil-Updates
// und dem Retire-Cron gesetzt und würde User fälschlich „online" zeigen).
if ($userId > 0) {
    try {
        presenceTouch($pdo, $userId);
    } catch (\Throwable $t) { /* ignore */ }
}

// Online-User-Liste: alle die in den letzten 90s einen Heartbeat geschickt haben und nicht gegangen sind.
// Eingeschränkte Sitzungen (Timesheet-Link, $_SESSION['scope']) bekommen die Liste nicht.
$onlineUsers = [];
try {
    if (empty($_SESSION['scope'])) $onlineUsers = presenceOnlineUsers($pdo, 90);
} catch (\Throwable $t) { /* ignore */ }

// Session-Activity-Tracking
$_SESSION['last_activity'] = time();

echo json_encode([
    'ok'          => true,
    'serverTime'  => time(),
    'version'     => APP_VERSION,
    // A fresh token for the WebSocket server: the one from sign-in runs out after an hour
    'wsToken'     => wsTokenFor($userId),
    // Counter per table (api/table-revisions.php): the browser reloads a table whose counter moved
    'revisions'   => ($revisions = tableRevisions($pdo)) === null ? null : (object)$revisions,
    'online'      => $onlineUsers,
    'onlineCount' => count($onlineUsers),
]);
