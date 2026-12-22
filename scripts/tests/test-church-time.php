<?php
/**
 * scripts/tests/test-church-time.php — the parish time helpers in api/env-loader.php (church_now,
 * church_utc_stamp, church_format_instant, church_day_bounds_utc, church_event_instant, …): moments
 * are UTC, days and times are the parish's (APP_TIMEZONE), whatever PHP's own zone is.
 *
 * Run: php scripts/tests/test-church-time.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

// Needs no instance: without APP_SECRETS_PATH the loader would stop before a single check ran.
if (!getenv('APP_SECRETS_PATH')) {
    $stubEnv = tempnam(sys_get_temp_dir(), 'church-env-');
    file_put_contents($stubEnv, "APP_TIMEZONE=America/Chicago\n");
    putenv('APP_SECRETS_PATH=' . $stubEnv);
    register_shutdown_function(fn() => @unlink($stubEnv));
}

// php.ini says something else on purpose: the loader must set UTC itself.
date_default_timezone_set('Asia/Tokyo');
require_once dirname(__DIR__, 2) . '/api/env-loader.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

function same(string $name, mixed $got, mixed $want): void {
    check($name, $got === $want, 'got ' . var_export($got, true) . ', want ' . var_export($want, true));
}

$_ENV['APP_TIMEZONE'] = 'America/Chicago';
$at = fn(string $utc) => new DateTimeImmutable($utc, new DateTimeZone('UTC'));
$evening = $at('2026-10-17 01:15:00');   // Friday Oct 16, 8:15 pm CDT

same('The loader makes PHP\'s own zone UTC', date_default_timezone_get(), 'UTC');
same('church_now: the parish wall clock', church_now($evening)->format('Y-m-d H:i'), '2026-10-16 20:15');
same('church_today in the evening is still that day', church_today('now', $evening), '2026-10-16');
same('church_month on the last evening of the month', church_month($at('2026-11-01 04:30:00')), '2026-10');
same('church_parse_day: midnight UTC of the day', church_parse_day('2026-10-18')?->format('Y-m-d H:i:s e'), '2026-10-18 00:00:00 UTC');
same('church_parse_day: a longer value is cut to its day', church_parse_day('2026-10-18 23:30:00')?->format('Y-m-d'), '2026-10-18');
check('church_parse_day: no impossible or empty day', church_parse_day('2026-02-31') === null
    && church_parse_day('') === null && church_parse_day(null) === null && church_parse_day('tomorrow') === null);
same('church_format_day: the day as written, whatever the hour in the parish', church_format_day('2026-10-18', 'l, F j, Y'), 'Sunday, October 18, 2026');
same('church_format_day: nothing for a non-day', church_format_day('2026-13-01', 'l'), '');
same('church_format_day: nothing for an impossible day', church_format_day('2026-02-30', 'l, F j, Y'), '');
same('church_format_day: a leap day', church_format_day('2028-02-29', 'D, m/d/Y'), 'Tue, 02/29/2028');
same('church_day_modify: days', church_day_modify('2026-10-31', '+2 days'), '2026-11-02');
same('church_day_modify: across the fall change, still one day', church_day_modify('2026-11-01', '+1 day'), '2026-11-02');
same('church_day_modify: back to the end of last month', church_day_modify('2026-03-01', 'last day of previous month'), '2026-02-28');
same('church_day_modify: back across the new year', church_day_modify('2027-01-15', 'last day of previous month'), '2026-12-31');
same('church_day_modify: a leap year has February 29', church_day_modify('2028-03-01', 'last day of previous month'), '2028-02-29');
same('church_day_modify: one day after a leap day', church_day_modify('2028-02-29', '+1 day'), '2028-03-01');
same('church_day_modify: nothing for an impossible leap day', church_day_modify('2027-02-29', '+1 day'), '');
same('church_day_modify: months', church_day_modify('2026-10-16', '-6 months'), '2026-04-16');
same('church_day_modify: nothing for a non-day', church_day_modify('garbage', '+1 day'), '');
same('church_utc_stamp writes UTC', church_utc_stamp(new DateTimeImmutable('2026-10-16 20:15:00', new DateTimeZone('America/Chicago'))), '2026-10-17 01:15:00');
check('church_utc_stamp without a moment is now in UTC', abs(strtotime(church_utc_stamp() . ' UTC') - time()) < 5);

same('church_format_instant: a stored UTC moment on the parish clock', church_format_instant('2026-10-17 01:15:00', 'n/j/Y g:i A'), '10/16/2026 8:15 PM');
same('church_format_instant: epoch seconds', church_format_instant(1791340200, 'Y-m-d H:i'), '2026-10-06 21:30');
same('church_format_instant: an offset in the string wins', church_format_instant('2026-10-16T20:15:00-05:00', 'Y-m-d H:i'), '2026-10-16 20:15');
same('church_format_instant: nothing gives nothing', church_format_instant('', 'Y'), '');
same('church_instant_day: the parish day of a UTC moment', church_instant_day('2026-10-17 01:15:00'), '2026-10-16');
same('church_instant_iso carries the offset', church_instant_iso('2026-10-17 01:15:00'), '2026-10-16T20:15:00-05:00');

same('church_day_bounds_utc: one parish day', church_day_bounds_utc('2026-10-16'), ['2026-10-16 05:00:00', '2026-10-17 05:00:00']);
same('church_day_bounds_utc: a range, across the fall change', church_day_bounds_utc('2026-10-31', '2026-11-01'), ['2026-10-31 05:00:00', '2026-11-02 06:00:00']);
same('church_month_bounds_utc', church_month_bounds_utc('2026-12'), ['2026-12-01 06:00:00', '2027-01-01 06:00:00']);

$cases = json_decode(file_get_contents(__DIR__ . '/fixtures/event-instants.json'), true)['cases'];
foreach ($cases as $c) {
    $_ENV['APP_TIMEZONE'] = $c['zone'];
    same("church_event_instant: {$c['why']}", church_utc_stamp(church_event_instant($c['day'], $c['time'])),
        str_replace(['T', 'Z'], [' ', ''], $c['utc']));
}
$_ENV['APP_TIMEZONE'] = 'America/Chicago';

// Links (Benutzer.ResetTokenExpires): a UTC moment until that moment, a day through its parish end
check('church_link_expired: a moment one second ahead is good', !church_link_expired('2026-10-17 01:15:01', $evening));
check('church_link_expired: the moment itself has passed', church_link_expired('2026-10-17 01:15:00', $evening));
check('church_link_expired: a day is good through its evening in the parish', !church_link_expired('2026-10-16', $evening));
check('church_link_expired: yesterday has passed', church_link_expired('2026-10-15', $evening));
check('church_link_expired: nothing or nonsense counts as passed', church_link_expired('', $evening)
    && church_link_expired('garbage', $evening) && church_link_expired('2026-10-17 garbage', $evening)
    && church_link_expired('+10 years tomorrow', $evening));
check('church_link_expired: impossible dates and times count as passed', church_link_expired('2026-02-31 23:00:00', $evening)
    && church_link_expired('2026-10-17 24:00:00', $evening) && church_link_expired('2026-02-31', $evening)
    && church_link_expired('1792000000', $evening));
check('church_link_expired: spaces around a good value do not matter', !church_link_expired(' 2026-10-17 01:15:01 ', $evening));

same('church_log_stamp has the offset', church_log_stamp($evening), '2026-10-16T20:15:00-05:00');
same('church_file_stamp is the parish wall clock', church_file_stamp($evening), '20261016-201500');

// Sunday 8 pm in the parish, in summer and in winter time
check('church_cron_due: Sunday 8 pm CDT', church_cron_due(0, 20, $at('2026-10-19 01:05:00')));
check('church_cron_due: Sunday 8 pm CST', church_cron_due(0, 20, $at('2026-11-09 02:05:00')));
check('church_cron_due: not at 3 pm on Sunday', !church_cron_due(0, 20, $at('2026-10-18 20:05:00')));
check('church_cron_due: still due at 11 pm on Sunday (a missed run catches up)', church_cron_due(0, 20, $at('2026-10-19 04:05:00')));
check('church_cron_due: not on Monday at 8 pm', !church_cron_due(0, 20, $at('2026-10-20 01:05:00')));
check('church_cron_due: every day', church_cron_due(null, 3, $at('2026-10-14 08:30:00')));
check('church_cron_due: the fall-back Sunday, 8 pm CST', church_cron_due(0, 20, $at('2026-11-02 02:05:00')));

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
