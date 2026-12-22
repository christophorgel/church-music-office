<?php
/**
 * api/drive-upload.php — Direkt-Upload aus dem Browser zu Google Drive (ohne 8-MB-Limit).
 * Logik: api/drive-upload-lib.php · Client: src/components/DriveDirectUpload.js
 *
 * Alle Aufrufe: POST JSON, Session + X-CSRF-Token + Archiv-Schreibrecht (aclCanEditArchive).
 *
 *   { action:'start', name, size, mime?, sha1? }
 *       → { ok, uploadUrl, stagingName, mime, chunkSize, maxBytes }
 *         Browser PUTtet die Datei in Chunks (Vielfache von 256 KiB) direkt an uploadUrl.
 *   { action:'finish', fileId | stagingName, size?, sha1? }
 *       → { ok, fileId, name, stagingName, size, md5, sha1, sha1Verified, mime }
 *   { action:'fetch_temp', fileId, async? }   (nur PDF)
 *       → { ok, tempFile, sha1, size, pageCount, fileId }   tempFile passt zu archive-import.php
 *         (temp_thumb / temp_pdf / analyze_toc / reanalyze / detect_sections)
 *       → bei > 30 MB oder async:true: { ok, job } → { action:'fetch_temp_status', job }
 *         → { status:'running'|'done'|'error', result?:{…wie oben}, error? }
 *   { action:'attach', fileId, workId, fileTypeId?, title? }
 *       → { ok, file:{Files-Row}, fileName, alreadyAttached? }
 *   { action:'discard', fileId | stagingName } → { ok, fileId }
 *
 * Fehler: HTTP 4xx/5xx mit { error, code? }.
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/drive-upload-lib.php';

ini_set('display_errors', '0');
error_reporting(E_ALL);

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
require_once __DIR__ . '/ws-notify.php';
if (!applyCors('POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED'])); }
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') { http_response_code(405); die(json_encode(['error' => 'POST only'])); }

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

require_once __DIR__ . '/table-acl.php';
if (!aclCanEditArchive()) {
    http_response_code(403);
    die(json_encode(['error' => 'Archive is read-only for you', 'code' => 'ARCHIVE_READ_ONLY']));
}
session_write_close();   // Drive-Aufrufe dauern → Session-Lock freigeben ($_SESSION bleibt lesbar)

/** Antwort ausgeben; 'status' im Fehler-Array wird zum HTTP-Code. */
function duRespond(array $res): void {
    if (isset($res['error'])) {
        http_response_code((int)($res['status'] ?? 400));
        unset($res['status']);
    }
    echo json_encode($res, JSON_UNESCAPED_UNICODE);
    exit;
}

try {
    $in = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($in)) duRespond(duErr('JSON body required'));
    $action = (string)($in['action'] ?? '');
    $drive = new DriveClient();
    if ($action !== 'fetch_temp_status' && !$drive->isConnected()) duRespond(duErr('Google Drive is not connected', 503, 'DRIVE_DISCONNECTED'));

    switch ($action) {
        case 'start':
            duRespond(duStartSession($drive, $in, duResolveOrigin()));

        case 'finish':
            duRespond(duFinish($drive, $in));

        case 'fetch_temp':
            $info = duLoadStaged($drive, $in);
            if (isset($info['error'])) duRespond($info);
            $async = array_key_exists('async', $in) ? !empty($in['async']) : ((int)($info['size'] ?? 0) > DU_SYNC_FETCH_BYTES);
            if ($async) duStartJob(fn() => duFetchTemp($drive, $info));
            duRespond(duFetchTemp($drive, $info));

        case 'fetch_temp_status':
            duRespond(duJobStatus((string)($in['job'] ?? ''), duUserId()));

        case 'attach':
            $pdo = getDB();
            $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            duRespond(duAttach($pdo, $drive, $in));

        case 'discard':
            duRespond(duDiscard($drive, $in));
    }
    duRespond(duErr('unknown action'));
} catch (\Throwable $e) {
    error_log('[drive-upload] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
