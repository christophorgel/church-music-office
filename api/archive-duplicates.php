<?php
/**
 * api/archive-duplicates.php — Duplikat-Verdacht fürs Archiv (read-only).
 * Logik: api/archive-duplicates-lib.php (archiveFindDuplicates).
 *
 *   GET  ?sha1=&title=&composerId=|composerName=&opus=&categoryId=&tuneId=&excludeWorkId=&limit=&includeFiles=0|1
 *   POST { dieselben Felder } (JSON, X-CSRF-Token)
 *   → { ok, candidates:[{workId,title,opus,composer,composerId,category,categoryId,parentWorkId,parentTitle,
 *                        reason,reasons,score,info,fileName?,fileId?,files?}], hasStrong }
 *
 * Recht: Archiv lesen (Archive, Admin, MusicEditor oder Complete).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
ini_set('display_errors', '0');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED'])); }
$perms = $_SESSION['user']['permissions'] ?? [];
if (empty($perms['Archive']) && empty($perms['Admin']) && empty($perms['MusicEditor']) && empty($perms['Complete'])) {
    http_response_code(403); die(json_encode(['error' => 'No archive access', 'code' => 'FORBIDDEN']));
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
    $input = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($input)) { http_response_code(400); die(json_encode(['error' => 'JSON body required'])); }
} elseif ($method === 'GET') {
    $input = $_GET;
} else {
    http_response_code(405); die(json_encode(['error' => 'Method not allowed']));
}
session_write_close();

require_once __DIR__ . '/archive-duplicates-lib.php';

try {
    $candidates = archiveFindDuplicates(getDB(), $input);
    echo json_encode(['ok' => true, 'candidates' => $candidates, 'hasStrong' => archiveHasStrongDuplicate($candidates)], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[archive-duplicates] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Duplicate check failed']);
}
