/**
 * /modules/Settings/Patrons/Patrons.js — Menü „Patrons" (seit 09.10.2026, nur oberster Admin).
 * Förderer und Spender der Konzerte: Personen (aus der Excel-Mailingliste importiert), Spenden je Saison (Juli–Juni)
 * mit Stufe (Friend … Angel, überschreibbar), Dankesbriefe, Programmheft-Liste nach Stufen, Serienmail vom eigenen
 * Google-Konto mit Platzhaltern, Adressetiketten (Avery 5160, jsPDF) und CSV, Import weiterer Listen (.xlsx/.csv).
 * Server: api/patrons.php. Lebenszyklus: init() rendert bei jedem Besuch aus `state` neu. Optik: Patrons.css (wie Concerts).
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { renderSettings } from './PatronSettings.js';
import { renderChecks } from './PatronChecks.js';
import { formatClock, formatDay, parishNow } from '/src/core/parish-time.js';

const API = '/api/patrons.php';
const VIEWS = { patrons: ['💛', 'Patrons'], donations: ['💵', 'Donations'], program: ['📖', 'Program listing'], checks: ['📥', 'Checks'], settings: ['⚙️', 'Settings'] };
const LEVEL_TINTS = ['tint-gray', 'tint-blue', 'tint-purple', 'tint-amber', 'tint-green', 'tint-red'];
const LIST_ICON = { organ: '🎹', active: '⭐' };
const STATUS_TINT = { active: '', no_mail: 'is-warn', moved: 'is-warn', deceased: 'is-muted' };

const state = {
    view: 'patrons', archived: false, filter: 'active', flag: '', level: '', q: '', season: '', concertFilter: '',
    list: [], counts: { active: 0, archived: 0 }, seasons: [], summary: null, levels: [], statuses: {}, sources: {}, lists: {}, listFilter: '', purposes: {}, methods: {}, concerts: [],
    today: '', church: {}, root: null, donations: [], program: null, selected: new Set(),
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');
// Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM[:SS]', conNow()/patNow()/schNow() in PHP), kein Zeitpunkt
const fmtDateTime = (d) => (d ? [formatDay(String(d).slice(0, 10), 'weekday'), formatClock(String(d).slice(11, 16))].filter(Boolean).join(', ') : '');
const money = (n) => { const v = Number(n || 0); return '$' + (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })); };
const seasonLabel = (s) => String(s || '').replace('-', '/');
const levelOf = (key) => state.levels.find(l => l.key === key);
const levelTint = (key) => LEVEL_TINTS[Math.max(0, state.levels.findIndex(l => l.key === key))] || 'tint-gray';
const levelPill = (key, label) => (key ? `<span class="ip-pill ${levelTint(key)} pat-level">${esc(label || levelOf(key)?.label || key)}</span>` : '');
const chip = (kind, text) => `<span class="pat-chip is-${kind}">${esc(text)}</span>`;
const addressLine = (p) => [p.Address, [p.City, [p.State, p.Zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
const cityLine = (p) => [p.City, [p.State, p.Zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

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
    const root = document.getElementById('patrons-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#patSearch').value = state.q;
    root.querySelector('#patSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderCurrent(); });
    root.querySelector('#patLevel').addEventListener('change', (e) => { state.level = e.target.value; renderCurrent(); });
    root.querySelector('#patSeason').addEventListener('change', (e) => { state.season = e.target.value; load(); });
    const onFilterClick = (e) => {
        const lb = e.target.closest('[data-listfilter]');
        if (lb) { state.listFilter = state.listFilter === lb.dataset.listfilter ? '' : lb.dataset.listfilter; renderFilters(); renderTable(); return; }
        const b = e.target.closest('[data-filter], [data-flag]');
        if (!b) return;
        if (b.dataset.filter) { state.filter = b.dataset.filter; state.flag = ''; }
        else if (b.dataset.flag === '') { state.flag = ''; state.filter = 'active'; }
        else state.flag = state.flag === b.dataset.flag ? '' : b.dataset.flag;
        renderFilters(); renderTable();
    };
    root.querySelector('#patFilters').addEventListener('click', onFilterClick);
    root.querySelector('#patSummary').addEventListener('click', onFilterClick);
    root.querySelector('#patArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; state.selected.clear(); load(); });
    root.querySelector('#patAdd').addEventListener('click', () => openPatron(0));
    root.querySelector('#patAddGift').addEventListener('click', () => openQuickGift());
    root.querySelector('#patImport').addEventListener('click', () => openImport());
    root.querySelector('#patEmail').addEventListener('click', () => openCompose(targetRows()));
    root.querySelector('#patLabels').addEventListener('click', () => makeLabels(targetRows()));
    root.querySelector('#patCsv').addEventListener('click', () => {
        const rows = targetRows();
        window.open(`${API}?action=export&season=${encodeURIComponent(state.season)}&ids=${rows.map(p => p.id).join(',')}`, '_blank');
    });
    root.querySelector('#patSelInfo').addEventListener('click', (e) => { if (e.target.closest('[data-clear]')) { state.selected.clear(); renderTable(); } });
    root.querySelector('#patViews').addEventListener('click', (e) => {
        const v = e.target.closest('[data-view]')?.dataset.view;
        if (!v || v === state.view) return;
        state.view = v;
        load();
    });
    root.querySelector('#patTable').addEventListener('click', onTableClick);
    root.querySelector('#patTable').addEventListener('change', onTableChange);
    let openId = null;
    try { openId = sessionStorage.getItem('patrons.open'); sessionStorage.removeItem('patrons.open'); } catch { /* egal */ }
    if (openId) state.view = 'patrons';
    await load();
    if (openId) openPatron(Number(openId));
}

