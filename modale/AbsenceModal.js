/**
 * /modale/AbsenceModal.js
 *
 * Absence Request & Approval System
 * - Section Leaders: Request Absence (Status=pending) with reason, auto-email to admin
 * - Admins: Add directly (Status=approved), Approve/Deny pending requests, auto-email to SL
 * - Admins: bezahlte Ensemble-Mitglieder abhaken (wer war da?) und bestätigen → Stundenzettel
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { configService } from '/src/core/config-service.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { formatDay, parishToday, formatClock } from '/src/core/parish-time.js';
import { authService } from '/src/core/auth-service.js';
import { SearchableSelect } from '/src/components/SearchableSelect.js';
import { createEnsembleEditor } from '/modale/EnsembleModal.js';
import { isSectionLeader as roleIsSL, isKantor, isSubstitute, isActive } from '/src/core/user-roles.js';

let modalElement = null;
let currentServiceId = null;
let currentServiceData = null;
let onUpdateCallback = null;
let currentUserId = null;
let isAdmin = false;

// STATE
let localAbsences = [];
let allUsers = [];
let selectableUsers = [];

// Webhook
const getWebhookUrl = () => configService.get('kantor_webhook');

function ensureStylesLoaded() {
    return new Promise((resolve) => {
        if (!document.getElementById('absence-modal-css')) {
            const head = document.getElementsByTagName('head')[0];
            const link = document.createElement('link');
            link.id = 'absence-modal-css';
            link.rel = 'stylesheet';
            link.type = 'text/css';
            // Version anhängen — sonst hält der Browser nach Änderungen das alte Stylesheet
            const v = document.querySelector('meta[name="app-version"]')?.content || '';
            link.href = `/modale/styles/absence-modal.css${v ? `?v=${v}` : ''}`;
            link.media = 'all';
            head.appendChild(link);
        }
        ensureModalElement();
        const checkStyles = setInterval(() => {
            if (!modalElement) return;
            const val = getComputedStyle(modalElement).getPropertyValue('--styles-loaded').trim();
            if (val === '1') {
                clearInterval(checkStyles);
                resolve();
            }
        }, 10);
        setTimeout(() => { clearInterval(checkStyles); resolve(); }, 2000);
    });
}

function ensureModalElement() {
    if (document.getElementById('absence-modal')) {
        modalElement = document.getElementById('absence-modal');
        return;
    }

    const html = `
    <div id="absence-modal" class="mm-modal absence-modal">
        <div class="abs-head">
            <div>
                <div class="abs-eyebrow">Attendance</div>
                <div class="abs-title" id="absenceModalTitle">Service</div>
                <div class="abs-sub" id="absenceModalSub"></div>
            </div>
            <button type="button" class="abs-close" data-action="close" title="Close">&times;</button>
        </div>
        <nav class="att-tabs" id="absTabs" hidden></nav>
        <div class="abs-body">
            <section class="abs-attendance" id="absAttendance" hidden></section>

            <section id="absSection">
            <div class="abs-section-title" id="absSectionTitle">Absences <span class="abs-count" id="absenceCount"></span></div>
            <div id="absenceList" class="absence-list"></div>

            <div class="add-absence-form" id="addAbsenceForm">
                <div class="add-absence-row">
                    <select id="leaderSelect" class="form-control">
                        <option value="">– Select Person –</option>
                    </select>
                    <button type="button" id="btnAddAbsence" class="btn btn-secondary">Add absence</button>
                </div>
                <div class="add-absence-reason" id="addReasonGroup" style="display:none;">
                    <input type="text" id="absenceReason" class="form-control" placeholder="Reason for absence..." maxlength="200">
                </div>
            </div>
            </section>
        </div>
        <div class="abs-foot">
            <span class="att-state" id="absAttState"></span>
            <button type="button" class="btn btn-secondary" id="btnPrintMusicians" hidden title="Guest singers, substitutes and musicians with pay basis and W-9">🖨 Print musicians</button>
            <button type="button" class="btn btn-secondary" data-action="close">Close</button>
            <button type="button" class="btn btn-primary" id="btnConfirmAttendance" hidden>Confirm attendance</button>
        </div>
    </div>
    `;

    document.body.insertAdjacentHTML('beforeend', html);
    modalElement = document.getElementById('absence-modal');

    modalElement.querySelectorAll('[data-action="close"]').forEach(btn => {
        btn.addEventListener('click', close);
    });

    modalElement.querySelector('#btnAddAbsence').addEventListener('click', handleAdd);
    modalElement.querySelector('#absTabs').addEventListener('click', (e) => {
        const t = e.target.closest('[data-tab]');
        if (!t) return;
        currentTab = t.dataset.tab;
        applyTab();
    });
    modalElement.querySelector('#btnConfirmAttendance').addEventListener('click', saveAttendance);
    modalElement.querySelector('#btnPrintMusicians').addEventListener('click', printMusicians);
}

/** Druckliste: Gastsänger, Aushilfen und Musiker mit Zahlweg (Timesheet/Check) und W-9 (18.11.2026). */
async function printMusicians() {
    const serviceId = currentServiceId;
    const win = window.open('', '_blank');
    if (!win) { notify.error('Please allow pop-ups to print.'); return; }
    try {
        await ensEditor?.flush?.();
        const res = await fetch(`/api/timesheets.php?action=ensemble_print&serviceId=${encodeURIComponent(serviceId)}`, { credentials: 'same-origin', cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
        const rows = data.rows || [];
        const { serviceDate, serviceTime, feastName } = formatServiceInfo();
        const e = (v) => escapeHtml(v == null ? '' : String(v));
        const basis = (r) => r.basis === 'check' ? `<b>Check request</b>${/AP/.test(r.methodLabel) ? '' : `<br><small>${e(r.methodLabel)}</small>`}`
            : r.basis === 'employee' ? `Employee (timesheet)<br><small>${e(r.methodLabel)}</small>` : `<span class="muted">${e(r.methodLabel)}</span>`;
        const w9 = (r) => !r.name ? '' : r.basis !== 'check' ? '<span class="muted">not needed</span>'
            : r.w9 ? `<span class="ok">✔ on file</span>${r.w9Stored ? '<br><small>scan stored</small>' : ''}` : '<span class="bad">✘ MISSING</span>';
        const checks = rows.filter(r => r.name && r.basis === 'check');
        const missing = checks.filter(r => !r.w9).length;
        const body = rows.length ? rows.map(r => `<tr${r.name ? '' : ' class="open"'}>
            <td>${e(r.group)}</td><td>${e(r.role)}</td><td>${r.name ? e(r.name) : '<i>open seat</i>'}</td><td>${e(r.phone)}</td>
            <td>${e(r.status)}</td><td>${r.name ? basis(r) : ''}</td><td>${w9(r)}</td></tr>`).join('')
            : '<tr><td colspan="7" class="muted">No guest singers or musicians for this service.</td></tr>';
        win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Guest singers &amp; musicians</title><style>
            body{font:12px/1.35 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;margin:24px}
            h1{font-size:18px;margin:0 0 2px}.sub{color:#555;margin:0 0 14px}
            table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:5px 7px;text-align:left;vertical-align:top}
            th{background:#eee;font-size:11px;text-transform:uppercase;letter-spacing:.03em}
            small{color:#555}.muted{color:#777}.ok{color:#166534;font-weight:600}.bad{color:#b91c1c;font-weight:700}
            tr.open td{color:#777}.sum{margin-top:10px}@media print{body{margin:10mm}}
            </style></head><body>
            <h1>Guest singers &amp; musicians — ${e(feastName)}</h1>
            <p class="sub">${e(serviceDate)}${serviceTime ? ', ' + e(serviceTime) : ''}</p>
            <table><thead><tr><th>Group</th><th>Part</th><th>Name</th><th>Phone</th><th>Status</th><th>Pay basis</th><th>W-9</th></tr></thead>
            <tbody>${body}</tbody></table>
            <p class="sum">${rows.filter(r => r.name).length} people · ${checks.length} on check basis${checks.length ? ` · <span class="${missing ? 'bad' : 'ok'}">${missing ? missing + ' W-9 missing' : 'all W-9 on file'}</span>` : ''}</p>
            </body></html>`);
        win.document.close();
        win.focus();
        setTimeout(() => win.print(), 300);
    } catch (err) {
        win.close();
        notify.error(`Could not print: ${err.message}`);
    }
}

/**
 * Zeigt das Absence Modal
 */
export async function showAbsenceModal(service, currentAbsences, allCantors, selectable, callback, userId = null, adminStatus = true) {
    await ensureStylesLoaded();

    currentServiceId = service.id;
    currentTab = 'vocal';
    currentServiceData = service;
    onUpdateCallback = callback;
    currentUserId = userId;
    isAdmin = adminStatus;

    localAbsences = [...currentAbsences];
    allUsers = allCantors;
    selectableUsers = selectable;

    modalElement.querySelector('#absenceModalTitle').textContent = service.feast || 'Service';
    const { serviceDate, serviceTime } = formatServiceInfo();
    modalElement.querySelector('#absenceModalSub').textContent = [serviceDate, serviceTime].filter(Boolean).join(' · ');

    renderContent();
    loadAttendance();

    modalManager.open(modalElement, {
        closeOnBackdrop: true,
        closeOnEsc: true
    });
}

export function close() {
    ensEditor?.flush();   // wartende Platz-Änderung noch speichern
    destroySubSearch();
    if (modalElement) {
        modalManager.close(modalElement);
    }
}

const initials = (name) => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

function renderContent() {
    const listContainer = modalElement.querySelector('#absenceList');
    const select = modalElement.querySelector('#leaderSelect');
    const addForm = modalElement.querySelector('#addAbsenceForm');
    const addBtn = modalElement.querySelector('#btnAddAbsence');
    const reasonGroup = modalElement.querySelector('#addReasonGroup');
    const reasonInput = modalElement.querySelector('#absenceReason');

    // Check if current user already has an active absence record (not denied)
    const currentUserAbsence = currentUserId && localAbsences.find(a => String(a.userId) === String(currentUserId) && a.status !== 'denied');

    // 1. Eine Zeile je Abwesenheit
    const rowHtml = (abs) => {
        const user = allUsers.find(u => String(u.id) === String(abs.userId));
        const name = user?.name || `User #${abs.userId}`;
        const isSectionLeader = !!(user && user.isSectionLeader === true);
        const status = abs.status || 'approved';
        const isPending = status === 'pending';
        const isDenied = status === 'denied';
        const isOwnEntry = currentUserId && String(abs.userId) === String(currentUserId);
        const reason = abs.reason || '';

        let actionHtml = '';
        if (isAdmin && isPending) {
            actionHtml = `
                <button class="absence-action-btn approve-btn" data-id="${abs.id}" title="Approve">&#10003;</button>
                <button class="absence-action-btn deny-btn" data-id="${abs.id}" title="Deny">&#10007;</button>`;
        } else if (isAdmin) {
            actionHtml = `<button class="remove-absence-btn" data-id="${abs.id}" title="Remove">&times;</button>`;
        } else if (isOwnEntry && isPending) {
            actionHtml = `<button class="remove-absence-btn cancel-request" data-id="${abs.id}" title="Cancel Request">&times;</button>`;
        }
        const stateTag = isPending ? '<span class="abs-tag abs-tag--pending">Pending</span>'
            : isDenied ? '<span class="abs-tag abs-tag--denied">Denied</span>' : '';

        return `
            <div class="absence-row${isPending ? ' is-pending' : ''}${isDenied ? ' is-denied' : ''}">
                <span class="abs-avatar">${escapeHtml(initials(name))}</span>
                <span class="absence-main">
                    <span class="absence-name"><span class="absence-name-text">${escapeHtml(name)}</span>${isSectionLeader ? '<span class="abs-tag">SL</span>' : ''}${stateTag}</span>
                    ${reason ? `<span class="absence-reason" title="${escapeHtml(reason)}">${escapeHtml(reason)}</span>` : ''}
                </span>
                <span class="absence-actions">${actionHtml}</span>
            </div>`;
    };

    const isSL = (abs) => allUsers.some(u => String(u.id) === String(abs.userId) && u.isSectionLeader === true);
    // Admin: Section Leaders stehen mit Haken und Abwesenheits-Status in der Attendance-Liste —
    // hier nur noch die übrigen Chormitglieder, und kein „Add absence" mehr.
    const shown = isAdmin ? localAbsences.filter(a => !isSL(a)) : localAbsences;
    const sorted = [...shown].sort((a, b) => Number(isSL(b)) - Number(isSL(a)));
    modalElement.querySelector('#absSection').hidden = isAdmin && !shown.length;
    modalElement.querySelector('#absSectionTitle').firstChild.textContent = isAdmin ? 'Choir member absences ' : 'Absences ';
    const activeCount = shown.filter(a => a.status !== 'denied').length;
    modalElement.querySelector('#absenceCount').textContent = activeCount ? String(activeCount) : '';
    listContainer.innerHTML = sorted.length
        ? sorted.map(rowHtml).join('')
        : '<div class="empty-message">Nobody has reported an absence.</div>';

    // Event listeners
    listContainer.querySelectorAll('.remove-absence-btn').forEach(btn => {
        btn.addEventListener('click', () => handleRemove(btn.dataset.id));
    });
    listContainer.querySelectorAll('.approve-btn').forEach(btn => {
        btn.addEventListener('click', () => handleApprove(btn.dataset.id));
    });
    listContainer.querySelectorAll('.deny-btn').forEach(btn => {
        btn.addEventListener('click', () => handleDeny(btn.dataset.id));
    });

    // 2. Add form (nur Section Leader für sich selbst; Admin hakt in der Attendance-Liste ab)
    if (isAdmin || currentUserAbsence) {
        addForm.style.display = 'none';
    } else {
        addForm.style.display = '';

        const absentUserIds = localAbsences.filter(a => a.status !== 'denied').map(a => String(a.userId));

        // Clean up non-admin layout if switching modes
        const existingLabel = addForm.querySelector('.absence-request-label');
        if (existingLabel) existingLabel.remove();
        select.style.display = '';
        const row = addForm.querySelector('.add-absence-row');
        row.style.display = '';
        // Move button back to row if it was moved to reason group
        if (!row.contains(addBtn)) {
            row.appendChild(addBtn);
        }
        const reasonGroupEl = addForm.querySelector('#addReasonGroup');
        if (reasonGroupEl) reasonGroupEl.classList.remove('reason-inline');

        if (isAdmin) {
            const availableForSelection = selectableUsers
                .filter(u => u.isSectionLeader === true)
                .filter(u => !absentUserIds.includes(String(u.id)))
                .sort((a, b) => a.name.localeCompare(b.name));

            select.innerHTML = '<option value="">– Select Section Leader –</option>' +
                availableForSelection.map(u =>
                    `<option value="${u.id}">${u.name}</option>`
                ).join('');

            addBtn.textContent = 'Add absence';
            reasonGroup.style.display = 'none';
        } else {
            // Non-Admin: hide dropdown row, show name + reason/button row
            const currentUser = allUsers.find(u => String(u.id) === String(currentUserId));
            const userName = currentUser?.name || 'Section Leader';

            select.style.display = 'none';
            select.innerHTML = `<option value="${currentUserId}" selected>${userName}</option>`;

            // Hide the dropdown row entirely, show name label above
            const row = addForm.querySelector('.add-absence-row');
            row.style.display = 'none';

            let nameLabel = addForm.querySelector('.absence-request-label');
            if (!nameLabel) {
                nameLabel = document.createElement('div');
                nameLabel.className = 'absence-request-label';
                addForm.insertBefore(nameLabel, addForm.firstChild);
            }
            nameLabel.innerHTML = `Request absence for <strong>${escapeHtml(userName)}</strong>`;

            // Show reason + button inline
            reasonGroup.style.display = '';
            reasonGroup.classList.add('reason-inline');
            reasonInput.value = '';

            // Move button into reason group if not already there
            if (!reasonGroup.contains(addBtn)) {
                addBtn.textContent = 'Request';
                reasonGroup.appendChild(addBtn);
            }
        }
    }
}

async function handleAdd() {
    const select = modalElement.querySelector('#leaderSelect');
    const userId = select.value;
    const reasonInput = modalElement.querySelector('#absenceReason');
    const reason = reasonInput ? reasonInput.value.trim() : '';

    if (!userId) return;

    // Section Leaders must provide a reason
    if (!isAdmin && !reason) {
        notify.warning('Please provide a reason for your absence request');
        reasonInput?.focus();
        return;
    }

    const btn = modalElement.querySelector('#btnAddAbsence');
    btn.disabled = true;
    btn.textContent = '...';

    const status = isAdmin ? 'approved' : 'pending';

    try {
        const fields = {
            BenutzerID: Number(userId),
            DiensteID: Number(currentServiceId),
            Status: status
        };
        if (reason) fields.Grund = reason;

        const response = await fetch('/api/db-proxy.php?table=Absences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) throw new Error('Server error');

        const result = await response.json();
        const newRecord = result.data;
        const newId = newRecord.id || newRecord.AbsencesID;

        const msg = isAdmin ? 'Absence added' : 'Absence requested';
        notify.success(msg);

        localAbsences.push({
            id: String(newId),
            userId: String(userId),
            serviceId: String(currentServiceId),
            status: status,
            reason: reason
        });

        // Section Leader: send email notification to admin
        if (!isAdmin) {
            const user = allUsers.find(u => String(u.id) === String(userId));
            sendRequestEmail(user?.name || 'Section Leader', reason);
        }

        renderContent();

        select.value = '';
        if (reasonInput) reasonInput.value = '';
        btn.disabled = false;
        btn.textContent = isAdmin ? 'Add absence' : 'Request Absence';

        if (onUpdateCallback) onUpdateCallback();

    } catch (error) {
        logger.error('Absence Add Failed', error);
        notify.error('Failed to add');
        btn.disabled = false;
        btn.textContent = isAdmin ? 'Add absence' : 'Request Absence';
    }
}

async function handleApprove(absenceId) {
    const badge = modalElement.querySelector(`.approve-btn[data-id="${absenceId}"]`)?.closest('.absence-row');
    if (badge) badge.style.opacity = '0.5';

    try {
        const response = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Status: 'approved' } })
        });

        if (!response.ok) throw new Error('Server error');

        notify.success('Absence approved');

        const abs = localAbsences.find(a => String(a.id) === String(absenceId));
        syncLeaderAbsence(absenceId, 'approved');
        if (abs) {
            abs.status = 'approved';
            // Send approval email to the section leader
            sendDecisionEmail(abs.userId, 'approved');
        }

        renderContent();
        if (onUpdateCallback) onUpdateCallback();

    } catch (error) {
        logger.error('Absence Approve Failed', error);
        notify.error('Failed to approve');
        if (badge) badge.style.opacity = '1';
    }
}

async function handleDeny(absenceId) {
    const badge = modalElement.querySelector(`.deny-btn[data-id="${absenceId}"]`)?.closest('.absence-row');
    if (badge) badge.style.opacity = '0.5';

    try {
        const abs = localAbsences.find(a => String(a.id) === String(absenceId));

        const response = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Status: 'denied' } })
        });

        if (!response.ok) throw new Error('Server error');

        notify.success('Request denied');

        syncLeaderAbsence(absenceId, 'denied');
        // Send denial email to the section leader
        if (abs) {
            abs.status = 'denied';
            sendDecisionEmail(abs.userId, 'denied');
        }

        renderContent();
        if (onUpdateCallback) onUpdateCallback();

    } catch (error) {
        logger.error('Absence Deny Failed', error);
        notify.error('Failed to deny');
        if (badge) badge.style.opacity = '1';
    }
}

