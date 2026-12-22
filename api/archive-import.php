<?php
/**
 * api/archive-import.php — Backend für den Archiv-Bulk-Import (Neubau, permanent).
 *
 * Importiert frisch HOCHGELADENE lokale PDFs (Drag&Drop). Ablauf:
 *
 *   1. Erster KI-Lauf (action=analyze): pro Datei erste 4 Seiten → Titel, Komponist,
 *      Opus, Rubrik (Chor/Orgel), Tune/Hymne, Confidence. Gleichzeitig Duplikat-Check
 *      (SHA-1 exakt + Fuzzy Titel/Komponist) inkl. Datei-Vorschau der Treffer.
 *   2. „Prüfen" pro Zeile: Review-Modal.
 *   3. Import: Werk anlegen + Datei zu Google Drive hochladen.
 *
 * Daneben dient dieser Endpoint der Archiv-Funktion „In Sammelband umwandeln"
 * (ModalBehaviors „archive-promote-collection"): analyze_toc(drive_id) liest das
 * KI-Inhaltsverzeichnis einer bereits archivierten Drive-Datei, promote_collection
 * legt daraus die Stücke (ParentWorkID) an.
 *
 * Seit 13.09.2026 (Phase 2 „Complete → Upload"): der Browser lädt die Datei DIREKT zu Google Drive
 * (api/drive-upload.php, Staging-Ordner _incoming), holt per fetch_temp eine Temp-Kopie für die
 * Analyse und schickt beim Import nur noch die stagedFileId — die Datei wird in den Werkordner
 * VERSCHOBEN, nicht erneut hochgeladen. Works.Completed berechnet der Server aus den
 * Kategorie-Regeln (api/completion-rules-lib.php), nie mehr pauschal.
 *
 *   GET  ?action=lookups                          → Tunes/Hymns/Composers/Categories/FileTypes
 *   GET  ?action=temp_thumb&tempFile=&page=N      → JPEG einer hochgeladenen Temp-PDF
 *   GET  ?action=temp_pdf&tempFile=               → die Temp-PDF selbst (Stück-Editor-Vorschau)
 *   POST { action:'analyze', tempFile, filename?, stagedFileId?, async? } → KI-Basics + Duplikate
 *        (async:true → { job }, Ergebnis per toc_status). Legacy: multipart pdfs[] (≤ 8 MB).
 *        Antwort: { ok, results:[{ title, composer, opus, categoryId, tune, tune_id, voicing, publisher,
 *                   isCollection, pageCount, thumb, sha1, tempFile, stagedFileId?,
 *                   duplicates:[archiveFindDuplicates-Kandidaten], exactDuplicate, hasStrong }] }
 *   POST { action:'check_duplicate', title, composer|composerId, opus?, categoryId?, tuneId?, sha1? }
 *        → { ok, matches:[Kandidaten], hasStrong }
 *   POST { action:'edit_temp', tempFile, rotate?:±90|180, delete?:[pages], expected_pages?, async? }
 *        → Temp-PDF serverseitig drehen / Seiten löschen (pdf-lib, verlustfrei, kein 8-MB-Upload)
 *   POST { action:'import', title|fields{…}, tempFile?, stagedFileId?, sections?, async? }
 *        → { ok, work_id, completed, missing[], files[] }
 *   POST { action:'import_collection', fields{…}, tempFile?, stagedFileId?, pieces[], async? }
 *        → { ok, album_id, completed, pieces, children:[{work_id,title,composer,completed,missing}] }
 *   POST { action:'analyze_toc', drive_id|tempFile } → KI-Inhaltsverzeichnis
 *        mit async:true → sofort { job }, Ergebnis per { action:'toc_status', job } abholen
 *   POST { action:'delete_pages', work_id, file, pages[], expected_pages } → Seiten direkt auf Drive loeschen (Job)
 *   POST { action:'rotate_pdf', work_id, file, delta, expected_pages? } → ganze PDF direkt auf Drive drehen (Job)
 *   POST { action:'delete_pieces', work_id, ids[] | dissolve:true } → Stuecke loeschen / „kein Sammelband“ (nur Admin, PDF bleibt)
 *   POST { action:'promote_collection', work_id, pieces[] } → Werk → Sammelband
 *        optional: append (Stücke an bestehenden Band hängen), completed (0/1, global oder je Stück),
 *        pieces[].composer_id / tune_id / fields{Difficulty,Duration,Instruments,RehearsalsNeeded,LanguageID,Voicing}
 *   POST { action:'attach', tempFile?, stagedFileId?, work_id, file_type } → Datei zusätzlich anhängen
 *   POST { action:'overwrite', tempFile, work_id, existing_file_id } → vorhandene Datei ersetzen
 *   POST { action:'delete_temp', temp_files:[…] } → hochgeladene Temp-Datei(en) löschen
 * (Server-Ordner-Import „Import from server folder“ samt Modul „Uploads“ am 05.10.2026 entfernt.)
 *
 * Den frueheren Server-Ordner /church/scores (list_folder, analyze_folder, skip_folder, check_later,
 * Voranalyse preanalyze_*) gibt es seit 18.09.2026 nicht mehr — alles kommt per Upload direkt auf Drive.
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/DriveClient.php';
require_once __DIR__ . '/archive-import-helpers.php';
require_once __DIR__ . '/drive-upload-lib.php';
require_once __DIR__ . '/archive-duplicates-lib.php';

// Warnungen NIE in den Body (zerstört JSON → Safari „string did not match the expected pattern").
ini_set('display_errors', '0');
error_reporting(E_ALL);
// Große Sammelbände: Seiten-Rendering (Imagick) + Drive-Upload brauchen mehr als das 128-MB-Default.
ini_set('memory_limit', '512M');

const AI_TEMP_DIR = __DIR__ . '/../uploads/bulk-import-temp';
// Works.Completed = manueller Haken „fertig": Anlegen im Upload-Formular setzt 1 (aiInsertWork),
// leere Pflichtfelder gehen nur als Hinweis `missing` zurück.

// Server-Ordner mit bereits abgelegten Noten (Import ohne Upload) — das ist der Datei-Eingang
// des Moduls „Uploads" (APP_INBOX_DIR). Seit 22.09.2026 wieder da: ein großes Notenarchiv lädt
// man über Uploads auf den Server und importiert es von dort, statt jede Datei durch den Browser
// zu schieben. Vorab-Analysen (Stapel-Lauf) liegen daneben in .analysis/<datei>.json.
define('IMPORT_FOLDER', rtrim(getenv('APP_INBOX_DIR') ?: (dirname(church_scores_dir()) . '/inbox'), '/'));
const IMPORT_ANALYSIS_SUB = '.analysis';

// CLI (Tests/Batch) dürfen die Action-Funktionen unten wiederverwenden, ohne den
// Web-Router/Output auszuführen. Daher den Request-Handler kapseln.
if (PHP_SAPI !== 'cli') {

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
require_once __DIR__ . '/ws-notify.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

$pdo = getDB();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    if ($method === 'GET') {
        session_write_close();   // read-only → Session-Lock früh freigeben
        $action = $_GET['action'] ?? '';
        if ($action === 'lookups')    { echo json_encode(aiLookups($pdo), JSON_UNESCAPED_UNICODE); exit; }
        if ($action === 'temp_thumb') { serveTempThumb(); exit; }
        if ($action === 'temp_pdf')   { serveTempPdf(); exit; }
        http_response_code(400); echo json_encode(['error' => 'unknown action']); exit;
    }

    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);

    // Import legt Werke/Dateien an → nur für Archiv-Pfleger (Admin/Complete/MusicEditor).
    // Die reine `Archive`-Permission ist Lesezugriff.
    require_once __DIR__ . '/table-acl.php';
    if (!aclCanEditArchive()) {
        http_response_code(403);
        die(json_encode(['error' => 'Archive is read-only for you', 'code' => 'ARCHIVE_READ_ONLY']));
    }

    session_write_close();   // KI/Drive laufen lange → Session-Lock freigeben

    // multipart (Upload) vs JSON
    $action = $_POST['action'] ?? '';
    if ($action === '') {
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        $action = $in['action'] ?? '';
    } else {
        $in = $_POST;
    }

    // Schreibende Aktionen legen Works/Files/Composer an oder aendern sie. Jede Action
    // endet mit `echo ...; exit;` — deshalb per Shutdown-Hook benachrichtigen, damit
    // offene Clients (Archive, Complete) die neuen Stuecke ohne Reload sehen.
    if (in_array($action, ['import', 'import_collection', 'promote_collection', 'delete_pieces', 'attach', 'overwrite', 'fetch_recording'], true)) {
        register_shutdown_function(function () {
            wsNotify('update', 'Works', null);
            wsNotify('update', 'Files', null);
            wsNotify('update', 'Composer', null);
        });
    }

    // Admin-Ausnahmen (Benutzer.Restrictions, z. B. Assistent: keine Orgelstücke löschen) gelten auch hier,
    // nicht nur im db-proxy: Stücke löschen, Seiten löschen und Datei ersetzen (alte Datei → Papierkorb).
    if (in_array($action, ['delete_pieces', 'delete_pages', 'overwrite'], true)) {
        require_once __DIR__ . '/user-restrictions.php';
        $uidR = (int)($_SESSION['user']['id'] ?? 0);
        foreach (array_filter(array_merge([(int)($in['work_id'] ?? 0)], array_map('intval', (array)($in['ids'] ?? [])))) as $wid) {
            if (!restrictionAllowsWorkDelete($uidR, $wid)) {
                http_response_code(403);
                echo json_encode(['error' => 'You may not delete or replace files of this archive category (e.g. organ pieces).', 'code' => 'RESTRICTED_CATEGORY']);
                exit;
            }
        }
    }

    $canJob = function_exists('fastcgi_finish_request');
    // Analyse einer Temp-PDF (Direkt-Upload zu Drive → fetch_temp): KI-Lauf kann > 60 s dauern → Job.
    if ($action === 'analyze' && empty($_FILES) && !empty($in['tempFile'])) {
        if (!empty($in['async']) && $canJob) aiStartJob(fn() => analyzeTemp($pdo, $in));
        echo json_encode(analyzeTemp($pdo, $in), JSON_UNESCAPED_UNICODE); exit;
    }
    if ($action === 'analyze')           { echo json_encode(analyzeUploads($pdo), JSON_UNESCAPED_UNICODE); exit; }
    // Temp-PDF drehen / Seiten loeschen (Review) — serverseitig, damit keine 8-MB-Grenze greift.
    if ($action === 'edit_temp') {
        if (!empty($in['async']) && $canJob) aiStartJob(fn() => editTempPdf($in));
        echo json_encode(editTempPdf($in), JSON_UNESCAPED_UNICODE); exit;
    }
    // Weitere KI-Aufrufe auf der Temp-PDF: mit async:true ebenfalls als Job (60-s-Proxy).
    if (in_array($action, ['reanalyze', 'detect_sections'], true) && !empty($in['async']) && $canJob) {
        aiStartJob(fn() => match ($action) {
            'reanalyze' => reanalyzeTemp($pdo, $in),
            default     => detectSections($in),
        });
    }
    // Import verschiebt/laedt Dateien auf Drive (Abschnitte, bearbeitete Temp-PDF) → optional als Job.
    if (in_array($action, ['import', 'import_collection', 'attach', 'overwrite'], true) && !empty($in['async']) && $canJob) {
        aiStartJob(fn() => match ($action) {
            'import'            => importWork($pdo, $in),
            'import_collection' => importCollection($pdo, $in),
            'attach'            => attachToWork($pdo, $in),
            default             => overwriteFile($pdo, $in),
        });
    }
    if ($action === 'reanalyze')         { echo json_encode(reanalyzeTemp($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'check_duplicate')   { echo json_encode(checkDuplicate($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'detect_sections')   { echo json_encode(detectSections($in), JSON_UNESCAPED_UNICODE); exit; }
    // Grosse Baende: als Hintergrund-Job (siehe aiTocJobPath) — sonst kappt der Proxy nach 60 s.
    if ($action === 'analyze_toc' && !empty($in['async']) && function_exists('fastcgi_finish_request')) {
        aiStartJob(fn() => analyzeToc($pdo, $in));
    }
    // Seiten direkt auf Drive loeschen — immer als Job: der Client muss sicher erfahren, OB
    // geloescht wurde (nur dann rechnet er die Seitenzahlen um); ein 60-s-Abbruch darf das nie offen lassen.
    if ($action === 'delete_pages') {
        if (function_exists('fastcgi_finish_request')) aiStartJob(fn() => deletePdfPages($pdo, $in));
        echo json_encode(deletePdfPages($pdo, $in), JSON_UNESCAPED_UNICODE); exit;
    }
    if ($action === 'rotate_pdf') {      // grosse Baende: Download + Upload dauern → ebenfalls als Job
        if (function_exists('fastcgi_finish_request')) aiStartJob(fn() => rotatePdfFile($pdo, $in));
        echo json_encode(rotatePdfFile($pdo, $in), JSON_UNESCAPED_UNICODE); exit;
    }
    if ($action === 'toc_status')        { echo json_encode(aiTocJobStatus((string)($in['job'] ?? ''), (int)($_SESSION['user']['id'] ?? 0)), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'analyze_toc')       { echo json_encode(analyzeToc($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'import')            { echo json_encode(importWork($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'import_collection') { echo json_encode(importCollection($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'promote_collection'){ echo json_encode(promoteToCollection($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'delete_pieces')     { echo json_encode(deletePieces($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'attach')            { echo json_encode(attachToWork($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'overwrite')         { echo json_encode(overwriteFile($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'fetch_recording')   { echo json_encode(fetchRecording($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'save_temp')         { echo json_encode(saveTempPdf($in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'delete_temp')       { echo json_encode(deleteTemp($in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'wishlist_extract')  { echo json_encode(wishlistExtract($in), JSON_UNESCAPED_UNICODE); exit; }
    if ($action === 'wishlist_promote')  { echo json_encode(wishlistPromote($pdo, $in), JSON_UNESCAPED_UNICODE); exit; }

    http_response_code(400); echo json_encode(['error' => 'unknown action']);
} catch (\Throwable $e) {
    http_response_code(500); echo json_encode(['error' => $e->getMessage()]);
}

} // Ende Web-Router (PHP_SAPI !== 'cli')

// ─────────────────────────────────────────────────────────────────────────

/**
 * Keep-Alive für lange KI-Schleifen: schiebt ein Whitespace-Byte raus und flusht es bis
 * zum Reverse-Proxy durch. nginx/Apache setzen ihren proxy_read_timeout bei jedem empfangenen
 * Byte zurück → kein 504 mehr, auch wenn die Gesamtanalyse weit über 60 s läuft. Führendes
 * Whitespace ist in JSON unbedeutend, der Client-`response.json()` verträgt es problemlos.
 */
function aiKeepAlive(): void {
    if (PHP_SAPI === 'cli') return;
    if (!empty($GLOBALS['AI_TOC_JOB'])) return;   // Hintergrund-Job: die Verbindung ist schon zu
    @set_time_limit(120);
    echo ' ';
    @ob_flush();
    @flush();
}

/** Stellt sicher, dass das Temp-Verzeichnis existiert + räumt Dateien > 2h auf. */
function aiEnsureTempDir(): string {
    if (!is_dir(AI_TEMP_DIR)) @mkdir(AI_TEMP_DIR, 0775, true);
    foreach (glob(AI_TEMP_DIR . '/*.pdf') ?: [] as $f) {
        if (filemtime($f) < time() - 7200) @unlink($f);
    }
    return AI_TEMP_DIR;
}

/** Validiert einen tempFile-Namen und gibt den absoluten Pfad zurück (oder null). */
function aiTempPath(string $name): ?string {
    $name = basename($name);
    if ($name === '' || !preg_match('/^[a-f0-9]{16}_.+\.pdf$/i', $name)) return null;
    $path = AI_TEMP_DIR . '/' . $name;
    if (!is_file($path)) return null;
    // Benutzt = frisch: aiEnsureTempDir() räumt nach 2 h ohne Zugriff auf — ein langer Review
    // (Direkt-Upload: Analyse, Vorschau, Import) soll seine Arbeitskopie nicht verlieren.
    if (@filemtime($path) < time() - 600) @touch($path);
    return $path;
}

/**
 * Erster KI-Lauf: alle hochgeladenen PDFs analysieren (erste 4 Seiten) + Dedup.
 */
