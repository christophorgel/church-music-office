<?php
/**
 * scripts/email-digest-cron.php — Wöchentlicher Email-Digest (Sonntagnacht).
 *
 * Pro User mit aktivem `Chor` oder `Kantor` Flag:
 *  1. Stellt seinen persönlichen Wochenausblick zusammen (Dienste der nächsten 7 Tage)
 *  2. Lässt Claude eine freundliche Wochen-Zusammenfassung schreiben
 *  3. Sendet die Mail via `make.com`-Webhook (gleiches Pattern wie /admin)
 *
 * Aktivierung: `INSERT INTO AppConfig (Key, Value, Type) VALUES ('email_digest_enabled', 'true', 'bool')`
 * Opt-Out pro User: `INSERT INTO AppConfig (Key, Value, Type) VALUES ('email_digest_optout_{user_id}', 'true', 'bool')`
 *
 * Cron: stündlich (5 * * * *). Verschickt wird einmal pro Woche, beim ersten Lauf ab Sonntag 20 Uhr
 * in der Pfarrei (APP_TIMEZONE), so bleibt der Digest auch über die Zeitumstellung dort; war der
 * Server um 20 Uhr aus, holt ein späterer Lauf am selben Abend ihn nach (scripts/lib/email-digest-lib.php).
 * --now schickt sofort (von Hand); an einem Sonntag zählt das als der Versand der Woche.
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/claude-service.php';
require_once __DIR__ . '/../api/mail-helper.php';   // sendChurchMail (provider-routing: Gmail/Make)
require_once __DIR__ . '/lib/email-digest-lib.php';   // when the digest goes out

// Sonntag ab 20 Uhr, Pfarrei-Zeit (der Server laeuft in UTC)
$force = in_array('--now', $argv ?? [], true);
if (!$force && !digestTime()) {
    // Die alte Crontab-Zeile (sonntags 20:00 UTC) laeuft am Nachmittag der Pfarrei: im Log sagen
    if (digestOldCrontabRun()) {
        echo church_log_stamp() . " email-digest: not due yet (Sunday 8 PM in the parish). The crontab still runs it weekly; it has to run hourly: 5 * * * * (scripts/README.md)\n";
    }
    exit(0);
}

$pdo = getDB();

// Einmal pro Woche: der Sonntag des letzten Versands
$lastSent = digestLastSent($pdo);
if (!$force && !digestDue($lastSent)) exit(0);

// Feature-Flag
$enabled = $pdo->query("SELECT Value FROM AppConfig WHERE `Key`='email_digest_enabled' LIMIT 1")->fetchColumn();
if ($enabled !== 'true' && $enabled !== '1') {
    echo "email-digest: disabled (AppConfig.email_digest_enabled != true)\n";
    exit(0);
}

// Opt-Outs laden
$optOuts = [];
foreach ($pdo->query("SELECT `Key` FROM AppConfig WHERE `Key` LIKE 'email_digest_optout_%'")->fetchAll(PDO::FETCH_COLUMN) as $k) {
    if (preg_match('/^email_digest_optout_(\d+)$/', $k, $m)) {
        $optOuts[(int)$m[1]] = true;
    }
}

// Aktive User
$users = $pdo->query(
    "SELECT id, Vorname, Nachname, Email FROM Benutzer WHERE (Chor = 1 OR Kantor = 1) AND Email IS NOT NULL AND Email != ''"
)->fetchAll(PDO::FETCH_ASSOC);

$claude = null;
try { $claude = new ClaudeService(); } catch (\Throwable $e) { echo "email-digest: AI unavailable: " . $e->getMessage() . "\n"; }

// Die Woche vor dem Versand belegen: bricht ein Lauf mittendrin ab, bekommt die Mail niemand zweimal.
// Schlaegt jeder Versand fehl, wird das zurueckgenommen und der naechste Lauf versucht es wieder.
$claim = !$force || (int)church_now()->format('w') === DIGEST_WEEKDAY;
if ($claim) digestSetLastSent($pdo, church_today());
$attempted = 0;
$sent = 0;
// The week ahead: tomorrow (Monday) to next Sunday, parish calendar days (the server clock is UTC)
$weekStart = church_today('+1 day');
foreach ($users as $u) {
    $uid = (int)$u['id'];
    if (isset($optOuts[$uid])) continue;

    // Wochenausblick: Dienste wo User Cantor ist ODER sein Choir beteiligt
    $stmt = $pdo->prepare(
        "SELECT id, Datum, Uhrzeit, Feast, Auswahl,
                CASE WHEN BenutzerID = ? THEN 'Cantor' ELSE 'Choir' END AS role
         FROM Dienste
         WHERE Datum BETWEEN ? AND ? + INTERVAL 6 DAY
           AND (BenutzerID = ?)
         ORDER BY Datum, Uhrzeit
         LIMIT 20"
    );
    $stmt->execute([$uid, $weekStart, $weekStart, $uid]);
    $services = $stmt->fetchAll(PDO::FETCH_ASSOC);

    if (empty($services)) continue; // Nichts zu berichten

    // AI-Text (optional — wenn Bedrock verfügbar)
    $introText = "Hi {$u['Vorname']}, here's your music ministry week ahead at " . church_identity()['short'] . ":";
    if ($claude) {
        try {
            $bullets = array_map(fn($s) =>
                "- " . church_format_day($s['Datum'], 'D, M j') . " " . substr($s['Uhrzeit'] ?? '09:00', 0, 5)
                . " · " . ($s['Feast'] ?: 'Service') . " (as {$s['role']})",
                $services
            );
            $prompt = "Write a SHORT warm 2-sentence intro for a music ministry weekly digest.\n"
                    . "Addressee: {$u['Vorname']} {$u['Nachname']}.\n"
                    . "Upcoming role(s) this week:\n" . implode("\n", $bullets);
            $introText = $claude->ask($prompt, [
                'feature' => 'email-digest',
                'model' => ClaudeService::MODEL_FAST,
                'max_tokens' => 160,
            ]);
        } catch (\Throwable $e) { /* fallback auf Standard-Text */ }
    }

    // HTML-Body
    $rows = '';
    foreach ($services as $s) {
        $d = church_format_day($s['Datum'], 'D, M j');
        $t = substr($s['Uhrzeit'] ?? '09:00', 0, 5);
        $rows .= "<tr><td style='padding:6px 12px;border-bottom:1px solid #eee'>{$d} {$t}</td>"
               . "<td style='padding:6px 12px;border-bottom:1px solid #eee'>" . htmlspecialchars($s['Feast'] ?: 'Service') . "</td>"
               . "<td style='padding:6px 12px;border-bottom:1px solid #eee'><strong>{$s['role']}</strong></td></tr>";
    }
    $body = "<div style='font-family:sans-serif;max-width:600px'>"
          . "<p>" . htmlspecialchars(trim($introText)) . "</p>"
          . "<table style='width:100%;border-collapse:collapse;margin:12px 0'>"
          . "<tr style='background:#f3f4f6'><th style='text-align:left;padding:6px 12px'>When</th><th style='text-align:left;padding:6px 12px'>Service</th><th style='text-align:left;padding:6px 12px'>Role</th></tr>"
          . $rows . "</table>"
          . "<p style='color:#6b7280;font-size:12px'>" . htmlspecialchars(church_identity()['short']) . " Music Ministry · <a href='" . htmlspecialchars(church_identity()['url']) . "'>App</a></p>"
          . "</div>";

    // Versand via sendChurchMail (Gmail bei mail_provider=google, sonst Make)
    $attempted++;
    $res = sendChurchMail([$u['Email']], 'Your music week ahead · ' . church_identity()['short'], $body);
    if (!empty($res['ok'])) {
        $sent++;
    } else {
        echo "email-digest: send failed for {$u['Email']} (" . ($res['error'] ?? '?') . ")\n";
    }
}

if ($claim && $attempted > 0 && $sent === 0) digestSetLastSent($pdo, $lastSent);

echo church_log_stamp() . " email-digest: $sent gesendet\n";
