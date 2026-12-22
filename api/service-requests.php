<?php
/**
 * api/service-requests.php — Anfragen an Kantoren/Organisten je Gottesdienst (seit 30.09.2026).
 * Vor allem Hochzeiten und Beerdigungen: wer wurde gefragt, wer hat abgesagt, wer zugesagt.
 *
 * GET  ?action=list[&from=YYYY-MM-DD]               → alle Anfragen ab Datum (Standard: vor 60 Tagen)
 * POST {action:'set', serviceId, userId, role, status|null, note?}   → Status setzen (null = Eintrag löschen)
 * POST {action:'send', serviceId, role, userIds[], message?}         → persönliche Anfrage-Mails mit
 *       „Yes, I can" / „Sorry, I can't" (api/service-request-respond.php); Status → asked
 *
 * Rechte: Admin oder Services. Mails gehen über churchMailClient (Testmodus, Familien-Kopie gelten).
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
$perms = $_SESSION['user']['permissions'] ?? [];
if (empty($perms['Admin']) && empty($perms['Services'])) { http_response_code(403); die(json_encode(['error' => 'Not allowed'])); }
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/env-loader.php';
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST') { require_once __DIR__ . '/csrf-helper.php'; CsrfHelper::validateRequest(true); }
$uidSelf = (int)($_SESSION['user']['id'] ?? 0);
$login = mb_substr((string)($_SESSION['user']['email'] ?? 'user'), 0, 64);
session_write_close();
$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

const SR_ROLES = ['cantor', 'organist', 'singer'];   // singer = Zusatzsänger bei Sondermessen (seit 31.10.2026)
const SR_STATUS = ['asked', 'declined', 'accepted'];

function srOut($d, int $code = 200): never { http_response_code($code); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function srFail(string $m, int $code = 400): never { srOut(['error' => $m], $code); }

/** Gottesdienst für Mails: Art, Datum, Uhrzeit, Anlass. */
function srService(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, Feast FROM Dienste WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: srFail('Service not found', 404);
}

function srKind(array $s): string {
    return ritualByServiceType((int)$s['Auswahl'])['tag'] ?? ((int)$s['Auswahl'] === 1 ? 'Mass' : 'service');
}

function srWhen(array $s): string {
    $d = church_format_day((string)$s['Datum'], 'l, F j, Y');
    $t = preg_match('/^(\d{1,2}):(\d{2})/', (string)$s['Uhrzeit'], $m) ? church_format_clock("$m[1]:$m[2]") : '';
    return $d . ($t ? " at $t" : '');
}

