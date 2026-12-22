<?php
/**
 * api/license-fill.php — Lizenzangaben eines Werks nachtragen (OLQA, seit 06.10.2026).
 *
 * Für das wöchentliche To-do „License info“ (modules/Todo/Todo.js → src/core/license-ready.js):
 * die eingestellte Person (AppConfig license_todo_user, z. B. das Büro) trägt Lizenz, Liednummer,
 * Copyright-Zeile und Publisher nach, ohne sonst Werke bearbeiten zu dürfen. Erlaubt: Admin,
 * Archiv-Pfleger (Complete/MusicEditor) und diese Person — und NUR diese Felder.
 *
 * POST { workId, LicenseSource, LicenseNumber, CopyrightText, Publisher? } → { success, fields }
 * (Publisher = Rechteinhaber der Copyright-Zeile; nur geschrieben, wenn mitgeschickt)
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED']));
}
$timeout = (int)($_ENV['SESSION_TIMEOUT'] ?? 3600);
if (isset($_SESSION['last_activity']) && (time() - $_SESSION['last_activity']) > $timeout) {
    session_unset();
    session_destroy();
    http_response_code(401);
    die(json_encode(['error' => 'Session expired', 'code' => 'SESSION_EXPIRED']));
}
$_SESSION['last_activity'] = time();
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$userId = (int)($_SESSION['user']['id'] ?? 0);
$email = $_SESSION['user']['email'] ?? 'system';
$perms = $_SESSION['user']['permissions'] ?? [];
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ws-notify.php';
$pdo = getDB();

$todoUser = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'license_todo_user' LIMIT 1")->fetchColumn() ?: 0);
$allowed = !empty($perms['Admin']) || !empty($perms['MusicEditor']) || !empty($perms['Complete']) || ($todoUser > 0 && $userId === $todoUser);
if (!$allowed) {
    http_response_code(403);
    die(json_encode(['error' => 'Not allowed to change license information']));
}

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$workId = (int)($in['workId'] ?? 0);
if ($workId <= 0) {
    http_response_code(400);
    die(json_encode(['error' => 'workId required']));
}
$SOURCES = ['onelicense', 'ccli', 'public-domain', 'not-required', 'other'];
$source = trim((string)($in['LicenseSource'] ?? ''));
if ($source !== '' && !in_array($source, $SOURCES, true)) {
    http_response_code(400);
    die(json_encode(['error' => 'Unknown license']));
}
$fields = [
    'LicenseSource' => $source !== '' ? $source : null,
    'LicenseNumber' => ($n = trim((string)($in['LicenseNumber'] ?? ''))) !== '' ? mb_substr($n, 0, 32) : null,
    'CopyrightText' => ($c = trim((string)($in['CopyrightText'] ?? ''))) !== '' ? mb_substr($c, 0, 2000) : null,
];

if (array_key_exists('Publisher', $in)) {
    $fields['Publisher'] = ($p = trim((string)$in['Publisher'])) !== '' ? mb_substr($p, 0, 255) : null;
}
$set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($fields)));
$st = $pdo->prepare("UPDATE Works SET $set, modified_at = NOW(), modified_by = ? WHERE id = ?");
$st->execute([...array_values($fields), mb_substr($email, 0, 64), $workId]);
if (!$st->rowCount() && !$pdo->query("SELECT 1 FROM Works WHERE id = " . $workId)->fetchColumn()) {
    http_response_code(404);
    die(json_encode(['error' => 'Work not found']));
}
try {
    $pdo->prepare("INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
                   VALUES (?, ?, 'update', 'Works', ?, ?, ?)")
        ->execute([$userId ?: null, $email, $workId, $_SERVER['REMOTE_ADDR'] ?? null,
                   json_encode($fields, JSON_UNESCAPED_UNICODE)]);
} catch (\Throwable $e) {
    error_log('[license-fill] activity log failed: ' . $e->getMessage());
}
try { wsNotify('update', 'Works', $workId); } catch (\Throwable $e) { /* Live-Update ist Bonus */ }

echo json_encode(['success' => true, 'fields' => $fields]);
