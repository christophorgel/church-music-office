/**
 * /src/core/archive-completion/occasion-panel.js
 * „Liturgical Year — Assigned Sundays": zugewiesene Anlaesse anzeigen, per KI passende
 * Sonntage vorschlagen lassen und uebernehmen (api/occasion-suggest.php).
 *
 *   - Fuer ein bestehendes Werk: occasionPanelHtml() einsetzen, dann mountOccasionPanel(root, { workId }).
 *   - Fuer einen Entwurf (Werk noch nicht angelegt): suggestAdhoc({ title, composer, voicing })
 *     liefert Vorschlaege ohne Werk-ID; renderSuggestionList() zeigt sie mit Haekchen an, die
 *     Uebernahme (applyOccasions) erfolgt nach dem Anlegen mit der neuen ID.
 * KI-Vorschlaege sind nur Vorbefuellung: gespeichert wird erst auf „Apply selected".
 */

import { notify } from '../notifications.js';
import { logger } from '../logger.js';
import { escapeHtml } from '../utils.js';
import { showOccasionEditor } from '../../components/OccasionEditorModal.js';
import { ensureCompletionCss } from './styles.js';

const OCCASION_API = '/api/occasion-suggest.php';

async function readJson(res) {
    const d = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    if (!res.ok && !d.error) d.error = `HTTP ${res.status}`;
    return d;
}

async function postOccasion(body) {
    const r = await fetch(OCCASION_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body)
    });
    return readJson(r);
}

// ---- Daten ----------------------------------------------------------------

/** Zugewiesene Anlaesse eines Werks: [{ occasion_key, label, cycle, confidence, reason, source }]. Wirft bei Fehler. */
async function fetchAssigned(workId) {
    const r = await fetch(`${OCCASION_API}?action=assigned&work_id=${encodeURIComponent(workId)}`, { credentials: 'same-origin' });
    const d = await readJson(r);
    if (d.error) throw new Error(d.error);
    return d.occasions || [];
}

/** Zugewiesene Anlaesse mehrerer Werke auf einmal: { [workId]: occasions[] }. Wirft bei Fehler. */
export async function fetchAssignedMap(workIds) {
    const ids = (workIds || []).map(String).filter(Boolean);
    if (!ids.length) return {};
    const r = await fetch(`${OCCASION_API}?action=assigned&work_ids=${encodeURIComponent(ids.join(','))}`, { credentials: 'same-origin' });
    const d = await readJson(r);
    if (d.error) throw new Error(d.error);
    return d.works || {};
}

/** KI-Analyse eines gespeicherten Werks: { suggestions:[{occasion_key,label,cycle,confidence,reason}], lyrics:{origin} } | { error }. */
function analyzeOccasions(workId, { force = false } = {}) {
    return postOccasion({ action: 'analyze', work_id: Number(workId), ...(force ? { force: true } : {}) });
}

/** Ausgewaehlte Anlaesse speichern. chosen = [{ occasion_key, cycle, confidence, reason }]. Wirft bei Fehler; liefert { saved }. */
export async function applyOccasions(workId, chosen) {
    const d = await postOccasion({ action: 'apply', work_id: Number(workId), occasions: chosen });
    if (d.error) throw new Error(d.error);
    return d;
}

/**
 * Vorschlaege fuer einen Entwurf ohne Werk-ID (occasion-suggest suggest_adhoc).
 * @param {{ title: string, composer?: string, voicing?: string }} input
 * @returns {Promise<{ suggestions: Array, lyrics_origin: string, lyrics?: string, error?: string }>}
 */
export function suggestAdhoc({ title, composer = '', voicing = '', filename = '', subtitle = '' } = {}) {
    if (!String(title || '').trim()) return Promise.resolve({ suggestions: [], lyrics_origin: 'none' });
    // filename: der Sonntag steht oft nur im Dateinamen („Advent 4 - Behold, A Virgin …")
    // subtitle: bis zu zwei Zeilen unter dem Titel („Third Sunday of Advent")
    return postOccasion({ action: 'suggest_adhoc', title: String(title).trim(), composer, voicing, filename, subtitle });
}

/** Vorschlag → Speicherform fuer applyOccasions. */
export function toOccasionChoice(s) {
    return { occasion_key: s.occasion_key, cycle: s.cycle || null, confidence: s.confidence || null, reason: s.reason || null };
}

// ---- Anzeige ----------------------------------------------------------------

// ---- Chips: zusammengefasst, nach Kirchenjahr gruppiert, ab OCC_FOLD_AT eingeklappt (10.10.2026) ----
// Der Historien-Import legt je Termin zwei Zeilen an (ohne/mit Slot) — gleicher Sonntag + Zyklus wird EIN
// Chip, mehrere Zyklen eines Sonntags werden „(A B C)". Reihenfolge wie das Kirchenjahr, in Gruppen.

