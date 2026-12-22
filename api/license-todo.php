<?php
/**
 * api/license-todo.php — das wöchentliche To-do „License info" (OLQA, seit 06.10.2026).
 *
 * Statt „Ready" je Gottesdienst: solange in den Gottesdiensten des Zeitraums (diese + nächste zwei Wochen)
 * Lizenzangaben fehlen, steht für die eingestellte Person (AppConfig license_todo_user) ein To-do in
 * ihrer Liste (license_todo_list). Ein Klick darauf öffnet die Liste der fehlenden Stücke
 * (src/core/license-ready.js). Ist alles ausgefüllt, wird das To-do erledigt.
 * Was fehlt, rechnet der Browser mit denselben Regeln wie Bericht und Übersicht (license-info.js);
 * angelegt/geändert wird hier, weil das To-do dem Music Director gehört und nur zugewiesen ist.
 *
 * GET                                 → { userId, listId }   (wer das To-do bekommt)
 * POST { from, to, missing }          → { success, todoId, status }
 *   Kennung im Note-Feld: [license:FROM..TO]
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED']));
}
$_SESSION['last_activity'] = time();
$userId = (int)($_SESSION['user']['id'] ?? 0);
$isAdmin = !empty($_SESSION['user']['permissions']['Admin']);
$email = $_SESSION['user']['email'] ?? 'system';
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ws-notify.php';
$pdo = getDB();
$cfg = fn(string $k) => (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = " . $pdo->quote($k) . " LIMIT 1")->fetchColumn() ?: 0);
$todoUser = $cfg('license_todo_user');
$listId = $cfg('license_todo_list');
$owner = $cfg('contact_music_director') ?: $todoUser;

if ($method === 'GET') {
    echo json_encode(['userId' => $todoUser, 'listId' => $listId]);
    exit;
}
if ($method !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}
if (!$todoUser || !($isAdmin || $userId === $todoUser)) {
    http_response_code(403);
    die(json_encode(['error' => 'Not allowed']));
}

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$from = (string)($in['from'] ?? '');
$to = (string)($in['to'] ?? '');
$missing = max(0, (int)($in['missing'] ?? 0));
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $from) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) {
    http_response_code(400);
    die(json_encode(['error' => 'from/to required']));
}
$marker = "[license:$from..$to]";
$fmt = fn(string $d) => church_format_day($d, 'M j');
$what = "Fill in license info: $missing piece" . ($missing === 1 ? '' : 's') . " ({$fmt($from)} – {$fmt($to)})";

// Gefunden wird das To-do am Wochenanfang — ändert sich das Ende des Zeitraums, wird es nachgezogen
$st = $pdo->prepare("SELECT id, Status, What, Note FROM ToDo WHERE Note LIKE ? ORDER BY id DESC LIMIT 1");
$st->execute(['%[license:' . $from . '..%']);
$row = $st->fetch(PDO::FETCH_ASSOC);
$changed = false;

if (!$row) {
    if ($missing > 0) {
        $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                       VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), 'license-todo')")
            ->execute([$what, "Click to open the list of pieces without license information. $marker", $owner, $todoUser, $listId ?: null, $to]);
        $row = ['id' => (int)$pdo->lastInsertId(), 'Status' => 'open'];
        $changed = true;
    }
} elseif (strtolower((string)$row['Status']) !== 'done') {
    if ($missing === 0) {
        $pdo->prepare("UPDATE ToDo SET Status = 'done', modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([mb_substr($email, 0, 64), $row['id']]);
        $row['Status'] = 'done';
        $changed = true;
    } elseif ($row['What'] !== $what || strpos((string)$row['Note'], $marker) === false) {
        $note = preg_replace('/\[license:[^\]]*\]/', $marker, (string)$row['Note']);
        $pdo->prepare("UPDATE ToDo SET What = ?, Note = ?, Until = ?, modified_at = NOW(), modified_by = 'license-todo' WHERE id = ?")
            ->execute([$what, $note, $to, $row['id']]);
        $changed = true;
    }
}
// Ein manuell abgehaktes To-do bleibt erledigt (manuelle Haken nie überschreiben).
if ($changed) { try { wsNotify($row && !empty($row['id']) ? 'update' : 'create', 'ToDo', $row['id'] ?? null); } catch (\Throwable $e) {} }

echo json_encode(['success' => true, 'todoId' => $row['id'] ?? null, 'status' => $row['Status'] ?? null, 'changed' => $changed]);
