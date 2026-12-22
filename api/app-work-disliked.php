<?php
/**
 * api/app-work-disliked.php — „Schlecht"-Markierung eines Werks für die iPad-App.
 *
 * Einheitliches Werk-Flag Works.Disliked (eine Wahrheit pro Werk; deckt Chor/Anthem,
 * Hymn-Tune, Orgelwerk ab — alle sind Zeilen in Works). Pendant zum Web-Endpoint
 * api/work-disliked.php, hier aber mit Bearer-Token-Auth (appAuthRequire).
 *
 * Zugriff: NUR Music Director / Admin (appIsAdmin) — sonst 403.
 *
 *   GET                          → { disliked: [WorkID,…] }
 *   POST { workId:int, disliked:bool } → { success, workId, disliked }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

$method = $_SERVER['REQUEST_METHOD'];
if (!in_array($method, ['GET', 'POST'], true)) {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';   // appIsAdmin()
require_once __DIR__ . '/ws-notify.php';        // Live-Sync: offene Web-Tabs refreshen

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);               // Bearer-Token; wirft 401 bei ungültig
    if (!appIsAdmin($user)) {                   // nur Music Director / Admin
        http_response_code(403);
        die(json_encode(['error' => 'Admin only', 'code' => 'FORBIDDEN']));
    }

    if ($method === 'GET') {
        $ids = $pdo->query("SELECT id FROM Works WHERE Disliked=1")->fetchAll(PDO::FETCH_COLUMN);
        echo json_encode(['disliked' => array_map('intval', $ids)]);
        exit;
    }

    // POST — Flag setzen/entfernen
    $in       = json_decode(file_get_contents('php://input'), true) ?: [];
    $workId   = (int)($in['workId'] ?? 0);
    $disliked = !empty($in['disliked']) ? 1 : 0;
    if ($workId <= 0) {
        http_response_code(400);
        die(json_encode(['error' => 'workId required']));
    }

    $by = 'app:' . ($user['email'] ?? 'ipad');
    $st = $pdo->prepare("UPDATE Works SET Disliked=?, modified_at=NOW(), modified_by=? WHERE id=?");
    $st->execute([$disliked, $by, $workId]);
    if ($st->rowCount() > 0) {
        require_once __DIR__ . '/activity-log.php';
        churchActivityLog($pdo, 'update', 'Works', $workId, ['Disliked' => $disliked], activityLogAppActor($user), 'ipad');
    }
    if ($st->rowCount() === 0) {
        $ex = $pdo->prepare("SELECT 1 FROM Works WHERE id=?");
        $ex->execute([$workId]);
        if (!$ex->fetchColumn()) {
            http_response_code(404);
            die(json_encode(['error' => 'Work not found']));
        }
    }

    wsNotify('update', 'Works', $workId);       // Web-Tabs sehen die Markierung sofort
    echo json_encode(['success' => true, 'workId' => $workId, 'disliked' => (bool)$disliked]);
} catch (\Throwable $e) {
    error_log('[app-work-disliked] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
