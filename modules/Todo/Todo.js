/**
 * /modules/Todo/Todo.js
 * To-Do (neu 29.09.2026) — Karten statt Kacheln, nach dem „Music Office To-Do"-Entwurf:
 *  - links Meeting-Agenden (TodoLists.Kind = meeting): Themenblöcke (Sections), „Meeting held",
 *    eigenes PDF mit Notizlinien
 *  - rechts Aufgaben-Bereiche (Kind = area) und „General" (Aufgaben ohne Liste, z. B. ältere)
 *  - Zähler offener Aufgaben, Erledigtes wird gelöscht, „Sticky view" (kompakt für ein kleines Fenster), PDF der ganzen Liste
 *  - Klick auf den Text = direkt bearbeiten; ✎ = Notiz, Fälligkeit, Liste/Block, Zuweisung, Anhänge
 *  - Zuweisen (04.10.2026): Jede/r sieht nur eigene Listen/Aufgaben + „Assigned to me“. Erledigt die
 *    zugewiesene Person eine Aufgabe, bleibt sie beim Ersteller als „Done by …“ stehen (nach 7 Tagen weg).
 *    Listen können neue Aufgaben automatisch zuweisen (TodoLists.AssignTo). „🖨 Print job“ = Aufgabe +
 *    Anhang (Mappe/Datei/Archiv) mit Druckangaben (TodoAttachments.js, api/todo-attachments.php).
 *
 * Daten: ToDo (What, Note, Until, Status, Owner, AssignedTo, ListID, Section, SortOrder) und
 * TodoLists — beide über den db-proxy; Rechte serverseitig (api/table-acl.php: Besitzer oder Admin).
 * Lebenszyklus: init() rendert jedes Mal aus `state` neu (frisches Markup von app.js).
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml as esc } from '/src/core/utils.js';
import { parishToday, formatDay, addDays, parseInstant } from '/src/core/parish-time.js';
import { confirm } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';
import { attachUsDateInput } from '/src/core/us-datetime.js';
import { modalManager } from '/src/components/modal-manager.js';
import { loadAttachments, attachmentsHtml, attachmentRowsHtml, saveAttachmentRows, attachFormHtml, bindAttachForm, deleteAttachment } from '/modules/Todo/TodoAttachments.js';

const LS_STICKY = 'todo_sticky';
const ACCENTS = { gold: 'Gold', blue: 'Blue', green: 'Green', purple: 'Purple' };
const GENERAL = 'general';   // Pseudo-Liste für Aufgaben ohne ListID

const state = { lists: [], todos: [], users: [], att: {}, loaded: false, hideDone: true, sticky: false, justDone: new Set() };
const DONE_BY_OTHER_DAYS = 7;   // von der zugewiesenen Person erledigt: so lange beim Ersteller sichtbar
/**
 * Erledigt = weg (Nutzerwunsch 04.10.2026, sonst wächst die Liste endlos): Eine abgehakte Aufgabe bleibt so lange
 * durchgestrichen stehen (zum Rückgängigmachen) und wird dann gelöscht. Liegengebliebene „done“-Einträge
 * (Seite vorher verlassen) löscht load().
 */
const JUST_DONE_MS = 4000;
const doneTimers = new Map();

const $ = (s) => document.querySelector(s);
const me = () => Number(authService.getUser()?.id || 0);
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privat */ } };
const isDone = (t) => String(t.status).toLowerCase() === 'done';
const uidStr = () => String(me());
const isMine = (owner) => !owner || owner === uidStr();
/** Von jemand anderem angelegt und mir zugewiesen → Block „Assigned to me“ */
const isAssignedToMe = (t) => t.assignedTo === uidStr() && !isMine(t.owner);
/** Von mir angelegt und an jemand anderen vergeben */
const isDelegated = (t) => isMine(t.owner) && t.assignedTo && t.assignedTo !== uidStr();
/** Mitlesen (Benutzer.TodoWatch): Aufgaben anderer an diese Personen, z. B. die Leitung sieht alles für die Assistenz */
const watchIds = () => new Set((authService.getUser()?.todoWatch || []).map(String));
const isWatched = (t) => !isMine(t.owner) && !!t.assignedTo && t.assignedTo !== uidStr() && watchIds().has(t.assignedTo);
const userName = (id) => state.users.find(u => u.id === String(id))?.name || 'someone';

// ── Daten ────────────────────────────────────────────────
async function table(name) {
    const res = await fetch(`/api/db-proxy.php?table=${name}`, { credentials: 'same-origin' });
    const d = await res.json().catch(() => []);
    if (!res.ok) throw new Error(d?.error || `HTTP ${res.status}`);
    return (Array.isArray(d) ? d : (d.data || [])).map(r => ({ id: String(r.id ?? r.fields?.id), ...(r.fields || r) }));
}
async function write(tableName, id, method, fields) {
    const res = await fetch(`/api/db-proxy.php?table=${tableName}${id ? `&id=${id}` : ''}`, {
        method, credentials: 'same-origin',
        ...(fields ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) } : {}),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d?.error || `HTTP ${res.status}`);
    return d;
}

