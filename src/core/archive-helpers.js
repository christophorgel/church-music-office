/**
 * /src/core/archive-helpers.js
 * Shared utilities for Archive Detail Modals.
 */

// ============================================================
// KEY & DIFFICULTY OPTIONS
// ============================================================

export const KEY_OPTIONS = [
    // Major keys — Label zeigt die Anzahl der Vorzeichen (♯ = Kreuze, ♭ = b)
    { value: 'C-Major', label: 'C Major (0)' },
    { value: 'G-Major', label: 'G Major (1♯)' },
    { value: 'D-Major', label: 'D Major (2♯)' },
    { value: 'A-Major', label: 'A Major (3♯)' },
    { value: 'E-Major', label: 'E Major (4♯)' },
    { value: 'B-Major', label: 'B Major (5♯)' },
    { value: 'F#-Major', label: 'F# Major (6♯)' },
    { value: 'Gb-Major', label: 'Gb Major (6♭)' },
    { value: 'Db-Major', label: 'Db Major (5♭)' },
    { value: 'Ab-Major', label: 'Ab Major (4♭)' },
    { value: 'Eb-Major', label: 'Eb Major (3♭)' },
    { value: 'Bb-Major', label: 'Bb Major (2♭)' },
    { value: 'F-Major', label: 'F Major (1♭)' },
    // Minor keys
    { value: 'a-minor', label: 'a minor (0)' },
    { value: 'e-minor', label: 'e minor (1♯)' },
    { value: 'b-minor', label: 'b minor (2♯)' },
    { value: 'f#-minor', label: 'f# minor (3♯)' },
    { value: 'c#-minor', label: 'c# minor (4♯)' },
    { value: 'g#-minor', label: 'g# minor (5♯)' },
    { value: 'd#-minor', label: 'd# minor (6♯)' },
    { value: 'eb-minor', label: 'eb minor (6♭)' },
    { value: 'bb-minor', label: 'bb minor (5♭)' },
    { value: 'f-minor', label: 'f minor (4♭)' },
    { value: 'c-minor', label: 'c minor (3♭)' },
    { value: 'g-minor', label: 'g minor (2♭)' },
    { value: 'd-minor', label: 'd minor (1♭)' }
];

export const DIFFICULTY_OPTIONS = [
    { value: '1', label: 'Easy' },
    { value: '2', label: 'Medium' },
    { value: '3', label: 'Hard' }
];

// ============================================================
// KEY SELECT OPTIONS HTML
// ============================================================

export function keyOpts(sel) {
    let h = '<option value="">–</option>';
    for (const opt of KEY_OPTIONS) {
        h += `<option value="${opt.value}"${sel === opt.value ? ' selected' : ''}>${opt.label}</option>`;
    }
    return h;
}

// ============================================================
// DURATION FORMATTING
// ============================================================

/**
 * Works.Duration → Anzeige "m:ss".
 * DB-Spalte ist BIGINT mit Ninox-Millisekunden (z.B. 270000 = 4:30);
 * Legacy-Strings "HH:MM:SS" werden ebenfalls akzeptiert.
 */
