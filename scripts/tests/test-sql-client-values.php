<?php
/**
 * scripts/tests/test-sql-client-values.php — how SqlClient (the write path of api/db-proxy.php)
 * stores what a client sends for DATE and DATETIME columns: a DATE takes a parish day (and the
 * shapes MariaDB took before) and nothing that only starts like one, a DATETIME with Z or an offset becomes its UTC moment, one
 * without is kept as sent (UTC by convention). Needs no database.
 *
 * Run: php scripts/tests/test-sql-client-values.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

// Needs no instance: without APP_SECRETS_PATH the loader would stop before a single check ran.
if (!getenv('APP_SECRETS_PATH')) {
    $stubEnv = tempnam(sys_get_temp_dir(), 'church-env-');
    file_put_contents($stubEnv, "APP_TIMEZONE=America/Chicago\n");
    putenv('APP_SECRETS_PATH=' . $stubEnv);
    register_shutdown_function(fn() => @unlink($stubEnv));
}
require_once dirname(__DIR__, 2) . '/api/sql-client.php';

$pass = 0;
$fail = 0;
function same(string $name, mixed $got, mixed $want): void {
    global $pass, $fail;
    if ($got === $want) { $pass++; echo "  PASS  $name\n"; }
    else { $fail++; echo "  FAIL  $name — got " . var_export($got, true) . ', want ' . var_export($want, true) . "\n"; }
}

$client = (new ReflectionClass(SqlClient::class))->newInstanceWithoutConstructor();
$toDb = (new ReflectionMethod(SqlClient::class, 'normalizeValueForDb'))->getClosure($client);
$comparable = (new ReflectionMethod(SqlClient::class, 'comparable'))->getClosure($client);
$date = ['name' => 'Datum', 'data_type' => 'date', 'column_type' => 'date'];
$datetime = ['name' => 'LastDownloadedAt', 'data_type' => 'datetime', 'column_type' => 'datetime'];
$refused = function (callable $f): string {
    try { return 'stored ' . var_export($f(), true); }
    catch (SqlClientValueError $e) { return 'refused'; }
};

echo "DATE\n";
same('a day', $toDb('2026-10-16', $date), '2026-10-16');
same('a day with a midnight time from a form', $toDb('2026-10-11T00:00', $date), '2026-10-11');
same('a day as midnight UTC (older clients)', $toDb('2026-10-11T00:00:00.000Z', $date), '2026-10-11');
same('a day with a midnight time and a space', $toDb('2026-10-11 00:00:00', $date), '2026-10-11');
same('a day with a midnight time and an offset', $toDb('2026-10-11T00:00:00-05:00', $date), '2026-10-11');
same('empty is NULL', $toDb('', $date), null);
same('NULL is NULL', $toDb(null, $date), null);
same('a moment is the parish day it falls on, not its UTC day', $toDb('2026-10-17T02:30:00.000Z', $date), '2026-10-16');
same('a moment with an offset too', $toDb('2026-10-16T23:30:00-05:00', $date), '2026-10-16');
same('a moment with an offset and a space', $toDb('2026-10-16 23:30:00 +02:00', $date), '2026-10-16');
same('a time without a zone keeps the day it is written on, even before 05:00 UTC', $toDb('2026-10-17 02:30:00', $date), '2026-10-17');
same('…also with a T and without seconds', $toDb('2026-10-17T02:30', $date), '2026-10-17');
same('…also late in the evening', $toDb('2026-10-16T23:30:00.500', $date), '2026-10-16');
same('the zero day of older rows is sent back as it is', $toDb('0000-00-00', $date), '0000-00-00');
same('…also with a midnight time', $toDb('0000-00-00 00:00:00', $date), '0000-00-00');
same('a day without leading zeros', $toDb('2026-1-5', $date), '2026-01-05');
same('a day with slashes', $toDb('2026/10/16', $date), '2026-10-16');
same('…also without leading zeros', $toDb('2026/1/5', $date), '2026-01-05');
same('a day without separators', $toDb('20261016', $date), '2026-10-16');
same('a leap day without separators', $toDb('20280229', $date), '2028-02-29');
same('no such day without separators', $refused(fn() => $toDb('20270229', $date)), 'refused');
same('no such day with slashes', $refused(fn() => $toDb('2026/02/30', $date)), 'refused');
same('mixed separators', $refused(fn() => $toDb('2026/10-16', $date)), 'refused');
same('a zero day with a midnight and a zone is the zero day', $toDb('0000-00-00T00:00:00Z', $date), '0000-00-00');
same('a zero day with another time is refused', $refused(fn() => $toDb('0000-00-00T05:00:00Z', $date)), 'refused');
same('no such hour', $refused(fn() => $toDb('2026-10-16T25:00:00Z', $date)), 'refused');
same('no such day', $refused(fn() => $toDb('2026-02-30', $date)), 'refused');
same('not a day at all', $refused(fn() => $toDb('next Sunday', $date)), 'refused');
same('a day with trailing text', $refused(fn() => $toDb('2026-10-16abc', $date)), 'refused');
same('a day followed by a new line and more', $refused(fn() => $toDb("2026-10-16\nmore", $date)), 'refused');
$message = function (callable $f): string {
    try { $f(); return 'no error'; }
    catch (SqlClientValueError $e) { return $e->getMessage(); }
};
same('the message shows the value without control characters',
    $message(fn() => $toDb("x\n2026-10-16 [PUT] Benutzer\t\x7F\r", $date)), 'Datum: not a day (YYYY-MM-DD): x?2026-10-16 [PUT] Benutzer???');

echo "DATETIME\n";
same('a UTC moment without a zone is kept', $toDb('2026-10-16 19:00:00', $datetime), '2026-10-16 19:00:00');
same('…also with a T', $toDb('2026-10-16T19:00:00', $datetime), '2026-10-16 19:00:00');
same('…also without seconds', $toDb('2026-10-16T19:00', $datetime), '2026-10-16 19:00');
same('…and with fractions', $toDb('2026-10-16T19:00:00.250', $datetime), '2026-10-16 19:00:00');
same('Z: the same UTC moment', $toDb('2026-10-16T19:00:00.000Z', $datetime), '2026-10-16 19:00:00');
same('an offset is converted to UTC', $toDb('2026-10-16T19:00-05:00', $datetime), '2026-10-17 00:00:00');
same('an offset without a colon', $toDb('2026-10-16T19:00:00+0200', $datetime), '2026-10-16 17:00:00');
same('a day only is kept', $toDb('2026-10-16', $datetime), '2026-10-16');
same('a moment with an offset on a day that does not exist', $refused(fn() => $toDb('2026-02-30T10:00:00Z', $datetime)), 'refused');
same('the zero moment of older rows is kept', $toDb('0000-00-00 00:00:00', $datetime), '0000-00-00 00:00:00');
same('the message for a moment that is refused', $message(fn() => $toDb('2026-02-30T10:00:00Z', $datetime)), 'LastDownloadedAt: not a moment: 2026-02-30T10:00:00Z');
same('timestamp columns too', $toDb('2026-10-16T19:00:00-05:00', ['name' => 't', 'data_type' => 'timestamp', 'column_type' => 'timestamp']), '2026-10-17 00:00:00');

same('a zoned midnight is that day, whatever the offset', $toDb('2026-10-11T00:00:00+09:00', $date), '2026-10-11');
same('a zero date with a midnight time and a zone is the zero date too', $toDb('0000-00-00T00:00:00.000Z', $date), '0000-00-00');
same('line and paragraph separators and direction marks are not quoted either',
    $message(fn() => $toDb("x\u{2028}y\u{2029}z\u{202E}", $date)), 'Datum: not a day (YYYY-MM-DD): x?y?z?');

echo "Comparing a sent value with the stored one (save conflicts)\n";
same('a midnight time and the day are the same', $comparable('2026-10-11T00:00', $date), $comparable('2026-10-11', $date));
same('an offset and its UTC moment are the same', $comparable('2026-10-16T19:00:00-05:00', $datetime), $comparable('2026-10-17 00:00:00', $datetime));
same('a moment and its parish day are the same', $comparable('2026-10-17T02:30:00.000Z', $date), $comparable('2026-10-16', $date));
same('a value that is no day does not throw and equals no day', $comparable('next Sunday', $date) === $comparable('2026-10-17', $date), false);

echo "\n$pass passed, $fail failed\n";
exit($fail ? 1 : 0);