async function handleRemove(absenceId) {
    const btn = document.querySelector(`.remove-absence-btn[data-id="${absenceId}"]`);
    const row = btn?.closest('.absence-row');
    if (row) row.style.opacity = '0.5';

    try {
        const response = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, {
            method: 'DELETE'
        });

        if (!response.ok) throw new Error('Server error');

        notify.success('Absence removed');

        localAbsences = localAbsences.filter(a => String(a.id) !== String(absenceId));
        renderContent();

        if (onUpdateCallback) onUpdateCallback();
        return true;

    } catch (error) {
        logger.error('Absence Delete Failed', error);
        notify.error('Failed to remove');
        if (row) row.style.opacity = '1';
        return false;
    }
}

// ============================================================
// ANWESENHEIT BEZAHLTER ENSEMBLE-MITGLIEDER (nur Admin)
// Nach der Messe abhaken, wer da war, und bestätigen — erst dann kommt die Zeile auf den
// Stundenzettel. Wer in der Messe Kantor ist, wird nur als Kantor bezahlt (keine Doppelzahlung).
// ============================================================

let attendanceData = null;
// Plätze mit Gage (EnsembleModal.js) direkt in den Tabs — nur für den obersten Admin (attendance.canEnsemble)
let ensEditor = null;
// Tabs (20.10.2026): Sänger (Ensemble, Section Leaders, zusätzliche Sänger, Abwesenheiten) / Instrumentalisten — gleiche Breite
let currentTab = 'vocal';
const TABS = [['vocal', '🎤', 'Singers'], ['instrumental', '🎺', 'Instrumentalists'], ['requests', '✉️', 'Requests']];

