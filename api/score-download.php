<?php
/**
 * api/score-download.php — Gescopter PDF-Download der iPad-App
 * (IPAD-APP-PLAN.md A4, API-Vertrag §3). GET, Bearer.
 *
 *   ?type=service&id=<ServiceScoresID>          → persistiertes Kantor-/Chor-Paket
 *   ?type=work&worksId=<WorksID>&file=<Name>    → Work-Datei (Chorsatz etc.)
 *
 * Berechtigung wird SERVERSEITIG geprüft (app-scores-lib.php), sonst 403.
 * src/server/download.php prüft nur „eingeloggt" — deshalb dieser Wrapper.
 * Streaming-Logik (lokal + Google Drive + Sammelband-Seitenbereich) ist aus
 * download.php übernommen.
 */

declare(strict_types=1);

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/file-type-names.php';

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

function sdFail(int $code, string $error, string $errCode = ''): never {
    http_response_code($code);
    header('Content-Type: application/json; charset=UTF-8');
    die(json_encode(['error' => $error, 'code' => $errCode ?: (string)$code]));
}

const SD_CACHE_DIR = __DIR__ . '/../uploads/.cache';

/** Seitenbereich eines Works (Sammelband-Stück). [0,0] = ganze Datei. */
function sdPageRangeFor(PDO $pdo, int $worksId): array {
    try {
        $st = $pdo->prepare("SELECT PageStart, PageEnd FROM Works WHERE id=? LIMIT 1");
        $st->execute([$worksId]);
        $r = $st->fetch(PDO::FETCH_ASSOC) ?: [];
        return [(int)($r['PageStart'] ?? 0), (int)($r['PageEnd'] ?? 0)];
    } catch (\Throwable $e) { return [0, 0]; }
}

