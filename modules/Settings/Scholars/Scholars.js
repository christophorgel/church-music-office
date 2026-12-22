/**
 * /modules/Settings/Scholars/Scholars.js — Menü „Scholars" (seit 10.10.2026, nur oberster Admin).
 * Choral Scholars der Gemeinde je Saison (Juli–Juni): Bewerbung (Felder des Formulars), Vorsingen, Angebot, Aufnahme in den
 * Chor (Benutzer anlegen oder verknüpfen), Stipendium, wöchentlicher Unterricht (Lessons), Programmbeschreibung und
 * Bewerbungsformular als PDF (ScholarDocument.js) mit Versand an Scholar und Eltern, Checkliste, Dokumente, Verlauf.
 * Server: api/scholars.php. Lebenszyklus: init() rendert bei jedem Besuch aus `state` neu. Optik: Scholars.css (wie Patrons).
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { renderSettings } from './ScholarSettings.js';
import { buildProgramPdf, buildApplicationPdf, programFileName, applicationFileName, pdfBase64 } from './ScholarDocument.js';
import { daysBetween as daysFromTo, formatClock, formatDay, parseDay } from '/src/core/parish-time.js';
const daysBetween = (a, b) => { try { return daysFromTo(String(a).slice(0, 10), String(b).slice(0, 10)); } catch { return NaN; } };

const API = '/api/scholars.php';
const VIEWS = { scholars: ['🎓', 'Scholars'], lessons: ['🎹', 'Lessons'], settings: ['⚙️', 'Settings'] };
const OPEN = ['applied', 'audition', 'offered', 'active'];
const STEPS = ['applied', 'audition', 'offered', 'active', 'completed'];
const STATUS_TINT = { applied: 'tint-blue', audition: 'tint-purple', offered: 'tint-amber', active: 'tint-green', completed: 'tint-gray', declined: 'tint-red', withdrawn: 'tint-red' };

const state = {
    view: 'scholars', archived: false, filter: 'open', flag: '', program: '', q: '', season: '',
    list: [], counts: { active: 0, archived: 0 }, seasons: [], programs: {}, statuses: {}, lessonKinds: {}, docKinds: {}, voices: [], settings: {}, church: {},
    today: '', checklistTotal: 0, root: null, lessons: [], lessonScholars: [],
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const fmtDate = (d) => (d ? formatDay(String(d).slice(0, 10), 'medium') : '');
// Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM[:SS]', conNow()/patNow()/schNow() in PHP), kein Zeitpunkt
const fmtDateTime = (d) => (d ? [formatDay(String(d).slice(0, 10), 'weekday'), formatClock(String(d).slice(11, 16))].filter(Boolean).join(', ') : '');
const money = (n) => { const v = Number(n || 0); return '$' + (Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })); };
const seasonLabel = (s) => String(s || '').replace('-', '/');
const chip = (kind, text, title = '') => `<span class="sch-chip is-${kind}" ${title ? `title="${esc(title)}"` : ''}>${esc(text)}</span>`;
const statusPill = (s) => `<span class="ip-pill ${STATUS_TINT[s] || 'tint-gray'} sch-status-pill">${esc(state.statuses[s] || s)}</span>`;
const voiceLabel = (id) => state.voices.find(v => String(v.id) === String(id))?.label || '';
const weeksExpected = (s) => { const start = s.StartDate || `${String(state.season).slice(0, 4)}-09-01`; const end = s.EndDate && s.EndDate < state.today ? s.EndDate : state.today; const d = daysBetween(start, end); return d > 0 ? Math.floor(d / 7) : 0; };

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

/** Platzhalter füllen — gleiche Liste wie schFill in api/scholars-lib.php. */
export function fill(text, s = null, season = '') {
    const c = state.church || {}, st = state.settings || {};
    const first = (s?.FirstName || '').trim().split(/\s+/)[0] || 'there';
    const audition = s?.AuditionAt ? fmtAudition(s.AuditionAt) : '(date and time to be arranged)';
    const rep = { first, name: s?.Name || '', parents: (s?.ParentNames || '').trim() || 'Parents', season: seasonLabel(season || s?.Season || state.season),
        stipend: money(s?.StipendAmount != null && s?.StipendAmount !== '' ? s.StipendAmount : st.stipend), openings: st.openings || '', lessonMinutes: String(st.lessonMinutes || 30),
        payoutDay: st.payoutDay || '', rehearsalDay: st.rehearsalDay || '', rehearsalTime: st.rehearsalTime || '', massTime: st.massTime || '', warmupTime: st.warmupTime || '',
        auditionDate: audition, church: c.church || '', churchShort: c.churchShort || '', address: c.address || '', phone: c.phone || '',
        director: c.director || '', directorTitle: c.directorTitle || '', directorPhone: c.directorPhone || '', directorEmail: c.directorEmail || '' };
    return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in rep ? rep[k] : m));
}
function fmtAudition(dt) {
    // Wanduhrzeit der Pfarrei ('YYYY-MM-DD[ T]HH:MM')
    const s = String(dt);
    const date = parseDay(s.slice(0, 10));
    if (!date) return s;
    const day = formatDay(date, { weekday: 'long', month: 'numeric', day: 'numeric', year: 'numeric' });
    const time = /^\d{2}:\d{2}/.test(s.slice(11, 16)) ? s.slice(11, 16) : '00:00';
    return time !== '00:00' ? `${day} at ${formatClock(time).toLowerCase()}` : day;
}

// ============================================================
// SEITE
// ============================================================

