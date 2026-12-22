<?php
/**
 * api/app-budget.php — Budget-Stand + Eintrag anlegen (iPad-App)
 *
 * Bewusst NUR der aktuelle Stand + neue Einträge — KEIN Check Request,
 * Reimbursement, Jahresplanung oder Financial Report. Logik in app-scores-lib.php
 * (CLI-testbar). Bearer-Token, Permission: Flag `Budget` ODER `Admin` (sonst 403).
 *
 *   GET  → { budgetYear:{startYear,endYear,label},
 *            summary:{requested,approved,spent,remaining,outstanding},
 *            categories:[{id,name,excluded,approved,spent,remaining,
 *                         subCategories:[{id,name,desired,approved,spent,remaining,
 *                                         items:[{id,description,amount,date,paid,notes}]}]}],
 *            canEdit }
 *   POST {subCategoryId, description, amount?, date?, paid?, notes?} → { success, item }
 *
 * amount: Zahl, negativ = Einnahme. date: YYYY-MM-DD (Default = Gemeinde-heute).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

$method = $_SERVER['REQUEST_METHOD'];
if (!in_array($method, ['GET', 'POST'], true)) {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/ws-notify.php';   // Live-Sync: offene Web-Tabs sofort benachrichtigen

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    if (empty($user['permissions']['Budget']) && !appIsAdmin($user)) {
        http_response_code(403);
        die(json_encode(['error' => 'No budget access', 'code' => 'FORBIDDEN']));
    }

    if ($method === 'GET') {
        echo json_encode(appBudgetStatus($pdo, $user), JSON_UNESCAPED_UNICODE);
        exit;
    }

    // POST — neuen Budget-Eintrag anlegen
    $in  = json_decode(file_get_contents('php://input'), true) ?: [];
    $res = appBudgetItemCreate($pdo, $user, $in);
    if (isset($res['error'])) {
        http_response_code(($res['code'] ?? '') === 'NOT_FOUND' ? 404 : 400);
        die(json_encode($res, JSON_UNESCAPED_UNICODE));
    }
    wsNotify('create', 'BudgetItems', (int)$res['item']['id']);
    echo json_encode(['success' => true] + $res, JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-budget] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
