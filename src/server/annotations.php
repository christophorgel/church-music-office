<?php
/**
 * /src/server/annotations.php
 * 
 * Speichert und lädt Annotation-JSON-Dateien für den PdfAnnotator.
 * Die JSON-Datei wird im gleichen Ordner wie die PDF abgelegt:
 *   uploads/{worksId}/{originalName}_annotations.json
 *
 * GET  – Annotationen laden
 *   ?worksId=123&filename=Melodie.pdf&token=...
 *   → Liest {worksId}/Melodie_annotations.json
 *   → 404 wenn noch keine Annotationen existieren
 *
 * POST – Annotationen speichern
 *   JSON-Body: { version, worksId, sourceFile, lastModified, annotations, token }
 *   → Schreibt {worksId}/{sourceFile}_annotations.json
 *
 * Auth: Session-Cookie ODER Token (SHA-256 von Secret + Datum)
 */

// ===== CONFIG =====
// 3 Ebenen hoch: src/server/ → src/ → church/ → uploads/
// Identisch mit download.php: __DIR__ . '/../../../uploads'
$UPLOADS_DIR = realpath(__DIR__ . '/../../../uploads');
if ($UPLOADS_DIR === false) {
    $UPLOADS_DIR = __DIR__ . '/../../../uploads';
}

// Token-Secret erst bei Token-Auth laden (churchAuthSecret, lädt die .env lazy) — Session-Auth
// funktioniert so auch, wenn die .env der Instanz fehlt.
require_once __DIR__ . '/../../api/auth-secret.php';
require_once __DIR__ . '/../../api/env-loader.php';   // church_today() fürs Tages-Token

header('Content-Type: application/json; charset=utf-8');

// ===== CORS =====
require_once __DIR__ . '/../../api/cors-helper.php';
$allowed_origins = churchAllowedOrigins();
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed_origins, true)) {
    header("Access-Control-Allow-Origin: $origin");
    header("Vary: Origin");
}
header("Access-Control-Allow-Methods: GET, POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    echo json_encode(['status' => 'ok']);
    exit;
}

// ===== HELPER =====
function json_response(array $data, int $code = 200): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
    exit;
}

function json_error(string $msg, int $code = 400): never {
    json_response(['success' => false, 'error' => $msg], $code);
}

// ===== AUTH (Session oder Token – wie download.php) =====
$authenticated = false;

// Methode 1: Session
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!empty($_SESSION['user']) || !empty($_SESSION['authenticated'])) {
    $authenticated = true;
}

// Methode 2: Token (SHA-256 von Secret + heutiges Datum)
$token = '';
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $token = $_GET['token'] ?? '';
} else {
    $token = $_GET['token'] ?? '';
    if (empty($token)) {
        $token = '__CHECK_BODY__';
    }
}

if (!$authenticated && $token && $token !== '__CHECK_BODY__') {
    // personengebundenes Datei-Token (api/auth-secret.php)
    if (churchFileTokenUser((string)$token) > 0) {
        $authenticated = true;
    }
}

// ===== ROUTING =====
$method = $_SERVER['REQUEST_METHOD'];

// ─────────────────────────────────────────────
// GET – Annotationen laden
// ─────────────────────────────────────────────
if ($method === 'GET') {
    if (!$authenticated) {
        json_error('Not authenticated', 401);
    }

    $worksId  = trim($_GET['worksId'] ?? '');
    $filename = trim($_GET['filename'] ?? '');

    if (empty($worksId) || empty($filename)) {
        json_error('Missing worksId or filename');
    }

    $worksId  = preg_replace('/[^a-zA-Z0-9_\-]/', '', $worksId);
    $filename = basename($filename);

    if (empty($worksId) || empty($filename)) {
        json_error('Invalid worksId or filename');
    }

    // "Melodie.pdf" → "Melodie_annotations.json"
    $baseName       = preg_replace('/\.pdf$/i', '', $filename);
    $annotationFile = $baseName . '_annotations.json';
    $filePath       = $UPLOADS_DIR . DIRECTORY_SEPARATOR . $worksId . DIRECTORY_SEPARATOR . $annotationFile;

    // Sicherheitscheck
    $realUploads = realpath($UPLOADS_DIR);
    $realDir     = realpath(dirname($filePath));
    if ($realDir === false || strpos($realDir, $realUploads) !== 0) {
        json_error('Path traversal denied', 403);
    }

    // Datei existiert nicht → 404 (PdfAnnotator erwartet das)
    if (!file_exists($filePath)) {
        json_error('No annotations found', 404);
    }

    $content = file_get_contents($filePath);
    if ($content === false) {
        json_error('Could not read annotations file', 500);
    }

    $data = json_decode($content, true);
    if ($data === null && json_last_error() !== JSON_ERROR_NONE) {
        json_error('Corrupt annotations file: ' . json_last_error_msg(), 500);
    }

    json_response($data);
}

