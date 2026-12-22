<?php
/**
 * scripts/tests/test-app-session.php
 * Sessions gelten nur in der App-Instanz, in der sie entstanden sind (api/app-session.php).
 *
 *   1. appSessionBind() — reine Logik.
 *   2. Repo-Scan: kein session_start() ausser in api/app-session.php, und jede Datei mit
 *      appSessionStart() bindet app-session.php selbst ein.
 *   3. Echte PHP-Sessions (files-Handler, EIN gemeinsamer save_path) in zwei nachgebauten
 *      Instanz-Ordnern: dieselbe Session-ID in Instanz B ist dort nicht eingeloggt, und die
 *      Daten in Instanz A bleiben unberuehrt. Jeder Schritt in einem eigenen PHP-Kindprozess.
 *
 * Keine DB noetig.
 *
 * Run: php scripts/tests/test-app-session.php
 */

require_once __DIR__ . '/../../api/app-session.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$K = APP_SESSION_INSTANCE_KEY;

// ── 1. appSessionBind ──
echo "appSessionBind\n";
$s = [];
check('neue Session: ok', true, appSessionBind($s, 'A'));
check('neue Session: gestempelt', [$K => 'A'], $s);

$s = [$K => 'A', 'user' => ['id' => 7]];
check('eigene Session: ok', true, appSessionBind($s, 'A'));
check('eigene Session: unveraendert', [$K => 'A', 'user' => ['id' => 7]], $s);

$s = [$K => 'B', 'user' => ['id' => 7]];
check('fremde Kennung: abgelehnt', false, appSessionBind($s, 'A'));
check('fremde Kennung: geleert', [$K => 'A'], $s);

$s = ['user' => ['id' => 7]];
check('ohne Kennung mit User: abgelehnt', false, appSessionBind($s, 'A'));
check('ohne Kennung mit User: geleert', [$K => 'A'], $s);

$s = ['csrf_token' => 'x'];
check('ohne Kennung mit Inhalt: abgelehnt', false, appSessionBind($s, 'A'));
check('ohne Kennung mit Inhalt: geleert', [$K => 'A'], $s);

check('Session-Name nur Buchstaben/Ziffern', 1, preg_match('/^[A-Za-z][A-Za-z0-9]+$/', appSessionName()));

// ── 2. Repo-Scan ──
echo "\nRepo-Scan\n";
$root = realpath(__DIR__ . '/../..');
$it = new RecursiveIteratorIterator(new RecursiveCallbackFilterIterator(
    new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
    fn($f) => !in_array($f->getFilename(), ['.git', '.context', '.claude', 'node_modules', 'vendor'], true)
));
$rawStarts = [];
$missingRequire = [];
$callers = 0;
foreach ($it as $file) {
    if ($file->getExtension() !== 'php') continue;
    $path = $file->getPathname();
    $rel = substr($path, strlen($root) + 1);
    if (str_starts_with($rel, 'scripts/tests/')) continue;
    $src = (string)file_get_contents($path);
    $tokens = token_get_all($src);
    $calls = [];
    foreach ($tokens as $i => $t) {
        if (!is_array($t) || $t[0] !== T_STRING) continue;
        $prev = $tokens[$i - 1] ?? null;
        if (is_array($prev) && in_array($prev[0], [T_FUNCTION, T_OBJECT_OPERATOR, T_DOUBLE_COLON], true)) continue;
        for ($j = $i + 1; isset($tokens[$j]) && is_array($tokens[$j]) && $tokens[$j][0] === T_WHITESPACE; $j++);
        if (($tokens[$j] ?? null) === '(') $calls[strtolower($t[1])] = true;
    }
    if (isset($calls['session_start']) && $rel !== 'api/app-session.php') $rawStarts[] = $rel;
    if (isset($calls['appsessionstart']) && $rel !== 'api/app-session.php') {
        $callers++;
        if (strpos($src, "app-session.php'") === false) $missingRequire[] = $rel;
    }
}
check('kein session_start() ausserhalb app-session.php', [], $rawStarts);
check('jeder Aufrufer bindet app-session.php ein', [], $missingRequire);
check('Aufrufer gefunden', true, $callers >= 50);

