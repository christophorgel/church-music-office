<?php
/**
 * api/app-dashboard.php — „Meine Übersicht" der iPad-App
 * (IPAD-APP-PLAN.md A8, API-Vertrag §3). GET, Bearer.
 *
 * Permission: Flag `Dashboard` ODER `Admin` (sonst 403).
 * Liefert die EIGENEN kommenden Dienste (Kantor + Chor) bis `availability_end`
 * + Kennzahlen. Scope-Logik zentral in app-scores-lib.php (CLI-testbar).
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

    if (empty($user['permissions']['Dashboard']) && !appIsAdmin($user)) {
        http_response_code(403);
        die(json_encode(['error' => 'No dashboard access', 'code' => 'FORBIDDEN']));
    }

    echo json_encode(appDashboardSummary($pdo, $user), JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-dashboard] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
