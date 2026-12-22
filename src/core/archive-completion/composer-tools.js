/**
 * /src/core/archive-completion/composer-tools.js
 * Komponisten und Melodien anlegen (mit Dubletten- und Zwei-Personen-Pruefung) sowie die
 * Zeile „weitere Komponisten" (Works.AdditionalComposers, JSON-Liste der weiteren IDs).
 *
 * Die Flows fragen per prompt() nach und legen an — sie weisen NICHTS einem Werk zu. Das
 * macht der Aufrufer (Karte, Dialog, Import) mit der zurueckgegebenen ID.
 */

import { notify } from '../notifications.js';
import { logger } from '../logger.js';
import { escapeHtml } from '../utils.js';
import { composerOptions, composerNameById } from './options.js';
import { createTuneRecord } from './matching.js';
import { ensureCompletionCss } from './styles.js';

// Namen, die in Wahrheit ZWEI Personen sind. Ein Komma im NACHnamen trennt hier immer
// Personen — der Vorname wird ja getrennt abgefragt. U+201A (‚) stammt aus dem Import: dort
// steht es fuer das Komma zwischen Nach- und Vorname, taucht also nur in Sammel-Eintraegen
// auf. Der Vorname darf ein Komma tragen („Paul R., Jr."), aber kein „&"/„and".
const COMBINED_LAST_RE  = /[,;\u201A]|\s(?:&|\+|and|und|with|y|et)\s/i;
const COMBINED_FIRST_RE = /[;\u201A]|\s(?:&|\+|and|und|with)\s/i;

const TWO_PEOPLE_MSG = 'That looks like two people. Enter one composer here, then add the other with “＋ co-composer”.';

/**
 * Vergleichsform eines Namensteils. Entscheidend ist das normalize('NFC'): Umlaute koennen
 * in Unicode auf zwei Arten stehen („ü" als ein Zeichen oder „u" + Trema). In der Datenbank
 * lagen beide Formen nebeneinander; ohne NFC findet die Dublettenpruefung „Ständer" nicht.
 */
export function nameKey(s) {
    return String(s ?? '').normalize('NFC').trim().toLowerCase();
}

/** Sieht die Eingabe nach zwei Personen in einem Datensatz aus? */
export function looksLikeTwoPeople(lastName, firstName = '') {
    return COMBINED_LAST_RE.test(String(lastName || '')) || (!!firstName && COMBINED_FIRST_RE.test(String(firstName)));
}

/** Vorhandener Komponist mit exakt diesem Namen (NFC, Gross/Klein egal) oder null. */
export function findComposer(composers, lastName, firstName = '') {
    return (composers || []).find(c =>
        nameKey(c.LastName) === nameKey(lastName) && nameKey(c.FirstName) === nameKey(firstName)) || null;
}

/** Vorhandene Melodie mit diesem Namen oder null. */
function findTune(tunes, name) {
    return (tunes || []).find(t => nameKey(t.Tune) === nameKey(name)) || null;
}

/**
 * Komponist ueber db-proxy anlegen; nimmt ihn in `composers` auf und meldet den Stand an
 * dataService.setLocalData('Composer', …). Wirft bei Fehler.
 */
async function createComposerRecord({ lastName, firstName = '' }, { composers = null, dataService = null, fetchImpl = globalThis.fetch } = {}) {
    const res = await fetchImpl('/api/db-proxy.php?table=Composer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ fields: { LastName: lastName, FirstName: firstName, 'Überprüft': false } })
    });
    if (!res.ok) throw new Error('POST failed');
    const result = await res.json();
    const newId = result.data?.id || result.id || result.ComposerID;
    if (!newId) throw new Error('no id returned');
    if (Array.isArray(composers)) {
        composers.push({ ComposerID: newId, id: newId, LastName: lastName, FirstName: firstName, 'Überprüft': false });
        dataService?.setLocalData?.('Composer', composers);
    }
    return newId;
}

/**
 * Neuen Komponisten per prompt() erfragen: Zwei-Personen-Pruefung, Dublette → vorhandenen
 * nehmen, sonst anlegen. Fehler meldet der Flow selbst (notify).
 * @param {object} deps { composers, dataService, slot: 'main'|'additional' }
 * @returns {Promise<null|{ id, existed: boolean, lastName, firstName }>}
 */
export async function promptAddComposer({ composers, dataService, slot = 'main' } = {}) {
    const lastRaw = prompt(slot === 'additional' ? 'Additional composer — last name:' : 'Composer last name:');
    if (lastRaw === null) return null;
    const lastName = lastRaw.trim();
    if (!lastName) { notify.error('Last name required'); return null; }

    // Zwei Namen in einem Datensatz waeren unter keinem der beiden zu finden → abbrechen;
    // die Zeile „＋ co-composer" unter dem Feld ist der richtige Weg.
    if (COMBINED_LAST_RE.test(lastName)) { notify.error(TWO_PEOPLE_MSG); return null; }

    const firstRaw = prompt('First name (optional):');
    const firstName = firstRaw === null ? '' : firstRaw.trim();
    if (firstName && COMBINED_FIRST_RE.test(firstName)) { notify.error(TWO_PEOPLE_MSG); return null; }

    // Gibt es den Namen schon? Dann den bestehenden nehmen (gleiche Regel wie bei den Melodien).
    const existing = findComposer(composers, lastName, firstName);
    if (existing) return { id: existing.ComposerID ?? existing.id, existed: true, lastName, firstName };

    try {
        const id = await createComposerRecord({ lastName, firstName }, { composers, dataService });
        return { id, existed: false, lastName, firstName };
    } catch (err) {
        logger.error('[composer-tools] add composer failed:', err);
        notify.error('Could not add composer');
        return null;
    }
}

