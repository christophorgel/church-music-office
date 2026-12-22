<?php
/**
 * api/todo-attachments.php — Anhänge an To-do-Aufgaben + Druckangaben (04.10.2026, Migration 162).
 *   GET  ?todos=1,2,3          → { "<todoId>": [attachment, …] }   (nur sichtbare Aufgaben)
 *   GET  ?open=<id>            → Datei öffnen (Mappe: neueste ServiceScores-Fassung, Archiv: download.php, Upload: Datei)
 *   GET  ?services=1           → kommende Dienste (heute … +60 Tage) mit den vorhandenen Mappen je Rolle
 *   GET  ?worksearch=<text>    → Archiv-Werke (Titel) · ?workfiles=<WorkID> → Dateien eines Werks
 *   POST JSON { action:'add', todo, kind:'package'|'work', dienst, role, work, file, copies, duplex, staple, color, booklet }
 *   POST multipart action=upload, todo, file, copies …   → eigene Datei (max. 8 MB, PHP-Grenze)
 *   POST JSON { action:'update', id, copies, duplex, staple, color, booklet }   → Druckangaben ändern
 *   POST JSON { action:'delete', id }
 * Sehen: wer die Aufgabe sieht (Admin, Ersteller, Zugewiesener). Ändern: Admin oder Ersteller.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); header('Content-Type: application/json'); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
$me = $_SESSION['user'];
session_write_close();
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/env-loader.php';
$pdo = getDB();
$uid = (int)($me['id'] ?? 0);
$isAdmin = !empty($me['permissions']['Admin']);

function taOut(array $d): never { header('Content-Type: application/json; charset=UTF-8'); echo json_encode($d); exit; }
function taFail(string $msg, int $code = 400): never { http_response_code($code); taOut(['error' => $msg]); }
function taDir(): string { return church_uploads_dir() . '/todo-files'; }

const TA_ROLES = ['choir' => 'Choir folder', 'organist' => 'Organist folder', 'cantor' => 'Cantor folder',
    'oneanddone' => 'One & Done folder', 'all' => 'Full folder'];

/** Erlaubte Upload-Typen: Endung → MIME-Typen, die finfo dafür melden darf. Kein HTML/SVG/XML (laufen als Seite). */
const TA_UPLOAD_TYPES = [
    'pdf'  => ['application/pdf'],
    'png'  => ['image/png'], 'jpg' => ['image/jpeg'], 'jpeg' => ['image/jpeg'], 'webp' => ['image/webp'], 'gif' => ['image/gif'],
    'txt'  => ['text/plain'], 'rtf' => ['application/rtf', 'text/rtf', 'text/plain'],
    'doc'  => ['application/msword', 'application/CDFV2', 'application/x-ole-storage'],
    'docx' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
    'xls'  => ['application/vnd.ms-excel', 'application/CDFV2', 'application/x-ole-storage'],
    'xlsx' => ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'],
    'zip'  => ['application/zip'],
];

/** Aufgabe + Rechte: ['row'=>…, 'view'=>bool, 'edit'=>bool] */
function taTodo(PDO $pdo, int $id, int $uid, bool $isAdmin): array {
    $st = $pdo->prepare("SELECT id, Owner, AssignedTo FROM ToDo WHERE id = ?");
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r) return ['row' => null, 'view' => false, 'edit' => false];
    $edit = $isAdmin || (int)$r['Owner'] === $uid;
    $view = $edit || (int)$r['AssignedTo'] === $uid;
    if (!$view && (int)$r['AssignedTo'] > 0) {   // mitlesen (Benutzer.TodoWatch, Migration 166)
        $st = $pdo->prepare("SELECT TodoWatch FROM Benutzer WHERE id = ?");
        $st->execute([$uid]);
        $view = in_array((int)$r['AssignedTo'], array_map('intval', explode(',', (string)$st->fetchColumn())), true);
    }
    return ['row' => $r, 'view' => $view, 'edit' => $edit];
}

function taServiceLabel(array $d): string {
    $when = church_format_day((string)$d['Datum'], 'D M j') . ($d['Uhrzeit'] ? ', ' . substr((string)$d['Uhrzeit'], 0, 5) : '');
    $t = trim((string)($d['Feast'] ?? ''));
    return $when . ($t !== '' ? ' · ' . $t : '');
}

