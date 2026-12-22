<?php
/**
 * api/score-thumb.php — Vorschau einer Noten-PDF-Seite als JPEG (+ Seitenzahl).
 *
 * GET ?worksId=<id>&file=<FilePath>[&page=N]
 * GET ?drive=<driveId>[&page=N]
 *   → image/jpeg (Seite N, Default 1, max 800px breit), auf Platte gecacht.
 *
 * GET …&count=1
 *   → application/json { pages: <Seitenanzahl> }  (für die Blätter-Navigation der Vorschau)
 *
 * Rendert mit Ghostscript (open_basedir-/delegate-sicher, wie pdf-analyze.php) und
 * verkleinert mit Imagick. Drive-PDFs werden EINMAL lokal gecacht, damit das Blättern
 * durch die Seiten kein erneuter Drive-Download ist.
 */
declare(strict_types=1);

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (empty($_SESSION['user'])) { http_response_code(401); exit('Not authenticated'); }
// Session-Lock SOFORT freigeben: Thumbnails laden langsam (Drive-Download + Ghostscript).
// Ohne dies blockieren 100 parallele Thumb-Requests den Lock → Such-/candidates-Request
// hängt ewig auf „Lade…". Wir lesen $_SESSION nur fürs Auth, schreiben nichts mehr.
session_write_close();

require_once __DIR__ . '/env-loader.php';
$BASE_DIR = realpath(church_scores_dir()) ?: '';   // leer = kein lokaler Ordner → Drive/404

$cacheDir = __DIR__ . '/../uploads/.score-thumbs';
if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);

$page      = max(1, (int)($_GET['page'] ?? 1));
$rotate    = (((int)($_GET['rotate'] ?? 0)) % 360 + 360) % 360;   // 0/90/180/270 (Anzeige-Drehung)
$rotate    = $rotate - ($rotate % 90);
$wantCount = !empty($_GET['count']);

$driveId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($_GET['drive'] ?? ''));
$absPath = null;       // Quell-PDF für gs (lokaler Pfad)
$cacheKey = '';        // Basis für Cache-Dateinamen (ohne Endung)
$cacheMtime = 0;       // Quell-Mtime für Cache-Gültigkeit (0 = Drive: Cache nie veralten)

/** Drive-PDF EINMAL lokal cachen (für alle Seiten + Seitenzahl wiederverwenden). */
$driveToCache = function (string $dId) use ($cacheDir): string {
    $pdfCache = $cacheDir . '/drive_' . sha1($dId) . '.pdf';
    if (!is_file($pdfCache) || filesize($pdfCache) < 100) {
        require_once __DIR__ . '/DriveClient.php';
        try {
            $tmpBase = tempnam('/tmp', 'drv_');   // tempnam-Datei selbst mit aufräumen (Leck-Fix)
            $tmp = $tmpBase . '.pdf';
            $drive = new DriveClient();
            $ok = $drive->downloadToFile($dId, $tmp);
            @unlink($tmpBase);
            if (!$ok) { @unlink($tmp); http_response_code(404); exit('drive fetch failed'); }
            @rename($tmp, $pdfCache);   // atomar → keine halben Dateien im Cache
        } catch (\Throwable $e) { http_response_code(500); exit('drive error: ' . $e->getMessage()); }
    }
    return $pdfCache;
};

if ($driveId !== '') {
    $cacheKey = 'drive_' . sha1($driveId);
    $absPath  = $driveToCache($driveId);
} else {
    $worksId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($_GET['worksId'] ?? ''));
    $file    = basename((string)($_GET['file'] ?? ''));
    if ($worksId === '' || $file === '') { http_response_code(400); exit('bad request'); }
    if (strtolower(pathinfo($file, PATHINFO_EXTENSION)) !== 'pdf') { http_response_code(400); exit('not a pdf'); }
    $absPath = $BASE_DIR !== '' ? realpath($BASE_DIR . '/' . $worksId . '/' . $file) : false;
    if ($absPath !== false && (strncmp($absPath, $BASE_DIR, strlen($BASE_DIR)) !== 0
        || !is_file($absPath) || !is_readable($absPath))) {
        $absPath = false;
    }
    if ($absPath !== false) {
        $cacheKey = sha1($worksId . '/' . $file);
        $cacheMtime = (int)filemtime($absPath);
    } else {
        // Drive-Fallback: lokaler Scores-Baum fehlt/Datei nicht da → drive_file_id aus der DB
        // (Scores liegen auf dem neuen Server komplett auf Drive).
        require_once __DIR__ . '/db.php';
        $st = getDB()->prepare(
            "SELECT drive_file_id FROM Files
              WHERE WorksID = ? AND drive_file_id IS NOT NULL AND drive_file_id <> ''
                AND (FileName = ? OR FilePath LIKE ?)
              ORDER BY id LIMIT 1"
        );
        $st->execute([(int)$worksId, $file, '%' . $file]);
        $dbDriveId = (string)($st->fetchColumn() ?: '');
        if ($dbDriveId === '') { http_response_code(404); exit('file not found'); }
        $cacheKey = 'drive_' . sha1($dbDriveId);
        $absPath  = $driveToCache($dbDriveId);
    }
}

