<?php
/**
 * api/occasion-files.php — Festtags-gebundene, wiederkehrende DATEIEN (PDF).
 *
 * Pendant zu occasion-notes.php: eine Datei hängt am liturgischen ANLASS (occasion_key,
 * lesejahr-unabhängig) statt am konkreten Dienst. Dadurch erscheint sie jedes Jahr am
 * selben Festtag / Sonntag wieder. 1:N — mehrere Dateien je Anlass.
 *
 *   GET  ?dienste_id=123 | ?occasion_key=FEAST/…   → { supported, occasion_key, label, files:[…] }
 *   GET  ?action=keys                               → { keys:[occasion_key,…] }  (für Kalender-Badge)
 *   GET  ?action=download&id=&[token=]              → streamt die PDF (Session ODER Tagestoken → Mail-Links)
 *   POST (multipart) action=upload, dienste_id|occasion_key, file   → Upload (PDF, DOC/DOCX, ZIP)
 *   POST { action:'delete', id }                    → Datei + Datensatz löschen
 *
 * Der occasion_key wird serverseitig aus Dienste.Feast (+Datum) abgeleitet
 * (eine Quelle der Wahrheit: occasion-helper.php → resolveOccasionKey()).
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/auth-secret.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/occasion-helper.php';

const OCC_FILES_DIR = __DIR__ . '/../uploads/occasion-files';
const OCC_MAX_BYTES = 52428800; // 50 MB

/** Tages-Token für einen Anhang (erlaubt Download aus Mails/Exporten ohne Session). */
function occFileToken(int $id): string {
    $secret = churchAuthSecret();
    return hash('sha256', $secret . '|occfile|' . $id . '|' . church_today());
}

/**
 * Token fuer ein generiertes Rollen-PDF (Cantor/Choir/Organist), damit Kantor und Organist
 * die Noten aus der Mail OHNE Anmeldung laden koennen. Gebunden an das Datum des Dienstes:
 * das Token gilt bis einschliesslich Messtag und verfaellt danach.
 */
function scoreToken(int $id, string $serviceDate): string {
    $secret = churchAuthSecret();
    return hash('sha256', $secret . '|score|' . $id . '|' . substr($serviceDate, 0, 10));
}

/** occasion_key → dateisystem-sicherer Ordnername. */
function occKeyFolder(string $key): string {
    return preg_replace('/[^A-Za-z0-9_]+/', '_', $key) ?: 'misc';
}

/** Absoluter Pfad einer gespeicherten Anhang-Datei. */
function occFilePath(string $occasionKey, string $fileName): string {
    return OCC_FILES_DIR . '/' . occKeyFolder($occasionKey) . '/' . basename($fileName);
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$rawAction = $_GET['action'] ?? ($_POST['action'] ?? '');

// ─────────────────────────────────────────────────────────────────────────
// DOWNLOAD: VOR der JSON/Session-Pflicht — Session ODER per-Datei-Tagestoken.
// ─────────────────────────────────────────────────────────────────────────
if ($method === 'GET' && $rawAction === 'download') {
    $pdo = getDB();
    $id  = (int)($_GET['id'] ?? 0);
    $st  = $pdo->prepare("SELECT occasion_key, FileName, OrigName FROM OccasionFiles WHERE id = ? LIMIT 1");
    $st->execute([$id]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) { http_response_code(404); exit('not found'); }

    $authed = false;
    @appSessionStart();
    if (!empty($_SESSION['user'])) $authed = true;
    elseif (isset($_GET['token']) && hash_equals(occFileToken($id), (string)$_GET['token'])) $authed = true;
    if (!$authed) { http_response_code(403); exit('forbidden'); }

    $path = occFilePath((string)$row['occasion_key'], (string)$row['FileName']);
    if (!is_file($path)) { http_response_code(404); exit('file missing'); }

    $dlName = $row['OrigName'] ?: $row['FileName'];
    // DOCX/ZIP kann der Browser nicht inline rendern → als Download ausliefern; PDF bleibt inline.
    // (Alte InDesign-Dateien .indd/.idml aus der Worship-Aid-Zeit werden wie ZIP als Download ausgeliefert.)
    $ext  = strtolower(pathinfo((string)$dlName, PATHINFO_EXTENSION));
    $mime = ['doc' => 'application/msword', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
             'indd' => 'application/octet-stream', 'idml' => 'application/octet-stream', 'zip' => 'application/zip'][$ext] ?? 'application/pdf';
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . filesize($path));
    header('Content-Disposition: ' . ($ext === 'pdf' ? 'inline' : 'attachment') . '; filename="' . str_replace('"', '', (string)$dlName) . '"');
    header('Cache-Control: private, max-age=300');
    readfile($path);
    exit;
}

