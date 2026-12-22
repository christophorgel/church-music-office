/**
 * /modules/Settings/Auditions/Auditions.js — Menü „Auditions“ (seit 30.09.2026, nur Admin).
 * Bewerbungen (v. a. Section Leader): CV hochladen → KI liest Name, Kontakt, Stimmlage, Erfahrung aus
 * (nur Vorbefüllung, sichtbar markiert) → Status-Pipeline, Vorsingen-Termin, Bewertung, Notizen,
 * Kontakt per Mail (Vorlagen oder KI-Entwurf), Archiv. Server: api/auditions.php.
 * Lebenszyklus: init() rendert bei jedem Besuch aus `state` neu (frisches Markup von app.js).
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { mountRounds, roundOpen } from './AuditionRounds.js';
import { formatClock, formatDay, formatInstant, parishToday } from '/src/core/parish-time.js';

const API = '/api/auditions.php';
// Bewertungsbogen Chor-Audition: Vorschläge (frei änderbar)
const GRADES = ['Excellent', 'Very good', 'Good', 'Fair', 'Needs work'];
// Stimmen für „Part assigned“ = die Stimmen der Chöre (VoiceParts: S1 (high) … B2 (low)), einmal geladen
let voicePartsCache = null;
async function loadVoiceParts() {
    if (!voicePartsCache) {
        try { voicePartsCache = ((await dataService.load('VoiceParts')) || []).map(x => ({ id: x.id, ...(x.fields || x) })); }
        catch { return []; }
    }
    return voicePartsCache;
}
const TRACKS = { section_leader: { label: 'Section Leader Auditions', icon: '🎤', one: 'Section Leader' }, choir: { label: 'Choir Auditions', icon: '🎶', one: 'Choir member' } };
const STATUS_BY_TRACK = {
    section_leader: { new: 'New', contacted: 'Contacted', audition: 'Audition', offer: 'Offer', hired: 'Hired', declined: 'Declined' },
    choir: { new: 'New', contacted: 'Contacted', audition: 'Voice check', offer: 'Invited', hired: 'Joined', declined: 'Declined' },
};
// Beschriftung je Bereich (state.track); Aufrufe unten bleiben STATUS_LABEL[s]
const STATUS_LABEL = new Proxy({}, { get: (_, k) => STATUS_BY_TRACK[state.track]?.[k] ?? k });
const STATUS_TINT = { new: 'tint-blue', contacted: 'tint-amber', audition: 'tint-purple', offer: 'tint-teal', hired: 'tint-green', declined: 'tint-gray' };
const PURPOSES_BY_TRACK = {
    section_leader: [['received', 'Application received'], ['invite', 'Invite to audition'], ['info', 'Ask for more info'], ['offer', 'Offer the position'], ['decline', 'Kind decline']],
    choir: [['received', 'Thanks for your interest'], ['invite', 'Invite to voice check'], ['info', 'Ask about experience'], ['offer', 'Welcome to the choir'], ['decline', 'Kind decline']],
};

const state = {
    track: 'section_leader', trackCounts: {}, choirs: [],
    archived: false, filter: 'all', voice: '', q: '',
    list: [], counts: { active: 0, archived: 0 }, statuses: Object.keys(STATUS_LABEL), voices: [], director: {},
    pollTimer: null, root: null,
};
const esc = (v) => escapeHtml(v == null ? '' : String(v));
const fullName = (a) => `${a.FirstName || ''} ${a.LastName || ''}`.trim();
// created_at / LastContact: Zeitpunkt (NOW(), Uhr der DB) → Pfarrei-Datum
const fmtDate = (d) => (d ? formatInstant(d, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
// AuditionAt: Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM'); created_at (Aktivitäten-Log): Zeitpunkt
const fmtWall = (d) => (d ? `${formatDay(String(d).slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })}, ${formatClock(String(d).slice(11, 16))}` : '');
const fmtDateTime = fmtWall;
const fmtMoment = (d) => (d ? formatInstant(d, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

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
// LISTE
// ============================================================

export default async function init() {
    const root = document.getElementById('auditions-module');
    if (!root) return;
    state.root = root;
    root.querySelector('#audSearch').value = state.q;
    root.querySelector('#audSearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderTable(); });
    root.querySelector('#audVoice').addEventListener('change', (e) => { state.voice = e.target.value; renderTable(); });
    root.querySelector('#audFilters').addEventListener('click', (e) => {
        const b = e.target.closest('[data-filter]');
        if (!b) return;
        state.filter = b.dataset.filter;
        renderFilters(); renderTable();
    });
    root.querySelector('#audArchiveToggle').addEventListener('click', () => { state.archived = !state.archived; state.filter = 'all'; load(); });
    root.querySelector('#audUpload').addEventListener('click', () => root.querySelector('#audFile').click());
    root.querySelector('#audAdd').addEventListener('click', () => openAddPerson());
    root.querySelector('#audReport').addEventListener('click', () => {
        const rows = visibleRows();
        if (!rows.length) { notify.info('Nobody to print — check the filters.'); return; }
        printReports(rows);
    });
    root.querySelector('#audTracks').addEventListener('click', (e) => {
        const t = e.target.closest('[data-track]')?.dataset.track;
        if (!t || t === state.track) return;
        Object.assign(state, { track: t, filter: 'all', archived: false, voice: '' });
        load();
    });
    root.querySelector('#audFile').addEventListener('change', (e) => { uploadFiles([...e.target.files]); e.target.value = ''; });
    const drop = root.querySelector('#audDrop');
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
    drop.addEventListener('drop', (e) => uploadFiles([...(e.dataTransfer?.files || [])]));
    root.querySelector('#audTable').addEventListener('click', (e) => {
        const tr = e.target.closest('[data-id]');
        if (tr) openDetail(Number(tr.dataset.id));
    });
    // Aus Services („↗“ an einem Vorsinge-Termin): passenden Bereich wählen und Eintrag öffnen
    let openId = null;
    try { openId = sessionStorage.getItem('auditions.open'); sessionStorage.removeItem('auditions.open'); } catch { /* egal */ }
    if (openId) {
        try { const g = await api(`action=get&id=${encodeURIComponent(openId)}`); state.track = g.applicant.Track || 'section_leader'; state.archived = g.applicant.Archived == 1; } catch { openId = null; }
    }
    await load();
    if (openId) openDetail(Number(openId));
}

