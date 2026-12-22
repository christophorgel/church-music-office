<?php
/**
 * api/payroll-reminder-lib.php — Payroll-Erinnerung (Automation, seit 30.09.2026).
 *
 * Ein paar Tage vor der Abgabefrist der Mitarbeiter (OLQA: Donnerstag vor Samstag 12 Uhr) bekommt jeder,
 * der per Timesheet bezahlt wird, eine eigene Mail: jedes Mal neu von der KI formuliert, dazu fest
 * Zeitraum, Frist und Zahltag (aus Settings → Payroll & Timesheets) und ein persönlicher Link
 * (api/timesheet-link.php), der nur die eigenen Timesheets öffnet und zur Payroll-Frist abläuft.
 *
 * Versand NUR wenn automation_payroll_reminder_enabled = 1 (der Music Director schaltet das in
 * Settings → Automations frei). Vorher gibt es nur die Vorschau (prPreview).
 * Cron: scripts/payroll-reminder-cron.php, täglich. Ein Versand je Zeitraum (AutomationDrafts, Type payroll_reminder).
 */
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/timesheets-lib.php';
require_once __DIR__ . '/automation-lib.php';
require_once __DIR__ . '/permissions.php';

const PR_TYPE = 'payroll_reminder';

function prDaysBefore(): int {
    return max(0, min(6, (int)autoCfg('automation_payroll_reminder_days_before', '2')));
}

function prEnabled(): bool {
    return autoBool('automation_payroll_reminder_enabled', false);
}

function prFmtDay(string $d): string { return church_format_day($d, 'l, F j'); }
function prFmtShort(string $d): string { return church_format_day($d, 'M j'); }

/**
 * Nächste Erinnerung ab $today: ['sendDate', 'start', 'end', 'due', 'dueTime', 'payrollDay', 'payrollTime', 'payday'] oder null.
 */
function prNextMailing(PDO $pdo, string $today): ?array {
    $cfg = tsConfig($pdo);
    $before = prDaysBefore();
    foreach (tsDeadlinesBetween($pdo, $cfg, $today, tsAddDays($today, 45)) as $d) {
        $send = tsAddDays($d['day'], -$before);
        if ($send < $today) continue;
        return ['sendDate' => $send, 'start' => $d['start'], 'end' => $d['end'], 'due' => $d['day'], 'dueTime' => $d['time'],
                'payrollDay' => $d['payrollDay'], 'payrollTime' => $d['payrollTime'], 'payday' => $d['payday']];
    }
    return null;
}

/**
 * Empfänger: alle mit Zahlungsweg Timesheet (im Zeitraum aktiv), dazu IMMER der Music Office Assistant
 * (Settings → General, contact_music_office_assistant) und alle aktiven Section Leaders — auch wenn sie
 * in diesem Zeitraum kein automatisch angelegtes Timesheet haben (krank o. ä.). Benutzer aktiv, je Person einmal.
 */