function analyzeUploads(PDO $pdo): array {
    require_once __DIR__ . '/claude-service.php';
    $tempDir = aiEnsureTempDir();

    // $_FILES['pdfs'] normalisieren (multi)
    if (empty($_FILES['pdfs'])) { http_response_code(400); return ['error' => 'No PDFs uploaded']; }
    $files = [];
    $f = $_FILES['pdfs'];
    if (is_array($f['name'])) {
        for ($i = 0; $i < count($f['name']); $i++) {
            if ($f['error'][$i] !== UPLOAD_ERR_OK) continue;
            if (strtolower(pathinfo($f['name'][$i], PATHINFO_EXTENSION)) !== 'pdf') continue;
            $files[] = ['name' => $f['name'][$i], 'tmp_name' => $f['tmp_name'][$i]];
        }
    } elseif ($f['error'] === UPLOAD_ERR_OK && strtolower(pathinfo($f['name'], PATHINFO_EXTENSION)) === 'pdf') {
        $files[] = ['name' => $f['name'], 'tmp_name' => $f['tmp_name']];
    }
    if (!$files) { http_response_code(400); return ['error' => 'No valid PDF files']; }
    if (count($files) > 30) { http_response_code(400); return ['error' => 'Maximum 30 PDFs at a time']; }

    $claude = aiClaudeOrNull();
    $tunes  = aiLoadTunes($pdo);
    $results = [];
    $batchSha = [];   // sha1 → tempFile (Duplikate INNERHALB des Drops erkennen)

    foreach ($files as $file) {
        $tempId   = bin2hex(random_bytes(8));
        $safeName = preg_replace('/[^a-zA-Z0-9._-]/', '_', $file['name']);
        $tempName = $tempId . '_' . $safeName;
        $tempPath = $tempDir . '/' . $tempName;
        if (!move_uploaded_file($file['tmp_name'], $tempPath)) {
            $results[] = ['filename' => $file['name'], 'error' => 'Upload failed'];
            continue;
        }

        $sha1 = sha1_file($tempPath) ?: '';
        $res  = analyzeOnePdf($pdo, $claude, $tempPath, $file['name'], $tunes);
        $res['filename'] = $file['name'];
        $res['tempFile'] = $tempName;
        $res['sha1']     = $sha1;

        // Duplikat-Erkennung INNERHALB des Drops
        if ($sha1 !== '' && isset($batchSha[$sha1])) {
            $res['batchDuplicateOf'] = $batchSha[$sha1];
        } elseif ($sha1 !== '') {
            $batchSha[$sha1] = $tempName;
        }

        // Cross-Archiv-Dedup: SHA-1 exakt + Titel/Komponist/Opus (archiveFindDuplicates)
        $res += aiDuplicateInfo($pdo, $res, $sha1);

        $results[] = $res;
    }

    return ['ok' => true, 'results' => $results];
}

// ── Server-Ordner (Datei-Eingang) ───────────────────────────────────────────
/** Merkliste der übersprungenen Dateien (kommen beim nächsten Mal ans Ende). */
function aiSkipFile(): string { return IMPORT_FOLDER . '/.import-skipped.json'; }
function aiReadSkipped(): array {
    $j = @file_get_contents(aiSkipFile());
    $d = $j ? json_decode($j, true) : [];
    return is_array($d) ? $d : [];
}
/** Pfad der Vorab-Analyse zu einer Datei im Server-Ordner (Stapel-Lauf), oder null. */
function aiFolderAnalysisPath(string $name): string {
    return IMPORT_FOLDER . '/' . IMPORT_ANALYSIS_SUB . '/' . preg_replace('/[^A-Za-z0-9._-]+/', '_', $name) . '.json';
}

/** PDFs im Server-Ordner; nie Übersprungenes zuerst. */
function listServerFolder(): array {
    $files = [];
    $skipped = aiReadSkipped();
    if (is_dir(IMPORT_FOLDER)) {
        foreach (glob(IMPORT_FOLDER . '/*.{pdf,PDF}', GLOB_BRACE) ?: [] as $p) {
            if (!is_file($p)) continue;
            $n = basename($p);
            // Kategorie aus der Vorab-Analyse — damit der Import nach Kategorien abgearbeitet werden kann
            $cat = null;
            $af = aiFolderAnalysisPath($n);
            $analyzed = is_file($af);
            if ($analyzed) {
                $d = json_decode((string)@file_get_contents($af), true);
                $cat = isset($d['result']['categoryId']) ? (int)$d['result']['categoryId'] : null;
            }
            $files[] = ['name' => $n, 'size' => filesize($p), 'skipped' => isset($skipped[$n]),
                        'analyzed' => $analyzed, 'categoryId' => $cat ?: null];
        }
        usort($files, function ($a, $b) use ($skipped) {
            $sa = $skipped[$a['name']] ?? 0;
            $sb = $skipped[$b['name']] ?? 0;
            if ($sa !== $sb) return $sa <=> $sb;
            return strcmp($a['name'], $b['name']);
        });
        // Einträge zu inzwischen importierten/gelöschten Dateien aufräumen
        $present = array_column($files, 'name');
        $clean = array_intersect_key($skipped, array_flip($present));
        if (count($clean) !== count($skipped)) @file_put_contents(aiSkipFile(), json_encode($clean, JSON_UNESCAPED_UNICODE), LOCK_EX);
        $skipped = $clean;
    }
    // Namen der vorkommenden Kategorien (fuer die Auswahl im Import)
    $categories = [];
    $ids = array_values(array_unique(array_filter(array_column($files, 'categoryId'))));
    if ($ids) {
        $st = getDB()->query("SELECT id, Category FROM Category WHERE id IN (" . implode(',', array_map('intval', $ids)) . ")");
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $c) $categories[(string)$c['id']] = $c['Category'];
    }
    return ['ok' => true, 'folder' => IMPORT_FOLDER, 'count' => count($files), 'categories' => $categories,
            'skippedCount' => count($skipped), 'analyzedCount' => count(array_filter($files, fn($f) => $f['analyzed'])),
            'files' => $files];
}

/**
 * Datei aus dem Server-Ordner in den Import ziehen: Temp-Kopie anlegen und analysieren.
 * Liegt eine Vorab-Analyse mit passendem SHA-1 daneben (Stapel-Lauf), wird sie genommen —
 * dann kostet das Durchklicken keinen KI-Aufruf mehr.
 */
function analyzeFolderFile(PDO $pdo, array $in): array {
    require_once __DIR__ . '/claude-service.php';
    $name = basename((string)($in['file'] ?? ''));
    if ($name === '' || strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'pdf') {
        http_response_code(400); return ['error' => 'file (PDF) needed'];
    }
    $src = IMPORT_FOLDER . '/' . $name;
    if (!is_file($src)) { http_response_code(404); return ['error' => 'File is not in the server folder']; }

    $tempDir  = aiEnsureTempDir();
    $tempName = bin2hex(random_bytes(8)) . '_' . preg_replace('/[^a-zA-Z0-9._-]/', '_', $name);
    $tempPath = $tempDir . '/' . $tempName;
    if (!@copy($src, $tempPath)) { http_response_code(500); return ['error' => 'Could not copy the file to the temp folder']; }

    $shrunk = aiShrinkTemp($tempPath);
    $sha1 = sha1_file($tempPath) ?: '';

    $res = null;
    $pre = @file_get_contents(aiFolderAnalysisPath($name));
    if ($pre && ($cached = json_decode($pre, true)) && is_array($cached) && !empty($cached['result'])) {
        // Vorab-Analyse merkt sich den SHA-1 der QUELLDATEI — die Temp-Kopie ist nach dem
        // Verkleinern eine andere Datei, taugt also nicht zum Vergleich.
        $srcSha = sha1_file($src) ?: '';
        // Der Dateiname der Vorab-Analyse ist entschärft („O Come, All Ye Faithful" und
        // „O Come All Ye Faithful" ergeben denselben Pfad) → Name UND SHA-1 prüfen.
        $sameName = empty($cached['name']) || $cached['name'] === $name;
        if ($sameName && (empty($cached['srcSha1']) || $cached['srcSha1'] === $srcSha)) {
            $res = $cached['result'];
            $res['preanalyzed'] = true;
        }
    }
    if ($res === null) $res = analyzeOnePdf($pdo, aiClaudeOrNull(), $tempPath, $name, aiLoadTunes($pdo));

    $res['filename']   = $name;
    $res['tempFile']   = $tempName;
    $res['sha1']       = $sha1;
    $res['sourceFile'] = $name;   // Marker: Quelle = Server-Ordner
    if ($shrunk) $res['shrunk'] = $shrunk;
    $res += aiDuplicateInfo($pdo, $res, $sha1);
    return ['ok' => true, 'results' => [$res]];
}

/** „Später": Datei bleibt liegen, rutscht aber ans Ende der Liste. */
function skipFolderFile(array $in): array {
    $name = basename(trim((string)($in['file'] ?? '')));
    if ($name === '' || strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'pdf') return ['error' => 'bad file'];
    if (!is_file(IMPORT_FOLDER . '/' . $name)) return ['error' => 'not found'];
    $skipped = aiReadSkipped();
    $skipped[$name] = ($skipped ? max($skipped) : 0) + 1;
    @file_put_contents(aiSkipFile(), json_encode($skipped, JSON_UNESCAPED_UNICODE), LOCK_EX);
    return ['ok' => true, 'file' => $name];
}

/**
 * „Delete" im Import: Datei aus dem Server-Ordner nehmen, damit sie beim naechsten Oeffnen nicht
 * wieder auftaucht. Sie wandert nach .deleted/ (Papierkorb, nach 30 Tagen von housekeeping-cron
 * geloescht) — die App zeigt sie nirgends mehr an; Vorab-Analyse und „Spaeter"-Eintrag gehen mit.
 */
function deleteFolderFile(array $in): array {
    $name = basename(trim((string)($in['file'] ?? '')));
    if ($name === '' || strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'pdf') return ['error' => 'bad file'];
    $src = IMPORT_FOLDER . '/' . $name;
    if (!is_file($src)) return ['ok' => true, 'file' => $name, 'gone' => true];
    $trash = IMPORT_FOLDER . '/.deleted';
    if (!is_dir($trash)) @mkdir($trash, 0775, true);
    if (!@rename($src, $trash . '/' . church_file_stamp() . '_' . $name)) {
        http_response_code(500);
        return ['error' => 'Could not delete the file from the server folder'];
    }
    @unlink(aiFolderAnalysisPath($name));
    $skipped = aiReadSkipped();
    if (isset($skipped[$name])) { unset($skipped[$name]); @file_put_contents(aiSkipFile(), json_encode($skipped, JSON_UNESCAPED_UNICODE), LOCK_EX); }
    error_log('[archive-import] deleted from server folder: ' . $name);
    return ['ok' => true, 'file' => $name];
}

/** Aus dem Server-Ordner importierte Werke (samt Sammelband-Stücken) als OLQA-Archiv markieren. */
function aiMarkOlqaArchive(PDO $pdo, int $workId, array $in): void {
    if (trim((string)($in['sourceFile'] ?? '')) === '' || $workId <= 0) return;
    try {
        $ids = $pdo->prepare("SELECT id FROM Works WHERE (id = ? OR ParentWorkID = ?) AND COALESCE(OLQAArchive, 0) <> 1");
        $ids->execute([$workId, $workId]);
        $pdo->prepare("UPDATE Works SET OLQAArchive = 1 WHERE id = ? OR ParentWorkID = ?")->execute([$workId, $workId]);
        require_once __DIR__ . '/activity-log.php';
        churchActivityLogMany($pdo, 'update', 'Works', $ids->fetchAll(PDO::FETCH_COLUMN), ['OLQAArchive' => 1], null, 'archive-import');
    } catch (Throwable $e) { error_log('[archive-import] OLQAArchive: ' . $e->getMessage()); }
}

/** Nach erfolgreichem Import: Quelldatei (und ihre Vorab-Analyse) aus dem Server-Ordner entfernen. */
function aiRemoveSourceFile(array $in): void {
    $name = basename(trim((string)($in['sourceFile'] ?? '')));
    if ($name === '' || strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'pdf') return;
    $p = IMPORT_FOLDER . '/' . $name;
    if (is_file($p)) @unlink($p);
    @unlink(aiFolderAnalysisPath($name));
    $skipped = aiReadSkipped();
    if (isset($skipped[$name])) { unset($skipped[$name]); @file_put_contents(aiSkipFile(), json_encode($skipped, JSON_UNESCAPED_UNICODE), LOCK_EX); }
}

/**
 * Analyse einer bereits auf dem Server liegenden Temp-PDF (Direkt-Upload: Drive → fetch_temp).
 * $in: {tempFile, filename?, stagedFileId?}. Gleiche Antwortform wie analyzeUploads.
 */
function analyzeTemp(PDO $pdo, array $in): array {
    require_once __DIR__ . '/claude-service.php';
    $tempName = basename((string)($in['tempFile'] ?? ''));
    $path = aiTempPath($tempName);
    // code: der Browser holt die Temp-Kopie beim Wiederholen neu von Drive (und bietet kein „Fill in by hand" an)
    if (!$path) { http_response_code(404); return ['error' => 'Temp file not found — please upload the file again.', 'code' => 'TEMP_MISSING']; }
    $name = trim((string)($in['filename'] ?? '')) ?: (string)preg_replace('/^[a-f0-9]{16}_/i', '', $tempName);

    // Grosse Datei? Erst verkleinern (siehe aiShrinkTemp), dann analysieren — der SHA-1 gilt
    // danach fuer die kleine Fassung, die auch importiert wird.
    $shrunk = aiShrinkTemp($path);
    $sha1 = sha1_file($path) ?: '';
    // Immer frisch analysieren — die alten Vorab-Speicher (scores/_preanalysis, _analyse.json) sind
    // seit 18.09.2026 stillgelegt: sie lieferten veraltete Rubriken und unvollstaendige Stuecklisten.
    $claude = aiClaudeOrNull();
    $res = analyzeOnePdf($pdo, $claude, $path, $name, aiLoadTunes($pdo));
    $res += aiLicenseSuggestion($claude, $path, $res);
    $res['filename'] = $name;
    $res['tempFile'] = $tempName;
    $res['sha1']     = $sha1;
    if ($shrunk) { $res['shrunk'] = $shrunk; $res['pageCount'] = $res['pageCount'] ?? 0; }
    $staged = trim((string)($in['stagedFileId'] ?? ''));
    if ($staged !== '') $res['stagedFileId'] = $staged;
    $res += aiDuplicateInfo($pdo, $res, $sha1);
    return ['ok' => true, 'results' => [$res]];
}

/**
 * Lizenz-Vorschlag beim Upload (OLQA, 06.10.2026): Copyright-Angabe des Blatts wörtlich lesen
 * (api/license-credits-lib.php) → `copyright` + `license_source` als Vorbefüllung im Formular.
 * Nicht bei Orgelwerken (werden nicht gemeldet) und Sammelbänden (Angabe steht je Stück).
 * Fehler bremsen den Upload nie — dann gibt es eben keinen Vorschlag.
 */
function aiLicenseSuggestion(?ClaudeService $claude, string $path, array $res): array {
    if (!$claude || !empty($res['error']) || !empty($res['isCollection']) || ($res['rubrik'] ?? '') === 'orgel') return [];
    try {
        require_once __DIR__ . '/license-credits-lib.php';
        $credit = lcCreditFromPdf($claude, $path);
        if ($credit === '') return [];
        $upward = preg_match('/Upward/i', (string)($res['composer'] ?? '')) ? LC_UPWARD : null;
        $sug = lcSuggestion($credit, (string)($res['title'] ?? ''), $upward);
        return ['copyright' => $sug['copyright'], 'license_source' => $sug['license']];
    } catch (\Throwable $e) {
        error_log('[archive-import] license credit: ' . $e->getMessage());
        return [];
    }
}

/**
 * Duplikat-Verdacht zu einem Analyse-Ergebnis (api/archive-duplicates-lib.php, Komponist immer mit).
 * @return array {duplicates:[Kandidaten], exactDuplicate: bool, hasStrong: bool}
 */
function aiDuplicateInfo(PDO $pdo, array $res, string $sha1 = '', int $excludeWorkId = 0): array {
    try {
        $cands = archiveFindDuplicates($pdo, [
            'sha1' => $sha1, 'title' => (string)($res['title'] ?? ''), 'composerName' => (string)($res['composer'] ?? ''),
            'composerId' => (int)($res['composerId'] ?? 0), 'opus' => (string)($res['opus'] ?? ''),
            'categoryId' => (int)($res['categoryId'] ?? 0), 'tuneId' => (int)($res['tune_id'] ?? $res['tuneId'] ?? 0),
            'excludeWorkId' => $excludeWorkId, 'limit' => 6,
        ]);
    } catch (\Throwable $e) {
        error_log('[archive-import] duplicates: ' . $e->getMessage());
        $cands = [];
    }
    $exact = false;
    foreach ($cands as $c) if (($c['reason'] ?? '') === 'same_file') { $exact = true; break; }
    return ['duplicates' => $cands, 'exactDuplicate' => $exact, 'hasStrong' => archiveHasStrongDuplicate($cands)];
}

/**
 * Grosse Scans beim Upload verkleinern — derselbe Schritt, den frueher die Server-Voranalyse
 * gemacht hat (scripts/lib/score-prepare-lib.php spCompress: Ghostscript /prepress, behaelt
 * 300 dpi, JPEG-2000 → JPEG). Uebernommen wird das Ergebnis nur, wenn die Seitenzahl stimmt,
 * mindestens 15 % gespart werden und Stichprobenseiten gerendert praktisch gleich aussehen —
 * sonst bleibt die Datei unveraendert.
 *
 * Arbeitet auf der TEMP-Kopie. Der Aufrufer meldet das Ergebnis als `shrunk` an den Browser;
 * der setzt `tempEdited`, damit die kleine Fassung ins Archiv wandert und nicht die hochgeladene.
 *
 * @return array|null ['before','after','pct'] wenn verkleinert, sonst null
 */