async function load() {
    try {
        const d = await api(`action=list&track=${state.track}${state.archived ? '&archived=1' : ''}`);
        Object.assign(state, { list: d.applicants || [], counts: d.counts, statuses: d.statuses || state.statuses, voices: d.voices || [],
                               director: d.director || {}, choirs: d.choirs || [], trackCounts: d.trackCounts || {} });
    } catch (e) {
        logger.error('[Auditions] load', e);
        if (state.root) state.root.querySelector('#audTable').innerHTML = `<div class="aud-empty">Could not load: ${esc(e.message)}</div>`;
        return;
    }
    const sel = state.root?.querySelector('#audVoice');
    if (sel) sel.innerHTML = '<option value="">All voice parts</option>' + state.voices.map(v => `<option ${v === state.voice ? 'selected' : ''}>${esc(v)}</option>`).join('');
    renderFilters(); renderTable(); schedulePoll();
    // Audition-Termine (Leiste + Termin-Ansicht)
    if (state.root) mountRounds({
        root: state.root, api, post, openModal, applicants: () => state.list,
        // Entscheidung je Person in der Termin-Ansicht (20.10.2026): gleiche Status wie in der Liste
        statuses: () => state.statuses.map(s => ({ value: s, label: STATUS_LABEL[s] || s, tint: STATUS_TINT[s] || '' })),
        statusChanged: (id, status) => {
            const a = state.list.find(x => Number(x.id) === Number(id));
            if (a) { a.Status = status; renderFilters(); renderTable(); }
        },
        setListVisible: (on) => {
            state.root.querySelectorAll('[data-list-part]').forEach(x => { x.hidden = !on; });
            const drop = state.root.querySelector('#audDrop');
            if (drop) drop.hidden = !on || state.archived || state.track === 'choir';
        },
    }, state.track);
}

/** Solange die KI noch liest, alle 3 s nachsehen (höchstens 3 Minuten). */
function schedulePoll(started = Date.now()) {
    clearTimeout(state.pollTimer);
    if (!state.list.some(a => a.AiStatus === 'pending') || Date.now() - started > 180000) return;
    state.pollTimer = setTimeout(async () => {
        if (!document.getElementById('auditions-module')) return;
        await load();
        schedulePoll(started);
    }, 3000);
}

function renderFilters() {
    const root = state.root;
    if (!root) return;
    root.querySelector('#audTracks').innerHTML = Object.entries(TRACKS).map(([k, t]) =>
        `<button type="button" role="tab" class="aud-track${k === state.track ? ' active' : ''}" data-track="${k}" aria-selected="${k === state.track}">
            <span>${t.icon}</span> ${esc(t.label)} <span class="aud-track-n">${state.trackCounts[k] ?? 0}</span></button>`).join('');
    // Chor: kein Lebenslauf — nur „+ Add person“ (Nutzerwunsch 30.09.2026)
    const choir = state.track === 'choir';
    root.querySelector('#audUpload').hidden = choir;
    root.querySelector('#audAdd').classList.toggle('btn-primary', choir);
    root.querySelector('#audAdd').classList.toggle('btn-secondary', !choir);
    root.querySelector('#audDrop span').textContent = 'Drop CVs here (PDF, Word, text or photo) — the AI reads name, contact details and experience.';
    const n = (s) => state.list.filter(a => a.Status === s).length;
    root.querySelector('#audFilters').innerHTML = [['all', `All (${state.list.length})`], ...state.statuses.map(s => [s, `${STATUS_LABEL[s] || s} (${n(s)})`])]
        .map(([k, l]) => `<button type="button" class="filter-btn${state.filter === k ? ' active' : ''}" data-filter="${k}">${esc(l)}</button>`).join('');
    const t = root.querySelector('#audArchiveToggle');
    t.classList.toggle('active', state.archived);
    t.textContent = state.archived ? `← Back to active (${state.counts.active})` : `🗄 Archive (${state.counts.archived})`;
    root.querySelector('#audDrop').hidden = state.archived || choir || roundOpen();
    root.querySelector('#audReport').style.display = choir ? '' : 'none';
}

/** Zeilen nach Filter, Stimme und Suche (Tabelle und Bericht). */
function visibleRows() {
    return state.list.filter(a => (state.filter === 'all' || a.Status === state.filter)
        && (!state.voice || a.VoicePart === state.voice)
        && (!state.q || [fullName(a), a.Email, a.City, a.Phone, a.CvName].join(' ').toLowerCase().includes(state.q)));
}

function renderTable() {
    const box = state.root?.querySelector('#audTable');
    if (!box) return;
    const rows = visibleRows();
    if (!rows.length) {
        box.innerHTML = `<div class="aud-empty">${state.list.length ? 'No applicants match.' : state.archived ? 'The archive is empty.' : 'No applications yet — upload a CV to start.'}</div>`;
        return;
    }
    box.innerHTML = `<table class="data-table aud-table"><thead><tr>
            <th>Name</th><th>Voice</th>${state.track === 'choir' ? '<th>Choir</th>' : ''}<th>Status</th><th>${state.track === 'choir' ? 'Voice check' : 'Audition'}</th><th>Contact</th><th>Rating</th><th>Received</th></tr></thead><tbody>
        ${rows.map(a => `<tr data-id="${a.id}" class="aud-row">
            <td><strong>${esc(fullName(a) || a.CvName || 'Unnamed')}</strong>${a.City ? `<div class="aud-sub">${esc(a.City)}</div>` : ''}
                ${a.AiStatus === 'pending' ? '<div class="aud-ai is-busy">✨ AI is reading the CV…</div>' : a.AiStatus === 'error' ? '<div class="aud-ai is-err">⚠ CV could not be read</div>' : ''}</td>
            <td>${esc(a.VoicePart || '—')}</td>
            ${state.track === 'choir' ? `<td>${esc(choirName(a.ChoirID) || '—')}</td>` : ''}
            <td><span class="ip-pill ${STATUS_TINT[a.Status] || ''}">${esc(STATUS_LABEL[a.Status] || a.Status)}</span></td>
            <td>${a.AuditionAt ? esc(fmtDateTime(a.AuditionAt)) : '<span class="aud-sub">—</span>'}</td>
            <td>${a.Email ? `<div>${esc(a.Email)}</div>` : ''}${a.Phone ? `<div class="aud-sub">${esc(a.Phone)}</div>` : ''}${a.LastContact ? `<div class="aud-sub">✉ last ${esc(fmtDate(a.LastContact))}</div>` : ''}</td>
            <td class="aud-stars">${a.Rating ? '★'.repeat(a.Rating) + '<span>' + '★'.repeat(5 - a.Rating) + '</span>' : '<span class="aud-sub">—</span>'}</td>
            <td class="aud-sub">${esc(fmtDate(a.created_at))}</td>
        </tr>`).join('')}</tbody></table>`;
}

