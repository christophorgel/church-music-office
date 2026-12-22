<?php
/**
 * scripts/tests/test-opus.php — api/opus-lib.php und src/core/opus.js muessen gleich rechnen.
 * Aufruf: php scripts/tests/test-opus.php [pfad/zur/js-ausgabe.json]
 * Ohne Argument: nur die PHP-Ergebnisse ausgeben.
 */
require __DIR__ . '/../../api/opus-lib.php';
$c = json_decode(file_get_contents(__DIR__ . '/opus-cases.json'), true);
$php = [
    'normalize' => array_map('opusNormalize', $c['normalize']),
    'split'     => array_map('opusSplitTitle', $c['split']),
    'merge'     => array_map(fn($p) => opusMerge($p[0], $p[1]), $c['merge']),
];
if (empty($argv[1])) { echo json_encode($php, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), "\n"; exit; }
$js = json_decode(file_get_contents($argv[1]), true);
$fail = 0;
foreach (['normalize', 'split', 'merge'] as $k) {
    foreach ($php[$k] as $i => $v) {
        if ($v != $js[$k][$i]) { $fail++; echo "✗ $k #$i: PHP=" . json_encode($v, JSON_UNESCAPED_UNICODE) . "  JS=" . json_encode($js[$k][$i], JSON_UNESCAPED_UNICODE) . "\n"; }
    }
}
echo $fail ? "$fail Abweichungen\n" : "PHP und JS identisch (" . array_sum(array_map('count', $php)) . " Faelle)\n";
exit($fail ? 1 : 0);
