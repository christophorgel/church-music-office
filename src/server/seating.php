<?php
/**
 * /src/server/seating.php
 *
 * Speichert und lädt Seating-Chart-JSON-Dateien.
 * Die JSON-Datei wird im Ordner uploads/seating/ abgelegt:
 *   uploads/seating/{choirId}.json
 *
 * GET  – Seating Chart laden
 *   ?choirId=123
 *   → Liest seating/{choirId}.json
 *   → 404 wenn noch kein Seating Chart existiert
 *
 * POST – Seating Chart speichern
 *   JSON-Body: { choirId, data: { layouts, activeLayoutId } }
 *   → Schreibt seating/{choirId}.json
 *
 * Auth: Session-Cookie ODER Token
 */

// ===== CONFIG =====
$UPLOADS_DIR = realpath(__DIR__ . '/../../../uploads');
if ($UPLOADS_DIR === false) {
    $UPLOADS_DIR = __DIR__ . '/../../../uploads';
}

$SEATING_DIR = $UPLOADS_DIR . DIRECTORY_SEPARATOR . 'seating';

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

// ===== AUTH =====
$authenticated = false;

require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!empty($_SESSION['user']) || !empty($_SESSION['authenticated'])) {
    $authenticated = true;
}

// personengebundenes Datei-Token (api/auth-secret.php), in der URL oder im POST-Body
$token = $_GET['token'] ?? '';
if (!$authenticated && $token && churchFileTokenUser((string)$token) > 0) {
    $authenticated = true;
}

if (!$authenticated) {
    // Check body token for POST
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $rawBody = file_get_contents('php://input');
        $payload = json_decode($rawBody, true);
        if (!empty($payload['token']) && churchFileTokenUser((string)$payload['token']) > 0) {
            $authenticated = true;
        }
    }
}

if (!$authenticated) {
    json_error('Not authenticated', 401);
}

// ===== Seating-Ordner sicherstellen =====
if (!is_dir($SEATING_DIR)) {
    if (!mkdir($SEATING_DIR, 0755, true)) {
        json_error('Could not create seating directory', 500);
    }
}

// ===== ROUTING =====
$method = $_SERVER['REQUEST_METHOD'];

// ─────────────────────────────────────────────
// GET – Seating Chart laden
// ─────────────────────────────────────────────
if ($method === 'GET') {
    $choirId = trim($_GET['choirId'] ?? '');

    if (empty($choirId)) {
        json_error('Missing choirId');
    }

    $choirId = preg_replace('/[^a-zA-Z0-9_\-]/', '', $choirId);
    if (empty($choirId)) {
        json_error('Invalid choirId');
    }

    $filePath = $SEATING_DIR . DIRECTORY_SEPARATOR . $choirId . '.json';

    // Sicherheitscheck
    $realSeating = realpath($SEATING_DIR);
    if ($realSeating === false) {
        json_error('Seating directory not found', 500);
    }

    // Datei existiert nicht → 404
    if (!file_exists($filePath)) {
        json_error('No seating chart found', 404);
    }

    $realFile = realpath($filePath);
    if ($realFile === false || strpos($realFile, $realSeating) !== 0) {
        json_error('Path traversal denied', 403);
    }

    $content = file_get_contents($filePath);
    if ($content === false) {
        json_error('Could not read seating file', 500);
    }

    $data = json_decode($content, true);
    if ($data === null && json_last_error() !== JSON_ERROR_NONE) {
        json_error('Corrupt seating file: ' . json_last_error_msg(), 500);
    }

    json_response($data);
}

// ─────────────────────────────────────────────
// POST – Seating Chart speichern
// ─────────────────────────────────────────────
if ($method === 'POST') {
    if (!isset($payload)) {
        $rawBody = file_get_contents('php://input');
        $payload = json_decode($rawBody, true);
    }

    if (!$payload || !is_array($payload)) {
        json_error('Invalid JSON body');
    }

    $choirId = trim($payload['choirId'] ?? '');
    if (empty($choirId)) {
        json_error('Missing choirId');
    }

    $choirId = preg_replace('/[^a-zA-Z0-9_\-]/', '', $choirId);
    if (empty($choirId)) {
        json_error('Invalid choirId');
    }

    if (!isset($payload['data']) || !is_array($payload['data'])) {
        json_error('Missing or invalid data');
    }

    // Sicherheitscheck
    $realSeating = realpath($SEATING_DIR);
    if ($realSeating === false) {
        json_error('Seating directory not found', 500);
    }

    $targetPath = $realSeating . DIRECTORY_SEPARATOR . $choirId . '.json';

    // Daten zusammenstellen (Token NICHT mitspeichern!)
    $saveData = [
        'choirId'      => $choirId,
        'lastModified' => (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('c'),
        'data'         => $payload['data']
    ];

    // Atomisch schreiben
    $tmpPath = $targetPath . '.tmp.' . uniqid();
    $json    = json_encode($saveData, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);

    if ($json === false) {
        json_error('JSON encode failed: ' . json_last_error_msg(), 500);
    }

    if (file_put_contents($tmpPath, $json) === false) {
        json_error('Could not write seating file', 500);
    }

    if (!rename($tmpPath, $targetPath)) {
        @unlink($tmpPath);
        if (file_put_contents($targetPath, $json) === false) {
            json_error('Could not save seating file', 500);
        }
    }

    chmod($targetPath, 0644);

    $layoutCount = count($saveData['data']['layouts'] ?? []);

    json_response([
        'success'      => true,
        'choirId'      => $choirId,
        'layouts'      => $layoutCount,
        'lastModified' => $saveData['lastModified']
    ]);
}

// Andere Methoden → 405
json_error('Method not allowed. Use GET or POST.', 405);
