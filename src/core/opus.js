/**
 * /src/core/opus.js — Opus / Werkverzeichnis: eine Schreibweise, und nie im Titel.
 * Gegenstueck auf dem Server: api/opus-lib.php (gleiche Regeln — scripts/tests/test-opus.php
 * vergleicht beide ueber dieselben Faelle).
 *
 * Standard:   „Op. 15 No. 7", „BWV 645", „BuxWV 161", „WoO 34 No. 6", „Hob. XVI:52"
 *   - op / Op / opus / Opus            → „Op."
 *   - Nr / Nr. / No / No. / Number / # → „No."
 *   - „Op. 15,7" / „Op. 15/7" / „Op. 49 - No. 5" → „Op. 15 No. 7" …
 *   - Kuerzel der Werkverzeichnisse in ihrer ueblichen Schreibweise (BWV, BuxWV, HWV, KV …)
 *   - mehrere Nummern (zwei Werke in einem Eintrag): „Op. 34 / Op. 47"
 *   - alles andere (z. B. Gesangbuchnummern „GL 225", „EG 90") bleibt wie es ist
 *
 * API:
 *   normalizeOpus(str)            → String im Standard ('' bei leer)
 *   splitOpusFromTitle(title)     → { title, opus }  (opus normalisiert, '' wenn keins im Titel)
 *   mergeOpus(current, extracted) → welches Opus gilt, wenn Feld und Titel beide eins haben
 */

// Kuerzel → Standardschreibweise. Nur eindeutige, mehrbuchstabige Verzeichnisse (kein „K."/„D."/„S.",
// die in Titeln auch anderes bedeuten).
const CATALOG = {
    op: 'Op.', opus: 'Op.',
    bwv: 'BWV', buxwv: 'BuxWV', hwv: 'HWV', twv: 'TWV', woo: 'WoO', kv: 'KV', rv: 'RV',
    hob: 'Hob.', mwv: 'MWV', swv: 'SWV', fbwv: 'FbWV', wab: 'WAB', wq: 'Wq.', krebswv: 'Krebs-WV',
};
const CATALOG_RE = 'opus|op|buxwv|bwv|hwv|twv|woo|kv|rv|hob|mwv|swv|fbwv|wab|wq|krebs-?wv';
const NUM = '\\d+[a-z]?';
// Unternummer: „No. 5" / „Nr 5" / „#5" (mit optionalem Trenner davor) ODER „,7" / „/7" (hoechstens
// dreistellig — „Op. 162, 1890" ist eine Jahreszahl, keine Nummer).
const SUB = `(?:\\s*(?:[,/]|\\s[-–])?\\s*(?:(?:nr|no|number|nummer)\\.?|#)\\s*${NUM}|\\s*[,/]\\s*\\d{1,3}[a-z]?(?![\\d.]))`;
// Weitere Nummer desselben Verzeichnisses: „Opus 35 und 87" / „BWV 645 & 646" — nur, wenn danach
// der Titel endet oder ein Trenner folgt („Op. 5 and 12 Variations": die 12 ist eine Anzahl).
const AND = `\\s*(?:und|and|&)\\s*(${NUM})(?=\\s*(?:$|[-–,;:)/]))`;
const LIST_SEP = ' / ';

const catalogPrefix = (raw) => CATALOG[raw.toLowerCase().replace('-', '')] || raw;

/**
 * Nummernteil vereinheitlichen. Ausdruecklich „Nr"/„No"/„#" → „No." (ueberall). Komma/Schraegstrich:
 * bei Op./WoO eine Unternummer („Op. 15,7" → „Op. 15 No. 7"), bei den Werkverzeichnissen die
 * uebliche Satz-/Teilnummer mit Schraegstrich („BWV 552/1", „BWV 64,2" → „BWV 64/2").
 */
function normalizeNumberPart(rest, pfx) {
    let r = rest.trim();
    r = r.replace(new RegExp(`^(${NUM})\\s*(?:[,/]|\\s[-–])?\\s*(?:(?:nr|no|number|nummer)\\.?|#)\\s*(${NUM})`, 'i'), '$1 No. $2');
    const sub = new RegExp(`^(${NUM})\\s*[,/]\\s*(\\d{1,3}[a-z]?)(?![\\d.])`, 'i');
    r = r.replace(sub, (pfx === 'Op.' || pfx === 'WoO') ? '$1 No. $2' : '$1/$2');
    return normalizeNo(r);
}