try {
    if ($method === 'GET') {
        $from = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['from'] ?? '')) ? $_GET['from'] : church_today('-60 days');
        $st = $pdo->prepare("SELECT r.id, r.DiensteID, r.BenutzerID, r.Role, r.Status, r.Note, r.AskedAt, r.RespondedAt, r.RespondedVia
                               FROM ServiceRequests r JOIN Dienste d ON d.id = r.DiensteID WHERE d.Datum >= ?");
        $st->execute([$from]);
        srOut(['requests' => $st->fetchAll(PDO::FETCH_ASSOC)]);
    }

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $sid = (int)($in['serviceId'] ?? 0);
    $role = (string)($in['role'] ?? '');
    if (!in_array($role, SR_ROLES, true)) srFail('Invalid role');
    $svc = srService($pdo, $sid);

    if ($action === 'set') {
        $uid = (int)($in['userId'] ?? 0);
        if ($uid <= 0) srFail('Invalid person');
        $status = $in['status'] ?? null;
        if ($status === null || $status === '') {
            $pdo->prepare("DELETE FROM ServiceRequests WHERE DiensteID = ? AND BenutzerID = ? AND Role = ?")->execute([$sid, $uid, $role]);
            srOut(['ok' => true]);
        }
        if (!in_array($status, SR_STATUS, true)) srFail('Invalid status');
        $note = mb_substr(trim((string)($in['note'] ?? '')), 0, 255) ?: null;
        $pdo->prepare("INSERT INTO ServiceRequests (DiensteID, BenutzerID, Role, Status, Note, AskedAt, RespondedAt, RespondedVia, created_at, created_by)
                       VALUES (?, ?, ?, ?, ?, NOW(), IF(? = 'asked', NULL, NOW()), IF(? = 'asked', NULL, 'manual'), NOW(), ?)
                       ON DUPLICATE KEY UPDATE Status = VALUES(Status), Note = VALUES(Note),
                           RespondedAt = IF(VALUES(Status) = 'asked', NULL, NOW()), RespondedVia = IF(VALUES(Status) = 'asked', NULL, 'manual'),
                           modified_at = NOW(), modified_by = ?")
            ->execute([$sid, $uid, $role, $status, $note, $status, $status, $login, $login]);
        srOut(['ok' => true]);
    }

    if ($action === 'send') {
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)($in['userIds'] ?? [])))));
        if (!$ids) srFail('Please choose at least one person');
        if (count($ids) > 30) srFail('Too many recipients');
        if ($svc['Datum'] < church_today()) srFail('This service is in the past');
        $in2 = implode(',', array_fill(0, count($ids), '?'));
        $st = $pdo->prepare("SELECT id, Vorname, Nachname, Email FROM Benutzer WHERE id IN ($in2)");
        $st->execute($ids);
        $people = $st->fetchAll(PDO::FETCH_ASSOC);

        require_once __DIR__ . '/mail-helper.php';
        require_once __DIR__ . '/email-signature-lib.php';
        // Anfragen schreibt die Person selbst → eigenes Google-Konto oder Standardkonto (user-gmail.php)
        require_once __DIR__ . '/user-gmail.php';
        if (!user_gmail_status($pdo, $uidSelf)['canSend']) srFail(USER_GMAIL_NOT_CONNECTED, 403);
        $sig = esForUser($pdo, $uidSelf);
        $kind = srKind($svc);
        $when = srWhen($svc);
        $church = function_exists('church_identity') ? church_identity()['full'] : '';
        $base = function_exists('church_identity') ? rtrim(church_identity()['url'], '/') : '';
        $what = $role === 'organist' ? 'play the organ' : ($role === 'singer' ? 'sing with the choir' : 'cantor');
        $occasion = $kind === 'service' ? 'a service' : "a $kind";
        $extra = trim((string)($in['message'] ?? ''));
        // Eigener Text aus dem Formular (Klick auf den Namen) — sonst die Standard-Formulierung
        $customBody = trim((string)($in['body'] ?? ''));
        $customSubject = mb_substr(trim((string)($in['subject'] ?? '')), 0, 200);
        $withButtons = !array_key_exists('buttons', $in) || !empty($in['buttons']);
        $e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $subject = 'Request: ' . ($role === 'organist' ? 'Organist' : ($role === 'singer' ? 'Singer' : 'Cantor')) . ' for ' . ($kind === 'service' ? 'a service' : ucfirst($kind)) . ' – ' . church_format_day((string)$svc['Datum'], 'D, M j')
                 . (preg_match('/^(\d{1,2}):(\d{2})/', (string)$svc['Uhrzeit'], $m) ? ', ' . church_format_clock("$m[1]:$m[2]") : '');

        $upsert = $pdo->prepare("INSERT INTO ServiceRequests (DiensteID, BenutzerID, Role, Status, TokenHash, AskedAt, created_at, created_by)
                                 VALUES (?, ?, ?, 'asked', ?, NOW(), NOW(), ?)
                                 ON DUPLICATE KEY UPDATE Status = 'asked', TokenHash = VALUES(TokenHash), AskedAt = NOW(), RespondedAt = NULL, RespondedVia = NULL, Note = NULL,
                                     modified_at = NOW(), modified_by = VALUES(created_by)");
        $sent = 0; $skipped = [];
        foreach ($people as $p) {
            $name = trim($p['Vorname'] . ' ' . $p['Nachname']);
            if (!filter_var(trim((string)$p['Email']), FILTER_VALIDATE_EMAIL)) { $skipped[] = "$name (no email)"; continue; }
            $token = bin2hex(random_bytes(24));
            $upsert->execute([$sid, (int)$p['id'], $role, hash('sha256', $token), $login]);
            $yes = "$base/api/service-request-respond.php?k=$token&a=yes";
            $no = "$base/api/service-request-respond.php?k=$token&a=no";
            $btn = fn($href, $label, $bg) => '<a href="' . $e($href) . '" style="display:inline-block;padding:10px 18px;margin:0 8px 8px 0;background:' . $bg . ';color:#fff;text-decoration:none;border-radius:6px;font-weight:600">' . $e($label) . '</a>';
            $buttons = $withButtons ? '<p style="margin:18px 0">' . $btn($yes, 'Yes, I can', '#15803d') . $btn($no, "Sorry, I can't", '#b91c1c') . '</p>'
                . '<p style="font-size:12px;color:#64748b">Just click one of the buttons — your answer goes straight to the music office.</p>' : '';
            if ($customBody !== '') {
                // {first} = Vorname — eine Mail an mehrere Zusatzsänger auf einmal (seit 31.10.2026)
                $body1 = str_replace('{first}', (string)($p['Vorname'] ?: $name), $customBody);
                $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br($e($body1)) . $buttons . ($sig ? $sig['html'] : '') . '</div>';
                $text = $body1 . ($withButtons ? "\n\nYes, I can: $yes\nSorry, I can't: $no" : '') . ($sig ? "\n\n" . $sig['text'] : '');
                $res = sendChurchMail([trim($p['Email'])], $customSubject !== '' ? $customSubject : $subject, $html, $text, ['asUser' => $uidSelf]);
                if (!empty($res['ok'])) $sent++; else $skipped[] = "$name (" . ($res['error'] ?? 'mail failed') . ')';
                continue;
            }
            $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">'
                . '<p>Dear ' . $e($p['Vorname'] ?: $name) . ',</p>'
                . '<p>would you be available to ' . $e($what) . ' for ' . $e($occasion) . ' on <strong>' . $e($when) . '</strong>' . ($church ? ' at ' . $e($church) : '') . '?</p>'
                . ($extra !== '' ? '<p>' . nl2br($e($extra)) . '</p>' : '')
                . $buttons . ($sig ? $sig['html'] : '') . '</div>';
            $text = "Dear " . ($p['Vorname'] ?: $name) . ",\n\nwould you be available to $what for $occasion on $when" . ($church ? " at $church" : '') . "?\n\n"
                . ($extra !== '' ? "$extra\n\n" : '') . "Yes, I can: $yes\nSorry, I can't: $no\n" . ($sig ? "\n" . $sig['text'] : '');
            $res = sendChurchMail([trim($p['Email'])], $subject, $html, $text, ['asUser' => $uidSelf]);
            if (!empty($res['ok'])) $sent++; else $skipped[] = "$name (" . ($res['error'] ?? 'mail failed') . ')';
        }
        srOut(['ok' => true, 'sent' => $sent, 'skipped' => $skipped]);
    }
    srFail('Unknown action');
} catch (Throwable $e) {
    error_log('[service-requests] ' . $e->getMessage());
    srFail('Server error: ' . $e->getMessage(), 500);
}
