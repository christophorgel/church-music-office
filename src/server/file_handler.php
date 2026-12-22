<?php
// src/server/file_handler.php - WITH FileTypes SUPPORT & NINOX API

// Error reporting - nur in Development
if ($_SERVER['SERVER_NAME'] === 'localhost' || $_SERVER['SERVER_NAME'] === '127.0.0.1') {
    ini_set('display_errors', '1');
    ini_set('display_startup_errors', '1');
    error_reporting(E_ALL);
} else {
    ini_set('display_errors', '0');
    ini_set('log_errors', '1');
    error_reporting(E_ALL);
}

header('Content-Type: application/json; charset=utf-8');

// =====================
// AUTHENTIFIZIERUNG - KRITISCH!
// =====================
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    echo json_encode(['status' => 'error', 'message' => 'Not authenticated. Please sign in.'], JSON_UNESCAPED_UNICODE);
    exit;
}

// CSRF — wie db-proxy.php: alle schreibenden Requests brauchen X-CSRF-Token
// (Browser-Clients setzen den Header über den globalen fetch-interceptor).
require_once __DIR__ . '/../../api/csrf-helper.php';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    CsrfHelper::validateRequest(true);
}

// CORS & Error Handler
require_once __DIR__ . '/../../api/cors-helper.php';
$allowed_origins = churchAllowedOrigins();
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed_origins, true)) {
    header("Access-Control-Allow-Origin: $origin");
    header("Vary: Origin");
}
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type");
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    echo json_encode(['status' => 'ok', 'preflight' => true], JSON_UNESCAPED_UNICODE);
    exit;
}

set_error_handler(function ($severity, $message, $file, $line) {
    if (!(error_reporting() & $severity)) return false;
    throw new ErrorException($message, 0, $severity, $file, $line);
});

set_exception_handler(function (Throwable $e) {
    http_response_code(500);
    echo json_encode([ 
        'status' => 'error', 
        'message' => $e->getMessage(), 
        'file' => $e->getFile(), 
        'line' => $e->getLine(), 
        'type' => get_class($e) 
    ], JSON_UNESCAPED_UNICODE);
    exit;
});

