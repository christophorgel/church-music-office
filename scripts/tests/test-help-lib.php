<?php
/**
 * scripts/tests/test-help-lib.php
 * Unit tests for api/help-lib.php (the user manual): front matter, slugs and former slugs,
 * the overview, rendering (raw HTML is never run), audiences, order, help for a screen, and the
 * checks the content test relies on. Works on a small manual built in a temp folder. No database.
 *
 * Run: php scripts/tests/test-help-lib.php
 */

require_once __DIR__ . '/../../api/help-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}
function has(string $name, string $needle, string $haystack): void {
    check($name, true, strpos($haystack, $needle) !== false);
}
function hasNot(string $name, string $needle, string $haystack): void {
    check($name, false, strpos($haystack, $needle) !== false);
}

// ── A small manual ──
$dir = sys_get_temp_dir() . '/help-lib-test-' . getmypid() . '/content';
$write = function (string $rel, string $text) use ($dir): void {
    @mkdir(dirname("$dir/$rel"), 0777, true);
    file_put_contents("$dir/$rel", $text);
};
$fm = fn(array $meta, string $body) => "---\n" . implode("\n", array_map(fn($k, $v) => "$k: $v", array_keys($meta), $meta)) . "\n---\n\n$body";

$write('index.md', $fm(['title' => 'User manual', 'summary' => 'Home.', 'audience' => '[staff, musician, admin]'], "Welcome.\n"));
$write('services/index.md', $fm(['title' => 'Services', 'summary' => 'Plan services.', 'audience' => '[staff]', 'order' => '20'], "About services.\n"));
$write('services/add.md', $fm(['title' => 'Add a service', 'summary' => 'Create one.', 'audience' => '[staff]', 'order' => '10',
    'contexts' => '[Services, dialog:mass]', 'aliases' => '[services/new]', 'start' => '2'],
    "Short overview.\n\n<!-- more -->\n\n## Steps\n\nDo it. See [the list](/help/services).\n\n## Steps\n\nAgain.\n"));
$write('services/print.md', $fm(['title' => 'Print', 'summary' => 'Print one.', 'audience' => '[staff]', 'order' => '5'], "Print it.\n"));
$write('basics/index.md', $fm(['title' => 'Getting started', 'summary' => 'Begin.', 'audience' => '[staff, musician]', 'order' => '10'], "Begin here.\n"));
$write('basics/around.md', $fm(['title' => 'Find your way', 'summary' => 'The frame.', 'audience' => '[staff, musician]',
    'contexts' => '[*]', 'start' => '1'], "The frame.\n"));
$write('settings/index.md', $fm(['title' => 'Settings', 'summary' => 'Set up.', 'audience' => '[admin]', 'order' => '90',
    'contexts' => '[Settings]'], "Set it up.\n"));

$loaded = helpLoadPages($dir);
$pages = $loaded['pages'];
check('the small manual has no load errors', [], $loaded['errors']);
$slugs = array_keys($pages);
sort($slugs);
check('slugs', ['', 'basics', 'basics/around', 'services', 'services/add', 'services/print', 'settings'], $slugs);
check('no problems in the small manual', [], helpContentProblems($dir));

// ── Front matter ──
$p = helpParseFrontMatter("---\ntitle: A: B\naudience: [staff,  musician]\norder: 7\n---\n\nBody\n");
check('a colon inside a value stays', 'A: B', $p['meta']['title']);
check('a list', ['staff', 'musician'], $p['meta']['audience']);
check('a number', 7, $p['meta']['order']);
check('body without the front matter', "Body\n", $p['body']);
check('no front matter', ['no front matter'], helpParseFrontMatter("Just text\n")['errors']);
check('front matter not closed', ['front matter is not closed'], helpParseFrontMatter("---\ntitle: x\n")['errors']);
check('unknown key', ['unknown key "colour"'], helpParseFrontMatter("---\ncolour: red\n---\nx")['errors']);
check('a key twice', ['key "title" twice'], helpParseFrontMatter("---\ntitle: a\ntitle: b\n---\nx")['errors']);
check('a list without brackets', ['"audience" must be a list like [a, b]'], helpParseFrontMatter("---\naudience: staff\n---\nx")['errors']);
check('order must be a number', ['"order" must be a whole number'], helpParseFrontMatter("---\norder: first\n---\nx")['errors']);
check('Windows line ends', 'T', helpParseFrontMatter("---\r\ntitle: T\r\n---\r\n\r\nBody")['meta']['title']);
$empty = helpParseFrontMatter("---\n---\ntitle: not front matter\n");
check('empty front matter: nothing is read from the body', [[], "title: not front matter\n"], [$empty['meta'], $empty['body']]);

