<?php
/**
 * api/app-service-create.php — Neuen Dienst anlegen (iPad-App, Admin)
 * (IPAD-APP-PLAN.md, API-Vertrag §3). POST, Bearer. ADMIN-ONLY.
 *
 * Schlanke Variante OHNE liturgisches Auto-Fill (Feast = Typ-Name; School →
 * „Schoolservice"). Schreibt Dienste + ServiceChoirs transaktional und liefert
 * die fertige Service-Card (my-scores-Shape) zurück.
 *
 * Body: { date:"YYYY-MM-DD", time:"HH:MM", typeId:int,
 *         withChoir?:bool, noRehearsal?:bool, warmUp?:"HH:MM",
 *         notes?:string, choirIds?:int[] }
 * → { success:true, id:int, service:{…Card…} }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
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

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    require_once __DIR__ . '/activity-log.php';
    $res = appCreateService($pdo, $in, (string)($user['email'] ?? ''), activityLogAppActor($user));

    if (isset($res['error'])) {
        http_response_code(400);
        die(json_encode($res, JSON_UNESCAPED_UNICODE));
    }

    echo json_encode(['success' => true] + $res, JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-service-create] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