function aiShrinkTemp(string $path, int $pageCount = 0): ?array {
    $before = (int)@filesize($path);
    if ($before < AI_SHRINK_MIN_BYTES) return null;
    $mtime = (int)@filemtime($path);
    try {
        require_once __DIR__ . '/../scripts/lib/score-prepare-lib.php';
        $pages = $pageCount > 0 ? $pageCount : spPageCount($path);
        if ($pages < 1) return null;
        $out = $path . '.small.pdf';
        $r = spCompress($path, $out, $pages);
        if (empty($r['changed']) || !is_file($out)) { @unlink($out); return null; }
        // Inzwischen im Review bearbeitet (edit_temp nach Stop → „Fill in by hand")? Dann nicht ueberschreiben.
        clearstatcache(true, $path);
        if ((int)@filesize($path) !== $before || (int)@filemtime($path) !== $mtime) { @unlink($out); return null; }
        if (!@rename($out, $path)) { @unlink($out); return null; }
        $after = (int)@filesize($path);
        error_log(sprintf('[archive-import] shrink %s: %d → %d Bytes (%s)', basename($path), $before, $after, $r['reason'] ?? ''));
        return ['before' => $before, 'after' => $after, 'pct' => (int)round(100 - $after / max(1, $before) * 100)];
    } catch (\Throwable $e) {
        error_log('[archive-import] shrink failed: ' . $e->getMessage());
        return null;
    }
}

/** ClaudeService — oder null, wenn fuer diese Instanz keine KI eingerichtet ist (kein Key, kein Bedrock). */
function aiClaudeOrNull(): ?ClaudeService {
    return ai_provider() === 'none' ? null : new ClaudeService();
}

/**
 * Eine PDF analysieren: erste min(4, pageCount) Seiten an Claude (Multi-Image),
 * Titel/Komponist/Opus/Rubrik/Tune/Confidence + Seiten-Anzahl + Thumbnail (Seite 1).
 * Ohne KI ($claude = null): nur Seitenzahl, Thumbnail und Titel aus dem Dateinamen.
 * `ai`: true = KI hat gelesen, false = keine KI eingerichtet; bei KI-Fehler zusaetzlich `error`.
 */
function analyzeOnePdf(PDO $pdo, ?ClaudeService $claude, string $tempPath, string $origName, array $tunes): array {
    $pageCount = aiCountPdfPages($tempPath);
    $pagesToSend = $claude ? min(4, $pageCount) : min(1, $pageCount);   // ohne KI nur Seite 1 (Thumbnail)

    $thumb = null;                 // Seite-1-Thumbnail für Tabelle/Split-Screen
    $content = [['type' => 'text', 'text' =>
        "Dies sind die ersten $pagesToSend Seite(n) eines Notenstücks (gesamt $pageCount Seiten). "
        . "Dateiname: „" . $origName . "\""]];
    for ($p = 1; $p <= $pagesToSend; $p++) {
        $b64 = aiRenderPage($tempPath, $p, 1000);
        if (!$b64) continue;
        if ($p === 1) $thumb = aiThumb($b64, 480);
        $content[] = ['type' => 'text', 'text' => "--- Seite $p ---"];
        $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b64]];
    }

    // Ohne KI bzw. bei KI-Fehler: Felder von Hand, Titel aus dem Dateinamen
    $byHand = fn(?string $error) => ['title' => aiTitleFromFilename($origName), 'composer' => '', 'opus' => '',
        'rubrik' => 'other', 'categoryId' => null, 'tune' => '', 'tune_id' => null,
        'confidence' => $claude ? 'low' : '', 'pageCount' => $pageCount, 'thumb' => $thumb,
        'error' => $error, 'ai' => (bool)$claude];
    if (!$claude) return $byHand(null);

    $prompt = <<<PROMPT
Analysiere dieses Notenstück anhand der ersten Seiten. Wichtige Infos (Titel, Komponist,
Besetzung) stehen oft nicht nur auf Seite 1, sondern auch auf Seite 2-4 — werte alle aus.

Dieses PDF hat $pageCount Seiten. WICHTIG: Ab ca. 40 Seiten ist es MEISTENS ein Sammelband
(mehrere eigenständige Stücke, oft mit Titelblatt/Inhaltsverzeichnis auf Seite 1).

Bestimme:
- is_collection: true, wenn dies ein SAMMELBAND/eine Sammlung mehrerer eigenständiger Stücke ist
  (Titelblatt oder Inhaltsverzeichnis auf Seite 1, viele Seiten). Sonst false.
- title: bei is_collection=false der Titel des Stücks (ohne Opus-/Werkverzeichnis-Nummer und ohne
  Untertitel). Bei is_collection=true ist `title` der GESAMTTITEL des Bandes, wie er auf dem
  Titelblatt/der ERSTEN SEITE steht (z.B. „Orgelbuch zum Gotteslob", „Album für die Jugend, Op. 68") —
  NICHT der Titel des ersten enthaltenen Stücks.
- subtitle: die bis zu ZWEI Zeilen direkt UNTER dem Titel, wörtlich (z.B. „Third Sunday of Advent",
  „Communion Antiphon — Year B", „for SATB choir and organ"); stehen dort Sonntag/Fest oder Lesejahr,
  gehören sie HIERHER, nicht in den Titel. Keine Zeile → null.
  REIHEN-/SERIENTITEL sind NIE der Titel eines Einzelstücks: Steht oben z.B. „Communion Antiphons
  for Advent", „Communion Antiphons for Ordinary Time", „Psalms for Lent", „Entrance Antiphons …",
  dann ist `title` der Titel des EIGENTLICHEN Stücks darunter (meist der Antiphon-/Kehrverstext,
  z.B. „Behold, a Virgin Shall Conceive"). Der Dateiname nennt ihn oft ebenfalls
  („Advent 4 - Behold, A Virgin Shall Conceive - choral") — nimm ihn als Hilfe.
- composer: der Komponist der MUSIK als „Nachname, Vorname". Stehen mehrere Namen auf dem Blatt
  (z.B. Textdichter/Autor des Liedtexts, Bearbeiter/arr., Übersetzer), ist `composer` IMMER der
  Komponist der MUSIK/Vertonung — NICHT der Textdichter/Lyriker. Nur wenn zusätzlich ein echter
  Mit-Komponist/Bearbeiter beteiligt ist, weitere mit Semikolon: „Bach, Johann Sebastian; Reger, Max".
  Erkennst du auf Seite 1, dass der GANZE Band ausschließlich Werke EINES Komponisten enthält, ist
  `composer` dieser eine Komponist. Unbekannt → null (NICHT „Unbekannt").
- opus: Werkverzeichnis-/Opus-Angabe (z.B. BWV 565, BuxWV 161, Op. 65, HWV 295); sonst null.
- rubrik: "chor" wenn es ein CHORWERK ist (Singstimmen SATB/gemischter Chor/Vokalsatz, mit oder
  ohne Begleitung), "orgel" wenn es ein ORGELWERK ist (Solo-Orgel oder Orgel + Instrument),
  sonst "other".
- organ_four_hands: true, wenn es ein ORGELWERK für ZWEI Spieler / zu VIER HÄNDEN (und Füßen) ist
  (Hinweise: „zu vier Händen", „für Orgel zu 4 Händen", „4 hands", „four hands", „organ duet/duett",
  „à quatre mains", „a quattro mani", zwei Spieler an einer Orgel). Sonst false. NICHT erfinden.
- tune: NUR wenn das Stück erkennbar auf einer ETABLIERTEN, benannten Kirchenlied-Melodie
  (Hymn Tune) basiert (z.B. „HYFRYDOL", „NUN DANKET", „EIN FESTE BURG"). ERFINDE KEINEN Tune
  und mache NICHT den Titel zum Tune. Im Zweifel null.
- voicing: Besetzung des Chorsatzes, falls erkennbar — IMMER auf ENGLISCH, wie in amerikanischen
  Chorausgaben (z.B. „SATB", „SAB", „SSA", „TTBB", „Unison", „SB", „3-part", „SATB + soloists");
  NIE deutsch („Einstimmig" → „Unison", „2-stimmig"/zweistimmig → „SB"). Sonst null. NICHT erfinden.
- publisher: Notenverlag, falls eindeutig auf dem Blatt (Copyright/Logo/Footer) erkennbar
  (z.B. „GIA", „OCP", „Hope", „Augsburg Fortress", „Oxford"); sonst null. Bei „GIA Publications"
  → „GIA". NICHT raten — nur bei klarer Quelle.
- key: Tonart des Stücks — aus den Vorzeichen am Anfang UND dem Schlusston/-akkord (Dur oder die
  parallele Moll). Genau im Format „G-Major", „Eb-Major", „F#-Major", „Gb-Major" bzw. „d-minor", „f#-minor",
  „bb-minor", „eb-minor" (Dur mit großem Buchstaben, Moll klein; 6 ♯ = F#-Major/d#-minor, 6 ♭ = Gb-Major/eb-minor). Bei Sammlungen, Gregorianik ohne Tonart oder
  wenn nicht erkennbar: null.
- confidence: "high" | "medium" | "low".

WICHTIG zu Anführungszeichen: Enthält ein Titel einen zitierten Lied-/Choralnamen (z.B.
Variations on „Dank sei dir, Herr"), gib den VOLLSTÄNDIGEN Titel inkl. dieses Teils zurück und
verwende dafür TYPOGRAFISCHE Anführungszeichen („…") — NIEMALS gerade Anführungszeichen (") innerhalb
eines JSON-String-Werts (das würde das JSON zerstören). Kürze den Titel NIE am Anführungszeichen ab.

Antworte AUSSCHLIESSLICH mit dem JSON-Objekt, kein Vortext, keine Code-Fences:
{"is_collection":true|false,"title":"…","composer":"Nachname, Vorname oder null","opus":"… oder null","subtitle":"bis zu 2 Zeilen unter dem Titel oder null","rubrik":"chor|orgel|other","organ_four_hands":true|false,"tune":"TUNE-NAME oder null","voicing":"z.B. SATB oder null","publisher":"z.B. GIA oder null","key":"z.B. G-Major oder null","confidence":"high|medium|low"}
PROMPT;
    $content[] = ['type' => 'text', 'text' => $prompt];

    try {
        $resp = $claude->chat([['role' => 'user', 'content' => $content]],
            ['feature' => 'archive-import', 'max_tokens' => 700, 'temperature' => 0, 'rate_limit' => 5000]);
        $txt = trim($resp['text'] ?? '');
    } catch (Throwable $e) {
        error_log('[archive-import] Claude: ' . $e->getMessage());
        return $byHand('AI analysis failed: ' . $e->getMessage());
    }

    $data = aiExtractJson($txt) ?: [];

    $title = aiStripQuotes((string)($data['title'] ?? ''));
    if (strtolower($title) === 'null') $title = '';
    if (aiIsJunkTitle($title)) $title = aiTitleFromFilename($origName);

    $composer = trim((string)($data['composer'] ?? ''));
    if (strtolower($composer) === 'null') $composer = '';
    $composer = aiCleanComposer($composer);

    [$title, $opus] = aiTitleOpus($title, trim((string)($data['opus'] ?? '')));

    $rubrik = strtolower(trim((string)($data['rubrik'] ?? 'other')));
    if (!in_array($rubrik, ['chor', 'orgel', 'other'], true)) $rubrik = 'other';
    $fourHands = !empty($data['organ_four_hands']) && $data['organ_four_hands'] !== 'false';
    // „Organ" selbst ist seit der Aufteilung nur noch Klammer-Rubrik (keine Werke) → Orgelwerke
    // landen als Vorschlag in „Organ (Literature)"; ohne diese Kategorie wie bisher in „Organ".
    $categoryId = $rubrik === 'chor' ? AI_CAT_CHOIR
        : ($rubrik === 'orgel' ? ($fourHands ? AI_CAT_ORGAN_4HF : (aiCategoryIdByName($pdo, 'Organ (Literature)') ?? AI_CAT_ORGAN)) : null);

    // Tune nur bei echtem DB-Treffer übernehmen (KI erfindet sonst)
    $tuneName = trim((string)($data['tune'] ?? ''));
    if (strtolower($tuneName) === 'null') $tuneName = '';
    $tuneId = null;
    if ($tuneName !== '') {
        $m = aiMatchTune($tuneName, '', $tunes);
        if ($m) { $tuneId = $m['id']; $tuneName = $m['name']; } else { $tuneName = ''; }
    }

    // Serien-Ueberschrift als Titel („Communion Antiphons for Advent")? Dann den Stuecktitel aus dem
    // Dateinamen nehmen: „Advent 4 - Behold, A Virgin Shall Conceive - choral" → 2. Abschnitt.
    // Nur bei einer echten Serien-Ueberschrift ersetzen — sonst bleibt der erkannte Titel stehen
    // (bis 01.10.2026 wurde $title hier mit null ueberschrieben: Einzelwerke kamen ohne Titel an)
    $seriesTitle = aiTitleFromSeriesHeader((string)($data['title'] ?? ''), $origName, !empty($data['is_collection']));
    if ($seriesTitle !== null) { $title = $seriesTitle; $data['title'] = $seriesTitle; }

    $voicing = trim((string)($data['voicing'] ?? ''));
    if (strtolower($voicing) === 'null') $voicing = '';
    $voicing = (string)aiNormalizeVoicing($voicing);   // falls die KI doch „Einstimmig" schreibt

    $publisher = trim((string)($data['publisher'] ?? ''));
    if (strtolower($publisher) === 'null') $publisher = '';
    if (stripos($publisher, 'gia') !== false) $publisher = 'GIA';   // „GIA Publications" → „GIA"

    $isCollection = !empty($data['is_collection']) && $data['is_collection'] !== 'false';

    $subtitle = trim((string)($data['subtitle'] ?? ''));
    if (strtolower($subtitle) === 'null') $subtitle = '';

    return [
        'title'        => $title,
        'subtitle'     => mb_substr($subtitle, 0, 300),   // Sonntag/Fest steht oft hier (Sonntags-Vorschlaege)
        'composer'     => $composer,
        'opus'         => $opus,
        'isCollection' => $isCollection,
        'rubrik'       => $rubrik,
        'categoryId' => $categoryId,
        'tune'       => $tuneName,
        'tune_id'    => $tuneId,
        'voicing'    => $voicing,
        'publisher'  => $publisher,
        'key'        => $isCollection ? null : aiNormalizeKey((string)($data['key'] ?? '')),
        'confidence' => $data['confidence'] ?? 'low',
        'pageCount'  => $pageCount,
        'thumb'      => $thumb,
        'error'      => null,
        'ai'         => true,
    ];
}

/**
 * Gezielte Neu-Analyse aus dem Review-Dialog, wenn der erste Lauf Titel/Komponist nicht
 * erkannt hat. Analysiert AB der aktuell betrachteten Seite (Standard: 1) bis zu 4 Seiten —
 * so lassen sich Stücke erfassen, deren Titelblatt erst auf einer späteren Seite steht.
 * Liefert nur title/composer/opus zurück, um die übrigen Eingaben des Users nicht zu überschreiben.
 */
function reanalyzeTemp(PDO $pdo, array $in): array {
    require_once __DIR__ . '/claude-service.php';
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    if (!$path) { http_response_code(400); return ['error' => 'tempFile required']; }

    $pageCount = aiCountPdfPages($path);
    $startPage = max(1, min((int)($in['page'] ?? 1), $pageCount));
    $endPage   = min($pageCount, $startPage + 3);

    $content = [['type' => 'text', 'text' =>
        "Dies sind die Seiten $startPage bis $endPage eines Notenstücks (gesamt $pageCount Seiten)."]];
    for ($p = $startPage; $p <= $endPage; $p++) {
        $b64 = aiRenderPage($path, $p, 1000);
        if (!$b64) continue;
        $content[] = ['type' => 'text', 'text' => "--- Seite $p ---"];
        $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b64]];
    }

    $prompt = <<<PROMPT
Bestimme aus diesen Notenseiten Titel und Komponist möglichst genau. Wichtige Infos stehen oft
nicht nur auf der ersten Seite — werte alle gezeigten Seiten aus.

- title: der Titel des Stücks (ohne Opus-/Werkverzeichnis-Nummer und ohne Untertitel).
- composer: der Komponist der MUSIK als „Nachname, Vorname". Stehen mehrere Namen auf dem Blatt
  (Textdichter, Bearbeiter/arr., Übersetzer), ist `composer` IMMER der Komponist der MUSIK —
  NICHT der Textdichter. Weitere echte Mit-Komponisten/Bearbeiter mit Semikolon trennen.
  Unbekannt → null (NICHT „Unbekannt").
- opus: Werkverzeichnis-/Opus-Angabe (z.B. BWV 565, Op. 65); sonst null.

WICHTIG zu Anführungszeichen: Verwende innerhalb der JSON-Werte NUR typografische Anführungszeichen
(„…"), NIEMALS gerade ("). Kürze den Titel NIE am Anführungszeichen ab.

Antworte AUSSCHLIESSLICH mit dem JSON-Objekt, kein Vortext, keine Code-Fences:
{"title":"…","composer":"Nachname, Vorname oder null","opus":"… oder null","confidence":"high|medium|low"}
PROMPT;
    $content[] = ['type' => 'text', 'text' => $prompt];

    try {
        $claude = new ClaudeService();
        $resp = $claude->chat([['role' => 'user', 'content' => $content]],
            ['feature' => 'archive-import', 'max_tokens' => 500, 'temperature' => 0, 'rate_limit' => 5000]);
        $data = aiExtractJson(trim($resp['text'] ?? '')) ?: [];
    } catch (Throwable $e) {
        error_log('[archive-import] reanalyze Claude: ' . $e->getMessage());
        http_response_code(502);
        return ['error' => 'AI analysis failed'];
    }

    $title = aiStripQuotes((string)($data['title'] ?? ''));
    if (strtolower($title) === 'null' || aiIsJunkTitle($title)) $title = '';

    $composer = trim((string)($data['composer'] ?? ''));
    if (strtolower($composer) === 'null') $composer = '';
    $composer = aiCleanComposer($composer);

    [$title, $opus] = aiTitleOpus($title, trim((string)($data['opus'] ?? '')));

    return [
        'ok'         => true,
        'title'      => $title,
        'composer'   => $composer,
        'opus'       => $opus,
        'confidence' => $data['confidence'] ?? 'low',
    ];
}

/** Re-Check Duplikate für einen (ggf. editierten) Titel/Komponist (archiveFindDuplicates). */
function checkDuplicate(PDO $pdo, array $in): array {
    $info = aiDuplicateInfo($pdo, [
        'title' => (string)($in['title'] ?? ''), 'composer' => (string)($in['composer'] ?? ''),
        'composerId' => (int)($in['composerId'] ?? $in['composer_id'] ?? 0), 'opus' => (string)($in['opus'] ?? ''),
        'categoryId' => (int)($in['categoryId'] ?? 0), 'tuneId' => (int)($in['tuneId'] ?? 0),
    ], (string)($in['sha1'] ?? ''), (int)($in['excludeWorkId'] ?? 0));
    return ['ok' => true, 'matches' => $info['duplicates'], 'exactDuplicate' => $info['exactDuplicate'], 'hasStrong' => $info['hasStrong']];
}

/** Teilt eine Temp-PDF nach Seitenbereich in eine neue Temp-PDF (GS). Liefert Pfad oder null. */
function aiSplitRange(string $inputPath, int $start, int $end, string $outPath): bool {
    exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.4 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1',
        $start, $end, escapeshellarg($outPath), escapeshellarg($inputPath)), $o, $rc);
    return $rc === 0 && is_file($outPath) && filesize($outPath) > 200;
}

/**
 * „Abschnitte erkennen" (Chor, on-demand): analysiert die ersten/letzten Seiten einer
 * bereits hochgeladenen Temp-PDF auf Struktur (Chorpartitur + Instrumentenstimmen/Assembly)
 * und liefert Seitenbereiche + Thumbnails der Startseiten.
 */
function detectSections(array $in): array {
    require_once __DIR__ . '/claude-service.php';
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    if (!$path) { http_response_code(404); return ['error' => 'Temp file not found']; }

    $pageCount = aiCountPdfPages($path);
    $pages = $pageCount <= 8 ? range(1, $pageCount)
        : array_values(array_unique(array_merge([1], range(max(2, $pageCount - 4), $pageCount))));
    $imgs = [];
    foreach ($pages as $p) { $b = aiRenderPage($path, $p, 1000); if ($b) $imgs[$p] = $b; }
    if (!$imgs) {
        return ['ok' => true, 'pageCount' => $pageCount, 'thumbnails' => [],
                'sections' => [['startPage' => 1, 'endPage' => $pageCount, 'label' => '', 'type' => 'score']]];
    }

    $showing = count($imgs) < $pageCount ? "Seite 1 und die letzten Seiten (gesamt $pageCount)" : "alle $pageCount Seiten";
    $content = [['type' => 'text', 'text' => "Chor-Notensatz, gesamt $pageCount Seiten. Gesendet: $showing."]];
    foreach ($imgs as $p => $b) {
        $content[] = ['type' => 'text', 'text' => "--- Seite $p von $pageCount ---"];
        $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b]];
    }
    $content[] = ['type' => 'text', 'text' => <<<P
Erkenne die ABSCHNITTE dieses Chor-Dokuments. Regeln:
1. Eine Seite mit instrumentenspezifischer Überschrift („Trumpet in Bb", „Trompete in B", „Flöte",
   „Violine", „Posaune", „Streicher" …) beginnt einen NEUEN Abschnitt vom Typ "part".
2. Eine Seite mit „Assembly Edition", „Gemeindeblatt", „Liedblatt" beginnt einen Abschnitt "assembly".
3. Eine völlig neue Titelseite beginnt einen neuen Abschnitt.
4. Fortlaufende Seiten desselben Satzes bleiben im selben Abschnitt.
5. Abschnitte MÜSSEN alle $pageCount Seiten lückenlos abdecken.
Antworte NUR als JSON:
{"sections":[{"startPage":1,"endPage":N,"label":"Bezeichnung","type":"score|part|assembly|other"}]}
P];

    try {
        $resp = (new ClaudeService())->chat([['role' => 'user', 'content' => $content]],
            ['feature' => 'archive-import', 'max_tokens' => 800, 'temperature' => 0, 'rate_limit' => 5000]);
        $data = aiExtractJson($resp['text'] ?? '') ?: [];
    } catch (Throwable $e) { $data = []; }

    $sections = $data['sections'] ?? [];
    if (!$sections) $sections = [['startPage' => 1, 'endPage' => $pageCount, 'label' => '', 'type' => 'score']];
    foreach ($sections as &$s) {
        $s['startPage'] = max(1, min((int)($s['startPage'] ?? 1), $pageCount));
        $s['endPage']   = max(1, min((int)($s['endPage'] ?? $pageCount), $pageCount));
        $s['label']     = trim((string)($s['label'] ?? ''));
        $s['type']      = $s['type'] ?? 'score';
    }
    unset($s);
    usort($sections, fn($a, $b) => $a['startPage'] - $b['startPage']);
    $sections[count($sections) - 1]['endPage'] = $pageCount;

    $thumbs = [];
    foreach (array_unique(array_map(fn($s) => $s['startPage'], $sections)) as $p) {
        $thumbs[$p] = isset($imgs[$p]) ? aiThumb($imgs[$p], 450) : (aiRenderPage($path, $p, 450) ?? '');
    }
    return ['ok' => true, 'pageCount' => $pageCount, 'sections' => $sections, 'thumbnails' => $thumbs];
}

/**
 * „Ist Sammelband" (Orgel, on-demand): rendert jede Seite der Temp-PDF und lässt Claude je
 * Stück Titel/Komponist/Opus/Tune + physische Startseite lesen (Batches à 40 Seiten).
 */
// ─────────────── KI-Inhaltsverzeichnis als Hintergrund-Job ───────────────
// Ein einzelner Request scheitert bei grossen Baenden am Proxy: nginx kappt nach 60 s
// („upstream timed out … while reading response header"), und aiKeepAlive() kommt nicht
// durch — output_buffering (4096) und mod_proxy_fcgi puffern die Leerzeichen. Deshalb:
// sofort mit einer Job-ID antworten (fastcgi_finish_request), im selben Worker weiterrechnen
// und den Stand in eine Job-Datei schreiben; der Client fragt per toc_status nach.

function aiTocJobPath(string $job): ?string {
    if (!preg_match('/^[a-f0-9]{32}$/', $job)) return null;
    return AI_TEMP_DIR . '/toc_job_' . $job . '.json';
}

function aiTocJobWrite(string $path, array $data): void {
    $tmp = $path . '.tmp';
    @file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_UNICODE));
    @rename($tmp, $path);   // atomar — der Status-Abruf liest nie eine halbe Datei
}

