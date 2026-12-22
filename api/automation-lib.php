<?php
/**
 * api/automation-lib.php — Kern der Automations-Engine (Entwürfe, KEIN Auto-Versand).
 *
 * Erzeugt Mail-ENTWÜRFE in AutomationDrafts (status='draft'); Versand erst nach manueller
 * Freigabe (api/automation.php → approve). Drei Typen:
 *   - choir_thanks      : 1 Tag NACH einer Chorprobe — KI-Text in Christophs Stil (Dank +
 *                         Hinweis auf die kommende Messe: Warm-up, Zeit, Anthem, Recording-Link)
 *   - rehearsal_reminder: 2 Tage VOR einer Chorprobe
 *   - oneanddone_invite : 14 + 7 Tage VOR jedem Dienst, bei dem der One & Done Choir eingeteilt ist
 *                         (verpasste Tage werden nachgeholt), an die Empfänger-Chöre und mit der
 *                         Vorlage aus Settings → Email Templates → One & Done
 *
 * Dedup über UNIQUE(Type,DienstID,ChoirID,Milestone) → mehrfache Läufe sind idempotent.
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/mail-send-policy.php';

const AUTO_REHEARSAL_TYPES = [5, 6];

/** AppConfig-Wert lesen (eigene Instanz, leichtgewichtig). */
function autoCfg(string $key, $default = '') {
    static $cfg = null;
    if ($cfg === null) {
        require_once __DIR__ . '/env-loader.php';
        require_once __DIR__ . '/config-helper.php';
        try { $cfg = AppConfig::instance(); }
        catch (\Throwable $e) { $cfg = false; }
    }
    return $cfg ? $cfg->get($key, $default) : $default;
}

function autoBool(string $key, bool $default): bool {
    $v = autoCfg($key, $default ? '1' : '0');
    return $v === true || $v === 1 || $v === '1' || $v === 'true';
}

function autoFmtDate(string $ymd): string { return church_format_day($ymd, 'l, F j') ?: $ymd; }
function autoFmtTime(?string $t): string {
    if (!$t || !preg_match('/^(\d{2}):(\d{2})/', $t, $m)) return '';
    $h = (int)$m[1]; $mi = (int)$m[2]; $ap = $h >= 12 ? 'PM' : 'AM'; $h12 = $h % 12 ?: 12;
    return sprintf('%d:%02d %s', $h12, $mi, $ap);
}

