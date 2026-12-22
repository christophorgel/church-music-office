<?php
/**
 * api/my-gmail.php — Eigenes Google-Konto zum Senden (04.10.2026, siehe user-gmail.php).
 *   GET                          → { configured, connected, email, error }
 *   POST { action:'disconnect' } → Sende-Zugang trennen (auch bei Google widerrufen)
 * Verbinden läuft über api/google-signin.php?action=connect (Weiterleitung zu Google).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/user-gmail.php';
$uid = (int)($_SESSION['user']['id'] ?? 0);
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
session_write_close();
$pdo = getDB();

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    if (($in['action'] ?? '') !== 'disconnect') { http_response_code(400); die(json_encode(['error' => 'Unknown action'])); }
    user_gmail_delete($pdo, $uid);
}
echo json_encode(['configured' => gsignin_configured()] + user_gmail_status($pdo, $uid));