/** Anhänge zu Aufgaben, aufbereitet für die Anzeige */
function taList(PDO $pdo, array $todoIds): array {
    if (!$todoIds) return [];
    $in = implode(',', array_map('intval', $todoIds));
    $rows = $pdo->query("SELECT a.*, d.Datum, d.Uhrzeit, d.Feast, w.Title AS WorkTitle,
            (SELECT s.id FROM ServiceScores s WHERE s.DiensteID = a.DienstID AND s.Role = a.Role ORDER BY s.id DESC LIMIT 1) AS ScoreID
        FROM TodoAttachments a LEFT JOIN Dienste d ON d.id = a.DienstID LEFT JOIN Works w ON w.id = a.WorkID
        WHERE a.TodoID IN ($in) ORDER BY a.id")->fetchAll();
    $out = [];
    foreach ($rows as $a) {
        if ($a['Kind'] === 'package') {
            $label = (TA_ROLES[$a['Role']] ?? 'Folder') . ' · ' . ($a['Datum'] ? taServiceLabel($a) : 'service deleted');
            $ready = (bool)$a['ScoreID'];
        } elseif ($a['Kind'] === 'work') {
            $label = ($a['WorkTitle'] ?: 'Work #' . $a['WorkID']) . ($a['FileName'] ? ' · ' . $a['FileName'] : '');
            $ready = true;
        } else {
            $label = (string)$a['FileName'];
            $ready = $a['StoredName'] && is_file(taDir() . '/' . $a['StoredName']);
        }
        $out[(string)$a['TodoID']][] = [
            'id' => (int)$a['id'], 'kind' => $a['Kind'], 'label' => $label, 'ready' => $ready,
            'dienst' => $a['Kind'] === 'package' && $a['Datum'] ? (int)$a['DienstID'] : null, 'role' => $a['Kind'] === 'package' ? $a['Role'] : null,
            'copies' => $a['Copies'] !== null ? (int)$a['Copies'] : null,
            'duplex' => (bool)$a['Duplex'], 'staple' => (bool)$a['Staple'], 'color' => (bool)$a['Color'], 'booklet' => (bool)$a['Booklet'],
        ];
    }
    return $out;
}

/** Anhänge gelöschter Aufgaben aufräumen (inkl. hochgeladener Dateien) */
function taCleanup(PDO $pdo): void {
    $orphans = $pdo->query("SELECT a.id, a.StoredName FROM TodoAttachments a LEFT JOIN ToDo t ON t.id = a.TodoID WHERE t.id IS NULL")->fetchAll();
    foreach ($orphans as $o) {
        if ($o['StoredName']) @unlink(taDir() . '/' . basename((string)$o['StoredName']));
        $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([(int)$o['id']]);
    }
}

function taPrintFields(array $in): array {
    $c = (int)($in['copies'] ?? 0);
    return [$c > 0 ? min($c, 9999) : null, !empty($in['duplex']) ? 1 : 0, !empty($in['staple']) ? 1 : 0,
        !empty($in['color']) ? 1 : 0, !empty($in['booklet']) ? 1 : 0];
}

// ─────────────── POST ───────────────
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $isUpload = str_starts_with((string)($_SERVER['CONTENT_TYPE'] ?? ''), 'multipart/');
    $in = $isUpload ? $_POST : (json_decode(file_get_contents('php://input'), true) ?: []);
    $action = (string)($in['action'] ?? '');
    $now = church_utc_stamp();

    if ($action === 'update') {
        $st = $pdo->prepare("SELECT TodoID FROM TodoAttachments WHERE id = ?");
        $st->execute([(int)($in['id'] ?? 0)]);
        $tid = (int)$st->fetchColumn();
        if (!$tid || !taTodo($pdo, $tid, $uid, $isAdmin)['edit']) taFail('Not allowed', 403);
        $pdo->prepare("UPDATE TodoAttachments SET Copies = ?, Duplex = ?, Staple = ?, Color = ?, Booklet = ? WHERE id = ?")
            ->execute([...taPrintFields($in), (int)$in['id']]);
        taOut(['ok' => true]);
    }
    if ($action === 'delete') {
        $st = $pdo->prepare("SELECT * FROM TodoAttachments WHERE id = ?");
        $st->execute([(int)($in['id'] ?? 0)]);
        $a = $st->fetch() ?: taFail('Not found', 404);
        if (!taTodo($pdo, (int)$a['TodoID'], $uid, $isAdmin)['edit']) taFail('Not allowed', 403);
        if ($a['StoredName']) @unlink(taDir() . '/' . basename((string)$a['StoredName']));
        $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([(int)$a['id']]);
        taOut(['ok' => true]);
    }

    $todo = (int)($in['todo'] ?? 0);
    if (!taTodo($pdo, $todo, $uid, $isAdmin)['edit']) taFail('Not allowed', 403);
    [$copies, $duplex, $staple, $color, $booklet] = taPrintFields($in);
    $ins = $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, DienstID, Role, WorkID, FileName, StoredName, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");

    if ($action === 'upload') {
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) taFail(($f['error'] ?? 0) === UPLOAD_ERR_INI_SIZE ? 'File too large (max 8 MB)' : 'Upload failed');
        $name = preg_replace('/[^\w\-. ()]+/u', '_', basename((string)$f['name'])) ?: 'file';
        // Nur Dokument- und Bildtypen, Endung UND erkannter Inhalt (wie api/reimbursement-receipts.php).
        // Ohne diese Prüfung ließ sich eine .html hochladen, die beim Öffnen in der App-Origin lief
        // (Sicherheitsaudit H-2, 18.10.2026).
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!isset(TA_UPLOAD_TYPES[$ext])) taFail('File type not allowed. Please upload PDF, Word, Excel, text or an image.');
        $detected = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: '';
        if (!in_array($detected, TA_UPLOAD_TYPES[$ext], true)) taFail('The file content does not match its type (' . $detected . ').');
        if (!is_dir(taDir())) @mkdir(taDir(), 0775, true);
        $stored = bin2hex(random_bytes(8)) . '-' . $name;
        if (!move_uploaded_file($f['tmp_name'], taDir() . '/' . $stored)) taFail('Could not store the file', 500);
        $ins->execute([$todo, 'upload', null, null, null, $name, $stored, $copies, $duplex, $staple, $color, $booklet, $now, $uid]);
        taOut(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
    }
    if ($action !== 'add') taFail('Unknown action');
    $kind = (string)($in['kind'] ?? '');
    if ($kind === 'package') {
        $dienst = (int)($in['dienst'] ?? 0); $role = (string)($in['role'] ?? '');
        if ($dienst <= 0 || !isset(TA_ROLES[$role])) taFail('Service and folder required');
        $ins->execute([$todo, 'package', $dienst, $role, null, null, null, $copies, $duplex, $staple, $color, $booklet, $now, $uid]);
    } elseif ($kind === 'work') {
        $work = (int)($in['work'] ?? 0); $file = basename((string)($in['file'] ?? ''));
        if ($work <= 0 || $file === '') taFail('Work and file required');
        $ins->execute([$todo, 'work', null, null, $work, $file, null, $copies, $duplex, $staple, $color, $booklet, $now, $uid]);
    } else taFail('Unknown kind');
    taOut(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
}

