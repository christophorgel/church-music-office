<?php
/**
 * scripts/license-credits-extract.php — CLI: Copyright-Zeile fürs Bulletin aus den Noten-PDFs (OLQA, 06.10.2026).
 *
 * Für Gemeindegesang (src/core/license-info.js: Kategorien 4, 5, 9, 22, 23), der in Gottesdiensten
 * eines Zeitraums vorkommt und noch keine Works.CopyrightText hat: die Quellen-/Copyright-Angabe
 * des Notenblatts wörtlich abschreiben lassen und in Works.CopyrightText eintragen.
 * Steht wörtlich ein eindeutiger OneLicense-Verlag hinter dem ©, wird Works.LicenseSource =
 * 'onelicense' vorbefüllt (nur wenn leer). Ohne © bleibt die Lizenz leer — license-info.js leitet
 * daraus „gemeinfrei" ab.
 *
 * Vorbefüllung, keine Endwerte: der Music Director sieht und bestätigt sie beim „Ready"-Klick
 * bzw. im Archiv-Feld „Copyright". Geschrieben wird NUR in leere Felder; jede Änderung steht mit
 * altem Wert in olqa-data/license-credits-<datum>.jsonl (zurückdrehbar).
 *
 * Wo steht die Angabe? Nacheinander probiert, bis etwas lesbar ist:
 *   1. Fuß der letzten Seite (Gesangbuch-Blätter)
 *   2. Fuß der ersten Seite (Einzelausgaben von OCP/GIA)
 *   3. ganze erste Seite
 *
 * Usage:
 *   php scripts/license-credits-extract.php --dry-run                 # nur lesen
 *   php scripts/license-credits-extract.php                           # Zeitraum 2026-08-01..2026-12-31
 *   php scripts/license-credits-extract.php --from=2026-01-01 --to=2027-06-30 --limit=200
 *   php scripts/license-credits-extract.php --work=1985 --dry-run     # ein Werk
 *   php scripts/license-credits-extract.php --hymnals --shard=0/3     # OneLicense-Gesangbücher, Arbeiter 0 von 3
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/claude-service.php';
require_once __DIR__ . '/../api/DriveClient.php';
require_once __DIR__ . '/../api/license-credits-lib.php';

set_time_limit(0);

$opts   = getopt('', ['from::', 'to::', 'limit::', 'work::', 'dry-run', 'hymnals', 'shard::', 'composer::']);
// --composer=ID: alle Gemeindegesang-Stücke eines Komponisten (z. B. --composer=4031)
$composerOne = isset($opts['composer']) ? (int)$opts['composer'] : 0;
// --hymnals: statt der Gottesdienste alle Gemeindegesang-Stücke aus Gesangbüchern mit „Report to OneLicense"
$hymnals = array_key_exists('hymnals', $opts);
[$shardI, $shardN] = preg_match('#^(\d+)/(\d+)$#', (string)($opts['shard'] ?? ''), $sm) ? [(int)$sm[1], max(1, (int)$sm[2])] : [0, 1];
$from   = $opts['from'] ?? '2026-08-01';
$to     = $opts['to'] ?? '2026-12-31';
$limit  = max(1, (int)($opts['limit'] ?? 500));
$dryRun = array_key_exists('dry-run', $opts);
$workOne = isset($opts['work']) ? (int)$opts['work'] : 0;

/** Gemeindegesang (wie PRINTED_CATEGORY_IDS in src/core/license-info.js). */
const LCE_CATEGORIES = [4, 5, 9, 22, 23, 28];

$pdo = getDB();
$claude = new ClaudeService();
$drive = new DriveClient();
if (!$drive->isConnected()) { fwrite(STDERR, "Google Drive nicht verbunden — Abbruch.\n"); exit(1); }

$works = $workOne ? lceOne($pdo, $workOne)
    : ($composerOne ? lceComposerCandidates($pdo, $composerOne, $limit)
    : ($hymnals ? lceHymnalCandidates($pdo, $limit) : lceCandidates($pdo, $from, $to, $limit)));
