/**
 * /modules/Privat/Privat.js
 * Private Income — zusätzliche Einkünfte je Jahr (Tabelle PrivatEinkommen).
 *
 * Lifecycle: app.js setzt bei jedem Besuch frisches Markup ein und ruft init() erneut —
 * Listener hängen deshalb nur an Elementen dieses Markups (keine document-Listener),
 * der State (Jahr, Suche) überlebt den Tab-Wechsel. Eine Laufnummer verwirft veraltete Läufe.
 */

import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { $, escapeHtml, formatMoney, ymToString } from '/src/core/utils.js';
import { parishToday, weekdayName, parseDay, dayParts, formatMonth } from '/src/core/parish-time.js';
import { attachUsDateInput, formatUsDate } from '/src/core/us-datetime.js';
import { modalManager } from '/src/components/modal-manager.js';

const TABLE = 'PrivatEinkommen';

// Werte = gespeicherte DB-Werte (bestehende Einträge nutzen genau diese)
const TYPES = [
    { value: 'Wedding',       tint: 'gold' },
    { value: 'Funeral',       tint: 'purple' },
    { value: 'Recital',       tint: 'green' },
    { value: 'Extra Service', tint: 'blue' },
    { value: 'Other',         tint: 'slate' },
];
const SOURCES = [
    { value: 'Private',      tint: 'purple' },
    { value: 'Funeral Home', tint: 'blue' },
    { value: 'Church',       tint: 'gold' },
];

const state = {
    items: [],
    year: null,
    search: '',
    loaded: false,
};
let initRun = 0;
let dateCtl = null;
let saving = false;

// ============================================================
// HELPER
// ============================================================

const yearOf = (iso) => { const d = parseDay(String(iso ?? '').slice(0, 10)); return d ? dayParts(d).year : null; };
const monthOf = (iso) => { const d = parseDay(String(iso ?? '').slice(0, 10)); return d ? dayParts(d).month : 0; };
const amountOf = (r) => Number(r.Betrag) || 0;
const sum = (rows) => rows.reduce((s, r) => s + amountOf(r), 0);
const tintOf = (list, value) => list.find(x => x.value === value)?.tint || 'slate';
const currentYear = () => Number(parishToday().slice(0, 4));

function pill(list, value) {
    if (!value) return '<span class="privat-muted">—</span>';
    return `<span class="ip-pill tint-${tintOf(list, value)}">${escapeHtml(value)}</span>`;
}

