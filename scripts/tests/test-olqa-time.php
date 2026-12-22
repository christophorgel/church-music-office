<?php
/**
 * scripts/tests/test-olqa-time.php — OLQA-Ergänzungen zu den Zeit-Helfern (api/env-loader.php):
 * die Datenbank-Uhr ist bei OLQA nicht UTC (MariaDB time_zone=SYSTEM, Europe/Berlin), Wanduhrzeiten
 * (AuditionAt, arNow(), schNow()) und Uhrzeiten werden ohne Zone formatiert.
 *   php scripts/tests/test-olqa-time.php
 */

require_once __DIR__ . '/../../api/env-loader.php';

$pass = 0; $fail = 0;
function check(string $name, $expected, $actual): void {
    global $pass, $fail;
    if ($expected === $actual) { $pass++; echo "  ok   $name\n"; }
    else { $fail++; echo "  FAIL $name\n       expected " . var_export($expected, true) . "\n       got      " . var_export($actual, true) . "\n"; }
}

$_ENV['APP_TIMEZONE'] = 'America/Los_Angeles';
$_ENV['APP_DB_TIMEZONE'] = 'Europe/Berlin';

// church_db_timezone liest APP_DB_TIMEZONE (statisch gecacht — der erste Aufruf zählt)
check('db clock from APP_DB_TIMEZONE', 'Europe/Berlin', church_db_timezone());

// NOW()-Spalte (Berlin) → Pfarrei-Tag (Los Angeles): 17.10. 01:30 Berlin = 16.10. 16:30 LA
check('instant day of a DB-clock moment', '2026-10-16', church_instant_day('2026-10-17 01:30:00', church_db_timezone()));
check('instant day of a UTC moment (default)', '2026-10-16', church_instant_day('2026-10-17 01:30:00'));
check('UTC moment at 08:00 is still the 17th in LA', '2026-10-17', church_instant_day('2026-10-17 08:00:00'));
check('DB-clock moment at 08:00 is the 16th in LA', '2026-10-16', church_instant_day('2026-10-17 08:00:00', church_db_timezone()));
check('offset in the string wins over the zone', '2026-10-17', church_instant_day('2026-10-17T08:00:00Z', church_db_timezone()));
check('iso with parish offset', '2026-10-16T16:30:00-07:00', church_instant_iso('2026-10-17 01:30:00', church_db_timezone()));

// Grenzen eines Pfarrei-Tages auf der DB-Uhr: 16.10. 00:00 LA = 16.10. 09:00 Berlin (Sommerzeit beidseits)
check('day bounds on the DB clock', ['2026-10-16 09:00:00', '2026-10-17 09:00:00'], church_day_bounds_db('2026-10-16'));
check('day bounds in UTC', ['2026-10-16 07:00:00', '2026-10-17 07:00:00'], church_day_bounds_utc('2026-10-16'));
// 25.10.: Berlin stellt um (CEST→CET), LA noch nicht → 8 statt 9 Stunden Abstand
check('day bounds across Berlin DST end', ['2026-10-25 08:00:00', '2026-10-26 08:00:00'], church_day_bounds_db('2026-10-25'));
check('db stamp of a fixed moment', '2026-10-17 01:30:00', church_db_stamp(new DateTimeImmutable('2026-10-16 23:30:00', new DateTimeZone('UTC'))));

// Uhrzeiten und Wanduhrzeiten (keine Zone)
check('clock 19:30', '7:30 PM', church_format_clock('19:30'));
check('clock 00:05:00', '12:05 AM', church_format_clock('00:05:00'));
check('clock custom format', '19.30', church_format_clock('19:30', 'H.i'));
check('clock rejects 24:00', '', church_format_clock('24:00'));
check('clock rejects text', '', church_format_clock('noon'));
check('wall time with seconds', 'Saturday, October 17, 2026 at 7:20 PM', church_format_wall('2026-10-17 19:20:00', 'l, F j, Y \a\t g:i A'));
check('wall time with T', '10/17', church_format_wall('2026-10-17T19:20', 'n/j'));
check('wall day only is midnight', '00:00', church_format_wall('2026-10-17', 'H:i'));
check('wall rejects a non-day', '', church_format_wall('2026-02-31 10:00', 'Y-m-d'));
check('wall does not shift by zone', '23:30', church_format_wall('2026-03-08 23:30:00', 'H:i'));

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail ? 1 : 0);
