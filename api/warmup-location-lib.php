<?php
/**
 * api/warmup-location-lib.php — Ort des Einsingens (Choirs.WarmUpLocation + WarmUpLocationExceptions, Migration 168).
 * Gleiche Regel wie src/core/warmup-location.js: Ausnahme für das Datum, sonst der Standard-Ort des Chors.
 */

/** Ort für einen Chor an einem Tag ('' = keiner hinterlegt). $choir: Zeile aus Choirs (mind. die zwei Spalten). */
function warmupLocationForChoir(array $choir, string $date): string {
    $ex = json_decode((string)($choir['WarmUpLocationExceptions'] ?? ''), true);
    $d = substr($date, 0, 10);
    if (is_array($ex) && isset($ex[$d]) && trim((string)$ex[$d]) !== '') return trim((string)$ex[$d]);
    return trim((string)($choir['WarmUpLocation'] ?? ''));
}

/** Erster hinterlegter Ort unter mehreren Chören (Reihenfolge wie übergeben). */
function warmupLocation(PDO $pdo, array $choirIds, string $date): string {
    static $cache = [];
    foreach ($choirIds as $cid) {
        $cid = (int)$cid;
        if (!array_key_exists($cid, $cache)) {
            try {
                $st = $pdo->prepare("SELECT WarmUpLocation, WarmUpLocationExceptions FROM Choirs WHERE id = ?");
                $st->execute([$cid]);
                $cache[$cid] = $st->fetch(PDO::FETCH_ASSOC) ?: [];
            } catch (\Throwable $e) { $cache[$cid] = []; }   // Spalten fehlen (Migration 168 nicht gelaufen)
        }
        $loc = warmupLocationForChoir($cache[$cid], $date);
        if ($loc !== '') return $loc;
    }
    return '';
}