function applyTab() {
    const tabs = modalElement.querySelector('#absTabs');
    tabs.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === currentTab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    modalElement.querySelectorAll('#absAttendance .att-pane').forEach(p => { p.hidden = p.dataset.pane !== currentTab; });
    modalElement.dataset.tab = currentTab;
}

function setTabs(counts) {
    const tabs = modalElement.querySelector('#absTabs');
    if (!counts) { tabs.hidden = true; tabs.innerHTML = ''; modalElement.classList.remove('has-tabs'); delete modalElement.dataset.tab; return; }
    tabs.hidden = false;
    modalElement.classList.add('has-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.innerHTML = TABS.filter(([k]) => k in counts).map(([k, icon, label]) => `<button type="button" role="tab" class="att-tab" data-tab="${k}">
        <span class="att-tab-icon">${icon}</span>${label}<span class="att-tab-n">${counts[k]}</span></button>`).join('');
    applyTab();
}
let subsDraft = new Map();   // vertretene BenutzerID → Aushilfe (BenutzerID), noch nicht gespeichert
let subSearch = [];          // durchsuchbare Aushilfen-Auswahlen (Liste hängt am body → beim Neuzeichnen abbauen)

function destroySubSearch() {
    subSearch.forEach(s => { try { s.destroy(); } catch { /* schon weg */ } });
    subSearch = [];
}

/** Aushilfen-Auswahl durchsuchbar machen (wie die Hymnen im Service-Fenster). */
function makeSubSearchable(sel, placeholder = 'Search substitute…') {
    const ss = new SearchableSelect(sel, { placeholder });
    subSearch.push(ss);
    return ss;
}

// ---------------------------------------------------------------------------
// Anfragen an Zusatzsänger direkt im Anwesenheitsfenster (17.11.2026): wer angefragt ist, wer nicht kann,
// wer zugesagt hat. Gleiche Daten wie der 🎤-Knopf in der Liste (ServiceRequests, Role 'singer').
// „Yes" trägt die Person gleich als bestätigten Platz unter „Additional singers" ein.
// ---------------------------------------------------------------------------
const SREQ_API = '/api/service-requests.php';
const SREQ_STATUS = { asked: ['⏳', 'Asked, waiting for an answer'], declined: ['✗', 'Not available'], accepted: ['✓', 'Said yes'] };
const SREQ_ORDER = { accepted: 0, asked: 1, declined: 2 };
const VOICE_SHORT = { 1: 'S1', 2: 'S2', 3: 'A1', 4: 'A2', 5: 'T1', 6: 'T2', 7: 'B1', 8: 'B2' };
const VOICE_ROLE = { 1: 'Soprano', 2: 'Soprano', 3: 'Alto', 4: 'Alto', 5: 'Tenor', 6: 'Tenor', 7: 'Bass', 8: 'Bass' };
let singerReqs = new Map();   // BenutzerID → { status, via }
let singerUsers = null;       // aktive Benutzer (einmal je Seitenaufruf)

async function loadSingerRequests() {
    const serviceId = currentServiceId;
    const day = String(currentServiceData?.datum || '').slice(0, 10);
    const res = await fetch(`${SREQ_API}?action=list${day ? `&from=${encodeURIComponent(day)}` : ''}`, { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    if (serviceId !== currentServiceId) return;
    singerReqs = new Map((d.requests || [])
        .filter(r => String(r.DiensteID) === String(serviceId) && r.Role === 'singer')
        .map(r => [String(r.BenutzerID), { status: r.Status, via: r.RespondedVia }]));
    if (!singerUsers) {
        const list = await dataService.load('Benutzer').catch(() => []);
        singerUsers = (list || []).map(u => {
            const f = u.fields || u;
            const voice = Number(f.VoiceID) || 0;
            return {
                id: String(f.BenutzerID ?? u.id ?? f.id), name: `${f.Vorname || ''} ${f.Nachname || ''}`.trim(), last: f.Nachname || '',
                voice, active: isActive(f),
                // wie beim 🎤-Knopf: Kantoren und Aushilfen mit Stimme, ohne Section Leader
                cand: !roleIsSL(f) && (isKantor(f) || (isSubstitute(f) && voice >= 1 && voice <= 8)),
            };
        }).filter(u => u.active && u.name);
    }
}

function singerRequestsHtml() {
    const byId = (id) => singerUsers.find(u => u.id === id) || { id, name: `#${id}`, last: '', voice: 0 };
    const rows = [...singerReqs.entries()].map(([id, r]) => ({ id, r, u: byId(id) }))
        .sort((a, b) => (SREQ_ORDER[a.r.status] - SREQ_ORDER[b.r.status]) || a.u.last.localeCompare(b.u.last));
    const n = (st) => rows.filter(x => x.r.status === st).length;
    const free = singerUsers.filter(u => !singerReqs.has(u.id)).sort((a, b) => a.last.localeCompare(b.last));
    const opt = (u) => `<option value="${u.id}">${escapeHtml(u.name)}${VOICE_SHORT[u.voice] ? ` — ${VOICE_SHORT[u.voice]}` : ''}</option>`;
    const cands = free.filter(u => u.cand), rest = free.filter(u => !u.cand);
    return `<div class="att-section sreq-inline">
        <div class="abs-section-title" title="Who you asked to sing — the same list as the 🎤 button in the services list. “Yes” adds the singer as a confirmed seat above.">Requests
            ${rows.length ? `<span class="sreq-in-sum"><span class="sreq-y">✓ ${n('accepted')}</span> <span class="sreq-a">⏳ ${n('asked')}</span> <span class="sreq-d">✗ ${n('declined')}</span></span>` : ''}
            <button type="button" class="ens-icon sreq-mail" title="Send request emails (🎤)">✉</button></div>
        <div class="sreq-in-add"><select class="sreq-add-select"><option value="">+ Add someone you asked…</option>
            ${cands.length ? `<optgroup label="Cantors &amp; substitutes" data-badge="people">${cands.map(opt).join('')}</optgroup>` : ''}
            ${rest.length ? `<optgroup label="Everyone else" data-badge="people">${rest.map(opt).join('')}</optgroup>` : ''}</select></div>
        ${rows.length ? '' : '<div class="empty-message">Nobody asked yet.</div>'}
        <div class="sreq-in-list">
        ${rows.map(x => `<div class="sreq-in-row st-${x.r.status}" data-sreq="${x.id}">
            <span class="sreq-in-name"><span class="att-name-text">${escapeHtml(x.u.name)}</span>${VOICE_SHORT[x.u.voice] ? `<span class="att-voice">${VOICE_SHORT[x.u.voice]}</span>` : ''}${x.r.via === 'email' ? '<span class="sreq-via" title="Answered by email">✉</span>' : ''}</span>
            <span class="sreq-in-btns">${Object.entries(SREQ_STATUS).map(([st, [icon, label]]) =>
                `<button type="button" data-sreq-set="${st}" class="${x.r.status === st ? 'on' : ''}" title="${label}">${icon}</button>`).join('')}<button type="button" data-sreq-set="" class="sreq-del" title="Remove">&times;</button></span>
        </div>`).join('')}
        </div>
    </div>`;
}

async function setSingerRequest(uid, status) {
    try {
        const r = await fetch(SREQ_API, {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'set', serviceId: Number(currentServiceId), userId: Number(uid), role: 'singer', status: status || null }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    } catch (e) { notify.error(`Request not saved: ${e.message}`); return; }
    if (status) singerReqs.set(uid, { status, via: null }); else singerReqs.delete(uid);
    let added = false;
    if (status === 'accepted' && ensEditor?.addSeat) {
        const u = singerUsers.find(x => x.id === uid);
        added = ensEditor.addSeat({ section: 'vocal', role: VOICE_ROLE[u?.voice] || '', userId: Number(uid), status: 'confirmed' });
    }
    if (!added) renderAttendance();   // addSeat zeichnet selbst neu
    if (added) notify.success(`${singerUsers.find(x => x.id === uid)?.name || 'Singer'} added to Additional singers`);
    onUpdateCallback?.({ singerRequests: true });
}

function bindSingerRequests(box) {
    const el = box.querySelector('.sreq-inline');
    if (!el) return;
    el.querySelectorAll('[data-sreq-set]').forEach(b => b.addEventListener('click', (e) => {
        e.preventDefault();
        const uid = b.closest('[data-sreq]').dataset.sreq;
        const st = b.dataset.sreqSet;
        if (st && singerReqs.get(uid)?.status === st) return;
        setSingerRequest(uid, st);
    }));
    const sel = el.querySelector('.sreq-add-select');
    if (sel) {
        sel.addEventListener('change', () => { if (sel.value) setSingerRequest(sel.value, 'asked'); });
        makeSubSearchable(sel, 'Add someone you asked…');
    }
    el.querySelector('.sreq-mail')?.addEventListener('click', async () => {
        const { openSingerRequestsDialog } = await import('/modules/Services/SingerRequests.js');
        openSingerRequestsDialog(currentServiceData, {
            requests: new Map(singerReqs),
            onChange: async () => {
                try { await loadSingerRequests(); } catch (err) { logger.warn('[Absence] singer requests', err); }
                renderAttendance();
                onUpdateCallback?.({ singerRequests: true });
            },
        });
    });
}

async function loadAttendance() {
    const box = modalElement.querySelector('#absAttendance');
    destroySubSearch();
    box.hidden = true;
    box.innerHTML = '';
    modalElement.querySelector('#btnConfirmAttendance').hidden = true;
    modalElement.querySelector('#btnPrintMusicians').hidden = true;
    modalElement.querySelector('#absAttState').innerHTML = '';
    attendanceData = null;
    setTabs(null);
    if (!isAdmin) return;
    const serviceId = currentServiceId;
    try {
        const res = await fetch(`/api/timesheets.php?action=attendance&serviceId=${encodeURIComponent(serviceId)}`, { credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
        if (serviceId !== currentServiceId) return;   // Modal inzwischen für anderen Dienst geöffnet
        attendanceData = data;
        subsDraft = new Map((data.subs || []).map(x => [String(x.replaces), String(x.id)]));
        ensEditor = null;
        if (data.canEnsemble) {
            const ed = createEnsembleEditor({
                serviceId, isPast: () => (currentServiceData?.datum || '') <= parishToday(),
                rerender: () => renderAttendance(), onSaved: () => refreshExtras(),
            });
            try { await ed.load(); if (serviceId === currentServiceId) ensEditor = ed; }
            catch (e) { logger.warn('[Absence] ensemble not loaded', e); }
            if (serviceId !== currentServiceId) return;
        }
        if (data.withExtras) {
            try { await loadSingerRequests(); } catch (e) { logger.warn('[Absence] singer requests not loaded', e); }
            if (serviceId !== currentServiceId) return;
        }
        modalElement.querySelector('#btnPrintMusicians').hidden = !(data.canEnsemble && !data.ensembleLeader);
        renderAttendance();
    } catch (e) {
        logger.warn('[Absence] attendance not loaded', e);
    }
}

/** Zähler „x of y present" + Zeilenfarbe live nachführen; eine Aushilfe füllt den Platz der vertretenen Person. */
function updateAttendanceSummary() {
    const box = modalElement.querySelector('#absAttendance');
    box.querySelectorAll('input[data-uid]').forEach(i => i.closest('.att-row')?.classList.toggle('is-present', i.checked));
    // Je Abschnitt eigener Zähler; wer abwesend gemeldet ist, zählt nicht mit (außer eine Aushilfe springt ein)
    box.querySelectorAll('.att-section').forEach(sec => {
        const boxes = [...sec.querySelectorAll('input[data-uid]')];
        const expected = boxes.filter(i => !i.dataset.absent || subsDraft.has(i.dataset.uid));
        const filled = boxes.filter(i => i.checked || subsDraft.has(i.dataset.uid)).length;
        const el = sec.querySelector('.att-summary');
        if (el) el.textContent = `${filled} / ${expected.length} present`;
    });
}

/** Auswahl der Aushilfen: wer den Chor in der Notiz nennt, oben. */
function substituteOptions(selectedId) {
    const cands = attendanceData?.candidates || [];
    const opt = c => `<option value="${c.id}" ${String(c.id) === String(selectedId) ? 'selected' : ''} title="${escapeHtml(c.notes || '')}">${escapeHtml(c.name)}</option>`;
    const top = cands.filter(c => c.match), rest = cands.filter(c => !c.match);
    return '<option value="">– Choose substitute –</option>'
        + (top.length ? `<optgroup label="For this group" data-badge="people">${top.map(opt).join('')}</optgroup>` : '')
        + (rest.length ? `<optgroup label="${top.length ? 'Other substitutes' : 'Substitutes'}" data-badge="people">${rest.map(opt).join('')}</optgroup>` : '');
}

function renderAttendance() {
    const box = modalElement.querySelector('#absAttendance');
    const btn = modalElement.querySelector('#btnConfirmAttendance');
    const stateEl = modalElement.querySelector('#absAttState');
    const people = attendanceData?.people || [];
    const leaders = attendanceData?.sectionLeaders || [];
    const extras = attendanceData?.extras || [];
    const withExtras = !!attendanceData?.withExtras;
    if (!people.length && !leaders.length && !withExtras) { box.hidden = true; btn.hidden = true; stateEl.innerHTML = ''; setTabs(null); return; }
    const confirmed = !!attendanceData.confirmedAt;
    const saved = !!attendanceData.drafted;   // Entwurf schon gespeichert (vor der Bestätigung)
    const future = (currentServiceData?.datum || '') > parishToday();
    const hasCands = (attendanceData.candidates || []).length > 0;
    stateEl.className = `att-state ${confirmed ? 'att-state--ok' : 'att-state--open'}`;
    stateEl.innerHTML = confirmed
        ? `✓ Confirmed ${escapeHtml(formatDay(String(attendanceData.confirmedAt).slice(0, 10), { month: 'short', day: 'numeric' }))}${attendanceData.confirmedBy ? ` by ${escapeHtml(String(attendanceData.confirmedBy).split('@')[0])}` : ''}`
        : saved ? (future ? 'Saved · confirm after the service' : 'Saved · not confirmed yet')
            : (future ? 'Check after the service' : 'Not confirmed yet');
    // Noch nicht gespeicherte Haken beim Neuzeichnen (z. B. nach Wahl einer Aushilfe) behalten
    const drafted = new Map([...box.querySelectorAll('input.att-check')].map(i => [i.dataset.uid, i.checked]));
    destroySubSearch();
    const subName = id => (attendanceData.candidates || []).find(c => String(c.id) === String(id))?.name
        || (attendanceData.subs || []).find(x => String(x.id) === String(id))?.name || '';

    /** Eine Karte mit Haken (Ensemble-Mitglied oder Section Leader). Aushilfe über das kleine ⇄ in der Karte (seit 20.10.2026
     *  keine Zeile „+ Substitute…“ mehr unter jeder Person); die Auswahl klappt erst beim Klick darunter auf. */
    const row = ({ uid, name, meta, voice = '', tags = '', checked, locked = false, lockLabel = '', absent = false, leader = false, actions = '', allowSub = true }) => {
        const sub = subsDraft.get(uid);
        const control = locked
            ? `<span class="att-lock" title="${escapeHtml(lockLabel)}">${escapeHtml(lockLabel)}</span><input type="checkbox" data-uid="${uid}" checked disabled hidden>`
            : `<input type="checkbox" class="att-check" data-uid="${uid}"${absent ? ' data-absent="1"' : ''}${leader ? ' data-leader="1"' : ''} ${checked && !sub && !absent ? 'checked' : ''} ${sub || absent ? 'disabled' : ''}>`;
        const subLine = !allowSub || locked || (!hasCands && !sub) ? ''
            : sub
                ? `<div class="att-sub is-set">
                       <span class="att-sub-arrow">↳</span><span class="abs-avatar">${escapeHtml(initials(subName(sub)))}</span>
                       <select class="att-sub-select" data-replaces="${uid}">${substituteOptions(sub)}</select>
                       <button type="button" class="att-sub-clear" data-replaces="${uid}" title="Remove substitute">&times;</button>
                   </div>`
                : `<div class="att-sub" data-sub-slot="${uid}" hidden></div>`;
        const subBtn = !allowSub || locked || sub || !hasCands ? ''
            : `<button type="button" class="att-sub-btn${absent ? ' is-needed' : ''}" data-replaces="${uid}" title="Add a substitute">⇄</button>`;
        return `<div class="att-item${sub ? ' is-replaced' : ''}${absent ? ' is-absent' : ''}">
            <label class="att-row${locked ? ' is-cantor' : ''}">
                <span class="abs-avatar">${escapeHtml(initials(name))}</span>
                <span class="att-main">
                    <span class="att-name"><span class="att-name-text">${escapeHtml(name)}</span>${voice ? `<span class="att-voice">${escapeHtml(voice)}</span>` : ''}${sub ? '<span class="abs-tag">Replaced</span>' : ''}${tags}</span>
                    ${meta ? `<span class="att-pay" title="${escapeHtml(meta)}">${escapeHtml(meta)}</span>` : ''}
                </span>
                ${actions}
                ${subBtn}
                ${control}
            </label>
            ${subLine}
        </div>`;
    };

    const personRow = (p) => {
        const uid = String(p.id);
        // Stamm-Kantor: normal abhaken — beim Bestätigen wird er (bzw. seine Aushilfe) Kantor der Messe.
        // Andere, die im Plan als Kantor stehen, sind fest (bezahlt als Kantor).
        const locked = p.isCantor && !p.isStandardCantor;
        return row({
            uid, name: p.name, locked, lockLabel: 'Cantor',
            meta: locked ? 'Cantor at this service – paid as cantor'
                : p.isStandardCantor ? p.payLabel : [p.role, p.payLabel].filter(Boolean).join(' · '),
            // Choir Scholars (z. B. Theresa Sacher) stehen wie die Section Leader zunächst auf anwesend (17.11.2026)
            checked: drafted.has(uid) ? drafted.get(uid) : (p.present || (!confirmed && !saved && ((p.isStandardCantor && p.isCantor) || /scholar/i.test(p.role || '')))),
        });
    };

    // Section Leaders: abwesend gemeldet (genehmigt) → ausgegraut; Antrag offen → hier genehmigen/ablehnen
    const leadersHtml = leaders.map(l => {
        const uid = String(l.id);
        const st = l.absence?.status || '';
        const absent = st === 'approved';
        const pending = st === 'pending';
        const reason = l.absence?.reason ? ` — ${l.absence.reason}` : '';
        const tags = absent ? '<span class="abs-tag abs-tag--absent">Absent</span>'
            : pending ? '<span class="abs-tag abs-tag--pending">Requested</span>' : '';
        const actions = pending ? `<span class="att-decide">
                <button type="button" class="absence-action-btn approve-btn" data-absence="${l.absence.id}" title="Approve absence">&#10003;</button>
                <button type="button" class="absence-action-btn deny-btn" data-absence="${l.absence.id}" title="Deny absence">&#10007;</button></span>`
            : absent ? `<button type="button" class="att-undo-absence" data-absence="${l.absence.id}" data-uid="${uid}" title="Remove absence">&times;</button>` : '';
        return row({
            uid, name: l.name, voice: l.voice, tags, actions, absent, leader: true,
            meta: absent || pending ? `absence${reason}` : '',
            checked: drafted.has(uid) ? drafted.get(uid) : (l.present || (!confirmed && !pending && !saved)),
        });
    }).join('');

    const inSec = (x, k) => (x.section === 'instrumental' ? 'instrumental' : 'vocal') === k;
    const peopleBlock = (k, hint) => {
        const list = people.filter(p => inSec(p, k));
        return list.length ? `
        <div class="att-section">
            <div class="abs-section-title" title="${hint} — tick who was there">${k === 'vocal' ? 'Ensemble' : 'Ensemble instrumentalists'}
                <span class="att-summary"></span></div>
            <div class="att-list att-grid">${list.map(personRow).join('')}</div>
        </div>` : '';
    };
    const leadersBlock = leaders.length ? `
        <div class="att-section">
            <div class="abs-section-title" title="Tick who sang">Section Leaders
                <span class="att-summary"></span></div>
            <div class="att-list att-grid">${leadersHtml}</div>
        </div>` : '';
    // Zusätzliche Sänger/Musiker: Plätze mit Gage (oberster Admin) oder die einfache Liste
    const extraBlock = (k) => !withExtras ? ''
        : ensEditor ? ensEditor.sectionHtml(k, { confirmed, drafted, extras })
        : extrasHtml(extras.filter(x => inSec(x, k)), confirmed, drafted, k);
    const extraCount = (k) => (!withExtras ? 0 : ensEditor ? ensEditor.count(k) : extras.filter(x => inSec(x, k)).length);
    const reqBlock = withExtras && singerUsers ? singerRequestsHtml() : '';
    const vocalHtml = peopleBlock('vocal', 'Paid ensemble members') + leadersBlock + extraBlock('vocal');
    const instrHtml = peopleBlock('instrumental', 'Paid ensemble instrumentalists') + extraBlock('instrumental');
    // Tabs, sobald es Instrumentalisten geben kann (Zusatzmusiker) oder Ensemble-Mitglieder mit Instrument
    const tabbed = withExtras || people.some(p => inSec(p, 'instrumental'));
    box.innerHTML = tabbed
        ? `<div class="att-pane" data-pane="vocal">${vocalHtml || '<div class="empty-message">No singers at this service.</div>'}</div>
           <div class="att-pane" data-pane="instrumental">${instrHtml || '<div class="empty-message">No instrumentalists at this service.</div>'}</div>
           ${reqBlock ? `<div class="att-pane" data-pane="requests">${reqBlock}</div>` : ''}`
        : vocalHtml;
    setTabs(tabbed ? {
        vocal: people.filter(p => inSec(p, 'vocal')).length + leaders.length + extraCount('vocal'),
        instrumental: people.filter(p => inSec(p, 'instrumental')).length + extraCount('instrumental'),
        ...(reqBlock ? { requests: singerReqs.size } : {}),
    } : null);
    box.hidden = false;
    box.querySelectorAll('input[data-uid]').forEach(i => i.addEventListener('change', () => {
        updateAttendanceSummary();
        if (i.dataset.leader && !i.checked && !confirmed) markLeaderAbsent(i.dataset.uid);
        else saveDraft();
    }));
    box.querySelectorAll('.att-undo-absence').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault(); e.stopPropagation();
        b.disabled = true;
        if (!(await handleRemove(b.dataset.absence))) { b.disabled = false; return; }
        const l = leaders.find(x => String(x.id) === b.dataset.uid);
        if (l) l.absence = null;
        renderAttendance();
        const cb = box.querySelector(`input.att-check[data-uid="${b.dataset.uid}"]`);
        if (cb) { cb.checked = true; updateAttendanceSummary(); }
        saveDraft();
    }));
    box.querySelectorAll('.att-sub-btn').forEach(b => b.addEventListener('click', (e) => {
        // ⇄ in der Karte: Auswahl darunter aufklappen (Klick soll den Haken nicht umschalten)
        e.preventDefault(); e.stopPropagation();
        const slot = box.querySelector(`[data-sub-slot="${b.dataset.replaces}"]`);
        if (!slot) return;
        b.hidden = true;
        slot.hidden = false;
        slot.innerHTML = `<span class="att-sub-arrow">↳</span>
            <select class="att-sub-select" data-replaces="${b.dataset.replaces}">${substituteOptions('')}</select>`;
        const sel = slot.querySelector('.att-sub-select');
        sel.addEventListener('change', onSubChange);
        makeSubSearchable(sel).searchInput?.focus();   // gleich tippen können
    }));
    box.querySelectorAll('.att-sub-select').forEach(sel => {
        sel.addEventListener('change', onSubChange);
        makeSubSearchable(sel);
    });
    box.querySelectorAll('.att-sub-clear').forEach(b => b.addEventListener('click', () => {
        subsDraft.delete(b.dataset.replaces);
        renderAttendance();
        saveDraft();
    }));
    box.querySelectorAll('.att-decide button').forEach(b => b.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        const id = b.dataset.absence;
        if (b.classList.contains('approve-btn')) handleApprove(id); else handleDeny(id);
    }));
    if (withExtras) { if (ensEditor) ensEditor.bind(box, makeSubSearchable); else bindExtras(box); }
    bindSingerRequests(box);
    updateAttendanceSummary();
    btn.textContent = confirmed ? 'Save changes' : 'Confirm attendance';
    btn.disabled = false;
    // Vor der Messe gibt es nichts zu bestätigen — Änderungen speichern sich selbst
    btn.hidden = (!people.length && !leaders.length && !extras.length) || (future && !confirmed);
    if (btn.hidden) stateEl.innerHTML = '';
}

