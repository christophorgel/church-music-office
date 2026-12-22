<?php
/**
 * scripts/tests/test-help-references.php
 * What the user manual points at still exists in the app:
 *   {{ui:Sign Out}}        the words occur in the source of the app (a renamed button is noticed)
 *   {{setting:key}}        the setting is on the list in help/data/settings.json
 *   {{list:name}}          the list is one the manual knows, a dialog one names a layout of the repo
 * and the list of settings itself is sound: each one is read by the app, carries the label its
 * Settings page shows, names a Settings page that exists, and is nothing private.
 *
 * {{ui:…}} is a search for the words, so a short label like "Save" passes as long as the word
 * occurs anywhere. It catches a button that was renamed or removed, not every mistake.
 *
 * No database.
 *
 * Run: php scripts/tests/test-help-references.php
 */

require_once __DIR__ . '/../../api/help-live.php';

$failures = 0;
$passed = 0;

function ok(string $name): void { global $passed; $passed++; echo "  ok - $name\n"; }
function fail(string $name): void { global $failures; $failures++; echo "  FAIL - $name\n"; }

$root = realpath(__DIR__ . '/../..');

/* Where a label of the app can come from: its scripts, markup and dialog layouts, and the
   manual's own page (the manual describes itself too). Not the manual's texts. */
$source = '';
$folders = ['src', 'modules', 'modale', 'mobile', 'layouts', 'help/assets'];
foreach ($folders as $folder) {
    $iter = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("$root/$folder", FilesystemIterator::SKIP_DOTS));
    foreach ($iter as $file) {
        if ($file->isFile() && in_array($file->getExtension(), ['js', 'php', 'json', 'html'], true)
            && strpos($file->getPathname(), 'node_modules') === false) {
            $source .= file_get_contents($file->getPathname()) . "\n";
        }
    }
}
foreach (['index.php', 'reset-password.php', 'help/index.php'] as $file) $source .= file_get_contents("$root/$file") . "\n";

/** Do the words occur in the source, written plainly or the way markup and scripts quote them? */
$occurs = function (string $label) use ($source): bool {
    $forms = array_unique([
        $label,
        htmlspecialchars($label, ENT_QUOTES),
        htmlspecialchars($label, ENT_NOQUOTES),
        str_replace("'", "\\'", $label),
        str_replace("'", '&#39;', $label),
        str_replace("'", '’', $label),
    ]);
    foreach ($forms as $form) {
        if (strpos($source, $form) !== false) return true;
    }
    return false;
};

// ── The pages ──
$allow = helpSettingsAllowlist();
$used = ['ui' => 0, 'setting' => 0, 'list' => 0, 'church' => 0];

/** Everything a page's text points at that is not there. Empty = fine. */
$pageProblems = function (string $body, string $f) use ($occurs, $allow, $root, &$used): array {
    $problems = [];
    $lines = explode("\n", $body);
    $text = implode("\n", array_map(fn($i) => $lines[$i], helpLinesOutsideCode($lines)));
    $text = preg_replace('~`[^`\n]*`~', '', $text);   // inline code is shown as written

    // Anything in double braces that is not a short code is a typo that would be printed as is.
    $rest = preg_replace(HELP_SHORTCODE_PATTERN, '', (string)$text);
    if (preg_match('~\{\{[^{}]*\}\}?~', (string)$rest, $m)) $problems[] = "$f: {$m[0]} is not a short code the manual knows";
    if (preg_match('~\]\(\s*[^)\s]*\{\{~', (string)$text)) $problems[] = "$f: a short code in the address of a link or picture is not filled in";

    foreach (helpShortcodes((string)$text) as [$name, $arg]) {
        $used[$name]++;
        if ($name === 'ui') {
            if ($arg === '') $problems[] = "$f: {{ui:}} names nothing";
            elseif (!$occurs($arg)) $problems[] = "$f: {{ui:$arg}}, but \"$arg\" does not occur in the app. Was it renamed?";
        } elseif ($name === 'setting') {
            if (!isset($allow[$arg])) $problems[] = "$f: {{setting:$arg}} is not on the list in help/data/settings.json";
        } elseif ($name === 'list') {
            [$list, $of] = array_pad(explode(':', $arg, 2), 2, '');
            if (!in_array($list, HELP_LISTS, true)) $problems[] = "$f: {{list:$arg}} is not a list the manual knows (" . implode(', ', HELP_LISTS) . ')';
            // The name of a layout as the page will look for it (api/help-live.php): never a path.
            elseif ($list === 'dialog-fields' && (!preg_match('~^[a-z0-9_-]+$~i', $of) || !is_file("$root/layouts/$of.json"))) $problems[] = "$f: {{list:$arg}}, but there is no layouts/$of.json";
            elseif ($list !== 'dialog-fields' && $of !== '') $problems[] = "$f: {{list:$arg}} takes nothing after the name";
        } elseif ($name === 'church' && $arg !== '') {
            $problems[] = "$f: {{church}} takes nothing after the name";
        }
    }
    return $problems;
};

