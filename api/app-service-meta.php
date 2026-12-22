<?php
/**
 * api/app-service-meta.php — Metadaten für das „Add Service"-Formular der App
 * (IPAD-APP-PLAN.md, API-Vertrag §3). GET, Bearer. ADMIN-ONLY.
 *
 * Liefert ServiceTypes (id/name/icon/category/features) + Choirs inkl. der
 * Auto-Erkennungsfelder (Service-/Rehearsal-Day/Time/Frequency, WarmUpTime),
 * damit die App Typ-Dropdown, Chor-Multiselect und Auto-Detect rendern kann.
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

    echo json_encode(appServiceCreateMeta($pdo), JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-service-meta] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
