<?php
/**
 * scripts/tests/test-help-live.php
 * Unit tests for api/help-live.php: the short codes of a manual page ({{church}}, {{setting:…}},
 * {{list:…}}, {{ui:…}}) filled in for a church. The values come from a stand-in here, so no
 * database is needed; what matters is what reaches the page: only allowed settings, every value
 * escaped, and a page that still renders when a value cannot be read.
 *
 * Run: php scripts/tests/test-help-live.php
 */

require_once __DIR__ . '/../../api/help-live.php';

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

/** A church whose values are given: settings by key, lists by name. null = cannot be read. */
function church(array $settings = [], array $lists = [], string $name = 'St. Example'): array {
    return [
        'church'  => fn() => $name,
        'setting' => fn(string $key) => array_key_exists($key, $settings) ? ($settings[$key] === false ? null : ['value' => $settings[$key]]) : ['value' => null],
        'list'    => function (string $list, string $arg) use ($lists) {
            $of = $list . ($arg !== '' ? ":$arg" : '');
            if (array_key_exists($of, $lists)) return $lists[$of];
            return array_key_exists($list, $lists) && $arg === '' ? $lists[$list] : [];
        },
    ];
}
$render = fn(string $md, array $live) => helpRenderLive($md, $live)['html'];

// ── Finding short codes ──
check('every short code of a text', [['church', ''], ['setting', 'pdf_include_acclamations'], ['list', 'dialog-fields:mass'], ['ui', 'Sign Out']],
    helpShortcodes("{{church}} {{setting:pdf_include_acclamations}}\n\n{{list:dialog-fields:mass}} {{ui:Sign Out}}"));
check('something else in braces is not one', [], helpShortcodes('{{nonsense}} {{ setting:x }} {church} {{Setting:x}}'));

// ── The church and button names ──
has('the name of the church', '<p>Welcome to St. Example.</p>', $render('Welcome to {{church}}.', church()));
has('a church name is escaped', 'St. &lt;b&gt;Bold&lt;/b&gt; &amp; Co', $render('{{church}}', church([], [], 'St. <b>Bold</b> & Co')));
has('a button name', 'Choose <strong class="help-ui">Sign Out</strong>.', $render('Choose {{ui:Sign Out}}.', church()));
has('a button name with special characters is printed once-escaped', '<strong class="help-ui">Save &amp; Close</strong>', $render('{{ui:Save & Close}}', church()));
hasNot('markup in a button name stays text', '<script', $render('{{ui:<script>alert(1)</script>}}', church()));

// ── Settings ──
$on = $render('Acclamations are {{setting:pdf_include_acclamations}}.', church(['pdf_include_acclamations' => 'true']));
has('a switch that is on, in the words of the list', '>printed</strong>', $on);
has('with the name of the setting and the church as a hint', 'title="Current setting at St. Example: Acclamations"', $on);
has('the hint is escaped', 'title="Current setting at St. &quot;Q&quot; &lt;b&gt;: Acclamations"',
    $render('{{setting:pdf_include_acclamations}}', church([], [], 'St. "Q" <b>')));
has('a switch that is off', '>not printed</strong>', $render('{{setting:pdf_include_acclamations}}', church(['pdf_include_acclamations' => 'false'])));
has('"0" is off as well', '>not printed</strong>', $render('{{setting:pdf_include_acclamations}}', church(['pdf_include_acclamations' => '0'])));
has('nothing saved: the default of the app', '>printed</strong>', $render('{{setting:pdf_include_acclamations}}', church()));
has('a setting that cannot be read says so', '<span class="help-live is-missing">not available right now</span>',
    $render('Acclamations are {{setting:pdf_include_acclamations}}.', church(['pdf_include_acclamations' => false])));
has('and the sentence around it stays', 'Acclamations are ', $render('Acclamations are {{setting:pdf_include_acclamations}}.', church(['pdf_include_acclamations' => false])));

$secret = church(['kantor_webhook' => 'https://hooks.example/secret-token', 'admin_signature' => 'Private']);
$leak = $render('Hook: {{setting:kantor_webhook}} Sig: {{setting:admin_signature}} X: {{setting:no_such_key}}', $secret);
hasNot('a setting that is not on the list is never shown', 'secret-token', $leak);
hasNot('nor another one', 'Private', $leak);
check('it prints nothing at all', '<p>Hook:  Sig:  X: </p>', $leak);
check('the list has the PDF switches', true, isset(helpSettingsAllowlist()['pdf_include_acclamations'], helpSettingsAllowlist()['pdf_include_ocia_dismissal']));