/** Fortschritt des laufenden Jobs (ohne Job: nichts). $total = 0 → Seiten werden noch gerendert. */
function aiTocProgress(int $done, int $total): void {
    $path = $GLOBALS['AI_TOC_JOB'] ?? null;
    if (!$path) return;
    $cur = json_decode((string)@file_get_contents($path), true) ?: [];
    aiTocJobWrite($path, array_merge($cur, ['status' => 'running', 'done' => $done, 'total' => $total, 'updated' => time()]));
}

/** Stand eines Jobs — nur fuer den User, der ihn gestartet hat. Aufraeumen: housekeeping (1 Tag). */
function aiTocJobStatus(string $job, int $userId): array {
    $path = aiTocJobPath($job);
    if (!$path || !is_file($path)) return ['error' => 'Job not found'];
    $d = json_decode((string)@file_get_contents($path), true);
    if (!is_array($d) || (int)($d['user'] ?? -1) !== $userId) return ['error' => 'Job not found'];
    // Worker weg (z. B. Neustart)? Ohne Lebenszeichen seit 10 Minuten aufgeben.
    if (($d['status'] ?? '') === 'running' && time() - (int)($d['updated'] ?? 0) > 600) {
        return ['status' => 'error', 'error' => 'The detection stopped unexpectedly — please try again.'];
    }
    unset($d['user']);
    return $d;
}

/**
 * Startet $work() als Hintergrund-Job: antwortet sofort mit { ok, job }, rechnet danach im
 * selben FPM-Worker weiter und legt das Ergebnis in die Job-Datei (Abruf: toc_status).
 * Beendet den Request.
 */
function aiStartJob(callable $work): void {
    $uid  = (int)($_SESSION['user']['id'] ?? 0);
    $job  = bin2hex(random_bytes(16));
    if (!is_dir(AI_TEMP_DIR)) @mkdir(AI_TEMP_DIR, 0775, true);
    $path = aiTocJobPath($job);
    aiTocJobWrite($path, ['status' => 'running', 'user' => $uid, 'done' => 0, 'total' => 0, 'started' => time(), 'updated' => time()]);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();   // Status-Abfragen nicht blockieren
    echo json_encode(['ok' => true, 'job' => $job]);
    fastcgi_finish_request();       // Antwort ist raus — ab hier laeuft der Job im Hintergrund
    ignore_user_abort(true);
    @set_time_limit(0);
    $GLOBALS['AI_TOC_JOB'] = $path;
    try {
        $res = $work();
        aiTocJobWrite($path, ['status' => empty($res['error']) ? 'done' : 'error', 'user' => $uid,
            'result' => $res, 'error' => $res['error'] ?? null, 'updated' => time()]);
    } catch (\Throwable $e) {
        error_log('[archive-import] job: ' . $e->getMessage());
        aiTocJobWrite($path, ['status' => 'error', 'user' => $uid, 'error' => 'Job failed: ' . $e->getMessage(), 'updated' => time()]);
    }
    exit;
}

/**
 * node-Binary fuer scripts/pdftools. Der nodenv-Shim zuerst (wie spNodeBin): die echten Binaries
 * sperrt open_basedir fuer PHP, der Shim liegt im Vhost und laeuft auch ohne Umgebung (PHP-FPM).
 */
function aiNodeBin(): ?string {
    foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) {
        if (@is_executable($c)) return $c;
    }
    $w = trim((string)@shell_exec('command -v node 2>/dev/null'));
    return $w !== '' ? $w : null;
}

/** scripts/pdftools/pdf-edit.mjs mit $spec ausfuehren → dessen JSON-Antwort (oder ['ok'=>false,'error'=>…]). */
function aiRunPdfEdit(array $spec): array {
    $node = aiNodeBin();
    $script = __DIR__ . '/../scripts/pdftools/pdf-edit.mjs';
    if (!$node || !is_file($script)) return ['ok' => false, 'error' => 'PDF tool (node/pdf-lib) not available'];
    $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script) . ' --stdin',
        [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
    if (!is_resource($proc)) return ['ok' => false, 'error' => 'node could not be started'];
    fwrite($pipes[0], json_encode($spec, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    fclose($pipes[0]);
    $stdout = stream_get_contents($pipes[1]); fclose($pipes[1]);
    $stderr = stream_get_contents($pipes[2]); fclose($pipes[2]);
    proc_close($proc);
    $d = json_decode(trim((string)$stdout), true);
    return is_array($d) ? $d : ['ok' => false, 'error' => 'pdf-edit returned no response: ' . trim(substr((string)$stderr, 0, 200))];
}

/**
 * Drive-Datei eines Sammelbands zu einem Dateinamen — nur am Band selbst: ein Stueck teilt sich
 * die Datei mit seinen Geschwistern, eine Aenderung „am Stueck" wuerde alle anderen mit treffen.
 * → ['drive_id' => …] oder ['error' => …]
 */
function aiAlbumDriveFile(PDO $pdo, int $workId, string $file): array {
    $w = $pdo->prepare("SELECT ParentWorkID, PageStart FROM Works WHERE id = ?");
    $w->execute([$workId]);
    $wr = $w->fetch(PDO::FETCH_ASSOC);
    if (!$wr) return ['error' => 'Work not found'];
    if (!empty($wr['ParentWorkID']) || (int)($wr['PageStart'] ?? 0) > 0) return ['error' => 'Only possible on the collection itself, not on a piece.'];
    $st = $pdo->prepare("SELECT drive_file_id FROM Files WHERE WorksID = ? AND (FileName = ? OR FilePath = ?) LIMIT 1");
    $st->execute([$workId, $file, $file]);
    $driveId = (string)($st->fetchColumn() ?: '');
    return $driveId !== '' ? ['drive_id' => $driveId] : ['error' => 'No Drive file found for this work.'];
}

/**
 * Drive-PDF DIREKT auf dem Server bearbeiten: laden, mit pdf-edit.mjs (pdf-lib, verlustfrei)
 * aendern, pruefen, zurueckschreiben, Vorschau-Caches leeren. Der Browser schickt nur die
 * Anweisung — kein Upload, also keine 8-MB-Grenze. $check($d) liefert null (ok) oder einen
 * Fehlertext; hochgeladen wird nur, wenn alles stimmt. → ['ok'=>true,'d'=>…] oder ['error'=>…]
 */
function aiEditDrivePdf(string $driveId, array $spec, callable $check): array {
    $base = tempnam(sys_get_temp_dir(), 'pedit_');
    $src = $base . '.pdf';
    $dst = $base . '.out.pdf';
    try {
        aiTocProgress(0, 0);
        $drive = new DriveClient();
        if (!$drive->isConnected()) return ['error' => 'Google Drive is not connected.'];
        if (!$drive->downloadToFile($driveId, $src)) return ['error' => 'Drive download failed — nothing was changed.'];

        $d = aiRunPdfEdit(['in' => $src, 'out' => $dst] + $spec);
        if (empty($d['ok'])) return ['error' => 'PDF not changed: ' . ($d['error'] ?? 'unknown error')];
        $head = (string)@file_get_contents($dst, false, null, 0, 5);
        $err = $check($d);
        if ($err !== null || $head !== '%PDF-') return ['error' => $err ?? 'PDF edit incomplete — nothing was changed.'];
        if (!$drive->updateFileContent($driveId, $dst, 'application/pdf')) return ['error' => 'Drive upload failed — nothing was changed.'];

        require_once __DIR__ . '/pdf-pages-lib.php';
        pdfPurgeFileCaches($driveId);
        return ['ok' => true, 'd' => $d];
    } finally {
        @unlink($src); @unlink($dst); @unlink($base);
    }
}

/**
 * Seiten einer Heft-PDF DIREKT auf Google Drive loeschen (Stueck-Tabelle in Complete).
 * expected_pages sichert ab, dass die Datei noch die Fassung ist, die der Nutzer gesehen hat —
 * nie doppelt, nie in einer inzwischen geaenderten Datei.
 */
function deletePdfPages(PDO $pdo, array $in): array {
    $workId   = (int)($in['work_id'] ?? 0);
    $file     = basename(trim((string)($in['file'] ?? '')));
    $pages    = array_values(array_unique(array_filter(array_map('intval', (array)($in['pages'] ?? [])), fn($n) => $n >= 1)));
    $expected = (int)($in['expected_pages'] ?? 0);
    if ($workId < 1 || $file === '' || !$pages || $expected < 1) return ['error' => 'work_id, file, pages and expected_pages required'];

    $f = aiAlbumDriveFile($pdo, $workId, $file);
    if (isset($f['error'])) return $f;
    $r = aiEditDrivePdf($f['drive_id'], ['delete' => $pages, 'expectPages' => $expected],
        fn($d) => ((int)($d['removed'] ?? 0) === count($pages) && (int)($d['pagesAfter'] ?? 0) === $expected - count($pages))
            ? null : 'PDF edit incomplete — nothing was changed.');
    if (isset($r['error'])) return $r;
    $d = $r['d'];
    error_log("[archive-import] delete_pages work=$workId drive={$f['drive_id']} pages=" . implode(',', $pages) . " {$expected}→{$d['pagesAfter']}");
    return ['ok' => true, 'pages_before' => (int)$d['pages'], 'pages_after' => (int)$d['pagesAfter'], 'removed' => count($pages)];
}

/**
 * Ganze Heft-PDF DIREKT auf Google Drive drehen (⟲ ⟳ in der Notenleiste der Stueck-Tabelle).
 * Verlustfrei (/Rotate), Seitenzahl und -reihenfolge bleiben — die Seiten der Stuecke stimmen weiter.
 * expected_pages (optional) wie beim Loeschen: nur die Fassung drehen, die der Nutzer sieht.
 */
function rotatePdfFile(PDO $pdo, array $in): array {
    $workId   = (int)($in['work_id'] ?? 0);
    $file     = basename(trim((string)($in['file'] ?? '')));
    $delta    = (((int)($in['delta'] ?? 0)) % 360 + 360) % 360;
    $expected = (int)($in['expected_pages'] ?? 0);
    if ($workId < 1 || $file === '' || !in_array($delta, [90, 180, 270], true)) return ['error' => 'work_id, file and delta (±90/180) required'];

    $f = aiAlbumDriveFile($pdo, $workId, $file);
    if (isset($f['error'])) return $f;
    $spec = ['rotateAll' => $delta] + ($expected > 0 ? ['expectPages' => $expected] : []);
    $r = aiEditDrivePdf($f['drive_id'], $spec,
        fn($d) => ((int)($d['rotated'] ?? 0) === (int)($d['pages'] ?? -1) && (int)($d['pagesAfter'] ?? 0) === (int)($d['pages'] ?? -1))
            ? null : 'PDF rotation incomplete — nothing was changed.');
    if (isset($r['error'])) return $r;
    error_log("[archive-import] rotate_pdf work=$workId drive={$f['drive_id']} delta=$delta pages={$r['d']['pages']}");
    return ['ok' => true, 'pages' => (int)$r['d']['pages'], 'delta' => $delta];
}

/**
 * Stuecke eines Sammelbands loeschen (Stueck-Dialog in Complete, 🗑️ an bestehenden Zeilen).
 * Mit dissolve:true („Kein Sammelband", z. B. eine Suite): ALLE Stuecke weg und das
 * Sammelband-Kennzeichen aus — das Werk ist danach wieder ein Einzelwerk.
 * Nur Admin — wie das Loeschen von Works ueber db-proxy (table-acl: Works.delete = admin).
 * Geloescht werden NUR echte Kinder DIESES Bandes (ParentWorkID = work_id, selbst ohne Kinder)
 * samt Files-Zeilen, Sonntags-Zuordnungen und Links. Die Drive-PDF bleibt immer stehen: sie gehoert dem Band. Ein
 * Aufruf, eine Transaktion — einzelne DELETEs liefen bei vielen Stuecken ins Rate-Limit.
 */
function deletePieces(PDO $pdo, array $in): array {
    if (!aclIsAdmin()) return ['error' => 'Only admins can delete pieces.'];
    $workId   = (int)($in['work_id'] ?? 0);
    $dissolve = !empty($in['dissolve']);
    if ($workId < 1) return ['error' => 'work_id required'];
    $st = $pdo->prepare("SELECT ParentWorkID FROM Works WHERE id = ?");
    $st->execute([$workId]);
    $album = $st->fetch(PDO::FETCH_ASSOC);
    if (!$album) return ['error' => 'Collection not found.'];
    if (!empty($album['ParentWorkID'])) return ['error' => 'This entry is itself a piece of a collection.'];

    if ($dissolve) {
        $st = $pdo->prepare("SELECT id FROM Works WHERE ParentWorkID = ?");
        $st->execute([$workId]);
        $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    } else {
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($n) => $n > 0)));
        if (!$ids) return ['error' => 'ids required'];
    }
    if (count($ids) > 500) return ['error' => 'At most 500 pieces at a time.'];

    $ph = $ids ? implode(',', array_fill(0, count($ids), '?')) : '';
    if ($ids) {
        $st = $pdo->prepare("SELECT COUNT(*) FROM Works WHERE id IN ($ph) AND ParentWorkID = ?");
        $st->execute([...$ids, $workId]);
        if ((int)$st->fetchColumn() !== count($ids)) return ['error' => 'Some entries are not pieces of this collection — nothing was deleted.'];
        $st = $pdo->prepare("SELECT COUNT(*) FROM Works WHERE ParentWorkID IN ($ph)");
        $st->execute($ids);
        if ((int)$st->fetchColumn() > 0) return ['error' => 'A piece has entries of its own — nothing was deleted.'];
    }

    $pdo->beginTransaction();
    try {
        if ($ids) {
            foreach (['Files' => 'WorksID', 'WorkLiturgicalOccasion' => 'work_id', 'ExternalLinks' => 'WorksID'] as $t => $c) {
                $pdo->prepare("DELETE FROM `$t` WHERE `$c` IN ($ph)")->execute($ids);
            }
            $pdo->prepare("DELETE FROM Works WHERE id IN ($ph)")->execute($ids);
        }
        if ($dissolve) {
            $pdo->prepare("UPDATE Works SET IsCollection = 0, modified_at = ?, modified_by = ? WHERE id = ?")
                ->execute([church_utc_stamp(), $_SESSION['user']['email'] ?? 'unknown', $workId]);
        }
        $pdo->commit();
    } catch (\Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('[archive-import] delete_pieces: ' . $e->getMessage());
        return ['error' => 'Database error — nothing was deleted.'];
    }
    $log = $pdo->prepare("INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
                          VALUES (?, ?, ?, 'Works', ?, ?, ?)");
    $who = [$_SESSION['user']['id'] ?? null, $_SESSION['user']['email'] ?? null];
    $ip  = $_SERVER['REMOTE_ADDR'] ?? null;
    try {
        foreach ($ids as $id) $log->execute([...$who, 'delete', $id, $ip, json_encode(['via' => 'delete_pieces', 'collection' => $workId])]);
        if ($dissolve) $log->execute([...$who, 'update', $workId, $ip, json_encode(['IsCollection' => 0, 'via' => 'dissolve_collection'])]);
    } catch (\Throwable $e) { /* Log darf das Loeschen nicht kippen */ }
    return ['ok' => true, 'deleted' => $ids, 'dissolved' => $dissolve];
}

