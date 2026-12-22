<?php
/**
 * scripts/tests/test-benutzer-acl.php
 * Benutzer-Selbst-Update, Owner-Prüfung per URL-id und Bereinigung sensibler Felder (api/table-acl.php).
 *
 * Run: php scripts/tests/test-benutzer-acl.php
 */

require_once __DIR__ . '/../../api/table-acl.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

function asUser(int $id, array $perms = []): void {
    $_SESSION['user'] = ['id' => $id, 'permissions' => $perms];
}

// ── Selbst-Update ──
asUser(42);
check('eigenes Profil: Telefon', true, aclBenutzerUpdate(['Phone' => '123'], 42));
check('eigenes Profil: Adresse + Telefon', true, aclBenutzerUpdate(['Address' => 'y', 'Phone' => 'z'], 42));
// Passwort und CalendarToken laufen seit 18.10.2026 über api/change-password.php / api/calendar-token.php
check('eigenes Profil: Passwort nicht über db-proxy', false, aclBenutzerUpdate(['Passwort' => 'x', 'Address' => 'y'], 42));
check('eigenes Profil: CalendarToken nicht über db-proxy', false, aclBenutzerUpdate(['CalendarToken' => 'abc'], 42));
check('eigenes Profil: Admin setzen verboten', false, aclBenutzerUpdate(['Admin' => 1], 42));
check('eigenes Profil: Rechte gemischt verboten', false, aclBenutzerUpdate(['Phone' => '1', 'Settings' => 1], 42));
check('eigenes Profil: Honorar verboten', false, aclBenutzerUpdate(['FeeService' => 500], 42));
check('fremdes Profil verboten', false, aclBenutzerUpdate(['Passwort' => 'x'], 1));
check('Body-id täuscht nichts vor', false, aclBenutzerUpdate(['id' => 42, 'Passwort' => 'x'], 1));
check('ohne id verboten', false, aclBenutzerUpdate(['Phone' => '1'], null));
asUser(1, ['Admin' => true]);
check('Admin darf alles', true, aclBenutzerUpdate(['Admin' => 1, 'FeeService' => 5], 42));

// (Owner-Prüfung lief gegen Verfuegbarkeiten — Availability am 04.10.2026 entfernt; keine andere
//  Owner-Tabelle hat echte Datensätze mit BenutzerID-Spalte.)

// ── Auslesen ──
$rows = [
    ['id' => 42, 'fields' => ['Vorname' => 'A', 'Passwort' => 'h', 'ResetToken' => 't', 'ResetTokenExpires' => 'e', 'CalendarToken' => 'c42', 'FeeService' => 90, 'FeeRehearsal' => 40]],
    ['id' => 7,  'fields' => ['Vorname' => 'B', 'Passwort' => 'h', 'ResetToken' => 't', 'CalendarToken' => 'c7', 'FeeService' => 80]],
];
$user = ['id' => 42, 'permissions' => []];
$out = aclSanitizeBenutzerRows($rows, $user);
check('kein Passwort-Hash', false, isset($out[0]['fields']['Passwort']) || isset($out[1]['fields']['Passwort']));
check('kein Reset-Token', false, isset($out[0]['fields']['ResetToken']) || isset($out[1]['fields']['ResetToken']));
check('eigenes Kalender-Token bleibt', 'c42', $out[0]['fields']['CalendarToken'] ?? null);
check('fremdes Kalender-Token weg', false, isset($out[1]['fields']['CalendarToken']));
check('eigenes Honorar bleibt', 90, $out[0]['fields']['FeeService'] ?? null);
check('fremdes Honorar weg', false, isset($out[1]['fields']['FeeService']));
check('Name bleibt', 'B', $out[1]['fields']['Vorname'] ?? null);
$outBudget = aclSanitizeBenutzerRows($rows, ['id' => 42, 'permissions' => ['Budget' => true]]);
check('Budget sieht fremde Honorare', 80, $outBudget[1]['fields']['FeeService'] ?? null);
check('Budget sieht kein fremdes Token', false, isset($outBudget[1]['fields']['CalendarToken']));

// ── AppConfig ──
$cfg = [['id' => 1, 'fields' => ['Key' => 'church_name']], ['id' => 2, 'fields' => ['Key' => 'automation_style_examples']], ['id' => 3, 'fields' => ['Key' => 'worshipaid_token']]];
check('AppConfig: Nicht-Admin ohne interne Keys', 1, count(aclFilterAppConfigRows($cfg, ['id' => 5, 'permissions' => []])));
check('AppConfig: Admin sieht alles', 3, count(aclFilterAppConfigRows($cfg, ['id' => 1, 'permissions' => ['Admin' => true]])));
check('filterRowsForUser leitet Benutzer um', false, isset(filterRowsForUser('Benutzer', $rows, $user)[1]['fields']['Passwort']));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
