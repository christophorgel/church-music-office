<?php
/**
 * api/license-parse.php — Eingefügten ©-Vermerk in die Felder des Lizenz-Bausteins lesen (OLQA, 08.10.2026).
 *
 * Der Nutzer kopiert die Angabe vom Blatt oder aus OneLicense („© 1994, Gregory Norbet. Published by OCP.
 * All rights reserved.") in das Feld „Paste the © notice" (src/core/license-builder.js) — die KI liest daraus
 * Text von, Musik von, ©-Jahre, Rechteinhaber je Teil und Verlag; die Lizenzart folgt festen Regeln
 * (lcLicenseFor, nie „Public domain"). Nichts wird gespeichert — das macht das Formular.
 *
 * POST { text, title?, composerName? } → { success, fields: { words, music, wordsYear, musicYear,
 *        wordsHolder, musicHolder, publisher }, license: 'onelicense'|'ccli'|'other'|null }
 * Erlaubt wie api/license-fill.php: Admin, Archiv-Pfleger (Complete/MusicEditor), Lizenz-To-do-Person.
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
$perms = $_SESSION['user']['permissions'] ?? [];
session_write_close();

require_once __DIR__ . '/db.php';
$pdo = getDB();
$todoUser = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'license_todo_user' LIMIT 1")->fetchColumn() ?: 0);
$allowed = !empty($perms['Admin']) || !empty($perms['MusicEditor']) || !empty($perms['Complete']) || ($todoUser > 0 && $userId === $todoUser);
if (!$allowed) {
    http_response_code(403);
    die(json_encode(['error' => 'Not allowed to change license information']));
}

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$text = trim(preg_replace("/[ \t]+/", ' ', (string)($in['text'] ?? '')));
if ($text === '') {
    http_response_code(400);
    die(json_encode(['error' => 'Paste the copyright notice first']));
}
$text = mb_substr($text, 0, 2000);
$title = mb_substr(trim((string)($in['title'] ?? '')), 0, 200);
$composer = mb_substr(trim((string)($in['composerName'] ?? '')), 0, 120);

require_once __DIR__ . '/license-credits-lib.php';
try {
    $claude = new ClaudeService();
    $fields = lcParseNotice($claude, $text, $title, $composer, $userId);
    echo json_encode([
        'success' => true,
        'fields' => $fields,
        'license' => lcLicenseFor($text, $fields['publisher'], $fields['musicHolder'] ?: $fields['wordsHolder']),
    ]);
} catch (\Throwable $e) {
    error_log('[license-parse] ' . $e->getMessage());
    http_response_code(502);
    echo json_encode(['error' => 'Could not read the notice: ' . $e->getMessage()]);
}
