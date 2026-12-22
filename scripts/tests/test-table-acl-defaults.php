<?php
/**
 * scripts/tests/test-table-acl-defaults.php
 * Unit-Tests fuer die Defaults in authorizeTableRequest() (api/table-acl.php):
 * Tabellen ohne Policy liest niemand (seit 18.10.2026, vorher alle), schreiben darf nur Admin;
 * die verweigerte Tabelle steht einmal pro Minute im error_log (aclLogDefaultDeny).
 * Dazu: Tabellennamen in anderer Gross-/Kleinschreibung laufen durch dieselben Regeln
 * und Lese-Filter wie die Schreibweise aus dem Code (aclCanonicalTableName).
 *
 * aclDeny() beendet den Prozess (403 + die) — jeder Fall laeuft deshalb in einem
 * eigenen PHP-Kindprozess. Keine DB noetig.
 *
 * Run: php scripts/tests/test-table-acl-defaults.php
 */

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

/** true = erlaubt, sonst der ACL-Fehlercode. $log: Datei, in die error_log() des Kindprozesses schreibt. */
function aclResult(string $table, string $method, array $permissions, ?array $fields = null, ?string $log = null): string|bool {
    $code = sprintf(
        'require %s; $_SESSION = ["user" => ["id" => 1, "permissions" => %s]]; authorizeTableRequest(%s, %s, %s, 1); echo "ALLOWED";',
        var_export(__DIR__ . '/../../api/table-acl.php', true),
        var_export($permissions, true),
        var_export($table, true),
        var_export($method, true),
        var_export($fields, true)
    );
    $out = shell_exec(escapeshellarg(PHP_BINARY) . ' -d error_log=' . escapeshellarg($log ?? '/dev/null') . ' -r ' . escapeshellarg($code) . ' 2>&1');
    if (trim((string)$out) === 'ALLOWED') return true;
    $json = json_decode((string)$out, true);
    return $json['code'] ?? ('unexpected output: ' . $out);
}

$user  = ['Archive' => 1];
$admin = ['Admin' => 1];

