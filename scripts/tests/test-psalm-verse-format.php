<?php
/**
 * scripts/tests/test-psalm-verse-format.php
 * Unit-Tests für formatPsalmVerseBlock()/formatPsalmVerses() aus
 * api/psalm-verses-extract.php (CLI-requirebar, Endpoint-Teil wird übersprungen).
 *
 * Aufruf: php scripts/tests/test-psalm-verse-format.php
 */

require_once __DIR__ . '/../../api/psalm-verses-extract.php';

$pass = 0;
$fail = 0;

function check(string $name, $actual, $expected): void {
    global $pass, $fail;
    if ($actual === $expected) {
        $pass++;
        echo "  ✓ $name\n";
    } else {
        $fail++;
        echo "  ✗ $name\n";
        echo "      expected: " . var_export($expected, true) . "\n";
        echo "      actual:   " . var_export($actual, true) . "\n";
    }
}

echo "── Versnummern strippen ──\n";
check(
    'führende "1." wird entfernt',
    formatPsalmVerseBlock("1. The Lord is my shepherd"),
    'The Lord is my shepherd'
);
check(
    'führende "12)" wird entfernt',
    formatPsalmVerseBlock("12) He leads me beside still waters"),
    'He leads me beside still waters'
);
check(
    'führende Nummer ohne Punkt/Klammer wird entfernt',
    formatPsalmVerseBlock("3 I shall not want"),
    'I shall not want'
);
check(
    'Nummern auf JEDER Zeile eines Blocks werden entfernt',
    formatPsalmVerseBlock("1. First line\n2. Second line"),
    'First line Second line'
);
check(
    'Zahl mitten im Text bleibt erhalten',
    formatPsalmVerseBlock("He gives me 7 gifts"),
    'He gives me 7 gifts'
);

echo "── Keine ' / ' an Satzzeichen ──\n";
check(
    'nach Komma wird kein " / " eingefügt',
    formatPsalmVerseBlock("The Lord is my shepherd, I shall not want"),
    'The Lord is my shepherd, I shall not want'
);
check(
    'nach Doppelpunkt, Semikolon und Punkt auch nicht',
    formatPsalmVerseBlock("He said: be still; know that I am God. He restores my soul."),
    'He said: be still; know that I am God. He restores my soul.'
);
check(
    'Zeilen eines Blocks werden mit Leerzeichen gejoint',
    formatPsalmVerseBlock("He restores my soul,\nhe leads me in right paths"),
    'He restores my soul, he leads me in right paths'
);

echo "── ' / ' = Taktwechsel (seit 22.11.2026) ──\n";
check(
    'Taktstrich-Slash bleibt als " / "',
    formatPsalmVerseBlock("O shepherd of Israel, hear us, / enthroned on the cherubim, shine forth."),
    'O shepherd of Israel, hear us, / enthroned on the cherubim, shine forth.'
);
check(
    'mehrfache Slashes werden zu einem',
    formatPsalmVerseBlock("still waters / / he restores"),
    'still waters / he restores'
);
check(
    'Slash am Zeilen- und Blockende fällt weg, Zeilenumbruch nach Slash zählt einmal',
    formatPsalmVerseBlock("for ever and ever, /\nAmen. /"),
    'for ever and ever, / Amen.'
);
check(
    'Slash ohne Leerzeichen wird normalisiert',
    formatPsalmVerseBlock("hear us,/enthroned"),
    'hear us, / enthroned'
);
check(
    'Versnummer nach einem Slash wird entfernt',
    formatPsalmVerseBlock("The Lord is my shepherd; / 2 In verdant pastures"),
    'The Lord is my shepherd; / In verdant pastures'
);

echo "── Silbentrennung zusammenziehen ──\n";
check(
    '"im - plore" → "implore"',
    formatPsalmVerseBlock("turn again, we im - plore;"),
    'turn again, we implore;'
);
check(
    '"cheru- bim" und "a -gain" auch',
    formatPsalmVerseBlock("the cheru- bim / never a -gain"),
    'the cherubim / never again'
);
check(
    'echte Bindestrich-Wörter bleiben',
    formatPsalmVerseBlock("a well-being, God-given"),
    'a well-being, God-given'
);

echo "── Gottesnamen als Kapitälchen ──\n";
check(
    'LORD und GOD werden zu Kapitälchen',
    formatPsalmVerseBlock("The LORD is my GOD"),
    "The L\u{1D0F}\u{0280}\u{1D05} is my G\u{1D0F}\u{1D05}"
);
check(
    'Lord und God bleiben, wie sie sind',
    formatPsalmVerseBlock("The Lord is my God"),
    'The Lord is my God'
);
check(
    'Mehrfach-Whitespace wird normalisiert',
    formatPsalmVerseBlock("The  Lord   is\tmy shepherd"),
    'The Lord is my shepherd'
);

echo "── Idempotenz ──\n";
$raw = "1. The Lord is my shepherd, I shall not want.\n2. He makes me lie down in green pastures";
$once = formatPsalmVerseBlock($raw);
$twice = formatPsalmVerseBlock($once);
check('format(format(x)) === format(x)', $twice, $once);
foreach ([
    "a /\n/ 3 b"           => 'a / b',
    "The LORD, / 4 my GOD" => "The L\u{1D0F}\u{0280}\u{1D05}, / my G\u{1D0F}\u{1D05}",
] as $rawSlash => $expected) {
    $once = formatPsalmVerseBlock($rawSlash);
    check('mit Slash: ' . json_encode($rawSlash), $once, $expected);
    check('idempotent mit Slash: ' . json_encode($rawSlash), formatPsalmVerseBlock($once), $once);
}

$rawMulti = "1. Verse one line a,\nverse one line b.\n\n2. Verse two: line a;\nline b\n\n\n3. Verse three.";
$blocksOnce = formatPsalmVerses($rawMulti);
$blocksTwice = formatPsalmVerses(implode("\n\n", $blocksOnce));
check('formatPsalmVerses idempotent (Mehrblock)', $blocksTwice, $blocksOnce);

echo "── Block-Splitting ──\n";
check(
    'Leerzeilen trennen Blöcke',
    formatPsalmVerses("1. Block one, line.\n\n2. Block two"),
    ['Block one, line.', 'Block two']
);
check(
    'leere Blöcke werden entfernt',
    formatPsalmVerses("Block one\n\n\n\n   \n\nBlock two"),
    ['Block one', 'Block two']
);
check(
    'komplett leerer Input → leeres Array',
    formatPsalmVerses("   \n \n "),
    []
);

echo "\n──────────────────────────────\n";
echo "PASS: $pass   FAIL: $fail\n";
exit($fail === 0 ? 0 : 1);