const choirName = (id) => state.choirs.find(c => String(c.id) === String(id))?.Name || '';

/** Ohne Lebenslauf anlegen (Chor: Anmeldung nach der Messe, per Telefon …). */
function openAddPerson() {
    const voiceOpts = ['', ...state.voices].map(v => `<option value="${esc(v)}">${esc(v || '—')}</option>`).join('');
    const choirOpts = ['<option value="">—</option>', ...state.choirs.map(c => `<option value="${c.id}">${esc(c.Name)}</option>`)].join('');
    const { el, close } = openModal(`
        <div class="aud-title">+ Add ${esc(TRACKS[state.track].one.toLowerCase())}</div>
        <div class="aud-sub" style="margin-bottom:12px;">${esc(TRACKS[state.track].label)} — without a CV. You can add a CV later by uploading it.</div>
        <div class="aud-grid">
            <label class="aud-field"><span>First name</span><input type="text" class="field-input" data-n="FirstName"></label>
            <label class="aud-field"><span>Last name</span><input type="text" class="field-input" data-n="LastName"></label>
            <label class="aud-field"><span>Email</span><input type="email" class="field-input" data-n="Email" autocomplete="off"></label>
            <label class="aud-field"><span>Phone</span><input type="tel" class="field-input" data-n="Phone"></label>
            <label class="aud-field"><span>Voice part</span><select class="field-select" data-n="VoicePart">${voiceOpts}</select></label>
            ${state.track === 'choir' ? `<label class="aud-field"><span>Choir</span><select class="field-select" data-n="ChoirID">${choirOpts}</select></label>` : ''}
        </div>
        <div class="aud-foot" style="justify-content:flex-end;">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">Add</button>
        </div>`, 'aud-compose');
    setTimeout(() => el.querySelector('[data-n="FirstName"]')?.focus(), 50);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'save') {
            const body = { action: 'create', track: state.track };
            el.querySelectorAll('[data-n]').forEach(i => { body[i.dataset.n] = i.value.trim(); });
            try { const r = await post(body); close(); state.archived = false; await load(); openDetail(r.id); }
            catch (err) { notify.error(err.message); }
        }
    });
}

async function uploadFiles(files) {
    if (!files.length) return;
    const btn = state.root?.querySelector('#audUpload');
    let ok = 0;
    for (const [i, f] of files.entries()) {
        if (btn) { btn.disabled = true; btn.textContent = `Uploading ${i + 1} of ${files.length}…`; }
        if (f.size > 8 * 1024 * 1024) { notify.error(`${f.name}: larger than 8 MB`); continue; }
        try {
            const fd = new FormData();
            fd.append('action', 'upload');
            fd.append('track', state.track);
            fd.append('file', f, f.name);
            const r = await fetch(API, { method: 'POST', credentials: 'same-origin', body: fd });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
            ok++;
        } catch (e) { notify.error(`${f.name}: ${e.message}`); }
    }
    if (btn) { btn.disabled = false; btn.textContent = '⬆ Upload CVs'; }
    if (ok) notify.success(`${ok} CV${ok === 1 ? '' : 's'} uploaded — the AI is reading ${ok === 1 ? 'it' : 'them'} now`);
    state.archived = false;
    await load();
}

// ============================================================
// DETAIL
// ============================================================