// ── Tabelle ohne Policy: lesen niemand (auch kein Admin), schreiben Admin ──
$noPolicy = 'NoPolicyTable' . bin2hex(random_bytes(3));   // frischer Name: der Log-Drossel-Marker je Tabelle gilt eine Minute
$log = tempnam(sys_get_temp_dir(), 'acl-log-');
check('ohne Policy: User liest nicht', 'TABLE_READ_DENIED', aclResult($noPolicy, 'GET', $user, null, $log));
check('ohne Policy: auch Admin liest nicht', 'TABLE_READ_DENIED', aclResult($noPolicy, 'GET', $admin));
check('ohne Policy: Verweigerung im error_log', 1, preg_match('/\[table-acl\] read denied by default: ' . $noPolicy . ' \(user 1\)/', (string)file_get_contents($log)));
aclResult($noPolicy, 'GET', $user, null, $log);
check('ohne Policy: zweite Verweigerung in derselben Minute nicht noch einmal im Log', 1, substr_count((string)file_get_contents($log), 'read denied by default'));
($log);
check('Default-Policy: read deny, schreiben admin', ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'], (function () { require_once __DIR__ . '/../../api/table-acl.php'; return aclDefaultPolicy(); })());
// Tabellen mit Policy: 'deny' ausdruecklich bleibt TABLE_READONLY und wird nicht geloggt
$log2 = tempnam(sys_get_temp_dir(), 'acl-log-');
check('deny in der Policy: TABLE_READONLY', 'TABLE_READONLY', aclResult('HelpNotes', 'GET', $admin, null, $log2));
check('deny in der Policy: kein Default-Log', '', trim((string)file_get_contents($log2)));
($log2);
check('mit Policy read=all: User liest', true, aclResult('Works', 'GET', $user));
check('mit Policy read=admin: User liest nicht', 'TABLE_ADMIN_ONLY', aclResult('ChoirStaff', 'GET', $user));
check('ohne Policy: User legt nicht an', 'TABLE_ADMIN_ONLY', aclResult('OccasionNotes', 'POST', $user, ['Note' => 'x']));
check('ohne Policy: User aendert nicht', 'TABLE_ADMIN_ONLY', aclResult('ServiceScores', 'PUT', $user, ['FilePath' => 'x']));
check('ohne Policy: User loescht nicht', 'TABLE_ADMIN_ONLY', aclResult('WorkLiturgicalOccasion', 'DELETE', $user));
check('ohne Policy: Admin schreibt', true, aclResult('OccasionNotes', 'POST', $admin, ['Note' => 'x']));

// ── Dienste.ReportedAt: only api/license-report.php sets the mark ──
$supervisor = ['YearCalendar' => 1];
check('ReportedAt: Liturgy Supervisor cannot set it', 'FIELD_READONLY', aclResult('Dienste', 'PUT', $supervisor, ['ReportedAt' => '2026-01-01 00:00:00']));
check('ReportedAt: nor clear it', 'FIELD_READONLY', aclResult('Dienste', 'PUT', $supervisor, ['ReportedAt' => null]));
check('ReportedAt: nor create a marked service', 'FIELD_READONLY', aclResult('Dienste', 'POST', $supervisor, ['Datum' => '2026-01-01', 'ReportedAt' => '2026-01-01 00:00:00']));
check('ReportedAt: admin goes through the endpoint too', 'FIELD_READONLY', aclResult('Dienste', 'PUT', $admin, ['ReportedAt' => null]));
check('ReportedAt: other spelling of field and table', 'FIELD_READONLY', aclResult('dienste', 'PUT', $supervisor, ['reportedat' => null]));
// OLQA: Dienste schreiben Nicht-Admins nur beim Schulgottesdienst (TABLE_SCHOOLSERVICE_ONLY) — daher als Admin
check('ReportedAt: other Dienste fields stay writable', true, aclResult('Dienste', 'PUT', $admin, ['Livestreamed' => true, 'Bemerkung' => 'x']));
check('ReportedAt: the name is free on other tables', true, aclResult('OccasionNotes', 'POST', $admin, ['ReportedAt' => 'x']));

// ── Dienste.ReadingsSummary: api/readings-overview-generate.php asks with this request per service ──
check('AI overview: a user who may not change services is refused', 'TABLE_SCHOOLSERVICE_ONLY', aclResult('Dienste', 'PUT', $user, ['ReadingsSummary' => '']));
// OLQA: only admins (and Schoolservice for school Masses) change services, a Liturgy Supervisor does not
check('AI overview: Liturgy Supervisor may not (OLQA)', 'TABLE_SCHOOLSERVICE_ONLY', aclResult('Dienste', 'PUT', $supervisor, ['ReadingsSummary' => '']));
check('AI overview: admin may', true, aclResult('Dienste', 'PUT', $admin, ['ReadingsSummary' => '']));

// ── Gross-/Kleinschreibung darf die Policy nicht umgehen ──
check('benutzer (klein): Rechte-Feld gesperrt', 'BENUTZER_SELF_FIELDS_ONLY', aclResult('benutzer', 'PUT', $user, ['Admin' => 1]));
check('appconfig (klein): Admin-only', 'TABLE_ADMIN_ONLY', aclResult('appconfig', 'POST', $user, ['Key' => 'x']));

// ── Schreibweise aus dem Code: eine Aufloesung fuer Policy, Lese-Filter und Sonderfaelle ──
require_once __DIR__ . '/../../api/table-acl.php';

check('kanonisch: benutzer', 'Benutzer', aclCanonicalTableName('benutzer'));
check('kanonisch: BENUTZER', 'Benutzer', aclCanonicalTableName('BENUTZER'));
check('kanonisch: appconfig', 'AppConfig', aclCanonicalTableName('appconfig'));
check('kanonisch: todo', 'ToDo', aclCanonicalTableName('todo'));
check('kanonisch: todolists', 'TodoLists', aclCanonicalTableName('todolists'));
check('kanonisch: REMINDERS', 'Reminders', aclCanonicalTableName('REMINDERS'));
check('kanonisch: richtige Schreibweise bleibt', 'BudgetItems', aclCanonicalTableName('BudgetItems'));
check('kanonisch: Tabelle ohne Regel bleibt wie angefragt', 'occasionnotes', aclCanonicalTableName('occasionnotes'));
check('Owner-Feld: reminders (klein)', 'BenutzerID', tableOwnerField('reminders'));
check('Owner-Feld: REMINDERS (gross)', 'BenutzerID', tableOwnerField('REMINDERS'));
check('Owner-Feld: Tabelle ohne Owner', null, tableOwnerField('works'));

/*
 * Jeder Tabellenname, mit dem der Code unter api/ woertlich vergleicht, muss in der Aufloesung
 * stehen. Sonst greift der Vergleich nur bei exakt dieser Schreibweise — und auf einem Server
 * mit lower_case_table_names=1 findet MariaDB die Tabelle in jeder.
 *
 * Erkannt werden: $table ===/!==/==/!= 'X' (auch umgekehrt und mit "X"), in_array($table, [...])
 * und strcasecmp($table, 'X'). Nicht erkannt: switch/match und Arrays mit dem Tabellennamen als
 * Schluessel — fuer die gilt der Hinweis an aclCanonicalTableName().
 */
function comparedTableNames(string $src): array {
    $found = [];
    $q = '([\'"])(\w+)\1';
    preg_match_all('/\$table\s*[!=]==?\s*' . $q . '/', $src, $m);
    $found = array_merge($found, $m[2]);
    preg_match_all('/' . $q . '\s*[!=]==?\s*\$table\b/', $src, $m);
    $found = array_merge($found, $m[2]);
    preg_match_all('/strcasecmp\(\s*\$table\s*,\s*' . $q . '\s*\)/', $src, $m);
    $found = array_merge($found, $m[2]);
    preg_match_all('/in_array\(\s*\$table\s*,\s*\[([^\]]*)\]/', $src, $m);
    foreach ($m[1] as $list) {
        preg_match_all('/' . $q . '/', $list, $names);
        $found = array_merge($found, $names[2]);
    }
    return $found;
}
check('Scan: ===', ['Works'], comparedTableNames('if ($table === \'Works\') {}'));
check('Scan: == mit doppelten Anfuehrungszeichen', ['Works'], comparedTableNames('if ($table == "Works") {}'));
check('Scan: !=', ['Works'], comparedTableNames('if ($table != \'Works\') {}'));
check('Scan: umgekehrt', ['Works'], comparedTableNames('if (\'Works\' !== $table) {}'));
check('Scan: in_array', ['Benutzer', 'AppConfig'], comparedTableNames('in_array($table, [\'Benutzer\', "AppConfig"], true)'));
check('Scan: strcasecmp', ['Benutzer'], comparedTableNames('strcasecmp($table, \'Benutzer\') === 0'));
check('Scan: anderer Vergleich zaehlt nicht', [], comparedTableNames('if ($method === \'POST\' && $tableName) {}'));

$compared = [];
foreach (glob(__DIR__ . '/../../api/*.php') as $file) {
    $compared = array_merge($compared, comparedTableNames(file_get_contents($file)));
}
$compared = array_values(array_unique($compared));
// Bricht der Scan, fehlen diese Namen — sie stehen heute alle als Vergleich im Code.
foreach (['Dienste', 'Works', 'Benutzer', 'AppConfig', 'ToDo', 'TodoLists'] as $name) {
    check("Quelltext: Vergleich mit $name gefunden", true, in_array($name, $compared, true));
}
foreach (array_unique(array_merge($compared, aclRowScopedTables())) as $name) {
    check("Quelltext: $name ist aufloesbar", $name, aclCanonicalTableName(strtolower($name)));
}

/*
 * db-proxy.php loest den Namen genau einmal auf: nach der Whitelist und vor dem ersten Vergleich.
 * Der Endpoint laesst sich ohne Datenbank nicht ausfuehren, deshalb prueft der Test die
 * Reihenfolge im Quelltext.
 */
$proxy = file_get_contents(__DIR__ . '/../../api/db-proxy.php');
$resolve = '$table = aclCanonicalTableName($table);';
check('db-proxy: loest den Namen genau einmal auf', 1, substr_count($proxy, $resolve));
$resolvedAt = strpos($proxy, $resolve);
$allowedAt = strpos($proxy, 'isAllowedTable($table)');
check('db-proxy: Whitelist vor der Aufloesung', true, $allowedAt !== false && $allowedAt < $resolvedAt);
$firstUse = [];
foreach (['/\$table\s*[!=]==?\s*[\'"]/', '/[\'"]\s*[!=]==?\s*\$table\b/', '/in_array\(\s*\$table\b/', '/strcasecmp\(\s*\$table\b/',
          '/isAbsencesTable\(\$table\)/', '/checkTableAcl\(|tableAclPolicyFor\(|filterRowsForUser\(/', '/logActivity\(|wsNotify\(/', '/switch\s*\(\$method\)/'] as $pattern) {
    if (preg_match($pattern, $proxy, $m, PREG_OFFSET_CAPTURE)) $firstUse[$pattern] = $m[0][1];
}
check('db-proxy: Vergleiche, ACL, Log und Notify gefunden', true, count($firstUse) >= 6);
check('db-proxy: nichts davon vor der Aufloesung', [], array_keys(array_filter($firstUse, fn($at) => $at < $resolvedAt)));
check('db-proxy: danach kein Zugriff mehr auf den angefragten Namen', false, strpos($proxy, "\$_GET['table']", $resolvedAt));

// ── Sonderfaelle der Aufloesung ──
check('kanonisch: leerer Name bleibt leer', '', aclCanonicalTableName(''));
check('kanonisch: unbekannte Tabelle bleibt', 'NoSuchTable', aclCanonicalTableName('NoSuchTable'));
check('Owner-Feld: Benutzer', 'id', tableOwnerField('Benutzer'));
check('Owner-Feld: BENUTZER', 'id', tableOwnerField('BENUTZER'));
check('Policy: unbekannte Tabelle hat keine', [], tableAclPolicyFor('NoSuchTable'));
$names = array_merge(array_keys(tableAclPolicies()), aclRowScopedTables());
$spellings = [];
foreach ($names as $name) $spellings[strtolower($name)][$name] = true;
check('keine zwei Tabellen, die sich nur in Gross-/Kleinschreibung unterscheiden', [], array_keys(array_filter($spellings, fn($s) => count($s) > 1)));

// ── Lese-Filter greifen in jeder Schreibweise ──
$reader = ['id' => 2, 'vorname' => 'Nora', 'nachname' => 'Normal', 'permissions' => ['Archive' => true]];
$boss   = ['id' => 1, 'permissions' => ['Admin' => true]];
$ids = fn(array $rows) => array_map(fn($r) => $r['id'], $rows);

$benutzer = [
    ['id' => 1, 'fields' => ['Email' => 'a@example.test', 'Passwort' => 'hash-a', 'ResetToken' => 'tok', 'CalendarToken' => 'cal-a', 'FeeService' => 90]],
    ['id' => 2, 'fields' => ['Email' => 'n@example.test', 'Passwort' => 'hash-n', 'CalendarToken' => 'cal-n', 'FeeService' => 80]],
];
foreach (['Benutzer', 'benutzer', 'BENUTZER', 'bEnUtZeR'] as $name) {
    $out = filterRowsForUser($name, $benutzer, $reader);
    check("$name: fremde Zeile ohne Secrets und Honorar", ['Email'], array_keys($out[0]['fields']));
    check("$name: eigene Zeile ohne Passwort, mit Kalender-Token", ['Email', 'CalendarToken', 'FeeService'], array_keys($out[1]['fields']));
    $out = filterRowsForUser($name, $benutzer, $boss);
    check("$name: auch Admin bekommt kein Passwort", false, isset($out[0]['fields']['Passwort']) || isset($out[1]['fields']['Passwort']));
    check("$name: Admin sieht Honorare", 80, $out[1]['fields']['FeeService'] ?? null);
}

$config = [
    ['id' => 1, 'fields' => ['Key' => 'parish_name', 'Value' => 'x']],
    ['id' => 2, 'fields' => ['Key' => 'worshipaid_token', 'Value' => 'x']],
    ['id' => 3, 'fields' => ['Key' => 'payroll_fee_cantor', 'Value' => 'x']],
    ['id' => 4, 'fields' => ['Key' => 'openai_api_key', 'Value' => 'x']],
];
foreach (['AppConfig', 'appconfig', 'APPCONFIG'] as $name) {
    check("$name: Nicht-Admin sieht nur offene Keys", [1], $ids(filterRowsForUser($name, $config, $reader)));
    check("$name: Budget sieht zusaetzlich Honorar-Keys", [1, 3], $ids(filterRowsForUser($name, $config, ['id' => 3, 'permissions' => ['Budget' => true]])));
    check("$name: Admin sieht alles", [1, 2, 3, 4], $ids(filterRowsForUser($name, $config, $boss)));
}

$items = [
    ['id' => 1, 'fields' => ['Beschreibung' => 'Admin payroll', 'BenutzerID' => 1]],
    ['id' => 2, 'fields' => ['Beschreibung' => 'Nora payroll', 'BenutzerID' => 2]],
];
foreach (['BudgetItems', 'budgetitems', 'BUDGETITEMS'] as $name) {
    check("$name: nur eigene Zeilen", [2], $ids(filterRowsForUser($name, $items, $reader)));
}
// Ohne Benutzer-ID ist kein ToDo sichtbar (und der Filter fragt keine Chor-Mitgliedschaft ab,
// der Test braucht also keine Datenbank). Ungefiltert kaemen alle drei Zeilen zurueck.
$todos = [
    ['id' => 1, 'fields' => ['Owner' => 5, 'AssignedTo' => 7, 'SharedWith' => 'choir:3']],
    ['id' => 2, 'fields' => ['Owner' => 5, 'AssignedTo' => null, 'SharedWith' => 'all']],
    ['id' => 3, 'fields' => ['Owner' => 5, 'AssignedTo' => null, 'SharedWith' => null]],
];
foreach (['ToDo', 'todo', 'TODO', 'TodoLists', 'todolists', 'TODOLISTS'] as $name) {
    check("$name: ohne Benutzer-ID nichts sichtbar", [], $ids(filterRowsForUser($name, $todos, ['permissions' => []])));
    check("$name: Admin sieht alles", [1, 2, 3], $ids(filterRowsForUser($name, $todos, $boss)));
}
check('Tabelle ohne Filter bleibt ungefiltert', [1, 2], $ids(filterRowsForUser('dienste', $items, $reader)));

// ── Absences: Regeln in absences-helper.php, generische ACL laesst durch ──
check('Absences: generische ACL erlaubt', true, aclResult('Absences', 'POST', $user, ['Status' => 'pending']));

// ── Bestehende Policies unveraendert ──
check('Benutzer: eigenes Profilfeld erlaubt', true, aclResult('Benutzer', 'PUT', $user, ['Phone' => '1']));
check('Works: Archive-Leser darf nicht schreiben', 'ARCHIVE_READ_ONLY', aclResult('Works', 'PUT', $user, ['Title' => 'x']));
check('Works: MusicEditor darf schreiben', true, aclResult('Works', 'PUT', ['MusicEditor' => 1], ['Title' => 'x']));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
