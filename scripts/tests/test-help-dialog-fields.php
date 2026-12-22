<?php
/**
 * scripts/tests/test-help-dialog-fields.php
 * {{list:dialog-fields:<layout>}} names the fields a dialog shows. Most of the field types of an
 * archive dialog carry no label in layouts/*.json: src/core/ModalLayoutRenderer.js writes it
 * itself. api/help-live.php keeps the same labels in HELP_ARCHIVE_FIELD_LABELS, and the sidebar
 * "Readings" of a service dialog in HELP_READINGS_FIELDS. This test reads the renderer and fails
 * when the two disagree: a type one of them does not know, or a different text.
 *
 * No database.
 *
 * Run: php scripts/tests/test-help-dialog-fields.php
 */

require_once __DIR__ . '/../../api/help-live.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$js = (string)file_get_contents(__DIR__ . '/../../src/core/ModalLayoutRenderer.js');

/** The body of a function of the renderer, up to the next function at the start of a line. */
function jsFunction(string $js, string $name): string {
    return preg_match('~^(?:export\s+)?function ' . preg_quote($name, '~') . '\(.*?(?=^(?:export\s+)?(?:async\s+)?function |\z)~ms', $js, $m) ? $m[0] : '';
}

// ── The archive field types of generateFieldHtml() and the label each one writes ──
$fieldHtml = jsFunction($js, 'generateFieldHtml');
check('the renderer has generateFieldHtml()', true, $fieldHtml !== '');
preg_match_all("~case '(archive-[a-z0-9-]+)':(.*?)(?=case '|default:)~s", $fieldHtml, $cases, PREG_SET_ORDER);
$renderer = [];
foreach ($cases as [, $type, $body]) {
    if (preg_match("~field\.label \|\| '([^']*)'~", $body, $m)) $renderer[$type] = $m[1] === '' ? null : [$m[1], true];
    elseif (preg_match('~<label>([^<$]+)</label>~', $body, $m)) $renderer[$type] = [trim($m[1]), false];
    else $renderer[$type] = 'no label found';
}
check('the renderer has archive field types', true, count($renderer) >= 15);
check('every archive field type of the renderer is in HELP_ARCHIVE_FIELD_LABELS',
    [], array_values(array_diff(array_keys($renderer), array_keys(HELP_ARCHIVE_FIELD_LABELS))));
check('HELP_ARCHIVE_FIELD_LABELS has no type the renderer does not have',
    [], array_values(array_diff(array_keys(HELP_ARCHIVE_FIELD_LABELS), array_keys($renderer))));
foreach ($renderer as $type => $label) {
    check("$type: the label of the renderer", $label, array_key_exists($type, HELP_ARCHIVE_FIELD_LABELS) ? HELP_ARCHIVE_FIELD_LABELS[$type] : 'missing');
}
foreach (HELP_NOT_FIELDS as $type) {
    check("$type is a field type of the renderer", true, strpos($fieldHtml, "case '$type':") !== false);
}
check('a dismissal without a label: the names of the renderer', true,
    strpos($fieldHtml, "kind === 'ocia' ? 'OCIA Dismissal' : \"Children's Dismissal\"") !== false);

// ── The sidebar "Readings" ──
$dialogHtml = jsFunction($js, 'generateDialogHtml');
check('sec_readings is not one of the sections of a service dialog', true, strpos($dialogHtml, "filter(s => s.id !== 'sec_readings')") !== false);
check('it is the sidebar, written only with the behavior readings-section', true,
    strpos($dialogHtml, "hasReadings = hasBehavior('readings-section')") !== false && strpos($dialogHtml, 'hasReadings ? generateReadingsHtml(') !== false);
$readingsHtml = jsFunction($js, 'generateReadingsHtml');
check('the sidebar is called Readings', true, strpos($readingsHtml, '<div class="section-title">' . HELP_READINGS_TITLE . '</div>') !== false);
check('without the lectionary only its own fields', true, strpos($readingsHtml, 'if (readingsSection.hideLectionary)') !== false);
foreach (HELP_READINGS_FIELDS as [$label, $flag]) {
    check("the sidebar has the field $label", true, (bool)preg_match('~[>\s}]' . preg_quote($label, '~') . '</label>~', $readingsHtml));   // OLQA: the brain button of AI Overview is a ${…} before the label
    if ($flag) check("and leaves it out with $flag", true, strpos($readingsHtml, "!!readingsSection.$flag") !== false);
}
preg_match_all('~<label class="field-label">(?:<button.*?</button>\s*|\$\{.*?: \'\'\}\s*)?([^<$]+)</label>~s', $readingsHtml, $m);
$names = array_map('trim', $m[1]);
$listed = array_column(HELP_READINGS_FIELDS, 0);
sort($names); sort($listed);
check('the sidebar has no field the list does not name', $listed, $names);
check('and shows them in the order of the list', true, (bool)preg_match(
    '~1st Reading</label>.*?\$\{psalmTextHtml\}\$\{secondReadingHtml\}.*?Gospel</label>.*?\$\{gospelVerseHtml\}\$\{readingNumberField\}.*?AI Overview</label>~s', $readingsHtml));