// ── Slugs: only what the scanned files give, never a path ──
check('home', '', helpSlugForFile('index.md'));
check('section page', 'services', helpSlugForFile('services/index.md'));
check('article', 'services/add-one', helpSlugForFile('services/add-one.md'));
check('capitals are not a slug', null, helpSlugForFile('Services/Add.md'));
check('two folders deep is not a slug', null, helpSlugForFile('a/b/c.md'));
check('sections do not nest', null, helpSlugForFile('a/b/index.md'));
check('a slug with a line break after it is not one', false, helpIsSlug("services/add\n"));
check('not Markdown', null, helpSlugForFile('services/add.txt'));
foreach (['../../etc/passwd', 'services/../index', '/etc/passwd', 'services/add.md', 'Services', 'a b', 'a//b', 'a/b/c', "a\0b", str_repeat('a', 200)] as $bad) {
    check('not a slug: ' . json_encode($bad), null, helpFindPage($pages, $bad));
}
check('a page by its slug', 'Add a service', helpFindPage($pages, 'services/add')['title']);
check('a page by a former slug', 'services/add', helpFindPage($pages, 'services/new')['slug']);
check('home by the empty slug', 'User manual', helpFindPage($pages, '')['title']);
check('a slug that could exist but does not', null, helpFindPage($pages, 'services/nothing'));

// ── Overview ──
$parts = helpSplitOverview(helpPageBody($pages['services/add'], $dir));
check('overview is the text above the marker', 'Short overview.', $parts['overview']);
check('the marker was found', true, $parts['marked']);
hasNot('the article has no marker left', HELP_MORE_MARKER, $parts['article']);
has('the article starts with the overview', "Short overview.\n\n## Steps", $parts['article']);
$plain = helpSplitOverview("## Heading first\n\nFirst paragraph\nstill first.\n\nSecond paragraph.\n");
check('without a marker: the first paragraph that is not a heading', "First paragraph\nstill first.", $plain['overview']);
check('without a marker: the article is everything', false, $plain['marked']);
check('a marker inside a sentence is not a marker', false, helpSplitOverview("Text <!-- more --> text.\n")['marked']);
$fenced = helpSplitOverview("Overview.\n\n```\n<!-- more -->\n# not a heading\n```\n\n<!-- more -->\n\nRest.\n");
check('a marker inside a code block is not the marker', "Overview.\n\n```\n<!-- more -->\n# not a heading\n```", $fenced['overview']);
has('the code block keeps its marker line', "```\n<!-- more -->\n# not a heading\n```\n\nRest.", $fenced['article']);
check('a block opened with four backticks does not end on three', "Overview.\n\n````\n```\n<!-- more -->\n```\n````",
    helpSplitOverview("Overview.\n\n````\n```\n<!-- more -->\n```\n````\n\n<!-- more -->\n\nRest.\n")['overview']);
check('a code span of three backticks at the start of a line opens no block', true,
    helpSplitOverview("```x``` is inline.\n\n<!-- more -->\n\nRest.\n")['marked']);
check('a block with a language is not closed by a line that names a language again', false,
    helpSplitOverview("Overview.\n\n```js\n```js\n<!-- more -->\n```\n")['marked']);
check('a marker inside a tilde block is not the marker', false, helpSplitOverview("Text.\n\n~~~\n<!-- more -->\n~~~\n")['marked']);
check('words', 6, helpWordCount("Choose **Sign In**, then [read this](/help/x).\n"));
check('words: list dashes and table bars are not words', 4, helpWordCount("- one\n- two\n\n| three | four |\n| --- | --- |\n"));

