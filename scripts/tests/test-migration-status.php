<?php
/**
 * scripts/tests/test-migration-status.php
 * Unit tests for api/migration-status.php (pending migrations and the sign-in gate).
 * No database needed: the PDO part runs against in-memory SQLite.
 *
 * Run: php scripts/tests/test-migration-status.php
 */

require_once __DIR__ . '/../../api/migration-status.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── which files are pending ──
check('nothing applied: all pending', ['001-a', '002-b'], migrationsPendingFrom(['001-a', '002-b'], []));
check('all applied: none pending', [], migrationsPendingFrom(['001-a', '002-b'], ['002-b', '001-a']));
check('one new file', ['003-c'], migrationsPendingFrom(['001-a', '002-b', '003-c'], ['001-a', '002-b']));
check('same number, different name: only the unapplied one', ['110-b'], migrationsPendingFrom(['110-a', '110-b'], ['110-a']));
check('applied rows without a file are ignored', [], migrationsPendingFrom(['001-a'], ['001-a', '000-removed']));

// ── the statements of a migration file ──
check('statements end at ;', ['CREATE TABLE a (x INT)', 'ALTER TABLE a ADD y INT'], migrationSplitSql("CREATE TABLE a (x INT);\nALTER TABLE a ADD y INT;\n"));
check('a ; in a comment line ends nothing', ['ALTER TABLE a ADD y INT'],
    migrationSplitSql("-- set when it is sent; empty otherwise.\nALTER TABLE a ADD y INT;"));
check('nor one in a comment after code', ["CREATE TABLE a (\n    c ENUM('A','ALL') \n)"],
    migrationSplitSql("CREATE TABLE a (\n    c ENUM('A','ALL') -- year; ALL = every year\n);"));
check('nor one in a block comment', ['ALTER TABLE a   ADD y INT'], migrationSplitSql("ALTER TABLE a /* one; two */ ADD y INT;"));
check('nor one in a string, with quotes escaped either way', ["UPDATE a SET t = 'x; it''s \\' fine' WHERE k = \"y;\""],
    migrationSplitSql("UPDATE a SET t = 'x; it''s \\' fine' WHERE k = \"y;\";"));
check('a -- inside a string is no comment', ["UPDATE a SET t = '-- not a comment'"], migrationSplitSql("UPDATE a SET t = '-- not a comment';"));
check('--x is no comment either (MariaDB wants a space)', ['UPDATE a SET n = 1 --x'], migrationSplitSql('UPDATE a SET n = 1 --x;'));
check('the last statement needs no ;', ['DROP TABLE a'], migrationSplitSql("DROP TABLE a\n-- the end\n"));
check('only comments: nothing to run', [], migrationSplitSql("-- nothing here;\n-- at all\n"));

/* Every file in migrations/ splits into statements, each starting with an SQL command: a piece of
   a comment would not (123-reimbursement-recipient.sql once ran "leer, wenn kein …" as SQL). */
$odd = [];
foreach (migrationFileVersions() as $v) {
    foreach (migrationSplitSql((string)file_get_contents(__DIR__ . "/../../migrations/$v.sql")) as $stmt) {
        if (!preg_match('/^(ALTER|CREATE|INSERT|UPDATE|DELETE|DROP|RENAME|SET|REPLACE)\b/i', $stmt)) $odd[] = "$v: " . substr($stmt, 0, 40);
    }
}
check('every migration splits into SQL commands only', [], $odd);

// ── who gets in ──
check('nothing pending: admin', 'open', migrationGate([], true));
check('nothing pending: everyone', 'open', migrationGate([], false));
check('pending: admin gets the migration screen', 'admin', migrationGate(['003-c'], true));
check('pending: everyone else is turned away', 'blocked', migrationGate(['003-c'], false));

// ── files on disk ──
$dir = sys_get_temp_dir() . '/migration-status-test-' . bin2hex(random_bytes(4));
mkdir($dir);
foreach (['010-second.sql', '002-first.sql', 'README.md'] as $f) file_put_contents("$dir/$f", '-- test');
check('only .sql files, sorted, without the extension', ['002-first', '010-second'], migrationFileVersions($dir));
check('missing directory: no files', [], migrationFileVersions($dir . '/nope'));
foreach (['042-users.sql', '042-users-index.sql'] as $f) file_put_contents("$dir/$f", '-- test');
check('one name the start of another: the order migrate.php applies them in', ['002-first', '010-second', '042-users-index', '042-users'], migrationFileVersions($dir));
foreach (['042-users.sql', '042-users-index.sql'] as $f) unlink("$dir/$f");

// ── against a database ──
$status = fn(array $pending, bool $untracked) => ['pending' => $pending, 'untracked' => $untracked];
$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->exec('CREATE TABLE _schema_migrations (version TEXT PRIMARY KEY)');
check('tracking table empty: all pending, untracked', $status(['002-first', '010-second'], true), migrationStatus($pdo, $dir));
$pdo->exec("INSERT INTO _schema_migrations (version) VALUES ('000-removed')");
check('only rows without a file: all pending, but tracked', $status(['002-first', '010-second'], false), migrationStatus($pdo, $dir));
$pdo->exec("INSERT INTO _schema_migrations (version) VALUES ('002-first')");
check('one applied', $status(['010-second'], false), migrationStatus($pdo, $dir));
$pdo->exec("INSERT INTO _schema_migrations (version) VALUES ('010-second')");
check('all applied', $status([], false), migrationStatus($pdo, $dir));
check('no migration files: nothing pending', $status([], false), migrationStatus($pdo, $dir . '/nope'));

/*
 * ── when the tracking table can't be read ──
 * SQLite reports a missing table as HY000, so MariaDB's SQLSTATE is thrown by hand here.
 */
class QueryFailsPdo extends PDO {
    public function __construct(private Throwable $error) {}
    public function query(string $query, ?int $fetchMode = null, mixed ...$fetchModeArgs): PDOStatement|false {
        throw $this->error;
    }
}
class SqlStateException extends PDOException {
    public function __construct(string $message, string $sqlState) {
        parent::__construct($message);
        $this->code = $sqlState;
    }
}

$log = tempnam(sys_get_temp_dir(), 'migration-status-log-');
$previousLog = ini_set('error_log', $log);

$missingTable = new QueryFailsPdo(new SqlStateException("Table 'church._schema_migrations' doesn't exist", '42S02'));
check('tracking table missing: all pending, untracked', $status(['002-first', '010-second'], true), migrationStatus($missingTable, $dir));
check('tracking table missing: not logged', '', file_get_contents($log));

$denied = new QueryFailsPdo(new SqlStateException('SELECT command denied', '42000'));
check('other database error: nobody is locked out', $status([], false), migrationStatus($denied, $dir));
check('other database error: logged', true, str_contains(file_get_contents($log), '[migration-status] SELECT command denied'));

ini_set('error_log', (string) $previousLog);
unlink($log);

foreach (glob("$dir/*") as $f) unlink($f);
rmdir($dir);

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
