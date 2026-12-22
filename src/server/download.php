<?php
// /src/server/download.php - SECURE + AUTH VERSION
declare(strict_types=1);

// ------------------------
// 1) Authentifizierung
// ------------------------
require_once __DIR__ . '/../../api/app-session.php';
require_once __DIR__ . '/../../api/auth-secret.php';   // churchFileTokenUser()
appSessionStart();

function loadAuthSecret(): string {
    // Zentral (api/auth-secret.php): ohne Secret zufällig → Token matcht nie, Session-Auth bleibt.
    require_once __DIR__ . '/../../api/auth-secret.php';
    return churchAuthSecret();
}

function isAuthenticated(): bool {
    // 1. Check existing Session (Standard)
    if (!empty($_SESSION['user'])) return true; // Matches your login.php session key

    // 2. Fallback: personengebundenes Datei-Token (for iframes), api/auth-secret.php
    if (isset($_GET['token']) && churchFileTokenUser((string)$_GET['token']) > 0) {
        return true;
    }

    return false;
}

function send_error(int $code, string $message): never {
    // Keine Redirects – klare Fehlercodes, damit Downloads nicht „leer“ werden
    http_response_code($code);
    // Keine weitere Ausgabe außer Fehlermeldung
    exit($message);
}

const FS_CACHE_DIR = __DIR__ . '/../../uploads/.cache';

/**
 * Seitenbereich eines Works (Sammelalbum-Stück). [0,0] = ganze Datei.
 *   PageStart gesetzt, PageEnd = 0/NULL → bis Dateiende.
 *
 * $fileRow = die konkret angeforderte Files-Zeile. Der Bereich beschreibt die Lage des
 * Stücks IM ALBUM und darf deshalb NUR auf die geteilte Album-PDF angewendet werden —
 * eine eigene Datei des Stücks (z.B. eine nachträglich hochgeladene Melodie) wird sonst
 * ins Leere geschnitten und der Nutzer sieht eine weiße Seite. Regel + Prüfung liegen
 * zentral in api/pdf-pages-lib.php, damit Vorschau, ServiceScores und Mail identisch sind.
 */
function pageRangeFor(PDO $pdo, string $worksId, ?array $fileRow = null): array {
    require_once __DIR__ . '/../../api/pdf-pages-lib.php';
    return pdfPageRangeFor($pdo, (int)$worksId, $fileRow);
}

/** Extrahiert Seiten [start..end] aus $srcPdf nach $cacheFile (gs). end<=0 = bis Ende. */
function extractPages(string $srcPdf, int $start, int $end, string $cacheFile): bool {
    if (is_file($cacheFile) && filesize($cacheFile) > 0) return true;   // Cache-Hit
    if (!is_dir(FS_CACHE_DIR)) @mkdir(FS_CACHE_DIR, 0775, true);
    // Bereich hinter dem Dateiende → gs liefert Exit 0 + leere PDF (und die käme in den
    // Cache). Lieber die ganze Datei ausliefern als eine weiße Seite.
    require_once __DIR__ . '/../../api/pdf-pages-lib.php';
    $pages = pdfPageCount($srcPdf);
    if ($pages > 0 && $start > $pages) {
        error_log('[download] page range start=' . $start . ' > pages=' . $pages . ' — full file used');
        return @copy($srcPdf, $cacheFile) && is_file($cacheFile) && filesize($cacheFile) > 0;
    }
    $cmd = sprintf(
        'gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 -dFirstPage=%d %s -sOutputFile=%s %s 2>&1',
        max(1, $start),
        $end > 0 ? '-dLastPage=' . $end : '',
        escapeshellarg($cacheFile),
        escapeshellarg($srcPdf)
    );
    exec($cmd, $o, $rc);
    return $rc === 0 && is_file($cacheFile) && filesize($cacheFile) > 0;
}

