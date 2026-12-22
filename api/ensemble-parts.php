<?php
/**
 * api/ensemble-parts.php — Musiker-Mappen + Stimmen-Übersicht eines Dienstes erzeugen (16.11.2026).
 * POST JSON {serviceId, pieces:[{worksId, section}], step:'plan'|'seat'|'finish', idx?} (Admin, CSRF).
 * In Schritten, weil der Proxy nach 60 s kappt: plan → je Platz seat → finish (api/ensemble-parts-lib.php).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['POST'], 'admin' => true, 'closeSession' => true]);
require_once __DIR__ . '/ensemble-parts-lib.php';
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
@set_time_limit(120);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$sid = (int)($in['serviceId'] ?? 0);
$step = in_array($in['step'] ?? '', ['plan', 'seat', 'finish'], true) ? $in['step'] : 'plan';
if ($sid <= 0) { http_response_code(400); die(json_encode(['error' => 'serviceId required'])); }
try {
    $r = epBuild($pdo, $sid, (array)($in['pieces'] ?? []), mb_substr((string)($user['email'] ?? 'unknown'), 0, 64), $step, (int)($in['idx'] ?? -1), (array)($in['organistItems'] ?? []));
    echo json_encode(['ok' => true] + $r, JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    error_log('[ensemble-parts] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