// ─────────────────────────────────────────────
// POST – Annotationen speichern
// ─────────────────────────────────────────────
if ($method === 'POST') {
    $rawBody = file_get_contents('php://input');
    $payload = json_decode($rawBody, true);

    if (!$payload || !is_array($payload)) {
        json_error('Invalid JSON body');
    }

    // Token aus Body prüfen (falls noch nicht authentifiziert)
    if (!$authenticated && !empty($payload['token'])) {
        $today = church_today();
        $expectedToken = hash('sha256', churchAuthSecret() . $today);
        if (hash_equals($expectedToken, $payload['token'])) {
            $authenticated = true;
        }
    }

    if (!$authenticated) {
        json_error('Not authenticated', 401);
    }

    $worksId    = trim($payload['worksId'] ?? '');
    $sourceFile = trim($payload['sourceFile'] ?? '');

    if (empty($worksId) || empty($sourceFile)) {
        json_error('Missing worksId or sourceFile');
    }

    $worksId    = preg_replace('/[^a-zA-Z0-9_\-]/', '', $worksId);
    $sourceFile = basename($sourceFile);

    if (empty($worksId) || empty($sourceFile)) {
        json_error('Invalid worksId or sourceFile');
    }

    if (!isset($payload['annotations']) || !is_array($payload['annotations'])) {
        json_error('Missing or invalid annotations data');
    }

    $targetDir = $UPLOADS_DIR . DIRECTORY_SEPARATOR . $worksId;

    if (!is_dir($targetDir)) {
        if (!mkdir($targetDir, 0755, true)) {
            json_error('Could not create directory', 500);
        }
    }

    // Sicherheitscheck
    $realTarget  = realpath($targetDir);
    $realUploads = realpath($UPLOADS_DIR);
    if ($realTarget === false || strpos($realTarget, $realUploads) !== 0) {
        json_error('Path traversal denied', 403);
    }

    // "Melodie.pdf" → "Melodie_annotations.json"
    $baseName       = preg_replace('/\.pdf$/i', '', $sourceFile);
    $annotationFile = $baseName . '_annotations.json';
    $targetPath     = $realTarget . DIRECTORY_SEPARATOR . $annotationFile;

    // Daten zusammenstellen (Token NICHT mitspeichern!)
    $saveData = [
        'version'      => (int)($payload['version'] ?? 1),
        'worksId'      => $worksId,
        'sourceFile'   => $sourceFile,
        'lastModified' => $payload['lastModified'] ?? (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('c'),
        'annotations'  => $payload['annotations']
    ];

    // Atomisch schreiben
    $tmpPath = $targetPath . '.tmp.' . uniqid();
    $json    = json_encode($saveData, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);

    if ($json === false) {
        json_error('JSON encode failed: ' . json_last_error_msg(), 500);
    }

    if (file_put_contents($tmpPath, $json) === false) {
        json_error('Could not write annotations file', 500);
    }

    if (!rename($tmpPath, $targetPath)) {
        @unlink($tmpPath);
        if (file_put_contents($targetPath, $json) === false) {
            json_error('Could not save annotations file', 500);
        }
    }

    chmod($targetPath, 0644);

    $totalCount = 0;
    foreach ($saveData['annotations'] as $pageAnns) {
        if (is_array($pageAnns)) {
            $totalCount += count($pageAnns);
        }
    }

    error_log("Annotations saved: WorksID=$worksId, File=$annotationFile, Count=$totalCount");

    json_response([
        'success'          => true,
        'filename'         => $annotationFile,
        'worksId'          => $worksId,
        'path'             => $worksId . '/' . $annotationFile,
        'totalAnnotations' => $totalCount,
        'lastModified'     => $saveData['lastModified']
    ]);
}

// Andere Methoden → 405
json_error('Method not allowed. Use GET or POST.', 405);