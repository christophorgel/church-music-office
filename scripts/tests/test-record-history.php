<?php
/**
 * scripts/tests/test-record-history.php — rhHistoryFromLog() (api/record-history-lib.php): aus den Log-Zeilen
 * eines Datensatzes (nur neue Werte) die Einträge mit before → after, neueste zuerst. Ohne Datenbank.
 *
 * Run: php scripts/tests/test-record-history.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

require_once dirname(__DIR__, 2) . '/api/record-history-lib.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}
function row(int $id, string $action, ?array $fields, string $by = 'a@example.org'): array {
    return ['id' => $id, 'at' => "2026-10-0$id 10:00:00", 'by' => $by, 'action' => $action, 'fields' => $fields];
}
function changesOf(array $entry): array {
    return array_map(fn($c) => [$c['field'], $c['before'], $c['after'], $c['beforeKnown']], $entry['changes']);
}

echo "=== Ohne Anlegen im Log ===\n";
$h = rhHistoryFromLog([
    row(1, 'update', ['Communion' => 120, 'modified_at' => 'x']),
    row(2, 'update', ['Communion' => '120', 'Closing' => 7]),            // Communion unverändert ("120" == 120)
    row(3, 'update', ['Communion' => 130], 'b@example.org'),
]);
check('neueste zuerst', array_column($h, 'id') === [3, 2, 1], json_encode(array_column($h, 'id')));
check('erster Wert: früherer Wert unbekannt', changesOf($h[2]) === [['Communion', null, 120, false]], json_encode(changesOf($h[2])));
check('modified_at zählt nicht', count($h[2]['changes']) === 1);
check('unverändertes Feld entfällt, neues Feld ohne Vorwert', changesOf($h[1]) === [['Closing', null, 7, false]], json_encode(changesOf($h[1])));
check('before = Wert des vorigen Eintrags', changesOf($h[0]) === [['Communion', '120', 130, true]], json_encode(changesOf($h[0])));
check('by bleibt der Login', $h[0]['by'] === 'b@example.org');

echo "=== Mit Anlegen im Log ===\n";
$h = rhHistoryFromLog([
    row(1, 'create', ['Datum' => '2026-10-04', 'Feast' => '', 'Prelude' => null, 'Closing' => 5]),
    row(2, 'update', ['Prelude' => 44]),
    row(3, 'update', ['Closing' => 5, 'Feast' => null]),                 // keine echte Änderung
    row(4, 'update', ['Paid' => true]),
    row(5, 'update', ['Paid' => 1, 'Bemerkung' => '  ', 'NoOrganist' => 0]),   // true == 1; leer bzw. 0 = Vorgabe seit dem Anlegen
]);
check('Eintrag ohne Änderung entfällt', array_column($h, 'id') === [4, 2, 1], json_encode(array_column($h, 'id')));
check('create: nur nicht leere Felder', changesOf($h[2]) === [['Datum', null, '2026-10-04', true], ['Closing', null, 5, true]], json_encode(changesOf($h[2])));
check('nach dem Anlegen: Feld ohne Wert war leer (bekannt)', changesOf($h[1]) === [['Prelude', null, 44, true]], json_encode(changesOf($h[1])));
check('bool true', changesOf($h[0]) === [['Paid', null, true, true]], json_encode(changesOf($h[0])));

echo "=== Zurückgeschrieben und gelöscht ===\n";
$h = rhHistoryFromLog([
    row(1, 'update', ['Title' => 'A']),
    row(2, 'update', ['Title' => 'B']),
    row(3, 'update', ['Title' => 'A']),
    row(4, 'delete', null),
]);
check('delete ohne Felder', $h[0]['action'] === 'delete' && $h[0]['changes'] === []);
check('Zurück auf A: before B', changesOf($h[1]) === [['Title', 'B', 'A', true]], json_encode(changesOf($h[1])));
check('leere Liste', rhHistoryFromLog([]) === []);

echo "=== rhNormalize / rhCollectValues ===\n";
check('"12.0" == 12', rhSame('12.0', 12));
check('"" == null', rhSame('', null));
check('0 != null', !rhSame(0, null));
check('"a" != "A"', !rhSame('a', 'A'));
$vals = rhCollectValues([['changes' => [['field' => 'Communion', 'before' => 3, 'after' => null], ['field' => 'Closing', 'before' => null, 'after' => -1]]]]);
check('rhCollectValues: nur nicht leere Werte je Feld', $vals === ['Communion' => [3], 'Closing' => [-1]], json_encode($vals));

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
