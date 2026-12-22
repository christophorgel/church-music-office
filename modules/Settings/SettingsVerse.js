/**
 * /modules/Settings/SettingsVerse.js
 * Liturgical Calendar — Editor fuer die Tabelle LiturgicalCalendar.
 *
 * Eine Zeile je Fest: Season, Rank, Farbe, Vollstaendigkeit der Lesungen je Lesejahr (A/B/C)
 * und die Gospel Verses (per Doppelklick inline editierbar). Klick auf das Fest oeffnet das
 * breite Modal mit allen Feldern: Stammdaten + Raster Lesejahr A/B/C × Lesungen.
 *
 * Season/Rank/DateType sind DB-Codes (ADVENT, ORDINARY_TIME, SOLEMNITY, SUNDAY_OT …); angezeigt
 * werden lesbare Labels. ORDINARY wurde mit Migration 086 zu ORDINARY_TIME vereinheitlicht.
 *
 * Daten: Writes laufen ueber db-proxy, der fetch-interceptor pflegt den dataService-Cache —
 * danach wird nur aus dem Cache neu gerendert (kein lokales push/patch).
 */

import { showModal } from './Settings.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';

const TABLE = 'LiturgicalCalendar';
const CYCLES = ['A', 'B', 'C'];

// Bekannte Codes in liturgischer Reihenfolge; unbekannte DB-Werte werden hinten angehaengt.
const SEASONS = [
    ['ADVENT', 'Advent'],
    ['CHRISTMAS', 'Christmas'],
    ['LENT', 'Lent'],
    ['HOLY_WEEK', 'Holy Week'],
    ['EASTER', 'Easter'],
    ['ORDINARY_TIME', 'Ordinary Time'],
];
const RANKS = [
    ['SOLEMNITY', 'Solemnity'],
    ['TRIDUUM', 'Triduum'],
    ['FEAST', 'Feast'],
    ['SUNDAY', 'Sunday'],
    ['MEMORIAL', 'Memorial'],
    ['OPTIONAL_MEMORIAL', 'Optional Memorial'],
    ['COMMEMORATION', 'Commemoration'],
    ['SPECIAL', 'Special'],
    ['OPTIONAL', 'Optional'],
    ['WEEKDAY', 'Weekday'],
];
const DATE_TYPES = [
    ['FIXED', 'Fixed date', 'MM-DD, e.g. 12-25'],
    ['MOVEABLE', 'Moveable (Easter/Advent based)', 'e.g. EASTER+49 or ADVENT-7'],
    ['SUNDAY_OT', 'Sunday in Ordinary Time', 'e.g. OT_WEEK_22'],
    ['WEEKDAY', 'Weekday', 'e.g. OT_WEEK_14_5 or EASTER-23'],
];
const COLORS = ['White', 'Green', 'Purple', 'Red', 'Rose', 'Gold'];
// Farbe → Token-Suffix (styles/theme.css --lit-*)
const COLOR_TOKEN = { white: 'white', green: 'green', purple: 'violet', violet: 'violet', red: 'red', rose: 'rose', gold: 'gold' };

// Lesungen je Lesejahr (Spaltenname = `${key}_${cycle}`)
const READINGS = [
    { key: 'L1', label: 'First Reading', max: 255 },
    { key: 'Psalm', label: 'Responsorial Psalm', max: 255 },
    { key: 'L2', label: 'Second Reading', max: 255 },
    { key: 'Gospel', label: 'Gospel', max: 255 },
    { key: 'GospelVerse', label: 'Gospel Verse', max: 255, long: true },
];
const FIELD_MAX = { GospelVerse_A: 1000, GospelVerse_B: 1000, GospelVerse_C: 1000 };   // DB: GospelVerse_* varchar(1000), Rest varchar(255)

const ICON_EDIT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const ICON_DELETE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

// Modul-Zustand (ueberlebt Tab-Wechsel; init rendert immer daraus neu)
const ui = { season: 'all', incomplete: false, query: '' };
let runNo = 0;
let panelEl = null;
let usageByFeast = new Map();   // Feast-Name → Anzahl Dienste mit genau diesem Feast
let inlineEdit = null;          // { cell, textarea, cancelled }