const OCC_FOLD_AT = 8;

const OCC_GROUPS = ['Advent', 'Christmas', 'Lent', 'Holy Week', 'Easter', 'Ordinary Time', 'Feasts', 'Other'];
const OCC_FEAST_GROUP = {
    IMMACULATE_CONCEPTION: 'Advent', GUADALUPE: 'Advent',
    CHRISTMAS_VIGIL: 'Christmas', THE_NATIVITY_DURING_NIGHT: 'Christmas', CHRISTMAS: 'Christmas', SAINT_STEPHEN_FIRST_MARTYR: 'Christmas',
    SAINT_JOHN_APOSTLE_AND_EVANGELIST: 'Christmas', HOLY_INNOCENTS: 'Christmas', HOLY_FAMILY: 'Christmas', MARY_MOTHER_OF_GOD: 'Christmas',
    HOLY_NAME: 'Christmas', EPIPHANY: 'Christmas', BAPTISM: 'Christmas',
    ASH_WEDNESDAY: 'Lent', JOSEPH: 'Lent', ANNUNCIATION: 'Lent',
    PALM_SUNDAY: 'Holy Week', CHRISM_MASS: 'Holy Week', HOLY_THURSDAY: 'Holy Week', GOOD_FRIDAY: 'Holy Week', EASTER_VIGIL: 'Holy Week',
    EASTER_SUNDAY: 'Easter', ASCENSION: 'Easter', PENTECOST: 'Easter',
    TRINITY: 'Ordinary Time', CORPUS_CHRISTI: 'Ordinary Time', SACRED_HEART: 'Ordinary Time', CHRIST_THE_KING: 'Ordinary Time',
};
// Feste innerhalb ihrer Gruppe in Kalenderreihenfolge
const OCC_FEAST_ORDER = ['IMMACULATE_CONCEPTION', 'GUADALUPE', 'CHRISTMAS_VIGIL', 'THE_NATIVITY_DURING_NIGHT', 'CHRISTMAS',
    'SAINT_STEPHEN_FIRST_MARTYR', 'SAINT_JOHN_APOSTLE_AND_EVANGELIST', 'HOLY_INNOCENTS', 'HOLY_FAMILY', 'MARY_MOTHER_OF_GOD', 'HOLY_NAME',
    'EPIPHANY', 'BAPTISM', 'ASH_WEDNESDAY', 'JOSEPH', 'ANNUNCIATION', 'PALM_SUNDAY', 'CHRISM_MASS', 'HOLY_THURSDAY', 'GOOD_FRIDAY',
    'EASTER_VIGIL', 'EASTER_SUNDAY', 'ASCENSION', 'PENTECOST', 'TRINITY', 'CORPUS_CHRISTI', 'SACRED_HEART', 'CHRIST_THE_KING'];

/** Gruppe + Sortierschlüssel eines occasion_key */
function occGroupOf(key) {
    const k = String(key || '');
    let m;
    if ((m = k.match(/^(ADVENT|LENT|EASTER|ORDINARY)\/(\d+)$/))) {
        const g = { ADVENT: 'Advent', LENT: 'Lent', EASTER: 'Easter', ORDINARY: 'Ordinary Time' }[m[1]];
        return { group: g, rank: 1, n: Number(m[2]) };
    }
    if ((m = k.match(/^SEASON\/(\w+)$/))) {
        const g = { ADVENT: 'Advent', CHRISTMAS: 'Christmas', LENT: 'Lent', EASTER: 'Easter', ORDINARY: 'Ordinary Time' }[m[1]] || 'Other';
        return { group: g, rank: 0, n: 0 };
    }
    if ((m = k.match(/^FEAST\/(.+)$/))) {
        const i = OCC_FEAST_ORDER.indexOf(m[1]);
        return { group: OCC_FEAST_GROUP[m[1]] || 'Feasts', rank: 2, n: i >= 0 ? i : 999 };
    }
    return { group: 'Other', rank: 3, n: 0 };
}

/** Kurzer Chip-Text innerhalb der Gruppe („31st Sunday" statt „31st Sunday in Ordinary Time") */
function occShortLabel(key, label, group) {
    const base = String(label || key).replace(/\s*\([ABC]\)\s*$/, '');   // Zyklus steht schon im API-Label
    if (['Advent', 'Lent', 'Easter', 'Ordinary Time'].includes(group)) {
        const m = base.match(/^(\d+\w*) Sunday (?:in|of) /);
        if (m) return `${m[1]} Sunday`;
    }
    return base;
}

