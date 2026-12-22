<?php
/**
 * api/opus-lib.php — Opus / Werkverzeichnis: eine Schreibweise, und nie im Titel.
 * Gegenstueck im Browser: src/core/opus.js (gleiche Regeln — scripts/tests/test-opus.php
 * vergleicht beide ueber dieselben Faelle).
 *
 * Standard: „Op. 15 No. 7", „BWV 645", „BuxWV 161", „WoO 34 No. 6", „Hob. XVI:52".
 * Mehrere Nummern (zwei Werke in einem Eintrag): „Op. 34 / Op. 47".
 * Gesangbuchnummern u. ae. („GL 225", „EG 90") bleiben unangetastet.
 *
 *   opusNormalize($s)                         → String im Standard
 *   opusSplitTitle($title)                    → ['title' => …, 'opus' => …]
 *   opusMerge($current, $extracted)           → das genauere von beiden (Widerspruch: beide, „A / B")
 *   opusApplyToWorkFields(&$fields, $existing) → Schreibzugriff auf Works: Opus normalisieren und
 *                                               ein Opus im Titel ins Feld verschieben
 */

const OPUS_CATALOG = [
    'op' => 'Op.', 'opus' => 'Op.',
    'bwv' => 'BWV', 'buxwv' => 'BuxWV', 'hwv' => 'HWV', 'twv' => 'TWV', 'woo' => 'WoO', 'kv' => 'KV', 'rv' => 'RV',
    'hob' => 'Hob.', 'mwv' => 'MWV', 'swv' => 'SWV', 'fbwv' => 'FbWV', 'wab' => 'WAB', 'wq' => 'Wq.',
    'krebswv' => 'Krebs-WV',
];
const OPUS_CATALOG_RE = 'opus|op|buxwv|bwv|hwv|twv|woo|kv|rv|hob|mwv|swv|fbwv|wab|wq|krebs-?wv';
const OPUS_NUM = '\d+[a-z]?';
const OPUS_SUB = '(?:\s*(?:[,\/]|\s[-–])?\s*(?:(?:nr|no|number|nummer)\.?|#)\s*' . OPUS_NUM
               . '|\s*[,\/]\s*\d{1,3}[a-z]?(?![\d.]))';
// Weitere Nummer desselben Verzeichnisses: „Opus 35 und 87" / „BWV 645 & 646" — nur, wenn danach
// der Titel endet oder ein Trenner folgt („Op. 5 and 12 Variations": die 12 ist eine Anzahl).
const OPUS_AND = '\s*(?:und|and|&)\s*(' . OPUS_NUM . ')(?=\s*(?:$|[-–,;:)\/]))';
const OPUS_LIST_SEP = ' / ';

function opusCatalogPrefix(string $raw): string {
    return OPUS_CATALOG[str_replace('-', '', mb_strtolower($raw))] ?? $raw;
}

/** Frei stehende Nummern-Angaben: „Nr. 18" / „no 3" / „#3" → „No. 18". */
function opusNormalizeNo(string $s): string {
    $s = preg_replace('/(^|[\s,(])(?:nr|no|number|nummer)\.?\s*(\d)/iu', '$1No. $2', $s);
    return preg_replace('/(^|[\s,(])#\s*(\d)/u', '$1No. $2', $s);
}

/**
 * Nummernteil. „Nr"/„No"/„#" → „No." (ueberall). Komma/Schraegstrich: bei Op./WoO eine Unternummer
 * („Op. 15,7" → „Op. 15 No. 7"), bei Werkverzeichnissen Satz-/Teilnummer („BWV 552/1", „BWV 64,2" → „BWV 64/2").
 */
function opusNormalizeNumberPart(string $rest, string $pfx = ''): string {
    $r = trim($rest);
    $r = preg_replace('/^(' . OPUS_NUM . ')\s*(?:[,\/]|\s[-–])?\s*(?:(?:nr|no|number|nummer)\.?|#)\s*(' . OPUS_NUM . ')/iu', '$1 No. $2', $r);
    $r = preg_replace('/^(' . OPUS_NUM . ')\s*[,\/]\s*(\d{1,3}[a-z]?)(?![\d.])/iu',
        in_array($pfx, ['Op.', 'WoO'], true) ? '$1 No. $2' : '$1/$2', $r);
    return opusNormalizeNo($r);
}

function opusNormalizeOne(string $s): string {
    if (!preg_match('/^(' . OPUS_CATALOG_RE . ')(?![a-z])\.?\s*(.*)$/iu', $s, $m)) return opusNormalizeNo($s);
    $pfx  = opusCatalogPrefix($m[1]);
    $rest = opusNormalizeNumberPart($m[2], $pfx);
    return $rest !== '' ? "$pfx $rest" : $pfx;
}