if ($shardN > 1) $works = array_values(array_filter($works, fn($w) => (int)$w['id'] % $shardN === $shardI));
printf("%d Werke ohne Copyright-Zeile (%s)%s%s\n", count($works), $hymnals ? 'OneLicense-Gesangbücher' : "$from … $to",
    $shardN > 1 ? " [shard $shardI/$shardN]" : '', $dryRun ? ' — DRY RUN' : '');

$logFile = dirname(__DIR__, 2) . '/olqa-data/license-credits-' . church_today() . '.jsonl';
$n = ['credit' => 0, 'onelicense' => 0, 'none' => 0, 'nofile' => 0, 'error' => 0];

foreach ($works as $w) {
    $wid = (int)$w['id'];
    try {
        $file = lcePickFile($pdo, $wid) ?? ($w['ParentWorkID'] ? lcePickFile($pdo, (int)$w['ParentWorkID']) : null);
        if (!$file) { $n['nofile']++; printf("  #%-6d %-45s — kein PDF\n", $wid, mb_substr($w['Title'], 0, 45)); continue; }

        // Lesen + Vorschlag: api/license-credits-lib.php (dieselbe Regel wie beim Upload)
        $pdf = tempnam(sys_get_temp_dir(), 'lce_') . '.pdf';
        try {
            if (!$drive->downloadToFile($file['drive_file_id'], $pdf) || filesize($pdf) < 500) { $n['error']++; printf("  #%-6d Download fehlgeschlagen\n", $wid); continue; }
            $credit = lcCreditFromPdf($claude, $pdf);
        } finally {
            @unlink($pdf);
        }
        if ($credit === '') { $n['none']++; printf("  #%-6d %-45s — keine Angabe gefunden\n", $wid, mb_substr($w['Title'], 0, 45)); continue; }
        $sug = lcSuggestion($credit, (string)$w['Title'], (int)($w['ComposerID'] ?? 0) ?: null);
        if (!$sug['copyright']) {
            $n['none']++;
            printf("  #%-6d %-45s — ohne Jahr, leer gelassen (gelesen: %s)\n", $wid, mb_substr($w['Title'], 0, 45), mb_substr(str_replace("\n", ' | ', $credit), 0, 70));
            continue;
        }
        $credit = $sug['copyright'];
        $source = $sug['license'] === 'onelicense' ? 'onelicense' : null;
        $fields = ['CopyrightText' => $credit];
        if ($source && trim((string)$w['LicenseSource']) === '') $fields['LicenseSource'] = $source;
        printf("  #%-6d %-45s %s%s\n", $wid, mb_substr($w['Title'], 0, 45),
            mb_substr(str_replace("\n", ' | ', $credit), 0, 90), isset($fields['LicenseSource']) ? '  → OneLicense' : '');

        if (!$dryRun) {
            $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($fields)));
            $st = $pdo->prepare("UPDATE Works SET $set, modified_at = NOW(), modified_by = 'license-credits-extract'
                                  WHERE id = ? AND (CopyrightText IS NULL OR CopyrightText = '')");
            $st->execute([...array_values($fields), $wid]);
            if ($st->rowCount()) {
                require_once __DIR__ . '/../api/activity-log.php';
                churchActivityLog($pdo, 'update', 'Works', $wid, $fields, null, 'license-credits-extract');
                file_put_contents($logFile, json_encode([
                    'work_id' => $wid, 'file_id' => (int)$file['id'], 'set' => $fields,
                    'prev' => ['CopyrightText' => $w['CopyrightText'], 'LicenseSource' => $w['LicenseSource']],
                    'at' => church_log_stamp(),
                ], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
            }
        }
        $n['credit']++;
        if (isset($fields['LicenseSource'])) $n['onelicense']++;
    } catch (Throwable $e) {
        $n['error']++;
        printf("  #%-6d FEHLER %s\n", $wid, $e->getMessage());
    }
}
printf("\nCopyright-Zeile: %d (davon OneLicense vorbefüllt: %d) · keine Angabe: %d · kein PDF: %d · Fehler: %d\n",
    $n['credit'], $n['onelicense'], $n['none'], $n['nofile'], $n['error']);
if (!$dryRun && $n['credit']) echo "Protokoll: $logFile\n";

// ─────────────────────────────────────────────────────────────

/** Gemeindegesang aus den Gottesdiensten des Zeitraums, noch ohne eigene Copyright-Zeile. */
function lceCandidates(PDO $pdo, string $from, string $to, int $limit): array {
    $cols = $pdo->query("SELECT COLUMN_NAME FROM information_schema.COLUMNS
                          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Dienste' AND DATA_TYPE IN ('bigint','int')
                            AND COLUMN_NAME NOT IN ('id','sequence','BenutzerID','OrganistID','Auswahl','ServiceMusicDienstID')")
                ->fetchAll(PDO::FETCH_COLUMN);
    foreach ([$from, $to] as $d) if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)) throw new InvalidArgumentException("Datum $d");
    $union = implode(' UNION ', array_map(fn($c) => "SELECT `$c` AS w FROM Dienste WHERE Datum BETWEEN '$from' AND '$to' AND `$c` > 0", $cols));
    // Messteile/Verse ohne eigene Zeile: der Sammelband wird mit abgefragt (eine Zeile für alle Teile)
    $sql = "SELECT DISTINCT w.id, w.Title, w.ParentWorkID, w.CopyrightText, w.LicenseSource, w.ComposerID
              FROM ($union) u JOIN Works w ON w.id = u.w
             WHERE w.CategoryID IN (" . implode(',', LCE_CATEGORIES) . ")
               AND (w.CopyrightText IS NULL OR w.CopyrightText = '')
             ORDER BY w.id LIMIT " . (int)$limit;
    return $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
}