/**
 * Neue Melodie per prompt() erfragen; vorhandene gleichen Namens wird genommen.
 * @returns {Promise<null|{ id, existed: boolean, name }>}  name = gespeicherter Name
 */
export async function promptAddTune({ tunes, dataService } = {}) {
    const raw = prompt('Tune name (e.g. HYFRYDOL):');
    if (raw === null) return null;
    const name = raw.trim();
    if (!name) { notify.error('Tune name required'); return null; }
    const existing = findTune(tunes, name);
    if (existing) return { id: existing.TunesID ?? existing.id, existed: true, name: existing.Tune };
    try {
        const id = await createTuneRecord(name, { tunes, dataService });
        return { id, existed: false, name };
    } catch (err) {
        logger.error('[composer-tools] add tune failed:', err);
        notify.error('Could not add tune');
        return null;
    }
}

// ── Mehrere Komponisten pro Werk ────────────────────────────────────────────
// ComposerID traegt den Hauptkomponisten, AdditionalComposers eine JSON-Liste der weiteren
// IDs (Migration 029) — Datenmodell wie im Archiv.

/** JSON-Array, JSON-String oder Komma-Liste → ID-Liste (identisch zu Archive.js). */
export function parseIdList(v) {
    if (Array.isArray(v)) return v.map(String).filter(Boolean);
    if (typeof v === 'string' && v.trim()) {
        const s = v.trim();
        if (s.startsWith('[')) { try { return JSON.parse(s).map(String).filter(Boolean); } catch { return []; } }
        return s.split(',').map(x => x.trim()).filter(Boolean);
    }
    return [];
}

/** Weitere Komponisten eines Werks — ohne den Hauptkomponisten, ohne Dubletten. */
export function additionalComposerIds(work) {
    const main = work?.ComposerID == null ? '' : String(work.ComposerID);
    const out = [];
    for (const id of parseIdList(work?.AdditionalComposers)) {
        if (id && id !== main && !out.includes(id)) out.push(id);
    }
    return out;
}

/**
 * Spaltenwert fuer Works.AdditionalComposers: JSON-Array (Zahlen wo moeglich) wie der
 * Import — oder null bei leerer Liste (so sieht die Spalte aus, wenn nie etwas dranstand).
 */
export function additionalComposersValue(ids, mainId) {
    const clean = [];
    const main = String(mainId ?? '');
    for (const id of (ids || []).map(String)) {
        if (id && id !== main && !clean.includes(id)) clean.push(id);
    }
    return clean.length ? JSON.stringify(clean.map(x => (/^\d+$/.test(x) ? Number(x) : x))) : null;
}

/**
 * Chip-Zeile „weitere Komponisten" + Auswahlfeld zum Hinzufuegen. Leer bei ausgeblendetem
 * Komponisten-Feld (hidden = true).
 * @param {object} work
 * @param {object} p { composers, hidden = false, id = 'completeCoComposers', selectId = 'cf_AddComposer' }
 */
export function coComposerRowHtml(work, { composers, hidden = false, id = 'completeCoComposers', selectId = 'cf_AddComposer' } = {}) {
    if (hidden) return '';
    ensureCompletionCss();
    const ids = additionalComposerIds(work);
    const used = new Set([String(work.ComposerID ?? ''), ...ids]);
    const chips = ids.map(cid => {
        const name = composerNameById(cid, composers);
        return `<span class="cmp-cocomp-chip">${escapeHtml(name || `#${cid} (unknown)`)}<button type="button"
            class="cmp-cocomp-x" data-cid="${escapeHtml(String(cid))}" title="Remove this composer">×</button></span>`;
    }).join('');
    const opts = composerOptions(composers)
        .filter(o => !used.has(String(o.value)))
        .map(o => `<option value="${escapeHtml(String(o.value))}">${escapeHtml(o.label)}</option>`)
        .join('');
    return `
    <div class="cmp-cocomp" id="${escapeHtml(id)}">
        ${chips}
        <select class="cmp-cocomp-add" id="${escapeHtml(selectId)}" title="Add a second composer instead of writing both names into one entry">
            <option value="">＋ co-composer…</option>
            <option value="__new__">➕ New composer…</option>
            ${opts}
        </select>
    </div>`;
}

/**
 * Chip-Zeile verdrahten. Callbacks: onRemove(id), onAdd(id), onNew() („➕ New composer…").
 */
export function bindCoComposerRow(row, { onRemove, onAdd, onNew } = {}) {
    if (!row) return;
    row.addEventListener('click', (e) => {
        const x = e.target.closest('.cmp-cocomp-x');
        if (x) onRemove?.(x.dataset.cid);
    });
    row.querySelector('.cmp-cocomp-add')?.addEventListener('change', (e) => {
        const val = e.target.value;
        e.target.value = '';
        if (!val) return;
        if (val === '__new__') onNew?.();
        else onAdd?.(val);
    });
}