// ── Rendering ──
$r = helpRender($parts['article']);
has('headings get an id', '<h2 id="steps">Steps</h2>', $r['html']);
has('a second heading with the same text gets its own id', '<h2 id="steps-2">Steps</h2>', $r['html']);
check('contents list the level 2 headings', [['id' => 'steps', 'text' => 'Steps'], ['id' => 'steps-2', 'text' => 'Steps']], $r['toc']);
has('a link to another page gets its address', '<a href="/help/?p=services">the list</a>', $r['html']);
$links = helpRender("[a](/help/services/add#steps) [b](/help/) [c](/help/assets/shots/x.png) [d](https://example.org/help/x) [e](/help/services/)")['html'];
has('a link with an anchor', 'href="/help/?p=services/add#steps"', $links);
has('the home page keeps its address', 'href="/help/"', $links);
has('a file of the manual is not a page', 'href="/help/assets/shots/x.png"', $links);
has('a link to another site is left alone', 'href="https://example.org/help/x"', $links);
has('a trailing slash does not matter', 'href="/help/?p=services"', $links);
check('address of the home page', '/help/', helpUrl(''));
check('address of an article', '/help/?p=services/add', helpUrl('services/add'));

$evil = helpRender("Hello <script>alert(1)</script> <img src=x onerror=alert(2)>\n\n[click](javascript:alert(3))\n\n<!-- more -->\n\n## A <b>bold</b> heading\n");
hasNot('a script tag is not run', '<script', $evil['html']);
has('a script tag is shown as text', '&lt;script&gt;', $evil['html']);
hasNot('an event handler is not kept as markup', '<img src=x', $evil['html']);
hasNot('a javascript: link is not a link', 'href="javascript:', $evil['html']);
hasNot('a heading id carries no markup', 'id="a-<', $evil['html']);

$table = helpRender("| A | B |\n| --- | --- |\n| 1 | 2 |\n");
has('tables get a scroll wrapper', '<div class="help-table"><table>', $table['html']);
check('anchor of a heading', 'reset-your-password', helpAnchor('Reset your <em>password</em>?'));
check('anchor of a heading without letters', 'section', helpAnchor('???'));
check('targets inside the manual', ['/help/a/b', '/help/assets/shots/x.png'],
    helpInternalTargets("[x](/help/a/b) ![s](/help/assets/shots/x.png) [out](https://example.org) [x](/help/a/b)"));

// ── Who reads ──
check('nobody special is a musician', ['musician'], helpAudiencesFor(['Dashboard' => true, 'Availability' => true]));
check('someone who plans services is staff', ['musician', 'staff'], helpAudiencesFor(['Services' => true]));
check('an administrator is all three', ['musician', 'staff', 'admin'], helpAudiencesFor(['Admin' => true]));
check('a switched-off right does not count', ['musician'], helpAudiencesFor(['Services' => false, 'Admin' => 0]));
check('Payments alone is not staff (paid musicians have it)', ['musician'], helpAudiencesFor(['Payments' => true]));

// ── Order ──
$titles = fn(array $list) => array_map(fn($p) => $p['slug'], $list);
check('reading order: home, then sections by order, articles by order',
    ['', 'basics', 'basics/around', 'services', 'services/print', 'services/add', 'settings'], $titles(helpReadingOrder($pages)));
check('for a musician: only what is written for them',
    ['', 'basics', 'basics/around'], $titles(helpReadingOrder($pages, ['musician'])));
check('a section with nothing for the reader is left out',
    ['basics'], array_map(fn($s) => $s['index']['slug'], helpSections($pages, ['musician'])));
$near = helpNeighbors($pages, 'services/print');
check('previous and next', ['services', 'services/add'], [$near['prev']['slug'], $near['next']['slug']]);
check('nothing before home', null, helpNeighbors($pages, '')['prev']);
check('nothing after the last page', null, helpNeighbors($pages, 'settings')['next']);
check('a page outside the filter has no neighbors', ['prev' => null, 'next' => null], helpNeighbors($pages, 'settings', ['musician']));
check('start here, in order', ['basics/around', 'services/add'], $titles(helpStartPages($pages)));
check('start here for a musician', ['basics/around'], $titles(helpStartPages($pages, ['musician'])));

