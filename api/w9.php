<?php
/**
 * api/w9.php — W-9-Formulare hochladen, öffnen, löschen (seit 18.11.2026). Nur der oberste Admin
 * (Admin ohne Ausnahmen, wie die Superuser-Menüs). CSRF-Token auch beim Lesen, jeder Zugriff landet
 * in W9AccessLog. Verschlüsselung und Ablage: api/w9-vault-lib.php.
 *
 * GET  ?action=status&userId=        → { doc|null, log[] }
 * GET  ?action=file&userId=          → entschlüsselte Datei (no-store, sandbox)
 * POST multipart action=upload, userId, file  → { ok, doc }   (PDF/JPG/PNG, max. 8 MB; ersetzt ein vorhandenes)
 * POST JSON {action: delete, userId}           → { ok }
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap([
    'topAdmin' => true, 'csrf' => 'always', 'methods' => ['GET', 'POST'], 'closeSession' => true,
    'deny' => 'Only the music director can open W-9 forms.',
]);
require_once __DIR__ . '/w9-vault-lib.php';

$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$method = $_SERVER['REQUEST_METHOD'];
$in = [];
if ($method === 'POST' && empty($_FILES)) $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
$action = (string)($method === 'GET' ? ($_GET['action'] ?? '') : ($_POST['action'] ?? ($in['action'] ?? '')));
$userId = (int)($method === 'GET' ? ($_GET['userId'] ?? 0) : ($_POST['userId'] ?? ($in['userId'] ?? 0)));

function w9Out($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function w9Fail(string $msg, int $code = 400): never { w9Out(['error' => $msg], $code); }

$st = $pdo->prepare("SELECT id FROM Benutzer WHERE id = ?");
$st->execute([$userId]);
if (!$st->fetchColumn()) w9Fail('Person not found', 404);

$docSt = $pdo->prepare("SELECT * FROM W9Documents WHERE BenutzerID = ?");
$docSt->execute([$userId]);
$doc = $docSt->fetch(PDO::FETCH_ASSOC) ?: null;
$public = fn(?array $d) => $d ? ['id' => (int)$d['id'], 'FileName' => $d['FileName'], 'MimeType' => $d['MimeType'],
    'FileSize' => (int)$d['FileSize'], 'UploadedAt' => $d['UploadedAt'], 'UploadedBy' => $d['UploadedBy']] : null;

try {
    if ($method === 'GET' && $action === 'status') {
        $log = $pdo->prepare("SELECT At, Action, ActorLogin, Detail FROM W9AccessLog WHERE BenutzerID = ? ORDER BY id DESC LIMIT 10");
        $log->execute([$userId]);
        w9Out(['doc' => $public($doc), 'log' => $log->fetchAll(PDO::FETCH_ASSOC)]);
    }

    if ($method === 'GET' && $action === 'file') {
        if (!$doc) w9Fail('No W-9 stored', 404);
        $plain = w9Read($doc);
        w9Log($pdo, $user, $userId, (int)$doc['id'], 'view');
        header_remove('Content-Type');
        header('Content-Type: ' . $doc['MimeType']);
        header('Content-Length: ' . strlen($plain));
        header('Content-Disposition: attachment; filename="W-9-' . $userId . '.' . (W9_TYPES[$doc['MimeType']] ?? 'bin') . '"');
        header('Cache-Control: no-store, no-cache, must-revalidate, private, max-age=0');
        header('Pragma: no-cache');
        header('Expires: 0');
        header('X-Content-Type-Options: nosniff');
        header("Content-Security-Policy: sandbox; default-src 'none'");
        header('Referrer-Policy: no-referrer');
        echo $plain;
        exit;
    }

    if ($method !== 'POST') w9Fail('Unknown action');

    if ($action === 'upload') {
        $f = $_FILES['file'] ?? null;
        if (!$f || !is_uploaded_file($f['tmp_name'])) w9Fail('No file received (max. 8 MB).');
        if ($f['error'] !== UPLOAD_ERR_OK) w9Fail('Upload error ' . $f['error']);
        if ($f['size'] <= 0 || $f['size'] > W9_MAX_BYTES) w9Fail('File too large (max. 8 MB).');
        $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: '';
        if (!isset(W9_TYPES[$mime])) w9Fail('A W-9 can be a PDF, JPG or PNG.');
        $plain = file_get_contents($f['tmp_name']);
        @unlink($f['tmp_name']);   // Klartext nicht länger als nötig im Upload-Temp
        if ($plain === false || $plain === '') w9Fail('Empty file');
        $name = trim(preg_replace('~[\x00-\x1F\x7F/\\\\:*?"<>|]+~', '-', (string)$f['name'])) ?: 'W-9';

        $stored = w9Store($plain, $userId);
        $sha = hash('sha256', $plain);
        $plain = str_repeat("\0", strlen($plain)); unset($plain);
        $login = mb_substr((string)($user['email'] ?? 'user'), 0, 64);
        $pdo->beginTransaction();
        try {
            if ($doc) $pdo->prepare("DELETE FROM W9Documents WHERE id = ?")->execute([(int)$doc['id']]);
            $pdo->prepare("INSERT INTO W9Documents (BenutzerID, StoredName, FileName, MimeType, FileSize, Sha256, UploadedAt, UploadedBy)
                           VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)")
                ->execute([$userId, $stored, mb_substr($name, 0, 255), $mime, (int)$f['size'], $sha, $login]);
            $newId = (int)$pdo->lastInsertId();
            $pdo->prepare("UPDATE Benutzer SET W9OnFile = 1 WHERE id = ?")->execute([$userId]);
            w9Log($pdo, $user, $userId, $newId, $doc ? 'replace' : 'upload', $name);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            w9Unlink($stored);
            throw $e;
        }
        if ($doc) w9Unlink((string)$doc['StoredName']);
        $docSt->execute([$userId]);
        w9Out(['ok' => true, 'doc' => $public($docSt->fetch(PDO::FETCH_ASSOC) ?: null)]);
    }

    if ($action === 'delete') {
        if (!$doc) w9Out(['ok' => true]);
        $pdo->beginTransaction();
        $pdo->prepare("DELETE FROM W9Documents WHERE id = ?")->execute([(int)$doc['id']]);
        $pdo->prepare("UPDATE Benutzer SET W9OnFile = 0 WHERE id = ?")->execute([$userId]);
        w9Log($pdo, $user, $userId, (int)$doc['id'], 'delete', $doc['FileName']);
        $pdo->commit();
        w9Unlink((string)$doc['StoredName']);
        w9Out(['ok' => true]);
    }

    w9Fail('Unknown action');
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('[w9] ' . $e->getMessage() . ' @' . $e->getLine());
    w9Fail(str_starts_with($e->getMessage(), 'W-9') ? $e->getMessage() : 'Server error', 500);
}