// ─────────────────────────────────────────────────────────────────────────
// SCORE-DOWNLOAD: generierte ServiceScores (Cantor/Choir/Organist) — Session-Pflicht (Web-Admin).
// ─────────────────────────────────────────────────────────────────────────
if ($method === 'GET' && $rawAction === 'score') {
    @appSessionStart();
    require_once __DIR__ . '/app-scores-lib.php';
    $pdo = getDB();
    $id  = (int)($_GET['id'] ?? 0);
    $st  = $pdo->prepare(
        "SELECT s.Title, s.FilePath, d.Datum
           FROM ServiceScores s
           LEFT JOIN Dienste d ON d.id = s.DiensteID
          WHERE s.id = ? LIMIT 1"
    );
    $st->execute([$id]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) { http_response_code(404); exit('not found'); }

    // Anmeldung ODER gueltiges Token. Das Token laeuft nach dem Messtag ab — danach hilft
    // nur noch der Weg ueber die angemeldete Web-App.
    $svcDate = substr((string)($row['Datum'] ?? ''), 0, 10);
    $authed  = !empty($_SESSION['user']);
    if (!$authed && isset($_GET['token']) && $svcDate !== '') {
        $tokenOk = hash_equals(scoreToken($id, $svcDate), (string)$_GET['token']);
        $authed  = $tokenOk && !church_day_has_passed($svcDate);
    }
    if (!$authed) { http_response_code(403); exit('forbidden'); }

    $base = realpath(APP_SERVICE_SCORES_DIR);
    $abs  = realpath(APP_SERVICE_SCORES_DIR . '/' . $row['FilePath']);
    if ($base === false || $abs === false || strpos($abs, $base) !== 0 || !is_file($abs)) { http_response_code(404); exit('file missing'); }
    // Dateiname mit vorangestelltem Dienst-Datum: „2026-09-27 - Cantor.pdf". Nur der
    // Download-Name, die Anzeige im Anhaenge-Fenster bleibt unveraendert.
    $dlName = preg_replace('/[^\w\-. ]+/u', '_', (string)$row['Title']) . '.pdf';
    $datum  = substr((string)($row['Datum'] ?? ''), 0, 10);
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $datum)) $dlName = $datum . ' - ' . $dlName;
    header('Content-Type: application/pdf');
    header('Content-Length: ' . filesize($abs));
    header('Content-Disposition: inline; filename="' . str_replace(['"', "\r", "\n"], '', $dlName) . '"');
    header('Cache-Control: private, max-age=120');
    readfile($abs);
    exit;
}

// ── ab hier JSON-API ──
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'Not authenticated', 'code' => 'AUTH_REQUIRED']));
}

$pdo = getDB();

/** Löst occasion_key + Label auf (dienste_id bevorzugt, sonst occasion_key direkt). */
function ocfResolve(PDO $pdo, $dienstId, $explicitKey): array {
    if ($dienstId !== null && $dienstId !== '') {
        $st = $pdo->prepare("SELECT Feast, Datum FROM Dienste WHERE id = ? LIMIT 1");
        $st->execute([$dienstId]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) return [null, ''];
        return resolveOccasionKey((string)($row['Feast'] ?? ''), (string)($row['Datum'] ?? ''));
    }
    if ($explicitKey) return [(string)$explicitKey, occasionKeyLabel((string)$explicitKey)];
    return [null, ''];
}

/** Datei-Liste eines Anlasses inkl. In-App-Download-URL. */
function ocfList(PDO $pdo, string $key): array {
    $st = $pdo->prepare("SELECT id, FileName, OrigName, Bytes, created_at, created_by FROM OccasionFiles WHERE occasion_key = ? ORDER BY id");
    $st->execute([$key]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = [
            'id'    => (int)$r['id'],
            'name'  => $r['OrigName'] ?: $r['FileName'],
            'bytes' => (int)$r['Bytes'],
            'url'   => '/api/occasion-files.php?action=download&id=' . (int)$r['id'],
            'created_at' => $r['created_at'],
            'created_by' => $r['created_by'],
        ];
    }
    return $out;
}

