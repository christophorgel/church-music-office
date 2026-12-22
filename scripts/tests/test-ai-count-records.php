<?php
/**
 * scripts/tests/test-ai-count-records.php
 * Unit-Tests fuer AiTools::buildCountQuery() (count_records-Tool der KI).
 * Keine DB noetig — die Spaltenliste wird direkt uebergeben.
 *
 * Run: php scripts/tests/test-ai-count-records.php
 */

require_once __DIR__ . '/../../api/ai-tools.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$benutzerCols = ['id', 'Vorname', 'Nachname', 'Email', 'Aktiv', 'Passwort', 'ResetToken', 'ResetTokenExpires', 'CalendarToken', 'FeeService', 'FeeRehearsal'];
$budgetCols   = ['id', 'Betrag', 'BenutzerID'];
$plainUser    = ['id' => 5, 'permissions' => ['Choir' => true]];
$budgetUser   = ['id' => 6, 'permissions' => ['Budget' => true]];
$diensteCols  = ['id', 'Datum', 'Uhrzeit', 'Status', 'Opening Hymn'];

// ── Gueltige Filter ──
check('ohne Filter', ['sql' => 'SELECT COUNT(*) AS cnt FROM `Dienste`', 'params' => []],
    AiTools::buildCountQuery('Dienste', [], $diensteCols));
check('Vergleich wird gebunden',
    ['sql' => 'SELECT COUNT(*) AS cnt FROM `Dienste` WHERE `Datum` >= ? AND `Status` = ?', 'params' => ['2026-09-01', 'pending']],
    AiTools::buildCountQuery('Dienste', [
        ['column' => 'Datum', 'op' => '>=', 'value' => '2026-09-01'],
        ['column' => 'Status', 'op' => '=', 'value' => 'pending'],
    ], $diensteCols));
check('Spalte mit Leerzeichen + is_null',
    ['sql' => 'SELECT COUNT(*) AS cnt FROM `Dienste` WHERE `Opening Hymn` IS NULL', 'params' => []],
    AiTools::buildCountQuery('Dienste', [['column' => 'Opening Hymn', 'op' => 'is_null']], $diensteCols));
check('LIKE (Gross-/Kleinschreibung des Operators egal)',
    ['sql' => 'SELECT COUNT(*) AS cnt FROM `Benutzer` WHERE `Nachname` LIKE ?', 'params' => ['M%']],
    AiTools::buildCountQuery('Benutzer', [['column' => 'Nachname', 'op' => 'LIKE', 'value' => 'M%']], $benutzerCols));

// ── Abgelehnt ──
check('Secret-Spalte ResetToken', ['error' => 'unknown column: ResetToken'],
    AiTools::buildCountQuery('Benutzer', [['column' => 'ResetToken', 'op' => 'like', 'value' => 'a%']], $benutzerCols));
check('Secret-Spalte Passwort', ['error' => 'unknown column: Passwort'],
    AiTools::buildCountQuery('Benutzer', [['column' => 'Passwort', 'op' => '=', 'value' => 'x']], $benutzerCols));
check('Subquery als Spaltenname', true, isset(AiTools::buildCountQuery('Benutzer', [
    ['column' => '1=(SELECT 1 FROM Benutzer WHERE ResetToken LIKE "a%")', 'op' => '=', 'value' => '1'],
], $benutzerCols)['error']));
check('Unbekannter Operator', ['error' => 'unsupported op: or 1=1 --'],
    AiTools::buildCountQuery('Dienste', [['column' => 'Status', 'op' => 'or 1=1 --', 'value' => 'x']], $diensteCols));
check('Nicht erlaubte Tabelle', ['error' => 'table not allowed'],
    AiTools::buildCountQuery('AppConfig', [], ['id', 'Key', 'Value']));
check('Wert fehlt', ['error' => 'value required for Status'],
    AiTools::buildCountQuery('Dienste', [['column' => 'Status', 'op' => '=']], $diensteCols));
check('Wert als Array', ['error' => 'value required for Status'],
    AiTools::buildCountQuery('Dienste', [['column' => 'Status', 'op' => '=', 'value' => ['x']]], $diensteCols));
check('Zu viele Filter', ['error' => 'too many filters (max 5)'],
    AiTools::buildCountQuery('Dienste', array_fill(0, 6, ['column' => 'Status', 'op' => 'is_null']), $diensteCols));
check('Alter where-String wird nicht mehr akzeptiert', ['error' => 'filters must be an array'],
    AiTools::buildCountQuery('Dienste', "Status='pending'", $diensteCols));

// ── Sichtbarkeit wie im db-proxy (table-acl.php) ──
check('Honorar: normaler User gesperrt', ['error' => 'unknown column: FeeService'],
    AiTools::buildCountQuery('Benutzer', [['column' => 'FeeService', 'op' => '>', 'value' => '50']], $benutzerCols, $plainUser));
check('Honorar: ohne User gesperrt', ['error' => 'unknown column: FeeRehearsal'],
    AiTools::buildCountQuery('Benutzer', [['column' => 'FeeRehearsal', 'op' => '>', 'value' => '50']], $benutzerCols));
check('Honorar: Budget-User erlaubt', true, isset(AiTools::buildCountQuery('Benutzer',
    [['column' => 'FeeService', 'op' => '>', 'value' => '50']], $benutzerCols, $budgetUser)['sql']));
check('Kalender-Token: auch Budget-User gesperrt', ['error' => 'unknown column: CalendarToken'],
    AiTools::buildCountQuery('Benutzer', [['column' => 'CalendarToken', 'op' => 'is_not_null']], $benutzerCols, $budgetUser));
check('BudgetItems: normaler User gesperrt', true, isset(AiTools::buildCountQuery('BudgetItems', [], $budgetCols, $plainUser)['error']));
check('BudgetItems: Budget-User erlaubt', ['sql' => 'SELECT COUNT(*) AS cnt FROM `BudgetItems`', 'params' => []],
    AiTools::buildCountQuery('BudgetItems', [], $budgetCols, $budgetUser));
check('Genau 5 Filter erlaubt', true, isset(AiTools::buildCountQuery('Dienste',
    array_fill(0, 5, ['column' => 'Status', 'op' => 'is_null']), $diensteCols)['sql']));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