function openModal(html, cls) {
    const el = document.createElement('div');
    el.className = `mm-modal aud-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => { if (closed) return; closed = true; try { modalManager.close(el); } catch { /* schon zu */ } el.remove(); };
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

async function openDetail(id) {
    let d, voiceParts;
    try { [d, voiceParts] = await Promise.all([api(`action=get&id=${id}`), loadVoiceParts()]); } catch (e) { notify.error(e.message); return; }
    let a = d.applicant;
    const cvUrl = `${API}?action=cv&id=${id}`;
    // Chor-Bewerbung ohne Lebenslauf: nur die Daten links + Verlauf (Nutzerwunsch 30.09.2026)
    const lite = a.Track === 'choir' && !a.CvFile;
    const previewable = /pdf|image/.test(a.CvMime || '');
    const voiceOpts = ['', ...state.voices].map(v => `<option value="${esc(v)}" ${v === (a.VoicePart || '') ? 'selected' : ''}>${esc(v || '—')}</option>`).join('');
    const statusOpts = state.statuses.map(s => `<option value="${s}" ${s === a.Status ? 'selected' : ''}>${esc(STATUS_LABEL[s] || s)}</option>`).join('');
    // autocomplete aus: Browser-Vorschläge setzten sonst leicht die Adresse der letzten Bewerberin ein
    const field = (k, label, type = 'text') => `<label class="aud-field"><span>${label}</span><input type="${type}" class="field-input" data-f="${k}" value="${esc(a[k] || '')}" autocomplete="off"></label>`;
    const area = (k, label, rows = 3) => `<label class="aud-field aud-wide"><span>${label}</span><textarea class="field-input" rows="${rows}" data-f="${k}">${esc(a[k] || '')}</textarea></label>`;
    // Bewertungsbogen Chor-Audition (02.10.2026): Angaben der Person + Einschätzung beim Voice check
    const pick = (k, label, list, ph = '') => `<label class="aud-field"><span>${label}</span><input type="text" class="field-input" data-f="${k}" list="aud-dl-${k}" value="${esc(a[k] || '')}" placeholder="${esc(ph)}" autocomplete="off"><datalist id="aud-dl-${k}">${list.map(o => `<option value="${esc(o)}">`).join('')}</datalist></label>`;
    const report = a.Track === 'choir' ? `
                <div class="aud-grid">
                    ${area('ChoralExperience', 'Previous choral experience', 2)}
                    ${field('VoiceStudyYears', 'Years of voice study')}${field('ChurchYears', 'Years associated with this church')}
                    <label class="aud-field aud-wide"><span>Instruments played</span><input type="text" class="field-input" data-f="Instruments" value="${esc(a.Instruments || '')}" autocomplete="off"></label>
                    ${pick('VoiceRange', 'Range', [], 'e.g. G3 – C6')}<label class="aud-field"><span>Part assigned</span><select class="field-select" data-f="PartAssigned"><option value="">—</option>${
                        [...voiceParts.map(v => v.Voice), ...(a.PartAssigned && !voiceParts.some(v => v.Voice === a.PartAssigned) ? [a.PartAssigned] : [])]
                            .map(v => `<option value="${esc(v)}" ${v === a.PartAssigned ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
                    ${pick('VoiceQuality', 'Quality', GRADES)}${pick('Intonation', 'Intonation', GRADES)}
                    ${area('Comments', 'Comments', 2)}
                </div>` : '';
    const { el, close } = openModal(`
        <div class="aud-hd">
            <div><div class="aud-title" data-title>${esc(fullName(a) || a.CvName || 'Applicant')}</div>
                <div class="aud-sub">${esc(a.Track === 'choir' ? `Choir${choirName(a.ChoirID) ? ` · ${choirName(a.ChoirID)}` : ''}` : (a.Position || 'Section Leader'))} · received ${esc(fmtDate(a.created_at))}${a.Archived == 1 ? ' · archived' : ''}</div></div>
            <div class="aud-hd-actions">
                <select class="field-select" data-f="Status">${statusOpts}</select>
                ${a.Track === 'choir' ? `<button type="button" class="btn btn-secondary aud-hd-btn" data-act="print" title="Print the audition report">🖨 Print</button>
                <button type="button" class="btn btn-secondary aud-hd-btn" data-act="tochoir" title="Add as choir member and archive the audition">➜ Add to choir</button>` : ''}
                <button type="button" class="btn btn-primary aud-hd-btn" data-act="contact">✉ Contact</button>
                <button type="button" class="aud-x" data-act="close" aria-label="Close" title="Close (Esc)">×</button>
            </div>
        </div>
        <div class="aud-body">
            <div class="aud-col">
                ${lite ? '' : a.AiStatus === 'done' ? '<div class="aud-note">✨ Filled in by AI from the CV — please check the details.</div>'
                  : a.AiStatus === 'pending' ? '<div class="aud-note">✨ The AI is still reading the CV — reopen in a moment.</div>'
                  : a.AiStatus === 'error' ? `<div class="aud-note is-err">⚠ The CV could not be read${a.AiError ? `: ${esc(a.AiError)}` : ''}.</div>` : ''}
                <div class="aud-grid">
                    ${field('FirstName', 'First name')}${field('LastName', 'Last name')}
                    ${field('Email', 'Email', 'email')}${field('Phone', 'Phone', 'tel')}
                    ${field('City', 'City')}
                    <label class="aud-field"><span>Voice part</span><select class="field-select" data-f="VoicePart">${voiceOpts}</select></label>
                    ${a.Track === 'choir'
                        ? `<label class="aud-field"><span>Choir</span><select class="field-select" data-f="ChoirID"><option value="">—</option>${state.choirs.map(c => `<option value="${c.id}" ${String(c.id) === String(a.ChoirID) ? 'selected' : ''}>${esc(c.Name)}</option>`).join('')}</select></label>`
                        : field('Position', 'Position')}
                    <label class="aud-field"><span>${a.Track === 'choir' ? 'Voice check' : 'Audition'} <small style="font-weight:400">(shows in Services)</small></span><input type="datetime-local" class="field-input" data-f="AuditionAt" value="${esc((a.AuditionAt || '').slice(0, 16).replace(' ', 'T'))}"></label>
                    <label class="aud-field"><span>Area</span><select class="field-select" data-f="Track">${Object.entries(TRACKS).map(([k, t]) => `<option value="${k}" ${k === (a.Track || 'section_leader') ? 'selected' : ''}>${esc(t.one)}</option>`).join('')}</select></label>
                    <div class="aud-field"><span>Rating</span><div class="aud-rate" data-rate>${[1, 2, 3, 4, 5].map(n => `<button type="button" data-star="${n}" class="${n <= (a.Rating || 0) ? 'on' : ''}" aria-label="${n} stars">★</button>`).join('')}</div></div>
                    ${area('Notes', 'Private notes', 2)}
                    ${area('AuditionComment', 'Audition comments', 3)}
                    ${a.AuditionCommentDe ? `<details class="aud-cmt-orig aud-wide"><summary>Original (Deutsch)</summary><div>${esc(a.AuditionCommentDe).replace(/\n/g, '<br>')}</div></details>` : ''}
                    ${lite ? '' : '<div class="aud-field aud-wide"><span>Education</span><div data-list="EducationList"></div></div>'}
                </div>
                <div class="aud-foot">
                    ${lite ? '' : '<button type="button" class="btn btn-secondary" data-act="reextract">✨ Read CV again</button>'}
                    <button type="button" class="btn btn-secondary" data-act="archive">${a.Archived == 1 ? '↩ Restore' : '🗄 Archive'}</button>
                    <button type="button" class="btn btn-danger" data-act="delete">Delete</button>
                </div>
            </div>
            ${lite ? `<div class="aud-col aud-report">${report}</div>` : `
            <div class="aud-col">
                <div class="aud-grid aud-grid-1">
                    ${area('Summary', 'Summary', 2)}
                    <div class="aud-field aud-wide"><span>Experience</span><div data-list="Experience"></div></div>
                    ${field('Languages', 'Languages')}
                </div>
                ${report ? `<div class="aud-report">${report}</div>` : ''}
            </div>
            `}
            ${lite ? '' : `<div class="aud-col">
                <div class="aud-cv">
                    <div class="aud-cv-hd"><strong>CV</strong> ${esc(a.CvName || '')} <a href="${cvUrl}&download=1">Download</a> <a href="${cvUrl}" target="_blank" rel="noopener">Open</a>
                        ${/pdf/.test(a.CvMime || '') ? `<button type="button" class="btn btn-secondary btn-sm aud-markup" data-act="markup">✏️ Mark up${markCount(a) ? ` (${markCount(a)})` : ''}</button>` : ''}</div>
                    ${!a.CvFile ? '<div class="aud-empty">No file</div>' : previewable
                        ? (/image/.test(a.CvMime) ? `<img src="${cvUrl}" alt="CV">` : `<iframe src="${cvUrl}" title="CV"></iframe>`)
                        : '<div class="aud-empty">No preview for this file type — use Download.</div>'}
                </div>
                <div class="aud-log"><div data-log>${renderLog(d.activity)}</div></div>
            </div>`}
        </div>`, lite ? 'aud-detail aud-lite' : 'aud-detail');

    // Textfelder so hoch wie ihr Inhalt (kein Scrollen im Fenster)
    const fit = (t) => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; };
    el.querySelectorAll('textarea.field-input').forEach(t => { fit(t); t.addEventListener('input', () => fit(t)); });
    // Erfahrung / Ausbildung als Einträge (strukturiert, einzeln bearbeitbar)
    for (const key of ['Experience', 'EducationList']) {
        renderList(el.querySelector(`[data-list="${key}"]`), key, parseList(a[key]), async (items) => { await save({ [key]: items }); });
    }
    if (!lite && !parseList(a.Experience).length && (a.Highlights || a.Education)) {
        el.querySelector('[data-list="Experience"]').insertAdjacentHTML('afterbegin',
            '<div class="aud-note">Older import — use “✨ Read CV again” to turn it into structured entries.</div>');
    }
    const setTitle = () => { el.querySelector('[data-title]').textContent = fullName(a) || a.CvName || 'Applicant'; };
    const save = async (fields) => {
        try { a = (await post({ action: 'update', id, fields })).applicant; setTitle(); await load(); }
        catch (e) { notify.error(e.message); }
    };
    el.addEventListener('change', (e) => {
        const k = e.target.dataset.f;
        if (!k) return;
        let v = e.target.value;
        if (k === 'AuditionAt') v = v ? v.replace('T', ' ') + ':00' : '';
        if (k === 'Track') { save({ Track: v, Position: TRACKS[v].one }).then(() => { close(); notify.success(`Moved to ${TRACKS[v].label}`); }); return; }
        save({ [k]: v });
        if (k === 'Status' && v === 'audition' && !a.AuditionAt) notify.info('Tip: set the audition date and time, then use ✉ Contact → “Invite to audition”.');
    });
    el.querySelector('[data-rate]').addEventListener('click', (e) => {
        const n = Number(e.target.closest('[data-star]')?.dataset.star || 0);
        if (!n) return;
        const val = n === a.Rating ? 0 : n;
        el.querySelectorAll('[data-star]').forEach(b => b.classList.toggle('on', Number(b.dataset.star) <= val));
        save({ Rating: val });
    });
    const refreshLog = async () => { const box = el.querySelector('[data-log]'); if (!box) return; try { box.innerHTML = renderLog((await api(`action=get&id=${id}`)).activity); } catch { /* egal */ } };
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'close') close();
        if (act === 'print') printReports([a]);
        if (act === 'tochoir') openAddToChoir(a, async () => { close(); await load(); });
        if (act === 'markup') openMarkup(a, () => api(`action=get&id=${id}`).then(r => {
            a = r.applicant;
            const b = el.querySelector('[data-act="markup"]');
            if (b) b.textContent = `✏️ Mark up${markCount(a) ? ` (${markCount(a)})` : ''}`;
        }).catch(() => {}));
        if (act === 'contact') openCompose(a, async () => { await refreshLog(); await load(); });
        if (act === 'reextract') {
            try { await post({ action: 'reextract', id }); notify.info('The AI is reading the CV again — only empty fields are filled.'); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'archive') {
            try { await post({ action: 'archive', id, archived: a.Archived != 1 }); notify.success(a.Archived == 1 ? 'Restored' : 'Archived'); close(); await load(); } catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            if (!(await confirm({ title: 'Delete applicant', message: `Delete ${fullName(a) || 'this applicant'} including the CV and all notes? Archiving keeps everything instead.`, danger: true, confirmText: 'Delete' }))) return;
            try { await post({ action: 'delete', id }); notify.success('Deleted'); close(); await load(); } catch (err) { notify.error(err.message); }
        }
    });
}

