<?php
/**
 * scripts/tests/test-help-notes.php
 * The notes a church adds to pages of the user manual (api/help-notes-lib.php, table HelpNotes):
 * one note per page, a note follows its page to a new address, a note no page shows (its page
 * is gone, or two pages that both had one became one) is kept apart and can be removed, and who
 * may write. Runs against the real database inside a
 * transaction that is rolled back. The last part goes through api/help.php over HTTP: it
 * writes one note on a real page that has none, and removes it again.
 *
 * Run: php scripts/tests/test-help-notes.php
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

/* Without the settings of an instance the app ends the script on the spot (api/env-loader.php),
   with exit code 0: say so loudly instead of passing with the first few checks. */
$finished = false;
register_shutdown_function(function () use (&$finished) {
    if ($finished) return;
    echo "\n  FAIL - the test was ended before it was done (no database settings? see scripts/tests/run-all.mjs)\n";
    exit(1);
});

require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/help-notes-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── Who may write ──
check('an administrator may write notes', true, helpNoteMayEdit(['Admin' => true]));
check('staff who are not administrators may not', false, helpNoteMayEdit(['Services' => true, 'Settings' => true]));
check('a switched-off right does not count', false, helpNoteMayEdit(['Admin' => 0]));
check('nobody in particular', false, helpNoteMayEdit([]));

// ── A small manual: one page that moved, one that never did ──
$page = fn(string $slug, array $aliases = []) => ['slug' => $slug, 'aliases' => $aliases, 'title' => $slug, 'file' => "$slug.md"];
$pages = [
    'zz-test/moved' => $page('zz-test/moved', ['zz-test/old-address']),
    'zz-test/plain' => $page('zz-test/plain'),
    'zz-test' => $page('zz-test'),
];

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->beginTransaction();
$count = fn(string $like = 'zz-test%') => (int)$pdo->query("SELECT COUNT(*) FROM HelpNotes WHERE PageSlug LIKE " . $pdo->quote($like))->fetchColumn();

