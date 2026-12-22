/**
 * /modules/Settings/Concerts/ConcertRentals.js — Reiter „Rentals" im Menü Concerts (seit 09.10.2026 als Menü „Concerts",
 * seit 18.10.2026 ein Reiter, geladen von Concerts.js; nur oberster Admin).
 * Externe Konzerte und Facility Use: Organisationen (z. B. Pacific Chorale), Konzerte mit Proben- und
 * Aufführungsterminen, Gebühren aus den Terminen (überschreibbar), Facilities Use Document als PDF (ConcertDocument.js)
 * mit Versand vom eigenen Google-Konto, Checkliste, Dokumente (unterschriebene Fassung, Versicherung), Einnahmen je
 * Saison, Einstellungen (ConcertSettings.js).
 * Kalender: der (erste) Aufführungstermin ist ein Dienst vom Typ Concert (Concerts.DiensteID) — „New concert" legt ihn mit
 * an oder verknüpft einen Concert-Dienst am selben Tag; Datum/Uhrzeit/Titel schreibt der Server durch. Proben und Aufbau
 * bleiben Termine des Konzerts (Services-Liste, Kalender-Abo). Löschen fragt, ob der Dienst mitgeht (nur ohne Musik/Besetzung).
 * Server: api/concerts.php. Lebenszyklus: init() hängt die Handler an frisches Markup, reload() rendert aus `state` neu.
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { buildFacilitiesPdf, pdfFileName, money, qtyText, dayLong, timeRange } from './ConcertDocument.js';
import { renderSettings } from './ConcertSettings.js';
import { formatClock, formatDay, parishToday, weekdayName } from '/src/core/parish-time.js';

const API = '/api/concerts.php';
// Seite (Neugestaltung 09.10.2026): Reiter → Kennzahlen-Kacheln (klickbar = Schnellfilter) → eine Werkzeugzeile → Tabelle.
// Konzert-Fenster: Kopf mit Status + Aktionen, Fortschrittsleiste (Inquiry → Document sent → Signed → Insurance → Paid),
// links Event · Dates · Fees · Payment, rechts Checklist · Documents · Activity, Fußzeile mit Archive/Delete.
const VIEWS = { concerts: ['🎼', 'Concerts'], orgs: ['🏛', 'Organizations'], income: ['💵', 'Income'], settings: ['⚙️', 'Settings'] };
const STATUS_TINT = { inquiry: 'tint-blue', sent: 'tint-amber', signed: 'tint-purple', confirmed: 'tint-green', done: 'tint-gray', cancelled: 'tint-red' };
const KIND_ICON = { performance: '🎼', rehearsal: '🎵', setup: '🔧' };

const state = {
    view: 'concerts', archived: false, filter: 'upcoming', flag: '', status: '', q: '', season: '',
    list: [], counts: { active: 0, archived: 0 }, orgs: [], statuses: {}, categories: {}, facilities: [], dateKinds: {}, docKinds: {},
    today: '', church: {}, root: null, orgList: [], income: null,
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');
// Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM[:SS]', conNow()/patNow()/schNow() in PHP), kein Zeitpunkt
const fmtDateTime = (d) => (d ? [formatDay(String(d).slice(0, 10), 'weekday'), formatClock(String(d).slice(11, 16))].filter(Boolean).join(', ') : '');
const weekday = (d) => (d ? weekdayName(String(d).slice(0, 10)) : '');
const catLabel = (k) => state.categories[k] || k || '';
const statusLabel = (k) => state.statuses[k] || k;
const orgById = (id) => state.orgs.find(o => String(o.id) === String(id));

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
async function upload(fd) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

// ============================================================
// SEITE
// ============================================================

export default async function init() {
    const root = document.getElementById('concerts-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#conSearch').value = state.q;
    root.querySelector('#conSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderTable(); });
    root.querySelector('#conStatus').addEventListener('change', (e) => { state.status = e.target.value; renderTable(); });
    root.querySelector('#conSeason').addEventListener('change', (e) => { state.season = e.target.value; loadIncome(); });
    const onFilterClick = (e) => {
        const b = e.target.closest('[data-filter], [data-flag]');
        if (!b) return;
        if (b.dataset.filter) { state.filter = b.dataset.filter; state.flag = ''; }
        else if (b.dataset.flag === '') { state.flag = ''; state.filter = 'upcoming'; }      // Kachel „Upcoming" / Pille ✕
        else state.flag = state.flag === b.dataset.flag ? '' : b.dataset.flag;               // Kachel an/aus
        renderFilters(); renderTable();
    };
    root.querySelector('#conFilters').addEventListener('click', onFilterClick);
    root.querySelector('#conSummary').addEventListener('click', onFilterClick);
    root.querySelector('#conArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; load(); });
    root.querySelector('#conAdd').addEventListener('click', () => openNewConcert());
    root.querySelector('#conAddOrg').addEventListener('click', () => openOrg(null));
    root.querySelector('#conViews').addEventListener('click', (e) => {
        const v = e.target.closest('[data-view]')?.dataset.view;
        if (!v || v === state.view) return;
        state.view = v;
        load();
    });
    root.querySelector('#conTable').addEventListener('click', (e) => {
        const tr = e.target.closest('[data-id]');
        if (!tr) return;
        if (tr.dataset.kind === 'org') openOrg(Number(tr.dataset.id));
        else openConcert(Number(tr.dataset.id));
    });
    // Aus Services („↗" an einem Konzert-Termin) oder vom Dashboard
    let openId = null;
    try { openId = sessionStorage.getItem('concerts.open'); sessionStorage.removeItem('concerts.open'); } catch { /* egal */ }
    if (openId) state.view = 'concerts';
    await load();
    if (openId) openConcert(Number(openId));
}

/** Concerts.js: the pane is shown again (same markup, handlers already attached). */
export async function reload() {
    if (!state.root?.isConnected) return;
    let openId = null;
    try { openId = sessionStorage.getItem('concerts.open'); sessionStorage.removeItem('concerts.open'); } catch { /* egal */ }
    if (openId) state.view = 'concerts';
    await load();
    if (openId) openConcert(Number(openId));
}

