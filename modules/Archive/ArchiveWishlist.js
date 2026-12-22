/**
 * /modules/Archive/ArchiveWishlist.js
 * Repertoire wishlist — paste a product URL (e.g. GIA), auto-extract
 * title / composer / publisher / price / voicing (+ audio preview),
 * track status (idea → ordered → acquired), and promote into the Archive.
 *
 * Lives as a sub-view of the Archive hub (see Archive.js setupArchiveSubnav).
 */

import { $, $$, escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { authService } from '/src/core/auth-service.js';

// Nur-Lese-Archiv: die `Archive`-Permission gibt nur den Tab frei. Wer nicht
// Admin/Complete/MusicEditor ist, sieht die Wunschliste, ändert sie aber nicht.
// Serverseitig gespiegelt in api/table-acl.php (WishlistItems → archive_editor).
const canEdit = () => authService.canEditArchive();

let root = null;
let opts = {};
let items = [];
let filterStatus = 'all';
let kind = 'choir';          // current wishlist: 'choir' | 'organ'
let audioEl = null;
let playingUrl = null;

const STATUSES = [
    { key: 'idea', label: 'Idea' },
    { key: 'ordered', label: 'Ordered' },
    { key: 'acquired', label: 'Acquired' },
];
const KINDS = [
    { key: 'choir', label: '🎵 Choir', category: 1 },
    { key: 'organ', label: '🎹 Organ', category: 2 },
];
const statusLabel = k => (STATUSES.find(s => s.key === k)?.label || 'Idea');
const money = n => (n == null || n === '') ? '' : `$${(Number(n) || 0).toFixed(2)}`;
const itemKind = i => (i.Kind === 'organ' ? 'organ' : 'choir');
const formatBadge = f => f === 'download' ? '<span class="wl-fmt wl-fmt-dl">📥 Download</span>'
    : (f === 'print' ? '<span class="wl-fmt wl-fmt-pr">🖨️ Print</span>' : '');

// ----------------------------------------------------------------
// Lifecycle
// ----------------------------------------------------------------
export async function initWishlist(container, options = {}) {
    root = container;
    opts = options || {};
    kind = options.kind === 'organ' ? 'organ' : 'choir';
    root.innerHTML = `
        <div class="wl-wrap">
            ${canEdit() ? `<div class="wl-addbar">
                <div class="wl-addbar-main">
                    <input type="url" id="wlUrl" class="form-input" placeholder="Paste a product link…">
                    <button id="wlAdd" class="btn btn-primary">+ Add</button>
                </div>
                <p class="wl-addbar-hint" id="wlHint"></p>
            </div>` : ''}
            <div class="wl-filters" id="wlFilters"></div>
            <div class="wl-list" id="wlList"><div class="wl-loading">Loading…</div></div>
        </div>`;
    wire();
    await load();
}

export function cleanupWishlist() {
    stopAudio();
    document.getElementById('wlEditModal')?.remove();
    root = null;
    items = [];
}

// Vom Archive-Hub aufgerufen, wenn zwischen den Tabs „Wishlist Choir/Organ" gewechselt wird.
export function setWishlistKind(k) {
    kind = k === 'organ' ? 'organ' : 'choir';
    filterStatus = 'all';
    render();
}

// ----------------------------------------------------------------
// Data
// ----------------------------------------------------------------
async function load() {
    try {
        const res = await fetch('/api/db-proxy.php?table=WishlistItems', { credentials: 'same-origin' });
        const data = await res.json().catch(() => []);
        const rows = Array.isArray(data) ? data : (data.data || []);
        items = rows.map(raw => ({ id: raw.id ?? raw.fields?.id, ...(raw.fields || raw) }));
        items.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    } catch (e) {
        logger.error('[Wishlist] load failed', e);
        items = [];
    }
    render();
}

async function dbPost(fields) {
    const r = await fetch('/api/db-proxy.php?table=WishlistItems', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ fields }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json().catch(() => ({}));
}
async function dbPut(id, fields) {
    const r = await fetch(`/api/db-proxy.php?table=WishlistItems&id=${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ fields }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
}
async function dbDelete(id) {
    const r = await fetch(`/api/db-proxy.php?table=WishlistItems&id=${id}`, { method: 'DELETE', credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

// ----------------------------------------------------------------
// Add from URL (extract + save)
// ----------------------------------------------------------------
async function addFromUrl() {
    const input = $('#wlUrl');
    const url = (input.value || '').trim();
    if (!/^https?:\/\//i.test(url)) { notify.error('Please paste a valid http(s) link.'); return; }

    const btn = $('#wlAdd');
    btn.disabled = true; const lbl = btn.textContent; btn.textContent = 'Extracting…';
    try {
        const res = await fetch('/api/archive-import.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'wishlist_extract', url }),
        });
        const out = await res.json().catch(() => ({}));
        if (!out.ok) { notify.error(out.error || 'Could not read that page.'); return; }
        const d = out.data || {};
        await dbPost({
            Url: d.url || url,
            Title: d.title || '',
            Composer: d.composer || '',
            Publisher: d.publisher || '',
            Price: (d.price != null && d.price !== '') ? d.price : null,
            Voicing: d.voicing || '',
            ProductCode: d.productCode || '',
            AudioUrl: d.audioUrl || '',
            Format: d.format || '',
            Kind: kind,
            Status: 'idea',
        });
        input.value = '';
        await load();
        notify.success(d.title ? `Added “${d.title}”.` : 'Added to wishlist.');
    } catch (e) {
        logger.error('[Wishlist] add failed', e);
        notify.error('Could not add this link.');
    } finally {
        btn.disabled = false; btn.textContent = lbl;
    }
}

// ----------------------------------------------------------------
// Render
// ----------------------------------------------------------------
function render() {
    renderHint();
    renderFilters();
    renderList();
}

function ofKind() { return items.filter(i => itemKind(i) === kind); }

// Hinweistext + Placeholder je nach aktivem Wishlist-Tab (Choir/Organ).
function renderHint() {
    const hint = $('#wlHint');
    if (hint) hint.textContent = kind === 'organ'
        ? 'Pulls title, composer, publisher, price & whether it is download or print.'
        : 'Pulls title, composer, publisher, price & audio preview automatically.';
    const url = $('#wlUrl');
    if (url) url.placeholder = kind === 'organ'
        ? 'Paste an organ-score link — e.g. https://www.barenreiter.us/products/…'
        : 'Paste a product link — e.g. https://giamusic.com/resource/…';
}

function renderFilters() {
    const el = $('#wlFilters');
    if (!el) return;
    const scoped = ofKind();
    const counts = { all: scoped.length };
    STATUSES.forEach(s => { counts[s.key] = scoped.filter(i => (i.Status || 'idea') === s.key).length; });
    const estTotal = scoped
        .filter(i => (i.Status || 'idea') !== 'acquired')
        .reduce((a, i) => a + (Number(i.Price) || 0), 0);

    const tab = (key, label) =>
        `<button class="wl-filter ${filterStatus === key ? 'is-active' : ''}" data-status="${key}">${label} <span class="wl-filter-count">${counts[key] || 0}</span></button>`;

    el.innerHTML =
        `<div class="wl-filter-tabs">${tab('all', 'All')}${STATUSES.map(s => tab(s.key, s.label)).join('')}</div>` +
        `<div class="wl-est">Open est. cost: <strong>${money(estTotal) || '$0.00'}</strong></div>`;
}

function renderList() {
    const el = $('#wlList');
    if (!el) return;
    const scoped = ofKind();
    const list = filterStatus === 'all' ? scoped : scoped.filter(i => (i.Status || 'idea') === filterStatus);
    if (!list.length) {
        el.innerHTML = `<div class="wl-empty">${scoped.length ? 'Nothing in this filter.' : 'No ideas here yet — paste a product link above to start.'}</div>`;
        return;
    }
    el.innerHTML = list.map(card).join('');
}

function card(i) {
    const status = i.Status || 'idea';
    const meta = [
        i.Publisher ? escapeHtml(i.Publisher) : '',
        money(i.Price),
        i.Voicing ? escapeHtml(i.Voicing) : '',
        i.ProductCode ? escapeHtml(i.ProductCode) : '',
    ].filter(Boolean).join(' · ');
    const fmt = formatBadge(i.Format);
    const isPlaying = playingUrl && playingUrl === i.AudioUrl;
    const audioBtn = i.AudioUrl
        ? `<button class="wl-audio ${isPlaying ? 'is-playing' : ''}" data-act="audio" data-id="${i.id}" title="Play audio preview">${isPlaying ? '⏸' : '▶'}</button>`
        : '<span class="wl-audio is-empty">♪</span>';
    const statusSel = canEdit()
        ? `<select class="wl-status wl-status-${status}" data-act="status" data-id="${i.id}">` +
          STATUSES.map(s => `<option value="${s.key}"${s.key === status ? ' selected' : ''}>${s.label}</option>`).join('') + '</select>'
        : `<span class="wl-status wl-status-${status} is-static">${statusLabel(status)}</span>`;
    const promote = (canEdit() && status !== 'acquired' && !i.WorkID)
        ? `<button class="btn btn-secondary wl-btn" data-act="promote" data-id="${i.id}">→ Add to Archive</button>` : '';
    const linked = i.WorkID ? `<span class="wl-linked" title="In your Archive">✓ In Archive</span>` : '';

    return `
        <div class="wl-card" data-id="${i.id}">
            ${audioBtn}
            <div class="wl-card-main">
                <div class="wl-title">${i.Url ? `<a href="${escapeHtml(i.Url)}" target="_blank" rel="noopener">${escapeHtml(i.Title || 'Untitled')}</a>` : escapeHtml(i.Title || 'Untitled')}</div>
                <div class="wl-composer">${escapeHtml(i.Composer || '—')}${fmt}</div>
                ${meta ? `<div class="wl-meta">${meta}</div>` : ''}
                ${i.Note ? `<div class="wl-note">${escapeHtml(i.Note)}</div>` : ''}
            </div>
            <div class="wl-card-side">
                ${statusSel}
                ${linked}
                <div class="wl-actions">
                    ${promote}
                    ${canEdit() ? `
                    <button class="btn-icon wl-icon" data-act="edit" data-id="${i.id}" title="Edit">✎</button>
                    <button class="btn-icon wl-icon wl-del" data-act="delete" data-id="${i.id}" title="Delete">🗑</button>` : ''}
                </div>
            </div>
        </div>`;
}

// ----------------------------------------------------------------
// Audio preview
// ----------------------------------------------------------------
function stopAudio() {
    if (audioEl) { audioEl.pause(); audioEl = null; }
    playingUrl = null;
}
function toggleAudio(url) {
    if (playingUrl === url) { stopAudio(); renderList(); return; }
    stopAudio();
    audioEl = new Audio(url);
    audioEl.onended = () => { playingUrl = null; renderList(); };
    audioEl.onerror = () => { playingUrl = null; notify.error('Could not play the audio preview.'); renderList(); };
    audioEl.play().then(() => { playingUrl = url; renderList(); }).catch(() => { playingUrl = null; });
}

// ----------------------------------------------------------------
// Actions
// ----------------------------------------------------------------
async function changeStatus(id, value) {
    const item = items.find(i => String(i.id) === String(id));
    if (!item) return;
    item.Status = value;
    try { await dbPut(id, { Status: value }); renderFilters(); }
    catch (e) { logger.error('[Wishlist] status', e); notify.error('Could not update status.'); }
}

async function promote(id) {
    const item = items.find(i => String(i.id) === String(id));
    if (!item) return;
    if (!(await confirm({ title: 'Add to Archive', message: `Create an archive entry for “${item.Title || 'this work'}”? The score itself can be imported later once you own it.`, confirmText: 'Add' }))) return;
    try {
        const res = await fetch('/api/archive-import.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({
                action: 'wishlist_promote',
                title: item.Title || '', composer: item.Composer || '',
                publisher: item.Publisher || '', voicing: item.Voicing || '',
                categoryId: (KINDS.find(k => k.key === itemKind(item))?.category) || 1,
            }),
        });
        const out = await res.json().catch(() => ({}));
        if (!out.ok || !out.work_id) { notify.error(out.error || 'Could not create the archive entry.'); return; }
        await dbPut(id, { Status: 'acquired', WorkID: out.work_id });
        await load();
        opts.refreshLibrary?.();
        notify.success('Added to your Archive.');
    } catch (e) {
        logger.error('[Wishlist] promote', e);
        notify.error('Could not add to Archive.');
    }
}

async function removeItem(id) {
    const item = items.find(i => String(i.id) === String(id));
    if (!(await confirm({ title: 'Delete', message: `Remove “${item?.Title || 'this item'}” from the wishlist?`, confirmText: 'Delete', danger: true }))) return;
    try { await dbDelete(id); await load(); notify.success('Removed.'); }
    catch (e) { logger.error('[Wishlist] delete', e); notify.error('Could not delete.'); }
}

// ----------------------------------------------------------------
// Edit modal
// ----------------------------------------------------------------
function openEdit(id) {
    const i = items.find(x => String(x.id) === String(id));
    if (!i) return;
    document.getElementById('wlEditModal')?.remove();
    const ov = document.createElement('div');
    ov.id = 'wlEditModal';
    ov.className = 'wl-modal';
    ov.innerHTML = `
        <div class="wl-modal-box">
            <div class="wl-modal-head"><h3>Edit Item</h3><button class="wl-modal-close" type="button">&times;</button></div>
            <div class="wl-modal-body">
                <div class="wl-form-grid">
                    <label class="wl-span2">Title<input type="text" id="wlfTitle" class="form-input" value="${escapeHtml(i.Title || '')}"></label>
                    <label class="wl-span2">Composer<input type="text" id="wlfComposer" class="form-input" value="${escapeHtml(i.Composer || '')}"></label>
                    <label>Publisher<input type="text" id="wlfPublisher" class="form-input" value="${escapeHtml(i.Publisher || '')}"></label>
                    <label>Price (USD)<input type="number" step="0.01" min="0" id="wlfPrice" class="form-input" value="${i.Price != null ? i.Price : ''}"></label>
                    <label>Voicing<input type="text" id="wlfVoicing" class="form-input" value="${escapeHtml(i.Voicing || '')}"></label>
                    <label>Format<select id="wlfFormat" class="form-input">
                        <option value=""${!i.Format ? ' selected' : ''}>—</option>
                        <option value="download"${i.Format === 'download' ? ' selected' : ''}>Download</option>
                        <option value="print"${i.Format === 'print' ? ' selected' : ''}>Print</option>
                    </select></label>
                    <label>Product code<input type="text" id="wlfCode" class="form-input" value="${escapeHtml(i.ProductCode || '')}"></label>
                    <label class="wl-span2">Note<input type="text" id="wlfNote" class="form-input" value="${escapeHtml(i.Note || '')}"></label>
                </div>
            </div>
            <div class="wl-modal-foot">
                <button class="btn btn-secondary" id="wlfCancel" type="button">Cancel</button>
                <button class="btn btn-primary" id="wlfSave" type="button">Save</button>
            </div>
        </div>`;
    document.body.appendChild(ov);
    // Über den modal-manager: ESC + Scroll-Lock + Stacking; onClose entfernt das Overlay.
    const close = () => modalManager.close(ov);
    ov.querySelector('.wl-modal-close').onclick = close;
    ov.querySelector('#wlfCancel').onclick = close;
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    modalManager.open(ov, { closeOnEsc: true, closeOnBackdrop: false, onClose: () => ov.remove() });
    ov.querySelector('#wlfSave').onclick = async () => {
        const priceRaw = $('#wlfPrice').value.trim();
        const fields = {
            Title: $('#wlfTitle').value.trim(),
            Composer: $('#wlfComposer').value.trim(),
            Publisher: $('#wlfPublisher').value.trim(),
            Price: priceRaw === '' ? null : (parseFloat(priceRaw) || 0),
            Voicing: $('#wlfVoicing').value.trim(),
            Format: $('#wlfFormat').value,
            ProductCode: $('#wlfCode').value.trim(),
            Note: $('#wlfNote').value.trim() || null,
        };
        try { await dbPut(id, fields); close(); await load(); notify.success('Saved.'); }
        catch (e) { logger.error('[Wishlist] edit save', e); notify.error('Could not save.'); }
    };
}

// ----------------------------------------------------------------
// Events
// ----------------------------------------------------------------
function wire() {
    $('#wlAdd')?.addEventListener('click', addFromUrl);
    $('#wlUrl')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addFromUrl(); } });

    $('#wlFilters')?.addEventListener('click', e => {
        const btn = e.target.closest('.wl-filter');
        if (!btn) return;
        filterStatus = btn.dataset.status;
        render();
    });

    $('#wlList')?.addEventListener('change', e => {
        const sel = e.target.closest('.wl-status');
        if (sel && canEdit()) changeStatus(sel.dataset.id, sel.value);
    });
    $('#wlList')?.addEventListener('click', e => {
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const id = btn.dataset.id;
        const act = btn.dataset.act;
        if (act !== 'audio' && !canEdit()) return;   // Nur-Lese-Archiv
        switch (act) {
            case 'audio': { const i = items.find(x => String(x.id) === String(id)); if (i?.AudioUrl) toggleAudio(i.AudioUrl); break; }
            case 'promote': promote(id); break;
            case 'edit': openEdit(id); break;
            case 'delete': removeItem(id); break;
        }
    });
}
