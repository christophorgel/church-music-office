<?php
/**
 * scripts/tests/test-church-today.php — church_today() (api/env-loader.php): today's calendar day
 * in the parish time zone (APP_TIMEZONE), whatever the server clock says.
 *
 * Run: php scripts/tests/test-church-today.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

// Needs no instance: without APP_SECRETS_PATH the loader would stop before a single check ran.
if (!getenv('APP_SECRETS_PATH')) {
    $stubEnv = tempnam(sys_get_temp_dir(), 'church-env-');
    file_put_contents($stubEnv, "APP_TIMEZONE=America/Chicago\n");
    putenv('APP_SECRETS_PATH=' . $stubEnv);
    register_shutdown_function(fn() => @unlink($stubEnv));
}

require_once dirname(__DIR__, 2) . '/api/env-loader.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

$in = function (string $tz, string $offset = 'now'): string {
    $_ENV['APP_TIMEZONE'] = $tz;
    return church_today($offset);
};
$expect = fn(string $tz, string $offset = 'now'): string => (new DateTimeImmutable($offset, new DateTimeZone($tz)))->format('Y-m-d');

date_default_timezone_set('UTC');
check('Chicago: the day in Chicago', $in('America/Chicago') === $expect('America/Chicago'));

// UTC+14 and UTC-11 are 25 hours apart, so the two never share a calendar day.
$east = $in('Pacific/Kiritimati');
$west = $in('Pacific/Pago_Pago');
check('The day follows the zone, not the server clock', $east > $west, "$east / $west");
check('One of the two differs from the UTC day', $east !== gmdate('Y-m-d') || $west !== gmdate('Y-m-d'));

date_default_timezone_set('Asia/Tokyo');
check('PHP default zone does not matter', $in('Pacific/Pago_Pago') === $expect('Pacific/Pago_Pago'));
date_default_timezone_set('UTC');

check('Offset: 30 days back', $in('America/Chicago', '-30 days') === $expect('America/Chicago', '-30 days'));
check('Offset: 7 days ahead is later than today', $in('America/Chicago', '+7 days') > $in('America/Chicago'));
check('Offset: first day of the month', substr($in('America/Chicago', 'first day of -0 months'), 8) === '01');

// A fixed moment: 02:30 UTC on Oct 7 is 9:30 PM on Oct 6 in Chicago, the evening the UTC day runs ahead.
$_ENV['APP_TIMEZONE'] = 'America/Chicago';
$evening = new DateTimeImmutable('2026-10-07 02:30:00', new DateTimeZone('UTC'));
check('Evening in Chicago: still the day before the UTC day', church_today('now', $evening) === '2026-10-06');
check('Evening in Chicago: offsets count from the parish day', church_today('+1 day', $evening) === '2026-10-07'
    && church_today('-30 days', $evening) === '2026-09-06');
check('Last evening of a month: the closed month is the one before', substr(church_today('last day of previous month',
    new DateTimeImmutable('2026-11-01 03:00:00', new DateTimeZone('UTC'))), 0, 7) === '2026-09');
check('Winter: 06:00 UTC is midnight in Chicago, the new day', church_today('now', new DateTimeImmutable('2026-01-15 06:00:00', new DateTimeZone('UTC'))) === '2026-01-15');
check('Winter: 05:59 UTC is still the day before', church_today('now', new DateTimeImmutable('2026-01-15 05:59:00', new DateTimeZone('UTC'))) === '2026-01-14');

// Links good through a day (password links, score links of a service)
check('A link through today is good in the evening', church_day_has_passed('2026-10-06', $evening) === false);
check('A link through yesterday is over', church_day_has_passed('2026-10-05', $evening) === true);
check('A link through tomorrow is good', church_day_has_passed('2026-10-07', $evening) === false);
check('A DATETIME value counts by its day', church_day_has_passed('2026-10-06 00:00:00', $evening) === false);
check('No date counts as over', church_day_has_passed('', $evening) && church_day_has_passed('soon', $evening));
$_ENV['APP_TIMEZONE'] = 'America/Los_Angeles';
check('Los Angeles, 09:00 UTC in winter: past midnight', church_today('now', new DateTimeImmutable('2026-01-15 09:00:00', new DateTimeZone('UTC'))) === '2026-01-15');
check('Los Angeles, 06:00 UTC: still the evening before', church_today('now', new DateTimeImmutable('2026-01-15 06:00:00', new DateTimeZone('UTC'))) === '2026-01-14');

// A bad APP_TIMEZONE falls back instead of taking sign-in down
ini_set('error_log', '/dev/null');
foreach (['Not/AZone', '', '"America/Chicago"', ' America/Chicago '] as $bad) {
    $_ENV['APP_TIMEZONE'] = $bad;
    check('APP_TIMEZONE ' . json_encode($bad) . ' gives Chicago', church_identity()['tz'] === 'America/Chicago'
        && church_today('now', $evening) === '2026-10-06');
}
unset($_ENV['APP_TIMEZONE']);
check('No APP_TIMEZONE gives Chicago', church_identity()['tz'] === 'America/Chicago');
$_ENV['APP_TIMEZONE'] = 'America/Los_Angeles';
check('A valid zone is kept', church_identity()['tz'] === 'America/Los_Angeles');

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