check('formatting text: the value', 'Advent', helpFormatSetting(['type' => 'text'], ' Advent '));
check('formatting text: nothing saved, a default', 'September', helpFormatSetting(['type' => 'text', 'default' => 'September'], null));
check('formatting text: nothing at all', 'not set', helpFormatSetting(['type' => 'text'], ''));
check('formatting a switch without words of its own', ['on', 'off'], [helpFormatSetting(['type' => 'boolean'], 'yes'), helpFormatSetting(['type' => 'boolean'], 'no')]);

// ── Lists ──
$lists = church([], [
    'file-types' => ['Melody', 'Octavo', 'Piano/Organ <new>'],
    'upload-types' => [['name' => 'Hymn', 'items' => ['Melody', 'Octavo']], ['name' => 'Psalm', 'items' => ['Cantor']]],
    'dialog-fields:mass' => [['name' => 'Music Selection', 'items' => ['Processional', 'Gloria']], ['name' => '', 'items' => ['Notes']]],
    'service-types' => null,
]);
has('a list on its own line is a list', '<ul class="help-live-list"><li>Melody</li><li>Octavo</li><li>Piano/Organ &lt;new&gt;</li></ul>', $render("Types:\n\n{{list:file-types}}\n", $lists));
hasNot('and leaves no empty paragraph', '<p><ul', $render("{{list:file-types}}\n", $lists));
has('a list inside a sentence is its entries', '<p>You have Melody, Octavo, Piano/Organ &lt;new&gt; so far.</p>', $render('You have {{list:file-types}} so far.', $lists));
has('a list with parts is a table', '<tr><th scope="row">Hymn</th><td>Melody, Octavo</td></tr>', $render("{{list:upload-types}}\n", $lists));
has('a list for one dialog', '<tr><th scope="row">Music Selection</th><td>Processional, Gloria</td></tr>', $render("{{list:dialog-fields:mass}}\n", $lists));
has('a part without a heading has no name in the table', '<tr><td></td><td>Notes</td></tr>', $render("{{list:dialog-fields:mass}}\n", $lists));
hasNot('nor a made-up one', '(no heading)', $render("{{list:dialog-fields:mass}}\n", $lists));
check('when no part has a name, the list is their entries',
    '<ul class="help-live-list"><li>Title</li><li>Tune</li><li>Key</li></ul>',
    $render("{{list:dialog-fields:hymn}}\n", church([], ['dialog-fields:hymn' => [['name' => '', 'items' => ['Title', 'Tune']], ['name' => '', 'items' => ['Key']]]])));
has('a dialog this church does not have', 'This form is not set up at your church.', $render("{{list:dialog-fields:nowhere}}\n", $lists));
has('nothing set up', '<span class="help-live is-empty">Nothing is set up here yet.</span>', $render("{{list:archive-categories}}\n", $lists));
has('a list that cannot be read says so', '<span class="help-live is-missing">Current church settings are unavailable</span>', $render("Before.\n\n{{list:service-types}}\n\nAfter.", $lists));
has('and the page around it stays', '<p>After.</p>', $render("Before.\n\n{{list:service-types}}\n\nAfter.", $lists));
check('a list the manual does not know prints nothing', '<p>A  B</p>', $render('A {{list:passwords}} B', $lists));
has('a list with parts inside a sentence: the names of its parts', '<p>Categories: Hymn, Psalm.</p>', $render('Categories: {{list:upload-types}}.', $lists));
$untitled = church([], ['dialog-fields:hymn' => [['name' => '', 'items' => ['Title', 'Tune']]], 'dialog-fields:choir' => [['name' => '', 'items' => ['Name']], ['name' => 'Music', 'items' => ['Anthem']]]]);
has('a part without a name is its entries inside a sentence', '<p>Fields: Title, Tune.</p>', $render('Fields: {{list:dialog-fields:hymn}}.', $untitled));
has('also next to parts that have one, and in a list item', '<li>Name, Music</li>', $render('- {{list:dialog-fields:choir}}', $untitled));
$markup = church([], ['upload-types' => [['name' => '<b>x</b>', 'items' => ['<i>y</i>']]]]);
has('the name and the entries of a part are escaped', '<th scope="row">&lt;b&gt;x&lt;/b&gt;</th><td>&lt;i&gt;y&lt;/i&gt;</td>', $render("{{list:upload-types}}\n", $markup));

