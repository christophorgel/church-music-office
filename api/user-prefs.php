<?php
/**
 * api/user-prefs.php — Persönliche Ansicht-Einstellungen (seit 30.09.2026), dauerhaft je Benutzer in UserPrefs.
 *   GET                         → { prefs: {…} }
 *   POST { key, value }         → einen Schlüssel setzen (value null = löschen) → { prefs }
 * Schlüssel: Buchstaben/Ziffern/Punkt/Bindestrich, Wert beliebiges JSON; gesamt höchstens 16 KB.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/db.php';
$uid = (int)($_SESSION['user']['id'] ?? 0);
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
session_write_close();

$pdo = getDB();
$load = function () use ($pdo, $uid): array {
    $st = $pdo->prepare("SELECT Prefs FROM UserPrefs WHERE BenutzerID = ?");
    $st->execute([$uid]);
    $p = json_decode((string)$st->fetchColumn(), true);
    return is_array($p) ? $p : [];
};

if ($method === 'GET') { echo json_encode(['prefs' => (object)$load()]); exit; }
if ($method !== 'POST') { http_response_code(405); exit; }

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$key = (string)($in['key'] ?? '');
if (!preg_match('/^[A-Za-z0-9.\-]{1,64}$/', $key)) { http_response_code(400); die(json_encode(['error' => 'Invalid key'])); }
$prefs = $load();
if (!array_key_exists('value', $in) || $in['value'] === null) unset($prefs[$key]);
else $prefs[$key] = $in['value'];
$json = json_encode((object)$prefs, JSON_UNESCAPED_UNICODE);
if (strlen($json) > 16384) { http_response_code(413); die(json_encode(['error' => 'Too much data'])); }
$pdo->prepare("INSERT INTO UserPrefs (BenutzerID, Prefs, modified_at) VALUES (?, ?, NOW())
               ON DUPLICATE KEY UPDATE Prefs = VALUES(Prefs), modified_at = NOW()")->execute([$uid, $json]);
echo json_encode(['prefs' => (object)$prefs]);
