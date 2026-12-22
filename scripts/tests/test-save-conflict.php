<?php
/**
 * scripts/tests/test-save-conflict.php
 * Tests for SqlClient::lockAndCompare against a real database: when a save that names the values
 * it started from is in conflict with what is stored, and that two saves of the same field
 * cannot both get through. Needs a database (see run-all.mjs).
 *
 * The race runs on two real connections in two processes, with real commits: the second save
 * has to wait at the row lock of the first and then see what the first one stored. Inside one
 * rolled-back transaction that could not be shown. The test rows are removed at the end.
 *
 * Run: php scripts/tests/test-save-conflict.php
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/sql-client.php';

/* Child process of the race below: saves Notes = $argv[3] on work $argv[2], starting from
   $argv[4], and prints what happened. */
if (($argv[1] ?? '') === '--second-save') {
    $pdo = getDB();
    $client = new SqlClient($pdo);
    $pdo->beginTransaction();
    $state = $client->lockAndCompare('Works', (int)$argv[2], ['Notes' => $argv[3]], ['Notes' => $argv[4]]);
    if ($state === null) { $pdo->rollBack(); echo "MISSING\n"; exit; }
    if ($state['conflicts']) { $pdo->rollBack(); echo 'CONFLICT ' . json_encode($state['conflicts']) . "\n"; exit; }
    $client->updateRecord('Works', (int)$argv[2], ['Notes' => $argv[3]], 'second@example.test');
    $pdo->commit();
    echo "SAVED\n";
    exit;
}

$failures = 0;
$passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$pdo = getDB();
$client = new SqlClient($pdo);
$marker = 'conflict-test-' . bin2hex(random_bytes(4));
$id = $client->createRecord('Works', [
    'Title' => $marker, 'Notes' => 'first', 'CategoryID' => 4, 'Preferred' => false, 'Duration' => 180, 'PageStart' => null,
], 'test@example.test');
$notes = fn() => $pdo->query("SELECT Notes FROM Works WHERE id = $id")->fetchColumn();

/* lockAndCompare inside its own transaction, rolled back: only the answer is of interest. */
$conflictsOf = function (array $fields, array $base, ?int $recordId = null) use ($pdo, $client, $id) {
    $pdo->beginTransaction();
    try {
        $state = $client->lockAndCompare('Works', $recordId ?? $id, $fields, $base);
    } finally {
        $pdo->rollBack();
    }
    return $state === null ? null : array_keys($state['conflicts']);
};

try {
    // ── What counts as a conflict ──
    check('nobody touched the field: no conflict', [], $conflictsOf(['Notes' => 'mine'], ['Notes' => 'first']));
    check('someone else changed it: conflict', ['Notes'], $conflictsOf(['Notes' => 'mine'], ['Notes' => 'older']));
    check('…unless they stored what I want to store', [], $conflictsOf(['Notes' => 'first'], ['Notes' => 'older']));
    check('only fields with a base are checked', [], $conflictsOf(['Notes' => 'mine'], []));
    check('a base for a field that is not written is ignored', [], $conflictsOf(['Title' => $marker], ['Notes' => 'older']));
    check('fields are judged one by one', ['Notes'],
        $conflictsOf(['Title' => 'new title', 'Notes' => 'mine'], ['Title' => $marker, 'Notes' => 'older']));
    check('a field that is no column is not checked', [], $conflictsOf(['NoSuchColumn' => 1], ['NoSuchColumn' => 2]));
    check('a record that is gone', null, $conflictsOf(['Notes' => 'mine'], ['Notes' => 'first'], 999999999));

    // ── The same value in different spellings is no conflict ──
    check('number as text', [], $conflictsOf(['Duration' => 200], ['Duration' => '180']));
    check('checkbox: false, 0 and "0"', [], $conflictsOf(['Preferred' => true], ['Preferred' => 0]));
    check('checkbox: stored false, base "false"', [], $conflictsOf(['Preferred' => 1], ['Preferred' => 'false']));
    check('empty string and NULL (text)', [], $conflictsOf(['Opus' => 'Op. 1'], ['Opus' => '']));
    check('empty string and NULL (number)', [], $conflictsOf(['PageStart' => 3], ['PageStart' => '']));
    check('a different number is a conflict', ['Duration'], $conflictsOf(['Duration' => 200], ['Duration' => 150]));
    check('a set checkbox against a base of false is a conflict', ['Preferred'],
        (function () use ($pdo, $id, $conflictsOf) {
            $pdo->exec("UPDATE Works SET Preferred = 1 WHERE id = $id");
            $r = $conflictsOf(['Preferred' => false, 'Disliked' => true], ['Preferred' => false]);
            $pdo->exec("UPDATE Works SET Preferred = 0 WHERE id = $id");
            return $r;
        })());

    // ── The stored value comes back for the dialog ──
    $pdo->beginTransaction();
    $state = $client->lockAndCompare('Works', $id, ['Notes' => 'mine'], ['Notes' => 'older']);
    $pdo->rollBack();
    check('the conflict carries the stored value', ['Notes' => 'first'], $state['conflicts']);
    check('…and the record says who saved last', 'test@example.test', $state['record']['modifiedBy']);

    // ── Two saves of the same field at the same time ──
    $pdo->beginTransaction();
    $state = $client->lockAndCompare('Works', $id, ['Notes' => 'from the first'], ['Notes' => 'first']);
    check('first save: no conflict, row locked', [], array_keys($state['conflicts']));

    $child = proc_open(
        [PHP_BINARY, __FILE__, '--second-save', (string)$id, 'from the second', 'first'],
        [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes
    );
    stream_set_blocking($pipes[1], false);
    usleep(700000);
    check('second save waits while the first holds the row', '', (string)stream_get_contents($pipes[1]));
    check('…and nothing is stored yet', 'first', $notes());   // own transaction sees its own state: unchanged so far

    $client->updateRecord('Works', $id, ['Notes' => 'from the first'], 'first@example.test');
    $pdo->commit();

    stream_set_blocking($pipes[1], true);
    $answer = trim((string)stream_get_contents($pipes[1]));
    $errors = trim((string)stream_get_contents($pipes[2]));
    proc_close($child);
    check('second save runs into the conflict once the first has committed', 'CONFLICT {"Notes":"from the first"}', $answer . $errors);
    check('exactly one of the two is stored', 'from the first', $notes());

    // The second user decides to overwrite: base is now what they were shown
    $out = shell_exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__FILE__) . ' --second-save ' . $id . ' ' . escapeshellarg('from the second') . ' ' . escapeshellarg('from the first'));
    check('saving again from the value they were shown goes through', 'SAVED', trim((string)$out));
    check('…and is stored', 'from the second', $notes());
} finally {
    if ($pdo->inTransaction()) $pdo->rollBack();
    $pdo->prepare('DELETE FROM Works WHERE id = ?')->execute([$id]);
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