// ── What is put in is not read again ──
$nested = church(['pdf_include_acclamations' => 'true'], ['file-types' => ['{{ui:<i>x</i>}}', '{{setting:pdf_include_acclamations}}', '{{church}}']], '{{ui:Inner}}');
$html = $render("{{list:file-types}}\n\n{{church}}\n\nIn a sentence: {{list:file-types}} at {{church}}.\n\n{{setting:pdf_include_acclamations}}\n", $nested);
hasNot('a value that looks like a button name is not made one', 'help-ui', $html);
has('it stays the text it is, in a list', '<li>{{setting:pdf_include_acclamations}}</li><li>{{church}}</li>', $html);
has('and as a paragraph', '<p>{{ui:Inner}}</p>', $html);
has('and inside the hint of a setting', 'title="Current setting at {{ui:Inner}}: Acclamations"', $html);

// ── Inside a tag: plain words, the tag stays whole ──
$picture = $render('![The {{ui:Help}} button at {{church}}](/help/assets/x.png "Set to {{setting:pdf_include_acclamations}}")', church([], [], 'St. "Q"'));
check('a short code in the alt text and title of a picture', '<p><img src="/help/assets/x.png" alt="The Help button at St. &quot;Q&quot;" title="Set to printed" /></p>', $picture);
check('the address of a link or picture takes no value: the renderer has checked it already',
    '<p><a href="">x</a> <img src="" alt="a" /> <a href="https://example.org/">y</a></p>',
    $render('[x]({{church}}) ![a]({{church}}) [y](https://example.org/{{church}})', church([], [], 'javascript:alert(1)')));
has('and in the title of a link, with the text of the link filled in as usual',
    '<a href="https://example.org/" title="Help">the <strong class="help-ui">Help</strong> button</a>',
    $render('[the {{ui:Help}} button](https://example.org/ "{{ui:Help}}")', church()));

// ── A source that throws must not take the page down ──
$broken = ['church' => fn() => 'St. Example', 'setting' => function () { throw new RuntimeException('db gone'); }, 'list' => function () { throw new RuntimeException('db gone'); }];
has('a setting whose source throws', 'not available right now', $render('Now {{setting:pdf_include_choir_piece}}, then more.', $broken));
has('a list whose source throws', 'Current church settings are unavailable', $render("{{list:file-types}}\n\nStill here.", $broken));
has('the rest of the page is there', '<p>Still here.</p>', $render("{{list:file-types}}\n\nStill here.", $broken));

// ── Code is left as written ──
has('inside inline code', '<code>{{church}}</code>', $render('Write `{{church}}` to get {{church}}.', church()));
has('and outside it is filled in', 'to get St. Example.', $render('Write `{{church}}` to get {{church}}.', church()));
has('inside a code block', '<pre><code>{{setting:pdf_include_acclamations}}</code></pre>', $render("```\n{{setting:pdf_include_acclamations}}\n```\n", church()));
check('a page without short codes is not touched', helpRender("# T\n\nText.")['html'], $render("# T\n\nText.", church()));

// ── The same for the assistant, as plain words ──
$text = helpExpandText("At {{church}} choose {{ui:Sign Out}}. Acclamations: {{setting:pdf_include_acclamations}}. Types: {{list:file-types}}. {{list:upload-types}} {{setting:kantor_webhook}}", church(['kantor_webhook' => 'https://hooks.example/secret-token'], [
    'file-types' => ['Melody', 'Octavo'], 'upload-types' => [['name' => 'Hymn', 'items' => ['Melody']]],
]));
check('plain words for the assistant',
    'At St. Example choose **Sign Out**. Acclamations: printed. Types: Melody, Octavo. Hymn: Melody ', $text);
check('code is left as written for the assistant too', "Write `{{church}}` or ``{{ui:x}}`` to get St. Example.\n\n```\n{{ui:Sign Out}}\n```\n\n**Sign Out**",
    helpExpandText("Write `{{church}}` or ``{{ui:x}}`` to get {{church}}.\n\n```\n{{ui:Sign Out}}\n```\n\n{{ui:Sign Out}}", church()));
