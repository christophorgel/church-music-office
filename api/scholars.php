<?php
/**
 * api/scholars.php — Menü „Scholars" (seit 10.10.2026): Choral Scholars der Gemeinde.
 * Nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php — wie Concerts und Patrons).
 *
 * GET  ?action=list[&season=][&archived=1]   → Scholars der Saison mit Unterricht, Dokumenten, Checklisten-Stand (+ Stammdaten)
 * GET  ?action=get&id=                       → Scholar + Unterricht + Dokumente + Checkliste + Verlauf
 * GET  ?action=lessons&season=               → alle Unterrichtseinheiten einer Saison (Bereich „Lessons")
 * GET  ?action=config                        → Programmtext, Einstellungen, Mail-Vorlagen, Checkliste (+ Kirchen-Variablen, Standardwerte)
 * GET  ?action=users&q=                      → Benutzer suchen (Verknüpfen mit einem vorhandenen Konto)
 * GET  ?action=upcoming                      → Dashboard-Karte: Scholars der laufenden Saison mit offenen Punkten
 * GET  ?action=doc&id=[&download=1]          → Datei ausliefern
 * POST multipart action=upload, id, kind, file[, note]  → Datei ablegen (application / recommendation / signed / other)
 * POST JSON {action: save|status|archive|delete|checklist|note|lesson_save|lesson_delete|doc_delete|store_pdf|email|
 *                    link_user|create_user|paid|config_save, …}
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/scholars-lib.php';

// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben ($_SESSION bleibt lesbar, nur die Sperre fällt)
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage scholars', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$userId = (int)($user['id'] ?? 0);
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ''));
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

function schOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function schFail(string $msg, int $code = 400): never { schOut(['error' => $msg], $code); }

function schRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT s.*, CONCAT(u.Vorname, ' ', u.Nachname) AS UserName, u.Email AS UserEmail, u.FamilyEmail AS UserFamilyEmail, v.Label AS VoiceLabel
                           FROM Scholars s LEFT JOIN Benutzer u ON u.id = s.UserID LEFT JOIN VoiceParts v ON v.id = s.VoiceID WHERE s.id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: schFail('Scholar not found', 404);
}

function schVoices(PDO $pdo): array {
    $out = [];
    foreach ($pdo->query("SELECT id, Label, Voice FROM VoiceParts ORDER BY SortOrder, id") as $v) $out[] = ['id' => (int)$v['id'], 'label' => $v['Label'], 'name' => $v['Voice']];
    return $out;
}

function schChoirs(PDO $pdo): array {
    $out = [];
    foreach ($pdo->query("SELECT id, Name FROM Choirs WHERE GroupType = 'choir' OR GroupType IS NULL ORDER BY Name") as $c) $out[] = ['id' => (int)$c['id'], 'name' => $c['Name']];
    return $out;
}

function schSeasons(PDO $pdo): array {
    $seasons = [schSeasonOf(schToday()) => true];
    foreach ($pdo->query("SELECT DISTINCT Season FROM Scholars") as $r) if (schSeasonValid((string)$r['Season'])) $seasons[$r['Season']] = true;
    krsort($seasons);
    return array_keys($seasons);
}

function schPickSeason(PDO $pdo, string $want): array {
    $seasons = schSeasons($pdo);
    if ($want === '' || !schSeasonValid($want)) $want = schSeasonOf(schToday());
    if (!in_array($want, $seasons, true)) { $seasons[] = $want; rsort($seasons); }
    return [$want, $seasons];
}

function schStatics(PDO $pdo, array $cfg): array {
    return ['programs' => SCH_PROGRAMS, 'statuses' => SCH_STATUSES, 'lessonKinds' => SCH_LESSON_KINDS, 'docKinds' => SCH_DOC_KINDS, 'voices' => schVoices($pdo),
            'settings' => $cfg['settings'], 'church' => schChurchVars($pdo, $cfg['settings']), 'today' => schToday(), 'checklistTotal' => count($cfg['checklist'])];
}

/** Unterricht je Scholar: Anzahl, Minuten, letzter Termin. */
function schLessonTotals(PDO $pdo, array $ids): array {
    if (!$ids) return [];
    $out = [];
    foreach ($pdo->query("SELECT ScholarID, COUNT(*) n, SUM(Minutes) m, MAX(Day) last FROM ScholarLessons WHERE ScholarID IN (" . implode(',', array_map('intval', $ids)) . ") GROUP BY ScholarID") as $r)
        $out[(int)$r['ScholarID']] = ['count' => (int)$r['n'], 'minutes' => (int)$r['m'], 'last' => $r['last']];
    return $out;
}

