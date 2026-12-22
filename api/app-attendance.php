<?php
/**
 * api/app-attendance.php — Anwesenheit nach dem Dienst (iPad-App, nur Admin).
 * Gleiche Logik wie das Attendance-Fenster im Web (modale/AbsenceModal.js → api/timesheets.php),
 * nur mit Bearer-Token. Logik: timesheets-lib.php (tsAttendanceFor/tsAttendanceSave/tsMusician*).
 *
 *   GET                         → { open:[{id,date,time,group}] } vergangene Dienste (60 Tage) mit offener Bestätigung
 *   GET  ?serviceId=<id>        → Attendance-Daten (people, sectionLeaders, extras, subs, candidates, confirmedAt …)
 *   POST {action:'save', serviceId, present:[ids], subs:[{id,replaces}]}  → Attendance-Daten (bestätigt)
 *   POST {action:'musician_save', serviceId, userId, role}                → Attendance-Daten
 *   POST {action:'musician_remove', serviceId, userId}                    → Attendance-Daten
 *
 * Abwesenheiten der Section Leaders genehmigen/ablehnen: wie bisher über app-absences.php (PUT).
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
require_once __DIR__ . '/timesheets-lib.php';

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);
    if (!appIsAdmin($user)) {
        http_response_code(403);
        die(json_encode(['error' => 'Admin only', 'code' => 'FORBIDDEN']));
    }
    $login = (string)($user['email'] ?? $user['benutzername'] ?? ('user#' . (int)$user['id']));

    if ($method === 'GET') {
        $serviceId = (int)($_GET['serviceId'] ?? 0);
        if ($serviceId > 0) {
            echo json_encode(tsAttendanceFor($pdo, $serviceId), JSON_UNESCAPED_UNICODE);
            exit;
        }
        $today = appParishToday();
        $from = church_day_modify($today, '-60 days');
        $open = array_map(fn($r) => [
            'id' => (int)$r['id'], 'date' => substr((string)$r['Datum'], 0, 10),
            'time' => appFormatTimeShort($r['Uhrzeit'] ?? ''), 'group' => (string)$r['ChoirName'],
        ], tsOpenAttendance($pdo, $from, $today));
        echo json_encode(['open' => $open], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $serviceId = (int)($in['serviceId'] ?? 0);
    switch ((string)($in['action'] ?? '')) {
        case 'save':
            $out = tsAttendanceSave($pdo, $serviceId, (array)($in['present'] ?? []), $login, (array)($in['subs'] ?? []));
            break;
        case 'musician_save':
            $out = tsMusicianSave($pdo, $serviceId, (int)($in['userId'] ?? 0), (string)($in['role'] ?? ''), $login);
            break;
        case 'musician_remove':
            $out = tsMusicianRemove($pdo, $serviceId, (int)($in['userId'] ?? 0), $login);
            break;
        default:
            http_response_code(400);
            die(json_encode(['error' => 'Unknown action', 'code' => 'BAD_INPUT']));
    }
    echo json_encode($out, JSON_UNESCAPED_UNICODE);
} catch (TimesheetError $e) {
    http_response_code($e->http);
    echo json_encode(['error' => $e->getMessage(), 'code' => 'BAD_INPUT']);
} catch (\Throwable $e) {
    error_log('[app-attendance] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
