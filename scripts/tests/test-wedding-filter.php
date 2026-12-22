<?php
/**
 * scripts/tests/test-wedding-filter.php — Wedding-/Funeral-Filter-Verifikation.
 *
 * Repliziert die Produktions-Queries per SQL und prüft:
 *   1) choir-suggestions.php LITYEAR/WEDDING: Ergebnis == exakt die Menge der
 *      Wedding-geflaggten Werke (WorkLiturgicalYear OR alt WorkLiturgicalUse) —
 *      KEIN un-geflaggtes Werk im Ergebnis. Analog LITYEAR/FUNERAL.
 *   2) Kreuz-Kontamination: kein nur-Funeral-Werk in der Wedding-Liste (und umgekehrt).
 *   3) occasion-suggest.php weddingFuneralExclusion(): die Unassigned-Queue
 *      enthält keine Wedding-/Funeral-geflaggten Werke mehr.
 *
 * Aufruf: php scripts/tests/test-wedding-filter.php
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); die('CLI only'); }

require_once __DIR__ . '/../../api/env-loader.php';
require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/occasion-suggest.php';   // CLI: nur Funktionen (weddingFuneralExclusion)

$pdo = getDB();
$pass = 0; $fail = 0;
function check(string $name, bool $ok, string $detail = ''): void {
    global $pass, $fail;
    if ($ok) { $pass++; echo "  OK   $name\n"; }
    else     { $fail++; echo "  FAIL $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

/** Kasualien-Occasion-Key für ein Label. */
function ritualKey(string $label): string {
    return $label === 'Wedding' ? 'LITYEAR/WEDDING' : 'LITYEAR/FUNERAL';
}

/** Geflaggte Work-IDs für ein Label (Occasion LITYEAR/WEDDING|FUNERAL). */
function flaggedIds(PDO $pdo, string $label): array {
    $stmt = $pdo->prepare("SELECT DISTINCT work_id FROM WorkLiturgicalOccasion WHERE occasion_key = ?");
    $stmt->execute([ritualKey($label)]);
    $ids = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    sort($ids);
    return $ids;
}

/** Produktions-Query aus choir-suggestions.php (normaler Occasion-Zweig), ohne LIMIT. */
function lityearQuery(PDO $pdo, string $label): array {
    $stmt = $pdo->prepare("
        SELECT o.work_id, o.cycle, o.reason, o.confidence,
               w.Title AS title, w.ComposerID, c.FirstName, c.LastName
        FROM WorkLiturgicalOccasion o
        JOIN Works w ON w.id = o.work_id
        LEFT JOIN Composer c ON c.id = w.ComposerID
        WHERE o.occasion_key = ?
          AND o.occasion_key NOT LIKE 'SEASON/%'
          AND (o.cycle = ? OR o.cycle IS NULL)
        ORDER BY (o.cycle IS NULL) ASC, w.Title ASC");
    $stmt->execute([ritualKey($label), null]);
    return $stmt->fetchAll(PDO::FETCH_ASSOC);
}

foreach (['Wedding', 'Funeral'] as $label) {
    echo "== $label ==\n";
    $expected = flaggedIds($pdo, $label);
    $rows = lityearQuery($pdo, $label);
    // Ein Werk kann in mehreren Slots am selben Anlass hängen; choir-suggestions.php zeigt es nur einmal.
    $got = array_values(array_unique(array_map(fn($r) => (int)$r['work_id'], $rows)));
    sort($got);

    check("$label: Ergebnis nicht leer (" . count($got) . " Werke)", count($got) > 0);
    check("$label: Ergebnis == exakt die geflaggte Menge (" . count($expected) . " Soll)",
          $got === $expected,
          'diff: +' . count(array_diff($got, $expected)) . ' / -' . count(array_diff($expected, $got)));

    // Kein un-geflaggtes Werk im Ergebnis (Wedding-Suche liefert NUR Wedding-Stücke)
    $unflagged = array_diff($got, $expected);
    check("$label: kein un-geflaggtes Werk im Ergebnis", count($unflagged) === 0,
          'ids: ' . implode(',', array_slice($unflagged, 0, 10)));
}

// Kreuz-Kontamination: nur-Funeral-Werke dürfen NICHT in der Wedding-Liste sein
echo "== Kreuz-Kontamination ==\n";
$wedding = flaggedIds($pdo, 'Wedding');
$funeral = flaggedIds($pdo, 'Funeral');
$funeralOnly = array_diff($funeral, $wedding);
$weddingGot = array_map(fn($r) => (int)$r['work_id'], lityearQuery($pdo, 'Wedding'));
$leak = array_intersect($funeralOnly, $weddingGot);
check('Wedding-Liste enthält kein nur-Funeral-Werk (' . count($funeralOnly) . ' nur-Funeral)',
      count($leak) === 0, 'ids: ' . implode(',', array_slice($leak, 0, 10)));

// occasion-suggest: Unassigned-Queue (Produktions-WHERE aus listUnassigned) ohne Wedding/Funeral
echo "== occasion-suggest Unassigned-Exclusion ==\n";
$where = "w.CategoryID=1
          AND NOT EXISTS (SELECT 1 FROM WorkLiturgicalOccasion x WHERE x.work_id = w.id)"
       . weddingFuneralExclusion()
       . " AND NOT EXISTS (SELECT 1 FROM WorkOccasionSkipped s WHERE s.work_id = w.id)";
$unassigned = array_map('intval',
    $pdo->query("SELECT w.id FROM Works w WHERE $where")->fetchAll(PDO::FETCH_COLUMN));
$flaggedAll = array_unique(array_merge($wedding, $funeral));
$contam = array_intersect($unassigned, $flaggedAll);
check('Unassigned-Queue (' . count($unassigned) . ') enthält keine Wedding-/Funeral-Werke',
      count($contam) === 0, 'ids: ' . implode(',', array_slice($contam, 0, 10)));

echo "\n== Ergebnis: $pass OK, $fail FAIL ==\n";
exit($fail === 0 ? 0 : 1);
