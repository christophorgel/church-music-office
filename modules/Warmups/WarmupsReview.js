/**
 * modules/Warmups/WarmupsReview.js — Review-Deck: jede Übung einmal durchsehen (wie früher „Complete").
 *
 * Eine Karte pro Übung. Rechts wischen / → = passt (Reviewed), links wischen / ← = später,
 * E = bearbeiten (Modal der Library), D = deaktivieren, U = letzte Entscheidung zurück.
 * Erst geprüfte Übungen nimmt „Suggest" im Planer. Standard: nur ungeprüfte aktive Übungen.
 *
 * Geladen lazy aus Warmups.js: initReview(container, { state, openEditor, reloadLibrary }).
 */
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { renderNotationSVG, recenterAccidentals } from '/modules/Warmups/WarmupNotationEditor.js';

const API = '/api/warmups.php';
const SWIPE_PX = 110;
const DIFF_LABEL = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };

const rs = {
    showAll: false,     // false = nur ungeprüfte aktive Übungen
    queue: [],          // Übungs-IDs in Reihenfolge
    pos: 0,
    history: [],        // [{id, action, prev}] für „Undo"
};
let root = null;
let ctx = null;
let onKey = null;
let busy = false;

const exById = (id) => (ctx?.state.exercises || []).find(e => e.id === id);
const catById = (id) => (ctx?.state.categories || []).find(c => c.id === id);
function phaseOf(ex) {
    const phases = (ex?.categoryIds || []).map(id => catById(id)?.Phase).filter(Boolean);
    return phases.length ? Math.min(...phases) : 99;
}