/** Seiten [start..end] aus $srcPdf nach $cacheFile extrahieren (gs). end<=0 = bis Ende. */
function sdExtractPages(string $srcPdf, int $start, int $end, string $cacheFile): bool {
    if (is_file($cacheFile) && filesize($cacheFile) > 0) return true;
    if (!is_dir(SD_CACHE_DIR)) @mkdir(SD_CACHE_DIR, 0775, true);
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

/** Lokale Datei streamen und beenden. */
function sdStreamLocal(string $path, string $mime, string $dispName): never {
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    while (ob_get_level() > 0) { ob_end_clean(); }
    @ini_set('zlib.output_compression', 'Off');
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . (string)filesize($path));
    header('Content-Disposition: inline; filename="' . str_replace('"', '', $dispName) . '"');
    header('X-Content-Type-Options: nosniff');
    header('Accept-Ranges: none');
    $fp = fopen($path, 'rb');
    if (!$fp) sdFail(500, 'Could not open file');
    set_time_limit(0);
    while (!feof($fp)) { $buf = fread($fp, 8192); if ($buf === false) break; echo $buf; flush(); }
    fclose($fp);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') sdFail(405, 'Method not allowed');

$pdo  = getDB();
$user = appAuthRequire($pdo);
$type = (string)($_GET['type'] ?? '');

// ─────────────── type=service: persistiertes Paket ───────────────

if ($type === 'service') {
    // Bevorzugt inhaltsbasiert (?hash=<sha1>) — geteilte url für identische
    // Merged-PDFs; Fallback ?id=<ServiceScoresID> (Altlinks/Annotations).
    $hash = (string)($_GET['hash'] ?? '');
    if ($hash !== '') {
        $score = appUserMayDownloadServiceScoreByHash($pdo, $user, $hash);
    } else {
        $scoreId = (int)($_GET['id'] ?? 0);
        if ($scoreId <= 0) sdFail(400, 'Missing id');
        $score = appUserMayDownloadServiceScore($pdo, $user, $scoreId);
    }
    if (!$score) sdFail(403, 'Forbidden', 'SCOPE');

    $base = realpath(APP_SERVICE_SCORES_DIR);
    if ($base === false) sdFail(404, 'File not found');
    $abs = realpath($base . '/' . (string)$score['FilePath']);
    if ($abs === false || !is_file($abs) || strncmp($abs, $base . '/', strlen($base) + 1) !== 0) {
        sdFail(404, 'File not found');
    }
    sdStreamLocal($abs, 'application/pdf', basename($abs));
}

// ─────────────── type=work: Work-Datei (lokal oder Drive) ───────────────

if ($type !== 'work') sdFail(400, 'Invalid type');

$worksId = (int)preg_replace('/[^0-9]/', '', (string)($_GET['worksId'] ?? ''));
$file    = basename((string)($_GET['file'] ?? ''));
if ($worksId <= 0 || $file === '') sdFail(400, 'Missing parameters');

if (!appUserMayDownloadWorkFile($pdo, $user, $worksId)) {
    sdFail(403, 'Forbidden', 'SCOPE');
}

// 1) Google-Drive-Datei?
try {
    $st = $pdo->prepare("SELECT storage, drive_file_id, FileName FROM Files WHERE WorksID=? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
    $st->execute([$worksId, ...fileNameVariantParams($file)]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if ($row && $row['storage'] === 'drive' && !empty($row['drive_file_id'])) {
        require_once __DIR__ . '/DriveClient.php';
        $dispName = $row['FileName'] ?: $file;

        // Sammelband-Stück: nur den Seitenbereich liefern (gecacht pro Drive-Datei+Bereich)
        [$ps, $pe] = sdPageRangeFor($pdo, $worksId);
        if ($ps > 0) {
            $cacheFile = SD_CACHE_DIR . '/' . $row['drive_file_id'] . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
            if (!is_file($cacheFile) || filesize($cacheFile) === 0) {
                $drive = new DriveClient();
                $tmp = tempnam('/tmp', 'sdlsrc_') . '.pdf';
                if (!$drive->downloadToFile($row['drive_file_id'], $tmp)) { @unlink($tmp); sdFail(502, 'Drive download failed'); }
                $okx = sdExtractPages($tmp, $ps, $pe, $cacheFile);
                @unlink($tmp);
                if (!$okx) sdFail(500, 'Page extraction failed');
            }
            sdStreamLocal($cacheFile, 'application/pdf', $dispName);
        }

        $drive = new DriveClient();
        $meta  = $drive->getMeta($row['drive_file_id']);
        if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
        header('Content-Type: ' . ($meta['mimeType'] ?? 'application/octet-stream'));
        if (!empty($meta['size'])) header('Content-Length: ' . $meta['size']);
        header('Content-Disposition: inline; filename="' . str_replace('"', '', $dispName) . '"');
        header('X-Content-Type-Options: nosniff');
        $drive->streamFile($row['drive_file_id']);
        exit;
    }
} catch (\Throwable $e) {
    error_log('[score-download] Drive lookup failed: ' . $e->getMessage());
    // Fallback: lokale Auslieferung versuchen
}

// 2) Lokale Datei unter <vhost>/uploads/<worksId>/<file>
require_once __DIR__ . '/env-loader.php';
$BASE_DIR = realpath(church_scores_dir()) ?: '';  // leer = kein lokaler Ordner → 404 unten

$abs = realpath($BASE_DIR . '/' . $worksId . '/' . $file);
if ($abs === false || strncmp($abs, $BASE_DIR . '/', strlen($BASE_DIR) + 1) !== 0 || !is_file($abs) || !is_readable($abs)) {
    sdFail(404, 'File not found');
}

$mime = mime_content_type($abs) ?: 'application/octet-stream';

// Sammelband-Stück (lokal): nur Seitenbereich liefern (gecacht)
try {
    [$ps, $pe] = sdPageRangeFor($pdo, $worksId);
    if ($ps > 0 && strtolower(pathinfo($abs, PATHINFO_EXTENSION)) === 'pdf') {
        $cacheFile = SD_CACHE_DIR . '/local-' . $worksId . '-' . md5($file) . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
        if (!is_file($cacheFile) || filesize($cacheFile) === 0) {
            if (!sdExtractPages($abs, $ps, $pe, $cacheFile)) sdFail(500, 'Page extraction failed');
        }
        sdStreamLocal($cacheFile, 'application/pdf', basename($abs));
    }
} catch (\Throwable $e) { error_log('[score-download] page-range failed: ' . $e->getMessage()); }

sdStreamLocal($abs, $mime, basename($abs));
