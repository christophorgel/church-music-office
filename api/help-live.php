<?php
/**
 * api/help-live.php: the parts of a manual page that are filled in for this church.
 *
 * A page of the user manual (help/content/) can carry short codes:
 *
 *   {{church}}                          the name of the church
 *   {{setting:pdf_include_acclamations}} the current value of a setting, as a word ("included")
 *   {{list:file-types}}                 the file types this church has set up
 *   {{list:service-types}}              its kinds of services
 *   {{list:archive-categories}}         the categories of its music archive
 *   {{list:upload-types}}               which file types each archive category accepts
 *   {{list:dialog-fields:mass}}         the sections and fields of a dialog as laid out here
 *   {{ui:Sign Out}}                     the name of a button or field, exactly as on screen
 *
 * helpExpand() fills them in AFTER Markdown became HTML, and escapes every value it puts in, so
 * a setting can never bring markup into a page. What it puts in is not read again: a value that
 * looks like a short code stays the text it is. Headings take no short codes (their text is also
 * the table of contents and the search index), nor do `title` and `summary`. Only settings on the list in
 * help/data/settings.json are ever shown. When the database cannot be read the page still
 * renders: the spot says so and the text around it stays.
 *
 * {{ui:…}} prints its text as it is. scripts/tests/test-help-references.php checks that the
 * label still occurs in the source of the app, so a renamed button is noticed.
 *
 * Functions and constants only, no output when included. The database is opened on first use, not before.
 */

require_once __DIR__ . '/help-lib.php';

/* One short code, without delimiters, so that it can be part of a longer pattern. Group 1 is the
   name, group 2 what follows the colon. */
const HELP_SHORTCODE = '\{\{(church|setting|list|ui)(?::([^{}]*))?\}\}';
const HELP_SHORTCODE_PATTERN = '~' . HELP_SHORTCODE . '~';
/* Code in rendered HTML, where a short code stays as written: a block (fenced or indented) and a
   code span. The one capture group is the code. */
const HELP_CODE_PATTERN = '~(<pre>.*?</pre>|<code>.*?</code>)~s';
/* A setting key that names something private. Nothing like it belongs on the list of settings a
   page may show (checked by scripts/tests/test-help-references.php). */
const HELP_PRIVATE_KEY_PATTERN = '~webhook|secret|token|password|signature|email|key~i';
const HELP_LISTS = ['file-types', 'service-types', 'archive-categories', 'upload-types', 'dialog-fields'];
const HELP_LIVE_MISSING = 'not available right now';
const HELP_LIVE_LISTS_MISSING = 'Current church settings are unavailable';

/** Every short code of a Markdown text: [['setting', 'pdf_include_acclamations'], ['list', 'dialog-fields:mass'], …]. */
function helpShortcodes(string $markdown): array {
    preg_match_all(HELP_SHORTCODE_PATTERN, $markdown, $m, PREG_SET_ORDER);
    return array_map(fn($s) => [$s[1], trim($s[2] ?? '')], $m);
}

/** The settings a page may show: key → ['label', 'page', 'type', 'default', 'on', 'off']. */
function helpSettingsAllowlist(?string $file = null): array {
    static $lists = [];
    $file = $file ?? dirname(__DIR__) . '/help/data/settings.json';
    if (!isset($lists[$file])) {
        $data = json_decode((string)@file_get_contents($file), true);
        $lists[$file] = is_array($data['settings'] ?? null) ? $data['settings'] : [];
    }
    return $lists[$file];
}

/** A setting as the manual prints it. $raw null = nothing saved, the default applies. */
function helpFormatSetting(array $rule, ?string $raw): string {
    if (($rule['type'] ?? 'text') === 'boolean') {
        $on = $raw === null || trim($raw) === ''
            ? !empty($rule['default'])
            : in_array(strtolower(trim($raw)), ['true', '1', 'yes', 'ja'], true);
        return (string)($on ? ($rule['on'] ?? 'on') : ($rule['off'] ?? 'off'));
    }
    $value = $raw !== null && trim($raw) !== '' ? trim($raw) : (string)($rule['default'] ?? '');
    return $value !== '' ? $value : 'not set';
}