// ============================================================
// ERFAHRUNG / AUSBILDUNG (Listen)
// ============================================================

const LIST_SCHEMA = {
    Experience: { fields: [['role', 'Role'], ['organization', 'Organization'], ['period', 'Years'], ['details', 'Details', true]],
                  title: e => e.role, sub: e => e.organization, side: e => e.period, note: e => e.details, add: '+ Add experience' },
    EducationList: { fields: [['degree', 'Degree / program'], ['institution', 'School'], ['year', 'Year'], ['honors', 'Honors', true]],
                     title: e => e.degree, sub: e => e.institution, side: e => e.year, note: e => e.honors, add: '+ Add education' },
};

function parseList(v) {
    try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}

function renderList(host, key, items, onSave) {
    if (!host) return;
    const S = LIST_SCHEMA[key];
    let editing = -1;   // Index in Bearbeitung, items.length = neuer Eintrag
    const draw = () => {
        const form = (e) => `<div class="aud-entry is-edit">
            <div class="aud-entry-form">${S.fields.map(([k, l, wide]) => wide
                ? `<textarea class="field-input aud-wide" rows="2" data-k="${k}" placeholder="${l}">${esc(e[k] || '')}</textarea>`
                : `<input type="text" class="field-input" data-k="${k}" placeholder="${l}" value="${esc(e[k] || '')}">`).join('')}</div>
            <div class="aud-entry-btns"><button type="button" class="btn btn-primary btn-sm" data-le="save">Save</button>
                <button type="button" class="btn btn-secondary btn-sm" data-le="cancel">Cancel</button></div></div>`;
        host.innerHTML = `<div class="aud-list">${items.map((e, i) => i === editing ? form(e) : `
            <div class="aud-entry" data-i="${i}">
                <div class="aud-entry-top"><span class="aud-entry-title">${esc(S.title(e) || '—')}${S.sub(e) ? `<span class="aud-entry-sub"> · ${esc(S.sub(e))}</span>` : ''}</span><span class="aud-entry-side">${esc(S.side(e) || '')}</span></div>
                ${S.note(e) ? `<div class="aud-entry-note" title="Click to show all">${esc(S.note(e))}</div>` : ''}
                <div class="aud-entry-tools"><button type="button" data-le="edit" title="Edit">✎</button><button type="button" data-le="del" title="Remove">✕</button></div>
            </div>`).join('')}
            ${editing === items.length ? form({}) : ''}
            ${items.length || editing >= 0 ? '' : '<div class="aud-sub">No entries yet.</div>'}
            ${editing < 0 ? `<button type="button" class="aud-list-add" data-le="add">${S.add}</button>` : ''}</div>`;
    };
    host.onclick = async (e) => {
        const act = e.target.closest('[data-le]')?.dataset.le;
        if (!act) { e.target.closest('.aud-entry-note')?.classList.toggle('is-open'); return; }
        const i = Number(e.target.closest('[data-i]')?.dataset.i);
        if (act === 'edit') { editing = i; draw(); return; }
        if (act === 'add') { editing = items.length; draw(); return; }
        if (act === 'cancel') { editing = -1; draw(); return; }
        if (act === 'del') { items.splice(i, 1); editing = -1; draw(); await onSave(items); return; }
        if (act === 'save') {
            const row = {};
            host.querySelectorAll('.is-edit [data-k]').forEach(inp => { row[inp.dataset.k] = inp.value.trim(); });
            if (Object.values(row).some(Boolean)) {
                if (editing === items.length) items.push(row); else items[editing] = row;
            }
            editing = -1; draw(); await onSave(items);
        }
    };
    draw();
}