try {
    check('a page without a note', null, helpNoteFor($pdo, $pages['zz-test/plain']));

    // ── Write, change, remove ──
    check('a note is saved', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/plain', "  Bring your **own** folder.\r\n\r\nSecond line.  ", 'dana@example.test'));
    $note = helpNoteFor($pdo, $pages['zz-test/plain']);
    check('it reads back trimmed, with plain line ends', "Bring your **own** folder.\n\nSecond line.", $note['body'] ?? null);
    check('with who wrote it', 'dana@example.test', $note['modifiedBy'] ?? null);
    check('and when', true, strtotime($note['modifiedAt'] ?? '') > time() - 3600);
    check('saving again changes the same note', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/plain', 'New text.', 'eli@example.test'));
    check('one note per page', 1, $count('zz-test/plain'));
    check('the new text', ['New text.', 'eli@example.test'], [helpNoteFor($pdo, $pages['zz-test/plain'])['body'], helpNoteFor($pdo, $pages['zz-test/plain'])['modifiedBy']]);
    check('an empty text removes the note', ['ok' => true, 'deleted' => true], helpNoteSave($pdo, $pages, 'zz-test/plain', "  \n ", 'dana@example.test'));
    check('gone', [null, 0], [helpNoteFor($pdo, $pages['zz-test/plain']), $count('zz-test/plain')]);

    // ── What is refused ──
    check('a page that does not exist', ['ok' => false, 'error' => 'This page does not exist.'], helpNoteSave($pdo, $pages, 'zz-test/nowhere', 'x', 'dana@example.test'));
    check('something that is not a page address', ['ok' => false, 'error' => 'This page does not exist.'], helpNoteSave($pdo, $pages, '../../etc', 'x', 'dana@example.test'));
    check('a note that is too long', false, helpNoteSave($pdo, $pages, 'zz-test/plain', str_repeat('x', HELP_NOTE_MAX_LENGTH + 1), 'dana@example.test')['ok']);
    check('exactly as long as allowed', true, helpNoteSave($pdo, $pages, 'zz-test/plain', str_repeat('x', HELP_NOTE_MAX_LENGTH), 'dana@example.test')['ok']);
    check('the limit counts characters, not bytes', true, helpNoteSave($pdo, $pages, 'zz-test/plain', str_repeat('ä', HELP_NOTE_MAX_LENGTH), 'dana@example.test')['ok']);
    check('a text the database refuses: said plainly, marked as a failure', ['ok' => false, 'failed' => true, 'error' => 'Could not save.'],
        helpNoteSave($pdo, $pages, 'zz-test/plain', "abc\xFF", 'dana@example.test'));
    check('nothing was written for the refused ones', 0, $count('zz-test/nowhere'));

    // ── Two people writing the same note ──
    helpNoteSave($pdo, $pages, 'zz-test/plain', 'First.', 'dana@example.test');
    $opened = helpNoteVersion(helpNoteFor($pdo, $pages['zz-test/plain']));
    check('the version of no note is empty', '', helpNoteVersion(null));
    check('a save from the note as it was opened', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/plain', 'Second, by Dana.', 'dana@example.test', $opened));
    check('a save from the same, older note is refused', ['ok' => false, 'conflict' => true, 'error' => HELP_NOTE_CHANGED],
        helpNoteSave($pdo, $pages, 'zz-test/plain', 'Second, by Eli.', 'eli@example.test', $opened));
    check('and the note that was saved first stays', 'Second, by Dana.', helpNoteFor($pdo, $pages['zz-test/plain'])['body'] ?? null);
    check('nor is it deleted from an older note', true, !empty(helpNoteSave($pdo, $pages, 'zz-test/plain', '', 'eli@example.test', $opened)['conflict']));
    check('a first note where someone else wrote one in between', true, !empty(helpNoteSave($pdo, $pages, 'zz-test/plain', 'Mine.', 'eli@example.test', '')['conflict']));
    check('without a version the note is written as it comes', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/plain', 'Third.', 'eli@example.test'));
    helpNoteSave($pdo, $pages, 'zz-test/plain', '', 'dana@example.test');

    // ── A note follows its page to a new address ──
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/old-address', 'Written before the move.', NOW(), 'dana@example.test')")->execute();
    check('a note kept under the former address is the note of the page', 'Written before the move.', helpNoteFor($pdo, $pages['zz-test/moved'])['body'] ?? null);
    check('saving moves it to the current address', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/moved', 'Written after the move.', 'dana@example.test'));
    check('one note, under the current address', [1, 0], [$count('zz-test/moved'), $count('zz-test/old-address')]);
    check('with the new text', 'Written after the move.', helpNoteFor($pdo, $pages['zz-test/moved'])['body'] ?? null);

    // ── Two pages that both had a note became one: neither note is lost ──
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/old-address', 'From the page that was merged.', NOW(), 'x')")->execute();
    $merged = (int)$pdo->query("SELECT id FROM HelpNotes WHERE PageSlug = 'zz-test/old-address'")->fetchColumn();
    check('with a note under both addresses, the current one counts', 'Written after the move.', helpNoteFor($pdo, $pages['zz-test/moved'])['body'] ?? null);
    check('for search: each page with the text of the note it shows', ['zz-test/moved' => 'Written after the move.'],
        array_filter(helpNoteTexts($pdo, $pages), fn($slug) => $slug === 'zz-test/moved', ARRAY_FILTER_USE_KEY));
    $listed = fn() => array_values(array_filter(helpNotesWithoutPage($pdo, $pages), fn($n) => strpos($n['slug'], 'zz-test') === 0));
    check('the other one is listed with the notes no page shows, with the page it now belongs to',
        [['slug' => 'zz-test/old-address', 'page' => 'zz-test/moved', 'body' => 'From the page that was merged.']],
        array_map(fn($n) => ['slug' => $n['slug'], 'page' => $n['page'], 'body' => $n['body']], $listed()));
    check('saving the note of the page', ['ok' => true], helpNoteSave($pdo, $pages, 'zz-test/moved', 'Saved once more.', 'dana@example.test'));
    check('changes the one it shows and leaves the other where it is', ['Saved once more.', 'From the page that was merged.'],
        [$pdo->query("SELECT Body FROM HelpNotes WHERE PageSlug = 'zz-test/moved'")->fetchColumn(), $pdo->query("SELECT Body FROM HelpNotes WHERE id = $merged")->fetchColumn()]);
    $shown = helpNoteVersion(helpNoteFor($pdo, $pages['zz-test/moved']));
    check('deleting the note of the page', ['ok' => true, 'deleted' => true], helpNoteSave($pdo, $pages, 'zz-test/moved', '', 'dana@example.test', $shown));
    check('removes only the one it showed', [0, 1], [$count('zz-test/moved'), $count('zz-test/old-address')]);
    check('and the page shows the other one from then on, so it is no longer listed apart', ['From the page that was merged.', []],
        [helpNoteFor($pdo, $pages['zz-test/moved'])['body'] ?? null, $listed()]);
    helpNoteSave($pdo, $pages, 'zz-test/moved', 'Written again.', 'dana@example.test');
    check('saving it again moves it to the current address', [1, 0, $merged],
        [$count('zz-test/moved'), $count('zz-test/old-address'), (int)$pdo->query("SELECT id FROM HelpNotes WHERE PageSlug = 'zz-test/moved'")->fetchColumn()]);
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/old-address', 'Merged once more.', NOW(), 'x')")->execute();
    $again = (int)$pdo->query("SELECT id FROM HelpNotes WHERE PageSlug = 'zz-test/old-address'")->fetchColumn();
    check('a note listed apart can be deleted from that list', [true, 0, 'Written again.'],
        [helpNoteDeleteWithoutPage($pdo, $pages, $again), $count('zz-test/old-address'), helpNoteFor($pdo, $pages['zz-test/moved'])['body'] ?? null]);
    helpNoteSave($pdo, $pages, 'zz-test/moved', '', 'dana@example.test');
    check('with no note left the page has none', [null, 0], [helpNoteFor($pdo, $pages['zz-test/moved']), $count('zz-test/%')]);

    // Former addresses count in the order of `aliases`, not in the order the notes were written.
    $two = $page('zz-test/twice', ['zz-test/first-former', 'zz-test/second-former']);
    $pagesTwo = $pages + ['zz-test/twice' => $two];
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/second-former', 'Under the second.', NOW(), 'x')")->execute();
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/first-former', 'Under the first.', NOW(), 'x')")->execute();
    check('the note under the first former address is the note of the page', 'Under the first.', helpNoteFor($pdo, $two)['body'] ?? null);
    check('the other is listed apart', ['zz-test/second-former'], array_column(array_values(array_filter(helpNotesWithoutPage($pdo, $pagesTwo), fn($n) => strpos($n['slug'], 'zz-test') === 0)), 'slug'));
    helpNoteSave($pdo, $pagesTwo, 'zz-test/twice', 'Saved.', 'dana@example.test', helpNoteVersion(helpNoteFor($pdo, $two)));
    check('saving changes and moves the one it showed', ['Saved.', 'Under the second.', 0],
        [$pdo->query("SELECT Body FROM HelpNotes WHERE PageSlug = 'zz-test/twice'")->fetchColumn(), $pdo->query("SELECT Body FROM HelpNotes WHERE PageSlug = 'zz-test/second-former'")->fetchColumn(), $count('zz-test/first-former')]);
    $pdo->exec("DELETE FROM HelpNotes WHERE PageSlug LIKE 'zz-test/%'");

    // ── Notes whose page is gone ──
    helpNoteSave($pdo, $pages, 'zz-test/plain', 'Still has a page.', 'dana@example.test');
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/removed-page', 'My page was removed.', NOW(), 'dana@example.test')")->execute();
    // A note under a former address of a page still has a page: it is not listed as lost.
    $pdo->prepare("INSERT INTO HelpNotes (PageSlug, Body, modified_at, modified_by) VALUES ('zz-test/old-address', 'Under the former address.', NOW(), 'dana@example.test')")->execute();
    $lost = array_values(array_filter(helpNotesWithoutPage($pdo, $pages), fn($n) => strpos($n['slug'], 'zz-test') === 0));
    check('a note whose page is gone is listed apart', ['zz-test/removed-page'], array_column($lost, 'slug'));
    check('with its text', 'My page was removed.', $lost[0]['body'] ?? null);
    $withPage = (int)$pdo->query("SELECT id FROM HelpNotes WHERE PageSlug = 'zz-test/plain'")->fetchColumn();
    check('a note that still has a page cannot be removed from that list', false, helpNoteDeleteWithoutPage($pdo, $pages, $withPage));
    check('it is still there', 1, $count('zz-test/plain'));
    check('the one without a page can', true, helpNoteDeleteWithoutPage($pdo, $pages, (int)$lost[0]['id']));
    check('and is gone', 0, $count('zz-test/removed-page'));
    check('an id that does not exist', false, helpNoteDeleteWithoutPage($pdo, $pages, 2000000000));

    // ── As it is shown ──
    check('a note is Markdown, raw HTML shown as text', true,
        strpos(helpNoteHtml("**Bring** it.\n\n<script>alert(1)</script>"), '<strong>Bring</strong>') !== false
        && strpos(helpNoteHtml("<script>alert(1)</script>"), '<script') === false);
    $headed = helpNoteHtml("# Big\n\n## Tab content\n\n### Help note data\n\nText.");
    check('headings in a note carry no id and are never the heading of the page', '<h3>Big</h3>' . "\n" . '<h2>Tab content</h2>' . "\n" . '<h3>Help note data</h3>' . "\n" . '<p>Text.</p>', $headed);
    check('a note cannot bring an address that runs script, nor a tag of its own', [false, false, false],
        [strpos($x = helpNoteHtml("[a](javascript:alert(1)) [b](data:text/html,x) ![c](x \"\" onerror=alert(1))\n\n<img src=x onerror=alert(2)>"), 'href="javascript:') !== false,
         strpos($x, 'href="data:') !== false, (bool)preg_match('~<[a-z]+[^>]*\sonerror=~i', $x)]);
    check('links in a note to other pages are addresses, as in a page', true, strpos(helpNoteHtml('See [sign in](/help/getting-started/sign-in).'), 'href="/help/?p=getting-started/sign-in"') !== false);

    // ── The assistant: the note with its page, and found by its words ──
    require_once __DIR__ . '/../../api/ai-tools.php';
    $real = 'getting-started/sign-in';
    if (helpNoteFor($pdo, helpPages()[$real])) {
        echo "  note - $real already has a note here: the assistant checks are left out\n";
    } else {
        helpNoteSave($pdo, helpPages(), $real, 'Zzqxnote: our sacristan keeps the spare key. See [the frame](/help/getting-started/find-your-way).', 'dana@example.test');
        $read = AiTools::execute('get_help_page', ['slug' => $real]);
        check('the assistant reads the note of a page, links as addresses', 'Zzqxnote: our sacristan keeps the spare key. See [the frame](/help/?p=getting-started/find-your-way).', $read['church_note'] ?? null);
        check('and finds the page by a word that is only in the note', $real, AiTools::execute('search_help', ['query' => 'zzqxnote sacristan'])['results'][0]['slug'] ?? null);
        helpNoteSave($pdo, helpPages(), $real, '', 'dana@example.test');
        check('without a note there is no such part', false, isset(AiTools::execute('get_help_page', ['slug' => $real])['church_note']));
    }

    check('a note that prints nothing does not show', [false, false, false, false, false],
        [helpNoteShows(null), helpNoteShows(['body' => '[x]: http://example.org']), helpNoteShows(['body' => '---']), helpNoteShows(['body' => '#']), helpNoteShows(['body' => "```\n```"])]);
    check('a note that is only a picture, a table or code does', [true, true, true],
        [helpNoteShows(['body' => '![plan](/help/assets/x.png)']), helpNoteShows(['body' => "| a |\n|---|\n| b |"]), helpNoteShows(['body' => "```\ncode\n```"])]);
    // modified_at is a UTC moment; the line shows the parish day
    $tz = $_ENV['APP_TIMEZONE'] ?? null;
    $_ENV['APP_TIMEZONE'] = 'America/Chicago';
    check('who and when', 'by dana@example.test on 10/5/2026', helpNoteEdited(['modifiedBy' => 'dana@example.test', 'modifiedAt' => '2026-10-05 09:30:00']));
    check('when only, in the parish evening: still that day', 'on 1/1/2027', helpNoteEdited(['modifiedBy' => '', 'modifiedAt' => '2027-01-02 00:00:00']));
    if ($tz === null) unset($_ENV['APP_TIMEZONE']); else $_ENV['APP_TIMEZONE'] = $tz;
    check('no note, no line', '', helpNoteEdited(null));

    // ── Without a database, or without the table, a page still gets its answer ──
    check('no database: no note, and no error', null, helpNoteFor(null, $pages['zz-test/plain']));
    check('no database: no texts for search', [], helpNoteTexts(null, $pages));
    // A database that answers but has no HelpNotes yet, as between a deploy and its migration.
    $bare = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $threw = null;
    try {
        $without = [helpNoteFor($bare, $pages['zz-test/moved']), helpNoteTexts($bare, $pages)];
    } catch (\Throwable $err) {
        $threw = $err->getMessage();
    }
    check('no table: no note, no texts for search, and no error', [[null, []], null], [$without ?? 'threw', $threw]);
} finally {
    $pdo->rollBack();
}

/*
 * Over HTTP, as the manual and the app ask: api/help.php and help/index.php served by PHP's
 * built-in server with the settings of this instance. One note is written on a real page that
 * has none (the general page), read by an administrator and by someone who is not, and removed.
 * Then the same pages are asked for once more against a database without the notes table.
 */
$root = realpath(__DIR__ . '/../..');
$real = helpPageForContext(helpPages(), '*')['page'] ?? null;
// What a run that was killed halfway left behind. Only ever this test's own note.
if ($real) $pdo->prepare('DELETE FROM HelpNotes WHERE PageSlug = ? AND modified_by = ?')->execute([$real['slug'], 'zz-test@example.test']);
if (!$real || helpNoteFor($pdo, $real)) {
    echo "  note - the general page already has a note here: the checks over HTTP are left out\n";
} else {
    /*
     * The router below stands in for sign-in: it starts a session with the rights it is asked
     * for, against the database of this instance. So it only does that for this run (a key that
     * is made up here) and only for two minutes: if the test is killed before its finally block,
     * the server that is left answers nothing but "gone".
     */
    $tmp = sys_get_temp_dir() . '/help-notes-test-' . bin2hex(random_bytes(8));
    if (!mkdir("$tmp/sessions", 0700, true)) throw new RuntimeException("could not create $tmp");
    $key = bin2hex(random_bytes(16));
    file_put_contents("$tmp/router.php", '<?php
if (time() > ' . (time() + 120) . ') { http_response_code(410); echo "gone"; return true; }
/* A request with this cookie sees a database without the notes table, as between a deploy and
   its migration: information_schema is in every MariaDB and has no HelpNotes. */
if (($_COOKIE["zz_no_notes"] ?? "") === ' . var_export($key, true) . ') {
    require ' . var_export("$root/api/env-loader.php", true) . ';
    $_ENV["DB_NAME"] = "information_schema";
}
if (parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH) === "/__seed") {
    if (!hash_equals(' . var_export($key, true) . ', (string)($_GET["key"] ?? ""))) { http_response_code(403); echo "no"; return true; }
    require ' . var_export("$root/api/app-session.php", true) . ';
    appSessionStart();
    $rights = array_fill_keys(array_filter(explode(",", (string)($_GET["rights"] ?? ""))), true);
    $_SESSION["user"] = ["id" => 1, "email" => "zz-test@example.test", "permissions" => $rights];
    $_SESSION["csrf_token"] = "token-of-this-session";
    echo "seeded";
    return true;
}
return false;
');
    $probe = stream_socket_server('tcp://127.0.0.1:0');
    $port = (int)substr(strrchr(stream_socket_get_name($probe, false), ':'), 1);
    fclose($probe);
    $server = proc_open([PHP_BINARY, '-d', "session.save_path=$tmp/sessions", '-d', 'display_errors=1', '-S', "127.0.0.1:$port", '-t', $root, "$tmp/router.php"],
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', "$tmp/server.log", 'a'], 2 => ['file', "$tmp/server.log", 'a']], $pipes, $root);
    $base = "http://127.0.0.1:$port";
    $ask = function (string $path, string $cookie = '', ?array $payload = null) use ($base): array {
        $http = ['ignore_errors' => true, 'follow_location' => 0, 'timeout' => 15, 'header' => $cookie !== '' ? "Cookie: $cookie\r\n" : ''];
        if ($payload !== null) {
            $http += ['method' => 'POST', 'content' => json_encode($payload)];
            $http['header'] .= "Content-Type: application/json\r\nX-CSRF-Token: token-of-this-session\r\n";
        }
        $body = (string)@file_get_contents($base . $path, false, stream_context_create(['http' => $http]));
        $headers = $http_response_header ?? [];
        preg_match('~^HTTP/\S+ (\d+)~', $headers[0] ?? '', $m);
        $cookieSet = '';
        foreach ($headers as $h) if (stripos($h, 'Set-Cookie:') === 0) $cookieSet = explode(';', trim(substr($h, 11)))[0];
        return ['status' => (int)($m[1] ?? 0), 'body' => $body, 'json' => json_decode($body, true) ?: [], 'cookie' => $cookieSet];
    };
    $up = false;
    for ($i = 0; $i < 50 && !$up; $i++) { usleep(100000); $up = $ask("/__seed?key=$key")['body'] === 'seeded'; }
    $slug = $real['slug'];
    try {
        if (!$up) throw new RuntimeException('the test server did not start: ' . trim((string)@file_get_contents("$tmp/server.log")));
        check('HTTP: the stand-in for sign-in answers this run only', [403, 'no'], [($r = $ask('/__seed?rights=Admin'))['status'], $r['body']]);
        $admin = $ask("/__seed?key=$key&rights=Admin,Dashboard")['cookie'];
        $member = $ask("/__seed?key=$key&rights=Dashboard")['cookie'];
        $context = fn(string $key, string $who) => $ask('/api/help.php?action=context&key=' . rawurlencode($key), $who)['json'];
        $before = $context('*', $member);
        check('HTTP: no note yet', null, $before['note'] ?? null);

        $r = $ask('/api/help.php?action=note', $admin, ['slug' => $slug, 'body' => "## Sign in\n\nZzqx **ask** the office.", 'version' => '']);
        check('HTTP: an administrator saves a note', [200, true, "## Sign in\n\nZzqx **ask** the office."], [$r['status'], $r['json']['ok'] ?? null, $r['json']['note']['body'] ?? null]);
        $version = $r['json']['version'] ?? '';
        check('HTTP: the answer carries who wrote it and the version to save from next', [true, true], [strpos($r['json']['note']['edited'] ?? '', 'by zz-test@example.test') === 0, strlen($version) === 12]);

        $page = $ask('/api/help.php?action=page&slug=' . rawurlencode($slug), $member)['json'];
        check('HTTP: the page carries the note for someone who is not an administrator, without who wrote it',
            ["<h2>Sign in</h2>\n<p>Zzqx <strong>ask</strong> the office.</p>", ''], [$page['note']['html'] ?? null, $page['note']['edited'] ?? null]);
        check('HTTP: an administrator is told who wrote it', true, strpos($ask('/api/help.php?action=page&slug=' . rawurlencode($slug), $admin)['json']['note']['edited'] ?? '', 'by zz-test@example.test') === 0);
        $own = $context('*', $member);
        check('HTTP: the help for the screen the page is about carries the note', true, strpos($own['note']['html'] ?? '', 'Zzqx') !== false);
        check('HTTP: and its stamp has changed, so that open help shows it', true, ($own['stamp'] ?? '') !== ($before['stamp'] ?? ''));
        $other = $context('Zz-no-such-screen', $member);
        check('HTTP: a screen that only falls back to the general page does not get that page\'s note', [$slug, '*', false, true, null],
            [$other['slug'] ?? null, $other['matched'] ?? null, $other['exact'] ?? null, array_key_exists('note', $other), $other['note'] ?? null]);
        $site = $ask('/help/?p=' . $slug, $member)['body'];
        check('HTTP: the manual shows the note above the text, and no editor to someone who is not an administrator', [true, false, false],
            [strpos($site, '<div class="help-church-note-body"><h2>Sign in</h2>') !== false, strpos($site, 'help-note-edit') !== false, strpos($site, 'zz-test@example.test') !== false]);
        check('HTTP: an administrator gets the editor', true, strpos($ask('/help/?p=' . $slug, $admin)['body'], 'help-note-edit') !== false);

        $r = $ask('/api/help.php?action=note', $admin, ['slug' => $slug, 'body' => 'Written from the note as it was before.', 'version' => '']);
        check('HTTP: a save from an older note is refused', [409, 'CHANGED'], [$r['status'], $r['json']['error'] ?? null]);
        $id = (int)$pdo->query('SELECT id FROM HelpNotes WHERE PageSlug = ' . $pdo->quote($slug))->fetchColumn();
        check('HTTP: a note that has a page is not deleted as one without', 404, $ask('/api/help.php?action=note-delete', $admin, ['id' => $id])['status']);
        check('HTTP: an id that is not a number', 400, $ask('/api/help.php?action=note-delete', $admin, ['id' => [$id]])['status']);
        check('HTTP: someone who is not an administrator cannot write', 403, $ask('/api/help.php?action=note', $member, ['slug' => $slug, 'body' => 'x'])['status']);
        $r = $ask('/api/help.php?action=note', $admin, ['slug' => $slug, 'body' => '', 'version' => $version]);
        check('HTTP: an empty text removes it', [200, true, null], [$r['status'], $r['json']['deleted'] ?? null, $r['json']['note'] ?? null]);
        check('HTTP: and the stamp is what it was', $before['stamp'] ?? null, $context('*', $member)['stamp'] ?? null);

        // Without the notes table: every page is still there, for an administrator too.
        $bare = "zz_no_notes=$key";
        $bare .= '; ' . $ask("/__seed?key=$key&rights=Admin,Dashboard", $bare)['cookie'];
        $r = $ask('/help/?p=' . $slug, $bare);
        check('HTTP, no notes table: an administrator gets the whole page, with the editor', [200, true, true, false],
            [$r['status'], strpos($r['body'], '</html>') !== false, strpos($r['body'], 'help-note-edit') !== false, strpos($r['body'], 'without a page</a>') !== false]);
        $r = $ask('/help/?notes=1', $bare);
        check('HTTP, no notes table: the list of notes without a page is empty', [200, true, true],
            [$r['status'], strpos($r['body'], 'There are none.') !== false, strpos($r['body'], '</html>') !== false]);
        $r = $ask('/api/help.php?action=page&slug=' . rawurlencode($slug), $bare);
        check('HTTP, no notes table: the page for the app, without a note', [200, $slug, null], [$r['status'], $r['json']['slug'] ?? null, array_key_exists('note', $r['json']) ? $r['json']['note'] : 'missing']);
        $r = $ask('/api/help.php?action=context&key=*', $bare);
        check('HTTP, no notes table: the help for a screen, without a note', [200, $slug, null], [$r['status'], $r['json']['slug'] ?? null, array_key_exists('note', $r['json']) ? $r['json']['note'] : 'missing']);
        $r = $ask('/api/help.php?action=note', $bare, ['slug' => $slug, 'body' => 'x', 'version' => '']);
        check('HTTP, no notes table: a save says it could not save', [500, 'Could not save.'], [$r['status'], $r['json']['message'] ?? null]);
    } catch (\Throwable $e) {
        $failures++;
        echo "  FAIL - over HTTP: " . $e->getMessage() . "\n";
    } finally {
        // Whatever happened: the note written above does not stay.
        $pdo->prepare('DELETE FROM HelpNotes WHERE PageSlug = ? AND modified_by = ?')->execute([$slug, 'zz-test@example.test']);
        proc_terminate($server);
        proc_close($server);
        array_map('unlink', glob("$tmp/sessions/*") ?: []);
        @rmdir("$tmp/sessions");
        array_map('unlink', glob("$tmp/{router.php,server.log}", GLOB_BRACE) ?: []);
        @rmdir($tmp);
    }
}

echo "\n$passed passed, $failures failed\n";
$finished = true;
exit($failures ? 1 : 0);