register_shutdown_function(function () {
    $err = error_get_last();
    if ($err && in_array($err['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        http_response_code(500);
        echo json_encode([
            'status' => 'error', 
            'message' => $err['message'], 
            'file' => $err['file'], 
            'line' => $err['line'], 
            'type' => 'FatalError'
        ], JSON_UNESCAPED_UNICODE);
    }
});

// =====================
// Configuration
// =====================
$BASE_DIR  = realpath(__DIR__ . '/../../../uploads');
if ($BASE_DIR === false) {
    $BASE_DIR = __DIR__ . '/../../../uploads';
    if (!is_dir($BASE_DIR)) {
        if (!mkdir($BASE_DIR, 0775, true)) {
             json_err('Server configuration error: could not create the upload directory.', 500);
        }
    }
}

// Church-local uploads dir (for files served directly via web URL /uploads/...)
$CHURCH_UPLOADS_DIR = realpath(__DIR__ . '/../../uploads');
if ($CHURCH_UPLOADS_DIR === false) {
    $CHURCH_UPLOADS_DIR = __DIR__ . '/../../uploads';
    if (!is_dir($CHURCH_UPLOADS_DIR)) {
        if (!mkdir($CHURCH_UPLOADS_DIR, 0775, true)) {
            json_err('Server configuration error: could not create the church upload directory.', 500);
        }
    }
}

$ALLOW_EXT = ['jpg','jpeg','png','gif','webp','pdf','doc','docx','xls','xlsx','dorico','mp3','m4a','wav','ogg','aac','mid','midi','musicxml','xml','mxl'];
$MAX_BYTES = 50 * 1024 * 1024;

require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/sql-client.php';
require_once __DIR__ . '/../../api/ws-notify.php';

// =====================
// Helper Functions
// =====================
function json_ok(array $data = []): never { 
    echo json_encode(['status' => 'success'] + $data, JSON_UNESCAPED_UNICODE); 
    exit; 
}

function json_err(string $msg, int $code = 400): never { 
    http_response_code($code); 
    echo json_encode(['status' => 'error', 'message' => $msg], JSON_UNESCAPED_UNICODE); 
    exit; 
}

function ensure_dir(string $dir): void { 
    if (!is_dir($dir) && !mkdir($dir, 0775, true)) { 
        throw new Exception('Could not create subdirectory: ' . $dir); 
    } 
}

function sanitize_filename(string $raw): string { 
    $raw = preg_replace('~[\\\\/]+~', '-', $raw); 
    $raw = preg_replace('~[\x00-\x1F\x7F]~', '', $raw); 
    $raw = str_replace([':', '*', '?', '"', '<', '>', '|'], '-', $raw); 
    $raw = trim($raw); 
    if ($raw === '' || $raw === '.' || $raw === '..') { 
        throw new Exception('Invalid file name.'); 
    } 
    return $raw; 
}

function safe_join(string $base, string $child): string { 
    $path = $base . DIRECTORY_SEPARATOR . $child; 
    $realBase = realpath($base); 
    if ($realBase === false) { 
        throw new Exception('Base directory does not exist: ' . $base); 
    } 
    $realPath = realpath(dirname($path)); 
    if (strpos($realPath, $realBase) !== 0) { 
        throw new Exception('Path is outside the base directory.'); 
    } 
    return $path; 
}

function ext_of(string $name): string { 
    return strtolower(pathinfo($name, PATHINFO_EXTENSION)); 
}

function unique_name(string $dir, string $name): string { 
    $name = sanitize_filename($name); 
    $ext  = ext_of($name); 
    $base = $ext ? substr($name, 0, -(strlen($ext)+1)) : $name; 
    $candidate = $name; 
    $i = 1; 
    while (file_exists($dir . DIRECTORY_SEPARATOR . $candidate)) { 
        $candidate = $ext ? "{$base} ({$i}).{$ext}" : "{$base} ({$i})"; 
        $i++; 
    } 
    return $candidate; 
}

function create_files_record(int $worksId, ?int $fileTypesId, string $fileName): ?array {
    try {
        $fields = [
            'WorksID'  => $worksId,
            'FileName' => $fileName,
            'FilePath' => $fileName,
        ];
        if ($fileTypesId !== null) {
            $fields['FileTypes'] = $fileTypesId;
        }
        $client = new SqlClient(getDB());
        $user = $_SESSION['user']['email'] ?? 'unknown';
        $newId = $client->createRecord('Files', $fields, $user);
        wsNotify('create', 'Files', $newId);
        return ['id' => $newId];
    } catch (Throwable $e) {
        error_log('Files INSERT failed: ' . $e->getMessage());
        return null;
    }
}

function delete_files_record(int $filesId): bool {
    try {
        $client = new SqlClient(getDB());
        $client->deleteRecord('Files', $filesId);
        wsNotify('delete', 'Files', $filesId);
        return true;
    } catch (Throwable $e) {
        error_log("Files DELETE failed for $filesId: " . $e->getMessage());
        return false;
    }
}

// =====================
// Routing
// =====================
$action = $_GET['action'] ?? '';

// =====================
// SCHREIBRECHTE
// Noten-Dateien gehören zum Archiv: die `Archive`-Permission ist reiner Lesezugriff,
// ändern darf nur Admin bzw. Archiv-Pfleger (Complete/MusicEditor).
// =====================
require_once __DIR__ . '/../../api/table-acl.php';

const FH_ARCHIVE_WRITE_ACTIONS = [
    'upload_file', 'delete_file', 'rename_file', 'move_temp_file', 'cleanup_temp_files',
];

if (in_array($action, FH_ARCHIVE_WRITE_ACTIONS, true) && !aclCanEditArchive()) {
    http_response_code(403);
    echo json_encode(['status' => 'error', 'message' => 'Archive is read-only for you.', 'code' => 'ARCHIVE_READ_ONLY'], JSON_UNESCAPED_UNICODE);
    exit;
}
// Admin-Ausnahmen (Benutzer.Restrictions): Dateien gesperrter Kategorien (z. B. Orgel) nicht löschen
if ($action === 'delete_file') {
    require_once __DIR__ . '/../../api/user-restrictions.php';
    $fhBody = json_decode(file_get_contents('php://input'), true) ?: [];
    if (!restrictionAllowsWorkDelete((int)($_SESSION['user']['id'] ?? 0), (int)($fhBody['WorksID'] ?? 0))) {
        http_response_code(403);
        echo json_encode(['status' => 'error', 'message' => 'You may not delete files of this archive category (e.g. organ pieces).', 'code' => 'RESTRICTED_CATEGORY'], JSON_UNESCAPED_UNICODE);
        exit;
    }
}

switch ($action) {
    case 'upload_file':
        // Abgeschaltet seit 13.09.2026 (Phase 3a): Archiv-Uploads laufen direkt vom Browser zu
        // Google Drive (src/components/DriveDirectUpload.js → api/drive-upload.php start/finish/attach),
        // ohne 8-MB-Limit des Servers. Kein Aufrufer mehr (FileUploader.js, Archive.js umgestellt).
        json_err('This upload path was retired — please reload the page (uploads now go directly to Google Drive).', 410);
        break;

    case 'delete_file':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            json_err('Only POST is allowed.', 405);
        }
        
        // Parse JSON body
        $input = json_decode(file_get_contents('php://input'), true);
        if (!$input) {
            json_err('Invalid JSON data.', 400);
        }
        
        $worksId = $input['WorksID'] ?? '';
        $fileName = $input['FileName'] ?? '';
        $filesId = $input['FilesID'] ?? null;
        
        if (empty($worksId) || empty($fileName)) {
            json_err('WorksID and FileName are required.', 400);
        }
        
        // Validate WorksID
        if (!ctype_digit((string)$worksId)) {
            json_err('Invalid WorksID.', 400);
        }
        
        // Sanitize filename
        $fileName = basename($fileName);
        if ($fileName === '' || $fileName === '.' || $fileName === '..') {
            json_err('Invalid file name.', 400);
        }

        // Google-Drive-Datei? → auf Drive in den Papierkorb + DB-Record löschen (es gibt keinen
        // lokalen Pfad; der is_file-Check unten würde sonst fälschlich 404 melden).
        try {
            $pdoDel = getDB();
            if ($filesId && ctype_digit((string)$filesId)) {
                $stDel = $pdoDel->prepare("SELECT id, storage, drive_file_id FROM Files WHERE id=? LIMIT 1");
                $stDel->execute([(int)$filesId]);
            } else {
                $stDel = $pdoDel->prepare("SELECT id, storage, drive_file_id FROM Files WHERE WorksID=? AND (FileName=? OR FilePath=?) LIMIT 1");
                $stDel->execute([(int)$worksId, $fileName, $fileName]);
            }
            $rowDel = $stDel->fetch(PDO::FETCH_ASSOC);
            if ($rowDel && ($rowDel['storage'] ?? '') === 'drive') {
                // Dieselbe Datei kann mehreren Stimmen gehören (Trumpet I + II, 17.11.2026): nur trashen, wenn sonst niemand sie nutzt
                $sharedDel = 0;
                if (!empty($rowDel['drive_file_id'])) {
                    $stShared = $pdoDel->prepare("SELECT COUNT(*) FROM Files WHERE drive_file_id = ? AND id <> ?");
                    $stShared->execute([(string)$rowDel['drive_file_id'], (int)$rowDel['id']]);
                    $sharedDel = (int)$stShared->fetchColumn();
                }
                if (!empty($rowDel['drive_file_id']) && !$sharedDel) {
                    require_once __DIR__ . '/../../api/DriveClient.php';
                    try { (new DriveClient())->trashFile((string)$rowDel['drive_file_id']); }
                    catch (\Throwable $e) { error_log('[file_handler] Drive trash failed: ' . $e->getMessage()); }
                }
                $delId = ($filesId && ctype_digit((string)$filesId)) ? (int)$filesId : (int)($rowDel['id'] ?? 0);
                $ninoxDeleted = $delId ? delete_files_record($delId) : false;
                json_ok([
                    'message' => 'File deleted successfully (Drive).',
                    'WorksID' => $worksId, 'FileName' => $fileName, 'FilesID' => $delId, 'ninoxDeleted' => $ninoxDeleted,
                ]);
            }
        } catch (\Throwable $e) {
            error_log('[file_handler] delete Drive lookup failed: ' . $e->getMessage());
        }

        // Build full path (lokale Datei)
        $targetDir = safe_join($BASE_DIR, $worksId);
        $filePath = $targetDir . DIRECTORY_SEPARATOR . $fileName;
        
        // Security check: Ensure file is within allowed directory
        $realBase = realpath($BASE_DIR);
        $realFile = realpath($filePath);
        
        if ($realFile === false || strpos($realFile, $realBase) !== 0) {
            json_err('File not found or outside the allowed area.', 404);
        }
        
        // Check if file exists and is actually a file (not a directory)
        if (!is_file($realFile)) {
            json_err('File not found.', 404);
        }
        
        // Attempt to delete the file
        if (!unlink($realFile)) {
            json_err('Could not delete the file. Please check the permissions.', 500);
        }
        
        $ninoxDeleted = false;
        if ($filesId && ctype_digit((string)$filesId)) {
            $ninoxDeleted = delete_files_record((int)$filesId);
        }

        error_log("File deleted: WorksID=$worksId, FileName=$fileName, FilesID=$filesId, FilesDeleted=" . ($ninoxDeleted ? 'yes' : 'no'));
        
        json_ok([
            'message' => 'File deleted successfully.',
            'WorksID' => $worksId,
            'FileName' => $fileName,
            'FilesID' => $filesId,
            'ninoxDeleted' => $ninoxDeleted
        ]);
        break;

    case 'move_temp_file':
        // Move a file from bulk-import-temp to the correct WorksID folder
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            json_err('Only POST is allowed.', 405);
        }

        $input = json_decode(file_get_contents('php://input'), true);
        if (!$input) {
            json_err('Invalid JSON data.', 400);
        }

        $worksId = $input['WorksID'] ?? '';
        $tempFile = basename($input['tempFile'] ?? '');
        $newFilename = $input['newFilename'] ?? '';
        $fileTypesId = null;
        if (!empty($input['FileTypes']) && ctype_digit((string)$input['FileTypes'])) {
            $fileTypesId = (int)$input['FileTypes'];
        }

        if (empty($worksId) || !ctype_digit((string)$worksId)) {
            json_err('A valid WorksID is required.');
        }
        if (empty($tempFile)) {
            json_err('tempFile is required.');
        }

        $tempDir = $BASE_DIR . '/bulk-import-temp';
        $tempPath = $tempDir . '/' . $tempFile;

        if (!file_exists($tempPath)) {
            json_err('Temp file not found: ' . $tempFile, 404);
        }

        // Security: ensure temp file is within temp dir
        $realTemp = realpath($tempPath);
        $realTempDir = realpath($tempDir);
        if ($realTemp === false || strpos($realTemp, $realTempDir) !== 0) {
            json_err('Invalid temp path.', 400);
        }

        $targetDir = safe_join($BASE_DIR, $worksId);
        ensure_dir($targetDir);

        $targetName = ($newFilename !== '') ? sanitize_filename($newFilename) : $tempFile;
        $ext = ext_of($tempPath);
        if ($ext && !ext_of($targetName)) {
            $targetName .= '.' . $ext;
        }

        $finalName = unique_name($targetDir, $targetName);
        $dest = $targetDir . DIRECTORY_SEPARATOR . $finalName;

        if (!rename($realTemp, $dest)) {
            json_err('Could not move the file.', 500);
        }

        $filesResult = create_files_record((int)$worksId, $fileTypesId, $finalName);

        json_ok([
            'files' => [[
                'filename'     => $finalName,
                'WorksID'      => (int)$worksId,
                'FileTypes'    => $fileTypesId,
                'FilesID'      => $filesResult['id'] ?? null,
                'ninoxCreated' => $filesResult !== null
            ]]
        ]);
        break;

    case 'cleanup_temp_files':
        // Delete temp files from bulk-import that were not imported
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            json_err('Only POST is allowed.', 405);
        }

        $input = json_decode(file_get_contents('php://input'), true);
        $tempFiles = $input['tempFiles'] ?? [];

        if (!is_array($tempFiles) || empty($tempFiles)) {
            json_ok(['deleted' => 0]);
            break;
        }

        $tempDir = $BASE_DIR . '/bulk-import-temp';
        $deleted = 0;

        foreach ($tempFiles as $tf) {
            $tf = basename($tf); // Security: strip path components
            if (empty($tf)) continue;

            $path = $tempDir . '/' . $tf;
            $realPath = realpath($path);
            $realTempDir = realpath($tempDir);

            if ($realPath && $realTempDir && strpos($realPath, $realTempDir) === 0 && file_exists($realPath)) {
                @unlink($realPath);
                $deleted++;
            }
        }

        json_ok(['deleted' => $deleted]);
        break;

    case 'rename_file':
        // Renames a file on disk and updates the matching Files-record (FileName, FilePath, FileTypes).
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            json_err('Only POST is allowed.', 405);
        }

        $input = json_decode(file_get_contents('php://input'), true);
        if (!$input) {
            json_err('Invalid JSON data.', 400);
        }

        $worksId     = $input['WorksID']     ?? '';
        $oldFileName = $input['oldFileName'] ?? '';
        $newFileName = $input['newFileName'] ?? '';
        $filesId     = $input['FilesID']     ?? null;
        $fileTypesId = $input['FileTypesID'] ?? null;

        if (empty($worksId) || !ctype_digit((string)$worksId)) {
            json_err('A valid WorksID is required.', 400);
        }
        if (empty($oldFileName) || empty($newFileName)) {
            json_err('oldFileName and newFileName are required.', 400);
        }

        $oldFileName = basename($oldFileName);
        $newFileName = sanitize_filename(basename($newFileName));
        if ($oldFileName === '' || $newFileName === '') {
            json_err('Invalid file name.', 400);
        }

        $ext = ext_of($newFileName);
        if ($ext && !in_array($ext, $ALLOW_EXT, true)) {
            json_err('File extension not allowed: ' . $ext, 400);
        }

        // Google-Drive-Datei? → auf Drive umbenennen + DB aktualisieren (kein lokaler Pfad;
        // sonst bliebe der Drive-Name alt und DB/Drive/URL würden auseinanderlaufen → 404).
        try {
            $pdoRen = getDB();
            if ($filesId !== null && $filesId !== '' && ctype_digit((string)$filesId)) {
                $stRen = $pdoRen->prepare("SELECT id, storage, drive_file_id FROM Files WHERE id=? LIMIT 1");
                $stRen->execute([(int)$filesId]);
            } else {
                $stRen = $pdoRen->prepare("SELECT id, storage, drive_file_id FROM Files WHERE WorksID=? AND (FileName=? OR FilePath=?) LIMIT 1");
                $stRen->execute([(int)$worksId, $oldFileName, $oldFileName]);
            }
            $rowRen = $stRen->fetch(PDO::FETCH_ASSOC);
            if ($rowRen && ($rowRen['storage'] ?? '') === 'drive') {
                if (!empty($rowRen['drive_file_id']) && $newFileName !== $oldFileName) {
                    require_once __DIR__ . '/../../api/DriveClient.php';
                    try { (new DriveClient())->updateFile((string)$rowRen['drive_file_id'], $newFileName); }
                    catch (\Throwable $e) { error_log('[file_handler] Drive rename failed: ' . $e->getMessage()); }
                }
                $setRen = ['FileName = ?', 'FilePath = ?', 'modified_at = NOW()'];
                $paramsRen = [$newFileName, $newFileName];
                if ($fileTypesId !== null && $fileTypesId !== '' && ctype_digit((string)$fileTypesId)) { $setRen[] = 'FileTypes = ?'; $paramsRen[] = (int)$fileTypesId; }
                $paramsRen[] = (int)$rowRen['id'];
                $pdoRen->prepare('UPDATE Files SET ' . implode(', ', $setRen) . ' WHERE id = ?')->execute($paramsRen);
                json_ok([
                    'message' => 'File renamed successfully (Drive).',
                    'WorksID' => (int)$worksId, 'oldFileName' => $oldFileName, 'FileName' => $newFileName,
                    'FilesID' => (int)$rowRen['id'], 'FileTypesID' => $fileTypesId !== null ? (int)$fileTypesId : null, 'dbUpdated' => true,
                ]);
            }
        } catch (\Throwable $e) {
            error_log('[file_handler] rename Drive lookup failed: ' . $e->getMessage());
        }

        $targetDir = safe_join($BASE_DIR, $worksId);
        $oldPath   = $targetDir . DIRECTORY_SEPARATOR . $oldFileName;
        $realBase  = realpath($BASE_DIR);
        $realOld   = realpath($oldPath);
        if ($realOld === false || strpos($realOld, $realBase) !== 0) {
            json_err('Source file not found or outside the allowed area.', 404);
        }
        if (!is_file($realOld)) {
            json_err('Source file not found.', 404);
        }

        // Falls die Quelle == Ziel, nur DB-Update durchführen
        $finalName = $oldFileName;
        if ($newFileName !== $oldFileName) {
            $finalName = unique_name($targetDir, $newFileName);
            $newPath   = $targetDir . DIRECTORY_SEPARATOR . $finalName;
            if (!@rename($realOld, $newPath)) {
                json_err('Could not rename the file. Check the permissions.', 500);
            }
        }

        // DB-Update via PDO (church_app) — schlägt der Update fehl, Disk-Rename zurückrollen
        $dbUpdated = false;
        try {
            require_once __DIR__ . '/../../api/db.php';
            $pdo = getDB();

            $set    = ['FileName = ?', 'FilePath = ?', 'modified_at = NOW()'];
            $params = [$finalName, $finalName];
            if ($fileTypesId !== null && $fileTypesId !== '' && ctype_digit((string)$fileTypesId)) {
                $set[]    = 'FileTypes = ?';
                $params[] = (int)$fileTypesId;
            }

            if ($filesId !== null && $filesId !== '' && ctype_digit((string)$filesId)) {
                $params[] = (int)$filesId;
                $sql = 'UPDATE Files SET ' . implode(', ', $set) . ' WHERE id = ?';
            } else {
                // Fallback: über WorksID + alter FileName eindeutig identifizieren
                $params[] = (int)$worksId;
                $params[] = $oldFileName;
                $sql = 'UPDATE Files SET ' . implode(', ', $set) . ' WHERE WorksID = ? AND FileName = ?';
            }

            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $dbUpdated = $stmt->rowCount() > 0;
        } catch (Throwable $e) {
            error_log('rename_file DB error: ' . $e->getMessage());
            // Rollback: Disk-Rename rückgängig machen, damit Disk und DB synchron bleiben
            if ($finalName !== $oldFileName) {
                @rename($targetDir . DIRECTORY_SEPARATOR . $finalName, $realOld);
            }
            json_err('Database update failed: ' . $e->getMessage(), 500);
        }

        json_ok([
            'message'      => 'File renamed successfully.',
            'WorksID'      => (int)$worksId,
            'oldFileName'  => $oldFileName,
            'FileName'     => $finalName,
            'FilesID'      => $filesId,
            'FileTypesID'  => $fileTypesId !== null ? (int)$fileTypesId : null,
            'dbUpdated'    => $dbUpdated,
        ]);
        break;

    default:
        json_err('Invalid action: ' . $action, 400);
}