// ============================================================
// LEBENSLAUF MARKIEREN (PdfAnnotator mit eigener Ablage)
// ============================================================

function markCount(a) {
    try { return Object.values(JSON.parse(a.CvAnnotations || '{}') || {}).reduce((n, p) => n + (Array.isArray(p) ? p.length : 0), 0); } catch { return 0; }
}

async function openMarkup(a, onDone) {
    const { PdfAnnotator } = await import('/src/components/PdfAnnotator.js');
    const ann = new PdfAnnotator();
    await ann.showForUrl(`${API}?action=cv&id=${a.id}`, a.CvName || 'cv.pdf', `CV — ${fullName(a) || a.CvName || ''}`, {
        music: false,
        load: async () => (await api(`action=annotations&id=${a.id}`)).annotations,
        save: async (annotations) => { await post({ action: 'save_annotations', id: a.id, annotations }); onDone?.(); },
    });
}

function renderLog(list) {
    if (!list?.length) return '<div class="aud-sub">No activity yet.</div>';
    const icon = { upload: '📄', note: '📝', email: '✉', status: '🔖' };
    return list.map(x => `<div class="aud-log-item"><div class="aud-log-meta">${icon[x.Kind] || '•'} ${esc(fmtMoment(x.created_at))}${x.Subject ? ` · <strong>${esc(x.Subject)}</strong>` : ''}</div>
        ${x.Body ? `<div class="aud-log-body">${esc(x.Body)}</div>` : ''}</div>`).join('');
}

// ============================================================
// KONTAKT
// ============================================================

function template(purpose, a) {
    const d = state.director || {};
    // Eigene Signatur (✍ Signature) statt Name/Titel des Music Directors
    const own = state.signature || '';
    const first = a.FirstName || 'there';
    const church = d.church || 'our parish';
    const sign = own ? '' : `${d.name || ''}${d.title ? `\n${d.title}` : ''}`;   // eigene Signatur hängt der Server an
    const when = a.AuditionAt ? fmtDateTime(a.AuditionAt) : '';
    const pos = a.Position || 'Section Leader';
    if (a.Track === 'choir') {
        const c = state.choirs.find(x => String(x.id) === String(a.ChoirID));
        const cn = c?.Name || 'our choir';
        const reh = c?.Rehearsal ? ` We rehearse on ${c.Rehearsal}.` : '';
        return {
            received: [`Singing with the ${cn}`, `Dear ${first},\n\nThank you so much for your interest in singing with the ${cn} at ${church}! I will be in touch soon.\n\nWith warm regards,\n${sign}`],
            invite: [`Voice check — ${cn}`, `Dear ${first},\n\nThank you for your interest in joining the ${cn}. I would love to hear your voice in a short, relaxed voice check${when ? ` on ${when}` : ''} — nothing to worry about, it just helps me find the right section for you.\n\n${when ? 'Please let me know if this time works for you.' : 'Please let me know a few times that would work for you.'}\n\nWith warm regards,\n${sign}`],
            info: [`Singing with the ${cn}`, `Dear ${first},\n\nThank you for your interest in the ${cn}. Could you tell me a little about your singing experience and which voice part you usually sing?${reh}\n\nWith warm regards,\n${sign}`],
            offer: [`Welcome to the ${cn}!`, `Dear ${first},\n\nIt is a joy to welcome you to the ${cn}!${reh} I look forward to seeing you at your first rehearsal.\n\nWith warm regards,\n${sign}`],
            decline: [`Singing with the ${cn}`, `Dear ${first},\n\nThank you very much for your interest in the ${cn}. At the moment we are not able to add new singers to this ensemble, but I would be glad to stay in touch and let you know about other ways to sing with us.\n\nWith warm regards,\n${sign}`],
        }[purpose];
    }
    const T = {
        received: [`Your application — ${pos}`, `Dear ${first},\n\nThank you for your interest in the ${pos} position at ${church} and for sending your CV. We have received your application and will be in touch soon.\n\nWith warm regards,\n${sign}`],
        invite: [`Audition invitation — ${pos}`, `Dear ${first},\n\nThank you for applying for the ${pos} position at ${church}. I would love to hear you sing and would like to invite you to an audition${when ? ` on ${when}` : ''}.\n\n${when ? 'Please let me know if this time works for you.' : 'Please let me know a few dates and times that would work for you.'}\n\nI look forward to meeting you.\n\nWith warm regards,\n${sign}`],
        info: [`Your application — ${pos}`, `Dear ${first},\n\nThank you for your application for the ${pos} position at ${church}. Could you send me a recording or two of your singing and let me know your availability for Sunday Masses and our weekly rehearsal?\n\nThank you, and all the best,\n${sign}`],
        offer: [`${pos} position at ${church}`, `Dear ${first},\n\nThank you so much for your audition — it was a pleasure to hear you. I am delighted to offer you the ${pos} position at ${church}.\n\nCould we find a time for a short conversation about the next steps?\n\nWith warm regards,\n${sign}`],
        decline: [`Your application — ${pos}`, `Dear ${first},\n\nThank you very much for your interest in the ${pos} position at ${church} and for the time you invested in your application. After careful consideration we have decided not to move forward at this time.\n\nI truly appreciate your interest and wish you all the best in your musical work. Please do stay in touch.\n\nWith warm regards,\n${sign}`],
    };
    return T[purpose];
}

