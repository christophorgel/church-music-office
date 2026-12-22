<?php
/**
 * Kasualien-Liste: api/rituals.php und src/core/rituals.js müssen gleich sein, und es darf
 * keine Typ-Nummer bzw. kein LITYEAR/WEDDING|FUNERAL mehr fest im Code stehen.
 * Aufruf: php scripts/tests/test-rituals.php
 */
require_once __DIR__ . '/../../api/rituals.php';

$failures = [];
$passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures[] = $name; echo "  FAIL - $name: expected " . var_export($expected, true) . ', got ' . var_export($actual, true) . "\n"; }
}

$root = dirname(__DIR__, 2);

// JS-Spiegel per Node auslesen
$js = shell_exec('node --input-type=module -e ' . escapeshellarg(
    "const m = await import('file://$root/src/core/rituals.js');"
    . "console.log(JSON.stringify({ svc: [m.SVC_FUNERAL, m.SVC_WEDDING, m.SVC_CONCERT, m.SVC_SCHOOL, m.SVC_QUINCEANERA],"
    . " priv: m.PRIVATE_SERVICE_TYPES, rituals: m.RITUALS }))"
) . ' 2>&1');
$js = json_decode((string)$js, true);
check('JS-Liste lesbar', true, is_array($js));
check('Typ-Nummern PHP = JS', [SVC_FUNERAL, SVC_WEDDING, SVC_CONCERT, SVC_SCHOOL, SVC_QUINCEANERA], $js['svc'] ?? null);
check('PRIVATE_SERVICE_TYPES PHP = JS', PRIVATE_SERVICE_TYPES, $js['priv'] ?? null);
check('RITUALS PHP = JS', RITUALS, $js['rituals'] ?? null);

check('ritualKeys', ['LITYEAR/FUNERAL', 'LITYEAR/WEDDING'], ritualKeys());
check('ritualByServiceType 8', 'wedding', ritualByServiceType(8)['tag'] ?? null);
check('ritualByServiceType 15 (Quinceañera ist keine Kasualie)', null, ritualByServiceType(15));
check('ritualByKey FUNERAL', 7, ritualByKey('LITYEAR/FUNERAL')['serviceType'] ?? null);
check('ritualByKey Sonntag', null, ritualByKey('LITYEAR/ADVENT_1'));

// Keine festen Kasualien-Schlüssel mehr außerhalb der Liste
$hits = [];
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS));
foreach ($it as $f) {
    $p = substr($f->getPathname(), strlen($root) + 1);
    if (!preg_match('#^(api|src|modules|modale)/.*\.(php|js)$#', $p)) continue;
    if (in_array($p, ['api/rituals.php', 'src/core/rituals.js'], true)) continue;
    foreach (file($f->getPathname()) as $n => $line) {
        if (preg_match("#['\"]LITYEAR/(WEDDING|FUNERAL)['\"]#", $line)) $hits[] = "$p:" . ($n + 1);
    }
}
check('kein LITYEAR/WEDDING|FUNERAL außerhalb der Liste', [], $hits);

echo "\n$passed passed, " . count($failures) . " failed\n";
exit($failures ? 1 : 0);