/**
 * Stuecktitel aus KI / Voranalyse bereinigen (Nutzerwunsch 11.09.2026):
 *  - nie ein Anfuehrungszeichen VOR dem Titel (" „ “ ” « » ‹ › ‚ ‘ ' oder <<…>>). Umschliesst es nur den
 *    Anfang („Wachet auf" – Choralvorspiel), faellt das passende schliessende Zeichen mit weg.
 *  - keine Aufzaehlung davor: „1. Allegro" → „Allegro", „IV. Andante", „No. 3 Fuge", „2) Largo".
 *    Arabisch oder roemisch (bis XXXIX — „D." oder „C." sind Initialen, keine Nummern); „Op." bleibt.
 * Zitate IM Titel (Variations on „Dank sei dir, Herr") bleiben. Bleibt nichts uebrig, gilt das Original.
 */
function aiCleanPieceTitle(string $title): string {
    $orig = trim($title);
    $t = $orig;
    $pairs = ['<<' => ['>>'], '>>' => ['<<'], '„' => ['“', '"', '”'], '“' => ['”', '"', '“'], '"' => ['"', '“', '”'],
              '”' => ['”', '"'], '«' => ['»'], '»' => ['«'], '‹' => ['›'], '›' => ['‹'], '‚' => ['‘', '’'], '‘' => ['’'], "'" => ["'"]];
    $roman = '(?=[IVX])X{0,3}(?:IX|IV|V?I{0,3})';
    $num   = '(?:\d{1,3}[a-z]?|' . $roman . ')';
    for ($pass = 0; $pass < 3; $pass++) {
        $before = $t;
        foreach ($pairs as $open => $closers) {
            if (!str_starts_with($t, $open)) continue;
            $t = ltrim(substr($t, strlen($open)));
            // Passendes schliessendes Zeichen mit weg — einfache Anfuehrungszeichen nur vor Leerzeichen/
            // Satzzeichen/Ende, damit Apostrophe (Man's) stehen bleiben.
            $alt = implode('|', array_map(fn($c) => preg_quote($c, '/'), $closers));
            $look = in_array($open, ['‚', '‘', "'"], true) ? '(?=\s|$|[,.;:–—-])' : '';
            if (preg_match('/^(.+?)\s*(?:' . $alt . ')' . $look . '(.*)$/us', $t, $m)) $t = rtrim($m[1]) . $m[2];
            break;
        }
        $t = preg_replace('/^(?:(?:No|Nr|N°)\.?\s*' . $num . '\s*(?:[.):]|\s[–—-]|\s)|' . $num . '\s*(?:[.):]|\s[–—-]))\s*/u', '', $t, 1);
        $t = trim(preg_replace('/^[–—\-:.,;]\s*/u', '', trim($t)));
        if ($t === $before) break;
    }
    // Anfuehrungszeichen auch MITTEN im Titel raus („Träumerei aus den „Kinderszenen“" → … Kinderszenen),
    // siehe aiStripQuotes — Nutzerwunsch 18.09.2026.
    $t = aiStripQuotes($t !== '' ? $t : $orig);
    return $t !== '' ? $t : $orig;
}

function analyzeToc(PDO $pdo, array $in): array {
    require_once __DIR__ . '/claude-service.php';
    // Kein Zwischenspeicher mehr: der alte (_analyse.json vom Juni) lieferte fuer viele Baende nur
    // ein oder gar kein Stueck — z. B. 1 statt 9 bei DOC_20260618220342.pdf (18.09.2026).
    // Quelle: hochgeladene Temp-PDF (tempFile) ODER eine Drive-Datei (drive_id). Letzteres
    // nutzt die Archiv-Funktion „In Sammelband umwandeln" — ein bereits archiviertes Werk mit
    // Drive-Datei wird nachträglich in einen Sammelband (Parent + Stücke) zerlegt.
    $driveTmp = null;
    $driveId  = (string)($in['drive_id'] ?? '');
    if ($driveId !== '') {
        $drive = new DriveClient();
        if (!$drive->isConnected()) { http_response_code(400); return ['error' => 'Google Drive is not connected.']; }
        $driveTmp = tempnam(sys_get_temp_dir(), 'aitoc_') . '.pdf';
        if (!$drive->downloadToFile($driveId, $driveTmp)) { @unlink($driveTmp); return ['error' => 'Drive download failed']; }
        $path = $driveTmp;
    } else {
        $path = aiTempPath((string)($in['tempFile'] ?? ''));
        if (!$path) { http_response_code(404); return ['error' => 'Temp file not found']; }
    }

    aiTocProgress(0, 0);   // Stufe: Seiten rendern
    $dir = sys_get_temp_dir() . '/aitoc_' . bin2hex(random_bytes(5));
    @mkdir($dir);
    exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -dJPEGQ=70 -r100 -sOutputFile=%s %s 2>&1',
        escapeshellarg($dir . '/p-%03d.jpg'), escapeshellarg($path)), $o, $rc);
    if ($driveTmp) @unlink($driveTmp);   // Drive-Temp-PDF nach dem Rendern entfernen
    $files = glob($dir . '/p-*.jpg') ?: [];
    sort($files);
    if ($rc !== 0 || !$files) { array_map('unlink', $files); @rmdir($dir); return ['error' => 'PDF render failed']; }

    // BATCH bewusst klein (25) — so bleibt EIN Claude-Call sicher unter dem Gateway-Timeout;
    // zwischen den Batches hält aiKeepAlive() die Verbindung wach (siehe Schleife unten).
    $MAX = 400; $BATCH = 25;
    $totalPages = count($files);   // alle Seiten — der Client setzt damit die Bis-Seite des letzten Stücks
    $truncated = count($files) > $MAX ? count($files) : 0;
    if ($truncated) $files = array_slice($files, 0, $MAX);
    $evaluated = count($files);

    $instruction = "Es folgt ein Sammelband mit Noten als einzelne PDF-Seiten in Reihenfolge, je mit "
        . "„=== PDF-Seite N ===\" beschriftet (N = physische Seite). Erkenne JEDES Stück: Titel (IMMER der "
        . "VOLLSTÄNDIGE, abgedruckte Titel — kürze ihn NIE und schneide insbesondere einen Melodienamen nach "
        . "‚on/über/sur/auf' NICHT ab; „Prelude on RHOSYMEDRE\" bleibt komplett „Prelude on RHOSYMEDRE\"), Komponist "
        . "(Format Nachname, Vorname oder null; mehrere mit Semikolon), Opus (z.B. Op. 37 Nr. 1, BWV 565 "
        . "oder null), die PHYSISCHE Startseite N und — falls auf einer benannten Kirchenlied-Melodie basierend — "
        . "den Tune-Namen (GROSSBUCHSTABEN; sonst null, NICHT erfinden). Basiert der Titel erkennbar auf einer "
        . "Melodie (typisch nach ‚on/über/sur', z.B. „Prelude on RHOSYMEDRE\" → tune RHOSYMEDRE), gib diese als "
        . "tune an — der Melodiename bleibt TROTZDEM vollständig im Titel stehen. Verwende NUR die „=== PDF-Seite N ===\"-"
        . "Marker. Den Titel OHNE vorangestellte Stück- oder Satznummer (arabisch oder römisch) und OHNE Anführungszeichen am Anfang angeben. Ein bereits begonnenes Stück nicht erneut listen. Inhaltsverzeichnis-/Titelseiten nicht listen. "
        . "Setze den Komponisten bei JEDEM Stück — hör nicht nach den ersten Einträgen auf, ihn anzugeben. "
        . "Zitierte Lied-/Choralnamen im Titel (z.B. Variations on „Dank sei dir, Herr\") bleiben VOLLSTÄNDIG "
        . "im Titel; verwende dafür TYPOGRAFISCHE Anführungszeichen („…\"), NIE gerade (\") in einem JSON-String. "
        . "Gib zusätzlich `album_title` (Gesamttitel des Bandes vom Titelblatt/Seite 1) und `album_composer` zurück. "
        . "`album_composer` NUR wenn der GANZE Band ausschließlich Werke EINES Komponisten enthält (sonst null); ist "
        . "das der Fall, muss DIESER Komponist bei JEDEM Stück eingetragen sein. "
        // Gattungstitel ohne Werknummer (Preludio con Fuga, Fuga, Concerto, Sonata, Toccata …) sind in einem Band
        // mehrfach gleich — die Tonart gehoert dann in den Titel, wie im Inhaltsverzeichnis (Nutzerwunsch 09.10.2026).
        . "TONART: Gib bei jedem Stück `key` an (wie abgedruckt, z.B. d-moll, G-dur, F major, oder null). Ist der Titel ein "
        . "reiner Gattungstitel ohne Werknummer (Preludio, Fuga, Concerto, Sonata, Toccata, Partita, Trio …) oder kommt er im "
        . "Band mehrfach gleich vor, hänge die Tonart ans Ende des Titels, genau in der Schreibweise des Bandes "
        . "(„Preludio con Fuga d-moll\", „Concerto del Signor Albinoni F-dur\", „Praeludium in C\"). "
        . "Antworte NUR als JSON: {\"album_title\":\"… oder null\",\"album_composer\":\"Nachname, Vorname oder null\",\"pieces\":[{\"title\":\"…\",\"composer\":\"… oder null\",\"opus\":\"… oder null\",\"tune\":\"… oder null\",\"key\":\"… oder null\",\"page\":N}]}";
    // Messvertonung (OLQA): je Stueck zusaetzlich den Messteil aus einer festen Liste — nach dem
    // gesungenen TEXT, nicht nur nach der Ueberschrift (Memorial Acclamation → A/B/C am Wortlaut).
    $massSetting = !empty($in['mass_setting']);
    if ($massSetting) {
        $instruction .= " ZUSATZ Messvertonung: Gib bei jedem Stück zusätzlich \"mass_part\" an — GENAU einer von: "
            . "Kyrie | Glory to God | Gospel Acclamation | Lenten Gospel Acclamation | General Intercessions | Holy | "
            . "Memorial Acclamation A | Memorial Acclamation B | Memorial Acclamation C | Amen | Lamb of God (oder null). "
            . "Bestimme ihn am gesungenen Text: Kyrie = Penitential Act/Lord have mercy/Kyrie eleison; Glory to God = Gloria; "
            . "Lenten Gospel Acclamation = Ruf OHNE Alleluia für die Fastenzeit (z. B. Praise to you, Lord Jesus Christ); "
            . "Gospel Acclamation = Alleluia; General Intercessions = Fürbitten-Antwort; Holy = Sanctus; "
            . "Memorial Acclamation A = „We proclaim your Death, O Lord…“, B = „When we eat this Bread and drink this Cup…“, "
            . "C = „Save us, Savior of the world…“; Amen = Great Amen/Doxology; Lamb of God = Agnus Dei.";
    }

    $claude = new ClaudeService();
    $raw = [];
    $albumTitle = ''; $albumComposer = '';
    aiKeepAlive();   // sofort ein Byte raus → Proxy-Timer startet bei 0, nicht erst nach Batch 1
    for ($start = 0; $start < $evaluated; $start += $BATCH) {
        aiKeepAlive();   // vor JEDEM Batch: Lücke zum Proxy = nur EIN Claude-Call (< Timeout)
        aiTocProgress($start, $evaluated);
        $chunk = array_slice($files, $start, $BATCH);
        $content = [['type' => 'text', 'text' => $instruction]];
        foreach ($chunk as $j => $f) {
            $content[] = ['type' => 'text', 'text' => '=== PDF-Seite ' . ($start + $j + 1) . ' ==='];
            $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => base64_encode((string)file_get_contents($f))]];
        }
        try {
            $resp = $claude->chat([['role' => 'user', 'content' => $content]],
                ['feature' => 'archive-import', 'max_tokens' => 8000, 'temperature' => 0, 'rate_limit' => 5000]);
            $data = aiExtractJson($resp['text'] ?? '') ?? [];
            // album_title/album_composer nur aus dem ersten Batch zuverlässig (Titelblatt = Seite 1)
            if ($albumTitle === '') { $t = aiStripQuotes((string)($data['album_title'] ?? '')); if ($t !== '' && strtolower($t) !== 'null') $albumTitle = $t; }
            if ($albumComposer === '') { $c = trim((string)($data['album_composer'] ?? '')); if ($c !== '' && strtolower($c) !== 'null') $albumComposer = $c; }
            $bp = is_array($data['pieces'] ?? null) ? $data['pieces'] : (array_is_list($data) ? $data : []);
            if (!$bp) $bp = array_values(array_filter(aiSalvageFlatObjects($resp['text'] ?? ''), fn($p) => isset($p['title'], $p['page'])));
            foreach ($bp as $one) $raw[] = $one;
        } catch (Throwable $e) { error_log('[archive-import] toc batch: ' . $e->getMessage()); }
    }
    if ($albumComposer !== '') $albumComposer = aiCleanComposer($albumComposer);
    array_map('unlink', $files); @rmdir($dir);
    if (!$raw) return ['error' => 'AI did not detect any pieces — please enter them manually.'];

    $tunes = aiLoadTunes($pdo); $pieces = []; $seen = [];
    foreach ($raw as $p) {
        $title = aiCleanPieceTitle((string)($p['title'] ?? '')); $page = (int)($p['page'] ?? 0);
        if ($title === '' || $page < 1 || $page > $evaluated) continue;
        $key = mb_strtolower($title) . '|' . $page;
        if (isset($seen[$key])) continue; $seen[$key] = true;
        $composer = trim((string)($p['composer'] ?? '')); if (strtolower($composer) === 'null') $composer = '';
        [$title, $opus] = aiTitleOpus($title, trim((string)($p['opus'] ?? '')));
        $tune = trim((string)($p['tune'] ?? '')); if (strtolower($tune) === 'null') $tune = '';
        // Bekannte Melodie → kanonische Schreibweise; unbekannte KI-Melodie NICHT verwerfen
        // (wird beim Import via aiFindOrCreateTune angelegt; UI ist editierbar).
        if ($tune !== '') { $m = aiMatchTune($tune, '', $tunes); if ($m) $tune = $m['name']; }
        if ($tune === '') { $m = aiMatchTune($title, '', $tunes); $tune = $m['name'] ?? ''; }
        $one = ['title' => $title, 'composer' => $composer, 'opus' => $opus, 'tune' => $tune, 'page' => $page];
        if ($massSetting) {
            $mp = trim((string)($p['mass_part'] ?? ''));
            $valid = ['Kyrie', 'Glory to God', 'Gospel Acclamation', 'Lenten Gospel Acclamation', 'General Intercessions', 'Holy',
                      'Memorial Acclamation A', 'Memorial Acclamation B', 'Memorial Acclamation C', 'Amen', 'Lamb of God'];
            $one['mass_part'] = in_array($mp, $valid, true) ? $mp : aiGuessMassPart($title);
        }
        $pieces[] = $one;
    }
    // Reiner Ein-Komponisten-Band: Name MUSS bei jedem Stück stehen (KI lässt ihn ab ~Eintrag 11 oft weg).
    if ($albumComposer !== '') { foreach ($pieces as &$pp) $pp['composer'] = $albumComposer; unset($pp); }
    usort($pieces, fn($a, $b) => $a['page'] <=> $b['page']);
    $out = ['ok' => true, 'pieces' => $pieces, 'count' => count($pieces), 'pages' => $totalPages, 'album_title' => $albumTitle, 'album_composer' => $albumComposer];
    if ($truncated) { $out['truncated'] = $truncated; $out['evaluated'] = $evaluated; }
    return $out;
}