// ─────────────── GET ───────────────
if (isset($_GET['open'])) {
    $st = $pdo->prepare("SELECT * FROM TodoAttachments WHERE id = ?");
    $st->execute([(int)$_GET['open']]);
    $a = $st->fetch();
    if (!$a || !taTodo($pdo, (int)$a['TodoID'], $uid, $isAdmin)['view']) { http_response_code(404); exit('Not found'); }
    if ($a['Kind'] === 'package') {
        $st = $pdo->prepare("SELECT id FROM ServiceScores WHERE DiensteID = ? AND Role = ? ORDER BY id DESC LIMIT 1");
        $st->execute([(int)$a['DienstID'], (string)$a['Role']]);
        $sid = (int)$st->fetchColumn();
        if (!$sid) { http_response_code(404); header('Content-Type: text/plain; charset=UTF-8'); exit('This folder has not been generated yet. Please ask the music director.'); }
        header('Location: /api/occasion-files.php?action=score&id=' . $sid);
        exit;
    }
    if ($a['Kind'] === 'work') {
        header('Location: /src/server/download.php?' . http_build_query(['worksId' => (int)$a['WorkID'], 'file' => (string)$a['FileName']]));
        exit;
    }
    $path = taDir() . '/' . basename((string)$a['StoredName']);
    if (!is_file($path)) { http_response_code(404); exit('File missing'); }
    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($path) ?: 'application/octet-stream';
    // Nur PDF und Bilder im Fenster; alles andere als Download (nie als Seite in der App-Origin).
    $inline = in_array($mime, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'], true);
    header('Content-Type: ' . $mime);
    header('X-Content-Type-Options: nosniff');
    header('Content-Length: ' . filesize($path));
    header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . str_replace(['"', "\r", "\n"], '', (string)$a['FileName']) . '"');
    readfile($path);
    exit;
}