$loaded = helpLoadPages();
$problems = [];
foreach ($loaded['pages'] as $page) $problems = array_merge($problems, $pageProblems(helpPageBody($page), $page['file']));
foreach ($problems as $p) fail($p);
if (!$problems) ok(count($loaded['pages']) . " pages: {$used['ui']} button names, {$used['setting']} settings, {$used['list']} lists, {$used['church']} church names, all found");
($loaded['pages'] && $used['ui'] > 0) ? ok('the pages were read') : fail('no page, or no button name in any page: the pages are not being read');

// ── The checks themselves: each has to be able to fail ──
$mustFail = [
    'a button that is not in the app'    => ['Choose {{ui:Zzz No Such Button Zzz}}.', 'does not occur in the app'],
    'a button name that names nothing'   => ['Choose {{ui:}}.', 'names nothing'],
    'a setting that is not on the list'  => ['Hook: {{setting:kantor_webhook}}', 'is not on the list'],
    'a list the manual does not know'    => ['{{list:passwords}}', 'is not a list the manual knows'],
    'a dialog without a layout'          => ['{{list:dialog-fields:nowhere}}', 'there is no layouts/nowhere.json'],
    'a dialog named by a path'           => ['{{list:dialog-fields:../help/data/settings}}', 'there is no layouts/'],
    'a list that takes nothing more'     => ['{{list:file-types:x}}', 'takes nothing after the name'],
    'a church with something after it'   => ['{{church:x}}', 'takes nothing after the name'],
    'a short code as an address'         => ['See [the site]({{church}}).', 'in the address of a link'],
    'a short code that is misspelled'    => ['Welcome to {{churchh}}.', 'is not a short code the manual knows'],
    'a short code that is not closed'    => ['Welcome to {{church}.', 'is not a short code the manual knows'],
];
foreach ($mustFail as $what => [$body, $says]) {
    $found = $pageProblems($body, 'x.md');
    (count($found) === 1 && strpos($found[0], $says) !== false) ? ok("reported: $what") : fail("not reported as expected: $what (" . implode(' | ', $found) . ')');
}
$fine = "Choose {{ui:Sign Out}} at {{church}}. {{setting:pdf_include_acclamations}} {{list:file-types}} {{list:dialog-fields:mass}}\n\nWrite `{{nonsense}}` in code.\n\n```\n{{ui:Zzz No Such Button Zzz}}\n```\n";
$pageProblems($fine, 'x.md') === [] ? ok('a page that is right has no problems, and code is not checked') : fail('a correct page was reported: ' . implode(' | ', $pageProblems($fine, 'x.md')));

// ── The search itself: it has to be able to fail ──
$occurs('Sign Out') ? ok('a label of the app is found') : fail('"Sign Out" is not found in the source: the search is broken');
$occurs("Children's dismissal") ? ok('a label with an apostrophe is found, however the source quotes it') : fail('"Children\'s dismissal" is not found');
!$occurs('Zzz No Such Button Zzz') ? ok('words that are nowhere are not found') : fail('nonsense was found in the source');

// ── The list of settings ──
$settingsPages = file_get_contents("$root/modules/Settings/settings-pages.js");
/* The label has to be what the Settings page shows next to the switch. Settings writes a switch
   as a row ['key', 'Label', 'hint'] (CHOIR_PDF_SWITCHES in src/core/choir-pdf-settings.js), so the label is looked
   for right after its key. "Anywhere in the app" would not do: messages and the notes kept with
   a setting use other words for it. A setting that is written another way needs its form added
   here, with the page that shows it. */
$settingsSource = '';
foreach (glob("$root/modules/Settings/*.{js,php}", GLOB_BRACE) ?: [] as $file) $settingsSource .= file_get_contents($file) . "\n";
/* The PDF switches moved from Settings → General to each choir (Choir → Edit group) on 2026-09-29:
   src/core/choir-pdf-settings.js writes them as ['<switch>', 'Label', 'hint'], and the parish-wide
   pdf_include_<switch> keys of the list are their fallback. Their label is looked for there. */