// ============================================================
// HELFER
// ============================================================

const rid = (v) => String(v?.id ?? v?.LiturgicalCalendarID ?? '');
const val = (v, k) => String(v?.[k] ?? v?.fields?.[k] ?? '').trim();
const labelFrom = (list, code) => (list.find(([c]) => c === code)?.[1]) || humanize(code);

function humanize(code) {
    const c = String(code || '').trim();
    if (!c) return '';
    if (c === 'ORDINARY') return 'Ordinary Time';   // Altcode vor Migration 086 (evtl. noch im Browser-Cache)
    return c.toLowerCase().split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function seasonKey(v) {
    const s = val(v, 'Season');
    return s === 'ORDINARY' ? 'ORDINARY_TIME' : s;
}

function rows() {
    return dataService.get(TABLE) || [];
}

/** Optionen aus Bekanntem + tatsaechlich vorkommenden DB-Werten. */
function codeOptions(list, field, current) {
    const known = list.map(([c]) => c);
    const extra = [...new Set(rows().map(v => val(v, field)).filter(c => c && !known.includes(c) && !(field === 'Season' && c === 'ORDINARY')))];
    const all = [...list.map(([c, l]) => [c, l]), ...extra.map(c => [c, humanize(c)])];
    if (current && !all.some(([c]) => c === current)) all.push([current, humanize(current)]);
    return all.map(([c, l]) => `<option value="${escapeHtml(c)}"${c === current ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('');
}

/** Fehlende Pflicht-Lesungen je Lesejahr. L2 zaehlt nur bei Sonntagen oder wenn das Fest ueberhaupt eine zweite Lesung fuehrt. */
function missingByCycle(v) {
    const needsL2 = val(v, 'Rank') === 'SUNDAY' || CYCLES.some(c => val(v, `L2_${c}`));
    const out = {};
    for (const c of CYCLES) {
        out[c] = READINGS
            .filter(r => r.key !== 'L2' || needsL2)
            .filter(r => !val(v, `${r.key}_${c}`))
            .map(r => r.label);
    }
    return out;
}

const isIncomplete = (v) => CYCLES.some(c => missingByCycle(v)[c].length);

async function httpError(res, fallback) {
    let msg = fallback;
    if (res.status === 403) msg = 'Not allowed';
    else if (res.status === 429) msg = 'Too many requests — please wait a minute and try again';
    else {
        const body = await res.json().catch(() => null);
        if (body?.error) msg = `${fallback}: ${body.error}`;
    }
    const err = new Error(msg);
    err.userFacing = true;
    return err;
}

// ============================================================
// INIT + SEITE
// ============================================================

export async function initVerse(panel) {
    const myRun = ++runNo;
    panelEl = panel;
    panel.innerHTML = `<div class="settings-page lc-page"><p class="lc-loading">Loading liturgical calendar…</p></div>`;
    try {
        await Promise.all([
            dataService.load(TABLE, true),
            dataService.load('Dienste'),
        ]);
    } catch (e) {
        logger.error('[LiturgicalCalendar] load failed', e);
        if (myRun === runNo && panel.isConnected) {
            panel.innerHTML = `<div class="settings-page lc-page"><p class="lc-error">Could not load the liturgical calendar.</p></div>`;
        }
        return;
    }
    if (myRun !== runNo || !panel.isConnected) return;
    rebuildUsage();
    renderPage(panel);
}

function rebuildUsage() {
    usageByFeast = new Map();
    for (const d of (dataService.get('Dienste') || [])) {
        const f = val(d, 'Feast');
        if (f) usageByFeast.set(f, (usageByFeast.get(f) || 0) + 1);
    }
}

function renderPage(panel) {
    panel.innerHTML = `
    <div class="settings-page lc-page">
        <header class="settings-page-head">
            <h2>Liturgical Calendar</h2>
            <p class="settings-page-desc">
                Feasts with their season, rank, liturgical color and the readings for Years A, B and C.
                Services and the AI suggestions look up readings and gospel verses here.
                Click a feast to edit all fields; double-click a gospel verse to edit it in place.
            </p>
        </header>

        <div class="toolbar-card">
            <div class="toolbar-row">
                <div class="toolbar-group">
                    <div class="field-group">
                        <label for="lcSearch">Search</label>
                        <input type="search" id="lcSearch" class="field-input lc-search" placeholder="Feast, date code, reading…" autocomplete="off" value="${escapeHtml(ui.query)}">
                    </div>
                </div>
                <div class="toolbar-group">
                    <span class="lc-count" id="lcCount"></span>
                    <button type="button" class="btn btn-primary" id="lcAdd">${ICON_PLUS}<span>Add Entry</span></button>
                </div>
            </div>
        </div>

        <div class="filter-bar">
            <div class="filter-group" id="lcSeasonFilter" role="group" aria-label="Season"></div>
            <div class="filter-group">
                <button type="button" class="filter-btn lc-incomplete-btn" id="lcIncomplete" aria-pressed="false"></button>
            </div>
        </div>

        <div class="settings-table-wrap">
            <table class="data-table lc-table">
                <thead>
                    <tr>
                        <th>Feast</th>
                        <th>Season</th>
                        <th>Rank</th>
                        <th>Readings</th>
                        <th>Gospel Verse A</th>
                        <th>Gospel Verse B</th>
                        <th>Gospel Verse C</th>
                        <th class="lc-col-act" aria-label="Actions"></th>
                    </tr>
                </thead>
                <tbody id="lcBody"></tbody>
            </table>
        </div>
    </div>`;

    bindPage(panel);
    renderBody();
}

/** Filterleiste + Tabellenkoerper aus dem Cache neu aufbauen; Suchfeld bleibt unberuehrt. */
function renderBody() {
    const panel = panelEl;
    if (!panel?.isConnected) return;
    const body = panel.querySelector('#lcBody');
    if (!body) return;

    const all = rows();
    const sorted = [...all].sort((a, b) => {
        const sa = SEASONS.findIndex(([c]) => c === seasonKey(a));
        const sb = SEASONS.findIndex(([c]) => c === seasonKey(b));
        return (sa < 0 ? 99 : sa) - (sb < 0 ? 99 : sb) || val(a, 'Feast').localeCompare(val(b, 'Feast'), undefined, { numeric: true });
    });
    body.innerHTML = sorted.length
        ? sorted.map(renderRow).join('') + `<tr class="lc-norows" hidden><td colspan="8" class="lc-empty">No entries match the filter.</td></tr>`
        : `<tr><td colspan="8" class="lc-empty">No entries yet.</td></tr>`;

    // Season-Filter mit Zaehlern (Codes aus den Daten)
    const counts = new Map();
    for (const v of all) counts.set(seasonKey(v) || '', (counts.get(seasonKey(v) || '') || 0) + 1);
    const codes = [...SEASONS.map(([c]) => c).filter(c => counts.has(c)), ...[...counts.keys()].filter(c => !SEASONS.some(([k]) => k === c))];
    if (ui.season !== 'all' && !counts.has(ui.season)) ui.season = 'all';
    panel.querySelector('#lcSeasonFilter').innerHTML =
        `<button type="button" class="filter-btn${ui.season === 'all' ? ' active' : ''}" data-season="all">All <span class="lc-fcount">${all.length}</span></button>` +
        codes.map(c => `<button type="button" class="filter-btn${ui.season === c ? ' active' : ''}" data-season="${escapeHtml(c)}">${escapeHtml(c ? labelFrom(SEASONS, c) : 'No season')} <span class="lc-fcount">${counts.get(c)}</span></button>`).join('');

    const incompleteCount = all.filter(isIncomplete).length;
    const incBtn = panel.querySelector('#lcIncomplete');
    incBtn.innerHTML = `Incomplete <span class="lc-fcount">${incompleteCount}</span>`;
    incBtn.classList.toggle('active', ui.incomplete);
    incBtn.setAttribute('aria-pressed', String(ui.incomplete));

    applyFilter();
}

function renderRow(v) {
    const id = rid(v);
    const feast = val(v, 'Feast');
    const missing = missingByCycle(v);
    const incomplete = CYCLES.some(c => missing[c].length);
    const color = val(v, 'Color');
    const token = COLOR_TOKEN[color.toLowerCase()];
    const rank = val(v, 'Rank');
    const search = [feast, val(v, 'DateCode'), labelFrom(SEASONS, seasonKey(v)), labelFrom(RANKS, rank), color,
        ...CYCLES.flatMap(c => READINGS.map(r => val(v, `${r.key}_${c}`)))].join(' ').toLowerCase();

    const cycleChips = CYCLES.map(c => missing[c].length
        ? `<span class="lc-cycle is-missing" title="${escapeHtml(`Year ${c} missing: ${missing[c].join(', ')}`)}">${c}</span>`
        : `<span class="lc-cycle is-complete" title="Year ${c} complete">${c}</span>`).join('');

    const verseCell = (c) => {
        const text = val(v, `GospelVerse_${c}`);
        return `<td class="lc-verse${text ? '' : ' is-empty'}" data-field="GospelVerse_${c}" data-id="${escapeHtml(id)}" tabindex="0"
                    title="${escapeHtml(text ? `${text}\n\nDouble-click to edit` : 'Double-click to add')}">${text ? escapeHtml(text) : '<span class="lc-missing-text">missing</span>'}</td>`;
    };

    return `<tr class="lc-row${incomplete ? ' is-incomplete' : ''}" data-id="${escapeHtml(id)}" data-season="${escapeHtml(seasonKey(v))}" data-incomplete="${incomplete ? '1' : '0'}" data-search="${escapeHtml(search)}">
        <td class="lc-feast">
            <button type="button" class="lc-feast-btn" data-edit="${escapeHtml(id)}">${escapeHtml(feast || 'Untitled')}</button>
            <div class="lc-sub">${escapeHtml(val(v, 'DateCode') || '—')}${token ? ` · <span class="lc-color"><span class="lc-swatch" style="--lc-swatch: var(--lit-${token})"></span>${escapeHtml(color)}</span>` : (color ? ` · ${escapeHtml(color)}` : '')}</div>
        </td>
        <td class="lc-nowrap">${escapeHtml(labelFrom(SEASONS, seasonKey(v)) || '—')}</td>
        <td class="lc-nowrap">${rank ? `<span class="ip-pill ${rankTint(rank)}">${escapeHtml(labelFrom(RANKS, rank))}</span>` : '—'}</td>
        <td class="lc-nowrap"><span class="lc-cycles">${cycleChips}</span></td>
        ${CYCLES.map(verseCell).join('')}
        <td class="lc-col-act">
            ${deleteButton(v)}
            <button type="button" class="settings-icon-btn" data-edit="${escapeHtml(id)}" aria-label="Edit ${escapeHtml(feast)}" title="Edit">${ICON_EDIT}</button>
        </td>
    </tr>`;
}

function rankTint(rank) {
    if (rank === 'SOLEMNITY' || rank === 'TRIDUUM') return 'tint-gold';
    if (rank === 'FEAST') return 'tint-purple';
    if (rank === 'SUNDAY') return 'tint-blue';
    return 'tint-slate';
}

function deleteButton(v) {
    const used = usageByFeast.get(val(v, 'Feast')) || 0;
    const feast = val(v, 'Feast');
    if (used > 0) {
        const tip = `Used by ${used} service${used === 1 ? '' : 's'} (feast name)`;
        return `<span title="${escapeHtml(tip)}"><button type="button" class="settings-icon-btn" disabled aria-label="${escapeHtml(tip)}">${ICON_DELETE}</button></span>`;
    }
    return `<button type="button" class="settings-icon-btn lc-delete" data-delete="${escapeHtml(rid(v))}" aria-label="Delete ${escapeHtml(feast)}" title="Delete">${ICON_DELETE}</button>`;
}

function applyFilter() {
    const panel = panelEl;
    const body = panel?.querySelector('#lcBody');
    if (!body) return;
    const q = ui.query.trim().toLowerCase();
    let shown = 0;
    body.querySelectorAll('.lc-row').forEach(tr => {
        const ok = (ui.season === 'all' || tr.dataset.season === ui.season)
            && (!ui.incomplete || tr.dataset.incomplete === '1')
            && (!q || tr.dataset.search.includes(q));
        tr.hidden = !ok;
        if (ok) shown++;
    });
    const noRows = body.querySelector('.lc-norows');
    if (noRows) noRows.hidden = shown > 0;
    const count = panel.querySelector('#lcCount');
    if (count) count.textContent = `${shown} of ${rows().length} entries`;
}

function bindPage(panel) {
    const page = panel.querySelector('.lc-page');

    panel.querySelector('#lcSearch').addEventListener('input', (e) => {
        ui.query = e.target.value;
        applyFilter();
    });
    panel.querySelector('#lcAdd').addEventListener('click', () => openEntryModal(null));

    panel.querySelector('#lcSeasonFilter').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-season]');
        if (!btn) return;
        ui.season = btn.dataset.season;
        panel.querySelectorAll('#lcSeasonFilter .filter-btn').forEach(b => b.classList.toggle('active', b === btn));
        applyFilter();
    });
    panel.querySelector('#lcIncomplete').addEventListener('click', (e) => {
        ui.incomplete = !ui.incomplete;
        e.currentTarget.classList.toggle('active', ui.incomplete);
        e.currentTarget.setAttribute('aria-pressed', String(ui.incomplete));
        applyFilter();
    });

    page.addEventListener('click', (e) => {
        const edit = e.target.closest('[data-edit]');
        if (edit) {
            const v = rows().find(x => rid(x) === edit.dataset.edit);
            if (v) openEntryModal(v);
            return;
        }
        const del = e.target.closest('[data-delete]');
        if (del) deleteEntry(del.dataset.delete);
    });
    page.addEventListener('dblclick', (e) => {
        const cell = e.target.closest('td.lc-verse');
        if (cell && !cell.classList.contains('editing')) startInlineEdit(cell);
    });
    page.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        const cell = e.target.closest?.('td.lc-verse');
        if (cell && e.target === cell) { e.preventDefault(); startInlineEdit(cell); }
    });
}

// ============================================================
// LOESCHEN
// ============================================================

async function deleteEntry(id) {
    const v = rows().find(x => rid(x) === id);
    if (!v) return;
    const used = usageByFeast.get(val(v, 'Feast')) || 0;
    if (used > 0) { notify.warning(`Used by ${used} services — cannot delete`); return; }

    const ok = await confirm({
        title: 'Delete Entry',
        message: `Delete "${val(v, 'Feast')}"?`,
        details: 'Its readings and gospel verses will no longer be found for services. This cannot be undone.',
        danger: true,
    });
    if (!ok) return;
    try {
        const res = await fetch(`/api/db-proxy.php?table=${TABLE}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!res.ok) throw await httpError(res, 'Could not delete entry');
        notify.success('Entry deleted');
        renderBody();
    } catch (err) {
        logger.error('[LiturgicalCalendar] delete failed', err);
        notify.error(err.userFacing ? err.message : 'Could not delete entry');
    }
}

