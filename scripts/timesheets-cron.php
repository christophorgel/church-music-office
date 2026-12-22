<?php
/**
 * scripts/timesheets-cron.php — täglich: Stundenzettel des laufenden Zeitraums ausfüllen und
 * (nur wenn in Settings → Payroll & Timesheets eingeschaltet) Mitarbeiter benachrichtigen:
 *   - „Timesheet ready"   einmal je Zettel, sobald er Einträge hat
 *   - Erinnerung          am Tag vor der Frist bzw. am Fristtag, wenn noch nicht unterschrieben
 * Ohne eingeschaltete Schalter oder solange das Modul nicht für Mitarbeiter freigeschaltet ist,
 * wird nur ausgefüllt, nichts verschickt.
 *
 * Aufruf (Cron, z. B. 7:00):  /opt/plesk/php/8.3/bin/php scripts/timesheets-cron.php >> logs/timesheets-cron.log 2>&1
 *   --dry-run   nur anzeigen, wer benachrichtigt würde
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/timesheets-lib.php';

$dry = in_array('--dry-run', $argv, true);
$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$cfg = tsConfig($pdo);
$today = tsToday();
$period = tsPeriodFor($pdo, $cfg, $today);
$n = tsEnsurePeriod($pdo, $cfg, $period);
echo church_log_stamp() . " period {$period['StartDate']}..{$period['EndDate']} ensured ($n changes)\n";

if (!$cfg['enabled'] || (!$cfg['notify']['ready'] && !$cfg['notify']['reminder'])) {
    echo "  notifications off\n";
    exit(0);
}

$s = $pdo->prepare("SELECT t.id FROM Timesheets t WHERE t.PeriodID = ? AND t.Kind = 'timesheet' AND t.Status IN ('draft', 'returned')");
$s->execute([$period['id']]);
foreach ($s->fetchAll(PDO::FETCH_COLUMN) as $id) {
    $sheet = tsSheetRow($pdo, (int)$id);
    $lines = array_filter(tsLines($pdo, (int)$id), fn($l) => !(int)$l['Deleted']);
    if (!$lines) continue;
    if ($cfg['notify']['ready'] && !$sheet['NotifiedReadyAt']) {
        echo "  ready → {$sheet['PersonName']}\n";
        if (!$dry) {
            tsNotifyEmployee($pdo, $sheet, 'ready');
            $pdo->prepare("UPDATE Timesheets SET NotifiedReadyAt = NOW() WHERE id = ?")->execute([$id]);
        }
    }
    $dueSoon = $sheet['Deadline'] && $today >= tsAddDays($sheet['Deadline'], -1) && $today <= $sheet['Deadline'];
    if ($cfg['notify']['reminder'] && $dueSoon && !$sheet['RemindedAt']) {
        echo "  reminder → {$sheet['PersonName']}\n";
        if (!$dry) {
            tsNotifyEmployee($pdo, $sheet, 'reminder');
            $pdo->prepare("UPDATE Timesheets SET RemindedAt = NOW() WHERE id = ?")->execute([$id]);
        }
    }
}