async function api(body) {
    const res = await fetch(API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
}

/** Warteschlange aufbauen: nach Phase und Titel, damit man den Ablauf der Reihe nach sieht. */
function buildQueue() {
    const list = (ctx.state.exercises || [])
        .filter(e => rs.showAll || (e.Active && !e.Reviewed))
        .sort((a, b) => phaseOf(a) - phaseOf(b) || a.Title.localeCompare(b.Title));
    rs.queue = list.map(e => e.id);
    rs.pos = 0;
}

function counts() {
    const all = (ctx.state.exercises || []).filter(e => e.Active);
    return { done: all.filter(e => e.Reviewed).length, total: all.length };
}

// ── Render ───────────────────────────────────────────────
function render() {
    if (!root) return;
    const { done, total } = counts();
    const pct = total ? Math.round((done / total) * 100) : 0;
    const id = rs.queue[rs.pos];
    const ex = id ? exById(id) : null;
    root.innerHTML = `<div class="wur">
        <div class="wur-top">
            <div class="wur-progress"><div class="wur-progress-fill" style="width:${pct}%"></div></div>
            <span class="wur-count">${done} of ${total} reviewed</span>
            <label class="wur-all"><input type="checkbox" id="wurShowAll"${rs.showAll ? ' checked' : ''}> show all (incl. reviewed/inactive)</label>
        </div>
        ${ex ? renderCard(ex) : renderDone(done, total)}
        ${ex ? `<div class="wur-actions">
            <button type="button" class="wu-btn wur-later" title="Later (←)">← Later</button>
            <button type="button" class="wu-btn wur-edit" title="Edit (E)">✏️ Edit</button>
            <button type="button" class="wu-btn wu-btn-danger wur-off" title="Deactivate (D)">🚫 Deactivate</button>
            <button type="button" class="wu-btn wu-btn-primary wur-ok" title="Looks good (→)">✓ Looks good</button>
        </div>
        <div class="wur-hint">Swipe right = looks good · left = later · keys: → ← E D · U = undo${rs.history.length ? ' <button type="button" class="wur-undo">↶ Undo</button>' : ''}</div>` : ''}
    </div>`;
    root.querySelectorAll('.wur-card svg').forEach(recenterAccidentals);
    wireSwipe();
}

function renderCard(ex) {
    const p = phaseOf(ex);
    const cats = (ex.categoryIds || []).map(catById).filter(Boolean)
        .map(c => `<span class="wu-cat-badge">${escapeHtml(c.Icon || '')} ${escapeHtml(c.Name)}</span>`).join('');
    const notation = ex.Notation ? renderNotationSVG(ex.Notation) : '';
    const range = (ex.RangeLow || ex.RangeHigh) ? `<span class="wu-meta">🎚️ ${escapeHtml(ex.RangeLow || '?')}–${escapeHtml(ex.RangeHigh || '?')}</span>` : '';
    const state = ex.Reviewed ? '<span class="wur-state is-ok">reviewed</span>' : '';
    const off = ex.Active ? '' : '<span class="wur-state is-off">inactive</span>';
    return `<div class="wur-stage">
        <div class="wur-card" data-phase="${p <= 5 ? p : 'game'}">
            <div class="wur-stamp wur-stamp-ok">✓ GOOD</div>
            <div class="wur-stamp wur-stamp-later">LATER</div>
            <div class="wur-card-pos">${rs.pos + 1} / ${rs.queue.length} ${state}${off}</div>
            <h2 class="wur-title">${escapeHtml(ex.Title)}</h2>
            ${ex.Purpose ? `<div class="wur-purpose">${escapeHtml(ex.Purpose)}</div>` : ''}
            <div class="wu-card-meta">
                <span class="wu-meta">⏱️ ${ex.DurationMin} min</span>
                <span class="wu-meta">⭐ ${escapeHtml(DIFF_LABEL[ex.Difficulty] || '')}</span>
                ${range}
                ${ex.KeyPattern ? `<span class="wu-meta">🔁 ${escapeHtml(ex.KeyPattern)}</span>` : ''}
            </div>
            ${cats ? `<div class="wu-card-cats">${cats}</div>` : '<div class="wur-warn">No phase/category assigned.</div>'}
            ${ex.Instructions ? `<div class="wur-instr">${escapeHtml(ex.Instructions)}</div>` : '<div class="wur-warn">No instructions yet.</div>'}
            ${notation ? `<div class="wur-notation">${notation}</div>` : ''}
            ${ex.AudioUrl ? `<a class="wup-video" href="${escapeHtml(ex.AudioUrl)}" target="_blank" rel="noopener">▶ Video / audio</a>` : ''}
        </div>
    </div>`;
}

function renderDone(done, total) {
    return `<div class="wur-done">
        <div class="wur-done-icon">🎉</div>
        <div class="wur-done-txt">${rs.showAll ? 'End of the list.' : (done >= total ? 'All active exercises are reviewed.' : 'Nothing left in this round — skipped ones come back next time.')}</div>
        <button type="button" class="wu-btn wur-restart">Start over</button>
    </div>`;
}

// ── Entscheidungen ───────────────────────────────────────
async function decide(action) {
    if (busy) return;
    const id = rs.queue[rs.pos];
    const ex = exById(id);
    if (!ex) return;
    busy = true;
    try {
        if (action === 'ok') {
            await api({ action: 'review', id, reviewed: true });
            rs.history.push({ id, action, prev: { Reviewed: ex.Reviewed, Active: ex.Active } });
            ex.Reviewed = 1;
        } else if (action === 'off') {
            await api({ action: 'save', id, fields: { Active: 0 } });
            await api({ action: 'review', id, reviewed: true });   // entschieden → nicht erneut vorlegen
            rs.history.push({ id, action, prev: { Reviewed: ex.Reviewed, Active: ex.Active } });
            ex.Active = 0; ex.Reviewed = 1;
        } else if (action === 'later') {
            rs.history.push({ id, action, prev: null });
        }
        rs.pos++;
        animateOut(action);
    } catch (e) {
        logger.error('[WarmupsReview] decide', e);
        notify.error(e.message === 'No permission' ? 'You are not allowed to edit warm-ups.' : 'Could not save.');
    } finally {
        busy = false;
    }
}

async function undo() {
    const last = rs.history.pop();
    if (!last || busy) return;
    busy = true;
    try {
        const ex = exById(last.id);
        if (last.prev && ex) {
            if (last.action === 'off' && last.prev.Active) await api({ action: 'save', id: last.id, fields: { Active: 1 } });
            await api({ action: 'review', id: last.id, reviewed: !!last.prev.Reviewed });
            ex.Active = last.prev.Active; ex.Reviewed = last.prev.Reviewed;
        }
        const i = rs.queue.indexOf(last.id);
        if (i >= 0) rs.pos = i; else { rs.queue.splice(rs.pos, 0, last.id); }
        render();
    } catch (e) {
        logger.error('[WarmupsReview] undo', e);
        notify.error('Could not undo.');
    } finally {
        busy = false;
    }
}

function animateOut(action) {
    const card = root?.querySelector('.wur-card');
    if (!card) { render(); return; }
    const dx = action === 'later' ? -1 : 1;
    card.style.transition = 'transform .22s ease, opacity .22s ease';
    card.style.transform = `translateX(${dx * 520}px) rotate(${dx * 12}deg)`;
    card.style.opacity = '0';
    setTimeout(render, 200);
}

// ── Wischen ──────────────────────────────────────────────
function wireSwipe() {
    const card = root?.querySelector('.wur-card');
    if (!card) return;
    let start = null;
    card.addEventListener('pointerdown', (e) => {
        if (e.target.closest('a, button')) return;
        start = { x: e.clientX, y: e.clientY };
        card.setPointerCapture(e.pointerId);
        card.style.transition = 'none';
    });
    card.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        card.style.transform = `translateX(${dx}px) rotate(${dx / 25}deg)`;
        card.classList.toggle('show-ok', dx > SWIPE_PX / 2);
        card.classList.toggle('show-later', dx < -SWIPE_PX / 2);
    });
    const end = (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        start = null;
        if (dx > SWIPE_PX) return decide('ok');
        if (dx < -SWIPE_PX) return decide('later');
        card.style.transition = 'transform .18s ease';
        card.style.transform = '';
        card.classList.remove('show-ok', 'show-later');
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
}