/* The label src/core/ModalLayoutRenderer.js (generateFieldHtml) writes for a field type of the
   archive dialogs, which carry no label of their own in the layout: [label, true] when the
   renderer prints `field.label || label`, [label, false] when it always prints its own, null for
   what is not a field (a divider). scripts/tests/test-help-dialog-fields.php compares this with
   the renderer. */
const HELP_ARCHIVE_FIELD_LABELS = [
    'archive-title'             => ['Title', false],
    'archive-opus'              => ['Opus / Catalog No.', false],
    'archive-composer'          => ['Composer', false],
    'archive-key'               => ['Key', false],
    'archive-digital'           => ['Format', false],
    'archive-dismissal'         => ['Dismissal', true],   // OLQA: CLOW and OCIA marks of a Liturgy piece
    'archive-mass-part'         => ['Mass Part', false],
    'archive-difficulty'        => ['Difficulty', false],
    'archive-duration'          => ['Duration', false],
    'archive-rehearsals-needed' => ['Rehearsals needed', false],
    'archive-hymnal'            => ['Hymnal', false],
    'archive-hymnal-number'     => ['Number', false],
    'archive-tune'              => ['Tune Name', false],
    'archive-language'          => ['Language', false],
    'archive-tune-picker'       => ['Hymn Tune — search by hymn or tune name', false],
    'archive-tune-organ-works'  => ['Organ Works on this Tune', true],
    'archive-instruments-text'  => ['Instruments', false],
    'archive-instrumentation'   => ['Instrumentation', true],   // OLQA: "Voicing" in the choir layout
    'archive-jahreskreis'       => ['Lectionary Cycle', true],
    'archive-divider'           => null,
    'archive-verses'            => ['Verses', true],   // a divider with this caption over the editor of the verses
    'archive-alleluia-refrain'  => ['Alleluia Refrain', true],
];
/* The dialog of an archive category whose row names none (Category.Modal), by the id of the
   category: ARCHIVE_LAYOUT_FALLBACK and getArchiveLayoutName() in modules/Archive/Archive.js,
   compared by scripts/tests/test-help-live.php. */
const HELP_ARCHIVE_LAYOUT_FALLBACK = [
    '1' => 'archive-choir', '2' => 'archive-organ', '3' => 'archive-orchestra', '4' => 'archive-hymn',
    '5' => 'archive-psalm', '6' => 'archive-liturgy', '8' => 'archive-instruments', '9' => 'archive-alleluia',
    '12' => 'archive-organ', '13' => 'archive-organ-plus',
];
const HELP_ARCHIVE_LAYOUT_DEFAULT = 'archive-hymn';
/* Field types of a service dialog that are not fields: a button, an empty space. */
const HELP_NOT_FIELDS = ['behavior-button', 'spacer'];
/* The sidebar "Readings" that generateReadingsHtml() writes when a layout has the behavior
   readings-section: its own fields, each left out by the flag of sec_readings named here. */
const HELP_READINGS_TITLE = 'Readings';
const HELP_READINGS_FIELDS = [
    ['1st Reading', null], ['Psalm Text', 'hidePsalmText'], ['2nd Reading', 'hideSecondReading'],
    ['Gospel', null], ['Gospel Verse', 'hideGospelVerse'], ['Reading Number', 'hideReadingNumber'], ['AI Overview', null],
];

/**
 * The parts and fields of a dialog as src/core/ModalLayoutRenderer.js lays them out:
 * [['name' => section title or '', 'items' => [labels]], …].
 * An archive dialog shows the fields of its first section only, without a title. A service
 * dialog shows its sections; sec_readings is not one of them but the sidebar "Readings", and
 * only when the layout has the behavior readings-section.
 */
