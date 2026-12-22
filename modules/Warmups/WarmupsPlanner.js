/**
 * modules/Warmups/WarmupsPlanner.js — Einsing-Planer (Slice 3 des Warm-up-Moduls).
 *
 * Ein Plan = Datum (+ optional ein Dienst/eine Probe) + Zielzeit + geordnete Übungen mit
 * Tonart und Notiz je Posten. Links die Pläne, in der Mitte der gewählte Plan, rechts die
 * Bibliothek zum Hinzufügen. Jede Änderung wird nach kurzer Pause automatisch gespeichert.
 *
 * „Suggest" füllt den Plan entlang der Phasen 1–5 (Körper → Stimme → Umfang → Intonation →
 * Repertoire) bis zur Zielzeit; Übungen aus den letzten Plänen kommen dabei seltener dran.
 * Optional kommt ein Spiel aus den Kategorien 6–10 (Playful Choir) nach dem Körper-Teil dazu.
 *
 * Geladen lazy aus Warmups.js: initPlanner(container, { state, reloadLibrary }).
 */
import { escapeHtml } from '/src/core/utils.js';
import { parishToday, addDays, formatDay, parseDay } from '/src/core/parish-time.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { renderNotationSVG, recenterAccidentals } from '/modules/Warmups/WarmupNotationEditor.js';

const API = '/api/warmups.php';
const VOCAL_PHASES = [1, 2, 3, 4, 5];
// Anteil der Zielzeit je Phase beim Vorschlag
const PHASE_SHARE = { 1: 0.2, 2: 0.25, 3: 0.2, 4: 0.2, 5: 0.15 };
const RECENT_PLANS = 3;   // Übungen aus so vielen letzten Plänen gelten als „recently used"

const ps = {
    plans: [],          // {id, Title, PlanDate, TargetMin, DienstID, service, items[{ExerciseID, MusicKey, Note}]}
    selId: 0,
    q: '',
    phase: 0,
    withGame: false,
    services: [],       // Dienste rund um das Plan-Datum
    servicesFor: '',    // Datum, für das services geladen sind
    open: new Set(),    // aufgeklappte Posten (Index)
    dragIdx: -1,
    preview: 0,         // Übung in der Bibliotheks-Vorschau
};
let root = null;
let ctx = null;
let saveTimer = null;
let saveChain = Promise.resolve();

