<?php
/**
 * api/choir-journal.php — Chor-Journal (04.10.2026): Notizen nach Proben und Chormessen (Tabelle ChoirJournal,
 * Migration 160). Ein Eintrag hängt an Chor + Dienst, optional an einem Stück (WorkID) und einer Stimme.
 *   GET  ?choir=ID            → { services: [...], open: [...] }   vergangene Proben/Messen des Chors + offene „nochmal proben“
 *   GET  ?choir=ID&dienst=ID  → { service, pieces: [...], notes: [...] }
 *   GET  ?due=1               → { due: [...] }   Proben/Chormessen von gestern und heute ohne Notiz (Dashboard)
 *   POST { action: 'save', id?, choir, dienst, work?, voice?, note, rehearse }
 *   POST { action: 'resolve', id, resolved } | { action: 'delete', id }
 * Zugriff: Admin, Recht „Choir“ oder Rolle Section Leader. Chormitglieder sehen das Journal nicht.
 * Gemeinsames mit api/ai-journal-assign.php (KI-Zuordnung einer Notiz zu den Stücken): api/choir-journal-lib.php.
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
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/choir-journal-lib.php';
$pdo = getDB();
$uid = (int)($me['id'] ?? 0);

function cjOut(array $d): never { echo json_encode($d); exit; }
function cjFail(string $msg, int $code = 400): never { http_response_code($code); cjOut(['error' => $msg]); }

if (!cjMay($pdo, $me)) cjFail('No access to the choir journal', 403);

$tz = church_tz();
$now = church_now();
$today = $now->format('Y-m-d');

function cjNoteRows(PDO $pdo, string $where, array $args): array {
    $st = $pdo->prepare("SELECT j.*, TRIM(CONCAT(COALESCE(b.Vorname, ''), ' ', COALESCE(b.Nachname, ''))) AS Author,
            d.Datum, d.Feast, w.Title AS WorkTitle
        FROM ChoirJournal j LEFT JOIN Benutzer b ON b.id = j.AuthorID LEFT JOIN Dienste d ON d.id = j.DienstID
        LEFT JOIN Works w ON w.id = j.WorkID WHERE $where ORDER BY d.Datum DESC, j.id");
    $st->execute($args);
    return array_map(fn($r) => [
        'id' => (int)$r['id'], 'dienstId' => (int)$r['DienstID'], 'workId' => $r['WorkID'] ? (int)$r['WorkID'] : null,
        'workTitle' => $r['WorkTitle'], 'voice' => $r['Voice'] ?: '', 'note' => (string)$r['Note'],
        'rehearse' => (bool)$r['Rehearse'], 'resolved' => $r['ResolvedAt'] !== null, 'author' => $r['Author'],
        'date' => substr((string)$r['Datum'], 0, 10), 'serviceTitle' => (string)$r['Feast'], 'createdAt' => $r['created_at'],
    ], $st->fetchAll());
}

// ─────────────── POST ───────────────
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);
    $stamp = $now->format('Y-m-d H:i:s');
    if ($action === 'delete') {
        $pdo->prepare("DELETE FROM ChoirJournal WHERE id = ?")->execute([$id]);
        cjOut(['ok' => true]);
    }
    if ($action === 'resolve') {
        $pdo->prepare("UPDATE ChoirJournal SET ResolvedAt = ?, modified_at = ? WHERE id = ?")
            ->execute([!empty($in['resolved']) ? $stamp : null, $stamp, $id]);
        cjOut(['ok' => true]);
    }
    if ($action !== 'save') cjFail('Unknown action');
    $choir = (int)($in['choir'] ?? 0); $dienst = (int)($in['dienst'] ?? 0);
    $note = trim((string)($in['note'] ?? ''));
    if ($note === '') cjFail('Empty note');
    if (!cjService($pdo, $choir, $dienst)) cjFail('Service not found for this choir', 404);
    $work = (int)($in['work'] ?? 0) ?: null;
    $voice = null;   // Journal ohne Stimmgruppen (24.10.2026): jede Notiz gilt dem ganzen Chor
    $rehearse = !empty($in['rehearse']) ? 1 : 0;
    if ($id > 0) {
        $pdo->prepare("UPDATE ChoirJournal SET WorkID = ?, Voice = ?, Note = ?, Rehearse = ?, modified_at = ? WHERE id = ? AND ChoirID = ?")
            ->execute([$work, $voice, mb_substr($note, 0, 5000), $rehearse, $stamp, $id, $choir]);
    } else {
        $pdo->prepare("INSERT INTO ChoirJournal (ChoirID, DienstID, WorkID, Voice, Note, Rehearse, AuthorID, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            ->execute([$choir, $dienst, $work, $voice, mb_substr($note, 0, 5000), $rehearse, $uid, $stamp]);
        $id = (int)$pdo->lastInsertId();
    }
    cjOut(['ok' => true, 'id' => $id]);
}

// ─────────────── GET ───────────────
if (!empty($_GET['due'])) {
    // Gestern + heute (nach Beginn): Proben und Chormessen ohne einen einzigen Journal-Eintrag
    $yesterday = (clone $now)->modify('-1 day')->format('Y-m-d');
    $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, d.Auswahl, t.Service AS TypeName, c.id AS ChoirID, c.Name AS ChoirName
        FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id JOIN Choirs c ON c.id = sc.ChoirID
        LEFT JOIN ServiceTypes t ON t.id = d.Auswahl
        WHERE d.Datum BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM ChoirJournal j WHERE j.DienstID = d.id AND j.ChoirID = c.id)
        ORDER BY d.Datum, d.Uhrzeit");
    $st->execute([$yesterday, $today]);
    $due = [];
    foreach ($st->fetchAll() as $d) {
        if ($d['Datum'] === $today && (string)$d['Uhrzeit'] > $now->format('H:i:s')) continue;   // noch nicht gewesen
        $due[] = ['choirId' => (int)$d['ChoirID'], 'choirName' => $d['ChoirName'], 'dienstId' => (int)$d['id'],
            'date' => $d['Datum'], 'time' => substr((string)$d['Uhrzeit'], 0, 5), 'title' => cjServiceTitle($d), 'rehearsal' => cjIsRehearsal($d)];
    }
    cjOut(['due' => $due]);
}

$choir = (int)($_GET['choir'] ?? 0);
if ($choir <= 0) cjFail('choir required');

if (!empty($_GET['dienst'])) {
    $d = cjService($pdo, $choir, (int)$_GET['dienst']);
    if (!$d) cjFail('Service not found for this choir', 404);
    // Stücke: bei Proben die geprobten Stücke (mit Takten), sonst alle Musikfelder des Dienstes (choir-journal-lib.php)
    $slots = cjServiceSlots($pdo, $d);
    // Stücke mit Notizen, die nicht (mehr) im Dienst stehen, trotzdem zeigen
    $notes = cjNoteRows($pdo, 'j.ChoirID = ? AND j.DienstID = ?', [$choir, (int)$d['id']]);
    foreach ($notes as $n) if ($n['workId'] && !isset($slots[$n['workId']])) $slots[$n['workId']] = ['slot' => '', 'measures' => ''];
    $pieces = cjPieces($pdo, $slots);
    cjOut([
        'service' => ['id' => (int)$d['id'], 'date' => $d['Datum'], 'time' => substr((string)$d['Uhrzeit'], 0, 5),
            'title' => cjServiceTitle($d), 'rehearsal' => cjIsRehearsal($d), 'plan' => (string)($d['Bemerkung'] ?? '')],
        'pieces' => $pieces,
        'notes' => $notes,
    ]);
}

// Zeitleiste: vergangene Proben/Messen des Chors (bis heute), neueste zuerst
$st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, d.Auswahl, t.Service AS TypeName,
        (SELECT COUNT(*) FROM ChoirJournal j WHERE j.DienstID = d.id AND j.ChoirID = sc.ChoirID) AS Notes,
        (SELECT COUNT(*) FROM ChoirJournal j WHERE j.DienstID = d.id AND j.ChoirID = sc.ChoirID AND j.Rehearse = 1 AND j.ResolvedAt IS NULL) AS OpenRehearse
    FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
    LEFT JOIN ServiceTypes t ON t.id = d.Auswahl
    WHERE d.Datum <= ? AND d.Datum >= ? ORDER BY d.Datum DESC, d.Uhrzeit DESC LIMIT 80");
$st->execute([$choir, $today, (clone $now)->modify('-1 year')->format('Y-m-d')]);
$services = [];
foreach ($st->fetchAll() as $d) {
    $services[] = ['id' => (int)$d['id'], 'date' => $d['Datum'], 'time' => substr((string)$d['Uhrzeit'], 0, 5),
        'title' => cjServiceTitle($d), 'rehearsal' => cjIsRehearsal($d), 'notes' => (int)$d['Notes'], 'openRehearse' => (int)$d['OpenRehearse']];
}
cjOut([
    'services' => $services,
    'open' => cjNoteRows($pdo, 'j.ChoirID = ? AND j.Rehearse = 1 AND j.ResolvedAt IS NULL', [$choir]),
]);
