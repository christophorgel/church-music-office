<?php
/**
 * scripts/tests/test-license-report-api.php
 * Unit tests for api/license-report-lib.php: request ids, parish time, and the two write
 * functions against an in-memory SQLite database (skipped without pdo_sqlite). No MariaDB needed.
 *
 * Run: php scripts/tests/test-license-report-api.php
 */

require_once __DIR__ . '/../../api/license-report-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── Ids ──
check('integers and digit strings', [3, 7, 12], licenseReportIds([3, '7', 12]));
check('duplicates once, order kept', [5, 2], licenseReportIds([5, 2, '5', 2]));
check('zero, negatives, floats, text and arrays are dropped', [4], licenseReportIds([0, -1, 1.5, '1 OR 1=1', '', null, [9], 4]));
check('not an array', [], licenseReportIds('12'));
check('null', [], licenseReportIds(null));
check('capped', LICENSE_REPORT_MAX_IDS, count(licenseReportIds(range(1, LICENSE_REPORT_MAX_IDS + 50))));

// ── Parish time: the server runs on UTC ──
$utc = new DateTimeImmutable('2026-10-05 03:30:00', new DateTimeZone('UTC'));
check('late evening in the parish is still the day before', ['2026-10-04', '2026-10-04 22:30:00', '22:30'], licenseReportNow('America/Chicago', $utc));
check('winter time', ['2026-12-01', '2026-12-01 09:00:00', '09:00'],
    licenseReportNow('America/Chicago', new DateTimeImmutable('2026-12-01 15:00:00', new DateTimeZone('UTC'))));
check('another parish', ['2026-10-05', '2026-10-05 05:30:00', '05:30'], licenseReportNow('Europe/Berlin', $utc));

// ── Mark and unmark ──
if (!extension_loaded('pdo_sqlite')) {
    echo "  skip - mark/unmark (pdo_sqlite not loaded)\n";
} else {
    // SQLite has no NOW(). PHP 8.4 moved the function hook to Pdo\Sqlite.
    $now = fn() => '2026-10-06 02:00:00';
    if (class_exists('Pdo\\Sqlite')) {
        $pdo = new Pdo\Sqlite('sqlite::memory:');
        $pdo->createFunction('NOW', $now);
    } else {
        $pdo = new PDO('sqlite::memory:');
        $pdo->sqliteCreateFunction('NOW', $now);
    }
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec('CREATE TABLE ServiceTypes (id INTEGER PRIMARY KEY, LivestreamDefault INTEGER NOT NULL DEFAULT 0)');
    $pdo->exec('CREATE TABLE Dienste (id INTEGER PRIMARY KEY, Datum TEXT, Uhrzeit TEXT, Auswahl INTEGER,
                Livestreamed INTEGER, ReportedAt TEXT, modified_at TEXT, modified_by TEXT)');
    // Type 1 (Mass) is livestreamed by default here, so "no type means Mass" differs from "no default".
    $pdo->exec("INSERT INTO ServiceTypes (id, LivestreamDefault) VALUES (1, 1), (7, 0), (8, 1)");
    $pdo->exec("INSERT INTO Dienste (id, Datum, Uhrzeit, Auswahl, Livestreamed, ReportedAt) VALUES
        (1,  '2026-10-03', '17:00:00', 7,    NULL, NULL),
        (2,  '2026-10-04', '09:30:00', 1,    1,    '2026-10-04 12:00:00'),
        (3,  '2026-10-05', '08:00:00', 1,    NULL, NULL),
        (4,  '2026-10-05', '19:00:00', 1,    NULL, NULL),
        (5,  '2026-10-05', NULL,       1,    NULL, NULL),
        (6,  '2026-10-06', '07:00:00', 1,    NULL, NULL),
        (7,  '2026-10-03', '14:00:00', 8,    NULL, NULL),
        (8,  '2026-10-03', '15:00:00', 8,    0,    NULL),
        (9,  '2026-10-02', '12:05:00', NULL, NULL, NULL),
        (10, '2026-10-02', '13:00:00', 0,    NULL, NULL),
        (11, '2026-10-02', '14:00:00', 99,   NULL, NULL)");
    $col = fn(string $c, int $id) => $pdo->query("SELECT $c FROM Dienste WHERE id = $id")->fetchColumn();
    // NULL stays NULL, so "not written" and "written as off" are told apart.
    $live = function (int $id) use ($col) { $v = $col('Livestreamed', $id); return $v === null ? null : (int)$v; };
    $stamp = '2026-10-05 12:00:00';

    // Parish now: Monday 2026-10-05, 12:00.
    $marked = licenseReportMark($pdo, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 99], '2026-10-05', '12:00', $stamp, 'admin@example.test');
    check('mark: held and unmarked services only', [1, 3, 5, 7, 8, 9, 10, 11], $marked);
    check('mark: stamp', $stamp, $col('ReportedAt', 1));
    check('mark: user and time of the change', ['admin@example.test', '2026-10-06 02:00:00'], [$col('modified_by', 1), $col('modified_at', 1)]);
    check('mark: an earlier stamp stays', '2026-10-04 12:00:00', $col('ReportedAt', 2));
    check('mark: later today is not held yet', null, $col('ReportedAt', 4));
    check('mark: tomorrow is not held yet', null, $col('ReportedAt', 6));
    check('mark: today without a time counts as held', $stamp, $col('ReportedAt', 5));
    check('mark: livestream written down from the type default (off)', 0, $live(1));
    check('mark: livestream written down from the type default (on)', 1, $live(7));
    check('mark: an explicit livestream value stays', 0, $live(8));
    check('mark: a service without a type is a Mass', 1, $live(9));
    check('mark: type 0 is a Mass too', 1, $live(10));
    check('mark: a type that does not exist has no default', 0, $live(11));
    check('mark: not held yet, livestream untouched', null, $live(4));
    check('mark: nothing left to mark', [], licenseReportMark($pdo, [1, 2, 3], '2026-10-05', '12:00', '2026-10-05 13:00:00', 'x'));
    check('mark: a second run does not move the stamp', $stamp, $col('ReportedAt', 1));
    check('mark: no ids', [], licenseReportMark($pdo, [], '2026-10-05', '12:00', $stamp, 'x'));
    check('mark: later the same day the evening service counts', [4], licenseReportMark($pdo, [4, 6], '2026-10-05', '19:00', '2026-10-05 19:00:00', 'x'));

    check('unmark: clears the stamp', true, licenseReportUnmark($pdo, 7, 'other@example.test'));
    check('unmark: stamp is gone', null, $col('ReportedAt', 7));
    check('unmark: who cleared it', 'other@example.test', $col('modified_by', 7));
    check('unmark: the livestream value written with the mark stays', 1, $live(7));
    check('unmark: nothing to clear', false, licenseReportUnmark($pdo, 7, 'admin@example.test'));
    check('unmark: unknown id', false, licenseReportUnmark($pdo, 99, 'admin@example.test'));
    check('unmark: other services keep their stamp', $stamp, $col('ReportedAt', 3));
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
