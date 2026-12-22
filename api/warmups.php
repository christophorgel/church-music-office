<?php
/**
 * api/warmups.php — Backend für das Warm-up-Modul (Einsing-Übungen + Pläne).
 *
 *   GET  ?action=list                         → { categories, exercises[ …, categoryIds[], files[] ] }
 *   POST   action=save  { id?, fields, categoryIds[] }   → { id }   (create/update Übung + Kategorie-Links)
 *   POST   action=delete { id }                          → { ok }   (Übung + Links + Dateien)
 *   POST (multipart) action=upload_file  exercise_id, type, file    → { file }
 *   POST   action=delete_file { file_id }                → { ok }
 *   POST   action=review { id, reviewed: true|false }    → { ok }   (Review-Deck: Übung geprüft / zurücksetzen)
 *   GET  ?action=file&id=<fileId>             → streamt die Datei inline (PDF/Bild/MusicXML)
 *
 * Planer (Einsingen je Probe/Datum):
 *   GET  ?action=plans                        → { plans[ {id, Title, PlanDate, TargetMin, DienstID, service?, items[{ExerciseID, …}]} ] }
 *   GET  ?action=services&date=YYYY-MM-DD     → Dienste ±7 Tage um das Datum (zum Verknüpfen)
 *   POST   action=save_plan { id?, fields{Title, PlanDate, TargetMin, DienstID}, items[{ExerciseID, MusicKey, Note}] } → { id }
 *   POST   action=delete_plan { id }                     → { ok }
 *   POST   action=copy_plan { id, date? }                → { id }   (Kopie mit neuem Datum, ohne Dienst)
 *
 * Auth: Session. Schreib-Requests zusätzlich CSRF (globaler Interceptor setzt den Header) und
 * Permission `Warmups` oder Admin.
 * Dateien liegen lokal unter church/uploads/warmups/<exerciseId>/.
 */

require_once __DIR__ . '/security-headers.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); header('Content-Type: application/json'); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

require_once __DIR__ . '/db.php';

$pdo  = getDB();
$user = (string)($_SESSION['user']['email'] ?? 'unknown');
$method = $_SERVER['REQUEST_METHOD'];
$action = $_GET['action'] ?? ($_POST['action'] ?? '');

const WARMUP_UPLOAD_DIR = __DIR__ . '/../uploads/warmups';
const ALLOWED_EXT = [
    'musicxml' => ['xml', 'musicxml', 'mxl'],
    'pdf'      => ['pdf'],
    'image'    => ['png', 'jpg', 'jpeg', 'gif', 'webp'],
];
$EXERCISE_FIELDS = ['Title', 'Purpose', 'Instructions', 'RangeLow', 'RangeHigh', 'Difficulty', 'DurationMin', 'Tags', 'KeyPattern', 'AudioUrl', 'Active', 'Notation'];