/**
 * Wandelt ein bereits archiviertes Einzel-Werk nachträglich in einen Sammelband um:
 * legt je übergebenem Stück ein Kind-Werk (ParentWorkID = $workId) an, das sich die
 * Drive-Datei des Parents teilt (PageStart/PageEnd grenzen den Bereich ab). Quelle der
 * Stückliste ist das Review-Dialog (manuell oder per KI-Inhaltsverzeichnis, analyze_toc).
 * Erwartet: { work_id, pieces:[{title, composer_id?|composer?, opus?, tune_id?|tune?, key?, page, page_end?, fields?}] }
 * optional append (Stücke an bestehenden Band hängen).
 *
 * Neue Stücke werden als fertig angelegt (Completed = 1); `missing` je Stück ist nur ein Hinweis.
 */
function promoteToCollection(PDO $pdo, array $in): array {
    $workId = (int)($in['work_id'] ?? 0);
    if ($workId < 1) { http_response_code(400); return ['error' => 'work_id required']; }
    $pieces = array_values((array)($in['pieces'] ?? []));
    if (!$pieces) { http_response_code(400); return ['error' => 'No pieces provided']; }

    // Werk laden + validieren: muss Top-Level sein und darf noch keine Stücke haben.
    $wq = $pdo->prepare("SELECT * FROM Works WHERE id = ?");
    $wq->execute([$workId]);
    $work = $wq->fetch(PDO::FETCH_ASSOC);
    if (!$work) { http_response_code(404); return ['error' => 'Work not found']; }
    if (!empty($work['ParentWorkID'])) return ['error' => 'This work is itself a piece of a collection.'];

    $kc = $pdo->prepare("SELECT COUNT(*) FROM Works WHERE ParentWorkID = ?");
    $kc->execute([$workId]);
    // append: weitere Stücke an einen bestehenden Sammelband hängen (Stück-Dialog in Complete).
    $append = !empty($in['append']);
    if (!$append && (int)$kc->fetchColumn() > 0) return ['error' => 'This work already has pieces (it is already a collection).'];

    // Geteilte PDF (Drive-Datei) des Parents ermitteln.
    $fq = $pdo->prepare("SELECT drive_file_id, FileName, FilePath, FileTypes FROM Files
                         WHERE WorksID = ? AND drive_file_id IS NOT NULL AND drive_file_id <> '' ORDER BY id LIMIT 1");
    $fq->execute([$workId]);
    $pf = $fq->fetch(PDO::FETCH_ASSOC);
    if (!$pf) return ['error' => 'No Drive file found on the work — cannot convert.'];
    $file = [
        'drive_id'  => (string)$pf['drive_file_id'],
        'name'      => (string)($pf['FilePath'] ?: $pf['FileName']),
        'file_type' => (int)($pf['FileTypes'] ?: AI_FILETYPE_SCORE),
        'sha1'      => null,
    ];
    if (empty($work['CategoryID'])) $work['CategoryID'] = 2;   // 2 = Organ (Fallback wie bisher)
    $by = (string)($_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-promote'));

    // Eigene Transaktion nur, wenn der Aufrufer keine hält (Tests rollen von außen zurück).
    $ownTx = !$pdo->inTransaction();
    if ($ownTx) $pdo->beginTransaction();
    try {
        $res = aiInsertPieces($pdo, $workId, $work, $pieces, $file, $by, ['inherit' => false]);
        aiAssignMassParts($pdo, $workId);   // Messvertonung: Satz-Rolle je neuem Stueck
        if (!$res['created']) { if ($ownTx) $pdo->rollBack(); return ['error' => 'No valid pieces (title + start page required).']; }
        // Sentinel „Various Composers" am Band, wenn er keinen eigenen Komponisten hat ODER die
        // Stücke von verschiedenen Komponisten stammen (die echten stehen an den Kind-Werken).
        $mixed = aiIsMixedComposerCollection($res['composerIds']);
        if (empty($work['ComposerID']) || $mixed) {
            // Bei gemischtem Band auch die Zweit-Komponisten des Bandes leeren — sie gehören
            // zum überschriebenen Einzel-Komponisten und wären danach irreführend.
            $sql = $mixed ? "UPDATE Works SET ComposerID = ?, AdditionalComposers = NULL WHERE id = ?"
                          : "UPDATE Works SET ComposerID = ? WHERE id = ?";
            $pdo->prepare($sql)->execute([aiVariousComposerId($pdo), $workId]);
            require_once __DIR__ . '/activity-log.php';
            churchActivityLog($pdo, 'update', 'Works', $workId, ['ComposerID' => aiVariousComposerId($pdo)] + ($mixed ? ['AdditionalComposers' => null] : []), null, 'archive-import');
        }
        if ($ownTx) $pdo->commit();
    } catch (\Throwable $e) {
        if (!$ownTx) throw $e;   // Transaktion des Aufrufers — der entscheidet über den Rollback
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('[promoteToCollection] ' . $e->getMessage());
        return ['error' => 'Database error while creating the pieces.'];
    }

    // Angelegte Zeilen komplett zurückgeben — der Complete-Dialog übernimmt sie direkt in seinen Stand.
    $childIds = $res['childIds'];
    $idList = implode(',', array_map('intval', $childIds));
    $children = $pdo->query("SELECT * FROM Works WHERE id IN ($idList) ORDER BY PageStart, id")->fetchAll(PDO::FETCH_ASSOC);
    return ['ok' => true, 'work_id' => $workId, 'pieces' => $res['created'], 'child_ids' => $childIds, 'children' => $children,
            'incomplete' => count(array_filter($res['children'], fn($c) => !empty($c['missing'])))];
}

/** Gemeinsame Werk-Felder aus dem Input vorbereiten (Komponist/Tune/Opus/Key/Category). */
function aiPrepWork(PDO $pdo, array $in, string $title): array {
    [$composerId, $addComposers] = aiResolveComposers($pdo, (string)($in['composer'] ?? ''));
    $tuneName = trim((string)($in['tune'] ?? ''));
    $tuneId   = $tuneName !== '' ? aiFindOrCreateTune($pdo, $tuneName) : null;
    [$title, $opus] = aiTitleOpus($title, trim((string)($in['opus'] ?? ''))); $opus = $opus !== '' ? $opus : null;
    $key = trim((string)($in['key'] ?? '')); $key = $key !== '' ? $key : null;
    $voicing = trim((string)($in['voicing'] ?? '')); $voicing = $voicing !== '' ? $voicing : null;
    $publisher = trim((string)($in['publisher'] ?? '')); $publisher = $publisher !== '' ? $publisher : null;
    return [
        'title' => $title, 'composerId' => $composerId, 'addComposers' => $addComposers,
        'tuneId' => $tuneId, 'opus' => $opus, 'key' => $key, 'voicing' => $voicing, 'publisher' => $publisher,
        'digital' => !empty($in['digital']) ? 1 : 0, 'favorite' => !empty($in['favorite']) ? 1 : 0,
        'archived' => !empty($in['archived']) ? 1 : 0,
        'categoryId' => aiResolveCategory($pdo, $in['categoryId'] ?? $in['category'] ?? null),
    ];
}

/**
 * Import eines Einzelwerks. Legt das Werk mit ALLEN Feldern an (aiWorkFieldsFromInput),
 * setzt Works.Completed = 1 (angelegt = angeschaut) und hängt die Datei an:
 *   - stagedFileId (Direkt-Upload): die Staging-Datei wird in den Werkordner VERSCHOBEN (duAttach).
 *     Wurde die Temp-Kopie im Review bearbeitet (gedreht / Seiten gelöscht), unterscheidet sie
 *     sich von der Staging-Datei → dann wird die bearbeitete Temp-PDF hochgeladen und die
 *     Staging-Datei verworfen (siehe aiStoreImportFile).
 *   - nur tempFile (Server-Ordner-Import): Upload der Temp-PDF wie bisher.
 *   - sections (Chor „Abschnitte erkennen"): die Temp-PDF wird in Teil-PDFs gesplittet, die je
 *     als eigene Files-Row hochgeladen werden; eine Staging-Datei wird danach verworfen.
 */
function importWork(PDO $pdo, array $in): array {
    // Erst alles prüfen, dann Felder auflösen — aiWorkFieldsFromInput legt KI-Komponisten/-Tunes an.
    $stagedId = trim((string)($in['stagedFileId'] ?? ''));
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    if (trim((string)($in['fields']['Title'] ?? $in['title'] ?? '')) === '') { http_response_code(400); return ['error' => 'Title required']; }
    if (!$path && $stagedId === '') { http_response_code(400); return ['error' => 'tempFile or stagedFileId required']; }
    if (!empty($in['tempEdited']) && !$path) { http_response_code(409); return ['error' => 'The edited copy of the file has expired — please upload the file again.']; }
    $sections = array_values(array_filter((array)($in['sections'] ?? []), 'is_array'));
    $multi = count($sections) > 1;
    if ($multi && !$path) { http_response_code(409); return ['error' => 'Splitting into sections needs the uploaded copy — please upload the file again.']; }
    $row = aiWorkFieldsFromInput($pdo, $in);

    $by = (string)($_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-import'));
    $ins = aiInsertWork($pdo, $row, $by);
    $workId = $ins['id'];

    $uploaded = [];
    $tmpParts = [];
    try {
        if ($multi) {
            // Chor mit Abschnitten: je Abschnitt ein Teil-PDF hochladen
            $drive = new DriveClient();
            $insFile = $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,'drive',?,?,NOW(),?)");
            foreach ($sections as $i => $sec) {
                $start = max(1, (int)($sec['startPage'] ?? 1));
                $end   = max($start, (int)($sec['endPage'] ?? $start));
                $label = trim((string)($sec['label'] ?? ('Part ' . ($i + 1)))) ?: ('Part ' . ($i + 1));
                $ft    = aiResolveFileType($pdo, $sec['fileType'] ?? null, (int)($row['CategoryID'] ?? 0));
                $part  = AI_TEMP_DIR . '/' . bin2hex(random_bytes(6)) . '_part' . ($i + 1) . '.pdf';
                if (!aiSplitRange($path, $start, $end, $part)) { error_log("[archive-import] split $start-$end fehlgeschlagen"); continue; }
                $tmpParts[] = $part;
                $up = aiUploadToArchive($drive, $part, $workId, $row['Title'], $label);
                $insFile->execute([$workId, $up['name'], $up['name'], $ft, $up['drive_id'], sha1_file($part) ?: null, $by]);
                $uploaded[] = ['name' => $up['name'], 'drive_id' => $up['drive_id'], 'label' => $label];
            }
            if (!$uploaded) throw new RuntimeException('No section could be split from the PDF');
            if ($stagedId !== '') aiDiscardStaged($drive, $stagedId);
        } else {
            $ft = aiResolveFileType($pdo, $in['fileType'] ?? ($sections[0]['fileType'] ?? null), (int)($row['CategoryID'] ?? 0));
            $st = aiStoreImportFile($pdo, $workId, $row['Title'], $ft, $stagedId, $path, $by);
            if (isset($st['error'])) throw new RuntimeException($st['error']);
            $uploaded[] = ['name' => $st['name'], 'drive_id' => $st['drive_id'], 'moved' => $st['moved']];
        }
    } catch (Throwable $e) {
        error_log('[archive-import] Datei zu Werk ' . $workId . ': ' . $e->getMessage());
        // Wurde noch keine Datei angehängt → leeren Werk-Datensatz entfernen (kein Orphan).
        if (!$uploaded) {
            $pdo->prepare("DELETE FROM Works WHERE id = ?")->execute([$workId]);
            require_once __DIR__ . '/activity-log.php';
            churchActivityLog($pdo, 'delete', 'Works', $workId, null, null, 'archive-import');
            return ['error' => 'Could not store the file on Google Drive: ' . $e->getMessage()];
        }
        return ['error' => 'Some files could not be stored on Google Drive: ' . $e->getMessage(), 'work_id' => $workId];
    } finally {
        foreach ($tmpParts as $p) @unlink($p);
    }
    if ($path) @unlink($path);   // erst nach Erfolg — ein Fehlschlag darf erneut versucht werden

    // Aus dem Server-Ordner importiert → Werk gehört zum OLQA-Notenarchiv, Quelldatei kann weg.
    aiMarkOlqaArchive($pdo, $workId, $in);
    aiRemoveSourceFile($in);

    return ['ok' => true, 'work_id' => $workId, 'composer_id' => $row['ComposerID'], 'category_id' => $row['CategoryID'],
            'completed' => $ins['completed'], 'missing' => $ins['missing'], 'files' => $uploaded];
}

/**
 * Stimmt die (evtl. im Review bearbeitete) Temp-PDF noch mit der Staging-Datei auf Drive überein?
 * Vergleich über Größe + MD5 (liefert Drive immer), sonst über den vermerkten SHA-1.
 */
function aiStagedMatchesFile(array $info, string $path): bool {
    if (!is_file($path)) return false;
    if (isset($info['size']) && (int)$info['size'] !== (int)filesize($path)) return false;
    $md5 = strtolower((string)($info['md5Checksum'] ?? ''));
    if ($md5 !== '') return md5_file($path) === $md5;
    $sha1 = strtolower((string)($info['appProperties']['sha1'] ?? ''));
    return $sha1 !== '' && sha1_file($path) === $sha1;
}

/** Staging-Datei best effort in den Papierkorb (nur innerhalb _incoming). */
function aiDiscardStaged(DriveClient $drive, string $fileId): void {
    try {
        $r = duDiscard($drive, ['fileId' => $fileId]);
        if (isset($r['error'])) error_log('[archive-import] discard staged ' . $fileId . ': ' . $r['error']);
    } catch (\Throwable $e) { error_log('[archive-import] discard staged ' . $fileId . ': ' . $e->getMessage()); }
}

/**
 * Datei eines neu angelegten (oder vorhandenen) Werks auf Drive ablegen + Files-Row.
 *
 * Einfachster korrekter Weg bei Review-Bearbeitungen (Stand 13.09.2026): Ist die Temp-PDF
 * unverändert, wird die Staging-Datei VERSCHOBEN (kein Upload). Wurde sie gedreht oder
 * gekürzt, wird die bearbeitete Temp-PDF vom Server hochgeladen (Resumable, gestreamt — kein
 * 8-MB-Limit, keine ganze Datei im RAM) und die Staging-Datei verworfen. updateFileContent()
 * wäre auch möglich, lädt die Datei aber komplett in den Speicher.
 *
 * @return array {ok, drive_id, name, sha1, moved, file_id} | {error}
 */
function aiStoreImportFile(PDO $pdo, int $workId, string $title, int $fileType, string $stagedId, ?string $path, string $by): array {
    $drive = new DriveClient();
    if (!$drive->isConnected()) return ['error' => 'Google Drive is not connected'];
    if ($stagedId !== '') {
        $info = duLoadStaged($drive, ['fileId' => $stagedId]);
        if (!isset($info['error']) && (!$path || aiStagedMatchesFile($info, $path))) {
            $r = duAttach($pdo, $drive, ['fileId' => $stagedId, 'workId' => $workId, 'fileTypeId' => $fileType, 'title' => $title]);
            if (isset($r['error'])) return ['error' => $r['error']];
            return ['ok' => true, 'drive_id' => $stagedId, 'name' => (string)$r['fileName'], 'sha1' => $r['file']['Sha1'] ?? null,
                    'moved' => true, 'file_id' => (int)($r['file']['id'] ?? 0)];
        }
        if (isset($info['error'])) {
            // Schon angehängt (Wiederholung nach Zeitüberschreitung)? duAttach ist über die Files-Row idempotent.
            $ex = $pdo->prepare("SELECT id, WorksID, FileName, Sha1 FROM Files WHERE drive_file_id = ? LIMIT 1");
            $ex->execute([$stagedId]);
            if (($fr = $ex->fetch(PDO::FETCH_ASSOC)) && (int)$fr['WorksID'] === $workId) {
                return ['ok' => true, 'drive_id' => $stagedId, 'name' => (string)$fr['FileName'], 'sha1' => $fr['Sha1'], 'moved' => true, 'file_id' => (int)$fr['id']];
            }
            if (!$path) return ['error' => $info['error']];
        }
    }
    if (!$path) return ['error' => 'No file to import'];

    $tn = $pdo->prepare("SELECT Type FROM FileTypes WHERE id = ? LIMIT 1");
    $tn->execute([$fileType]);
    $typeName = (string)($tn->fetchColumn() ?: 'Full Score');
    $up = aiUploadToArchive($drive, $path, $workId, $title, $typeName);
    $sha1 = sha1_file($path) ?: null;
    $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,'drive',?,?,NOW(),?)")
        ->execute([$workId, $up['name'], $up['name'], $fileType, $up['drive_id'], $sha1, $by]);
    $fileRowId = (int)$pdo->lastInsertId();
    if ($stagedId !== '') aiDiscardStaged($drive, $stagedId);
    return ['ok' => true, 'drive_id' => $up['drive_id'], 'name' => $up['name'], 'sha1' => $sha1, 'moved' => false, 'file_id' => $fileRowId];
}

/**
 * Wunschliste: zieht aus einer Produkt-URL (z.B. GIA) Titel/Komponist/Verlag/Preis/Besetzung
 * (+ GIA-Hörprobe). Speichert NICHTS — nur Extraktion fürs Frontend.
 */
function wishlistExtract(array $in): array {
    $url = trim((string)($in['url'] ?? ''));
    if (!preg_match('#^https?://#i', $url)) return ['ok' => false, 'error' => 'Please paste a valid http(s) link.'];

    $isGia = stripos($url, 'giamusic.com') !== false;

    $html = aiHttpGet($url, 18);
    // Manche Shops (z.B. Carus) stehen hinter Cloudflare/Bot-Schutz — server-seitiges Laden
    // schlägt fehl (403) oder liefert nur die „Just a moment…"-Challenge-Seite. Statt abzubrechen
    // leiten wir die Metadaten dann aus der URL/Slug ab (Titel/Komponist/Artikelnr.) — die KI
    // ergänzt aus ihrem Katalogwissen. Die Partitur folgt ohnehin erst nach dem Kauf.
    $blocked = ($html === ''
        || stripos($html, 'Just a moment') !== false
        || stripos($html, 'cf-mitigated') !== false
        || stripos($html, 'Enable JavaScript and cookies to continue') !== false);

    // Produktcode aus der URL (…-g7499 ODER …-4061800.html)
    $productCode = '';
    if (preg_match('/-([a-z]?\d{3,8})(?:\.[a-z]+)?(?:[\/?#]|$)/i', $url, $pm)) $productCode = strtoupper($pm[1]);

    // Verlag aus der Domain ableiten (Fallback, falls die KI nichts liefert).
    $publisher = '';
    foreach (['giamusic.com' => 'GIA', 'carus-verlag.com' => 'Carus', 'oxforduniversitypress' => 'Oxford University Press',
              'ocp.org' => 'OCP', 'hal-leonard' => 'Hal Leonard', 'cpdl.org' => 'CPDL', 'schott-music' => 'Schott',
              'baerenreiter' => 'Bärenreiter', 'breitkopf' => 'Breitkopf & Härtel'] as $host => $name) {
        if (stripos($url, $host) !== false) { $publisher = $name; break; }
    }

    $audio = ''; $priceFallback = null; $text = '';
    if (!$blocked) {
        // GIA-Hörprobe direkt aus dem HTML (nur von GIA-CDN)
        if (preg_match('/data-sample-audio="([^"]+\.mp3[^"]*)"/i', $html, $am)) {
            $a = html_entity_decode($am[1]);
            if (stripos($a, 'giamusic.com') !== false) $audio = $a;
        }
        // Preis-Fallback aus dem HTML (akzeptiert $, € und £)
        if (preg_match('/[$€£]\s?(\d{1,4}(?:[.,]\d{2})?)/u', $html, $prm)) $priceFallback = (float)str_replace(',', '.', $prm[1]);

        // HTML → handhabbarer Text für die KI
        $text = trim(preg_replace('/\s+/', ' ', strip_tags($html)));
        if (mb_strlen($text) > 14000) $text = mb_substr($text, 0, 14000);
    } else {
        // Kein ladbares HTML → Text aus der URL/Slug bauen.
        $text = wishlistTextFromUrl($url);
        error_log('[wishlist] page blocked (bot-protection), using URL slug: ' . $url);
    }

    // Format-Heuristik (Download vs. Print) aus dem Seitentext — Fallback, falls die KI nichts liefert.
    $lc = mb_strtolower($text);
    $formatFallback = '';
    $dlHits = preg_match_all('/\b(download|digital|pdf|e-?print|instant download|digital download|herunterladen)\b/u', $lc);
    $prHits = preg_match_all('/\b(print|printed|physical|paperback|hardcover|gebunden|broschiert|sheet music \(print\)|softcover|spiral)\b/u', $lc);
    if ($dlHits > $prHits && $dlHits > 0) $formatFallback = 'download';
    elseif ($prHits > 0) $formatFallback = 'print';

    $title = ''; $composer = ''; $price = $priceFallback; $voicing = ''; $format = $formatFallback;
    try {
        require_once __DIR__ . '/claude-service.php';
        $claude = new ClaudeService();
        $src = $blocked
            ? "The page could not be loaded (bot protection); below is only the product URL slug. "
              . "Infer title and composer from the slug and your catalogue knowledge."
            : "Below is the product page text.";
        $prompt = "Extract the sheet-music product details. $src "
            . "Return ONLY JSON with keys: title, composer, publisher, price, voicing, format. "
            . "title = the work title only, WITHOUT the composer name. "
            . "price = number without currency symbol, or null. voicing = e.g. SATB/SAB/Unison or null. "
            . "format = \"download\" if it is a digital/downloadable/PDF edition, \"print\" if it is a printed/physical score, else null. "
            . "Unknown fields = null.\n\nURL: $url\n\nPAGE:\n$text";
        $resp = $claude->chat([['role' => 'user', 'content' => $prompt]],
            ['feature' => 'archive-import', 'max_tokens' => 500, 'temperature' => 0, 'rate_limit' => 5000]);
        $d = aiExtractJson(trim($resp['text'] ?? ''));
        if (is_array($d)) {
            $title = trim((string)($d['title'] ?? ''));
            $composer = trim((string)($d['composer'] ?? ''));
            if (!empty($d['publisher'])) $publisher = trim((string)$d['publisher']);
            if (isset($d['price']) && is_numeric($d['price'])) $price = (float)$d['price'];
            $voicing = trim((string)($d['voicing'] ?? ''));
            $fmt = mb_strtolower(trim((string)($d['format'] ?? '')));
            if ($fmt === 'download' || $fmt === 'print') $format = $fmt;
        }
    } catch (\Throwable $e) {
        error_log('[wishlist] extract AI failed: ' . $e->getMessage());
    }

    return ['ok' => true, 'data' => [
        'url' => $url, 'title' => $title, 'composer' => $composer, 'publisher' => $publisher,
        'price' => $price, 'voicing' => $voicing, 'productCode' => $productCode, 'audioUrl' => $audio,
        'format' => $format,
    ]];
}

/**
 * Baut aus einer Produkt-URL einen lesbaren Text (Slug → Wörter + Suchparameter), wenn die Seite
 * selbst nicht ladbar ist (Bot-Schutz). Beispiel:
 *   …/wolfgang-amadeus-mozart-missa-in-c-4061800.html?searchparam=KV%20317
 *   → "wolfgang amadeus mozart missa in c KV 317"
 */
function wishlistTextFromUrl(string $url): string {
    $path = (string)(parse_url($url, PHP_URL_PATH) ?: '');
    $slug = basename($path);
    $slug = preg_replace('/\.(html?|php|aspx?)$/i', '', $slug);   // Dateiendung weg
    $slug = preg_replace('/-?[a-z]?\d{3,8}$/i', '', $slug);       // hängende Artikelnummer weg
    $words = trim((string)preg_replace('/[-_]+/', ' ', $slug));

    // Sinnvolle Query-Parameter mitnehmen (z.B. searchparam=KV 317).
    $extra = '';
    $q = (string)(parse_url($url, PHP_URL_QUERY) ?: '');
    if ($q !== '') {
        parse_str($q, $qa);
        foreach (['searchparam', 'q', 'query', 'name', 'title'] as $k) {
            if (!empty($qa[$k]) && stripos($words, (string)$qa[$k]) === false) { $extra .= ' ' . $qa[$k]; }
        }
    }
    return trim($words . $extra);
}

/**
 * Wunschlisten-Eintrag → metadaten-only Werk im Archiv (ohne PDF — die Partitur folgt nach Kauf
 * über den normalen Import). Reuse von aiPrepWork (Komponist/Kategorie-Auflösung).
 */
function wishlistPromote(PDO $pdo, array $in): array {
    $title = trim((string)($in['title'] ?? ''));
    if ($title === '') { http_response_code(400); return ['error' => 'title required']; }
    if (empty($in['categoryId']) && empty($in['category'])) $in['categoryId'] = 1; // Default: Choir
    $w = aiPrepWork($pdo, $in, $title);
    [$w['title'], $opusStd] = aiTitleOpus((string)$w['title'], (string)($w['opus'] ?? ''));
    $w['opus'] = $opusStd !== '' ? $opusStd : null;
    $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'wishlist');
    $pdo->prepare("INSERT INTO Works (Title, Opus, `Key`, Voicing, Publisher, DigitalOnly, Archived, Preferred, CategoryID, ComposerID, AdditionalComposers, TunesID, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)")
        ->execute([$w['title'], $w['opus'], $w['key'], aiNormalizeVoicing($w['voicing']), $w['publisher'], 1, 0, $w['favorite'], $w['categoryId'], $w['composerId'], $w['addComposers'], $w['tuneId'], (string)$by]);
    $workId = (int)$pdo->lastInsertId();
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'create', 'Works', $workId, [
        'Title' => $w['title'], 'Opus' => $w['opus'], 'Key' => $w['key'], 'Voicing' => aiNormalizeVoicing($w['voicing']), 'Publisher' => $w['publisher'],
        'DigitalOnly' => 1, 'Archived' => 0, 'Preferred' => $w['favorite'], 'CategoryID' => $w['categoryId'], 'ComposerID' => $w['composerId'],
        'AdditionalComposers' => $w['addComposers'], 'TunesID' => $w['tuneId'],
    ], null, 'wishlist');
    return ['ok' => true, 'work_id' => $workId, 'category_id' => $w['categoryId']];
}