// ── JSON: Seitenanzahl (für die Blätter-Navigation) ──
if ($wantCount) {
    require_once __DIR__ . '/pdf-pages-lib.php';   // pdfPageCount (Ghostscript, ohne Rendering)
    header('Content-Type: application/json');
    header('Cache-Control: private, max-age=86400');
    echo json_encode(['pages' => pdfPageCount($absPath)]);
    exit;
}

$serve = function (string $path): never {
    header('Content-Type: image/jpeg');
    header('Content-Length: ' . (string)filesize($path));
    header('Cache-Control: private, max-age=86400');
    header('X-Content-Type-Options: nosniff');
    readfile($path);
    exit;
};

$cacheFile = $cacheDir . '/' . $cacheKey . '_p' . $page . ($rotate ? '_r' . $rotate : '') . '.jpg';

// Frischer Cache-Hit? (Drive: $cacheMtime=0 → vorhandener Cache gilt immer)
if (is_file($cacheFile) && filemtime($cacheFile) >= $cacheMtime) {
    $serve($cacheFile);
}

// Angeforderte Seite auf die tatsaechliche Seitenzahl klemmen. Sonst bricht Ghostscript mit
// „Requested FirstPage is greater than the number of pages" ab (8x im Live-Log, 02.–09.10.2026):
// Works.PageStart/PageEnd passen dann nicht zur Datei — das ist ein Datenfehler und wird gemeldet.
require_once __DIR__ . '/pdf-pages-lib.php';   // pdfPageCount (Ghostscript, ohne Rendering)
$pageCount = pdfPageCount($absPath);
if ($pageCount > 0 && $page > $pageCount) {
    error_log('[score-thumb] page ' . $page . ' requested, but ' . ($driveId !== '' ? 'drive ' . $driveId : 'work ' . ($worksId ?? '?') . '/' . ($file ?? '?'))
        . ' has only ' . $pageCount . ' page(s) — check Works.PageStart/PageEnd of this work');
    $page = $pageCount;
    $cacheFile = $cacheDir . '/' . $cacheKey . '_p' . $page . ($rotate ? '_r' . $rotate : '') . '.jpg';
    if (is_file($cacheFile) && filemtime($cacheFile) >= $cacheMtime) $serve($cacheFile);
}

// Seite $page via Ghostscript nach /tmp rendern
$tmpJpgBase = tempnam('/tmp', 'score_');   // tempnam-Datei selbst mit aufräumen (Leck-Fix)
$tmpJpg = $tmpJpgBase . '.jpg';
register_shutdown_function(fn() => @unlink($tmpJpgBase));
// -dUseCropBox: zugeschnittene Seiten (✂️, pdf-lib setCropBox) so zeigen wie jeder PDF-Viewer —
// ohne rendert Ghostscript die volle MediaBox und der Zuschnitt ist in der Vorschau unsichtbar.
$cmd = sprintf(
    'gs -dSAFER -dBATCH -dNOPAUSE -dUseCropBox -sDEVICE=jpeg -dJPEGQ=82 -r120 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1',
    $page, $page, escapeshellarg($tmpJpg), escapeshellarg($absPath)
);
exec($cmd, $output, $exitCode);
if ($exitCode !== 0 || !is_file($tmpJpg) || filesize($tmpJpg) < 100) {
    @unlink($tmpJpg);
    error_log('[score-thumb] gs failed (exit ' . $exitCode . ', page ' . $page . '): ' . implode("\n", $output));
    http_response_code(404); exit('render failed');
}

try {
    $im = new Imagick($tmpJpg);
    if ($im->getImageWidth() > 800) $im->resizeImage(800, 0, Imagick::FILTER_LANCZOS, 1);
    if ($rotate) $im->rotateImage(new ImagickPixel('white'), $rotate);
    $im->setImageCompressionQuality(82);
    $im->writeImage($cacheFile);
    $im->clear();
    $im->destroy();
} catch (\Throwable $e) {
    // Fallback: ungekürztes gs-JPEG cachen
    @copy($tmpJpg, $cacheFile);
}
@unlink($tmpJpg);

if (!is_file($cacheFile)) { http_response_code(500); exit('cache write failed'); }
$serve($cacheFile);
