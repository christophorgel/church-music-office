<?php
/**
 * scripts/tests/test-table-acl-frontend.php
 * Every table the browser reads through api/db-proxy.php or api/preload.php has an explicit read
 * policy other than 'deny' in tableAclPolicies() (api/table-acl.php). Since 18.10.2026 a table
 * without a policy is not readable (aclDefaultPolicy), so a table a module starts to read without a
 * line in table-acl.php would come back empty for everyone. This test finds such a table before the
 * deploy does.
 *
 * Where the browser names its tables (scanned in src/, modules/, modale/, mobile/, wedding/,
 * practice/ and index.php):
 *   - `db-proxy.php?table=<Name>` in a URL
 *   - `dataService.load('<Name>')`, `.refresh('<Name>')`, `.loadMultiple([...])`
 *   - `cachedTable('<Name>')` (phone app) and `table('<Name>')` (Todo.js)
 *   - `const TABLE = '<Name>'` and the like (SettingsVerse, BudgetPlanning, Privat)
 *   - a list of names handed to a loader: `['A', 'B'].forEach(t => …)`, `.map(t => dataService.load(t…`,
 *     `const tables = ['A', …]`, `{ name: 'A', setter: … }` (Archive.js)
 *   - the tables preload.php is asked for at start-up: the rows of ShareLinks (database, not code);
 *     PRELOAD_TABLES mirrors them as seen on the live server on 2026-10-18. A migration that adds a
 *     ShareLinks row adds the name here too.
 * A name that is not a table of data/schema.sql is reported and otherwise ignored (an example in a
 * comment, a table that is gone).
 *
 * No database needed.
 *
 * Run: php scripts/tests/test-table-acl-frontend.php
 */

require_once __DIR__ . '/../../api/table-acl.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$root = realpath(__DIR__ . '/../..');

/** The tables of ShareLinks on the live server (2026-10-18): what the browser asks preload.php for. */
const PRELOAD_TABLES = [
    'Benutzer', 'Dienste', 'Absences', 'ServiceTypes', 'Works', 'Composer', 'Files', 'Tunes', 'LiturgicalCalendar',
    'Category', 'VorlageWorshipaid', 'ToDo', 'Verfuegbarkeiten', 'Hymnals', 'LiturgicalUse', 'Budget', 'BudgetItems',
    'BudgetSubCategory', 'Language', 'ExternalLinks', 'DocumentTypes', 'FileTypes', 'StandartSettings', 'AppConfig',
    'VoiceParts', 'Choirs', 'ChoirMembers', 'ServiceChoirs', 'ServiceTemplates', 'PrivatEinkommen', 'CheckPayees',
    'ReimbursementDrafts', 'ReimbursementDraftItems', 'ReimbursementReceipts', 'LiturgicalYear',
];
/** Preloaded tables no code reads any more: table-acl.php denies them on purpose, preload skips them quietly. */
const PRELOAD_UNREAD = ['Budget', 'BudgetSubCategory', 'Verfuegbarkeiten', 'VorlageWorshipaid', 'DocumentTypes'];

// ── Tables of the schema ──
$schema = (string)file_get_contents($root . '/data/schema.sql');
preg_match_all('/^CREATE TABLE `([A-Za-z_]+)`/m', $schema, $m);
$schemaTables = [];
foreach ($m[1] as $t) $schemaTables[strtolower($t)] = $t;
check('schema read', true, count($schemaTables) > 50);