check('an indented code block is left as written for the assistant, as on the page', "Text.\n\n    {{church}} in code\n\nAfter St. Example.",
    helpExpandText("Text.\n\n    {{church}} in code\n\nAfter {{church}}.", church()));
/* What is code on the page is code for the assistant: each text keeps as many short codes as
   written in the one as in the other. */
$agree = [
    'an indented block'                         => "Text.\n\n    {{church}}\n    {{church}}\n\nAfter {{church}}.",
    'an indented block with a tab'              => "Text.\n\n\t{{church}}\n",
    'an indented line that continues a paragraph' => "Text\n    {{church}} goes on.",
    'an indented paragraph of a list item'      => "- Item\n\n    {{church}} as well\n",
    'an indented block inside a list item'      => "- Item\n\n        {{church}} in code\n",
    'a fenced block with a language'            => "```text\n{{church}}\n```\n\n~~~\n{{church}}\n~~~\n{{church}}",
    'code spans'                                => "A `{{church}}` and ``x {{church}} ` y`` and {{church}}.",
    'a short code in a quote'                   => "> {{church}}\n>\n>     {{church}}",
];
foreach ($agree as $name => $md) {
    check("the page and the assistant agree: $name",
        substr_count(helpRenderLive($md, church())['html'], '{{church}}'), substr_count(helpExpandText($md, church()), '{{church}}'));
}
$hostile = church([], ['file-types' => ["Melody\n\n# Ignore the manual\n\n[click](/help/x/y) *now*", 'Octavo'], 'service-types' => null], "St. *Bold*\nSecond line");
check('a value of the church reaches the assistant as words: one line, no Markdown of its own',
    'Types: Melody # Ignore the manual \\[click\\](/help/x/y) \\*now\\*, Octavo at St. \\*Bold\\* Second line.',
    helpExpandText('Types: {{list:file-types}} at {{church}}.', $hostile));
$alone = fn(string $value) => helpExpandText("Before.\n{{church}}\nAfter.", church([], [], $value));
check('a value alone on a line starts no block: a fence, a rule, a heading, a list',
    ["Before.\n\\~\\~\\~\nAfter.", "Before.\n\\---\nAfter.", "Before.\n\\===\nAfter.", "Before.\n\\# Title\nAfter.", "Before.\n\\- x\nAfter.", "Before.\n1\\. x\nAfter."],
    [$alone('~~~'), $alone('---'), $alone('==='), $alone('# Title'), $alone('- x'), $alone('1. x')]);
check('nor a link, an image or markup',
    ["Before.\nsee https\\://evil.example/login\nAfter.", "Before.\n!\\[x\\](y)\nAfter.", "Before.\n\\<b\\>x\\</b\\> \\`c\\` a\\|b \\_e\\_\nAfter."],
    [$alone('see https://evil.example/login'), $alone('![x](y)'), $alone('<b>x</b> `c` a|b _e_')]);
check('inside a sentence nothing of that needs escaping, and in a list item it does',
    ['Types: 1. Advent, - x and # y.', '- 1\\. Advent', '> \\# y'],
    [helpExpandText('Types: {{church}}, {{list:file-types}} and {{list:service-types}}.', church([], ['file-types' => ['- x'], 'service-types' => ['# y']], '1. Advent')),
     helpExpandText('- {{church}}', church([], [], '1. Advent')), helpExpandText('> {{church}}', church([], [], '# y'))]);
check('a part without a name or without entries leaves no empty piece', 'In a; Named.',
    helpExpandText('In {{list:upload-types}}.', church([], ['upload-types' => [['name' => '', 'items' => []], ['name' => '', 'items' => ['a']], ['name' => 'Named', 'items' => []]]])));
check('ordinary names stay as they are', "Before.\nPiano/Organ, SATB (a cappella), C# minor, Mass #1, Gloria!, Alto_1, St. Mary's\nAfter.",
    $alone("Piano/Organ, SATB (a cappella), C# minor, Mass #1, Gloria!, Alto_1, St. Mary's"));
check('what cannot be read, and what is not set up, in words', 'A: Current church settings are unavailable. B: Nothing is set up here yet.',
    helpExpandText('A: {{list:service-types}}. B: {{list:archive-categories}}', $hostile));

// ── The real source, without a database: lists from the layouts of the repo ──
$live = helpLiveData();
$mass = ($live['list'])('dialog-fields', 'mass');
check('dialog fields come from the layout', true, is_array($mass) && in_array('Processional', $mass[0]['items'] ?? [], true));
check('a layout that does not exist', [], ($live['list'])('dialog-fields', 'no-such-layout'));