export function formatDurationForDisplay(duration) {
    if (!duration && duration !== 0) return '';
    const s = String(duration);
    if (s.includes(':')) {
        const parts = s.split(':');
        if (parts.length === 3) {
            const hours = parseInt(parts[0]) || 0;
            const minutes = parseInt(parts[1]) || 0;
            const seconds = parseInt(parts[2]) || 0;
            const totalMinutes = hours * 60 + minutes;
            return `${totalMinutes}:${String(seconds).padStart(2, '0')}`;
        }
        return s;
    }
    // Millisekunden (Zahl oder numerischer String)
    const ms = parseInt(s, 10);
    if (!ms || isNaN(ms)) return '';
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Anzeige "4:30" (oder "4") → Works.Duration in Millisekunden (BIGINT).
 * Vorher wurde hier ein "HH:MM:SS"-String erzeugt, den der DB-Cast auf
 * BIGINT zerstört hat (Duration-Korruption bei jedem Save).
 */
export function formatDurationForNinox(displayDuration) {
    if (!displayDuration) return null;
    const s = String(displayDuration).trim();
    let minutes = 0, seconds = 0;
    if (s.includes(':')) {
        const parts = s.split(':');
        minutes = parseInt(parts[0]) || 0;
        seconds = parseInt(parts[1]) || 0;
    } else {
        minutes = parseInt(s) || 0;
    }
    return (minutes * 60 + seconds) * 1000;
}

// ============================================================
// OPUS-NORMALISIERUNG
// ============================================================

// Opus-Schreibweise: EINE Regel fuer Browser und Server (src/core/opus.js ↔ api/opus-lib.php).
// Frueher stand hier eine eigene Variante, die „Op. 15 Nr. 7" zu „Op. 15, 7" machte.
export { normalizeOpus } from './opus.js';

// ============================================================
// HTML / URL HELPERS
// ============================================================

/**
 * Strip HTML tags and decode entities
 */
export function stripHtml(html) {
    if (!html) return '';
    let text = html;
    text = text.replace(/<p.*?>/gi, '').replace(/<\/p>/gi, '\n');
    text = text.replace(/<br.*?>/gi, '\n');
    text = text.replace(/<span.*?>/gi, '').replace(/<\/span>/gi, '');
    text = text.replace(/<.*?>/g, '');
    text = text.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    text = text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    text = text.replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n');
    return text.trim();
}

/**
 * Extract YouTube video ID from URL
 */
export function ytId(url) {
    // Nur den echten ID-Zeichensatz zulassen — alles andere (z.B. `">` aus manipulierten
    // Links) würde sonst ungeescaped in iframe-src interpoliert (Stored XSS).
    const m = String(url || '').match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{6,20})/);
    return m ? m[1] : '';
}

/**
 * Escape text for safe HTML insertion (inkl. Quotes → auch in Attributen sicher)
 */
