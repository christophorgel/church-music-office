<?php
/**
 * api/readings-overview-generate.php — writes the AI overview of the readings
 * (Dienste.ReadingsSummary) for services, from the readings they have stored.
 *
 * Called after "Generate Plan" for the new Masses, and by the service dialog with `force` for
 * the service it has open, when its readings changed or its overview button is used.
 *
 * POST { ids: number[], force?: bool }
 *   Without force: services with a Gospel that have no overview yet. With force: any service
 *   with a reading, an existing overview is replaced. The same readings are asked for once.
 *   Takes the right to change each of the services (403 otherwise).
 *
 * Response: { generated: int, updated: int, texts: { <id>: string } }  texts = what was stored
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
@set_time_limit(120);

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$input = json_decode(file_get_contents('php://input'), true) ?: [];
$ids   = is_array($input['ids'] ?? null) ? array_values(array_unique(array_map('intval', $input['ids']))) : [];
$force = !empty($input['force']);

/* The overview is a field of the service: writing it takes the right to change that service,
   as it does through db-proxy (answers 403 otherwise). */
require_once __DIR__ . '/table-acl.php';
foreach ($ids as $serviceId) {
    authorizeTableRequest('Dienste', 'PUT', ['ReadingsSummary' => ''], $serviceId);
}

// Lange Bedrock-Calls → Session-Lock sofort freigeben (sonst Auto-Logout).
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/claude-service.php';
require_once __DIR__ . '/readings-overview-lib.php';

if (!$ids) {
    echo json_encode(['generated' => 0, 'updated' => 0, 'texts' => new stdClass()]);
    exit;
}

try {
    $pdo = getDB();
    $svc = new ClaudeService();
    $res = readings_overview_for_ids($pdo, $svc, $ids, $force);
    /* Tell the open browsers: one service by its id, a batch as the table. The notice names
       the user, so their own browser does not take it for someone else's change. */
    if ($res['updated'] > 0) {
        require_once __DIR__ . '/ws-notify.php';
        wsNotify('update', 'Dienste', count($res['texts']) === 1 ? array_key_first($res['texts']) : null);
    }
    $res['texts'] = (object)$res['texts'];
    echo json_encode($res);
} catch (\Throwable $e) {
    error_log('[readings-overview-generate] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'AI request failed']);
}