/** Gemeindegesang aus Gesangbüchern mit „Report to OneLicense", noch ohne Copyright-Zeile. */
function lceHymnalCandidates(PDO $pdo, int $limit): array {
    return $pdo->query("SELECT w.id, w.Title, w.ParentWorkID, w.CopyrightText, w.LicenseSource, w.ComposerID
                          FROM Works w JOIN Hymnals h ON h.id = w.HymnalsID AND h.ReportOneLicense = 1
                         WHERE w.CategoryID IN (" . implode(',', LCE_CATEGORIES) . ")
                           AND (w.CopyrightText IS NULL OR w.CopyrightText = '')
                         ORDER BY w.id LIMIT " . (int)$limit)->fetchAll(PDO::FETCH_ASSOC);
}

/** Gemeindegesang eines Komponisten, noch ohne Copyright-Zeile. */
function lceComposerCandidates(PDO $pdo, int $composerId, int $limit): array {
    $st = $pdo->prepare("SELECT id, Title, ParentWorkID, CopyrightText, LicenseSource, ComposerID FROM Works
                          WHERE ComposerID = ? AND CategoryID IN (" . implode(',', LCE_CATEGORIES) . ")
                            AND (CopyrightText IS NULL OR CopyrightText = '') ORDER BY id LIMIT " . (int)$limit);
    $st->execute([$composerId]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function lceOne(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT id, Title, ParentWorkID, CopyrightText, LicenseSource, ComposerID FROM Works WHERE id = ?");
    $st->execute([$id]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function lcePickFile(PDO $pdo, int $workId): ?array {
    $st = $pdo->prepare("SELECT id, FileName, drive_file_id FROM Files
                          WHERE WorksID = ? AND storage = 'drive' AND drive_file_id IS NOT NULL ORDER BY id");
    $st->execute([$workId]);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if (preg_match('/\.pdf$/i', (string)$r['FileName'])) return $r;
    }
    return null;
}