function opusNormalize(?string $str): string {
    $s = trim((string)preg_replace('/\s+/u', ' ', (string)$str));
    if ($s === '') return '';
    // Liste nur trennen, wo nach dem „/" wieder ein Verzeichnis-Kuerzel kommt („Op. 15/7" bleibt eins)
    $parts = preg_split('/\s*\/\s*(?=(?:' . OPUS_CATALOG_RE . ')(?![a-z]))/iu', $s);
    $out = [];
    foreach ($parts as $p) { $n = opusNormalizeOne(trim($p)); if ($n !== '') $out[] = $n; }
    return implode(OPUS_LIST_SEP, $out);
}

/** Uebrig gebliebene Trenner / leere Klammern nach dem Herausloesen aufraeumen. */
function opusTidyTitle(string $rest): string {
    $rest = preg_replace('/\(\s*[,;:\-–]\s*/u', '(', $rest);
    $rest = preg_replace('/\s*[,;:\-–]\s*\)/u', ')', $rest);
    $rest = preg_replace('/\(\s*\)/u', ' ', $rest);
    $rest = preg_replace('/\s*,\s*(?=,)/u', '', $rest);
    $rest = preg_replace('/\s+([,;:])/u', '$1', $rest);
    $rest = preg_replace('/\s{2,}/u', ' ', $rest);
    return trim((string)preg_replace('/^[\s,;:\-–·]+|[\s,;:\-–·]+$/u', '', $rest));
}

/** Opus aus dem Titel loesen (alle Vorkommen). Bliebe vom Titel nichts, bleibt er stehen. */
function opusSplitTitle(?string $title): array {
    $t = (string)$title;
    $re = '/(^|[^A-Za-z])((' . OPUS_CATALOG_RE . ')(?![a-z])\.?\s*' . OPUS_NUM . OPUS_SUB . '?)(?:' . OPUS_AND . ')?/iu';
    $found = [];
    $rest = preg_replace_callback($re, function ($m) use (&$found) {
        $found[] = opusNormalize($m[2]);
        if (isset($m[4]) && $m[4] !== '') $found[] = opusCatalogPrefix($m[3]) . ' ' . $m[4];
        return $m[1] . ' ';
    }, $t);
    if (!$found) return ['title' => $t, 'opus' => ''];
    $opus = implode(OPUS_LIST_SEP, array_values(array_unique($found)));
    $cleaned = opusTidyTitle((string)$rest);
    if (mb_strlen((string)preg_replace('/[^\p{L}\p{N}]/u', '', $cleaned)) < 2) {
        return ['title' => (string)preg_replace('/^[\s,;:\-–·]+|[\s,;:\-–·]+$/u', '', $t), 'opus' => $opus];
    }
    return ['title' => $cleaned, 'opus' => $opus];
}

/** Das genauere gewinnt; widersprechen sie sich, bleiben beide stehen („Op. 12 / Op. 13"). */
/** Anzeige wie in der Archivliste: „BWV 552, Titel" — nur, wenn das Opus nicht ohnehin im Titel steht. */
function opusDisplayTitle(?string $opus, ?string $title): string {
    $o = trim((string)$opus); $t = trim((string)$title);
    if ($o === '' || mb_stripos($t, $o) !== false) return $t;
    return $t === '' ? $o : "$o, $t";
}

function opusMerge(?string $current, ?string $extracted): string {
    $cur = opusNormalize($current);
    $ext = opusNormalize($extracted);
    if ($cur === '') return $ext;
    if ($ext === '' || $cur === $ext) return $cur;
    $lc = mb_strtolower($cur); $le = mb_strtolower($ext);
    if (str_starts_with($le, $lc . ' ')) return $ext;
    if (str_starts_with($lc, $le . ' ') || in_array($le, explode(OPUS_LIST_SEP, $lc), true)) return $cur;
    return $cur . OPUS_LIST_SEP . $ext;
}

/**
 * Fuer jeden Schreibzugriff auf Works: Opus in den Standard bringen und ein Opus im Titel
 * herausloesen („Opus im Titel ist verboten"). $existingOpus = gespeicherter Wert (bei Update),
 * wird nur gebraucht, wenn der Titel ein Opus traegt und der Schreibzugriff selbst keins mitbringt.
 * @param callable|null $existingOpus  fn(): ?string — lazy, nur bei Bedarf gelesen
 */
function opusApplyToWorkFields(array &$fields, ?callable $existingOpus = null): void {
    if (array_key_exists('Opus', $fields) && $fields['Opus'] !== null) {
        $n = opusNormalize((string)$fields['Opus']);
        $fields['Opus'] = $n === '' ? null : $n;
    }
    if (!array_key_exists('Title', $fields) || !is_string($fields['Title'])) return;
    $split = opusSplitTitle($fields['Title']);
    if ($split['opus'] === '') return;
    $fields['Title'] = $split['title'];
    $current = array_key_exists('Opus', $fields) ? (string)($fields['Opus'] ?? '')
             : ($existingOpus ? (string)($existingOpus() ?? '') : '');
    $fields['Opus'] = opusMerge($current, $split['opus']);
}