async function load() {
    const root = state.root;
    if (!root) return;
    renderViews();
    const v = state.view;
    const isList = v === 'patrons';
    root.querySelector('#patToolbar').hidden = v === 'settings' || v === 'checks';
    root.querySelector('#patChecks').hidden = v !== 'checks';
    root.querySelector('#patFilters').hidden = !isList;
    root.querySelector('#patSummary').hidden = !isList;
    root.querySelector('#patCard').hidden = v === 'settings' || v === 'checks';
    root.querySelector('#patSettings').hidden = v !== 'settings';
    root.querySelector('#patLevel').hidden = !isList;
    root.querySelector('#patSearch').hidden = v === 'program';
    for (const id of ['patEmail', 'patLabels', 'patCsv', 'patImport', 'patArchiveToggle', 'patAdd', 'patSelInfo']) root.querySelector('#' + id).hidden = !isList;
    root.querySelector('#patAddGift').hidden = v === 'program';
    if (v === 'settings') { renderSettings(root.querySelector('#patSettings'), { api, post }); return; }
    if (v === 'checks') {
        if (!state.statuses || !Object.keys(state.statuses).length) {   // Stammdaten fürs Personenfenster
            const l = await api(`action=list&season=${encodeURIComponent(state.season)}`).catch(() => null);
            if (l) Object.assign(state, { list: l.patrons || [], levels: l.levels, statuses: l.statuses, sources: l.sources, lists: l.lists || state.lists, purposes: l.purposes, methods: l.methods, concerts: l.concerts || [], today: l.today, church: l.church || {}, season: l.season, seasons: l.seasons });
        }
        renderChecks(root.querySelector('#patChecks'), { openPatron: (id) => openPatron(id) });
        return;
    }
    root.querySelector('#patTable').innerHTML = '<div class="pat-empty">Loading…</div>';
    try {
        if (isList) {
            const d = await api(`action=list${state.archived ? '&archived=1' : ''}&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { list: d.patrons || [], counts: d.counts, season: d.season, seasons: d.seasons, summary: d.summary, levels: d.levels, statuses: d.statuses, sources: d.sources, lists: d.lists || state.lists,
                                   purposes: d.purposes, methods: d.methods, concerts: d.concerts || [], today: d.today, church: d.church || {} });
            const sel = root.querySelector('#patLevel');
            sel.innerHTML = '<option value="">All levels</option>' + state.levels.map(l => `<option value="${l.key}" ${l.key === state.level ? 'selected' : ''}>${esc(l.label)}</option>`).join('') + `<option value="none" ${state.level === 'none' ? 'selected' : ''}>No gift this season</option>`;
        } else if (v === 'donations') {
            const d = await api(`action=donations&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { donations: d.donations || [], season: d.season, seasons: d.seasons, summary: d.summary, levels: d.levels, statuses: d.statuses, sources: d.sources, lists: d.lists || state.lists,
                                   purposes: d.purposes, methods: d.methods, concerts: d.concerts || [], today: d.today, church: d.church || {} });
        } else if (v === 'program') {
            const d = await api(`action=program&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { program: d, season: d.season, seasons: d.seasons, levels: d.levels, church: d.church || {} });
        }
        if (!state.statuses || !Object.keys(state.statuses).length) {   // Stammdaten für Fenster, falls zuerst Programm/Donations geöffnet wurde
            const l = await api(`action=list&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { levels: l.levels, statuses: l.statuses, sources: l.sources, lists: l.lists || state.lists, purposes: l.purposes, methods: l.methods, concerts: l.concerts || [], today: l.today, church: l.church || {} });
            if (!state.list.length) state.list = l.patrons || [];
        }
        renderSeasonSelect();
    } catch (e) {
        logger.error('[Patrons] load', e);
        root.querySelector('#patTable').innerHTML = `<div class="pat-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    renderFilters(); renderCurrent();
}

function renderSeasonSelect() {
    const sel = state.root.querySelector('#patSeason');
    const list = [...new Set([...(state.seasons || []), state.season].filter(Boolean))].sort().reverse();
    sel.innerHTML = list.map(s => `<option value="${s}" ${s === state.season ? 'selected' : ''}>Season ${seasonLabel(s)}</option>`).join('');
}

function renderViews() {
    state.root.querySelector('#patViews').innerHTML = Object.entries(VIEWS).map(([k, [icon, label]]) =>
        `<button type="button" role="tab" class="pat-tab${k === state.view ? ' active' : ''}" data-view="${k}" aria-selected="${k === state.view}"><span class="pat-tab-ic" aria-hidden="true">${icon}</span>${label}</button>`).join('');
}

function renderCurrent() {
    if (state.view === 'patrons') renderTable();
    else if (state.view === 'donations') renderDonations();
    else if (state.view === 'program') renderProgram();
}

// ------------------------------------------------------------ Liste

const isActive = (p) => p.Status === 'active';
const FLAGS = {
    donors: { label: 'Gave this season', icon: '💵', tint: 'tint-green', test: (p) => Number(p.SeasonTotal) > 0 },
    unthanked: { label: 'Thank-you outstanding', icon: '✉️', tint: 'tint-amber', test: (p) => Number(p.Unthanked) > 0 },
    new: { label: 'New this season', icon: '🌱', tint: 'tint-purple', test: (p) => !!p.FirstGift && seasonOfDay(p.FirstGift) === state.season },
    tocheck: { label: 'To check', icon: '⚠️', tint: 'tint-amber', test: (p) => String(p.CheckNote || '').trim() !== '' },
};
function seasonOfDay(d) { if (!d) return ''; const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); const s = m >= 7 ? y : y - 1; return `${s}-${String(s + 1).slice(2)}`; }

function renderSummary() {
    const box = state.root.querySelector('#patSummary');
    box.hidden = state.view !== 'patrons' || state.archived;
    if (box.hidden) return;
    const s = state.summary || {};
    const withMail = state.list.filter(p => isActive(p) && p.Email).length;
    const unthankedRows = state.list.filter(FLAGS.unthanked.test);
    const tiles = [
        { key: '', icon: '💛', tint: 'tint-purple', label: 'Patrons', value: String(state.list.filter(isActive).length), sub: `${withMail} with email`, n: state.list.length },
        { key: 'donors', icon: '💵', tint: 'tint-green', label: `Gifts ${seasonLabel(state.season)}`, value: money(s.total || 0), sub: s.gifts ? `${s.gifts} gift${s.gifts === 1 ? '' : 's'} from ${s.patrons} patron${s.patrons === 1 ? '' : 's'}` : 'No gifts recorded yet', n: s.gifts || 0 },
        { key: 'unthanked', icon: '✉️', tint: 'tint-amber', label: 'Thank-you outstanding', value: String(unthankedRows.length), sub: unthankedRows.length ? unthankedRows.map(p => p.Name).slice(0, 2).join(', ') + (unthankedRows.length > 2 ? ', …' : '') : 'All thanked', n: unthankedRows.length },
        { key: 'new', icon: '🌱', tint: 'tint-blue', label: 'New this season', value: String(s.new || 0), sub: s.new ? 'first-time donors' : 'No first-time donors yet', n: s.new || 0 },
        (() => { const rows = state.list.filter(FLAGS.tocheck.test); return { key: 'tocheck', icon: '⚠️', tint: 'tint-amber', label: 'To check', value: String(rows.length), sub: rows.length ? 'typos, doubles, open questions' : 'Nothing to check', n: rows.length }; })(),
    ];
    box.innerHTML = tiles.map(t => `<button type="button" class="ip-summary-card pat-tile${t.key && state.flag === t.key ? ' active' : ''}${!t.n ? ' is-zero' : ''}" data-flag="${t.key}" title="${t.key ? 'Show only these patrons' : 'Show active patrons'}">
        <span class="ip-icon-chip ${t.tint}">${t.icon}</span>
        <span class="ip-summary-text"><span class="ip-summary-label">${esc(t.label)}</span><span class="ip-summary-value">${esc(t.value)}</span><span class="pat-sub pat-tile-sub">${esc(t.sub)}</span></span></button>`).join('');
}

function renderFilters() {
    const root = state.root;
    const t = root.querySelector('#patArchiveToggle');
    t.classList.toggle('active', state.archived);
    t.textContent = state.archived ? `← Active (${state.counts.active})` : `🗄 Archive (${state.counts.archived})`;
    const f = FLAGS[state.flag];
    const act = state.list.filter(isActive).length;
    root.querySelector('#patFilters').innerHTML = [['active', `Active (${act})`], ['inactive', `Inactive (${state.list.length - act})`], ['all', `All (${state.list.length})`]]
        .map(([k, l]) => `<button type="button" class="filter-btn${state.filter === k && !f ? ' active' : ''}" data-filter="${k}">${esc(l)}</button>`).join('')
        + (f ? `<button type="button" class="filter-btn active pat-flag-btn" data-flag="" title="Clear this filter">${f.icon} ${esc(f.label)} <span aria-hidden="true">✕</span></button>` : '')
        // Listen (z. B. Organ donations): zusätzlicher Filter, an/aus
        + Object.entries(state.lists || {}).map(([k, l]) => `<button type="button" class="filter-btn${state.listFilter === k ? ' active' : ''}" data-listfilter="${esc(k)}" title="Only people on this list">${LIST_ICON[k] || '📋'} ${esc(l)} (${state.list.filter(p => inList(p, k)).length})</button>`).join('');
    renderSummary();
}

const inList = (p, k) => String(p.Lists || '').split(',').includes(k);

function visiblePatrons() {
    const flag = FLAGS[state.flag];
    return state.list.filter(p => {
        if (state.listFilter && !inList(p, state.listFilter)) return false;
        if (flag) { if (!flag.test(p)) return false; }
        else {
            if (state.filter === 'active' && !isActive(p)) return false;
            if (state.filter === 'inactive' && isActive(p)) return false;
        }
        if (state.level === 'none') { if (Number(p.SeasonTotal) > 0) return false; }
        else if (state.level && p.level !== state.level) return false;
        if (state.q && ![p.FirstName, p.LastName, p.DisplayName, p.Email, p.Phone, p.City, p.Relationship, p.UserName].join(' ').toLowerCase().includes(state.q)) return false;
        return true;
    });
}

/** Ziel der Werkzeuge: markierte Personen, sonst alle sichtbaren. */
function targetRows() {
    const vis = visiblePatrons();
    return state.selected.size ? vis.filter(p => state.selected.has(p.id)) : vis;
}

function renderTable() {
    const box = state.root.querySelector('#patTable');
    const rows = visiblePatrons();
    const vis = new Set(rows.map(p => p.id));
    for (const id of [...state.selected]) if (!vis.has(id)) state.selected.delete(id);
    const info = state.root.querySelector('#patSelInfo');
    info.hidden = !state.selected.size;
    info.innerHTML = state.selected.size ? `${state.selected.size} selected <button type="button" class="pat-link" data-clear>clear</button>` : '';
    const n = state.selected.size || rows.length;
    state.root.querySelector('#patEmail').textContent = `✉ Email (${n})`;
    state.root.querySelector('#patLabels').textContent = `🏷 Labels (${n})`;
    if (!rows.length) { box.innerHTML = `<div class="pat-empty">${state.archived ? 'No archived patrons.' : state.list.length ? 'No patrons match this filter.' : 'No patrons yet — import your mailing list with “⬆ Import” or add one with “+ New patron”.'}</div>`; return; }
    const allSel = rows.every(p => state.selected.has(p.id));
    box.innerHTML = `<table class="data-table pat-table"><thead><tr>
        <th class="pat-chk"><input type="checkbox" data-selall ${allSel ? 'checked' : ''} title="Select all shown"></th>
        <th>Patron</th><th>Contact</th><th>Address</th><th class="pat-money">Season ${esc(seasonLabel(state.season))}</th><th>Level</th><th class="pat-money">Lifetime</th><th>Thank-you</th></tr></thead><tbody>
        ${rows.map(p => `<tr data-id="${p.id}" class="pat-row${state.selected.has(p.id) ? ' is-selected' : ''}${isActive(p) ? '' : ' is-inactive'}">
            <td class="pat-chk"><input type="checkbox" data-sel="${p.id}" ${state.selected.has(p.id) ? 'checked' : ''}></td>
            <td><div class="pat-name">${esc(p.Name)}${p.Anonymous == 1 ? ' <span class="pat-sub" title="Not named in the program">🕶</span>' : ''}</div>
                <div class="pat-sub">${[p.DisplayName && p.DisplayName !== p.Name ? `listed as “${esc(p.DisplayName)}”` : '', esc(p.Relationship || ''), p.UserName ? `<span class="pat-chip is-ok" title="Also in the user list">🎵 ${esc(p.UserName)}</span>` : '', p.HouseholdName ? `<span class="pat-chip" title="Household">🏠 ${esc(p.HouseholdName)}</span>` : '', !isActive(p) ? chip(STATUS_TINT[p.Status] ? STATUS_TINT[p.Status].slice(3) : 'muted', state.statuses[p.Status] || p.Status) : ''].filter(Boolean).join(' · ')}</div></td>
            <td>${p.Email ? `<div>${esc(p.Email)}</div>` : ''}${p.Phone ? `<div class="pat-sub">${esc(p.Phone)}</div>` : ''}${!p.Email && !p.Phone ? '<span class="pat-sub">—</span>' : ''}</td>
            <td>${p.Address ? `<div>${esc(p.Address)}</div><div class="pat-sub">${esc(cityLine(p))}</div>` : (cityLine(p) ? `<div class="pat-sub">${esc(cityLine(p))}</div>` : '<span class="pat-sub">—</span>')}</td>
            <td class="pat-money">${Number(p.SeasonTotal) > 0 ? `<strong>${money(p.SeasonTotal)}</strong>` : '<span class="pat-sub">—</span>'}</td>
            <td>${levelPill(p.level, p.levelLabel)}${p.levelOverride ? ' <span class="pat-sub" title="Level set by hand">✎</span>' : ''}</td>
            <td class="pat-money">${Number(p.Lifetime) > 0 ? `${money(p.Lifetime)}<div class="pat-sub">${p.GiftCount} gift${p.GiftCount == 1 ? '' : 's'} · last ${esc(fmtDate(p.LastGift))}</div>` : '<span class="pat-sub">—</span>'}</td>
            <td>${Number(p.Unthanked) > 0 ? chip('warn', `${p.Unthanked} open`) : (Number(p.GiftCount) > 0 ? chip('ok', '✓') : '')}</td></tr>`).join('')}</tbody></table>`;
}

function onTableClick(e) {
    if (e.target.closest('input[type="checkbox"]')) return;
    if (state.view === 'patrons') {
        const tr = e.target.closest('tr[data-id]');
        if (tr) openPatron(Number(tr.dataset.id));
    } else if (state.view === 'donations') {
        const b = e.target.closest('[data-gift]');
        if (b) { const d = state.donations.find(x => String(x.id) === b.dataset.gift); if (d) openGift(d.PatronID, d, () => load()); return; }
        const tr = e.target.closest('tr[data-patron]');
        if (tr) openPatron(Number(tr.dataset.patron));
    } else if (state.view === 'program') {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'copy') copyProgram();
        if (act === 'print') printProgram();
        if (act === 'settings') { state.view = 'settings'; load(); }
    }
}

function onTableChange(e) {
    const t = e.target;
    if (t.matches('[data-selall]')) { const rows = visiblePatrons(); rows.forEach(p => (t.checked ? state.selected.add(p.id) : state.selected.delete(p.id))); renderTable(); return; }
    if (t.matches('[data-sel]')) { const id = Number(t.dataset.sel); t.checked ? state.selected.add(id) : state.selected.delete(id); renderTable(); return; }
    if (t.matches('[data-thanked]')) {
        post({ action: 'thanked', ids: [Number(t.dataset.thanked)], thanked: t.checked }).then(() => { const d = state.donations.find(x => String(x.id) === t.dataset.thanked); if (d) d.ThankedAt = t.checked ? `${parishNow().day} ${parishNow().time}:00` : null; renderDonations(); }).catch(err => notify.error(err.message));
        return;
    }
    if (t.matches('[data-concert-filter]')) { state.concertFilter = t.value; renderDonations(); }
}

// ------------------------------------------------------------ Spenden der Saison

function renderDonations() {
    const box = state.root.querySelector('#patTable');
    const concertIds = new Set(state.donations.map(d => d.ConcertID).filter(Boolean));
    const rows = state.donations.filter(d => {
        if (state.concertFilter === 'none' && d.ConcertID) return false;
        if (state.concertFilter && state.concertFilter !== 'none' && String(d.ConcertID) !== state.concertFilter) return false;
        if (state.q && ![d.Name, d.Reference, d.Note, d.ConcertTitle].join(' ').toLowerCase().includes(state.q)) return false;
        return true;
    });
    const total = rows.reduce((n, d) => n + Number(d.Amount), 0);
    const byPurpose = {};
    rows.forEach(d => { byPurpose[d.Purpose] = (byPurpose[d.Purpose] || 0) + Number(d.Amount); });
    const head = `<div class="pat-don-head">
        <div class="pat-don-sum"><strong>${money(total)}</strong> in ${rows.length} gift${rows.length === 1 ? '' : 's'} · ${Object.entries(byPurpose).map(([k, v]) => `${esc(state.purposes[k] || k)} ${money(v)}`).join(' · ') || 'nothing yet'}</div>
        <select class="field-select" data-concert-filter><option value="">All purposes / concerts</option><option value="none" ${state.concertFilter === 'none' ? 'selected' : ''}>Not tied to a concert</option>
            ${state.concerts.filter(c => concertIds.has(c.id) || concertIds.has(String(c.id))).map(c => `<option value="${c.id}" ${state.concertFilter === String(c.id) ? 'selected' : ''}>${esc(c.Title)} (${esc(c.OrgName)})</option>`).join('')}</select></div>`;
    if (!rows.length) { box.innerHTML = head + `<div class="pat-empty">No gifts recorded for ${esc(seasonLabel(state.season))}. Add one with “+ Gift” or from a patron’s window.</div>`; return; }
    box.innerHTML = head + `<table class="data-table pat-table"><thead><tr><th>Date</th><th>Patron</th><th class="pat-money">Amount</th><th>Purpose</th><th>Method · ref.</th><th>Note</th><th>Thanked</th><th></th></tr></thead><tbody>
        ${rows.map(d => `<tr data-patron="${d.PatronID}" class="pat-row">
            <td>${esc(fmtDate(d.GiftDate))}</td>
            <td><div class="pat-name">${esc(d.Name)}</div>${d.Email ? `<div class="pat-sub">${esc(d.Email)}</div>` : ''}</td>
            <td class="pat-money"><strong>${money(d.Amount)}</strong>${d.InKind == 1 ? '<div class="pat-sub">in kind</div>' : ''}</td>
            <td>${esc(state.purposes[d.Purpose] || d.Purpose)}${d.ConcertTitle ? `<div class="pat-sub">${esc(d.ConcertTitle)}</div>` : ''}</td>
            <td>${esc(state.methods[d.Method] || d.Method)}${d.Reference ? `<div class="pat-sub">#${esc(d.Reference)}</div>` : ''}</td>
            <td class="pat-sub">${esc(d.Note || '')}</td>
            <td><label class="pat-check" title="${d.ThankedAt ? 'Thanked ' + esc(fmtDateTime(d.ThankedAt)) : 'Mark as thanked'}"><input type="checkbox" data-thanked="${d.id}" ${d.ThankedAt ? 'checked' : ''}> ${d.ThankedAt ? esc(fmtDate(d.ThankedAt)) : '<span class="pat-sub">open</span>'}</label></td>
            <td><button type="button" class="pat-icon-btn" data-gift="${d.id}" title="Edit gift">✎</button></td></tr>`).join('')}</tbody></table>`;
}

// ------------------------------------------------------------ Programmheft

function programText() {
    const P = state.program; if (!P) return '';
    const lines = [P.program.headingText, '', P.program.introText, ''];
    for (const g of P.groups) {
        lines.push(`${g.label.toUpperCase()}${P.program.showCounts ? ` (${g.names.length})` : ''}`);
        lines.push(g.names.map(n => n.name).join('\n'));
        lines.push('');
    }
    if (P.anonymous) lines.push(`${P.program.anonymousLabel}${P.anonymous > 1 ? ` (${P.anonymous})` : ''}`);
    return lines.join('\n').trim();
}

function renderProgram() {
    const box = state.root.querySelector('#patTable');
    const P = state.program;
    if (!P) { box.innerHTML = '<div class="pat-empty">Loading…</div>'; return; }
    const count = P.groups.reduce((n, g) => n + g.names.length, 0) + P.anonymous;
    box.innerHTML = `<div class="pat-prog">
        <div class="pat-prog-tools">
            <div class="pat-sub">${count} patron${count === 1 ? '' : 's'} listed for ${esc(seasonLabel(P.season))}${P.below.length ? ` · ${P.below.length} below the first level (not shown)` : ''} · names come from “Listing name”, order by level then last name</div>
            <div class="pat-prog-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="settings">✎ Text &amp; levels</button><button type="button" class="btn btn-secondary btn-sm" data-act="copy">⎘ Copy text</button><button type="button" class="btn btn-primary btn-sm" data-act="print">🖨 Print / PDF</button></div>
        </div>
        <div class="pat-prog-sheet">
            <h2>${esc(P.program.headingText)}</h2>
            <p class="pat-prog-intro">${esc(P.program.introText)}</p>
            ${count ? '' : `<p class="pat-sub">No gifts recorded for this season yet.</p>`}
            <div class="pat-prog-cols">
            ${P.groups.map(g => `<section class="pat-prog-group"><h3>${esc(g.label)}${P.program.showCounts ? ` <span class="pat-sub">(${g.names.length})</span>` : ''}<span class="pat-sub pat-prog-min">${g.min > 0 ? `${money(g.min)}+` : ''}</span></h3>
                <ul>${g.names.map(n => `<li title="${money(n.total)}">${esc(n.name)}</li>`).join('')}</ul></section>`).join('')}
            ${P.anonymous ? `<section class="pat-prog-group"><h3>${esc(P.program.anonymousLabel)}</h3><ul><li>${P.anonymous} gift${P.anonymous === 1 ? '' : 's'} given anonymously</li></ul></section>` : ''}
            </div>
        </div></div>`;
}

async function copyProgram() {
    try { await navigator.clipboard.writeText(programText()); notify.success('Program text copied'); }
    catch { notify.error('Could not copy — select the text and copy it by hand'); }
}

function printProgram() {
    const P = state.program; if (!P) return;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(P.program.headingText)}</title>
    <style>body{font-family:Georgia,'Times New Roman',serif;color:#111;margin:48px 56px}h1{font-size:20pt;font-weight:600;text-align:center;margin:0 0 6px;letter-spacing:.02em}p.intro{text-align:center;font-style:italic;font-size:10.5pt;margin:0 0 22px}
    .cols{columns:2;column-gap:36px}section{break-inside:avoid;margin:0 0 14px}h2{font-size:11pt;letter-spacing:.14em;text-transform:uppercase;margin:0 0 4px;border-bottom:1px solid #999;padding-bottom:2px}
    ul{list-style:none;margin:0;padding:0;font-size:10.5pt;line-height:1.45}.foot{margin-top:28px;font-size:8.5pt;color:#666;text-align:center}@page{margin:18mm}</style></head><body>
    <h1>${esc(P.program.headingText)}</h1><p class="intro">${esc(P.program.introText)}</p><div class="cols">
    ${P.groups.map(g => `<section><h2>${esc(g.label)}</h2><ul>${g.names.map(n => `<li>${esc(n.name)}</li>`).join('')}</ul></section>`).join('')}
    ${P.anonymous ? `<section><h2>${esc(P.program.anonymousLabel)}</h2><ul><li>${P.anonymous} gift${P.anonymous === 1 ? '' : 's'}</li></ul></section>` : ''}</div>
    <div class="foot">${esc(state.church.church || '')} · Season ${esc(seasonLabel(P.season))}</div></body></html>`;
    printHtml(html);
}

function printHtml(html) {
    const fr = document.createElement('iframe');
    fr.setAttribute('aria-hidden', 'true');
    fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(fr);
    const doc = fr.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    const go = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch { /* egal */ } setTimeout(() => fr.remove(), 60000); };
    if (doc.readyState === 'complete') setTimeout(go, 150); else fr.onload = () => setTimeout(go, 150);
}

// ============================================================
// FENSTER
// ============================================================

function openModal(html, cls) {
    const el = document.createElement('div');
    el.className = `mm-modal pat-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

const opt = (map, cur, blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') + Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');

/** Personen-Fenster: Kontakt (Autosave), Spenden, Saison-Stufen, Verlauf. id 0 = neu (erst Formular, dann Fenster). */
async function openPatron(id) {
    if (!id) { openNewPatron(); return; }
    let d;
    try { d = await api(`action=get&id=${id}&season=${encodeURIComponent(state.season)}`); } catch (e) { notify.error(e.message); return; }
    let p = d.patron;
    const field = (k, label, type = 'text', extra = '') => `<label class="pat-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${esc(p[k] || '')}" autocomplete="off" ${extra}></label>`;
    const sec = (title, sub = '', attr = '') => `<div class="pat-sec-hd"><h4>${title}</h4><span class="pat-sub" ${attr}>${sub}</span></div>`;
    const { el, close } = openModal(`
        <div class="pat-hd">
            <div class="pat-hd-main"><div class="pat-title" data-title>${esc(p.Name)}</div><div class="pat-sub" data-subtitle></div></div>
            <div class="pat-hd-actions">
                <label class="pat-deceased" title="Deceased — no mailings, no address labels"><input type="checkbox" data-deceased ${p.Status === 'deceased' ? 'checked' : ''}> ✝ Deceased</label>
                <label class="pat-status-wrap"><span>Status</span><select class="field-select pat-status" data-f="Status">${opt(state.statuses, p.Status)}</select></label>
                <span class="pat-hd-sep"></span>
                <button type="button" class="btn btn-secondary pat-hd-btn" data-act="gift">+ Gift</button>
                <button type="button" class="btn btn-primary pat-hd-btn" data-act="email" ${p.Email ? '' : 'disabled title="No email address"'}>✉ Email</button>
                <button type="button" class="pat-x" data-act="close" aria-label="Close" title="Close (Esc)">×</button>
            </div>
        </div>
        <div class="pat-body">
            <div class="pat-main">
                <section class="pat-sec pat-check" ${String(p.CheckNote || '').trim() ? '' : 'hidden'} style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:10px 12px;">
                    <div class="pat-sec-hd"><h4>⚠️ To check</h4><button type="button" class="btn ghost" data-act="checked" title="Mark as checked — removes the note">✓ Checked</button></div>
                    <textarea class="field-input" data-f="CheckNote" rows="3" style="width:100%;">${esc(p.CheckNote || '')}</textarea>
                </section>
                <section class="pat-sec">
                    ${sec('Contact', 'Changes are saved as you go')}
                    <div class="pat-grid-2">
                        ${field('FirstName', 'First name(s)', 'text', 'placeholder="e.g. Rob & Lisa"')}${field('LastName', 'Last name')}
                        ${field('Email', 'Email', 'email')}${field('Phone', 'Phone', 'tel')}
                        <label class="pat-field pat-wide"><span>Street address</span><input type="text" class="field-input" data-f="Address" value="${esc(p.Address || '')}" autocomplete="off"></label>
                        <div class="pat-field pat-wide"><span>City · State · Zip</span><div class="pat-csz"><input type="text" class="field-input" data-f="City" value="${esc(p.City || '')}" placeholder="City" autocomplete="off"><input type="text" class="field-input" data-f="State" value="${esc(p.State || '')}" placeholder="CA" maxlength="2" autocomplete="off"><input type="text" class="field-input" data-f="Zip" value="${esc(p.Zip || '')}" placeholder="Zip" autocomplete="off"></div></div>
                        <label class="pat-field"><span>How we know them</span><select class="field-select" data-f="Source">${opt(state.sources, p.Source)}</select></label>
                        ${field('Relationship', 'Relationship / note', 'text', 'placeholder="e.g. Nicholas’s mom"')}
                        ${Object.keys(state.lists || {}).length ? `<div class="pat-field"><span>Lists</span><div>${Object.entries(state.lists).map(([k, l]) => `<label style="display:inline-flex;gap:6px;align-items:center;margin-right:12px;"><input type="checkbox" data-list="${esc(k)}" ${inList(p, k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div></div>` : ''}
                        <label class="pat-field"><span>Also in the user list</span><div class="pat-userlink" data-userlink>${p.UserName ? `<span class="pat-chip is-ok">🎵 ${esc(p.UserName)}</span> <button type="button" class="pat-link" data-act="unlink">unlink</button>` : '<span class="pat-sub">Not linked</span>'}</div></label>
                    </div>
                </section>
                <section class="pat-sec">
                    ${sec('🏠 Household', 'People who give together — one line in the program, one letter')}
                    <div data-household></div>
                </section>
                <section class="pat-sec">
                    ${sec('Program listing', 'How the name appears in the concert program')}
                    <div class="pat-grid-2">
                        <label class="pat-field"><span>Listing name</span><input type="text" class="field-input" data-f="DisplayName" value="${esc(p.DisplayName || '')}" placeholder="${esc(p.Name)}" autocomplete="off"></label>
                        <label class="pat-field"><span>&nbsp;</span><label class="pat-check"><input type="checkbox" data-f="Anonymous" ${p.Anonymous == 1 ? 'checked' : ''}> Do not name in the program (anonymous)</label></label>
                    </div>
                </section>
                <section class="pat-sec">
                    ${sec('Gifts', '', 'data-giftsum')}
                    <div data-gifts></div>
                </section>
                <section class="pat-sec">
                    ${sec('Private notes')}
                    <textarea class="field-input pat-notes" rows="3" data-f="Notes" placeholder="Anything worth remembering…">${esc(p.Notes || '')}</textarea>
                </section>
            </div>
            <aside class="pat-side">
                <section class="pat-sec">
                    ${sec('Level by season', 'From the season’s total; set by hand if needed')}
                    <div data-seasons></div>
                </section>
                <section class="pat-sec">
                    ${sec('Activity')}
                    <div class="pat-log-add"><input type="text" class="field-input" data-note placeholder="Add a note (phone call, letter…)"><button type="button" class="btn btn-secondary btn-sm" data-act="note">Add</button></div>
                    <div class="pat-log" data-log></div>
                </section>
            </aside>
        </div>
        <div class="pat-ft">
            <button type="button" class="btn btn-secondary" data-act="archive">${p.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button>
            <button type="button" class="btn btn-secondary" data-act="merge" title="This record is a duplicate — move its gifts into another patron">⇄ Merge into…</button>
            <button type="button" class="btn btn-danger" data-act="delete">Delete</button>
            <span class="pat-ft-hint pat-sub">Added ${esc(fmtDate(p.created_at))}${p.created_by ? ` by ${esc(p.created_by)}` : ''}</span>
        </div>`, 'pat-detail');

    const drawHead = () => {
        el.querySelector('[data-title]').textContent = p.Name;
        el.querySelector('[data-subtitle]').innerHTML = [p.Email ? esc(p.Email) : '', p.Phone ? esc(p.Phone) : '', addressLine(p) ? esc(addressLine(p)) : ''].filter(Boolean).join(' · ') || 'No contact details yet';
        el.querySelector('[data-act="email"]').disabled = !p.Email;
    };
    const drawGifts = () => {
        const rows = d.donations;
        el.querySelector('[data-giftsum]').textContent = rows.length ? `${rows.length} gift${rows.length === 1 ? '' : 's'} · ${money(d.lifetime)} lifetime` : 'No gifts recorded yet';
        el.querySelector('[data-gifts]').innerHTML = rows.length ? `<table class="data-table pat-table pat-gifts"><thead><tr><th>Date</th><th class="pat-money">Amount</th><th>Purpose</th><th>Method · ref.</th><th>Thanked</th><th></th></tr></thead><tbody>
            ${rows.map(g => `<tr data-gift="${g.id}"><td>${esc(fmtDate(g.GiftDate))}<div class="pat-sub">${esc(seasonLabel(g.Season))}</div></td><td class="pat-money"><strong>${money(g.Amount)}</strong>${g.InKind == 1 ? '<div class="pat-sub">in kind</div>' : ''}</td>
                <td>${esc(state.purposes[g.Purpose] || g.Purpose)}${g.ConcertTitle ? `<div class="pat-sub">${esc(g.ConcertTitle)}</div>` : ''}${g.Note ? `<div class="pat-sub">${esc(g.Note)}</div>` : ''}</td>
                <td>${esc(state.methods[g.Method] || g.Method)}${g.Reference ? `<div class="pat-sub">#${esc(g.Reference)}</div>` : ''}</td>
                <td><label class="pat-check"><input type="checkbox" data-gthanked="${g.id}" ${g.ThankedAt ? 'checked' : ''}> ${g.ThankedAt ? esc(fmtDate(g.ThankedAt)) : '<span class="pat-sub">open</span>'}</label></td>
                <td><button type="button" class="pat-icon-btn" data-gedit="${g.id}" title="Edit">✎</button></td></tr>`).join('')}</tbody></table>`
            : `<div class="pat-muted">Record checks and online gifts here — the season total sets the level. <button type="button" class="pat-link" data-act="gift">Add the first gift</button></div>`;
    };
    const drawSeasons = () => {
        el.querySelector('[data-seasons]').innerHTML = d.seasons.length ? d.seasons.map(s => `<div class="pat-season-row">
            <div><div class="pat-name">${esc(s.label)}</div><div class="pat-sub">${s.total > 0 ? money(s.total) : 'no gift'}</div></div>
            <div class="pat-season-lv">${levelPill(s.level, s.levelLabel) || '<span class="pat-sub">—</span>'}
                <select class="field-select" data-override="${s.season}" title="Set the level by hand">${`<option value="">auto${s.levelAuto ? ` (${esc(levelOf(s.levelAuto)?.label || s.levelAuto)})` : ''}</option>` + state.levels.map(l => `<option value="${l.key}" ${l.key === s.levelOverride ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}</select></div></div>`).join('') : '<div class="pat-muted">No seasons yet.</div>';
    };
    const drawHousehold = () => {
        const h = d.household;
        const box = el.querySelector('[data-household]');
        if (!box) return;
        const others = state.list.filter(x => String(x.id) !== String(id));
        const picker = `<input type="text" class="field-input" list="patHhList" data-hh-join placeholder="${h ? 'Add someone to this household…' : 'Same household as… (type a name)'}" autocomplete="off">
            <datalist id="patHhList">${others.map(x => `<option value="${esc(x.Name)} · #${x.id}">${esc([x.Email, cityLine(x)].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>`;
        box.innerHTML = h ? `
            <div class="pat-grid-2">
                <label class="pat-field pat-wide"><span>Household name (program, letters)</span><input type="text" class="field-input" data-hh-name value="${esc(h.Name)}"></label>
            </div>
            <div style="margin:6px 0;">${h.members.map(m => `<div class="pat-season-row"><div><div class="pat-name">${String(m.id) === String(id) ? esc(m.Name) + ' <span class="pat-sub">(this person)</span>' : `<button type="button" class="pat-link" data-hh-open="${m.id}">${esc(m.Name)}</button>`}</div><div class="pat-sub">${esc(m.Email || '')}</div></div><div class="pat-sub">${money(m.Lifetime)} lifetime</div></div>`).join('')}</div>
            <div class="pat-sub" style="margin-bottom:6px;">Together this season: <strong>${money(h.seasonTotal)}</strong> · lifetime ${money(h.lifetime)}</div>
            ${picker}
            <div style="margin-top:6px;"><button type="button" class="pat-link" data-act="hh-leave">Remove this person from the household</button></div>`
            : `<div class="pat-muted" style="margin-bottom:6px;">Not in a household.</div>${picker}`;
    };
    const drawLog = () => {
        const ICON = { note: '📝', email: '✉️' };
        el.querySelector('[data-log]').innerHTML = d.activity.length ? d.activity.map(a => `<div class="pat-log-item"><span class="pat-log-ic">${ICON[a.Kind] || '•'}</span><div><div class="pat-log-meta">${esc(fmtDateTime(a.created_at))}${a.created_by ? ` · ${esc(a.created_by)}` : ''}</div>${a.Subject ? `<div class="pat-name">${esc(a.Subject)}</div>` : ''}${a.Body ? `<div class="pat-log-body">${esc(a.Body)}</div>` : ''}</div></div>`).join('') : '<div class="pat-muted">Nothing yet.</div>';
    };
    const reload = async () => {
        try { d = await api(`action=get&id=${id}&season=${encodeURIComponent(state.season)}`); p = d.patron; drawHead(); drawGifts(); drawSeasons(); drawLog(); drawHousehold(); } catch (e) { notify.error(e.message); }
    };
    drawHead(); drawGifts(); drawSeasons(); drawLog(); drawHousehold();

    // Autosave je Feld
    let dirty = false;
    el.addEventListener('change', async (e) => {
        const t = e.target;
        if (t.dataset.hhJoin !== undefined) {
            const m = /#(\d+)\s*$/.exec(t.value);
            if (!m) return;
            try { await post({ action: 'household_join', id, otherId: Number(m[1]) }); dirty = true; t.value = ''; await reload(); notify.success('Household updated'); }
            catch (err) { notify.error(err.message); }
            return;
        }
        if (t.dataset.hhName !== undefined) {
            try { await post({ action: 'household_rename', householdId: d.household?.id, name: t.value.trim() }); dirty = true; await reload(); }
            catch (err) { notify.error(err.message); }
            return;
        }
        if (t.dataset.deceased !== undefined) {
            const v = t.checked ? 'deceased' : 'active';
            try { const r = await post({ action: 'save', id, patron: { Status: v } }); p = r.patron; d.patron = p; drawHead(); dirty = true; const s = el.querySelector('.pat-status'); if (s) s.value = p.Status; }
            catch (err) { notify.error(err.message); t.checked = !t.checked; }
            return;
        }
        if (t.dataset.list) {
            const keys = new Set(String(p.Lists || '').split(',').filter(Boolean));
            if (t.checked) keys.add(t.dataset.list); else keys.delete(t.dataset.list);
            try { const r = await post({ action: 'save', id, patron: { Lists: [...keys].join(',') } }); p = r.patron; d.patron = p; dirty = true; }
            catch (err) { notify.error(err.message); t.checked = !t.checked; }
            return;
        }
        if (t.dataset.f) {
            const k = t.dataset.f;
            const v = t.type === 'checkbox' ? (t.checked ? 1 : 0) : t.value.trim();
            try { const r = await post({ action: 'save', id, patron: { [k]: v } }); p = r.patron; d.patron = p; drawHead(); dirty = true; if (k === 'Status') { const c = el.querySelector('[data-deceased]'); if (c) c.checked = p.Status === 'deceased'; } }
            catch (err) { notify.error(err.message); t.value = p[k] || ''; }
            return;
        }
        if (t.dataset.override !== undefined) {
            try { await post({ action: 'level_override', id, season: t.dataset.override, level: t.value }); dirty = true; await reload(); } catch (err) { notify.error(err.message); }
            return;
        }
        if (t.dataset.gthanked) {
            try { await post({ action: 'thanked', ids: [Number(t.dataset.gthanked)], thanked: t.checked }); dirty = true; await reload(); } catch (err) { notify.error(err.message); }
        }
    });
    el.addEventListener('click', async (e) => {
        const hhOpen = e.target.closest('[data-hh-open]')?.dataset.hhOpen;
        if (hhOpen) { close(); openPatron(Number(hhOpen)); return; }
        const gedit = e.target.closest('[data-gedit]')?.dataset.gedit;
        if (gedit) { const g = d.donations.find(x => String(x.id) === gedit); if (g) openGift(id, g, async () => { dirty = true; await reload(); }); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'close') close();
        if (act === 'hh-leave') {
            try { await post({ action: 'household_leave', id }); dirty = true; await reload(); notify.success('Removed from the household'); } catch (err) { notify.error(err.message); }
        }
        if (act === 'checked') {
            try { const r = await post({ action: 'save', id, patron: { CheckNote: '' } }); p = r.patron; d.patron = p; dirty = true; el.querySelector('.pat-check').hidden = true; notify.success('Marked as checked'); }
            catch (err) { notify.error(err.message); }
        }
        if (act === 'gift') openGift(id, null, async () => { dirty = true; await reload(); });
        if (act === 'email') openCompose([p], { single: true, onSent: async () => { dirty = true; await reload(); } });
        if (act === 'unlink') { try { await post({ action: 'save', id, patron: { UserID: 0 } }); p.UserName = ''; el.querySelector('[data-userlink]').innerHTML = '<span class="pat-sub">Not linked</span>'; dirty = true; } catch (err) { notify.error(err.message); } }
        if (act === 'note') {
            const inp = el.querySelector('[data-note]'); const text = inp.value.trim(); if (!text) return;
            try { await post({ action: 'note', id, text }); inp.value = ''; await reload(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'archive', id, archived: p.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'merge') openMerge(p, async () => { close(); await load(); });
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete patron', message: `Delete ${p.Name} with ${d.donations.length} recorded gift${d.donations.length === 1 ? '' : 's'}? This cannot be undone. (Archiving keeps the history.)`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'delete', id }); close(); notify.success('Deleted'); await load(); } catch (err) { notify.error(err.message); }
        }
    });
    // Nach dem Schließen (Knopf oder Esc) die Liste auffrischen, wenn etwas geändert wurde
    const obs = new MutationObserver(() => { if (!document.body.contains(el)) { obs.disconnect(); if (dirty) load(); } });
    obs.observe(document.body, { childList: true });
}

function openNewPatron(preset = {}) {
    const f = (k, label, type = 'text', ph = '') => `<label class="pat-field"><span>${label}</span><input type="${type}" class="field-input" data-o="${k}" value="${esc(preset[k] || '')}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">New patron</div><div class="pat-sub">Duplicates are matched by name and email on import; here you can add anyone directly.</div></div>
            <div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="pat-grid-2">
            ${f('FirstName', 'First name(s)', 'text', 'e.g. Rob & Lisa')}${f('LastName', 'Last name')}
            ${f('Email', 'Email', 'email')}${f('Phone', 'Phone', 'tel')}
            <label class="pat-field pat-wide"><span>Street address</span><input type="text" class="field-input" data-o="Address" autocomplete="off"></label>
            ${f('City', 'City')}<div class="pat-grid-2 pat-wide-split">${f('State', 'State', 'text', 'CA')}${f('Zip', 'Zip')}</div>
            <label class="pat-field"><span>How we know them</span><select class="field-select" data-o="Source">${opt(state.sources, preset.Source || 'concert')}</select></label>
            ${f('Relationship', 'Relationship / note', 'text', 'e.g. Michael’s aunt')}
        </div>
        <div class="pat-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">Add patron</button></div>`, 'pat-form');
    setTimeout(() => el.querySelector('[data-o="FirstName"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const patron = {};
            el.querySelectorAll('[data-o]').forEach(i => { patron[i.dataset.o] = i.value.trim(); });
            try { const r = await post({ action: 'save', id: 0, patron }); close(); notify.success(`${r.patron.Name} added`); await load(); openPatron(r.id); }
            catch (err) { notify.error(err.message); }
        }
    });
}

/** Spende anlegen/bearbeiten. */
function openGift(patronId, g, onSaved) {
    const v = g || { GiftDate: state.today, Amount: '', Purpose: 'concert', Method: 'check', ConcertID: '', Reference: '', Note: '', InKind: 0, ThankedAt: null };
    const who = state.list.find(p => String(p.id) === String(patronId));
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">${g ? 'Edit gift' : 'Record a gift'}</div>${who ? `<div class="pat-sub">${esc(who.Name)}</div>` : ''}</div>
            <div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="pat-grid-2">
            <label class="pat-field"><span>Date</span><input type="date" class="field-input" data-g="GiftDate" value="${esc(v.GiftDate || '')}"></label>
            <label class="pat-field"><span>Amount ($)</span><input type="text" class="field-input" data-g="Amount" value="${esc(v.Amount || '')}" placeholder="0.00" inputmode="decimal" autocomplete="off"></label>
            <label class="pat-field"><span>Purpose</span><select class="field-select" data-g="Purpose">${opt(state.purposes, v.Purpose)}</select></label>
            <label class="pat-field"><span>For concert (optional)</span><select class="field-select" data-g="ConcertID"><option value="">—</option>${state.concerts.map(c => `<option value="${c.id}" ${String(c.id) === String(v.ConcertID || '') ? 'selected' : ''}>${esc(c.Title)} · ${esc(fmtDate(c.Day) || 'no date')}</option>`).join('')}</select></label>
            <label class="pat-field"><span>Method</span><select class="field-select" data-g="Method">${opt(state.methods, v.Method)}</select></label>
            <label class="pat-field"><span>Check no. / reference</span><input type="text" class="field-input" data-g="Reference" value="${esc(v.Reference || '')}" autocomplete="off"></label>
            <label class="pat-field pat-wide"><span>Note</span><input type="text" class="field-input" data-g="Note" value="${esc(v.Note || '')}" placeholder="e.g. in memory of…" autocomplete="off"></label>
            <label class="pat-check"><input type="checkbox" data-g="InKind" ${v.InKind == 1 ? 'checked' : ''}> In-kind gift (goods or services, not money)</label>
            <label class="pat-check"><input type="checkbox" data-thanked ${v.ThankedAt ? 'checked' : ''}> Thank-you sent${v.ThankedAt ? ` (${esc(fmtDate(v.ThankedAt))})` : ''}</label>
        </div>
        <div class="pat-foot">${g ? '<button type="button" class="btn btn-danger" data-act="delete">Delete</button>' : ''}<span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">${g ? 'Save' : 'Add gift'}</button></div>`, 'pat-form pat-small');
    setTimeout(() => el.querySelector('[data-g="Amount"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const donation = {};
            el.querySelectorAll('[data-g]').forEach(i => { donation[i.dataset.g] = i.type === 'checkbox' ? (i.checked ? 1 : 0) : i.value.trim(); });
            const body = { action: 'donation_save', id: g?.id || 0, patronId, donation };
            const th = el.querySelector('[data-thanked]').checked;
            if (th !== !!v.ThankedAt) body.thanked = th;
            try { await post(body); close(); notify.success(g ? 'Saved' : 'Gift recorded'); await onSaved?.(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete gift', message: `Delete this gift of ${money(v.Amount)}?`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'donation_delete', id: g.id }); close(); await onSaved?.(); } catch (err) { notify.error(err.message); }
        }
    });
}

/** „+ Gift" aus der Werkzeugzeile: zuerst die Person wählen. */
function openQuickGift() {
    const people = state.list.length ? state.list : [];
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">Record a gift</div><div class="pat-sub">Who gave?</div></div><div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <label class="pat-field"><span>Patron</span><input type="search" class="field-input" data-q placeholder="Type a name…" autocomplete="off"></label>
        <div class="pat-picklist" data-pick></div>
        <div class="pat-foot"><button type="button" class="btn btn-secondary" data-act="new">+ New patron</button><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button></div>`, 'pat-form pat-small');
    const draw = (q) => {
        const rows = people.filter(p => !q || [p.FirstName, p.LastName, p.Email].join(' ').toLowerCase().includes(q)).slice(0, 12);
        el.querySelector('[data-pick]').innerHTML = rows.map(p => `<button type="button" class="pat-pick" data-p="${p.id}"><span class="pat-name">${esc(p.Name)}</span><span class="pat-sub">${esc([p.Email, cityLine(p)].filter(Boolean).join(' · '))}</span></button>`).join('') || '<div class="pat-muted">No match.</div>';
    };
    draw('');
    setTimeout(() => el.querySelector('[data-q]')?.focus(), 50);
    el.querySelector('[data-q]').addEventListener('input', (e) => draw(e.target.value.trim().toLowerCase()));
    el.addEventListener('click', (e) => {
        const pid = e.target.closest('[data-p]')?.dataset.p;
        if (pid) { close(); openGift(Number(pid), null, () => load()); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'new') { close(); openNewPatron(); }
    });
}

/** Dublette in eine andere Person aufgehen lassen. */
function openMerge(p, onDone) {
    const others = state.list.filter(x => x.id !== p.id);
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">Merge “${esc(p.Name)}” into…</div><div class="pat-sub">Gifts and history move to the chosen patron; empty fields there are filled from this record. This record is then deleted.</div></div><div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <label class="pat-field"><span>Keep this patron</span><input type="search" class="field-input" data-q placeholder="Type a name…" autocomplete="off"></label>
        <div class="pat-picklist" data-pick></div>
        <div class="pat-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button></div>`, 'pat-form pat-small');
    const draw = (q) => {
        const rows = others.filter(x => !q || [x.FirstName, x.LastName, x.Email].join(' ').toLowerCase().includes(q)).slice(0, 12);
        el.querySelector('[data-pick]').innerHTML = rows.map(x => `<button type="button" class="pat-pick" data-p="${x.id}"><span class="pat-name">${esc(x.Name)}</span><span class="pat-sub">${esc([x.Email, cityLine(x), x.GiftCount ? `${x.GiftCount} gifts` : ''].filter(Boolean).join(' · '))}</span></button>`).join('') || '<div class="pat-muted">No match.</div>';
    };
    draw((p.LastName || '').toLowerCase());
    el.querySelector('[data-q]').value = p.LastName || '';
    el.querySelector('[data-q]').addEventListener('input', (e) => draw(e.target.value.trim().toLowerCase()));
    el.addEventListener('click', async (e) => {
        const pid = e.target.closest('[data-p]')?.dataset.p;
        if (pid) {
            const target = others.find(x => String(x.id) === pid);
            if (!(await confirm({ title: 'Merge patrons', message: `Merge ${p.Name} into ${target.Name}? ${p.Name} will be removed.`, confirmText: 'Merge' }))) return;
            try { await post({ action: 'merge', id: p.id, intoId: Number(pid) }); close(); notify.success(`Merged into ${target.Name}`); await onDone?.(); } catch (err) { notify.error(err.message); }
            return;
        }
        if (e.target.closest('[data-act="cancel"]')) close();
    });
}

// ============================================================
// SERIENMAIL
// ============================================================

function fillPreview(text, p) {
    const lv = p.levelLabel || 'friend of the Music Ministry';
    return String(text).replace(/\{first\}/g, (p.FirstName || 'friend').replace(/\s+(&|and)\s+.*$/i, '')).replace(/\{name\}/g, p.Name || '').replace(/\{display\}/g, p.ListName || p.Name || '')
        .replace(/\{amount\}/g, '[latest gift]').replace(/\{giftDate\}/g, '[gift date]').replace(/\{total\}/g, money(p.SeasonTotal || 0)).replace(/\{season\}/g, seasonLabel(state.season)).replace(/\{level\}/g, lv)
        .replace(/\{church\}/g, state.church.church || '').replace(/\{churchShort\}/g, state.church.churchShort || '').replace(/\{director\}/g, state.church.director || '');
}

async function openCompose(rows, { single = false, onSent } = {}) {
    if (!rows.length) { notify.error('No patrons to email'); return; }
    let cfg;
    try { cfg = await api('action=config'); } catch (e) { notify.error(e.message); return; }
    let signature = '';
    try { signature = await (await import('/src/core/email-signature.js')).getSignature(); } catch { signature = ''; }
    const withMail = rows.filter(p => p.Email && p.Status === 'active');
    const noMail = rows.filter(p => !p.Email);
    const inactive = rows.filter(p => p.Email && p.Status !== 'active');
    const T = cfg.templates;
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">✉ Email ${single ? esc(rows[0].Name) : `${rows.length} patron${rows.length === 1 ? '' : 's'}`}</div>
            <div class="pat-sub">Sent one by one from your Google account, each with the placeholders filled in for that person.</div></div><div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="pat-recipients">
            <div><strong>${withMail.length}</strong> recipient${withMail.length === 1 ? '' : 's'}${single ? `: ${esc(rows[0].Email || '')}` : ''}</div>
            ${noMail.length ? `<div class="pat-sub">⚠ ${noMail.length} without email address (skipped): ${esc(noMail.map(p => p.Name).slice(0, 6).join(', '))}${noMail.length > 6 ? ', …' : ''}</div>` : ''}
            ${inactive.length ? `<label class="pat-check"><input type="checkbox" data-inactive> Also send to ${inactive.length} patron${inactive.length === 1 ? '' : 's'} marked “no mailings / moved / deceased”</label>` : ''}
        </div>
        <div class="pat-purposes">${Object.entries(T).map(([k, t]) => `<button type="button" class="filter-btn" data-purpose="${k}">${esc(t.label)}</button>`).join('')}<button type="button" class="filter-btn" data-purpose="blank">Blank</button></div>
        <div class="pat-grid-2">
            <label class="pat-field"><span>Subject</span><input type="text" class="field-input" data-subject></label>
            <label class="pat-field"><span>Cc (optional)</span><input type="text" class="field-input" data-cc placeholder="comma-separated" autocomplete="off"></label>
        </div>
        <label class="pat-field"><span>Message</span><textarea class="field-input" rows="12" data-body></textarea></label>
        <div class="pat-sub pat-placeholders">Placeholders: <code>{first}</code> <code>{name}</code> <code>{display}</code> <code>{amount}</code> <code>{giftDate}</code> <code>{total}</code> <code>{season}</code> <code>{level}</code> <code>{church}</code> <code>{churchShort}</code> <code>{director}</code> — {amount} is the latest gift awaiting a thank-you (otherwise the latest gift), {total} and {level} refer to season ${esc(seasonLabel(state.season))}.</div>
        <details class="pat-preview"><summary>Preview for ${esc((withMail[0] || rows[0]).Name)}</summary><div class="pat-preview-body" data-preview></div></details>
        <label class="pat-check"><input type="checkbox" data-thank> Mark this season’s open gifts as thanked after sending</label>
        <div data-sigprev></div>
        <div class="pat-foot" style="justify-content:flex-end;"><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="send">Send${withMail.length > 1 ? ` to ${withMail.length}` : ''}</button></div>`, 'pat-compose');
    const subj = el.querySelector('[data-subject]'), body = el.querySelector('[data-body]');
    const preview = () => { const p = withMail[0] || rows[0]; el.querySelector('[data-preview]').innerHTML = `<div class="pat-name">${esc(fillPreview(subj.value, p))}</div><div>${esc(fillPreview(body.value, p)).replace(/\n/g, '<br>')}</div>`; };
    const pick = (k) => {
        el.querySelectorAll('[data-purpose]').forEach(b => b.classList.toggle('active', b.dataset.purpose === k));
        const t = T[k] || { subject: '', body: `Dear {first},\n\n\n\nWith warm regards,\n{director}` };
        subj.value = t.subject; body.value = t.body;
        el.querySelector('[data-thank]').checked = k === 'thanks';
        preview();
    };
    pick(rows.some(p => Number(p.Unthanked) > 0) ? 'thanks' : 'invitation');
    subj.addEventListener('input', preview); body.addEventListener('input', preview);
    try { el.querySelector('[data-sigprev]').innerHTML = (await import('/src/core/email-signature.js')).signaturePreviewBlock(signature); } catch { /* ohne */ }
    el.addEventListener('click', async (e) => {
        const k = e.target.closest('[data-purpose]')?.dataset.purpose;
        if (k) { pick(k); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'send') {
            const gs = await import('/src/core/google-sending.js');
            if (!gs.ensureGoogleSending()) return;
            const includeInactive = !!el.querySelector('[data-inactive]')?.checked;
            const ids = rows.filter(p => p.Email && (includeInactive || p.Status === 'active')).map(p => p.id);
            if (!ids.length) { notify.error('Nobody to send to'); return; }
            if (ids.length > 1 && !(await confirm({ title: 'Send emails', message: `Send this message to ${ids.length} patrons now?`, confirmText: 'Send' }))) return;
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = 'Sending…';
            try {
                const r = await post({ action: 'email', ids, subject: subj.value, body: body.value, cc: el.querySelector('[data-cc]').value.trim(), signature: !!signature,
                                       season: state.season, markThanked: el.querySelector('[data-thank]').checked, includeInactive });
                close();
                const parts = [`Sent to ${r.sent.length}`];
                if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
                if (r.failed.length) parts.push(`${r.failed.length} failed: ${r.failed.map(f => `${f.name} (${f.reason})`).join('; ')}`);
                (r.failed.length ? notify.error : notify.success)(parts.join(' · '));
                await onSent?.();
                if (!single) await load();
            } catch (err) {
                btn.disabled = false; btn.textContent = 'Send';
                if (gs.isGoogleSendingError(err.message)) gs.ensureGoogleSending('Your Google connection has expired or was removed — the email was not sent.');
                else notify.error(err.message);
            }
        }
    });
}

// ============================================================
// ETIKETTEN (Avery 5160: 3 × 10 je Blatt, 2⅝″ × 1″)
// ============================================================

async function makeLabels(rows) {
    const withAddr = rows.filter(p => p.Address && p.Status !== 'deceased' && p.Status !== 'moved');
    if (!withAddr.length) { notify.error('None of these patrons has a street address'); return; }
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">🏷 Address labels</div><div class="pat-sub">Avery 5160 (or any 3 × 10 sheet, 2⅝″ × 1″). ${withAddr.length} of ${rows.length} patron${rows.length === 1 ? '' : 's'} ha${withAddr.length === 1 ? 's' : 've'} a street address; “no mailings” is ${rows.some(p => p.Status === 'no_mail') ? 'included — untick below to leave them out' : 'not among them'}.</div></div>
            <div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="pat-grid-2">
            <label class="pat-field"><span>Start at label no. (to reuse a partly used sheet)</span><input type="number" class="field-input" data-start min="1" max="30" value="1"></label>
            <label class="pat-field"><span>Name line</span><select class="field-select" data-nameline><option value="name">First Last</option><option value="list">Listing name (e.g. Mr. &amp; Mrs. …)</option></select></label>
            <label class="pat-check pat-wide"><input type="checkbox" data-nomail> Include patrons marked “no mailings”</label>
        </div>
        <div class="pat-foot" style="justify-content:flex-end;"><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="go">Create PDF</button></div>`, 'pat-form pat-small');
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act !== 'go') return;
        const start = Math.min(30, Math.max(1, Number(el.querySelector('[data-start]').value) || 1)) - 1;
        const useList = el.querySelector('[data-nameline]')?.value === 'list';
        const noMail = el.querySelector('[data-nomail]').checked;
        const people = withAddr.filter(p => noMail || p.Status !== 'no_mail').sort((a, b) => `${a.LastName} ${a.FirstName}`.localeCompare(`${b.LastName} ${b.FirstName}`));
        try {
            const { jsPDF } = await (await import('/modules/Budget/budget-shared.js')).ensureJsPDF();
            const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
            pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10.5);
            const W = 189, H = 72, X0 = 13.5, Y0 = 36, GAP = 9;
            people.forEach((p, i) => {
                const n = i + start;
                if (n > 0 && n % 30 === 0) pdf.addPage();
                const slot = n % 30, col = slot % 3, row = Math.floor(slot / 3);
                const x = X0 + col * (W + GAP) + 14, y = Y0 + row * H + 24;
                const lines = [useList ? (p.ListName || p.Name) : p.Name, p.Address, cityLine(p)].filter(Boolean);
                lines.forEach((ln, j) => pdf.text(String(ln).slice(0, 48), x, y + j * 13));
            });
            pdf.save(`patron-labels-${state.season}.pdf`);
            close();
            notify.success(`${people.length} label${people.length === 1 ? '' : 's'} on ${Math.ceil((people.length + start) / 30)} sheet${Math.ceil((people.length + start) / 30) === 1 ? '' : 's'}`);
        } catch (err) { notify.error(err.message); }
    });
}

// ============================================================
// IMPORT (.xlsx / .csv)
// ============================================================

function openImport() {
    const { el, close } = openModal(`
        <div class="pat-hd"><div><div class="pat-title">⬆ Import a mailing list</div><div class="pat-sub">Excel (.xlsx) or CSV with a header row — e.g. First Name, Last Name, Email, Phone, Address, City State Zip, Notes. Existing patrons are matched by email and name; nothing is deleted.</div></div>
            <div class="pat-hd-actions"><button type="button" class="pat-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="pat-grid-2">
            <label class="pat-field"><span>File</span><input type="file" class="field-input" data-file accept=".xlsx,.csv,.txt"></label>
            <label class="pat-field"><span>Mark new people as</span><select class="field-select" data-source>${opt(state.sources, 'concert')}</select></label>
        </div>
        <div data-preview></div>
        <div class="pat-foot" style="justify-content:flex-end;"><span class="pat-sub" data-count style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="go" disabled>Import</button></div>`, 'pat-import');
    let rows = [];
    const existingName = (id) => state.list.find(p => p.id === id)?.Name || `#${id}`;
    const drawCount = () => {
        const add = rows.filter(r => r.action === 'add').length, merge = rows.filter(r => r.action === 'merge').length, skip = rows.filter(r => r.action === 'skip').length;
        el.querySelector('[data-count]').textContent = rows.length ? `${add} to add · ${merge} to merge · ${skip} skipped` : '';
        el.querySelector('[data-act="go"]').disabled = !(add + merge);
    };
    const draw = () => {
        el.querySelector('[data-preview]').innerHTML = `<div class="table-container pat-import-table"><table class="data-table pat-table"><thead><tr><th>#</th><th>Name</th><th>Email · phone</th><th>Address</th><th>Note</th><th>Choir</th><th>Action</th></tr></thead><tbody>
            ${rows.map((r, i) => `<tr class="${r.action === 'skip' ? 'is-inactive' : ''}"><td class="pat-sub">${r.row}</td><td><div class="pat-name">${esc(`${r.FirstName} ${r.LastName}`.trim())}</div>${r.hint ? `<div class="pat-sub pat-hint">${esc(r.hint)}</div>` : ''}</td>
                <td>${esc(r.Email)}${r.Phone ? `<div class="pat-sub">${esc(r.Phone)}</div>` : ''}</td><td>${esc(r.Address)}${cityLine(r) ? `<div class="pat-sub">${esc(cityLine(r))}</div>` : ''}</td><td class="pat-sub">${esc(r.Relationship)}</td>
                <td>${r.UserName ? `<span class="pat-chip is-ok">🎵 ${esc(r.UserName)}</span>` : ''}</td>
                <td><select class="field-select pat-import-act" data-i="${i}"><option value="add" ${r.action === 'add' ? 'selected' : ''}>Add as new</option>${r.mergeId ? `<option value="merge" ${r.action === 'merge' ? 'selected' : ''}>Merge into ${esc(r.mergeId > 0 ? existingName(r.mergeId) : `row ${-r.mergeId}`)}</option>` : ''}<option value="skip" ${r.action === 'skip' ? 'selected' : ''}>Skip</option></select></td></tr>`).join('')}</tbody></table></div>`;
        drawCount();
    };
    el.querySelector('[data-file]').addEventListener('change', async (e) => {
        const f = e.target.files?.[0]; if (!f) return;
        el.querySelector('[data-preview]').innerHTML = '<div class="pat-empty">Reading…</div>';
        const fd = new FormData(); fd.append('action', 'import_preview'); fd.append('file', f);
        try { const r = await upload(fd); rows = r.rows; draw(); } catch (err) { el.querySelector('[data-preview]').innerHTML = `<div class="pat-empty">${esc(err.message)}</div>`; }
    });
    el.addEventListener('change', (e) => { const i = e.target.dataset.i; if (i !== undefined) { rows[Number(i)].action = e.target.value; e.target.closest('tr').classList.toggle('is-inactive', e.target.value === 'skip'); drawCount(); } });
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'go') {
            const btn = e.target.closest('button'); btn.disabled = true; btn.textContent = 'Importing…';
            try { const r = await post({ action: 'import_commit', rows, source: el.querySelector('[data-source]').value }); close(); notify.success(`Imported: ${r.added} added, ${r.merged} merged, ${r.skipped} skipped`); await load(); }
            catch (err) { btn.disabled = false; btn.textContent = 'Import'; notify.error(err.message); }
        }
    });
}
