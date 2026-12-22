/**
 * Dateityp-Namen (FileTypes.Type). Seit 09/2026 heißen die Typen englisch nach
 * US-Verlagsbegriffen (Octavo, Full Score, Piano/Organ, …). Der Code vergleicht intern
 * weiter mit den alten Schlüsseln ('chorsatz', 'melodie', …): fileTypeKey() bildet alte und
 * neue Namen auf denselben Schlüssel ab — so passen auch gespeicherte Layouts und alte
 * Dateinamen („Chorsatz - Titel (123).pdf").
 */
const ALIASES = {
    'octavo': 'chorsatz',
    'melody': 'melodie',
    'piano/organ': 'klavierauszug',
    'piano-organ': 'klavierauszug',
    'organ': 'klavierauszug',          // „Organ - Titel (id).pdf" (DB-Typ Piano/Organ), sonst fiel die Organisten-Mappe auf die Melodie
    'full score': 'partitur',
    'text sheet': 'textblatt',
    'instrumental part': 'einzelstimme',
};

/** Interner Schlüssel eines Typ-Namens (alt oder neu, Groß/Klein egal). */
export function fileTypeKey(name) {
    const n = String(name ?? '').trim().toLowerCase();
    return ALIASES[n] || n;
}

/**
 * File type a publisher's download name points to, or null (since 2026-12-01):
 * "Silent Night-Inst Parts.pdf" → Instrumental Part, "Silent Night-Choral.pdf" → Octavo,
 * "Silent Night-Full Score.pdf" → Full Score. Only the part after the last hyphen counts, so a
 * title such as "Choral Fantasy.pdf" decides nothing; and "Score Parts" (both in one file) stays
 * undecided. The uploader only preselects the type, the user can still change it.
 */
export function fileTypeFromFileName(fileName) {
    const base = String(fileName ?? '').split('/').pop().replace(/\.[a-z0-9]{1,8}$/i, '');
    // Notation-program export: „01 - Violin 1 - Title", „05 - Choir - Title", „01 - Partitur - Title" (14.12.2026)
    const exp = base.match(/^\s*\d{1,3}\s*[-–]\s*(.+?)\s+[-–]\s+.+$/);
    if (exp) { const t = typeFromLabel(exp[1]); if (t) return t; }
    const cut = Math.max(base.lastIndexOf('-'), base.lastIndexOf('–'), base.lastIndexOf('_'));
    if (cut < 1) return null;
    const tail = base.slice(cut + 1).replace(/[^a-zäöü]+/gi, ' ').trim().toLowerCase();
    if (!tail) return null;
    const hasParts = /\b(parts?|stimmen|einzelstimmen?)\b/.test(tail);
    const hasScore = /\b(score|partitur)\b/.test(tail);
    if (hasParts && hasScore) return null;
    if (hasParts) return 'Instrumental Part';
    if (/\b(choral|octavo|chorsatz|chorpartitur|choir|choral score|vocal score)\b/.test(tail)) return 'Octavo';
    if (hasScore) return 'Full Score';
    return null;
}

// Instrument names (EN/DE, full and common score abbreviations) → one key per instrument family.
// Used to tell a part from a full score: a part names one instrument, a score names many (14.12.2026).
const INSTRUMENT_WORDS = [
    ['violin',     /\b(violin[es]?|violine[n]?|vln?s?\.|vl\.)/],
    ['viola',      /\b(violas?|bratschen?|vla\.)/],
    ['cello',      /\b(violoncell[oi]|cellos?|vc\.)/],
    ['bass',       /\b(contrabass|kontrabass|double bass|string bass|cb\.|db\.)/],
    ['flute',      /\b(flutes?|fl(ö|oe)ten?|piccolo|fl\.)/],
    ['oboe',       /\b(oboes?|oboen|english horn|cor anglais|ob\.)/],
    ['clarinet',   /\b(clarinets?|klarinetten?|cl\.)/],
    ['bassoon',    /\b(bassoons?|fagotte?|bsn\.)/],
    ['horn',       /\b(horns?|h(ö|oe)rner|hn\.)(?![a-z])/],
    ['trumpet',    /\b(trumpets?|trompeten?|tpts?\.)/],
    ['trombone',   /\b(trombones?|posaunen?|tbn\.)/],
    ['tuba',       /\btubas?\b/],
    ['timpani',    /\b(timpani|pauken?|timp\.)/],
    ['percussion', /\b(percussion|schlagzeug|perc\.|glockenspiel|chimes|cymbals?)/],
    ['harp',       /\b(harps?|harfen?|hp\.)(?![a-z])/],
    ['keyboard',   /\b(organ|orgel|piano|klavier|celesta|pno\.|org\.)/],
];
const CHOIR_WORDS = /\b(choir|chor|choral|satb|ssa|ttbb|soprano|sopran|alto|tenor|chorus)\b/;

/** Instrument families named in a text, as a Set of keys ('violin', 'trumpet', …). */
export function instrumentsInText(text) {
    const t = String(text ?? '').toLowerCase();
    return new Set(INSTRUMENT_WORDS.filter(([, re]) => re.test(t)).map(([k]) => k));
}

/** File type from the label of a notation-program export („01 - Violin 1 - Title.pdf"), or null. */
function typeFromLabel(label) {
    const l = String(label ?? '').toLowerCase().trim();
    if (!l) return null;
    if (/\b(partitur|full score|score|conductor|dirigent)\b/.test(l)) return 'Full Score';
    if (CHOIR_WORDS.test(l) && !instrumentsInText(l).size) return 'Octavo';
    if (instrumentsInText(l).size) return 'Instrumental Part';
    return null;
}

/**
 * File type from the text of the first page of a PDF (14.12.2026), or null.
 * Many instruments named → Full Score; choir voices with at most a keyboard → Octavo;
 * one or two instruments → Instrumental Part. Scans without text decide nothing.
 */
export function fileTypeFromPdfText(text) {
    const t = String(text ?? '').toLowerCase();
    if (t.replace(/\s+/g, '').length < 10) return null;
    const instr = instrumentsInText(t);
    const choir = CHOIR_WORDS.test(t);
    const orchestral = [...instr].filter(k => k !== 'keyboard').length;
    if (orchestral >= 3 || (choir && orchestral >= 2)) return 'Full Score';
    if (choir) return 'Octavo';
    if (instr.size >= 1 && instr.size <= 2) return 'Instrumental Part';
    return null;
}

/** Typ-Schlüssel aus dem Präfix eines Dateinamens („Octavo - Titel (1).pdf"), sonst ''. */
function fileTypeKeyFromPath(path) {
    const base = String(path ?? '').split('/').pop();
    const dash = base.indexOf(' - ');
    return dash > 0 ? fileTypeKey(base.slice(0, dash)) : '';
}

/** Passt der Dateiname zum Typ? Präfix (alt/neu) oder — wie bisher — alter Name irgendwo im Pfad. */
export function pathMatchesFileType(path, typeName) {
    const key = fileTypeKey(typeName);
    return !!key && (fileTypeKeyFromPath(path) === key || String(path ?? '').toLowerCase().includes(key));
}
