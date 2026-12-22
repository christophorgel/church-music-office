/**
 * /modules/Settings/SettingsUsers.js
 * Settings → Users: Benutzerliste und Rechte-Matrix.
 *
 * - Liste (data-table): Name, E-Mail, Rollen, Status, zuletzt gesehen, Aktionen.
 * - Anlegen und Bearbeiten laufen ausschließlich über das zentrale Formular
 *   modale/UserEditForm.js (dort auch Dubletten-Prüfung, Gruppen-Sync, Passwort-Link).
 * - Deaktivieren ist die Hauptaktion; hart löschen nur, wenn nichts auf den Benutzer zeigt
 *   (Dienste, ChoirMembers, BudgetItems, Absences).
 * - Rechte-Matrix (nur Admin): Benutzer × Zugriffsspalten, geänderte Zellen markiert,
 *   ein Bulk-PUT für alle Änderungen, Rollen-Vorlagen je Zeile.
 *
 * Daten: Benutzer kommen aus dem dataService-Cache; den pflegt der fetch-interceptor nach jedem
 * db-proxy-Write — hier wird nie lokal gepusht, nach Writes nur neu gerendert.
 */

import { showModal } from './Settings.js';
import { escapeHtml } from '/src/core/utils.js';
import { formatInstantUs } from '/src/core/parish-time.js';
import { confirm } from '/src/core/confirmDialog.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { authService } from '/src/core/auth-service.js';
import { formatUsDate } from '/src/core/us-datetime.js';
import { isActive, isAdmin, isKantor, isSectionLeader, isOrganist, isPianist,
         isChoirMember } from '/src/core/user-roles.js';
// Das Benutzer-Formular liegt zentral — das Mitglieder-Fenster im Chor-Bereich
// baut aus demselben Modul. Neue Felder also dort eintragen, nicht hier.
import { buildUserEditForm, mountUserEditForm, loadFullUser, setUserActive,
         offerPasswordSetupLink, httpErrorMessage,
         ACCESS_GROUPS, ACCESS_COLUMNS, ROLE_PRESETS, presetFields, accessRoleLabel, restrictionSummary,
         loadArchiveCategories } from '/modale/UserEditForm.js';

// ============================================================
// KATALOGE
// ============================================================

const FILTERS = [
    ['all', 'All', () => true],
    ['admins', 'Admins', isAdmin],
    ['cantors', 'Cantors', isKantor],
    ['sectionleaders', 'Section Leaders', isSectionLeader],
    ['organists', 'Organists', isOrganist],
    ['choir', 'Choir', isChoirMember],
    ['staff', 'Staff', (u) => asBool(u.Staff)],
    ['contacts', 'Contacts', isContact],
    ['inactive', 'Inactive', (u) => !isActive(u)],
];

/** Nur Kontakt (AccessRole 'contact', 21.10.2026): kein Login, kein Passwort-Link. */
function isContact(u) { return (u.AccessRole || u.fields?.AccessRole) === 'contact'; }

/** Rollen-Pillen in der Liste: [Beschriftung, Tint, Prüfung] */
const ROLE_PILLS = [
    ['Admin', 'red', isAdmin],
    ['Cantor', 'purple', isKantor],
    ['Section Leader', 'blue', isSectionLeader],
    ['Organist', 'gold', isOrganist],
    ['Pianist', 'gold', isPianist],
    ['Choir', 'green', isChoirMember],
    ['Staff', 'slate', (u) => asBool(u.Staff)],
    ['Contact', 'slate', isContact],
];

/** Tabellen, deren BenutzerID einen harten Löschvorgang sperrt: [Tabelle, Einzahl, Mehrzahl] */
const REF_TABLES = [
    ['Dienste', 'service', 'services'],
    ['ChoirMembers', 'choir membership', 'choir memberships'],
    ['BudgetItems', 'budget item', 'budget items'],
    ['Absences', 'absence', 'absences'],
];

/** Spalten der Rechte-Matrix: alle Zugriffsspalten aus dem Formular + Admin. */
const MATRIX_COLUMNS = [...ACCESS_COLUMNS, 'Admin'];
const COLUMN_LABEL = new Map([...ACCESS_GROUPS.flatMap(([, list]) => list), ['Admin', 'Admin']]);