/**
 * Import eines Sammelbands: ein Album-Werk (IsCollection = 1) + N Kind-Werke mit Seitenbereichen,
 * die sich EINE Drive-Datei teilen (drive_file_id identisch). Stückliste in der Form von
 * pieces-editor.js (draft): [{title, page, page_end, composer_id|composer, tune_id|tune, key?, fields{}}].
 * Leere Sprache/Besetzung (und band-weite Felder wie Instruments) der Stücke kommen vom Band.
 * Band und Stücke werden als fertig angelegt; `missing` meldet leere Pflichtfelder als Hinweis.
 */
function importCollection(PDO $pdo, array $in): array {
    $stagedId = trim((string)($in['stagedFileId'] ?? ''));
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    $pieces = array_values(array_filter((array)($in['pieces'] ?? []), 'is_array'));
    if (!$path && $stagedId === '') { http_response_code(400); return ['error' => 'tempFile or stagedFileId required']; }
    if (!empty($in['tempEdited']) && !$path) { http_response_code(409); return ['error' => 'The edited copy of the file has expired — please upload the file again.']; }
    $row = aiWorkFieldsFromInput($pdo, $in);
    $row['IsCollection'] = 1;
    if ($row['Title'] === '') $row['Title'] = 'Sammelalbum';

    $by = (string)($_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-import'));
    // Sammelband ohne einheitlichen Komponisten → Sentinel „Various Composers" statt leer.
    // Die echten Komponisten stehen pro Stück an den unten angelegten Kind-Werken.
    if ($row['ComposerID'] === null) $row['ComposerID'] = aiVariousComposerId($pdo);

    $ins = aiInsertWork($pdo, $row, $by);
    $albumId = $ins['id'];
    $fileType = aiResolveFileType($pdo, $in['fileType'] ?? null, (int)($row['CategoryID'] ?? 0));
    try {
        $st = aiStoreImportFile($pdo, $albumId, $row['Title'], $fileType, $stagedId, $path, $by);
    } catch (Throwable $e) {
        $st = ['error' => $e->getMessage()];
    }
    if (isset($st['error'])) {
        error_log('[archive-import] Sammelband-Datei ' . $albumId . ': ' . $st['error']);
        // Leeren Album-Datensatz wieder entfernen (sonst Orphan ohne Datei/Stücke).
        $pdo->prepare("DELETE FROM Works WHERE id = ?")->execute([$albumId]);
        require_once __DIR__ . '/activity-log.php';
        churchActivityLog($pdo, 'delete', 'Works', $albumId, null, null, 'archive-import');
        return ['error' => 'Could not store the file on Google Drive: ' . $st['error']];
    }
    $file = ['drive_id' => $st['drive_id'], 'name' => $st['name'], 'file_type' => $fileType, 'sha1' => $st['sha1']];

    $result = aiCreateCollectionPieces($pdo, $albumId, $row, $pieces, $file, $by);
    if (isset($result['error'])) return $result + ['album_id' => $albumId, 'work_id' => $albumId];

    if ($path) @unlink($path);
    // Erfolgreich → Quelldatei aus dem Server-Ordner löschen (falls von dort importiert).
    aiMarkOlqaArchive($pdo, $albumId, $in);
    aiRemoveSourceFile($in);

    return ['ok' => true, 'album_id' => $albumId, 'work_id' => $albumId, 'pieces' => $result['created'],
            'completed' => $result['albumCompleted'], 'missing' => $result['albumMissing'],
            'file_name' => $st['name'], 'children' => $result['children']];
}

/**
 * Stücke eines frisch angelegten Bands in EINER Transaktion anlegen (DB only — testbar), danach
 * „Various Composers" bei gemischten Komponisten setzen.
 * @return array {created, children[], albumCompleted, albumMissing[]} | {error}
 */
function aiCreateCollectionPieces(PDO $pdo, int $albumId, array $albumRow, array $pieces, ?array $file, string $by): array {
    $ownTx = !$pdo->inTransaction();
    if ($ownTx) $pdo->beginTransaction();
    try {
        $res = aiInsertPieces($pdo, $albumId, $albumRow + ['id' => $albumId], $pieces, $file, $by, ['inherit' => true]);
        aiAssignMassParts($pdo, $albumId);   // Messvertonung: Satz-Rolle je Stueck (Kyrie, Glory to God …)
        // Stücke von VERSCHIEDENEN Komponisten → der Band selbst bekommt „Various Composers",
        // auch wenn Titelblatt/Review EINEN Komponisten nahelegten (der stammt dann meist nur vom
        // ersten Stück). Die echten Komponisten stehen an den Kind-Werken.
        if (aiIsMixedComposerCollection($res['composerIds'])) {
            $variousId = aiVariousComposerId($pdo);
            if ((int)$albumRow['ComposerID'] !== $variousId) {
                $pdo->prepare("UPDATE Works SET ComposerID = ?, AdditionalComposers = NULL WHERE id = ?")->execute([$variousId, $albumId]);
                require_once __DIR__ . '/activity-log.php';
                churchActivityLog($pdo, 'update', 'Works', $albumId, ['ComposerID' => $variousId, 'AdditionalComposers' => null], null, 'archive-import');
            }
        }
        $completed = 1;
        $st = $pdo->prepare('SELECT * FROM Works WHERE id = ?');
        $st->execute([$albumId]);
        $missing = aiMissingForWork($pdo, $st->fetch(PDO::FETCH_ASSOC) ?: []);
        if ($ownTx) $pdo->commit();
    } catch (\Throwable $e) {
        if (!$ownTx) throw $e;
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('[archive-import] Stücke zu Band ' . $albumId . ': ' . $e->getMessage());
        return ['error' => 'The collection was created, but its pieces could not be saved: ' . $e->getMessage()];
    }
    return ['created' => $res['created'], 'children' => $res['children'], 'albumCompleted' => $completed, 'albumMissing' => $missing];
}

/**
 * Hängt die neue Datei an ein bestehendes Werk an (Duplikat „an vorhandenes Werk hängen").
 * Direkt-Upload: Staging-Datei verschieben (bzw. bearbeitete Temp-PDF hochladen), sonst Temp-PDF.
 */
function attachToWork(PDO $pdo, array $in): array {
    $path     = aiTempPath((string)($in['tempFile'] ?? ''));
    $stagedId = trim((string)($in['stagedFileId'] ?? ''));
    $workId   = (int)($in['work_id'] ?? 0);
    if ((!$path && $stagedId === '') || $workId <= 0) { http_response_code(400); return ['error' => 'tempFile/stagedFileId and work_id required']; }

    $w = $pdo->prepare("SELECT Title, CategoryID FROM Works WHERE id=? LIMIT 1");
    $w->execute([$workId]);
    $wrow = $w->fetch(PDO::FETCH_ASSOC);
    if (!$wrow) { http_response_code(404); return ['error' => 'Target work not found']; }
    $title = $wrow['Title'];

    $fileType = aiResolveFileType($pdo, $in['file_type'] ?? $in['fileType'] ?? null, (int)($wrow['CategoryID'] ?? 0));
    $by = (string)($_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-import'));
    try {
        $st = aiStoreImportFile($pdo, $workId, (string)$title, $fileType, $stagedId, $path, $by);
    } catch (Throwable $e) {
        $st = ['error' => $e->getMessage()];
    }
    if (isset($st['error'])) {
        error_log('[archive-import] attach ' . $workId . ': ' . $st['error']);
        return ['error' => 'Could not store the file on Google Drive: ' . $st['error']];
    }
    if ($path) @unlink($path);

    // Erfolgreich → Quelldatei aus dem Server-Ordner löschen, sonst taucht sie beim nächsten Import erneut auf.
    aiMarkOlqaArchive($pdo, $workId, $in);
    aiRemoveSourceFile($in);

    return ['ok' => true, 'work_id' => $workId, 'file_name' => $st['name'], 'file_type' => $fileType, 'moved' => $st['moved']];
}

/**
 * Überschreibt eine BESTEHENDE Archiv-Datei mit der neu hochgeladenen Temp-PDF (Dedup
 * „Vorhandene Datei überschreiben"): lädt die neue Datei zu Drive, aktualisiert die
 * vorhandene Files-Row IN PLACE (id/FileTypes/created_at bleiben erhalten) und verschiebt
 * die alte Drive-Datei in den Papierkorb (reversibel). Dateityp der alten Datei bleibt.
 * Erwartet: { tempFile, work_id, existing_file_id }
 */
function overwriteFile(PDO $pdo, array $in): array {
    $path   = aiTempPath((string)($in['tempFile'] ?? ''));
    $workId = (int)($in['work_id'] ?? 0);
    $fileId = (int)($in['existing_file_id'] ?? $in['file_id'] ?? 0);
    if (!$path || $workId <= 0 || $fileId <= 0) { http_response_code(400); return ['error' => 'tempFile, work_id and existing_file_id required']; }

    // Zu überschreibende Datei laden + Zugehörigkeit zum Werk prüfen.
    $fs = $pdo->prepare("SELECT id, FileTypes, storage, drive_file_id FROM Files WHERE id=? AND WorksID=? LIMIT 1");
    $fs->execute([$fileId, $workId]);
    $old = $fs->fetch(PDO::FETCH_ASSOC);
    if (!$old) { http_response_code(404); return ['error' => 'File to overwrite not found']; }

    $w = $pdo->prepare("SELECT Title FROM Works WHERE id=? LIMIT 1");
    $w->execute([$workId]);
    $title = $w->fetchColumn();
    if ($title === false) { http_response_code(404); return ['error' => 'Work not found']; }

    // Dateityp der alten Datei beibehalten (Überschreiben = gleicher Typ).
    $fileType = (int)($old['FileTypes'] ?: 6);   // 6 = Full Score (Fallback)
    $tn = $pdo->prepare("SELECT Type FROM FileTypes WHERE id=? LIMIT 1"); $tn->execute([$fileType]);
    $typeName = (string)($tn->fetchColumn() ?: 'Full Score');
    $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-import');

    // Neue Datei zuerst hochladen — schlägt das fehl, bleibt die alte Datei unangetastet.
    try {
        $up = aiUploadToArchive(new DriveClient(), $path, $workId, (string)$title, $typeName);
    } catch (Throwable $e) {
        error_log('[archive-import] overwrite-Upload ' . $workId . ': ' . $e->getMessage());
        return ['error' => 'Drive upload failed: ' . $e->getMessage()];
    }

    // Files-Row in place aktualisieren (id/FileTypes/created_at bleiben erhalten).
    $pdo->prepare("UPDATE Files SET FileName=?, FilePath=?, storage='drive', drive_file_id=?, Sha1=?, modified_at=NOW(), modified_by=? WHERE id=?")
        ->execute([$up['name'], $up['name'], $up['drive_id'], sha1_file($path) ?: null, (string)$by, $fileId]);

    // Alte Drive-Datei erst NACH erfolgreichem DB-Update in den Papierkorb (best-effort).
    if (($old['storage'] ?? '') === 'drive' && !empty($old['drive_file_id']) && $old['drive_file_id'] !== $up['drive_id']) {
        try { (new DriveClient())->trashFile((string)$old['drive_file_id']); }
        catch (Throwable $e) { error_log('[archive-import] overwrite-trash ' . $old['drive_file_id'] . ': ' . $e->getMessage()); }
    }

    @unlink($path);
    // Direkt-Upload: die Staging-Kopie wird nicht mehr gebraucht (hochgeladen wurde die Temp-PDF).
    $stagedId = trim((string)($in['stagedFileId'] ?? ''));
    if ($stagedId !== '') aiDiscardStaged(new DriveClient(), $stagedId);

    // Erfolgreich → Quelldatei aus dem Server-Ordner löschen, sonst taucht sie beim nächsten Import erneut auf.
    aiMarkOlqaArchive($pdo, $workId, $in);
    aiRemoveSourceFile($in);

    return ['ok' => true, 'work_id' => $workId, 'file_id' => $fileId, 'file_name' => $up['name'], 'file_type' => $fileType];
}

/**
 * Lädt für ein GIA-Chorstück die Demo-Aufnahme automatisch (nur wenn sicher gefunden),
 * legt sie auf Drive (Archiv/{workId}/) ab und hängt sie als Files-Row (FileType Recording)
 * an. Idempotent: existiert schon eine Recording, passiert nichts.
 */
function fetchRecording(PDO $pdo, array $in): array {
    $workId = (int)($in['work_id'] ?? 0);
    if ($workId <= 0) { http_response_code(400); return ['error' => 'work_id required']; }

    $stmt = $pdo->prepare(
        "SELECT w.Title, w.Publisher, c.LastName AS lastName,
                TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer
         FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id = ? LIMIT 1");
    $stmt->execute([$workId]);
    $w = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$w) { http_response_code(404); return ['error' => 'Work not found']; }

    // Nur GIA — Publisher am Werk ODER als Hinweis (z.B. beim Dup-Merge auf einen alten Eintrag).
    $hintPub = trim((string)($in['publisher'] ?? ''));
    $isGia = stripos((string)$w['Publisher'], 'gia') !== false || stripos($hintPub, 'gia') !== false;
    if (!$isGia) return ['ok' => true, 'skipped' => 'not_gia'];
    // Publisher am (alten) Werk ergänzen, falls leer und Hinweis = GIA.
    if (trim((string)$w['Publisher']) === '' && stripos($hintPub, 'gia') !== false) {
        $pub = $pdo->prepare("UPDATE Works SET Publisher='GIA' WHERE id=? AND (Publisher IS NULL OR Publisher='')");
        $pub->execute([$workId]);
        if ($pub->rowCount() > 0) {
            require_once __DIR__ . '/activity-log.php';
            churchActivityLog($pdo, 'update', 'Works', $workId, ['Publisher' => 'GIA'], null, 'archive-import');
        }
    }
    // Schon eine Aufnahme vorhanden?
    $chk = $pdo->prepare("SELECT 1 FROM Files WHERE WorksID = ? AND FileTypes = " . AI_FILETYPE_RECORDING . " LIMIT 1");
    $chk->execute([$workId]);
    if ($chk->fetchColumn()) return ['ok' => true, 'skipped' => 'exists'];

    $title = (string)$w['Title'];
    $hit = aiFindGiaRecording($title, (string)($w['composer'] ?? ''), (string)($w['lastName'] ?? ''));
    if (!$hit) return ['ok' => true, 'found' => false];

    $tmp = tempnam('/tmp', 'giarec_') . '.mp3';
    if (!aiDownloadUrl($hit['audio'], $tmp)) {
        @unlink($tmp);
        aiAddReminder($pdo, '⚠ GIA recording: download failed', '“' . $title . '” — the audio file could not be fetched from GIA.');
        return ['ok' => true, 'found' => true, 'error' => 'Download failed'];
    }

    try {
        $up = aiUploadToArchive(new DriveClient(), $tmp, $workId, $title, 'Recording', 'mp3', 'audio/mpeg');
    } catch (\Throwable $e) {
        @unlink($tmp);
        error_log('[archive-import] GIA-Recording-Upload ' . $workId . ': ' . $e->getMessage());
        aiAddReminder($pdo, '⚠ GIA recording: upload failed', '“' . $title . '” — the recording could not be uploaded to Google Drive.');
        return ['ok' => true, 'found' => true, 'error' => $e->getMessage()];
    }
    $sha1 = sha1_file($tmp) ?: null;
    @unlink($tmp);

    $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'archive-import');
    $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,'drive',?,?,NOW(),?)")
        ->execute([$workId, $up['name'], $up['name'], AI_FILETYPE_RECORDING, $up['drive_id'], $sha1, (string)$by]);

    aiAddReminder($pdo, '🎧 GIA recording added', '“' . $title . '” — a demo recording from GIA was fetched automatically and attached to the work.');
    return ['ok' => true, 'found' => true, 'file_name' => $up['name'], 'source' => $hit['page']];
}

