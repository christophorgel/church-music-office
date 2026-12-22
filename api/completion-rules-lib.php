<?php
/**
 * api/completion-rules-lib.php — Feld-Regeln je Kategorie + Vollstaendigkeit (Works.Completed).
 *
 * PHP-Spiegel von src/core/archive-completion/rules.js: dieselben Tabellen, dieselbe
 * Semantik. Beide laufen gegen dieselben Faelle (scripts/tests/fixtures/completion-rules-cases.json,
 * scripts/tests/test-completion-rules.php + .mjs); der PHP-Test vergleicht zusaetzlich die
 * Tabellen direkt mit der JS-Datei (per node). Wer hier etwas aendert, aendert rules.js mit.
 *
 * Reine Funktionen; $ctx = ['categories' => [...], 'parent' => ?row, 'children' => ?rows,
 * 'isCollection' => ?bool] — oder direkt das categories-Array. Kategorien-Zeilen tragen
 * 'id' oder 'CategoryID' und 'Category'.
 *
 * Getrennt von jedem Endpoint, damit CLI-testbar. crApplyLanguageDefault() ist der einzige
 * Helfer mit DB-Zugriff.
 */

const CR_REQUIRED_DEFAULT = ['Title', 'ComposerID', 'LanguageID', 'Voicing', 'Key', 'Difficulty'];

const CR_REQUIRED_BY_CATEGORY = [
    'piano'                      => ['Title', 'ComposerID'],
    'organ'                      => ['Title', 'ComposerID'],
    'organ +'                    => ['Title', 'ComposerID', 'Key', 'Difficulty', 'Instruments'],
    'piano +'                    => ['Title', 'ComposerID', 'Instruments'],
    'organ (4 hands & feet)'     => ['Title', 'ComposerID', 'Key', 'Difficulty'],
    'liturgy (alleluia verse)' => ['Title', 'ComposerID', 'LanguageID', 'Voicing', 'Key', 'Difficulty', 'AlleluiaRefrain'],
    // Ab 13.09.2026 schlankere Pflicht (siehe rules.js)
    'hymntune'                       => ['Title', 'ComposerID'],   // Tune freiwillig seit 08.10.2026
    'liturgy'                        => ['Title', 'ComposerID'],
    'liturgy (responsorial psalm)'   => ['Title', 'ComposerID', 'LanguageID', 'Voicing'],
    'liturgy (gregorian chant)'      => ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (alleluia (gregorian))' => ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (communion)'            => ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (gradual)'              => ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (introit)'              => ['Title', 'ComposerID', 'LanguageID'],
    'liturgy (offertory)'            => ['Title', 'ComposerID', 'LanguageID'],
    'orchestra'                      => ['Title', 'ComposerID'],
    'other'                          => ['Title', 'ComposerID'],
    'text'                           => ['Title', 'ComposerID'],
];

const CR_GREGORIAN_HIDDEN = ['Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'];

const CR_HIDDEN_BY_CATEGORY = [
    'piano'                          => ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'OneAndDone', 'ChoirAnthem'],
    'organ'                          => ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'Difficulty'],
    'liturgy (gregorian chant)'      => CR_GREGORIAN_HIDDEN,
    'liturgy (alleluia (gregorian))' => CR_GREGORIAN_HIDDEN,
    'liturgy (communion)'            => CR_GREGORIAN_HIDDEN,
    'liturgy (gradual)'              => CR_GREGORIAN_HIDDEN,
    'liturgy (introit)'              => CR_GREGORIAN_HIDDEN,
    'liturgy (offertory)'            => CR_GREGORIAN_HIDDEN,
    'organ +'                        => ['LanguageID', 'Voicing'],
    'organ (4 hands & feet)'         => ['LanguageID', 'Voicing'],
    'organ (hymn tune playing)'      => ['LanguageID', 'Voicing', 'RehearsalsNeeded', 'Difficulty', 'Duration'],
    'hymntune'                       => ['Voicing', 'Difficulty', 'Duration', 'RehearsalsNeeded'],   // 08.10.2026
];

const CR_INHERIT_FROM_PARENT = ['LanguageID', 'Voicing'];

/** Sprache, die eine Kategorie automatisch bekommt, wenn keine gesetzt ist (Name aus Tabelle Language). */
const CR_DEFAULT_LANGUAGE_BY_CATEGORY = [
    'liturgy (gregorian chant)' => 'Latin',
    'liturgy (alleluia (gregorian))' => 'Latin',
    'liturgy (communion)' => 'Latin',
    'liturgy (gradual)' => 'Latin',
    'liturgy (introit)' => 'Latin',
    'liturgy (offertory)' => 'Latin',
];

const CR_ALBUM_WIDE_BY_CATEGORY = [
    'organ +' => ['Instruments'],
    'piano +' => ['Instruments'],
];

const CR_OPTIONAL_DEFAULT = ['Duration', 'RehearsalsNeeded'];