const ICONS = {
    edit: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    view: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    deactivate: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="17" y1="8" x2="22" y2="13"/><line x1="22" y1="8" x2="17" y2="13"/></svg>',
    activate: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/></svg>',
    delete: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
};

// ============================================================
// STATE (überlebt Tab-Wechsel — init rendert immer daraus neu)
// ============================================================

const state = {
    view: 'users',          // 'users' | 'permissions'
    filter: 'all',
    search: '',
    draft: new Map(),       // Rechte-Matrix: userId → { Spalte: bool }
};
let initRun = 0;
let refs = { map: new Map(), complete: false };
let searchTimer = null;
const busy = new Set();     // laufende Zeilen-Aktionen (gegen Doppelklick)

function asBool(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0 || v == null) return false;
    const s = String(v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes' || s === 'ja';
}

const idOf = (u) => String(u.id ?? u.BenutzerID);
const currentUserId = () => String(authService.getUser()?.id ?? '');
const canWrite = () => authService.isAdmin();
/** Rechte vergeben (Matrix, Vorlagen): Admin ohne die Ausnahme „keine Rechte vergeben". */
const canRights = () => authService.canManageRights();
/** Archiv-Kategorien für die Vorlage „Assistant" (keine Orgelstücke löschen) und die Ausnahmen-Anzeige. */
let archiveCategories = [];
loadArchiveCategories().then(list => { archiveCategories = list; });

function nameOf(u) {
    const last = u.Nachname || '';
    const first = u.Vorname || '';
    return last && first ? `${last}, ${first}` : (last || first || u.Email || 'Unnamed');
}

// ============================================================
// INIT
// ============================================================

export async function initUsers(panel) {
    const run = ++initRun;
    clearTimeout(searchTimer);
    if (!canWrite()) { state.view = 'users'; state.draft.clear(); }

    const [, refResult] = await Promise.all([
        dataService.load('Benutzer', true),
        loadRefCounts(false),
    ]);
    if (run !== initRun || !panel.isConnected) return;
    refs = refResult;

    renderPage(panel);
}

// ============================================================
// DATEN
// ============================================================

/** Benutzer aus dem Cache, alphabetisch. */
function getUsers() {
    return [...(dataService.get('Benutzer') || [])]
        .map(u => (u.fields ? { id: u.id, ...u.fields } : u))
        .sort((a, b) => (a.Nachname || '').localeCompare(b.Nachname || '')
            || (a.Vorname || '').localeCompare(b.Vorname || ''));
}

function filteredUsers(users) {
    const test = (FILTERS.find(([k]) => k === state.filter) || FILTERS[0])[2];
    const q = state.search.trim().toLowerCase();
    return users.filter(u => {
        if (!test(u)) return false;
        if (!q) return true;
        const hay = `${u.Vorname || ''} ${u.Nachname || ''} ${u.Email || ''}`.toLowerCase();
        return hay.includes(q);
    });
}

/**
 * Verweise je Benutzer zählen. `complete` ist false, wenn eine Tabelle nicht lesbar war —
 * dann wird Löschen gesperrt statt auf eine unvollständige Zählung zu vertrauen.
 */
async function loadRefCounts(force) {
    const map = new Map();
    let complete = true;
    const lists = await Promise.all(REF_TABLES.map(([table]) => {
        if (!dataService.hasTable?.(table)) return Promise.resolve(null);
        return dataService.load(table, force).catch(() => null);
    }));
    lists.forEach((list, i) => {
        if (!Array.isArray(list)) { complete = false; return; }
        for (const r of list) {
            const bid = (r.fields || r).BenutzerID;
            if (bid == null || bid === '' || Number(bid) === 0) continue;
            const key = String(bid);
            if (!map.has(key)) map.set(key, REF_TABLES.map(() => 0));
            map.get(key)[i]++;
        }
    });
    return { map, complete };
}

function usedByText(counts) {
    if (!counts) return '';
    return counts.map((n, i) => n ? `${n} ${n === 1 ? REF_TABLES[i][1] : REF_TABLES[i][2]}` : '')
        .filter(Boolean).join(', ');
}

// ============================================================
// RENDER
// ============================================================

