/**
 * modules/Settings/ScoreImport/ScoreImport.js — Score Import: PDF hochladen → Notenerkennung + KI-Textprüfung
 * (Hintergrund-Job, Polling) → Vergleich Original/Ergebnis (Verovio) → Download MusicXML / Dorico.
 * Daten: api/score-import.php. init() ist idempotent (rendert aus state neu, Events nur einmal gebunden).
 */
import { $, escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';
import { formatInstant } from '/src/core/parish-time.js';

const API = '/api/score-import.php';
const VEROVIO = 'https://cdn.jsdelivr.net/npm/verovio@4.3.1/dist/verovio-toolkit-wasm.js';
const state = { jobs: [], template: null, templateSatb: null, tplKind: 'melody', openId: null, pollTimer: null, wired: false };
let offEsc = null;
let vrvPromise = null;

// ── Daten ──
async function load() {
    const r = await fetch(`${API}?action=list`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    state.jobs = d.jobs || [];
    state.template = d.template || null;
    state.templateSatb = d.templateSatb || null;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}
async function postFile(action, file, extra = {}) {
    const fd = new FormData();
    fd.append('action', action); fd.append('file', file);
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    const r = await fetch(API, { method: 'POST', body: fd, credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}
const fileUrl = (id, kind, extra = '') => `${API}?action=file&id=${encodeURIComponent(id)}&kind=${kind}${extra}`;
const byId = (id) => state.jobs.find(j => j.id === id);
const keySig = (f) => f > 0 ? `${f}♯` : f < 0 ? `${-f}♭` : 'no ♯/♭';
const fmtDate = (ts) => ts ? formatInstant(ts * 1000, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

// ── Liste ──
function renderTemplate() {
    const el = $('#siTemplate');
    if (!el) return;
    const row = (t, kind, label) => t?.exists
        ? `<div>🎼 ${label}: <b>${escapeHtml(t.name || '')}</b> <span>(${escapeHtml(fmtDate(t.updated))})</span> <button type="button" class="si-link" data-tpl="${kind}">Replace…</button></div>`
        : `<div><span class="si-warn">${label}: no template yet.</span> <button type="button" class="si-link" data-tpl="${kind}">Upload…</button></div>`;
    el.innerHTML = row(state.template, 'melody', 'Melody') + row(state.templateSatb, 'satb', 'Choir SATB');
}
function card(j) {
    const running = j.status === 'running', err = j.status === 'error';
    const title = j.title || (j.fileName || 'Score').replace(/\.(pdf|tiff?)$/i, '');
    const facts = j.status === 'done' ? [keySig(j.fifths), j.time, j.measures ? `${j.measures} bars` : '', j.verses ? `${j.verses} verse${j.verses > 1 ? 's' : ''}` : '', j.repeats || ''].filter(Boolean).join(' · ') : '';
    const warn = (j.warnings?.length || 0) + (j.noteIssues?.length || 0);
    const badge = running ? `<span class="si-badge run"><span class="si-spin"></span>${escapeHtml(j.step || 'Working')}…</span>`
        : err ? '<span class="si-badge err">Failed</span>' : warn ? `<span class="si-badge warn">${warn} to check</span>` : '';
    return `<div class="si-card${running ? ' is-running' : ''}${err ? ' is-error' : ''}" data-id="${escapeHtml(j.id)}">
        ${j.pages ? `<img class="si-thumb" src="${fileUrl(j.id, 'page', '&page=1')}" alt="" loading="lazy">` : '<div class="si-thumb"></div>'}
        <div class="si-card-main">
            <div class="si-card-title">${escapeHtml(title)} ${j.satb ? '<span class="si-badge satb">SATB</span>' : ''}${badge}</div>
            <div class="si-card-meta">${[escapeHtml(j.fileName || ''), escapeHtml(fmtDate(j.created)), escapeHtml(facts)].filter(Boolean).join(' · ')}${err ? ` — <span class="si-warn">${escapeHtml(j.error || '')}</span>` : ''}</div>
        </div>
        <div class="si-card-actions">
            ${j.outputs?.musicxml && !running ? `<a class="btn btn-secondary" href="${fileUrl(j.id, 'musicxml')}" data-stop>MusicXML</a>` : ''}
            ${j.outputs?.dorico && !running ? `<a class="btn btn-primary" href="${fileUrl(j.id, 'dorico')}" data-stop>Dorico</a>` : ''}
        </div>
    </div>`;
}
function renderList() {
    const el = $('#siList');
    if (!el) return;
    el.innerHTML = state.jobs.length ? state.jobs.map(card).join('') : '<div class="si-empty">No scores yet — upload a PDF or TIFF to start.</div>';
}
function render() { renderTemplate(); renderList(); if (state.openId) renderDetail(false); schedulePoll(); }

function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (!state.jobs.some(j => j.status === 'running')) return;
    state.pollTimer = setTimeout(async () => {
        if (!document.getElementById('score-import-module')) return;   // Modul verlassen
        const wasRunning = new Set(state.jobs.filter(j => j.status === 'running').map(j => j.id));
        try { await load(); } catch (e) { logger.warn('[ScoreImport] poll', e); }
        for (const j of state.jobs) if (wasRunning.has(j.id) && j.status !== 'running') {
            if (j.status === 'done') notify.success(`“${j.title || j.fileName}” is ready.`); else notify.error(`“${j.fileName}”: ${j.error || 'failed'}`);
            if (state.openId === j.id) { renderDetail(true); }
        }
        renderTemplate(); renderList(); if (state.openId) renderDetail(false);
        schedulePoll();
    }, 2500);
}

// ── Upload ──
async function uploadPdf(file) {
    if (!file) return;
    const isTiff = /\.tiff?$/i.test(file.name) || file.type === 'image/tiff';
    if (!isTiff && !/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { notify.warning('Please choose a PDF or TIFF file.'); return; }
    if (file.size > (isTiff ? 40 : 8) * 1024 * 1024) { notify.error(isTiff ? 'The TIFF is larger than 40 MB.' : 'The PDF is larger than 8 MB.'); return; }
    const btn = $('#siUploadBtn');
    btn.disabled = true;
    try {
        await postFile('upload', file);
        notify.info('Uploaded — recognizing notes and lyrics (about 20–40 seconds)…');
        await load(); render();
    } catch (e) { logger.error('[ScoreImport] upload', e); notify.error(e.message || 'Upload failed.'); }
    finally { btn.disabled = false; $('#siFile').value = ''; }
}
async function uploadTemplate(file) {
    if (!file) return;
    try { const d = await postFile('template', file, { kind: state.tplKind }); state.template = d.template; state.templateSatb = d.templateSatb; renderTemplate(); notify.success('Dorico template replaced. New imports use it; use “Run again” or “Save titles” to rebuild older ones.'); }
    catch (e) { notify.error(e.message || 'Upload failed.'); }
    finally { $('#siTemplateFile').value = ''; }
}

// ── Detail ──
function openDetail(id) {
    state.openId = id;
    $('#siDetail').hidden = false;
    offEsc?.(); offEsc = bindEscapeClose($('#siDetail'), closeDetail);
    renderDetail(true);
}
function closeDetail() {
    state.openId = null;
    $('#siDetail').hidden = true;
    offEsc?.(); offEsc = null;
}
function renderDetail(full) {
    const j = byId(state.openId);
    if (!j) { closeDetail(); return; }
    const running = j.status === 'running';
    $('#siDetailTitle').textContent = j.title || j.fileName || 'Score';
    $('#siDetailStatus').innerHTML = running ? `<span class="si-spin"></span>${escapeHtml(j.step || 'Working')}…`
        : j.status === 'error' ? `<span class="si-warn">Failed: ${escapeHtml(j.error || '')}</span>`
        : [`Key signature: ${keySig(j.fifths)}`, escapeHtml(j.time), `${j.measures} bars`, `${j.notes} notes`, `${j.verses} verse(s)`, j.tuneName ? `Tune: ${escapeHtml(j.tuneName)}` : '', j.meter ? `Meter: ${escapeHtml(j.meter)}` : '', j.repeats ? `Repeats: ${escapeHtml(j.repeats)}` : '', j.satb ? 'Choir SATB (2 staves, 4 voices)' : 'Melody', j.layout ? `Dorico: ${j.layout.systems} systems, ${j.layout.onePage ? '1 page' : 'more than 1 page'}, staff space ${j.layout.space} pt` : ''].filter(Boolean).join(' · ');
    const ok = j.status === 'done';
    const hd = document.querySelector('#siFields [data-f="heading"]')?.closest('label'); if (hd) hd.hidden = !!j.satb;   // Kopfzeile gibt es nur in der Hymn-Vorlage
    for (const inp of document.querySelectorAll('#siFields [data-f]')) {
        if (full || document.activeElement !== inp) inp.value = j[inp.dataset.f] ?? '';
        inp.disabled = !ok;
    }
    const notes = [];
    for (const w of j.warnings || []) notes.push(escapeHtml(w));
    for (const n of j.noteIssues || []) notes.push(`Note ${Number(n.index) + 1}: ${escapeHtml(n.issue || '')}`);
    $('#siNotes').innerHTML = notes.length ? `<b>Please check:</b><ul>${notes.map(n => `<li>${n}</li>`).join('')}</ul>` : '';
    $('#siSaveBtn').disabled = !ok; $('#siRerunBtn').disabled = running;
    for (const [sel, kind] of [['#siDlXml', 'musicxml'], ['#siDlDorico', 'dorico']]) {
        const a = $(sel); const has = ok && j.outputs?.[kind];
        a.href = has ? fileUrl(j.id, kind) + `&v=${j.built || 0}` : '#';
        a.classList.toggle('disabled', !has); a.setAttribute('aria-disabled', has ? 'false' : 'true');
    }
    if (full) {
        $('#siOriginal').innerHTML = Array.from({ length: j.pages || 0 }, (_, i) => `<img src="${fileUrl(j.id, 'page', `&page=${i + 1}`)}" alt="Page ${i + 1}">`).join('') || '<div class="si-empty">—</div>';
        renderPreview(j);
    }
}
function loadVerovio() {
    if (vrvPromise) return vrvPromise;
    vrvPromise = new Promise((resolve, reject) => {
        const done = () => resolve(new window.verovio.toolkit());
        if (window.verovio?.toolkit && window.verovio.module?.calledRun) { done(); return; }
        const s = document.createElement('script');
        s.src = VEROVIO; s.async = true;
        s.onload = () => { if (window.verovio.module.calledRun) done(); else window.verovio.module.onRuntimeInitialized = done; };
        s.onerror = () => { vrvPromise = null; reject(new Error('Preview library could not be loaded')); };
        document.head.appendChild(s);
    });
    return vrvPromise;
}
async function renderPreview(j) {
    const el = $('#siPreview');
    if (j.status !== 'done' || !j.outputs?.musicxml) { el.innerHTML = `<div class="si-empty">${j.status === 'running' ? 'Working…' : 'No result'}</div>`; return; }
    el.innerHTML = '<div class="si-empty">Rendering preview…</div>';
    try {
        const [tk, xml] = await Promise.all([loadVerovio(), fetch(fileUrl(j.id, 'musicxml') + `&v=${j.built || 0}`, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))]);
        if (state.openId !== j.id) return;
        tk.setOptions({ pageWidth: 1700, pageHeight: 60000, adjustPageHeight: true, scale: 42, breaks: 'auto', footer: 'none', header: 'auto', lyricSize: 4, spacingLinear: 0.4, spacingNonLinear: 0.5 });
        tk.loadData(xml);
        const pages = tk.getPageCount();
        el.innerHTML = Array.from({ length: pages }, (_, i) => tk.renderToSVG(i + 1)).join('');
    } catch (e) {
        logger.warn('[ScoreImport] preview', e);
        el.innerHTML = `<div class="si-empty">Preview not available (${escapeHtml(e.message || '')}). The downloads still work.</div>`;
    }
}
async function saveTitles() {
    const j = byId(state.openId); if (!j) return;
    const fields = {};
    for (const inp of document.querySelectorAll('#siFields [data-f]')) fields[inp.dataset.f] = inp.value;
    const btn = $('#siSaveBtn'); btn.disabled = true;
    try {
        const d = await post({ action: 'save', id: j.id, fields });
        Object.assign(j, d.job);
        renderList(); renderDetail(true);
        notify.success('Saved — MusicXML and Dorico file rebuilt.');
    } catch (e) { notify.error(e.message || 'Could not save.'); }
    finally { btn.disabled = false; }
}
async function rerun() {
    const j = byId(state.openId); if (!j) return;
    if (!await confirm('Run note recognition and the AI check again? Title changes made here are reset.')) return;
    try { await post({ action: 'rerun', id: j.id }); await load(); render(); renderDetail(true); }
    catch (e) { notify.error(e.message || 'Could not start.'); }
}
async function remove() {
    const j = byId(state.openId); if (!j) return;
    if (!await confirm(`Delete “${j.title || j.fileName}” and its files?`)) return;
    try { await post({ action: 'delete', id: j.id }); closeDetail(); await load(); render(); }
    catch (e) { notify.error(e.message || 'Could not delete.'); }
}

// ── Events ──
function wire() {
    if (state.wired && document.getElementById('siUploadBtn')?.dataset.wired) return;
    state.wired = true;
    $('#siUploadBtn').dataset.wired = '1';
    $('#siUploadBtn').addEventListener('click', () => $('#siFile').click());
    $('#siFile').addEventListener('change', (e) => uploadPdf(e.target.files?.[0]));
    $('#siTemplateFile').addEventListener('change', (e) => uploadTemplate(e.target.files?.[0]));
    $('#siTemplate').addEventListener('click', (e) => { const b = e.target.closest('[data-tpl]'); if (b) { state.tplKind = b.dataset.tpl; $('#siTemplateFile').click(); } });
    const drop = $('#siDrop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); uploadPdf(e.dataTransfer.files?.[0]); });
    $('#siList').addEventListener('click', (e) => {
        if (e.target.closest('[data-stop]')) return;
        const c = e.target.closest('.si-card'); if (c) openDetail(c.dataset.id);
    });
    $('#siDetail').addEventListener('click', (e) => { if (e.target === $('#siDetail') || e.target.closest('[data-close]')) closeDetail(); });
    $('#siDetail').addEventListener('click', (e) => { const a = e.target.closest('a.disabled'); if (a) e.preventDefault(); });
    $('#siSaveBtn').addEventListener('click', saveTitles);
    $('#siRerunBtn').addEventListener('click', rerun);
    $('#siDeleteBtn').addEventListener('click', remove);
}

export default async function init() {
    try {
        wire();
        await load();
        render();
    } catch (e) {
        logger.error('[ScoreImport] init', e);
        const el = $('#siList');
        if (el) el.innerHTML = `<div class="si-empty">Could not load: ${escapeHtml(e.message || '')}</div>`;
    }
}
