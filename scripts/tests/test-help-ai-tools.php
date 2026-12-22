<?php
/**
 * scripts/tests/test-help-ai-tools.php
 * The app's assistant reads the user manual through two tools of api/ai-tools.php: search_help
 * and get_help_page. Tests the tools through AiTools::execute() against the real pages in
 * help/content/, and helpSearch() (api/help-lib.php) on its own. No database, no model call.
 *
 * Run: php scripts/tests/test-help-ai-tools.php
 */

/* A page can name the church, which the app reads from its instance settings. Without any, the
   app ends the script on the spot (api/env-loader.php), with exit code 0: so the test brings
   its own, and says so loudly if it is ever ended before its last line. */
$finished = false;
register_shutdown_function(function () use (&$finished) {
    if ($finished) return;
    echo "\n  FAIL - the test was ended before it was done\n";
    exit(1);
});
if (!getenv('APP_SECRETS_PATH')) {
    $envFile = sys_get_temp_dir() . '/help-ai-tools-test-' . getmypid() . '.env';
    file_put_contents($envFile, "APP_URL=http://localhost\nAPP_NAME=St. Example\nDB_NAME=help_ai_tools_test\n");
    putenv("APP_SECRETS_PATH=$envFile");
    register_shutdown_function(fn() => @unlink($envFile));
}

require_once __DIR__ . '/../../api/ai-tools.php';
require_once __DIR__ . '/../../api/help-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── The tools are offered to the model ──
$tools = array_column(AiTools::getReadOnlyTools(), null, 'name');
check('search_help is declared', true, isset($tools['search_help']));
check('get_help_page is declared', true, isset($tools['get_help_page']));
check('search_help needs a query', ['query'], $tools['search_help']['input_schema']['required'] ?? null);
check('the assistant is told to use them', true,
    strpos((string)file_get_contents(__DIR__ . '/../../api/ai-chat.php'), '`search_help`') !== false);

// ── search_help ──
$r = AiTools::execute('search_help', ['query' => 'forgot password']);
check('a question finds the page that answers it', 'getting-started/sign-in', $r['results'][0]['slug'] ?? null);
check('a result carries what the model needs to cite it',
    ['slug', 'url', 'title', 'summary', 'section', 'audience', 'heading'], array_keys($r['results'][0] ?? []));
check('the link is the page\'s address', '/help/?p=getting-started/sign-in', $r['results'][0]['url'] ?? null);
check('count matches', count($r['results'] ?? []), $r['count'] ?? null);

$r = AiTools::execute('search_help', ['query' => 'Send Reset Link']);
check('words that only appear in the text of a page are found (a button name)', 'getting-started/sign-in', $r['results'][0]['slug'] ?? null);
check('a word that is nowhere does not hide the page for the other word', 'getting-started/sign-in', AiTools::execute('search_help', ['query' => 'password zzzunlikelyzzz'])['results'][0]['slug'] ?? null);
check('nothing found is an empty list, not an error', ['count' => 0, 'results' => []], AiTools::execute('search_help', ['query' => 'zzzunlikelyzzz']));
check('no query', ['error' => 'query required'], AiTools::execute('search_help', ['query' => '  ']));
check('the limit holds', 1, AiTools::execute('search_help', ['query' => 'manual', 'limit' => 1])['count'] ?? null);
check('a limit below 1 still gives one result', 1, AiTools::execute('search_help', ['query' => 'manual', 'limit' => 0])['count'] ?? null);
check('a limit above the range does no harm', true, (AiTools::execute('search_help', ['query' => 'manual', 'limit' => 500])['count'] ?? 0) >= 2);
check('a whole sentence works as a question', 'getting-started/sign-in',
    AiTools::execute('search_help', ['query' => 'How do I reset my password?!'])['results'][0]['slug'] ?? null);
check('a question about getting around finds that page', 'getting-started/find-your-way',
    AiTools::execute('search_help', ['query' => 'where is the sidebar and what is the bell'])['results'][0]['slug'] ?? null);

// ── get_help_page ──
$p = AiTools::execute('get_help_page', ['slug' => 'getting-started/sign-in']);
check('a page by slug', ['getting-started/sign-in', 'Sign in and reset your password', '/help/?p=getting-started/sign-in'],
    [$p['slug'] ?? null, $p['title'] ?? null, $p['url'] ?? null]);
check('the text is the Markdown of the page', true, strpos($p['markdown'] ?? '', '## Reset your password') !== false);
check('without the marker and without front matter', false,
    strpos($p['markdown'] ?? '', HELP_MORE_MARKER) !== false || strpos($p['markdown'] ?? '', 'audience:') !== false);
check('links to other pages are addresses the model can cite and follow', [true, false],
    [strpos($p['markdown'] ?? '', '](/help/?p=getting-started/find-your-way') !== false, strpos($p['markdown'] ?? '', '](/help/getting-started') !== false]);
check('a page by the address a link carries', 'getting-started/find-your-way',
    AiTools::execute('get_help_page', ['slug' => '/help/?p=getting-started/find-your-way#the-top-bar'])['slug'] ?? null);
$none = ['error' => 'No manual page with this slug. Use search_help to find one.'];
check('a heading alone names no page', [$none, $none], [AiTools::execute('get_help_page', ['slug' => '#the-top-bar']), AiTools::execute('get_help_page', ['slug' => '  '])]);
check('the home by its address', 'User manual', AiTools::execute('get_help_page', ['slug' => '/help/#sections'])['title'] ?? null);
check('button names reach the assistant as words, no short code is left', [true, false],
    [strpos($p['markdown'] ?? '', 'choose **Sign In**') !== false, strpos($p['markdown'] ?? '', '{{') !== false]);