/**
 * Streamt eine fertige lokale Datei (Session-Lock vorher freigeben).
 * $previewOf: diese Datei ist eine Noten-PDF, zu der die Vorschau-Kopie fehlt → nach dem Senden
 * im Hintergrund bauen (api/pdf-preview-lib.php), damit der naechste Aufruf die kleine bekommt.
 */
function streamLocal(string $path, string $mime, string $dispName, string $disp, ?string $previewOf = null): never {
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    while (ob_get_level() > 0) { ob_end_clean(); }
    @ini_set('zlib.output_compression', 'Off');
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . (string)filesize($path));
    header('Content-Disposition: ' . $disp . '; filename="' . str_replace('"', '', $dispName) . '"');
    header('X-Content-Type-Options: nosniff');
    header('Accept-Ranges: none');
    $fp = fopen($path, 'rb');
    if (!$fp) send_error(500, 'Could not open file');
    set_time_limit(0);
    while (!feof($fp)) { $buf = fread($fp, 8192); if ($buf === false) break; echo $buf; flush(); }
    fclose($fp);
    if ($previewOf !== null) pdfPreviewAfterSend($previewOf);
    exit;
}

/**
 * Noten-PDF ausliefern — mit ?preview=1 (nur Anschauen) die leichte Vorschau-Kopie, sobald es sie
 * gibt; beim ersten Mal das Original und die Kopie danach im Hintergrund bauen.
 */
function streamPdf(string $src, string $dispName, string $disp): never {
    $wantPreview = ($_GET['preview'] ?? '') === '1' && $disp === 'inline';
    if ($wantPreview) {
        require_once __DIR__ . '/../../api/pdf-preview-lib.php';
        $prev = pdfPreviewReady($src);
        if ($prev) streamLocal($prev, 'application/pdf', $dispName, $disp);
        streamLocal($src, 'application/pdf', $dispName, $disp, pdfPreviewRejected($src) ? null : $src);
    }
    streamLocal($src, 'application/pdf', $dispName, $disp);
}

/** Hörbeispiel (Audio/Video): Endung → MIME; '' = kein Medium. */
function mediaMimeFor(string $name): string {
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    return [
        'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'wav' => 'audio/wav', 'ogg' => 'audio/ogg', 'aac' => 'audio/aac',
        'mp4' => 'video/mp4', 'm4v' => 'video/mp4', 'mov' => 'video/quicktime', 'webm' => 'video/webm',
    ][$ext] ?? '';
}

/**
 * Audio/Video mit HTTP-Range ausliefern (206 Partial Content). Ohne Range kann der Browser in
 * <video>/<audio> nicht spulen und muss z.B. ein 47-MB-Video komplett laden, bevor es startet.
 * Nur ein einzelner Bereich (bytes=a-b, bytes=a-, bytes=-n) — mehr fragt kein Browser an.
 */
function streamMedia(string $path, string $mime, string $dispName, string $disp): never {
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    while (ob_get_level() > 0) { ob_end_clean(); }
    @ini_set('zlib.output_compression', 'Off');
    $size  = filesize($path);
    $start = 0;
    $end   = $size - 1;
    $range = trim((string)($_SERVER['HTTP_RANGE'] ?? ''));
    if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/', $range, $m) && ($m[1] !== '' || $m[2] !== '')) {
        if ($m[1] === '') {
            $start = max(0, $size - (int)$m[2]);
        } else {
            $start = (int)$m[1];
            if ($m[2] !== '') $end = min($end, (int)$m[2]);
        }
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            exit;
        }
        http_response_code(206);
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    }
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . (string)($end - $start + 1));
    header('Content-Disposition: ' . $disp . '; filename="' . str_replace('"', '', $dispName) . '"');
    header('X-Content-Type-Options: nosniff');
    header('Accept-Ranges: bytes');
    header('Cache-Control: private, max-age=3600');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') exit;
    $fp = fopen($path, 'rb');
    if (!$fp) send_error(500, 'Could not open file');
    set_time_limit(0);
    fseek($fp, $start);
    $left = $end - $start + 1;
    while ($left > 0 && !feof($fp)) {
        $buf = fread($fp, (int)min(65536, $left));
        if ($buf === false || $buf === '') break;
        echo $buf;
        flush();
        $left -= strlen($buf);
    }
    fclose($fp);
    exit;
}

