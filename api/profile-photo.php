<?php
/**
 * api/profile-photo.php — Profilbild eines Benutzers.
 *
 *  GET  ?id=N            → liefert das Bild (PHP-served, da /uploads via .htaccess gesperrt).
 *                          404, wenn kein Bild gesetzt → Frontend fällt auf Initialen zurück.
 *  POST (multipart photo) → lädt das Bild des EINGELOGGTEN Nutzers hoch (kein Client-id →
 *                          keine Fremd-Manipulation). Quadratisch zentriert auf max. 512px,
 *                          als JPEG gespeichert. CSRF-pflichtig.
 *  POST ?action=remove   → entfernt das eigene Profilbild. CSRF-pflichtig.
 *
 * Speicherort: church/uploads/profile-photos/{id}-{rand}.jpg
 * In der DB (Benutzer.ProfilePhoto) steht nur der Dateiname.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    header('Content-Type: application/json; charset=UTF-8');
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
$pdo = getDB();

$PHOTO_DIR = __DIR__ . '/../uploads/profile-photos';
$MAX_BYTES = 8 * 1024 * 1024;   // 8 MB Roh-Upload
$MAX_DIM   = 512;               // Kantenlänge des gespeicherten Quadrats

$method = $_SERVER['REQUEST_METHOD'];

// ──────────────────────────────────────────────────────────────
// GET → Bild ausliefern
// ──────────────────────────────────────────────────────────────
if ($method === 'GET') {
    $id = (int)($_GET['id'] ?? 0);
    if ($id <= 0) { http_response_code(400); exit; }

    $stmt = $pdo->prepare("SELECT ProfilePhoto FROM Benutzer WHERE id = ? LIMIT 1");
    $stmt->execute([$id]);
    $name = $stmt->fetchColumn();
    if (!$name) { http_response_code(404); exit; }

    $path = $PHOTO_DIR . '/' . basename((string)$name);   // basename = kein Path-Traversal
    if (!is_file($path)) { http_response_code(404); exit; }

    header('Content-Type: image/jpeg');
    header('Content-Length: ' . filesize($path));
    // Privat cachebar; Frontend hängt zusätzlich ?v=<Dateiname> als Cache-Buster an.
    header('Cache-Control: private, max-age=86400');
    readfile($path);
    exit;
}

// ──────────────────────────────────────────────────────────────
// Ab hier: schreibende Operationen → CSRF + nur eigener Account
// ──────────────────────────────────────────────────────────────
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/csrf-helper.php';
require_once __DIR__ . '/ws-notify.php';
CsrfHelper::validateRequest(true);

$uid = (int)($_SESSION['user']['id'] ?? 0);
if ($uid <= 0) { http_response_code(403); die(json_encode(['error' => 'NO_USER'])); }

/** Vorhandenes Profilbild des Nutzers von Platte löschen. */
$deleteExisting = function () use ($pdo, $uid, $PHOTO_DIR) {
    $st = $pdo->prepare("SELECT ProfilePhoto FROM Benutzer WHERE id = ? LIMIT 1");
    $st->execute([$uid]);
    $old = $st->fetchColumn();
    if ($old) {
        $p = $PHOTO_DIR . '/' . basename((string)$old);
        if (is_file($p)) @unlink($p);
    }
};

// Entfernen
if (($_GET['action'] ?? '') === 'remove') {
    $deleteExisting();
    $pdo->prepare("UPDATE Benutzer SET ProfilePhoto = NULL WHERE id = ?")->execute([$uid]);
    wsNotify('update', 'Benutzer', $uid);   // sonst zeigen offene Clients das alte Foto weiter
    echo json_encode(['ok' => true, 'profile_photo' => null]);
    exit;
}

// Upload
if ($method !== 'POST') { http_response_code(405); die(json_encode(['error' => 'METHOD'])); }

if (!isset($_FILES['photo']) || !is_uploaded_file($_FILES['photo']['tmp_name'])) {
    http_response_code(400);
    die(json_encode(['error' => 'NO_FILE', 'message' => 'No file received.']));
}
$file = $_FILES['photo'];
if ($file['error'] !== UPLOAD_ERR_OK) {
    http_response_code(400);
    die(json_encode(['error' => 'UPLOAD_ERR', 'message' => 'Upload error (' . $file['error'] . ').']));
}
if ($file['size'] > $MAX_BYTES) {
    http_response_code(400);
    die(json_encode(['error' => 'TOO_LARGE', 'message' => 'Image too large (max. 8 MB).']));
}

$info = @getimagesize($file['tmp_name']);
if ($info === false) {
    http_response_code(400);
    die(json_encode(['error' => 'NOT_IMAGE', 'message' => 'File is not a valid image.']));
}

switch ($info[2]) {
    case IMAGETYPE_JPEG: $src = @imagecreatefromjpeg($file['tmp_name']); break;
    case IMAGETYPE_PNG:  $src = @imagecreatefrompng($file['tmp_name']);  break;
    case IMAGETYPE_WEBP: $src = function_exists('imagecreatefromwebp') ? @imagecreatefromwebp($file['tmp_name']) : false; break;
    case IMAGETYPE_GIF:  $src = @imagecreatefromgif($file['tmp_name']);  break;
    default:             $src = false;
}
if (!$src) {
    http_response_code(400);
    die(json_encode(['error' => 'UNSUPPORTED', 'message' => 'Format not supported (JPEG/PNG/WebP/GIF).']));
}

// Quadratisch zentriert zuschneiden + auf MAX_DIM skalieren
$w = imagesx($src);
$h = imagesy($src);
$side = min($w, $h);
$sx = (int)(($w - $side) / 2);
$sy = (int)(($h - $side) / 2);
$dim = min($MAX_DIM, $side);

$dst = imagecreatetruecolor($dim, $dim);
// Transparenz → weißer Hintergrund (Avatar-Hintergrund ist hell)
$white = imagecolorallocate($dst, 255, 255, 255);
imagefilledrectangle($dst, 0, 0, $dim, $dim, $white);
imagecopyresampled($dst, $src, 0, 0, $sx, $sy, $dim, $dim, $side, $side);
imagedestroy($src);

if (!is_dir($PHOTO_DIR)) { @mkdir($PHOTO_DIR, 0775, true); }

$deleteExisting();

// Zufälliges Suffix → ProfilePhoto-Wert ändert sich → natürlicher Cache-Buster
$rand = substr(bin2hex(random_bytes(4)), 0, 6);
$filename = $uid . '-' . $rand . '.jpg';
$destPath = $PHOTO_DIR . '/' . $filename;

if (!imagejpeg($dst, $destPath, 85)) {
    imagedestroy($dst);
    http_response_code(500);
    die(json_encode(['error' => 'SAVE_FAILED', 'message' => 'Image could not be saved.']));
}
imagedestroy($dst);

$pdo->prepare("UPDATE Benutzer SET ProfilePhoto = ? WHERE id = ?")->execute([$filename, $uid]);
wsNotify('update', 'Benutzer', $uid);   // sonst zeigen offene Clients das alte Foto weiter

echo json_encode([
    'ok'            => true,
    'profile_photo' => $filename,
    'url'           => '/api/profile-photo.php?id=' . $uid . '&v=' . rawurlencode($filename),
]);