async function load() {
    const root = state.root;
    if (!root) return;
    renderViews();
    const isList = state.view === 'concerts';
    root.querySelector('#conToolbar').hidden = state.view === 'settings';
    root.querySelector('#conFilters').hidden = !isList;
    root.querySelector('#conArchiveToggle').hidden = state.view === 'income';
    root.querySelector('#conSummary').hidden = !isList;
    root.querySelector('#conCard').hidden = state.view === 'settings';
    root.querySelector('#conSettings').hidden = state.view !== 'settings';
    root.querySelector('#conStatus').hidden = !isList;
    root.querySelector('#conSeason').hidden = state.view !== 'income';
    root.querySelector('#conSearch').hidden = state.view === 'income';
    root.querySelector('#conAdd').hidden = state.view === 'income';
    root.querySelector('#conAddOrg').hidden = state.view !== 'orgs';
    if (state.view === 'settings') { renderSettings(root.querySelector('#conSettings'), { api, post }); return; }
    if (state.view === 'income') { await loadIncome(); return; }
    try {
        if (isList) {
            const d = await api(`action=list${state.archived ? '&archived=1' : ''}`);
            Object.assign(state, { list: d.concerts || [], counts: d.counts, orgs: d.orgs || [], statuses: d.statuses, categories: d.categories,
                                   facilities: d.facilities, dateKinds: d.dateKinds, docKinds: d.docKinds, today: d.today, church: d.church || {} });
            const sel = root.querySelector('#conStatus');
            sel.innerHTML = '<option value="">All statuses</option>' + Object.entries(state.statuses).map(([k, l]) => `<option value="${k}" ${k === state.status ? 'selected' : ''}>${esc(l)}</option>`).join('');
        } else {
            const d = await api(`action=orgs${state.archived ? '&archived=1' : ''}`);
            state.orgList = d.orgs || []; state.categories = d.categories || state.categories;
            if (!state.list.length && !Object.keys(state.statuses).length) {
                const l = await api('action=list');
                Object.assign(state, { orgs: l.orgs || [], statuses: l.statuses, facilities: l.facilities, dateKinds: l.dateKinds, docKinds: l.docKinds, today: l.today, church: l.church || {} });
            }
        }
    } catch (e) {
        logger.error('[Concerts] load', e);
        root.querySelector('#conTable').innerHTML = `<div class="con-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    renderFilters(); renderTable();
}

function renderViews() {
    state.root.querySelector('#conViews').innerHTML = Object.entries(VIEWS).map(([k, [icon, label]]) =>
        `<button type="button" role="tab" class="con-tab${k === state.view ? ' active' : ''}" data-view="${k}" aria-selected="${k === state.view}"><span class="con-tab-ic" aria-hidden="true">${icon}</span>${label}</button>`).join('');
}

const isUpcoming = (c) => !c.LastDay || c.LastDay >= state.today;
const isOpen = (c) => c.Status !== 'cancelled' && c.Status !== 'done';
/** Versicherung deckt das Konzert: Zertifikat erhalten oder bei der Organisation bis zum letzten Termin auf Datei. */
const hasInsurance = (c) => !!c.InsuranceReceivedAt || (!!c.InsuranceUntil && c.InsuranceUntil >= (c.LastDay || state.today));
/** Schnellfilter der Kennzahlen-Kacheln (gelten über Upcoming/Past hinweg). */
const FLAGS = {
    signature: { label: 'Awaiting signature', icon: '✍️', tint: 'tint-amber', test: (c) => isUpcoming(c) && isOpen(c) && !c.DocumentReceivedAt },
    insurance: { label: 'Insurance missing', icon: '🛡️', tint: 'tint-red', test: (c) => isUpcoming(c) && isOpen(c) && !hasInsurance(c) },
    unpaid: { label: 'Fees outstanding', icon: '💵', tint: 'tint-blue', test: (c) => c.Status !== 'cancelled' && !c.PaidAt && Number(c.FeeTotal) > 0 },
};
const chip = (kind, text) => `<span class="con-chip is-${kind}">${esc(text)}</span>`;
const progress = (done, total) => `<div class="con-progress" title="${done} of ${total} done"><div class="con-progress-bar"><span style="width:${total ? Math.round(done / total * 100) : 0}%"></span></div><span class="con-sub">${done}/${total}</span></div>`;

function renderSummary() {
    const box = state.root.querySelector('#conSummary');
    box.hidden = state.view !== 'concerts' || state.archived;
    if (box.hidden) return;
    const up = state.list.filter(c => isUpcoming(c) && c.Status !== 'cancelled').sort((a, b) => String(a.PerformanceDay || '9999').localeCompare(String(b.PerformanceDay || '9999')));
    const tiles = [{ key: '', icon: '🎼', tint: 'tint-purple', label: 'Upcoming concerts', value: String(up.length), sub: up[0] ? `Next: ${fmtDate(up[0].PerformanceDay)} · ${up[0].OrgName}` : 'Nothing scheduled', n: up.length }];
    for (const [key, f] of Object.entries(FLAGS)) {
        const rows = state.list.filter(f.test);
        tiles.push({ key, icon: f.icon, tint: f.tint, label: f.label, n: rows.length,
                     value: key === 'unpaid' ? money(rows.reduce((n, c) => n + Number(c.FeeTotal || 0), 0)) : String(rows.length),
                     sub: !rows.length ? 'All set' : key === 'unpaid' ? `${rows.length} concert${rows.length === 1 ? '' : 's'}` : rows.map(c => c.Title).slice(0, 2).join(', ') + (rows.length > 2 ? ', …' : '') });
    }
    box.innerHTML = tiles.map(t => `<button type="button" class="ip-summary-card con-tile${t.key && state.flag === t.key ? ' active' : ''}${!t.n ? ' is-zero' : ''}" data-flag="${t.key}" title="${t.key ? 'Show only these concerts' : 'Show upcoming concerts'}">
        <span class="ip-icon-chip ${t.tint}">${t.icon}</span>
        <span class="ip-summary-text"><span class="ip-summary-label">${esc(t.label)}</span><span class="ip-summary-value">${esc(t.value)}</span><span class="con-sub con-tile-sub">${esc(t.sub)}</span></span></button>`).join('');
}

function renderFilters() {
    const root = state.root;
    const t = root.querySelector('#conArchiveToggle');
    t.classList.toggle('active', state.archived);
    t.textContent = state.archived ? `← Active (${state.counts.active})` : `🗄 Archive (${state.counts.archived})`;
    const up = state.list.filter(isUpcoming).length;
    const f = FLAGS[state.flag];
    root.querySelector('#conFilters').innerHTML = [['upcoming', `Upcoming (${up})`], ['past', `Past (${state.list.length - up})`], ['all', `All (${state.list.length})`]]
        .map(([k, l]) => `<button type="button" class="filter-btn${state.filter === k && !f ? ' active' : ''}" data-filter="${k}">${esc(l)}</button>`).join('')
        + (f ? `<button type="button" class="filter-btn active con-flag-btn" data-flag="" title="Clear this filter">${f.icon} ${esc(f.label)} <span aria-hidden="true">✕</span></button>` : '');
    renderSummary();
}

function visibleConcerts() {
    const flag = FLAGS[state.flag];
    return state.list.filter(c => {
        if (flag) { if (!flag.test(c)) return false; }
        else {
            if (state.filter === 'upcoming' && !isUpcoming(c)) return false;
            if (state.filter === 'past' && isUpcoming(c)) return false;
        }
        if (state.status && c.Status !== state.status) return false;
        if (state.q && ![c.Title, c.OrgName, c.ContactName, c.Facility, c.Purpose].join(' ').toLowerCase().includes(state.q)) return false;
        return true;
    }).sort((a, b) => state.filter === 'past' && !flag ? String(b.PerformanceDay || '').localeCompare(String(a.PerformanceDay || ''))
                                                        : String(a.PerformanceDay || '9999').localeCompare(String(b.PerformanceDay || '9999')));
}

function renderTable() {
    const box = state.root?.querySelector('#conTable');
    if (!box) return;
    if (state.view === 'orgs') { renderOrgTable(box); return; }
    if (state.view === 'income') { renderIncomeTable(box); return; }
    const rows = visibleConcerts();
    if (!rows.length) {
        box.innerHTML = `<div class="con-empty">${state.list.length ? 'No concerts match.' : state.archived ? 'The archive is empty.' : 'No concerts yet — add the first one with “+ New concert”.'}</div>`;
        return;
    }
    const today = state.today;
    box.innerHTML = `<table class="data-table con-table"><thead><tr>
            <th>Date</th><th>Concert</th><th>Status</th><th>Paperwork</th><th class="con-money">Fee</th><th>Checklist</th></tr></thead><tbody>
        ${rows.map(c => {
            const perf = (c.Dates || []).filter(d => d.Kind === 'performance');
            const reh = (c.Dates || []).length - perf.length;
            const open = isOpen(c);
            const dateCell = perf.length
                ? `<div class="con-day">${esc(weekday(perf[0].Day))}, ${esc(fmtDate(perf[0].Day))}</div><div class="con-sub">${esc(timeRange(perf[0].Start, perf[0].End))}${perf.length > 1 ? ` · +${perf.length - 1} more` : ''}</div>`
                : '<div class="con-day con-muted">No performance date</div>';
            const rehTxt = reh ? `<div class="con-sub">${reh} rehearsal${reh === 1 ? '' : 's'}${c.FirstDay && c.FirstDay !== c.PerformanceDay ? ` from ${esc(fmtDate(c.FirstDay))}` : ''}</div>` : '';
            const agr = c.DocumentReceivedAt ? chip('ok', '✓ Agreement signed') : c.DocumentSentAt ? chip('warn', `Agreement sent ${fmtDate(c.DocumentSentAt)}`) : open ? chip('muted', 'Agreement not sent') : '';
            const ins = hasInsurance(c) ? chip('ok', `✓ Insurance${c.InsuranceUntil ? ` to ${fmtDate(c.InsuranceUntil)}` : ''}`) : open ? chip('warn', '⚠ Insurance missing') : '';
            const fee = `<div class="con-fee-amt">${money(c.FeeTotal)}</div>${c.PaidAt ? '<div class="con-sub con-ok">✓ paid</div>' : c.InvoicedAt ? '<div class="con-sub">invoiced</div>' : ''}`;
            return `<tr data-id="${c.id}" class="con-row${c.LastDay && c.LastDay < today ? ' is-past' : ''}">
            <td class="con-dates">${dateCell}${rehTxt}</td>
            <td><div class="con-name">${esc(c.Title)}</div><div class="con-sub">${esc(c.OrgName)} · ${esc(c.Facility)}</div></td>
            <td><span class="ip-pill ${STATUS_TINT[c.Status] || ''}">${esc(statusLabel(c.Status))}</span></td>
            <td><div class="con-chips">${agr}${ins}</div></td>
            <td class="con-money">${fee}</td>
            <td>${c.Checklist ? progress(c.Checklist.done, c.Checklist.total) : ''}</td></tr>`;
        }).join('')}</tbody></table>`;
}

// ============================================================
// ORGANISATIONEN
// ============================================================

function renderOrgTable(box) {
    const rows = state.orgList.filter(o => !state.q || [o.Name, o.ContactName, o.Email, o.Phone].join(' ').toLowerCase().includes(state.q));
    if (!rows.length) { box.innerHTML = `<div class="con-empty">${state.archived ? 'No archived organizations.' : 'No organizations yet — add one with “+ Organization”.'}</div>`; return; }
    box.innerHTML = `<table class="data-table con-table"><thead><tr><th>Organization</th><th>Category</th><th>Contact</th><th>Insurance on file</th><th>Concerts</th><th>Next date</th></tr></thead><tbody>
        ${rows.map(o => `<tr data-id="${o.id}" data-kind="org" class="con-row">
            <td><div class="con-name">${esc(o.Name)}</div>${o.Website ? `<div class="con-sub">${esc(o.Website)}</div>` : ''}</td>
            <td>${esc(catLabel(o.Category))}</td>
            <td>${esc(o.ContactName || '—')}${o.ContactTitle ? `<span class="con-sub"> · ${esc(o.ContactTitle)}</span>` : ''}<div class="con-sub">${[o.Email, o.Phone].filter(Boolean).map(esc).join(' · ')}</div></td>
            <td>${o.InsuranceUntil ? (o.InsuranceUntil >= state.today ? chip('ok', `✓ until ${fmtDate(o.InsuranceUntil)}`) : chip('warn', `Expired ${fmtDate(o.InsuranceUntil)}`)) : chip('muted', 'None on file')}</td>
            <td>${o.ConcertCount || 0}</td>
            <td>${o.NextDay ? esc(fmtDate(o.NextDay)) : '<span class="con-sub">—</span>'}</td></tr>`).join('')}</tbody></table>`;
}

function orgForm(o = {}) {
    const f = (k, label, type = 'text', ph = '') => `<label class="con-field"><span>${label}</span><input type="${type}" class="field-input" data-o="${k}" value="${esc(o[k] || '')}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    return `<div class="con-grid-2">
        <label class="con-field con-wide"><span>Organization name</span><input type="text" class="field-input" data-o="Name" value="${esc(o.Name || '')}" autocomplete="off"></label>
        <label class="con-field"><span>Category (fee schedule)</span><select class="field-select" data-o="Category">${Object.entries(state.categories).map(([k, l]) => `<option value="${k}" ${k === (o.Category || 'professional') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        ${f('InsuranceUntil', 'Liability insurance on file until', 'date')}
        ${f('ContactName', 'Representative / leader')}${f('ContactTitle', 'Title', 'text', 'e.g. Director of Operations')}
        ${f('Email', 'Email', 'email')}${f('Phone', 'Phone', 'tel')}
        ${f('Website', 'Website')}${f('Address', 'Address')}
        <label class="con-field con-wide"><span>Notes</span><textarea class="field-input" rows="3" data-o="Notes">${esc(o.Notes || '')}</textarea></label>
    </div>`;
}

async function openOrg(id, onSaved) {
    let o = {};
    if (id) { o = state.orgList.find(x => String(x.id) === String(id)) || orgById(id) || {}; }
    const { el, close } = openModal(`
        <div class="con-hd"><div><div class="con-title">${id ? esc(o.Name) : 'New organization'}</div>${id ? `<div class="con-sub">${o.ConcertCount || 0} concert${o.ConcertCount == 1 ? '' : 's'}${o.Archived == 1 ? ' · archived' : ''}</div>` : ''}</div>
            <div class="con-hd-actions"><button type="button" class="con-x" data-act="cancel" aria-label="Close">×</button></div></div>
        ${orgForm(o)}
        <div class="con-foot">
            ${id ? `<button type="button" class="btn btn-secondary" data-act="archive">${o.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button><button type="button" class="btn btn-danger" data-act="delete">Delete</button>` : ''}
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${id ? 'Save' : 'Add organization'}</button>
        </div>`, 'con-org');
    setTimeout(() => el.querySelector('[data-o="Name"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const org = {};
            el.querySelectorAll('[data-o]').forEach(i => { org[i.dataset.o] = i.value.trim(); });
            try { const r = await post({ action: 'org_save', id: id || 0, org }); close(); notify.success(id ? 'Saved' : `${org.Name} added`); await load(); onSaved?.(r.org); }
            catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'org_archive', id, archived: o.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete organization', message: `Delete ${o.Name}? Only possible without concerts.`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'org_delete', id }); close(); notify.success('Deleted'); await load(); } catch (err) { notify.error(err.message); }
        }
    });
}

// ============================================================
// EINNAHMEN
// ============================================================

async function loadIncome() {
    const box = state.root.querySelector('#conTable');
    try { state.income = await api(`action=income${state.season ? `&season=${encodeURIComponent(state.season)}` : ''}`); }
    catch (e) { box.innerHTML = `<div class="con-empty">Could not load: ${esc(e.message)}</div>`; return; }
    state.season = state.income.season;
    const sel = state.root.querySelector('#conSeason');
    sel.innerHTML = (state.income.seasons.length ? state.income.seasons : ['—']).map(s => `<option value="${esc(s)}" ${s === state.season ? 'selected' : ''}>Season ${esc(s)}</option>`).join('');
    renderIncomeTable(box);
}

function renderIncomeTable(box) {
    const inc = state.income;
    if (!inc) return;
    if (!inc.rows.length) { box.innerHTML = '<div class="con-empty">No concerts with a performance date in this season.</div>'; return; }
    const sum = (k) => inc.rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    const net = inc.rows.reduce((n, r) => n + ((Number(r.PaidAmount) || 0) - (Number(r.Expenses) || 0)), 0);
    box.innerHTML = `<table class="data-table con-table"><thead><tr><th>Date</th><th>Concert / event</th><th>Status</th><th class="con-money">Fee</th><th class="con-money">Received</th><th class="con-money">Expenses</th><th class="con-money">Net</th><th>Comment</th></tr></thead><tbody>
        ${inc.rows.map(r => `<tr data-id="${r.id}" class="con-row">
            <td class="con-dates">${esc(fmtDate(r.Day))}</td><td><div class="con-name">${esc(r.Title)}</div><div class="con-sub">${esc(r.OrgName)}</div></td>
            <td><span class="ip-pill ${STATUS_TINT[r.Status] || ''}">${esc(statusLabel(r.Status))}</span></td>
            <td class="con-money">${money(r.FeeTotal)}</td>
            <td class="con-money">${r.PaidAmount != null ? money(r.PaidAmount) : r.PaidAt ? money(r.FeeTotal) : '<span class="con-sub">—</span>'}</td>
            <td class="con-money">${r.Expenses != null ? money(r.Expenses) : '<span class="con-sub">—</span>'}</td>
            <td class="con-money">${r.PaidAt || r.PaidAmount != null ? money((Number(r.PaidAmount ?? r.FeeTotal) || 0) - (Number(r.Expenses) || 0)) : '<span class="con-sub">—</span>'}</td>
            <td class="con-sub">${[r.PaidRef ? `Check ${r.PaidRef}` : '', r.PaidAt ? `dated ${fmtDate(r.PaidAt)}` : '', r.ExpensesNote].filter(Boolean).map(esc).join(' · ')}</td></tr>`).join('')}
        </tbody><tfoot><tr><th colspan="3">Total ${esc(inc.season)}</th><th class="con-money">${money(sum('FeeTotal'))}</th><th class="con-money">${money(sum('PaidAmount'))}</th><th class="con-money">${money(sum('Expenses'))}</th><th class="con-money">${money(net)}</th><th></th></tr></tfoot></table>`;
}

// ============================================================
// KONZERT ANLEGEN
// ============================================================

function openNewConcert(presetOrg) {
    const orgOpts = ['<option value="">— choose —</option>', ...state.orgs.map(o => `<option value="${o.id}" ${String(o.id) === String(presetOrg) ? 'selected' : ''}>${esc(o.Name)}</option>`)].join('');
    const { el, close } = openModal(`
        <div class="con-hd"><div><div class="con-title">New concert</div><div class="con-sub">Dates, fees and documents come next in the concert window.</div></div>
            <div class="con-hd-actions"><button type="button" class="con-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="con-grid-2">
            <label class="con-field con-wide"><span>Organization</span><div class="con-inline"><select class="field-select" data-n="OrganizationID" style="flex:1">${orgOpts}</select><button type="button" class="btn btn-secondary" data-act="neworg">+ New</button></div></label>
            <label class="con-field con-wide"><span>Concert / event title</span><input type="text" class="field-input" data-n="Title" placeholder="e.g. Carols by Candlelight" autocomplete="off"></label>
            <label class="con-field"><span>Facility</span><select class="field-select" data-n="Facility">${state.facilities.map(f => `<option>${esc(f)}</option>`).join('')}</select></label>
            <label class="con-field"><span>Purpose (type of activity)</span><input type="text" class="field-input" data-n="Purpose" placeholder="e.g. Choral Concert" autocomplete="off"></label>
            <label class="con-field"><span>Performance date</span><input type="date" class="field-input" data-p="Day"></label>
            <label class="con-field"><span>Time</span><span class="con-inline"><input type="time" class="field-input" data-p="Start" value="20:00"><span class="con-sub">–</span><input type="time" class="field-input" data-p="End" value="22:00"></span></label>
            <div class="con-field con-wide"><span>In Services</span><div class="con-service" data-service><span class="con-sub">Enter the performance date — it becomes a service of the type Concert in Services, the calendar feed and the year plan. Rehearsals come next in the concert window.</span></div></div>
        </div>
        <div class="con-foot" style="justify-content:flex-end;">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">Create concert</button>
        </div>`, 'con-org');
    setTimeout(() => el.querySelector('[data-n="Title"]')?.focus(), 50);
    el.querySelector('[data-p="Day"]').addEventListener('change', () => drawServiceChoice(el.querySelector('[data-service]'), el.querySelector('[data-p="Day"]').value, 0));
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'neworg') openOrg(null, (org) => {
            const sel = el.querySelector('[data-n="OrganizationID"]');
            sel.insertAdjacentHTML('beforeend', `<option value="${org.id}" selected>${esc(org.Name)}</option>`);
            sel.value = String(org.id);
        });
        if (act === 'save') {
            const fields = {};
            el.querySelectorAll('[data-n]').forEach(i => { fields[i.dataset.n] = i.value.trim(); });
            const oid = Number(fields.OrganizationID); delete fields.OrganizationID;
            if (!oid) { notify.warning('Please choose an organization.'); return; }
            if (!fields.Title) { notify.warning('Please enter a title.'); return; }
            const perf = {};
            el.querySelectorAll('[data-p]').forEach(i => { perf[i.dataset.p] = i.value; });
            const body = { action: 'save', id: 0, OrganizationID: oid, fields };
            if (perf.Day) { body.dates = [{ id: 0, Kind: 'performance', Day: perf.Day, Start: perf.Start || '20:00', End: perf.End || '', Attendant: 1, Note: '' }]; body.service = el.querySelector('[data-svc]')?.value || 'new'; }
            try { const r = await post(body); close(); state.archived = false; state.filter = 'upcoming'; await load(); openConcert(r.id); }
            catch (err) { notify.error(err.message); }
        }
    });
}