// ============================================================
// MODAL (alle Felder)
// ============================================================

function openEntryModal(v) {
    const isEdit = !!v;
    const f = (k) => escapeHtml(val(v, k));
    const dateType = val(v, 'DateType');
    const dtHint = (DATE_TYPES.find(([c]) => c === dateType) || [])[2] || 'Format depends on the date type';
    const missing = v ? missingByCycle(v) : null;

    const readingRows = READINGS.map(r => `
        <tr>
            <th scope="row">${escapeHtml(r.label)}</th>
            ${CYCLES.map(c => {
                const name = `${r.key}_${c}`;
                const max = FIELD_MAX[name] || r.max;
                const miss = missing && missing[c].includes(r.label) ? ' is-missing' : '';
                return r.long
                    ? `<td><textarea class="field-input lc-grid-input${miss}" data-field="${name}" rows="3" maxlength="${max}" aria-label="${escapeHtml(`${r.label} Year ${c}`)}">${f(name)}</textarea></td>`
                    : `<td><input type="text" class="field-input lc-grid-input${miss}" data-field="${name}" maxlength="${max}" value="${f(name)}" aria-label="${escapeHtml(`${r.label} Year ${c}`)}"></td>`;
            }).join('')}
        </tr>`).join('');

    const body = `
    <div class="lc-modal">
        <div class="lc-modal-grid">
            <div class="field-group lc-span-2">
                <label for="lcFeast">Feast *</label>
                <input type="text" id="lcFeast" class="field-input" maxlength="255" value="${f('Feast')}" placeholder="e.g. 4th Sunday in Ordinary Time">
            </div>
            <div class="field-group">
                <label for="lcSeason">Season</label>
                <select id="lcSeason" class="field-select">
                    <option value="">—</option>${codeOptions(SEASONS, 'Season', v ? seasonKey(v) : ui.season !== 'all' ? ui.season : '')}
                </select>
            </div>
            <div class="field-group">
                <label for="lcRank">Rank</label>
                <select id="lcRank" class="field-select">
                    <option value="">—</option>${codeOptions(RANKS, 'Rank', val(v, 'Rank'))}
                </select>
            </div>
            <div class="field-group">
                <label for="lcColor">Color</label>
                <select id="lcColor" class="field-select">
                    <option value="">—</option>${codeOptions(COLORS.map(c => [c, c]), 'Color', val(v, 'Color'))}
                </select>
            </div>
            <div class="field-group">
                <label for="lcDateType">Date Type</label>
                <select id="lcDateType" class="field-select">
                    <option value="">—</option>${codeOptions(DATE_TYPES.map(([c, l]) => [c, l]), 'DateType', dateType)}
                </select>
            </div>
            <div class="field-group">
                <label for="lcDateCode">Date Code</label>
                <input type="text" id="lcDateCode" class="field-input" maxlength="255" value="${f('DateCode')}" placeholder="${escapeHtml(dtHint)}">
            </div>
        </div>

        <div class="lc-readings-head">
            <h4>Readings</h4>
            <button type="button" class="btn btn-secondary lc-copy-a" id="lcCopyA" title="Fill empty Year B and C fields with Year A">Copy Year A to empty B/C</button>
        </div>
        <div class="settings-table-wrap lc-grid-wrap">
            <table class="lc-grid">
                <thead><tr><th></th>${CYCLES.map(c => `<th>Year ${c}</th>`).join('')}</tr></thead>
                <tbody>${readingRows}</tbody>
            </table>
        </div>
        <p class="lc-hint">Highlighted fields are missing. The second reading is only required for Sundays and for feasts that have one.</p>
    </div>`;

    showModal(isEdit ? 'Edit Liturgical Entry' : 'Add Liturgical Entry', body, async () => {
        const modal = document.querySelector('.settings-modal .lc-modal');
        if (!modal) return false;
        const get = (sel) => modal.querySelector(sel)?.value.trim() ?? '';
        const feast = get('#lcFeast');
        if (!feast) {
            notify.error('Feast name is required');
            modal.querySelector('#lcFeast')?.focus();
            return false;
        }
        const fields = {
            Feast: feast,
            Season: get('#lcSeason') || null,
            Rank: get('#lcRank') || null,
            Color: get('#lcColor') || null,
            DateType: get('#lcDateType') || null,
            DateCode: get('#lcDateCode') || null,
        };
        modal.querySelectorAll('.lc-grid-input').forEach(inp => { fields[inp.dataset.field] = inp.value.trim() || null; });

        const url = isEdit ? `/api/db-proxy.php?table=${TABLE}&id=${encodeURIComponent(rid(v))}` : `/api/db-proxy.php?table=${TABLE}`;
        const res = await fetch(url, {
            method: isEdit ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields }),
        });
        if (!res.ok) throw await httpError(res, isEdit ? 'Could not save entry' : 'Could not create entry');
        notify.success(isEdit ? `"${feast}" saved` : `"${feast}" added`);
        renderBody();
    }, { wide: true, saveLabel: isEdit ? 'Save' : 'Add Entry' });

    // Modal-Inhalt steht synchron im DOM → Hilfen binden
    const modal = document.querySelector('.settings-modal .lc-modal');
    if (!modal) return;
    modal.querySelector('#lcDateType')?.addEventListener('change', (e) => {
        const hint = (DATE_TYPES.find(([c]) => c === e.target.value) || [])[2] || 'Format depends on the date type';
        modal.querySelector('#lcDateCode')?.setAttribute('placeholder', hint);
    });
    modal.querySelector('#lcCopyA')?.addEventListener('click', () => {
        let n = 0;
        for (const r of READINGS) {
            const a = modal.querySelector(`[data-field="${r.key}_A"]`)?.value.trim();
            if (!a) continue;
            for (const c of ['B', 'C']) {
                const inp = modal.querySelector(`[data-field="${r.key}_${c}"]`);
                if (inp && !inp.value.trim()) { inp.value = a.slice(0, Number(inp.maxLength) > 0 ? Number(inp.maxLength) : undefined); inp.classList.remove('is-missing'); n++; }
            }
        }
        notify.info(n ? `${n} field${n === 1 ? '' : 's'} filled from Year A` : 'Nothing to copy');
    });
    modal.addEventListener('input', (e) => {
        if (e.target.classList?.contains('lc-grid-input') && e.target.value.trim()) e.target.classList.remove('is-missing');
    });
}