async function load() {
    const [lists, todos] = await Promise.all([table('TodoLists'), table('ToDo')]);
    state.lists = lists.map(l => ({
        id: l.id, title: l.Title || '', kind: l.Kind === 'meeting' ? 'meeting' : 'area', hint: l.Hint || '',
        accent: l.Accent || (l.Kind === 'meeting' ? 'gold' : ''), held: Number(l.Held) === 1,
        sections: (() => { try { return JSON.parse(l.Sections || '[]') || []; } catch { return []; } })(),
        sort: Number(l.SortOrder) || 0, owner: String(l.Owner ?? ''), assignTo: l.AssignTo ? String(l.AssignTo) : '',
    })).sort((a, b) => a.sort - b.sort || Number(a.id) - Number(b.id))
        .filter(l => isMine(l.owner));   // Admins sehen per ACL alles — fremde Listen gehören nicht in die eigene Ansicht
    state.todos = todos.map(t => ({
        id: t.id, text: t.What || '', note: t.Note || '', until: String(t.Until || '').slice(0, 10), status: t.Status || 'open',
        listId: t.ListID ? String(t.ListID) : GENERAL, section: t.Section || '', sort: Number(t.SortOrder) || 0,
        owner: String(t.Owner ?? ''), assignedTo: t.AssignedTo ? String(t.AssignedTo) : '',
        modifiedAt: String(t.modified_at || t.created_at || ''),
    })).filter(t => isMine(t.owner) || t.assignedTo === uidStr() || isWatched(t));
    state.loaded = true;
    // Erledigtes: eigene Aufgaben löschen; an andere vergebene stehen lassen („Done by …“, nach 7 Tagen weg);
    // mir zugewiesene nur ausblenden (löschen darf nur der Ersteller)
    const keep = [];
    for (const t of state.todos) {
        if (!isDone(t) || state.justDone.has(t.id)) { keep.push(t); continue; }
        if (isDelegated(t)) {
            const age = t.modifiedAt ? Date.now() - (parseInstant(t.modifiedAt, 'UTC')?.getTime() ?? Date.now()) : 0;   // sql-client: UTC
            if (age > DONE_BY_OTHER_DAYS * 864e5) write('ToDo', t.id, 'DELETE').catch(err => logger.warn('[Todo] cleanup done', err));
            else keep.push(t);
        } else if (isMine(t.owner)) {
            write('ToDo', t.id, 'DELETE').catch(err => logger.warn('[Todo] cleanup done', err));
        } else if (isWatched(t)) {
            keep.push(t);   // mitgelesen: „✓ Done“ zeigen — löschen ist Sache des Erstellers
        }
    }
    state.todos = keep;
    state.att = await loadAttachments(state.todos.map(t => t.id));
}
async function loadUsers() {
    if (state.users.length) return;
    try {
        state.users = (await table('Benutzer')).filter(u => Number(u.Aktiv ?? 1) === 1)
            .map(u => ({ id: String(u.id), name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() }))
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) { logger.warn('[Todo] users', e); }
}

const itemsOf = (listId, section = null) => state.todos
    .filter(t => !isAssignedToMe(t) && !isWatched(t) && t.listId === listId && (section === null || (t.section || '') === section))
    .sort((a, b) => a.sort - b.sort || Number(a.id) - Number(b.id));

// ── Render ───────────────────────────────────────────────
function render() {
    const colM = $('#tdColMeetings'), colA = $('#tdColAreas');
    if (!colM || !colA) return;
    $('#todo-module')?.classList.toggle('hide-done', state.hideDone);
    $('#todo-module')?.classList.toggle('sticky', state.sticky);
    const sb = $('#tdSticky'); if (sb) { sb.textContent = state.sticky ? 'Full view' : 'Sticky view'; sb.setAttribute('aria-pressed', String(state.sticky)); }

    const open = state.todos.filter(t => !isDone(t)).length;
    $('#tdProgressLabel').textContent = state.loaded ? `${open} open` : 'Loading…';

    const meetings = state.lists.filter(l => l.kind === 'meeting');
    const areas = state.lists.filter(l => l.kind === 'area');
    colM.innerHTML = meetings.map(meetingHtml).join('') || '<div class="td-empty">No meeting agendas yet — “+ Meeting agenda”.</div>';
    const general = itemsOf(GENERAL);
    const assigned = state.todos.filter(isAssignedToMe).sort((a, b) => (a.until || '9') .localeCompare(b.until || '9') || Number(a.id) - Number(b.id));
    // Mitlesen: je beobachteter Person ein Block „Tasks for …“ (Aufgaben anderer an sie)
    const byDue = (a, b) => (a.until || '9').localeCompare(b.until || '9') || Number(a.id) - Number(b.id);
    const watchedHtml = [...watchIds()].map(pid => {
        const items = state.todos.filter(t => isWatched(t) && t.assignedTo === pid).sort(byDue);
        return items.length ? `<section class="td-panel td-accent-green td-watched">
            <h3>Tasks for ${esc(userName(pid))} <span class="td-count">${countLabel(items)}</span></h3>
            <div class="td-section"><ul>${items.map(itemHtml).join('')}</ul></div></section>` : '';
    }).join('');
    colA.innerHTML = (assigned.length ? `<section class="td-panel td-accent-blue td-assigned">
            <h3>Assigned to me <span class="td-count">${countLabel(assigned)}</span></h3>
            <div class="td-section"><ul>${assigned.map(itemHtml).join('')}</ul></div></section>` : '')
        + watchedHtml
        + areas.map(areaHtml).join('')
        + (general.length ? areaHtml({ id: GENERAL, title: 'General', kind: 'area', accent: '' }) : '');
}

function countLabel(list) {
    if (!list.length) return '';
    const open = list.filter(t => !isDone(t)).length;
    return `${open} open`;
}

