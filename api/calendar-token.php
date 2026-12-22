<?php
/**
 * api/calendar-token.php — Kalender-Abo (api/calendar-feed.php) der angemeldeten Person ein-/ausschalten.
 *
 * POST {action:'enable'|'regenerate'|'disable'}  (JSON, Session + CSRF)
 *   → {success:true, token: '<32 hex>'|null}
 *
 * Seit 18.10.2026 (Sicherheitsaudit M-8): das Token entsteht hier mit random_bytes(); vorher setzte der
 * Browser über den db-proxy einen selbst gewählten Wert in Benutzer.CalendarToken (auch „0000…" wäre
 * gegangen). Die Spalte bleibt Klartext, weil das Dashboard die Abo-Adresse jederzeit anzeigen muss.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/app-session.php';
appSessionStart();

function ctFail(int $code, string $msg): never {
    http_response_code($code);
    echo json_encode(['success' => false, 'error' => $msg]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') ctFail(405, 'Method not allowed');
if (empty($_SESSION['user']['id'])) ctFail(401, 'AUTH_REQUIRED');
if (!empty($_SESSION['scope'])) ctFail(403, 'Not available in this session');

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
require_once __DIR__ . '/db.php';

$input  = json_decode((string)file_get_contents('php://input'), true) ?: [];
$action = (string)($input['action'] ?? '');
$userId = (int)$_SESSION['user']['id'];
$pdo = getDB();

if ($action === 'disable') {
    $pdo->prepare("UPDATE Benutzer SET CalendarToken = NULL WHERE id = ?")->execute([$userId]);
    echo json_encode(['success' => true, 'token' => null]);
    exit;
}
if ($action !== 'enable' && $action !== 'regenerate') ctFail(400, 'Unknown action');

$token = bin2hex(random_bytes(16));
$pdo->prepare("UPDATE Benutzer SET CalendarToken = ? WHERE id = ?")->execute([$token, $userId]);
echo json_encode(['success' => true, 'token' => $token]);
