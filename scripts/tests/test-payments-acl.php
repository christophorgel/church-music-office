<?php
/**
 * scripts/tests/test-payments-acl.php
 * Unit-Tests für filterRowsForUser() in api/table-acl.php
 * (Row-Level Read Scoping für BudgetItems; BudgetSubCategory wurde am 18.10.2026 entfernt).
 *
 * Run: php scripts/tests/test-payments-acl.php
 */

require_once __DIR__ . '/../../api/table-acl.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) {
        $passed++;
        echo "  ok - $name\n";
    } else {
        $failures++;
        echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n";
    }
}

/** IDs aus Result-Rows extrahieren (Ninox-Shape oder flach). */
function ids(array $rows): array {
    return array_map(fn($r) => (int)($r['id'] ?? 0), $rows);
}

// ── Fixtures ──


$items = [
    ['id' => 100, 'fields' => ['BudgetSubCategoryID' => 7,  'Beschreibung' => 'Payroll: Gabriella Carrizales — Rehearsal (2026-05-07)']],
    ['id' => 101, 'fields' => ['BudgetSubCategoryID' => 9,  'Beschreibung' => 'Payroll: Taylor Nguyen — Section Leader (2026-05-10)']],
    ['id' => 102, 'fields' => ['BudgetSubCategoryID' => 14, 'Beschreibung' => 'Payroll: Taylor Nguyen — Cantor (2026-05-11)']],
    ['id' => 103, 'fields' => ['BudgetSubCategoryID' => 14, 'Beschreibung' => 'Payroll: Gabriella Carrizales — Cantor (2026-05-12)']],
    ['id' => 104, 'fields' => ['BudgetSubCategoryID' => 15, 'Beschreibung' => 'Payroll: TAYLOR NGUYEN — Extra Service (2026-05-13)']],
    ['id' => 105, 'fields' => ['BudgetSubCategoryID' => 1,  'Beschreibung' => 'New organ scores']],
];

$userTaylor = ['id' => 5, 'vorname' => 'Taylor', 'nachname' => 'Nguyen', 'permissions' => ['Admin' => false, 'Budget' => false]];
$userTaylorCased = ['id' => 5, 'vorname' => '  tAyLoR ', 'nachname' => ' nguyen ', 'permissions' => []];
$userAdmin = ['id' => 1, 'vorname' => 'Christoph', 'nachname' => 'Admin', 'permissions' => ['Admin' => true]];
$userBudget = ['id' => 2, 'vorname' => 'Betty', 'nachname' => 'Budget', 'permissions' => ['Budget' => true]];
$userStranger = ['id' => 9, 'vorname' => 'Random', 'nachname' => 'Member', 'permissions' => []];
$userNoName = ['id' => 11, 'vorname' => '', 'nachname' => '', 'permissions' => []];

// ── Nicht gescope Tabellen bleiben unangetastet ──
check('Dienste wird nicht gefiltert', ids($items), ids(filterRowsForUser('Dienste', $items, $userTaylor)));

// ── Admin / Budget-Permission sehen alles ──
check('Budget-Permission sieht alle Items', ids($items), ids(filterRowsForUser('BudgetItems', $items, $userBudget)));

// ── BudgetItems: eigene Subkategorie komplett, Shared nur eigene Zeilen ──
$itemsTaylor = filterRowsForUser('BudgetItems', $items, $userTaylor);
check('Items: eigene Subcat + eigene Cantors/Extra-Zeilen (case-insensitive Beschreibung)', [101, 102, 104], ids($itemsTaylor));

// Gabriella sieht ihre eigenen, nicht Taylors
$userGabriella = ['id' => 7, 'vorname' => 'Gabriella', 'nachname' => 'Carrizales', 'permissions' => []];
$itemsGabriella = filterRowsForUser('BudgetItems', $items, $userGabriella);
check('Items: Gabriella sieht nur eigene Zeilen', [100, 103], ids($itemsGabriella));

// Fremder User: keine Items (Shared-Zeilen enthalten seinen Namen nicht)
check('Items: Fremder sieht nichts', [], ids(filterRowsForUser('BudgetItems', $items, $userStranger)));

// User ohne Namen: keine Items
check('Items: User ohne Namen sieht nichts', [], ids(filterRowsForUser('BudgetItems', $items, $userNoName)));

// Null-User (keine Session) → fail closed
check('Items: null-User sieht nichts', [], ids(filterRowsForUser('BudgetItems', $items, null)));

// Flache Rows (preload/Tests) funktionieren genauso wie Ninox-Shape
$flatItems = array_map(fn($r) => array_merge(['id' => $r['id']], $r['fields']), $items);
check('Items: flache Row-Shape wird unterstützt', [101, 102, 104], ids(filterRowsForUser('BudgetItems', $flatItems, $userTaylor)));

// ── AppConfig: Standard-Honorare nur für Admin/Budget ──
$cfgRows = [['id' => 1, 'fields' => ['Key' => 'church_name']], ['id' => 2, 'fields' => ['Key' => 'payroll_fee_cantor_service']], ['id' => 3, 'fields' => ['Key' => 'wedding_fee_cantor']]];
check('AppConfig: ohne Budget keine payroll_fee_*', [1, 3], ids(aclFilterAppConfigRows($cfgRows, ['id' => 5, 'permissions' => []])));
check('AppConfig: Budget sieht payroll_fee_*', [1, 2, 3], ids(aclFilterAppConfigRows($cfgRows, ['id' => 5, 'permissions' => ['Budget' => true]])));
check('AppConfig: Admin sieht payroll_fee_*', [1, 2, 3], ids(aclFilterAppConfigRows($cfgRows, ['id' => 1, 'permissions' => ['Admin' => true]])));

// ── Summary ──
echo "\n$passed passed, $failures failed\n";
exit($failures > 0 ? 1 : 0);
