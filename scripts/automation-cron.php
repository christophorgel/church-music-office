<?php
/**
 * scripts/automation-cron.php — Tägliche Automations-Entwürfe (CLI only).
 * Erzeugt Mail-ENTWÜRFE (choir_thanks / rehearsal_reminder / oneanddone_invite).
 * KEIN Versand — Freigabe erfolgt manuell in Settings → Automationen.
 *
 * Cron: täglich 06:00 — /opt/plesk/php/8.3/bin/php scripts/automation-cron.php
 * Optionen: --date=YYYY-MM-DD (Testlauf für ein bestimmtes „heute")
 */
if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../api/env-loader.php';   // church_log_stamp(), church_parse_day()
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/automation-lib.php';
ini_set('memory_limit', '256M');

$today = null;
foreach ($argv as $a) if (str_starts_with($a, '--date=')) $today = substr($a, 7);

$log = fn($m) => print('[' . church_log_stamp() . '] ' . $m . "\n");   // parish wall clock, with its offset
if ($today !== null && (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $today) || church_parse_day($today) === null)) {
    $log("FEHLER: --date=$today ist kein Tag");
    exit(1);
}
try {
    $res = automationRun(getDB(), $today);
    $log("Entwürfe erstellt — thanks: {$res['choir_thanks']}, reminder: {$res['rehearsal_reminder']}, invite: {$res['oneanddone_invite']}");
    foreach ($res['details'] as $d) $log("  • $d");
    // Einzelne Dienste gescheitert: der Lauf ging weiter, aber der Cron soll es melden.
    if (preg_grep('/ failed: /', $res['details'])) exit(2);
} catch (Throwable $e) {
    $log('FEHLER: ' . $e->getMessage());
    exit(1);
}