/**
 * Auswahl des Dienstes für einen Aufführungstag (ohne Dienst): „Create a new service" oder einen freien Concert-Dienst
 * des Tages verknüpfen. Das <select data-svc> liefert 'new' | DiensteID für service im Speichern.
 */
async function drawServiceChoice(box, day, concertId) {
    if (!box) return;
    if (!day) { box.innerHTML = '<span class="con-sub">Enter the performance date first.</span>'; return; }
    box.dataset.day = day;
    let list = [];
    try { list = (await api(`action=services&day=${encodeURIComponent(day)}&id=${concertId || 0}`)).services || []; } catch { list = []; }
    if (box.dataset.day !== day) return;   // inzwischen anderes Datum
    const free = list.filter(x => !x.linked);
    box.innerHTML = `<select class="field-select" data-svc>
        <option value="new">Create a new service (type Concert) on ${esc(fmtDate(day))}</option>
        ${free.map(x => `<option value="${x.id}">Link to: ${esc(x.time ? formatClock(x.time) : 'no time')} · ${esc(x.title || 'Concert')}</option>`).join('')}</select>
        ${list.length > free.length ? `<span class="con-sub">${list.length - free.length} concert service${list.length - free.length === 1 ? '' : 's'} on this day already belong${list.length - free.length === 1 ? 's' : ''} to another recital or rental.</span>` : ''}`;
}

// ============================================================
// KONZERT-FENSTER
// ============================================================

