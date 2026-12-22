<?php
/**
 * scripts/rehearsal-folders-cron.php — Mappen-Todos für die Chorproben (api/rehearsal-folders-lib.php), stündlich per Cron.
 * Gast-Mappen für Proben der nächsten 7 Tage abgleichen; am Probentag ab 6 Uhr die Pianisten-Mappe mit Reihenfolge-PDF.
 */
if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/rehearsal-folders-lib.php';
require_once __DIR__ . '/../api/binder-todos-lib.php';   // mittwochs „Prepare liturgical binder“ (25.10.2026)

$log = fn($m) => print('[' . church_log_stamp() . '] ' . $m . "\n");
try {
    $n = rfSync(getDB(), null, true);
    if ($n) $log("rehearsal folders: $n to-do(s) changed");
    $b = tbSync(getDB());
    if ($b) $log("liturgical binders: $b to-do(s) created");
} catch (Throwable $e) {
    $log('FEHLER: ' . $e->getMessage());
    exit(1);
}
