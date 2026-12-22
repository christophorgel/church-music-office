<?php
/**
 * scripts/housekeeping-cron.php — Tägliche Aufräumarbeiten (CLI only).
 *
 * 1. uploads/.score-thumbs: gecachte Drive-Quell-PDFs (drive_*.pdf) > 14 Tage löschen
 *    (Thumbs bleiben; fehlende Quelle wird bei Bedarf neu von Drive geladen),
 *    JPG-Thumbnails > 180 Tage löschen (werden bei Bedarf neu gerendert).
 * 2. /tmp-Leichen der Render-/Importpfade (drv_*, score_*, ai_*, pc_*, giarec_*) > 1 Tag.
 * 3. uploads/bulk-import-temp + uploads/.cache/*.tmp > 1 Tag.
 * 4. Log-Deckel: church/logs/*.log > 10 MB werden auf die letzten 2.000 Zeilen gekürzt.
 * 5. Reminders (Glocke) > 14 Tage löschen — so alt sind sie erledigt, und die Glocke zeigt
 *    ohnehin nur die letzten 14 Tage (api/reminders.php).
 *
 * Cron: täglich 04:40 — php scripts/housekeeping-cron.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

$base = dirname(__DIR__);
require_once $base . '/api/env-loader.php';   // church_log_stamp(), church_scores_dir()
$log = fn(string $m) => print('[' . church_log_stamp() . '] ' . $m . "\n");   // parish wall clock, with its offset

/** Löscht Dateien nach Muster + Mindestalter; liefert [anzahl, bytes]. */
function hkPurge(string $glob, int $maxAgeSec): array {
    $n = 0; $bytes = 0; $cut = time() - $maxAgeSec;
    foreach (glob($glob) ?: [] as $f) {
        if (!is_file($f) || filemtime($f) > $cut) continue;
        $bytes += filesize($f) ?: 0;
        if (@unlink($f)) $n++;
    }
    return [$n, $bytes];
}
$fmt = fn(int $b) => $b >= 1073741824 ? round($b / 1073741824, 2) . ' GB' : round($b / 1048576, 1) . ' MB';

// 1) Score-Thumbs-Cache
[$n1, $b1] = hkPurge($base . '/uploads/.score-thumbs/drive_*.pdf', 14 * 86400);
[$n2, $b2] = hkPurge($base . '/uploads/.score-thumbs/*.jpg', 180 * 86400);
$log("score-thumbs: $n1 Quell-PDFs ({$fmt($b1)}), $n2 alte Thumbs ({$fmt($b2)}) gelöscht.");

// 2) /tmp-Leichen
$tn = 0; $tb = 0;
foreach (['drv_*', 'score_*', 'ai_*', 'pc_*', 'giarec_*', 'aitoc_*'] as $pat) {
    [$n, $b] = hkPurge('/tmp/' . $pat, 86400);
    $tn += $n; $tb += $b;
    // aitoc_-Verzeichnisse (leer nach Datei-Purge) entfernen
    foreach (glob('/tmp/' . $pat, GLOB_ONLYDIR) ?: [] as $d) { if (filemtime($d) < time() - 86400) @rmdir($d); }
}
$log("/tmp: $tn Leichen ({$fmt($tb)}) gelöscht.");

// 3) Temp-Uploads
[$n3, $b3] = hkPurge($base . '/uploads/bulk-import-temp/*', 86400);
[$n4, $b4] = hkPurge($base . '/uploads/.cache/*.tmp', 86400);
$log('temp-uploads: ' . ($n3 + $n4) . " Dateien ({$fmt($b3 + $b4)}) gelöscht.");

// 3b) Noten-Zwischenspeicher von download.php (ganze Drive-PDFs, Seitenbereiche, Vorschau-Kopien):
//     nach 30 Tagen weg — wird beim naechsten Aufruf neu geholt.
$nc = 0; $bc = 0;
foreach (['*_p*.pdf', '*_media.*', '*.prev.none', '*.prev.lock'] as $pat) {
    [$n, $b] = hkPurge($base . '/uploads/.cache/' . $pat, 30 * 86400);
    $nc += $n; $bc += $b;
}
$log("noten-cache: $nc Dateien ({$fmt($bc)}) gelöscht.");

