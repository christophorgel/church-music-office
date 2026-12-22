/**
 * /modules/Settings/EmployeeDatabase/EmployeeDatabase.js — Menü „Employee Database" (seit 25.10.2026, nur oberster Admin).
 * Tabelle wie die Excel-Vorlage „Music Employee Database" der Verwaltung: eine Zeile je Mitarbeiter, Spalten frei
 * erweiterbar (Kopf anklicken: umbenennen, „hourly paid", zählt für „Established hourly rate", verschieben, löschen).
 * „Established hourly rate" = Durchschnitt der markierten Event-Sätze > 0 geteilt durch 1,5 (Formel der Vorlage).
 * Doppelklick auf den Namen = Zeile erledigt (grün), „Hide done“ blendet erledigte aus (seit 25.10.2026).
 * Speichert nach kurzer Pause selbst. Download: api/employee-database.php?action=xlsx (echte Excel-Formel).
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';

const API = '/api/employee-database.php';
const HOURLY = ' (hourly paid)';
const state = { data: null, people: [], q: '', timer: null, saving: Promise.resolve(), root: null, menu: null };
const esc = (v) => escapeHtml(v == null ? '' : String(v));

async function get(qs) {
    const r = await fetch(`${API}?${qs}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const err = new Error(d.error || `HTTP ${r.status}`); err.payload = d; throw err; }
    return d;
}

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };
const money = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function estOf(row) {
    const vals = state.data.columns.filter(c => c.kind === 'money' && c.avg).map(c => num(row.cells[c.id])).filter(n => n !== null && n > 0);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length / 1.5 * 10000) / 10000 : null;
}
const cellText = (c, v) => (v === null || v === undefined || v === '' ? '' : c.kind === 'money' && num(v) !== null ? money(num(v)) : String(v));

function setStatus(t) { const s = state.root?.querySelector('#edbStatus'); if (s) s.textContent = t; }

function queueSave() {
    clearTimeout(state.timer);
    setStatus('Unsaved changes…');
    state.timer = setTimeout(save, 700);
}
function save() {
    clearTimeout(state.timer); state.timer = null;
    const data = JSON.parse(JSON.stringify(state.data));
    state.saving = state.saving.then(async () => {
        try {
            const d = await post({ action: 'save', data, rev: data.rev ?? 0 });
            state.data.rev = d.rev;
            setStatus('Saved');
        } catch (e) {
            if (e.payload?.conflict) {
                // anderes Fenster war schneller: dessen Stand übernehmen statt ihn zu überschreiben
                clearTimeout(state.timer); state.timer = null;
                state.data = e.payload.data;
                render(); fillPeople();
                notify.warning(e.message);
                return;
            }
            setStatus('Not saved'); notify.error(`Not saved: ${e.message}`);
        }
    });
    return state.saving;
}

function render() {
    const wrap = state.root.querySelector('#edbWrap');
    const { columns, rows } = state.data;
    const q = state.q;
    const hide = !!state.data.hideDone;
    const visible = rows.map((r, i) => [r, i]).filter(([r]) => (!q || String(r.cells.name || '').toLowerCase().includes(q)) && !(hide && r.done));
    const nDone = rows.filter(r => r.done).length;
    const dc = state.root.querySelector('#edbDoneCount'); if (dc) dc.textContent = nDone ? `(${nDone})` : '';
    const hd = state.root.querySelector('#edbHideDone'); if (hd) hd.checked = hide;
    const head = columns.map((c, i) => `<th class="edb-th edb-k-${c.kind}${i === 0 ? ' edb-sticky' : ''}${c.avg ? ' edb-avg' : ''}" data-col="${i}" title="${c.avg ? 'Counts for the established hourly rate · ' : ''}Click for options">${esc(c.label) || '<i>untitled</i>'}</th>`).join('');
    const body = visible.map(([r, ri]) => `<tr data-row="${ri}"${r.done ? ' class="is-done"' : ''}>${columns.map((c, ci) => {
        if (c.kind === 'calc') { const e = estOf(r); return `<td class="edb-td edb-calc">${e === null ? '' : money(e)}</td>`; }
        const v = r.cells[c.id];
        return `<td class="edb-td edb-k-${c.kind}${ci === 0 ? ' edb-sticky' : ''}"${ci === 0 ? ' title="Double-click to mark done"' : ''}><input class="edb-in" data-c="${esc(c.id)}" value="${esc(c.kind === 'money' ? (num(v) ?? v ?? '') : (v ?? ''))}" ${c.kind === 'money' ? 'inputmode="decimal" placeholder="—"' : ''}><span class="edb-fmt">${esc(cellText(c, v))}</span></td>`;
    }).join('')}<td class="edb-td edb-rowact"><button type="button" class="edb-del" data-del="${ri}" title="Remove this row">&times;</button></td></tr>`).join('');
    wrap.innerHTML = `<table class="edb-table"><thead><tr>${head}<th class="edb-th edb-rowact"></th></tr></thead><tbody>${body || `<tr><td class="edb-empty" colspan="${columns.length + 1}">No rows</td></tr>`}</tbody></table>`;
    setStatus(state.statusText || `${rows.length} employees`);
    state.statusText = '';
}

function refreshCalc(tr) {
    const r = state.data.rows[Number(tr.dataset.row)];
    const i = state.data.columns.findIndex(c => c.kind === 'calc');
    if (i >= 0) { const e = estOf(r); tr.children[i].textContent = e === null ? '' : money(e); }
}

function closeMenu() { state.menu?.remove(); state.menu = null; }
function columnMenu(th) {
    closeMenu();
    const i = Number(th.dataset.col);
    const c = state.data.columns[i];
    const fixed = c.id === 'name' || c.id === 'est';
    const hourly = c.label.endsWith(HOURLY);
    const m = document.createElement('div');
    m.className = 'edb-menu';
    m.innerHTML = `<label class="edb-menu-row"><span>Title</span><input class="field-input" data-m="label" value="${esc(c.label)}" maxlength="80"></label>
        ${fixed ? '' : `<label class="edb-menu-row"><span>Type</span><select class="field-select" data-m="kind">
            <option value="money" ${c.kind === 'money' ? 'selected' : ''}>Rate ($)</option><option value="number" ${c.kind === 'number' ? 'selected' : ''}>Number</option><option value="text" ${c.kind === 'text' ? 'selected' : ''}>Text</option></select></label>
        <label class="edb-check"><input type="checkbox" data-m="hourly" ${hourly ? 'checked' : ''}> Hourly paid <small>(adds “(hourly paid)”)</small></label>
        <label class="edb-check"><input type="checkbox" data-m="avg" ${c.avg ? 'checked' : ''} ${c.kind === 'money' ? '' : 'disabled'}> Counts for the established hourly rate</label>`}
        <div class="edb-menu-acts">
            ${fixed ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-m="left" ${i <= 2 ? 'disabled' : ''}>◀ Move</button><button type="button" class="btn btn-ghost btn-sm" data-m="right" ${i >= state.data.columns.length - 1 ? 'disabled' : ''}>Move ▶</button>
            <button type="button" class="btn btn-ghost btn-sm" data-m="insert">+ Column right</button>
            <button type="button" class="btn btn-ghost btn-sm edb-danger" data-m="delete">Delete column</button>`}
            <button type="button" class="btn btn-primary btn-sm" data-m="ok">Done</button>
        </div>`;
    document.body.appendChild(m);
    const rc = th.getBoundingClientRect();
    m.style.top = `${rc.bottom + window.scrollY + 4}px`;
    m.style.left = `${Math.max(8, Math.min(rc.left + window.scrollX, window.innerWidth - 330))}px`;
    state.menu = m;
    const lab = m.querySelector('[data-m="label"]');
    lab.focus(); lab.select();
    const apply = () => {
        let label = lab.value.trim();
        const h = m.querySelector('[data-m="hourly"]');
        if (h) { label = label.replace(/\s*\(hourly paid\)$/i, ''); if (h.checked) label += HOURLY; }
        c.label = label;
        const k = m.querySelector('[data-m="kind"]');
        if (k) c.kind = k.value;
        const a = m.querySelector('[data-m="avg"]');
        c.avg = c.kind === 'money' && !!a?.checked;
        render(); queueSave();
    };
    m.addEventListener('keydown', (e) => { if (e.key === 'Enter') { apply(); closeMenu(); } if (e.key === 'Escape') closeMenu(); });
    m.addEventListener('change', (e) => { if (e.target.dataset.m === 'kind') { const a = m.querySelector('[data-m="avg"]'); a.disabled = e.target.value !== 'money'; if (a.disabled) a.checked = false; } });
    m.addEventListener('click', async (e) => {
        const act = e.target.closest('button')?.dataset.m;
        if (!act) return;
        const cols = state.data.columns;
        if (act === 'ok') { apply(); closeMenu(); return; }
        if (act === 'left' || act === 'right') { apply(); const j = act === 'left' ? i - 1 : i + 1; [cols[i], cols[j]] = [cols[j], cols[i]]; closeMenu(); render(); queueSave(); return; }
        if (act === 'insert') { apply(); closeMenu(); addColumn(i + 1); return; }
        if (act === 'delete') {
            closeMenu();
            const filled = state.data.rows.filter(r => r.cells[c.id] !== undefined && r.cells[c.id] !== '').length;
            if (!(await confirm({ message: `Delete the column “${c.label}”?`, details: filled ? `${filled} filled cell${filled === 1 ? '' : 's'} will be removed.` : 'The column is empty.', danger: true }))) return;
            cols.splice(i, 1);
            state.data.rows.forEach(r => { delete r.cells[c.id]; });
            render(); queueSave();
        }
    });
}

function addColumn(at = state.data.columns.length) {
    let id; do { id = 'c' + Math.random().toString(36).slice(2, 8); } while (state.data.columns.some(c => c.id === id));
    state.data.columns.splice(at, 0, { id, label: 'New column', kind: 'money', avg: false });
    render(); queueSave();
    const th = state.root.querySelector(`th[data-col="${at}"]`);
    th?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    if (th) columnMenu(th);
}

function fillPeople() {
    const sel = state.root.querySelector('#edbAddPerson');
    const have = new Set(state.data.rows.map(r => r.userId).filter(Boolean));
    const list = state.people.filter(p => !have.has(p.id));
    sel.innerHTML = `<option value="">+ Add person…</option>${list.map(p => `<option value="${p.id}">${esc(p.name)} — ${esc(p.method)}</option>`).join('')}`;
}

async function load() {
    const d = await get('action=load');
    state.data = d.data; state.people = d.people || [];
    state.statusText = d.modifiedAt ? `${d.data.rows.length} employees · saved ${String(d.modifiedAt).slice(0, 16)}` : '';
    render(); fillPeople();
}

export default async function init() {
    const root = document.getElementById('employee-db-module');
    if (!root) return;
    state.root = root;
    try { await load(); } catch (e) { root.querySelector('#edbWrap').innerHTML = `<div class="edb-empty">Could not load: ${esc(e.message)}</div>`; return; }

    root.querySelector('#edbSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); render(); });
    root.querySelector('#edbAddCol').addEventListener('click', () => addColumn());
    root.querySelector('#edbHideDone').addEventListener('change', (e) => { state.data.hideDone = e.target.checked; render(); queueSave(); });
    root.querySelector('#edbAddRow').addEventListener('click', () => {
        state.data.rows.push({ id: 'r' + Math.random().toString(36).slice(2, 10), userId: null, cells: {} });
        state.q = ''; root.querySelector('#edbSearch').value = '';
        render(); queueSave();
        const ins = root.querySelectorAll('tbody tr:last-child .edb-in');
        ins[0]?.focus();
    });
    root.querySelector('#edbAddPerson').addEventListener('change', async (e) => {
        const id = Number(e.target.value); e.target.value = '';
        if (!id) return;
        try {
            const d = await post({ action: 'person', userId: id });
            // nur Spalten, die es gibt
            const ids = new Set(state.data.columns.map(c => c.id));
            d.row.cells = Object.fromEntries(Object.entries(d.row.cells).filter(([k]) => ids.has(k)));
            state.data.rows.push(d.row);
            state.data.rows.sort((a, b) => String(a.cells.name || '').split(' ').slice(-1)[0].localeCompare(String(b.cells.name || '').split(' ').slice(-1)[0]));
            render(); fillPeople(); queueSave();
            notify.success(`${d.row.cells.name} added`);
        } catch (err) { notify.error(err.message); }
    });
    root.querySelector('#edbReset').addEventListener('click', async () => {
        if (!(await confirm({ message: 'Rebuild the table from the payroll data?', details: 'All your changes and added columns are replaced by the current payroll rates.', danger: true }))) return;
        try { const d = await post({ action: 'reset' }); state.data = d.data; render(); fillPeople(); notify.success('Table rebuilt'); }
        catch (err) { notify.error(err.message); }
    });
    root.querySelector('#edbDownload').addEventListener('click', async () => {
        if (state.timer) await save(); else await state.saving;
        window.location.href = `${API}?action=xlsx`;
    });

    const wrap = root.querySelector('#edbWrap');
    wrap.addEventListener('click', async (e) => {
        const th = e.target.closest('th[data-col]');
        if (th) { columnMenu(th); return; }
        const del = e.target.closest('[data-del]');
        if (del) {
            const r = state.data.rows[Number(del.dataset.del)];
            if (!(await confirm({ message: `Remove “${r.cells.name || 'this row'}”?`, danger: true }))) return;
            state.data.rows.splice(Number(del.dataset.del), 1);
            render(); fillPeople(); queueSave();
        }
    });
    wrap.addEventListener('input', (e) => {
        const inp = e.target.closest('.edb-in');
        if (!inp) return;
        const tr = inp.closest('tr');
        const r = state.data.rows[Number(tr.dataset.row)];
        const c = state.data.columns.find(x => x.id === inp.dataset.c);
        const v = inp.value.trim();
        if (v === '') delete r.cells[c.id];
        else r.cells[c.id] = (c.kind === 'money' || c.kind === 'number') && num(v) !== null ? num(v) : v;
        inp.nextElementSibling.textContent = cellText(c, r.cells[c.id]);
        refreshCalc(tr);
        queueSave();
    });
    // Doppelklick auf den Namen: Zeile erledigt / wieder offen
    wrap.addEventListener('dblclick', (e) => {
        const td = e.target.closest('td.edb-sticky');
        if (!td) return;
        e.preventDefault();
        const tr = td.closest('tr');
        const r = state.data.rows[Number(tr.dataset.row)];
        r.done = !r.done;
        if (!r.done) delete r.done;
        window.getSelection?.().removeAllRanges();
        td.querySelector('.edb-in')?.blur();
        render(); queueSave();
    });
    // Pfeiltasten/Enter wie in Excel
    wrap.addEventListener('keydown', (e) => {
        const inp = e.target.closest('.edb-in');
        if (!inp) return;
        const td = inp.closest('td'), tr = td.closest('tr');
        const idx = [...tr.children].indexOf(td);
        let target = null;
        if (e.key === 'Enter' || e.key === 'ArrowDown') target = tr.nextElementSibling?.children[idx];
        else if (e.key === 'ArrowUp') target = tr.previousElementSibling?.children[idx];
        else if (e.key === 'ArrowRight' && inp.selectionStart === inp.value.length) { let n = td.nextElementSibling; while (n && !n.querySelector('.edb-in')) n = n.nextElementSibling; target = n; }
        else if (e.key === 'ArrowLeft' && inp.selectionStart === 0) { let n = td.previousElementSibling; while (n && !n.querySelector('.edb-in')) n = n.previousElementSibling; target = n; }
        const next = target?.querySelector('.edb-in');
        if (next) { e.preventDefault(); next.focus(); next.select(); }
    });
    document.addEventListener('mousedown', (e) => { if (state.menu && !state.menu.contains(e.target) && !e.target.closest('th[data-col]')) closeMenu(); });
    window.addEventListener('beforeunload', () => { if (state.timer) save(); });
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || state.timer || !document.getElementById('employee-db-module')) return;
        try { const d = await get('action=load'); if ((d.data.rev ?? 0) !== (state.data.rev ?? 0)) { state.data = d.data; state.people = d.people || []; render(); fillPeople(); } } catch { /* offline */ }
    });
}