const CR_OPTIONAL_BY_CATEGORY = [
    'organ +' => ['Duration', 'RehearsalsNeeded', 'Instruments', 'TunesID'],
    'organ'   => ['Duration', 'RehearsalsNeeded', 'TunesID'],
    'piano +' => ['Duration', 'Instruments'],
    'hymntune'  => ['LanguageID', 'Key', 'TunesID'],
    'liturgy'   => ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    'orchestra' => ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded', 'Instruments'],
    'other'     => ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    'text'      => ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded'],
    // Choral-Baende (Unterrubrik von Liturgy seit 21.09.2026): bewusst keine freiwilligen Felder
    'liturgy (gregorian chant)' => [],
];

const CR_ALBUM_CARD_REQUIRED = ['Title', 'ComposerID'];

const CR_INT_FIELDS = ['ComposerID', 'LanguageID', 'RehearsalsNeeded', 'AlleluiaRefrain', 'TunesID'];

/** Rubriken mit Unterrubriken — Spiegel von SUB_CATEGORY_PARENTS in src/core/archive-helpers.js. */
const CR_SUB_CATEGORY_PARENTS = ['Organ', 'Piano', 'Liturgy'];

/** Alle Tabellen (Schluessel wie RULE_TABLES in rules.js) — fuer den Paritaets-Test. */
function crRuleTables(): array {
    return [
        'REQUIRED_DEFAULT'       => CR_REQUIRED_DEFAULT,
        'REQUIRED_BY_CATEGORY'   => CR_REQUIRED_BY_CATEGORY,
        'HIDDEN_BY_CATEGORY'     => CR_HIDDEN_BY_CATEGORY,
        'INHERIT_FROM_PARENT'    => CR_INHERIT_FROM_PARENT,
        'ALBUM_WIDE_BY_CATEGORY' => CR_ALBUM_WIDE_BY_CATEGORY,
        'OPTIONAL_DEFAULT'       => CR_OPTIONAL_DEFAULT,
        'OPTIONAL_BY_CATEGORY'   => CR_OPTIONAL_BY_CATEGORY,
        'ALBUM_CARD_REQUIRED'    => CR_ALBUM_CARD_REQUIRED,
        'INT_FIELDS'             => CR_INT_FIELDS,
    ];
}

// ============================================================
// HELFER
// ============================================================

function crCats($ctx): array {
    if (is_array($ctx) && array_is_list($ctx)) return $ctx;
    return (is_array($ctx) && isset($ctx['categories']) && is_array($ctx['categories'])) ? $ctx['categories'] : [];
}

function crCategoryId(array $c) {
    return $c['CategoryID'] ?? $c['id'] ?? '';
}

/** Name der Rubrik (Spiegel von categoryParentName in archive-helpers.js). */
function crCategoryParentName(array $c): string {
    $cat = trim((string)($c['Category'] ?? ''));
    foreach (CR_SUB_CATEGORY_PARENTS as $parent) {
        $pl = mb_strlen($parent);
        if (mb_strlen($cat) <= $pl) continue;
        if (mb_strtolower(mb_substr($cat, 0, $pl)) !== mb_strtolower($parent)) continue;
        $rest = trim(mb_substr($cat, $pl));
        if (preg_match('/^[+(\[\-–:]/u', $rest)) return $parent;
    }
    return (string)($c['Category'] ?? '');
}

/** Regel-Schluessel: exakter Kategoriename, dann Rubrik (klein). Unbekannt → ['—']. */
function crCategoryRuleKeys(?array $work, $ctx): array {
    $id = $work['CategoryID'] ?? null;
    $cat = null;
    foreach (crCats($ctx) as $c) {
        if ((string)crCategoryId($c) === (string)$id) { $cat = $c; break; }
    }
    if ($cat === null) return ['—'];
    $exact  = mb_strtolower(trim((string)($cat['Category'] ?? '')));
    $parent = mb_strtolower(trim(crCategoryParentName($cat)));
    return $exact === $parent ? [$exact] : [$exact, $parent];
}

function crRuleFor(?array $work, array $table, $ctx): ?array {
    foreach (crCategoryRuleKeys($work, $ctx) as $k) {
        if (isset($table[$k]) && is_array($table[$k])) return $table[$k];
    }
    return null;
}

function crHiddenFields(?array $work, $ctx): array {
    return crRuleFor($work, CR_HIDDEN_BY_CATEGORY, $ctx) ?? [];
}

function crIsHidden(?array $work, string $field, $ctx): bool {
    return in_array($field, crHiddenFields($work, $ctx), true);
}

function crRequiredFields(?array $work, $ctx): array {
    $req = crRuleFor($work, CR_REQUIRED_BY_CATEGORY, $ctx) ?? CR_REQUIRED_DEFAULT;
    $hid = crHiddenFields($work, $ctx);
    return array_values(array_filter($req, fn($f) => !in_array($f, $hid, true)));
}