/** Hochgeladene Temp-Datei(en) löschen (z.B. wenn als Duplikat übersprungen). */
function deleteTemp(array $in): array {
    $names = isset($in['temp_files']) ? (array)$in['temp_files'] : array_filter([(string)($in['tempFile'] ?? '')]);
    $deleted = 0;
    foreach ($names as $n) {
        $p = aiTempPath((string)$n);
        if ($p && @unlink($p)) $deleted++;
    }
    return ['ok' => true, 'deleted' => $deleted];
}

/**
 * Liefert eine Temp-PDF im Original aus — der Client laedt sie zum Drehen (pdf-lib)
 * und schickt sie ueber `save_temp` zurueck.
 */
function serveTempPdf(): void {
    $path = aiTempPath((string)($_GET['tempFile'] ?? ''));
    if (!$path) { http_response_code(404); header('Content-Type: application/json'); echo json_encode(['error' => 'not found']); return; }
    // ?preview=1 (nur Anschauen): leichte Vorschau-Kopie, sobald es sie gibt — sonst das Original
    // und die Kopie danach im Hintergrund bauen (api/pdf-preview-lib.php). Bearbeitet wird nie sie.
    $send = $path;
    $buildAfter = false;
    if (($_GET['preview'] ?? '') === '1') {
        require_once __DIR__ . '/pdf-preview-lib.php';
        $send = pdfPreviewReady($path) ?? $path;
        $buildAfter = $send === $path && !pdfPreviewRejected($path);
    }
    header('Content-Type: application/pdf');
    header('Content-Length: ' . (string)filesize($send));
    header('Cache-Control: private, no-store');
    readfile($send);
    if ($buildAfter) pdfPreviewAfterSend($path);
}

/**
 * Ueberschreibt eine Temp-PDF mit der clientseitig bearbeiteten Fassung (Seiten drehen
 * im Review-Modal). Bewusst NICHT ueber Ghostscript: pdf-lib setzt im Browser nur
 * /Rotate und laesst die Bilddaten unangetastet — ein gs-Rewrite kann JPEG-2000-Scans
 * in leere Seiten verwandeln.
 */
function saveTempPdf(array $in): array {
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    if (!$path) { http_response_code(404); return ['error' => 'Temp file not found']; }

    $up = $_FILES['file'] ?? null;
    if (!$up || (int)($up['error'] ?? 1) !== UPLOAD_ERR_OK || !is_uploaded_file((string)$up['tmp_name'])) {
        http_response_code(400); return ['error' => 'File missing'];
    }
    // Plausibilitaet: echte PDF und nicht verdaechtig klein (leere Ausgabe waere Datenverlust).
    $head = (string)@file_get_contents((string)$up['tmp_name'], false, null, 0, 5);
    if ((int)@filesize((string)$up['tmp_name']) < 1000 || strncmp($head, '%PDF-', 5) !== 0) {
        http_response_code(400); return ['error' => 'Not a valid PDF'];
    }
    if (!@move_uploaded_file((string)$up['tmp_name'], $path)) {
        http_response_code(500); return ['error' => 'Save failed'];
    }
    @chmod($path, 0644);
    return ['ok' => true, 'sha1' => sha1_file($path) ?: '', 'size' => filesize($path)];
}

/**
 * Temp-PDF DIREKT auf dem Server bearbeiten (Review im Bulk-Import): ganze Datei drehen oder
 * Seiten löschen — mit scripts/pdftools/pdf-edit.mjs (pdf-lib, verlustfrei). Ersetzt den Weg
 * „im Browser drehen + save_temp hochladen", der an der 8-MB-Upload-Grenze scheiterte.
 * Die Staging-Datei auf Drive bleibt unberührt; beim Import erkennt aiStoreImportFile die
 * Änderung (MD5) und lädt die bearbeitete Fassung hoch.
 * $in: {tempFile, rotate?: 90|-90|180, delete?: [1-basierte Seiten], expected_pages?}
 * → {ok, pages_before, pages_after, removed, rotated, sha1, size} | {error}
 */
function editTempPdf(array $in): array {
    $path = aiTempPath((string)($in['tempFile'] ?? ''));
    if (!$path) { http_response_code(404); return ['error' => 'Temp file not found — please upload the file again.']; }
    $delta = (((int)($in['rotate'] ?? 0)) % 360 + 360) % 360;
    $pages = array_values(array_unique(array_filter(array_map('intval', (array)($in['delete'] ?? [])), fn($n) => $n >= 1)));
    sort($pages);
    // Zuschnitt aus dem Crop-Fenster (PdfCropRotate im Review): Seite → [x, y, w, h] in PDF-Punkten.
    // Nur die Rahmen kommen vom Browser — keine PDF-Bytes, also keine 8-MB-Upload-Grenze.
    $crop = [];
    foreach ((array)($in['crop'] ?? []) as $pg => $box) {
        $pg = (int)$pg;
        if ($pg >= 1 && is_array($box) && count($box) === 4) $crop[(string)$pg] = array_map('floatval', array_values($box));
    }
    $expected = (int)($in['expected_pages'] ?? 0);
    if (!$pages && !$crop && !in_array($delta, [90, 180, 270], true)) { http_response_code(400); return ['error' => 'rotate (±90/180), crop{} or delete[] required']; }
    if (($pages || $crop) && $delta) { http_response_code(400); return ['error' => 'Rotate separately from crop/delete']; }

    $out = $path . '.edit_' . bin2hex(random_bytes(4)) . '.pdf';
    $spec = ['in' => $path, 'out' => $out]
        + ($delta ? ['rotateAll' => $delta] : [])
        + ($pages ? ['delete' => $pages] : [])
        + ($crop ? ['crop' => $crop] : [])
        + ($expected > 0 ? ['expectPages' => $expected] : []);
    aiTocProgress(0, 0);
    try {
        $d = aiRunPdfEdit($spec);
        if (empty($d['ok'])) return ['error' => 'PDF not changed: ' . ($d['error'] ?? 'unknown error')];
        $head = (string)@file_get_contents($out, false, null, 0, 5);
        $ok = $head === '%PDF-' && ($delta
            ? ((int)($d['rotated'] ?? 0) === (int)($d['pages'] ?? -1) && (int)($d['pagesAfter'] ?? 0) === (int)($d['pages'] ?? -1))
            : ((int)($d['removed'] ?? 0) === count($pages) && (int)($d['cropped'] ?? 0) === count($crop)
               && (int)($d['pagesAfter'] ?? 0) === (int)($d['pages'] ?? 0) - count($pages)));
        if (!$ok) return ['error' => 'PDF edit incomplete — nothing was changed.'];
        if (!@rename($out, $path)) return ['error' => 'Could not save the edited PDF.'];
        @chmod($path, 0644);
    } finally {
        if (is_file($out)) @unlink($out);
    }
    return ['ok' => true, 'pages_before' => (int)$d['pages'], 'pages_after' => (int)$d['pagesAfter'],
            'removed' => (int)($d['removed'] ?? 0), 'rotated' => (int)($d['rotated'] ?? 0), 'cropped' => (int)($d['cropped'] ?? 0),
            'sha1' => sha1_file($path) ?: '', 'size' => (int)filesize($path)];
}

/** Rendert eine Seite einer Temp-PDF als JPEG (Vorschau in Tabelle/Split-Screen/Modal). */
function serveTempThumb(): void {
    $path = aiTempPath((string)($_GET['tempFile'] ?? ''));
    if (!$path) { http_response_code(404); header('Content-Type: application/json'); echo json_encode(['error' => 'not found']); return; }
    $page = max(1, (int)($_GET['page'] ?? 1));
    $maxW = max(200, min(1400, (int)($_GET['w'] ?? 900)));
    $b64 = aiRenderPage($path, $page, $maxW);
    if (!$b64) { http_response_code(500); header('Content-Type: application/json'); echo json_encode(['error' => 'render failed']); return; }
    header('Content-Type: image/jpeg');
    header('Cache-Control: private, max-age=600');
    echo base64_decode($b64);
}