function openModal(html, cls) {
    const el = document.createElement('div');
    el.className = `mm-modal con-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

let lastConTab = 'overview';   // zuletzt offener Reiter im Konzert-Fenster (06.11.2026)

async function openConcert(id) {
    let d;
    try { d = await api(`action=get&id=${id}`); } catch (e) { notify.error(e.message); return; }
    let c = d.concert;
    let dates = d.dates.map(x => ({ ...x }));
    let fees = d.fees;
    let overrides = safeJson(c.FeeOverrides);
    const field = (k, label, type = 'text', extra = '') => `<label class="con-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${esc(c[k] || '')}" autocomplete="off" ${extra}></label>`;
    const area = (k, label, rows = 2) => `<label class="con-field"><span>${label}</span><textarea class="field-input" rows="${rows}" data-f="${k}">${esc(c[k] || '')}</textarea></label>`;
    const sec = (title, sub = '', attr = '') => `<div class="con-sec-hd"><h4>${title}</h4><span class="con-sub" ${attr}>${sub}</span></div>`;
    const { el, close } = openModal(`
        <div class="con-hd">
            <div class="con-hd-main"><div class="con-title" data-title>${esc(c.Title)}</div><div class="con-sub" data-subtitle></div></div>
            <div class="con-hd-actions">
                <label class="con-status-wrap"><span>Status</span><select class="field-select con-status" data-status>${Object.entries(state.statuses).map(([k, l]) => `<option value="${k}" ${k === c.Status ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
                <span class="con-hd-sep"></span>
                <button type="button" class="btn btn-secondary con-hd-btn" data-act="printcl" title="Print the concert checklist (as in the office checklist sheet)">🖨 Checklist</button>
                <button type="button" class="btn btn-secondary con-hd-btn" data-act="pdf" title="Facilities Use Document (policy + agreement) as PDF">📄 Document</button>
                <button type="button" class="btn btn-primary con-hd-btn" data-act="email">✉ Email</button>
                <button type="button" class="con-x" data-act="close" aria-label="Close" title="Close (Esc)">×</button>
            </div>
        </div>
        <div class="con-steps" data-steps></div>
        <div class="con-tabs" role="tablist">
            <button type="button" role="tab" class="con-tab" data-ctab="overview">Overview</button>
            <button type="button" role="tab" class="con-tab" data-ctab="dates">Dates &amp; fees <span class="con-tab-n" data-tabn="dates"></span></button>
            <button type="button" role="tab" class="con-tab" data-ctab="todos">To-dos <span class="con-tab-n" data-tabn="todos"></span></button>
            <button type="button" role="tab" class="con-tab" data-ctab="checklist">Checklist <span class="con-tab-n" data-tabn="checklist"></span></button>
            <button type="button" role="tab" class="con-tab" data-ctab="files">Documents &amp; activity <span class="con-tab-n" data-tabn="files"></span></button>
        </div>
        <div class="con-panes">
            <div class="con-pane con-pane-overview" data-cpane="overview">
                <section class="con-sec">
                    ${sec('Event')}
                    <div class="con-grid-2">
                        <label class="con-field"><span>Organization</span><div class="con-inline"><select class="field-select" data-f="OrganizationID">${state.orgs.map(o => `<option value="${o.id}" ${String(o.id) === String(c.OrganizationID) ? 'selected' : ''}>${esc(o.Name)}</option>`).join('')}</select><button type="button" class="btn btn-secondary btn-sm" data-act="editorg" title="Edit organization and contact">✎</button></div></label>
                        <div class="con-field"><span>Contact</span><div class="con-contact" data-contact></div></div>
                        <label class="con-field con-wide"><span>Title</span><input type="text" class="field-input" data-f="Title" value="${esc(c.Title)}" autocomplete="off"></label>
                        <label class="con-field"><span>Facility</span><select class="field-select" data-f="Facility">${state.facilities.map(f => `<option ${f === c.Facility ? 'selected' : ''}>${esc(f)}</option>`).join('')}${state.facilities.includes(c.Facility) ? '' : `<option selected>${esc(c.Facility)}</option>`}</select></label>
                        ${field('Purpose', 'Purpose (type of activity)')}
                        <label class="con-field"><span>Admission</span><div class="con-inline"><label class="con-check"><input type="checkbox" data-f="AdmissionFee" ${c.AdmissionFee == 1 ? 'checked' : ''}> Fee charged</label><input type="text" class="field-input" data-f="AdmissionAmount" value="${esc(c.AdmissionAmount || '')}" placeholder="Amount (optional)" autocomplete="off"></div></label>
                        <label class="con-field"><span>Fee schedule</span><select class="field-select" data-f="RateCategory"><option value="">Organization’s: ${esc(catLabel(c.OrgCategory))}</option>${Object.entries(state.categories).map(([k, l]) => `<option value="${k}" ${k === (c.RateCategory || '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
                    </div>
                </section>
                <section class="con-sec">
                    ${sec('Needs &amp; notes')}
                    <div class="con-grid-2 con-areas">
                        ${area('Equipment', 'Special equipment needs')}${area('Personnel', 'Special personnel needed')}
                        ${area('Publicity', 'Publicity information')}${area('Notes', 'Private notes')}
                    </div>
                </section>
                <aside class="con-summary" data-summary></aside>
            </div>
            <div class="con-pane con-pane-narrow" data-cpane="dates" hidden>
                <section class="con-sec">
                    ${sec('Dates', 'The performance is the concert’s service in Services; rehearsals and set-up show as dates in Services and in the calendar')}
                    <div class="con-service con-service-row" data-service></div>
                    <div data-dates></div>
                </section>
                <section class="con-sec">
                    ${sec('Fees', '', 'data-feecat')}
                    <div data-fees></div>
                </section>
                <section class="con-sec">
                    ${sec('Payment')}
                    <div class="con-grid-3">
                        ${field('InvoicedAt', 'Invoiced', 'date')}${field('PaidAt', 'Paid', 'date')}${field('PaidAmount', 'Amount received', 'text', 'placeholder="= fee"')}
                        ${field('PaidRef', 'Check no.')}${field('Expenses', 'Expenses', 'text', 'placeholder="0"')}${field('ExpensesNote', 'Expenses note')}
                    </div>
                </section>
            </div>
            <div class="con-pane con-pane-narrow" data-cpane="todos" hidden>
                <section class="con-sec">
                    ${sec('To-dos', '', 'data-todocount')}
                    <div data-todos></div>
                    <div class="con-todo-add"><input type="text" class="field-input" data-todonew placeholder="New to-do…" maxlength="255"><input type="date" class="field-input" data-todonewdate title="Due date"><button type="button" class="btn btn-primary btn-sm" data-act="todoadd">Add</button></div>
                    <div class="con-sub con-todo-hint">To-dos with a due date also show in To-Do, in Services and in your phone calendar.</div>
                </section>
            </div>
            <div class="con-pane" data-cpane="checklist" hidden>
                <section class="con-sec">
                    ${sec('Checklist', '', 'data-clcount')}
                    <div class="con-progress-bar con-cl-bar" data-clbar><span></span></div>
                    <div class="con-cl-cols" data-checklist></div>
                </section>
            </div>
            <div class="con-pane con-pane-files" data-cpane="files" hidden>
                <section class="con-sec">
                    ${sec('Documents')}
                    <div data-docs></div>
                    <div class="con-upload-row">
                        <input type="file" data-file hidden accept=".pdf,.jpg,.jpeg,.png,.docx,.doc,.txt">
                        <button type="button" class="btn btn-secondary btn-sm" data-up="signed">⬆ Signed agreement</button>
                        <button type="button" class="btn btn-secondary btn-sm" data-up="insurance">⬆ Insurance certificate</button>
                        <button type="button" class="btn btn-secondary btn-sm" data-up="other">⬆ Other</button>
                    </div>
                </section>
                <section class="con-sec">
                    ${sec('Activity')}
                    <div class="con-log-add"><input type="text" class="field-input" data-note placeholder="Add a note (phone call, agreement…)"><button type="button" class="btn btn-secondary btn-sm" data-act="note">Add</button></div>
                    <div class="con-log" data-log></div>
                </section>
            </div>
        </div>
        <div class="con-ft">
            <button type="button" class="btn btn-secondary" data-act="archive">${c.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button>
            <button type="button" class="btn btn-danger" data-act="delete">Delete</button>
            <span class="con-sub con-ft-hint">Changes are saved as you go.</span>
        </div>`, 'con-detail');

    const fit = (t) => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };
    el.querySelectorAll('textarea.field-input').forEach(t => { fit(t); t.addEventListener('input', () => fit(t)); });

    // ---- Darstellung der Teile
    const drawHead = () => {
        el.querySelector('[data-title]').textContent = c.Title;
        el.querySelector('[data-subtitle]').innerHTML = `${esc(c.OrgName)} · ${esc(catLabel(c.RateCategory || c.OrgCategory))} · ${esc(c.Facility)}${c.Archived == 1 ? ' · <strong>archived</strong>' : ''}`;
        el.querySelector('[data-status]').value = c.Status;
        const o = orgById(c.OrganizationID) || {};
        el.querySelector('[data-contact]').innerHTML = `<span class="con-contact-name">${esc(o.ContactName || c.ContactName || 'No contact person')}${(o.ContactTitle || c.ContactTitle) ? `<span class="con-sub">, ${esc(o.ContactTitle || c.ContactTitle)}</span>` : ''}</span>
            <span class="con-sub">${[o.Email || c.OrgEmail, o.Phone || c.OrgPhone].filter(Boolean).map(esc).join(' · ') || 'no email / phone — use ✎'}</span>`;
        drawSteps();
    };
    /** Fortschritt: Inquiry → Document sent → Signed → Insurance → Paid (aus Zeitstempeln; Versicherung auch über die Organisation). */
    const drawSteps = () => {
        const o = orgById(c.OrganizationID) || {};
        const lastDay = dates.map(x => x.Day).filter(Boolean).sort().pop() || state.today;
        const insUntil = o.InsuranceUntil || c.InsuranceUntil;
        const insOk = !!c.InsuranceReceivedAt || (!!insUntil && insUntil >= lastDay);
        const when = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? fmtDate(v) : v || '');
        const steps = [
            ['Inquiry', true, when(c.created_at)],
            ['Document sent', !!c.DocumentSentAt, when(c.DocumentSentAt)],
            ['Signed', !!c.DocumentReceivedAt, when(c.DocumentReceivedAt)],
            ['Insurance', insOk, c.InsuranceReceivedAt ? when(c.InsuranceReceivedAt) : insUntil ? `on file to ${fmtDate(insUntil)}` : ''],
            ['Paid', !!c.PaidAt, when(c.PaidAt)],
        ];
        const next = steps.findIndex(x => !x[1]);
        el.querySelector('[data-steps]').innerHTML = steps.map(([label, done, sub], i) =>
            `<div class="con-step${done ? ' is-done' : i === next ? ' is-next' : ''}"><span class="con-step-dot">${done ? '✓' : i + 1}</span><span class="con-step-txt"><span class="con-step-label">${esc(label)}</span><span class="con-sub">${esc(done ? sub : i === next ? 'next' : '')}</span></span></div>`).join('')
            + (c.Status === 'cancelled' ? '<div class="con-step is-cancel"><span class="con-step-dot">✕</span><span class="con-step-txt"><span class="con-step-label">Cancelled</span></span></div>' : '');
    };
    const drawDates = () => {
        const kinds = Object.entries(state.dateKinds);
        el.querySelector('[data-dates]').innerHTML = `<div class="con-date-list">${dates.map((x, i) => `
            <div class="con-date${x.Kind === 'performance' ? ' is-perf' : ''}${(x.conflicts || []).length ? ' has-conflict' : ''}" data-i="${i}">
                <span class="con-date-wd">${esc(weekday(x.Day) || '—')}</span>
                <select class="field-select" data-d="Kind">${kinds.map(([k, l]) => `<option value="${k}" ${k === x.Kind ? 'selected' : ''}>${KIND_ICON[k] || ''} ${esc(l)}</option>`).join('')}</select>
                <input type="date" class="field-input" data-d="Day" value="${esc(x.Day || '')}">
                <span class="con-date-time"><input type="time" class="field-input" data-d="Start" value="${esc(x.Start || '')}"><span class="con-sub">–</span><input type="time" class="field-input" data-d="End" value="${esc(x.End || '')}"></span>
                <input type="text" class="field-input con-date-note" data-d="Note" value="${esc(x.Note || '')}" placeholder="Note">
                <button type="button" class="con-icon-btn" data-date="del" title="Remove">✕</button>
                ${(x.conflicts || []).length ? `<div class="con-conflict">⚠ Same time: ${x.conflicts.map(k => `${esc(timeRange(k.time))} ${esc(k.title)}`).join(' · ')}</div>` : ''}
            </div>`).join('')}
            ${dates.length ? '' : '<div class="con-muted con-dates-empty">No dates yet.</div>'}
            <div class="con-inline con-date-add"><button type="button" class="con-add" data-date="add" data-kind="performance">+ Performance</button><button type="button" class="con-add" data-date="add" data-kind="rehearsal">+ Rehearsal</button><button type="button" class="con-add" data-date="add" data-kind="setup">+ Set-up / other</button></div></div>`;
    };
    const drawFees = () => {
        const sp = fees.special || null;
        el.querySelector('[data-feecat]').textContent = sp ? 'Special price' : `${catLabel(fees.category)} rates`;
        el.querySelector('[data-fees]').innerHTML = `<div class="con-fees">
            <div class="con-fee-row con-fee-head"><div>Item</div><div class="con-fee-c">Qty</div><div></div><div class="con-fee-c">Rate</div><div class="con-money">Amount</div><div></div></div>
            ${fees.lines.map(l => `<div class="con-fee-row${l.overridden ? ' is-over' : ''}${sp && l.covered ? ' is-covered' : ''}" data-k="${l.key}">
                <div class="con-fee-label"><div>${esc(l.label)}</div><div class="con-sub">${esc(l.qtyLabel)}${l.overridden ? ` · calculated: ${qtyText(l.auto.qty)} × ${money(l.auto.rate)}` : ''}</div></div>
                ${l.fixed ? `<span class="con-fee-c" title="One per performance day — required">${esc(qtyText(l.qty))}</span>
                <span class="con-fee-x">× $</span>
                <span class="con-fee-c" title="Fixed rate">${esc(qtyText(l.rate))}</span>` : `<input type="number" step="0.5" min="0" class="field-input con-fee-in" data-fo="qty" value="${esc(qtyText(l.qty))}" title="${esc(l.qtyLabel)}">
                <span class="con-fee-x">× $</span>
                <input type="number" step="1" min="0" class="field-input con-fee-in" data-fo="rate" value="${esc(qtyText(l.rate))}" title="Rate">`}
                <span class="con-money">${money(l.amount)}</span>
                <span>${l.overridden ? `<button type="button" class="con-icon-btn" data-fee="reset" title="Back to the calculated value">↺</button>` : ''}</span></div>`).join('')}
            ${(fees.extra || []).map((x, i) => `<div class="con-fee-row is-extra" data-xi="${i}">
                <input type="text" class="field-input con-fee-label" data-fx="label" value="${esc(x.label)}" placeholder="e.g. Piano tuning">
                <span class="con-fee-x">$</span>
                <input type="number" step="1" class="field-input con-fee-in" data-fx="amount" value="${esc(qtyText(x.amount))}">
                <span><button type="button" class="con-icon-btn" data-fee="xdel" title="Remove">✕</button></span></div>`).join('')}
            <div class="con-fee-row con-fee-special${sp ? ' is-on' : ''}">
                <div class="con-fee-label"><div>Special price</div><div class="con-sub">${sp ? `Replaces the crossed-out lines · regular fee: ${money(fees.regularTotal)}` : 'An individual price for this concert instead of the calculated fees. Leave empty for the regular fees.'}</div></div>
                <span class="con-fee-x">$</span>
                <input type="number" step="1" min="0" class="field-input con-fee-in" data-fs="amount" value="${sp ? esc(qtyText(sp.amount)) : ''}" placeholder="—" title="Special price">
                <span class="con-money">${sp ? money(sp.amount) : ''}</span>
                <span>${sp ? `<button type="button" class="con-icon-btn" data-fee="sdel" title="Remove the special price">✕</button>` : ''}</span></div>
            ${sp ? `<div class="con-fee-special-opts">
                <label class="con-check"><input type="checkbox" data-fs="includesAttendant" ${sp.includesAttendant ? 'checked' : ''}> Includes the staff attendant</label>
                <input type="text" class="field-input" data-fs="label" value="${esc(sp.label || '')}" placeholder="Wording on the agreement (optional)" title="Leave empty for: ${esc(sp.text)}." autocomplete="off">
            </div>` : ''}
            <div class="con-fee-row con-fee-total"><div><button type="button" class="con-add" data-fee="xadd">+ Extra line</button></div><div class="con-fee-total-label">${sp ? 'Total fee' : 'Total estimated fee'}</div><span class="con-money">${money(fees.total)}</span><span></span></div>
        </div>`;
    };
    const drawChecklist = (cl) => {
        el.querySelector('[data-clcount]').textContent = `${cl.done} of ${cl.total} done`;
        el.querySelector('[data-clbar] span').style.width = `${cl.total ? Math.round(cl.done / cl.total * 100) : 0}%`;
        const groups = [];
        for (const it of cl.items) { let g = groups.find(x => x.name === (it.group || '')); if (!g) { g = { name: it.group || '', items: [] }; groups.push(g); } g.items.push(it); }
        el.querySelector('[data-checklist]').innerHTML = groups.map(g => `<div class="con-cl-g"><div class="con-cl-gname">${esc(g.name)}<span class="con-sub">${g.items.filter(x => x.done).length}/${g.items.length}</span></div>
            ${g.items.map(it => `<div class="con-cl-row${it.done ? ' is-done' : ''}${it.comment ? ' has-comment' : ''}" data-key="${esc(it.key)}">
                <label class="con-check"><input type="checkbox" data-cl ${it.done ? 'checked' : ''}> <span>${esc(it.label)}</span></label>
                ${it.auto ? '<span class="con-auto" title="Ticks itself from documents and payment">auto</span>' : '<span></span>'}
                <input type="text" class="field-input con-cl-comment" data-clc value="${esc(it.comment)}" placeholder="Comment / who">
            </div>`).join('')}</div>`).join('');
    };
    /* To-dos mit Fälligkeit (06.11.2026) — Zeilen in ToDo, Liste „Concerts" */
    let todos = d.todos || [];
    const drawTodos = () => {
        const open = todos.filter(t => !t.done);
        el.querySelector('[data-todocount]').textContent = todos.length ? `${open.length} open` : '';
        el.querySelector('[data-todos]').innerHTML = todos.length ? todos.map(t => {
            const late = !t.done && t.until && t.until < state.today;
            return `<div class="con-todo${t.done ? ' is-done' : ''}${late ? ' is-late' : ''}" data-todo="${t.id}">
                <input type="checkbox" data-tododone ${t.done ? 'checked' : ''} aria-label="Done">
                <div class="con-todo-main">
                    <textarea class="field-input con-todo-what" data-todowhat rows="1" maxlength="255" aria-label="To-do">${esc(t.what)}</textarea>
                    <div class="con-todo-meta">
                        <input type="date" class="field-input con-todo-date" data-todountil value="${esc(t.until)}" title="Due date">
                        <input type="text" class="field-input con-todo-note" data-todonote value="${esc(t.note)}" placeholder="Details…" title="${esc(t.note)}">
                    </div>
                </div>
                <button type="button" class="con-icon-btn" data-tododel title="Remove">✕</button></div>`;
        }).join('') : '<div class="con-muted">No to-dos yet.</div>';
        el.querySelectorAll('[data-todowhat]').forEach(fit);
    };
    const todoPost = async (body) => {
        try { const r = await post({ id, ...body }); todos = r.todos || todos; drawTodos(); drawSummary(); return true; }
        catch (err) { notify.error(err.message); return false; }
    };
    /* Übersicht rechts: Termine, offene To-dos, Gebühr, Checkliste; dazu die Zahlen in den Reitern */
    const drawSummary = () => {
        const box = el.querySelector('[data-summary]');
        if (!box) return;
        const open = todos.filter(t => !t.done);
        const cl = d.checklist || { done: 0, total: 0 };
        const go = (tab, label) => `<button type="button" class="con-link" data-goto="${tab}">${label} →</button>`;
        const ds = dates.filter(x => x.Day);
        box.innerHTML = `
            <div class="con-card"><div class="con-card-hd"><h5>Dates</h5>${go('dates', 'Edit')}</div>
                ${ds.map(x => `<div class="con-sum-row${x.Kind === 'performance' ? ' is-perf' : ''}"><span class="con-sum-day">${esc(weekday(x.Day))} ${esc(fmtDate(x.Day))}</span><span>${esc(state.dateKinds[x.Kind] || x.Kind)}${x.Note ? ` <span class="con-sub">· ${esc(x.Note)}</span>` : ''}</span><span class="con-sub">${esc(x.Start ? timeRange(x.Start, x.End) : '')}</span></div>`).join('') || '<div class="con-muted">No dates yet.</div>'}
            </div>
            <div class="con-card"><div class="con-card-hd"><h5>Open to-dos <span class="con-sub">${open.length}</span></h5>${go('todos', open.length ? 'All' : 'Add')}</div>
                ${open.slice(0, 5).map(t => `<div class="con-sum-row con-sum-todo${t.until && t.until < state.today ? ' is-late' : ''}"><span class="con-sum-day">${t.until ? esc(fmtDate(t.until)) : '—'}</span><span>${esc(t.what)}</span></div>`).join('') || '<div class="con-muted">Nothing open.</div>'}
                ${open.length > 5 ? `<div class="con-sub">+ ${open.length - 5} more</div>` : ''}
            </div>
            <div class="con-card con-card-pair">
                <div><div class="con-card-hd"><h5>Fee</h5>${go('dates', '')}</div><div class="con-sum-big">${money(fees.total)}</div><div class="con-sub">${fees.special ? 'special price · ' : ''}${c.PaidAt ? `paid ${esc(fmtDate(c.PaidAt))}` : c.InvoicedAt ? `invoiced ${esc(fmtDate(c.InvoicedAt))}` : 'not invoiced yet'}</div></div>
                <div><div class="con-card-hd"><h5>Checklist</h5>${go('checklist', '')}</div><div class="con-sum-big">${cl.done}<span class="con-sub"> / ${cl.total}</span></div><div class="con-progress-bar"><span style="width:${cl.total ? Math.round(cl.done / cl.total * 100) : 0}%"></span></div></div>
            </div>`;
        const n = { dates: ds.length || '', todos: open.length || '', checklist: cl.total ? `${cl.done}/${cl.total}` : '', files: (d.documents || []).length || '' };
        el.querySelectorAll('[data-tabn]').forEach(x => { x.textContent = n[x.dataset.tabn] ?? ''; x.hidden = !x.textContent; });
    };
    const showTab = (tab) => {
        if (!el.querySelector(`[data-cpane="${tab}"]`)) tab = 'overview';
        lastConTab = tab;
        el.querySelectorAll('[data-ctab]').forEach(b => { const on = b.dataset.ctab === tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
        el.querySelectorAll('[data-cpane]').forEach(p => { p.hidden = p.dataset.cpane !== tab; });
        el.querySelectorAll(`[data-cpane="${tab}"] textarea.field-input`).forEach(fit);
    };
    const drawDocs = (docs) => {
        el.querySelector('[data-docs]').innerHTML = docs.length ? docs.map(x => `<div class="con-doc" data-doc="${x.id}">
            <div class="con-doc-main"><a href="${API}?action=doc&id=${x.id}" target="_blank" rel="noopener" class="con-doc-name" title="${esc(x.OrigName)}${x.Note ? ` — ${esc(x.Note)}` : ''}">${esc(x.OrigName)}</a>
                <div class="con-sub"><span class="con-doc-kind k-${esc(x.Kind)}">${esc(state.docKinds[x.Kind] || x.Kind)}</span> ${esc(fmtDate(x.created_at))}</div></div>
            <a href="${API}?action=doc&id=${x.id}&download=1" class="con-icon-btn" title="Download">⬇</a>
            <button type="button" class="con-icon-btn" data-docdel="${x.id}" title="Remove">✕</button></div>`).join('')
            : '<div class="con-muted">No documents yet. Create the Facilities Use Document with 📄 Document, then upload the signed copy and the insurance certificate here.</div>';
    };
    /* Der Dienst vom Typ Concert ist der Kalender-Eintrag der Aufführung: zeigen, lösen, oder nachträglich anlegen/verknüpfen. */
    const drawService = () => {
        const svc = d.service;
        const perf = dates.find(x => x.Kind === 'performance' && x.Day);
        if (svc) {
            el.querySelector('[data-service]').innerHTML = `<span class="con-chip is-ok">📅 In Services</span><span class="con-sub">${esc(weekday(svc.day))}, ${esc(fmtDate(svc.day))}${svc.time ? ` · ${esc(timeRange(svc.time, svc.end))}` : ''} — date, time and title follow the performance date here.</span>
                <button type="button" class="btn btn-secondary btn-sm" data-act="unlink" title="Keep the service, but no longer as this concert’s calendar entry">Unlink</button>`;
        } else if (perf) {
            el.querySelector('[data-service]').innerHTML = `<span class="con-chip is-warn">Not in Services</span><span class="con-sub">The performance on ${esc(fmtDate(perf.Day))} has no service yet.</span>
                <button type="button" class="btn btn-primary btn-sm" data-act="linkservice">Link to service</button>`;
        } else {
            el.querySelector('[data-service]').innerHTML = '<span class="con-sub">Add a performance date — it becomes the concert’s service in Services.</span>';
        }
    };
    const drawLog = (list) => {
        const icon = { note: '📝', email: '✉', status: '🔖', document: '📄', checklist: '☑', payment: '💵' };
        el.querySelector('[data-log]').innerHTML = list.length ? list.map(x => `<div class="con-log-item"><span class="con-log-ic">${icon[x.Kind] || '•'}</span><div><div class="con-log-meta">${esc(fmtDateTime(x.created_at))}${x.Subject ? ` · <strong>${esc(x.Subject)}</strong>` : ''}</div>${x.Body ? `<div class="con-log-body">${esc(x.Body)}</div>` : ''}</div></div>`).join('') : '<div class="con-muted">No activity yet.</div>';
    };
    drawHead(); drawDates(); drawService(); drawFees(); drawTodos(); drawChecklist(d.checklist); drawDocs(d.documents); drawLog(d.activity); drawSummary();
    showTab(lastConTab);

    // ---- Speichern
    const reload = async () => {
        try { d = await api(`action=get&id=${id}`); } catch (e) { notify.error(e.message); return; }
        c = d.concert; dates = d.dates.map(x => ({ ...x })); fees = d.fees; overrides = safeJson(c.FeeOverrides); todos = d.todos || [];
        drawHead(); drawDates(); drawService(); drawFees(); drawTodos(); drawChecklist(d.checklist); drawSummary(); drawDocs(d.documents); drawLog(d.activity);
        load();   // Liste dahinter aktuell halten
    };
    const save = async (body) => {
        try { await post({ action: 'save', id, ...body }); await reload(); }
        catch (e) { notify.error(e.message); }
    };
    const readDates = () => [...el.querySelectorAll('.con-date')].map(row => {
        const i = Number(row.dataset.i);
        const x = { id: dates[i]?.id || 0 };
        row.querySelectorAll('[data-d]').forEach(inp => { x[inp.dataset.d] = inp.type === 'checkbox' ? (inp.checked ? 1 : 0) : inp.value; });
        return x;
    });
    const saveDates = () => {
        const list = readDates();
        dates = list;
        // Nur vollständige Zeilen gehen zum Server; unvollständige bleiben im Fenster stehen
        if (list.some(x => x.Day && x.Start)) save({ dates: list });
        else if (!list.length) save({ dates: [] });
    };
    const readOverrides = () => {
        const ov = {};
        el.querySelectorAll('.con-fees [data-k]').forEach(tr => {
            const k = tr.dataset.k; const line = fees.lines.find(l => l.key === k);
            if (!line || line.fixed || !tr.querySelector('[data-fo="qty"]')) return;   // feste Zeile (Staff Attendant) hat keine Eingabefelder
            const qty = tr.querySelector('[data-fo="qty"]').value, rate = tr.querySelector('[data-fo="rate"]').value;
            const row = {};
            if (qty !== '' && Number(qty) !== Number(line.auto.qty)) row.qty = Number(qty);
            if (rate !== '' && Number(rate) !== Number(line.auto.rate)) row.rate = Number(rate);
            if (Object.keys(row).length) ov[k] = row;
        });
        const extra = [...el.querySelectorAll('.con-fees [data-xi]')].map(tr => ({ label: tr.querySelector('[data-fx="label"]').value.trim(), amount: Number(tr.querySelector('[data-fx="amount"]').value) || 0 }));
        if (extra.length) ov.extra = extra;
        const special = el.querySelector('.con-fees [data-fs="amount"]');
        if (special && special.value !== '' && Number(special.value) >= 0) {
            ov.special = { amount: Number(special.value), includesAttendant: el.querySelector('.con-fees [data-fs="includesAttendant"]')?.checked ?? true,
                           label: el.querySelector('.con-fees [data-fs="label"]')?.value.trim() || '' };
        }
        return ov;
    };

    el.addEventListener('change', async (e) => {
        const t = e.target;
        if (t.dataset.f) {
            if (t.dataset.f === 'OrganizationID') { await save({ OrganizationID: Number(t.value) }); return; }
            const v = t.type === 'checkbox' ? (t.checked ? 1 : 0) : t.value;
            await save({ fields: { [t.dataset.f]: v } });
            return;
        }
        if (t.dataset.d !== undefined) { saveDates(); return; }
        if (t.dataset.fo !== undefined || t.dataset.fx !== undefined || t.dataset.fs !== undefined) { overrides = readOverrides(); await save({ feeOverrides: overrides }); return; }
        if (t.matches('[data-status]')) {
            try { await post({ action: 'status', id, status: t.value }); await reload(); } catch (err) { notify.error(err.message); }
            return;
        }
        const todoRow = t.closest('[data-todo]');
        if (todoRow) {
            const todoId = Number(todoRow.dataset.todo);
            if (t.matches('[data-tododone]')) { if (await todoPost({ action: 'todo_done', todoId, done: t.checked })) drawLog((await api(`action=get&id=${id}`)).activity); }
            else if (t.matches('[data-todowhat]')) { if (t.value.trim()) await todoPost({ action: 'todo_save', todoId, what: t.value }); else drawTodos(); }
            else if (t.matches('[data-todonote]')) await todoPost({ action: 'todo_save', todoId, note: t.value });
            else if (t.matches('[data-todountil]')) await todoPost({ action: 'todo_save', todoId, until: t.value });
            return;
        }
        if (t.matches('[data-cl]')) {
            const key = t.closest('[data-key]').dataset.key;
            try { const r = await post({ action: 'checklist', id, key, done: t.checked }); d.checklist = r.checklist; drawChecklist(r.checklist); drawSummary(); c.Status = r.status; el.querySelector('[data-status]').value = c.Status; drawLog((await api(`action=get&id=${id}`)).activity); load(); }
            catch (err) { notify.error(err.message); }
            return;
        }
        if (t.matches('[data-clc]')) {
            const key = t.closest('[data-key]').dataset.key;
            try { await post({ action: 'checklist', id, key, comment: t.value }); const it = d.checklist?.items?.find(x => x.key === key); if (it) it.comment = t.value; } catch (err) { notify.error(err.message); }
            return;
        }
        if (t.matches('[data-file]')) {
            const f = t.files[0]; const kind = t.dataset.kind; t.value = '';
            if (!f) return;
            let until = '';
            if (kind === 'insurance') until = await askInsuranceUntil();
            const fd = new FormData();
            fd.append('action', 'upload'); fd.append('id', String(id)); fd.append('kind', kind); fd.append('file', f, f.name);
            if (until) fd.append('insuranceUntil', until);
            try { await upload(fd); notify.success(`${f.name} uploaded`); await reload(); } catch (err) { notify.error(err.message); }
        }
    });
    el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('[data-note]')) { e.preventDefault(); el.querySelector('[data-act="note"]').click(); }
        if (e.key === 'Enter' && e.target.matches('[data-todonew], [data-todonewdate]')) { e.preventDefault(); el.querySelector('[data-act="todoadd"]').click(); }
        if (e.key === 'Enter' && e.target.matches('[data-todowhat], [data-todonote]')) { e.preventDefault(); e.target.blur(); }
    });
    el.addEventListener('input', (e) => { if (e.target.matches('[data-todowhat]')) fit(e.target); });
    el.addEventListener('click', async (e) => {
        const tabBtn = e.target.closest('[data-ctab], [data-goto]');
        if (tabBtn) { showTab(tabBtn.dataset.ctab || tabBtn.dataset.goto); return; }
        const dateBtn = e.target.closest('[data-date]');
        if (dateBtn) {
            dates = readDates();
            if (dateBtn.dataset.date === 'add') {
                const last = dates[dates.length - 1];
                dates.push({ id: 0, Kind: dateBtn.dataset.kind, Day: last?.Day || '', Start: dateBtn.dataset.kind === 'performance' ? '20:00' : '19:30', End: dateBtn.dataset.kind === 'performance' ? '22:00' : '22:00', Attendant: 1, Note: '' });
                drawDates();
                el.querySelector(`.con-date[data-i="${dates.length - 1}"] [data-d="Day"]`)?.focus();
            } else if (dateBtn.dataset.date === 'del') {
                dates.splice(Number(dateBtn.closest('.con-date').dataset.i), 1);
                drawDates(); save({ dates });
            }
            return;
        }
        const feeBtn = e.target.closest('[data-fee]');
        if (feeBtn) {
            overrides = readOverrides();
            if (feeBtn.dataset.fee === 'reset') delete overrides[feeBtn.closest('[data-k]').dataset.k];
            if (feeBtn.dataset.fee === 'sdel') delete overrides.special;
            if (feeBtn.dataset.fee === 'xadd') overrides.extra = [...(overrides.extra || []), { label: '', amount: 0 }];
            if (feeBtn.dataset.fee === 'xdel') { overrides.extra = (overrides.extra || []); overrides.extra.splice(Number(feeBtn.closest('[data-xi]').dataset.xi), 1); }
            await save({ feeOverrides: overrides });
            if (feeBtn.dataset.fee === 'xadd') [...el.querySelectorAll('.con-fees [data-xi] [data-fx="label"]')].pop()?.focus();
            return;
        }
        const up = e.target.closest('[data-up]');
        if (up) { const inp = el.querySelector('[data-file]'); inp.dataset.kind = up.dataset.up; inp.click(); return; }
        const tdel = e.target.closest('[data-tododel]');
        if (tdel) {
            const todoId = Number(tdel.closest('[data-todo]').dataset.todo);
            if (!(await confirm({ title: 'Remove to-do', message: 'Remove this to-do?', danger: true, confirmText: 'Remove' }))) return;
            await todoPost({ action: 'todo_delete', todoId });
            return;
        }
        const dd = e.target.closest('[data-docdel]');
        if (dd) {
            if (!(await confirm({ title: 'Remove document', message: 'Remove this file from the concert?', danger: true, confirmText: 'Remove' }))) return;
            try { await post({ action: 'doc_delete', id, docId: Number(dd.dataset.docdel) }); await reload(); } catch (err) { notify.error(err.message); }
            return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'close') close();
        if (act === 'editorg') openOrg(Number(c.OrganizationID), async () => { await reload(); });
        if (act === 'note') {
            const inp = el.querySelector('[data-note]'); const body = inp.value.trim();
            if (!body) return;
            try { await post({ action: 'note', id, body }); inp.value = ''; drawLog((await api(`action=get&id=${id}`)).activity); } catch (err) { notify.error(err.message); }
        }
        if (act === 'todoadd') {
            const inp = el.querySelector('[data-todonew]'); const dt = el.querySelector('[data-todonewdate]');
            if (!inp.value.trim()) { inp.focus(); return; }
            if (await todoPost({ action: 'todo_save', what: inp.value, until: dt.value })) {
                inp.value = ''; dt.value = ''; inp.focus();
                drawLog((await api(`action=get&id=${id}`)).activity);
            }
        }
        if (act === 'printcl') printChecklist(c, d.checklist, dates, orgById(c.OrganizationID));
        if (act === 'pdf') openPdf({ ...d, concert: c, dates, fees, org: orgById(c.OrganizationID) }, id, reload);
        if (act === 'email') openCompose({ ...d, concert: c, dates, fees, org: orgById(c.OrganizationID) }, id, reload);
        if (act === 'linkservice') openLinkService(id, dates.find(x => x.Kind === 'performance' && x.Day)?.Day, reload);
        if (act === 'unlink') {
            if (!(await confirm({ title: 'Unlink service', message: 'The service stays in Services, but is no longer this concert’s calendar entry. The concert then shows “Not in Services”.', confirmText: 'Unlink' }))) return;
            try { await post({ action: 'unlink', id }); await reload(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'archive', id, archived: c.Archived != 1 }); notify.success(c.Archived == 1 ? 'Restored' : 'Archived'); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete concert', message: `Delete “${c.Title}” with all dates, documents and notes? Archiving keeps everything instead.`, danger: true, confirmText: 'Delete' }))) return;
            let deleteService = false;
            if (d.service) {
                if (!d.service.deletable) notify.info('Its service stays in Services: it has music or musicians.');
                else deleteService = await confirm({ title: 'Also delete the service?', message: `This concert is in Services on ${fmtDate(d.service.day)}${d.service.time ? ` at ${formatClock(d.service.time)}` : ''}. Delete that service too? “Keep” leaves it in Services.`, confirmText: 'Delete service', cancelText: 'Keep' });
            }
            try { const res = await post({ action: 'delete', id, deleteService }); notify.success(res.serviceDeleted ? 'Deleted, with its service' : 'Deleted'); close(); await load(); } catch (err) { notify.error(err.message); }
        }
    });
}

/** Konzert ohne Dienst nachträglich in Services bringen: neuen Dienst anlegen oder einen Concert-Dienst des Aufführungstags verknüpfen. */
function openLinkService(id, day, onDone) {
    const { el, close } = openModal(`
        <div class="con-title">Link to service</div>
        <div class="con-sub" style="margin:4px 0 12px">The service of the type Concert is the concert’s entry in Services, the calendar feed and the year plan. Choose an existing one on the performance day, or create a new one.</div>
        <div class="con-field"><span>In Services</span><div class="con-service" data-service></div></div>
        <div class="con-foot" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-a="cancel">Cancel</button><button type="button" class="btn btn-primary" data-a="ok">Link</button></div>`, 'con-small');
    drawServiceChoice(el.querySelector('[data-service]'), day, id);
    el.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'cancel') close();
        if (a === 'ok') {
            const v = el.querySelector('[data-svc]')?.value || 'new';
            try {
                if (v === 'new') await post({ action: 'save', id, service: 'new' });
                else await post({ action: 'link', id, diensteId: Number(v) });
                close(); notify.success('Added to Services'); await onDone?.();
            } catch (err) { notify.error(err.message); }
        }
    });
}

/** Checkliste drucken — Aufbau wie „Concert Checklist.xlsx": Kopf (Datum, Zeit, Ort, Kontakt), dann Item · Completed · Comment. */
function printChecklist(c, cl, dates, org) {
    const church = state.church.church || '';
    const perf = (dates || []).filter(x => x.Kind === 'performance' && x.Day);
    const head = [
        ['Concert', `${org?.Name || c.OrgName} — ${c.Title}`],
        ['Concert date', perf.map(x => dayLong(x.Day)).join(', ') || '—'],
        ['Concert time', perf.map(x => timeRange(x.Start, x.End)).join(', ') || '—'],
        ['Concert location', c.Facility || '—'],
        ['Primary contact', [org?.ContactName || c.ContactName, org?.Email || c.OrgEmail, org?.Phone || c.OrgPhone].filter(Boolean).join(' · ') || '—'],
        ['Status', `${statusLabel(c.Status)} · ${cl?.done || 0} of ${cl?.total || 0} done`],
    ];
    const groups = [];
    for (const it of cl?.items || []) { let g = groups.find(x => x.name === (it.group || '')); if (!g) { g = { name: it.group || '', items: [] }; groups.push(g); } g.items.push(it); }
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Concert Checklist</title><style>
        body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#111;margin:0;font-size:10.5pt}
        header{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #1e3a5f;padding-bottom:6px;margin-bottom:12px}
        header h1{font-size:16pt;margin:0;color:#1e3a5f} header span{color:#555;font-size:9.5pt}
        table{width:100%;border-collapse:collapse;margin-bottom:14px} th,td{border:1px solid #bbb;padding:5px 8px;vertical-align:top;text-align:left}
        th{background:#f1f5f9;font-weight:600} .head th{width:26%} .grp td{background:#e2e8f0;font-weight:700;text-transform:uppercase;font-size:9pt;letter-spacing:.04em}
        .done{text-align:center;width:90px} .cmt{width:34%} .box{display:inline-block;width:12px;height:12px;border:1px solid #333;vertical-align:middle}
        @page{margin:14mm}
    </style></head><body>
        <header><h1>Concert Checklist</h1><span>${esc(church)} · ${esc(formatDay(parishToday(), 'long'))}</span></header>
        <table class="head">${head.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
        <table><thead><tr><th>Item</th><th class="done">Completed</th><th class="cmt">Comment</th></tr></thead><tbody>
        ${groups.map(g => `<tr class="grp"><td colspan="3">${esc(g.name)}</td></tr>` + g.items.map(it => `<tr><td>${esc(it.label)}</td><td class="done">${it.done ? '✓' + (it.at ? ` <small>${esc(fmtDate(it.at))}</small>` : '') : '<span class="box"></span>'}</td><td class="cmt">${esc(it.comment || '')}</td></tr>`).join('')).join('')}
        </tbody></table>
    </body></html>`;
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(fr);
    fr.contentDocument.open(); fr.contentDocument.write(html); fr.contentDocument.close();
    setTimeout(() => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } finally { setTimeout(() => fr.remove(), 60000); } }, 250);
}

function safeJson(v) { try { const o = JSON.parse(v || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }

/** Beim Hochladen des Versicherungszertifikats: bis wann gilt es? (optional) */
function askInsuranceUntil() {
    return new Promise((resolve) => {
        const { el, close } = openModal(`
            <div class="con-title">Insurance certificate</div>
            <div class="con-sub" style="margin:4px 0 12px">Until when is the liability insurance valid? This is kept with the organization, so later concerts know it is on file.</div>
            <label class="con-field"><span>Valid until</span><input type="date" class="field-input" data-until></label>
            <div class="con-foot" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-a="skip">Skip</button><button type="button" class="btn btn-primary" data-a="ok">Continue</button></div>`, 'con-small');
        el.addEventListener('click', (e) => {
            const a = e.target.closest('[data-a]')?.dataset.a;
            if (!a) return;
            const v = a === 'ok' ? el.querySelector('[data-until]').value : '';
            close(); resolve(v);
        });
    });
}

// ============================================================
// PDF-VORSCHAU UND VERSAND
// ============================================================

async function makePdf(d) {
    const pdf = await buildFacilitiesPdf({ policy: d.policy, church: d.church, concert: d.concert, dates: d.dates, fees: d.fees, org: d.org });
    return { pdf, name: pdfFileName(d.concert, d.org) };
}

async function openPdf(d, id, onChange) {
    let built;
    try { built = await makePdf(d); } catch (e) { notify.error(`PDF: ${e.message}`); return; }
    const url = built.pdf.output('bloburl');
    const { el, close } = openModal(`
        <div class="con-hd"><div><div class="con-title">📄 ${esc(built.name)}</div><div class="con-sub">Policy, facility form and agreement with the current dates and fees. Text and rates: Concerts → Settings.</div></div>
            <div class="con-hd-actions">
                <button type="button" class="btn btn-secondary con-hd-btn" data-a="download">⬇ Download</button>
                <button type="button" class="btn btn-secondary con-hd-btn" data-a="store">💾 Save to documents</button>
                <button type="button" class="btn btn-primary con-hd-btn" data-a="email">✉ Email to organization</button>
                <button type="button" class="con-x" data-a="close" aria-label="Close">×</button></div></div>
        <iframe class="con-pdf" src="${url}" title="Facilities Use Document"></iframe>`, 'con-pdfview');
    el.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (!a) return;
        if (a === 'close') { close(); URL.revokeObjectURL(url); }
        if (a === 'download') built.pdf.save(built.name);
        if (a === 'store') {
            try { await post({ action: 'store_pdf', id, pdf: pdfBase64(built.pdf), name: built.name }); notify.success('Saved to the concert’s documents'); await onChange?.(); }
            catch (err) { notify.error(err.message); }
        }
        if (a === 'email') { close(); URL.revokeObjectURL(url); openCompose(d, id, onChange); }
    });
}

function pdfBase64(pdf) {
    const bin = pdf.output('arraybuffer');
    let s = ''; const bytes = new Uint8Array(bin);
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

function emailTemplates(d, sign) {
    const c = d.concert, o = d.org || {};
    const first = (o.ContactName || c.ContactName || '').split(' ')[0] || 'there';
    const church = d.church.church || 'our parish';
    const dates = d.dates.filter(x => x.Day && x.Start).map(x => `• ${state.dateKinds[x.Kind] || x.Kind}: ${dayLong(x.Day)}, ${timeRange(x.Start, x.End)}`).join('\n');
    const total = money(d.fees?.total || 0);
    return {
        document: [`Facilities Use Document — ${c.Title}`, `Dear ${first},\n\nThank you for choosing ${church} for ${c.Title}. Attached is our Facilities Use Document with the policy for musical events and the agreement for the dates we discussed:\n\n${dates || '(dates to be confirmed)'}\n\nThe total estimated fee is ${total}.\n\nPlease sign and return the agreement. We also need a certificate of liability insurance ($1,000,000, ${church} listed as additional insured) at least one month before the first date.\n\nPlease let me know if anything should be changed.\n\nWith warm regards,\n${sign}`],
        insurance: [`Insurance certificate — ${c.Title}`, `Dear ${first},\n\nA quick reminder for ${c.Title}: we still need the certificate of liability insurance ($1,000,000, with ${church} listed as additional insured). The Diocese requires it on file at least one month before the event.\n\nThank you very much!\n\nWith warm regards,\n${sign}`],
        fees: [`Facility fees — ${c.Title}`, `Dear ${first},\n\nThank you again for ${c.Title}. As agreed, the facility fee comes to ${total}. Checks can be made payable to ${church}.\n\nWith warm regards,\n${sign}`],
        confirm: [`Confirmed: ${c.Title}`, `Dear ${first},\n\nWe have received the signed agreement and the insurance certificate — ${c.Title} is confirmed:\n\n${dates}\n\nWe look forward to welcoming you.\n\nWith warm regards,\n${sign}`],
    };
}

async function openCompose(d, id, onSent) {
    const c = d.concert, o = d.org || {};
    let signature = '';
    try { signature = await (await import('/src/core/email-signature.js')).getSignature(); } catch { signature = ''; }
    const sign = signature ? '' : `${d.church.director || ''}${d.church.directorTitle ? `\n${d.church.directorTitle}` : ''}`;
    const T = emailTemplates(d, sign);
    const { el, close } = openModal(`
        <div class="con-hd"><div><div class="con-title">✉ Email ${esc(o.Name || c.OrgName)}</div></div><div class="con-hd-actions"><button type="button" class="con-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="con-grid-2">
            <label class="con-field"><span>To</span><input type="email" class="field-input" data-to value="${esc(o.Email || c.OrgEmail || '')}" autocomplete="off"></label>
            <label class="con-field"><span>Cc (optional)</span><input type="text" class="field-input" data-cc placeholder="comma-separated" autocomplete="off"></label>
        </div>
        <div class="con-purposes">${[['document', 'Facilities Use Document'], ['insurance', 'Insurance reminder'], ['fees', 'Fees'], ['confirm', 'Confirmation']].map(([k, l]) => `<button type="button" class="filter-btn" data-purpose="${k}">${l}</button>`).join('')}</div>
        <label class="con-field"><span>Subject</span><input type="text" class="field-input" data-subject></label>
        <label class="con-field"><span>Message</span><textarea class="field-input" rows="13" data-body></textarea></label>
        <label class="con-check"><input type="checkbox" data-attach checked> Attach the Facilities Use Document (PDF) — this marks the document as sent</label>
        <div data-sigprev></div>
        <div class="con-foot" style="justify-content:flex-end;">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="send">Send</button>
        </div>`, 'con-compose');
    const pick = (p) => {
        el.querySelectorAll('[data-purpose]').forEach(b => b.classList.toggle('active', b.dataset.purpose === p));
        const [s, b] = T[p];
        el.querySelector('[data-subject]').value = s;
        el.querySelector('[data-body]').value = b;
        el.querySelector('[data-attach]').checked = p === 'document';
    };
    pick(c.DocumentSentAt && !c.InsuranceReceivedAt && c.DocumentReceivedAt ? 'insurance' : 'document');
    try { el.querySelector('[data-sigprev]').innerHTML = (await import('/src/core/email-signature.js')).signaturePreviewBlock(signature); } catch { /* ohne */ }
    el.addEventListener('click', async (e) => {
        const p = e.target.closest('[data-purpose]')?.dataset.purpose;
        if (p) { pick(p); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'send') {
            const gs = await import('/src/core/google-sending.js');   // vom eigenen Google-Konto
            if (!gs.ensureGoogleSending()) return;
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = 'Sending…';
            try {
                const body = { action: 'email', id, to: el.querySelector('[data-to]').value.trim(), cc: el.querySelector('[data-cc]').value.trim(),
                               subject: el.querySelector('[data-subject]').value, body: el.querySelector('[data-body]').value, signature: !!signature };
                if (el.querySelector('[data-attach]').checked) { const built = await makePdf(d); body.pdf = pdfBase64(built.pdf); body.pdfName = built.name; }
                await post(body);
                notify.success(`Email sent to ${body.to}`);
                close();
                await onSent?.();
            } catch (err) {
                btn.disabled = false; btn.textContent = 'Send';
                if (gs.isGoogleSendingError(err.message)) gs.ensureGoogleSending('Your Google connection has expired or was removed — the email was not sent.');
                else notify.error(err.message);
            }
        }
    });
}