if (isset($_GET['todos'])) {
    taCleanup($pdo);
    $ids = array_filter(array_map('intval', explode(',', (string)$_GET['todos'])));
    $visible = array_values(array_filter($ids, fn($id) => taTodo($pdo, $id, $uid, $isAdmin)['view']));
    taOut(taList($pdo, $visible));
}

if (!empty($_GET['services'])) {
    $from = church_today(); $to = church_today('+60 days');
    $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, GROUP_CONCAT(DISTINCT s.Role) AS Roles
        FROM Dienste d LEFT JOIN ServiceScores s ON s.DiensteID = d.id
        WHERE d.Datum BETWEEN ? AND ? AND d.Auswahl NOT IN (5, 6)
        GROUP BY d.id ORDER BY d.Datum, d.Uhrzeit");
    $st->execute([$from, $to]);
    taOut(['roles' => TA_ROLES, 'services' => array_map(fn($d) => [
        'id' => (int)$d['id'], 'date' => $d['Datum'], 'label' => taServiceLabel($d),
        'ready' => array_values(array_filter(explode(',', (string)$d['Roles']))),
    ], $st->fetchAll())]);
}

if (isset($_GET['worksearch'])) {
    $q = trim((string)$_GET['worksearch']);
    if (mb_strlen($q) < 2) taOut(['works' => []]);
    $st = $pdo->prepare("SELECT w.id, w.Title, TRIM(CONCAT(COALESCE(c.FirstName, ''), ' ', COALESCE(c.LastName, ''))) AS Composer
        FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
        WHERE w.Title LIKE ? AND EXISTS (SELECT 1 FROM Files f WHERE f.WorksID = w.id) ORDER BY w.Title LIMIT 25");
    $st->execute(['%' . $q . '%']);
    taOut(['works' => array_map(fn($w) => ['id' => (int)$w['id'], 'title' => $w['Title'], 'composer' => $w['Composer']], $st->fetchAll())]);
}

if (isset($_GET['workfiles'])) {
    // download.php erwartet den Dateinamen aus FilePath (wie makeAutomationDownloadUrl).
    // Vorrang zum Drucken (04.10.2026): Octavo → Piano/Organ → Full Score → Rest; die erste ist vorausgewählt.
    $st = $pdo->prepare("SELECT COALESCE(NULLIF(f.FilePath, ''), f.FileName) AS path, COALESCE(t.Type, '') AS type FROM Files f
        LEFT JOIN FileTypes t ON t.id = f.FileTypes WHERE f.WorksID = ?
        ORDER BY CASE f.FileTypes WHEN 2 THEN 0 WHEN 5 THEN 1 WHEN 6 THEN 2 ELSE 3 END, f.FileName");
    $st->execute([(int)$_GET['workfiles']]);
    $files = []; $seen = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $name = basename((string)$f['path']);
        if ($name === '' || isset($seen[$name])) continue;
        $seen[$name] = true;
        $files[] = ['file' => $name, 'type' => $f['type']];
    }
    taOut(['files' => $files]);
}

taFail('Unknown request');
