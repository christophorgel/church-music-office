<?php
/**
 * api/hymn-ai-reject.php — „Passt nicht zu diesem Anlass" für KI-Vorschläge (Hymn-Tunes + Orgelwerke).
 *
 * Anders als das globale 👎 (Works.Disliked) bezieht sich das Urteil hier NUR auf den
 * liturgischen Anlass des Dienstes (occasion_key). ai-tunes-suggest.php + ai-organ-suggest.php
 * filtern solche Stücke aus der KI-Liste UND nennen sie Claude als „nicht vorschlagen".
 *
 * POST { service_id, tune, reason?, undo? }
 *   - service_id : Dienst → Anlass (Feast → resolveOccasionKey)
 *   - tune       : Tune-Name (KI-Vorschlag)
 *   - undo:true  : Markierung wieder entfernen
 * GET ?service_id=…  → { occasion, rejected:[TuneKey,…] }   (für UI-Initialzustand)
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
require_once __DIR__ . '/occasion-helper.php';
$pdo = getDB();

$norm = fn($s) => mb_strtoupper(trim((string)$s));

/** occasion_key eines Dienstes ermitteln (Feast → resolveOccasionKey). */
$occKeyForService = function (int $serviceId) use ($pdo): string {
    $st = $pdo->prepare("SELECT Feast FROM Dienste WHERE id = ?");
    $st->execute([$serviceId]);
    $feast = $st->fetchColumn();
    if ($feast === false) return '';
    [$occKey] = resolveOccasionKey((string)$feast);
    return (string)$occKey;
};

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    session_write_close();
    $serviceId = (int)($_GET['service_id'] ?? 0);
    $occKey = $serviceId > 0 ? $occKeyForService($serviceId) : '';
    $rejected = [];
    if ($occKey !== '') {
        $st = $pdo->prepare("SELECT TuneKey FROM HymnAiReject WHERE OccasionKey = ?");
        $st->execute([$occKey]);
        $rejected = $st->fetchAll(PDO::FETCH_COLUMN);
    }
    echo json_encode(['occasion' => $occKey, 'rejected' => $rejected]);
    exit;
}

if ($method !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$in        = json_decode(file_get_contents('php://input'), true) ?: [];
$serviceId = (int)($in['service_id'] ?? 0);
$tune      = trim((string)($in['tune'] ?? ''));
$undo      = !empty($in['undo']);

if ($serviceId < 1 || $tune === '') {
    http_response_code(400);
    die(json_encode(['error' => 'service_id + tune required']));
}

$occKey = $occKeyForService($serviceId);
if ($occKey === '') {
    http_response_code(400);
    die(json_encode(['error' => 'Could not determine the occasion']));
}

$tuneKey = $norm($tune);
session_write_close();

if ($undo) {
    $pdo->prepare("DELETE FROM HymnAiReject WHERE OccasionKey = ? AND TuneKey = ?")->execute([$occKey, $tuneKey]);
    echo json_encode(['success' => true, 'rejected' => false]);
    exit;
}

$userId = (int)($_SESSION['user']['id'] ?? 0) ?: null;
$reason = trim((string)($in['reason'] ?? '')) ?: null;
$pdo->prepare(
    "INSERT INTO HymnAiReject (OccasionKey, TuneKey, Tune, Reason, BenutzerID, created_at)
     VALUES (?, ?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE Tune = VALUES(Tune), Reason = VALUES(Reason), BenutzerID = VALUES(BenutzerID), created_at = NOW()"
)->execute([$occKey, $tuneKey, $tune, $reason, $userId]);

echo json_encode(['success' => true, 'rejected' => true, 'occasion' => $occKey]);