// ── What the list prints for the layouts of the repo ──
$live = helpLiveData();
$fields = fn(string $layout) => ($live['list'])('dialog-fields', $layout);
check('the Hymn dialog', [['name' => '', 'items' => ['Title', 'Composer', 'Opus / Catalog No.', 'Tune Name', 'Language', 'Key', 'Difficulty', 'Organ Works on this Tune']]],
    $fields('archive-hymn'));
check('a divider is not a field', false, in_array('Music Details', $fields('archive-choir')[0]['items'], true));
$mass = $fields('mass');
check('the Mass dialog: Music Selection, then the sidebar', ['Music Selection', 'Readings'], array_column($mass, 'name'));
check('a button is not a field', false, in_array('Invite One & Done Singers', $mass[0]['items'], true));
check('a dismissal is one', true, in_array("Children's Dismissal", $mass[0]['items'], true));
check('the sidebar of the Mass: the lectionary, then its own field',
    ['1st Reading', 'Psalm Text', '2nd Reading', 'Gospel', 'Gospel Verse', 'Reading Number', 'AI Overview', 'Notes'], $mass[1]['items']);
check('Lauds leave out what their sidebar hides', ['1st Reading', '2nd Reading', 'Gospel', 'AI Overview'], array_slice($fields('lauds'), -1)[0]['items']);
check('Vespers: only the fields of their own', ['1st Psalm', '2nd Psalm', '3rd Psalm (Canticle)', 'Reading'], array_slice($fields('vesper'), -1)[0]['items']);
check('a section without a title stays unnamed', ['', 'Music Selection', 'Notes'], array_column($fields('choir'), 'name'));

// ── Layouts of our own: what the rules do ──
check('an archive dialog: its own label where the renderer takes it, its own label otherwise',
    [['name' => '', 'items' => ['Title', 'Composer', 'Refrain', 'Lectionary Cycle', 'Verses']]],
    helpDialogFields(['mode' => 'archive', 'sections' => [['title' => 'Hidden', 'fields' => [
        ['type' => 'archive-title', 'label' => 'Name'], ['type' => 'archive-composer'], ['type' => 'archive-divider', 'label' => 'Details'],
        ['type' => 'archive-alleluia-refrain', 'label' => 'Refrain'], ['type' => 'archive-jahreskreis', 'label' => ' '], ['type' => 'archive-verses'],
    ]], ['title' => 'Second', 'fields' => [['type' => 'text', 'label' => 'Never shown']]]]]));
check('an archive dialog in the order of its rows, then after the hymnals, then the right column',
    ['Title', 'Composer', 'Key', 'Language', 'Duration'],
    helpDialogFields(['mode' => 'archive', 'sections' => [['fields' => [
        ['type' => 'archive-duration', 'position' => 'right', 'row' => 0],
        ['type' => 'archive-language', 'position' => 'after-editions', 'row' => 0],
        ['type' => 'archive-key', 'row' => 2],
        ['type' => 'archive-composer', 'row' => 1, 'rowColumns' => 2, 'columnInRow' => 1],
        ['type' => 'archive-title', 'row' => 1, 'rowColumns' => 2, 'columnInRow' => 0],
    ]]]])[0]['items']);
check('sec_readings without the behavior readings-section is not shown',
    [['name' => 'Music', 'items' => ['Gloria']]],
    helpDialogFields(['sections' => [['title' => 'Music', 'fields' => [['type' => 'music-select', 'label' => 'Gloria'], ['type' => 'spacer']]],
        ['id' => 'sec_readings', 'title' => 'Readings Extra', 'fields' => [['type' => 'text', 'label' => 'Extra']]]]]));
check('with it, the sidebar comes after the sections, whatever its place',
    [['name' => 'Music', 'items' => ['Gloria']], ['name' => 'Readings', 'items' => ['Extra']]],
    helpDialogFields(['behaviors' => [['name' => 'readings-section']], 'sections' => [
        ['id' => 'sec_readings', 'title' => 'Readings Extra', 'hideLectionary' => true, 'fields' => [['type' => 'text', 'label' => 'Extra']]],
        ['title' => 'Music', 'fields' => [['type' => 'music-select', 'label' => 'Gloria']]]]]));
check('a dismissal without a label', ["Children's Dismissal", 'OCIA Dismissal'],
    helpDialogFields(['sections' => [['title' => 'M', 'fields' => [['type' => 'dismissal'], ['type' => 'dismissal', 'dismissalKind' => 'ocia']]]]])[0]['items']);

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