function renderPage(panel) {
    const admin = canWrite();
    panel.innerHTML = `
        <div class="settings-page su-page">
            <header class="settings-page-head">
                <h2>Users</h2>
                <p class="settings-page-desc">Everyone who can sign in or is scheduled for services.
                    When someone leaves, deactivate them: services, absences and payroll history stay intact.
                    A user can only be deleted when nothing refers to them.</p>
            </header>

            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group">
                            <label for="suSearch">Search</label>
                            <input type="search" id="suSearch" class="field-input su-search"
                                   placeholder="Name or email" value="${escapeHtml(state.search)}">
                        </div>
                        ${admin ? `
                        <div class="field-group">
                            <label id="suViewLabel">View</label>
                            <div class="view-toggle su-view-toggle" role="group" aria-labelledby="suViewLabel">
                                <button type="button" class="view-btn su-view-btn" data-view="users">Users</button>
                                <button type="button" class="view-btn su-view-btn" data-view="permissions">Permissions</button>
                            </div>
                        </div>` : ''}
                    </div>
                    <div class="toolbar-group">
                        <span class="su-draft-note" data-role="draft-note" hidden></span>
                        <button type="button" class="btn btn-secondary" data-action="discard-matrix" hidden>Discard</button>
                        <button type="button" class="btn btn-primary" data-action="save-matrix" hidden>Save changes</button>
                        ${admin ? `<button type="button" class="btn btn-primary" data-action="add">${ICONS.plus}Add user</button>` : ''}
                    </div>
                </div>
            </div>

            <div class="filter-bar">
                <div class="filter-group" data-role="filters"></div>
                <div class="filter-right"><span class="su-count" data-role="count"></span></div>
            </div>

            <p class="su-matrix-help" data-role="matrix-help" hidden>Tick the modules each person may open.
                Changed cells are highlighted and saved together with <strong>Save changes</strong>.
                A role sets exactly the modules of that role and clears all other module access; Admin and admin limits
                change only where the role defines them (Assistant = admin without organ deletes, check-request approval
                and access rights). Without Admin, a module can only be viewed.</p>

            <div class="settings-table-wrap" data-role="table"></div>
        </div>`;

    const root = panel.querySelector('.su-page');
    bindPage(root);
    renderBody(root);
}

/** Filterzeile, Zähler, Toolbar-Zustand und Tabelle aus dem State neu zeichnen. */
function renderBody(root) {
    if (!root?.isConnected) return;
    const users = getUsers();
    const list = filteredUsers(users);
    const admin = canWrite();

    root.querySelectorAll('[data-view]').forEach(b => {
        const on = b.dataset.view === state.view;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
    });

    root.querySelector('[data-role="filters"]').innerHTML = FILTERS.map(([key, label, test]) => `
        <button type="button" class="filter-btn${state.filter === key ? ' active' : ''}" data-filter="${key}"
                aria-pressed="${state.filter === key}">${escapeHtml(label)} <span class="su-filter-count">${users.filter(test).length}</span></button>`).join('');
    root.querySelector('[data-role="count"]').textContent = `${list.length} of ${users.length}`;
    root.querySelector('[data-role="matrix-help"]').hidden = state.view !== 'permissions';

    refreshDraftToolbar(root);

    const wrap = root.querySelector('[data-role="table"]');
    wrap.innerHTML = (state.view === 'permissions' && admin) ? renderMatrix(list) : renderUserTable(list);
}

function renderUserTable(list) {
    if (!list.length) {
        return `<table class="data-table su-table"><tbody><tr><td class="su-empty">No users match this filter.</td></tr></tbody></table>`;
    }
    return `
        <table class="data-table su-table">
            <thead>
                <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Email</th>
                    <th scope="col">Roles</th>
                    <th scope="col">Status</th>
                    <th scope="col">Last seen</th>
                    <th scope="col" class="su-col-actions"><span class="su-sr">Actions</span></th>
                </tr>
            </thead>
            <tbody>${list.map(renderUserRow).join('')}</tbody>
        </table>`;
}

