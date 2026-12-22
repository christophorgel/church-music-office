<?php
/**
 * scripts/tests/test-completion-rules.php
 * Unit-Tests fuer api/completion-rules-lib.php gegen fixtures/completion-rules-cases.json —
 * dieselben Faelle wie test-completion-rules.mjs. Zusaetzlich (wenn node da ist): Tabellen und
 * Ergebnisse ALLER Faelle mit rules.js vergleichen, damit JS und PHP nie auseinanderlaufen.
 *
 * Run: php scripts/tests/test-completion-rules.php
 */

require_once __DIR__ . '/../../api/completion-rules-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) {
        $passed++;
        echo "  ok - $name\n";
    } else {
        $failures++;
        echo "  FAIL - $name: expected " . json_encode($expected, JSON_UNESCAPED_UNICODE) . ", got " . json_encode($actual, JSON_UNESCAPED_UNICODE) . "\n";
    }
}

$fixture = json_decode(file_get_contents(__DIR__ . '/fixtures/completion-rules-cases.json'), true);

/** Gleiche Kennzahlen wie evaluateCase() in test-completion-rules.mjs. */
function evaluateCase(array $c, array $fixture): array {
    $ctx = $c['ctx'] ?? [];
    if (!isset($ctx['categories'])) $ctx['categories'] = $fixture['categories'];
    $w = $c['work'];
    $out = [
        'ruleKeys'     => crCategoryRuleKeys($w, $ctx),
        'required'     => crRequiredFields($w, $ctx),
        'optional'     => crOptionalFields($w, $ctx),
        'hidden'       => crHiddenFields($w, $ctx),
        'albumWide'    => crAlbumWideFields($w, $ctx),
        'cardRequired' => crCardRequiredFields($w, $ctx),
        'missing'      => crMissingRequired($w, $ctx),
        'complete'     => crIsComplete($w, $ctx),
        'completed'    => crCompletedFlag($w, $ctx),
        'isAlbum'      => crIsAlbum($w, $ctx),
        'filled' => [], 'shows' => [], 'hiddenChecks' => [],
    ];
    foreach (array_keys($c['expect']['filled'] ?? []) as $f) $out['filled'][$f] = crFieldFilled($w, $f);
    foreach (array_keys($c['expect']['shows'] ?? []) as $f) $out['shows'][$f] = crShowsField($w, $f, $ctx);
    foreach (array_keys($c['expect']['hiddenChecks'] ?? []) as $f) $out['hiddenChecks'][$f] = crIsHidden($w, $f, $ctx);
    return $out;
}

echo "completion-rules-lib.php (fixture)\n";
$phpResults = [];
foreach ($fixture['cases'] as $c) {
    $got = evaluateCase($c, $fixture);
    $phpResults[] = $got;
    foreach ($c['expect'] as $k => $v) check("{$c['name']} → $k", $v, $got[$k]);
    check("{$c['name']} → completed flag", $got['complete'] ? 1 : 0, $got['completed']);
}

check('ctx als categories-Liste', ['Title', 'ComposerID', 'Key', 'Difficulty', 'Instruments'],   // Organ +: Instruments ist Pflicht (seit 27.09.2026)
    crRequiredFields(['CategoryID' => 13], $fixture['categories']));
check('crCategoryParentName Piano +', 'Piano', crCategoryParentName(['Category' => 'Piano +']));
check('crCategoryParentName Organ selbst', 'Organ', crCategoryParentName(['Category' => 'Organ']));
check('crCategoryParentName Organist (kein Trenner)', 'Organist', crCategoryParentName(['Category' => 'Organist']));

// ── Paritaet mit rules.js (node) ──
echo "Paritaet JS ↔ PHP\n";
$node = trim((string)shell_exec('command -v node 2>/dev/null'));
if ($node === '') {
    echo "  skip - node nicht gefunden\n";
} else {
    $json = shell_exec(escapeshellarg($node) . ' ' . escapeshellarg(__DIR__ . '/test-completion-rules.mjs') . ' --dump 2>&1');
    $js = json_decode((string)$json, true);
    if (!is_array($js)) {
        $failures++;
        echo "  FAIL - node --dump lieferte kein JSON: " . substr((string)$json, 0, 300) . "\n";
    } else {
        // JSON-Normalisierung: leere PHP-Arrays und leere JS-Objekte sehen gleich aus.
        $norm = fn($v) => json_decode(json_encode($v, JSON_UNESCAPED_UNICODE), true);
        check('Regel-Tabellen identisch', $norm($js['tables']), $norm(crRuleTables()));
        foreach ($fixture['cases'] as $i => $c) {
            check("Ergebnis identisch: {$c['name']}", $norm($js['results'][$i] ?? null), $norm($phpResults[$i]));
        }
    }
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