function meetingHtml(l) {
    const tag = (l.title.replace(/^meeting with\s+/i, '').replace(/^fr\.?\s+/i, '').trim()[0] || 'M').toUpperCase();
    const sections = l.sections.length ? l.sections : [''];
    // Aufgaben mit einem Block, den es nicht (mehr) gibt, landen unter „Other"
    const known = new Set(sections);
    const orphans = itemsOf(l.id).filter(t => !known.has(t.section || ''));
    return `<section class="td-meeting td-accent-${esc(l.accent || 'gold')}" data-list="${l.id}">
        <div class="td-meeting-head">
            <div>
                <h2><span class="td-tag">${esc(tag)}</span>${esc(l.title)}</h2>
                ${l.hint ? `<div class="td-hint">${esc(l.hint)}</div>` : ''}
            </div>
            <div class="td-meeting-tools">
                <label class="td-held"><input type="checkbox" data-held="${l.id}" ${l.held ? 'checked' : ''}> Meeting held</label>
                <button type="button" class="td-icon" data-pdf="${l.id}" title="PDF agenda">PDF</button>
                <button type="button" class="td-icon" data-edit-list="${l.id}" title="Edit agenda">✎</button>
            </div>
        </div>
        ${sections.map(sec => sectionHtml(l.id, sec, itemsOf(l.id, sec))).join('')}
        ${orphans.length ? sectionHtml(l.id, '__other', orphans, 'Other') : ''}
    </section>`;
}

function sectionHtml(listId, section, items, label = null) {
    const title = label ?? section;
    const hideEmptyOther = /^other$/i.test(title) && !items.length;
    return `<div class="td-section${hideEmptyOther ? ' td-section-empty' : ''}" data-list="${listId}" data-section="${esc(section === '__other' ? '' : section)}">
        ${title ? `<h3>${esc(title)} <span class="td-count">${countLabel(items)}</span></h3>` : ''}
        <ul>${items.map(itemHtml).join('')}</ul>
        ${addFormHtml(listId, section === '__other' ? '' : section, title)}
    </div>`;
}

function areaHtml(l) {
    const items = itemsOf(l.id);
    return `<section class="td-panel${l.accent ? ` td-accent-${esc(l.accent)}` : ''}" data-list="${l.id}">
        <h3>${esc(l.title)} <span class="td-count">${countLabel(items)}</span>
            ${l.id !== GENERAL ? `<button type="button" class="td-icon" data-edit-list="${l.id}" title="Edit list">✎</button>` : ''}</h3>
        <div class="td-section" data-list="${l.id}" data-section="">
            <ul>${items.map(itemHtml).join('')}</ul>
            ${addFormHtml(l.id, '', '')}
        </div>
    </section>`;
}

function addFormHtml(listId, section, title) {
    const ph = title && !/questions/i.test(title) ? `Add a ${title.toLowerCase().replace(/ &.*$/, '')} topic…` : /questions/i.test(title) ? 'Add a question…' : 'Add a task…';
    return `<form class="td-add" data-list="${listId}" data-section="${esc(section)}">
        <input type="text" aria-label="New item" placeholder="${esc(ph)}" maxlength="255"><button type="submit">Add</button>
    </form>`;
}

// Wöchentliches Lizenz-To-do (api/license-todo.php, src/core/license-ready.js): Kennung im Note-Feld
const LICENSE_MARK = /\s*\[license:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}\]/;
const isLicenseTodo = (t) => LICENSE_MARK.test(t.note || '');

/** Lizenz-To-do abgleichen (nur für die eingestellte Person und Admins) — true, wenn sich etwas geändert hat. */
async function syncLicenseTodo() {
    try {
        const res = await fetch('/api/license-todo.php', { credentials: 'same-origin' });
        const cfg = await res.json().catch(() => ({}));
        if (!cfg.userId || !(String(cfg.userId) === uidStr() || authService.isAdmin())) return false;
        const { syncLicenseTodo: sync } = await import('/src/core/license-ready.js');
        return (await sync()).changed;
    } catch (e) {
        logger.warn('[Todo] license to-do', e);
        return false;
    }
}

// Wöchentliche Sitzplan-Todos (api/seating-todo.php): Kennung [seating:<Chor>:<DienstID>] bzw. [seating-cards:…] im
// Note-Feld; ein Klick öffnet den Sitzplan dieses Termins (modules/Choir/SeatingChart.js legt ihn bei Bedarf an).
const SEATING_MARK = /\s*\[seating(?:-cards)?:(\d+):(\d+)\]/;
const seatingOf = (t) => (t.note || '').match(SEATING_MARK);
// Konzert-To-dos (api/concerts-lib.php conTodoSave, 06.11.2026): Kennung [concert:<id>]; Klick öffnet das Konzert
const CONCERT_MARK = /\s*\[concert:(\d+)\]/;
const concertOf = (t) => (t.note || '').match(CONCERT_MARK)?.[1] || '';
const cleanNote = (t) => (t.note || '').replace(LICENSE_MARK, '').replace(SEATING_MARK, '').replace(CONCERT_MARK, '');

/** Sitzplan-Todos der Woche abgleichen (nur Admins) — true, wenn sich etwas geändert hat. */
async function syncSeatingTodo() {
    if (!authService.isAdmin()) return false;
    try {
        const res = await fetch('/api/seating-todo.php', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },   // CSRF-Token setzt der globale Fetch-Interceptor
            body: JSON.stringify({ action: 'sync' })
        });
        const d = await res.json().catch(() => ({}));
        return !!d.changed;
    } catch (e) {
        logger.warn('[Todo] seating to-do', e);
        return false;
    }
}

