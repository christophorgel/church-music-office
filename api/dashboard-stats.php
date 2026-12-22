<?php
/**
 * api/dashboard-stats.php — Aggregierte Stats für Dashboard-Charts.
 *
 * GET → {
 *   services_per_month: [{month, count}],
 *   top_repertoire: [{title, uses}],
 *   absences_per_user: [{name, count}],
 *   budget_per_category: [{category, total}]
 * }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-scores-lib.php';
$pdo = getDB();

// Eine Quelle für Web + iPad-App (app-stats.php): appAdminStats().
echo json_encode(appAdminStats($pdo));
