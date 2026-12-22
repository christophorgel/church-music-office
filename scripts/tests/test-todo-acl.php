<?php
/**
 * scripts/tests/test-todo-acl.php
 * Unit-Tests fuer die ToDo-Regeln in api/table-acl.php (Web + App nutzen dieselben).
 *
 * Run: php scripts/tests/test-todo-acl.php
 */

require_once __DIR__ . '/../../api/table-acl.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// Owner 5, zugewiesen an 7, geteilt mit Chor 3
$row      = ['id' => 1, 'fields' => ['Owner' => 5, 'AssignedTo' => 7, 'SharedWith' => 'choir:3']];
$rowAll   = ['id' => 2, 'Owner' => 5, 'AssignedTo' => null, 'SharedWith' => 'all'];
$rowPriv  = ['id' => 3, 'Owner' => 5, 'AssignedTo' => null, 'SharedWith' => null];

// ── Sichtbarkeit ──
check('Ersteller sieht', true, aclTodoVisible($row, 5, [], false));
check('Zugewiesener sieht', true, aclTodoVisible($row, 7, [], false));
check('Chormitglied sieht', true, aclTodoVisible($row, 9, [3], false));
check('Fremder sieht nicht', false, aclTodoVisible($row, 9, [4], false));
check('„all" sieht jeder', true, aclTodoVisible($rowAll, 9, [], false));
check('private nur Ersteller', false, aclTodoVisible($rowPriv, 9, [3], false));
check('Admin sieht private', true, aclTodoVisible($rowPriv, 1, [], true));
check('ohne User nichts', false, aclTodoVisible($rowAll, 0, [], false));

// ── Schreiben ──
check('Ersteller aendert alles', true, aclTodoCanWriteFields($row, ['What' => 'x', 'Status' => 'done', 'Owner' => 5], 5, false));
check('Ersteller verschenkt nicht', false, aclTodoCanWriteFields($row, ['Owner' => 9], 5, false));
check('Zugewiesener: nur Status', true, aclTodoCanWriteFields($row, ['Status' => 'done'], 7, false));
check('Zugewiesener: Text nein', false, aclTodoCanWriteFields($row, ['Status' => 'done', 'What' => 'x'], 7, false));
check('Chormitglied: nichts', false, aclTodoCanWriteFields($row, ['Status' => 'done'], 9, false));
check('„all": Fremder nichts', false, aclTodoCanWriteFields($rowAll, ['Status' => 'done'], 9, false));
check('Admin alles', true, aclTodoCanWriteFields($rowPriv, ['What' => 'x', 'Owner' => 9], 1, true));
check('leere Felder fuer Zugewiesenen nein', false, aclTodoCanWriteFields($row, [], 7, false));

// ── Loeschen ──
check('Ersteller loescht', true, aclTodoCanEdit($row, 5, false));
check('Zugewiesener loescht nicht', false, aclTodoCanEdit($row, 7, false));
check('Admin loescht', true, aclTodoCanEdit($row, 1, true));

// ── Row-Scope (GET) ──
$rows = [$row, $rowAll, $rowPriv];
$ids = fn($rs) => array_map(fn($r) => (int)$r['id'], $rs);
check('Scope Zugewiesener', [1, 2], $ids(aclFilterTodoRows($rows, ['id' => 7, 'permissions' => []], [])));
check('Scope Chormitglied', [1, 2], $ids(aclFilterTodoRows($rows, ['id' => 9, 'permissions' => []], [3])));
check('Scope Fremder', [2], $ids(aclFilterTodoRows($rows, ['id' => 9, 'permissions' => []], [])));
check('Scope Ersteller', [1, 2, 3], $ids(aclFilterTodoRows($rows, ['id' => 5, 'permissions' => []], [])));
check('Scope Admin', [1, 2, 3], $ids(aclFilterTodoRows($rows, ['id' => 1, 'permissions' => ['Admin' => true]], [])));
check('filterRowsForUser leitet ToDo weiter', [2], $ids(filterRowsForUser('ToDo', $rows, ['id' => 999999, 'permissions' => []])));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
