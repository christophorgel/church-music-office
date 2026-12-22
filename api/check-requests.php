<?php
/**
 * api/check-requests.php — Ablauf der Check Requests (Logik: check-request-lib.php).
 *
 *   GET  ?action=me                         → { approver: bool, musicDirectorId }
 *   GET  ?action=signature                  → { signature } eigene hinterlegte Unterschrift (UserSignatures)
 *   POST { action: 'submit',    draftId }    → Antragsteller reicht ein
 *   POST { action: 'withdraw',  draftId }    → eingereicht → Entwurf
 *   POST { action: 'approve',   draftId, signature }   → Music Director unterschreibt
 *   POST { action: 'return',    draftId, note }        → zurück an den Antragsteller
 *   POST { action: 'unapprove', draftId }    → Genehmigung zurücknehmen
 * Antwort jeweils { success, draft }.
 *
 * Gruppenleiter (24.10.2026, Logik tsLeader… in timesheets-lib.php): AP-Zettel der Musiker der eigenen Gruppen
 *   GET  ?action=group_sheets                → { sheets: [...] }
 *   POST { action: 'group_request',  sheetId } → an den Music Director weitergeben (Genehmigung in Timesheets)
 *   POST { action: 'group_withdraw', sheetId } → Anforderung zurückziehen
 * Antwort { success, sheet }.
 *
 * Entwürfe, Positionen und Belege selbst laufen über db-proxy bzw. reimbursement-receipts.php;
 * die Rechte dafür stehen in check-request-lib.php (crAcl…).
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['success' => false, 'error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/csrf-helper.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/check-request-lib.php';

$user  = $_SESSION['user'];
$login = (string)($user['email'] ?? '');
session_write_close();

try {
    $pdo = getDB();
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $act = $_GET['action'] ?? '';
        if ($act === 'me') {
            echo json_encode(['success' => true, 'approver' => crIsApprover($pdo, $user), 'musicDirectorId' => crMusicDirectorId($pdo)]);
            exit;
        }
        if ($act === 'group_sheets') {
            require_once __DIR__ . '/timesheets-lib.php';
            echo json_encode(['success' => true, 'sheets' => tsLeaderSheets($pdo, tsConfig($pdo), (int)$user['id'])], JSON_UNESCAPED_UNICODE);
            exit;
        }
        if ($act === 'signature') {   // eigene hinterlegte Unterschrift (dieselbe wie in Timesheets)
            require_once __DIR__ . '/timesheets-lib.php';
            echo json_encode(['success' => true, 'signature' => tsGetSignature($pdo, (int)$user['id'])]);
            exit;
        }
        throw new CheckRequestError('Unknown action');
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') throw new CheckRequestError('Method not allowed', 405);
    CsrfHelper::validateRequest(true);

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    if (in_array($in['action'] ?? '', ['group_request', 'group_withdraw'], true)) {
        require_once __DIR__ . '/timesheets-lib.php';
        $sid = (int)($in['sheetId'] ?? 0);
        if ($sid <= 0) throw new CheckRequestError('sheetId required');
        $sheet = $in['action'] === 'group_request'
            ? tsLeaderRequest($pdo, $sid, (int)$user['id'], $login)
            : tsLeaderWithdraw($pdo, $sid, (int)$user['id'], $login);
        wsNotify('update', 'Timesheets', $sid);
        echo json_encode(['success' => true, 'sheet' => $sheet], JSON_UNESCAPED_UNICODE);
        exit;
    }
    $id = (int)($in['draftId'] ?? 0);
    if ($id <= 0) throw new CheckRequestError('draftId required');
    $draft = match ($in['action'] ?? '') {
        'submit'    => crSubmit($pdo, $id, $user, $login),
        'withdraw'  => crWithdraw($pdo, $id, $user, $login),
        'approve'   => crApprove($pdo, $id, $user, $in['signature'] ?? null, $login),
        'return'    => crReturn($pdo, $id, $user, (string)($in['note'] ?? ''), $login),
        'unapprove' => crUnapprove($pdo, $id, $user, $login),
        default     => throw new CheckRequestError('Unknown action'),
    };

    try {
        $pdo->prepare("INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
                       VALUES (?, ?, ?, 'ReimbursementDrafts', ?, ?, ?)")
            ->execute([$user['id'] ?? null, $login, 'check_' . $in['action'], $id,
                       $_SERVER['REMOTE_ADDR'] ?? null, json_encode(['status' => $draft['Status']])]);
    } catch (Throwable $e) { /* Log darf den Ablauf nicht kippen */ }

    wsNotify('update', 'ReimbursementDrafts', $id);
    unset($draft['SupervisorSignature']);   // Bild nicht bei jeder Antwort mitschicken (liegt am Datensatz)
    echo json_encode(['success' => true, 'draft' => $draft], JSON_UNESCAPED_UNICODE);
} catch (CheckRequestError $e) {
    http_response_code($e->http);
    echo json_encode(['success' => false, 'error' => $e->getMessage()]);
} catch (TimesheetError $e) {   // Unterschrift (tsSignatureForAction)
    http_response_code($e->http ?? 400);
    echo json_encode(['success' => false, 'error' => $e->getMessage()]);
} catch (Throwable $e) {
    error_log('[check-requests] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['success' => false, 'error' => 'Server error']);
}