function optionsHtml(list, selected) {
    const values = list.map(x => x.value);
    // Unbekannter Altwert bleibt wählbar statt stillschweigend überschrieben zu werden
    if (selected && !values.includes(selected)) values.push(selected);
    return values.map(v => `<option value="${escapeHtml(v)}"${v === selected ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
}

function yearsAvailable() {
    const years = new Set(state.items.map(r => yearOf(r.Datum)).filter(Boolean));
    years.add(currentYear());
    return [...years].sort((a, b) => b - a);
}

function rowsForYear(year) {
    return state.items.filter(r => yearOf(r.Datum) === year);
}

function matchesSearch(r) {
    const q = state.search.trim().toLowerCase();
    if (!q) return true;
    return [r.Art, r.Quelle, r.Notiz, formatUsDate(r.Datum)].some(v => String(v || '').toLowerCase().includes(q));
}

// ============================================================
// DATEN
// ============================================================

async function loadItems(force = false) {
    const raw = await dataService.load(TABLE, force) || [];
    state.items = raw
        .map(r => (r.fields ? { id: r.id, ...r.fields } : r))
        .filter(r => r && r.Datum)
        .sort((a, b) => String(a.Datum).localeCompare(String(b.Datum)) || (a.id - b.id));
    state.loaded = true;
}

// ============================================================
// RENDER
// ============================================================

function render() {
    renderYearSelect();
    renderSummary();
    renderBreakdown();
    renderTable();
}

function renderYearSelect() {
    const sel = $('#privatYear');
    if (!sel) return;
    const years = yearsAvailable();
    if (!state.year || !years.includes(state.year)) state.year = years.includes(currentYear()) ? currentYear() : years[0];
    sel.innerHTML = years.map(y => `<option value="${y}"${y === state.year ? ' selected' : ''}>${y}</option>`).join('');
    const idx = years.indexOf(state.year);
    // Liste ist absteigend: „zurück" = älteres Jahr = höherer Index
    const prev = $('#privatPrevYear'), next = $('#privatNextYear');
    if (prev) prev.disabled = idx >= years.length - 1;
    if (next) next.disabled = idx <= 0;
}

function renderSummary() {
    const rows = rowsForYear(state.year);
    const total = sum(rows);
    const prevTotal = sum(rowsForYear(state.year - 1));
    const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };

    set('#privatTotal', formatMoney(total));
    set('#privatCount', String(rows.length));
    set('#privatAverage', rows.length ? formatMoney(total / rows.length) : '–');
    set('#privatCompareLabel', `Compared to ${state.year - 1}`);

    const cmp = $('#privatCompare');
    if (cmp) {
        cmp.classList.remove('pos', 'neg');
        if (!prevTotal) {
            cmp.textContent = rows.length ? 'No entries' : '–';
        } else {
            const diff = total - prevTotal;
            const pct = Math.round((diff / prevTotal) * 100);
            cmp.textContent = `${diff >= 0 ? '+' : '−'}${formatMoney(Math.abs(diff))} (${diff >= 0 ? '+' : '−'}${Math.abs(pct)}%)`;
            cmp.classList.add(diff >= 0 ? 'pos' : 'neg');
        }
    }
}

function renderBreakdown() {
    const box = $('#privatBreakdown');
    if (!box) return;
    const rows = rowsForYear(state.year);
    if (!rows.length) { box.hidden = true; box.innerHTML = ''; return; }

    const total = sum(rows) || 1;
    const group = (key, list) => {
        const map = new Map();
        for (const r of rows) {
            const k = r[key] || '—';
            const g = map.get(k) || { count: 0, amount: 0 };
            g.count++; g.amount += amountOf(r);
            map.set(k, g);
        }
        return [...map.entries()]
            .sort((a, b) => b[1].amount - a[1].amount)
            .map(([k, g]) => `
                <tr>
                    <td>${pill(list, k === '—' ? '' : k)}</td>
                    <td class="num privat-muted">${g.count}</td>
                    <td class="privat-share"><div class="ip-progress"><div class="ip-progress-fill" style="width:${Math.round((g.amount / total) * 100)}%"></div></div></td>
                    <td class="num privat-strong">${escapeHtml(formatMoney(g.amount))}</td>
                </tr>`).join('');
    };
    const card = (title, body) => `
        <section class="privat-breakdown-card">
            <h3>${title}</h3>
            <table class="privat-breakdown-table"><tbody>${body}</tbody></table>
        </section>`;

    box.innerHTML = card('By type', group('Art', TYPES)) + card('By source', group('Quelle', SOURCES));
    box.hidden = false;
}

function renderTable() {
    const tbody = $('#privatTbody');
    const tfoot = $('#privatTfoot');
    if (!tbody) return;

    if (!state.loaded) return;
    const yearRows = rowsForYear(state.year);
    const rows = yearRows.filter(matchesSearch);

    if (!rows.length) {
        const msg = yearRows.length ? 'No entries match your search.' : `No entries for ${state.year}.`;
        tbody.innerHTML = `<tr><td colspan="6" class="privat-empty">${escapeHtml(msg)}</td></tr>`;
        if (tfoot) tfoot.hidden = true;
        return;
    }

    let lastMonth = null;
    const html = [];
    for (const r of rows) {
        const m = monthOf(r.Datum);
        if (m !== lastMonth) {
            const monthRows = rows.filter(x => monthOf(x.Datum) === m);
            html.push(`<tr class="privat-month"><td colspan="4">${escapeHtml(formatMonth(ymToString(state.year, m), 'name'))}</td><td class="num">${escapeHtml(formatMoney(sum(monthRows)))}</td><td></td></tr>`);
            lastMonth = m;
        }
        html.push(`
            <tr class="privat-row" data-id="${escapeHtml(String(r.id))}" title="Click to edit">
                <td class="privat-col-date"><span class="privat-weekday">${escapeHtml(weekdayName(r.Datum))}</span> ${escapeHtml(formatUsDate(r.Datum))}</td>
                <td>${pill(TYPES, r.Art)}</td>
                <td>${pill(SOURCES, r.Quelle)}</td>
                <td class="privat-col-note">${escapeHtml(r.Notiz || '')}</td>
                <td class="num privat-strong">${escapeHtml(formatMoney(r.Betrag))}</td>
                <td class="privat-col-action">
                    <button type="button" class="privat-icon-btn" data-edit="${escapeHtml(String(r.id))}" aria-label="Edit entry" title="Edit">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
                    </button>
                </td>
            </tr>`);
    }
    tbody.innerHTML = html.join('');

    if (tfoot) {
        tfoot.hidden = false;
        const foot = $('#privatTotalFoot');
        if (foot) foot.textContent = formatMoney(sum(rows));
        const hint = $('#privatTotalHint');
        if (hint) hint.textContent = rows.length !== yearRows.length ? `(${rows.length} of ${yearRows.length} entries)` : '';
    }
}

// ============================================================
// MODAL
// ============================================================

function openEntry(record = null) {
    const modal = $('#privatModal');
    if (!modal) return;
    $('#privatModalTitle').textContent = record ? 'Edit Entry' : 'Add Entry';
    modal.dataset.id = record ? String(record.id) : '';
    $('#privatArt').innerHTML = optionsHtml(TYPES, record?.Art || 'Wedding');
    $('#privatQuelle').innerHTML = optionsHtml(SOURCES, record?.Quelle || 'Private');
    $('#privatBetrag').value = record ? (record.Betrag ?? '') : '';
    $('#privatNotiz').value = record?.Notiz || '';
    // Neuer Eintrag im gewählten Jahr: heute, falls es das laufende Jahr ist, sonst 1. Januar
    const defaultDate = state.year === currentYear() ? parishToday() : `${state.year}-01-01`;
    dateCtl?.setValue(record?.Datum ? String(record.Datum).slice(0, 10) : defaultDate);
    $('#privatDeleteBtn').hidden = !record;

    modal.hidden = false;
    modalManager.open(modal, { closeOnEsc: true, closeOnBackdrop: false, onClose: () => { modal.hidden = true; } });
    setTimeout(() => $('#privatBetrag')?.focus(), 50);
}

function closeEntry() {
    const modal = $('#privatModal');
    if (modal && !modal.hidden) modalManager.close(modal);
}

async function saveEntry() {
    if (saving) return;
    const modal = $('#privatModal');
    const id = modal?.dataset.id || '';
    const datum = dateCtl?.getValue() || null;
    const betrag = parseFloat($('#privatBetrag').value);
    const fields = {
        Datum: datum,
        Art: $('#privatArt').value,
        Quelle: $('#privatQuelle').value,
        Betrag: Math.round(betrag * 100) / 100,
        Notiz: $('#privatNotiz').value.trim() || null,
    };

    if (!datum) { notify.error('Please enter a valid date (MM/DD/YYYY).'); return; }
    if (!Number.isFinite(betrag) || betrag < 0) { notify.error('Please enter an amount of $0.00 or more.'); return; }

    saving = true;
    const btn = $('#privatSubmit');
    if (btn) btn.disabled = true;
    try {
        const ok = id ? await dataService.update(TABLE, id, fields) : await dataService.create(TABLE, fields);
        if (!ok) throw new Error('write failed');
        notify.success(id ? 'Entry updated' : 'Entry added');
        state.year = yearOf(datum) || state.year;
        await loadItems(true);
        closeEntry();
        render();
    } catch (e) {
        logger.error('[Privat] save failed', e);
        notify.error('Could not save the entry. Please try again.');
    } finally {
        saving = false;
        if (btn) btn.disabled = false;
    }
}

async function deleteEntry() {
    const id = $('#privatModal')?.dataset.id;
    const record = state.items.find(r => String(r.id) === String(id));
    if (!record) return;
    const ok = await confirm({
        title: 'Delete entry?',
        message: `${record.Art || 'Entry'} on ${formatUsDate(record.Datum)} — ${formatMoney(record.Betrag)}`,
        confirmText: 'Delete',
        danger: true,
    });
    if (!ok) return;
    const success = await dataService.delete(TABLE, id);
    if (!success) { notify.error('Could not delete the entry.'); return; }
    notify.success('Entry deleted');
    await loadItems(true);
    closeEntry();
    render();
}

// ============================================================
// CSV
// ============================================================

function exportCsv() {
    const rows = rowsForYear(state.year).filter(matchesSearch);
    if (!rows.length) { notify.info(`No entries for ${state.year}.`); return; }
    // Formel-Injection in Tabellenprogrammen verhindern (=, +, -, @ am Anfang)
    const cell = (v) => {
        let s = String(v ?? '');
        if (/^[=+\-@]/.test(s)) s = `'${s}`;
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [['Date', 'Type', 'Source', 'Amount', 'Note'].join(',')];
    for (const r of rows) {
        lines.push([formatUsDate(r.Datum), r.Art, r.Quelle, amountOf(r).toFixed(2), r.Notiz].map(cell).join(','));
    }
    lines.push(['Total', '', '', sum(rows).toFixed(2), ''].map(cell).join(','));

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `private-income-${state.year}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================
// EVENTS (frisches Markup je Besuch)
// ============================================================

function bind() {
    const yearSel = $('#privatYear');
    yearSel?.addEventListener('change', () => { state.year = Number(yearSel.value); render(); });
    const step = (dir) => {
        const years = yearsAvailable();
        const idx = years.indexOf(state.year) + dir;
        if (idx >= 0 && idx < years.length) { state.year = years[idx]; render(); }
    };
    $('#privatPrevYear')?.addEventListener('click', () => step(1));
    $('#privatNextYear')?.addEventListener('click', () => step(-1));

    const search = $('#privatSearch');
    if (search) {
        search.value = state.search;
        search.addEventListener('input', () => { state.search = search.value; renderTable(); });
    }

    $('#privatAddBtn')?.addEventListener('click', () => openEntry(null));
    $('#privatExportBtn')?.addEventListener('click', exportCsv);
    $('#privatModalClose')?.addEventListener('click', closeEntry);
    $('#privatCancel')?.addEventListener('click', closeEntry);
    $('#privatSubmit')?.addEventListener('click', saveEntry);
    $('#privatDeleteBtn')?.addEventListener('click', deleteEntry);
    $('#privatModal')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); saveEntry(); }
    });

    $('#privatTbody')?.addEventListener('click', (e) => {
        const row = e.target.closest('[data-edit], .privat-row');
        if (!row) return;
        const id = row.dataset.edit || row.dataset.id;
        const record = state.items.find(r => String(r.id) === String(id));
        if (record) openEntry(record);
    });

    const dateInput = $('#privatDatum');
    dateCtl = dateInput ? attachUsDateInput(dateInput, { initial: parishToday(), showPreview: false }) : null;
}

// ============================================================
// ENTRY
// ============================================================

export default async function init() {
    const run = ++initRun;
    bind();
    if (state.loaded) render();   // sofort aus dem letzten Stand zeichnen
    try {
        await loadItems();
    } catch (e) {
        logger.error('[Privat] load failed', e);
        if (run !== initRun) return;
        const tbody = $('#privatTbody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="privat-empty">Could not load entries.</td></tr>';
        return;
    }
    if (run !== initRun || !$('#privat-module')) return;
    render();
}