// ── Scan the browser code ──
/** @return array<string, string[]> table => places */
function frontendTables(string $root): array {
    $found = [];
    $note = function (string $table, string $where) use (&$found) { $found[$table][] = $where; };
    $quoted = function (string $list): array {
        preg_match_all('/[\'"]([A-Za-z_]+)[\'"]/', $list, $q);
        return $q[1];
    };
    $files = [$root . '/index.php'];
    foreach (['src', 'modules', 'modale', 'mobile', 'wedding', 'practice'] as $dir) {
        if (!is_dir("$root/$dir")) continue;
        $it = new RecursiveIteratorIterator(new RecursiveCallbackFilterIterator(
            new RecursiveDirectoryIterator("$root/$dir", FilesystemIterator::SKIP_DOTS),
            fn($f) => !in_array($f->getFilename(), ['node_modules', 'vendor', '.git'], true)
        ));
        foreach ($it as $f) if (preg_match('/\.(js|mjs|php)$/', $f->getFilename())) $files[] = $f->getPathname();
    }
    foreach ($files as $path) {
        $src = (string)file_get_contents($path);
        $rel = substr($path, strlen($root) + 1);
        $line = fn(int $offset) => $rel . ':' . (substr_count(substr($src, 0, $offset), "\n") + 1);
        $all = function (string $re, callable $names) use ($src, $line, $note) {
            if (!preg_match_all($re, $src, $mm, PREG_OFFSET_CAPTURE | PREG_SET_ORDER)) return;
            foreach ($mm as $hit) foreach ($names($hit) as $t) $note($t, $line($hit[0][1]));
        };
        $one = fn(array $hit) => [$hit[1][0]];
        $list = fn(array $hit) => $quoted($hit[1][0]);
        $all('/db-proxy\.php\?table=([A-Za-z_]+)/', $one);
        $all('/dataService\.(?:load|refresh)\(\s*[\'"]([A-Za-z_]+)[\'"]/', $one);
        $all('/dataService\.loadMultiple\(\s*\[([^\]]*)\]/s', $list);
        $all('/\bcachedTable\(\s*[\'"]([A-Za-z_]+)[\'"]/', $one);
        $all('/(?<![.\w])table\(\s*[\'"]([A-Za-z_]+)[\'"]\s*\)/', $one);
        $all('/\bconst\s+[A-Z_]*TABLE[A-Z_]*\s*=\s*[\'"]([A-Za-z_]+)[\'"]/', $one);
        $all('/\[((?:\s*[\'"][A-Za-z_]+[\'"]\s*,?)+)\]\s*\.(?:forEach|map)\(\s*t\s*=>\s*(?:\{[^}]*?)?(?:dataService\.load\(t|shareLinks\[t\]|db-proxy\.php\?table=\$\{)/s', $list);
        $all('/\bconst\s+tables\s*=\s*\[([^\]]*)\]/s', $list);
        $all('/\{\s*name:\s*[\'"]([A-Za-z_]+)[\'"]\s*,\s*setter:/', $one);
    }
    ksort($found);
    return $found;
}

$found = frontendTables($root);
check('scan finds tables', true, count($found) >= 25);
// The scan must keep recognizing each way the code names a table (one witness per pattern).
foreach ([
    'Dienste' => 'db-proxy.php?table=',
    'Works' => 'dataService.load()',
    'Choirs' => 'loadMultiple([...]) (Choir.js)',
    'ServiceChoirs' => "cachedTable('…') (mobile)",
    'TodoLists' => "table('…') (Todo.js)",
    'BudgetLinePlan' => 'const PLAN_TABLE (BudgetPlanning.js)',
    'BudgetAccounts' => "['…'].forEach(t => …) (SettingsAccounts.js)",
    'ExternalLinks' => '{ name: …, setter } (Archive.js)',
] as $table => $how) {
    check("scan: $table found ($how)", true, isset($found[$table]));
}

$policies = tableAclPolicies();
echo "\nTables the browser reads\n";
$unknown = [];
foreach ($found as $table => $places) {
    $canon = $schemaTables[strtolower($table)] ?? null;
    if ($canon === null) { $unknown[$table] = $places; continue; }
    $rule = $policies[$canon]['read'] ?? '(none: default deny)';
    check(sprintf('%s is readable (%s) — %s', $canon, $rule, $places[0] . (count($places) > 1 ? ' +' . (count($places) - 1) : '')),
        true, isset($policies[$canon]['read']) && $policies[$canon]['read'] !== 'deny');
}
foreach ($unknown as $table => $places) echo "  note - $table is not a table of data/schema.sql (" . $places[0] . "), ignored\n";

echo "\nTables preload.php is asked for at start-up (ShareLinks)\n";
foreach (PRELOAD_TABLES as $table) {
    $canon = $schemaTables[strtolower($table)] ?? null;
    if ($canon === null) { echo "  note - $table is gone from the schema, preload skips it\n"; continue; }
    if (in_array($canon, PRELOAD_UNREAD, true)) {
        check("$canon: preloaded but unread, denied on purpose (no log line)", 'deny', $policies[$canon]['read'] ?? null);
        continue;
    }
    check("$canon is readable (" . ($policies[$canon]['read'] ?? 'none') . ')', true, isset($policies[$canon]['read']) && $policies[$canon]['read'] !== 'deny');
}
// A table in PRELOAD_UNREAD that some code reads again belongs back on the readable side
foreach (PRELOAD_UNREAD as $table) check("$table is read by no code", false, isset($found[$table]));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
