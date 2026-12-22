<?php
/**
 * api/app-stats.php — Aggregierte Admin-Statistik der iPad-App
 * (IPAD-APP-PLAN.md, API-Vertrag §3). GET, Bearer. ADMIN-ONLY.
 *
 * Liefert die gleichen Kennzahlen wie das Web-Dashboard (dashboard-stats.php),
 * Logik zentral in app-scores-lib.php → appAdminStats() (CLI-testbar):
 *   { services_per_month: [{month,count}],
 *     top_repertoire:     [{title,uses}],
 *     absences_per_user:  [{name,count}] }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    if (!appIsAdmin($user)) {
        http_response_code(403);
        die(json_encode(['error' => 'Admin only', 'code' => 'FORBIDDEN']));
    }

    echo json_encode(appAdminStats($pdo), JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-stats] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
