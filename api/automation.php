<?php
/**
 * api/automation.php — Verwaltung der Automations-Entwürfe (Admin only).
 *
 *   GET  ?action=list[&status=draft|sent|dismissed|all] → Entwürfe inkl. ChoirName/Service-Infos
 *                                            (One & Done: SendTo = To, BccCount = Empfänger im Bcc)
 *   GET  ?action=settings                  → Toggles + Stil-Beispiele + Director-Name
 *   POST {action:'run'}                    → Cron-Lauf als Hintergrund-Job → { ok, job }
 *                                            (ohne fastcgi_finish_request: synchron → { ok, result })
 *   POST {action:'run_status', job}        → { status: running|done|error, result?, error? }
 *   POST {action:'approve', id[, subject, body_html]} → Entwurf versenden + status=sent (nur Status draft, sonst 409)
 *   POST {action:'dismiss', id}            → status=dismissed (nur Status draft, sonst 409)
 *   POST {action:'update', id, subject, body_html}  → Entwurf bearbeiten (nur Status draft, sonst 409)
 *   POST {action:'regenerate', id}         → KI-Text neu erzeugen (nur choir_thanks, nur draft)
 *   POST {action:'save_settings', ...}     → Toggles/Stil/Name speichern (AppConfig)
 *   GET  ?action=payroll_preview[&text=0]  → Payroll-Erinnerung: nächster Versand, Empfänger, Beispiel (payroll-reminder-lib.php)
 *   POST {action:'payroll_settings', enabled?, days_before?} → automatischen Versand freischalten
 *   POST {action:'payroll_test'}           → Beispiel-Mail nur an die eigene Adresse
 *   POST {action:'send_template_test', subject, body_html} → Test-Mail einer E-Mail-Vorlage
 *                                            AUSSCHLIESSLICH an die eigene Adresse des angemeldeten Admins
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) { http_response_code(403); die(json_encode(['error' => 'Origin not allowed'])); }
handlePreflight();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
// Admin-Flag kann je nach Login-Shape variieren — beide prüfen
$isAdmin = !empty($_SESSION['user']['permissions']['Admin']) || !empty($_SESSION['user']['Admin']);
if (!$isAdmin) { http_response_code(403); die(json_encode(['error' => 'admin only'])); }

require_once __DIR__ . '/automation-lib.php';
$pdo = getDB();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

const AUTO_JOB_DIR = __DIR__ . '/../uploads/automation-jobs';   // uploads/.htaccess: Require all denied

/** AppConfig-Wert schreiben (Key ist NICHT unique → manuell SELECT-then-UPDATE/INSERT). */
function autoCfgSet(PDO $pdo, string $key, string $value): void {
    $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'automation');
    $st = $pdo->prepare("SELECT id FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    $id = $st->fetchColumn();
    if ($id) {
        $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$value, (string)$by, $id]);
    } else {
        $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`, Type, Category, created_at, created_by) VALUES (?,?,?,?,NOW(),?)")
            ->execute([$key, $value, 'string', 'automation', (string)$by]);
    }
}

function autoJsonFail(int $code, string $error): never {
    http_response_code($code);
    die(json_encode(['error' => $error]));
}

/**
 * Entwurfs-HTML auf eine kleine Tag-Allowlist reduzieren (p, br, strong, em, ul, ol, li, a[href]).
 * b/i werden zu strong/em, unbekannte Tags ausgepackt (Text bleibt), script/style samt Inhalt entfernt.
 * Spiegelt sanitizeBasicHtml() in modules/Settings/SettingsAutomation.js.
 */
function autoSanitizeHtml(string $html): string {
    if (trim($html) === '') return '';
    $doc = new DOMDocument();
    $prev = libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="UTF-8"><div id="__root">' . $html . '</div>', LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    $root = $doc->getElementById('__root');
    if (!$root) return htmlspecialchars(strip_tags($html));
    $allowed = ['p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'a'];
    $rename = ['b' => 'strong', 'i' => 'em'];
    $drop = ['script', 'style', 'iframe', 'object', 'embed', 'template', 'head', 'title', 'meta', 'link'];
    $walk = function (DOMNode $node) use (&$walk, $doc, $allowed, $rename, $drop) {
        foreach (iterator_to_array($node->childNodes) as $child) {
            if ($child instanceof DOMElement) {
                $tag = strtolower($child->tagName);
                if (in_array($tag, $drop, true)) { $node->removeChild($child); continue; }
                $walk($child);
                if (isset($rename[$tag])) {
                    $new = $doc->createElement($rename[$tag]);
                    while ($child->firstChild) $new->appendChild($child->firstChild);
                    $node->replaceChild($new, $child);
                    continue;
                }
                if (!in_array($tag, $allowed, true)) {
                    while ($child->firstChild) $node->insertBefore($child->firstChild, $child);
                    $node->removeChild($child);
                    continue;
                }
                $href = $tag === 'a' ? trim($child->getAttribute('href')) : '';
                foreach (iterator_to_array($child->attributes) as $attr) $child->removeAttribute($attr->name);
                if ($tag === 'a' && preg_match('#^(https?:|mailto:)#i', $href)) $child->setAttribute('href', $href);
            } elseif ($child->nodeType === XML_COMMENT_NODE) {
                $node->removeChild($child);
            }
        }
    };
    $walk($root);
    $out = '';
    foreach ($root->childNodes as $c) $out .= $doc->saveHTML($c);
    return $out;
}

/* ── Hintergrund-Job für „Check for new drafts now" (Muster aus archive-import.php aiStartJob) ── */

function autoJobPath(string $job): ?string {
    if (!preg_match('/^[a-f0-9]{32}$/', $job)) return null;
    return AUTO_JOB_DIR . '/run_' . $job . '.json';
}

function autoJobWrite(string $path, array $data): void {
    $tmp = $path . '.tmp';
    @file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_UNICODE));
    @rename($tmp, $path);   // atomar — der Status-Abruf liest nie eine halbe Datei
}

/** Job-Dateien älter als einen Tag entfernen. */
function autoJobCleanup(): void {
    foreach (glob(AUTO_JOB_DIR . '/run_*.json') ?: [] as $f) {
        if (@filemtime($f) < time() - 86400) @unlink($f);
    }
}

try {
    if ($method === 'GET') {
        session_write_close();
        $action = $_GET['action'] ?? 'list';
        if ($action === 'settings') {
            echo json_encode(['settings' => [
                'choir_thanks_enabled' => autoBool('automation_choir_thanks_enabled', true),
                'rehearsal_reminder_enabled' => autoBool('automation_rehearsal_reminder_enabled', true),
                'oneanddone_enabled' => autoBool('automation_oneanddone_enabled', true),
                'director_name' => autoCfg('automation_director_name', 'Christoph'),
                'style_examples' => autoCfg('automation_style_examples', ''),
            ]]);
            exit;
        }
        // Payroll-Erinnerung: nächster Versand, Empfänger, Beispiel-Mail (KI-Text frisch erzeugt)
        if ($action === 'payroll_preview') {
            require_once __DIR__ . '/payroll-reminder-lib.php';
            echo json_encode(prPreview($pdo, null, ($_GET['text'] ?? '1') !== '0'), JSON_UNESCAPED_UNICODE);
            exit;
        }
        // list — Status-Filter (draft|sent|dismissed), 'all' = alle
        $status = preg_replace('/[^a-z]/', '', strtolower($_GET['status'] ?? 'draft'));
        if (!in_array($status, ['draft', 'sent', 'dismissed', 'all'], true)) $status = 'draft';
        $where = $status !== 'all' ? 'WHERE a.Status = ?' : '';
        $order = $status === 'sent' ? 'a.sent_at DESC, a.id DESC'
               : ($status === 'draft' ? 'a.TriggerDate DESC, a.id DESC' : 'COALESCE(a.modified_at, a.created_at) DESC, a.id DESC');
        $st = $pdo->prepare(
            "SELECT a.*, c.Name AS ChoirName, s.Datum AS ServiceDate, s.Uhrzeit AS ServiceTime, s.Feast AS ServiceFeast
             FROM AutomationDrafts a
             LEFT JOIN Choirs c ON c.id = a.ChoirID
             LEFT JOIN Dienste s ON s.id = a.DienstID
             $where ORDER BY $order LIMIT 200");
        $st->execute($status !== 'all' ? [$status] : []);
        $sendTo = null;
        $rows = array_map(function ($r) use ($pdo, &$sendTo) {
            $r['Recipients'] = json_decode($r['Recipients'] ?? '[]', true) ?: [];
            // Wer im To stehen wird — nur für offene Entwürfe; was verschickt wurde, steht im Mail-Protokoll.
            if ($r['Type'] === 'oneanddone_invite' && $r['Status'] === 'draft') {
                $r['SendTo'] = $sendTo ??= autoOneAndDoneSendTo($pdo);
                $r['BccCount'] = count(autoOneAndDoneEnvelope(array_column($r['Recipients'], 'email'), array_column($r['SendTo'], 'email'))['bcc']);
            }
            unset($r['BodyText']);
            return $r;
        }, $st->fetchAll(PDO::FETCH_ASSOC));
        echo json_encode(['drafts' => $rows]);
        exit;
    }

    // POST
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
    $sessionUid = (int)($_SESSION['user']['id'] ?? 0);
    $sessionEmail = trim((string)($_SESSION['user']['email'] ?? ''));
    session_write_close();
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = $in['action'] ?? '';
    $id = (int)($in['id'] ?? 0);

    if ($action === 'run') {
        if (!is_dir(AUTO_JOB_DIR)) @mkdir(AUTO_JOB_DIR, 0775, true);
        // Nur ein Lauf gleichzeitig (Doppelklick / zwei Tabs) — Lock hält der Job-Prozess bis zum Ende.
        $lock = @fopen(AUTO_JOB_DIR . '/run.lock', 'c');
        if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) autoJsonFail(409, 'A check is already running.');

        if (!function_exists('fastcgi_finish_request')) {
            echo json_encode(['ok' => true, 'result' => automationRun($pdo)]);
            exit;
        }
        autoJobCleanup();
        $job = bin2hex(random_bytes(16));
        $path = autoJobPath($job);
        autoJobWrite($path, ['status' => 'running', 'user' => $sessionUid, 'started' => time(), 'updated' => time()]);
        echo json_encode(['ok' => true, 'job' => $job]);
        fastcgi_finish_request();       // Antwort ist raus — ab hier läuft der Lauf im Hintergrund (Proxy kappt nach 60 s)
        ignore_user_abort(true);
        @set_time_limit(0);
        try {
            $res = automationRun($pdo);
            autoJobWrite($path, ['status' => 'done', 'user' => $sessionUid, 'result' => $res, 'updated' => time()]);
        } catch (\Throwable $e) {
            error_log('[automation] run job: ' . $e->getMessage());
            autoJobWrite($path, ['status' => 'error', 'user' => $sessionUid, 'error' => 'Check failed: ' . $e->getMessage(), 'updated' => time()]);
        }
        flock($lock, LOCK_UN);
        exit;
    }

    if ($action === 'run_status') {
        $path = autoJobPath((string)($in['job'] ?? ''));
        $d = ($path && is_file($path)) ? json_decode((string)@file_get_contents($path), true) : null;
        if (!is_array($d) || (int)($d['user'] ?? -1) !== $sessionUid) autoJsonFail(404, 'Job not found');
        // Worker weg (z. B. Neustart)? Ohne Lebenszeichen seit 10 Minuten aufgeben.
        if (($d['status'] ?? '') === 'running' && time() - (int)($d['updated'] ?? 0) > 600) {
            $d = ['status' => 'error', 'error' => 'The check stopped unexpectedly — please try again.'];
        }
        unset($d['user']);
        echo json_encode($d);
        exit;
    }

    // Payroll-Erinnerung freischalten / Tage vorher (bewusst eigener Schalter, nicht in save_settings)
    if ($action === 'payroll_settings') {
        if (array_key_exists('enabled', $in)) autoCfgSet($pdo, 'automation_payroll_reminder_enabled', !empty($in['enabled']) ? '1' : '0');
        if (array_key_exists('days_before', $in)) autoCfgSet($pdo, 'automation_payroll_reminder_days_before', (string)max(0, min(6, (int)$in['days_before'])));
        echo json_encode(['ok' => true]);
        exit;
    }
    // Beispiel der nächsten Payroll-Erinnerung NUR an die eigene Adresse
    if ($action === 'payroll_test') {
        if (!filter_var($sessionEmail, FILTER_VALIDATE_EMAIL)) autoJsonFail(422, 'Your user account has no valid email address.');
        require_once __DIR__ . '/payroll-reminder-lib.php';
        $r = prSendTest($pdo, $sessionEmail, (string)($_SESSION['user']['vorname'] ?? ''));
        if (empty($r['ok'])) autoJsonFail(502, 'Sending failed: ' . ($r['error'] ?? 'unknown'));
        echo json_encode(['ok' => true, 'to' => $sessionEmail]);
        exit;
    }
    if ($action === 'save_settings') {
        foreach ([
            'automation_choir_thanks_enabled' => !empty($in['choir_thanks_enabled']) ? '1' : '0',
            'automation_rehearsal_reminder_enabled' => !empty($in['rehearsal_reminder_enabled']) ? '1' : '0',
            'automation_oneanddone_enabled' => !empty($in['oneanddone_enabled']) ? '1' : '0',
            'automation_director_name' => (string)($in['director_name'] ?? 'Christoph'),
            'automation_style_examples' => (string)($in['style_examples'] ?? ''),
        ] as $k => $v) autoCfgSet($pdo, $k, $v);
        echo json_encode(['ok' => true]);
        exit;
    }

    // Test-Mail einer E-Mail-Vorlage (Settings → Email Templates). Empfänger ist IMMER die
    // Session-Adresse des Admins — keine Empfänger aus dem Request, keine weiteren Seiteneffekte.
    if ($action === 'send_template_test') {
        if (!filter_var($sessionEmail, FILTER_VALIDATE_EMAIL)) autoJsonFail(422, 'Your user account has no valid email address.');
        $subject = trim((string)($in['subject'] ?? ''));
        $html = (string)($in['body_html'] ?? '');
        if ($subject === '' || trim(strip_tags($html)) === '') autoJsonFail(400, 'Subject and body are required.');
        require_once __DIR__ . '/mail-helper.php';
        $res = sendChurchMail([$sessionEmail], '[Test] ' . mb_substr($subject, 0, 240), $html, autoHtmlToText($html));
        if (!$res['ok']) autoJsonFail(502, 'Sending failed: ' . ($res['error'] ?? 'unknown'));
        echo json_encode(['ok' => true, 'sent_to' => $sessionEmail]);
        exit;
    }

    if ($id <= 0) { http_response_code(400); echo json_encode(['error' => 'id required']); exit; }
    $st = $pdo->prepare("SELECT * FROM AutomationDrafts WHERE id = ? LIMIT 1");
    $st->execute([$id]);
    $draft = $st->fetch(PDO::FETCH_ASSOC);
    if (!$draft) { http_response_code(404); echo json_encode(['error' => 'Draft not found']); exit; }

    /** 409, wenn der Entwurf inzwischen nicht mehr offen ist (gesendet/verworfen in anderem Tab). */
    $requireDraft = function (?string $status = null) use ($draft) {
        $s = $status ?? (string)$draft['Status'];
        if ($s !== 'draft') autoJsonFail(409, $s === 'sent' ? 'This draft has already been sent.' : 'This draft is no longer open (' . $s . ').');
    };
    /** Nach UPDATE … AND Status='draft' ohne Treffer: aktuellen Status nachlesen (rowCount 0 auch bei identischem Inhalt). */
    $currentStatus = function () use ($pdo, $id): string {
        $s = $pdo->prepare("SELECT Status FROM AutomationDrafts WHERE id = ?");
        $s->execute([$id]);
        return (string)$s->fetchColumn();
    };

    if ($action === 'dismiss') {
        $u = $pdo->prepare("UPDATE AutomationDrafts SET Status='dismissed', modified_at=NOW() WHERE id=? AND Status='draft'");
        $u->execute([$id]);
        if ($u->rowCount() === 0) $requireDraft($currentStatus());
        echo json_encode(['ok' => true]);
        exit;
    }

    if ($action === 'update') {
        $html = autoSanitizeHtml((string)($in['body_html'] ?? $draft['BodyHtml']));
        $u = $pdo->prepare("UPDATE AutomationDrafts SET Subject=?, BodyHtml=?, BodyText=?, modified_at=NOW() WHERE id=? AND Status='draft'");
        $u->execute([mb_substr((string)($in['subject'] ?? $draft['Subject']), 0, 255), $html, autoHtmlToText($html), $id]);
        if ($u->rowCount() === 0) $requireDraft($currentStatus());
        echo json_encode(['ok' => true, 'body_html' => $html]);
        exit;
    }

    if ($action === 'regenerate') {
        $requireDraft();
        if ($draft['Type'] !== 'choir_thanks') { http_response_code(422); echo json_encode(['error' => 'only choir_thanks can be regenerated']); exit; }
        $choir = autoGetChoir($pdo, (int)$draft['ChoirID']);
        $rehStmt = $pdo->prepare("SELECT id, Datum, Uhrzeit FROM Dienste WHERE id=?"); $rehStmt->execute([(int)$draft['DienstID']]);
        $reh = $rehStmt->fetch(PDO::FETCH_ASSOC) ?: ['Datum' => $draft['TriggerDate']];
        $next = autoNextServiceForChoir($pdo, (int)$draft['ChoirID'], church_today());
        $mail = autoGenChoirThanks($choir ?: ['Name' => 'Choir'], $reh, $next);
        $u = $pdo->prepare("UPDATE AutomationDrafts SET Subject=?, BodyHtml=?, BodyText=?, modified_at=NOW() WHERE id=? AND Status='draft'");
        $u->execute([$mail['subject'], $mail['html'], $mail['text'], $id]);
        if ($u->rowCount() === 0) $requireDraft($currentStatus());
        echo json_encode(['ok' => true, 'subject' => $mail['subject'], 'body_html' => $mail['html']]);
        exit;
    }

    if ($action === 'approve') {
        require_once __DIR__ . '/mail-helper.php';
        // Zeile sperren, solange versendet wird: ein zweiter Approve (Doppelklick/zweiter Tab) wartet
        // und sieht danach Status='sent' → 409 statt einer zweiten Mail.
        $pdo->beginTransaction();
        $lk = $pdo->prepare("SELECT * FROM AutomationDrafts WHERE id = ? FOR UPDATE");
        $lk->execute([$id]);
        $row = $lk->fetch(PDO::FETCH_ASSOC);
        if (!$row || $row['Status'] !== 'draft') {
            $pdo->rollBack();
            $requireDraft($row ? (string)$row['Status'] : 'missing');
        }
        // Letzte Bearbeitung direkt mitnehmen (ein Request statt update + approve)
        if (array_key_exists('subject', $in) || array_key_exists('body_html', $in)) {
            $row['Subject'] = mb_substr((string)($in['subject'] ?? $row['Subject']), 0, 255);
            $row['BodyHtml'] = autoSanitizeHtml((string)($in['body_html'] ?? $row['BodyHtml']));
            $row['BodyText'] = autoHtmlToText($row['BodyHtml']);
        }
        $recips = json_decode($row['Recipients'] ?? '[]', true) ?: [];
        $emails = array_column($recips, 'email');
        if (!$emails) { $pdo->rollBack(); autoJsonFail(422, 'no recipients'); }
        require_once __DIR__ . '/practice-lib.php';
        if (ppHasPlaceholder((string)$row['BodyHtml'] . "\n" . (string)$row['BodyText'])) {
            // {PracticeTracks} im Entwurf: jedes Mitglied bekommt eine eigene Mail mit seinem Übungs-Link
            $sentN = 0; $errs = [];
            $ppChoir = ppMailChoir($pdo, $emails);   // für Aushilfen ohne eigenen Chor
            foreach ($emails as $one) {
                $f = ppFillMail($pdo, (string)$row['BodyHtml'], (string)$row['BodyText'], (string)$one, 'automation', $ppChoir);
                $r = sendChurchMail([(string)$one], (string)$row['Subject'], $f['html'], $f['text']);
                if ($r['ok']) $sentN++; else $errs[] = $one . ': ' . $r['error'];
            }
            $res = $sentN > 0 ? ['ok' => true, 'error' => $errs ? implode('; ', $errs) : null] : ['ok' => false, 'error' => implode('; ', $errs) ?: 'no mail sent'];
        } elseif ($row['Type'] === 'oneanddone_invite') {
            // To: Music Director und Liturgical coordinator, die Sänger im Bcc (sie sehen einander nicht).
            $env = autoOneAndDoneEnvelope($emails, array_column(autoOneAndDoneSendTo($pdo), 'email'));
            if (!$env['to']) { $pdo->rollBack(); autoJsonFail(422, 'Choose a Music Director in Settings → General before sending this invitation.'); }
            $res = sendChurchMail($env['to'], (string)$row['Subject'], (string)$row['BodyHtml'], (string)$row['BodyText'], ['bcc' => $env['bcc']]);
            $sentN = count(mailValidAddresses($env['to'])) + count(mailValidAddresses($env['bcc']));
        } else {
            $res = sendChurchMail($emails, (string)$row['Subject'], (string)$row['BodyHtml'], (string)$row['BodyText']);
        }
        if (!$res['ok']) { $pdo->rollBack(); autoJsonFail(502, 'Sending failed: ' . $res['error']); }
        $pdo->prepare("UPDATE AutomationDrafts SET Subject=?, BodyHtml=?, BodyText=?, Status='sent', sent_at=NOW(), modified_at=NOW() WHERE id=?")
            ->execute([$row['Subject'], $row['BodyHtml'], $row['BodyText'], $id]);
        $pdo->commit();
        echo json_encode(['ok' => true, 'sent_to' => $sentN ?? count($emails)]);
        exit;
    }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
} catch (Throwable $e) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) $pdo->rollBack();
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
