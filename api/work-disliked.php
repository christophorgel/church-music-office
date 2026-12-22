<?php
/**
 * api/work-disliked.php — markiert ein Werk (Anthem / Hymn-Tune / Orgelwerk) als
 * "schlecht/ungeeignet" (Works.Disliked). Gedacht u.a. für den iPad-Button:
 * man merkt erst in der Messe, dass ein Stück nicht taugt → 1 Klick → Flag gesetzt.
 *
 * Nutzt dasselbe Feld wie 👎 Bad im Archiv-Werk-Dialog (Works.Disliked), damit "schlecht"
 * überall konsistent ist.
 *
 * POST { workId: int, disliked: bool }   → setzt/entfernt Works.Disliked
 * GET                                     → { disliked: [WorkID,…] }  (UI-Sync)
 *
 * Identität = Works.id → ein Flag je Werk.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
$pdo = getDB();

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    session_write_close();
    $ids = $pdo->query("SELECT id FROM Works WHERE Disliked = 1")->fetchAll(PDO::FETCH_COLUMN);
    echo json_encode(['disliked' => array_map('intval', $ids)]);
    exit;
}

if ($method !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

// Schreiben nur für Archiv-Pfleger — die `Archive`-Permission allein ist Lesezugriff.
require_once __DIR__ . '/table-acl.php';
require_once __DIR__ . '/ws-notify.php';
if (!aclCanEditArchive()) {
    http_response_code(403);
    die(json_encode(['error' => 'Archive is read-only for you', 'code' => 'ARCHIVE_READ_ONLY']));
}

session_write_close();

$in       = json_decode(file_get_contents('php://input'), true) ?: [];
$workId   = (int)($in['workId'] ?? 0);
$disliked = !empty($in['disliked']) ? 1 : 0;

if ($workId <= 0) {
    http_response_code(400);
    die(json_encode(['error' => 'workId required']));
}

$user = $_SESSION['user']['email'] ?? ($_SESSION['user']['name'] ?? 'system');

$stmt = $pdo->prepare(
    "UPDATE Works SET Disliked = ?, modified_at = NOW(), modified_by = ? WHERE id = ?"
);
$stmt->execute([$disliked, $user, $workId]);
if ($stmt->rowCount() > 0) {
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'update', 'Works', $workId, ['Disliked' => $disliked]);
}

if ($stmt->rowCount() === 0) {
    // Werk existiert nicht (oder Flag war schon gesetzt) — beim Nicht-Existieren 404.
    $exists = $pdo->prepare("SELECT 1 FROM Works WHERE id = ?");
    $exists->execute([$workId]);
    if (!$exists->fetchColumn()) {
        http_response_code(404);
        die(json_encode(['error' => 'Work not found']));
    }
}

wsNotify('update', 'Works', $workId);
echo json_encode(['success' => true, 'workId' => $workId, 'disliked' => (bool)$disliked]);