function renderUserRow(u) {
    const id = idOf(u);
    const active = isActive(u);
    const admin = canWrite();
    const self = id === currentUserId();
    const pills = ROLE_PILLS.filter(([, , test]) => test(u))
        .map(([label, tint]) => `<span class="ip-pill tint-${tint}">${escapeHtml(label)}</span>`).join('');

    let actions = `
        <button type="button" class="settings-icon-btn" data-row-action="edit" data-id="${escapeHtml(id)}"
                aria-label="${admin ? 'Edit' : 'View'} ${escapeHtml(nameOf(u))}" title="${admin ? 'Edit' : 'View'}">${admin ? ICONS.edit : ICONS.view}</button>`;

    if (admin) {
        const toggleTitle = self ? 'You cannot deactivate yourself' : (active ? 'Deactivate' : 'Activate');
        actions += `
        <span class="su-tip" title="${escapeHtml(toggleTitle)}">
            <button type="button" class="settings-icon-btn" data-row-action="${active ? 'deactivate' : 'activate'}"
                    data-id="${escapeHtml(id)}" aria-label="${escapeHtml(toggleTitle)}: ${escapeHtml(nameOf(u))}"
                    ${self && active ? 'disabled' : ''}>${active ? ICONS.deactivate : ICONS.activate}</button>
        </span>`;

        const counts = refs.map.get(id);
        const used = usedByText(counts);
        const blocked = self || !!used || !refs.complete;
        const delTitle = self ? 'You cannot delete yourself'
            : !refs.complete ? 'Usage could not be checked — deactivate instead'
            : used ? `Used by ${used} — deactivate instead`
            : 'Delete permanently';
        actions += `
        <span class="su-tip" title="${escapeHtml(delTitle)}">
            <button type="button" class="settings-icon-btn is-delete" data-row-action="delete"
                    data-id="${escapeHtml(id)}" aria-label="Delete ${escapeHtml(nameOf(u))}"
                    ${blocked ? 'disabled' : ''}>${ICONS.delete}</button>
        </span>`;
    }

    return `
        <tr class="${active ? '' : 'su-row-inactive'}">
            <td>
                <div class="su-name">${escapeHtml(nameOf(u))}</div>
            </td>
            <td>${u.Email ? escapeHtml(u.Email) : '<span class="su-muted">No email</span>'}</td>
            <td><div class="su-pills">${pills || '<span class="su-muted">None</span>'}</div></td>
            <td>${statusPill(u)}</td>
            <td class="su-nowrap">${escapeHtml(formatLastSeen(u.LastSeen))}</td>
            <td class="su-col-actions"><div class="su-actions">${actions}</div></td>
        </tr>`;
}

function statusPill(u) {
    if (!isActive(u)) {
        const since = u.AktivBis ? ` title="Last active day ${escapeHtml(formatUsDate(u.AktivBis))}"` : '';
        return `<span class="ip-pill tint-slate"${since}>Inactive</span>`;
    }
    if (u.AktivBis) {
        return `<span class="ip-pill tint-amber" title="Deactivated automatically after this day">Ends ${escapeHtml(formatUsDate(u.AktivBis))}</span>`;
    }
    return '<span class="ip-pill tint-green">Active</span>';
}

/** LastSeen (DATETIME, NOW() = Uhr der DB) → MM/DD/YYYY h:mm AM/PM in the parish time zone */
function formatLastSeen(value) {
    return formatInstantUs(value) || 'Never';
}

// ------------------------------------------------------------
// Rechte-Matrix
// ------------------------------------------------------------

function matrixValue(u, col) {
    const d = state.draft.get(idOf(u));
    if (d && col in d) return d[col];
    return asBool(u[col]);
}

