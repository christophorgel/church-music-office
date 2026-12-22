<?php
/**
 * scripts/tests/test-presence.php — online list and "last seen" (api/presence.php).
 *
 * Runs against the real DB inside a transaction that is rolled back. Checks that leaving
 * takes a user off the online list without losing LastSeen, and that no endpoint clears
 * LastSeen on its own.
 *
 * Run: php scripts/tests/test-presence.php
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/presence.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$pdo = getDB();
$pdo->beginTransaction();

function addUser(PDO $pdo, string $first): int {
    $pdo->prepare("INSERT INTO Benutzer (Vorname, Nachname, Email) VALUES (?, 'Presence', ?)")
        ->execute([$first, strtolower($first) . '@presence.test']);
    return (int)$pdo->lastInsertId();
}
function userRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT LastSeen, IsOffline FROM Benutzer WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC);
}
function onlineIds(PDO $pdo, int $seconds, bool $withEmail = false): array {
    return array_map('intval', array_column(presenceOnlineUsers($pdo, $seconds, $withEmail), 'id'));
}

try {
    $anna = addUser($pdo, 'Anna');
    $ben  = addUser($pdo, 'Ben');

    check('new user: never seen', null, userRow($pdo, $anna)['LastSeen']);
    check('new user: not online', false, in_array($anna, onlineIds($pdo, 90), true));

    presenceTouch($pdo, $anna);
    presenceTouch($pdo, $ben);
    check('heartbeat: seen', true, userRow($pdo, $anna)['LastSeen'] !== null);
    check('heartbeat: online', true, in_array($anna, onlineIds($pdo, 90), true));

    $seen = userRow($pdo, $anna)['LastSeen'];
    presenceMarkOffline($pdo, $anna);
    check('left: off the online list', false, in_array($anna, onlineIds($pdo, 90), true));
    check('left: off the 5 minute list too', false, in_array($anna, onlineIds($pdo, 300, true), true));
    check('left: LastSeen stays', $seen, userRow($pdo, $anna)['LastSeen']);
    check('left: the other user stays online', true, in_array($ben, onlineIds($pdo, 90), true));

    presenceTouch($pdo, $anna);
    check('back: online again', true, in_array($anna, onlineIds($pdo, 90), true));
    check('back: flag cleared', 0, (int)userRow($pdo, $anna)['IsOffline']);

    $cara = addUser($pdo, 'Cara');
    presenceSeen($pdo, $cara);
    check('app start: seen', true, userRow($pdo, $cara)['LastSeen'] !== null);
    presenceMarkOffline($pdo, $anna);
    presenceSeen($pdo, $anna);
    check('app start: does not undo having left', 1, (int)userRow($pdo, $anna)['IsOffline']);
    presenceTouch($pdo, $anna);

    $pdo->prepare("UPDATE Benutzer SET LastSeen = NOW() - INTERVAL 2 MINUTE WHERE id = ?")->execute([$ben]);
    check('stale heartbeat: not in the 90 second list', false, in_array($ben, onlineIds($pdo, 90), true));
    check('stale heartbeat: in the 5 minute list', true, in_array($ben, onlineIds($pdo, 300), true));

    $rows = presenceOnlineUsers($pdo, 300);
    check('without email by default', false, array_key_exists('Email', $rows[0] ?? ['Email' => 1]));
    $rows = presenceOnlineUsers($pdo, 300, true);
    check('with email on request', true, array_key_exists('Email', $rows[0] ?? []));
} finally {
    $pdo->rollBack();
}

/* Nothing but the heartbeat may write LastSeen. Clearing it again would bring back "Never"
   for everybody who signed out. The scan only sees literal SQL, not a write through db-proxy. */
const LASTSEEN_WRITE = '/\bSET\b[^;]*?\bLastSeen`?\s*=/is';
foreach ([
    'UPDATE Benutzer SET LastSeen = NULL WHERE id = ?',
    'UPDATE Benutzer SET `LastSeen` = NOW() WHERE id = ?',
    "UPDATE Benutzer SET ResetToken = '', LastSeen = NULL WHERE id = ?",
    "UPDATE Benutzer\n   SET IsOffline = 1,\n       b.LastSeen=NULL",
] as $i => $sql) {
    check('scan finds LastSeen write ' . ($i + 1), 1, preg_match(LASTSEEN_WRITE, $sql));
}
check('scan ignores a read', 0, preg_match(LASTSEEN_WRITE, 'SELECT id FROM Benutzer WHERE LastSeen >= NOW() - INTERVAL 90 SECOND'));
check('scan ignores IsOffline alone', 0, preg_match(LASTSEEN_WRITE, 'UPDATE Benutzer SET IsOffline = 1 WHERE id = ?'));

$writers = [];
$root = dirname(__DIR__, 2);
$skip = ['/scripts/tests/', '/vendor/', '/node_modules/', '/.git/', '/.context/'];
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS));
foreach ($it as $file) {
    $path = $file->getPathname();
    if ($file->getExtension() !== 'php') continue;
    foreach ($skip as $part) { if (strpos($path, $part) !== false) continue 2; }
    if (preg_match(LASTSEEN_WRITE, file_get_contents($path))) $writers[] = substr($path, strlen($root) + 1);
}
sort($writers);
check('only api/presence.php writes LastSeen', ['api/presence.php'], $writers);

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
