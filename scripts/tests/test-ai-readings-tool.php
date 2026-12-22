<?php
/**
 * scripts/tests/test-ai-readings-tool.php
 * The assistant's update_service_readings tool (api/ai-tools.php) against the database: the
 * readings and the Gospel verse of one service, and what happens to the AI overview that was
 * written for the old readings. list_services shows what a service has.
 *
 * Everything runs in a transaction that is rolled back. The overview is written by the real code
 * (readings-overview-lib.php) with a stand-in for the AI service (AiTools::$claudeFactory), so no
 * AI call is made.
 *
 * Run: php scripts/tests/test-ai-readings-tool.php
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../../api/ai-tools.php';
require_once __DIR__ . '/../../api/claude-service.php';

/** Answers like the AI service would, without a key, a network or its log table. */
class StandInClaude extends ClaudeService {
    public array $asked = [];
    public ?string $answer = 'New overview';
    public function __construct() {}
    public function ask(string $question, array $opts = []): string {
        $this->asked[] = $question;
        if ($this->answer === null) throw new Exception('AI not available');
        return $this->answer;
    }
}

$failures = 0;
$passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$admin = ['id' => null, 'email' => 'test@example.org', 'permissions' => ['Admin' => true]];
$row = function (int $id) use ($pdo): array {
    $st = $pdo->prepare("SELECT `Lesung 1`, Psalm, `Lesung 2`, Evangelium, `Gospel Verse`, ReadingsSummary FROM Dienste WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC);
};

$pdo->beginTransaction();
try {
    $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, `Lesung 1`, Psalm, `Lesung 2`, Evangelium, ReadingsSummary)
                   VALUES ('2031-10-19', '10:00', 'Is 45:1, 4-6', 'Ps 96:1, 3', '1 Thes 1:1-5b', 'Mt 22:15-21', 'Old overview')")->execute();
    $id = (int)$pdo->lastInsertId();

    $claude = new StandInClaude();
    AiTools::$claudeFactory = fn() => $claude;

    // ── A reading changes: the overview is written again ──
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel' => 'Mt 22:15-17'], $admin);
    check('short form of the Gospel: ok', true, $r['ok'] ?? null);
    check('the Gospel is stored', 'Mt 22:15-17', $row($id)['Evangelium']);
    check('the other readings stay', 'Is 45:1, 4-6', $row($id)['Lesung 1']);
    check('the AI was asked once', 1, count($claude->asked));
    check('for the readings the service has now', [true, true], [
        str_contains($claude->asked[0] ?? '', 'Gospel: Mt 22:15-17'), str_contains($claude->asked[0] ?? '', 'First Reading: Is 45:1, 4-6'),
    ]);
    check('the result says so', 'rewritten', $r['overview'] ?? null);
    check('the new overview is stored', 'New overview', $row($id)['ReadingsSummary']);
    $st = $pdo->prepare("SELECT COUNT(*) FROM _activity_log WHERE table_name = 'Dienste' AND record_id = ?");
    $st->execute([$id]);
    check('the change is in the activity log', 1, (int)$st->fetchColumn());

    // ── The same reading again: nothing to do for the overview ──
    $claude->asked = [];
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel' => ' Mt 22:15-17 '], $admin);
    check('same Gospel again: the AI is not asked', [], $claude->asked);
    check('no overview in the result', false, array_key_exists('overview', $r));
    check('the overview is still there', 'New overview', $row($id)['ReadingsSummary']);

    // ── The overview cannot be written: the old one is removed ──
    $claude->answer = null;
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'first_reading' => 'Sir 51:1-8', 'second_reading' => ''], $admin);
    check('reading changed, AI not available: result says removed', 'removed', $r['overview'] ?? null);
    check('the old overview is gone', null, $row($id)['ReadingsSummary']);
    check('second reading cleared', '', $row($id)['Lesung 2']);

    // ── Late in the request the AI is not asked anymore ──
    $claude->answer = 'Late overview';
    $claude->asked = [];
    $requestStart = $_SERVER['REQUEST_TIME_FLOAT'];
    $_SERVER['REQUEST_TIME_FLOAT'] = microtime(true) - AiTools::OVERVIEW_DEADLINE_SECONDS - 1;
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'first_reading' => 'Sir 51:1-12'], $admin);
    $_SERVER['REQUEST_TIME_FLOAT'] = $requestStart;
    check('after the deadline: reading stored, AI not asked, overview removed',
        ['Sir 51:1-12', [], 'removed', null],
        [$row($id)['Lesung 1'], $claude->asked, $r['overview'] ?? null, $row($id)['ReadingsSummary']]);

    // ── A service without a Gospel gets an overview too ──
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'first_reading' => 'Sir 51:1-8', 'gospel' => ''], $admin);
    check('no Gospel, other readings: overview written', ['rewritten', 'Late overview'], [$r['overview'] ?? null, $row($id)['ReadingsSummary']]);
    AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel' => 'Mt 22:15-17'], $admin);

    // ── The library says what it stored, per service (the service dialog shows it from there) ──
    require_once __DIR__ . '/../../api/readings-overview-lib.php';
    $claude->answer = 'Dialog overview';
    $res = readings_overview_for_ids($pdo, $claude, [$id], true);
    check('forced rewrite: one service updated, its text returned', [1, [$id => 'Dialog overview']], [$res['updated'], $res['texts']]);
    check('and stored', 'Dialog overview', $row($id)['ReadingsSummary']);
    $res = readings_overview_for_ids($pdo, $claude, [$id], false);
    check('not forced: a service that has an overview is left alone', [0, []], [$res['updated'], $res['texts']]);
    $claude->answer = null;
    $res = readings_overview_for_ids($pdo, $claude, [$id], true);
    check('AI not available: nothing updated, the stored overview stays', [0, [], 'Dialog overview'], [$res['updated'], $res['texts'], $row($id)['ReadingsSummary']]);
    $claude->answer = 'New overview';

    // ── The Gospel verse of the service ──
    $pdo->prepare("UPDATE Dienste SET ReadingsSummary = 'Kept overview' WHERE id = ?")->execute([$id]);
    $claude->asked = [];
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel_verse' => ' I am the way. '], $admin);
    check('own verse: ok', true, $r['ok'] ?? null);
    check('own verse stored, trimmed', 'I am the way.', $row($id)['Gospel Verse']);
    check('a verse alone does not touch the overview', [[], 'Kept overview'], [$claude->asked, $row($id)['ReadingsSummary']]);

    $seen = AiTools::execute('list_services', ['from' => '2031-10-19', 'to' => '2031-10-19']);
    $mine = array_values(array_filter($seen, fn($s) => (int)$s['id'] === $id))[0] ?? [];
    check('list_services shows the readings and the verse',
        ['Sir 51:1-8', 'Mt 22:15-17', 'I am the way.'],
        [$mine['first_reading'] ?? null, $mine['gospel'] ?? null, $mine['gospel_verse'] ?? null]);

    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel_verse' => ''], $admin);
    check('empty verse removes the own verse', null, $row($id)['Gospel Verse']);

    // ── Refusals ──
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel_verse' => 'x'], []);
    check('without admin: refused', 'admin permission required', $r['error'] ?? null);
    check('nothing written', null, $row($id)['Gospel Verse']);
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel' => str_repeat('x', 256)], $admin);
    check('a citation over 255 characters: error', 'gospel is longer than 255 characters', $r['error'] ?? null);
    $r = AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel_verse' => str_repeat('x', 1001)], $admin);
    check('a verse over 1000 characters: error', 'gospel_verse is longer than 1000 characters', $r['error'] ?? null);
    check('neither was written', ['Mt 22:15-17', null], [$row($id)['Evangelium'], $row($id)['Gospel Verse']]);
    AiTools::execute('update_service_readings', ['service_id' => $id, 'gospel_verse' => str_repeat('y', 400)], $admin);
    $seen = AiTools::execute('list_services', ['from' => '2031-10-19', 'to' => '2031-10-19']);
    $mine = array_values(array_filter($seen, fn($s) => (int)$s['id'] === $id))[0] ?? [];
    check('list_services shows the first 300 characters of a long verse', 300, mb_strlen((string)($mine['gospel_verse'] ?? '')));
    $r = AiTools::execute('update_service_readings', ['service_id' => $id], $admin);
    check('no fields: error', 'no reading fields provided', $r['error'] ?? null);
} finally {
    AiTools::$claudeFactory = null;
    $pdo->rollBack();
}

echo "\n$passed passed" . ($failures ? ", $failures FAILED" : '') . "\n";
exit($failures ? 1 : 0);