try {
    if ($method === 'GET') {
        session_write_close();

        // Set aller Anlässe mit mindestens einer Datei → Kalender-Badge.
        if ($rawAction === 'keys') {
            $keys = $pdo->query("SELECT DISTINCT occasion_key FROM OccasionFiles")->fetchAll(PDO::FETCH_COLUMN) ?: [];
            echo json_encode(['keys' => array_values($keys)]);
            exit;
        }

        // Welche der übergebenen Dienst-IDs haben Anhänge? (Anlass serverseitig auflösen → eine Quelle der Wahrheit)
        if ($rawAction === 'service_ids') {
            $ids = array_values(array_filter(array_map('intval', explode(',', (string)($_GET['ids'] ?? '')))));
            if (!$ids) { echo json_encode(['ids' => []]); exit; }
            $keys = array_flip($pdo->query("SELECT DISTINCT occasion_key FROM OccasionFiles")->fetchAll(PDO::FETCH_COLUMN) ?: []);
            if (!$keys) { echo json_encode(['ids' => []]); exit; }
            $ph = implode(',', array_fill(0, count($ids), '?'));
            $st = $pdo->prepare("SELECT id, Feast, Datum FROM Dienste WHERE id IN ($ph)");
            $st->execute($ids);
            $out = [];
            foreach ($st as $row) {
                [$k] = resolveOccasionKey((string)($row['Feast'] ?? ''), (string)($row['Datum'] ?? ''));
                if ($k && isset($keys[$k])) $out[] = (int)$row['id'];
            }
            echo json_encode(['ids' => $out]);
            exit;
        }

        // Anhänge mehrerer Dienste gebündelt (für E-Mail-Anhänge) — pro Datei einmal (dedupliziert).
        if ($rawAction === 'service_files') {
            $ids = array_values(array_filter(array_map('intval', explode(',', (string)($_GET['ids'] ?? '')))));
            if (!$ids) { echo json_encode(['files' => []]); exit; }
            $ph = implode(',', array_fill(0, count($ids), '?'));
            $st = $pdo->prepare("SELECT id, Feast, Datum FROM Dienste WHERE id IN ($ph)");
            $st->execute($ids);
            $keys = [];
            foreach ($st as $row) { [$k] = resolveOccasionKey((string)($row['Feast'] ?? ''), (string)($row['Datum'] ?? '')); if ($k) $keys[$k] = true; }
            if (!$keys) { echo json_encode(['files' => []]); exit; }
            $kph = implode(',', array_fill(0, count($keys), '?'));
            $fst = $pdo->prepare("SELECT id, OrigName, FileName, Bytes FROM OccasionFiles WHERE occasion_key IN ($kph) ORDER BY id");
            $fst->execute(array_keys($keys));
            $out = [];
            foreach ($fst->fetchAll(PDO::FETCH_ASSOC) as $f) {
                // Alte InDesign-Arbeitsdateien (vor 18.10.2026 hochgeladen) nie als Mail-Anhang
                if (preg_match('/\.(indd|idml)$/i', (string)($f['OrigName'] ?: $f['FileName']))) continue;
                $out[] = ['id' => (int)$f['id'], 'name' => $f['OrigName'] ?: $f['FileName'], 'bytes' => (int)$f['Bytes']];
            }
            echo json_encode(['files' => $out]);
            exit;
        }

        // Generierte Rollen-PDFs (Cantor/Choir/Organist) dieses Dienstes — „nur für diesen Tag".
        $serviceScores = [];
        $dienstId = (int)($_GET['dienste_id'] ?? 0);
        if ($dienstId > 0) {
            $sst = $pdo->prepare(
                "SELECT s.id, s.Role, s.Title, s.FileSize, s.ContentHash, d.Datum
                   FROM ServiceScores s
                   LEFT JOIN Dienste d ON d.id = s.DiensteID
                  WHERE s.DiensteID = ?
                  ORDER BY FIELD(s.Role,'cantor','choir','guest','organist','oneanddone','all','parts'), s.id"
            );
            $sst->execute([$dienstId]);
            foreach ($sst->fetchAll(PDO::FETCH_ASSOC) as $s) {
                $sid  = (int)$s['id'];
                $sDay = substr((string)($s['Datum'] ?? ''), 0, 10);
                $serviceScores[] = [
                    'id'    => $sid,
                    'role'  => (string)$s['Role'],
                    'title' => (string)$s['Title'],
                    'bytes' => $s['FileSize'] !== null ? (int)$s['FileSize'] : 0,
                    'hash'  => (string)($s['ContentHash'] ?? ''),   // gleiche Mappe an mehreren Messen erkennen
                    'url'   => '/api/occasion-files.php?action=score&id=' . $sid,
                    // Link fuer Mails: ohne Anmeldung nutzbar, verfaellt nach dem Messtag.
                    'tokenUrl' => $sDay !== ''
                        ? '/api/occasion-files.php?action=score&id=' . $sid . '&token=' . scoreToken($sid, $sDay)
                        : null,
                ];
            }
        }

        // Wedding (8) / Funeral (7): KEINE jährlich wiederkehrenden Anhänge — jede Feier ist einmalig.
        // Nur die generierten Noten-PDFs (Downloads) zeigen, kein Anlass-/Upload-Teil.
        if ($dienstId > 0) {
            $tc = (int)($pdo->query("SELECT Auswahl FROM Dienste WHERE id = " . $dienstId)->fetchColumn() ?: 0);
            if (ritualByServiceType($tc)) { echo json_encode(['supported' => false, 'files' => [], 'serviceScores' => $serviceScores]); exit; }
        }

        [$key, $label] = ocfResolve($pdo, $_GET['dienste_id'] ?? null, $_GET['occasion_key'] ?? null);
        if (!$key) { echo json_encode(['supported' => false, 'files' => [], 'serviceScores' => $serviceScores]); exit; }
        echo json_encode(['supported' => true, 'occasion_key' => $key, 'label' => $label, 'files' => ocfList($pdo, $key), 'serviceScores' => $serviceScores]);
        exit;
    }

    // POST: CSRF
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);

    // Upload (multipart) ODER JSON-Action (delete)
    $action = $_POST['action'] ?? '';
    if ($action === '') {
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        $action = $in['action'] ?? '';
    } else {
        $in = $_POST;
    }

    if ($action === 'upload') {
        session_write_close();
        [$key] = ocfResolve($pdo, $in['dienste_id'] ?? null, $in['occasion_key'] ?? null);
        if (!$key) { http_response_code(422); echo json_encode(['error' => 'No liturgical occasion could be determined', 'supported' => false]); exit; }

        if (empty($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'] ?? '')) {
            http_response_code(400); echo json_encode(['error' => 'No file received']); exit;
        }
        $f = $_FILES['file'];
        if ($f['error'] !== UPLOAD_ERR_OK) { http_response_code(400); echo json_encode(['error' => 'Upload error (code ' . $f['error'] . ')']); exit; }
        if ($f['size'] > OCC_MAX_BYTES) { http_response_code(400); echo json_encode(['error' => 'File too large (max. 50 MB)']); exit; }
        if (!in_array(strtolower(pathinfo($f['name'], PATHINFO_EXTENSION)), ['pdf', 'doc', 'docx', 'zip'], true)) {
            http_response_code(400); echo json_encode(['error' => 'Only PDF, Word (DOC/DOCX) or ZIP files are allowed']); exit;
        }

        $dir = OCC_FILES_DIR . '/' . occKeyFolder($key);
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            http_response_code(500); echo json_encode(['error' => 'Could not create storage folder']); exit;
        }
        $orig    = preg_replace('/[^\w.\-]+/u', '_', basename($f['name'])) ?: 'datei.pdf';
        $stored  = bin2hex(random_bytes(6)) . '_' . $orig;
        if (!move_uploaded_file($f['tmp_name'], $dir . '/' . $stored)) {
            http_response_code(500); echo json_encode(['error' => 'File could not be saved']); exit;
        }
        $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? null);
        $pdo->prepare("INSERT INTO OccasionFiles (occasion_key, FileName, OrigName, Bytes, created_at, created_by) VALUES (?,?,?,?,NOW(),?)")
            ->execute([$key, $stored, $f['name'], (int)$f['size'], $by]);
        $id = (int)$pdo->lastInsertId();
        echo json_encode(['ok' => true, 'occasion_key' => $key,
            'file' => ['id' => $id, 'name' => $f['name'], 'bytes' => (int)$f['size'], 'url' => '/api/occasion-files.php?action=download&id=' . $id]]);
        exit;
    }

    if ($action === 'delete') {
        session_write_close();
        $id = (int)($in['id'] ?? 0);
        $st = $pdo->prepare("SELECT occasion_key, FileName FROM OccasionFiles WHERE id = ? LIMIT 1");
        $st->execute([$id]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) { http_response_code(404); echo json_encode(['error' => 'File not found']); exit; }
        @unlink(occFilePath((string)$row['occasion_key'], (string)$row['FileName']));
        $pdo->prepare("DELETE FROM OccasionFiles WHERE id = ?")->execute([$id]);
        echo json_encode(['ok' => true, 'id' => $id]);
        exit;
    }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
