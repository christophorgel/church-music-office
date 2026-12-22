<?php
/**
 * api/reimbursement-receipts.php
 *
 * Upload + Delete + Download von Belegen (Receipts) zu Reimbursement-Draft-Items.
 *
 * Actions:
 *   POST ?action=upload      multipart/form-data: file, draftItemId
 *   POST ?action=delete      json: { receiptId }
 *   POST ?action=delete_all  json: { draftItemId } oder { draftId } — alle Belege einer Position bzw.
 *                            eines Entwurfs samt Dateien (vor dem Löschen der Position/des Entwurfs;
 *                            die FK-Kaskade räumt nur die DB-Zeilen, nicht die Dateien)
 *   GET  ?action=download&id=N    streamt die Datei (Content-Disposition: inline)
 *
 * Speicherort: church/uploads/reimbursement-receipts/<draftId>/<filename>
 * DB-Record: ReimbursementReceipts (FileName, FilePath, MimeType, FileSize)
 */

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    die(json_encode(['error' => 'Not authenticated']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sql-client.php';
require_once __DIR__ . '/csrf-helper.php';

// Belege gehören zu Check Requests (seit 30.09.2026 für alle Benutzer): ansehen darf der Besitzer
// und der Genehmiger (Music Director/Admin), hochladen/löschen nur der Besitzer eines offenen
// Entwurfs — gleiche Regeln wie table-acl.php (check-request-lib.php).
require_once __DIR__ . '/check-request-lib.php';
$crUser = $_SESSION['user'];

// CSRF fuer schreibende Requests (upload + delete)
$method = $_SERVER['REQUEST_METHOD'];
if (in_array($method, ['POST', 'PUT', 'DELETE'], true)) {
    CsrfHelper::validateRequest(true);
}

// ============================================================
// CONFIG
// ============================================================
$BASE_DIR  = realpath(__DIR__ . '/../uploads');
if ($BASE_DIR === false) {
    $BASE_DIR = __DIR__ . '/../uploads';
    if (!is_dir($BASE_DIR) && !mkdir($BASE_DIR, 0775, true)) {
        json_err('Upload directory could not be created', 500);
    }
}
$RECEIPTS_DIR = $BASE_DIR . '/reimbursement-receipts';
if (!is_dir($RECEIPTS_DIR) && !mkdir($RECEIPTS_DIR, 0775, true)) {
    json_err('Receipts directory could not be created', 500);
}

$ALLOW_EXT  = ['pdf','jpg','jpeg','png','webp','gif'];
$ALLOW_MIME = [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
];
// Effektives PHP-Upload-Limit des Servers ist 8 MB (.user.ini greift nicht) — größere Dateien
// kämen gar nicht erst an. Der Browser prüft vorab dieselbe Grenze (modules/Settings/CheckRequests/CheckRequests.js).
$MAX_BYTES = 8 * 1024 * 1024;

// ============================================================
// HELPERS
// ============================================================
function json_ok(array $data = []): never {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['status' => 'success'] + $data, JSON_UNESCAPED_UNICODE);
    exit;
}
function json_err(string $msg, int $code = 400): never {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['status' => 'error', 'message' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

function sanitize_filename(string $raw): string {
    $raw = preg_replace('~[\\\\/]+~', '-', $raw);
    $raw = preg_replace('~[\x00-\x1F\x7F]~', '', $raw);
    $raw = str_replace([':', '*', '?', '"', '<', '>', '|'], '-', $raw);
    $raw = trim($raw);
    if ($raw === '' || $raw === '.' || $raw === '..') {
        throw new Exception('Invalid filename');
    }
    return $raw;
}

function unique_name(string $dir, string $name): string {
    $name = sanitize_filename($name);
    $ext  = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    $base = $ext ? substr($name, 0, -(strlen($ext)+1)) : $name;
    $candidate = $name;
    $i = 1;
    while (file_exists($dir . DIRECTORY_SEPARATOR . $candidate)) {
        $candidate = $ext ? "{$base} ({$i}).{$ext}" : "{$base} ({$i})";
        $i++;
    }
    return $candidate;
}

/** Belege ändern nur im eigenen offenen Entwurf (eingereicht/genehmigt = schreibgeschützt). */
function draft_is_locked(int $draftId): bool {
    global $crUser;
    $d = crDraft(getDB(), $draftId);
    return !$d || !crCanEdit($d, $crUser);
}

function get_draft_id_for_item(int $draftItemId): ?int {
    $pdo = getDB();
    $stmt = $pdo->prepare('SELECT DraftID FROM ReimbursementDraftItems WHERE id = ?');
    $stmt->execute([$draftItemId]);
    $row = $stmt->fetch();
    return $row ? (int)$row['DraftID'] : null;
}

// ============================================================
// ROUTING
// ============================================================
$action = $_GET['action'] ?? '';

try {
    if ($action === 'upload') {
        if ($method !== 'POST') json_err('POST only', 405);

        $draftItemId = (int)($_POST['draftItemId'] ?? 0);
        if ($draftItemId <= 0) json_err('draftItemId required');

        $draftId = get_draft_id_for_item($draftItemId);
        if ($draftId === null) json_err('Draft item not found', 404);
        if (draft_is_locked($draftId)) json_err('Receipts can only be changed in your own open drafts.', 409);

        if (!isset($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'])) {
            json_err('No file received. Check PHP post_max_size / upload_max_filesize.');
        }
        $file = $_FILES['file'];
        if ($file['error'] !== UPLOAD_ERR_OK) json_err('Upload error code ' . $file['error']);
        if ($file['size'] > $MAX_BYTES) json_err('File too large (max ' . round($MAX_BYTES/1048576) . ' MB)');

        $origName = sanitize_filename($file['name']);
        $ext = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
        if (!$ext || !in_array($ext, $ALLOW_EXT, true)) {
            json_err('File type not allowed: .' . $ext);
        }

        // MIME-Check zusaetzlich
        $finfo = new finfo(FILEINFO_MIME_TYPE);
        $detectedMime = $finfo->file($file['tmp_name']) ?: ($file['type'] ?? '');
        if (!in_array($detectedMime, $ALLOW_MIME, true)) {
            json_err('MIME type not allowed: ' . $detectedMime);
        }

        $targetDir = $RECEIPTS_DIR . DIRECTORY_SEPARATOR . $draftId;
        if (!is_dir($targetDir) && !mkdir($targetDir, 0775, true)) {
            json_err('Could not create draft directory', 500);
        }

        $finalName = unique_name($targetDir, $origName);
        $dest = $targetDir . DIRECTORY_SEPARATOR . $finalName;

        if (!move_uploaded_file($file['tmp_name'], $dest)) {
            json_err('Could not move uploaded file', 500);
        }

        // FilePath relativ zu uploads/
        $relPath = "reimbursement-receipts/$draftId/$finalName";

        $client = new SqlClient(getDB());
        $user = $_SESSION['user']['email'] ?? 'unknown';
        $newId = $client->createRecord('ReimbursementReceipts', [
            'DraftItemID' => $draftItemId,
            'FileName'    => $finalName,
            'FilePath'    => $relPath,
            'MimeType'    => $detectedMime,
            'FileSize'    => (int)$file['size'],
        ], $user);

        json_ok([
            'receipt' => [
                'id'          => $newId,
                'DraftItemID' => $draftItemId,
                'FileName'    => $finalName,
                'FilePath'    => $relPath,
                'MimeType'    => $detectedMime,
                'FileSize'    => (int)$file['size'],
            ]
        ]);
    }

    elseif ($action === 'delete') {
        if ($method !== 'POST') json_err('POST only', 405);

        $body = json_decode(file_get_contents('php://input'), true) ?: [];
        $receiptId = (int)($body['receiptId'] ?? 0);
        if ($receiptId <= 0) json_err('receiptId required');

        $pdo = getDB();
        $stmt = $pdo->prepare('SELECT r.FilePath, i.DraftID FROM ReimbursementReceipts r LEFT JOIN ReimbursementDraftItems i ON i.id = r.DraftItemID WHERE r.id = ?');
        $stmt->execute([$receiptId]);
        $row = $stmt->fetch();
        if (!$row) json_err('Receipt not found', 404);
        if (!$row['DraftID'] || draft_is_locked((int)$row['DraftID'])) json_err('Receipts can only be changed in your own open drafts.', 409);

        $relPath = $row['FilePath'];
        $absPath = $BASE_DIR . DIRECTORY_SEPARATOR . $relPath;
        $realBase = realpath($BASE_DIR);
        $realFile = realpath($absPath);
        if ($realFile && $realBase && strpos($realFile, $realBase) === 0 && is_file($realFile)) {
            @unlink($realFile);
        }

        $client = new SqlClient(getDB());
        $client->deleteRecord('ReimbursementReceipts', $receiptId);

        json_ok(['id' => $receiptId]);
    }

    elseif ($action === 'delete_all') {
        if ($method !== 'POST') json_err('POST only', 405);

        $body = json_decode(file_get_contents('php://input'), true) ?: [];
        $draftItemId = (int)($body['draftItemId'] ?? 0);
        $draftId     = (int)($body['draftId'] ?? 0);
        if ($draftItemId <= 0 && $draftId <= 0) json_err('draftItemId or draftId required');

        $pdo = getDB();
        if ($draftItemId > 0) {
            $draftId = get_draft_id_for_item($draftItemId) ?? 0;
            if ($draftId <= 0) json_err('Draft item not found', 404);
            $stmt = $pdo->prepare('SELECT id, FilePath FROM ReimbursementReceipts WHERE DraftItemID = ?');
            $stmt->execute([$draftItemId]);
        } else {
            $stmt = $pdo->prepare('SELECT r.id, r.FilePath FROM ReimbursementReceipts r JOIN ReimbursementDraftItems i ON i.id = r.DraftItemID WHERE i.DraftID = ?');
            $stmt->execute([$draftId]);
        }
        if (draft_is_locked($draftId)) json_err('Receipts can only be changed in your own open drafts.', 409);
        $rows = $stmt->fetchAll();

        $realBase = realpath($BASE_DIR);
        $del = $pdo->prepare('DELETE FROM ReimbursementReceipts WHERE id = ?');
        foreach ($rows as $row) {
            $realFile = realpath($BASE_DIR . DIRECTORY_SEPARATOR . $row['FilePath']);
            if ($realFile && $realBase && strpos($realFile, $realBase) === 0 && is_file($realFile)) {
                @unlink($realFile);
            }
            $del->execute([(int)$row['id']]);
        }
        json_ok(['deleted' => count($rows)]);
    }

    elseif ($action === 'download') {
        $receiptId = (int)($_GET['id'] ?? 0);
        if ($receiptId <= 0) json_err('id required');

        $pdo = getDB();
        $stmt = $pdo->prepare('SELECT r.FilePath, r.FileName, r.MimeType, i.DraftID FROM ReimbursementReceipts r LEFT JOIN ReimbursementDraftItems i ON i.id = r.DraftItemID WHERE r.id = ?');
        $stmt->execute([$receiptId]);
        $row = $stmt->fetch();
        if (!$row) json_err('Receipt not found', 404);
        $d = $row['DraftID'] ? crDraft($pdo, (int)$row['DraftID']) : null;
        if (!$d || !crCanView($pdo, $d, $crUser)) json_err('Not allowed', 403);

        $relPath = $row['FilePath'];
        $absPath = $BASE_DIR . DIRECTORY_SEPARATOR . $relPath;
        $realBase = realpath($BASE_DIR);
        $realFile = realpath($absPath);
        if (!$realFile || !$realBase || strpos($realFile, $realBase) !== 0 || !is_file($realFile)) {
            json_err('File not found on disk', 404);
        }

        $mime = $row['MimeType'] ?: 'application/octet-stream';
        $disposition = (strpos($mime, 'image/') === 0 || $mime === 'application/pdf') ? 'inline' : 'attachment';

        header('Content-Type: ' . $mime);
        header('Content-Length: ' . filesize($realFile));
        header(sprintf('Content-Disposition: %s; filename="%s"', $disposition, str_replace(['"', "\r", "\n"], '', (string)$row['FileName'])));
        readfile($realFile);
        exit;
    }

    else {
        json_err('Unknown action: ' . $action, 400);
    }

} catch (Throwable $e) {
    error_log('[reimbursement-receipts] ' . $e->getMessage());
    json_err($e->getMessage(), 500);
}
