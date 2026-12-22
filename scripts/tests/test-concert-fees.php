<?php
/**
 * scripts/tests/test-concert-fees.php — Gebührenrechnung der Rentals (api/concerts-lib.php: conFees, conSpecial,
 * conCleanOverrides). Reine Funktionen, ohne Datenbank.
 *
 *   php scripts/tests/test-concert-fees.php
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }
require_once __DIR__ . '/../../api/concerts-lib.php';

$fails = 0; $n = 0;
function check(string $what, $got, $want): void {
    global $fails, $n; $n++;
    if ($got === $want) { echo "  ok   $what\n"; return; }
    $fails++;
    echo "  FAIL $what\n       got:  " . var_export($got, true) . "\n       want: " . var_export($want, true) . "\n";
}
function d(string $kind, string $day, string $start = '19:30:00', string $end = '21:30:00'): array {
    return ['Kind' => $kind, 'Day' => $day, 'StartTime' => $start, 'EndTime' => $end];
}
function line(array $fees, string $key): array { foreach ($fees['lines'] as $l) if ($l['key'] === $key) return $l; return []; }

$cfg = conDefaultFees();
$dates = [d('rehearsal', '2027-03-11'), d('setup', '2027-03-12'), d('rehearsal', '2027-03-13', '15:00:00', '17:00:00'), d('performance', '2027-03-13')];

echo "Staff attendant: performance days only\n";
$f = conFees($dates, 'nonprofit', [], $cfg);
check('one attendant for one performance day', line($f, 'attendant')['qty'], 1.0);
check('fixed rate', line($f, 'attendant')['rate'], 350.0);
check('rehearsal on another day counts once', line($f, 'rehearsal')['qty'], 1.0);
check('nonprofit total: 500 + 100 + 350', $f['total'], 950.0);
check('no special price', $f['special'], null);
check('regular total equals total', $f['regularTotal'], 950.0);
$two = conFees([d('performance', '2027-03-13'), d('performance', '2027-03-14'), d('performance', '2027-03-14', '15:00:00', '17:00:00')], 'nonprofit', [], $cfg);
check('two performance days, three performances: two attendants', line($two, 'attendant')['qty'], 2.0);
check('rehearsals only: no attendant', line(conFees([d('rehearsal', '2027-03-11')], 'nonprofit', [], $cfg), 'attendant')['qty'], 0.0);
check('attendant cannot be overridden', line(conFees($dates, 'nonprofit', ['attendant' => ['qty' => 0, 'rate' => 75]], $cfg), 'attendant')['amount'], 350.0);
$pro = conFees([d('performance', '2027-01-31')], 'professional', [], $cfg);
check('professional: 4 h minimum x 225 + 350', $pro['total'], 1250.0);

echo "Special price\n";
$s = conFees($dates, 'nonprofit', ['special' => ['amount' => 600]], $cfg);
check('special price is the total (attendant included)', $s['total'], 600.0);
check('regular total stays for comparison', $s['regularTotal'], 950.0);
check('performance line is covered', line($s, 'performance')['covered'], true);
check('attendant line is covered', line($s, 'attendant')['covered'], true);
check('default wording names the attendant', str_contains($s['special']['text'], 'includes the required staff attendant'), true);
$s = conFees($dates, 'nonprofit', ['special' => ['amount' => 600, 'includesAttendant' => false], 'extra' => [['label' => 'Piano tuning', 'amount' => 180]]], $cfg);
check('attendant and extras on top', $s['total'], 1130.0);
check('attendant line is not covered', line($s, 'attendant')['covered'], false);
check('default wording without the attendant', str_contains($s['special']['text'], 'performance and rehearsal fees'), true);
$s = conFees($dates, 'nonprofit', ['special' => ['amount' => 0]], $cfg);
check('special price of zero is a price', $s['total'], 0.0);
check('own wording', conSpecial(['amount' => 500, 'label' => 'Partner rate'])['text'], 'Partner rate');
check('empty amount: none', conSpecial(['amount' => '']), null);
check('not a number: none', conSpecial(['amount' => 'abc']), null);
check('negative: none', conSpecial(['amount' => -5]), null);

echo "Overrides\n";
check('clean keeps the special price', conCleanOverrides(['special' => ['amount' => '600', 'includesAttendant' => false, 'label' => ' Partner ']]),
    ['special' => ['amount' => 600.0, 'includesAttendant' => false, 'label' => 'Partner']]);
check('clean drops attendant overrides', conCleanOverrides(['attendant' => ['qty' => 0], 'performance' => ['rate' => 200]]), ['performance' => ['rate' => 200.0]]);
check('agreement names the performance day', (bool)array_filter(conDefaultPolicy()['agreement']['clauses'], fn($c) => str_contains($c, 'required on every performance day')), true);
$pol = conDefaultPolicy()['agreement'];
check('agreement: payment one week before', (bool)array_filter($pol['clauses'], fn($c) => str_contains($c, 'no later than one week before the event')), true);
check('agreement: insurance one month before', (bool)array_filter($pol['clauses'], fn($c) => str_contains($c, 'at least one month before the event')), true);
check('COVID waiver is off by default', $pol['covidEnabled'], false);

echo "\n" . ($fails ? "FAILED: $fails of $n" : "All $n checks passed") . "\n";
exit($fails ? 1 : 0);
