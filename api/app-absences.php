<?php
/**
 * api/app-absences.php — Absence-Requests der iPad-App
 * (IPAD-APP-PLAN.md A12, API-Vertrag §3). GET/POST/PUT/DELETE, Bearer.
 *
 * Spiegelt den Desktop-Flow (modules/AbsencesChoir + Dashboard-Widget):
 *   GET    → absence-fähige Dienste + eigener Status (+ pending-Liste für Admin)
 *   POST   {dienstId, grund} → eigenen Antrag (Status pending) anlegen
 *   PUT    {id, status}      → Admin: approve/deny
 *   DELETE {id}             → eigenen pending-Antrag stornieren (Admin: jeden)
 *
 * Scope/Validierung serverseitig (app-scores-lib.php): nicht-Admins legen nur
 * EIGENE pending-Anträge an; nur Admins entscheiden. Mail wie Desktop
 * (absences-helper.php) — fehlertolerant.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/absences-helper.php';

$method = $_SERVER['REQUEST_METHOD'];
if (!in_array($method, ['GET', 'POST', 'PUT', 'DELETE'], true)) {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    // Gate: Chor-Mitglieder / Section Leader / „Absences Choir"-Recht / Admin
    $allowed = !empty($user['permissions']['Absences Choir'])
        || !empty($user['Chor']) || !empty($user['SectionLeader']) || appIsAdmin($user);
    if (!$allowed) {
        http_response_code(403);
        die(json_encode(['error' => 'No absences access', 'code' => 'FORBIDDEN']));
    }

    if ($method === 'GET') {
        // Admin-Roster: auswählbare Personen für „+ Add Section Leader" im Modal.
        if (($_GET['roster'] ?? '') === 'section-leaders') {
            if (!appIsAdmin($user)) {
                http_response_code(403);
                die(json_encode(['error' => 'Admin only', 'code' => 'ABSENCE_ADMIN_ONLY']));
            }
            echo json_encode(['sectionLeaders' => appSectionLeaderRoster($pdo)], JSON_UNESCAPED_UNICODE);
            exit;
        }
        $res = ['services' => appAbsenceList($pdo, $user)];
        if (appIsAdmin($user)) $res['pending'] = appAbsencePending($pdo);
        echo json_encode($res, JSON_UNESCAPED_UNICODE);
        exit;
    }

    $in = json_decode(file_get_contents('php://input'), true) ?: [];

    if ($method === 'POST') {
        $dienstId = (int)($in['dienstId'] ?? 0);
        $grund    = trim((string)($in['grund'] ?? ''));
        if ($dienstId <= 0) {
            http_response_code(400);
            die(json_encode(['error' => 'dienstId required']));
        }

        // Admin-Variante: Absence für eine FREMDE Person → sofort approved,
        // keine Antrags-Mail (Admin entscheidet direkt).
        if (isset($in['benutzerId'])) {
            if (!appIsAdmin($user)) {
                http_response_code(403);
                die(json_encode(['error' => 'Admin only', 'code' => 'ABSENCE_ADMIN_ONLY']));
            }
            $r = appAbsenceCreateForUser($pdo, $user, $dienstId, (int)$in['benutzerId']);
            if (isset($r['error'])) {
                http_response_code(($r['code'] ?? '') === 'NOT_ELIGIBLE' ? 403 : 400);
                die(json_encode($r, JSON_UNESCAPED_UNICODE));
            }
            echo json_encode(['success' => true] + $r, JSON_UNESCAPED_UNICODE);
            exit;
        }

        $r = appAbsenceCreate($pdo, $user, $dienstId, $grund);
        if (isset($r['error'])) {
            http_response_code(403);
            die(json_encode($r, JSON_UNESCAPED_UNICODE));
        }
        // Admin benachrichtigen (nur bei frisch angelegtem pending-Antrag)
        if (empty($r['existing'])) {
            sendAbsenceRequestEmail($pdo, (int)$user['id'], $dienstId, $grund);
        }
        echo json_encode(['success' => true] + $r, JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($method === 'PUT') {
        if (!appIsAdmin($user)) {
            http_response_code(403);
            die(json_encode(['error' => 'Only admins may decide', 'code' => 'ABSENCE_ADMIN_ONLY']));
        }
        $id     = (int)($in['id'] ?? 0);
        $status = strtolower(trim((string)($in['status'] ?? '')));
        if ($id <= 0 || !in_array($status, ['approved', 'denied'], true)) {
            http_response_code(400);
            die(json_encode(['error' => 'id and status (approved|denied) required']));
        }
        if (!appAbsenceDecide($pdo, $id, $status)) {
            http_response_code(404);
            die(json_encode(['error' => 'Absence not found']));
        }
        sendAbsenceDecisionEmail($pdo, $id, $status);
        echo json_encode(['success' => true, 'status' => $status], JSON_UNESCAPED_UNICODE);
        exit;
    }

    // DELETE
    $id = (int)($in['id'] ?? ($_GET['id'] ?? 0));
    if ($id <= 0) {
        http_response_code(400);
        die(json_encode(['error' => 'id required']));
    }
    $ok = appAbsenceCancel($pdo, $user, $id);
    if (!$ok) {
        http_response_code(403);
        die(json_encode(['error' => 'Not allowed or not pending', 'code' => 'FORBIDDEN']));
    }
    echo json_encode(['success' => true], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-absences] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