function renderMatrix(list) {
    if (!list.length) {
        return `<table class="data-table su-matrix"><tbody><tr><td class="su-empty">No users match this filter.</td></tr></tbody></table>`;
    }
    const selfId = currentUserId();
    const rightsRO = !canRights();
    const presetOptions = ROLE_PRESETS.map(([key, label]) =>
        `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`).join('');

    const head = `
        <thead>
            <tr class="su-matrix-groups">
                <th scope="col" rowspan="2" class="su-sticky">User</th>
                <th scope="col" rowspan="2">Preset</th>
                ${ACCESS_GROUPS.map(([title, cols]) => `<th scope="colgroup" colspan="${cols.length}" class="su-group-head">${escapeHtml(title)}</th>`).join('')}
                <th scope="col" rowspan="2" class="su-group-head su-col-cell">Admin</th>
            </tr>
            <tr>
                ${ACCESS_COLUMNS.map(c => `<th scope="col" class="su-col-cell">${escapeHtml(COLUMN_LABEL.get(c) || c)}</th>`).join('')}
            </tr>
        </thead>`;

    const rows = list.map(u => {
        const id = idOf(u);
        const draft = state.draft.get(id) || {};
        const cells = MATRIX_COLUMNS.map(col => {
            const changed = col in draft;
            const lockSelfAdmin = col === 'Admin' && id === selfId;
            const label = `${nameOf(u)}: ${COLUMN_LABEL.get(col) || col}`;
            return `
                <td class="su-col-cell${changed ? ' su-cell-changed' : ''}">
                    <input type="checkbox" data-matrix-id="${escapeHtml(id)}" data-col="${escapeHtml(col)}"
                           aria-label="${escapeHtml(label)}"${matrixValue(u, col) ? ' checked' : ''}
                           ${lockSelfAdmin ? ' disabled title="You cannot remove your own admin access"' : rightsRO ? ' disabled' : ''}>
                </td>`;
        }).join('');
        return `
            <tr class="${isActive(u) ? '' : 'su-row-inactive'}" data-matrix-row="${escapeHtml(id)}">
                <th scope="row" class="su-sticky">
                    <div class="su-name">${escapeHtml(nameOf(u))}</div>
                    <div class="su-sub">${escapeHtml(ROLE_PILLS.filter(([, , t]) => t(u)).map(([l]) => l).join(', ') || 'No role')}</div>
                    ${limitsLine(u)}
                </th>
                <td>
                    ${accessRoleLabel(draftOr(u, 'AccessRole')) ? `<div class="su-sub"><strong>${escapeHtml(accessRoleLabel(draftOr(u, 'AccessRole')))}</strong></div>` : ''}
                    ${rightsRO ? '' : `<select class="field-select su-preset" data-preset-id="${escapeHtml(id)}" aria-label="Apply a role to ${escapeHtml(nameOf(u))}">
                        <option value="">Apply…</option>${presetOptions}
                    </select>`}
                </td>
                ${cells}
            </tr>`;
    }).join('');

    return `<table class="data-table su-matrix">${head}<tbody>${rows}</tbody></table>`;
}

/** Wert aus dem Entwurf, sonst aus dem Benutzer (für AccessRole/Restrictions — Text, kein Häkchen). */
function draftOr(u, col) {
    const d = state.draft.get(idOf(u));
    return d && col in d ? d[col] : (u[col] ?? null);
}

/** „Admin limits" unter dem Namen (z. B. Assistant: no organ deletes · no check-request approval …). */
function limitsLine(u) {
    const summary = restrictionSummary(draftOr(u, 'Restrictions'), archiveCategories);
    return summary ? `<div class="su-sub" title="Admin limits">🔒 ${escapeHtml(summary)}</div>` : '';
}

/** Text-Felder (AccessRole, Restrictions) in den Entwurf — ohne Häkchen-Zelle. */
function setDraftValue(user, col, value) {
    const id = idOf(user);
    const draft = { ...(state.draft.get(id) || {}) };
    const norm = v => (v === undefined || v === '' ? null : v);
    if (norm(value) === norm(user[col] ?? null)) delete draft[col];
    else draft[col] = norm(value);
    if (Object.keys(draft).length) state.draft.set(id, draft);
    else state.draft.delete(id);
}

/** Eine Matrix-Zelle setzen: Entwurf pflegen, Markierung setzen, Toolbar nachziehen. */
function setMatrixCell(root, user, col, value) {
    const id = idOf(user);
    const original = asBool(user[col]);
    const draft = { ...(state.draft.get(id) || {}) };
    if (value === original) delete draft[col];
    else draft[col] = value;
    if (Object.keys(draft).length) state.draft.set(id, draft);
    else state.draft.delete(id);

    const input = root.querySelector(`input[data-matrix-id="${CSS.escape(id)}"][data-col="${CSS.escape(col)}"]`);
    if (input) {
        input.checked = value;
        input.closest('td')?.classList.toggle('su-cell-changed', value !== original);
    }
}

function refreshDraftToolbar(root) {
    const n = state.draft.size;
    const admin = canWrite();
    const note = root.querySelector('[data-role="draft-note"]');
    note.hidden = !n;
    note.textContent = n ? `Unsaved permission changes for ${n} user${n === 1 ? '' : 's'}` : '';
    root.querySelector('[data-action="save-matrix"]').hidden = !(admin && n);
    root.querySelector('[data-action="discard-matrix"]').hidden = !(admin && n);
}