function crOptionalFields(?array $work, $ctx): array {
    $opt = crRuleFor($work, CR_OPTIONAL_BY_CATEGORY, $ctx) ?? CR_OPTIONAL_DEFAULT;
    $hid = crHiddenFields($work, $ctx);
    return array_values(array_filter($opt, fn($f) => !in_array($f, $hid, true)));
}

function crShowsField(?array $work, string $key, $ctx): bool {
    return in_array($key, crRequiredFields($work, $ctx), true) || in_array($key, crOptionalFields($work, $ctx), true);
}

function crAlbumWideFields(?array $work, $ctx): array {
    $list = crRuleFor($work, CR_ALBUM_WIDE_BY_CATEGORY, $ctx) ?? [];
    return array_values(array_filter($list, fn($f) => !crIsHidden($work, $f, $ctx)));
}

/** Gefuellt? null/''/Leerzeichen = leer; Duration 0 und AlleluiaRefrain 0 ebenso. */
function crFieldFilled(?array $work, string $field): bool {
    if (!$work || !array_key_exists($field, $work)) return false;
    $v = $work[$field];
    if ($v === null) return false;
    if (is_bool($v)) $v = $v ? 'true' : 'false';          // JS: String(false) === 'false'
    if (is_array($v)) $v = implode(',', $v);
    if (trim((string)$v) === '') return false;
    if (($field === 'Duration' || $field === 'AlleluiaRefrain') && is_numeric(trim((string)$v)) && (float)$v == 0) return false;
    return true;
}

function crIsAlbum(?array $work, $ctx): bool {
    if (!$work || !empty($work['ParentWorkID'])) return false;
    if ((int)($work['IsCollection'] ?? 0) === 1) return true;
    if (is_array($ctx) && !array_is_list($ctx)) {
        if (($ctx['isCollection'] ?? null) === true) return true;
        if (!empty($ctx['children']) && is_array($ctx['children'])) return true;
    }
    return false;
}

function crCardRequiredFields(?array $work, $ctx): array {
    $req = crRequiredFields($work, $ctx);
    if (!crIsAlbum($work, $ctx)) return $req;
    return array_values(array_filter($req, fn($f) => in_array($f, CR_ALBUM_CARD_REQUIRED, true)));
}

/** Fehlende Pflichtfelder — Semantik siehe missingRequired() in rules.js. */
function crMissingRequired(?array $work, $ctx): array {
    if (!$work) return [];
    $album  = crIsAlbum($work, $ctx);
    $fields = $album ? crCardRequiredFields($work, $ctx) : crRequiredFields($work, $ctx);
    $parent = (!$album && is_array($ctx) && !array_is_list($ctx)) ? ($ctx['parent'] ?? null) : null;
    return array_values(array_filter($fields, function ($f) use ($work, $parent) {
        if (crFieldFilled($work, $f)) return false;
        if ($parent && in_array($f, CR_INHERIT_FROM_PARENT, true) && crFieldFilled($parent, $f)) return false;
        return true;
    }));
}

function crIsComplete(?array $work, $ctx): bool {
    return count(crMissingRequired($work, $ctx)) === 0;
}

function crCompletedFlag(?array $work, $ctx): int {
    return crIsComplete($work, $ctx) ? 1 : 0;
}

/** Vorgabe-Sprache der Kategorie (z. B. 'Latin' fuer Gregorianik) oder null. */
function crDefaultLanguageName(?array $work, $ctx): ?string {
    foreach (crCategoryRuleKeys($work, $ctx) as $k) {
        if (isset(CR_DEFAULT_LANGUAGE_BY_CATEGORY[$k])) return CR_DEFAULT_LANGUAGE_BY_CATEGORY[$k];
    }
    return null;
}

/**
 * Leere Sprache mit der Kategorie-Vorgabe fuellen (nur im Array, schreibt nichts).
 * Gibt die Zeile mit gesetzter LanguageID zurueck — unveraendert, wenn nichts zu tun ist.
 */
function crApplyLanguageDefault(PDO $pdo, array $row): array {
    if (crFieldFilled($row, 'LanguageID') || empty($row['CategoryID'])) return $row;
    static $cats = null, $langIds = [];
    if ($cats === null) $cats = $pdo->query('SELECT id, Category FROM Category')->fetchAll(PDO::FETCH_ASSOC);
    $name = crDefaultLanguageName($row, ['categories' => $cats]);
    if ($name === null) return $row;
    if (!array_key_exists($name, $langIds)) {
        $st = $pdo->prepare('SELECT id FROM Language WHERE Language = ? LIMIT 1');
        $st->execute([$name]);
        $langIds[$name] = (int)($st->fetchColumn() ?: 0) ?: null;
    }
    if ($langIds[$name]) $row['LanguageID'] = $langIds[$name];
    return $row;
}