$choirPdfSource = (string)@file_get_contents("$root/src/core/choir-pdf-settings.js");
$shownInSettings = function (string $key, string $label) use ($settingsSource, $choirPdfSource): bool {
    $quoted = '(?:\'' . preg_quote(str_replace("'", "\\'", $label), '~') . '\'|"' . preg_quote($label, '~') . '")';
    if (preg_match('~[\'"]' . preg_quote($key, '~') . '[\'"]\s*,\s*' . $quoted . '~', $settingsSource)) return true;
    if (preg_match('~^pdf_include_([a-z_]+)$~', $key, $m)) {
        return (bool)preg_match('~[\'"]' . preg_quote($m[1], '~') . '[\'"]\s*,\s*' . $quoted . '~', $choirPdfSource);
    }
    return false;
};
/** Everything wrong with one entry of the list. Empty = fine. */
$settingProblems = function (string $key, $rule) use ($source, $settingsPages, $shownInSettings): array {
    $bad = [];
    if (!is_array($rule)) return ['is not an entry'];
    if (!preg_match('~^[a-z][a-z0-9_]*$~', $key)) $bad[] = 'is not a setting key';
    if (preg_match(HELP_PRIVATE_KEY_PATTERN, $key)) $bad[] = 'looks private and must not be shown';
    if (strpos($source, "'$key'") === false && strpos($source, "\"$key\"") === false && !preg_match('~\b' . preg_quote($key, '~') . '\s*:~', $source)) $bad[] = 'is not read anywhere in the app';
    if (empty($rule['label']) || !$shownInSettings($key, (string)$rule['label'])) $bad[] = 'label "' . ($rule['label'] ?? '') . '" is not the label its Settings page shows';
    if (empty($rule['page']) || !preg_match("~key:\s*'" . preg_quote((string)$rule['page'], '~') . "'~", $settingsPages)) $bad[] = 'page "' . ($rule['page'] ?? '') . '" is not a Settings page';
    if (!in_array($rule['type'] ?? '', ['boolean', 'text'], true)) $bad[] = 'type must be boolean or text';
    if (($rule['type'] ?? '') === 'boolean' && !is_bool($rule['default'] ?? null)) $bad[] = 'default of a switch must be true or false';
    if (($rule['type'] ?? '') === 'text') $bad[] = 'a text setting prints its stored value to every reader: say in this test why this one may';
    return $bad;
};
foreach ($allow as $key => $rule) {
    $bad = $settingProblems((string)$key, $rule);
    $bad ? fail("help/data/settings.json: $key " . implode(', ', $bad)) : ok("setting $key");
}
$good = ['label' => 'Acclamations', 'page' => 'general', 'type' => 'boolean', 'default' => true, 'on' => 'printed', 'off' => 'not printed'];
$settingProblems('pdf_include_acclamations', $good) === [] ? ok('an entry that is right has no problems') : fail('a correct entry was reported');
foreach ([
    'a private key: a webhook'             => ['kantor_webhook', $good, 'looks private'],
    'a private key: a signature'           => ['admin_signature', $good, 'looks private'],
    'a private key: a password'            => ['mail_smtp_password', $good, 'looks private'],
    'a private key: an address'            => ['admin_email', $good, 'looks private'],
    'a private key: a key'                 => ['gen_ai_key', $good, 'looks private'],
    'a private key: a token'               => ['api_token', $good, 'looks private'],
    'a private key: a secret'              => ['client_secret', $good, 'looks private'],
    'a private key in capitals'            => ['Kantor_Webhook', $good, 'looks private'],
    'a setting the app does not read'      => ['zzz_not_a_setting', $good, 'is not read anywhere'],
    'the label of another switch'          => ['pdf_include_acclamations', ['label' => 'Choir anthem'] + $good, 'is not the label its Settings page shows'],
    'a label the Settings page does not show' => ['pdf_include_acclamations', ['label' => 'Acclamations in PDFs'] + $good, 'is not the label its Settings page shows'],
    'a page that is not a Settings page'   => ['pdf_include_acclamations', ['page' => 'nowhere'] + $good, 'is not a Settings page'],
    'a default that is not true or false'  => ['pdf_include_acclamations', ['default' => 'false'] + $good, 'default of a switch'],
    'a text setting'                       => ['pdf_include_acclamations', ['type' => 'text'] + $good, 'prints its stored value'],
] as $what => [$key, $rule, $says]) {
    $found = implode(', ', $settingProblems($key, $rule));
    strpos($found, $says) !== false ? ok("reported: $what") : fail("not reported: $what ($found)");
}
$allow ? ok(count($allow) . ' settings on the list') : fail('help/data/settings.json has no settings (missing or not valid JSON)');

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
