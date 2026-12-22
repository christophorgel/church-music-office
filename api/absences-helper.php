<?php
/**
 * api/absences-helper.php
 *
 * - authorizeAbsencesRequest(): enforces role-based access on the Absences table.
 *   Admins: full CRUD.
 *   Non-admins: may only POST a pending request for their OWN BenutzerID.
 *
 * - sendAbsenceRequestEmail(): notifies the admin about a new pending request,
 *   server-side via the configured Make.com webhook. Fails softly and logs.
 */

function isAbsencesTable(?string $table): bool {
    return $table !== null && strtolower($table) === 'absences';
}

function getSessionUserId(): int {
    return (int)($_SESSION['user']['id'] ?? 0);
}

function isSessionAdmin(): bool {
    return !empty($_SESSION['user']['permissions']['Admin']);
}

/**
 * Hard-block unauthorized Absences operations.
 *
 * @param string $method HTTP method
 * @param array|null $fields Parsed JSON fields payload (for POST/PUT)
 * @param int|null $id Record id (for PUT/DELETE)
 */
function authorizeAbsencesRequest(string $method, ?array $fields, $id): void {
    if (isSessionAdmin()) return;

    $userId = getSessionUserId();

    if ($method === 'POST') {
        $bid = (int)($fields['BenutzerID'] ?? 0);
        if ($bid === 0 || $bid !== $userId) {
            http_response_code(403);
            die(json_encode([
                'error' => 'Forbidden: absence requests must use your own user id',
                'code' => 'ABSENCE_WRONG_USER'
            ]));
        }
        $status = strtolower((string)($fields['Status'] ?? ''));
        if ($status !== 'pending') {
            http_response_code(403);
            die(json_encode([
                'error' => 'Forbidden: non-admins may only create pending requests',
                'code' => 'ABSENCE_BAD_STATUS'
            ]));
        }
        return;
    }

    if ($method === 'PUT' || $method === 'DELETE') {
        http_response_code(403);
        die(json_encode([
            'error' => 'Forbidden: only admins may modify or delete absence records',
            'code' => 'ABSENCE_ADMIN_ONLY'
        ]));
    }
}

/**
 * Send a notification email to the admin for a newly created pending absence.
 * Silent on success (logs), silent on failure (logs + returns false).
 */
function sendAbsenceRequestEmail(PDO $pdo, int $benutzerId, int $diensteId, string $grund): bool {
    try {
        require_once __DIR__ . '/env-loader.php';
        require_once __DIR__ . '/config-helper.php';

        $cfg = AppConfig::instance();
        $adminEmail = $cfg->get('admin_email', '');
        if (!$adminEmail) {
            logAbsenceEmail("skip: missing admin_email");
            return false;
        }

        $user = $pdo->prepare("SELECT Vorname, Nachname, Email FROM Benutzer WHERE id = ?");
        $user->execute([$benutzerId]);
        $u = $user->fetch(PDO::FETCH_ASSOC) ?: [];
        $userName = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? '')) ?: 'Section Leader';

        $svc = $pdo->prepare("SELECT Datum, Uhrzeit, Feast, Auswahl FROM Dienste WHERE id = ?");
        $svc->execute([$diensteId]);
        $s = $svc->fetch(PDO::FETCH_ASSOC) ?: [];
        $feast = $s['Feast'] ?? 'Service';
        $datum = $s['Datum'] ?? '';
        $zeit  = $s['Uhrzeit'] ?? '';

        $dateStr = church_format_day($datum, 'l, F j, Y') ?: $datum;
        $timeStr = $zeit;
        if ($zeit && preg_match('/^(\d{2}):(\d{2})/', $zeit, $mm)) {
            $h = (int)$mm[1]; $m = (int)$mm[2];
            $ampm = $h >= 12 ? 'PM' : 'AM';
            $h12 = $h % 12; if ($h12 === 0) $h12 = 12;
            $timeStr = sprintf('%d:%02d %s', $h12, $m, $ampm);
        }

        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $subject = "Absence Request: $userName — $feast ($dateStr)";
        $html = "<p><strong>" . $esc($userName) . "</strong> has requested an absence for:</p>"
              . "<ul>"
              . "<li><strong>Service:</strong> " . $esc($feast) . "</li>"
              . "<li><strong>Date:</strong> " . $esc($dateStr) . "</li>"
              . "<li><strong>Time:</strong> " . $esc($timeStr) . "</li>"
              . "<li><strong>Reason:</strong> " . $esc($grund ?: '—') . "</li>"
              . "</ul>"
              . "<p>Please log in to approve or deny this request.</p>";
        $text = "$userName requests absence for $feast on $dateStr at $timeStr. Reason: " . ($grund ?: '—');

        require_once __DIR__ . '/mail-helper.php';
        $res = sendChurchMail([$adminEmail], $subject, $html, $text);
        if (empty($res['ok'])) {
            logAbsenceEmail("fail: " . ($res['error'] ?? '?') . " to=$adminEmail");
            return false;
        }
        logAbsenceEmail("ok: provider=" . churchMailProvider() . " to=$adminEmail user=$userName svc=$diensteId");
        return true;

    } catch (\Throwable $e) {
        logAbsenceEmail("exception: " . $e->getMessage());
        return false;
    }
}