/** Zeilen → gruppierte, zusammengefasste Chips: [{ group, chips: [{ key, text, cycles, source, title }] }] */
function groupOccasions(occasions) {
    const byKey = new Map();
    for (const o of occasions || []) {
        const key = String(o.occasion_key || '');
        const e = byKey.get(key) || { key, label: o.label || key, cycles: new Set(), sources: new Set(), reasons: new Set(), slots: new Set() };
        if (o.cycle) e.cycles.add(String(o.cycle));
        e.sources.add(o.source || 'manual');
        if (o.reason) e.reasons.add(String(o.reason));
        if (o.slot) e.slots.add(String(o.slot));
        byKey.set(key, e);
    }
    const groups = new Map();
    for (const e of byKey.values()) {
        const g = occGroupOf(e.key);
        const cycles = [...e.cycles].sort();
        const source = e.sources.has('manual') ? 'manual' : (e.sources.has('olqa-history') ? 'olqa-history' : [...e.sources][0]);
        const title = [...e.sources].join(', ') + (e.slots.size ? ' · ' + [...e.slots].join(', ') : '') + (e.reasons.size ? ' · ' + [...e.reasons].join(' · ') : '');
        const chip = { key: e.key, text: occShortLabel(e.key, e.label, g.group), cycles, source, title, rank: g.rank, n: g.n };
        if (!groups.has(g.group)) groups.set(g.group, []);
        groups.get(g.group).push(chip);
    }
    return OCC_GROUPS.filter(g => groups.has(g)).map(g => ({
        group: g,
        chips: groups.get(g).sort((a, b) => a.rank - b.rank || a.n - b.n || a.text.localeCompare(b.text)),
    }));
}

function occChipHtml(c) {
    return `<span class="cmp-occ-chip cmp-occ-src-${escapeHtml(c.source)}" title="${escapeHtml(c.title)}">${escapeHtml(c.text)}${c.cycles.length ? ` <b>${escapeHtml(c.cycles.join(' '))}</b>` : ''}</span>`;
}

/**
 * Chips der zugewiesenen Anlaesse (HTML): nach Kirchenjahr gruppiert, je Sonntag ein Chip mit allen
 * Zyklen; ab OCC_FOLD_AT Chips bleibt der Rest eingeklappt („+N more", mountOccasionPanel schaltet um).
 */
function assignedChipsHtml(occasions) {
    if (!occasions || !occasions.length) return '<span class="cmp-muted">None assigned yet</span>';
    const groups = groupOccasions(occasions);
    const total = groups.reduce((n, g) => n + g.chips.length, 0);
    const fold = total > OCC_FOLD_AT + 2;   // ab 11 Chips lohnt das Einklappen
    let shown = 0;
    const html = groups.map(g => {
        const parts = g.chips.map(c => {
            const hidden = fold && shown >= OCC_FOLD_AT;
            shown++;
            return hidden ? `<span class="cmp-occ-rest" hidden>${occChipHtml(c)}</span>` : occChipHtml(c);
        });
        const allHidden = fold && parts.every(p => p.startsWith('<span class="cmp-occ-rest"'));
        return `<div class="cmp-occ-group${allHidden ? ' cmp-occ-rest' : ''}"${allHidden ? ' hidden' : ''}><span class="cmp-occ-season">${escapeHtml(g.group)}</span>${parts.join('')}</div>`;
    }).join('');
    const more = fold ? `<button type="button" class="cmp-occ-more" data-occ-more="${total - OCC_FOLD_AT}">+${total - OCC_FOLD_AT} more</button>` : '';
    return html + more;
}

/**
 * Vorschlagsliste mit Haekchen (high = vorausgewaehlt) und „Apply selected".
 * onApply(chosen[]) bekommt die Speicherform (toOccasionChoice). Leere Auswahl → Hinweis.
 */
