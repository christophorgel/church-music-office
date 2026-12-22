/**
 * modules/Warmups/Warmups.js — Choir warm-up exercises.
 * Hub: Library (exercise CRUD + notation files + MusicXML preview) | Planner | Review-Deck (beide lazy).
 */
import { $, escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';
import { createNotationEditor, renderNotationSVG, recenterAccidentals } from '/modules/Warmups/WarmupNotationEditor.js';

const API = '/api/warmups.php';

let notationEditor = null;   // aktive Editor-Instanz im Modal

const state = {
    categories: [],   // {id, Name, Phase, Icon, Sort}
    exercises: [],    // {id, Title, ..., categoryIds[], files[]}
    q: '',
    phase: 0,         // 0 = all
    openPhases: new Set(),   // aufgeklappte Phasen im Library-Akkordeon (Standard: alle zu)
};
let plannerModule = null;
let reviewModule = null;
let modalEditId = 0;   // currently edited exercise id (0 = new)

const DIFF_LABEL = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };

// ── data ──
async function loadList() {
    const res = await fetch(`${API}?action=list`, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    state.categories = data.categories || [];
    state.exercises = data.exercises || [];
}

const catById = (id) => state.categories.find(c => c.id === id);
const phaseOfExercise = (ex) => {
    const phases = (ex.categoryIds || []).map(id => catById(id)?.Phase).filter(Boolean);
    return phases.length ? Math.min(...phases) : 99;
};

// ── render ──
function renderPhaseFilter() {
    const el = $('#wuPhaseFilter');
    if (!el) return;
    const phases = [...new Set(state.categories.map(c => c.Phase))].sort((a, b) => a - b);
    const pill = (p, label) => `<button class="wu-phase-pill${state.phase === p ? ' is-active' : ''}" data-phase="${p}">${escapeHtml(label)}</button>`;
    el.innerHTML = pill(0, 'All') + phases.map(p => {
        const c = state.categories.find(x => x.Phase === p);
        return pill(p, `${c?.Icon || ''} ${c?.Name || 'Phase ' + p}`.trim());
    }).join('');
}

function exerciseMatches(ex) {
    if (state.phase && phaseOfExercise(ex) !== state.phase) return false;
    if (state.q) {
        const hay = `${ex.Title} ${ex.Purpose} ${ex.Tags} ${ex.Instructions}`.toLowerCase();
        if (!hay.includes(state.q)) return false;
    }
    return true;
}

function fileChip(f) {
    const icon = f.type === 'musicxml' ? '🎼' : (f.type === 'pdf' ? '📄' : '🖼️');
    return `<button type="button" class="wu-file-chip" data-fileid="${f.id}" data-filetype="${escapeHtml(f.type)}" data-fileurl="${escapeHtml(f.url)}" title="${escapeHtml(f.name)}">${icon} ${escapeHtml(f.name)}</button>`;
}

function exerciseCard(ex) {
    const cats = (ex.categoryIds || []).map(id => catById(id)).filter(Boolean)
        .map(c => `<span class="wu-cat-badge">${escapeHtml(c.Icon || '')} ${escapeHtml(c.Name)}</span>`).join('');
    const range = (ex.RangeLow || ex.RangeHigh) ? `<span class="wu-meta">🎚️ ${escapeHtml(ex.RangeLow || '?')}–${escapeHtml(ex.RangeHigh || '?')}</span>` : '';
    const files = (ex.files || []).map(fileChip).join('');
    const notation = ex.Notation ? renderNotationSVG(ex.Notation) : '';
    return `<div class="wu-card${ex.Active ? '' : ' wu-inactive'}" data-id="${ex.id}">
        <div class="wu-card-main">
            <div class="wu-card-title">${escapeHtml(ex.Title)}${ex.Active ? '' : ' <span class="wu-tag-off">inactive</span>'}${ex.Reviewed ? ' <span class="wu-tag-ok" title="Reviewed">✓</span>' : ' <span class="wu-tag-unchecked">unchecked</span>'}</div>
            ${ex.Purpose ? `<div class="wu-card-purpose">${escapeHtml(ex.Purpose)}</div>` : ''}
            <div class="wu-card-meta">
                <span class="wu-meta">⏱️ ${ex.DurationMin} min</span>
                <span class="wu-meta">⭐ ${escapeHtml(DIFF_LABEL[ex.Difficulty] || '')}</span>
                ${range}
            </div>
            ${cats ? `<div class="wu-card-cats">${cats}</div>` : ''}
            ${notation ? `<div class="wu-card-notation">${notation}</div>` : ''}
            ${files ? `<div class="wu-card-files">${files}</div>` : ''}
        </div>
        <div class="wu-card-actions">
            <button type="button" class="wu-icon-btn wu-edit" title="Edit">✏️</button>
        </div>
    </div>`;
}

function renderList() {
    const el = $('#wuList');
    if (!el) return;
    const visible = state.exercises.filter(exerciseMatches);
    if (!visible.length) { el.innerHTML = '<div class="wu-empty">No exercises found.</div>'; return; }
    // group by phase
    const phases = [...new Set(visible.map(phaseOfExercise))].sort((a, b) => a - b);
    el.innerHTML = phases.map(p => {
        const c = state.categories.find(x => x.Phase === p);
        const items = visible.filter(ex => phaseOfExercise(ex) === p).sort((a, b) => a.Title.localeCompare(b.Title));
        const label = c ? `${c.Icon || ''} Phase ${p} — ${c.Name}` : 'Uncategorized';
        // Akkordeon: standardmäßig zu; bei Suche/Phasenfilter offen, damit Treffer sichtbar sind
        const open = state.openPhases.has(p) || !!state.q || !!state.phase;
        const unchecked = items.filter(ex => !ex.Reviewed).length;
        return `<div class="wu-group${open ? ' is-open' : ''}" data-group="${p}">
            <button type="button" class="wu-group-hd" aria-expanded="${open}">
                <span class="wu-group-chev">▸</span> ${escapeHtml(label)} <span class="wu-group-count">${items.length}</span>
                ${unchecked ? `<span class="wu-group-unchecked" title="Not reviewed yet">${unchecked} unchecked</span>` : ''}
            </button>
            ${open ? `<div class="wu-group-bd">${items.map(exerciseCard).join('')}</div>` : ''}
        </div>`;
    }).join('');
    // Vorzeichen in den Karten-Vorschauen exakt auf die Notenkopf-Mitte schieben (getBBox)
    requestAnimationFrame(() => el.querySelectorAll('.wu-card-notation svg').forEach(recenterAccidentals));
}

function render() {
    renderPhaseFilter();
    renderList();
}

// ── modal ──
function openModal(ex) {
    modalEditId = ex?.id || 0;
    $('#wuModalTitle').textContent = ex ? 'Edit exercise' : 'New exercise';
    $('#wufId').value = ex?.id || '';
    $('#wufTitle').value = ex?.Title || '';
    $('#wufPurpose').value = ex?.Purpose || '';
    $('#wufInstructions').value = ex?.Instructions || '';
    $('#wufRangeLow').value = ex?.RangeLow || '';
    $('#wufRangeHigh').value = ex?.RangeHigh || '';
    $('#wufDifficulty').value = String(ex?.Difficulty || 1);
    $('#wufDuration').value = ex?.DurationMin ?? 2;
    $('#wufTags').value = ex?.Tags || '';
    $('#wufKeyPattern').value = ex?.KeyPattern || '';
    $('#wufAudioUrl').value = ex?.AudioUrl || '';
    $('#wufActive').checked = ex ? !!ex.Active : true;
    // categories
    const selected = new Set(ex?.categoryIds || []);
    $('#wufCategories').innerHTML = state.categories.slice().sort((a, b) => a.Phase - b.Phase).map(c =>
        `<label class="wu-cat-check"><input type="checkbox" value="${c.id}"${selected.has(c.id) ? ' checked' : ''}> ${escapeHtml(c.Icon || '')} ${escapeHtml(c.Name)}</label>`
    ).join('');
    // files (only for existing exercise)
    const filesSection = $('#wufFilesSection');
    if (ex?.id) { filesSection.hidden = false; renderModalFiles(ex.files || []); }
    else { filesSection.hidden = true; $('#wufFiles').innerHTML = ''; }
    $('#wufDeleteBtn').hidden = !ex?.id;
    // Noten-Editor (frisch aufbauen)
    notationEditor?.destroy();
    notationEditor = createNotationEditor($('#wufNotation'), ex?.Notation || null);
    $('#wuModal').hidden = false;
    offModalEsc?.();
    offModalEsc = bindEscapeClose($('#wuModal'), closeModal);   // ESC schließt wie bei allen Modalen
    requestAnimationFrame(() => notationEditor?.refresh());   // jetzt sichtbar → Vorzeichen exakt zentrieren
}
let offModalEsc = null;
function closeModal() {
    offModalEsc?.(); offModalEsc = null;
    notationEditor?.destroy(); notationEditor = null;
    $('#wuModal').hidden = true; modalEditId = 0;
}

function renderModalFiles(files) {
    $('#wufFiles').innerHTML = files.length
        ? files.map(f => `<div class="wu-file-row" data-fileid="${f.id}">
            ${fileChip(f)}
            <button type="button" class="wu-icon-btn wu-file-del" title="Remove">🗑️</button>
        </div>`).join('')
        : '<div class="wu-files-empty">No files yet.</div>';
}

async function saveExercise() {
    const title = $('#wufTitle').value.trim();
    if (!title) { notify.warning('Title is required.'); return; }
    const fields = {
        Title: title,
        Purpose: $('#wufPurpose').value.trim(),
        Instructions: $('#wufInstructions').value.trim(),
        RangeLow: $('#wufRangeLow').value.trim(),
        RangeHigh: $('#wufRangeHigh').value.trim(),
        Difficulty: parseInt($('#wufDifficulty').value, 10) || 1,
        DurationMin: parseInt($('#wufDuration').value, 10) || 0,
        Tags: $('#wufTags').value.trim(),
        KeyPattern: $('#wufKeyPattern').value.trim(),
        AudioUrl: $('#wufAudioUrl').value.trim(),
        Active: $('#wufActive').checked ? 1 : 0,
        Notation: notationEditor?.getData() ?? null,
    };
    const categoryIds = [...document.querySelectorAll('#wufCategories input:checked')].map(i => parseInt(i.value, 10));
    try {
        const res = await fetch(API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'save', id: modalEditId || undefined, fields, categoryIds }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.id) throw new Error(data?.error || `HTTP ${res.status}`);
        await loadList();
        render();
        refreshViews();
        notify.success('Saved.');
        // keep modal open on a fresh exercise so files can be added; switch to edit mode
        const saved = state.exercises.find(e => e.id === data.id);
        if (saved) openModal(saved);
    } catch (e) {
        logger.error('[Warmups] save', e);
        notify.error('Could not save.');
    }
}