// ── Help for a screen ──
$ctx = function (string $key) use (&$pages) {
    $f = helpPageForContext($pages, $key);
    return $f ? [$f['page']['slug'], $f['matched'], $f['exact']] : null;
};
check('the page of a screen', ['services/add', 'Services', true], $ctx('Services'));
check('a dialog', ['services/add', 'dialog:mass', true], $ctx('dialog:mass'));
check('a sub-view falls back to its tab', ['settings', 'Settings', false], $ctx('Settings/users'));
check('an unknown screen falls back to the general page', ['basics/around', '*', false], $ctx('Budget/2026'));
check('no screen at all', ['basics/around', '*', false], $ctx(''));
check('the general page asked for directly', ['basics/around', '*', true], $ctx('*'));
$fall = function (string $key, array $fallbacks) use (&$pages) {
    $f = helpPageForContext($pages, $key, $fallbacks);
    return $f ? [$f['page']['slug'], $f['matched'], $f['exact']] : null;
};
check('a dialog with a page of its own does not need its fallback', ['services/add', 'dialog:mass', true], $fall('dialog:mass', ['Settings']));
check('a dialog without one takes the fallback before the general page', ['settings', 'Settings', false], $fall('dialog:my-own-layout', ['Settings']));
check('a fallback nobody claims leads on to the general page', ['basics/around', '*', false], $fall('dialog:my-own-layout', ['dialog:service']));
check('something that is not a key is not a fallback', ['basics/around', '*', false], $fall('dialog:x', ['', str_repeat('a', 500), ['Settings'], null]));
check('only the first few fallbacks are tried', ['basics/around', '*', false], $fall('dialog:x', ['a', 'b', 'c', 'Settings']));
check('a phone screen without the page about the phone app: the general page', ['basics/around', '*', false], $ctx('mobile:services'));
$pages['basics/phone'] = ['slug' => 'basics/phone', 'contexts' => ['mobile:dashboard']] + $pages['basics/around'];
check('the page about the phone app, asked for by its own key', ['basics/phone', 'mobile:dashboard', true], $ctx('mobile:dashboard'));
check('a phone screen without a page of its own falls back to the page about the phone app', ['basics/phone', 'mobile:dashboard', false], $ctx('mobile:services'));
check('a fallback a dialog names comes after it', ['basics/phone', 'mobile:dashboard', false], $fall('mobile:absences', ['Settings']));
check('a screen of the desktop app does not get the page about the phone app', ['basics/around', '*', false], $ctx('Budget'));
check('nor does a key that only looks like one', ['basics/around', '*', false], $ctx('Mobile:services'));
unset($pages['basics/phone']);
unset($pages['basics/around']);
check('without a general page there is no answer', null, $ctx('Budget'));
$pages = helpLoadPages($dir)['pages'];

// ── Further pages for a screen ──
$write('basics/tips.md', $fm(['title' => 'Tips', 'summary' => 'Tips.', 'audience' => '[staff]', 'related' => '[Services, Settings/users]'], "Tips.\n"));
$write('services/extra.md', $fm(['title' => 'Extra', 'summary' => 'Extra.', 'audience' => '[staff]', 'order' => '90', 'related' => '[Services]'], "Extra.\n"));
$withRelated = helpLoadPages($dir)['pages'];
$related = fn(string $key, string $shown = '') => array_map(fn($p) => $p['slug'], helpRelatedPages($withRelated, $key, $shown));
check('pages that name the screen, in reading order', ['basics/tips', 'services/extra'], $related('Services'));
check('naming a tab covers its views', ['basics/tips', 'services/extra'], $related('Services/2026-10'));
check('a view named on its own', ['basics/tips'], $related('Settings/users'));
check('naming a view does not cover the tab', [], $related('Settings'));
check('the page already shown is not listed again', ['services/extra'], $related('Services', 'basics/tips'));
check('a screen nobody names', [], $related('Budget'));
check('something far too long to be a screen key', [], $related(str_repeat('Services/', 500)));
for ($n = 1; $n <= 6; $n++) $write("basics/more$n.md", $fm(['title' => "More $n", 'summary' => 'More.', 'audience' => '[staff]', 'related' => '[Budget]'], "More.\n"));
check('at most five', HELP_RELATED_MAX, count(helpRelatedPages(helpLoadPages($dir)['pages'], 'Budget', '')));
check('still no problems with related pages', [], helpContentProblems($dir));
foreach (array_merge(['basics/tips.md', 'services/extra.md'], array_map(fn($n) => "basics/more$n.md", range(1, 6))) as $f) unlink("$dir/$f");