/** Aktive Mitglieder eines Chores → [{name,email}]. */
function autoChoirRecipients(PDO $pdo, int $choirId): array {
    $st = $pdo->prepare(
        "SELECT DISTINCT TRIM(CONCAT(IFNULL(b.Vorname,''),' ',IFNULL(b.Nachname,''))) AS name, b.Email AS email
         FROM ChoirMembers cm JOIN Benutzer b ON b.id = cm.BenutzerID
         WHERE cm.ChoirID = ? AND (cm.Active = 1 OR cm.Active IS NULL) AND b.Email <> ''");
    $st->execute([$choirId]);
    return array_values(array_filter($st->fetchAll(PDO::FETCH_ASSOC), fn($r) => filter_var($r['email'], FILTER_VALIDATE_EMAIL)));
}

/** Chöre eines Dienstes (IDs). */
function autoServiceChoirs(PDO $pdo, int $dienstId): array {
    $st = $pdo->prepare("SELECT ChoirID FROM ServiceChoirs WHERE DiensteID = ?");
    $st->execute([$dienstId]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

/** Nächster „echter" Gottesdienst (Auswahl 1–4) mit diesem Chor nach $afterDate. */
function autoNextServiceForChoir(PDO $pdo, int $choirId, string $afterDate): ?array {
    $st = $pdo->prepare(
        // Chorstueck: das Chorwerk im Offertory (OLQA seit 29.09.2026)
        "SELECT d.id, d.Datum, d.Uhrzeit, d.WarmUp, d.Feast, (SELECT o.id FROM Works o JOIN Category c ON c.id = o.CategoryID WHERE o.id = d.Offertory AND c.Category = 'Choir' LIMIT 1) AS anthem
         FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id
         WHERE sc.ChoirID = ? AND d.Datum > ? AND d.Auswahl BETWEEN 1 AND 4
         ORDER BY d.Datum, d.Uhrzeit LIMIT 1");
    $st->execute([$choirId, $afterDate]);
    $s = $st->fetch(PDO::FETCH_ASSOC);
    if (!$s) return null;
    $s['anthemTitle'] = ''; $s['anthemLink'] = '';
    if (!empty($s['anthem'])) {
        $w = $pdo->prepare("SELECT Title FROM Works WHERE id = ?"); $w->execute([(int)$s['anthem']]);
        $s['anthemTitle'] = (string)($w->fetchColumn() ?: '');
        $l = $pdo->prepare("SELECT Url FROM ExternalLinks WHERE WorksID = ? AND Url <> '' ORDER BY id LIMIT 1");
        $l->execute([(int)$s['anthem']]);
        $s['anthemLink'] = (string)($l->fetchColumn() ?: '');
    }
    return $s;
}

/** Draft anlegen, falls noch keiner für (Type,Dienst,Choir,Milestone) existiert. true = neu. */
function autoUpsertDraft(PDO $pdo, array $d): bool {
    $chk = $pdo->prepare("SELECT id FROM AutomationDrafts WHERE Type=? AND IFNULL(DienstID,0)=? AND IFNULL(ChoirID,0)=? AND IFNULL(Milestone,'')=? LIMIT 1");
    $chk->execute([$d['type'], (int)($d['dienst_id'] ?? 0), (int)($d['choir_id'] ?? 0), (string)($d['milestone'] ?? '')]);
    if ($chk->fetchColumn()) return false;
    try {
    $ins = $pdo->prepare(
        "INSERT INTO AutomationDrafts (Type, DienstID, ChoirID, Milestone, Recipients, Subject, BodyHtml, BodyText, Status, TriggerDate, created_at, created_by)
         VALUES (?,?,?,?,?,?,?,?, 'draft', ?, NOW(), 'automation-cron')");
    $ins->execute([
        $d['type'], $d['dienst_id'] ?? null, $d['choir_id'] ?? null, $d['milestone'] ?? null,
        json_encode($d['recipients'] ?? [], JSON_UNESCAPED_UNICODE),
        mb_substr((string)($d['subject'] ?? ''), 0, 255), $d['body_html'] ?? '', $d['body_text'] ?? '', $d['trigger_date'] ?? null,
    ]);
    } catch (PDOException $e) {
        // Ein zweiter Lauf (Cron und „Check now" zugleich) hat denselben Entwurf eben angelegt.
        if ($e->getCode() === '23000') return false;
        throw $e;
    }
    return true;
}

/** KI-Dank-Mail in Christophs Stil (variabel). Fallback auf Template bei KI-Fehler. */
function autoGenChoirThanks(array $choir, array $rehearsal, ?array $next): array {
    $choirName = $choir['Name'] ?? 'Choir';
    $director = autoCfg('automation_director_name', 'Christoph');
    $examples = trim((string)autoCfg('automation_style_examples', ''));

    $nextInfo = 'Currently no upcoming Mass with this choir is scheduled.';
    if ($next) {
        $nextInfo = 'Next Mass: ' . autoFmtDate($next['Datum']) . (autoFmtTime($next['Uhrzeit']) ? ' at ' . autoFmtTime($next['Uhrzeit']) : '')
            . (autoFmtTime($next['WarmUp']) ? '; warm-up at ' . autoFmtTime($next['WarmUp']) . autoWarmUpWhere($choir, $next['Datum']) : '')
            . ($next['anthemTitle'] ? '; anthem: "' . $next['anthemTitle'] . '"' : '')
            . ($next['anthemLink'] ? '; recording/video: ' . $next['anthemLink'] : '') . '.';
    }

    $prompt = "You are writing a short, warm thank-you email on behalf of {$director}, the music director, "
        . "to the members of the \"{$choirName}\" the day after their rehearsal. Thank them for the rehearsal, "
        . "keep it personal and genuine, and remind them about the upcoming Mass with all relevant details. "
        . "Vary the wording each time so it never sounds templated. Write in English. "
        . "Return ONLY the email body as simple HTML (<p>…</p>, no <html>/<head>), no subject line.\n\n"
        . "Upcoming Mass details to weave in naturally: {$nextInfo}\n";
    if ($examples !== '') $prompt .= "\nMatch the tone/voice of these example emails from {$director}:\n---\n{$examples}\n---\n";

    $html = '';
    try {
        require_once __DIR__ . '/claude-service.php';
        $html = trim((new ClaudeService())->ask($prompt, ['feature' => 'automation-choir-thanks', 'max_tokens' => 700, 'temperature' => 0.8]));
        $html = preg_replace('/^```html?\s*|\s*```$/m', '', $html);
    } catch (\Throwable $e) { error_log('[automation] KI choir_thanks: ' . $e->getMessage()); }

    if ($html === '' || stripos($html, '<p') === false) {
        // Fallback-Template (kein KI)
        $html = "<p>Dear {$choirName},</p><p>Thank you so much for your wonderful work at last night's rehearsal — "
            . "it's a joy to make music with you.</p><p>" . htmlspecialchars($nextInfo) . "</p>"
            . "<p>With gratitude,<br>{$director}</p>";
    }
    $subject = "Thank you, {$choirName}!";
    return ['subject' => $subject, 'html' => $html, 'text' => trim(strip_tags(str_replace(['</p>', '<br>'], "\n", $html)))];
}

/** Proben-Reminder (Template). */
function autoBuildRehearsalReminder(array $choir, array $reh): array {
    $name = $choir['Name'] ?? 'Choir';
    $director = autoCfg('automation_director_name', 'Christoph');
    $when = autoFmtDate($reh['Datum']) . (autoFmtTime($reh['Uhrzeit']) ? ' at ' . autoFmtTime($reh['Uhrzeit']) : '');
    $html = "<p>Dear {$name},</p><p>Just a friendly reminder: our next rehearsal is <strong>{$when}</strong>. "
        . "Looking forward to seeing you there!</p><p>Best,<br>{$director}</p>";
    return ['subject' => "Rehearsal reminder — {$when}", 'html' => $html, 'text' => trim(strip_tags(str_replace(['</p>', '<br>'], "\n", $html)))];
}

/** „ in the Choir Room“ für Einsing-Hinweise ('' ohne hinterlegten Ort; warmup-location-lib.php). */
function autoWarmUpWhere(array $choir, string $date): string {
    require_once __DIR__ . '/warmup-location-lib.php';
    $loc = warmupLocation(getDB(), [(int)($choir['id'] ?? 0)], $date);
    return $loc !== '' ? ' in the ' . $loc : '';
}

/** Chöre, die der One & Done Choir sind: per Name erkannt wie oneAndDoneSundayIds() in modale/ServiceMailHelper.js. */
function autoOneAndDoneChoirIds(PDO $pdo): array {
    $ids = [];
    foreach ($pdo->query("SELECT id, Name FROM Choirs")->fetchAll(PDO::FETCH_ASSOC) as $c) {
        if (preg_match('/one\s*(&|and)\s*done/i', (string)$c['Name'])) $ids[] = (int)$c['id'];
    }
    return $ids;
}

/**
 * Empfänger der One-and-Done-Einladung: die Chöre aus Settings → Email Templates → One & Done
 * (email_oneanddone_choirs, dieselben wie beim Knopf im Gottesdienst-Fenster). Ist dort keiner
 * gewählt, die Mitglieder der One & Done Choirs des Dienstes. Jede Adresse nur einmal.
 * @return array{0: array, 1: string} [Empfänger, Grund wenn leer: '' | 'choir' | 'configured' | 'deleted']
 */
function autoOneAndDoneRecipients(PDO $pdo, array $odChoirIds): array {
    $ids = json_decode((string)autoCfg('email_oneanddone_choirs', '[]'), true);
    $ids = is_array($ids) ? array_values(array_unique(array_filter(array_map('intval', $ids)))) : [];
    if ($ids) {
        $st = $pdo->query("SELECT id FROM Choirs WHERE id IN (" . implode(',', $ids) . ")");
        if (!$st->fetchColumn()) return [[], 'deleted'];
    }
    $seen = []; $out = [];
    foreach ($ids ?: $odChoirIds as $choirId) {
        foreach (autoChoirRecipients($pdo, (int)$choirId) as $r) {
            $key = strtolower(trim($r['email']));
            if (isset($seen[$key])) continue;
            $seen[$key] = true;
            $out[] = ['name' => $r['name'] !== '' ? $r['name'] : $r['email'], 'email' => trim($r['email'])];
        }
    }
    return [$out, $out ? '' : ($ids ? 'configured' : 'choir')];
}

/** Name und Adresse des aktiven Benutzers, der in einem Kontakt-Feld der Settings steht (contact_music_director …), oder null. */
function autoContactUser(PDO $pdo, string $key): ?array {
    $id = (int)autoCfg($key, '0');
    if ($id <= 0) return null;
    $st = $pdo->prepare("SELECT TRIM(CONCAT(IFNULL(Vorname,''),' ',IFNULL(Nachname,''))) AS name, TRIM(Email) AS email FROM Benutzer WHERE id = ? AND Aktiv = 1");
    $st->execute([$id]);
    $u = $st->fetch(PDO::FETCH_ASSOC);
    return $u && filter_var($u['email'], FILTER_VALIDATE_EMAIL) ? $u : null;
}

/** Die gültigen Adressen der Admin email (das Feld darf mehrere enthalten, durch Komma oder Semikolon getrennt). */
function autoAdminEmails(): array {
    return array_values(array_filter(mailSendSplitAddresses((string)autoCfg('admin_email', '')), fn($e) => filter_var($e, FILTER_VALIDATE_EMAIL)));
}

/** Admin email aus Settings → General (die erste); ist sie leer, die Adresse des Music Director. */
function autoAdminEmail(PDO $pdo): string {
    return autoAdminEmails()[0] ?? (string)(autoContactUser($pdo, 'contact_music_director')['email'] ?? '');
}

/**
 * „To" einer One-and-Done-Einladung: Music Director (ohne ihn die Admin email) und Liturgical
 * coordinator aus Settings → General. Die Sänger stehen im Bcc und sehen einander nicht.
 * @return array [{name,email}]
 */
function autoOneAndDoneSendTo(PDO $pdo): array {
    $md = autoContactUser($pdo, 'contact_music_director');
    $out = $md ? [$md] : array_map(fn($e) => ['name' => $e, 'email' => $e], autoAdminEmails());
    $lc = autoContactUser($pdo, 'contact_liturgical_coordinator');
    if ($lc && !in_array(strtolower($lc['email']), array_map(fn($r) => strtolower($r['email']), $out), true)) $out[] = $lc;
    return $out;
}

/** Umschlag einer One-and-Done-Einladung: To wie autoOneAndDoneSendTo(), die Sänger im Bcc (ohne wer schon im To steht). */
function autoOneAndDoneEnvelope(array $recipientEmails, array $toEmails): array {
    $toKeys = array_map(fn($e) => strtolower(trim($e)), $toEmails);
    $bcc = array_values(array_filter($recipientEmails, fn($e) => !in_array(strtolower(trim($e)), $toKeys, true)));
    return ['to' => array_values($toEmails), 'bcc' => $bcc];
}

/** Uhrzeit wie in der Vorlage des Knopfs (buildOneAndDoneEmailBody): „9:30 a.m.", „10 a.m.", sonst „TBD". */
function autoFmtTimeDots(?string $t): string {
    if (!$t || !preg_match('/^(\d{1,2}):(\d{2})/', $t, $m)) return 'TBD';
    $h = (int)$m[1]; $mi = (int)$m[2]; $p = $h >= 12 ? 'p.m.' : 'a.m.'; $h12 = $h % 12 ?: 12;
    return $mi === 0 ? "$h12 $p" : sprintf('%d:%02d %s', $h12, $mi, $p);
}

/** Offertory (und, falls gesetzt, das Chorstueck nach der Kommunion) eines Dienstes als Liste „Titel by Komponist" (wie {pieces} beim Knopf). */
function autoOneAndDonePieces(PDO $pdo, array $svc): string {
    $items = [];
    // OLQA-Wochenende: ohne eigenen Eintrag gilt das Offertory des Masters (wie im Plan-Fenster);
    // 0 = hier bewusst leer. Das Chorstueck nach der Kommunion gehoert immer der eigenen Messe.
    require_once __DIR__ . '/app-scores-lib.php';
    if ((int)($svc['Offertory'] ?? 0) <= 0 && !appSlotClearedHere($svc['Offertory'] ?? null)) {
        $q = $pdo->prepare("SELECT * FROM Dienste WHERE id = ?");
        $q->execute([(int)($svc['id'] ?? 0)]);
        $row = $q->fetch(PDO::FETCH_ASSOC);
        $main = $row ? appLinkedMainMassRow($pdo, $row) : null;
        if ($main && (int)($main['Offertory'] ?? 0) > 0) $svc['Offertory'] = $main['Offertory'];
    }
    $st = $pdo->prepare("SELECT w.Title, c.FirstName, c.LastName FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id = ?");
    foreach ([$svc['Offertory'] ?? null, $svc['Anthem'] ?? null] as $worksId) {
        if (!$worksId || (int)$worksId <= 0) continue;
        $st->execute([(int)$worksId]);
        $w = $st->fetch(PDO::FETCH_ASSOC);
        if (!$w || trim((string)$w['Title']) === '') continue;
        $first = trim((string)$w['FirstName']); $last = trim((string)$w['LastName']);
        $composer = $last !== '' && $first !== '' && $last !== 'Anonymous' ? "$first $last" : ($last !== '' ? $last : $first);
        $items[] = '<li>' . htmlspecialchars((string)$w['Title']) . ($composer !== '' ? ' by ' . htmlspecialchars($composer) : '') . '</li>';
    }
    return $items ? '<ul>' . implode('', $items) . '</ul>' : '';
}

/** Entwurfs-HTML als Klartext (Zeilen bei br, p, li). */
function autoHtmlToText(string $html): string {
    $t = preg_replace('#<br\s*/?>#i', "\n", $html);
    $t = preg_replace('#</(p|li|ul|ol|div)>|<(ul|ol|li)\b[^>]*>#i', "\n", $t);
    $t = html_entity_decode(strip_tags($t), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    return trim(preg_replace("/\n{3,}/", "\n\n", $t));
}

/**
 * One-and-Done-Einladung. Hat die Kirche die Vorlage „One & Done Choir" in Settings → Email Templates
 * gespeichert, wird sie mit denselben Platzhaltern gefüllt wie beim Knopf im Gottesdienst-Fenster.
 * Sonst (nie gespeichert) der eingebaute Text, Milestone 14d/7d; ein nachgeholter 7d-Entwurf sagt
 * dann nicht „One week to go".
 */
function autoBuildOneAndDoneInvite(PDO $pdo, array $choir, array $svc, string $milestone, int $daysLeft, bool $isReminder): array {
    $subjectTpl = (string)autoCfg('email_oneanddone_subject', '');
    $bodyTpl = (string)autoCfg('email_oneanddone_body', '');
    if ($subjectTpl !== '' && $bodyTpl !== '') {
        $date = autoFmtDate($svc['Datum']);
        $adminEmail = autoAdminEmail($pdo);
        $plain = ['{date}' => $date, '{pieces}' => '', '{warmUpTime}' => autoFmtTimeDots($svc['WarmUp']),
                  '{massTime}' => autoFmtTimeDots($svc['Uhrzeit']), '{adminEmail}' => $adminEmail];
        $html = ['{pieces}' => autoOneAndDonePieces($pdo, $svc), '{adminEmail}' => htmlspecialchars($adminEmail)] + array_map('htmlspecialchars', $plain);
        $body = strtr($bodyTpl, $html);
        // Die Vorlage kennt keine Meilensteine: nach einer verschickten Einladung ist die zweite als Erinnerung erkennbar.
        $subject = ($isReminder ? 'Reminder: ' : '') . trim(strtr($subjectTpl, $plain));
        return ['subject' => $subject, 'html' => $body, 'text' => autoHtmlToText($body)];
    }

    // Eingebauter Text (Vorlage nie gespeichert)
    $name = $choir['Name'] ?? 'Choir';
    $director = autoCfg('automation_director_name', 'Christoph');
    $when = autoFmtDate($svc['Datum']) . (autoFmtTime($svc['Uhrzeit']) ? ' at ' . autoFmtTime($svc['Uhrzeit']) : '');
    $wu = autoFmtTime($svc['WarmUp']);
    if ($wu) $wu .= autoWarmUpWhere($choir, $svc['Datum']);
    $lead = $milestone === '14d' ? "Save the date" : ($daysLeft === 7 ? "One week to go" : "Coming up soon");
    $html = "<p>Dear singers,</p><p><strong>{$lead}!</strong> We'd love to have you join the {$name} for "
        . htmlspecialchars($svc['Feast'] ?: 'Mass') . " on <strong>{$when}</strong>"
        . ($wu ? " (warm-up at {$wu})" : '') . ".</p><p>No long-term commitment — just come and sing with us. "
        . "Please let me know if you can make it!</p><p>Warmly,<br>{$director}</p>";
    return ['subject' => "Invitation: sing for " . ($svc['Feast'] ?: 'Mass') . " — {$when}", 'html' => $html, 'text' => trim(strip_tags(str_replace(['</p>', '<br>'], "\n", $html)))];
}

/**
 * Hauptlauf: erzeugt Entwürfe für alle fälligen Trigger.
 * @return array Zusammenfassung {choir_thanks, rehearsal_reminder, oneanddone_invite, details, notices}
 */
function automationRun(PDO $pdo, ?string $today = null): array {
    $today = $today ?: church_today();
    $out = ['choir_thanks' => 0, 'rehearsal_reminder' => 0, 'oneanddone_invite' => 0, 'details' => [], 'notices' => []];
    $rt = implode(',', AUTO_REHEARSAL_TYPES);

    // 1) choir_thanks — Chorproben von GESTERN
    if (autoBool('automation_choir_thanks_enabled', true)) {
        $yesterday = church_day_modify($today, '-1 day');
        $st = $pdo->prepare("SELECT id, Datum, Uhrzeit FROM Dienste WHERE Auswahl IN ($rt) AND Datum = ?");
        $st->execute([$yesterday]);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $reh) {
            foreach (autoServiceChoirs($pdo, (int)$reh['id']) as $choirId) {
                $recips = autoChoirRecipients($pdo, $choirId);
                if (!$recips) continue;
                $choir = autoGetChoir($pdo, $choirId); if (!$choir) continue;
                $next = autoNextServiceForChoir($pdo, $choirId, $today);
                $mail = autoGenChoirThanks($choir, $reh, $next);
                if (autoUpsertDraft($pdo, ['type' => 'choir_thanks', 'dienst_id' => (int)$reh['id'], 'choir_id' => $choirId,
                    'milestone' => 'next-day', 'recipients' => $recips, 'subject' => $mail['subject'],
                    'body_html' => $mail['html'], 'body_text' => $mail['text'], 'trigger_date' => $today])) {
                    $out['choir_thanks']++; $out['details'][] = "thanks: {$choir['Name']} (reh {$reh['Datum']})";
                }
            }
        }
    }

    // 2) rehearsal_reminder — Chorproben in 2 Tagen
    if (autoBool('automation_rehearsal_reminder_enabled', true)) {
        $in2 = church_day_modify($today, '+2 days');
        $st = $pdo->prepare("SELECT id, Datum, Uhrzeit FROM Dienste WHERE Auswahl IN ($rt) AND Datum = ?");
        $st->execute([$in2]);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $reh) {
            foreach (autoServiceChoirs($pdo, (int)$reh['id']) as $choirId) {
                $recips = autoChoirRecipients($pdo, $choirId);
                if (!$recips) continue;
                $choir = autoGetChoir($pdo, $choirId); if (!$choir) continue;
                $mail = autoBuildRehearsalReminder($choir, $reh);
                if (autoUpsertDraft($pdo, ['type' => 'rehearsal_reminder', 'dienst_id' => (int)$reh['id'], 'choir_id' => $choirId,
                    'milestone' => '2d-before', 'recipients' => $recips, 'subject' => $mail['subject'],
                    'body_html' => $mail['html'], 'body_text' => $mail['text'], 'trigger_date' => $today])) {
                    $out['rehearsal_reminder']++; $out['details'][] = "reminder: {$choir['Name']} ({$reh['Datum']})";
                }
            }
        }
    }

    /* 3) oneanddone_invite — jeder Dienst, bei dem der One & Done Choir eingeteilt ist (kein Rhythmus
          wie „1st of Month"), 14 und 7 Tage vorher. Fällig ist der Meilenstein, in dessen Fenster der
          Dienst gerade liegt: ein verpasster Lauf oder ein spät eingeteilter Dienst wird nachgeholt.
          Ist schon das 7-Tage-Fenster erreicht, entsteht nur noch dieser Entwurf. Ein Entwurf je
          Dienst und Meilenstein, auch wenn mehrere One & Done Choirs eingeteilt sind. */
    if (autoBool('automation_oneanddone_enabled', true)) {
        $odChoirs = autoOneAndDoneChoirIds($pdo);
        if (!$odChoirs) $out['details'][] = 'invite: no choir named "One & Done" or "One and Done"';
        $services = [];
        if ($odChoirs) {
            $st = $pdo->prepare(
                "SELECT d.id, d.Datum, d.Uhrzeit, d.WarmUp, d.Feast, d.Offertory, d.PostCommunionAnthem AS Anthem, sc.ChoirID
                 FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id
                 WHERE sc.ChoirID IN (" . implode(',', $odChoirs) . ") AND d.Datum > ? AND d.Datum <= ?
                   AND (d.Auswahl IS NULL OR d.Auswahl NOT IN ($rt))
                 ORDER BY d.Datum, d.Uhrzeit, sc.ChoirID");
            $st->execute([$today, church_day_modify($today, '+14 days')]);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $services[$row['id']] ??= $row + ['choirIds' => []];
                $services[$row['id']]['choirIds'][] = (int)$row['ChoirID'];
            }
        }
        // Nur Entwürfe der One & Done Choirs zählen (alte Entwürfe der früheren Rhythmus-Regel nicht).
        $odIn = implode(',', $odChoirs ?: [0]);
        $exists = $pdo->prepare("SELECT 1 FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = ? AND Milestone = ? AND ChoirID IN ($odIn) LIMIT 1");
        $sent14 = $pdo->prepare("SELECT 1 FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = ? AND Milestone = '14d' AND Status = 'sent' AND ChoirID IN ($odIn) LIMIT 1");
        // Der 7-Tage-Entwurf löst einen noch offenen 14-Tage-Entwurf ab: nie zwei Einladungen zum Freigeben.
        $supersede = $pdo->prepare("UPDATE AutomationDrafts SET Status = 'dismissed', modified_at = NOW(), modified_by = 'automation-cron'
            WHERE Type = 'oneanddone_invite' AND DienstID = ? AND Milestone = '14d' AND Status = 'draft'");
        $retire14 = function (array $svc) use ($supersede, &$out): void {
            $supersede->execute([(int)$svc['id']]);
            if (!$supersede->rowCount()) return;
            $out['details'][] = "invite[14d] dismissed: {$svc['Datum']}, replaced by the 7-day draft";
            // Auch ein bearbeiteter Entwurf: der Text bleibt unter „Dismissed" lesbar.
            $out['notices'][] = 'The unsent 14-day One & Done invitation for ' . autoFmtDate($svc['Datum'])
                . ' was replaced by the 7-day draft. You find it under Dismissed.';
        };
        foreach ($services as $svc) {
            try {
                $daysLeft = (int)church_parse_day($today)->diff(church_parse_day(substr((string)$svc["Datum"], 0, 10)))->days;
                $ms = $daysLeft <= 7 ? '7d' : '14d';
                $exists->execute([(int)$svc['id'], $ms]);
                if ($exists->fetchColumn()) {
                    if ($ms === '7d') $retire14($svc);   // ein früher fehlgeschlagenes Ablösen nachholen
                    continue;
                }
                $choirId = $svc['choirIds'][0];
                $choir = autoGetChoir($pdo, $choirId); if (!$choir) continue;
                [$recips, $empty] = autoOneAndDoneRecipients($pdo, $svc['choirIds']);
                if (!$recips) {
                    $why = [
                        'deleted'    => 'the recipient choirs chosen in Email Templates no longer exist, choose them again there',
                        'configured' => 'the recipient choirs chosen in Email Templates have no members with an email address',
                        'choir'      => "the {$choir['Name']} has no members with an email address",
                    ][$empty];
                    $out['details'][] = "invite[$ms] skipped: {$svc['Datum']}, $why";
                    $out['notices'][] = 'No One & Done invitation for ' . autoFmtDate($svc['Datum']) . ": $why.";
                    continue;
                }
                $sent = false;
                if ($ms === '7d') { $sent14->execute([(int)$svc['id']]); $sent = (bool)$sent14->fetchColumn(); }
                $mail = autoBuildOneAndDoneInvite($pdo, $choir, $svc, $ms, $daysLeft, $sent);
                if (autoUpsertDraft($pdo, ['type' => 'oneanddone_invite', 'dienst_id' => (int)$svc['id'], 'choir_id' => $choirId,
                    'milestone' => $ms, 'recipients' => $recips, 'subject' => $mail['subject'],
                    'body_html' => $mail['html'], 'body_text' => $mail['text'], 'trigger_date' => $today])) {
                    $out['oneanddone_invite']++; $out['details'][] = "invite[$ms]: {$choir['Name']} ({$svc['Datum']})";
                    if ($ms === '7d') $retire14($svc);
                }
            } catch (Throwable $e) {
                // Ein Dienst, der scheitert, hält die übrigen nicht auf.
                error_log('[automation] oneanddone_invite ' . ($svc['id'] ?? '?') . ': ' . $e->getMessage());
                $out['details'][] = "invite failed: {$svc['Datum']}, " . $e->getMessage();
                $out['notices'][] = 'The One & Done invitation for ' . autoFmtDate($svc['Datum']) . ' could not be drafted: ' . $e->getMessage();
            }
        }
    }

    $out['notices'] = array_values(array_unique($out['notices']));

    return $out;
}

function autoGetChoir(PDO $pdo, int $id): ?array {
    static $cache = [];
    if (!isset($cache[$id])) {
        $st = $pdo->prepare("SELECT id, Name, ServiceFrequency FROM Choirs WHERE id = ?");
        $st->execute([$id]);
        $cache[$id] = $st->fetch(PDO::FETCH_ASSOC) ?: null;
    }
    return $cache[$id];
}
