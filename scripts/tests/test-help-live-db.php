<?php
/**
 * scripts/tests/test-help-live-db.php
 * The short codes of a manual page filled in from a real database (api/help-live.php,
 * helpLiveData()): the queries behind {{setting:…}} and {{list:…}}, what they print and in
 * which order. test-help-live.php checks the rest with a stand-in for the database.
 *
 * Runs against the real DB inside a transaction that is rolled back: the tables it reads are
 * emptied and filled with rows of its own.
 *
 * Run: php scripts/tests/test-help-live-db.php
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../../api/db.php';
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

/** Rows into a table: [[column => value, …], …]. */
function insert(PDO $pdo, string $table, array $rows): void {
    foreach ($rows as $row) {
        $columns = implode(', ', array_map(fn($c) => "`$c`", array_keys($row)));
        $pdo->prepare("INSERT INTO `$table` ($columns) VALUES (" . implode(', ', array_fill(0, count($row), '?')) . ')')
            ->execute(array_values($row));
    }
}

// The dialogs of the categories below, in a layouts folder of our own.
$tmp = sys_get_temp_dir() . '/help-live-db-test-' . getmypid();
@mkdir("$tmp/layouts", 0777, true);
$layouts = [
    // The params of archive-documents win over the types of the layout, as in the upload dialog.
    'chant'        => ['mode' => 'archive', 'allowedFileTypes' => ['Octavo'], 'behaviors' => [['name' => 'archive-documents', 'params' => ['allowedFileTypes' => ['Cantor', 'Melody']]]]],
    'plain'        => ['mode' => 'archive', 'allowedFileTypes' => ['Octavo', ' ', 'Octavo'], 'behaviors' => ['archive-documents']],
    'any'          => ['mode' => 'archive', 'allowedFileTypes' => [], 'behaviors' => ['archive-documents']],
    'noupload'     => ['mode' => 'archive', 'allowedFileTypes' => ['Melody'], 'behaviors' => ['archive-links']],
    'archive-choir' => ['mode' => 'archive', 'allowedFileTypes' => ['Full Score'], 'behaviors' => ['archive-documents']],
    'archive-hymn' => ['mode' => 'archive', 'allowedFileTypes' => ['Text Sheet'], 'behaviors' => [['name' => 'archive-documents']]],
];
foreach ($layouts as $name => $layout) file_put_contents("$tmp/layouts/$name.json", json_encode($layout));

$pdo = getDB();
$pdo->beginTransaction();