// ── Search and stamp ──
$index = helpSearchIndex($pages, $dir);
$add = array_values(array_filter($index, fn($e) => $e['slug'] === 'services/add'))[0];
check('search entry', ['/help/?p=services/add', 'Add a service', 'Services', ['Steps', 'Steps']], [$add['url'], $add['title'], $add['section'], $add['headings']]);
check('a section page has no section above it', '', array_values(array_filter($index, fn($e) => $e['slug'] === 'services'))[0]['section']);
$stamp = helpContentStamp($pages);
touch("$dir/services/add.md", time() + 60);
clearstatcache();
check('the stamp changes when a page changes', true, $stamp !== helpContentStamp(helpLoadPages($dir)['pages']));

// ── The checks the content test relies on ──
$problem = function (string $rel, string $text, string $expect) use ($dir, $write): void {
    $write($rel, $text);
    $found = helpContentProblems($dir);
    check("reported: $expect", true, (bool)array_filter($found, fn($p) => strpos($p, $expect) !== false));
    unlink("$dir/$rel");
};
$ok = ['title' => 'T', 'summary' => 'S', 'audience' => '[staff]'];
$problem('services/x.md', $fm(['summary' => 'S', 'audience' => '[staff]'], "Text.\n"), 'title is missing');
$problem('services/x.md', $fm(['title' => 'T', 'audience' => '[staff]'], "Text.\n"), 'summary is missing');
$problem('services/x.md', $fm(['title' => 'T', 'summary' => 'S'], "Text.\n"), 'audience is missing');
$problem('services/x.md', $fm(['title' => 'T', 'summary' => 'S', 'audience' => '[visitors]'], "Text.\n"), 'unknown audience "visitors"');
$problem('services/x.md', $fm($ok + ['contexts' => '[Services]'], "Text.\n"), 'context "Services" is already the page');
$problem('services/x.md', $fm($ok + ['aliases' => '[services/add]'], "Text.\n"), 'slug "services/add" is also used by');
$problem('services/x.md', $fm($ok, "See [this](/help/services/nothing).\n"), 'there is no page "services/nothing"');
$problem('services/x.md', $fm($ok, "![shot](/help/assets/shots/missing.png)\n"), 'file /help/assets/shots/missing.png does not exist');
$problem('services/x.md', $fm($ok, "# A title in the text\n\nText.\n"), 'no level 1 heading');
$problem('services/x.md', $fm($ok, "See [this](/help/services/add?tab=1).\n"), 'is not written as /help/<section>/<page>');
$problem('services/x.md', $fm($ok, "See [this](/help/?p=services/add).\n"), 'is not written as /help/<section>/<page>');
$problem('solo.md', $fm($ok, "Text.\n"), 'a page lives in a section folder');
$problem('services.md', $fm($ok, "Text.\n"), 'same address as services.md');
$write('services/x.md', $fm($ok, "Text.\n\n```\n# a comment in a code sample\n## also not a heading\n```\n\n## Real\n\n[home](/help/) and [anchor](/help/services/add#steps).\n"));
check('a code sample with # lines is fine, as are links home and to an anchor', [], helpContentProblems($dir));
check('headings inside a code sample are not searched', ['Real'], array_values(array_filter(helpSearchIndex(helpLoadPages($dir)['pages'], $dir), fn($e) => $e['slug'] === 'services/x'))[0]['headings']);
unlink("$dir/services/x.md");
check('links between pages as addresses, for readers of the Markdown',
    "[a](/help/?p=services/add) [b](/help/?p=services/add#steps) [home](/help/) ![pic](/help/assets/x.png) [out](https://example.org/help/x)",
    helpLinkedMarkdown("[a](/help/services/add) [b](/help/services/add#steps) [home](/help/) ![pic](/help/assets/x.png) [out](https://example.org/help/x)"));