/** Frei stehende Nummern-Angaben: „Nr. 18" / „no 3" / „#3" → „No. 18". */
function normalizeNo(s) {
    return s.replace(/(^|[\s,(])(?:nr|no|number|nummer)\.?\s*(\d)/gi, '$1No. $2')
        .replace(/(^|[\s,(])#\s*(\d)/g, '$1No. $2');
}

function normalizeOne(s) {
    const m = s.match(new RegExp(`^(${CATALOG_RE})(?![a-z])\\.?\\s*(.*)$`, 'i'));
    if (!m) return normalizeNo(s);
    const pfx = catalogPrefix(m[1]);
    const rest = normalizeNumberPart(m[2], pfx);
    return rest ? `${pfx} ${rest}` : pfx;
}

export function normalizeOpus(str) {
    const s = String(str ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Liste nur trennen, wo nach dem „/" wieder ein Verzeichnis-Kuerzel kommt („Op. 15/7" bleibt eins)
    return s.split(new RegExp(`\\s*/\\s*(?=(?:${CATALOG_RE})(?![a-z]))`, 'i'))
        .map(p => normalizeOne(p.trim())).filter(Boolean).join(LIST_SEP);
}

/** Uebrig gebliebene Trenner / leere Klammern nach dem Herausloesen aufraeumen. */
function tidyTitle(rest) {
    return rest
        .replace(/\(\s*[,;:\-–]\s*/g, '(')
        .replace(/\s*[,;:\-–]\s*\)/g, ')')
        .replace(/\(\s*\)/g, ' ')
        .replace(/\s*,\s*(?=,)/g, '')
        .replace(/\s+([,;:])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[\s,;:\-–·]+|[\s,;:\-–·]+$/g, '')
        .trim();
}

/**
 * Opus aus einem Titel loesen: „Opus 49 - No. 5, Trio 5" → { title: 'Trio 5', opus: 'Op. 49 No. 5' }.
 * Alle Vorkommen („Scherzo (WAB 99) und Andante (WAB 100)" → „WAB 99 / WAB 100").
 * Bliebe vom Titel nichts uebrig (z. B. „BuxWV 174"), bleibt er stehen.
 */
export function splitOpusFromTitle(title) {
    const t = String(title ?? '');
    const re = new RegExp(`(^|[^A-Za-z])((${CATALOG_RE})(?![a-z])\\.?\\s*${NUM}${SUB}?)(?:${AND})?`, 'gi');
    const found = [];
    const rest = t.replace(re, (all, lead, one, pfx, more) => {
        found.push(normalizeOpus(one));
        if (more) found.push(`${catalogPrefix(pfx)} ${more}`);
        return lead + ' ';
    });
    if (!found.length) return { title: t, opus: '' };
    const opus = [...new Set(found)].join(LIST_SEP);
    const cleaned = tidyTitle(rest);
    if (cleaned.replace(/[^\p{L}\p{N}]/gu, '').length < 2) {
        return { title: t.replace(/^[\s,;:\-–·]+|[\s,;:\-–·]+$/g, ''), opus };
    }
    return { title: cleaned, opus };
}

/**
 * Feld hat schon ein Opus, im Titel steht auch eins. Das genauere gewinnt („Op. 49" + „Op. 49 No. 5"
 * → „Op. 49 No. 5"); widersprechen sie sich, bleiben beide stehen („Op. 12 / Op. 13") — nichts geht verloren.
 */
export function mergeOpus(current, extracted) {
    const cur = normalizeOpus(current);
    const ext = normalizeOpus(extracted);
    if (!cur) return ext;
    if (!ext || cur === ext) return cur;
    const lc = cur.toLowerCase(), le = ext.toLowerCase();
    if (le.startsWith(lc + ' ')) return ext;
    if (lc.startsWith(le + ' ') || lc.split(LIST_SEP).includes(le)) return cur;
    return cur + LIST_SEP + ext;
}
