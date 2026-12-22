<?php
/**
 * scripts/tests/test-table-revisions.php
 * Tests for api/table-revisions.php against a real database: which statements raise a table's
 * counter, that it is raised only after the rows are committed, and that the connection the app
 * works on is left alone (lastInsertId). Needs a database (see run-all.mjs).
 *
 * The rows are written with real commits, on purpose: a counter that moved before its rows were
 * committed is the mistake these tests are here to catch, and a rolled-back transaction around
 * the test would hide it. Everything the test adds is removed at the end.
 *
 * Run: php scripts/tests/test-table-revisions.php
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../../api/db.php';

$failures = 0;
$passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── Which statements count (no database needed) ──
$t = fn(string $sql) => RevisionPDO::writtenTable($sql);
check('INSERT INTO', 'Works', $t('INSERT INTO Works (Title) VALUES (?)'));
check('INSERT IGNORE INTO with backticks', 'Files', $t("INSERT IGNORE INTO `Files` (a) VALUES (1)"));
check('REPLACE INTO', 'AppConfig', $t('REPLACE INTO AppConfig (k, v) VALUES (?, ?)'));
check('UPDATE', 'Dienste', $t("  UPDATE `Dienste` SET Status = ? WHERE id = ?"));
check('UPDATE over several lines', 'Benutzer', $t("\n   UPDATE Benutzer\n   SET Aktiv = 0\n   WHERE id = ?"));
check('UPDATE with a join counts the first table', 'Files', $t('UPDATE Files x JOIN drive_map m ON x.a = m.b SET x.a = m.c'));
check('DELETE FROM', 'Works', $t('DELETE FROM `Works` WHERE id IN (?,?)'));
check('INSERT … SELECT counts the target', 'Works', $t('INSERT INTO Works (Title) SELECT Title FROM Tunes'));
check('table name with an umlaut', 'Verfügbarkeiten', $t('UPDATE `Verfügbarkeiten` SET a = 1'));
check('SELECT does not count', null, $t('SELECT * FROM Works WHERE id = ?'));
check('SELECT … FOR UPDATE does not count', null, $t('SELECT id FROM Works WHERE id = ? FOR UPDATE'));
check('DDL does not count', null, $t('ALTER TABLE Works ADD COLUMN x INT'));
check('bookkeeping tables do not count', null, $t('INSERT INTO _activity_log (a) VALUES (1)'));
check('the counters themselves do not count', null, $t('INSERT INTO _table_revisions (table_name) VALUES (?)'));
check('NO_BUMP switches a statement off', null, $t('UPDATE ' . RevisionPDO::NO_BUMP . ' Benutzer SET LastSeen = NOW() WHERE id = ?'));

// ── Against the database ──
$pdo = getDB();
check('getDB() hands out a RevisionPDO', true, $pdo instanceof RevisionPDO);

// A second, plain connection plays "another browser asking": it only sees what is committed.
$other = new PDO(
    'mysql:host=' . ($_ENV['DB_HOST'] ?? 'localhost') . ';dbname=' . $_ENV['DB_NAME'] . ';charset=utf8mb4',
    $_ENV['DB_USER'], $_ENV['DB_PASS'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
);
$rev = fn(string $table): int => tableRevision($other, $table);
$marker = 'revtest-' . bin2hex(random_bytes(4));
$count = fn(): int => (int)$other->query("SELECT COUNT(*) FROM Tunes WHERE Tune = " . $other->quote($marker))->fetchColumn();

try {
    // Autocommit write: counted right away
    $r0 = $rev('Tunes');
    $ins = $pdo->prepare('INSERT INTO Tunes (Tune) VALUES (?)');
    $ins->execute([$marker]);
    $id1 = (int)$pdo->lastInsertId();
    check('lastInsertId() still is the id of the inserted row', true, $id1 > 0
        && (int)$other->query("SELECT id FROM Tunes WHERE Tune = " . $other->quote($marker))->fetchColumn() === $id1);
    $pdo->flushRevisions();
    check('lastInsertId() is unchanged after the counter was raised', $id1, (int)$pdo->lastInsertId());
    check('an INSERT raises the counter by one', $r0 + 1, $rev('Tunes'));
    check('…and this request knows the value stands for its one row', $r0 + 1, $pdo->ownRevision('Tunes', 1));
    check('…but not for a different number of rows', null, $pdo->ownRevision('Tunes', 2));
    check('table names compare without case', $r0 + 1, tableRevisions($other)['tunes'] ?? null);

    // A statement that changes nothing is not a write
    $r1 = $rev('Tunes');
    $pdo->prepare('UPDATE Tunes SET Tune = ? WHERE id = ?')->execute([$marker, $id1]);
    $pdo->prepare('DELETE FROM Tunes WHERE id = ?')->execute([-1]);
    $pdo->flushRevisions();
    check('statements that change no row leave the counter alone', $r1, $rev('Tunes'));

    // Several writes in quick succession: one step, never less than needed
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE id = ?')->execute(['a', $id1]);
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE id = ?')->execute(['b', $id1]);
    $pdo->flushRevisions();
    check('two writes within a second are counted together', $r1 + 1, $rev('Tunes'));
    check('…and then stand for more than one changed row', null, $pdo->ownRevision('Tunes', 1));

    // Transaction: nothing moves before commit
    $r2 = $rev('Tunes');
    $pdo->beginTransaction();
    $ins->execute([$marker]);
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE Tune = ?')->execute(['tx', $marker]);
    $pdo->flushRevisions();
    check('inside a transaction: rows not visible to others yet', 1, $count());
    check('inside a transaction: counter not raised yet', $r2, $rev('Tunes'));
    $pdo->commit();
    check('after commit: rows visible', 2, $count());
    check('after commit: counter raised once', $r2 + 1, $rev('Tunes'));

    // Rolled-back transaction: the rows are gone; a later flush may count once too often, never too little
    $r3 = $rev('Tunes');
    $pdo->beginTransaction();
    $ins->execute([$marker]);
    $pdo->rollBack();
    check('rollback: no row', 2, $count());
    check('rollback: counter not raised while nothing was committed', $r3, $rev('Tunes'));

    // exec() and query() are seen as well
    $r4 = $rev('Tunes');
    $pdo->exec("UPDATE Tunes SET modified_by = 'exec' WHERE Tune = " . $pdo->quote($marker));
    $pdo->flushRevisions();
    $r5 = $rev('Tunes');
    check('exec() counts', true, $r5 > $r4);
    $pdo->query("UPDATE Tunes SET modified_by = 'query' WHERE Tune = " . $pdo->quote($marker));
    $pdo->flushRevisions();
    check('query() counts', true, $rev('Tunes') > $r5);

    // NO_BUMP
    $r6 = $rev('Tunes');
    $pdo->prepare('UPDATE ' . RevisionPDO::NO_BUMP . ' Tunes SET modified_by = ? WHERE Tune = ?')->execute(['quiet', $marker]);
    $pdo->flushRevisions();
    check('a NO_BUMP statement changes rows without raising the counter', $r6, $rev('Tunes'));
    check('…and did change them', 2, (int)$other->query("SELECT COUNT(*) FROM Tunes WHERE modified_by = 'quiet' AND Tune = " . $other->quote($marker))->fetchColumn());

    // The counter connection is not to be had for a moment: the write is counted by the next flush
    $r7 = $rev('Tunes');
    $prop = fn(string $name) => new ReflectionProperty(RevisionPDO::class, $name);
    $connect = $prop('connect')->getValue($pdo);
    $prop('counterDb')->setValue($pdo, null);
    $prop('connect')->setValue($pdo, function () { throw new PDOException('Too many connections'); });
    $quiet = ini_set('error_log', '/dev/null');
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE Tune = ?')->execute(['late', $marker]);
    $pdo->flushRevisions();
    ini_set('error_log', (string)$quiet);
    check('no counter connection: the rows are written', 2, (int)$other->query("SELECT COUNT(*) FROM Tunes WHERE modified_by = 'late' AND Tune = " . $other->quote($marker))->fetchColumn());
    check('…the counter has not moved yet', $r7, $rev('Tunes'));
    $prop('connect')->setValue($pdo, $connect);
    $pdo->flushRevisions();
    check('…and is raised by the next flush', $r7 + 1, $rev('Tunes'));
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE Tune = ?')->execute(['after', $marker]);
    $pdo->flushRevisions();
    check('later writes of the request are counted again', $r7 + 2, $rev('Tunes'));

    // Before a notice goes out, everything written so far is counted
    $r8 = $rev('Tunes');
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE Tune = ?')->execute(['n1', $marker]);
    $pdo->prepare('UPDATE Tunes SET modified_by = ? WHERE Tune = ?')->execute(['n2', $marker]);
    RevisionPDO::flushAll();
    check('flushAll() counts what is still waiting', true, $rev('Tunes') > $r8);

    // Reads are still plain PDO statements
    $rows = $pdo->query("SELECT id FROM Tunes WHERE Tune = " . $pdo->quote($marker), PDO::FETCH_COLUMN, 0)->fetchAll();
    check('query() with a fetch mode still works', 2, count($rows));
} finally {
    if ($pdo->inTransaction()) $pdo->rollBack();
    $other->prepare('DELETE FROM Tunes WHERE Tune = ?')->execute([$marker]);
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
