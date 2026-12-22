<?php
/**
 * scripts/tests/test-timesheets.php — Tests für api/timesheets-lib.php.
 *
 *   php scripts/tests/test-timesheets.php          reine Funktionen (ohne DB)
 *   php scripts/tests/test-timesheets.php --db     zusätzlich ein Durchlauf gegen die DB der Instanz:
 *        Zeitraum ausfüllen → Zeile ändern → einreichen → genehmigen → Hash-Prüfung.
 *        Legt einen eigenen Test-Zeitraum im Jahr 2099 an und räumt ihn danach wieder weg.
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }
require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/timesheets-lib.php';

$fails = 0; $n = 0;
function check(string $what, $got, $want): void {
    global $fails, $n; $n++;
    if ($got === $want) { echo "  ok   $what\n"; return; }
    $fails++;
    echo "  FAIL $what\n       got:  " . var_export($got, true) . "\n       want: " . var_export($want, true) . "\n";
}

echo "Pure functions\n";
check('easter 2026', tsEaster(2026), '2026-04-05');
check('link text: reminder', tsPersonalLinkText('Anna', 'OLQA', 'Nov 16 – Nov 30, 2026', false, 'https://x/t/?k=abc', 'Monday, November 30, 11:59 PM', 'Christoph'),
    "Hi Anna, a quick reminder: please check and sign your OLQA timesheet for Nov 16 – Nov 30, 2026. This link opens it directly, no password needed:\nhttps://x/t/?k=abc\nIt is valid until Monday, November 30, 11:59 PM. Thank you!\nChristoph");
check('link text: returned, no names', tsPersonalLinkText('', 'OLQA', 'P', true, 'L', 'V', ''),
    "Hi there, your OLQA timesheet for P needs a quick correction. This link opens it directly, no password needed:\nL\nIt is valid until V. Thank you!");
check('easter 2027', tsEaster(2027), '2027-03-28');
check('hours 9:45-11:30', tsCalcHours('09:45', '11:30'), 1.75);
check('hours over midnight', tsCalcHours('23:00', '01:00'), 2.0);
check('hours missing', tsCalcHours('09:45', null), null);
check('amount per event', tsCalcAmount(125.0, 'event', 1.5), 125.0);
check('amount per hour', tsCalcAmount(30.70, 'hour', 3.5), 107.45);
check('time normalize', tsTime('17:00:00'), '17:00');
check('concert without choir: no section leaders', tsLeaderEventKind(['Auswahl' => 9, 'WithChoir' => 0]), null);
check('concert with choir: section leaders sing', tsLeaderEventKind(['Auswahl' => 9, 'WithChoir' => 1]), 'service');
check('time invalid', tsTime('25:00'), null);
$cfg = ['mode' => 'biweekly', 'anchor' => '2026-09-13', 'deadlineDays' => 2];
check('biweekly same period', tsComputeRange($cfg, '2026-09-20'), ['2026-09-13', '2026-09-26']);
check('biweekly next', tsComputeRange($cfg, '2026-09-27'), ['2026-09-27', '2026-10-10']);
check('biweekly before anchor', tsComputeRange($cfg, '2026-09-12'), ['2026-08-30', '2026-09-12']);
check('biweekly far back (6/20 folder)', tsComputeRange($cfg, '2026-06-20'), ['2026-06-07', '2026-06-20']);
check('semimonthly first half', tsComputeRange(['mode' => 'semimonthly'] + $cfg, '2026-02-10'), ['2026-02-01', '2026-02-15']);
check('semimonthly second half feb', tsComputeRange(['mode' => 'semimonthly'] + $cfg, '2026-02-20'), ['2026-02-16', '2026-02-28']);
$season = tsSeasonChecker([['Name' => 'Church Choir', 'SeasonStart' => '09-01', 'SeasonEnd' => 'CORPUS_CHRISTI', 'IgnoreSeason' => 0]]);
check('season sept', $season('2026-09-20'), true);
check('season july', $season('2026-07-15'), false);
check('season corpus christi 2027 (5/30)', $season('2027-05-30'), true);
check('season after corpus christi', $season('2027-05-31'), false);
check('duty: wedding cantor', tsDutyRole(['Auswahl' => 8, 'NotResponsible' => 0, 'WithChoir' => 0, 'NoRehearsal' => 0], 'cantor'), 'wedding');
check('duty: cantor with choir (OLQA: always paid)', tsDutyRole(['Auswahl' => 1, 'NotResponsible' => 0, 'WithChoir' => 1, 'NoRehearsal' => 0], 'cantor'), 'cantor');
check('duty: cantor with ensemble (no section leaders)', tsDutyRole(['Auswahl' => 1, 'NotResponsible' => 0, 'WithChoir' => 1, 'NoRehearsal' => 0], 'cantor', false), 'cantor');
check('duty: organist rehearsal', tsDutyRole(['Auswahl' => 5, 'NotResponsible' => 0, 'WithChoir' => 0, 'NoRehearsal' => 0], 'organist'), 'organist_rehearsal');
check('duty: not responsible', tsDutyRole(['Auswahl' => 1, 'NotResponsible' => 1, 'WithChoir' => 0, 'NoRehearsal' => 0], 'organist'), null);
// Ensemble: nur bestätigte Anwesenheit, Kantor der Messe nur einmal bezahlt
$ensCtx = [
    'services' => [
        ['id' => 901, 'Datum' => '2026-10-04', 'Uhrzeit' => '08:30:00', 'EndTime' => null, 'Auswahl' => 1, 'Feast' => '', 'WithChoir' => 1, 'NoRehearsal' => 0,
         'NotResponsible' => 0, 'BenutzerID' => 70, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null],
        ['id' => 902, 'Datum' => '2026-10-11', 'Uhrzeit' => '08:30:00', 'EndTime' => null, 'Auswahl' => 1, 'Feast' => '', 'WithChoir' => 1, 'NoRehearsal' => 0,
         'NotResponsible' => 0, 'BenutzerID' => 71, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null],
    ],
    'choirsBySvc' => [901 => ['52'], 902 => ['52']], 'absences' => [], 'members' => [], 'inSeason' => fn() => true, 'types' => [], 'staff' => [],
    'attendance' => [901 => [70 => true, 72 => true], 902 => [70 => true]],   // 902: 72 nicht abgehakt
    'payRoles' => [70 => ['52' => 'cantor'], 72 => ['52' => 'cantor']], 'choirNames' => ['52' => 'Parish Ensemble'],
];
$ensCfg = ['slChoirs' => ['4'], 'defaultCodes' => [], 'standardTimes' => [], 'apAccounts' => []];
$ensCodes = ['Default' => ['Code' => 'Default', 'Rate' => null, 'RateType' => 'flat']];
$ensP = fn($uid) => ['BenutzerID' => $uid, 'PayMethod' => 'nonexempt_olqa', 'RoleCodes' => null, 'Staff' => 0, 'Kantor' => 1, 'Organist' => 0, 'SectionLeader' => 0];
check('ensemble: cantor of the mass paid once', array_keys(tsAutoLines($ensCtx, $ensCfg, $ensCodes, $ensP(70))), ['901|cantor', '902|cantor']);
check('ensemble: only confirmed attendance', array_keys(tsAutoLines($ensCtx, $ensCfg, $ensCodes, $ensP(72))), ['901|cantor']);
check('ensemble: line names the group', array_values(tsAutoLines($ensCtx, $ensCfg, $ensCodes, $ensP(72)))[0]['EventName'], '8:30 AM Mass (Parish Ensemble)');
// Aushilfe (nicht in der Gruppe) springt am 11.10. für 72 ein: bekommt dessen Satz, 72 nichts
$subCtx = $ensCtx;
$subCtx['attendance'][902][80] = ['role' => 'ensemble', 'replaces' => 72];
$subCtx['subUsers'] = [80 => true];
$subCtx['payRoles'][72] = ['52' => 'ensemble'];
$subP = ['BenutzerID' => 80, 'PayMethod' => 'nonexempt_olqa', 'RoleCodes' => null, 'Staff' => 0, 'Kantor' => 0, 'Organist' => 0, 'SectionLeader' => 0];
check('substitute: paid at the rate of the replaced member', array_keys(tsAutoLines($subCtx, $ensCfg, $ensCodes, $subP)), ['902|ensemble']);
check('substitute: line names the group', array_values(tsAutoLines($subCtx, $ensCfg, $ensCodes, $subP))[0]['EventName'], '8:30 AM Mass (Parish Ensemble)');
check('substitute: replaced member not paid that day', array_keys(tsAutoLines($subCtx, $ensCfg, $ensCodes, $ensP(72) + ['Kantor' => 0])), ['901|ensemble']);
// Zusätzliche Musiker bei der Hochzeit: nur abgehakt + bestätigt, Rolle im Namen, Kantor der Hochzeit nicht doppelt
$wedCtx = $ensCtx;
$wedCtx['services'] = [
    ['id' => 950, 'Datum' => '2026-10-03', 'Uhrzeit' => '15:00:00', 'EndTime' => null, 'Auswahl' => 8, 'Feast' => 'Wedding', 'WithChoir' => 0, 'NoRehearsal' => 0,
     'NotResponsible' => 0, 'BenutzerID' => 90, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null, 'AttendanceConfirmedAt' => '2026-10-03 18:00:00'],
    ['id' => 952, 'Datum' => '2026-10-04', 'Uhrzeit' => '11:00:00', 'EndTime' => null, 'Auswahl' => 8, 'Feast' => 'Wedding', 'WithChoir' => 0, 'NoRehearsal' => 0,
     'NotResponsible' => 0, 'BenutzerID' => null, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null, 'AttendanceConfirmedAt' => '2026-10-04 14:00:00'],
    ['id' => 951, 'Datum' => '2026-10-10', 'Uhrzeit' => '15:00:00', 'EndTime' => null, 'Auswahl' => 8, 'Feast' => 'Wedding', 'WithChoir' => 0, 'NoRehearsal' => 0,
     'NotResponsible' => 0, 'BenutzerID' => null, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null],
];
$wedCtx['choirsBySvc'] = []; $wedCtx['payRoles'] = [];
$wedCtx['musicians'] = [950 => [91 => 'Violin', 90 => 'Cantor'], 951 => [91 => 'Violin'], 952 => [91 => 'Violin']];
$wedCtx['attendance'] = [950 => [91 => true, 90 => true]];   // 951 noch nicht bestätigt, 952 bestätigt ohne 91
$musP = ['BenutzerID' => 91, 'PayMethod' => 'nonexempt_olqa', 'RoleCodes' => '{"wedding":"7"}', 'Staff' => 0, 'Kantor' => 0, 'Organist' => 0, 'SectionLeader' => 0];
$wedCodes = $ensCodes + ['7' => ['Code' => '7', 'Rate' => '225.00', 'RateType' => 'event']];
$ml = tsAutoLines($wedCtx, $ensCfg, $wedCodes, $musP);
// Seit 15.10.2026: eingetragen = schon auf dem Zettel (951), nach dem Bestätigen nur Abgehakte (950 ja, 952 nein)
check('musician: planned or confirmed+ticked', array_keys($ml), ['950|wedding', '951|wedding']);
check('musician: role in line name', array_values($ml)[0]['EventName'], '3:00 PM Wedding (Violin)');
check('musician: own rate code', array_values($ml)[0]['Code'], '7');
check('musician: wedding cantor not paid twice', array_keys(tsAutoLines($wedCtx, $ensCfg, $wedCodes, $ensP(90))), ['950|wedding']);
// Gage je Einsatz (Ensemble & fees) schlägt den eigenen Satz (16.12.2026: David Summer, Christmette 1000 statt 250)
$feeCtx = $wedCtx; $feeCtx['fees'] = [950 => [91 => 1000.0]];
$feeCodes = $ensCodes + ['8' => ['Code' => '8', 'Rate' => null, 'RateType' => 'event'], '3' => ['Code' => '3', 'Rate' => null, 'RateType' => 'event']];
$feeP = $musP + ['Rates' => ['8' => 250.0, '3' => 250.0]];   // eigener Satz aus der Employee Database
$fl = tsAutoLines($feeCtx, $ensCfg, $feeCodes, $feeP);
check('musician: fee beats own rate', [$fl['950|wedding']['Rate'] ?? null, $fl['950|wedding']['Amount'] ?? null], [1000.0, 1000.0]);
check('musician: without fee own rate', (float)($fl['951|wedding']['Amount'] ?? 0), 250.0);
$feeCtx['services'][0]['Auswahl'] = 1;
$fm = tsAutoLines($feeCtx, $ensCfg, $feeCodes, $feeP);
check('musician: fee beats own rate at a Mass', (float)($fm['950|ensemble']['Amount'] ?? 0), 1000.0);
// Gruppen-Bezahlung (SNE): Ensemble-Zeile zum Gruppensatz, Scheck (ap) mit Konto der Gruppe — auch für Aushilfen
$gpCtx = $subCtx;
$gpCtx['choirPay'] = ['52' => ['rate' => 125.0, 'acct' => '6408.05']];
$apP = ['PayMethod' => 'ap'] + $subP;
$gl = array_values(tsAutoLines($gpCtx, $ensCfg, $ensCodes, $apP));
check('group pay: substitute line at group rate', [$gl[0]['Rate'] ?? null, $gl[0]['RateType'] ?? null, $gl[0]['Amount'] ?? null], [125.0, 'event', 125.0]);
check('group pay: check request uses group account', $gl[0]['Acct'] ?? null, '6408.05');
$gl2 = array_values(tsAutoLines($gpCtx, $ensCfg, $ensCodes, ['PayMethod' => 'nonexempt_olqa'] + $subP));
check('group pay: timesheet (no check) has no account', $gl2[0]['Acct'] ?? null, null);

// Schecks (ap): Konto pro Rolle vor der Kategorie, Sätze aus den Standard-Codes
$apCodes = ['Default' => ['Code' => 'Default', 'Rate' => null, 'RateType' => 'event'], '1' => ['Code' => '1', 'Rate' => '90.00', 'RateType' => 'event'],
            '5' => ['Code' => '5', 'Rate' => '175.00', 'RateType' => 'event'], '8' => ['Code' => '8', 'Rate' => '250.00', 'RateType' => 'event']];
$apCfg = ['slChoirs' => ['4'], 'standardTimes' => [],
          'defaultCodes' => ['section_leader' => '1', 'section_leader_rehearsal' => '1', 'organist' => '5', 'funeral' => '8', 'wedding' => '8'],
          'apAccounts' => ['service' => ['acct' => '', 'cls' => ''], 'wedding' => ['acct' => '6408.01', 'cls' => 'Wedding'], 'funeral' => ['acct' => '6408.02', 'cls' => 'Funeral'],
                           'section_leader' => ['acct' => '6473', 'cls' => ''], 'organist' => ['acct' => '6408', 'cls' => '']]];
$svc = fn($id, $a, $org) => ['id' => $id, 'Datum' => '2026-10-04', 'Uhrzeit' => '10:15:00', 'EndTime' => null, 'Auswahl' => $a, 'Feast' => '', 'WithChoir' => 1,
    'NoRehearsal' => 0, 'NotResponsible' => 0, 'BenutzerID' => null, 'OrganistID' => $org, 'CantorStipend' => null, 'OrganistStipend' => null, 'AttendanceConfirmedAt' => null];
$apCtx = ['services' => [$svc(970, 1, 306), $svc(971, 8, 306), $svc(972, 7, 306)], 'choirsBySvc' => [], 'absences' => [], 'members' => [],
          'inSeason' => fn() => true, 'types' => [], 'staff' => [], 'attendance' => [], 'payRoles' => [], 'choirNames' => []];
$andre = ['BenutzerID' => 306, 'PayMethod' => 'ap', 'RoleCodes' => '{"organist":"5"}', 'Staff' => 0, 'Kantor' => 0, 'Organist' => 1, 'SectionLeader' => 0];
$al = tsAutoLines($apCtx, $apCfg, $apCodes, $andre);
check('check: organist Mass → 6408, $175', [$al['970|organist']['Acct'] ?? null, $al['970|organist']['Amount'] ?? null], ['6408', 175.0]);
check('check: wedding → 6408.01, $250', [$al['971|wedding']['Acct'] ?? null, $al['971|wedding']['Amount'] ?? null], ['6408.01', 250.0]);
check('check: funeral → 6408.02, $250', [$al['972|funeral']['Acct'] ?? null, $al['972|funeral']['Amount'] ?? null], ['6408.02', 250.0]);
$slSubCtx = $apCtx; $slSubCtx['services'] = [$svc(973, 1, null)]; $slSubCtx['choirsBySvc'] = [973 => ['4']];
$slSubCtx['attendance'] = [973 => [95 => ['role' => 'section_leader', 'replaces' => 84]]]; $slSubCtx['subUsers'] = [95 => true];
$slSubCtx['services'][0]['AttendanceConfirmedAt'] = '2026-10-05 09:00:00';
$sl = array_values(tsAutoLines($slSubCtx, $apCfg, $apCodes, ['BenutzerID' => 95, 'PayMethod' => 'ap', 'RoleCodes' => null, 'Staff' => 0, 'Kantor' => 0, 'Organist' => 0, 'SectionLeader' => 0]));
check('check: section leader sub → 6473, $90', [$sl[0]['Acct'] ?? null, $sl[0]['Amount'] ?? null], ['6473', 90.0]);

// Sätze je Person (PayRates): persönlicher Satz vor Standardsatz des Codes; Stunden-Code ohne Satz (Sick) nimmt den
// persönlichen Satz des anderen Stunden-Codes (Admin Hours Office); ohne alles bleibt er leer
$hrCodes = ['Admin' => ['Code' => 'Admin', 'Rate' => null, 'RateType' => 'hour', 'Active' => 1], 'Sick' => ['Code' => 'Sick', 'Rate' => null, 'RateType' => 'hour', 'Active' => 1]];
check('admin hours: personal rate', tsResolveRate($hrCodes, ['Rates' => ['Admin' => 30.70]], 'Admin'), [30.7, 'hour']);
check('admin hours: no personal rate → open', tsResolveRate($hrCodes, [], 'Admin'), [null, 'hour']);
check('sick leave: hourly rate of the person', tsResolveRate($hrCodes, ['Rates' => ['Admin' => '30.70']], 'Sick'), [30.7, 'hour']);
$slCode = ['1' => ['Code' => '1', 'PayrollCode' => '207920', 'Label' => 'Section Leader', 'Rate' => '90.00', 'RateType' => 'event', 'Active' => 1]];
check('standard rate of the code', tsResolveRate($slCode, ['BenutzerID' => 999], '1'), [90.0, 'event']);
check('personal rate beats the standard', tsResolveRate($slCode, ['BenutzerID' => 999, 'Rates' => ['1' => 100]], '1'), [100.0, 'event']);
check('code name: payroll number', tsCodeName($slCode, '1'), '207920');
check('code name: pending → label', tsCodeName(['3' => ['Code' => '3', 'PayrollCode' => null, 'Label' => 'Cantor Rate']], '3'), 'Cantor Rate');
$eff = tsEffectiveRates($slCode + $hrCodes, ['BenutzerID' => 999, 'Rates' => ['Admin' => 30.70]]);
check('effective rates: own flag and fallback', [$eff['1']['own'], $eff['1']['rate'], $eff['Admin']['own'], $eff['Sick']['rate']], [false, 90.0, true, 30.7]);

// Section Leader: ohne Bestätigung automatisch; nach Bestätigung nur abgehakt; Aushilfe bekommt SL-Zeile
$slCtx = $ensCtx;
$slSvc = ['Datum' => '2026-10-04', 'Uhrzeit' => '10:15:00', 'EndTime' => null, 'Auswahl' => 1, 'Feast' => '', 'WithChoir' => 1, 'NoRehearsal' => 0,
          'NotResponsible' => 0, 'BenutzerID' => null, 'OrganistID' => null, 'CantorStipend' => null, 'OrganistStipend' => null];
$slCtx['services'] = [['id' => 960, 'AttendanceConfirmedAt' => null] + $slSvc, ['id' => 961, 'AttendanceConfirmedAt' => '2026-10-12 10:00:00', 'Datum' => '2026-10-11'] + $slSvc];
$slCtx['choirsBySvc'] = [960 => ['4'], 961 => ['4']]; $slCtx['payRoles'] = [];
$slCtx['attendance'] = [961 => [85 => ['role' => 'section_leader', 'replaces' => 84]]];   // 84 fehlte, 85 sprang ein
$slCtx['subUsers'] = [85 => true];
$slCfg = ['slChoirs' => ['4']] + $ensCfg;
$slP = fn($uid) => ['BenutzerID' => $uid, 'PayMethod' => 'nonexempt_olqa', 'RoleCodes' => null, 'Staff' => 0, 'Kantor' => 0, 'Organist' => 0, 'SectionLeader' => $uid === 84 ? 1 : 0];
check('section leader: unconfirmed paid, confirmed without tick not', array_keys(tsAutoLines($slCtx, $slCfg, $ensCodes, $slP(84))), ['960|section_leader']);
check('section leader: substitute gets section leader line', array_keys(tsAutoLines($slCtx, $slCfg, $ensCodes, $slP(85))), ['961|section_leader']);
$slCtx['attendance'][961] = [84 => true];
check('section leader: confirmed with tick paid', array_keys(tsAutoLines($slCtx, $slCfg, $ensCodes, $slP(84))), ['960|section_leader', '961|section_leader']);
$line = ['id' => 1, 'EventDate' => '2026-09-13', 'EventName' => '10:15 AM Mass', 'Code' => '3', 'Rate' => '125.00', 'StartTime' => '09:45',
         'EndTime' => '11:30', 'Hours' => '1.75', 'Amount' => '125.00', 'Note' => null, 'Acct' => null, 'ClassCode' => null, 'Deleted' => 0,
         'Source' => 'auto'];
$line['AutoValues'] = tsAutoSnapshot(['EventDate' => '2026-09-13', 'EventName' => '10:15 AM Mass', 'Code' => '3', 'StartTime' => '09:45', 'EndTime' => '11:30',
                                      'Hours' => 1.75, 'Amount' => 125.0, 'Rate' => 125.0]);
check('diff unchanged', tsLineDiff($line)['state'], null);
check('diff changed end', tsLineDiff(['EndTime' => '11:45', 'Hours' => '2.00'] + $line), ['state' => 'changed', 'fields' => ['EndTime' => '11:30', 'Hours' => '1.75']]);
check('diff deleted', tsLineDiff(['Deleted' => 1] + $line)['state'], 'deleted');
check('diff manual', tsLineDiff(['Source' => 'manual', 'AutoValues' => null] + $line)['state'], 'added');
$sheet = ['id' => 5, 'PeriodID' => 2, 'BenutzerID' => 3, 'Kind' => 'timesheet'];
$h1 = tsContentHash($sheet, [$line]);
check('hash stable (number format)', tsContentHash($sheet, [['Rate' => 125, 'Hours' => 1.75, 'Amount' => 125] + $line]), $h1);
check('hash changes with content', tsContentHash($sheet, [['EndTime' => '11:31'] + $line]) === $h1, false);
check('hash ignores deleted lines', tsContentHash($sheet, [$line, ['id' => 9, 'Deleted' => 1] + $line]), $h1);
// Sick leave (29.11.2026): Haken auf der Zeile; ohne Haken bleibt der Hash wie vorher (alte Unterschriften gültig)
check('hash unchanged with Sick = 0', tsContentHash($sheet, [['Sick' => 0] + $line]), $h1);
check('hash changes with Sick = 1', tsContentHash($sheet, [['Sick' => 1] + $line]) === $h1, false);
check('sick line keeps its code', tsLineIsSick(['Sick' => 1, 'Code' => '1']), true);
check('old Sick code still counts', tsLineIsSick(['Sick' => 0, 'Code' => 'Sick']), true);
check('normal line is not sick', tsLineIsSick(['Sick' => 0, 'Code' => '1']), false);
$sumSick = tsCodeSummary([['Sick' => 1, 'Code' => '1', 'Deleted' => 0, 'Hours' => 2, 'Amount' => 125],
                          ['Sick' => 0, 'Code' => '1', 'Deleted' => 0, 'Hours' => 2, 'Amount' => 125],
                          ['Sick' => 1, 'Code' => '1', 'Deleted' => 1, 'Hours' => 2, 'Amount' => 125]]);
check('summary: sick counted per code, amount at normal rate', [$sumSick['1']['count'], $sumSick['1']['sick'], $sumSick['1']['amount']], [2, 1, 250.0]);
$autoSnap = tsAutoSnapshot(['EventDate' => '2026-10-04', 'EventName' => 'Mass', 'Code' => '1', 'StartTime' => null, 'EndTime' => null, 'Hours' => null, 'Amount' => 125, 'Rate' => 125]);
check('diff: sick on a schedule line shows as change',
      tsLineDiff(['Deleted' => 0, 'Source' => 'auto', 'AutoValues' => $autoSnap, 'Sick' => 1, 'EventDate' => '2026-10-04', 'EventName' => 'Mass', 'Code' => '1',
                  'StartTime' => null, 'EndTime' => null, 'Hours' => null, 'Amount' => 125, 'Acct' => null, 'ClassCode' => null]),
      ['state' => 'changed', 'fields' => ['Sick' => 0]]);

// Dirigier-Vertretung (Dienste.SubConductorID, 22.11.2026): Vertretung bezahlt (auch exempt), Leitung nicht, abgesagte Probe nie
$scSvc = fn($id, $sub, $noReh = 0) => ['id' => $id, 'Datum' => '2027-01-13', 'Uhrzeit' => '19:30:00', 'EndTime' => '21:30:00', 'Auswahl' => 5, 'Feast' => '',
    'WithChoir' => 0, 'NoRehearsal' => $noReh, 'NotResponsible' => 0, 'BenutzerID' => null, 'OrganistID' => null, 'CantorStipend' => null,
    'OrganistStipend' => null, 'SubConductorID' => $sub];
$scCtx = ['services' => [$scSvc(960, 80), $scSvc(961, null), $scSvc(962, 80, 1)], 'choirsBySvc' => [960 => ['4'], 961 => ['4'], 962 => ['4']],
    'absences' => [], 'members' => [], 'inSeason' => fn() => true, 'types' => [], 'attendance' => [], 'payRoles' => [], 'choirNames' => [],
    'staff' => [81 => [['ChoirID' => '4', 'BenutzerID' => 81, 'Function' => 'director', 'Code' => null, 'RehBefore' => null, 'RehAfter' => null, 'SvcBefore' => null, 'SvcAfter' => null]]]];
$scCodes = ['Default' => ['Code' => 'Default', 'Rate' => null, 'RateType' => 'flat'], '3' => ['Code' => '3', 'Rate' => null, 'RateType' => 'event']];
$scP = fn($uid, $m) => ['BenutzerID' => $uid, 'PayMethod' => $m, 'RoleCodes' => null, 'Staff' => 0, 'Kantor' => 0, 'Organist' => 0, 'SectionLeader' => 0, 'Rates' => ['3' => 350.0]];
$scl = tsAutoLines($scCtx, $ensCfg, $scCodes, $scP(80, 'exempt_elsewhere'));
check('sub conductor: paid once, also when exempt', array_keys($scl), ['960|sub_conductor']);
check('sub conductor: own conductor rate', $scl['960|sub_conductor']['Amount'] ?? null, 350.0);
check('sub conductor: director not paid that rehearsal', array_keys(tsAutoLines($scCtx, $ensCfg, $scCodes, $scP(81, 'nonexempt_olqa'))), ['961|choir_director']);

if (in_array('--db', $argv, true)) {
    echo "\nDatabase run (test period 2099)\n";
    $pdo = getDB();
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    $created = ['dienste' => [], 'profiles' => []];
    $periodId = null;
    try {
        $cfg = tsConfig($pdo);
        // Zwei Test-Personen (bestehende Benutzer) und Dienste im Jahr 2099
        $kellee = 332; $christoph = 1; $clara = 349;
        $mk = $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, Auswahl, Feast, WithChoir, BenutzerID, OrganistID, created_at, created_by) VALUES (?, ?, ?, ?, 0, ?, ?, NOW(), 'test-timesheets')");
        foreach ([['2099-06-14', '17:00', 1, 'Test Mass', $kellee, $christoph],
                  ['2099-06-15', '15:00', 8, 'Test Wedding', $kellee, $christoph],
                  ['2099-06-16', '10:00', 7, 'Test Funeral', $clara, $christoph]] as $d) {
            $mk->execute($d);
            $created['dienste'][] = (int)$pdo->lastInsertId();
        }
        // Kinderchor-Probe (Choir 49): Natalie als Director (ChoirStaff), Section Leader NICHT
        $mk->execute(['2099-06-17', '14:45', 5, "Children's Choir Rehearsal", null, null]);
        $kidsReh = (int)$pdo->lastInsertId();
        // Ende kommt aus der Chor-Dauer (Children's Choir: 120 Min.) über tsFillRehearsalEnds
        $created['dienste'][] = $kidsReh;
        $pdo->prepare("INSERT INTO ServiceChoirs (DiensteID, ChoirID, created_at, created_by) VALUES (?, 49, NOW(), 'test-timesheets')")->execute([$kidsReh]);
        $period = tsPeriodFor($pdo, $cfg, '2099-06-15');
        $periodId = (int)$period['id'];
        check('period in 2099 is biweekly-aligned', tsDaysBetween($cfg['anchor'], $period['StartDate']) % 14, 0);
        tsEnsurePeriod($pdo, $cfg, $period);
        $sheets = tsPeriodSheets($pdo, $periodId);
        $by = [];
        foreach ($sheets as $s) $by[$s['BenutzerID'] . '|' . $s['Kind']] = $s;
        check('Kellee has a timesheet', isset($by["$kellee|timesheet"]), true);
        check('Kellee: 2 lines (mass + wedding)', $by["$kellee|timesheet"]['counts']['lines'] ?? null, 2);
        check('Christoph (exempt): only extras = wedding + funeral', $by["$christoph|timesheet"]['counts']['lines'] ?? null, 2);
        check('Clara (AP): check request', isset($by["$clara|check_request"]), true);
        $natalie = 299; $campbell = 303;
        if (isset($by["$natalie|timesheet"])) {
            $nl = tsLines($pdo, (int)$by["$natalie|timesheet"]['id']);
            $kl = array_values(array_filter($nl, fn($l) => (int)$l['DiensteID'] === $kidsReh))[0] ?? null;
            check('Natalie: children\'s choir rehearsal as director', $kl['Role'] ?? null, 'choir_director');
            check('rehearsal end filled from choir length (4:45 pm)', substr((string)$pdo->query("SELECT EndTime FROM Dienste WHERE id = $kidsReh")->fetchColumn(), 0, 5), '16:45');
            // Erwartung aus ihren aktuellen Einstellungen (Choirs → Edit, Timesheets → People & payment)
            $cs = $pdo->query("SELECT RehBefore, RehAfter FROM ChoirStaff WHERE BenutzerID = 299 AND ChoirID = 49")->fetch(PDO::FETCH_ASSOC);
            $pp = tsProfile($pdo, 299);
            $expStart = tsFromMinutes(14 * 60 + 45 - (int)$cs['RehBefore']);
            $expEnd = tsFromMinutes(16 * 60 + 45 + (int)$cs['RehAfter']);
            check("Natalie: {$cs['RehBefore']} min before start, {$cs['RehAfter']} after end", [$kl['StartTime'] ?? null, $kl['EndTime'] ?? null], [$expStart, $expEnd]);
            $expH = tsCalcHours($expStart, $expEnd);
            [$rate, $type] = tsResolveRate(tsCodes($pdo), $pp, (string)$kl['Code']);
            check('Natalie: paid per hour', $type, 'hour');
            check("Natalie: $expH h x rate", tsNum($kl['Amount'] ?? null), tsNum(tsCalcAmount($rate, $type, $expH)));
            check('Natalie: event name from service', $kl['EventName'] ?? null, "2:45 PM Children's Choir Rehearsal");
        } else {
            check('Natalie has a timesheet', false, true);
        }
        $cl = isset($by["$campbell|timesheet"]) ? tsLines($pdo, (int)$by["$campbell|timesheet"]['id']) : [];
        check('section leader does not get the children\'s rehearsal', count(array_filter($cl, fn($l) => (int)$l['DiensteID'] === $kidsReh)), 0);

        $kSheet = (int)$by["$kellee|timesheet"]['id'];
        $full = tsSheetFull($pdo, $kSheet, $kellee, false);
        $wedding = array_values(array_filter($full['lines'], fn($l) => $l['Role'] === 'wedding'))[0];
        check('wedding → payroll code Wedding (207921)', $wedding['Code'], 'Wedding');
        check('wedding times 14:30-16:00', [$wedding['StartTime'], $wedding['EndTime']], ['14:30', '16:00']);
        check('wedding amount 250', tsNum($wedding['Amount']), '250.00');

        // Mitarbeiter ändert das Ende → Abweichung sichtbar
        $full = tsLineSave($pdo, $kSheet, (int)$wedding['id'], ['EventDate' => '2099-06-15', 'EventName' => $wedding['EventName'], 'Code' => 'Wedding',
                           'StartTime' => '14:30', 'EndTime' => '16:22'], $kellee, false, 'test');
        $w2 = array_values(array_filter($full['lines'], fn($l) => (int)$l['id'] === (int)$wedding['id']))[0];
        check('edited line is marked changed', $w2['diff']['state'], 'changed');
        check('hours recalculated', tsNum($w2['Hours']), '1.87');

        // Dienstplan-Änderung darf die geänderte Zeile nicht überschreiben
        $pdo->prepare("UPDATE Dienste SET Uhrzeit = '15:30' WHERE id = ?")->execute([$created['dienste'][1]]);
        tsEnsurePeriod($pdo, $cfg, $period);
        $full = tsSheetFull($pdo, $kSheet, $kellee, false);
        $w3 = array_values(array_filter($full['lines'], fn($l) => (int)$l['id'] === (int)$wedding['id']))[0];
        check('user edit survives schedule change', $w3['EndTime'], '16:22');
        check('comparison follows schedule', $w3['diff']['fields']['StartTime'] ?? null, '15:00');

        // Anderer darf nicht ändern
        try { tsLineDelete($pdo, $kSheet, (int)$wedding['id'], 9999, false, 'x'); check('foreign user blocked', false, true); }
        catch (TimesheetError $e) { check('foreign user blocked', $e->http, 403); }

        // Einreichen mit gezeichneter Unterschrift
        $full = tsSubmit($pdo, $cfg, $kSheet, $kellee, ['mode' => 'drawn', 'image' => $png], 'test', false);
        check('submitted', $full['sheet']['Status'], 'submitted');
        check('employee signature valid', $full['sheet']['employeeSignatureValid'], true);
        try { tsLineSave($pdo, $kSheet, (int)$wedding['id'], ['EventDate' => '2099-06-15', 'EventName' => 'x', 'Code' => '8'], $kellee, false, 't');
              check('employee cannot edit after submit', false, true); }
        catch (TimesheetError $e) { check('employee cannot edit after submit', $e->http, 409); }

        // Admin ändert eingereichten Zettel (Code → Wedding / Funeral) → geht zurück, Unterschrift verfällt
        $full = tsLineSave($pdo, $kSheet, (int)$wedding['id'], ['EventDate' => '2099-06-15', 'EventName' => $wedding['EventName'], 'Code' => '8',
                           'StartTime' => '14:30', 'EndTime' => '16:22'], $christoph, true, 'admin-test');
        check('admin edit returns sheet', $full['sheet']['Status'], 'returned');
        check('employee signature cleared', $full['sheet']['EmployeeHash'], null);

        // Wieder einreichen, Admin genehmigt mit Unterschrift
        tsSubmit($pdo, $cfg, $kSheet, $kellee, ['mode' => 'drawn', 'image' => $png], 'test', false);
        $res = tsApprove($pdo, $cfg, [$kSheet, (int)$by["$clara|check_request"]['id']], $christoph, ['mode' => 'drawn', 'image' => $png], 'admin-test', false);
        check('both approved', count($res['approved']), 2);
        $full = tsSheetFull($pdo, $kSheet, $christoph, true);
        check('approved', $full['sheet']['Status'], 'approved');
        $booked = $pdo->query("SELECT COUNT(*) FROM TimesheetLines WHERE TimesheetID = $kSheet AND BudgetItemID IS NOT NULL")->fetchColumn();
        check('approval books cantor line into budget (wedding not booked)', (int)$booked, 1);
        $bi = $pdo->query("SELECT b.Betrag, s.name FROM TimesheetLines l JOIN BudgetItems b ON b.id = l.BudgetItemID JOIN BudgetLines s ON s.id = b.BudgetLineID WHERE l.TimesheetID = $kSheet")->fetch(PDO::FETCH_ASSOC);
        check('booked into Cantors, 125.00', [$bi['name'] ?? null, $bi['Betrag'] ?? null], ['Cantors', '125.00']);
        tsUnapprove($pdo, $kSheet, $christoph, 'admin-test');

        // Abhaken ohne Unterschrift des Mitarbeiters: nur ausdrücklich ($unsigned), Rücknahme führt in den Entwurf
        $nSheet = (int)$by["$natalie|timesheet"]['id'];
        $r = tsApprove($pdo, $cfg, [$nSheet], $christoph, ['mode' => 'drawn', 'image' => $png], 'admin-test', false);
        check('draft is not approved by default', $r['skipped'][$nSheet] ?? null, 'not signed by the employee');
        $r = tsApprove($pdo, $cfg, [$nSheet], $christoph, ['mode' => 'drawn', 'image' => $png], 'admin-test', false, true);
        check('draft approved without employee signature', $r['approved'], [$nSheet]);
        $nf = tsSheetFull($pdo, $nSheet, $christoph, true);
        check('approved, employee not signed', [$nf['sheet']['Status'], $nf['sheet']['EmployeeSignedAt'], $nf['sheet']['supervisorSignatureValid']], ['approved', null, true]);
        $nf = tsUnapprove($pdo, $nSheet, $christoph, 'admin-test');
        check('undo → back to draft', $nf['sheet']['Status'], 'draft');
        check('undo approval removes booking', (int)$pdo->query("SELECT COUNT(*) FROM TimesheetLines WHERE TimesheetID = $kSheet AND BudgetItemID IS NOT NULL")->fetchColumn(), 0);
        tsApprove($pdo, $cfg, [$kSheet], $christoph, ['mode' => 'drawn', 'image' => $png], 'admin-test', false);
        $full = tsSheetFull($pdo, $kSheet, $christoph, true);
        check('supervisor signature valid', $full['sheet']['supervisorSignatureValid'], true);

        // Manipulation direkt in der DB → Unterschriften ungültig
        $pdo->prepare("UPDATE TimesheetLines SET Amount = 999 WHERE id = ?")->execute([$wedding['id']]);
        $full = tsSheetFull($pdo, $kSheet, $christoph, true);
        check('tampering invalidates employee signature', $full['sheet']['employeeSignatureValid'], false);
        check('tampering invalidates supervisor signature', $full['sheet']['supervisorSignatureValid'], false);

        // Geschlossener Zeitraum: keine Änderungen
        tsPeriodClose($pdo, $periodId, $christoph);
        try { tsLineDelete($pdo, $kSheet, (int)$wedding['id'], $christoph, true, 'a'); check('closed period locked', false, true); }
        catch (TimesheetError $e) { check('closed period locked', $e->http, 409); }
    } catch (Throwable $e) {
        $fails++;
        echo "  FAIL exception: " . $e->getMessage() . " @ " . $e->getFile() . ':' . $e->getLine() . "\n";
    } finally {
        if ($periodId) {
            $pdo->prepare("DELETE b FROM BudgetItems b JOIN TimesheetLines l ON l.BudgetItemID = b.id JOIN Timesheets t ON t.id = l.TimesheetID WHERE t.PeriodID = ?")->execute([$periodId]);
            $pdo->prepare("DELETE l FROM TimesheetLines l JOIN Timesheets t ON t.id = l.TimesheetID WHERE t.PeriodID = ?")->execute([$periodId]);
            $pdo->prepare("DELETE FROM Timesheets WHERE PeriodID = ?")->execute([$periodId]);
            $pdo->prepare("DELETE FROM PayPeriods WHERE id = ?")->execute([$periodId]);
        }
        foreach ($created['dienste'] as $id) $pdo->prepare("DELETE FROM Dienste WHERE id = ? AND created_by = 'test-timesheets'")->execute([$id]);
        $pdo->exec("DELETE FROM ServiceChoirs WHERE created_by = 'test-timesheets'");
        echo "  (cleaned up)\n";
    }
}

echo "\n$n checks, $fails failed\n";
exit($fails ? 1 : 0);