function prRecipients(PDO $pdo, string $start, string $end): array {
    $methods = array_keys(array_filter(TS_METHODS, fn($m) => $m['kind'] === 'timesheet'));
    $in = implode(',', array_fill(0, count($methods), '?'));
    $assistant = (int)autoCfg('contact_music_office_assistant', '0');
    $st = $pdo->prepare("SELECT b.*, p.PayMethod,
                                (p.PayMethod IN ($in) AND (p.ActiveUntil IS NULL OR p.ActiveUntil >= ?) AND (p.ActiveFrom IS NULL OR p.ActiveFrom <= ?)) AS OnPayroll
                           FROM Benutzer b LEFT JOIN PayrollProfiles p ON p.BenutzerID = b.id
                          WHERE COALESCE(b.Aktiv, 1) <> 0
                            AND ((p.PayMethod IN ($in) AND (p.ActiveUntil IS NULL OR p.ActiveUntil >= ?) AND (p.ActiveFrom IS NULL OR p.ActiveFrom <= ?))
                                 OR b.id = ? OR COALESCE(b.`Section Leader`, 0) = 1)
                          ORDER BY b.Vorname, b.Nachname");
    $st->execute([...$methods, $start, $end, ...$methods, $start, $end, $assistant]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $b) {
        if (isset($out[(int)$b['id']])) continue;
        $email = trim((string)($b['Email'] ?? ''));
        $why = [];
        if ((int)$b['id'] === $assistant) $why[] = 'Music Office Assistant';
        if ((int)($b['Section Leader'] ?? 0) === 1) $why[] = 'Section Leader';
        $method = (int)$b['OnPayroll'] ? (TS_METHODS[$b['PayMethod']]['label'] ?? $b['PayMethod']) : 'no timesheet pay method';
        $out[(int)$b['id']] = [
            'id' => (int)$b['id'],
            'first' => trim((string)$b['Vorname']) ?: tsPersonName($b),
            'name' => tsPersonName($b),
            'email' => filter_var($email, FILTER_VALIDATE_EMAIL) ? $email : '',
            'method' => $method . ($why ? ' · ' . implode(', ', $why) : ''),
            'admin' => !empty(buildPermissions($b)['Admin']),
            'onPayroll' => (bool)(int)$b['OnPayroll'],
        ];
    }
    return array_values($out);
}

/** Fester Faktenblock — kommt nie von der KI, damit die Daten immer stimmen. */
function prFacts(array $m): array {
    $due = prFmtDay($m['due']) . ($m['dueTime'] ? ', ' . autoFmtTime($m['dueTime']) : '');
    return [
        'Pay period' => prFmtShort($m['start']) . ' – ' . church_format_day($m['end'], 'M j, Y'),
        'Please submit by' => $due,
        'Payday' => prFmtDay($m['payday']),
    ];
}

/**
 * KI-Text (einmal je Versand, für alle gleich, jedes Mal anders formuliert): Betreff, Einleitung, Schluss.
 * Kein Beispieltext im Prompt — ein ausgefülltes Muster wird sonst abgeschrieben.
 */
function prAiText(array $m): array {
    $director = autoCfg('automation_director_name', 'Christoph');
    $facts = prFacts($m);
    $factLines = implode("\n", array_map(fn($k, $v) => "- $k: $v", array_keys($facts), $facts));
    $prompt = "Write a short, warm and polite reminder email from {$director}, the music director of a Catholic parish, "
        . "to a staff musician. They should open their timesheet for the pay period below, check and complete their entries, and sign/submit it. "
        . "Friendly and appreciative, never pushy. Vary the wording, opening and tone every time so it never sounds like a template. "
        . "Write in American English.\n\nFacts (use them exactly as written if you mention them; do not invent other dates):\n{$factLines}\n\n"
        . "The email already has a greeting line with the person's first name, a box with the facts above, a button to open the timesheet "
        . "and the signature — do NOT write any of those.\n"
        . "Return ONLY JSON: {\"subject\": \"…\", \"intro\": \"…\", \"closing\": \"…\"} — subject under 70 characters, "
        . "intro 1–3 sentences (before the facts box), closing 1–2 sentences (after the button). Plain text, no HTML, no placeholders.";
    $examples = trim((string)autoCfg('automation_style_examples', ''));
    if ($examples !== '') $prompt .= "\n\nFor tone only (do not copy content or phrases), emails {$director} wrote before:\n---\n{$examples}\n---";

    try {
        require_once __DIR__ . '/claude-service.php';
        $raw = (new ClaudeService())->ask($prompt, ['feature' => 'automation-payroll-reminder', 'max_tokens' => 500, 'temperature' => 0.9]);
        if (preg_match('/\{.*\}/s', $raw, $mm) && ($j = json_decode($mm[0], true)) && !empty($j['intro'])) {
            return ['subject' => mb_substr(trim((string)($j['subject'] ?? '')), 0, 120) ?: 'Timesheet reminder',
                    'intro' => trim((string)$j['intro']), 'closing' => trim((string)($j['closing'] ?? '')), 'ai' => true];
        }
    } catch (\Throwable $e) { error_log('[payroll-reminder] KI: ' . $e->getMessage()); }
    // Fallback ohne KI
    return ['subject' => 'Timesheet reminder: pay period ending ' . prFmtShort($m['end']),
            'intro' => 'A quick reminder that the current pay period is coming to an end. Please take a moment to open your timesheet, check your entries and submit it.',
            'closing' => 'Thank you for everything you do for our music ministry!', 'ai' => false];
}

/** Mail für eine Person. $link = persönlicher Link (oder normaler App-Link). */
function prBuildMail(array $text, array $m, array $person, string $link, string $linkLabel = 'Open my timesheet'): array {
    $e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $director = autoCfg('automation_director_name', 'Christoph');
    $rows = '';
    foreach (prFacts($m) as $k => $v) {
        $rows .= '<tr><td style="padding:4px 14px 4px 0;color:#64748b;white-space:nowrap">' . $e($k) . '</td><td style="padding:4px 0;font-weight:600">' . $e($v) . '</td></tr>';
    }
    $html = '<p>Dear ' . $e($person['first']) . ',</p>'
        . '<p>' . nl2br($e($text['intro'])) . '</p>'
        . '<table style="border-collapse:collapse;margin:14px 0;padding:10px 14px;background:#f1f5f9;border-radius:8px">' . $rows . '</table>'
        . '<p style="margin:18px 0"><a href="' . $e($link) . '" style="display:inline-block;padding:10px 18px;background:#1e3a5f;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">' . $e($linkLabel) . '</a></p>'
        . ($text['closing'] !== '' ? '<p>' . nl2br($e($text['closing'])) . '</p>' : '')
        . '<p>' . $e($director) . '</p>'
        . '<p style="font-size:12px;color:#94a3b8">This link is personal — please do not forward it. It opens only your own timesheet and stops working once you submit it or when the deadline has passed. You can always sign in to the app as usual, too.</p>';
    $factsText = implode("\n", array_map(fn($k, $v) => "$k: $v", array_keys(prFacts($m)), prFacts($m)));
    $txt = "Dear {$person['first']},\n\n{$text['intro']}\n\n{$factsText}\n\n{$linkLabel}: {$link}\n\n"
        . ($text['closing'] !== '' ? $text['closing'] . "\n\n" : '') . $director . "\n\nThis link is personal — please do not forward it.";
    return ['subject' => $text['subject'], 'html' => $html, 'text' => $txt];
}

/**
 * Persönlichen Link anlegen. Gilt bis $day $time (kalifornische Zeit = Zeitzone der Gemeinde) oder bis die Person
 * ihr Timesheet abschickt (tsSubmit → prExpireLinks). Erinnerung: bis zur Abgabe der Mitarbeiter (Sa 12:00);
 * nach „Return“ zur Korrektur: bis zur Payroll-Frist (Mo 17:00), mindestens aber 24 Stunden.
 */
function prIssueLink(PDO $pdo, int $uid, string $periodStart, string $day, string $time): string {
    $token = bin2hex(random_bytes(32));
    $exp = new DateTimeImmutable($day . ' ' . ($time ?: '23:59'), church_tz());
    $min = church_now()->modify('+24 hours');
    if ($exp < $min) $exp = $min;
    $exp = $exp->setTimezone(new DateTimeZone('UTC'));   // ExpiresAt immer UTC (api/timesheet-link.php vergleicht in UTC)
    $pdo->prepare("INSERT INTO TimesheetLinks (TokenHash, BenutzerID, PeriodStart, ExpiresAt, created_at) VALUES (?, ?, ?, ?, NOW())")
        ->execute([hash('sha256', $token), $uid, $periodStart, $exp->format('Y-m-d H:i:s')]);
    $base = function_exists('church_identity') ? rtrim(church_identity()['url'], '/') : '';
    return "$base/timesheet/?k=$token";   // eigene Seite ohne Login/Menü (19.11.2026)
}

function prAlreadySent(PDO $pdo, string $start): ?array {
    $st = $pdo->prepare("SELECT id, sent_at, Recipients FROM AutomationDrafts WHERE Type = ? AND Milestone = ? AND Status = 'sent' LIMIT 1");
    $st->execute([PR_TYPE, $start]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

/**
 * Vorschau: nächster Versand, Empfänger und Beispiel-Mail (KI-Text neu erzeugt, Link als Platzhalter).
 */
function prPreview(PDO $pdo, ?string $today = null, bool $withText = true): array {
    $today = $today ?: tsToday();
    $cfg = tsConfig($pdo);
    $m = prNextMailing($pdo, $today);
    if (!$m) return ['next' => null];
    $recips = prRecipients($pdo, $m['start'], $m['end']);
    $sample = null;
    if ($withText && $recips) {
        $text = prAiText($m);
        $first = null;
        foreach ($recips as $r) if ($r['email'] && !$r['admin']) { $first = $r; break; }
        $first = $first ?: $recips[0];
        $sample = prBuildMail($text, $m, $first, '#personal-link') + ['to' => $first['name'], 'ai' => $text['ai']];
    }
    return [
        'next' => $m + ['facts' => prFacts($m)],
        'enabled' => prEnabled(),
        'daysBefore' => prDaysBefore(),
        'timesheetsOn' => $cfg['enabled'],
        'testEmail' => $cfg['testEmail'],
        'alreadySent' => (bool)prAlreadySent($pdo, $m['start']),
        'recipients' => array_map(fn($r) => $r + ['link' => !$r['email'] ? 'none' : ($r['admin'] ? 'sign-in' : 'personal')], $recips),
        'sample' => $sample,
    ];
}

/**
 * Täglicher Lauf: verschickt nur, wenn freigeschaltet und heute der Versandtag ist (oder $force für einen Test).
 * @return array ['sent' => n, 'skipped' => [...], 'note' => string]
 */
function prRun(PDO $pdo, ?string $today = null, bool $force = false): array {
    $today = $today ?: tsToday();
    if (!prEnabled() && !$force) return ['sent' => 0, 'note' => 'disabled'];
    $m = prNextMailing($pdo, $today);
    if (!$m || ($m['sendDate'] !== $today && !$force)) return ['sent' => 0, 'note' => 'not today' . ($m ? " (next {$m['sendDate']})" : '')];
    if (prAlreadySent($pdo, $m['start'])) return ['sent' => 0, 'note' => "already sent for {$m['start']}"];

    $text = prAiText($m);
    $appLink = tsAppLink();
    $sent = 0; $skipped = []; $log = [];
    foreach (prRecipients($pdo, $m['start'], $m['end']) as $r) {
        if (!$r['email']) { $skipped[] = "{$r['name']} (no email)"; continue; }
        // Admins melden sich normal an — kein Link-Login
        $link = $r['admin'] ? $appLink : prIssueLink($pdo, $r['id'], $m['start'], $m['due'], $m['dueTime']);
        $mail = prBuildMail($text, $m, $r, $link);
        $res = tsMail($pdo, [$r['email']], $mail['subject'], $mail['html'], $mail['text']);
        if (!empty($res['ok'])) { $sent++; $log[] = ['name' => $r['name'], 'email' => $r['email']]; }
        else $skipped[] = "{$r['name']} (mail failed: " . ($res['error'] ?? '?') . ')';
    }
    // Protokoll (erscheint unter Settings → Automations → Sent)
    $sample = prBuildMail($text, $m, ['first' => '[first name]'], '[personal link]');
    $pdo->prepare("INSERT INTO AutomationDrafts (Type, Milestone, Recipients, Subject, BodyHtml, BodyText, Status, TriggerDate, created_at, created_by, sent_at)
                   VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, NOW(), 'payroll-reminder', NOW())")
        ->execute([PR_TYPE, $m['start'], json_encode($log, JSON_UNESCAPED_UNICODE), $sample['subject'], $sample['html'], $sample['text'], $today]);
    return ['sent' => $sent, 'skipped' => $skipped, 'note' => "period {$m['start']}"];
}

/** Test: die Beispiel-Mail der nächsten Erinnerung nur an $email (Link = normale Anmeldung). */
function prSendTest(PDO $pdo, string $email, string $first): array {
    $m = prNextMailing($pdo, tsToday());
    if (!$m) return ['ok' => false, 'error' => 'No upcoming pay period'];
    $mail = prBuildMail(prAiText($m), $m, ['first' => $first ?: 'there'], tsAppLink());
    require_once __DIR__ . '/mail-helper.php';
    return sendChurchMail([$email], '[TEST] ' . $mail['subject'], $mail['html'], $mail['text']);
}

/** Abgeschickt → alle offenen Links dieser Person für diesen Zeitraum sofort ungültig. */
function prExpireLinks(PDO $pdo, int $uid, string $periodStart): void {
    $now = church_utc_stamp();
    $pdo->prepare("UPDATE TimesheetLinks SET ExpiresAt = ? WHERE BenutzerID = ? AND PeriodStart = ? AND ExpiresAt > ?")
        ->execute([$now, $uid, $periodStart, $now]);
}