$problem('services/x.md', $fm($ok, "\n"), 'no text');
$problem('services/x.md', $fm($ok, trim(str_repeat('word ', HELP_OVERVIEW_MAX_WORDS + 1)) . "\n\n<!-- more -->\n\nRest.\n"), 'the overview has 121 words');
$problem('services/x.md', $fm($ok, "Overview.\n\n<!--more-->\n\nRest.\n"), '"<!--more-->" would be printed on the page');
$problem('services/x.md', $fm($ok, "Overview.\n\n<!-- more -->\n\nRest.\n\n<!-- more -->\n\nMore.\n"), 'would be printed on the page');
$problem('services/x.md', $fm($ok, "Overview. <!-- more -->\n\nRest.\n"), 'on a line of its own');
$problem('services/x.md', $fm($ok, "Caf\xe9 is Latin-1 here.\n"), 'is not saved as UTF-8');
$write('services/x.md', $fm($ok, "Caf\xe9 is Latin-1 here.\n\n## Men\xfc\n"));
$latin = helpRender(helpPageBody(helpLoadPages($dir)['pages']['services/x'], $dir));
check('a byte that is not UTF-8 costs one character, not the paragraph or the heading', ['<p>Caf? is Latin-1 here.</p>', 'Men?'],
    [strtok($latin['html'], "\n"), $latin['toc'][0]['text'] ?? null]);
$write('services/x.md', $fm($ok, "Overview.\n\n<!-- more -->\n\nWrite `<!-- more -->` once, or ``<!-- more -->``.\n\n````\n```\n<!-- more -->\n```\n````\n"));
check('the marker named in a code span or shown in a nested code block is not reported', [], helpContentProblems($dir));
$write('services/x.md', $fm($ok, "Text with {{church}}.\n\n```\n## Settings of {{church}}\n```\n\n## Write `{{church}}` or ``{{ui:x}}`` here\n\nA rule follows {{church}}.\n\n---\n\nRun at {{church}}:\n```\nx\n```\n---\n\n| a | b |\n|---|---|\n| {{church}} | b |\n\n---\n"));
check('a short code in the text, or in a heading inside a code sample, is fine', [], helpContentProblems($dir));
unlink("$dir/services/x.md");
$problem('services/x.md', "---\ntitle: Welcome to {{church}}\nsummary: S.\naudience: [staff]\n---\n\nText.\n", 'title and summary are shown as written');
$problem('services/x.md', "---\ntitle: T\nsummary: Set to {{setting:x}}.\naudience: [staff]\n---\n\nText.\n", 'title and summary are shown as written');
$problem('services/x.md', $fm($ok, "Text.\n\n## Settings of {{church}}\n\nMore.\n"), 'a heading takes no {{…}}');
$problem('services/x.md', $fm($ok, "Text.\n\n  ### Indented {{church}}\n\nMore.\n"), 'a heading takes no {{…}}');
$problem('services/x.md', $fm($ok, "Text.\n\nAbout {{church}}\n---\n\nMore.\n"), 'a heading takes no {{…}}');
$problem('services/x.md', $fm($ok, "Text.\n\nAbout {{church}}\nand more\n===\n\nMore.\n"), 'show it as written): About {{church}} and more');
$problem('orphans/x.md', $fm($ok, "Text.\n"), 'its folder has no index.md');
$problem('Services/Bad Name.md', $fm($ok, "Text.\n"), 'not a valid page path');
check('still no problems after the probes', [], helpContentProblems($dir));
unlink("$dir/basics/around.md");
check('reported: nobody claims the general context', true, in_array('no page claims the context "*" (the help of last resort)', helpContentProblems($dir), true));
unlink("$dir/index.md");
check('reported: no home page', true, in_array('index.md (the manual home) is missing', helpContentProblems($dir), true));

// ── Clean up ──
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(dirname($dir), FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
foreach ($it as $f) { $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname()); }
rmdir(dirname($dir));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