function helpDialogFields(array $layout): array {
    $text = fn($v): string => is_string($v) ? trim($v) : '';
    $labelsOf = function (array $fields) use ($text): array {
        $labels = [];
        foreach ($fields as $field) {
            if (!is_array($field)) continue;
            $type = $text($field['type'] ?? '');
            $own = $text($field['label'] ?? null);
            if (array_key_exists($type, HELP_ARCHIVE_FIELD_LABELS)) {
                $rule = HELP_ARCHIVE_FIELD_LABELS[$type];
                $label = $rule === null ? '' : ($rule[1] && $own !== '' ? $own : $rule[0]);
            } elseif (in_array($type, HELP_NOT_FIELDS, true)) {
                $label = '';
            } elseif ($type === 'dismissal') {
                $label = $own !== '' ? $own : (($field['dismissalKind'] ?? '') === 'ocia' ? 'OCIA Dismissal' : "Children's Dismissal");
            } else {
                $label = $own;
            }
            if ($label !== '' && !in_array($label, $labels, true)) $labels[] = $label;
        }
        return $labels;
    };
    $sections = array_values(array_filter((array)($layout['sections'] ?? []), 'is_array'));

    if (($layout['mode'] ?? '') === 'archive') {
        /* generateArchiveDialogHtml(): the fields in rows (by `row`, inside a row of several
           columns by `columnInRow`), then those placed after the hymnals, then the right column. */
        $fields = array_values(array_filter((array)($sections[0]['fields'] ?? []), 'is_array'));
        $place = fn(array $f): array => [
            ['after-editions' => 1, 'right' => 2][$f['position'] ?? ''] ?? 0,
            (float)($f['row'] ?? 0),
            ($f['rowColumns'] ?? 1) > 1 ? (float)($f['columnInRow'] ?? 0) : 0,
        ];
        usort($fields, fn($a, $b) => $place($a) <=> $place($b));
        $labels = $labelsOf($fields);
        return $labels ? [['name' => '', 'items' => $labels]] : [];
    }

    $rows = [];
    $readings = null;
    foreach ($sections as $section) {
        if (($section['id'] ?? '') === 'sec_readings') { $readings = $section; continue; }
        $labels = $labelsOf((array)($section['fields'] ?? []));
        if ($labels) $rows[] = ['name' => $text($section['title'] ?? null), 'items' => $labels];
    }
    $behaviors = array_map(fn($b) => is_array($b) ? ($b['name'] ?? '') : $b, (array)($layout['behaviors'] ?? []));
    if (in_array('readings-section', $behaviors, true)) {
        $readings = $readings ?? [];
        $labels = [];
        if (empty($readings['hideLectionary'])) {
            foreach (HELP_READINGS_FIELDS as [$label, $flag]) {
                if ($flag === null || empty($readings[$flag])) $labels[] = $label;
            }
        }
        foreach ($labelsOf((array)($readings['fields'] ?? [])) as $label) {
            if (!in_array($label, $labels, true)) $labels[] = $label;
        }
        if ($labels) $rows[] = ['name' => HELP_READINGS_TITLE, 'items' => $labels];
    }
    return $rows;
}

/**
 * Where the values come from, for this instance. Each entry is a function, and nothing is read
 * before a page asks for it:
 *   'church'  fn(): string
 *   'setting' fn(string $key): ?array   ['value' => ?string] (null inside = nothing saved); null = could not be read
 *   'list'    fn(string $name, string $arg): ?array   rows; [] = nothing set up; null = could not be read
 * Rows are strings, or for upload-types and dialog-fields ['name' => …, 'items' => [strings]].
 */
