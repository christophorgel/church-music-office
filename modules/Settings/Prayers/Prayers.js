/**
 * modules/Settings/Prayers/Prayers.js — Prayers: Sammlung von Gebeten und Besinnungen zur Probeneröffnung.
 * Liste (Suche, Art-Filter) → Lesemodus (großer Text, Kopieren, Drucken) → Bearbeiten mit Anhängen.
 * Daten: api/prayers.php. init() ist idempotent (rendert aus state neu, Events nur einmal gebunden).
 */
import { $, escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';

const API = '/api/prayers.php';
const state = { prayers: [], kinds: {}, canWrite: false, q: '', kind: '' };
let editId = 0;
let readerId = 0;
let offReaderEsc = null;
let offModalEsc = null;

// ── Daten ──
async function load() {
    const r = await fetch(`${API}?action=list`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    state.prayers = d.prayers || [];
    state.kinds = d.kinds || {};
    state.canWrite = !!d.canWrite;
}
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
    return d;
}
const byId = (id) => state.prayers.find(p => p.id === id);
const kindLabel = (k) => state.kinds[k] || k || '';
const fileIcon = (f) => (f.mime || '').startsWith('image/') ? '🖼️' : (f.mime === 'application/pdf' ? '📄' : '📎');
const fileChip = (f) => `<a class="pry-file" href="${escapeHtml(f.url)}" target="_blank" rel="noopener" title="${escapeHtml(f.name)}">${fileIcon(f)} ${escapeHtml(f.name)}</a>`;

// ── Liste ──
function matches(p) {
    if (state.kind && p.Kind !== state.kind) return false;
    if (state.q) {
        const hay = `${p.Title} ${p.Occasion || ''} ${p.Author || ''} ${p.Source || ''} ${p.Tags || ''} ${p.Body || ''}`.toLowerCase();
        if (!hay.includes(state.q)) return false;
    }
    return true;
}
function renderKinds() {
    const el = $('#pryKinds');
    if (!el) return;
    const counts = {};
    for (const p of state.prayers) counts[p.Kind] = (counts[p.Kind] || 0) + 1;
    const pill = (k, label) => `<button type="button" class="pry-pill${state.kind === k ? ' is-active' : ''}" data-kind="${escapeHtml(k)}">${escapeHtml(label)}</button>`;
    el.innerHTML = pill('', 'All') + Object.entries(state.kinds).filter(([k]) => counts[k]).map(([k, l]) => pill(k, `${l} ${counts[k]}`)).join('');
}
function card(p) {
    const text = String(p.Body || '').trim();
    const preview = text.length > 280 ? text.slice(0, 280).replace(/\s+\S*$/, '') + ' …' : text;
    const meta = [p.Occasion, p.Author].filter(Boolean).map(escapeHtml).join(' · ');
    return `<div class="pry-card${p.Active ? '' : ' is-inactive'}" data-id="${p.id}">
        <div class="pry-card-main">
            <div class="pry-card-title">${escapeHtml(p.Title)} <span class="pry-kind">${escapeHtml(kindLabel(p.Kind))}</span>${p.Active ? '' : ' <span class="pry-off">inactive</span>'}</div>
            ${meta ? `<div class="pry-card-meta">${meta}</div>` : ''}
            ${preview ? `<div class="pry-card-text">${escapeHtml(preview)}</div>` : ''}
            <div class="pry-card-foot">
                ${p.DurationMin ? `<span>⏱️ ${p.DurationMin} min</span>` : ''}
                ${p.Tags ? `<span>🏷️ ${escapeHtml(p.Tags)}</span>` : ''}
                ${(p.files || []).map(fileChip).join('')}
            </div>
        </div>
        <div class="pry-card-actions">
            <button type="button" class="pry-icon-btn" data-act="read" title="Read">📖</button>
            ${state.canWrite ? '<button type="button" class="pry-icon-btn" data-act="edit" title="Edit">✏️</button>' : ''}
        </div>
    </div>`;
}
function renderList() {
    const el = $('#pryList');
    if (!el) return;
    const shown = state.prayers.filter(matches);
    $('#pryCount').textContent = `${shown.length} of ${state.prayers.length}`;
    el.innerHTML = shown.length ? shown.map(card).join('') : '<div class="pry-empty">No prayers found.</div>';
}
function render() {
    $('#pryNewBtn').hidden = !state.canWrite;
    renderKinds();
    renderList();
}

// ── Lesemodus ──
function openReader(p) {
    readerId = p.id;
    $('#pryReaderTitle').textContent = p.Title;
    $('#pryReaderMeta').textContent = [kindLabel(p.Kind), p.Occasion, p.Author].filter(Boolean).join(' · ');
    $('#pryReaderText').textContent = p.Body || '';
    $('#pryReaderFiles').innerHTML = (p.files || []).map(fileChip).join('');
    $('#pryReaderSource').textContent = p.Source ? `Source: ${p.Source}` : '';
    $('#pryReaderEdit').hidden = !state.canWrite;
    const m = $('#pryReader');
    m.hidden = false;
    offReaderEsc?.(); offReaderEsc = bindEscapeClose(m, closeReader);
}
function closeReader() { offReaderEsc?.(); offReaderEsc = null; $('#pryReader').hidden = true; readerId = 0; }
async function copyText() {
    const p = byId(readerId);
    if (!p) return;
    try { await navigator.clipboard.writeText(`${p.Title}\n\n${p.Body || ''}${p.Source ? `\n\nSource: ${p.Source}` : ''}`); notify.success('Copied.'); }
    catch { notify.error('Could not copy.'); }
}
function printPrayer() {
    const p = byId(readerId);
    if (!p) return;
    const w = window.open('', '_blank');
    if (!w) { notify.error('Pop-up blocked.'); return; }
    const meta = [p.Occasion, p.Author].filter(Boolean).map(escapeHtml).join(' · ');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(p.Title)}</title>
        <style>body{font-family:Georgia,'Times New Roman',serif;max-width:720px;margin:48px auto;padding:0 24px;color:#111;line-height:1.55;font-size:15pt}
        h1{font-size:20pt;margin:0 0 4px}.m{font-style:italic;color:#555;font-size:12pt;margin-bottom:24px}.t{white-space:pre-wrap}.s{margin-top:32px;font-size:10pt;color:#666}</style></head>
        <body><h1>${escapeHtml(p.Title)}</h1>${meta ? `<div class="m">${meta}</div>` : ''}<div class="t">${escapeHtml(p.Body || '')}</div>${p.Source ? `<div class="s">Source: ${escapeHtml(p.Source)}</div>` : ''}
        <script>window.onload=()=>{window.print();}</script></body></html>`);
    w.document.close();
}

// ── Bearbeiten ──
function openModal(p) {
    editId = p?.id || 0;
    $('#pryModalTitle').textContent = p ? 'Edit prayer' : 'New prayer';
    $('#pryfTitle').value = p?.Title || '';
    $('#pryfKind').innerHTML = Object.entries(state.kinds).map(([k, l]) => `<option value="${k}"${(p?.Kind || 'prayer') === k ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('');
    $('#pryfDuration').value = p?.DurationMin ?? 3;
    $('#pryfOccasion').value = p?.Occasion || '';
    $('#pryfAuthor').value = p?.Author || '';
    $('#pryfSource').value = p?.Source || '';
    $('#pryfBody').value = p?.Body || '';
    $('#pryfTags').value = p?.Tags || '';
    $('#pryfActive').checked = p ? !!p.Active : true;
    $('#pryfDeleteBtn').hidden = !p;
    $('#pryfFilesSection').hidden = !p;
    if (p) renderFiles(p.files || []);
    const m = $('#pryModal');
    m.hidden = false;
    offModalEsc?.(); offModalEsc = bindEscapeClose(m, closeModal);
    setTimeout(() => $('#pryfTitle').focus(), 50);
}
function closeModal() { offModalEsc?.(); offModalEsc = null; $('#pryModal').hidden = true; editId = 0; }
function renderFiles(files) {
    $('#pryfFiles').innerHTML = files.length
        ? files.map(f => `<div class="pry-file-row" data-fileid="${f.id}">${fileChip(f)}<button type="button" class="pry-icon-btn" data-act="file-del" title="Remove">🗑️</button></div>`).join('')
        : '<div class="pry-files-empty">No attachments yet.</div>';
}
async function save() {
    const fields = {
        Title: $('#pryfTitle').value.trim(), Kind: $('#pryfKind').value, DurationMin: parseInt($('#pryfDuration').value, 10) || 0,
        Occasion: $('#pryfOccasion').value.trim(), Author: $('#pryfAuthor').value.trim(), Source: $('#pryfSource').value.trim(),
        Body: $('#pryfBody').value.trim(), Tags: $('#pryfTags').value.trim(), Active: $('#pryfActive').checked ? 1 : 0,
    };
    if (!fields.Title) { notify.warning('Title is required.'); return; }
    try {
        const d = await post({ action: 'save', id: editId || undefined, fields });
        const fresh = !editId;
        await load(); render();
        notify.success('Saved.');
        if (fresh) openModal(byId(d.id));   // offen lassen, damit Anhänge dazu können
        else closeModal();
    } catch (e) { logger.error('[Prayers] save', e); notify.error(e.message || 'Could not save.'); }
}
async function remove() {
    if (!editId) return;
    if (!await confirm({ title: 'Delete prayer', message: 'Delete this prayer and its attachments?', confirmText: 'Delete', danger: true })) return;
    try { await post({ action: 'delete', id: editId }); closeModal(); await load(); render(); notify.success('Deleted.'); }
    catch (e) { logger.error('[Prayers] delete', e); notify.error(e.message || 'Could not delete.'); }
}
async function upload() {
    if (!editId) return;
    const input = $('#pryfFileInput');
    const file = input.files?.[0];
    if (!file) { notify.warning('Choose a file.'); return; }
    const fd = new FormData();
    fd.append('action', 'upload'); fd.append('id', String(editId)); fd.append('file', file);
    const btn = $('#pryfUploadBtn');
    btn.disabled = true;
    try {
        const r = await fetch(API, { method: 'POST', body: fd, credentials: 'same-origin' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
        input.value = '';
        await load(); render();
        renderFiles(byId(editId)?.files || []);
        notify.success('Uploaded.');
    } catch (e) { logger.error('[Prayers] upload', e); notify.error(e.message || 'Upload failed.'); }
    finally { btn.disabled = false; }
}
async function removeFile(fileId) {
    if (!await confirm('Remove this attachment?')) return;
    try { await post({ action: 'file_delete', id: fileId }); await load(); render(); renderFiles(byId(editId)?.files || []); }
    catch (e) { logger.error('[Prayers] file delete', e); notify.error(e.message || 'Could not remove file.'); }
}

// ── Events (einmal) ──
function wire() {
    const root = $('#prayers-module');
    if (!root || root.dataset.wired) return;
    root.dataset.wired = '1';
    $('#prySearch').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderList(); });
    $('#pryKinds').addEventListener('click', (e) => { const b = e.target.closest('.pry-pill'); if (!b) return; state.kind = b.dataset.kind; render(); });
    $('#pryNewBtn').addEventListener('click', () => openModal(null));
    $('#pryList').addEventListener('click', (e) => {
        if (e.target.closest('a.pry-file')) return;
        const c = e.target.closest('.pry-card');
        if (!c) return;
        const p = byId(parseInt(c.dataset.id, 10));
        if (!p) return;
        if (e.target.closest('[data-act="edit"]')) openModal(p);
        else openReader(p);
    });
    root.addEventListener('click', (e) => {
        const close = e.target.closest('[data-close]');
        if (close) { close.dataset.close === 'reader' ? closeReader() : closeModal(); return; }
        if (e.target === $('#pryReader')) closeReader();
        if (e.target === $('#pryModal')) closeModal();
    });
    $('#pryReaderEdit').addEventListener('click', () => { const p = byId(readerId); closeReader(); if (p) openModal(p); });
    $('#pryReaderCopy').addEventListener('click', copyText);
    $('#pryReaderPrint').addEventListener('click', printPrayer);
    $('#pryfSaveBtn').addEventListener('click', save);
    $('#pryfDeleteBtn').addEventListener('click', remove);
    $('#pryfUploadBtn').addEventListener('click', upload);
    $('#pryfFiles').addEventListener('click', (e) => { const d = e.target.closest('[data-act="file-del"]'); if (d) removeFile(parseInt(d.closest('.pry-file-row').dataset.fileid, 10)); });
}

export default async function init() {
    try {
        await load();
        render();
        wire();
    } catch (e) {
        logger.error('[Prayers] init', e);
        const el = $('#pryList');
        if (el) el.innerHTML = `<div class="pry-empty">Could not load prayers: ${escapeHtml(e.message || '')}</div>`;
    }
}