async function saveMatrix(root, button) {
    if (!state.draft.size || !canRights()) return;
    const updates = [...state.draft].map(([id, fields]) => ({ id: Number(id), fields }));
    button.disabled = true;
    const label = button.textContent;
    button.textContent = 'Saving…';
    try {
        // db-proxy nimmt höchstens 500 Einträge je Bulk-PUT.
        for (let i = 0; i < updates.length; i += 500) {
            const res = await fetch('/api/db-proxy.php?table=Benutzer&bulk=1', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ updates: updates.slice(i, i + 500) })
            });
            if (!res.ok) throw Object.assign(new Error(httpErrorMessage(res.status)), { userFacing: true });
            // Gespeicherte Zeilen aus dem Entwurf nehmen (bei mehreren Blöcken bleibt der Rest stehen).
            for (const u of updates.slice(i, i + 500)) state.draft.delete(String(u.id));
        }
        notify.success(`Permissions saved for ${updates.length} user${updates.length === 1 ? '' : 's'}. They take effect at the next sign-in.`);
    } catch (err) {
        logger.error('[SettingsUsers] Permission matrix save failed', err);
        notify.error(`Permissions could not be saved. ${err.userFacing ? err.message : ''}`.trim());
    } finally {
        if (button.isConnected) { button.disabled = false; button.textContent = label; }
        renderBody(root);
    }
}

// ============================================================
// EVENTS (delegiert auf die frische Seitenwurzel — kein Stapeln über Besuche)
// ============================================================

function bindPage(root) {
    root.querySelector('#suSearch')?.addEventListener('input', (e) => {
        state.search = e.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => renderBody(root), 150);
    });

    root.addEventListener('click', async (e) => {
        const filterBtn = e.target.closest('[data-filter]');
        if (filterBtn) {
            state.filter = filterBtn.dataset.filter;
            renderBody(root);
            return;
        }
        const viewBtn = e.target.closest('[data-view]');
        if (viewBtn) {
            state.view = viewBtn.dataset.view;
            renderBody(root);
            return;
        }
        const actionBtn = e.target.closest('[data-action]');
        if (actionBtn) {
            const action = actionBtn.dataset.action;
            if (action === 'add') openAddUserModal(root);
            if (action === 'save-matrix') saveMatrix(root, actionBtn);
            if (action === 'discard-matrix') { state.draft.clear(); renderBody(root); }
            return;
        }
        const rowBtn = e.target.closest('[data-row-action]');
        if (rowBtn && !rowBtn.disabled) {
            const id = rowBtn.dataset.id;
            if (busy.has(id)) return;
            const user = getUsers().find(u => idOf(u) === id);
            if (!user) return;
            busy.add(id);
            try {
                switch (rowBtn.dataset.rowAction) {
                    case 'edit': await openEditModal(root, user); break;
                    case 'deactivate': await toggleActive(root, user, false); break;
                    case 'activate': await toggleActive(root, user, true); break;
                    case 'delete': await deleteUser(root, user); break;
                }
            } finally {
                busy.delete(id);
            }
        }
    });

    root.addEventListener('change', (e) => {
        const cb = e.target.closest('input[data-matrix-id]');
        if (cb) {
            const user = getUsers().find(u => idOf(u) === cb.dataset.matrixId);
            if (user) setMatrixCell(root, user, cb.dataset.col, cb.checked);
            refreshDraftToolbar(root);
            return;
        }
        const preset = e.target.closest('select[data-preset-id]');
        if (preset && preset.value) {
            const user = getUsers().find(u => idOf(u) === preset.dataset.presetId);
            const f = presetFields(preset.value, archiveCategories);
            if (user && f && canRights()) {
                for (const col of ACCESS_COLUMNS) setMatrixCell(root, user, col, !!f[col]);
                if ('Admin' in f && !(idOf(user) === currentUserId() && !f.Admin)) setMatrixCell(root, user, 'Admin', f.Admin);
                setDraftValue(user, 'AccessRole', f.AccessRole);
                setDraftValue(user, 'Restrictions', f.Restrictions);
                renderBody(root);   // Rolle + Ausnahmen in der Zeile zeigen
                refreshDraftToolbar(root);
            }
            preset.value = '';
        }
    });
}

// ============================================================
// AKTIONEN
// ============================================================

