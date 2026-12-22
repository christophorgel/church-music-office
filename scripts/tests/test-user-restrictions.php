<?php
/**
 * scripts/tests/test-user-restrictions.php
 * Rechteverwaltung (04.10.2026): Admin-Ausnahmen aus Benutzer.Restrictions — keine Orgelstücke löschen,
 * keine Check Requests genehmigen, keine Rechte vergeben. Gegen die echte DB in einer TRANSAKTION
 * (alles wird zurückgerollt).
 *
 * Run: php scripts/tests/test-user-restrictions.php
 */
define('CR_NO_NOTIFY', true);
require_once __DIR__ . '/../../api/env-loader.php';
require_once __DIR__ . '/../../api/table-acl.php';
require_once __DIR__ . '/../../api/user-restrictions.php';
require_once __DIR__ . '/../../api/check-request-lib.php';

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$pdo = getDB();
$pdo->beginTransaction();
try {
    $organ = (int)$pdo->query("SELECT id FROM Category WHERE Category LIKE 'Organ%' ORDER BY id LIMIT 1")->fetchColumn();
    $choir = (int)$pdo->query("SELECT id FROM Category WHERE Category NOT LIKE 'Organ%' ORDER BY id LIMIT 1")->fetchColumn();
    $pdo->prepare("INSERT INTO Works (Title, CategoryID) VALUES ('Restr-Test Organ', ?)")->execute([$organ]);
    $organWork = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO Works (Title, CategoryID) VALUES ('Restr-Test Choir', ?)")->execute([$choir]);
    $choirWork = (int)$pdo->lastInsertId();

    $ins = $pdo->prepare("INSERT INTO Benutzer (Vorname, Nachname, Email, Admin, Restrictions) VALUES (?,?,?,?,?)");
    $ins->execute(['Restr', 'Assistant', 'restr-assistant@test.local', 1,
        json_encode(['noDeleteCategories' => [$organ], 'noApproveCheckRequests' => true, 'noManageUsers' => true])]);
    $asst = (int)$pdo->lastInsertId();
    $ins->execute(['Restr', 'Super', 'restr-super@test.local', 1, null]);
    $super = (int)$pdo->lastInsertId();

    echo "Restrictions:\n";
    $r = userRestrictions($asst);
    check('Assistent: Orgel-Kategorie gesperrt', [$organ], $r['noDeleteCategories']);
    check('Assistent hat Ausnahmen', true, hasRestrictions($r));
    check('Superuser ohne Ausnahmen', false, hasRestrictions(userRestrictions($super)));
    check('Assistent darf Orgelwerk NICHT löschen', false, restrictionAllowsWorkDelete($asst, $organWork));
    check('Assistent darf Chorwerk löschen', true, restrictionAllowsWorkDelete($asst, $choirWork));
    check('Superuser darf Orgelwerk löschen', true, restrictionAllowsWorkDelete($super, $organWork));
    check('Kaputtes JSON → keine Ausnahmen', false, hasRestrictions(normalizeRestrictions('{oops')));
    check('Bulletin: keine Mails', true, normalizeRestrictions('{"noEmail":true}')['noEmail']);
    check('Bulletin: keine KI zählt als Ausnahme', true, hasRestrictions(normalizeRestrictions('{"noAi":1}')));

    echo "Check requests:\n";
    check('Assistent (Admin) ist KEIN Genehmiger', false, crIsApprover($pdo, ['id' => $asst, 'permissions' => ['Admin' => true]]));
    check('Superuser (Admin) ist Genehmiger', true, crIsApprover($pdo, ['id' => $super, 'permissions' => ['Admin' => true]]));
    check('Assistent nie unter den Benachrichtigten', false, in_array($asst, crApproverIds($pdo), true));

    echo "Rights columns:\n";
    check('OrgChart ist ein Recht', true, in_array('OrgChart', rightsColumns(), true));
    check('Restrictions ist ein Recht', true, in_array('Restrictions', rightsColumns(), true));
    check('Availability gibt es nicht mehr', false, in_array('Availability', PERMISSION_FIELDS, true));
    check('Häkchen-Vergleich: true == 1', aclRightValue('Archive', 1), aclRightValue('Archive', true));
    check('Ausnahmen-Vergleich: gleiche Liste, andere Schreibweise', aclRightValue('Restrictions', '{"noManageUsers":1}'),
        aclRightValue('Restrictions', ['noManageUsers' => true, 'noDeleteCategories' => []]));
} catch (\Throwable $e) {
    $failures++;
    echo "  EXCEPTION: " . $e->getMessage() . "\n";
} finally {
    $pdo->rollBack();
}
echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
