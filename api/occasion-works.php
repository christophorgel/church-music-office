<?php
/**
 * api/occasion-works.php — Werk-IDs, die einem liturgischen Anlass zugeordnet sind.
 *
 * Speist die Psalm-/Gospel-Acclamation-Auswahl im Service-Modal: statt über die
 * Titel-Konvention zu raten, zeigt das Dropdown genau die Werke, die dem Anlass des
 * Dienstes (manuell oder per AI) in WorkLiturgicalOccasion zugeordnet wurden —
 * lesejahr-bewusst (cycle == angefragt ODER NULL = gilt für alle Jahre).
 *
 * GET ?feast=<Feast-Text>&date=<YYYY-MM-DD>&cycle=<A|B|C>[&occasion=<KEY>]
 *   → { occasion, cycle, work_ids:[int,…] }
 *
 * Anlass-Auflösung wie bei choir-suggestions.php: Feast-Text ist autoritativ
 * (deckt benannte Feste wie Ash Wednesday ab), der vom Client übergebene
 * occasion_key (datums-abgeleitet) dient nur als Fallback.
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
session_write_close();
require_once __DIR__ . '/occasion-helper.php';

$pdo = getDB();

$feast    = trim($_GET['feast'] ?? '');
$occasion = trim($_GET['occasion'] ?? '');
$cycle    = strtoupper(trim($_GET['cycle'] ?? ''));
$reqDate  = trim($_GET['date'] ?? '');
$cycleParam = in_array($cycle, ['A', 'B', 'C'], true) ? $cycle : null;

// Feast-Text ist autoritativ; sonst der datums-abgeleitete occasion_key vom Client.
// Ausnahme: fester Anlass per Diensttyp (LITYEAR/…, z. B. School Service) geht vor.
if ($feast !== '' && !str_starts_with($occasion, 'LITYEAR/')) {
    [$resolved] = resolveOccasionKey($feast, $reqDate);
    if ($resolved) $occasion = $resolved;
}

if ($occasion === '' || !preg_match('#^[A-Z]+/[A-Z0-9_]+$#', $occasion)) {
    echo json_encode(['occasion' => null, 'cycle' => $cycleParam, 'work_ids' => []]);
    exit;
}

// Match-Regel: cycle == angefragtes Lesejahr ODER NULL (gilt für alle Jahre).
$stmt = $pdo->prepare(
    "SELECT DISTINCT work_id FROM WorkLiturgicalOccasion
     WHERE occasion_key = ? AND (cycle = ? OR cycle IS NULL)"
);
$stmt->execute([$occasion, $cycleParam]);
$ids = array_map('intval', array_column($stmt->fetchAll(PDO::FETCH_ASSOC), 'work_id'));

echo json_encode(['occasion' => $occasion, 'cycle' => $cycleParam, 'work_ids' => $ids], JSON_UNESCAPED_UNICODE);