// 3c) Import-Papierkorb (Server-Ordner/.deleted, „Delete" im Archiv-Import) nach 30 Tagen leeren
try {
    $inbox = rtrim(getenv('APP_INBOX_DIR') ?: (dirname(church_scores_dir()) . '/inbox'), '/');
    [$nd, $bd] = hkPurge($inbox . '/.deleted/*', 30 * 86400);
    $log("import-papierkorb: $nd Dateien ({$fmt($bd)}) gelöscht.");
} catch (Throwable $e) { $log('import-papierkorb: ' . $e->getMessage()); }

// 4) Log-Deckel (10 MB → letzte 2.000 Zeilen behalten)
foreach (glob($base . '/logs/*.log') ?: [] as $lf) {
    if (filesize($lf) <= 10 * 1048576) continue;
    $size = filesize($lf);
    $tail = [];
    $fp = fopen($lf, 'rb');
    fseek($fp, max(0, $size - 2097152));   // letzte ~2 MB lesen reicht für 2.000 Zeilen
    $tail = array_slice(explode("\n", (string)stream_get_contents($fp)), -2000);
    fclose($fp);
    file_put_contents($lf, "[housekeeping: gekürzt " . church_log_stamp() . ", war {$fmt($size)}]\n" . implode("\n", $tail));
    $log('log gekürzt: ' . basename($lf) . " (war {$fmt($size)}).");
}

// 4b) Rate-Limit-Zähler (eine Datei je IP: logs/ratelimit für Kalender-Feed und Hochzeitsportal,
//     /tmp/rate_limits für Login-Versuche) älter als 1 Tag — sonst wächst der Ordner unbegrenzt.
[$nr1, $br1] = hkPurge($base . '/logs/ratelimit/*.json', 86400);
[$nr2, $br2] = hkPurge(sys_get_temp_dir() . '/rate_limits/*.json', 86400);
[$nr3, $br3] = hkPurge(sys_get_temp_dir() . '/church_rate_*.json', 86400);
$log('rate-limits: ' . ($nr1 + $nr2 + $nr3) . ' alte Zähler gelöscht.');

// 5) Reminders (Glocke) älter als 14 Tage — die Glocke zeigt ohnehin nur die letzten 14 Tage.
try {
    require_once $base . '/api/db.php';
    $stmt = getDB()->prepare("DELETE FROM Reminders WHERE created_at < NOW() - INTERVAL 14 DAY");
    $stmt->execute();
    $log('reminders: ' . $stmt->rowCount() . ' Meldungen älter als 14 Tage gelöscht.');
} catch (\Throwable $e) {
    $log('reminders: Aufräumen fehlgeschlagen — ' . $e->getMessage());
}

// 6) Chor-Mitgliedschaften mit Enddatum: ActiveUntil = letzter Tag, ab dem Tag danach inaktiv (15.10.2026).
//    Bis dahin bleibt die Person voll im Chor (Sitzordnung, Anwesenheit, Übungsseite).
try {
    require_once $base . '/api/env-loader.php';
    require_once $base . '/api/db.php';
    $stmt = getDB()->prepare("UPDATE ChoirMembers SET Active = 0, modified_at = NOW(), modified_by = 'cron:member-until'
                              WHERE Active = 1 AND ActiveUntil IS NOT NULL AND ActiveUntil < ?");
    $stmt->execute([church_today()]);
    $log('choir-members: ' . $stmt->rowCount() . ' Mitgliedschaft(en) mit abgelaufenem Enddatum beendet.');
} catch (\Throwable $e) {
    $log('choir-members: Enddatum prüfen fehlgeschlagen — ' . $e->getMessage());
}

// 7) Payroll: am Zahltag (Freitag nach der Abgabefrist) die Buchungen der Periode im Budget auf „Paid" (26.10.2026)
try {
    require_once $base . '/api/db.php';
    require_once $base . '/api/timesheets-lib.php';
    $pdo = getDB();
    $log('payroll: ' . tsMarkPaidAfterPayday($pdo, tsConfig($pdo), tsToday()) . ' Budget-Zeile(n) nach dem Zahltag auf Paid gesetzt.');
} catch (\Throwable $e) {
    $log('payroll: Paid setzen fehlgeschlagen — ' . $e->getMessage());
}

$log('Housekeeping fertig.');