async function openCompose(a, onSent) {
    if (!a.Email) { notify.warning('Please enter the email address first.'); return; }
    try { state.signature = await (await import('/src/core/email-signature.js')).getSignature(); } catch { state.signature = ''; }
    const { el, close } = openModal(`
        <div class="aud-title">✉ Contact ${esc(fullName(a))}</div>
        <div class="aud-sub" style="margin-bottom:12px;">To: ${esc(a.Email)}</div>
        <div class="aud-purposes">${PURPOSES_BY_TRACK[a.Track === 'choir' ? 'choir' : 'section_leader'].map(([k, l]) => `<button type="button" class="filter-btn" data-purpose="${k}">${esc(l)}</button>`).join('')}</div>
        <label class="aud-field"><span>Extra instructions for the AI (optional)</span><input type="text" class="field-input" data-extra placeholder="e.g. mention that rehearsals are on Wednesdays at 7:30 pm"></label>
        <button type="button" class="btn btn-secondary" data-act="ai" style="margin-bottom:12px;">✨ Write with AI</button>
        <label class="aud-field"><span>Subject</span><input type="text" class="field-input" data-subject></label>
        <label class="aud-field"><span>Message</span><textarea class="field-input" rows="14" data-body></textarea></label>
        <div data-sigprev></div>
        <div class="aud-foot" style="justify-content:flex-end;">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="send">Send</button>
        </div>`, 'aud-compose');
    let purpose = a.Status === 'new' ? 'received' : a.Status === 'audition' ? 'invite' : a.Status === 'offer' ? 'offer' : a.Status === 'declined' ? 'decline' : 'invite';
    const pick = (p) => {
        purpose = p;
        el.querySelectorAll('[data-purpose]').forEach(b => b.classList.toggle('active', b.dataset.purpose === p));
        const [s, b] = template(p, a);
        el.querySelector('[data-subject]').value = s;
        el.querySelector('[data-body]').value = b;
    };
    pick(purpose);
    try { el.querySelector('[data-sigprev]').innerHTML = (await import('/src/core/email-signature.js')).signaturePreviewBlock(state.signature); } catch { /* ohne */ }
    el.addEventListener('click', async (e) => {
        const p = e.target.closest('[data-purpose]')?.dataset.purpose;
        if (p) { pick(p); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'ai') {
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = '✨ Writing…';
            try {
                const r = await post({ action: 'draft_email', id: a.id, purpose, extra: el.querySelector('[data-extra]').value, ownSignature: !!state.signature });
                el.querySelector('[data-subject]').value = r.subject || el.querySelector('[data-subject]').value;
                el.querySelector('[data-body]').value = r.body;
            } catch (err) { notify.error(err.message); }
            btn.disabled = false; btn.textContent = '✨ Write with AI';
        }
        if (act === 'send') {
            const gs = await import('/src/core/google-sending.js');   // vom eigenen Google-Konto
            if (!gs.ensureGoogleSending()) return;
            const btn = e.target.closest('button');
            btn.disabled = true; btn.textContent = 'Sending…';
            try {
                await post({ action: 'email', id: a.id, subject: el.querySelector('[data-subject]').value, body: el.querySelector('[data-body]').value, signature: !!state.signature });
                notify.success(`Email sent to ${a.Email}`);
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

// ============================================================
// BERICHT (Chor-Audition) — Druck bzw. „Als PDF sichern“ im Druckdialog
// ============================================================

const REPORT_FIELDS = [
    ['ChoralExperience', 'Previous choral experience'], ['VoiceStudyYears', 'Years of voice study'],
    ['Instruments', 'Instruments played'], ['ChurchYears', 'Years associated with this church'],
    ['Comments', 'Comments'], ['VoiceRange', 'Range'], ['VoiceQuality', 'Quality'],
    ['Intonation', 'Intonation'], ['PartAssigned', 'Part assigned'],
];

function printReports(list) {
    const church = window.appSettings?.churchName || '';
    const today = formatDay(parishToday(), 'long');
    const nl = (v) => esc(v || '').replace(/\n/g, '<br>');
    const block = (a) => `<section>
        <h2>${esc(fullName(a) || 'Applicant')}</h2>
        <div class="meta">${[a.VoicePart && `Voice: ${a.VoicePart}`, choirName(a.ChoirID) && `Choir: ${choirName(a.ChoirID)}`,
            a.AuditionAt && `Voice check: ${fmtDateTime(a.AuditionAt)}`, `Status: ${STATUS_LABEL[a.Status] || a.Status}`,
            a.Email, a.Phone].filter(Boolean).map(esc).join(' · ')}</div>
        <table>${REPORT_FIELDS.map(([k, l]) => `<tr><th>${l}</th><td>${nl(a[k]) || '<span class="empty">—</span>'}</td></tr>`).join('')}</table>
    </section>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Choir Audition Report</title><style>
        body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#111;margin:0;font-size:11pt}
        header{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #1e3a5f;padding-bottom:6px;margin-bottom:14px}
        header h1{font-size:16pt;margin:0;color:#1e3a5f} header span{color:#555;font-size:10pt}
        section{break-inside:avoid;page-break-inside:avoid;margin-bottom:18px}
        h2{font-size:13pt;margin:0 0 2px} .meta{color:#444;font-size:9.5pt;margin-bottom:6px}
        table{width:100%;border-collapse:collapse} th,td{border:1px solid #bbb;padding:5px 8px;vertical-align:top;text-align:left}
        th{width:34%;background:#f1f5f9;font-weight:600;font-size:10pt} td{min-height:18px} .empty{color:#aaa}
        @page{margin:14mm}
    </style></head><body>
        <header><h1>Choir Audition Report</h1><span>${esc(church)}${church ? ' · ' : ''}${esc(today)}</span></header>
        ${list.map(block).join('')}
    </body></html>`;
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(fr);
    fr.contentDocument.open(); fr.contentDocument.write(html); fr.contentDocument.close();
    setTimeout(() => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } finally { setTimeout(() => fr.remove(), 60000); } }, 250);
}

// ============================================================
// IN DEN CHOR ÜBERNEHMEN (02.10.2026): Benutzer anlegen bzw. vorhandenen nehmen,
// Chor-Mitgliedschaft mit Stimme, Status „Joined“, Audition archivieren.
// ============================================================

/** „Alto 2“ / „Soprano“ / „Baritone“ → VoiceParts-ID (S1…B2), sonst null. */
function voiceIdFor(text, voiceParts) {
    const m = String(text || '').match(/(sop|mezzo|alt|ten|bari|bass)\w*\s*-?\s*([12])?/i);
    if (!m) return null;
    const letter = { sop: 'S', mezzo: 'S', alt: 'A', ten: 'T', bari: 'B', bass: 'B' }[m[1].toLowerCase()];
    const num = m[2] || ({ mezzo: '2' }[m[1].toLowerCase()] || '1');
    return voiceParts.find(v => String(v.Voice || '').toUpperCase().startsWith(letter + num))?.id ?? null;
}

async function openAddToChoir(a, done) {
    let users = [], voiceParts = [], members = [];
    try {
        [users, voiceParts, members] = await Promise.all(['Benutzer', 'VoiceParts', 'ChoirMembers']
            .map(t => dataService.load(t, true).then(r => (r || []).map(x => ({ id: x.id, ...(x.fields || x) })))));
    } catch (e) { notify.error(`Could not load users: ${e.message}`); return; }
    const low = (v) => String(v || '').trim().toLowerCase();
    // Vorhandener Benutzer: gleiche E-Mail, sonst gleicher Vor- und Nachname
    const match = users.find(u => a.Email && low(u.Email) === low(a.Email))
        || users.find(u => low(u.Vorname) === low(a.FirstName) && low(u.Nachname) === low(a.LastName) && (a.FirstName || a.LastName));
    const choirId = a.ChoirID || state.choirs.find(c => /church choir/i.test(c.Name))?.id || state.choirs[0]?.id;
    // Part assigned ist eine Stimme aus VoiceParts → genau die; ältere Freitexte/Voice part per Heuristik
    const voiceId = voiceParts.find(v => v.Voice === a.PartAssigned)?.id ?? voiceIdFor(a.PartAssigned, voiceParts) ?? voiceIdFor(a.VoicePart, voiceParts);
    const { el, close } = openModal(`
        <div class="aud-hd"><div><div class="aud-title">Add ${esc(fullName(a))} to a choir</div></div>
            <div class="aud-hd-actions"><button type="button" class="aud-x" data-a="cancel" aria-label="Close">×</button></div></div>
        <div class="aud-grid aud-grid-1" style="padding:4px 20px 0">
            <label class="aud-field"><span>Choir</span><select class="field-select" data-k="choir">${state.choirs.map(c => `<option value="${c.id}" ${String(c.id) === String(choirId) ? 'selected' : ''}>${esc(c.Name)}</option>`).join('')}</select></label>
            <label class="aud-field"><span>Voice</span><select class="field-select" data-k="voice"><option value="">—</option>${voiceParts.map(v => `<option value="${v.id}" ${String(v.id) === String(voiceId) ? 'selected' : ''}>${esc(v.Voice)}</option>`).join('')}</select></label>
            <div class="aud-note">${match
                ? `Uses the existing user <strong>${esc(`${match.Vorname || ''} ${match.Nachname || ''}`.trim())}</strong>${match.Email ? ` (${esc(match.Email)})` : ''}.`
                : `Creates a new user${a.Email ? ` with ${esc(a.Email)}` : ' (no email address)'}; you can send the sign-in link later in Settings → Users.`}</div>
            <label class="aud-check"><input type="checkbox" data-k="archive" checked> Archive the audition afterwards (status “Joined”)</label>
        </div>
        <div class="aud-foot" style="padding:12px 20px 18px;justify-content:flex-end">
            <button type="button" class="btn btn-secondary" data-a="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-a="go">Add to choir</button>
        </div>`, 'aud-small');
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-a]')?.dataset.a;
        if (act === 'cancel') close();
        if (act !== 'go') return;
        const btn = e.target.closest('[data-a]');
        btn.disabled = true; btn.textContent = 'Adding…';
        const cid = Number(el.querySelector('[data-k="choir"]').value);
        const vid = Number(el.querySelector('[data-k="voice"]').value) || null;
        try {
            let uid = match?.id;
            if (!uid) {
                const r = await dataService.create('Benutzer', { Vorname: a.FirstName || '', Nachname: a.LastName || '', Email: a.Email || '', Phone: a.Phone || '', VoiceID: vid, Chor: true });
                uid = r?.id || r?.data?.id;
                if (!uid) throw new Error('User could not be created');
            } else if (vid && !match.VoiceID) {
                await dataService.update('Benutzer', uid, { VoiceID: vid });
            }
            const existing = members.find(m => String(m.ChoirID) === String(cid) && String(m.BenutzerID) === String(uid));
            if (existing) {
                await dataService.update('ChoirMembers', existing.id, { Active: true, ActiveUntil: null, ...(vid ? { VoiceID: vid } : {}) });   // altes Enddatum weg, sonst beendet der Housekeeping-Cron die Mitgliedschaft gleich wieder
            } else {
                const r = await dataService.create('ChoirMembers', { ChoirID: cid, BenutzerID: Number(uid), VoiceID: vid, Active: true });
                if (!r) throw new Error('Choir membership could not be saved');
            }
            const archive = el.querySelector('[data-k="archive"]').checked;
            await post({ action: 'update', id: a.id, fields: { Status: 'hired', ChoirID: cid } });
            if (archive) await post({ action: 'archive', id: a.id, archived: true });
            const choir = state.choirs.find(c => String(c.id) === String(cid))?.Name || 'the choir';
            notify.success(`${fullName(a)} ${existing ? 'is active in' : 'added to'} ${choir}${archive ? ' · audition archived' : ''}`);
            close(); await done?.();
        } catch (err) {
            logger.error('[Auditions] add to choir', err);
            notify.error(err.message || 'Could not add to the choir');
            btn.disabled = false; btn.textContent = 'Add to choir';
        }
    });
}