async function deleteExercise() {
    if (!modalEditId) return;
    if (!await confirm({ title: 'Delete exercise', message: 'Delete this exercise and its files?', confirmText: 'Delete', danger: true })) return;
    try {
        const res = await fetch(API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'delete', id: modalEditId }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        closeModal();
        await loadList();
        render();
        refreshViews();
        notify.success('Deleted.');
    } catch (e) {
        logger.error('[Warmups] delete', e);
        notify.error('Could not delete.');
    }
}

async function uploadFile() {
    if (!modalEditId) { notify.warning('Save the exercise first.'); return; }
    const input = $('#wufFileInput');
    const file = input.files?.[0];
    if (!file) { notify.warning('Choose a file.'); return; }
    const fd = new FormData();
    fd.append('action', 'upload_file');
    fd.append('exercise_id', String(modalEditId));
    fd.append('type', $('#wufFileType').value);
    fd.append('file', file);
    const btn = $('#wufUploadBtn');
    btn.disabled = true; const orig = btn.textContent; btn.textContent = 'Uploading…';
    try {
        const res = await fetch(API, { method: 'POST', body: fd, credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.file) throw new Error(data?.error || `HTTP ${res.status}`);
        input.value = '';
        await loadList();
        const ex = state.exercises.find(e => e.id === modalEditId);
        renderModalFiles(ex?.files || []);
        render();
        notify.success('Uploaded.');
    } catch (e) {
        logger.error('[Warmups] upload', e);
        notify.error(e.message || 'Upload failed.');
    } finally {
        btn.disabled = false; btn.textContent = orig;
    }
}

async function deleteFile(fileId) {
    if (!await confirm('Remove this file?')) return;
    try {
        const res = await fetch(API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'delete_file', file_id: fileId }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await loadList();
        const ex = state.exercises.find(e => e.id === modalEditId);
        renderModalFiles(ex?.files || []);
        render();
    } catch (e) {
        logger.error('[Warmups] delete file', e);
        notify.error('Could not remove file.');
    }
}

// open a notation file: MusicXML → player, PDF/image → new tab
async function previewFile(type, url) {
    if (type === 'musicxml') {
        try {
            const { openPracticePlayer } = await import('/src/components/PracticePlayer.js');
            await openPracticePlayer({ url, title: 'Warm-up' });
        } catch (e) {
            logger.error('[Warmups] musicxml preview', e);
            notify.error('Could not open the player.');
        }
    } else {
        window.open(url, '_blank', 'noopener');
    }
}

/** Planer und Review-Deck zeigen dieselben Übungen (state) — nach Änderungen neu zeichnen. */
function refreshViews() {
    plannerModule?.refreshPlanner?.();
    reviewModule?.refreshReview?.();
}

// ── sub-navigation (Library | Planner | Review) ──
function setupSubnav() {
    const subnav = document.querySelector('#warmups-module .wu-subnav');
    if (!subnav || subnav._wired) return;
    subnav._wired = true;
    subnav.addEventListener('click', async (e) => {
        const btn = e.target.closest('.wu-subtab');
        if (!btn) return;
        subnav.querySelectorAll('.wu-subtab').forEach(b => b.classList.toggle('is-active', b === btn));
        const view = btn.dataset.wuview;
        const lib = $('#wuLibraryView'), plan = $('#wuPlannerView'), rev = $('#wuReviewView');
        lib.hidden = view !== 'library'; plan.hidden = view !== 'planner'; rev.hidden = view !== 'review';
        if (view === 'library') render();
        const context = { state, openEditor: openModal, reloadLibrary: async () => { await loadList(); render(); } };
        try {
            if (view === 'planner') {
                if (!plannerModule) { plannerModule = await import('./WarmupsPlanner.js'); await plannerModule.initPlanner(plan, context); }
                else plannerModule.refreshPlanner();
            } else if (view === 'review') {
                if (!reviewModule) { reviewModule = await import('./WarmupsReview.js'); reviewModule.initReview(rev, context); }
                else reviewModule.refreshReview();
            }
        } catch (err) {
            logger.error('[Warmups] view ' + view, err);
            (view === 'planner' ? plan : rev).innerHTML = '<div class="wu-empty">Could not load this view.</div>';
        }
    });
}

// ── events ──
function setupEvents() {
    $('#wuSearch')?.addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); renderList(); });
    $('#wuPhaseFilter')?.addEventListener('click', (e) => {
        const pill = e.target.closest('.wu-phase-pill');
        if (!pill) return;
        state.phase = parseInt(pill.dataset.phase, 10) || 0;
        render();
    });
    $('#wuNewBtn')?.addEventListener('click', () => openModal(null));

    $('#wuList')?.addEventListener('click', (e) => {
        const hd = e.target.closest('.wu-group-hd');
        if (hd) {
            const p = parseInt(hd.closest('.wu-group').dataset.group, 10);
            state.openPhases.has(p) ? state.openPhases.delete(p) : state.openPhases.add(p);
            renderList();
            return;
        }
        const chip = e.target.closest('.wu-file-chip');
        if (chip) { previewFile(chip.dataset.filetype, chip.dataset.fileurl); return; }
        const card = e.target.closest('.wu-card');
        if (!card) return;
        if (e.target.closest('.wu-edit')) {
            const ex = state.exercises.find(x => x.id === parseInt(card.dataset.id, 10));
            if (ex) openModal(ex);
        }
    });

    // modal
    const modal = $('#wuModal');
    modal?.querySelector('.wu-modal-close')?.addEventListener('click', closeModal);
    $('#wufCancelBtn')?.addEventListener('click', closeModal);
    $('#wufSaveBtn')?.addEventListener('click', saveExercise);
    $('#wufDeleteBtn')?.addEventListener('click', deleteExercise);
    $('#wufUploadBtn')?.addEventListener('click', uploadFile);
    modal?.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
    $('#wufFiles')?.addEventListener('click', (e) => {
        const chip = e.target.closest('.wu-file-chip');
        if (chip) { previewFile(chip.dataset.filetype, chip.dataset.fileurl); return; }
        const del = e.target.closest('.wu-file-del');
        if (del) { const row = del.closest('.wu-file-row'); deleteFile(parseInt(row.dataset.fileid, 10)); }
    });
}

export default async function init() {
    try {
        await loadList();
        render();
        setupEvents();
        setupSubnav();
    } catch (e) {
        logger.error('[Warmups] init', e);
        const list = $('#wuList');
        if (list) list.innerHTML = `<div class="wu-empty">Failed to load warm-ups: ${escapeHtml(e.message || '')}</div>`;
    }
}

export function cleanup() {
    plannerModule?.cleanupPlanner?.();
    plannerModule = null;
    reviewModule?.cleanupReview?.();
    reviewModule = null;
}
