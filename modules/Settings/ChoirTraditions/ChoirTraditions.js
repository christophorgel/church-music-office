/**
 * /modules/Settings/ChoirTraditions/ChoirTraditions.js — Menü „Choir Traditions" (seit 15.10.2026, nur oberster Admin).
 * Erinnerungsliste, was es beim Chor jedes Jahr gibt. Oben „All year" (ohne festen Monat), danach die Monate ab dem
 * aktuellen — so steht immer zuerst, was als Nächstes ansteht. „✓ Done" setzt „zuletzt gemacht" auf heute.
 * Server: api/choir-traditions.php. Aufbau und Fenster wie Organ Recitals.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { formatDay, parishNow, parishToday } from '/src/core/parish-time.js';

const API = '/api/choir-traditions.php';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CAT_TINT = { spiritual: 'is-purple', social: 'is-green', music: 'is-blue', admin: 'is-amber' };

const state = { archived: false, q: '', category: '', items: [], categories: {}, counts: { active: 0, archived: 0 }, today: '', root: null };
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');

async function api(qs) {
    const r = await fetch(`${API}?${qs}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

// ============================================================
// SEITE
// ============================================================

export default async function init() {
    const root = document.getElementById('traditions-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#ctSearch').value = state.q;
    root.querySelector('#ctSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); render(); });
    root.querySelector('#ctCategory').addEventListener('change', (e) => { state.category = e.target.value; render(); });
    root.querySelector('#ctArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; load(); });
    root.querySelector('#ctAdd').addEventListener('click', () => openItem(null));
    root.querySelector('#ctList').addEventListener('click', async (e) => {
        const done = e.target.closest('[data-done]');
        if (done) {
            e.stopPropagation();
            try {
                const res = await post({ action: 'done', id: Number(done.dataset.done) });
                notify.success(res.item?.LastDone ? 'Marked as done today' : 'Undone');
                await load();
            } catch (err) { notify.error(err.message); }
            return;
        }
        const row = e.target.closest('[data-id]');
        if (row) openItem(Number(row.dataset.id));
    });
    root.querySelector('#ctList').addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.target.closest('button')) return;
        const row = e.target.closest('[data-id]');
        if (row) openItem(Number(row.dataset.id));
    });
    await load();
}

async function load() {
    try {
        const d = await api('action=list' + (state.archived ? '&archived=1' : ''));
        Object.assign(state, { items: d.items || [], categories: d.categories || {}, counts: d.counts || state.counts, today: d.today || '' });
    } catch (err) {
        notify.error('Could not load the traditions: ' + err.message);
    }
    const sel = state.root.querySelector('#ctCategory');
    sel.innerHTML = '<option value="">All categories</option>'
        + Object.entries(state.categories).map(([k, l]) => `<option value="${k}" ${k === state.category ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const arch = state.root.querySelector('#ctArchiveToggle');
    arch.classList.toggle('active', state.archived);
    arch.textContent = state.archived ? '← Back to list' : `🗄 Archive${state.counts.archived ? ` (${state.counts.archived})` : ''}`;
    state.root.querySelector('#ctAdd').hidden = state.archived;
    render();
}

function render() {
    const list = state.root.querySelector('#ctList');
    const items = state.items.filter(t => (!state.category || t.Category === state.category)
        && (!state.q || [t.Title, t.Timing, t.Notes].join(' ').toLowerCase().includes(state.q)));
    if (!items.length) {
        list.innerHTML = `<div class="card ct-empty">${state.items.length ? 'Nothing matches the filter.'
            : state.archived ? 'No archived traditions.' : 'No traditions yet — add the first one with “+ New tradition”.'}</div>`;
        return;
    }
    // Gruppen: ohne Monat zuerst, dann die Monate ab dem aktuellen (was als Nächstes kommt, steht oben)
    const now = Number((state.today || parishToday()).slice(5, 7)) || parishNow().month;
    const order = [null, ...Array.from({ length: 12 }, (_, i) => ((now - 1 + i) % 12) + 1)];
    list.innerHTML = order.map(m => {
        const group = items.filter(t => (Number(t.Month) || null) === m);
        if (!group.length) return '';
        const badge = m === now ? '<span class="ct-badge is-now">This month</span>' : m === (now % 12) + 1 ? '<span class="ct-badge">Next month</span>' : '';
        return `<section class="card ct-group${m === now ? ' is-now' : ''}">
            <h3 class="ct-group-title">${m ? esc(MONTHS[m - 1]) : 'All year'}${badge}</h3>
            <ul class="ct-items">${group.map(itemHtml).join('')}</ul></section>`;
    }).join('');
}

function itemHtml(t) {
    const doneToday = t.LastDone && t.LastDone === state.today;
    const chips = [
        `<span class="ct-chip ${CAT_TINT[t.Category] || ''}">${esc(state.categories[t.Category] || t.Category)}</span>`,
        t.Timing ? `<span class="ct-chip">${esc(t.Timing)}</span>` : '',
        t.LastDone ? `<span class="ct-last">Last done ${esc(fmtDate(t.LastDone))}</span>` : '',
    ].join('');
    return `<li class="ct-item" data-id="${t.id}" tabindex="0">
        <div class="ct-main">
            <div class="ct-title">${esc(t.Title)}</div>
            <div class="ct-chips">${chips}</div>
            ${t.Notes ? `<div class="ct-notes">${esc(t.Notes)}</div>` : ''}
        </div>
        ${state.archived ? '' : `<button type="button" class="btn btn-secondary btn-sm ct-done${doneToday ? ' is-done' : ''}" data-done="${t.id}"
            title="${doneToday ? 'Done today — click to undo' : 'Mark as done today'}">${doneToday ? '✓ Done today' : '✓ Done'}</button>`}
    </li>`;
}

// ============================================================
// FENSTER
// ============================================================

function openModal(html) {
    const el = document.createElement('div');
    el.className = 'mm-modal ct-modal';
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

function openItem(id) {
    const t = id ? (state.items.find(x => Number(x.id) === id) || {}) : { Category: 'social' };
    const v = (k) => esc(t[k] ?? '');
    const { el, close } = openModal(`
        <div class="ct-hd"><div class="ct-modal-title">${id ? esc(t.Title) : 'New tradition'}</div>
            <button type="button" class="ct-x" data-act="cancel" aria-label="Close" title="Close (Esc)">×</button></div>
        <div class="ct-grid">
            <label class="ct-field ct-wide"><span>Title</span><input type="text" class="field-input" data-f="Title" value="${v('Title')}" placeholder="e.g. Barbecue in May" autocomplete="off"></label>
            <label class="ct-field"><span>When</span><input type="text" class="field-input" data-f="Timing" value="${v('Timing')}" placeholder="e.g. Every rehearsal · Mid-May · Advent" autocomplete="off"></label>
            <label class="ct-field"><span>Month</span><select class="field-select" data-f="Month">
                <option value="">All year / no fixed month</option>
                ${MONTHS.map((m, i) => `<option value="${i + 1}" ${Number(t.Month) === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
            <label class="ct-field"><span>Category</span><select class="field-select" data-f="Category">
                ${Object.entries(state.categories).map(([k, l]) => `<option value="${k}" ${k === t.Category ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
            <label class="ct-field"><span>Last done</span><input type="date" class="field-input" data-f="LastDone" value="${v('LastDone')}"></label>
            <label class="ct-field ct-wide"><span>Notes</span><textarea class="field-input" rows="6" data-f="Notes" placeholder="What we did, who helped, contacts, costs, what to do differently next time…">${v('Notes')}</textarea></label>
        </div>
        <div class="ct-foot">
            ${id ? `<button type="button" class="btn btn-secondary" data-act="archive">${Number(t.Archived) === 1 ? '↩ Restore' : '🗄 Archive'}</button><button type="button" class="btn btn-danger" data-act="delete">Delete</button>` : ''}
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${id ? 'Save' : 'Add'}</button>
        </div>`);
    setTimeout(() => el.querySelector('[data-f="Title"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'cancel') { close(); return; }
        try {
            if (act === 'save') {
                const item = {};
                el.querySelectorAll('[data-f]').forEach(i => { item[i.dataset.f] = i.value.trim(); });
                if (!item.Title) { notify.warning('Please enter a title.'); return; }
                await post({ action: 'save', id: id || 0, item });
                close();
                notify.success(id ? 'Saved' : 'Tradition added');
            } else if (act === 'archive') {
                await post({ action: 'archive', id });
                close();
                notify.success(Number(t.Archived) === 1 ? 'Restored' : 'Moved to the archive');
            } else if (act === 'delete') {
                if (!(await confirm({ title: 'Delete tradition', message: `Delete “${t.Title}”?`, danger: true, confirmText: 'Delete' }))) return;
                await post({ action: 'delete', id });
                close();
                notify.success('Deleted');
            }
            await load();
        } catch (err) { notify.error(err.message); }
    });
}