function helpLiveData(?string $layoutsDir = null): array {
    $layoutsDir = $layoutsDir ?? dirname(__DIR__) . '/layouts';
    $pdo = function () {
        static $db = false;
        if ($db === false) {
            try {
                require_once __DIR__ . '/db.php';
                $db = getDB();
            } catch (\Throwable $e) {
                error_log('[help] database unavailable: ' . $e->getMessage());
                $db = null;
            }
        }
        return $db;
    };
    $column = function (string $sql) use ($pdo): ?array {
        $db = $pdo();
        if (!$db) return null;
        try {
            return array_values(array_filter(array_map(fn($v) => trim((string)$v), $db->query($sql)->fetchAll(PDO::FETCH_COLUMN)), fn($v) => $v !== ''));
        } catch (\Throwable $e) {
            error_log('[help] ' . $e->getMessage());
            return null;
        }
    };
    $layout = function (string $name) use ($layoutsDir): ?array {
        if (!preg_match('~^[a-z0-9_-]+$~i', $name)) return null;   // a layout name, never a path
        $data = json_decode((string)@file_get_contents("$layoutsDir/$name.json"), true);
        return is_array($data) ? $data : null;
    };

    return [
        'church' => function (): string {
            require_once __DIR__ . '/env-loader.php';
            return (string)church_identity()['name'];
        },
        'setting' => function (string $key) use ($pdo): ?array {
            static $rows = null;   // every allowed setting in one query, on first use; false = could not be read
            if ($rows === null) {
                $db = $pdo();
                $keys = array_keys(helpSettingsAllowlist());
                if (!$db) $rows = false;
                elseif (!$keys) $rows = [];
                else {
                    try {
                        $st = $db->prepare('SELECT `Key`, `Value` FROM AppConfig WHERE `Key` IN (' . implode(',', array_fill(0, count($keys), '?')) . ')');
                        $st->execute($keys);
                        $rows = $st->fetchAll(PDO::FETCH_KEY_PAIR);
                    } catch (\Throwable $e) {
                        error_log('[help] ' . $e->getMessage());
                        $rows = false;
                    }
                }
            }
            if ($rows === false) return null;
            return ['value' => array_key_exists($key, $rows) ? (string)$rows[$key] : null];
        },
        'list' => function (string $name, string $arg) use ($pdo, $column, $layout): ?array {
            switch ($name) {
                case 'file-types':         return $column('SELECT `Type` FROM FileTypes ORDER BY `sequence` IS NULL, `sequence`, id');
                case 'service-types':      return $column('SELECT `Service` FROM ServiceTypes ORDER BY `sequence` IS NULL, `sequence`, id');
                case 'archive-categories': return $column('SELECT `Category` FROM Category ORDER BY `sequence` IS NULL, `sequence`, id');
                case 'upload-types': {
                    /* The categories as archive-categories lists them. A piece of a category opens
                       the dialog its row names in Modal (Settings > Archive Types), or without one
                       the layout modules/Archive/Archive.js picks by its id. The upload of that
                       dialog is the behavior archive-documents (src/core/behaviors/archive.js): it
                       offers the types of its params, else those of the layout, and with none
                       every file type. A category whose dialog has no upload is left out. */
                    $db = $pdo();
                    if (!$db) return null;
                    try {
                        $categories = $db->query('SELECT id, `Category`, `Modal` FROM Category ORDER BY `sequence` IS NULL, `sequence`, id')->fetchAll(PDO::FETCH_ASSOC);
                    } catch (\Throwable $e) {
                        error_log('[help] ' . $e->getMessage());
                        return null;
                    }
                    $rows = [];
                    foreach ($categories as $category) {
                        $name = trim((string)$category['Category']);
                        if ($name === '') continue;
                        $modal = trim((string)$category['Modal']);
                        $l = $layout($modal !== '' ? $modal : (HELP_ARCHIVE_LAYOUT_FALLBACK[(string)$category['id']] ?? HELP_ARCHIVE_LAYOUT_DEFAULT));
                        $upload = null;
                        foreach ((array)($l['behaviors'] ?? []) as $b) {
                            if ((is_array($b) ? ($b['name'] ?? '') : $b) === 'archive-documents') { $upload = is_array($b) ? (array)($b['params'] ?? []) : []; break; }
                        }
                        if ($upload === null) continue;
                        $allowed = is_array($upload['allowedFileTypes'] ?? null) ? $upload['allowedFileTypes'] : (array)($l['allowedFileTypes'] ?? []);
                        $items = array_values(array_unique(array_filter(array_map(fn($t) => is_string($t) ? trim($t) : '', $allowed), fn($t) => $t !== '')));
                        if (!$items) {
                            $items = $column('SELECT `Type` FROM FileTypes ORDER BY `sequence` IS NULL, `sequence`, id');
                            if ($items === null) return null;
                        }
                        $rows[] = ['name' => $name, 'items' => $items];
                    }
                    return $rows;
                }
                case 'dialog-fields': {
                    $l = $layout($arg);
                    return $l ? helpDialogFields($l) : [];
                }
            }
            return null;
        },
    ];
}