// Name cards: haengt die Plan-PDF schon am Todo (api/seating-todo.php cards_pdf), oeffnet der Klick sie direkt
const cardsPdfOf = (t) => /\[seating-cards:/.test(t.note || '') ? (state.att[t.id] || []).find(a => a.kind === 'upload' && a.ready) : null;

function openSeatingTodo(key, pdfId) {
    if (pdfId) { window.open(`/api/todo-attachments.php?open=${encodeURIComponent(pdfId)}`, '_blank', 'noopener'); return; }
    const [choir, dienst] = String(key).split(':');
    location.hash = `#/Choir/${choir}?seating=${dienst}`;
}

async function openLicenseTodo(id) {
    const t = state.todos.find(x => String(x.id) === String(id));
    const { openMissingList } = await import('/src/core/license-ready.js');
    await openMissingList(t?.note || '');
    await refresh();
}

function itemHtml(t) {
    const due = t.until ? `<span class="td-due${!isDone(t) && t.until < parishToday() ? ' is-late' : ''}">📅 ${esc(formatDay(t.until, { month: 'short', day: 'numeric' }))}</span>` : '';
    const fromOther = isAssignedToMe(t);
    const watched = isWatched(t);
    // Mitgelesene Aufgaben: nicht abhaken (das macht die zugewiesene Person); bearbeiten/löschen nur als Admin
    const canEdit = !fromOther && (!watched || authService.isAdmin());
    const who = fromOther || watched ? '' : (t.assignedTo && t.assignedTo !== uidStr() ? userName(t.assignedTo) : '');
    const doneBy = isDone(t) && (isDelegated(t) || watched) && !state.justDone.has(t.id);
    return `<li class="td-item${isDone(t) ? ' done' : ''}${state.justDone.has(t.id) ? ' just-done' : ''}${doneBy ? ' done-by-other' : ''}" data-id="${t.id}">
        <input type="checkbox" data-toggle="${t.id}" ${isDone(t) ? 'checked' : ''}${watched ? ' disabled title="Ticked off by the assignee"' : ''} aria-label="${esc(t.text)}">
        <div class="td-body">
            ${isLicenseTodo(t)
                ? `<span class="td-text td-license" tabindex="0" role="button" data-license="${t.id}" style="cursor:pointer;text-decoration:underline dotted">📋 ${esc(t.text)}</span>`
                : seatingOf(t)
                ? `<span class="td-text td-license" tabindex="0" role="button" data-seating="${seatingOf(t)[1]}:${seatingOf(t)[2]}"${cardsPdfOf(t) ? ` data-seating-pdf="${cardsPdfOf(t).id}"` : ''} style="cursor:pointer;text-decoration:underline dotted" title="${cardsPdfOf(t) ? 'Download the seating plan (PDF)' : 'Open the seating plan'}">🪑 ${esc(t.text)}</span>`
                : `<span class="td-text"${canEdit ? ` tabindex="0" data-inline="${t.id}"` : ''}>${esc(t.text)}</span>`}
            ${doneBy ? `<span class="td-doneby">✓ Done${watched ? '' : ` by ${esc(userName(t.assignedTo))}`}</span>` : ''}
            ${due}${concertOf(t) ? `<span class="td-who" role="button" tabindex="0" data-concert="${concertOf(t)}" style="cursor:pointer;text-decoration:underline dotted" title="Open the concert">🎼 Concert</span>` : ''}${who ? `<span class="td-who">👤 ${esc(who)}</span>` : ''}${fromOther || watched ? `<span class="td-who">from ${esc(userName(t.owner))}</span>` : ''}
            ${cleanNote(t) ? `<span class="td-note">${esc(cleanNote(t))}</span>` : ''}
            ${attachmentsHtml(state.att[t.id], { editable: canEdit })}
        </div>
        ${!canEdit ? '' : `<div class="td-item-tools">
            <button type="button" class="td-icon" data-edit="${t.id}" title="Note, due date, assignment, attachments">✎</button>
            <button type="button" class="td-del" data-del="${t.id}" aria-label="Delete">×</button>
        </div>`}
    </li>`;
}

// ── Aktionen: Aufgaben ───────────────────────────────────
async function addItem(listId, section, text) {
    const siblings = itemsOf(listId, listId === GENERAL ? null : section);
    const fields = { What: text, Status: 'open', Owner: me(), SortOrder: Math.max(0, ...siblings.map(t => t.sort)) + 1 };
    if (listId !== GENERAL) { fields.ListID = Number(listId); fields.Section = section || null; }
    const list = state.lists.find(l => l.id === listId);
    if (list?.assignTo) fields.AssignedTo = Number(list.assignTo);   // Liste weist automatisch zu (z. B. die Assistenz)
    await write('ToDo', null, 'POST', fields);
    await refresh();
}
async function updateItem(id, fields) {
    await write('ToDo', id, 'PUT', fields);
    await refresh();
}
async function refresh() {
    try { await load(); } catch (e) { logger.error('[Todo] reload', e); }
    render();
}

function startInlineEdit(id) {
    const t = state.todos.find(x => x.id === id);
    const span = document.querySelector(`[data-inline="${id}"]`);
    if (!t || !span) return;
    const inp = Object.assign(document.createElement('input'), { className: 'td-edit-input', value: t.text, maxLength: 255 });
    span.replaceWith(inp); inp.focus(); inp.select();
    let finished = false;
    const finish = (save) => {
        if (finished) return; finished = true;
        const v = inp.value.trim();
        if (save && v && v !== t.text) updateItem(id, { What: v }).catch(err => { notify.error('Could not save'); logger.error(err); render(); });
        else render();
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
}

const armed = new Map();
function armDelete(btn, id) {
    if (!armed.has(id)) {
        btn.textContent = 'Delete?'; btn.classList.add('armed');
        armed.set(id, setTimeout(() => { armed.delete(id); btn.textContent = '×'; btn.classList.remove('armed'); }, 2500));
        return;
    }
    clearTimeout(armed.get(id)); armed.delete(id);
    write('ToDo', id, 'DELETE').then(refresh).catch(err => { notify.error('Could not delete'); logger.error(err); });
}

// ── Dialoge ──────────────────────────────────────────────
function openShell(title, bodyHtml, { danger = '' } = {}) {
    const el = document.createElement('div');
    el.className = 'mm-modal td-modal';
    el.innerHTML = `<div class="td-modal-title">${esc(title)}</div><div class="td-modal-body">${bodyHtml}</div>
        <div class="td-modal-actions">${danger ? `<button type="button" class="btn btn-danger" data-act="danger">${esc(danger)}</button>` : '<span></span>'}
        <div><button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
        <button type="button" class="btn btn-primary" data-act="save">Save</button></div></div>`;
    document.body.appendChild(el);
    const close = () => { try { modalManager.close(el); } catch { /* zu */ } el.remove(); };
    modalManager.open(el, { closeOnEsc: true, closeOnBackdrop: false, onClose: () => el.remove() });
    el.querySelector('[data-act="cancel"]').onclick = close;
    return { el, close };
}

async function openItemDialog(id) {
    const t = state.todos.find(x => x.id === id);
    if (!t) return;
    await loadUsers();
    const listOpts = [`<option value="${GENERAL}|">General</option>`].concat(state.lists.flatMap(l => l.kind === 'meeting' && l.sections.length
        ? l.sections.map(s => `<option value="${l.id}|${esc(s)}" ${t.listId === l.id && t.section === s ? 'selected' : ''}>${esc(l.title)} → ${esc(s)}</option>`)
        : [`<option value="${l.id}|" ${t.listId === l.id ? 'selected' : ''}>${esc(l.title)}</option>`])).join('');
    const { el, close } = openShell('Edit item', `
        <label class="td-field"><span>Text</span><input type="text" id="tdiText" maxlength="255" value="${esc(t.text)}"></label>
        <label class="td-field"><span>Note</span><textarea id="tdiNote" rows="3">${esc(t.note)}</textarea></label>
        <div class="td-field-row">
            <label class="td-field"><span>Due date</span><input type="text" id="tdiDue"></label>
            <label class="td-field"><span>Assign to</span><select id="tdiWho"><option value="">– Nobody –</option>
                ${state.users.map(u => `<option value="${u.id}" ${u.id === t.assignedTo ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
        </div>
        <label class="td-field"><span>List</span><select id="tdiList">${listOpts}</select></label>
        <div class="td-field"><span>Attachments</span><div id="tdiAtts">${attachmentRowsHtml(state.att[id] || [])}</div></div>
        <details class="td-attach-more"><summary>+ Add attachment / print job</summary>${attachFormHtml()}</details>`, { danger: 'Delete' });
    if (t.listId === GENERAL) el.querySelector('#tdiList').value = `${GENERAL}|`;
    else if (!state.lists.some(l => l.id === t.listId)) {   // Liste eines anderen (mitgelesene Aufgabe) — beibehalten
        const sel = el.querySelector('#tdiList');
        sel.insertAdjacentHTML('afterbegin', `<option value="${esc(t.listId)}|${esc(t.section || '')}">${esc(userName(t.owner))}'s list (unchanged)</option>`);
        sel.selectedIndex = 0;
    }
    const dueCtrl = attachUsDateInput(el.querySelector('#tdiDue'), { initial: t.until || '' });
    const attForm = bindAttachForm(el.querySelector('.td-attform'));
    el.querySelector('#tdiAtts').addEventListener('click', async (e) => {
        const b = e.target.closest('[data-att-del]');
        if (!b) return;
        try { await deleteAttachment(b.dataset.attDel); b.closest('.td-att-row').remove(); await refresh(); } catch (err) { notify.error('Could not remove: ' + err.message); }
    });
    el.querySelector('[data-act="save"]').onclick = async () => {
        const text = el.querySelector('#tdiText').value.trim();
        if (!text) { notify.warning('Text required'); return; }
        const [lid, sec] = el.querySelector('#tdiList').value.split('|');
        try {
            await saveAttachmentRows(el.querySelector('#tdiAtts'), state.att[id] || []);
            await attForm.save(id);
            await updateItem(id, {
                What: text, Note: el.querySelector('#tdiNote').value.trim() || null, Until: dueCtrl.getValue() || null,
                AssignedTo: Number(el.querySelector('#tdiWho').value) || null,
                ListID: lid === GENERAL ? null : Number(lid), Section: lid === GENERAL ? null : (sec || null),
            });
            close();
        } catch (e) { notify.error('Could not save'); logger.error(e); }
    };
    el.querySelector('[data-act="danger"]').onclick = async () => {
        if (!await confirm({ message: 'Delete this item?', danger: true })) return;
        try { await write('ToDo', id, 'DELETE'); close(); await refresh(); } catch (e) { notify.error('Could not delete'); }
    };
}

async function openListDialog(listId = null, kind = 'area') {
    const l = listId ? state.lists.find(x => x.id === listId) : null;
    await loadUsers();
    const isMeeting = (l?.kind || kind) === 'meeting';
    const { el, close } = openShell(l ? `Edit ${isMeeting ? 'meeting agenda' : 'list'}` : (isMeeting ? 'New meeting agenda' : 'New list'), `
        <label class="td-field"><span>Title</span><input type="text" id="tdlTitle" maxlength="150" value="${esc(l?.title || (isMeeting ? 'Meeting with ' : ''))}"></label>
        ${isMeeting ? `<label class="td-field"><span>Subtitle</span><input type="text" id="tdlHint" maxlength="255" value="${esc(l?.hint || '')}" placeholder="e.g. Topics to raise, grouped by theme"></label>
        <label class="td-field"><span>Topic blocks (one per line)</span><textarea id="tdlSections" rows="4">${esc((l?.sections || ['Topics']).join('\n'))}</textarea></label>` : ''}
        <label class="td-field"><span>Color</span><select id="tdlAccent"><option value="">Default</option>
            ${Object.entries(ACCENTS).map(([k, v]) => `<option value="${k}" ${(l?.accent || (isMeeting ? 'gold' : '')) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="td-field"><span>Assign new items to</span><select id="tdlAssign"><option value="">– Nobody –</option>
            ${state.users.filter(u => u.id !== uidStr()).map(u => `<option value="${u.id}" ${u.id === l?.assignTo ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`,
        { danger: l ? 'Delete' : '' });
    el.querySelector('[data-act="save"]').onclick = async () => {
        const title = el.querySelector('#tdlTitle').value.trim();
        if (!title) { notify.warning('Title required'); return; }
        const fields = { Title: title, Accent: el.querySelector('#tdlAccent').value || null, AssignTo: Number(el.querySelector('#tdlAssign').value) || null };
        if (isMeeting) {
            fields.Hint = el.querySelector('#tdlHint').value.trim() || null;
            fields.Sections = JSON.stringify(el.querySelector('#tdlSections').value.split('\n').map(s => s.trim()).filter(Boolean));
        }
        try {
            if (l) await write('TodoLists', l.id, 'PUT', fields);
            else await write('TodoLists', null, 'POST', { ...fields, Kind: isMeeting ? 'meeting' : 'area', Owner: me(),
                SortOrder: Math.max(0, ...state.lists.map(x => x.sort)) + 1 });
            close(); await refresh();
        } catch (e) { notify.error('Could not save'); logger.error(e); }
    };
    el.querySelector('[data-act="danger"]')?.addEventListener('click', async () => {
        const n = itemsOf(l.id).length;
        if (!await confirm({ message: `Delete “${l.title}”?`, details: n ? `Its ${n} item${n > 1 ? 's are' : ' is'} deleted too.` : '', danger: true })) return;
        try {
            for (const t of itemsOf(l.id)) await write('ToDo', t.id, 'DELETE');
            await write('TodoLists', l.id, 'DELETE');
            close(); await refresh();
        } catch (e) { notify.error('Could not delete'); logger.error(e); }
    });
}

// ── Druckauftrag: Aufgabe + Anhang in einem Schritt ─────
const LS_PRINT_WHO = 'todo_print_who';
const dayBefore = (iso) => addDays(String(iso).slice(0, 10), -1);

async function openPrintJobDialog() {
    await loadUsers();
    const others = state.users.filter(u => u.id !== uidStr());
    const listOpts = [`<option value="${GENERAL}">General</option>`].concat(state.lists.filter(l => l.kind === 'area')
        .map(l => `<option value="${l.id}">${esc(l.title)}</option>`)).join('');
    const { el, close } = openShell('🖨 New print job', `
        <div class="td-field-row">
            <label class="td-field"><span>Assign to</span><select id="tdpWho"><option value="">– Nobody (my task) –</option>
                ${others.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>
            <label class="td-field"><span>List</span><select id="tdpList">${listOpts}</select></label>
        </div>
        ${attachFormHtml()}
        <div class="td-field-row">
            <label class="td-field" style="flex:2"><span>Task</span><input type="text" id="tdpText" maxlength="255" placeholder="Filled in automatically"></label>
            <label class="td-field"><span>Due date</span><input type="text" id="tdpDue"></label>
        </div>`);
    el.querySelector('[data-act="save"]').textContent = 'Create';
    const form = bindAttachForm(el.querySelector('.td-attform'));
    const dueCtrl = attachUsDateInput(el.querySelector('#tdpDue'), { initial: '' });
    const who = el.querySelector('#tdpWho'), listSel = el.querySelector('#tdpList'), textInp = el.querySelector('#tdpText');
    const pickList = () => { const l = state.lists.find(x => x.assignTo && x.assignTo === who.value); listSel.value = l ? l.id : GENERAL; };
    who.value = lsGet(LS_PRINT_WHO) || (state.lists.find(l => l.assignTo)?.assignTo || '');
    pickList();
    who.addEventListener('change', pickList);
    let textTouched = false, dueTouched = false;
    textInp.addEventListener('input', () => { textTouched = true; });
    el.querySelector('#tdpDue').addEventListener('change', () => { dueTouched = true; });
    const suggest = () => {
        const r = form.read();
        const copies = r.copies ? ` – ${r.copies}×` : '';
        if (!textTouched) {
            textInp.value = r.kind === 'package' && r.service ? `Print ${r.roleLabel} for ${r.service.label}${copies}`
                : r.kind === 'upload' && r.file ? `Print ${r.file.name}${copies}`
                : r.kind === 'work' && r.workTitle && r.workTitle !== '–' ? `Print ${r.workTitle.split(' — ')[0]}${copies}` : '';
        }
        if (!dueTouched && r.kind === 'package' && r.service) dueCtrl.setValue?.(dayBefore(r.service.date));
    };
    el.addEventListener('change', suggest);
    el.addEventListener('input', (e) => { if (e.target.matches('[data-a="copies"]')) suggest(); });
    el.querySelector('[data-act="save"]').onclick = async () => {
        if (!form.filled()) { notify.warning('Choose a service folder, a file or a score'); return; }
        suggest();
        const text = textInp.value.trim();
        if (!text) { notify.warning('Task text required'); return; }
        const fields = { What: text, Status: 'open', Owner: me(), Until: dueCtrl.getValue() || null,
            AssignedTo: Number(who.value) || null, SortOrder: 0 };
        if (listSel.value !== GENERAL) fields.ListID = Number(listSel.value);
        try {
            const res = await write('ToDo', null, 'POST', fields);
            const newId = res?.id ?? res?.data?.[0]?.id;
            if (!newId) throw new Error('Task was not created');
            try { await form.save(newId); }
            catch (err) { await write('ToDo', newId, 'DELETE').catch(() => {}); throw err; }
            lsSet(LS_PRINT_WHO, who.value);
            close(); await refresh();
            notify.success(who.value ? `Print job sent to ${userName(who.value)}` : 'Print job added');
        } catch (e) { notify.error('Could not create: ' + e.message); logger.error(e); }
    };
}

// ── PDF (ganze Liste oder eine Agenda mit Notizlinien) ───
async function loadJsPdf() {
    if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;
    await new Promise((resolve, reject) => {
        const s = Object.assign(document.createElement('script'), { src: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js' });
        s.onload = resolve; s.onerror = () => reject(new Error('PDF library could not be loaded'));
        document.head.appendChild(s);
    });
    return window.jspdf.jsPDF;
}
// PDF-Standardschrift kennt nur Latin-1: Gedankenstriche/Anführungen ersetzen, Rest (Emoji) entfernen
const clean = (s) => String(s || '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2011\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...').replace(/\u2022/g, '\u00B7').replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, '');

async function exportPdf(listId = null) {
    let jsPDF;
    try { jsPDF = await loadJsPdf(); } catch (e) { notify.error(e.message); return; }
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 54, TW = W - M * 2;
    const blue = [45, 71, 134], gold = [154, 118, 49], ink = [26, 32, 48], grey = [110, 117, 135], light = [165, 170, 182];
    let y = M;
    const need = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
    const skipDone = state.hideDone;
    const one = listId ? state.lists.find(l => l.id === listId) : null;
    const date = formatDay(parishToday(), 'long');

    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...gold);
    doc.text(clean((document.getElementById('app-church-name')?.textContent || '').split(' · ')[0].toUpperCase()), M, y); y += 22;
    doc.setFont('times', 'bold'); doc.setFontSize(24); doc.setTextColor(...ink);
    doc.text(clean(one ? one.title : 'To-Do'), M, y); y += 16;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...grey);
    doc.text(`${one ? 'Agenda' : 'Open items'}  ·  ${date}`, M, y); y += 10;
    doc.setDrawColor(...light); doc.setLineWidth(0.5); doc.line(M, y, W - M, y); y += 22;

    const heading = (txt, color, size = 10) => { need(40); doc.setFont('helvetica', 'bold'); doc.setFontSize(size); doc.setTextColor(...color); doc.text(clean(txt), M, y); y += size > 11 ? 18 : 15; };
    const items = (list) => {
        for (const t of list.filter(x => !(skipDone && isDone(x)))) {
            doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
            const lines = doc.splitTextToSize(clean(t.text), TW - 20);
            doc.setFontSize(9.5);
            const noteLines = t.note ? doc.splitTextToSize(clean(t.note), TW - 20) : [];
            need(lines.length * 14 + noteLines.length * 12 + 8);
            doc.setDrawColor(...(isDone(t) ? light : blue)); doc.setLineWidth(0.8); doc.rect(M, y - 8.5, 9, 9);
            if (isDone(t)) { doc.setDrawColor(...grey); doc.line(M + 2, y - 4, M + 4, y - 1.5); doc.line(M + 4, y - 1.5, M + 7.5, y - 7); }
            doc.setFontSize(11); doc.setTextColor(...(isDone(t) ? light : ink));
            lines.forEach((ln, i) => doc.text(ln, M + 20, y + i * 14));
            y += lines.length * 14;
            if (noteLines.length) { doc.setFontSize(9.5); doc.setTextColor(...grey); noteLines.forEach((ln, i) => doc.text(ln, M + 20, y + i * 12 - 2)); y += noteLines.length * 12; }
            y += 6;
        }
        y += 8;
    };
    const visible = (list) => list.some(t => !(skipDone && isDone(t)));
    const meetingBlock = (l, withTitle) => {
        if (withTitle) heading(l.title.toUpperCase(), l.accent === 'blue' ? blue : gold, 13);
        for (const sec of (l.sections.length ? l.sections : [''])) {
            const list = itemsOf(l.id, sec);
            if (!visible(list)) continue;
            if (sec) heading(sec.toUpperCase(), blue);
            items(list);
        }
    };
    if (one) {
        if (one.kind === 'meeting') meetingBlock(one, false); else items(itemsOf(one.id));
        y += 10; need(90);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...blue); doc.text('NOTES', M, y); y += 20;
        doc.setDrawColor(...light); doc.setLineWidth(0.5);
        while (y < H - M) { doc.line(M, y, W - M, y); y += 24; }
    } else {
        for (const l of state.lists.filter(x => x.kind === 'area')) if (visible(itemsOf(l.id))) { heading(l.title.toUpperCase(), blue); items(itemsOf(l.id)); }
        if (visible(itemsOf(GENERAL))) { heading('GENERAL', blue); items(itemsOf(GENERAL)); }
        for (const l of state.lists.filter(x => x.kind === 'meeting')) if (visible(itemsOf(l.id))) { y += 6; meetingBlock(l, true); }
    }
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...light); doc.text(`Page ${i} of ${n}`, W - M, H - 30, { align: 'right' }); }
    const stamp = parishToday();
    const name = one ? `${one.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${stamp}.pdf` : `To-Do-${stamp}.pdf`;
    doc.save(name);
}

// ── Events ───────────────────────────────────────────────
function bind() {
    const root = $('#todo-module');
    if (!root) return;
    $('#tdSticky').addEventListener('click', () => { state.sticky = !state.sticky; lsSet(LS_STICKY, state.sticky ? '1' : '0'); render(); });
    $('#tdPdfAll').addEventListener('click', () => exportPdf(null));
    $('#tdPrintJob')?.addEventListener('click', () => openPrintJobDialog());
    $('#tdAddMeeting').addEventListener('click', () => openListDialog(null, 'meeting'));
    $('#tdAddList').addEventListener('click', () => openListDialog(null, 'area'));

    root.addEventListener('submit', async (e) => {
        const f = e.target.closest('form.td-add');
        if (!f) return;
        e.preventDefault();
        const inp = f.querySelector('input'); const text = inp.value.trim();
        if (!text) return;
        inp.value = '';
        try { await addItem(f.dataset.list, f.dataset.section, text); document.querySelector(`form.td-add[data-list="${f.dataset.list}"][data-section="${CSS.escape(f.dataset.section)}"] input`)?.focus(); }
        catch (err) { inp.value = text; notify.error('Could not add'); logger.error(err); }
    });
    root.addEventListener('change', (e) => {
        const tg = e.target.closest('[data-toggle]');
        if (tg) {
            // Abgehakt: noch kurz sichtbar lassen (Versehen rückgängig machen), dann ausblenden
            const id = tg.dataset.toggle;
            const t = state.todos.find(x => x.id === id);
            clearTimeout(doneTimers.get(id)); doneTimers.delete(id);
            if (tg.checked) {
                state.justDone.add(id);
                // Eigene Aufgabe: nach der Bedenkzeit löschen. Mir zugewiesene: nur ausblenden — der Ersteller
                // sieht sie dann als „Done by …“ (löschen darf ohnehin nur er).
                const own = t && isMine(t.owner);
                doneTimers.set(id, setTimeout(() => {
                    doneTimers.delete(id); state.justDone.delete(id);
                    if (own) write('ToDo', id, 'DELETE').then(refresh).catch(err => { notify.error('Could not delete'); logger.error(err); });
                    else refresh();
                }, JUST_DONE_MS));
            } else state.justDone.delete(id);
            updateItem(id, { Status: tg.checked ? 'done' : 'open' }).catch(() => { notify.error('Could not save'); render(); });
            return;
        }
        const held = e.target.closest('[data-held]');
        if (held) write('TodoLists', held.dataset.held, 'PUT', { Held: held.checked ? 1 : 0 }).then(refresh).catch(() => { notify.error('Could not save'); render(); });
    });
    root.addEventListener('click', (e) => {
        const lic = e.target.closest('[data-license]'); if (lic) { openLicenseTodo(lic.dataset.license); return; }
        const seat = e.target.closest('[data-seating]'); if (seat) { openSeatingTodo(seat.dataset.seating, seat.dataset.seatingPdf); return; }
        const con = e.target.closest('[data-concert]');
        if (con) { try { sessionStorage.setItem('concerts.open', con.dataset.concert); } catch { /* egal */ } document.querySelector('[data-tab="Concerts"]')?.click(); return; }
        const inl = e.target.closest('[data-inline]'); if (inl) { startInlineEdit(inl.dataset.inline); return; }
        const ed = e.target.closest('[data-edit]'); if (ed) { openItemDialog(ed.dataset.edit); return; }
        const del = e.target.closest('[data-del]'); if (del) { armDelete(del, del.dataset.del); return; }
        const ax = e.target.closest('[data-att-x]');
        if (ax) {
            if (!ax.dataset.armed) {
                ax.dataset.armed = '1'; ax.textContent = 'Remove?'; ax.classList.add('armed');
                setTimeout(() => { if (ax.isConnected) { delete ax.dataset.armed; ax.textContent = '×'; ax.classList.remove('armed'); } }, 2500);
                return;
            }
            deleteAttachment(ax.dataset.attX).then(refresh).catch(err => notify.error('Could not remove: ' + err.message));
            return;
        }
        const el = e.target.closest('[data-edit-list]'); if (el) { openListDialog(el.dataset.editList); return; }
        const pdf = e.target.closest('[data-pdf]'); if (pdf) { exportPdf(pdf.dataset.pdf); }
    });
    root.addEventListener('keydown', (e) => {
        const lic = e.target.closest('[data-license]');
        if (lic && e.key === 'Enter') { e.preventDefault(); openLicenseTodo(lic.dataset.license); return; }
        const seat = e.target.closest('[data-seating]');
        if (seat && e.key === 'Enter') { e.preventDefault(); openSeatingTodo(seat.dataset.seating, seat.dataset.seatingPdf); return; }
        const inl = e.target.closest('[data-inline]');
        if (inl && e.key === 'Enter') { e.preventDefault(); startInlineEdit(inl.dataset.inline); }
    });
}

export default async function init() {
    state.sticky = lsGet(LS_STICKY) === '1';
    bind();
    render();
    try {
        await Promise.all([load(), loadUsers()]);
    } catch (e) {
        logger.error('[Todo] load failed', e);
        const l = $('#tdProgressLabel'); if (l) l.textContent = 'The list could not be loaded.';
        return;
    }
    render();
    // Lizenz-To-do der Woche anlegen/aktualisieren/erledigen, dann neu laden
    if (await syncLicenseTodo()) await refresh();
    // Sitzplan-Todos der Woche (Probe, Messe) anlegen bzw. erledigen
    if (await syncSeatingTodo()) await refresh();
}
