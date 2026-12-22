<?php
/**
 * scripts/payroll-reminder-cron.php — Payroll-Erinnerung (api/payroll-reminder-lib.php), täglich per Cron.
 * Verschickt nur, wenn in Settings → Automations freigeschaltet und heute der Versandtag ist.
 * Optionen: --date=YYYY-MM-DD (so tun, als wäre heute dieser Tag), --preview (nur anzeigen, nichts senden)
 */
if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }
require_once __DIR__ . '/../api/payroll-reminder-lib.php';

$today = null; $preview = false;
foreach ($argv as $a) {
    if (preg_match('/^--date=(\d{4}-\d{2}-\d{2})$/', $a, $m)) $today = $m[1];
    if ($a === '--preview') $preview = true;
}
$log = fn($m) => print('[' . church_log_stamp() . '] ' . $m . "\n");
try {
    $pdo = getDB();
    if ($preview) {
        $p = prPreview($pdo, $today, false);
        echo json_encode($p, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), "\n";
        exit;
    }
    $r = prRun($pdo, $today);
    $log("payroll reminder: sent {$r['sent']} — {$r['note']}" . (!empty($r['skipped']) ? ' — skipped: ' . implode('; ', $r['skipped']) : ''));
} catch (Throwable $e) {
    $log('FEHLER: ' . $e->getMessage());
    exit(1);
}
