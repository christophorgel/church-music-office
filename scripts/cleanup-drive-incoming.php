<?php
/**
 * scripts/cleanup-drive-incoming.php — verwaiste Direkt-Uploads aufräumen.
 *
 * Verschiebt Dateien im Drive-Staging-Ordner Archiv/_incoming, die älter als N Stunden sind
 * (Default 48), in den Drive-Papierkorb (wiederherstellbar). Angehängte Dateien liegen im
 * Werkordner und sind nicht betroffen.
 *
 * Run: php scripts/cleanup-drive-incoming.php [--dry-run] [--hours=48]
 * (Nicht per Cron eingeplant.)
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../api/drive-upload-lib.php';

$dryRun = in_array('--dry-run', $argv, true);
$hours = DU_MAX_AGE_HOURS;
foreach ($argv as $a) {
    if (preg_match('/^--hours=(\d+)$/', $a, $m)) $hours = max(1, (int)$m[1]);
}

$drive = new DriveClient();
if (!$drive->isConnected()) { fwrite(STDERR, "Google Drive not connected\n"); exit(1); }

$res = duCleanupIncoming($drive, $hours, $dryRun);
echo ($dryRun ? '[dry-run] ' : '') . 'checked ' . $res['checked'] . ', ' . ($dryRun ? 'would trash ' : 'trashed ') . count($res['trashed']) . " (older than {$hours} h)\n";
foreach ($res['trashed'] as $f) echo '  - ' . $f['name'] . ' (' . ($f['createdTime'] ?? '?') . ")\n";