/**
 * One short code as text, for the manual and for the assistant alike.
 * @return array{kind: string, text?: string, rows?: array, title?: string}
 *   kind: 'text' (plain words), 'ui', 'missing' (could not be read), 'empty' (nothing set up),
 *         'rows' (a list), 'unknown' (not a short code the manual knows: prints nothing)
 */
function helpResolveShortcode(string $name, string $arg, array $live): array {
    try {
        switch ($name) {
            case 'church':
                return ['kind' => 'text', 'text' => ($live['church'])()];
            case 'ui':
                return $arg === '' ? ['kind' => 'unknown'] : ['kind' => 'ui', 'text' => $arg];
            case 'setting': {
                $rule = helpSettingsAllowlist()[$arg] ?? null;
                if (!$rule) return ['kind' => 'unknown'];
                $found = ($live['setting'])($arg);
                if ($found === null) return ['kind' => 'missing', 'text' => HELP_LIVE_MISSING];
                return ['kind' => 'text', 'text' => helpFormatSetting($rule, $found['value']),
                        'title' => 'Current setting at ' . ($live['church'])() . ': ' . ($rule['label'] ?? $arg)];
            }
            case 'list': {
                [$list, $of] = array_pad(explode(':', $arg, 2), 2, '');
                if (!in_array($list, HELP_LISTS, true)) return ['kind' => 'unknown'];
                $rows = ($live['list'])($list, $of);
                if ($rows === null) return ['kind' => 'missing', 'text' => HELP_LIVE_LISTS_MISSING];
                if (!$rows) {
                    return ['kind' => 'empty', 'text' => $list === 'dialog-fields'
                        ? 'This form is not set up at your church.'
                        : 'Nothing is set up here yet.'];
                }
                return ['kind' => 'rows', 'rows' => $rows];
            }
        }
    } catch (\Throwable $e) {
        error_log('[help] short code ' . $name . ': ' . $e->getMessage());
        return ['kind' => 'missing', 'text' => $name === 'list' ? HELP_LIVE_LISTS_MISSING : HELP_LIVE_MISSING];
    }
    return ['kind' => 'unknown'];
}

/**
 * The entries of a list as words: 'Melody, Octavo', or with $withItems 'Hymn: Melody, Octavo;
 * Psalm: Cantor'. A list with parts is otherwise the names of its parts; a part without a name
 * is its entries, so that it does not print as nothing.
 */
function helpRowsAsWords(array $rows, bool $withItems): string {
    if (!$rows || !is_array($rows[0])) return implode(', ', $rows);
    if (!$withItems) {
        return implode(', ', array_filter(array_map(fn($row) => $row['name'] !== '' ? $row['name'] : implode(', ', $row['items']), $rows), fn($w) => $w !== ''));
    }
    return implode('; ', array_filter(array_map(fn($row) => ($row['name'] !== '' && $row['items'] ? $row['name'] . ': ' : $row['name']) . implode(', ', $row['items']), $rows), fn($w) => $w !== ''));
}

/**
 * Fill the short codes of rendered HTML in. Text inside code is left as written.
 * A list that stands alone in a paragraph becomes a list (or a table); inside a sentence it
 * becomes its entries with commas (for a list with parts: the names of the parts). Inside a tag
 * (the alt text of a picture, the title of a link) a short code becomes its plain words, and in
 * the address of a link or picture it becomes nothing: the Markdown renderer has checked that
 * address already, and a value must not change it afterwards.
 */