function renderSuggestionList(container, suggestions, { origin = '', onApply } = {}) {
    ensureCompletionCss();
    const sugg = Array.isArray(suggestions) ? suggestions : [];
    if (!sugg.length) { container.innerHTML = '<div class="cmp-muted">No matching Sundays found.</div>'; return; }
    const originTxt = origin && origin !== 'none' ? ` · text from ${escapeHtml(origin)}` : '';
    container.innerHTML = `
        <div class="cmp-occ-suggest-head">AI suggestions${originTxt}</div>
        ${sugg.map((s, i) => `
            <label class="cmp-occ-row">
                <input type="checkbox" class="cmp-occ-cb" data-i="${i}"${s.confidence === 'high' ? ' checked' : ''}>
                <span class="cmp-occ-label">${escapeHtml(s.label || s.occasion_key)}${s.cycle ? ` (${escapeHtml(s.cycle)})` : ''}</span>
                ${s.confidence ? `<span class="cmp-occ-conf conf-${escapeHtml(s.confidence)}">${escapeHtml(s.confidence)}</span>` : ''}
                ${s.reason ? `<span class="cmp-occ-reason">${escapeHtml(s.reason)}</span>` : ''}
            </label>`).join('')}
        <button type="button" class="cmp-mini-btn cmp-occ-apply">Apply selected</button>`;
    container.querySelector('.cmp-occ-apply').onclick = () => {
        const chosen = [...container.querySelectorAll('.cmp-occ-cb')]
            .filter(c => c.checked)
            .map(c => sugg[Number(c.dataset.i)])
            .filter(Boolean)
            .map(toOccasionChoice);
        if (!chosen.length) { notify.info('Nothing selected'); return; }
        onApply?.(chosen);
    };
}

/** Markup des Panels (Kopf mit ✨/✏️, Chips, Vorschlagsbereich). className wird an die Wurzel gehaengt. */
export function occasionPanelHtml({ title = 'Liturgical Year — Assigned Sundays', className = '', editable = true } = {}) {
    ensureCompletionCss();
    return `
        <div class="cmp-occ${className ? ' ' + escapeHtml(className) : ''}">
            <div class="cmp-occ-head">
                <span>${escapeHtml(title)}</span>
                <span class="cmp-occ-actions">
                    <button type="button" class="cmp-mini-btn cmp-ai-btn" data-occ="analyze">✨ Identify Sundays</button>
                    ${editable ? '<button type="button" class="cmp-mini-btn" data-occ="edit">✏️ Edit</button>' : ''}
                </span>
            </div>
            <div class="cmp-occ-list" data-occ="list"><span class="cmp-muted">Loading…</span></div>
            <div class="cmp-occ-suggest" data-occ="suggest"></div>
        </div>`;
}

/**
 * Panel fuer ein gespeichertes Werk verdrahten (Wurzel = Element aus occasionPanelHtml()).
 * @returns {{ reload(): Promise<void>, analyze(): Promise<void> }}
 */
export function mountOccasionPanel(root, { workId, onChange } = {}) {
    const list = root?.querySelector('[data-occ="list"]');
    const panel = root?.querySelector('[data-occ="suggest"]');
    const btn = root?.querySelector('[data-occ="analyze"]');

    list?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-occ-more]');
        if (!b) return;
        const open = b.classList.toggle('is-open');
        list.querySelectorAll('.cmp-occ-rest').forEach(r => { r.hidden = !open; });
        b.textContent = open ? 'show fewer' : `+${b.dataset.occMore} more`;
    });

    const reload = async () => {
        if (!list) return;
        try {
            const occ = await fetchAssigned(workId);
            if (!list.isConnected) return;
            list.innerHTML = assignedChipsHtml(occ);
        } catch (err) {
            logger.error('[occasion-panel] load assigned failed:', err);
            if (list.isConnected) list.innerHTML = '<span class="cmp-muted">Couldn\'t load</span>';
        }
    };

    const analyze = async () => {
        if (!panel) return;
        if (btn) btn.disabled = true;
        panel.innerHTML = '<div class="cmp-muted">Analyzing… the AI is reading the piece &amp; matching Sunday readings (A/B/C)</div>';
        try {
            const d = await analyzeOccasions(workId);
            if (!panel.isConnected) return;
            if (d.error) { panel.innerHTML = `<div class="cmp-muted">${escapeHtml(d.error)}</div>`; return; }
            const origin = d.lyrics?.origin && d.lyrics.origin !== 'none' ? d.lyrics.origin : '';
            renderSuggestionList(panel, d.suggestions, {
                origin,
                onApply: async (chosen) => {
                    try {
                        const res = await applyOccasions(workId, chosen);
                        notify.success(`Saved ${res.saved ?? chosen.length} Sunday(s)`);
                        panel.innerHTML = '';
                        reload();
                        onChange?.();
                    } catch (err) {
                        logger.error('[occasion-panel] apply occasions failed:', err);
                        notify.error('Could not save Sundays');
                    }
                },
            });
        } catch (err) {
            logger.error('[occasion-panel] analyze failed:', err);
            if (panel.isConnected) panel.innerHTML = '<div class="cmp-muted">Analysis failed.</div>';
        } finally {
            if (btn && btn.isConnected) btn.disabled = false;
        }
    };

    btn?.addEventListener('click', analyze);
    root?.querySelector('[data-occ="edit"]')?.addEventListener('click',
        () => showOccasionEditor(workId, () => { reload(); onChange?.(); }));
    reload();
    return { reload, analyze };
}
