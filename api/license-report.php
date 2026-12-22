<?php
/**
 * api/license-report.php — marks services as reported for the weekly license report
 * (Insights → Licensing). Admin only.
 *
 * The stamp is set here and not through db-proxy: bulk updates are not allowed for Dienste,
 * and the time has to be parish local time, not the browser's or the server's.
 *
 * GET                                             → { timeZone, today, time }  (the parish clock)
 * POST { action: 'mark',   ids: [serviceId, …] } → { success, marked: [id, …], reportedAt }
 * POST { action: 'unmark', id: serviceId }       → { success, id, cleared }
 *
 * The GET exists because "has this service taken place" is a question about the parish clock,
 * not about the clock of whoever has the report open.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

// Same gates as db-proxy.php, which this replaces for the ReportedAt write: origin check,
// session, idle timeout, CSRF.
require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED']));
}
$timeout = (int)($_ENV['SESSION_TIMEOUT'] ?? 3600);
if (isset($_SESSION['last_activity']) && (time() - $_SESSION['last_activity']) > $timeout) {
    session_unset();
    session_destroy();
    http_response_code(401);
    die(json_encode(['error' => 'Session expired', 'code' => 'SESSION_EXPIRED']));
}
$_SESSION['last_activity'] = time();
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin only']));
}
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/license-report-lib.php';
$timeZone = church_identity()['tz'];
[$today, $stamp, $nowTime] = licenseReportNow($timeZone);

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    session_write_close();
    echo json_encode(['timeZone' => $timeZone, 'today' => $today, 'time' => $nowTime]);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$user = $_SESSION['user']['email'] ?? ($_SESSION['user']['name'] ?? 'system');
$userId = $_SESSION['user']['id'] ?? null;
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ws-notify.php';
$pdo = getDB();

/** Same table and shape as the db-proxy log, so the stamps show up in the activity log. */
function licenseReportLog(PDO $pdo, $userId, string $email, int $recordId, ?string $reportedAt): void {
    try {
        $pdo->prepare(
            "INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
             VALUES (?, ?, 'update', 'Dienste', ?, ?, ?)"
        )->execute([
            $userId, $email, $recordId,
            $_SERVER['REMOTE_ADDR'] ?? null,
            json_encode(['ReportedAt' => $reportedAt]),
        ]);
    } catch (\Throwable $e) {
        error_log('[license-report] activity log failed: ' . $e->getMessage());
    }
}

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$action = (string)($in['action'] ?? '');

try {
    if ($action === 'mark') {
        $ids = licenseReportIds($in['ids'] ?? null);
        if (!$ids) {
            http_response_code(400);
            die(json_encode(['error' => 'ids required']));
        }
        $marked = licenseReportMark($pdo, $ids, $today, $nowTime, $stamp, $user);
        foreach ($marked as $id) licenseReportLog($pdo, $userId, $user, $id, $stamp);
        if ($marked) wsNotify('update', 'Dienste');
        echo json_encode(['success' => true, 'marked' => $marked, 'reportedAt' => $stamp]);
        exit;
    }

    if ($action === 'unmark') {
        $ids = licenseReportIds([$in['id'] ?? null]);
        if (!$ids) {
            http_response_code(400);
            die(json_encode(['error' => 'id required']));
        }
        $cleared = licenseReportUnmark($pdo, $ids[0], $user);
        if ($cleared) {
            licenseReportLog($pdo, $userId, $user, $ids[0], null);
            wsNotify('update', 'Dienste', $ids[0]);
        }
        echo json_encode(['success' => true, 'id' => $ids[0], 'cleared' => $cleared]);
        exit;
    }
} catch (PDOException $e) {
    // Most likely the columns are missing because the migration has not run yet.
    error_log('[license-report] ' . $e->getMessage());
    http_response_code(500);
    die(json_encode(['error' => 'The reported mark could not be saved']));
}

http_response_code(400);
echo json_encode(['error' => 'Unknown action']);