// ============================================================
// INLINE-EDIT (Gospel Verses)
// ============================================================

function startInlineEdit(cell) {
    if (inlineEdit) finishInlineEdit(false);
    const v = rows().find(x => rid(x) === cell.dataset.id);
    if (!v) return;
    const field = cell.dataset.field;
    const original = val(v, field);

    const textarea = document.createElement('textarea');
    textarea.className = 'field-input lc-inline-input';
    textarea.rows = 3;
    textarea.maxLength = FIELD_MAX[field] || 255;
    textarea.value = original;

    inlineEdit = { cell, textarea, field, id: cell.dataset.id, original, originalHtml: cell.innerHTML, done: false };
    cell.classList.add('editing');
    cell.innerHTML = '';
    cell.appendChild(textarea);
    textarea.focus();
    textarea.select();

    textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finishInlineEdit(false);      // Abbrechen — der folgende blur speichert NICHT mehr
        } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            finishInlineEdit(true);
        }
    });
    textarea.addEventListener('blur', () => finishInlineEdit(true));
}

async function finishInlineEdit(save) {
    const ed = inlineEdit;
    if (!ed || ed.done) return;
    ed.done = true;
    inlineEdit = null;

    const value = ed.textarea.value.trim();
    const restore = () => {
        if (!ed.cell.isConnected) return;
        ed.cell.classList.remove('editing');
        ed.cell.innerHTML = ed.originalHtml;
    };
    if (!save || value === ed.original) { restore(); return; }

    const cycle = ed.field.slice(-1);
    try {
        const res = await fetch(`/api/db-proxy.php?table=${TABLE}&id=${encodeURIComponent(ed.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { [ed.field]: value || null } }),
        });
        if (!res.ok) throw await httpError(res, 'Could not save gospel verse');
        notify.success(`Gospel verse (Year ${cycle}) ${value ? 'updated' : 'cleared'}`);
        renderBody();
    } catch (err) {
        logger.error('[LiturgicalCalendar] inline save failed', err);
        notify.error(err.userFacing ? err.message : 'Could not save gospel verse');
        restore();
    }
}