export function esc(s) {
    const d = document.createElement('div');
    d.textContent = s || '';
    return d.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/**
 * Build <option> HTML from an array of items
 */
export function selectOpts(items, vKey, lKey, sel) {
    let h = '<option value="">–</option>';
    (items || []).forEach(i => {
        h += `<option value="${i[vKey]}"${String(i[vKey]) === String(sel) ? ' selected' : ''}>${esc(i[lKey])}</option>`;
    });
    return h;
}

// ============================================================
// KATEGORIE-ANORDNUNG (eine Quelle für Archiv + Review-Modal)
// ============================================================
// Unterrubriken („Organ +", „Organ (4 Hands & Feet)", „Piano +", „Liturgy (Music)") werden rein optisch
// eingerückt dargestellt — die DB kennt keine Kategorie-Hierarchie.
// ALLE Kategorie-Menues nutzen exakt diese Helfer, damit die Anordnung nur an EINER
// Stelle gepflegt wird: Archiv-Filter, Importer-Review-Modal, das Kategorie-Select im
// Detail-Modal (ModalLayoutRenderer), „Add Work" im Archiv sowie der Archiv-Import.

// Die Category-Tabelle liefert je nach Ladeweg `CategoryID` oder `id` — ein Helfer fuer beide.
export function categoryId(c) {
    return c?.CategoryID ?? c?.id ?? '';
}

// Rubriken, unter denen Unterrubriken eingerueckt erscheinen. Als Unterrubrik gilt jede
// Kategorie, die mit dem Namen der Rubrik beginnt und danach ein „+" oder eine Klammer
// traegt: „Organ +", „Organ (4 Hands & Feet)", „Piano +", „Liturgy (Music)". Die Rubrik selbst nie.
const SUB_CATEGORY_PARENTS = ['Organ', 'Piano', 'Liturgy'];

/**
 * Registry-Slug → Kurzname der Rubrik, wo beide auseinanderlaufen.
 *
 * Normalerweise ist der Slug einer Unterrubrik ihr Kurzname: „Liturgy (Alleluia)" wird
 * ueber `category: 'alleluia'` angesprochen. Wird eine Rubrik umbenannt, faellt das
 * auseinander — die Musik-Slots und die gespeicherten Modal-Layouts fragen weiter nach
 * dem alten Slug, sonst blieben sie schlagartig leer.
 *
 * Hier steht die Bruecke. Beide Richtungen werden gebraucht:
 *   - Namens-Index: 'psalm' muss dieselbe Kategorie-ID liefern wie 'responsorial psalm'
 *   - Familien-Aufloesung: der Kurzname muss als „hat einen eigenen Slug" gelten, sonst
 *     saugt der Filter „Liturgy" die Rubrik in die Messteil-Slots (Kyrie, Gloria …).
 */
export const CATEGORY_SLUG_ALIASES = {
    'psalm': 'responsorial psalm',
    // „Other Instruments" ist seit 13.09.2026 in „Other" aufgegangen
    'other instruments': 'other',
    'otherinstruments': 'other',
    // „Liturgy (Alleluia)" hiess ab 13.09.2026 „Liturgy (Alleluia Refrain)", seit 26.09.2026
    // „Liturgy (Alleluia Verse)" (Sonntags-Akklamation mit Cantor-Vers). „Alleluia Refrain" ist
    // seitdem der Gemeinderuf (vorher „Alleluia Response").
    'alleluia': 'alleluia verse',
};

// Rubriken, die nur gruppieren: ihnen selbst wird kein Werk zugeordnet, die Stuecke liegen
// ausschliesslich in ihren Unterrubriken. „Liturgy" ist so eine Klammer — Liturgie ist mal
// Text, mal Musik, das Stueck gehoert immer in eine der Unterrubriken.
// Wirkung: in Zuordnungs-Menues (categoryOptionsHtml mit { assignable: true }) ausgegraut,
// im Archiv-Filter dagegen waehlbar — dort sammelt die Rubrik ihre Unterrubriken ein
// (siehe categoryFamilyIds).
const CONTAINER_ONLY = ['Liturgy', 'Organ'];

// Rubriken, deren FILTER die Unterrubriken mit einschliesst (etwas anderes als CONTAINER_ONLY).
// „Gregorian Chant" war hier bis 21.09.2026 selbst eine Rubrik; heute ist es „Liturgy (Gregorian
// Chant)" und laeuft ueber die Familie „Liturgy" mit.
//
// „Organ" steht seit der Aufteilung in Literature / Improvisation / Hymn Tune Playing hier:
// die Rubrik selbst traegt kein Werk mehr, ohne Familien-Aufloesung waere jeder Orgel-Slot
// und jeder Archiv-Filter auf „Organ" schlagartig leer. „Piano" bleibt bewusst draussen —
// dort gibt es keine Aufteilung, und „Piano +" ist weiterhin eine eigene Auswahl.
const FAMILY_PARENTS = ['Liturgy', 'Organ'];

/**
 * Unterrubriken, die trotz Familien-Aufloesung EIGENSTAENDIG bleiben: sie tauchen nie
 * ueber ihre Rubrik auf, sondern nur, wenn man sie direkt waehlt.
 *
 * „Organ +" (Orgel mit Instrumenten) und „Organ (4 Hands & Feet)" (Orgelduo) sind
 * Besetzungen, die man nicht spontan als Praeludium spielt — sie haben in den Orgel-Slots
 * des Dienst-Modals nichts verloren. Vor der Aufteilung erledigte das die Abwesenheit von
 * „Organ" in FAMILY_PARENTS; jetzt braucht es die Liste.
 *
 * Eintraege sind KURZNAMEN in Kleinschreibung (siehe categoryDisplayLabel).
 */
export const STANDALONE_SUBCATEGORIES = ['organ +', '4 hands & feet', ...GREGORIAN_LITURGY_SHORTS_LIST()];

/**
 * Gregorianische Proprien liegen seit 13.09.2026 als Unterrubriken unter „Liturgy"
 * (vorher „Gregorian Chant (…)"); die Sonntags-Bände seit 21.09.2026 ebenfalls, in
 * „Liturgy (Gregorian Chant)" (vorher eigene Rubrik „Gregorian Chant").
 * Eigenständig (STANDALONE): sie gehören nicht in die Messteil-Slots der Familie „Liturgy".
 * Kurznamen in Kleinschreibung (siehe categoryDisplayLabel).
 */
function GREGORIAN_LITURGY_SHORTS_LIST() {
    return ['alleluia (gregorian)', 'communion', 'gradual', 'gregorian chant', 'introit', 'offertory'];
}
const GREGORIAN_LITURGY_SHORTS = GREGORIAN_LITURGY_SHORTS_LIST();

/** IDs aller gregorianischen Kategorien unter „Liturgy": Gregorian Chant (Bände) + die Proprien.
 *  Der alte Rubrik-Name „Gregorian Chant" zaehlt weiter mit (Uebergang, falls noch irgendwo geladen). */
export function gregorianCategoryIds(categories) {
    const out = [];
    for (const c of (categories || [])) {
        const name = (c?.Category || '').trim().toLowerCase();
        const m = subCategoryMatch(c);
        const short = m && m.parent === 'Liturgy' ? categoryDisplayLabel(c).replace(/^↳\s*/, '').toLowerCase() : '';
        if (name === 'gregorian chant' || GREGORIAN_LITURGY_SHORTS.includes(short)) out.push(String(categoryId(c)));
    }
    return out;
}

function isFamilyParent(c) {
    const name = (c?.Category || '').trim().toLowerCase();
    return FAMILY_PARENTS.some(n => n.toLowerCase() === name);
}

export function isContainerOnly(c) {
    const name = (c?.Category || '').trim().toLowerCase();
    return CONTAINER_ONLY.some(n => n.toLowerCase() === name);
}

function subCategoryMatch(c) {
    const cat = (c?.Category || '').trim();
    for (const parent of SUB_CATEGORY_PARENTS) {
        if (cat.length <= parent.length) continue;
        if (cat.slice(0, parent.length).toLowerCase() !== parent.toLowerCase()) continue;
        const rest = cat.slice(parent.length).trim();
        if (/^[+([\-–:]/.test(rest)) return { parent, rest, cat };
    }
    return null;
}

export function isSubCategory(c) {
    return subCategoryMatch(c) !== null;
}

// Name der uebergeordneten Rubrik — fuer Unterrubriken „Organ"/„Piano", sonst der
// Kategoriename selbst. Wer Regeln je Kategorie pflegt (z.B. Pflicht-/Hidden-Felder
// in src/core/archive-completion/rules.js), schlaegt damit fuer „Piano +" dieselbe Regel nach wie fuer „Piano".
export function categoryParentName(c) {
    const m = subCategoryMatch(c);
    return m ? m.parent : (c?.Category || '');
}

/**
 * IDs, die ein Filter auf `selectedId` abdecken soll. Fuer eine reine Klammer-Rubrik
 * (FAMILY_PARENTS) sind das die Rubrik selbst plus alle ihre Unterrubriken — sonst waere
 * der Filter „Liturgy" eine tote Zeile ohne Treffer. Fuer jede andere Kategorie bleibt es
 * bei genau dieser einen ID; „Organ" zieht also weiterhin NICHT „Organ +" mit herein.
 */
export function categoryFamilyIds(categories, selectedId) {
    const list = categories || [];
    const sel = list.find(c => String(categoryId(c)) === String(selectedId));
    if (!sel || !isFamilyParent(sel)) return [String(selectedId)];
    const parent = (sel.Category || '').trim().toLowerCase();
    return [String(selectedId), ...list
        .filter(c => isSubCategory(c) && categoryParentName(c).trim().toLowerCase() === parent)
        .map(c => String(categoryId(c)))];
}

export function categoryDisplayLabel(c) {
    const m = subCategoryMatch(c);
    if (!m) return c?.Category || '';
    if (m.rest.startsWith('+')) return '↳ ' + m.cat;             // „Organ +" → „↳ Organ +"
    const sub = m.rest.replace(/^[(\-–:]\s*/, '').replace(/\)\s*$/, '').trim();
    return '↳ ' + (sub || m.cat);                                // „Organ (4 Hands & Feet)" → „↳ 4 Hands & Feet"
}

// Kategorien in kanonischer Reihenfolge (alphabetisch → Unterrubriken landen
// direkt unter „Organ"). Liefert eine neue, sortierte Kopie.
export function sortCategories(categories) {
    return [...(categories || [])].sort((a, b) => (a.Category || '').localeCompare(b.Category || ''));
}

// <option>-HTML für alle Kategorien in kanonischer Anordnung.
// `selectedId` markiert die aktive Option; ein evtl. Platzhalter
// („All Categories" / „—") wird vom Aufrufer vorangestellt.
// `opts.assignable = true` fuer Menues, die eine Kategorie ZUWEISEN (Upload-Formular, Werk-Dialog,
// Complete-Karte): reine Klammer-Rubriken wie „Organ" und „Liturgy" bleiben sichtbar (die Gliederung
// soll lesbar bleiben), sind aber ausgegraut und nicht waehlbar — in ihnen kann kein Werk liegen.
// Filter-Menues lassen die Option weg und behalten alles waehlbar.
export function categoryOptionsHtml(categories, selectedId, opts = {}) {
    return sortCategories(categories).map(c => {
        const id = categoryId(c);
        // Ein bereits zugewiesenes Werk darf seine Rubrik behalten — sonst zeigte das
        // Select einen leeren Wert und der naechste Speichern-Klick loeschte die Kategorie.
        const locked = opts.assignable && isContainerOnly(c) && String(id) !== String(selectedId);
        return `<option value="${esc(String(id))}"${String(id) === String(selectedId) ? ' selected' : ''}${locked ? ' disabled' : ''}>${esc(categoryDisplayLabel(c))}</option>`;
    }).join('');
}

// ============================================================
// QUILL LOADER (for Verses field)
// ============================================================

let quillPromise = null;

export function loadQuill() {
    if (window.Quill) return Promise.resolve();
    if (quillPromise) return quillPromise;
    quillPromise = new Promise((resolve, reject) => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://cdn.jsdelivr.net/npm/quill@2.0.2/dist/quill.snow.css';
        document.head.appendChild(css);
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/quill@2.0.2/dist/quill.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
    });
    return quillPromise;
}

export function registerQuillFonts() {
    if (!window.Quill) return;
    const Font = Quill.import('formats/font');
    Font.whitelist = ['AdobeCaslon', 'Liturgy', 'serif', 'sans-serif', 'monospace'];
    Quill.register(Font, true);
    if (!document.getElementById('quill-fonts-css')) {
        const fontCSS = document.createElement('style');
        fontCSS.id = 'quill-fonts-css';
        fontCSS.textContent = `
            .ql-font-AdobeCaslon { font-family: 'Adobe Caslon Pro', 'Palatino Linotype', 'Book Antiqua', Georgia, serif; }
            .ql-font-Liturgy { font-family: 'Liturgy', 'Times New Roman', serif; }
            .ql-snow .ql-picker.ql-font .ql-picker-label[data-value="AdobeCaslon"]::before,
            .ql-snow .ql-picker.ql-font .ql-picker-item[data-value="AdobeCaslon"]::before { content: 'Adobe Caslon'; }
            .ql-snow .ql-picker.ql-font .ql-picker-label[data-value="Liturgy"]::before,
            .ql-snow .ql-picker.ql-font .ql-picker-item[data-value="Liturgy"]::before { content: 'Liturgy'; }
        `;
        document.head.appendChild(fontCSS);
    }
}

export function setupVerseFormatting(quillVerses) {
    if (!window.Quill || !quillVerses) return;
    const SILENT = Quill.sources.SILENT;
    const ACCENT = '#90181f';
    let applying = false;
    let debTimer = null;

    function applyVerseRules() {
        if (applying) return;
        applying = true;
        try {
            const len = quillVerses.getLength();
            let txt = quillVerses.getText(0, len).trimEnd();
            txt = txt.replace(/\u00A0/g, ' ')
                .replace(/[ \t]*\/[ \t]*\n/g, ' /\n')
                .replace(/[ \t]*\/(?!\n)[ \t]*/g, ' / ');
            const paragraphs = txt.split(/\n{2,}/);
            let newContent = paragraphs.map(p => {
                const block = p.trimEnd();
                if (!block) return "";
                return block.endsWith("\u211F.") ? block : block + " \u211F.";
            }).join("\n\n");
            if (newContent !== txt) quillVerses.setText(newContent + "\n");
            const newLen = quillVerses.getLength();
            quillVerses.formatText(0, newLen, { italic: true, font: 'AdobeCaslon' }, SILENT);
            const newTxt = quillVerses.getText(0, newLen);
            [...newTxt.matchAll(/\//g)].forEach(m => {
                quillVerses.formatText(m.index, 1, { color: ACCENT }, SILENT);
            });
            [...newTxt.matchAll(/\u211F\./g)].forEach(m => {
                quillVerses.formatText(m.index, m[0].length, { font: 'Liturgy', color: ACCENT, italic: true }, SILENT);
            });
        } finally {
            applying = false;
        }
    }

    function scheduleApply() {
        clearTimeout(debTimer);
        debTimer = setTimeout(applyVerseRules, 120);
    }

    quillVerses.on('text-change', scheduleApply);
    applyVerseRules();
}
