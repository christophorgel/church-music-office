<?php
/**
 * scripts/tests/test-pdf-page-count.php
 * Seitenzahl ueber pdfPageCount() (api/pdf-pages-lib.php) und die Aufrufer, die daran
 * haengen (aiCountPdfPages, spPageCount) — mit echten PDFs und echtem Ghostscript.
 *
 * Dateinamen mit Klammern, Backslash, % und Leerzeichen muessen die richtige Zahl liefern.
 *
 * Braucht `gs` im PATH (Server: vorhanden; macOS: brew install ghostscript).
 * Keine DB noetig.
 *
 * Run: php scripts/tests/test-pdf-page-count.php
 */

require_once __DIR__ . '/../../api/pdf-pages-lib.php';
require_once __DIR__ . '/../lib/score-prepare-lib.php';   // spPageCount + aiCountPdfPages

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

if (trim((string)shell_exec('command -v gs 2>/dev/null')) === '') {
    echo "SKIP - gs (Ghostscript) not found in PATH\n";
    exit(1);
}

$dir = sys_get_temp_dir() . '/pdf-page-count-' . bin2hex(random_bytes(4));
mkdir($dir);
register_shutdown_function(function () use ($dir) {
    foreach (glob($dir . '/{,.}*', GLOB_BRACE) ?: [] as $f) if (is_file($f)) @unlink($f);
    @rmdir($dir);
});

// Echte 3-seitige PDF erzeugen
$base = $dir . '/base.pdf';
exec('gs -q -dBATCH -dNOPAUSE -dSAFER -sDEVICE=pdfwrite -sOutputFile=' . escapeshellarg($base)
    . ' -c ' . escapeshellarg('showpage showpage showpage') . ' 2>&1', $o, $rc);
if ($rc !== 0 || !is_file($base)) { echo "FAIL - could not create test PDF\n"; exit(1); }

$names = [
    'plain.pdf',
    'with space.pdf',
    'Mass (2).pdf',
    'a)b.pdf',
    'a(b.pdf',
    'x) (y.pdf',
    'back\\slash.pdf',
    '100%.pdf',
    '50% off (2).pdf',
    "quote'.pdf",
    'dollar$(x).pdf',
    'Gloria – Ämter.pdf',
];
foreach ($names as $n) {
    $p = $dir . '/' . $n;
    copy($base, $p);
    check("pdfPageCount: $n", 3, pdfPageCount($p));
}

$tricky = $dir . '/x) (y.pdf';
check('aiCountPdfPages: x) (y.pdf', 3, aiCountPdfPages($tricky));
check('spPageCount: x) (y.pdf', 3, spPageCount($tricky));

// Nur die erwarteten Dateien im Verzeichnis (keine Nebenprodukte des gs-Aufrufs)
$expected = array_merge(['base.pdf'], $names);
$actual = array_values(array_diff(scandir($dir), ['.', '..']));
sort($expected); sort($actual);
check('no extra files created', $expected, $actual);

// Pfad mit .. (score-thumb.php: api/../uploads/.score-thumbs/…)
mkdir($dir . '/sub');
check('path with ..', 3, pdfPageCount($dir . '/sub/../plain.pdf'));
rmdir($dir . '/sub');

// Unbekannt → 0
check('missing file', 0, pdfPageCount($dir . '/does-not-exist.pdf'));
file_put_contents($dir . '/not-a-pdf.pdf', 'hello');
check('not a PDF', 0, pdfPageCount($dir . '/not-a-pdf.pdf'));
check('pdfPageCountFromBytes', 3, pdfPageCountFromBytes((string)file_get_contents($base)));

echo "\n$passed passed, $failures failed\n";
exit($failures > 0 ? 1 : 0);