async function openEditModal(root, user) {
    const id = idOf(user);
    // Voller Datensatz direkt vor dem Öffnen: die Liste kann veraltet sein, und ein
    // Speichern schreibt alle Felder zurück.
    const full = await loadFullUser(id);
    if (!full) {
        notify.error('This user could not be loaded. Please try again.');
        return;
    }
    const admin = canWrite();
    const opts = { readOnly: !admin, passwordLink: admin, payment: admin };

    let form = null;
    showModal(`${admin ? 'Edit user' : 'User'}: ${nameOf(full)}`, `<div id="suUserForm">${buildUserEditForm(full, opts)}</div>`, async () => {
        if (!admin) return;
        const { message } = await form.save();
        notify.success(message);
        renderBody(root);
    }, { wide: true });
    const host = document.getElementById('suUserForm');
    if (host) form = mountUserEditForm(host, full, opts);
}

function openAddUserModal(root) {
    if (!canWrite()) return;
    const opts = { mode: 'create', users: getUsers() };
    let form = null;
    showModal('Add user', `<div id="suUserForm">${buildUserEditForm({}, opts)}</div>`, async () => {
        const result = await form.save();
        // Validierung (Meldung kam schon) oder „Go back" in der Dubletten-Frage: Modal bleibt offen.
        if (result.ok === false) return false;
        notify.success(result.message);
        renderBody(root);
        const created = { ...result.fields, id: result.id };
        if (created.Email && created.Aktiv && created.AccessRole !== 'contact') {
            // Nach dem Schließen des Modals fragen, nicht darüber.
            setTimeout(() => offerPasswordSetupLink(created, { afterCreate: true }), 250);
        }
    }, { wide: true, saveLabel: 'Create user' });
    const host = document.getElementById('suUserForm');
    if (host) form = mountUserEditForm(host, {}, opts);
}

async function toggleActive(root, user, active) {
    if (!canWrite()) return;
    if (!active && idOf(user) === currentUserId()) return;
    const name = nameOf(user);
    if (!active) {
        const ok = await confirm({
            title: 'Deactivate user',
            message: `Deactivate ${name}?`,
            details: 'They can no longer sign in and are removed from all choir groups. Services, absences and payroll history are kept. You can activate them again at any time.',
            confirmText: 'Deactivate',
        });
        if (!ok) return;
    }
    try {
        const { removedGroups } = await setUserActive(user, active);
        notify.success(active
            ? `${name} activated. Choir groups are not restored automatically.`
            : `${name} deactivated${removedGroups ? ` · removed from ${removedGroups} choir group${removedGroups === 1 ? '' : 's'}` : ''}`);
    } catch (err) {
        logger.error('[SettingsUsers] Toggle active failed', err);
        notify.error(err.userFacing ? err.message : 'The status could not be changed.');
    }
    refs = await loadRefCounts(false);
    renderBody(root);
}

async function deleteUser(root, user) {
    if (!canWrite()) return;
    const id = idOf(user);
    if (id === currentUserId()) return;

    // Frisch zählen — der Cache kann seit dem Rendern Einträge dazubekommen haben.
    refs = await loadRefCounts(true);
    const used = usedByText(refs.map.get(id));
    if (!refs.complete || used) {
        notify.warning(used
            ? `${nameOf(user)} is used by ${used}. Deactivate the user instead.`
            : 'Usage could not be checked. Deactivate the user instead.');
        renderBody(root);
        return;
    }

    const ok = await confirm({
        title: 'Delete user',
        message: `Delete ${nameOf(user)} permanently?`,
        details: 'Nothing refers to this user. This cannot be undone.',
        confirmText: 'Delete',
        danger: true,
    });
    if (!ok) return;

    try {
        const res = await fetch(`/api/db-proxy.php?table=Benutzer&id=${encodeURIComponent(id)}`, {
            method: 'DELETE',
            credentials: 'include'
        });
        if (!res.ok) throw Object.assign(new Error(httpErrorMessage(res.status)), { userFacing: true });
        // Cache: der fetch-interceptor hat den Record nach dem bestätigten DELETE entfernt.
        state.draft.delete(id);
        notify.success('User deleted');
    } catch (err) {
        logger.error('[SettingsUsers] Delete failed', err);
        notify.error(`The user could not be deleted. ${err.userFacing ? err.message : ''}`.trim());
    }
    renderBody(root);
}