if (!isAuthenticated()) {
    send_error(401, 'Not authenticated');
}

// Session ab hier freigeben. PHP haelt sie ab session_start() exklusiv gesperrt, und der
// Rest dieses Skripts LIEST nur noch (die Anmeldepruefung oben ist der einzige Zugriff).
// Ohne dieses Close blockiert jeder laufende Noten-Download alle weiteren Requests
// desselben Nutzers — bei drei parallel vorgeladenen Vorschauen sind das ueber fuenf
// Sekunden, in denen z.B. das Speichern von "Done" haengt. Gemessen: 5,2s -> 0,0s.
// streamLocal() schliesst zusaetzlich, falls es ueber einen anderen Weg erreicht wird.
if (session_status() === PHP_SESSION_ACTIVE) session_write_close();

// ------------------------
// 2) Basispfad (geschützt)
// ------------------------
// leer = kein lokaler Uploads-Ordner (alle Dateien auf Drive) → Drive-Zweig unten greift,
// lokale Anfragen ergeben sauber 404 statt fatalem 500.
require_once __DIR__ . '/../../api/env-loader.php';
$BASE_DIR = realpath(church_scores_dir()) ?: '';

// ------------------------
// 3) Parameter prüfen
// ------------------------
$worksId = $_GET['worksId'] ?? '';
$file    = $_GET['file'] ?? '';

if ($worksId === '' || $file === '') {
    send_error(400, 'Bad Request: Missing parameters.');
}

// Sanitizing (keine Traversals)
$worksId = preg_replace('/[^a-zA-Z0-9_-]/', '', $worksId);
$file    = basename($file);

if ($worksId === '' || $file === '') {
    send_error(400, 'Bad Request: Invalid parameters after sanitization.');
}