// ── 3. Echte Sessions, zwei Instanzen, gemeinsamer save_path ──
echo "\nZwei Instanzen\n";
$tmp = sys_get_temp_dir() . '/app-session-test-' . bin2hex(random_bytes(4));
$home = $tmp . '/home';
$sessDir = $tmp . '/sessions';
mkdir($sessDir, 0700, true);
foreach (['a.example.com' => 'db_a', 'b.example.com' => 'db_b'] as $dir => $db) {
    mkdir("$home/$dir/api", 0700, true);
    copy(__DIR__ . '/../../api/app-session.php', "$home/$dir/api/app-session.php");
    copy(__DIR__ . '/../../api/env-loader.php', "$home/$dir/api/env-loader.php");
    mkdir("$home/.secrets-$dir", 0700, true);
    file_put_contents("$home/.secrets-$dir/.env", "DB_NAME=$db\n");
}
register_shutdown_function(function () use ($tmp) {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($tmp, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $f) $f->isDir() ? @rmdir($f->getPathname()) : @unlink($f->getPathname());
    @rmdir($tmp);
});

/**
 * Ein Request in Instanz $dir mit Session-ID $sid.
 * APP_SECRETS_PATH wird im Kindprozess geleert: der Aufrufer (lokal) zeigt damit auf eine andere .env, der Test
 * braucht aber die .env des nachgebauten Instanz-Ordners.
 * $prologue laeuft vor appSessionStart(), $body danach.
 */
function inInstance(string $home, string $sessDir, string $dir, string $sid, string $body, string $prologue = ''): array {
    $code = sprintf(
        'putenv("APP_SECRETS_PATH="); require %s; session_id(%s); %s appSessionStart(); %s; echo json_encode(["name" => session_name(), "id" => session_id(), "session" => $_SESSION]);',
        var_export("$home/$dir/api/app-session.php", true),
        var_export($sid, true),
        $prologue,
        $body
    );
    $cmd = escapeshellarg(PHP_BINARY) . ' -d session.save_path=' . escapeshellarg($sessDir)
         . ' -d session.use_strict_mode=0 -r ' . escapeshellarg($code) . ' 2>&1';
    $out = (string)shell_exec($cmd);
    return json_decode($out, true) ?? ['error' => $out];
}

$sid = 'testsid' . bin2hex(random_bytes(8));
$a1 = inInstance($home, $sessDir, 'a.example.com', $sid, '$_SESSION["user"] = ["id" => 7, "permissions" => ["Admin" => 1]]');
check('A: Login in A gespeichert', 7, $a1['session']['user']['id'] ?? null);
check('A: Session-ID wie vorgegeben', $sid, $a1['id'] ?? null);

$b = inInstance($home, $sessDir, 'b.example.com', $sid, '');
check('B: andere Cookie-Namen je Instanz', true, isset($a1['name'], $b['name']) && $a1['name'] !== $b['name']);
check('B: gleiche ID ist in B nicht eingeloggt', false, isset($b['session']['user']));
check('B: B vergibt eine neue ID', true, isset($b['id']) && $b['id'] !== $sid);

$a2 = inInstance($home, $sessDir, 'a.example.com', $sid, '');
check('A: danach in A weiter eingeloggt', 7, $a2['session']['user']['id'] ?? null);

/*
 * Laeuft die Ausgabe schon, kann appSessionStart() keine neue ID mehr vergeben. Die fremde
 * Session darf dann trotzdem nicht ueberschrieben werden: session_abort() schliesst sie,
 * ohne zu schreiben.
 */
$bSent = inInstance($home, $sessDir, 'b.example.com', $sid, '', 'session_start(); echo " ";');
check('B mit laufender Ausgabe: nicht eingeloggt', false, isset($bSent['session']['user']));

$a3 = inInstance($home, $sessDir, 'a.example.com', $sid, '');
check('A: nach B mit laufender Ausgabe unveraendert', 7, $a3['session']['user']['id'] ?? null);

// Gleicher Ordner, andere Datenbank in der .env → alte Sessions gelten nicht mehr
file_put_contents("$home/.secrets-a.example.com/.env", "DB_NAME=db_other\n");
$a4 = inInstance($home, $sessDir, 'a.example.com', $sid, '');
check('A mit anderer DB: nicht eingeloggt', false, isset($a4['session']['user']));

echo "\n$passed passed, $failures failed\n";
exit($failures > 0 ? 1 : 0);