try {
    foreach (['AppConfig', 'FileTypes', 'ServiceTypes', 'Category'] as $table) $pdo->exec("DELETE FROM `$table`");
    insert($pdo, 'AppConfig', [
        ['Key' => 'pdf_include_acclamations', 'Value' => 'true'],
        ['Key' => 'pdf_include_choir_piece', 'Value' => 'false'],
        ['Key' => 'kantor_webhook', 'Value' => 'https://hooks.example/secret-token'],
        ['Key' => 'unlisted_setting', 'Value' => 'Unlisted value'],
    ]);
    insert($pdo, 'FileTypes', [
        ['Type' => 'Recording', 'sequence' => null], ['Type' => 'Octavo', 'sequence' => 2], ['Type' => 'Cantor', 'sequence' => null],
        ['Type' => 'Melody', 'sequence' => 1], ['Type' => ' ', 'sequence' => 0],
    ]);
    insert($pdo, 'ServiceTypes', [
        ['Service' => 'Vespers', 'sequence' => null], ['Service' => 'Sunday Mass', 'sequence' => 1], ['Service' => 'Wedding', 'sequence' => null],
    ]);
    insert($pdo, 'Category', [
        ['id' => 101, 'sequence' => 2, 'Category' => 'Chant', 'Modal' => 'chant'],
        ['id' => 102, 'sequence' => 1, 'Category' => 'Hymns', 'Modal' => 'plain'],
        ['id' => 103, 'sequence' => null, 'Category' => 'Anything', 'Modal' => 'any'],
        ['id' => 104, 'sequence' => null, 'Category' => 'No upload', 'Modal' => 'noupload'],
        ['id' => 1, 'sequence' => null, 'Category' => 'Choir', 'Modal' => null],        // no dialog of its own: the one for id 1
        ['id' => 105, 'sequence' => null, 'Category' => 'Unknown', 'Modal' => ''],      // nor one for its id: the default
        ['id' => 106, 'sequence' => null, 'Category' => 'Missing', 'Modal' => 'gone'],  // names a dialog that does not exist
        ['id' => 107, 'sequence' => 0, 'Category' => '', 'Modal' => 'chant'],
    ]);

    $live = helpLiveData("$tmp/layouts");
    $list = fn(string $name, string $arg = '') => ($live['list'])($name, $arg);

    // ── Settings ──
    $church = htmlspecialchars(($live['church'])(), ENT_QUOTES);   // APP_NAME, or the app's default without it
    check('a switch that is on', ['value' => 'true'], ($live['setting'])('pdf_include_acclamations'));
    check('a setting nothing is saved for', ['value' => null], ($live['setting'])('pdf_include_ocia_dismissal'));
    check('a setting off the list is not even read', ['value' => null], ($live['setting'])('kantor_webhook'));
    $page = "On: {{setting:pdf_include_acclamations}}. Off: {{setting:pdf_include_choir_piece}}. Unsaved: {{setting:pdf_include_ocia_dismissal}}."
          . " Hook: {{setting:kantor_webhook}}. Other: {{setting:unlisted_setting}}.";
    $html = helpRenderLive($page, $live)['html'];
    has('on, in the words of the list', "On: <strong class=\"help-live\" title=\"Current setting at $church: Acclamations\">printed</strong>.", $html);
    has('off', "Off: <strong class=\"help-live\" title=\"Current setting at $church: Choir piece\">not printed</strong>.", $html);
    has('nothing saved: the default', "Unsaved: <strong class=\"help-live\" title=\"Current setting at $church: OCIA dismissal\">printed</strong>.", $html);
    has('a setting off the list prints nothing', 'Hook: . Other: .', $html);
    hasNot('the private value is never on the page', 'secret-token', $html);
    $text = helpExpandText($page, $live);
    check('the same for the assistant', 'On: printed. Off: not printed. Unsaved: printed. Hook: . Other: .', $text);

    // ── Lists: what is set up, in the order of the Settings pages ──
    check('file types: by sequence, then the rest in the order they were added, without empty names',
        ['Melody', 'Octavo', 'Recording', 'Cantor'], $list('file-types'));
    check('service types', ['Sunday Mass', 'Vespers', 'Wedding'], $list('service-types'));
    $categories = ['Hymns', 'Chant', 'Choir', 'Anything', 'No upload', 'Unknown', 'Missing'];
    check('archive categories', $categories, $list('archive-categories'));
    has('a list on its own line', '<ul class="help-live-list"><li>Melody</li><li>Octavo</li><li>Recording</li><li>Cantor</li></ul>',
        helpRenderLive("{{list:file-types}}\n", $live)['html']);

    // ── Upload types: one row per category, as its upload dialog offers them ──
    $upload = $list('upload-types');
    check('upload types: each category by its name, with the types of its dialog', [
        ['name' => 'Hymns', 'items' => ['Octavo']],
        ['name' => 'Chant', 'items' => ['Cantor', 'Melody']],
        ['name' => 'Choir', 'items' => ['Full Score']],
        ['name' => 'Anything', 'items' => ['Melody', 'Octavo', 'Recording', 'Cantor']],
        ['name' => 'Unknown', 'items' => ['Text Sheet']],
    ], $upload);
    check('in the order of the archive categories, without those whose dialog has no upload',
        array_values(array_intersect($categories, array_column($upload, 'name'))), array_column($upload, 'name'));
    has('as a table', '<tr><th scope="row">Chant</th><td>Cantor, Melody</td></tr>', helpRenderLive("{{list:upload-types}}\n", $live)['html']);
    has('inside a sentence: the categories', '<p>Categories: Hymns, Chant, Choir, Anything, Unknown.</p>', helpRenderLive('Categories: {{list:upload-types}}.', $live)['html']);

    // With the layouts of the repo
    $pdo->exec('DELETE FROM `Category`');
    insert($pdo, 'Category', [['id' => 201, 'sequence' => 1, 'Category' => 'Hymn', 'Modal' => 'archive-hymn'], ['id' => 202, 'sequence' => 2, 'Category' => 'Text', 'Modal' => 'text']]);
    check('the layouts of the repo: a category takes the types of its dialog',
        [['name' => 'Hymn', 'items' => ['Melody', 'Octavo', 'Text Sheet', 'Other', 'Dorico']], ['name' => 'Text', 'items' => ['Text']]],
        (helpLiveData()['list'])('upload-types', ''));

    // ── Nothing set up ──
    foreach (['FileTypes', 'ServiceTypes', 'Category'] as $table) $pdo->exec("DELETE FROM `$table`");
    $empty = helpLiveData("$tmp/layouts");
    check('nothing set up: empty lists, not unavailable ones', [[], [], [], []],
        [($empty['list'])('file-types', ''), ($empty['list'])('service-types', ''), ($empty['list'])('archive-categories', ''), ($empty['list'])('upload-types', '')]);
    has('and the page says so', 'Nothing is set up here yet.', helpRenderLive("{{list:upload-types}}\n", $empty)['html']);
} finally {
    $pdo->rollBack();
    array_map('unlink', glob("$tmp/layouts/*") ?: []);
    rmdir("$tmp/layouts"); rmdir($tmp);
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