check('who it is written for', ['staff', 'musician'], $p['written_for'] ?? null);
check('a short page is not marked as cut', false, isset($p['truncated']));
$home = AiTools::execute('get_help_page', ['slug' => '']);
check('the manual home by the empty slug', 'User manual', $home['title'] ?? null);
check('the home lists the sections, which the website prints below its text', 'getting-started', $home['pages'][0]['slug'] ?? null);
$section = AiTools::execute('get_help_page', ['slug' => 'getting-started']);
check('a section lists its pages in reading order', ['getting-started/sign-in', '/help/?p=getting-started/sign-in'],
    [$section['pages'][0]['slug'] ?? null, $section['pages'][0]['url'] ?? null]);
check('an article has no such list', false, isset($p['pages']));
check('a slug that is not text is no page, and no warning', ['error' => 'No manual page with this slug. Use search_help to find one.'],
    AiTools::execute('get_help_page', ['slug' => ['x']]));
check('a slash around the slug does not matter', 'getting-started/sign-in', AiTools::execute('get_help_page', ['slug' => '/getting-started/sign-in/'])['slug'] ?? null);

foreach (['nope/nope', '../../api/db', 'getting-started/sign-in.md', 'Getting-Started'] as $bad) {
    check('not a page: ' . json_encode($bad), ['error' => 'No manual page with this slug. Use search_help to find one.'],
        AiTools::execute('get_help_page', ['slug' => $bad]));
}
check('a slug that is not text', true, isset(AiTools::execute('get_help_page', ['slug' => ['x']])['error']));
check('neither slug nor screen: the manual home', 'User manual', AiTools::execute('get_help_page', [])['title'] ?? null);

$s = AiTools::execute('get_help_page', ['screen' => 'No-Such-Tab/no-such-view']);
check('the help for a screen without its own page: the general page', 'getting-started/find-your-way', $s['slug'] ?? null);
check('and the model is told it is a general page', true, isset($s['note']));
$s = AiTools::execute('get_help_page', ['screen' => 'mobile:availability']);
check('a screen of the phone app without its own page: the page about the phone app, with the note', ['getting-started/use-the-phone-app', true], [$s['slug'] ?? null, isset($s['note'])]);
$s = AiTools::execute('get_help_page', ['screen' => '*']);
check('the general page asked for directly carries no such note', false, isset($s['note']));

// ── helpSearch on a small manual: ranking ──
$dir = sys_get_temp_dir() . '/help-ai-test-' . getmypid() . '/content';
$write = function (string $rel, string $text) use ($dir): void {
    @mkdir(dirname("$dir/$rel"), 0777, true);
    file_put_contents("$dir/$rel", $text);
};
$page = fn(string $title, string $summary, string $body) => "---\ntitle: $title\nsummary: $summary\naudience: [staff]\n---\n\n$body\n";
$write('index.md', $page('User manual', 'Home.', 'Welcome.'));
$write('a/index.md', $page('Services', 'Plan them.', 'About planning.'));
$write('a/body.md', $page('Something else', 'Other.', 'This text mentions cantors once.'));
$write('a/heading.md', $page('Another thing', 'Other.', "Intro.\n\n## Email your cantors\n\nText."));
$write('a/summary.md', $page('Third thing', 'About cantors.', 'Text.'));
$write('a/title.md', $page('Schedule cantors', 'Who sings.', 'Text.'));
$pages = helpLoadPages($dir)['pages'];
$slugs = fn(array $r) => array_column($r, 'slug');
check('title before heading before summary before text',
    ['a/title', 'a/heading', 'a/summary', 'a/body'], $slugs(helpSearch($pages, 'cantors', 8, $dir)));
check('the matching heading is named', 'Email your cantors', helpSearch($pages, 'cantors', 8, $dir)[1]['heading']);
check('capitals do not matter, and the page with more of the words comes first', 'a/title', $slugs(helpSearch($pages, 'SCHEDULE Cantors', 8, $dir))[0]);
check('filler words are not searched for', ['a/title', 'a/heading', 'a/summary', 'a/body'], $slugs(helpSearch($pages, 'how do you the cantors', 8, $dir)));
check('an empty question finds nothing', [], helpSearch($pages, ' ?! ', 8, $dir));
check('the limit', 2, count(helpSearch($pages, 'cantors', 2, $dir)));
// More matching pages than the cap (20), so that only the cap can bring the count down.
$write('b/index.md', $page('Rehearsals', 'Rehearse.', 'About rehearsals.'));
for ($n = 1; $n <= 25; $n++) $write("b/page-$n.md", $page("Cantors $n", 'Who sings.', 'Text.'));
check('a limit far too high is brought down', 20, count(helpSearch(helpLoadPages($dir)['pages'], 'cantors', 100000, $dir)));
$long = str_repeat('zzz ', 5000) . 'cantors';
check('an endless question is cut off, not searched to the end', [], helpSearch($pages, $long, 8, $dir));
$many = implode(' ', array_map(fn($n) => "word$n", range(1, 40))) . ' cantors';
check('only the first words of a long question are searched for', [], helpSearch($pages, $many, 8, $dir));

$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(dirname($dir), FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
foreach ($it as $f) { $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname()); }
rmdir(dirname($dir));

echo "\n$passed passed, $failures failed\n";
$finished = true;
exit($failures ? 1 : 0);