function schDocCounts(PDO $pdo, array $ids): array {
    if (!$ids) return [];
    $out = [];
    foreach ($pdo->query("SELECT ScholarID, Kind, COUNT(*) n FROM ScholarDocuments WHERE ScholarID IN (" . implode(',', array_map('intval', $ids)) . ") GROUP BY ScholarID, Kind") as $r)
        $out[(int)$r['ScholarID']][$r['Kind']] = (int)$r['n'];
    return $out;
}

function schLessonsOf(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM ScholarLessons WHERE ScholarID = ? ORDER BY Day DESC, id DESC");
    $st->execute([$id]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function schDocsOf(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT id, Kind, OrigName, Mime, Size, Note, created_at, created_by FROM ScholarDocuments WHERE ScholarID = ? ORDER BY id DESC");
    $st->execute([$id]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function schActivityOf(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT id, Kind, Subject, Body, created_at, created_by FROM ScholarActivity WHERE ScholarID = ? ORDER BY id DESC LIMIT 200");
    $st->execute([$id]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/** Vollständige Antwort für das Fenster. */
function schDetail(PDO $pdo, int $id, array $cfg): array {
    $p = schRow($pdo, $id);
    return ['scholar' => $p + ['Name' => schName($p)], 'lessons' => schLessonsOf($pdo, $id), 'documents' => schDocsOf($pdo, $id),
            'checklist' => schChecklist($p, $cfg['checklist']), 'activity' => schActivityOf($pdo, $id)] + schStatics($pdo, $cfg);
}

/** Eingaben bereinigen; $create = Pflichtfelder prüfen. */
function schCleanScholar(array $in, array $cfg): array {
    $p = [];
    foreach (SCH_FIELDS as $k => $max) {
        if (!array_key_exists($k, $in)) continue;
        $v = $in[$k];
        if ($k === 'VoiceID') { $p[$k] = (int)$v ?: null; continue; }
        if ($k === 'StipendAmount') { $v = trim((string)$v); if ($v === '') { $p[$k] = null; continue; } $n = (float)str_replace(['$', ','], '', $v); if ($n < 0 || $n > 100000) schFail('Please check the stipend amount'); $p[$k] = round($n, 2); continue; }
        if ($max === 10) { $p[$k] = schDateIso($v); continue; }
        if ($k === 'AuditionAt') { $p[$k] = schDateTimeIso($v); continue; }
        $v = trim((string)$v);
        if (in_array($k, ['Email', 'ChoralTeacherEmail'], true) && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) schFail('Invalid email address');
        if ($k === 'ParentEmails' && $v !== '' && !schEmails($v)) schFail('Please enter valid parent email addresses (comma-separated)');
        if ($k === 'Program' && !isset(SCH_PROGRAMS[$v])) $v = 'choral';
        if ($k === 'Season' && !schSeasonValid($v)) schFail('Season must look like 2026-27');
        if ($k === 'State') $v = strtoupper($v);
        $p[$k] = mb_substr($v, 0, $max);
        if ($p[$k] === '' && !in_array($k, ['FirstName', 'LastName', 'Program', 'Season'], true)) $p[$k] = null;
    }
    return $p;
}

$cfg = schConfig($pdo);
$in = [];
if ($method === 'POST' && !$action) {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
}

try {
    // ------------------------------------------------------------ GET
    if ($method === 'GET') {
        switch ($action) {
            case 'list': {
                [$season, $seasons] = schPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $archived = !empty($_GET['archived']) ? 1 : 0;
                $st = $pdo->prepare("SELECT s.*, CONCAT(u.Vorname, ' ', u.Nachname) AS UserName, v.Label AS VoiceLabel FROM Scholars s LEFT JOIN Benutzer u ON u.id = s.UserID LEFT JOIN VoiceParts v ON v.id = s.VoiceID
                                       WHERE s.Season = ? AND s.Archived = ? ORDER BY FIELD(s.Status, 'active', 'offered', 'audition', 'applied', 'completed', 'declined', 'withdrawn'), s.LastName, s.FirstName");
                $st->execute([$season, $archived]);
                $rows = $st->fetchAll(PDO::FETCH_ASSOC);
                $ids = array_map(fn($r) => (int)$r['id'], $rows);
                $les = schLessonTotals($pdo, $ids); $docs = schDocCounts($pdo, $ids);
                $out = [];
                foreach ($rows as $r) {
                    $cl = schChecklist($r, $cfg['checklist']);
                    $out[] = array_diff_key($r, ['Notes' => 1, 'Checklist' => 1, 'ExperienceHS' => 1, 'ExperiencePrior' => 1, 'Study' => 1, 'Comments' => 1, 'AuditionNotes' => 1])
                        + ['Name' => schName($r), 'Lessons' => $les[(int)$r['id']] ?? ['count' => 0, 'minutes' => 0, 'last' => null], 'Docs' => $docs[(int)$r['id']] ?? [],
                           'ChecklistDone' => $cl['done'], 'ChecklistTotal' => $cl['total']];
                }
                $c = $pdo->prepare("SELECT SUM(Archived = 0) AS active, SUM(Archived = 1) AS archived FROM Scholars WHERE Season = ?");
                $c->execute([$season]);
                $counts = $c->fetch(PDO::FETCH_ASSOC);
                schOut(['scholars' => $out, 'counts' => ['active' => (int)$counts['active'], 'archived' => (int)$counts['archived']], 'season' => $season, 'seasons' => $seasons] + schStatics($pdo, $cfg));
            }
            case 'get': schOut(schDetail($pdo, (int)($_GET['id'] ?? 0), $cfg));
            case 'lessons': {
                [$season, $seasons] = schPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $st = $pdo->prepare("SELECT l.*, s.FirstName, s.LastName, s.Program, s.Status FROM ScholarLessons l JOIN Scholars s ON s.id = l.ScholarID WHERE s.Season = ? AND s.Archived = 0 ORDER BY l.Day DESC, l.id DESC");
                $st->execute([$season]);
                $rows = array_map(fn($l) => $l + ['Name' => schName($l)], $st->fetchAll(PDO::FETCH_ASSOC));
                $sc = $pdo->prepare("SELECT id, FirstName, LastName, Program, Status, StartDate, EndDate, Instruction FROM Scholars WHERE Season = ? AND Archived = 0 AND Status IN ('active', 'offered', 'completed') ORDER BY LastName, FirstName");
                $sc->execute([$season]);
                $scholars = array_map(fn($s) => $s + ['Name' => schName($s)], $sc->fetchAll(PDO::FETCH_ASSOC));
                schOut(['lessons' => $rows, 'scholars' => $scholars, 'season' => $season, 'seasons' => $seasons] + schStatics($pdo, $cfg));
            }
            case 'config': schOut($cfg + ['church' => schChurchVars($pdo, $cfg['settings']), 'templateKeys' => SCH_TEMPLATE_KEYS, 'choirs' => schChoirs($pdo), 'voices' => schVoices($pdo),
                                           'defaults' => ['program' => schDefaultProgram(), 'settings' => schDefaultSettings(), 'templates' => schDefaultTemplates(), 'checklist' => schDefaultChecklist()]]);
            case 'users': {
                $q = trim((string)($_GET['q'] ?? ''));
                if (mb_strlen($q) < 2) schOut(['users' => []]);
                $st = $pdo->prepare("SELECT id, Vorname, Nachname, Email, Chor, VoiceID FROM Benutzer WHERE Aktiv = 1 AND (Vorname LIKE ? OR Nachname LIKE ? OR Email LIKE ? OR CONCAT(Vorname, ' ', Nachname) LIKE ?) ORDER BY Nachname, Vorname LIMIT 15");
                $like = '%' . $q . '%';
                $st->execute([$like, $like, $like, $like]);
                schOut(['users' => array_map(fn($u) => ['id' => (int)$u['id'], 'name' => trim($u['Vorname'] . ' ' . $u['Nachname']), 'email' => $u['Email'], 'choir' => (int)$u['Chor'] === 1, 'voiceId' => (int)$u['VoiceID']], $st->fetchAll(PDO::FETCH_ASSOC))]);
            }
            case 'upcoming': {
                $season = schSeasonOf(schToday());
                $st = $pdo->prepare("SELECT * FROM Scholars WHERE Season = ? AND Archived = 0 AND Status IN ('applied', 'audition', 'offered', 'active') ORDER BY FIELD(Status, 'active', 'offered', 'audition', 'applied'), LastName");
                $st->execute([$season]);
                $rows = $st->fetchAll(PDO::FETCH_ASSOC);
                $les = schLessonTotals($pdo, array_map(fn($r) => (int)$r['id'], $rows));
                $out = [];
                foreach ($rows as $r) {
                    $cl = schChecklist($r, $cfg['checklist']);
                    $open = [];
                    if ($r['Status'] === 'applied') $open[] = 'audition to arrange';
                    if ($r['Status'] === 'audition' && $r['AuditionAt']) $open[] = 'audition ' . church_format_wall((string)$r['AuditionAt'], 'n/j');
                    if (in_array($r['Status'], ['offered', 'active'], true) && !$r['AgreementReceivedAt']) $open[] = $r['AgreementSentAt'] ? 'agreement not signed yet' : 'program description not sent';
                    if ($r['Status'] === 'active' && !$r['UserID']) $open[] = 'not in the choir yet';
                    if ($cl['done'] < $cl['total']) $open[] = ($cl['total'] - $cl['done']) . ' checklist items';
                    $l = $les[(int)$r['id']] ?? null;
                    $out[] = ['id' => (int)$r['id'], 'Name' => schName($r), 'Program' => SCH_PROGRAMS[$r['Program']] ?? $r['Program'], 'Status' => $r['Status'], 'StatusLabel' => SCH_STATUSES[$r['Status']] ?? $r['Status'],
                              'open' => $open, 'lessons' => $l['count'] ?? 0, 'lastLesson' => $l['last'] ?? null];
                }
                schOut(['scholars' => $out, 'season' => schSeasonLabel($season)]);
            }
            case 'doc': {
                $st = $pdo->prepare("SELECT * FROM ScholarDocuments WHERE id = ?");
                $st->execute([(int)($_GET['id'] ?? 0)]);
                $doc = $st->fetch(PDO::FETCH_ASSOC) ?: schFail('Document not found', 404);
                $path = schDir((int)$doc['ScholarID']) . '/' . basename((string)$doc['StoredName']);
                if (!is_file($path)) schFail('File missing', 404);
                header_remove('Content-Type');
                $mime = $doc['Mime'] ?: 'application/octet-stream';
                header('Content-Type: ' . $mime);
                header('X-Content-Type-Options: nosniff');
                header('X-Frame-Options: SAMEORIGIN');
                $name = preg_replace('/[^\w.\- ()]+/u', '_', (string)$doc['OrigName']) ?: 'document';
                $inline = empty($_GET['download']) && in_array($mime, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain'], true);
                header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . $name . '"');
                header('Content-Length: ' . filesize($path));
                readfile($path);
                exit;
            }
            default: schFail('Unknown action', 404);
        }
    }

    // ------------------------------------------------------------ POST multipart (Upload)
    if ($action === 'upload') {
        $id = (int)($_POST['id'] ?? 0);
        $p = schRow($pdo, $id);
        $kind = isset(SCH_DOC_KINDS[$_POST['kind'] ?? '']) ? $_POST['kind'] : 'other';
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) schFail('No file received' . (isset($f['error']) && $f['error'] === UPLOAD_ERR_INI_SIZE ? ' (larger than the server limit)' : ''));
        if ($f['size'] > 20 * 1024 * 1024) schFail('File larger than 20 MB');
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        if (!isset(SCH_UPLOAD_EXT[$ext])) schFail('Please upload PDF, Word, text or an image');
        if (!church_upload_content_matches($f['tmp_name'], $ext)) schFail('The file content does not match its type');
        $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], schDir($id) . '/' . $stored)) schFail('File could not be stored', 500);
        $pdo->prepare("INSERT INTO ScholarDocuments (ScholarID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            ->execute([$id, $kind, $stored, mb_substr((string)$f['name'], 0, 255), SCH_UPLOAD_EXT[$ext], (int)$f['size'], mb_substr(trim((string)($_POST['note'] ?? '')), 0, 255) ?: null, schNow(), $login]);
        $docId = (int)$pdo->lastInsertId();
        if ($kind === 'signed' && !$p['AgreementReceivedAt']) $pdo->prepare("UPDATE Scholars SET AgreementReceivedAt = ? WHERE id = ?")->execute([schNow(), $id]);
        if ($kind === 'application' && !$p['AppliedAt']) $pdo->prepare("UPDATE Scholars SET AppliedAt = ? WHERE id = ?")->execute([schToday(), $id]);
        schLog($pdo, $id, 'document', SCH_DOC_KINDS[$kind] . ' uploaded: ' . $f['name'], null, $login);
        schOut(['ok' => true, 'id' => $docId]);
    }

    // ------------------------------------------------------------ POST JSON
    $id = (int)($in['id'] ?? 0);
    switch ($action) {
        case 'save': {
            $p = schCleanScholar(is_array($in['scholar'] ?? null) ? $in['scholar'] : [], $cfg);
            if ($id) {
                $cur = schRow($pdo, $id);
                $merged = array_merge($cur, $p);
                if (trim($merged['FirstName'] . $merged['LastName']) === '') schFail('Please enter a name');
                if ($p) {
                    $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($p)));
                    $pdo->prepare("UPDATE Scholars SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($p), schNow(), $login, $id]);
                }
            } else {
                if (trim(($p['FirstName'] ?? '') . ($p['LastName'] ?? '')) === '') schFail('Please enter a name');
                $p += ['Program' => 'choral', 'Season' => schSeasonOf(schToday()), 'AppliedAt' => schToday(), 'StipendAmount' => $cfg['settings']['stipend']];
                $p['Status'] = isset(SCH_STATUSES[(string)($in['status'] ?? '')]) ? (string)$in['status'] : 'applied';
                $cols = array_keys($p);
                $pdo->prepare("INSERT INTO Scholars (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . rtrim(str_repeat('?, ', count($cols)), ', ') . ", ?, ?)")
                    ->execute([...array_values($p), schNow(), $login]);
                $id = (int)$pdo->lastInsertId();
                schLog($pdo, $id, 'status', 'Added as ' . SCH_STATUSES[$p['Status']], null, $login);
            }
            $row = schRow($pdo, $id);
            schOut(['ok' => true, 'id' => $id, 'scholar' => $row + ['Name' => schName($row)]]);
        }
        case 'status': {
            $p = schRow($pdo, $id);
            $s = (string)($in['status'] ?? '');
            if (!isset(SCH_STATUSES[$s])) schFail('Unknown status');
            $set = ['Status' => $s];
            if ($s === 'active' && !$p['StartDate']) $set['StartDate'] = schToday();
            if ($s === 'completed' && !$p['EndDate']) $set['EndDate'] = schToday();
            $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
            $pdo->prepare("UPDATE Scholars SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($set), schNow(), $login, $id]);
            schLog($pdo, $id, 'status', SCH_STATUSES[$p['Status']] . ' → ' . SCH_STATUSES[$s], null, $login);
            schOut(['ok' => true, 'status' => $s]);
        }
        case 'archive': {
            schRow($pdo, $id);
            $pdo->prepare("UPDATE Scholars SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, schNow(), $login, $id]);
            schOut(['ok' => true]);
        }
        case 'delete': {
            schRow($pdo, $id);
            foreach (glob(schDir($id) . '/*') ?: [] as $f) @unlink($f);
            @rmdir(schDir($id));
            foreach (['ScholarLessons', 'ScholarDocuments', 'ScholarActivity'] as $t) $pdo->prepare("DELETE FROM $t WHERE ScholarID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM Scholars WHERE id = ?")->execute([$id]);
            schOut(['ok' => true]);
        }
        case 'checklist': {
            $p = schRow($pdo, $id);
            $key = (string)($in['key'] ?? '');
            $tpl = null;
            foreach ($cfg['checklist'] as $t) if ($t['key'] === $key) $tpl = $t;
            if (!$tpl) schFail('Unknown checklist item');
            $saved = json_decode((string)$p['Checklist'], true) ?: [];
            $row = (array)($saved[$key] ?? []);
            if (array_key_exists('comment', $in)) $row['comment'] = mb_substr(trim((string)$in['comment']), 0, 500);
            if (array_key_exists('done', $in)) {
                $done = !empty($in['done']);
                if ($tpl['auto']) {
                    $col = SCH_AUTO_ITEMS[$key];
                    if ($col === 'UserID') schFail('This item is ticked by adding the scholar to the choir (Enrollment)');
                    $val = $done ? ($col === 'StipendPaidAt' ? schToday() : schNow()) : null;
                    $pdo->prepare("UPDATE Scholars SET `$col` = ? WHERE id = ?")->execute([$val, $id]);
                } else {
                    $row['done'] = $done; $row['by'] = $login; $row['at'] = schNow();
                }
                schLog($pdo, $id, 'checklist', ($done ? '✓ ' : '○ ') . $tpl['label'], null, $login);
            }
            $saved[$key] = $row;
            $pdo->prepare("UPDATE Scholars SET Checklist = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([json_encode($saved, JSON_UNESCAPED_UNICODE), schNow(), $login, $id]);
            schOut(['ok' => true, 'checklist' => schChecklist(schRow($pdo, $id), $cfg['checklist'])]);
        }
        case 'note': {
            schRow($pdo, $id);
            $text = trim((string)($in['text'] ?? ''));
            if ($text === '') schFail('Nothing to add');
            schLog($pdo, $id, 'note', null, mb_substr($text, 0, 5000), $login);
            schOut(['ok' => true]);
        }
        case 'lesson_save': {
            $lid = (int)($in['lessonId'] ?? 0);
            $l = (array)($in['lesson'] ?? []);
            $day = schDateIso($l['Day'] ?? '') ?: schFail('Please enter the lesson date');
            $minutes = max(5, min(240, (int)($l['Minutes'] ?? $cfg['settings']['lessonMinutes'])));
            $kind = isset(SCH_LESSON_KINDS[$l['Kind'] ?? '']) ? $l['Kind'] : 'other';
            $teacher = mb_substr(trim((string)($l['Teacher'] ?? '')), 0, 120) ?: null;
            $note = mb_substr(trim((string)($l['Note'] ?? '')), 0, 255) ?: null;
            if ($lid) {
                $st = $pdo->prepare("SELECT ScholarID FROM ScholarLessons WHERE id = ?"); $st->execute([$lid]);
                $id = (int)$st->fetchColumn() ?: schFail('Lesson not found', 404);
                $pdo->prepare("UPDATE ScholarLessons SET Day = ?, Minutes = ?, Kind = ?, Teacher = ?, Note = ? WHERE id = ?")->execute([$day, $minutes, $kind, $teacher, $note, $lid]);
            } else {
                schRow($pdo, $id);
                $pdo->prepare("INSERT INTO ScholarLessons (ScholarID, Day, Minutes, Kind, Teacher, Note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")->execute([$id, $day, $minutes, $kind, $teacher, $note, schNow(), $login]);
                $lid = (int)$pdo->lastInsertId();
            }
            schOut(['ok' => true, 'id' => $lid, 'scholarId' => $id, 'lessons' => schLessonsOf($pdo, $id)]);
        }
        case 'lesson_delete': {
            $lid = (int)($in['lessonId'] ?? 0);
            $st = $pdo->prepare("SELECT ScholarID FROM ScholarLessons WHERE id = ?"); $st->execute([$lid]);
            $sid = (int)$st->fetchColumn() ?: schFail('Lesson not found', 404);
            $pdo->prepare("DELETE FROM ScholarLessons WHERE id = ?")->execute([$lid]);
            schOut(['ok' => true, 'scholarId' => $sid, 'lessons' => schLessonsOf($pdo, $sid)]);
        }
        case 'doc_delete': {
            $st = $pdo->prepare("SELECT * FROM ScholarDocuments WHERE id = ? AND ScholarID = ?");
            $st->execute([(int)($in['docId'] ?? 0), $id]);
            $doc = $st->fetch(PDO::FETCH_ASSOC) ?: schFail('Document not found', 404);
            @unlink(schDir($id) . '/' . basename((string)$doc['StoredName']));
            $pdo->prepare("DELETE FROM ScholarDocuments WHERE id = ?")->execute([(int)$doc['id']]);
            schLog($pdo, $id, 'document', 'Removed: ' . $doc['OrigName'], null, $login);
            schOut(['ok' => true]);
        }
        case 'store_pdf': {
            // Erzeugtes PDF ablegen (Base64 aus dem Browser): Programmbeschreibung oder Bewerbungsformular
            schRow($pdo, $id);
            $bytes = base64_decode((string)($in['pdf'] ?? ''), true);
            if (!$bytes || strncmp($bytes, '%PDF', 4) !== 0) schFail('No PDF received');
            if (strlen($bytes) > 15 * 1024 * 1024) schFail('PDF too large');
            $kind = in_array($in['kind'] ?? '', ['description', 'application'], true) ? $in['kind'] : 'other';
            $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.pdf';
            file_put_contents(schDir($id) . '/' . $stored, $bytes);
            $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 255) ?: (SCH_DOC_KINDS[$kind] . '.pdf');
            $pdo->prepare("INSERT INTO ScholarDocuments (ScholarID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, ?, ?, ?, 'application/pdf', ?, 'Generated in the app', ?, ?)")
                ->execute([$id, $kind, $stored, $name, strlen($bytes), schNow(), $login]);
            schLog($pdo, $id, 'document', SCH_DOC_KINDS[$kind] . ' generated', null, $login);
            schOut(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
        }
        case 'email': {
            // Mail vom eigenen Google-Konto an den Scholar (und Eltern als Cc); optional das erzeugte PDF als Anhang
            $p = schRow($pdo, $id);
            $to = trim((string)($in['to'] ?? $p['Email'] ?? ''));
            if (!filter_var($to, FILTER_VALIDATE_EMAIL)) schFail('Please enter a valid email address');
            $subject = trim((string)($in['subject'] ?? ''));
            $body = trim((string)($in['body'] ?? ''));
            if ($subject === '' || $body === '') schFail('Subject and message are required');
            $cc = schEmails((string)($in['cc'] ?? ''));
            require_once __DIR__ . '/mail-helper.php';
            $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br(htmlspecialchars($body, ENT_QUOTES, 'UTF-8')) . '</div>';
            $text = $body;
            if (!empty($in['signature'])) {
                require_once __DIR__ . '/email-signature-lib.php';
                if ($sig = esForUser($pdo, $userId)) { $html .= $sig['html']; $text .= "\n\n" . $sig['text']; }
            }
            $extra = ['asUser' => $userId, 'noFamilyCopy' => true];
            if ($cc) $extra['cc'] = array_values(array_unique(array_filter($cc, fn($e) => strcasecmp($e, $to) !== 0)));
            $pdfBytes = null; $pdfName = ''; $pdfKind = in_array($in['pdfKind'] ?? '', ['description', 'application'], true) ? $in['pdfKind'] : 'other';
            if (!empty($in['pdf'])) {
                $pdfBytes = base64_decode((string)$in['pdf'], true);
                if (!$pdfBytes || strncmp($pdfBytes, '%PDF', 4) !== 0) schFail('The PDF attachment could not be read');
                $pdfName = mb_substr(trim((string)($in['pdfName'] ?? '')), 0, 200) ?: (SCH_DOC_KINDS[$pdfKind] . '.pdf');
                $extra['attachments'] = [['data' => $pdfBytes, 'name' => $pdfName, 'mime' => 'application/pdf']];
            }
            $res = sendChurchMail([$to], mb_substr($subject, 0, 200), $html, $text, $extra);
            if (empty($res['ok'])) schFail(($res['http'] ?? 0) === 403 ? $res['error'] : 'Email could not be sent: ' . ($res['error'] ?? 'unknown error'), ($res['http'] ?? 0) === 403 ? 403 : 502);
            schLog($pdo, $id, 'email', $subject . ' → ' . $to . ($cc ? ' (cc ' . implode(', ', $cc) . ')' : '') . ($pdfName ? ' (+ ' . $pdfName . ')' : ''), $body, $login);
            $set = [];
            if ($pdfBytes) {
                $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.pdf';
                file_put_contents(schDir($id) . '/' . $stored, $pdfBytes);
                $pdo->prepare("INSERT INTO ScholarDocuments (ScholarID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?)")
                    ->execute([$id, $pdfKind, $stored, $pdfName, strlen($pdfBytes), 'Sent to ' . $to, schNow(), $login]);
                if ($pdfKind === 'description') $set['AgreementSentAt'] = schNow();
            }
            $tplKey = (string)($in['template'] ?? '');
            if ($tplKey === 'received' && $p['Status'] === 'applied' && !$p['AppliedAt']) $set['AppliedAt'] = schToday();
            if ($tplKey === 'invite' && $p['Status'] === 'applied') $set['Status'] = 'audition';
            if ($tplKey === 'offer' && in_array($p['Status'], ['applied', 'audition'], true)) $set['Status'] = 'offered';
            if ($tplKey === 'decline' && in_array($p['Status'], ['applied', 'audition', 'offered'], true)) $set['Status'] = 'declined';
            if ($set) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
                $pdo->prepare("UPDATE Scholars SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($set), schNow(), $login, $id]);
                if (isset($set['Status'])) schLog($pdo, $id, 'status', SCH_STATUSES[$p['Status']] . ' → ' . SCH_STATUSES[$set['Status']] . ' (email)', null, $login);
            }
            schOut(['ok' => true, 'status' => $set['Status'] ?? $p['Status']]);
        }
        case 'link_user': {
            // Vorhandenes Benutzerkonto verknüpfen (0 = lösen)
            $p = schRow($pdo, $id);
            $uid = (int)($in['userId'] ?? 0);
            if ($uid) {
                $st = $pdo->prepare("SELECT id, Vorname, Nachname FROM Benutzer WHERE id = ?"); $st->execute([$uid]);
                $u = $st->fetch(PDO::FETCH_ASSOC) ?: schFail('User not found', 404);
                schLog($pdo, $id, 'status', 'Linked to user ' . trim($u['Vorname'] . ' ' . $u['Nachname']), null, $login);
            }
            $set = ['UserID' => $uid ?: null];
            if ($uid && in_array($p['Status'], ['applied', 'audition', 'offered'], true)) { $set['Status'] = 'active'; $set['StartDate'] = $p['StartDate'] ?: schToday(); }
            $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
            $pdo->prepare("UPDATE Scholars SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($set), schNow(), $login, $id]);
            schOut(['ok' => true] + schDetail($pdo, $id, $cfg));
        }
        case 'create_user': {
            // Aufnahme: Benutzer anlegen (Chor, Stimme, Familien-Mail = Eltern) und in den Chor der Einstellungen eintragen
            $p = schRow($pdo, $id);
            if ($p['UserID']) schFail('This scholar is already linked to a user');
            if (trim($p['FirstName'] . $p['LastName']) === '') schFail('Please enter a name first');
            if ($p['Email']) {
                $st = $pdo->prepare("SELECT id, Vorname, Nachname FROM Benutzer WHERE Email = ? LIMIT 1"); $st->execute([$p['Email']]);
                if ($u = $st->fetch(PDO::FETCH_ASSOC)) schFail('A user with this email already exists (' . trim($u['Vorname'] . ' ' . $u['Nachname']) . ') — use “Link existing user” instead');
            }
            $parents = schEmails($p['ParentEmails']);
            $pdo->prepare("INSERT INTO Benutzer (Vorname, Nachname, Email, FamilyEmail, Phone, Geburtstag, Chor, VoiceID, Aktiv, SubstituteNotes, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?)")
                ->execute([$p['FirstName'], $p['LastName'], $p['Email'] ?: null, $parents[0] ?? null, $p['Phone'] ?: null, $p['Birthday'] ?: null, $p['VoiceID'] ?: null,
                           (SCH_PROGRAMS[$p['Program']] ?? 'Scholar') . ($p['VoiceLabel'] ? ', ' . $p['VoiceLabel'] : ''), schNow(), $login]);
            $uid = (int)$pdo->lastInsertId();
            $choirId = (int)$cfg['settings']['choirId'];
            if ($choirId) {
                $pdo->prepare("INSERT INTO ChoirMembers (ChoirID, BenutzerID, VoiceID, Active, Role, created_at, created_by) VALUES (?, ?, ?, 1, ?, ?, ?)")
                    ->execute([$choirId, $uid, $p['VoiceID'] ?: null, $cfg['settings']['choirRole'] ?: null, schNow(), $login]);
            }
            $set = ['UserID' => $uid];
            if (in_array($p['Status'], ['applied', 'audition', 'offered'], true)) { $set['Status'] = 'active'; $set['StartDate'] = $p['StartDate'] ?: schToday(); }
            $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
            $pdo->prepare("UPDATE Scholars SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($set), schNow(), $login, $id]);
            schLog($pdo, $id, 'status', 'User account created and added to the choir', null, $login);
            schOut(['ok' => true, 'userId' => $uid] + schDetail($pdo, $id, $cfg));
        }
        case 'paid': {
            // Stipendium ausgezahlt (oder zurückgenommen)
            $p = schRow($pdo, $id);
            $paid = !empty($in['paid']);
            $set = ['StipendPaidAt' => $paid ? (schDateIso($in['paidAt'] ?? '') ?: schToday()) : null, 'StipendRef' => $paid ? (mb_substr(trim((string)($in['ref'] ?? '')), 0, 100) ?: null) : null];
            if ($paid && array_key_exists('amount', $in) && $in['amount'] !== '') $set['StipendAmount'] = round((float)str_replace(['$', ','], '', (string)$in['amount']), 2);
            $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
            $pdo->prepare("UPDATE Scholars SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($set), schNow(), $login, $id]);
            schLog($pdo, $id, 'payment', $paid ? 'Stipend paid: ' . schMoney((float)($set['StipendAmount'] ?? $p['StipendAmount'] ?? 0)) . ($set['StipendRef'] ? ' (#' . $set['StipendRef'] . ')' : '') : 'Stipend payment removed', null, $login);
            schOut(['ok' => true] + schDetail($pdo, $id, $cfg));
        }
        case 'config_save': {
            $reset = (string)($in['reset'] ?? '');
            if ($reset === 'program') $in['program'] = schDefaultProgram();
            if ($reset === 'settings') $in['settings'] = schDefaultSettings();
            if ($reset === 'templates') $in['templates'] = schDefaultTemplates();
            if ($reset === 'checklist') $in['checklist'] = schDefaultChecklist();
            schOut(['ok' => true] + schSaveConfig($pdo, $in, $login));
        }
        default: schFail('Unknown action', 404);
    }
} catch (RuntimeException $e) {
    schFail($e->getMessage());
} catch (Throwable $e) {
    error_log('[scholars] ' . $e->getMessage());
    schFail('Server error: ' . $e->getMessage(), 500);
}