function jsonOut($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=UTF-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
function requireCsrf(): void {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
/** Schreiben nur mit Permission `Warmups` oder als Admin (das Modul selbst ist nur damit sichtbar). */
function requireWarmupsWrite(): void {
    $perms = $_SESSION['user']['permissions'] ?? [];
    if (empty($perms['Warmups']) && empty($perms['Admin'])) jsonOut(['error' => 'No permission'], 403);
}
function planDate($v): ?string {
    $v = trim((string)$v);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null;
}
/** Kurzbeschreibung eines Dienstes fuer die Plan-Liste / Auswahl. */
function serviceLabel(array $d): string {
    $t = substr((string)($d['Uhrzeit'] ?? ''), 0, 5);
    return trim(($d['Datum'] ?? '') . ' ' . $t . ' · ' . ($d['Feast'] ?: ($d['typeName'] ?? 'Service')));
}
function sanitizeName(string $n): string {
    $n = preg_replace('/[^A-Za-z0-9._ -]/', '_', $n);
    return trim($n) ?: 'file';
}

try {
    // ── Datei ausliefern (inline) ──
    if ($method === 'GET' && $action === 'file') {
        $fid = (int)($_GET['id'] ?? 0);
        $st = $pdo->prepare("SELECT ExerciseID, FileName, FilePath FROM WarmupFiles WHERE id = ?");
        $st->execute([$fid]);
        $f = $st->fetch(PDO::FETCH_ASSOC);
        if (!$f) { http_response_code(404); die('not found'); }
        $path = WARMUP_UPLOAD_DIR . '/' . (int)$f['ExerciseID'] . '/' . basename((string)$f['FilePath']);
        if (!is_file($path)) { http_response_code(404); die('missing'); }
        $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        $types = ['pdf' => 'application/pdf', 'png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg',
            'gif' => 'image/gif', 'webp' => 'image/webp', 'xml' => 'application/xml', 'musicxml' => 'application/xml', 'mxl' => 'application/octet-stream'];
        // XML/MusicXML nie inline: ein XML mit XHTML-Namensraum liefe sonst als Seite in der App-Origin.
        $inline = in_array($ext, ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'], true);
        header('Content-Type: ' . ($types[$ext] ?? 'application/octet-stream'));
        header('X-Content-Type-Options: nosniff');
        header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . str_replace(['"', "\r", "\n"], '', basename((string)$f['FileName'])) . '"');
        header('Content-Length: ' . filesize($path));
        readfile($path);
        exit;
    }

    // ── Liste: Kategorien + Übungen (mit Kategorie-IDs + Dateien) ──
    if ($method === 'GET' && ($action === 'list' || $action === '')) {
        $cats = $pdo->query("SELECT id, Name, Phase, Icon, Sort FROM WarmupCategories ORDER BY Phase, Sort, Name")->fetchAll(PDO::FETCH_ASSOC);
        $rows = $pdo->query("SELECT * FROM WarmupExercises ORDER BY Title")->fetchAll(PDO::FETCH_ASSOC);
        $links = $pdo->query("SELECT ExerciseID, CategoryID FROM WarmupExerciseCategories")->fetchAll(PDO::FETCH_ASSOC);
        $files = $pdo->query("SELECT id, ExerciseID, Type, FileName, Sort FROM WarmupFiles ORDER BY Sort, id")->fetchAll(PDO::FETCH_ASSOC);
        $catByEx = [];
        foreach ($links as $l) { $catByEx[(int)$l['ExerciseID']][] = (int)$l['CategoryID']; }
        $fileByEx = [];
        foreach ($files as $f) {
            $fileByEx[(int)$f['ExerciseID']][] = [
                'id' => (int)$f['id'], 'type' => $f['Type'], 'name' => $f['FileName'],
                'url' => '/api/warmups.php?action=file&id=' . (int)$f['id'],
            ];
        }
        $exercises = array_map(function ($r) use ($catByEx, $fileByEx) {
            $id = (int)$r['id'];
            return [
                'id' => $id,
                'Title' => $r['Title'], 'Purpose' => $r['Purpose'], 'Instructions' => $r['Instructions'],
                'RangeLow' => $r['RangeLow'], 'RangeHigh' => $r['RangeHigh'],
                'Difficulty' => (int)$r['Difficulty'], 'DurationMin' => (int)$r['DurationMin'],
                'Tags' => $r['Tags'], 'KeyPattern' => $r['KeyPattern'], 'AudioUrl' => $r['AudioUrl'],
                'Active' => (int)$r['Active'],
                'Notation' => $r['Notation'] ?? null,
                'Reviewed' => (int)($r['Reviewed'] ?? 0),
                'ReviewedAt' => $r['ReviewedAt'] ?? null,
                'categoryIds' => $catByEx[$id] ?? [],
                'files' => $fileByEx[$id] ?? [],
            ];
        }, $rows);
        jsonOut(['categories' => array_map(fn($c) => [
            'id' => (int)$c['id'], 'Name' => $c['Name'], 'Phase' => (int)$c['Phase'], 'Icon' => $c['Icon'], 'Sort' => (int)$c['Sort'],
        ], $cats), 'exercises' => $exercises]);
    }

    // ── Pläne (mit Posten; kleine Datenmenge → alles auf einmal) ──
    if ($method === 'GET' && $action === 'plans') {
        $plans = $pdo->query("SELECT id, Title, PlanDate, TargetMin, DienstID FROM WarmupPlans ORDER BY PlanDate DESC, id DESC")->fetchAll(PDO::FETCH_ASSOC);
        $items = $pdo->query("SELECT id, PlanID, ExerciseID, Position, MusicKey, Note FROM WarmupPlanItems ORDER BY PlanID, Position, id")->fetchAll(PDO::FETCH_ASSOC);
        $byPlan = [];
        foreach ($items as $it) {
            $byPlan[(int)$it['PlanID']][] = ['ExerciseID' => (int)$it['ExerciseID'], 'MusicKey' => (string)($it['MusicKey'] ?? ''), 'Note' => (string)($it['Note'] ?? '')];
        }
        $dIds = array_values(array_filter(array_map(fn($p) => (int)$p['DienstID'], $plans)));
        $svc = [];
        if ($dIds) {
            $in = implode(',', array_fill(0, count($dIds), '?'));
            $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, t.Service AS typeName FROM Dienste d LEFT JOIN ServiceTypes t ON t.id = d.Auswahl WHERE d.id IN ($in)");
            $st->execute($dIds);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) $svc[(int)$d['id']] = serviceLabel($d);
        }
        jsonOut(['plans' => array_map(fn($p) => [
            'id' => (int)$p['id'], 'Title' => (string)($p['Title'] ?? ''), 'PlanDate' => $p['PlanDate'],
            'TargetMin' => (int)$p['TargetMin'], 'DienstID' => $p['DienstID'] ? (int)$p['DienstID'] : null,
            'service' => $svc[(int)$p['DienstID']] ?? null,
            'items' => $byPlan[(int)$p['id']] ?? [],
        ], $plans)]);
    }

    // ── Dienste rund um ein Datum (Plan an eine Probe/Messe haengen) ──
    if ($method === 'GET' && $action === 'services') {
        $date = planDate($_GET['date'] ?? '');
        if (!$date) jsonOut(['services' => []]);
        $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast, t.Service AS typeName FROM Dienste d
            LEFT JOIN ServiceTypes t ON t.id = d.Auswahl
            WHERE d.Datum BETWEEN DATE_SUB(?, INTERVAL 7 DAY) AND DATE_ADD(?, INTERVAL 7 DAY)
            ORDER BY d.Datum, d.Uhrzeit");
        $st->execute([$date, $date]);
        jsonOut(['services' => array_map(fn($d) => ['id' => (int)$d['id'], 'date' => $d['Datum'], 'label' => serviceLabel($d)], $st->fetchAll(PDO::FETCH_ASSOC))]);
    }

    // ── Datei-Upload (multipart) ──
    if ($method === 'POST' && $action === 'upload_file') {
        requireCsrf();
        requireWarmupsWrite();
        $eid = (int)($_POST['exercise_id'] ?? 0);
        $type = (string)($_POST['type'] ?? '');
        if (!$eid || !isset(ALLOWED_EXT[$type])) jsonOut(['error' => 'exercise_id and valid type required'], 400);
        if (!isset($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'])) jsonOut(['error' => 'no file'], 400);
        $orig = (string)$_FILES['file']['name'];
        $ext = strtolower(pathinfo($orig, PATHINFO_EXTENSION));
        if (!in_array($ext, ALLOWED_EXT[$type], true)) jsonOut(['error' => "Invalid extension for type $type"], 400);
        // Übung muss existieren
        $chk = $pdo->prepare("SELECT id FROM WarmupExercises WHERE id = ?");
        $chk->execute([$eid]);
        if (!$chk->fetchColumn()) jsonOut(['error' => 'exercise not found'], 404);

        $dir = WARMUP_UPLOAD_DIR . '/' . $eid;
        if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) jsonOut(['error' => 'mkdir failed'], 500);
        $base = sanitizeName(pathinfo($orig, PATHINFO_FILENAME)) . '.' . $ext;
        $target = $dir . '/' . $base;
        $i = 1;
        while (is_file($target)) { $base = sanitizeName(pathinfo($orig, PATHINFO_FILENAME)) . '-' . $i++ . '.' . $ext; $target = $dir . '/' . $base; }
        if (!move_uploaded_file($_FILES['file']['tmp_name'], $target)) jsonOut(['error' => 'move failed'], 500);

        $sortMax = (int)$pdo->query("SELECT COALESCE(MAX(Sort),0) FROM WarmupFiles WHERE ExerciseID = " . $eid)->fetchColumn();
        $ins = $pdo->prepare("INSERT INTO WarmupFiles (ExerciseID, Type, FileName, FilePath, storage, Sort, created_at, created_by) VALUES (?,?,?,?, 'local', ?, NOW(), ?)");
        $ins->execute([$eid, $type, $orig, $base, $sortMax + 1, $user]);
        $fid = (int)$pdo->lastInsertId();
        jsonOut(['file' => ['id' => $fid, 'type' => $type, 'name' => $orig, 'url' => '/api/warmups.php?action=file&id=' . $fid]]);
    }

    // ── JSON-Schreib-Aktionen ──
    if ($method === 'POST') {
        requireCsrf();
        requireWarmupsWrite();
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        $act = $action ?: ($in['action'] ?? '');

        if ($act === 'save') {
            $id = (int)($in['id'] ?? 0);
            $fields = is_array($in['fields'] ?? null) ? $in['fields'] : [];
            $catIds = array_values(array_unique(array_map('intval', (array)($in['categoryIds'] ?? []))));
            // Whitelist
            $set = [];
            $vals = [];
            foreach ($GLOBALS['EXERCISE_FIELDS'] as $col) {
                if (!array_key_exists($col, $fields)) continue;
                $set[] = "`$col` = ?";
                $vals[] = $fields[$col];
            }
            if ($id) {
                if ($set) {
                    $vals[] = $user; $vals[] = $id;
                    $pdo->prepare("UPDATE WarmupExercises SET " . implode(',', $set) . ", modified_at = NOW(), modified_by = ? WHERE id = ?")->execute($vals);
                }
            } else {
                if (empty($fields['Title'])) jsonOut(['error' => 'Title required'], 400);
                $cols = []; $ph = []; $iv = [];
                foreach ($GLOBALS['EXERCISE_FIELDS'] as $col) {
                    if (!array_key_exists($col, $fields)) continue;
                    $cols[] = "`$col`"; $ph[] = '?'; $iv[] = $fields[$col];
                }
                $cols[] = 'created_at'; $ph[] = 'NOW()';
                $cols[] = 'created_by'; $ph[] = '?'; $iv[] = $user;
                $pdo->prepare("INSERT INTO WarmupExercises (" . implode(',', $cols) . ") VALUES (" . implode(',', $ph) . ")")->execute($iv);
                $id = (int)$pdo->lastInsertId();
            }
            // Kategorie-Links ersetzen — nur wenn mitgeschickt (Review-Deck ändert z. B. nur Active)
            if (array_key_exists('categoryIds', $in)) $pdo->prepare("DELETE FROM WarmupExerciseCategories WHERE ExerciseID = ?")->execute([$id]);
            if ($catIds) {
                $link = $pdo->prepare("INSERT IGNORE INTO WarmupExerciseCategories (ExerciseID, CategoryID, created_at, created_by) VALUES (?,?, NOW(), ?)");
                foreach ($catIds as $cid) { if ($cid > 0) $link->execute([$id, $cid, $user]); }
            }
            jsonOut(['id' => $id]);
        }

        if ($act === 'delete') {
            $id = (int)($in['id'] ?? 0);
            if (!$id) jsonOut(['error' => 'id required'], 400);
            // Dateien physisch entfernen
            $dir = WARMUP_UPLOAD_DIR . '/' . $id;
            if (is_dir($dir)) { foreach (glob($dir . '/*') ?: [] as $p) { @unlink($p); } @rmdir($dir); }
            $pdo->prepare("DELETE FROM WarmupFiles WHERE ExerciseID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM WarmupExerciseCategories WHERE ExerciseID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM WarmupExercises WHERE id = ?")->execute([$id]);
            jsonOut(['ok' => true]);
        }

        if ($act === 'review') {
            $id = (int)($in['id'] ?? 0);
            if (!$id) jsonOut(['error' => 'id required'], 400);
            $ok = !empty($in['reviewed']);
            $pdo->prepare("UPDATE WarmupExercises SET Reviewed = ?, ReviewedAt = " . ($ok ? 'NOW()' : 'NULL') . ", ReviewedBy = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([$ok ? 1 : 0, $ok ? $user : null, $user, $id]);
            jsonOut(['ok' => true]);
        }

        if ($act === 'save_plan') {
            $id = (int)($in['id'] ?? 0);
            $f = is_array($in['fields'] ?? null) ? $in['fields'] : [];
            $title = mb_substr(trim((string)($f['Title'] ?? '')), 0, 255);
            $date = planDate($f['PlanDate'] ?? '');
            $target = max(1, min(120, (int)($f['TargetMin'] ?? 15)));
            $dienst = (int)($f['DienstID'] ?? 0) ?: null;
            $items = is_array($in['items'] ?? null) ? $in['items'] : [];
            $pdo->beginTransaction();
            if ($id) {
                $chk = $pdo->prepare("SELECT id FROM WarmupPlans WHERE id = ?");
                $chk->execute([$id]);
                if (!$chk->fetchColumn()) { $pdo->rollBack(); jsonOut(['error' => 'plan not found'], 404); }
                $pdo->prepare("UPDATE WarmupPlans SET Title = ?, PlanDate = ?, TargetMin = ?, DienstID = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                    ->execute([$title, $date, $target, $dienst, $user, $id]);
            } else {
                $pdo->prepare("INSERT INTO WarmupPlans (Title, PlanDate, TargetMin, DienstID, created_at, created_by) VALUES (?,?,?,?, NOW(), ?)")
                    ->execute([$title, $date, $target, $dienst, $user]);
                $id = (int)$pdo->lastInsertId();
            }
            // Posten komplett ersetzen (Reihenfolge = Array-Reihenfolge)
            $pdo->prepare("DELETE FROM WarmupPlanItems WHERE PlanID = ?")->execute([$id]);
            $ins = $pdo->prepare("INSERT INTO WarmupPlanItems (PlanID, ExerciseID, Position, MusicKey, Note, created_at, created_by) VALUES (?,?,?,?,?, NOW(), ?)");
            $pos = 0;
            foreach ($items as $it) {
                $eid = (int)($it['ExerciseID'] ?? 0);
                if ($eid <= 0) continue;
                $ins->execute([$id, $eid, ++$pos, mb_substr(trim((string)($it['MusicKey'] ?? '')), 0, 32) ?: null,
                    mb_substr(trim((string)($it['Note'] ?? '')), 0, 255) ?: null, $user]);
            }
            $pdo->commit();
            jsonOut(['id' => $id]);
        }

        if ($act === 'delete_plan') {
            $id = (int)($in['id'] ?? 0);
            if (!$id) jsonOut(['error' => 'id required'], 400);
            $pdo->prepare("DELETE FROM WarmupPlanItems WHERE PlanID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM WarmupPlans WHERE id = ?")->execute([$id]);
            jsonOut(['ok' => true]);
        }

        if ($act === 'copy_plan') {
            $id = (int)($in['id'] ?? 0);
            $st = $pdo->prepare("SELECT Title, TargetMin FROM WarmupPlans WHERE id = ?");
            $st->execute([$id]);
            $src = $st->fetch(PDO::FETCH_ASSOC);
            if (!$src) jsonOut(['error' => 'plan not found'], 404);
            $date = planDate($in['date'] ?? '') ?? church_today();
            $pdo->beginTransaction();
            $pdo->prepare("INSERT INTO WarmupPlans (Title, PlanDate, TargetMin, DienstID, created_at, created_by) VALUES (?,?,?, NULL, NOW(), ?)")
                ->execute([$src['Title'], $date, (int)$src['TargetMin'], $user]);
            $newId = (int)$pdo->lastInsertId();
            $pdo->prepare("INSERT INTO WarmupPlanItems (PlanID, ExerciseID, Position, MusicKey, Note, created_at, created_by)
                SELECT ?, ExerciseID, Position, MusicKey, Note, NOW(), ? FROM WarmupPlanItems WHERE PlanID = ? ORDER BY Position")
                ->execute([$newId, $user, $id]);
            $pdo->commit();
            jsonOut(['id' => $newId]);
        }

        if ($act === 'delete_file') {
            $fid = (int)($in['file_id'] ?? 0);
            if (!$fid) jsonOut(['error' => 'file_id required'], 400);
            $st = $pdo->prepare("SELECT ExerciseID, FilePath FROM WarmupFiles WHERE id = ?");
            $st->execute([$fid]);
            $f = $st->fetch(PDO::FETCH_ASSOC);
            if ($f) {
                $p = WARMUP_UPLOAD_DIR . '/' . (int)$f['ExerciseID'] . '/' . basename((string)$f['FilePath']);
                if (is_file($p)) @unlink($p);
                $pdo->prepare("DELETE FROM WarmupFiles WHERE id = ?")->execute([$fid]);
            }
            jsonOut(['ok' => true]);
        }

        jsonOut(['error' => 'unknown action'], 400);
    }

    jsonOut(['error' => 'Method not allowed'], 405);
} catch (\Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
    error_log('[warmups] ' . $e->getMessage());
    jsonOut(['error' => 'Server error'], 500);
}
