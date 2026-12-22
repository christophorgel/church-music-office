<?php
/**
 * scripts/tests/test-birthdays.php — Datumslogik der Geburtstage (api/birthdays-lib.php, I-10):
 * Monat/Tag aus Benutzer.Geburtstag, 29.02. in Jahren ohne Schalttag, Zeitraum über den Jahreswechsel.
 * Ohne Datenbank.
 *
 * Run: php scripts/tests/test-birthdays.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

require_once dirname(__DIR__, 2) . '/api/birthdays-lib.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

echo "=== birthdayMonthDay ===\n";
check('Datum → MM-DD', birthdayMonthDay('1961-03-07') === '03-07');
check('Datum mit Uhrzeit', birthdayMonthDay('1990-12-24 00:00:00') === '12-24');
check('Jahr 1900 (unbekannt) zählt nicht', birthdayMonthDay('1900-07-01') === '07-01');
check('29.02. bleibt', birthdayMonthDay('1984-02-29') === '02-29');
check('00-00 → null', birthdayMonthDay('0000-00-00') === null);
check('31.02. → null', birthdayMonthDay('1980-02-31') === null);
check('leer → null', birthdayMonthDay('') === null);

echo "\n=== birthdayDayInYear ===\n";
check('normaler Tag', birthdayDayInYear('03-07', 2027) === '2027-03-07');
check('29.02. im Schaltjahr', birthdayDayInYear('02-29', 2028) === '2028-02-29');
check('29.02. ohne Schalttag → 28.02.', birthdayDayInYear('02-29', 2027) === '2027-02-28');

echo "\n=== birthdaysBetween ===\n";
$people = [
    ['id' => 1, 'name' => 'Ann A', 'md' => '12-30', 'choirs' => 'Choir'],
    ['id' => 2, 'name' => 'Bob B', 'md' => '01-02', 'choirs' => ''],
    ['id' => 3, 'name' => 'Cy C', 'md' => '06-15', 'choirs' => 'Choir'],
];
$r = birthdaysBetween($people, '2026-12-01', '2027-01-31');
check('über den Jahreswechsel, sortiert', array_column($r, 'day') === ['2026-12-30', '2027-01-02'], json_encode(array_column($r, 'day')));
check('Name und Chor dabei', $r[0]['name'] === 'Ann A' && $r[0]['choirs'] === 'Choir');
$r = birthdaysBetween($people, '2026-01-01', '2035-12-31');
check('höchstens drei Jahre', count($r) === 9, (string)count($r));
check('leerer Zeitraum', birthdaysBetween($people, '2026-07-01', '2026-07-31') === []);

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
