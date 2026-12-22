<?php
/**
 * api/signature-image.php — Bilder in E-Mail-Signaturen (seit 30.09.2026, src/core/email-signature.js).
 *   POST {data: 'data:image/png;base64,…'}  (angemeldet) → speichert das Bild, liefert {url}
 *   GET  ?f=<32 hex>.<ext>                   (öffentlich) → das Bild — Mail-Programme der Empfänger laden es
 * Dateiname = Hash des Inhalts (nicht erratbar), Ablage außerhalb des Web-Ordners (olqa-data/signatures).
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';

const SIG_TYPES = ['image/png' => 'png', 'image/jpeg' => 'jpg', 'image/gif' => 'gif', 'image/webp' => 'webp'];

function sigDir(): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $dir = ($inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data') . '/signatures';
    if (!is_dir($dir)) @mkdir($dir, 0750, true);
    return $dir;
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $f = (string)($_GET['f'] ?? '');
    if (!preg_match('/^[a-f0-9]{32}\.(png|jpg|gif|webp)$/', $f) || !is_file($path = sigDir() . '/' . $f)) { http_response_code(404); exit; }
    header_remove('Pragma'); header_remove('Expires');
    header('Content-Type: ' . array_search(pathinfo($f, PATHINFO_EXTENSION), SIG_TYPES, true));
    header('Cache-Control: public, max-age=31536000, immutable');
    header('Content-Length: ' . filesize($path));
    readfile($path);
    exit;
}

header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
session_write_close();

$in = json_decode(file_get_contents('php://input'), true) ?: [];
if (!preg_match('#^data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$#', (string)($in['data'] ?? ''), $m)) { http_response_code(400); die(json_encode(['error' => 'Not an image'])); }
$bin = base64_decode($m[2], true);
if ($bin === false || strlen($bin) > 2 * 1024 * 1024) { http_response_code(413); die(json_encode(['error' => 'Image too large (max 2 MB)'])); }
$info = @getimagesizefromstring($bin);
if (!$info || !isset(SIG_TYPES[$info['mime']])) { http_response_code(400); die(json_encode(['error' => 'Unsupported image'])); }
$name = substr(hash('sha256', $bin), 0, 32) . '.' . SIG_TYPES[$info['mime']];
$path = sigDir() . '/' . $name;
if (!is_file($path)) { file_put_contents($path, $bin); @chmod($path, 0640); }
$base = function_exists('church_identity') ? rtrim(church_identity()['url'], '/') : '';
echo json_encode(['url' => "$base/api/signature-image.php?f=$name", 'width' => $info[0], 'height' => $info[1]]);