function helpExpand(string $html, array $live): string {
    if (strpos($html, '{{') === false) return $html;
    $h = fn(string $s): string => htmlspecialchars($s, ENT_QUOTES);

    $words = function (array $r) use ($h): string {
        if ($r['kind'] === 'unknown') return '';
        return $h($r['kind'] === 'rows' ? helpRowsAsWords($r['rows'], false) : $r['text']);
    };
    $inline = function (array $r) use ($h, $words): string {
        switch ($r['kind']) {
            case 'ui':      return '<strong class="help-ui">' . $h($r['text']) . '</strong>';
            case 'text':    return isset($r['title'])
                                ? '<strong class="help-live" title="' . $h($r['title']) . '">' . $h($r['text']) . '</strong>'
                                : $h($r['text']);
            case 'missing': return '<span class="help-live is-missing">' . $h($r['text']) . '</span>';
            case 'empty':   return '<span class="help-live is-empty">' . $h($r['text']) . '</span>';
        }
        return $words($r);
    };
    $block = function (array $r) use ($h, $inline): string {
        if ($r['kind'] !== 'rows') return '<p>' . $inline($r) . '</p>';
        $list = fn(array $items) => '<ul class="help-live-list">' . implode('', array_map(fn($item) => '<li>' . $h($item) . '</li>', $items)) . '</ul>';
        if (!is_array($r['rows'][0])) return $list($r['rows']);
        // Parts without a name (the one part of an archive dialog) are a list of their entries.
        if (!array_filter($r['rows'], fn($row) => $row['name'] !== '')) return $list(array_merge(...array_column($r['rows'], 'items')));
        $out = '<div class="help-table"><table class="help-live-table"><tbody>';
        foreach ($r['rows'] as $row) {
            $out .= '<tr>' . ($row['name'] !== '' ? '<th scope="row">' . $h($row['name']) . '</th>' : '<td></td>')
                . '<td>' . $h(implode(', ', $row['items'])) . '</td></tr>';
        }
        return $out . '</tbody></table></div>';
    };
    // What the page wrote reached us HTML-escaped; names and keys are compared as plain text.
    $resolve = fn(string $name, string $arg) => helpResolveShortcode($name, trim(html_entity_decode($arg, ENT_QUOTES)), $live);

    /* One pass, so that nothing put in is looked at again. Three things are found, in this order:
       a short code that is a paragraph of its own (groups 1, 2), a tag (3), a short code in
       running text (4, 5). Parsedown escapes < and > in text and in attribute values, so "<…>"
       is always a real tag. */
    $pattern = '~<p>\s*' . HELP_SHORTCODE . '\s*</p>|(<[^>]+>)|' . HELP_SHORTCODE . '~';
    $parts = preg_split(HELP_CODE_PATTERN, $html, -1, PREG_SPLIT_DELIM_CAPTURE);
    foreach ($parts as $i => $part) {
        if ($i % 2 === 1) continue;   // code
        $parts[$i] = preg_replace_callback($pattern, function ($m) use ($block, $inline, $words, $resolve) {
            if (($m[3] ?? '') !== '') {
                $pieces = preg_split('~((?:href|src)="[^"]*")~', $m[3], -1, PREG_SPLIT_DELIM_CAPTURE);
                foreach ($pieces as $n => $piece) {
                    $pieces[$n] = preg_replace_callback(HELP_SHORTCODE_PATTERN, fn($t) => $n % 2 ? '' : $words($resolve($t[1], $t[2] ?? '')), $piece);
                }
                return implode('', $pieces);
            }
            return ($m[1] ?? '') !== '' ? $block($resolve($m[1], $m[2] ?? '')) : $inline($resolve($m[4], $m[5] ?? ''));
        }, (string)$part);
    }
    return implode('', $parts);
}