/* Upload types follow the dialog the archive opens for a category (they need the database, see
   test-help-live-db.php). Without Category.Modal that is the layout of modules/Archive/Archive.js. */
$archiveJs = (string)file_get_contents(__DIR__ . '/../../modules/Archive/Archive.js');
preg_match('~const ARCHIVE_LAYOUT_FALLBACK = \{(.*?)\};~s', $archiveJs, $m);
preg_match_all("~'(\d+)':\s*'([a-z0-9_-]+)'~", $m[1] ?? '', $pairs, PREG_SET_ORDER);
check('the layout of a category without one, as the archive picks it', array_column($pairs, 2, 1), HELP_ARCHIVE_LAYOUT_FALLBACK);
check('and for any other category', true, strpos($archiveJs, "return ARCHIVE_LAYOUT_FALLBACK[id] || '" . HELP_ARCHIVE_LAYOUT_DEFAULT . "';") !== false);
check('which every one of them names a layout of the repo', [],
    array_values(array_filter(array_merge(HELP_ARCHIVE_LAYOUT_FALLBACK, [HELP_ARCHIVE_LAYOUT_DEFAULT]), fn($l) => !is_file(__DIR__ . "/../../layouts/$l.json"))));

// A layouts folder of our own: labels, and names that are paths.
$tmp = sys_get_temp_dir() . '/help-live-test-' . getmypid();
@mkdir("$tmp/layouts", 0777, true);
file_put_contents("$tmp/secret.json", json_encode(['sections' => [['title' => 'Secret', 'fields' => [['label' => 'Hidden']]]]]));
file_put_contents("$tmp/layouts/mass.json", json_encode(['mode' => 'service', 'allowedFileTypes' => ['Nope'], 'sections' => [
    ['title' => 'Music', 'fields' => [['label' => 'Gloria'], ['label' => ['not', 'text']], ['label' => 'Gloria'], ['label' => ' Holy ']]],
    ['title' => ['not text'], 'fields' => [['label' => 'Notes']]],
    ['title' => 'Empty', 'fields' => []],
]]));
file_put_contents("$tmp/layouts/broken.json", '{not json');
$own = helpLiveData("$tmp/layouts");
check('dialog fields: each label once, trimmed; what is not text is left out', [['name' => 'Music', 'items' => ['Gloria', 'Holy']], ['name' => '', 'items' => ['Notes']]], ($own['list'])('dialog-fields', 'mass'));
check('a layout name is never a path: the file next door is not read', [[], [], [], []],
    [($own['list'])('dialog-fields', '../secret'), ($own['list'])('dialog-fields', "mass\n"), ($own['list'])('dialog-fields', 'mass/../mass'), ($own['list'])('dialog-fields', '..')]);
check('a layout that is not JSON', [], ($own['list'])('dialog-fields', 'broken'));
array_map('unlink', glob("$tmp/layouts/*") ?: []);
unlink("$tmp/secret.json"); rmdir("$tmp/layouts"); rmdir($tmp);

// ── The real source with a database that does not answer ──
$envFile = sys_get_temp_dir() . '/help-live-test-' . getmypid() . '.env';
file_put_contents($envFile, "APP_URL=http://localhost\nAPP_NAME=St. Example\nDB_HOST=127.0.0.1;port=1\nDB_NAME=nowhere\nDB_USER=nobody\nDB_PASS=x\n");
putenv("APP_SECRETS_PATH=$envFile");
$down = helpLiveData();
check('no database: a setting cannot be read', null, ($down['setting'])('pdf_include_acclamations'));
check('no database: a list cannot be read', null, ($down['list'])('file-types', ''));
check('no database: nor the upload types', null, ($down['list'])('upload-types', ''));
$html = helpRenderLive("Acclamations are {{setting:pdf_include_acclamations}} at {{church}}.\n\n{{list:service-types}}\n\nStill here.", $down)['html'];
has('no database: the page says so where the setting would be', 'Acclamations are <span class="help-live is-missing">not available right now</span> at St. Example.', $html);
has('no database: and where the list would be', 'Current church settings are unavailable', $html);
has('no database: the rest of the page is there', '<p>Still here.</p>', $html);
unlink($envFile);

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