export default async function init() {
    const root = document.getElementById('scholars-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#schSearch').value = state.q;
    root.querySelector('#schSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderCurrent(); });
    root.querySelector('#schProgram').addEventListener('change', (e) => { state.program = e.target.value; renderCurrent(); });
    root.querySelector('#schSeason').addEventListener('change', (e) => { state.season = e.target.value; load(); });
    const onFilterClick = (e) => {
        const b = e.target.closest('[data-filter], [data-flag]');
        if (!b) return;
        if (b.dataset.filter) { state.filter = b.dataset.filter; state.flag = ''; }
        else if (b.dataset.flag === '') { state.flag = ''; state.filter = 'open'; }
        else state.flag = state.flag === b.dataset.flag ? '' : b.dataset.flag;
        renderFilters(); renderTable();
    };
    root.querySelector('#schFilters').addEventListener('click', onFilterClick);
    root.querySelector('#schSummary').addEventListener('click', onFilterClick);
    root.querySelector('#schArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; load(); });
    root.querySelector('#schAdd').addEventListener('click', () => openNewScholar());
    root.querySelector('#schAddLesson').addEventListener('click', () => openQuickLesson());
    root.querySelector('#schDescription').addEventListener('click', () => openPdf('description', null));
    root.querySelector('#schBlankForm').addEventListener('click', () => openPdf('application', null));
    root.querySelector('#schViews').addEventListener('click', (e) => {
        const v = e.target.closest('[data-view]')?.dataset.view;
        if (!v || v === state.view) return;
        state.view = v;
        load();
    });
    root.querySelector('#schTable').addEventListener('click', onTableClick);
    let openId = null;
    try { openId = sessionStorage.getItem('scholars.open'); sessionStorage.removeItem('scholars.open'); } catch { /* egal */ }
    if (openId) state.view = 'scholars';
    await load();
    if (openId) openScholar(Number(openId));
}

async function load() {
    const root = state.root;
    if (!root) return;
    renderViews();
    const v = state.view;
    const isList = v === 'scholars';
    root.querySelector('#schToolbar').hidden = v === 'settings';
    root.querySelector('#schFilters').hidden = !isList;
    root.querySelector('#schSummary').hidden = !isList;
    root.querySelector('#schCard').hidden = v === 'settings';
    root.querySelector('#schSettings').hidden = v !== 'settings';
    root.querySelector('#schProgram').hidden = !isList;
    for (const id of ['schArchiveToggle', 'schAdd', 'schDescription', 'schBlankForm']) root.querySelector('#' + id).hidden = !isList;
    root.querySelector('#schAddLesson').hidden = v !== 'lessons';
    if (v === 'settings') { renderSettings(root.querySelector('#schSettings'), { api, post, fill }); return; }
    root.querySelector('#schTable').innerHTML = '<div class="sch-empty">Loading…</div>';
    try {
        if (isList) {
            const d = await api(`action=list${state.archived ? '&archived=1' : ''}&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { list: d.scholars || [], counts: d.counts, season: d.season, seasons: d.seasons, programs: d.programs, statuses: d.statuses, lessonKinds: d.lessonKinds, docKinds: d.docKinds,
                                   voices: d.voices, settings: d.settings, church: d.church || {}, today: d.today, checklistTotal: d.checklistTotal });
            const sel = root.querySelector('#schProgram');
            sel.innerHTML = '<option value="">All programs</option>' + Object.entries(state.programs).map(([k, l]) => `<option value="${k}" ${k === state.program ? 'selected' : ''}>${esc(l)}s</option>`).join('');
        } else {
            const d = await api(`action=lessons&season=${encodeURIComponent(state.season)}`);
            Object.assign(state, { lessons: d.lessons || [], lessonScholars: d.scholars || [], season: d.season, seasons: d.seasons, programs: d.programs, statuses: d.statuses, lessonKinds: d.lessonKinds, docKinds: d.docKinds,
                                   voices: d.voices, settings: d.settings, church: d.church || {}, today: d.today, checklistTotal: d.checklistTotal });
        }
        renderSeasonSelect();
    } catch (e) {
        logger.error('[Scholars] load', e);
        root.querySelector('#schTable').innerHTML = `<div class="sch-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    renderFilters(); renderCurrent();
}

function renderSeasonSelect() {
    const sel = state.root.querySelector('#schSeason');
    const list = [...new Set([...(state.seasons || []), state.season].filter(Boolean))].sort().reverse();
    sel.innerHTML = list.map(s => `<option value="${s}" ${s === state.season ? 'selected' : ''}>Season ${seasonLabel(s)}</option>`).join('');
}

function renderViews() {
    state.root.querySelector('#schViews').innerHTML = Object.entries(VIEWS).map(([k, [icon, label]]) =>
        `<button type="button" role="tab" class="sch-tab${k === state.view ? ' active' : ''}" data-view="${k}" aria-selected="${k === state.view}"><span class="sch-tab-ic" aria-hidden="true">${icon}</span>${label}</button>`).join('');
}

function renderCurrent() {
    if (state.view === 'scholars') renderTable(); else if (state.view === 'lessons') renderLessons();
}

// ------------------------------------------------------------ Liste

const isOpen = (s) => OPEN.includes(s.Status);
const needsAttention = (s) => {
    if (s.Status === 'active') return !s.UserID || !s.AgreementReceivedAt || (s.Lessons?.last ? daysBetween(s.Lessons.last, state.today) > 21 : !!s.StartDate && daysBetween(s.StartDate, state.today) > 21);
    if (s.Status === 'offered') return !s.AgreementSentAt;
    if (s.Status === 'applied') return !s.AuditionAt;
    return false;
};
const FLAGS = {
    active: { label: 'Active scholars', icon: '🎓', tint: 'tint-green', test: (s) => s.Status === 'active' },
    pipeline: { label: 'Applicants', icon: '📬', tint: 'tint-blue', test: (s) => ['applied', 'audition', 'offered'].includes(s.Status) },
    attention: { label: 'Needs attention', icon: '⚠️', tint: 'tint-amber', test: needsAttention },
    unpaid: { label: 'Stipend open', icon: '💵', tint: 'tint-purple', test: (s) => ['active', 'completed'].includes(s.Status) && !s.StipendPaidAt },
};

function renderSummary() {
    const box = state.root.querySelector('#schSummary');
    box.hidden = state.view !== 'scholars' || state.archived;
    if (box.hidden) return;
    const L = state.list;
    const active = L.filter(FLAGS.active.test), pipe = L.filter(FLAGS.pipeline.test), att = L.filter(FLAGS.attention.test), unpaid = L.filter(FLAGS.unpaid.test);
    const lessons = active.reduce((n, s) => n + (s.Lessons?.count || 0), 0), minutes = active.reduce((n, s) => n + (s.Lessons?.minutes || 0), 0);
    const due = unpaid.reduce((n, s) => n + Number(s.StipendAmount || 0), 0);
    const tiles = [
        { key: 'active', icon: '🎓', tint: 'tint-green', label: `Scholars ${seasonLabel(state.season)}`, value: String(active.length), sub: active.length ? active.map(s => s.FirstName).join(', ') : 'No active scholar yet', n: active.length },
        { key: 'pipeline', icon: '📬', tint: 'tint-blue', label: 'Applicants', value: String(pipe.length), sub: pipe.length ? Object.entries(pipe.reduce((a, s) => { a[s.Status] = (a[s.Status] || 0) + 1; return a; }, {})).map(([k, n]) => `${n} ${state.statuses[k].toLowerCase()}`).join(' · ') : 'No open applications', n: pipe.length },
        { key: 'attention', icon: '⚠️', tint: 'tint-amber', label: 'Needs attention', value: String(att.length), sub: att.length ? att.map(s => s.FirstName).slice(0, 3).join(', ') : 'All set', n: att.length },
        { key: 'unpaid', icon: '💵', tint: 'tint-purple', label: 'Stipends open', value: money(due), sub: unpaid.length ? `${unpaid.length} scholar${unpaid.length === 1 ? '' : 's'} · ${lessons} lesson${lessons === 1 ? '' : 's'} (${Math.round(minutes / 60 * 10) / 10} h) so far` : (active.length ? 'All paid' : '—'), n: unpaid.length },
    ];
    box.innerHTML = tiles.map(t => `<button type="button" class="ip-summary-card sch-tile${state.flag === t.key ? ' active' : ''}${!t.n ? ' is-zero' : ''}" data-flag="${t.key}" title="Show only these">
        <span class="ip-icon-chip ${t.tint}">${t.icon}</span>
        <span class="ip-summary-text"><span class="ip-summary-label">${esc(t.label)}</span><span class="ip-summary-value">${esc(t.value)}</span><span class="sch-sub sch-tile-sub">${esc(t.sub)}</span></span></button>`).join('');
}

function renderFilters() {
    const root = state.root;
    const t = root.querySelector('#schArchiveToggle');
    t.classList.toggle('active', state.archived);
    t.textContent = state.archived ? `← Current (${state.counts.active})` : `🗄 Archive (${state.counts.archived})`;
    const f = FLAGS[state.flag];
    const open = state.list.filter(isOpen).length;
    root.querySelector('#schFilters').innerHTML = [['open', `Open (${open})`], ['done', `Finished (${state.list.length - open})`], ['all', `All (${state.list.length})`]]
        .map(([k, l]) => `<button type="button" class="filter-btn${state.filter === k && !f ? ' active' : ''}" data-filter="${k}">${esc(l)}</button>`).join('')
        + (f ? `<button type="button" class="filter-btn active sch-flag-btn" data-flag="" title="Clear this filter">${f.icon} ${esc(f.label)} <span aria-hidden="true">✕</span></button>` : '');
    renderSummary();
}

function visibleRows() {
    const flag = FLAGS[state.flag];
    return state.list.filter(s => {
        if (flag) { if (!flag.test(s)) return false; }
        else {
            if (state.filter === 'open' && !isOpen(s)) return false;
            if (state.filter === 'done' && isOpen(s)) return false;
        }
        if (state.program && s.Program !== state.program) return false;
        if (state.q && ![s.FirstName, s.LastName, s.Email, s.School, s.ParentNames, s.ParentEmails, s.UserName, s.VoiceLabel].join(' ').toLowerCase().includes(state.q)) return false;
        return true;
    });
}

function renderTable() {
    const box = state.root.querySelector('#schTable');
    const rows = visibleRows();
    if (!rows.length) { box.innerHTML = `<div class="sch-empty">${state.archived ? 'No archived scholars in this season.' : state.list.length ? 'No scholars match this filter.' : `No scholars for ${esc(seasonLabel(state.season))} yet — add an applicant with “+ New applicant”.`}</div>`; return; }
    box.innerHTML = `<table class="data-table sch-table"><thead><tr>
        <th>Scholar</th><th>Voice</th><th>Status</th><th>Contact</th><th>Agreement</th><th>Lessons</th><th>Stipend</th><th>Checklist</th></tr></thead><tbody>
        ${rows.map(s => {
            const les = s.Lessons || {}; const exp = s.Status === 'active' ? weeksExpected(s) : 0;
            const lessonsCell = les.count ? `<strong>${les.count}</strong> · ${Math.round(les.minutes / 60 * 10) / 10} h<div class="sch-sub">last ${esc(fmtDate(les.last))}${exp ? ` · ${exp} wk` : ''}</div>` : (s.Status === 'active' ? chip('warn', 'none yet') : '<span class="sch-sub">—</span>');
            return `<tr data-id="${s.id}" class="sch-row${isOpen(s) ? '' : ' is-inactive'}">
            <td><div class="sch-name">${esc(s.Name)}</div><div class="sch-sub">${[esc(state.programs[s.Program] || s.Program), [s.School, s.Grade ? `grade ${s.Grade}` : ''].filter(Boolean).map(esc).join(' · '), s.UserName ? `<span class="sch-chip is-ok" title="In the user list">🎵 ${esc(s.UserName)}</span>` : ''].filter(Boolean).join(' · ')}</div></td>
            <td>${s.VoiceLabel ? `<span class="ip-pill tint-gray">${esc(s.VoiceLabel)}</span>` : '<span class="sch-sub">—</span>'}</td>
            <td>${statusPill(s.Status)}${s.Status === 'audition' && s.AuditionAt ? `<div class="sch-sub">${esc(fmtDateTime(s.AuditionAt))}</div>` : ''}${needsAttention(s) ? '<div class="sch-sub sch-warn">⚠ needs attention</div>' : ''}</td>
            <td>${s.Email ? `<div>${esc(s.Email)}</div>` : ''}${s.Phone ? `<div class="sch-sub">${esc(s.Phone)}</div>` : ''}${s.ParentNames || s.ParentEmails ? `<div class="sch-sub">👪 ${esc(s.ParentNames || s.ParentEmails)}</div>` : ''}${!s.Email && !s.Phone && !s.ParentEmails ? '<span class="sch-sub">—</span>' : ''}</td>
            <td><div class="sch-chips">${s.AgreementReceivedAt ? chip('ok', 'signed ✓', fmtDate(s.AgreementReceivedAt)) : s.AgreementSentAt ? chip('warn', 'sent, not signed', fmtDate(s.AgreementSentAt)) : (['offered', 'active'].includes(s.Status) ? chip('warn', 'not sent') : '<span class="sch-sub">—</span>')}</div></td>
            <td>${lessonsCell}</td>
            <td>${s.StipendAmount != null ? `<div class="sch-fee-amt">${money(s.StipendAmount)}</div>${s.StipendPaidAt ? chip('ok', `paid ${fmtDate(s.StipendPaidAt)}`) : (['active', 'completed'].includes(s.Status) ? `<span class="sch-sub">due ${esc(state.settings.payoutDay || 'at season end')}</span>` : '')}` : '<span class="sch-sub">—</span>'}</td>
            <td><div class="sch-progress" title="${s.ChecklistDone} of ${s.ChecklistTotal} done"><div class="sch-progress-bar"><span style="width:${s.ChecklistTotal ? Math.round(s.ChecklistDone / s.ChecklistTotal * 100) : 0}%"></span></div><span class="sch-sub">${s.ChecklistDone}/${s.ChecklistTotal}</span></div></td></tr>`;
        }).join('')}</tbody></table>`;
}

function onTableClick(e) {
    if (state.view === 'scholars') {
        const tr = e.target.closest('tr[data-id]');
        if (tr) openScholar(Number(tr.dataset.id));
    } else if (state.view === 'lessons') {
        const edit = e.target.closest('[data-ledit]');
        if (edit) { const l = state.lessons.find(x => String(x.id) === edit.dataset.ledit); if (l) openLesson(l.ScholarID, l, () => load()); return; }
        const add = e.target.closest('[data-ladd]');
        if (add) { openLesson(Number(add.dataset.ladd), null, () => load()); return; }
        const tr = e.target.closest('tr[data-scholar]');
        if (tr) openScholar(Number(tr.dataset.scholar));
    }
}

// ------------------------------------------------------------ Unterricht der Saison

function renderLessons() {
    const box = state.root.querySelector('#schTable');
    const rows = state.lessons.filter(l => !state.q || [l.Name, l.Teacher, l.Note, state.lessonKinds[l.Kind]].join(' ').toLowerCase().includes(state.q));
    const perScholar = state.lessonScholars.map(s => {
        const mine = state.lessons.filter(l => l.ScholarID === s.id || String(l.ScholarID) === String(s.id));
        return { ...s, count: mine.length, minutes: mine.reduce((n, l) => n + Number(l.Minutes), 0), last: mine[0]?.Day || null, expected: s.Status === 'active' ? weeksExpected(s) : 0 };
    });
    const head = `<div class="sch-les-head">
        <div class="sch-sub">${state.settings.lessonMinutes} minutes of individual instruction per week are part of the program. Expected = weeks since the scholar started (or September 1) — a rough yardstick, not a rule.</div>
        <div class="sch-les-cards">${perScholar.map(s => `<div class="sch-les-card${s.expected && s.count < s.expected - 2 ? ' is-behind' : ''}" data-scholar="${s.id}">
            <div class="sch-name">${esc(s.Name)} <span class="sch-sub">${esc(state.programs[s.Program] || '')}${s.Status !== 'active' ? ` · ${esc(state.statuses[s.Status])}` : ''}</span></div>
            <div class="sch-les-nums"><strong>${s.count}</strong> lesson${s.count === 1 ? '' : 's'}${s.expected ? ` <span class="sch-sub">of ~${s.expected}</span>` : ''} · ${Math.round(s.minutes / 60 * 10) / 10} h${s.last ? ` · last ${esc(fmtDate(s.last))}` : ''}</div>
            <div class="sch-sub">${esc(s.Instruction || 'Lesson time not arranged yet')}</div>
            <button type="button" class="btn btn-secondary btn-sm" data-ladd="${s.id}">+ Lesson</button></div>`).join('') || '<div class="sch-muted">No active scholars this season.</div>'}</div></div>`;
    if (!rows.length) { box.innerHTML = head + `<div class="sch-empty">No lessons recorded for ${esc(seasonLabel(state.season))} yet.</div>`; return; }
    box.innerHTML = head + `<table class="data-table sch-table"><thead><tr><th>Date</th><th>Scholar</th><th>Lesson</th><th class="sch-money">Minutes</th><th>Teacher</th><th>Note</th><th></th></tr></thead><tbody>
        ${rows.map(l => `<tr data-scholar="${l.ScholarID}" class="sch-row">
            <td>${esc(fmtDate(l.Day))}</td><td><div class="sch-name">${esc(l.Name)}</div></td><td>${esc(state.lessonKinds[l.Kind] || l.Kind)}</td><td class="sch-money">${esc(l.Minutes)}</td>
            <td>${esc(l.Teacher || '')}</td><td class="sch-sub">${esc(l.Note || '')}</td>
            <td><button type="button" class="sch-icon-btn" data-ledit="${l.id}" title="Edit">✎</button></td></tr>`).join('')}</tbody></table>`;
}

// ============================================================
// FENSTER
// ============================================================

function openModal(html, cls) {
    const el = document.createElement('div');
    el.className = `mm-modal sch-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}
const opt = (map, cur, blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') + Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
const voiceOpts = (cur) => `<option value="">—</option>` + state.voices.map(v => `<option value="${v.id}" ${String(v.id) === String(cur ?? '') ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
const autosize = (t) => { t.style.height = 'auto'; t.style.height = Math.max(36, t.scrollHeight + 2) + 'px'; };

/** Scholar-Fenster: Stammdaten (Autosave), Bewerbung, Vorsingen, Stipendium, Aufnahme, Unterricht · Checkliste, Dokumente, Verlauf. */
async function openScholar(id) {
    let d;
    try { d = await api(`action=get&id=${id}`); } catch (e) { notify.error(e.message); return; }
    let s = d.scholar;
    const field = (k, label, type = 'text', extra = '') => `<label class="sch-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${esc(type === 'datetime-local' && s[k] ? String(s[k]).replace(' ', 'T').slice(0, 16) : (s[k] ?? ''))}" autocomplete="off" ${extra}></label>`;
    const area = (k, label, rows = 2, ph = '') => `<label class="sch-field sch-wide"><span>${label}</span><textarea class="field-input" rows="${rows}" data-f="${k}" placeholder="${esc(ph)}">${esc(s[k] || '')}</textarea></label>`;
    const sec = (title, sub = '', attr = '') => `<div class="sch-sec-hd"><h4>${title}</h4><span class="sch-sub" ${attr}>${sub}</span></div>`;
    const { el, close } = openModal(`
        <div class="sch-hd">
            <div class="sch-hd-main"><div class="sch-title" data-title></div><div class="sch-sub" data-subtitle></div></div>
            <div class="sch-hd-actions">
                <label class="sch-status-wrap"><span>Status</span><select class="field-select sch-status" data-status>${opt(state.statuses, s.Status)}</select></label>
                <span class="sch-hd-sep"></span>
                <button type="button" class="btn btn-secondary sch-hd-btn" data-act="pdf-description" title="Program description with acknowledgement page for this scholar">📄 Program</button>
                <button type="button" class="btn btn-secondary sch-hd-btn" data-act="pdf-application" title="Application form filled with this scholar’s data">📝 Application</button>
                <button type="button" class="btn btn-primary sch-hd-btn" data-act="email">✉ Email</button>
                <button type="button" class="sch-x" data-act="close" aria-label="Close" title="Close (Esc)">×</button>
            </div>
        </div>
        <div class="sch-steps" data-steps></div>
        <div class="sch-body">
            <div class="sch-main">
                <section class="sch-sec">
                    ${sec('Student', 'Changes are saved as you go')}
                    <div class="sch-grid-3">
                        ${field('FirstName', 'First name')}${field('LastName', 'Last name')}${field('Birthday', 'Birthday', 'date')}
                        ${field('Email', 'Email', 'email')}${field('Phone', 'Phone', 'tel')}
                        <label class="sch-field"><span>Voice part</span><select class="field-select" data-f="VoiceID">${voiceOpts(s.VoiceID)}</select></label>
                        <label class="sch-field sch-wide"><span>Street address</span><input type="text" class="field-input" data-f="Address" value="${esc(s.Address || '')}" autocomplete="off"></label>
                        <div class="sch-field"><span>City · State · Zip</span><div class="sch-csz"><input type="text" class="field-input" data-f="City" value="${esc(s.City || '')}" placeholder="City" autocomplete="off"><input type="text" class="field-input" data-f="State" value="${esc(s.State || '')}" placeholder="CA" maxlength="2" autocomplete="off"><input type="text" class="field-input" data-f="Zip" value="${esc(s.Zip || '')}" placeholder="Zip" autocomplete="off"></div></div>
                        ${field('School', 'School attending')}${field('Grade', 'Grade', 'text', 'placeholder="e.g. 11"')}
                        <label class="sch-field"><span>Program</span><select class="field-select" data-f="Program">${opt(state.programs, s.Program)}</select></label>
                        ${field('Season', 'Season', 'text', 'placeholder="2026-27" pattern="\\d{4}-\\d{2}"')}
                        ${field('AppliedAt', 'Applied on', 'date')}
                    </div>
                </section>
                <section class="sch-sec">
                    ${sec('Parents and school', 'Parents get a copy of program emails; the family address is also used for the user account')}
                    <div class="sch-grid-3">
                        ${field('ParentNames', 'Parents’ names')}${field('ParentEmails', 'Parents’ emails', 'text', 'placeholder="comma-separated"')}${field('ParentPhones', 'Parents’ phones', 'tel')}
                        ${field('ChoralTeacher', 'Choir director at school')}${field('ChoralTeacherEmail', 'Their email', 'email')}
                    </div>
                </section>
                <section class="sch-sec">
                    ${sec('Application', 'As on the application form')}
                    <div class="sch-grid-2">
                        ${area('ExperienceHS', 'High School musical experience')}
                        ${area('ExperiencePrior', 'Musical experience prior to high school')}
                        ${area('Study', 'Voice or instrument study (teacher, years)')}
                        ${area('Comments', 'Comments')}
                    </div>
                </section>
                <section class="sch-sec">
                    ${sec('Audition')}
                    <div class="sch-grid-2">
                        ${field('AuditionAt', 'Audition date and time', 'datetime-local')}
                        ${area('AuditionNotes', 'Audition notes', 2, 'Range, tone, sight-reading, impression…')}
                    </div>
                </section>
                <section class="sch-sec">
                    ${sec('Scholarship', '', 'data-stipendsum')}
                    <div class="sch-grid-3">
                        ${field('StartDate', 'Started', 'date')}${field('EndDate', 'Ended', 'date')}${field('StipendAmount', 'Stipend ($)', 'text', 'inputmode="decimal"')}
                        <label class="sch-field sch-wide"><span>Weekly instruction</span><input type="text" class="field-input" data-f="Instruction" value="${esc(s.Instruction || '')}" placeholder="e.g. Voice with …, Wednesdays 6:45 pm, choir room" autocomplete="off"></label>
                        <div class="sch-field"><span>Stipend payment</span><div class="sch-inline sch-pay" data-pay></div></div>
                    </div>
                    <div class="sch-field"><span>Choir membership (user account)</span><div class="sch-userlink" data-userlink></div></div>
                </section>
                <section class="sch-sec">
                    ${sec('Lessons', '', 'data-lessonsum')}
                    <div data-lessons></div>
                    <div class="sch-upload-row"><button type="button" class="btn btn-secondary btn-sm" data-act="lesson">+ Lesson</button></div>
                </section>
                <section class="sch-sec">
                    ${sec('Private notes')}
                    <textarea class="field-input sch-notes" rows="3" data-f="Notes" placeholder="Anything worth remembering…">${esc(s.Notes || '')}</textarea>
                </section>
            </div>
            <aside class="sch-side">
                <section class="sch-sec">
                    ${sec('Checklist', '', 'data-clsum')}
                    <div data-checklist></div>
                </section>
                <section class="sch-sec">
                    ${sec('Documents')}
                    <div data-docs></div>
                    <div class="sch-upload-row">${['application', 'recommendation', 'signed', 'other'].map(k => `<label class="btn btn-secondary btn-sm sch-upload-btn">⬆ ${esc(state.docKinds[k])}<input type="file" hidden data-file data-kind="${k}" accept=".pdf,.jpg,.jpeg,.png,.heic,.doc,.docx,.txt"></label>`).join('')}</div>
                </section>
                <section class="sch-sec">
                    ${sec('Activity')}
                    <div class="sch-log-add"><input type="text" class="field-input" data-note placeholder="Add a note (call, conversation…)"><button type="button" class="btn btn-secondary btn-sm" data-act="note">Add</button></div>
                    <div class="sch-log" data-log></div>
                </section>
            </aside>
        </div>
        <div class="sch-ft">
            <button type="button" class="btn btn-secondary" data-act="archive">${s.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button>
            <button type="button" class="btn btn-danger" data-act="delete">Delete</button>
            <span class="sch-ft-hint sch-sub">Added ${esc(fmtDate(s.created_at))}${s.created_by ? ` by ${esc(s.created_by)}` : ''}</span>
        </div>`, 'sch-detail');
    el.querySelectorAll('textarea[data-f]').forEach(t => { autosize(t); t.addEventListener('input', () => autosize(t)); });

    const drawHead = () => {
        el.querySelector('[data-title]').textContent = s.Name;
        el.querySelector('[data-subtitle]').innerHTML = [esc(state.programs[s.Program] || ''), `Season ${esc(seasonLabel(s.Season))}`, s.VoiceLabel ? esc(s.VoiceLabel) : '', [s.School, s.Grade ? `grade ${s.Grade}` : ''].filter(Boolean).map(esc).join(', '), s.Email ? esc(s.Email) : ''].filter(Boolean).join(' · ');
        el.querySelector('[data-status]').value = s.Status;
        const idx = STEPS.indexOf(s.Status);
        el.querySelector('[data-steps]').innerHTML = STEPS.map((k, i) => {
            const done = idx >= i && idx >= 0, next = idx === i - 1;
            const sub = k === 'applied' ? (s.AppliedAt ? fmtDate(s.AppliedAt) : '') : k === 'audition' ? (s.AuditionAt ? fmtDateTime(s.AuditionAt) : '') : k === 'offered' ? (s.AgreementReceivedAt ? 'agreement signed' : s.AgreementSentAt ? 'description sent' : '') : k === 'active' ? (s.StartDate ? `since ${fmtDate(s.StartDate)}` : '') : (s.EndDate ? fmtDate(s.EndDate) : '');
            return `<div class="sch-step${done ? ' is-done' : ''}${next ? ' is-next' : ''}"><span class="sch-step-dot">${done ? '✓' : i + 1}</span><span class="sch-step-txt"><span class="sch-step-label">${esc(state.statuses[k])}</span><span class="sch-sub">${esc(sub)}</span></span></div>`;
        }).join('') + (['declined', 'withdrawn'].includes(s.Status) ? `<div class="sch-step is-cancel"><span class="sch-step-dot">✕</span><span class="sch-step-txt"><span class="sch-step-label">${esc(state.statuses[s.Status])}</span></span></div>` : '');
        el.querySelector('[data-stipendsum]').textContent = s.StipendAmount != null ? `${money(s.StipendAmount)} · ${s.StipendPaidAt ? `paid ${fmtDate(s.StipendPaidAt)}` : `presented on ${state.settings.payoutDay || 'at season end'}`}` : '';
        el.querySelector('[data-pay]').innerHTML = s.StipendPaidAt
            ? `${chip('ok', `Paid ${fmtDate(s.StipendPaidAt)}${s.StipendRef ? ` · #${s.StipendRef}` : ''}`)} <button type="button" class="sch-link" data-act="unpaid">undo</button>`
            : `<button type="button" class="btn btn-secondary btn-sm" data-act="paid">💵 Mark as paid</button>`;
        el.querySelector('[data-userlink]').innerHTML = s.UserID
            ? `<span class="sch-chip is-ok">🎵 ${esc(s.UserName)}</span> <span class="sch-sub">${esc(s.UserEmail || '')}${s.UserFamilyEmail ? ` · family copy ${esc(s.UserFamilyEmail)}` : ''}</span> <button type="button" class="sch-link" data-act="unlink">unlink</button>`
            : `<button type="button" class="btn btn-primary btn-sm" data-act="create-user" title="Creates the user (choir member, voice part, family email = parents) and adds them to the choir chosen in Settings">➜ Create user &amp; add to choir</button> <button type="button" class="btn btn-secondary btn-sm" data-act="link-user">Link existing user…</button>`;
    };
    const drawLessons = () => {
        const L = d.lessons; const mins = L.reduce((n, l) => n + Number(l.Minutes), 0); const exp = s.Status === 'active' ? weeksExpected(s) : 0;
        el.querySelector('[data-lessonsum]').textContent = L.length ? `${L.length} lesson${L.length === 1 ? '' : 's'} · ${Math.round(mins / 60 * 10) / 10} h${exp ? ` · ~${exp} week${exp === 1 ? '' : 's'} so far` : ''}` : (exp ? `none yet · ~${exp} weeks since start` : '');
        el.querySelector('[data-lessons]').innerHTML = L.length ? `<table class="data-table sch-table sch-lessons"><thead><tr><th>Date</th><th>Lesson</th><th class="sch-money">Min</th><th>Teacher</th><th>Note</th><th></th></tr></thead><tbody>
            ${L.slice(0, 40).map(l => `<tr><td>${esc(fmtDate(l.Day))}</td><td>${esc(state.lessonKinds[l.Kind] || l.Kind)}</td><td class="sch-money">${esc(l.Minutes)}</td><td>${esc(l.Teacher || '')}</td><td class="sch-sub">${esc(l.Note || '')}</td><td><button type="button" class="sch-icon-btn" data-ledit="${l.id}" title="Edit">✎</button></td></tr>`).join('')}</tbody></table>${L.length > 40 ? `<div class="sch-sub">… and ${L.length - 40} more (see Lessons)</div>` : ''}`
            : `<div class="sch-muted">Record each ${state.settings.lessonMinutes}-minute lesson here, so you can see at season end what the scholar received.</div>`;
    };
    const drawChecklist = (cl) => {
        d.checklist = cl;
        el.querySelector('[data-clsum]').textContent = `${cl.done} of ${cl.total} done`;
        const groups = [];
        for (const it of cl.items) { let g = groups.find(x => x.name === (it.group || '')); if (!g) { g = { name: it.group || '', items: [] }; groups.push(g); } g.items.push(it); }
        el.querySelector('[data-checklist]').innerHTML = `<div class="sch-progress sch-cl-bar"><div class="sch-progress-bar"><span style="width:${cl.total ? Math.round(cl.done / cl.total * 100) : 0}%"></span></div></div>`
            + groups.map(g => `<div class="sch-cl-g">${g.name ? `<div class="sch-cl-gname"><span>${esc(g.name)}</span><span>${g.items.filter(i => i.done).length}/${g.items.length}</span></div>` : ''}
                ${g.items.map(it => `<div class="sch-cl-row${it.done ? ' is-done' : ''}${it.comment ? ' has-comment' : ''}" data-key="${esc(it.key)}">
                    <label class="sch-check" title="${it.at ? esc(fmtDateTime(it.at)) + (it.by ? ' · ' + esc(it.by) : '') : ''}"><input type="checkbox" data-cl ${it.done ? 'checked' : ''} ${it.key === 'enrolled' ? 'disabled' : ''}> <span>${esc(it.label)}</span></label>
                    ${it.auto ? '<span class="sch-auto" title="Ticked automatically">auto</span>' : '<span></span>'}
                    <input type="text" class="field-input sch-cl-comment" data-clc value="${esc(it.comment || '')}" placeholder="Comment"></div>`).join('')}</div>`).join('');
    };
    const drawDocs = () => {
        const docs = d.documents;
        el.querySelector('[data-docs]').innerHTML = docs.length ? docs.map(x => `<div class="sch-doc" data-doc="${x.id}">
            <div class="sch-doc-main"><a href="${API}?action=doc&id=${x.id}" target="_blank" rel="noopener" class="sch-doc-name" title="${esc(x.OrigName)}${x.Note ? ` — ${esc(x.Note)}` : ''}">${esc(x.OrigName)}</a>
                <div class="sch-sub"><span class="sch-doc-kind k-${esc(x.Kind)}">${esc(state.docKinds[x.Kind] || x.Kind)}</span> ${esc(fmtDate(x.created_at))}${x.Note ? ` · ${esc(x.Note)}` : ''}</div></div>
            <a href="${API}?action=doc&id=${x.id}&download=1" class="sch-icon-btn" title="Download">⬇</a>
            <button type="button" class="sch-icon-btn" data-docdel="${x.id}" title="Remove">✕</button></div>`).join('')
            : '<div class="sch-muted">No documents yet. Upload the application and the recommendation letter here; the program description you send is filed automatically.</div>';
    };
    const drawLog = () => {
        const ICON = { note: '📝', email: '✉️', status: '🔖', document: '📄', checklist: '☑', payment: '💵' };
        el.querySelector('[data-log]').innerHTML = d.activity.length ? d.activity.map(a => `<div class="sch-log-item"><span class="sch-log-ic">${ICON[a.Kind] || '•'}</span><div><div class="sch-log-meta">${esc(fmtDateTime(a.created_at))}${a.created_by ? ` · ${esc(a.created_by)}` : ''}</div>${a.Subject ? `<div class="sch-name">${esc(a.Subject)}</div>` : ''}${a.Body ? `<div class="sch-log-body">${esc(a.Body)}</div>` : ''}</div></div>`).join('') : '<div class="sch-muted">Nothing yet.</div>';
    };
    const applyDetail = (r) => { d = r; s = r.scholar; drawHead(); drawLessons(); drawChecklist(r.checklist); drawDocs(); drawLog(); };
    const reload = async () => { try { applyDetail(await api(`action=get&id=${id}`)); } catch (e) { notify.error(e.message); } };
    applyDetail(d);

    let dirty = false;
    el.addEventListener('change', async (e) => {
        const t = e.target;
        if (t.dataset.f !== undefined) {
            const k = t.dataset.f;
            let v = t.value.trim();
            if (t.type === 'datetime-local' && v) v = v.replace('T', ' ');
            try { const r = await post({ action: 'save', id, scholar: { [k]: v } }); s = r.scholar; d.scholar = s; drawHead(); dirty = true; }
            catch (err) { notify.error(err.message); t.value = s[k] || ''; }
            return;
        }
        if (t.matches('[data-status]')) {
            try { await post({ action: 'status', id, status: t.value }); dirty = true; await reload(); } catch (err) { notify.error(err.message); t.value = s.Status; }
            return;
        }
        if (t.matches('[data-cl]')) {
            const key = t.closest('[data-key]').dataset.key;
            try { const r = await post({ action: 'checklist', id, key, done: t.checked }); drawChecklist(r.checklist); dirty = true; await reload(); } catch (err) { notify.error(err.message); t.checked = !t.checked; }
            return;
        }
        if (t.matches('[data-clc]')) {
            const key = t.closest('[data-key]').dataset.key;
            try { await post({ action: 'checklist', id, key, comment: t.value }); t.closest('.sch-cl-row').classList.toggle('has-comment', !!t.value.trim()); } catch (err) { notify.error(err.message); }
            return;
        }
        if (t.matches('[data-file]')) {
            const f = t.files[0]; const kind = t.dataset.kind; t.value = '';
            if (!f) return;
            const fd = new FormData();
            fd.append('action', 'upload'); fd.append('id', String(id)); fd.append('kind', kind); fd.append('file', f, f.name);
            try { await upload(fd); notify.success(`${f.name} uploaded`); dirty = true; await reload(); } catch (err) { notify.error(err.message); }
        }
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-note]')) { e.preventDefault(); el.querySelector('[data-act="note"]').click(); } });
    el.addEventListener('click', async (e) => {
        const ledit = e.target.closest('[data-ledit]')?.dataset.ledit;
        if (ledit) { const l = d.lessons.find(x => String(x.id) === ledit); if (l) openLesson(id, l, async () => { dirty = true; await reload(); }); return; }
        const docdel = e.target.closest('[data-docdel]')?.dataset.docdel;
        if (docdel) {
            const doc = d.documents.find(x => String(x.id) === docdel);
            if (!(await confirm({ title: 'Remove document', message: `Remove “${doc?.OrigName || 'this file'}”?`, danger: true, confirmText: 'Remove' }))) return;
            try { await post({ action: 'doc_delete', id, docId: Number(docdel) }); dirty = true; await reload(); } catch (err) { notify.error(err.message); }
            return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'close') close();
        if (act === 'lesson') openLesson(id, null, async () => { dirty = true; await reload(); });
        if (act === 'pdf-description') openPdf('description', d, async () => { dirty = true; await reload(); });
        if (act === 'pdf-application') openPdf('application', d, async () => { dirty = true; await reload(); });
        if (act === 'email') openCompose(d, {}, async () => { dirty = true; await reload(); });
        if (act === 'note') {
            const inp = el.querySelector('[data-note]'); const text = inp.value.trim(); if (!text) return;
            try { await post({ action: 'note', id, text }); inp.value = ''; await reload(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'paid') openPaid(s, async () => { dirty = true; await reload(); });
        if (act === 'unpaid') { if (!(await confirm({ title: 'Undo payment', message: 'Remove the payment date from this stipend?', confirmText: 'Undo' }))) return; try { applyDetail(await post({ action: 'paid', id, paid: false })); dirty = true; } catch (err) { notify.error(err.message); } }
        if (act === 'create-user') {
            if (!(await confirm({ title: 'Create user and add to choir', message: `Create a user account for ${s.Name} (choir member${s.VoiceLabel ? `, ${s.VoiceLabel}` : ''}${s.ParentEmails ? `, family copy to ${s.ParentEmails.split(/[,;\s]+/)[0]}` : ''}) and add them to the choir? They will not get a password until you invite them from Users.`, confirmText: 'Create' }))) return;
            try { applyDetail(await post({ action: 'create_user', id })); notify.success('User created and added to the choir'); dirty = true; } catch (err) { notify.error(err.message); }
        }
        if (act === 'link-user') openLinkUser(async (uid) => { try { applyDetail(await post({ action: 'link_user', id, userId: uid })); dirty = true; } catch (err) { notify.error(err.message); } });
        if (act === 'unlink') { try { applyDetail(await post({ action: 'link_user', id, userId: 0 })); dirty = true; } catch (err) { notify.error(err.message); } }
        if (act === 'archive') { try { await post({ action: 'archive', id, archived: s.Archived != 1 }); close(); await load(); } catch (err) { notify.error(err.message); } }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete scholar', message: `Delete ${s.Name} with ${d.lessons.length} lesson${d.lessons.length === 1 ? '' : 's'}, ${d.documents.length} document${d.documents.length === 1 ? '' : 's'} and all notes? This cannot be undone — archiving keeps the history.`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'delete', id }); close(); notify.success('Deleted'); await load(); } catch (err) { notify.error(err.message); }
        }
    });
    const obs = new MutationObserver(() => { if (!document.body.contains(el)) { obs.disconnect(); if (dirty) load(); } });
    obs.observe(document.body, { childList: true });
}

function openNewScholar() {
    const f = (k, label, type = 'text', ph = '') => `<label class="sch-field"><span>${label}</span><input type="${type}" class="field-input" data-o="${k}" placeholder="${esc(ph)}" autocomplete="off"></label>`;
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">New applicant</div><div class="sch-sub">The rest of the application form, audition and documents come next in the scholar’s window.</div></div>
            <div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="sch-grid-2">
            ${f('FirstName', 'First name')}${f('LastName', 'Last name')}
            ${f('Email', 'Email', 'email')}${f('Phone', 'Phone', 'tel')}
            ${f('School', 'School attending')}${f('Grade', 'Grade', 'text', 'e.g. 11')}
            <label class="sch-field"><span>Voice part</span><select class="field-select" data-o="VoiceID">${voiceOpts('')}</select></label>
            <label class="sch-field"><span>Program</span><select class="field-select" data-o="Program">${opt(state.programs, 'choral')}</select></label>
            ${f('ParentNames', 'Parents’ names')}${f('ParentEmails', 'Parents’ emails', 'text', 'comma-separated')}
            <label class="sch-field"><span>Season</span><input type="text" class="field-input" data-o="Season" value="${esc(state.season)}" pattern="\\d{4}-\\d{2}"></label>
            <label class="sch-field"><span>Starts as</span><select class="field-select" data-status><option value="applied">Applicant</option><option value="active">Active scholar (already in the program)</option></select></label>
        </div>
        <div class="sch-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">Add</button></div>`, 'sch-form');
    setTimeout(() => el.querySelector('[data-o="FirstName"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const scholar = {};
            el.querySelectorAll('[data-o]').forEach(i => { scholar[i.dataset.o] = i.value.trim(); });
            try { const r = await post({ action: 'save', id: 0, scholar, status: el.querySelector('[data-status]').value }); close(); notify.success(`${r.scholar.Name} added`); state.season = scholar.Season || state.season; await load(); openScholar(r.id); }
            catch (err) { notify.error(err.message); }
        }
    });
}

/** Unterrichtseinheit anlegen/bearbeiten. */
function openLesson(scholarId, l, onSaved) {
    const who = state.list.find(x => x.id === scholarId) || state.lessonScholars.find(x => x.id === scholarId);
    const lastTeacher = state.lessons.find(x => x.ScholarID === scholarId && x.Teacher)?.Teacher || '';
    const v = l || { Day: state.today, Minutes: state.settings.lessonMinutes || 30, Kind: who?.Program === 'organ' ? 'organ' : 'voice', Teacher: lastTeacher, Note: '' };
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">${l ? 'Edit lesson' : 'Record a lesson'}</div>${who ? `<div class="sch-sub">${esc(who.Name)}</div>` : ''}</div>
            <div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="sch-grid-2">
            <label class="sch-field"><span>Date</span><input type="date" class="field-input" data-l="Day" value="${esc(v.Day || '')}"></label>
            <label class="sch-field"><span>Minutes</span><input type="number" class="field-input" data-l="Minutes" value="${esc(v.Minutes)}" min="5" max="240" step="5"></label>
            <label class="sch-field"><span>Lesson</span><select class="field-select" data-l="Kind">${opt(state.lessonKinds, v.Kind)}</select></label>
            <label class="sch-field"><span>Teacher</span><input type="text" class="field-input" data-l="Teacher" value="${esc(v.Teacher || '')}" autocomplete="off"></label>
            <label class="sch-field sch-wide"><span>Note</span><input type="text" class="field-input" data-l="Note" value="${esc(v.Note || '')}" placeholder="What you worked on…" autocomplete="off"></label>
        </div>
        <div class="sch-foot">${l ? '<button type="button" class="btn btn-danger" data-act="delete">Delete</button>' : ''}<span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">${l ? 'Save' : 'Add lesson'}</button></div>`, 'sch-form sch-small');
    setTimeout(() => el.querySelector('[data-l="Note"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const lesson = {};
            el.querySelectorAll('[data-l]').forEach(i => { lesson[i.dataset.l] = i.value.trim(); });
            try { await post({ action: 'lesson_save', id: scholarId, lessonId: l?.id || 0, lesson }); close(); notify.success(l ? 'Saved' : 'Lesson recorded'); await onSaved?.(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete lesson', message: 'Delete this lesson?', danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'lesson_delete', lessonId: l.id }); close(); await onSaved?.(); } catch (err) { notify.error(err.message); }
        }
    });
}

/** „+ Lesson" aus der Werkzeugzeile: zuerst den Scholar wählen. */
function openQuickLesson() {
    const people = state.lessonScholars.length ? state.lessonScholars : state.list.filter(s => s.Status === 'active');
    if (people.length === 1) { openLesson(people[0].id, null, () => load()); return; }
    if (!people.length) { notify.error('No active scholars this season'); return; }
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">Record a lesson</div><div class="sch-sub">For whom?</div></div><div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="sch-picklist">${people.map(p => `<button type="button" class="sch-pick" data-p="${p.id}"><span class="sch-name">${esc(p.Name)}</span><span class="sch-sub">${esc(state.programs[p.Program] || '')}${p.Instruction ? ` · ${esc(p.Instruction)}` : ''}</span></button>`).join('')}</div>
        <div class="sch-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button></div>`, 'sch-form sch-small');
    el.addEventListener('click', (e) => {
        const pid = e.target.closest('[data-p]')?.dataset.p;
        if (pid) { close(); openLesson(Number(pid), null, () => load()); return; }
        if (e.target.closest('[data-act="cancel"]')) close();
    });
}

/** Stipendium als bezahlt markieren. */
function openPaid(s, onSaved) {
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">Stipend paid</div><div class="sch-sub">${esc(s.Name)} · ${esc(seasonLabel(s.Season))}</div></div><div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="sch-grid-2">
            <label class="sch-field"><span>Paid on</span><input type="date" class="field-input" data-p="paidAt" value="${esc(state.today)}"></label>
            <label class="sch-field"><span>Amount ($)</span><input type="text" class="field-input" data-p="amount" value="${esc(s.StipendAmount ?? state.settings.stipend)}" inputmode="decimal"></label>
            <label class="sch-field sch-wide"><span>Check no. / reference</span><input type="text" class="field-input" data-p="ref" autocomplete="off"></label>
        </div>
        <div class="sch-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="save">Mark as paid</button></div>`, 'sch-form sch-small');
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const g = (k) => el.querySelector(`[data-p="${k}"]`).value.trim();
            try { await post({ action: 'paid', id: s.id, paid: true, paidAt: g('paidAt'), amount: g('amount'), ref: g('ref') }); close(); notify.success('Stipend marked as paid'); await onSaved?.(); } catch (err) { notify.error(err.message); }
        }
    });
}

/** Vorhandenen Benutzer suchen und verknüpfen. */
function openLinkUser(onPick) {
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">Link an existing user</div><div class="sch-sub">For scholars who are already in the user list (e.g. added through Users or Auditions).</div></div><div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <label class="sch-field"><span>Search</span><input type="search" class="field-input" data-q placeholder="Type a name or email…" autocomplete="off"></label>
        <div class="sch-picklist" data-pick><div class="sch-muted">Type at least two letters.</div></div>
        <div class="sch-foot"><span style="flex:1"></span><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button></div>`, 'sch-form sch-small');
    let timer = null;
    el.querySelector('[data-q]').addEventListener('input', (e) => {
        clearTimeout(timer);
        const q = e.target.value.trim();
        timer = setTimeout(async () => {
            try {
                const r = await api(`action=users&q=${encodeURIComponent(q)}`);
                el.querySelector('[data-pick]').innerHTML = r.users.length ? r.users.map(u => `<button type="button" class="sch-pick" data-u="${u.id}"><span class="sch-name">${esc(u.name)}</span><span class="sch-sub">${esc([u.email, u.choir ? 'choir member' : '', voiceLabel(u.voiceId)].filter(Boolean).join(' · '))}</span></button>`).join('') : '<div class="sch-muted">No match.</div>';
            } catch (err) { notify.error(err.message); }
        }, 250);
    });
    setTimeout(() => el.querySelector('[data-q]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const uid = e.target.closest('[data-u]')?.dataset.u;
        if (uid) { close(); await onPick?.(Number(uid)); return; }
        if (e.target.closest('[data-act="cancel"]')) close();
    });
}

// ============================================================
// PDF UND VERSAND
// ============================================================

async function loadProgramConfig() { return (await api('action=config')).program; }

async function makePdf(kind, d) {
    const s = d?.scholar || null;
    const season = s?.Season || state.season;
    if (kind === 'description') {
        const program = await loadProgramConfig();
        const pdf = await buildProgramPdf({ program, church: state.church, season, scholar: s, fill: (t) => fill(t, s, season) });
        return { pdf, name: programFileName(state.church, season), kind };
    }
    const pdf = await buildApplicationPdf({ church: state.church, season, scholar: s, voiceLabel: s ? (s.VoiceLabel || voiceLabel(s.VoiceID)) : '' });
    return { pdf, name: applicationFileName(s), kind };
}

/** Vorschau: Programmbeschreibung oder Bewerbungsformular; mit Scholar auch Ablegen und Versenden. */
async function openPdf(kind, d, onChange) {
    let built;
    try { built = await makePdf(kind, d); } catch (e) { notify.error(`PDF: ${e.message}`); return; }
    const url = built.pdf.output('bloburl');
    const id = d?.scholar?.id;
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">📄 ${esc(built.name)}</div><div class="sch-sub">${kind === 'description' ? 'Program description with the current settings (stipend, times, openings). Text: Scholars → Settings.' : (id ? 'Application form filled with this scholar’s data.' : 'Blank application form — print it or send it to a choral teacher.')}</div></div>
            <div class="sch-hd-actions">
                <button type="button" class="btn btn-secondary sch-hd-btn" data-a="download">⬇ Download</button>
                ${id ? `<button type="button" class="btn btn-secondary sch-hd-btn" data-a="store">💾 Save to documents</button><button type="button" class="btn btn-primary sch-hd-btn" data-a="email">✉ Email</button>` : ''}
                <button type="button" class="sch-x" data-a="close" aria-label="Close">×</button></div></div>
        <iframe class="sch-pdf" src="${url}" title="${esc(built.name)}"></iframe>`, 'sch-pdfview');
    el.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (!a) return;
        if (a === 'close') { close(); URL.revokeObjectURL(url); }
        if (a === 'download') built.pdf.save(built.name);
        if (a === 'store') {
            try { await post({ action: 'store_pdf', id, pdf: pdfBase64(built.pdf), name: built.name, kind }); notify.success('Saved to the scholar’s documents'); await onChange?.(); }
            catch (err) { notify.error(err.message); }
        }
        if (a === 'email') { close(); URL.revokeObjectURL(url); openCompose(d, { attach: kind }, onChange); }
    });
}

async function openCompose(d, { attach = '' } = {}, onSent) {
    const s = d.scholar;
    let cfg;
    try { cfg = await api('action=config'); } catch (e) { notify.error(e.message); return; }
    let signature = '';
    try { signature = await (await import('/src/core/email-signature.js')).getSignature(); } catch { signature = ''; }
    const T = cfg.templates;
    const parents = (s.ParentEmails || '').split(/[,;\s]+/).filter(Boolean);
    const { el, close } = openModal(`
        <div class="sch-hd"><div><div class="sch-title">✉ Email ${esc(s.Name)}</div><div class="sch-sub">Sent from your Google account. Placeholders are filled in for this scholar.</div></div><div class="sch-hd-actions"><button type="button" class="sch-x" data-act="cancel" aria-label="Close">×</button></div></div>
        <div class="sch-grid-2">
            <label class="sch-field"><span>To</span><input type="email" class="field-input" data-to value="${esc(s.Email || parents[0] || '')}" autocomplete="off"></label>
            <label class="sch-field"><span>Cc</span><input type="text" class="field-input" data-cc value="${esc(parents.filter(p => p !== s.Email).join(', '))}" placeholder="comma-separated" autocomplete="off"></label>
        </div>
        ${parents.length ? `<div class="sch-sub" style="margin:-4px 0 8px">👪 Parents: ${esc(parents.join(', '))} — kept in Cc so the family is in the loop.</div>` : ''}
        <div class="sch-purposes">${cfg.templateKeys.map(k => `<button type="button" class="filter-btn" data-purpose="${k}">${esc(T[k].label)}</button>`).join('')}<button type="button" class="filter-btn" data-purpose="blank">Blank</button></div>
        <label class="sch-field"><span>Subject</span><input type="text" class="field-input" data-subject></label>
        <label class="sch-field"><span>Message</span><textarea class="field-input" rows="12" data-body></textarea></label>
        <label class="sch-field"><span>Attachment</span><select class="field-select" data-attach><option value="">None</option><option value="description">Program description (PDF) — marks it as sent</option><option value="application">Application form with this scholar’s data (PDF)</option></select></label>
        <div data-sigprev></div>
        <div class="sch-foot" style="justify-content:flex-end;"><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button><button type="button" class="btn btn-primary" data-act="send">Send</button></div>`, 'sch-compose');
    const subj = el.querySelector('[data-subject]'), body = el.querySelector('[data-body]'), att = el.querySelector('[data-attach]');
    let current = '';
    const pick = (k) => {
        current = k;
        el.querySelectorAll('[data-purpose]').forEach(b => b.classList.toggle('active', b.dataset.purpose === k));
        const t = T[k] || { subject: '', body: `Dear {first},\n\n\n\nWith warm regards,\n{director}` };
        subj.value = fill(t.subject, s); body.value = fill(t.body, s);
        att.value = attach || (['received', 'offer'].includes(k) ? 'description' : '');
    };
    pick(attach === 'application' ? 'blank' : s.Status === 'applied' ? (s.AuditionAt ? 'invite' : 'received') : s.Status === 'audition' ? 'offer' : s.Status === 'offered' ? 'welcome' : s.Status === 'completed' ? 'stipend' : 'welcome');
    try { el.querySelector('[data-sigprev]').innerHTML = (await import('/src/core/email-signature.js')).signaturePreviewBlock(signature); } catch { /* ohne */ }
    el.addEventListener('click', async (e) => {
        const k = e.target.closest('[data-purpose]')?.dataset.purpose;
        if (k) { pick(k); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'send') {
            const gs = await import('/src/core/google-sending.js');
            if (!gs.ensureGoogleSending()) return;
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = 'Sending…';
            try {
                const payload = { action: 'email', id: s.id, to: el.querySelector('[data-to]').value.trim(), cc: el.querySelector('[data-cc]').value.trim(), subject: subj.value, body: body.value, signature: !!signature, template: current };
                if (att.value) { const built = await makePdf(att.value, d); payload.pdf = pdfBase64(built.pdf); payload.pdfName = built.name; payload.pdfKind = att.value; }
                await post(payload);
                close(); notify.success('Email sent');
                await onSent?.();
            } catch (err) {
                btn.disabled = false; btn.textContent = 'Send';
                if (gs.isGoogleSendingError(err.message)) gs.ensureGoogleSending('Your Google connection has expired or was removed — the email was not sent.');
                else notify.error(err.message);
            }
        }
    });
}
