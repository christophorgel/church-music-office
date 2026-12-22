<?php
/**
 * scripts/tests/test-reimbursement-finalize.php
 * Tests fuer reimbBookingDate() in api/reimbursement-finalize-lib.php (ohne Datenbank).
 *
 * Run: php scripts/tests/test-reimbursement-finalize.php
 */
require_once __DIR__ . '/../../api/reimbursement-finalize-lib.php';

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── Buchungsdatum (Saison-Regel) ──
check('Kauf in laufender Saison bleibt', ['date' => '2026-09-01', 'note' => ''], reimbBookingDate('2026-09-01', '2026-09-13 12:00'));
check('Kauf vor 1. Juli → heute', ['date' => '2026-09-13', 'note' => 'Purchased 2026-06-20, booked to the 2026/2027 season'], reimbBookingDate('2026-06-20', '2026-09-13 12:00'));
check('Frühjahr: Saison begann im Vorjahr', ['date' => '2026-08-01', 'note' => ''], reimbBookingDate('2026-08-01', '2027-03-02 12:00'));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