/** Section Leader vor der Bestätigung abgehakt → genehmigte Abwesenheit (zählt im „absent"-Chip und für die Stundenzettel). */
async function markLeaderAbsent(uid) {
    const l = (attendanceData?.sectionLeaders || []).find(x => String(x.id) === String(uid));
    if (!l || l.absence?.status === 'approved') return;
    try {
        let id;
        if (l.absence?.id) {   // abgelehnter Antrag → wieder auf genehmigt
            const res = await fetch(`/api/db-proxy.php?table=Absences&id=${l.absence.id}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { Status: 'approved' } })
            });
            if (!res.ok) throw new Error('Server error');
            id = l.absence.id;
        } else {
            const res = await fetch('/api/db-proxy.php?table=Absences', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { BenutzerID: Number(uid), DiensteID: Number(currentServiceId), Status: 'approved' } })
            });
            if (!res.ok) throw new Error('Server error');
            const rec = (await res.json()).data || {};
            id = rec.id || rec.AbsencesID;
        }
        l.absence = { id: Number(id), status: 'approved', reason: l.absence?.reason || '' };
        localAbsences = localAbsences.filter(a => String(a.userId) !== String(uid));
        localAbsences.push({ id: String(id), userId: String(uid), serviceId: String(currentServiceId), status: 'approved', reason: l.absence.reason });
        notify.success(`${l.name} marked absent`);
        renderAttendance();
        saveDraft();
        if (onUpdateCallback) onUpdateCallback();
    } catch (e) {
        logger.error('[Absence] mark absent failed', e);
        notify.error('Could not mark absent');
        saveDraft();   // Haken-Stand trotzdem behalten
    }
}

/** Genehmigt/abgelehnt im Fenster → Section-Leader-Zeile nachziehen, ohne Haken zu verlieren. */
function syncLeaderAbsence(absenceId, status) {
    const l = (attendanceData?.sectionLeaders || []).find(x => String(x.absence?.id) === String(absenceId));
    if (!l) return;
    l.absence.status = status;
    renderAttendance();
}

// ── Zusätzliche Musiker (Hochzeit/Beerdigung): vorab planen, nach dem Termin abhaken ──
const MUSICIAN_ROLES = ['Violin', 'Viola', 'Cello', 'Trumpet', 'Trombone', 'Horn', 'Tuba', 'Timpani', 'Flute', 'Oboe', 'Clarinet', 'Harp', 'Piano', 'Organ', 'Guitar', 'String Quartet'];
const SINGER_ROLES = ['Cantor', 'Soprano', 'Mezzo-soprano', 'Alto', 'Tenor', 'Baritone', 'Bass', 'Soloist'];

/** Zusätzliche Sänger bzw. Musiker eines Tabs (section 'vocal' | 'instrumental'). */
function extrasHtml(extras, confirmed, drafted, section = 'instrumental') {
    const vocal = section === 'vocal';
    const cands = (attendanceData.musicianCandidates || []).filter(c => !(attendanceData.extras || []).some(x => x.id === c.id));
    const opt = c => `<option value="${c.id}" data-instrument="${escapeHtml(c.instrument || '')}" title="${escapeHtml(c.notes || '')}">${escapeHtml(c.name)}${c.instrument ? ` — ${escapeHtml(c.instrument)}` : ''}</option>`;
    const musos = cands.filter(c => c.musician), rest = cands.filter(c => !c.musician);
    return `<div class="att-extras-block" data-sec="${section}">
        <div class="abs-section-title att-extras-title">${vocal ? 'Additional singers' : 'Additional musicians'} <span class="abs-hint" title="With a payroll profile they are paid (Mass/rehearsal: ensemble rate, wedding/funeral: their rate); without one they are volunteers. A fee under Ensemble &amp; fees replaces the rate.">paid via their pay method · otherwise volunteer</span></div>
        <div class="att-list">
            ${extras.length ? extras.map(x => {
                const uid = String(x.id);
                const checked = drafted.has(uid) ? drafted.get(uid) : (x.present || !confirmed);
                return `<div class="att-item"><label class="att-row">
                    <span class="abs-avatar">${escapeHtml(initials(x.name))}</span>
                    <span class="att-main"><span class="att-name">${escapeHtml(x.name)}</span>
                        <span class="att-pay">${escapeHtml(x.role || 'Musician')} · ${feeOf(x.id) != null ? `Fee ${money(feeOf(x.id))}` : x.paid ? 'Paid (payroll)' : 'Volunteer'}</span></span>
                    <button type="button" class="att-extra-remove" data-uid="${uid}" title="Remove from this service">&times;</button>
                    <input type="checkbox" class="att-check" data-uid="${uid}" ${checked ? 'checked' : ''}>
                </label></div>`;
            }).join('') : `<div class="empty-message">No additional ${vocal ? 'singers' : 'musicians'} yet.</div>`}
        </div>
        <div class="att-extra-add">
            <select class="att-extra-person">
                <option value="">– Add person –</option>
                ${musos.length ? `<optgroup label="Cantors, organists & substitutes" data-badge="people">${musos.map(opt).join('')}</optgroup>` : ''}
                ${rest.length ? `<optgroup label="Everyone else" data-badge="people">${rest.map(opt).join('')}</optgroup>` : ''}
            </select>
            <input type="text" class="form-control att-extra-role" list="attExtraRoles-${section}" placeholder="${vocal ? 'Voice (Soprano, Tenor …)' : 'Instrument (Violin, Trumpet …)'}" maxlength="60">
            <datalist id="attExtraRoles-${section}">${(vocal ? SINGER_ROLES : MUSICIAN_ROLES).map(r => `<option value="${r}">`).join('')}</datalist>
            <button type="button" class="btn btn-secondary att-extra-btn">Add</button>
        </div></div>`;
}

// ── Ensemble & fees (20.10.2026): Besetzung mit Gage je Einsatz im eigenen Fenster (EnsembleModal.js) ──
const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const feeOf = (uid) => { const f = attendanceData?.ensemble?.fees?.[uid]; return f == null ? null : f; };

/** Nach dem Speichern der Plätze: Zusatzmusiker (Anwesenheit) still nachladen — ohne Neuzeichnen, damit Tippen nicht stört. */
async function refreshExtras() {
    const serviceId = currentServiceId;
    try {
        const res = await fetch(`/api/timesheets.php?action=attendance&serviceId=${encodeURIComponent(serviceId)}`, { credentials: 'same-origin' });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || d.success === false || serviceId !== currentServiceId || !attendanceData) return;
        attendanceData.extras = d.extras || [];
        attendanceData.ensemble = d.ensemble;
        if (onUpdateCallback) onUpdateCallback({ musicians: attendanceData.extras.map(x => ({ id: x.id, name: x.name, role: x.role })) });
    } catch (e) { logger.warn('[Absence] extras refresh failed', e); }
}

function bindExtras(box) {
    box.querySelectorAll('.att-extras-block').forEach(bindExtrasBlock);
}

/** „Add" eines Tabs: Person + Rolle; bei Sängern ohne Rolle → „Singer" (damit sie im Sänger-Tab bleiben). */
function bindExtrasBlock(box) {
    const vocal = box.dataset.sec === 'vocal';
    const sel = box.querySelector('.att-extra-person');
    // Instrument aus dem Profil vorschlagen (tsGuessInstrument) — überschreibbar; eigene Eingaben bleiben stehen
    const roleInp = box.querySelector('.att-extra-role');
    sel?.addEventListener('change', () => {
        let instr = sel.selectedOptions[0]?.dataset.instrument || '';
        if (vocal && !/cantor/i.test(instr)) instr = '';   // Sänger-Tab: kein Instrument als Rolle vorschlagen
        if (roleInp && (!roleInp.value.trim() || roleInp.dataset.auto === '1')) { roleInp.value = instr; roleInp.dataset.auto = instr ? '1' : ''; }
    });
    roleInp?.addEventListener('input', () => { roleInp.dataset.auto = ''; });
    if (sel) makeSubSearchable(sel, 'Search person…');
    box.querySelector('.att-extra-btn')?.addEventListener('click', async () => {
        const userId = Number(sel?.value || 0);
        const role = box.querySelector('.att-extra-role')?.value.trim() || (vocal ? 'Singer' : '');
        if (!userId) { notify.warning('Choose a person first'); return; }
        await musicianRequest({ action: 'musician_save', serviceId: Number(currentServiceId), userId, role });
    });
    box.querySelectorAll('.att-extra-remove').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault(); e.stopPropagation();
        await musicianRequest({ action: 'musician_remove', serviceId: Number(currentServiceId), userId: Number(b.dataset.uid) });
    }));
}

async function musicianRequest(body) {
    try {
        const res = await fetch('/api/timesheets.php', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
            body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
        attendanceData = data;
        renderAttendance();
        if (onUpdateCallback) onUpdateCallback({ musicians: (data.extras || []).map(x => ({ id: x.id, name: x.name, role: x.role })) });
    } catch (e) {
        logger.error('[Absence] musician update failed', e);
        notify.error(e.message || 'Could not update musicians');
    }
}

function onSubChange(e) {
    const rep = e.target.dataset.replaces;
    if (e.target.value) subsDraft.set(rep, e.target.value); else subsDraft.delete(rep);
    renderAttendance();
    saveDraft();
}

/** Aktuelle Haken + Aushilfen (ohne gesperrte/ausgegraute Zeilen). */
function collectAttendance() {
    const box = modalElement.querySelector('#absAttendance');
    return {
        present: [...box.querySelectorAll('input[data-uid]:checked:not(:disabled)')].map(i => Number(i.dataset.uid)),
        subs: [...subsDraft].map(([replaces, id]) => ({ id: Number(id), replaces: Number(replaces) })),
    };
}

/**
 * Noch nicht bestätigt → jede Änderung sofort als Entwurf speichern (ohne Bestätigung, ohne Stundenzettel),
 * damit z. B. eine Aushilfe für Sonntag beim Schließen nicht verloren geht. Bestätigt → nur per „Save changes".
 */
let draftChain = Promise.resolve();
function saveDraft() {
    if (!attendanceData || attendanceData.confirmedAt) return;
    const serviceId = currentServiceId;
    const payload = { action: 'attendance_save', draft: true, serviceId: Number(serviceId), ...collectAttendance() };
    draftChain = draftChain.then(async () => {
        try {
            await ensEditor?.flush();   // neue Zusage erst speichern, sonst kennt der Server den Haken nicht
            const res = await fetch('/api/timesheets.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
                body: JSON.stringify(payload)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
            if (serviceId !== currentServiceId || !attendanceData) return;
            attendanceData.drafted = !!data.drafted;
            attendanceData.subs = data.subs || [];
            const stateEl = modalElement.querySelector('#absAttState');
            if (!attendanceData.confirmedAt && stateEl) {
                const future = (currentServiceData?.datum || '') > parishToday();
                stateEl.textContent = future ? 'Saved · confirm after the service' : 'Saved · not confirmed yet';
            }
        } catch (e) {
            logger.error('[Absence] attendance draft failed', e);
            notify.error('Could not save change');
        }
    });
}

async function saveAttendance() {
    const box = modalElement.querySelector('#absAttendance');
    const btn = modalElement.querySelector('#btnConfirmAttendance');
    const { present, subs } = collectAttendance();
    btn.disabled = true;
    await ensEditor?.flush();   // Plätze (Zusagen, Gagen) zuerst
    await draftChain;   // laufenden Entwurf erst fertig speichern
    try {
        const res = await fetch('/api/timesheets.php', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
            body: JSON.stringify({ action: 'attendance_save', serviceId: Number(currentServiceId), present, subs })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
        attendanceData = data;
        subsDraft = new Map((data.subs || []).map(x => [String(x.replaces), String(x.id)]));
        box.innerHTML = '';   // ab jetzt gilt der gespeicherte Stand
        if (currentServiceData) currentServiceData.attendanceConfirmed = true;
        notify.success('Attendance confirmed');
        renderAttendance();
        if (onUpdateCallback) onUpdateCallback({ cantorId: data.cantorId ?? null });
    } catch (e) {
        logger.error('[Absence] attendance save failed', e);
        notify.error('Could not save attendance');
        btn.disabled = false;
    }
}

// ============================================================
// EMAIL NOTIFICATIONS
// ============================================================

function formatServiceInfo() {
    if (!currentServiceData) return { serviceDate: '', serviceTime: '', feastName: '' };

    const datum = currentServiceData.datum || '';
    let serviceDate = datum;
    if (datum) {
        serviceDate = formatDay(String(datum).slice(0, 10), 'full') || datum;
    }

    const zeit = currentServiceData.uhrzeit || '';
    const serviceTime = formatClock(zeit) || zeit;

    return {
        serviceDate,
        serviceTime,
        feastName: currentServiceData.feast || 'Service'
    };
}

/**
 * Section Leader requested absence → email to admin
 */
async function sendRequestEmail(userName, reason) {
    try {
        const webhookUrl = getWebhookUrl();
        if (!webhookUrl) return;

        const { serviceDate, serviceTime, feastName } = formatServiceInfo();

        const subject = `Absence Request: ${userName} — ${feastName} (${serviceDate})`;
        const body = `
            <p><strong>${escapeHtml(userName)}</strong> has requested an absence for:</p>
            <ul>
                <li><strong>Service:</strong> ${escapeHtml(feastName)}</li>
                <li><strong>Date:</strong> ${escapeHtml(serviceDate)}</li>
                <li><strong>Time:</strong> ${escapeHtml(serviceTime)}</li>
                <li><strong>Reason:</strong> ${escapeHtml(reason)}</li>
            </ul>
            <p>Please log in to approve or deny this request.</p>
        `;

        // Admin email
        const adminEmail = configService.get('admin_email');

        await fetch('/api/mail-send.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                kantorEmails: [adminEmail],
                kantorEmail: adminEmail,
                emailSubject: subject,
                emailBodyHtml: body,
                emailBodyText: `${userName} requests absence for ${feastName} on ${serviceDate} at ${serviceTime}. Reason: ${reason}`,
                StatusHook: 'OnlyMail'
            })
        });

        logger.info('Absence request email sent to admin');
    } catch (error) {
        logger.error('Failed to send request email', error);
        // Don't show error to user - the request itself was saved
    }
}

/**
 * Admin approved/denied → email to section leader
 */
async function sendDecisionEmail(userId, decision) {
    try {
        const webhookUrl = getWebhookUrl();
        if (!webhookUrl) return;

        // Find user's email
        const users = await dataService.load('Benutzer');
        const user = (users || []).find(u => String(u.BenutzerID || u.id) === String(userId));
        const email = user?.Email;
        if (!email) {
            logger.warn('No email found for user', userId);
            return;
        }

        const userName = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Section Leader';
        const { serviceDate, serviceTime, feastName } = formatServiceInfo();

        const isApproved = decision === 'approved';
        const subject = `Absence ${isApproved ? 'Approved' : 'Denied'}: ${feastName} (${serviceDate})`;
        const statusText = isApproved ? 'approved' : 'denied';
        const body = `
            <p>Dear ${escapeHtml(userName)},</p>
            <p>Your absence request has been <strong>${statusText}</strong> for:</p>
            <ul>
                <li><strong>Service:</strong> ${escapeHtml(feastName)}</li>
                <li><strong>Date:</strong> ${escapeHtml(serviceDate)}</li>
                <li><strong>Time:</strong> ${escapeHtml(serviceTime)}</li>
            </ul>
            ${isApproved ? '<p>You are excused from this service.</p>' : '<p>Please plan to attend this service as scheduled.</p>'}
        `;

        await fetch('/api/mail-send.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                kantorEmails: [email],
                kantorEmail: email,
                emailSubject: subject,
                emailBodyHtml: body,
                emailBodyText: `Your absence request for ${feastName} on ${serviceDate} has been ${statusText}.`,
                StatusHook: 'OnlyMail'
            })
        });

        logger.info(`Absence ${statusText} email sent to ${email}`);
    } catch (error) {
        logger.error('Failed to send decision email', error);
    }
}