function wire() {
    if (!root || root._wurWired) return;
    root._wurWired = true;
    root.addEventListener('click', (e) => {
        const t = e.target;
        if (t.closest('.wur-ok')) return decide('ok');
        if (t.closest('.wur-later')) return decide('later');
        if (t.closest('.wur-off')) return decide('off');
        if (t.closest('.wur-undo')) return undo();
        if (t.closest('.wur-edit')) { const ex = exById(rs.queue[rs.pos]); if (ex) ctx.openEditor(ex); return; }
        if (t.closest('.wur-restart')) { rs.history = []; buildQueue(); render(); }
    });
    root.addEventListener('change', (e) => {
        if (e.target.id === 'wurShowAll') { rs.showAll = e.target.checked; buildQueue(); render(); }
    });
    // Tastatur nur, solange das Deck sichtbar ist und kein Eingabefeld/Modal den Fokus hat
    onKey = (e) => {
        if (!root?.isConnected || root.closest('[hidden]') || root.hidden) return;
        if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
        if (document.querySelector('#wuModal:not([hidden])')) return;
        const k = e.key.toLowerCase();
        if (e.key === 'ArrowRight') { e.preventDefault(); decide('ok'); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); decide('later'); }
        else if (k === 'e') { const ex = exById(rs.queue[rs.pos]); if (ex) ctx.openEditor(ex); }
        else if (k === 'd') decide('off');
        else if (k === 'u') undo();
    };
    document.addEventListener('keydown', onKey);
}

// ── Lebenszyklus ─────────────────────────────────────────
export function initReview(container, context) {
    root = container; ctx = context;
    wire();
    buildQueue();
    render();
}

/** Nach Bearbeiten im Modal: Karte mit den neuen Daten zeigen, Position behalten. */
export function refreshReview() {
    if (!root?.isConnected) return;
    rs.queue = rs.queue.filter(id => exById(id));
    if (rs.pos > rs.queue.length) rs.pos = rs.queue.length;
    render();
}

export function cleanupReview() {
    if (onKey) document.removeEventListener('keydown', onKey);
    onKey = null; root = null; ctx = null;
}