/**
 * Send decision email to the Section Leader when their absence is approved/denied.
 */
function sendAbsenceDecisionEmail(PDO $pdo, int $absenceId, string $decision): bool {
    try {
        $decision = strtolower($decision);
        if ($decision !== 'approved' && $decision !== 'denied') return false;

        $abs = $pdo->prepare("SELECT BenutzerID, DiensteID, Grund FROM Absences WHERE id = ?");
        $abs->execute([$absenceId]);
        $a = $abs->fetch(PDO::FETCH_ASSOC);
        if (!$a) return false;

        $user = $pdo->prepare("SELECT Vorname, Nachname, Email FROM Benutzer WHERE id = ?");
        $user->execute([(int)$a['BenutzerID']]);
        $u = $user->fetch(PDO::FETCH_ASSOC) ?: [];
        $userEmail = $u['Email'] ?? '';
        if (!$userEmail) return false;
        $userName = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? '')) ?: 'Section Leader';

        $svc = $pdo->prepare("SELECT Datum, Uhrzeit, Feast FROM Dienste WHERE id = ?");
        $svc->execute([(int)$a['DiensteID']]);
        $s = $svc->fetch(PDO::FETCH_ASSOC) ?: [];
        $feast = $s['Feast'] ?? 'Service';
        $datum = $s['Datum'] ?? '';
        $zeit  = $s['Uhrzeit'] ?? '';

        $dateStr = church_format_day($datum, 'l, F j, Y') ?: $datum;
        $timeStr = $zeit;
        if ($zeit && preg_match('/^(\d{2}):(\d{2})/', $zeit, $mm)) {
            $h = (int)$mm[1]; $m = (int)$mm[2];
            $ampm = $h >= 12 ? 'PM' : 'AM';
            $h12 = $h % 12; if ($h12 === 0) $h12 = 12;
            $timeStr = sprintf('%d:%02d %s', $h12, $m, $ampm);
        }

        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $verb = $decision === 'approved' ? 'approved' : 'denied';
        $subject = "Absence Request $verb: $feast ($dateStr)";
        $html = "<p>Hi " . $esc($userName) . ",</p>"
              . "<p>Your absence request has been <strong>" . $esc($verb) . "</strong>:</p>"
              . "<ul>"
              . "<li><strong>Service:</strong> " . $esc($feast) . "</li>"
              . "<li><strong>Date:</strong> " . $esc($dateStr) . "</li>"
              . "<li><strong>Time:</strong> " . $esc($timeStr) . "</li>"
              . "</ul>";
        $text = "Your absence request for $feast on $dateStr at $timeStr has been $verb.";

        require_once __DIR__ . '/mail-helper.php';
        $res = sendChurchMail([$userEmail], $subject, $html, $text);
        if (empty($res['ok'])) {
            logAbsenceEmail("decision fail: " . ($res['error'] ?? '?') . " to=$userEmail");
            return false;
        }
        logAbsenceEmail("decision ok: $verb → $userEmail abs=$absenceId provider=" . churchMailProvider());
        return true;

    } catch (\Throwable $e) {
        logAbsenceEmail("decision exception: " . $e->getMessage());
        return false;
    }
}

function logAbsenceEmail(string $msg): void {
    $dir = __DIR__ . '/../logs';
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    @file_put_contents("$dir/absence-email.log", church_log_stamp() . " $msg\n", FILE_APPEND);
}