// ------------------------------------
// Google-Drive-Auslagerung: liegt diese Datei auf Drive, von dort streamen.
// ------------------------------------
try {
    require_once __DIR__ . '/../../api/db.php';
    require_once __DIR__ . '/../../api/file-type-names.php';
    $pdo = getDB();
    $st = $pdo->prepare("SELECT storage, drive_file_id, FileName, FilePath FROM Files WHERE WorksID=? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
    $st->execute([$worksId, ...fileNameVariantParams($file)]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if ($row && $row['storage'] === 'drive' && !empty($row['drive_file_id'])) {
        require_once __DIR__ . '/../../api/DriveClient.php';
        $disp  = (isset($_GET['download']) && $_GET['download'] === '1') ? 'attachment' : 'inline';
        $dispName = $row['FileName'] ?: $file;

        // Sammelalbum-Stück: nur den Seitenbereich aus der gemeinsamen Album-PDF liefern.
        // Cache-Key = drive_file_id + Bereich → die EINE Drive-Datei wird je Bereich nur
        // einmal heruntergeladen+geschnitten, danach direkt aus dem Cache gestreamt.
        [$ps, $pe] = (($_GET['full'] ?? '') === '1') ? [0, 0] : pageRangeFor($pdo, $worksId, $row);
        if ($ps > 0) {
            $cacheFile = FS_CACHE_DIR . '/' . $row['drive_file_id'] . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
            if (!is_file($cacheFile) || filesize($cacheFile) === 0) {
                $drive = new DriveClient();
                $tmp = tempnam('/tmp', 'dlsrc_') . '.pdf';
                if (!$drive->downloadToFile($row['drive_file_id'], $tmp)) { @unlink($tmp); send_error(502, 'Drive download failed'); }
                $okx = extractPages($tmp, $ps, $pe, $cacheFile);
                @unlink($tmp);
                if (!$okx) send_error(500, 'Page extraction failed');
            }
            streamPdf($cacheFile, $dispName, $disp);
        }

        // Ganze Noten-PDF: einmal von Drive holen und lokal zwischenspeichern — sonst wartet jede
        // Vorschau ~2 s auf Google. <id>_pfull.pdf faellt unter pdfPurgeFileCaches (<id>_p*.pdf),
        // wird also nach Drehen/Zuschneiden/Seiten loeschen verworfen wie die Seitenbereiche.
        if (preg_match('/\.pdf$/i', $dispName) && preg_match('/^[A-Za-z0-9_-]+$/', $row['drive_file_id'])) {
            $fullCache = FS_CACHE_DIR . '/' . $row['drive_file_id'] . '_pfull.pdf';
            // Nach 3 Tagen neu holen — falls jemand die Datei direkt in Google Drive ersetzt hat
            if (!is_file($fullCache) || filesize($fullCache) === 0 || filemtime($fullCache) < time() - 3 * 86400) {
                if (!is_dir(FS_CACHE_DIR)) @mkdir(FS_CACHE_DIR, 0775, true);
                $drive = new DriveClient();
                $tmp = FS_CACHE_DIR . '/' . $row['drive_file_id'] . '_' . bin2hex(random_bytes(4)) . '.tmp';
                if ($drive->downloadToFile($row['drive_file_id'], $tmp) && filesize($tmp) > 0) {
                    @rename($tmp, $fullCache);
                }
                @unlink($tmp);
            }
            if (is_file($fullCache) && filesize($fullCache) > 0) streamPdf($fullCache, $dispName, $disp);
            // Zwischenspeichern ging nicht → wie bisher direkt von Drive streamen
        }

        // Hörbeispiel (Audio/Video): einmal von Drive holen, lokal behalten und mit Range-Support
        // streamen — <video>/<audio> brauchen Range zum Spulen, die Drive-Durchleitung kann das nicht.
        // <id>_media.<ext> räumt der Housekeeping-Cron nach 30 Tagen weg (wird dann neu geholt).
        $mediaMime = mediaMimeFor($dispName);
        if ($mediaMime !== '' && preg_match('/^[A-Za-z0-9_-]+$/', $row['drive_file_id'])) {
            $mediaCache = FS_CACHE_DIR . '/' . $row['drive_file_id'] . '_media.' . strtolower(pathinfo($dispName, PATHINFO_EXTENSION));
            if (!is_file($mediaCache) || filesize($mediaCache) === 0) {
                if (!is_dir(FS_CACHE_DIR)) @mkdir(FS_CACHE_DIR, 0775, true);
                $drive = new DriveClient();
                $tmp = FS_CACHE_DIR . '/' . $row['drive_file_id'] . '_' . bin2hex(random_bytes(4)) . '.tmp';
                if ($drive->downloadToFile($row['drive_file_id'], $tmp, 600) && filesize($tmp) > 0) {
                    @rename($tmp, $mediaCache);
                }
                @unlink($tmp);
            }
            if (is_file($mediaCache) && filesize($mediaCache) > 0) streamMedia($mediaCache, $mediaMime, $dispName, $disp);
        }

        $drive = new DriveClient();
        $meta  = $drive->getMeta($row['drive_file_id']);
        header('Content-Type: ' . ($meta['mimeType'] ?? 'application/octet-stream'));
        if (!empty($meta['size'])) header('Content-Length: ' . $meta['size']);
        header('Content-Disposition: ' . $disp . '; filename="' . str_replace('"', '', $dispName) . '"');
        header('X-Content-Type-Options: nosniff');
        $drive->streamFile($row['drive_file_id']);
        exit;
    }
} catch (\Throwable $e) {
    error_log('[download] Drive lookup failed: ' . $e->getMessage());
    // Fallback: lokale Auslieferung versuchen
}

// Vollständigen Pfad bilden
$requestedPath = $BASE_DIR . '/' . $worksId . '/' . $file;

// realpath() nutzen und verifizieren, dass die Datei im BASE_DIR liegt
$absPath = realpath($requestedPath);
$baseReal = realpath($BASE_DIR);
if ($absPath === false || $baseReal === false || strncmp($absPath, $baseReal . '/', strlen($baseReal) + 1) !== 0) {
    send_error(404, 'File Not Found.');
}

if (!is_file($absPath) || !is_readable($absPath)) {
    send_error(404, 'File Not Found.');
}

// ------------------------------------
// 4) Vorbereiten & Datei streamen
// ------------------------------------
$mimeType = mime_content_type($absPath) ?: 'application/octet-stream';
$fileSize = filesize($absPath);
$downloadName = basename($absPath);
$disposition = (isset($_GET['download']) && $_GET['download'] === '1') ? 'attachment' : 'inline';
// XML/MusicXML/SVG/HTML nie inline: ein XHTML-Dokument liefe sonst als Seite in der App-Origin.
if (in_array(strtolower(pathinfo($absPath, PATHINFO_EXTENSION)), ['xml', 'musicxml', 'svg', 'html', 'htm', 'xhtml'], true)) {
    $disposition = 'attachment';
}

// Sammelalbum-Stück auf lokaler Platte: nur den Seitenbereich liefern (gecacht).
try {
    if (!isset($pdo)) { require_once __DIR__ . '/../../api/db.php'; $pdo = getDB(); }
    [$ps, $pe] = (($_GET['full'] ?? '') === '1') ? [0, 0] : pageRangeFor($pdo, $worksId, $row ?? null);
    if ($ps > 0 && strtolower(pathinfo($absPath, PATHINFO_EXTENSION)) === 'pdf') {
        $cacheFile = FS_CACHE_DIR . '/local-' . $worksId . '-' . md5($file) . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
        if (!is_file($cacheFile) || filesize($cacheFile) === 0) {
            if (!extractPages($absPath, $ps, $pe, $cacheFile)) send_error(500, 'Page extraction failed');
        }
        streamPdf($cacheFile, $downloadName, $disposition);
    }
} catch (\Throwable $e) { error_log('[download] page-range (local) failed: ' . $e->getMessage()); }

// Hörbeispiel (Audio/Video) auf lokaler Platte: mit Range-Support streamen.
$mediaMimeLocal = mediaMimeFor($downloadName);
if ($mediaMimeLocal !== '') streamMedia($absPath, $mediaMimeLocal, $downloadName, $disposition);

// Session-Lock freigeben (sonst blockieren parallel Requests) — normalerweise schon
// oben nach der Anmeldepruefung geschehen, deshalb nur noch, falls doch offen.
if (session_status() === PHP_SESSION_ACTIVE) session_write_close();

// Output-Buffer restlos leeren (verhindert 0-Byte-Downloads)
while (ob_get_level() > 0) { ob_end_clean(); }

// Kompression ausschalten, saubere Headers
@ini_set('zlib.output_compression', 'Off');
header('Content-Type: ' . $mimeType);
header('Content-Length: ' . (string)$fileSize);
// $disposition oben gesetzt (download=1 = attachment)
header('Content-Disposition: ' . $disposition . '; filename="' . str_replace('"','',$downloadName) . '"');
header('X-Content-Type-Options: nosniff');
header('Accept-Ranges: none');

// Robust streamen (große Dateien, keine Memory-Probleme)
$fp = fopen($absPath, 'rb');
if (!$fp) {
    send_error(500, 'Could not open file');
}
set_time_limit(0);
$chunk = 8192;
while (!feof($fp)) {
    $buf = fread($fp, $chunk);
    if ($buf === false) break;
    echo $buf;
    flush();
}
fclose($fp);
exit;