// ── Daten ────────────────────────────────────────────────
async function api(body) {
    const res = await fetch(API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
}

async function loadPlans() {
    const res = await fetch(`${API}?action=plans`, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    ps.plans = data.plans || [];
}

async function loadServices(date) {
    if (!date) { ps.services = []; ps.servicesFor = ''; return; }
    if (ps.servicesFor === date) return;
    try {
        const res = await fetch(`${API}?action=services&date=${encodeURIComponent(date)}`, { credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        ps.services = data.services || [];
        ps.servicesFor = date;
    } catch (e) {
        logger.warn('[WarmupsPlanner] services', e);
        ps.services = [];
    }
}

const current = () => ps.plans.find(p => p.id === ps.selId) || null;
const exById = (id) => (ctx?.state.exercises || []).find(e => e.id === id);
const catById = (id) => (ctx?.state.categories || []).find(c => c.id === id);
function phaseOf(ex) {
    const phases = (ex?.categoryIds || []).map(id => catById(id)?.Phase).filter(Boolean);
    return phases.length ? Math.min(...phases) : 99;
}
const catOfPhase = (p) => (ctx?.state.categories || []).find(c => c.Phase === p);
const minutes = (plan) => (plan?.items || []).reduce((s, it) => s + (exById(it.ExerciseID)?.DurationMin || 0), 0);

/** Übungs-IDs aus den letzten Plänen (ohne den aktuellen). */
function recentIds(plan) {
    const others = ps.plans.filter(p => p.id !== plan?.id)
        .sort((a, b) => String(b.PlanDate || '').localeCompare(String(a.PlanDate || '')))
        .slice(0, RECENT_PLANS);
    return new Set(others.flatMap(p => p.items.map(it => it.ExerciseID)));
}

function fmtDate(iso) {
    if (!iso) return 'No date';
    return formatDay(String(iso).slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

// ── Speichern (automatisch, nacheinander) ────────────────
function scheduleSave() {
    setStatus('Unsaved…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 700);
}

function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    const plan = current();
    if (!plan) return saveChain;
    const body = {
        action: 'save_plan', id: plan.id > 0 ? plan.id : undefined,
        fields: { Title: plan.Title, PlanDate: plan.PlanDate, TargetMin: plan.TargetMin, DienstID: plan.DienstID || null },
        items: plan.items,
    };
    setStatus('Saving…');
    saveChain = saveChain.then(() => api(body)).then(() => setStatus('Saved')).catch(e => {
        logger.error('[WarmupsPlanner] save', e);
        setStatus('Not saved');
        notify.error(e.message === 'No permission' ? 'You are not allowed to edit warm-ups.' : 'Could not save the plan.');
    });
    return saveChain;
}

function setStatus(text) {
    const el = root?.querySelector('#wupStatus');
    if (el) el.textContent = text;
}

// ── Render ───────────────────────────────────────────────
function render() {
    if (!root) return;
    root.innerHTML = `<div class="wup-layout">
        <aside class="wup-plans">
            <button type="button" class="wu-btn wu-btn-primary wup-new">+ New plan</button>
            <div class="wup-plan-list">${renderPlanList()}</div>
        </aside>
        <section class="wup-editor">${renderEditor()}</section>
        <aside class="wup-lib">${renderLibrary()}</aside>
    </div>`;
    root.querySelectorAll('.wup-item-notation svg').forEach(recenterAccidentals);
}


function renderPlanList() {
    if (!ps.plans.length) return '<div class="wu-empty">No plans yet.</div>';
    return ps.plans.map(p => {
        const min = minutes(p);
        return `<button type="button" class="wup-plan${p.id === ps.selId ? ' is-active' : ''}" data-plan="${p.id}">
            <span class="wup-plan-date">${escapeHtml(fmtDate(p.PlanDate))}</span>
            <span class="wup-plan-title">${escapeHtml(p.Title || 'Warm-up')}</span>
            <span class="wup-plan-meta">${min} / ${p.TargetMin} min · ${p.items.length} exercises${p.service ? ' · 🔗' : ''}</span>
        </button>`;
    }).join('');
}

function renderTimeBar(plan) {
    const total = minutes(plan);
    const scale = Math.max(total, plan.TargetMin, 1);
    const byPhase = new Map();
    for (const it of plan.items) {
        const ex = exById(it.ExerciseID); if (!ex) continue;
        const p = phaseOf(ex);
        const key = p <= 5 ? p : 'game';
        byPhase.set(key, (byPhase.get(key) || 0) + (ex.DurationMin || 0));
    }
    const segs = [...byPhase.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        .map(([k, m]) => `<span class="wup-seg" data-phase="${k}" style="width:${(m / scale) * 100}%" title="${k === 'game' ? 'Games' : escapeHtml(catOfPhase(k)?.Name || 'Phase ' + k)}: ${m} min"></span>`).join('');
    const over = total > plan.TargetMin;
    return `<div class="wup-time">
        <div class="wup-bar">${segs}<span class="wup-target" style="left:${(plan.TargetMin / scale) * 100}%"></span></div>
        <span class="wup-time-txt${over ? ' is-over' : ''}">${total} / ${plan.TargetMin} min</span>
    </div>`;
}

function renderEditor() {
    const plan = current();
    if (!plan) return '<div class="wu-empty">Create a plan on the left, or pick one.</div>';
    const svcOpts = ps.services.length
        ? `<option value="">— not linked —</option>` + ps.services.map(s =>
            `<option value="${s.id}"${s.id === plan.DienstID ? ' selected' : ''}>${escapeHtml(s.label)}</option>`).join('')
        : `<option value="">${plan.DienstID && plan.service ? escapeHtml(plan.service) : 'No services around this date'}</option>`;
    const items = plan.items.map((it, i) => renderItem(it, i)).join('')
        || '<li class="wup-items-empty">Add exercises from the library on the right, or use “Suggest”.</li>';
    return `<div class="wup-head toolbar-card">
            <label class="wup-f wup-f-title"><span>Title</span><input id="wupTitle" type="text" maxlength="255" value="${escapeHtml(plan.Title || '')}" placeholder="e.g. Thursday rehearsal"></label>
            <label class="wup-f"><span>Date</span><input id="wupDate" type="date" value="${escapeHtml(plan.PlanDate || '')}"></label>
            <label class="wup-f wup-f-num"><span>Target min</span><input id="wupTarget" type="number" min="1" max="120" value="${plan.TargetMin}"></label>
            <label class="wup-f wup-f-svc"><span>Service / rehearsal</span><select id="wupService"${ps.services.length ? '' : ' disabled'}>${svcOpts}</select></label>
        </div>
        <div class="wup-actions">
            <button type="button" class="wu-btn wu-btn-primary wup-suggest">✨ Suggest</button>
            <label class="wup-game"><input type="checkbox" id="wupWithGame"${ps.withGame ? ' checked' : ''}> include a game</label>
            <span class="wu-spacer"></span>
            <span id="wupStatus" class="wup-status"></span>
            <button type="button" class="wu-btn wup-print">🖨️ Print</button>
            <button type="button" class="wu-btn wup-copy">⧉ Duplicate</button>
            <button type="button" class="wu-btn wu-btn-danger wup-delete">Delete</button>
        </div>
        ${renderTimeBar(plan)}
        <ol class="wup-items">${items}</ol>`;
}

function renderItem(it, i) {
    const ex = exById(it.ExerciseID);
    if (!ex) return `<li class="wup-item wup-missing" data-idx="${i}">
        <span class="wup-title">Exercise #${it.ExerciseID} (deleted)</span>
        <button type="button" class="wu-icon-btn wup-remove" title="Remove">✕</button></li>`;
    const p = phaseOf(ex);
    const cat = p <= 10 ? catOfPhase(p) : null;
    const open = ps.open.has(i);
    const notation = open && ex.Notation ? renderNotationSVG(ex.Notation) : '';
    return `<li class="wup-item${open ? ' is-open' : ''}" data-idx="${i}" draggable="true">
        <div class="wup-row">
            <span class="wup-grip" title="Drag to reorder">⋮⋮</span>
            <span class="wup-phase" data-phase="${p <= 5 ? p : 'game'}" title="${escapeHtml(cat?.Name || '')}">${escapeHtml(cat?.Icon || '•')}</span>
            <button type="button" class="wup-title" title="Show details">${escapeHtml(ex.Title)}</button>
            <span class="wup-dur">${ex.DurationMin} min</span>
            <input class="wup-key" data-field="MusicKey" maxlength="32" value="${escapeHtml(it.MusicKey || '')}" placeholder="Key" title="Key / starting note">
            <input class="wup-note" data-field="Note" maxlength="255" value="${escapeHtml(it.Note || '')}" placeholder="Note">
            <button type="button" class="wu-icon-btn wup-remove" title="Remove">✕</button>
        </div>
        ${open ? `<div class="wup-detail">
            ${ex.Purpose ? `<div class="wup-purpose">${escapeHtml(ex.Purpose)}</div>` : ''}
            ${ex.Instructions ? `<div class="wup-instr">${escapeHtml(ex.Instructions)}</div>` : ''}
            ${notation ? `<div class="wup-item-notation">${notation}</div>` : ''}
            ${ex.AudioUrl ? `<a class="wup-video" href="${escapeHtml(ex.AudioUrl)}" target="_blank" rel="noopener">▶ Video / audio</a>` : ''}
        </div>` : ''}
    </li>`;
}

function libraryMatches(ex) {
    if (!ex.Active) return false;
    if (ps.phase && phaseOf(ex) !== ps.phase) return false;
    if (ps.q) {
        const hay = `${ex.Title} ${ex.Purpose || ''} ${ex.Tags || ''}`.toLowerCase();
        if (!hay.includes(ps.q)) return false;
    }
    return true;
}

function renderLibrary() {
    const plan = current();
    const inPlan = new Set((plan?.items || []).map(it => it.ExerciseID));
    const recent = recentIds(plan);
    const phases = [...new Set((ctx?.state.categories || []).map(c => c.Phase))].sort((a, b) => a - b);
    const pill = (p, label) => `<button type="button" class="wu-phase-pill wup-lib-pill${ps.phase === p ? ' is-active' : ''}" data-phase="${p}" title="${escapeHtml(label)}">${escapeHtml(p ? (catOfPhase(p)?.Icon || p) : 'All')}</button>`;
    const list = (ctx?.state.exercises || []).filter(libraryMatches)
        .sort((a, b) => phaseOf(a) - phaseOf(b) || a.Title.localeCompare(b.Title))
        .map(ex => `<div class="wup-lib-row${inPlan.has(ex.id) ? ' is-in' : ''}${ps.preview === ex.id ? ' is-preview' : ''}" data-ex="${ex.id}">
            <span class="wup-phase" data-phase="${phaseOf(ex) <= 5 ? phaseOf(ex) : 'game'}">${escapeHtml(catOfPhase(phaseOf(ex))?.Icon || '•')}</span>
            <span class="wup-lib-title" title="${escapeHtml(ex.Purpose || '')}">${escapeHtml(ex.Title)}</span>
            ${recent.has(ex.id) ? '<span class="wup-recent" title="Used in one of the last plans">recent</span>' : ''}
            ${ex.Reviewed ? '' : '<span class="wup-unchecked" title="Not reviewed yet">unchecked</span>'}
            <span class="wup-dur">${ex.DurationMin}′</span>
            <button type="button" class="wu-icon-btn wup-add" title="Add to plan"${plan ? '' : ' disabled'}>＋</button>
        </div>`).join('');
    return `<div class="wup-lib-hd">Library</div>
        <input type="search" class="wu-search wup-lib-search" placeholder="Search…" value="${escapeHtml(ps.q)}">
        <div class="wup-lib-pills">${pill(0, 'All')}${phases.map(p => pill(p, catOfPhase(p)?.Name || '')).join('')}</div>
        <div class="wup-lib-list" tabindex="0" title="Click an exercise to preview it; ↑/↓ to step through, Enter to add">${list || '<div class="wu-empty">No exercises.</div>'}</div>
        <div class="wup-lib-preview">${renderLibPreview()}</div>`;
}

/** Vorschau der gewählten Bibliotheks-Übung (Zweck, Anleitung, Noten, Video) */
function renderLibPreview() {
    const ex = ps.preview ? exById(ps.preview) : null;
    if (!ex) return '<div class="wup-prev-empty">Click an exercise to preview it — ↑/↓ to step through.</div>';
    const p = phaseOf(ex);
    const cat = catOfPhase(p);
    const inPlan = (current()?.items || []).some(it => it.ExerciseID === ex.id);
    const notation = ex.Notation ? renderNotationSVG(ex.Notation) : '';
    return `<div class="wup-prev-hd">
            <span class="wup-phase" data-phase="${p <= 5 ? p : 'game'}">${escapeHtml(cat?.Icon || '•')}</span>
            <span class="wup-prev-title">${escapeHtml(ex.Title)}</span>
            <span class="wup-dur">${ex.DurationMin} min</span>
        </div>
        ${cat?.Name ? `<div class="wup-prev-cat">${escapeHtml(cat.Name)}</div>` : ''}
        ${ex.Purpose ? `<div class="wup-purpose">${escapeHtml(ex.Purpose)}</div>` : ''}
        ${ex.Instructions ? `<div class="wup-instr">${escapeHtml(ex.Instructions)}</div>` : ''}
        ${notation ? `<div class="wup-item-notation">${notation}</div>` : ''}
        ${ex.AudioUrl ? `<a class="wup-video" href="${escapeHtml(ex.AudioUrl)}" target="_blank" rel="noopener">▶ Video / audio</a>` : ''}
        <button type="button" class="wu-btn wu-btn-primary wup-prev-add"${current() ? '' : ' disabled'}>${inPlan ? '＋ Add again' : '＋ Add to plan'}</button>`;
}

function showPreview(exId, scroll = false) {
    ps.preview = exId;
    if (!root) return;
    root.querySelectorAll('.wup-lib-row.is-preview').forEach(r => r.classList.remove('is-preview'));
    const row = root.querySelector(`.wup-lib-row[data-ex="${exId}"]`);
    row?.classList.add('is-preview');
    if (scroll) row?.scrollIntoView({ block: 'nearest' });
    const box = root.querySelector('.wup-lib-preview');
    if (box) { box.innerHTML = renderLibPreview(); box.scrollTop = 0; box.querySelectorAll('svg').forEach(recenterAccidentals); }
}

/** Teil-Render ohne Fokusverlust: Zeitleiste + Plan-Liste nach Eingaben. */
function refreshLight() {
    const plan = current();
    if (!plan || !root) return;
    const list = root.querySelector('.wup-plan-list');
    if (list) list.innerHTML = renderPlanList();
    const bar = root.querySelector('.wup-time');
    if (bar) bar.outerHTML = renderTimeBar(plan);
}

function renderEditorOnly() {
    const ed = root?.querySelector('.wup-editor');
    if (ed) ed.innerHTML = renderEditor();
    const lib = root?.querySelector('.wup-lib');
    if (lib) {
        const list = lib.querySelector('.wup-lib-list');
        const focused = document.activeElement === list, top = list?.scrollTop || 0;
        const q = ps.q; lib.innerHTML = renderLibrary(); ps.q = q;
        const nl = lib.querySelector('.wup-lib-list');
        if (nl) { nl.scrollTop = top; if (focused) nl.focus({ preventScroll: true }); }
    }
    refreshLight();
    root?.querySelectorAll('.wup-item-notation svg').forEach(recenterAccidentals);
}

// ── Aktionen ─────────────────────────────────────────────
async function selectPlan(id) {
    if (saveTimer) await saveNow();
    ps.selId = id; ps.open.clear();
    await loadServices(current()?.PlanDate || '');
    render();
}

async function newPlan() {
    if (saveTimer) await saveNow();
    const date = parishToday();
    try {
        const { id } = await api({ action: 'save_plan', fields: { Title: 'Warm-up', PlanDate: date, TargetMin: 15 }, items: [] });
        await loadPlans();
        await selectPlan(id);
        root.querySelector('#wupTitle')?.select();
    } catch (e) {
        logger.error('[WarmupsPlanner] new', e);
        notify.error(e.message === 'No permission' ? 'You are not allowed to edit warm-ups.' : 'Could not create a plan.');
    }
}

/** Reihenfolge im Ablauf: Phase 1, dann Spiele (nach dem Körper-Teil), dann Phasen 2–5. */
const flowKey = (ex) => { const p = phaseOf(ex); return p > 5 ? 1.5 : p; };

/** Übung an der passenden Stelle einfügen: hinter die letzte Übung mit gleichem oder früherem Platz im Ablauf. */
function addExercise(exId) {
    const plan = current(); const ex = exById(exId);
    if (!plan || !ex) return;
    const k = flowKey(ex);
    let at = 0;
    plan.items.forEach((it, i) => { const other = exById(it.ExerciseID); if (!other || flowKey(other) <= k) at = i + 1; });
    plan.items.splice(at, 0, { ExerciseID: exId, MusicKey: '', Note: '' });
    ps.open.clear();
    renderEditorOnly();
    scheduleSave();
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}

async function suggest() {
    const plan = current();
    if (!plan) return;
    if (plan.items.length && !await confirm({ title: 'Suggest a plan', message: 'Replace the exercises in this plan with a suggestion?', confirmText: 'Replace' })) return;
    const target = Math.max(3, plan.TargetMin || 15);
    const recent = recentIds(plan);
    // Nur geprüfte Übungen (Review-Deck) — ungeprüfte kann man weiterhin von Hand hinzufügen
    const active = (ctx.state.exercises || []).filter(e => e.Active && e.Reviewed && e.DurationMin > 0);
    if (!active.length) { notify.warning('No reviewed exercises yet — check them in “Review” first.'); return; }
    // Kandidaten je Phase: nicht kürzlich benutzte zuerst, sonst zufällig
    const pick = (list) => [...shuffle(list.filter(e => !recent.has(e.id))), ...shuffle(list.filter(e => recent.has(e.id)))];
    const out = [];
    let game = null;
    let budgetTotal = target;
    if (ps.withGame) {
        game = pick(active.filter(e => phaseOf(e) > 5 && e.DurationMin <= Math.max(4, Math.round(target * 0.35))))[0] || null;
        if (game) budgetTotal -= game.DurationMin;
    }
    let used = 0;
    for (const p of VOCAL_PHASES) {
        const cands = pick(active.filter(e => phaseOf(e) === p));
        let budget = Math.round(budgetTotal * PHASE_SHARE[p]);
        let n = 0;
        for (const ex of cands) {
            const left = budgetTotal - used;
            if (left <= 0) break;
            // je Phase mindestens eine Übung (Phase 5 nur, wenn Zeit bleibt), dann bis zum Phasen-Budget
            const need = n === 0 && (p <= 4 || left >= ex.DurationMin);
            if (!need && (ex.DurationMin > budget || ex.DurationMin > left)) continue;
            out.push(ex); used += ex.DurationMin; budget -= ex.DurationMin; n++;
            if (budget <= 0) break;
        }
        if (p === 1 && game) out.push(game);   // Spiel nach dem Körper-Teil (Energie + Fokus)
    }
    plan.items = out.map(ex => ({ ExerciseID: ex.id, MusicKey: '', Note: '' }));
    ps.open.clear();
    renderEditorOnly();
    scheduleSave();
}

async function copyPlan() {
    const plan = current();
    if (!plan) return;
    if (saveTimer) await saveNow();
    // Kopie eine Woche nach dem Original (typisch: wöchentliche Probe), sonst ab heute
    let date = parishToday();
    if (plan.PlanDate) {
        const next = parseDay(String(plan.PlanDate).slice(0, 10)) ? addDays(String(plan.PlanDate).slice(0, 10), 7) : '';
        if (next > date) date = next;
    }
    try {
        const { id } = await api({ action: 'copy_plan', id: plan.id, date });
        await loadPlans();
        await selectPlan(id);
        notify.success('Plan duplicated.');
    } catch (e) {
        logger.error('[WarmupsPlanner] copy', e);
        notify.error('Could not duplicate the plan.');
    }
}

async function deletePlan() {
    const plan = current();
    if (!plan) return;
    if (!await confirm({ title: 'Delete plan', message: `Delete “${plan.Title || 'Warm-up'}” (${fmtDate(plan.PlanDate)})?`, confirmText: 'Delete', danger: true })) return;
    clearTimeout(saveTimer); saveTimer = null;
    try {
        await api({ action: 'delete_plan', id: plan.id });
        await loadPlans();
        ps.selId = ps.plans[0]?.id || 0;
        await loadServices(current()?.PlanDate || '');
        render();
    } catch (e) {
        logger.error('[WarmupsPlanner] delete', e);
        notify.error('Could not delete the plan.');
    }
}

/** Spickzettel: eigene Seite mit Noten und Anleitung, direkt zum Drucken/als PDF speichern. */
function printPlan() {
    const plan = current();
    if (!plan) return;
    const rows = plan.items.map((it, i) => {
        const ex = exById(it.ExerciseID); if (!ex) return '';
        const cat = catOfPhase(phaseOf(ex));
        const notation = ex.Notation ? renderNotationSVG(ex.Notation) : '';
        return `<section class="ex">
            <h2><span class="n">${i + 1}</span> ${escapeHtml(ex.Title)} <small>${ex.DurationMin} min${cat ? ' · ' + escapeHtml(cat.Icon + ' ' + cat.Name) : ''}${it.MusicKey ? ' · Key: ' + escapeHtml(it.MusicKey) : ''}</small></h2>
            ${it.Note ? `<p class="note">📝 ${escapeHtml(it.Note)}</p>` : ''}
            ${ex.Purpose ? `<p class="purpose">${escapeHtml(ex.Purpose)}</p>` : ''}
            ${ex.Instructions ? `<p class="instr">${escapeHtml(ex.Instructions)}</p>` : ''}
            ${notation ? `<div class="notation">${notation}</div>` : ''}
        </section>`;
    }).join('');
    const w = window.open('', '_blank');
    if (!w) { notify.warning('Please allow pop-ups to print.'); return; }
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8">
        <title>${escapeHtml(plan.Title || 'Warm-up')} — ${escapeHtml(fmtDate(plan.PlanDate))}</title>
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Music&display=swap">
        <style>
            body { font-family: -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #111; margin: 24px; }
            header { border-bottom: 2px solid #111; margin-bottom: 14px; padding-bottom: 6px; }
            header h1 { margin: 0; font-size: 20px; } header div { color: #555; font-size: 13px; margin-top: 2px; }
            .ex { break-inside: avoid; margin: 0 0 14px; padding-bottom: 10px; border-bottom: 1px solid #ddd; }
            .ex h2 { font-size: 15px; margin: 0 0 4px; } .ex h2 small { font-weight: normal; color: #555; font-size: 12px; }
            .n { display: inline-block; min-width: 20px; }
            .purpose { margin: 2px 0; font-style: italic; color: #333; font-size: 13px; }
            .instr { margin: 4px 0; white-space: pre-wrap; font-size: 13px; line-height: 1.4; }
            .note { margin: 2px 0; font-size: 13px; }
            .notation svg { max-width: 100%; height: auto; }
            @media print { body { margin: 10mm; } }
        </style></head><body>
        <header><h1>${escapeHtml(plan.Title || 'Warm-up')}</h1>
        <div>${escapeHtml(fmtDate(plan.PlanDate))}${plan.service ? ' · ' + escapeHtml(plan.service) : ''} · ${minutes(plan)} of ${plan.TargetMin} min · ${plan.items.length} exercises</div></header>
        ${rows || '<p>No exercises in this plan.</p>'}
        <script>document.fonts.ready.then(() => setTimeout(() => window.print(), 150));<\/script>
        </body></html>`);
    w.document.close();
}

// ── Events ───────────────────────────────────────────────
function wire() {
    if (!root || root._wupWired) return;
    root._wupWired = true;

    root.addEventListener('click', async (e) => {
        const t = e.target;
        if (t.closest('.wup-new')) return newPlan();
        const planBtn = t.closest('.wup-plan');
        if (planBtn) return selectPlan(parseInt(planBtn.dataset.plan, 10));
        if (t.closest('.wup-suggest')) return suggest();
        if (t.closest('.wup-copy')) return copyPlan();
        if (t.closest('.wup-delete')) return deletePlan();
        if (t.closest('.wup-print')) { if (saveTimer) await saveNow(); return printPlan(); }
        const pill = t.closest('.wup-lib-pill');
        if (pill) { ps.phase = parseInt(pill.dataset.phase, 10) || 0; const lib = root.querySelector('.wup-lib'); lib.innerHTML = renderLibrary(); lib.querySelectorAll('.wup-item-notation svg').forEach(recenterAccidentals); return; }
        const add = t.closest('.wup-add');
        if (add) return addExercise(parseInt(add.closest('.wup-lib-row').dataset.ex, 10));
        if (t.closest('.wup-prev-add') && ps.preview) return addExercise(ps.preview);
        const libRow = t.closest('.wup-lib-row');
        if (libRow) { showPreview(parseInt(libRow.dataset.ex, 10)); root.querySelector('.wup-lib-list')?.focus({ preventScroll: true }); return; }
        const item = t.closest('.wup-item');
        if (item && t.closest('.wup-remove')) {
            const plan = current(); plan.items.splice(parseInt(item.dataset.idx, 10), 1);
            ps.open.clear(); renderEditorOnly(); scheduleSave(); return;
        }
        if (item && t.closest('.wup-title')) {
            const i = parseInt(item.dataset.idx, 10);
            ps.open.has(i) ? ps.open.delete(i) : ps.open.add(i);
            renderEditorOnly();
        }
    });

    // Bibliothek mit ↑/↓ durchblättern, Enter fügt die Übung in der Vorschau hinzu
    root.addEventListener('keydown', (e) => {
        if (!e.target.classList?.contains('wup-lib-list')) return;
        const rows = [...root.querySelectorAll('.wup-lib-row')];
        if (!rows.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const i = rows.findIndex(r => parseInt(r.dataset.ex, 10) === ps.preview);
            const n = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
            showPreview(parseInt(rows[n].dataset.ex, 10), true);
        } else if (e.key === 'Enter' && ps.preview && current()) {
            e.preventDefault(); addExercise(ps.preview);
        }
    });

    root.addEventListener('input', (e) => {
        const t = e.target;
        const plan = current();
        if (t.classList.contains('wup-lib-search')) {
            ps.q = t.value.trim().toLowerCase();
            const list = root.querySelector('.wup-lib-list');
            const tmp = document.createElement('div'); tmp.innerHTML = renderLibrary();
            list.replaceWith(tmp.querySelector('.wup-lib-list'));
            return;
        }
        if (!plan) return;
        if (t.id === 'wupTitle') { plan.Title = t.value; refreshLight(); scheduleSave(); }
        else if (t.id === 'wupTarget') { plan.TargetMin = Math.max(1, Math.min(120, parseInt(t.value, 10) || 1)); refreshLight(); scheduleSave(); }
        else if (t.dataset.field) {
            const i = parseInt(t.closest('.wup-item').dataset.idx, 10);
            if (plan.items[i]) { plan.items[i][t.dataset.field] = t.value; scheduleSave(); }
        }
    });

    root.addEventListener('change', async (e) => {
        const t = e.target; const plan = current();
        if (t.id === 'wupWithGame') { ps.withGame = t.checked; return; }
        if (!plan) return;
        if (t.id === 'wupDate') {
            plan.PlanDate = t.value || null;
            await loadServices(plan.PlanDate || '');
            if (plan.DienstID && !ps.services.some(s => s.id === plan.DienstID)) { plan.DienstID = null; plan.service = null; }
            ps.plans.sort((a, b) => String(b.PlanDate || '').localeCompare(String(a.PlanDate || '')));
            renderEditorOnly(); scheduleSave();
        } else if (t.id === 'wupService') {
            const id = parseInt(t.value, 10) || null;
            plan.DienstID = id;
            plan.service = ps.services.find(s => s.id === id)?.label || null;
            refreshLight(); scheduleSave();
        }
    });

    // Reihenfolge per Ziehen
    root.addEventListener('dragstart', (e) => {
        const item = e.target.closest?.('.wup-item');
        if (!item) return;
        ps.dragIdx = parseInt(item.dataset.idx, 10);
        item.classList.add('is-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(ps.dragIdx));
    });
    root.addEventListener('dragover', (e) => {
        const item = e.target.closest?.('.wup-item');
        if (!item || ps.dragIdx < 0) return;
        e.preventDefault();
        root.querySelectorAll('.wup-item.drop-before, .wup-item.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
        const r = item.getBoundingClientRect();
        item.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    root.addEventListener('drop', (e) => {
        const item = e.target.closest?.('.wup-item');
        const plan = current();
        if (!item || !plan || ps.dragIdx < 0) return;
        e.preventDefault();
        let to = parseInt(item.dataset.idx, 10) + (item.classList.contains('drop-after') ? 1 : 0);
        const [moved] = plan.items.splice(ps.dragIdx, 1);
        if (ps.dragIdx < to) to--;
        plan.items.splice(to, 0, moved);
        ps.dragIdx = -1; ps.open.clear();
        renderEditorOnly(); scheduleSave();
    });
    root.addEventListener('dragend', () => {
        ps.dragIdx = -1;
        root.querySelectorAll('.is-dragging, .drop-before, .drop-after').forEach(x => x.classList.remove('is-dragging', 'drop-before', 'drop-after'));
    });
}

// ── Lebenszyklus ─────────────────────────────────────────
export async function initPlanner(container, context) {
    root = container; ctx = context;
    root.classList.add('wup-root');
    wire();
    try {
        await loadPlans();
        if (!ps.plans.some(p => p.id === ps.selId)) ps.selId = ps.plans[0]?.id || 0;
        await loadServices(current()?.PlanDate || '');
        render();
    } catch (e) {
        logger.error('[WarmupsPlanner] init', e);
        root.innerHTML = `<div class="wu-empty">Could not load plans: ${escapeHtml(e.message || '')}</div>`;
    }
}

/** Bibliothek hat sich geändert (Übung gespeichert/gelöscht) → Planer neu zeichnen. */
export function refreshPlanner() {
    if (root?.isConnected) render();
}

export function cleanupPlanner() {
    if (saveTimer) saveNow();
    root = null; ctx = null;
}