/**
 * The short codes of a Markdown text filled in as plain words, for the app's assistant. Code is
 * left as written, as on the page. A value of the church is put in as words only: line breaks
 * become spaces and what Markdown would read as structure is escaped, so that the name of a file
 * type cannot pose as a heading, a link or a new paragraph of the manual.
 */
function helpExpandText(string $markdown, array $live): string {
    if (strpos($markdown, '{{') === false) return $markdown;
    /* $lineStart: nothing but list or quote markers stands before the value on its line, so what
       only means something there (a heading, a list, a rule) is escaped too. */
    $plain = function (string $s, bool $lineStart): string {
        $s = addcslashes(trim((string)preg_replace('~\s+~u', ' ', $s)), '\\`*[]<>|~');
        $s = (string)preg_replace('~(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])~', '\\_', $s);   // Alto_1 stays as it is
        $s = (string)preg_replace('~\b([a-z][a-z0-9+.-]*):(?=//)~i', '$1\\:', $s);     // no address becomes a link
        if (!$lineStart) return $s;
        $s = (string)preg_replace('~^(\d+)([.)])~', '$1\\\\$2', $s);                    // 1\. Advent
        return preg_match('~^[-+=#]~', $s) ? '\\' . $s : $s;
    };
    preg_match_all(HELP_SHORTCODE_PATTERN, $markdown, $found, PREG_SET_ORDER | PREG_OFFSET_CAPTURE);
    $inCode = helpShortcodesInCode($markdown, $found);
    $out = '';
    $at = 0;
    foreach ($found as $n => $m) {
        $out .= substr($markdown, $at, $m[0][1] - $at);
        $at = $m[0][1] + strlen($m[0][0]);
        if (isset($inCode[$n])) { $out .= $m[0][0]; continue; }
        $line = substr($out, (int)strrpos("\n" . $out, "\n"));   // the line as filled in so far
        $lineStart = (bool)preg_match('~^\s*(?:(?:[-+*>]|\d+[.)])\s+)*$~', $line);
        $r = helpResolveShortcode($m[1][0], trim($m[2][0] ?? ''), $live);
        switch ($r['kind']) {
            case 'ui':      $out .= '**' . $r['text'] . '**'; break;
            case 'rows':    $out .= $plain(helpRowsAsWords($r['rows'], true), $lineStart); break;
            case 'unknown': break;
            default:        $out .= $plain($r['text'], $lineStart);
        }
    }
    return $out . substr($markdown, $at);
}

/**
 * The short codes of $found (preg_match_all of HELP_SHORTCODE_PATTERN on $markdown, with
 * offsets) that stand in code as the manual renders the text: a fenced or indented block, or a
 * code span. The text goes through helpRender() with each short code replaced by a marker, and a
 * marker that comes out inside code is code, so the assistant and the page cannot disagree.
 * @return array<int, true> keyed by the index into $found
 */
function helpShortcodesInCode(string $markdown, array $found): array {
    if (!$found) return [];
    $mark = 'helpcode' . bin2hex(random_bytes(6)) . 'n';
    $marked = '';
    $at = 0;
    foreach ($found as $n => $m) {
        $marked .= substr($markdown, $at, $m[0][1] - $at) . $mark . $n . 'x';
        $at = $m[0][1] + strlen($m[0][0]);
    }
    $marked .= substr($markdown, $at);
    $inCode = [];
    $parts = preg_split(HELP_CODE_PATTERN, helpRender($marked)['html'], -1, PREG_SPLIT_DELIM_CAPTURE);
    foreach ($parts as $i => $part) {
        if ($i % 2 === 0 || !preg_match_all('~' . $mark . '(\d+)x~', $part, $marks)) continue;
        foreach ($marks[1] as $n) $inCode[(int)$n] = true;
    }
    return $inCode;
}

/** helpRender() with the short codes filled in: what the manual and the app show. */
function helpRenderLive(string $markdown, ?array $live = null): array {
    $rendered = helpRender($markdown);
    $rendered['html'] = helpExpand($rendered['html'], $live ?? helpLiveData());
    return $rendered;
}
