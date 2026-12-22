<?php
/**
 * scripts/tests/test-email-digest-schedule.php — when the weekly digest goes out
 * (scripts/lib/email-digest-lib.php): once a week, at the first hourly run from Sunday 8 PM in the
 * parish, through the change to and from daylight time; the old weekly crontab line is told apart.
 *
 * Run: php scripts/tests/test-email-digest-schedule.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

// Needs no instance: without APP_SECRETS_PATH the loader would stop before a single check ran.
if (!getenv('APP_SECRETS_PATH')) {
    $stubEnv = tempnam(sys_get_temp_dir(), 'church-env-');
    file_put_contents($stubEnv, "APP_TIMEZONE=America/Chicago\n");
    putenv('APP_SECRETS_PATH=' . $stubEnv);
    register_shutdown_function(fn() => @unlink($stubEnv));
}
require_once dirname(__DIR__, 2) . '/scripts/lib/email-digest-lib.php';

$pass = 0;
$fail = 0;
function check(string $name, bool $cond): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name\n"; }
}

$_ENV['APP_TIMEZONE'] = 'America/Chicago';
$at = fn(string $utc) => new DateTimeImmutable($utc, new DateTimeZone('UTC'));

// Sunday Oct 18, 2026 in Chicago (CDT, UTC-5)
check('Sunday 8:05 PM, nothing sent yet: due', digestDue(null, $at('2026-10-19 01:05:00')));
check('Sunday 8:05 PM, sent last week: due', digestDue('2026-10-11', $at('2026-10-19 01:05:00')));
check('Sunday 9:05 PM, already sent today: not again', !digestDue('2026-10-18', $at('2026-10-19 02:05:00')));
check('Sunday 11:05 PM, the 8 PM run was missed: caught up', digestDue('2026-10-11', $at('2026-10-19 04:05:00')));
check('Sunday 7:05 PM: not yet', !digestDue(null, $at('2026-10-19 00:05:00')));
check('Sunday 3 PM (the old crontab hour): not yet', !digestDue(null, $at('2026-10-18 20:05:00')));
check('Monday 12:05 AM: the week is over', !digestDue('2026-10-11', $at('2026-10-19 05:05:00')));
check('Sunday 8:05 PM after the fall-back change (CST)', digestDue('2026-10-25', $at('2026-11-02 02:05:00')));
check('Sunday 8:05 PM after the spring-forward change (CDT)', digestDue('2026-03-01', $at('2026-03-09 01:05:00')));

check('the old weekly line (Sunday 20:00 UTC) is recognized', digestOldCrontabRun($at('2026-10-18 20:00:00')));
check('the hourly line at 20:05 UTC on Sunday is not', !digestOldCrontabRun($at('2026-10-18 20:05:00')));
check('nor another day at 20:00 UTC', !digestOldCrontabRun($at('2026-10-19 20:00:00')));

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
