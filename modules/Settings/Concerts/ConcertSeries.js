/**
 * /modules/Settings/Concerts/ConcertSeries.js — Reiter „Our series" im Menü Concerts (seit 12.10.2026 als Menü „Organ Recitals",
 * seit 18.10.2026 unter Concerts, geladen von Concerts.js; nur oberster Admin).
 * Eigene Orgelkonzert-Reihe: Recitals je Saison (Juli–Juni) mit Kosten Gage + Flug + Hotel (Nächte × Preis) + Sonstiges,
 * Summen gegen das Saison-Budget; Pool interessanter Organisten mit Gagenvorstellung — „Plan recital" legt daraus ein
 * Recital an und füllt Gage, Flug (national/international) und Hotel mit den Standardwerten vor.
 * „Other churches" (seit 10.11.2026): andere Kirchen mit eigener Orgelkonzert-Reihe (Tabelle RecitalChurches, Migration 217).
 * Weitere Mitwirkende (seit 11.11.2026, RecitalPerformers, Migration 218): Duo, Orgel + Instrument, Live-Malerei — je Person
 * aus dem Pool mit Rolle und eigenem Honorar; Flug/Hotel/Sonstiges bleiben gemeinsam, die Gage-Spalte zählt alle Honorare.
 * Kalender: ein Recital mit Datum hat genau einen Dienst vom Typ Concert (Recitals.DiensteID); das Formular legt ihn beim
 * Anlegen an oder verknüpft einen Concert-Dienst am selben Tag, Datum/Uhrzeit/Titel schreibt der Server durch. Löschen fragt,
 * ob der Dienst mitgeht (nur ohne Musik/Besetzung). Bestand ohne Dienst zeigt „Not in Services" und bietet „Link to service".
 * Server: api/organ-recitals.php. Lebenszyklus: init() hängt die Handler an frisches Markup, reload() rendert aus `state` neu.
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { formatClock, formatDay, weekdayName } from '/src/core/parish-time.js';

const API = '/api/organ-recitals.php';
const VIEWS = { recitals: ['🎹', 'Recitals'], pool: ['👥', 'Organist Pool'], churches: ['⛪', 'Other churches'], settings: ['⚙️', 'Settings'] };
const STATUS_TINT = { planned: 'tint-blue', invited: 'tint-amber', confirmed: 'tint-green', contracted: 'tint-purple', done: 'tint-gray', cancelled: 'tint-red' };
// In planning / Invited: der Dienst steht als „Tentative" in Services und im Kalender-Feed (api/organ-recitals.php REC_TENTATIVE)
const TENTATIVE = ['planned', 'invited'];
const POOL_TINT = { idea: 'tint-blue', contacted: 'tint-amber', interested: 'tint-purple', booked: 'tint-green', declined: 'tint-gray' };
const US_NAMES = ['', 'us', 'usa', 'u.s.', 'u.s.a.', 'united states', 'united states of america'];

const state = {
    view: 'recitals', archived: false, status: '', q: '', season: 'all', currentSeason: '', budgets: {},   // season 'all' = alle Saisons, nach Saison gruppiert
    recitals: [], seasons: [], budget: null, counts: { active: 0, archived: 0 }, organists: [], statuses: {}, poolStatuses: {},
    settings: { nights: 2, hotelRate: 160, flightDomestic: 450, flightInternational: 1400, budgets: {} }, today: '', pool: [], poolCounts: { active: 0, archived: 0 },
    churches: [], churchCounts: { active: 0, archived: 0 }, root: null,
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');
const weekday = (d) => (d ? weekdayName(String(d).slice(0, 10)) : '');
const fmtTime = (t) => { if (!t) return ''; const [h, m] = String(t).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const name = (o) => [o?.FirstName, o?.LastName].filter(Boolean).join(' ');
const place = (o) => [o?.City, o?.Country].filter(Boolean).join(', ');
const isDomestic = (o) => US_NAMES.includes(String(o?.Country || '').trim().toLowerCase());
const stars = (n) => (n ? '★'.repeat(n) + '<span class="rec-star-off">' + '★'.repeat(5 - n) + '</span>' : '<span class="rec-sub">—</span>');
const chip = (kind, text) => `<span class="rec-chip is-${kind}">${esc(text)}</span>`;
/** Kosten wie api/organ-recitals.php recCosts(): Gage = Organist + alle weiteren Mitwirkenden. */
const costs = (r) => {
    const fee = num(r.Fee) + (r.Performers || []).reduce((n, p) => n + num(p.Fee), 0);
    const c = { fee, flight: num(r.Flight), hotel: Math.round(num(r.HotelNights) * num(r.HotelRate) * 100) / 100, other: num(r.OtherCost) };
    c.total = c.fee + c.flight + c.hotel + c.other;
    return c;
};
const counts = (r) => r.Status !== 'cancelled';
/** Alle Mitwirkenden eines Recitals: „Christoph Bull & Norton Wisdom". */
const allNames = (r) => [r.OrganistName, ...(r.Performers || []).map(p => p.Name)].filter(Boolean).join(' & ');
/** Alle Honorare bezahlt (Organist und Mitwirkende mit Honorar)? null = es gibt kein Honorar. */
const feesPaid = (r) => {
    const fees = [{ Fee: r.Fee, FeePaidAt: r.FeePaidAt }, ...(r.Performers || [])].filter(x => num(x.Fee));
    return fees.length ? fees.every(x => x.FeePaidAt) : null;
};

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
    const root = document.getElementById('recitals-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#recSearch').value = state.q;
    root.querySelector('#recSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderTable(); });
    root.querySelector('#recStatus').addEventListener('change', (e) => { state.status = e.target.value; renderTable(); });
    root.querySelector('#recSeason').addEventListener('change', (e) => { state.season = e.target.value; load(); });
    root.querySelector('#recArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; load(); });
    root.querySelector('#recAdd').addEventListener('click', () => (state.view === 'pool' ? openOrganist(null) : state.view === 'churches' ? openChurch(null) : openRecital(null)));
    root.querySelector('#recViews').addEventListener('click', (e) => {
        const v = e.target.closest('[data-view]')?.dataset.view;
        if (!v || v === state.view) return;
        state.view = v; state.archived = false; state.status = '';
        load();
    });
    root.querySelector('#recSummary').addEventListener('click', (e) => { if (e.target.closest('[data-budget]')) editBudget(state.season); });
    root.querySelector('#recTable').addEventListener('click', (e) => {
        const sb = e.target.closest('[data-season-budget]');
        if (sb) { e.stopPropagation(); editBudget(sb.dataset.seasonBudget); return; }
        const plan = e.target.closest('[data-plan]');
        if (plan) { e.stopPropagation(); openRecital(null, { organistId: Number(plan.dataset.plan) }); return; }
        const tr = e.target.closest('[data-id]');
        if (!tr || e.target.closest('a')) return;   // Website-Link öffnet nur den Link
        if (tr.dataset.kind === 'organist') openOrganist(Number(tr.dataset.id));
        else if (tr.dataset.kind === 'church') openChurch(Number(tr.dataset.id));
        else openRecital(Number(tr.dataset.id));
    });
    await load();
}

/** Concerts.js: the pane is shown again (same markup, handlers already attached). */
export async function reload() { if (state.root?.isConnected) await load(); }

async function load() {
    const root = state.root;
    if (!root) return;
    renderViews();
    const v = state.view;
    root.querySelector('#recToolbar').hidden = v === 'settings';
    root.querySelector('#recCard').hidden = v === 'settings';
    root.querySelector('#recSettings').hidden = v !== 'settings';
    root.querySelector('#recSeason').hidden = v !== 'recitals';
    root.querySelector('#recSummary').hidden = v !== 'recitals';
    root.querySelector('#recStatus').hidden = v === 'churches';
    root.querySelector('#recAdd').textContent = v === 'pool' ? '+ Add organist' : v === 'churches' ? '+ Add church' : '+ New recital';
    root.querySelector('#recSearch').placeholder = v === 'pool' ? 'Search name, city, agency, repertoire…' : v === 'churches' ? 'Search church, city, series, organ…' : 'Search organist, title, city…';
    try {
        if (v === 'churches') {
            const d = await api(`action=churches${state.archived ? '&archived=1' : ''}`);
            Object.assign(state, { churches: d.churches || [], churchCounts: d.counts, today: d.today });
        } else if (v === 'recitals') {
            const d = await api(`action=list${state.season ? `&season=${encodeURIComponent(state.season)}` : ''}${state.archived ? '&archived=1' : ''}`);
            Object.assign(state, { season: d.season, currentSeason: d.currentSeason, budgets: d.budgets || {}, seasons: d.seasons, recitals: d.recitals || [], budget: d.budget, counts: d.counts, organists: d.organists || [],
                                   statuses: d.statuses, poolStatuses: d.poolStatuses, settings: d.settings, today: d.today });
        } else {
            const d = await api(`action=pool${state.archived ? '&archived=1' : ''}`);
            Object.assign(state, { pool: d.organists || [], poolCounts: d.counts, poolStatuses: d.poolStatuses, statuses: d.statuses, settings: d.settings, seasons: d.seasons, today: d.today });
            state.organists = state.pool;
        }
    } catch (e) {
        logger.error('[OrganRecitals] load', e);
        root.querySelector('#recTable').innerHTML = `<div class="rec-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    if (v === 'settings') { renderSettings(); return; }
    const seasonSel = root.querySelector('#recSeason');
    seasonSel.innerHTML = `<option value="all" ${state.season === 'all' ? 'selected' : ''}>All seasons</option>` + state.seasons.map(s => `<option value="${esc(s)}" ${s === state.season ? 'selected' : ''}>Season ${esc(s)}</option>`).join('');
    const statusSel = root.querySelector('#recStatus');
    const st = v === 'pool' ? state.poolStatuses : state.statuses;
    statusSel.innerHTML = '<option value="">All statuses</option>' + Object.entries(st).map(([k, l]) => `<option value="${k}" ${k === state.status ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const t = root.querySelector('#recArchiveToggle');
    const c = v === 'pool' ? state.poolCounts : v === 'churches' ? state.churchCounts : state.counts;
    t.classList.toggle('active', state.archived);
    t.textContent = state.archived ? `← Active (${c.active})` : `🗄 Archive (${c.archived})`;
    renderSummary();
    renderTable();
}

function renderViews() {
    state.root.querySelector('#recViews').innerHTML = Object.entries(VIEWS).map(([k, [icon, label]]) =>
        `<button type="button" role="tab" class="rec-tab${k === state.view ? ' active' : ''}" data-view="${k}" aria-selected="${k === state.view}"><span aria-hidden="true">${icon}</span>${label}</button>`).join('');
}

function renderSummary() {
    const box = state.root.querySelector('#recSummary');
    box.hidden = state.view !== 'recitals' || state.archived;
    if (box.hidden) return;
    const live = state.recitals.filter(counts);
    const total = live.reduce((n, r) => n + costs(r).total, 0);
    const firm = live.filter(r => ['confirmed', 'contracted', 'done'].includes(r.Status));
    const paid = live.reduce((n, r) => n + (r.FeePaidAt ? num(r.Fee) : 0) + (r.Performers || []).reduce((m, p) => m + (p.FeePaidAt ? num(p.Fee) : 0), 0), 0);
    const all = state.season === 'all';
    // Alle Saisons: Budget = Summe der Budgets der Saisons in der Liste (gesetzt wird es je Saison in deren Kopfzeile)
    const shown = [...new Set(live.map(r => r.Season))];
    const budgetList = shown.map(s => state.budgets?.[s]).filter(v => v != null);
    const budget = all ? (budgetList.length ? budgetList.reduce((n, v) => n + Number(v), 0) : null) : (state.budget == null ? null : Number(state.budget));
    const rest = budget == null ? null : budget - total;
    const tiles = [
        { icon: '🎹', tint: 'tint-purple', label: all ? 'Recitals, all seasons' : `Recitals ${state.season}`, value: String(live.length), sub: `${firm.length} confirmed · ${live.length - firm.length} in planning` },
        { icon: '💵', tint: 'tint-blue', label: 'Planned costs', value: money(total), sub: live.length ? `Ø ${money(Math.round(total / live.length))} per recital` : 'Nothing planned yet' },
        all ? { icon: '🎯', tint: 'tint-amber', label: 'Budget', value: budget == null ? '—' : money(budget), sub: budgetList.length < shown.length ? `${shown.length - budgetList.length} season${shown.length - budgetList.length === 1 ? '' : 's'} without budget — set it in the season row` : 'Sum of the seasons below' }
            : { icon: '🎯', tint: 'tint-amber', label: 'Budget', value: budget == null ? 'Set budget' : money(budget), sub: 'Click to change', budget: true },
        { icon: rest != null && rest < 0 ? '⚠️' : '✅', tint: rest != null && rest < 0 ? 'tint-red' : 'tint-green', label: 'Remaining', value: rest == null ? '—' : money(rest), sub: `Fees paid so far: ${money(paid)}` },
    ];
    box.innerHTML = tiles.map(t => `<${t.budget ? 'button type="button" data-budget' : 'div'} class="ip-summary-card rec-tile${t.budget ? ' is-click' : ''}">
        <span class="ip-icon-chip ${t.tint}">${t.icon}</span>
        <span class="ip-summary-text"><span class="ip-summary-label">${esc(t.label)}</span><span class="ip-summary-value${rest != null && rest < 0 && t.label === 'Remaining' ? ' rec-neg' : ''}">${esc(t.value)}</span><span class="rec-sub">${esc(t.sub)}</span></span></${t.budget ? 'button' : 'div'}>`).join('');
}

function renderTable() {
    const box = state.root?.querySelector('#recTable');
    if (!box) return;
    if (state.view === 'pool') { renderPool(box); return; }
    if (state.view === 'churches') { renderChurches(box); return; }
    const rows = state.recitals.filter(r => (!state.status || r.Status === state.status)
        && (!state.q || [allNames(r), ...(r.Performers || []).map(p => p.Role), r.Title, r.City, r.Country, r.Agency, r.Program].join(' ').toLowerCase().includes(state.q)));
    if (!rows.length) {
        box.innerHTML = `<div class="rec-empty">${state.recitals.length ? 'No recitals match.' : state.archived ? 'The archive is empty.' : state.season === 'all' ? 'No recitals yet — add one with “+ New recital” or from the Organist Pool.' : `No recitals in season ${esc(state.season)} yet — add one with “+ New recital” or from the Organist Pool.`}</div>`;
        return;
    }
    const zero = () => ({ fee: 0, flight: 0, hotel: 0, other: 0, total: 0 });
    const sum = zero();
    const all = state.season === 'all';
    const seasonSum = {};
    const rowHtml = (r) => {
        const c = costs(r);
        if (counts(r)) { for (const k in sum) sum[k] += c[k]; const ss = (seasonSum[r.Season] ||= zero()); for (const k in ss) ss[k] += c[k]; }
        const book = [
            r.Day ? (r.DiensteID ? (TENTATIVE.includes(r.Status) ? chip('warn', '📅 Tentative in calendar') : chip('ok', '📅 In Services')) : chip('warn', 'Not in Services')) : null,
            feesPaid(r) ? chip('ok', (r.Performers || []).some(p => num(p.Fee)) ? '✓ Fees paid' : '✓ Fee paid') : null,
            num(r.Flight) ? (r.FlightBooked == 1 ? chip('ok', '✓ Flight') : chip('warn', 'Flight open')) : null,
            num(r.HotelNights) ? (r.HotelBooked == 1 ? chip('ok', '✓ Hotel') : chip('warn', 'Hotel open')) : null,
        ].filter(Boolean).join('');
        return `<tr data-id="${r.id}" class="rec-row${r.Day && r.Day < state.today ? ' is-past' : ''}${r.Status === 'cancelled' ? ' is-cancelled' : ''}">
            <td class="rec-dates">${r.Day ? `<div class="rec-day">${esc(weekday(r.Day))}, ${esc(fmtDate(r.Day))}</div><div class="rec-sub">${esc(fmtTime(r.StartTime))}</div>` : '<span class="rec-sub">Date open</span>'}</td>
            <td><div class="rec-name">${esc(allNames(r) || 'Organist open')}</div>${(r.Performers || []).length ? `<div class="rec-sub">${esc(['organ', ...r.Performers.map(p => p.Role || 'performer')].join(' · '))}</div>` : ''}<div class="rec-sub">${esc([r.Title, place(r)].filter(Boolean).join(' · '))}</div></td>
            <td><span class="ip-pill ${STATUS_TINT[r.Status] || ''}">${esc(state.statuses[r.Status] || r.Status)}</span></td>
            <td class="rec-money">${c.fee ? money(c.fee) : '<span class="rec-sub">—</span>'}${(r.Performers || []).some(p => num(p.Fee)) ? `<div class="rec-sub">${[r.Fee, ...r.Performers.map(p => p.Fee)].map(x => money(num(x))).join(' + ')}</div>` : ''}</td>
            <td class="rec-money">${c.flight ? money(c.flight) : '<span class="rec-sub">—</span>'}</td>
            <td class="rec-money">${c.hotel ? `${money(c.hotel)}<div class="rec-sub">${num(r.HotelNights)} × ${money(r.HotelRate)}</div>` : '<span class="rec-sub">—</span>'}</td>
            <td class="rec-money">${c.other ? money(c.other) : '<span class="rec-sub">—</span>'}</td>
            <td class="rec-money rec-total">${money(c.total)}</td>
            <td><div class="rec-chips">${book}</div></td></tr>`;
    };
    const moneyCells = (s) => ['fee', 'flight', 'hotel', 'other', 'total'].map(k => `<th class="rec-money">${money(s[k])}</th>`).join('');
    let body;
    if (all) {
        // Nach Saison getrennt: Kopfzeile (mit Budget), Recitals, Zwischensumme
        const bySeason = new Map();
        rows.forEach(r => (bySeason.get(r.Season) || bySeason.set(r.Season, []).get(r.Season)).push(r));
        body = [...bySeason.entries()].map(([season, list]) => {
            const items = list.map(rowHtml).join('');
            const ss = seasonSum[season] || zero();
            const b = state.budgets?.[season];
            const rest = b == null ? null : Number(b) - ss.total;
            return `<tr class="rec-season-row"><th colspan="9"><span class="rec-season-name">Season ${esc(season)}</span>
                    <span class="rec-sub">${list.length} recital${list.length === 1 ? '' : 's'}</span>
                    <button type="button" class="rec-season-budget" data-season-budget="${esc(season)}" title="Set the budget of this season">${b == null ? '🎯 Set budget' : `🎯 Budget ${money(b)} · ${rest < 0 ? '⚠️ ' : ''}remaining ${money(rest)}`}</button></th></tr>
                ${items}
                <tr class="rec-season-sum"><th colspan="3">Total season ${esc(season)}</th>${moneyCells(ss)}<th></th></tr>`;
        }).join('');
    } else {
        body = rows.map(rowHtml).join('');
    }
    box.innerHTML = `<table class="data-table rec-table"><thead><tr><th>Date</th><th>Organist</th><th>Status</th><th class="rec-money">Fee</th><th class="rec-money">Flight</th><th class="rec-money">Hotel</th><th class="rec-money">Other</th><th class="rec-money">Total</th><th>Booking</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th colspan="3">${all ? 'Total, all seasons' : `Total season ${esc(state.season)}`}${rows.some(r => !counts(r)) ? ' <span class="rec-sub">(without cancelled)</span>' : ''}</th>
            <th class="rec-money">${money(sum.fee)}</th><th class="rec-money">${money(sum.flight)}</th><th class="rec-money">${money(sum.hotel)}</th><th class="rec-money">${money(sum.other)}</th><th class="rec-money">${money(sum.total)}</th><th></th></tr></tfoot></table>`;
}

function renderPool(box) {
    const rows = state.pool.filter(o => (!state.status || o.Status === state.status)
        && (!state.q || [name(o), o.City, o.Country, o.Agency, o.AgentName, o.Specialty, o.Notes].join(' ').toLowerCase().includes(state.q)));
    if (!rows.length) {
        box.innerHTML = `<div class="rec-empty">${state.pool.length ? 'No organists match.' : state.archived ? 'The archive is empty.' : 'The pool is empty — collect organists you would like to invite with “+ Add organist”.'}</div>`;
        return;
    }
    box.innerHTML = `<table class="data-table rec-table"><thead><tr><th>Organist</th><th>Repertoire / specialty</th><th>Agency</th><th class="rec-money">Fee expectation</th><th>Status</th><th>Rating</th><th>Recitals</th><th></th></tr></thead><tbody>
        ${rows.map(o => `<tr data-id="${o.id}" data-kind="organist" class="rec-row">
            <td><div class="rec-name">${esc(name(o))}</div><div class="rec-sub">${esc([place(o), o.HomeAirport ? `✈ ${o.HomeAirport}` : ''].filter(Boolean).join(' · '))}</div></td>
            <td class="rec-clip">${esc(o.Specialty || '')}</td>
            <td>${esc(o.Agency || '')}${o.AgentName ? `<div class="rec-sub">${esc(o.AgentName)}</div>` : ''}</td>
            <td class="rec-money">${o.FeeExpected != null ? money(o.FeeExpected) : '<span class="rec-sub">—</span>'}${o.FeeNote ? `<div class="rec-sub">${esc(o.FeeNote)}</div>` : ''}</td>
            <td><span class="ip-pill ${POOL_TINT[o.Status] || ''}">${esc(state.poolStatuses[o.Status] || o.Status)}</span></td>
            <td class="rec-stars">${stars(Number(o.Rating) || 0)}</td>
            <td>${Number(o.RecitalCount) ? `${o.RecitalCount}` : '<span class="rec-sub">—</span>'}${o.NextDay ? `<div class="rec-sub">next ${esc(fmtDate(o.NextDay))}</div>` : o.LastDay ? `<div class="rec-sub">last ${esc(fmtDate(o.LastDay))}</div>` : ''}</td>
            <td class="rec-act">${o.Archived == 1 ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-plan="${o.id}" title="Plan a recital with ${esc(name(o))}">🎹 Plan recital</button>`}</td></tr>`).join('')}</tbody></table>`;
}

/** Andere Kirchen mit eigener Orgelkonzert-Reihe: Vergleich, Terminabstimmung, Quelle für Organisten. */
const webLink = (url) => {
    const u = String(url || '').trim();
    if (!u) return '';
    const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
    return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\//i, '').replace(/\/$/, ''))}</a>`;
};
function renderChurches(box) {
    const rows = state.churches.filter(c => !state.q || [c.Name, c.City, c.State, c.SeriesName, c.Schedule, c.Organ, c.ContactName, c.Notes].join(' ').toLowerCase().includes(state.q));
    if (!rows.length) {
        box.innerHTML = `<div class="rec-empty">${state.churches.length ? 'No churches match.' : state.archived ? 'The archive is empty.' : 'No churches yet — collect other churches with an organ recital series with “+ Add church”.'}</div>`;
        return;
    }
    box.innerHTML = `<table class="data-table rec-table"><thead><tr><th>Church</th><th>Series</th><th>Organ</th><th>Contact</th><th>Website</th></tr></thead><tbody>
        ${rows.map(c => `<tr data-id="${c.id}" data-kind="church" class="rec-row">
            <td><div class="rec-name">${esc(c.Name)}</div><div class="rec-sub">${esc([c.City, c.State].filter(Boolean).join(', '))}</div></td>
            <td>${esc(c.SeriesName || '')}${c.Schedule ? `<div class="rec-sub">${esc(c.Schedule)}</div>` : ''}</td>
            <td class="rec-clip">${esc(c.Organ || '')}</td>
            <td>${esc(c.ContactName || '')}${c.ContactEmail || c.Phone ? `<div class="rec-sub">${esc([c.ContactEmail, c.Phone].filter(Boolean).join(' · '))}</div>` : ''}</td>
            <td>${webLink(c.Website)}</td></tr>`).join('')}</tbody></table>`;
}

// ============================================================
// FENSTER
// ============================================================

function openModal(html, cls = '') {
    const el = document.createElement('div');
    el.className = `mm-modal rec-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

const head = (title, sub = '', extra = '') => `<div class="rec-hd"><div class="rec-hd-main"><div class="rec-title" data-title>${title}</div><div class="rec-sub" data-subtitle>${sub}</div></div>
    <div class="rec-hd-actions">${extra}<button type="button" class="rec-x" data-act="cancel" aria-label="Close" title="Close (Esc)">×</button></div></div>`;

async function ensureOrganists() {
    if (state.organists.length && state.view === 'recitals') return;
    try {
        const d = await api('action=list' + (state.season ? `&season=${encodeURIComponent(state.season)}` : ''));
        Object.assign(state, { organists: d.organists || [], statuses: d.statuses, settings: d.settings, season: state.season || d.season });
    }
    catch { /* Auswahl bleibt leer */ }
}

/** Recital anlegen/bearbeiten. opts.organistId: aus dem Pool („Plan recital") — füllt Gage, Flug und Hotel vor. */
async function openRecital(id, opts = {}) {
    await ensureOrganists();
    const s = state.settings;
    let r = id ? state.recitals.find(x => String(x.id) === String(id)) : null;
    if (id && !r) { notify.error('Recital not found'); return; }
    const isNew = !r;
    r = r ? { ...r } : { Status: 'planned', Season: state.season === 'all' ? state.currentSeason : state.season, OrganistID: opts.organistId || '', HotelNights: s.nights, HotelRate: s.hotelRate };
    let performers = (r.Performers || []).map(p => ({ ...p }));
    const orgById = (oid) => state.organists.find(o => String(o.id) === String(oid));
    if (isNew && opts.organistId) {
        const o = orgById(opts.organistId);
        if (o) { r.Fee = o.FeeExpected ?? ''; r.Flight = isDomestic(o) ? s.flightDomestic : s.flightInternational; }
    }
    const v = (k) => esc(r[k] ?? '');
    const f = (k, label, type = 'text', extra = '') => `<label class="rec-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${v(k)}" autocomplete="off" ${extra}></label>`;
    const amt = (k, label, ph = '0') => `<label class="rec-field"><span>${label}</span><span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-f="${k}" value="${v(k)}" placeholder="${ph}" autocomplete="off"></span></label>`;
    const box = (k, label) => `<label class="rec-check"><input type="checkbox" data-f="${k}" ${r[k] == 1 ? 'checked' : ''}> ${label}</label>`;
    const poolOpts = (sel, empty) => [`<option value="">${empty}</option>`, ...state.organists.map(o => `<option value="${o.id}" ${String(o.id) === String(sel) ? 'selected' : ''}>${esc(name(o))}${o.City ? ` (${esc(o.City)})` : ''}</option>`)].join('');
    const orgOpts = poolOpts(r.OrganistID, '— open —');
    const statusSel = `<label class="rec-status-wrap"><span>Status</span><select class="field-select" data-f="Status">${Object.entries(state.statuses).map(([k, l]) => `<option value="${k}" ${k === r.Status ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    const { el, close } = openModal(`
        ${head(isNew ? 'New recital' : esc(allNames(r) || r.Title || 'Recital'), isNew ? 'Costs: fee, flight, hotel and other expenses' : `Season ${esc(r.Season)}${r.Archived == 1 ? ' · archived' : ''}`, statusSel)}
        <section class="rec-sec">
            <h4>Recital</h4>
            <div class="rec-grid-2">
                <label class="rec-field"><span>Organist</span><div class="rec-inline"><select class="field-select" data-f="OrganistID">${orgOpts}</select><button type="button" class="btn btn-secondary btn-sm" data-act="neworg" title="Add an organist to the pool">+ New</button></div></label>
                <div class="rec-field"><span>From the pool</span><div class="rec-contact" data-contact></div></div>
                <div class="rec-field rec-wide"><span>With (duo, ensemble, live painting …)</span><div class="rec-perfs" data-perfs></div>
                    <div><button type="button" class="btn btn-secondary btn-sm" data-act="addperf" title="Another performer with their own role and fee">+ Add performer</button></div></div>
                ${f('Title', 'Title (optional)', 'text', 'placeholder="e.g. Advent Organ Recital"')}
                <div class="rec-grid-2 rec-tight">${f('Day', 'Date', 'date')}${f('StartTime', 'Time', 'time')}</div>
                <div class="rec-field rec-wide"><span>In Services</span><div class="rec-service" data-service></div></div>
            </div>
        </section>
        <section class="rec-sec">
            <h4>Costs</h4>
            <div class="rec-costs">
                <div class="rec-cost"><span class="rec-cost-ic">🎼</span>${amt('Fee', 'Fee (honorarium)')}${f('FeePaidAt', 'Fee paid on', 'date')}<span class="rec-cost-sum" data-sum="fee"></span><div class="rec-cost-flag rec-sub" data-feenote></div></div>
                <div class="rec-cost"><span class="rec-cost-ic">✈️</span>${amt('Flight', 'Flight')}${f('FlightNote', 'Route / airline', 'text', 'placeholder="e.g. LHR → SNA, round trip"')}<span class="rec-cost-sum" data-sum="flight"></span><div class="rec-cost-flag">${box('FlightBooked', 'Booked')}</div></div>
                <div class="rec-cost"><span class="rec-cost-ic">🏨</span>
                    <div class="rec-grid-2 rec-tight">${f('HotelNights', 'Nights', 'number', 'min="0" step="1"')}${amt('HotelRate', 'Rate / night')}</div>
                    ${f('HotelName', 'Hotel')}<span class="rec-cost-sum" data-sum="hotel"></span><div class="rec-cost-flag">${box('HotelBooked', 'Booked')}</div></div>
                <div class="rec-cost"><span class="rec-cost-ic">➕</span>${amt('OtherCost', 'Other costs')}${f('OtherNote', 'What', 'text', 'placeholder="e.g. rental car, meals, page turner"')}<span class="rec-cost-sum" data-sum="other"></span></div>
                <div class="rec-cost rec-cost-total"><span></span><span>Total</span><span></span><span class="rec-cost-sum" data-sum="total"></span></div>
            </div>
        </section>
        <section class="rec-sec">
            <div class="rec-grid-2">
                <label class="rec-field"><span>Program</span><textarea class="field-input" rows="4" data-f="Program" placeholder="Pieces, one per line">${v('Program')}</textarea></label>
                <label class="rec-field"><span>Notes</span><textarea class="field-input" rows="4" data-f="Notes">${v('Notes')}</textarea></label>
            </div>
        </section>
        <div class="rec-foot">
            ${isNew ? '' : `<button type="button" class="btn btn-secondary" data-act="archive">${r.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button><button type="button" class="btn btn-danger" data-act="delete">Delete</button>`}
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${isNew ? 'Create recital' : 'Save'}</button>
        </div>`, 'rec-detail');

    const val = (k) => el.querySelector(`[data-f="${k}"]`);
    /* Weitere Mitwirkende: je Zeile Person aus dem Pool, Rolle, Honorar, bezahlt am. Stand lebt in `performers`. */
    const perfBox = el.querySelector('[data-perfs]');
    const readPerfs = () => perfBox.querySelectorAll('[data-perf]').forEach((row, i) => {
        const p = performers[i];
        row.querySelectorAll('[data-p]').forEach(inp => { p[inp.dataset.p] = inp.value.trim(); });
    });
    const drawPerfs = () => {
        perfBox.innerHTML = performers.length ? performers.map((p, i) => `<div class="rec-perf" data-perf="${i}">
                <select class="field-select" data-p="OrganistID" aria-label="Performer">${poolOpts(p.OrganistID, '— choose from the pool —')}</select>
                <input type="text" class="field-input" data-p="Role" value="${esc(p.Role ?? '')}" placeholder="Role, e.g. live painting, trumpet" aria-label="Role" autocomplete="off">
                <span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-p="Fee" value="${esc(p.Fee ?? '')}" placeholder="Fee" aria-label="Fee" autocomplete="off"></span>
                <input type="date" class="field-input" data-p="FeePaidAt" value="${esc(p.FeePaidAt ?? '')}" title="Fee paid on" aria-label="Fee paid on">
                <button type="button" class="rec-x rec-perf-x" data-act="delperf" data-i="${i}" aria-label="Remove" title="Remove">×</button>
            </div>`).join('') : '<span class="rec-sub">Only the organist. Add a second organist, an instrumentalist or a painter with their own fee.</span>';
    };
    const drawSums = () => {
        readPerfs();
        const c = costs({ Fee: val('Fee').value, Flight: val('Flight').value, HotelNights: val('HotelNights').value, HotelRate: val('HotelRate').value, OtherCost: val('OtherCost').value, Performers: performers });
        for (const k of Object.keys(c)) el.querySelector(`[data-sum="${k}"]`).textContent = money(c[k]);
        const extra = performers.filter(p => p.OrganistID && num(p.Fee));
        el.querySelector('[data-feenote]').textContent = extra.length
            ? `All fees: organist ${money(num(val('Fee').value))} + ${extra.map(p => `${name(orgById(p.OrganistID)) || 'performer'} ${money(num(p.Fee))}`).join(' + ')}`
            : '';
    };
    const drawContact = () => {
        const o = orgById(val('OrganistID').value);
        el.querySelector('[data-contact]').innerHTML = o
            ? `<span class="rec-contact-name">${esc(name(o))}</span><span class="rec-sub">${esc([place(o), o.HomeAirport ? `✈ ${o.HomeAirport}` : '', o.FeeExpected != null ? `expects ${money(o.FeeExpected)}` : ''].filter(Boolean).join(' · ') || 'No details yet')}</span>`
            : '<span class="rec-sub">Choose an organist — or leave open while planning the date.</span>';
    };
    /* Der Dienst vom Typ Concert ist der Kalender-Eintrag. Mit Dienst: anzeigen (+ Unlink). Ohne Dienst, mit Datum:
       „Create a new service" oder einen Concert-Dienst des Tages verknüpfen (service = 'new' | id im Speichern). */
    const svcBox = el.querySelector('[data-service]');
    let svcDay = '';
    const drawService = async () => {
        const day = val('Day').value;
        if (r.DiensteID) {
            svcBox.innerHTML = `<span class="rec-contact"><span class="rec-contact-name">📅 In Services${r.Day ? `: ${esc(weekday(r.Day))}, ${esc(fmtDate(r.Day))}${r.StartTime ? ` · ${esc(fmtTime(r.StartTime))}` : ''}` : ''}</span><span class="rec-sub">Date, time and title are written to the service when you save.${TENTATIVE.includes(val('Status').value) ? ' While the recital is in planning or invited, the service shows as “Tentative”; it becomes firm once you set Confirmed.' : ''}</span></span>
                <button type="button" class="btn btn-secondary btn-sm" data-act="unlink" title="Keep the service, but no longer as this recital’s calendar entry">Unlink</button>`;
            return;
        }
        if (!day) { svcBox.innerHTML = '<span class="rec-sub">Enter a date — the recital then gets a service of the type Concert in Services, the calendar feed and the year plan.</span>'; return; }
        if (day === svcDay && svcBox.querySelector('select')) return;
        svcDay = day;
        let list = [];
        try { list = (await api(`action=services&day=${encodeURIComponent(day)}&id=${id || 0}`)).services || []; } catch { list = []; }
        if (svcDay !== val('Day').value) return;   // inzwischen anderes Datum
        const free = list.filter(x => !x.linked);
        svcBox.innerHTML = `<select class="field-select" data-svc>
            <option value="new">Create a new service (type Concert) on ${esc(fmtDate(day))}</option>
            ${free.map(x => `<option value="${x.id}">Link to: ${esc(x.time ? formatClock(x.time) : 'no time')} · ${esc(x.title || 'Concert')}</option>`).join('')}</select>
            ${list.length > free.length ? `<span class="rec-sub">${list.length - free.length} concert service${list.length - free.length === 1 ? '' : 's'} on this day already belong${list.length - free.length === 1 ? 's' : ''} to another recital or rental.</span>` : ''}`;
    };
    drawPerfs(); drawSums(); drawContact(); drawService();
    perfBox.addEventListener('input', (e) => { if (e.target.dataset.p === 'Fee') drawSums(); });
    perfBox.addEventListener('change', (e) => {
        if (e.target.dataset.p !== 'OrganistID') return;
        // Honorar aus dem Pool vorschlagen, solange noch keins eingetragen ist
        const row = e.target.closest('[data-perf]');
        const o = orgById(e.target.value);
        const fee = row.querySelector('[data-p="Fee"]');
        if (o && !fee.value && o.FeeExpected != null) fee.value = o.FeeExpected;
        drawSums();
    });
    val('Day').addEventListener('change', drawService);
    el.addEventListener('input', (e) => { if (e.target.matches('[data-f]')) drawSums(); });
    val('OrganistID').addEventListener('change', () => {
        drawContact();
        // Neues Recital: Gage und Flug aus dem Pool übernehmen, solange noch nichts eingetragen ist
        const o = orgById(val('OrganistID').value);
        if (!o) return;
        if (!val('Fee').value && o.FeeExpected != null) val('Fee').value = o.FeeExpected;
        if (!val('Flight').value) val('Flight').value = isDomestic(o) ? s.flightDomestic : s.flightInternational;
        drawSums();
    });
    setTimeout(() => (isNew && !opts.organistId ? val('OrganistID') : val('Day'))?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'addperf') {
            readPerfs();
            performers.push({ OrganistID: '', Role: '', Fee: '', FeePaidAt: '' });
            drawPerfs(); drawSums();
            perfBox.querySelector(`[data-perf="${performers.length - 1}"] select`)?.focus();
        }
        if (act === 'delperf') {
            readPerfs();
            performers.splice(Number(e.target.closest('[data-i]').dataset.i), 1);
            drawPerfs(); drawSums();
        }
        if (act === 'neworg') openOrganist(null, (o) => {
            state.organists.push(o);
            const sel = val('OrganistID');
            sel.insertAdjacentHTML('beforeend', `<option value="${o.id}">${esc(name(o))}</option>`);
            perfBox.querySelectorAll('select[data-p="OrganistID"]').forEach(x => x.insertAdjacentHTML('beforeend', `<option value="${o.id}">${esc(name(o))}</option>`));
            sel.value = String(o.id);
            sel.dispatchEvent(new Event('change'));
        });
        if (act === 'save') {
            const fields = { Season: r.Season || (state.season === 'all' ? state.currentSeason : state.season) };
            el.querySelectorAll('[data-f]').forEach(i => { fields[i.dataset.f] = i.type === 'checkbox' ? (i.checked ? 1 : 0) : i.value.trim(); });
            const service = el.querySelector('[data-svc]')?.value || null;   // nur ohne Dienst: 'new' | DiensteID
            readPerfs();
            if (performers.some(p => !p.OrganistID && (p.Role || p.Fee))) { notify.warning('Please choose a person for each performer — or remove the row.'); return; }
            const perfList = performers.filter(p => p.OrganistID).map(p => ({ id: p.id || 0, OrganistID: p.OrganistID, Role: p.Role, Fee: p.Fee, FeePaidAt: p.FeePaidAt }));
            try {
                const res = await post({ action: 'save', id: id || 0, fields, service, performers: perfList });
                close();
                notify.success(isNew ? (res.recital?.DiensteID ? 'Recital created and added to Services' : 'Recital created') : 'Saved');
                if (state.view === 'recitals' && state.season !== 'all') state.season = res.recital.Season;
                await load();
            } catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'archive', id, archived: r.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'unlink') {
            if (!(await confirm({ title: 'Unlink service', message: 'The service stays in Services, but is no longer this recital’s calendar entry. The recital then shows “Not in Services”.', confirmText: 'Unlink' }))) return;
            try { await post({ action: 'unlink', id }); r.DiensteID = null; drawService(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete recital', message: 'Delete this recital with all its costs?', danger: true, confirmText: 'Delete' }))) return;
            const deleteService = await askDeleteService(id);
            try {
                const res = await post({ action: 'delete', id, deleteService });
                close(); notify.success(res.serviceDeleted ? 'Deleted, with its service' : 'Deleted'); await load();
            } catch (err) { notify.error(err.message); }
        }
    });
}

/** Vor dem Löschen: hängt ein Dienst dran, der weder Musik noch Besetzung trägt, fragen, ob er mitgeht. */
async function askDeleteService(id) {
    let svc = null;
    try { svc = (await api(`action=service&id=${id}`)).service; } catch { svc = null; }
    if (!svc) return false;
    if (!svc.deletable) { notify.info('Its service stays in Services: it has music or musicians.'); return false; }
    return confirm({ title: 'Also delete the service?', message: `This recital is in Services on ${fmtDate(svc.day)}${svc.time ? ` at ${formatClock(svc.time)}` : ''}. Delete that service too? “Keep” leaves it in Services.`, confirmText: 'Delete service', cancelText: 'Keep' });
}

/** Organist im Pool anlegen/bearbeiten. onSaved(organist) z. B. aus dem Recital-Fenster. */
function openOrganist(id, onSaved) {
    const o = id ? (state.pool.find(x => String(x.id) === String(id)) || state.organists.find(x => String(x.id) === String(id)) || {}) : { Status: 'idea' };
    const v = (k) => esc(o[k] ?? '');
    const f = (k, label, type = 'text', ph = '') => `<label class="rec-field"><span>${label}</span><input type="${type}" class="field-input" data-o="${k}" value="${v(k)}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    const { el, close } = openModal(`
        ${head(id ? esc(name(o)) : 'Add organist to the pool', id ? esc([place(o), Number(o.RecitalCount) ? `${o.RecitalCount} recital${o.RecitalCount == 1 ? '' : 's'}` : '', o.Archived == 1 ? 'archived' : ''].filter(Boolean).join(' · ')) : 'Organists you would like to invite')}
        <div class="rec-grid-2">
            ${f('FirstName', 'First name')}${f('LastName', 'Last name')}
            ${f('City', 'City')}${f('Country', 'Country', 'text', 'e.g. USA, Germany, UK')}
            ${f('HomeAirport', 'Home airport', 'text', 'e.g. LAX, FRA')}${f('Website', 'Website', 'url', 'https://')}
            ${f('Email', 'Email', 'email')}${f('Phone', 'Phone', 'tel')}
            ${f('Agency', 'Agency / management', 'text', 'e.g. Karen McFarlane Artists')}${f('AgentName', 'Agent')}
            ${f('AgentEmail', 'Agent email', 'email')}
            <label class="rec-field"><span>Fee expectation</span><span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-o="FeeExpected" value="${v('FeeExpected')}" placeholder="e.g. 2500" autocomplete="off"></span></label>
            ${f('FeeNote', 'Fee note', 'text', 'e.g. plus travel · negotiable · incl. masterclass')}
            ${f('Specialty', 'Repertoire / specialty', 'text', 'e.g. French Romantic, improvisation, Bach')}
            <label class="rec-field"><span>Status</span><select class="field-select" data-o="Status">${Object.entries(state.poolStatuses).map(([k, l]) => `<option value="${k}" ${k === o.Status ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
            <div class="rec-field"><span>Rating</span><div class="rec-rate" data-rate="${Number(o.Rating) || 0}">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-star="${n}" class="${n <= (Number(o.Rating) || 0) ? 'on' : ''}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div></div>
            <label class="rec-field rec-wide"><span>Notes</span><textarea class="field-input" rows="3" data-o="Notes" placeholder="Heard them where? Recommended by? Programs they offered…">${v('Notes')}</textarea></label>
        </div>
        <div class="rec-foot">
            ${id ? `<button type="button" class="btn btn-secondary" data-act="archive">${o.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button><button type="button" class="btn btn-danger" data-act="delete">Delete</button>` : ''}
            <span style="flex:1"></span>
            ${id && o.Archived != 1 && !onSaved ? '<button type="button" class="btn btn-secondary" data-act="plan">🎹 Plan recital</button>' : ''}
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${id ? 'Save' : 'Add to pool'}</button>
        </div>`, 'rec-small');
    setTimeout(() => el.querySelector('[data-o="FirstName"]')?.focus(), 50);
    const rate = el.querySelector('.rec-rate');
    const collect = () => {
        const org = {};
        el.querySelectorAll('[data-o]').forEach(i => { org[i.dataset.o] = i.value.trim(); });
        org.Rating = Number(rate.dataset.rate) || '';
        return org;
    };
    const save = async () => {
        const org = collect();
        if (!org.FirstName && !org.LastName) { notify.warning('Please enter a name.'); return null; }
        const res = await post({ action: 'organist_save', id: id || 0, organist: org });
        return res.organist;
    };
    el.addEventListener('click', async (e) => {
        const star = e.target.closest('[data-star]');
        if (star) {
            const n = Number(star.dataset.star);
            rate.dataset.rate = String(Number(rate.dataset.rate) === n ? 0 : n);   // gleicher Stern nochmal = keine Bewertung
            rate.querySelectorAll('[data-star]').forEach(b => b.classList.toggle('on', Number(b.dataset.star) <= Number(rate.dataset.rate)));
            return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save' || act === 'plan') {
            try {
                const saved = await save();
                if (!saved) return;
                close();
                if (onSaved) { notify.success(`${name(saved)} added to the pool`); onSaved(saved); return; }
                notify.success(id ? 'Saved' : `${name(saved)} added to the pool`);
                await load();
                if (act === 'plan') openRecital(null, { organistId: saved.id });
            } catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'organist_archive', id, archived: o.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Remove organist', message: `Remove ${name(o)} from the pool?`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'organist_delete', id }); close(); notify.success('Deleted'); await load(); } catch (err) { notify.error(err.message); }
        }
    });
}

/** Andere Kirche anlegen/bearbeiten. */
function openChurch(id) {
    const c = id ? (state.churches.find(x => String(x.id) === String(id)) || {}) : {};
    const v = (k) => esc(c[k] ?? '');
    const f = (k, label, type = 'text', ph = '') => `<label class="rec-field"><span>${label}</span><input type="${type}" class="field-input" data-c="${k}" value="${v(k)}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    const { el, close } = openModal(`
        ${head(id ? esc(c.Name) : 'Add church', id ? esc([c.City, c.State].filter(Boolean).join(', ') + (c.Archived == 1 ? ' · archived' : '')) : 'Another church with an organ recital series')}
        <div class="rec-grid-2">
            <label class="rec-field rec-wide"><span>Church</span><input type="text" class="field-input" data-c="Name" value="${v('Name')}" placeholder="e.g. St. Mary’s Cathedral" autocomplete="off"></label>
            ${f('City', 'City')}${f('State', 'State / country', 'text', 'e.g. CA')}
            ${f('SeriesName', 'Series name', 'text', 'e.g. Friday Organ Recitals')}${f('Schedule', 'When', 'text', 'e.g. first Friday, 7:30 PM')}
            ${f('Organ', 'Organ', 'text', 'e.g. Schoenstein, IV/120')}${f('Website', 'Website', 'url', 'https://')}
            ${f('ContactName', 'Contact')}${f('ContactEmail', 'Contact email', 'email')}
            ${f('Phone', 'Phone', 'tel')}
            <label class="rec-field rec-wide"><span>Notes</span><textarea class="field-input" rows="3" data-c="Notes" placeholder="Organists they had, fees, ticketing, audience…">${v('Notes')}</textarea></label>
        </div>
        <div class="rec-foot">
            ${id ? `<button type="button" class="btn btn-secondary" data-act="archive">${c.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button><button type="button" class="btn btn-danger" data-act="delete">Delete</button>` : ''}
            <span style="flex:1"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">${id ? 'Save' : 'Add church'}</button>
        </div>`, 'rec-small');
    setTimeout(() => el.querySelector('[data-c="Name"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const church = {};
            el.querySelectorAll('[data-c]').forEach(i => { church[i.dataset.c] = i.value.trim(); });
            if (!church.Name) { notify.warning('Please enter the church.'); return; }
            try { await post({ action: 'church_save', id: id || 0, church }); close(); notify.success(id ? 'Saved' : `${church.Name} added`); await load(); }
            catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'church_archive', id, archived: c.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Remove church', message: `Remove ${c.Name} from the list?`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'church_delete', id }); close(); notify.success('Deleted'); await load(); } catch (err) { notify.error(err.message); }
        }
    });
}

function editBudget(season) {
    const current = season === state.season ? state.budget : state.budgets?.[season];
    const { el, close } = openModal(`
        ${head(`Budget ${esc(season)}`, 'Total for fees, flights, hotels and other costs of the season')}
        <label class="rec-field"><span>Budget</span><span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-budget-in value="${esc(current ?? '')}" placeholder="e.g. 20000" autocomplete="off"></span></label>
        <div class="rec-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">Save</button></div>`, 'rec-tiny');
    const inp = el.querySelector('[data-budget-in]');
    setTimeout(() => { inp.focus(); inp.select(); }, 50);
    const save = async () => {
        try { await post({ action: 'budget_save', season, amount: inp.value.trim() }); close(); await load(); }
        catch (err) { notify.error(err.message); }
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    el.addEventListener('click', (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') save();
    });
}

// ============================================================
// EINSTELLUNGEN
// ============================================================

function renderSettings() {
    const box = state.root.querySelector('#recSettings');
    const s = state.settings;
    const budgets = s.budgets || {};
    const seasons = [...new Set([...state.seasons, ...Object.keys(budgets)])].sort();
    const amt = (k, label, hint) => `<label class="rec-field"><span>${label}</span><span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-s="${k}" value="${esc(s[k] ?? '')}" autocomplete="off"></span>${hint ? `<span class="rec-sub">${hint}</span>` : ''}</label>`;
    box.innerHTML = `<div class="rec-settings">
        <div class="card rec-set-card">
            <h3>Defaults for new recitals</h3>
            <p class="rec-sub">Pre-filled when you plan a recital from the Organist Pool — you can change every value per recital.</p>
            <div class="rec-grid-4">
                <label class="rec-field"><span>Hotel nights</span><input type="number" min="0" step="1" class="field-input" data-s="nights" value="${esc(s.nights)}"></label>
                ${amt('hotelRate', 'Hotel rate / night')}
                ${amt('flightDomestic', 'Flight estimate (USA)', 'organist lives in the USA')}
                ${amt('flightInternational', 'Flight estimate (international)', 'any other country')}
            </div>
        </div>
        <div class="card rec-set-card">
            <h3>Budget per season</h3>
            <p class="rec-sub">Season = July to June. Leave empty for no budget.</p>
            <div class="rec-grid-4">${seasons.map(se => `<label class="rec-field"><span>Season ${esc(se)}</span><span class="rec-amt"><span>$</span><input type="text" inputmode="decimal" class="field-input" data-b="${esc(se)}" value="${esc(budgets[se] ?? '')}" autocomplete="off"></span></label>`).join('')}</div>
        </div>
        <div class="rec-foot"><span style="flex:1"></span><button type="button" class="btn btn-primary" data-act="savesettings">Save settings</button></div>
    </div>`;
    box.querySelector('[data-act="savesettings"]').addEventListener('click', async () => {
        const settings = {};
        box.querySelectorAll('[data-s]').forEach(i => { settings[i.dataset.s] = num(i.value); });
        try {
            await post({ action: 'settings_save', settings });
            // Budgets einzeln (leer = entfernen)
            for (const i of box.querySelectorAll('[data-b]')) {
                const before = budgets[i.dataset.b] ?? '';
                if (String(before) !== i.value.trim()) await post({ action: 'budget_save', season: i.dataset.b, amount: i.value.trim() });
            }
            notify.success('Settings saved');
            await load();
        } catch (err) { notify.error(err.message); }
    });
}
