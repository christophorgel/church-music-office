<?php
/**
 * api/rehearsal-service-music.php — Service-Musik einer Chorprobe (Proben-Fenster, Download All).
 *   GET  ?dienst=<ProbenID>  → { effective, auto, chosen, roles, services: [...] }
 *   POST { dienst, target: <DienstID>|null, role }   (target null = automatisch, role 'none' = keine Mappe)
 * Logik: api/rehearsal-service-music-lib.php.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
$me = $_SESSION['user'];
session_write_close();
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rehearsal-service-music-lib.php';
$pdo = getDB();
$fail = function (string $m, int $c = 400): never { http_response_code($c); die(json_encode(['error' => $m])); };

$id = (int)($_GET['dienst'] ?? 0);
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $p = $me['permissions'] ?? [];
    if (empty($p['Admin']) && empty($p['Services'])) $fail('Not allowed', 403);
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $id = (int)($in['dienst'] ?? 0);
    $target = isset($in['target']) && $in['target'] !== null && $in['target'] !== '' ? (int)$in['target'] : null;
    $role = (string)($in['role'] ?? 'choir');
    if ($role !== 'none' && !isset(RSM_ROLES[$role])) $fail('Unknown folder');
    $st = $pdo->prepare("UPDATE Dienste SET ServiceMusicDienstID = ?, ServiceMusicRole = ?, modified_at = NOW(), modified_by = ?
        WHERE id = ? AND Auswahl IN (5, 6)");
    $st->execute([$target, ($target === null && $role === 'choir') ? null : $role, $me['email'] ?? 'web', $id]);
    if ($st->rowCount() > 0) {
        require_once __DIR__ . '/activity-log.php';
        churchActivityLog($pdo, 'update', 'Dienste', $id, ['ServiceMusicDienstID' => $target, 'ServiceMusicRole' => ($target === null && $role === 'choir') ? null : $role]);
    }
}

$st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, ServiceMusicDienstID, ServiceMusicRole FROM Dienste WHERE id = ?");
$st->execute([$id]);
$r = $st->fetch(PDO::FETCH_ASSOC);
if (!$r || !in_array((int)$r['Auswahl'], RSM_REHEARSAL_TYPES, true)) $fail('Rehearsal not found', 404);

$autoT = rsmAutoTarget($pdo, $r);
$from = church_day_modify((string)$r['Datum'], '-7 days');
$to = church_day_modify((string)$r['Datum'], '+60 days');
$st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, GROUP_CONCAT(DISTINCT s.Role) AS Roles,
        EXISTS (SELECT 1 FROM ServiceChoirs sc WHERE sc.DiensteID = d.id) AS HasChoir
    FROM Dienste d LEFT JOIN ServiceScores s ON s.DiensteID = d.id
    WHERE d.Datum BETWEEN ? AND ? AND d.Auswahl NOT IN (5, 6) GROUP BY d.id ORDER BY d.Datum, d.Uhrzeit");
$st->execute([$from, $to]);
echo json_encode([
    'effective' => rsmEffective($pdo, $r),
    'auto' => $autoT ? ['dienstId' => (int)$autoT['id'], 'label' => rsmServiceLabel($autoT)] : null,
    'chosen' => ['target' => $r['ServiceMusicDienstID'] ? (int)$r['ServiceMusicDienstID'] : null, 'role' => $r['ServiceMusicRole'] ?: 'choir'],
    'roles' => RSM_ROLES,
    'services' => array_map(fn($d) => ['id' => (int)$d['id'], 'label' => rsmServiceLabel($d) . ($d['Feast'] ? ' · ' . $d['Feast'] : ''),
        'ready' => array_values(array_filter(explode(',', (string)$d['Roles']))), 'choir' => (bool)$d['HasChoir']], $st->fetchAll(PDO::FETCH_ASSOC)),
]);
