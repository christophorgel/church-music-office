/**
 * /modules/AbsencesChoir/AbsencesChoir.js
 * Choir Absence Management
 *
 * 4 States: Present (green) / Pending (orange) / Absent (red) / Denied (gray)
 * - Section Leaders click Present → creates pending request
 * - Section Leaders click Pending → cancels request
 * - Section Leaders click Denied → re-requests with new reason
 * - Only Admin can toggle approved absences
 */

import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { $, escapeHtml } from '/src/core/utils.js';
import { formatClock, formatDay, parishToday, weekdayName, addDays, dayParts, prevWeekday } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';
import { getTypeName, getTypeCssClass } from '/src/core/service-types.js';
import { isSectionLeader, isChoirMember, isActive } from '/src/core/user-roles.js';
import { getChoirIdsForService } from '/src/core/service-choirs.js';
import { CHOIR_NAME_CHURCH } from '/src/core/warmup-rules.js';
import { corpusChristiISO } from '/src/core/choir-season.js';

let selectedMemberId = null;
let isAdmin = false;
let pickerMode = false;   // true = Namens-Kacheln aktiv (Admin/Shared); steuert Back-Button
let selectedMemberName = '';

export default async function init() {
    try {
        const permissions = authService.getPermissions();
        isAdmin = permissions.Admin === true;

        const [users] = await Promise.all([
            dataService.load('Benutzer'),
            dataService.load('Absences', true),
            dataService.load('ChoirMembers'),
            dataService.load('Choirs'),
        ]);

        const currentUserData = authService.getUser();
        let currentUser = null;

        if (currentUserData && users) {
            const email = (currentUserData.email || currentUserData.benutzername || '').toLowerCase();
            currentUser = users.find(u => {
                const uEmail = (u.Email || u.Benutzername || '').toLowerCase();
                return uEmail === email;
            });
        }

        setupDropdown(users, currentUser);

        // Admin: show pending requests panel
        if (isAdmin) {
            renderPendingRequests();
        }

    } catch (error) {
        logger.error('[AbsencesChoir] Init failed', error);
    }
}

function setupDropdown(users, currentUser) {
    const grid = $('#memberGrid');
    if (!grid) return;

    // Non-admin: kein Picker, eigener Name ist gesetzt
    if (!isAdmin && currentUser?.BenutzerID) {
        const cu = currentUser.fields || currentUser;
        const userName = `${cu.Vorname || ''} ${cu.Nachname || ''}`.trim() || 'you';
        const toolbarCard = grid.closest('.toolbar-card');
        if (toolbarCard) {
            toolbarCard.innerHTML = `<div class="member-name-label">Absences for <strong>${escapeHtml(userName)}</strong></div>`;
        }
        selectedMemberId = String(currentUser.BenutzerID);
        updateView();
        return;
    }

    // Große, tippbare Namens-Kacheln (seniorenfreundlich) statt Dropdown
    pickerMode = true;

    // Nur echte Church-Choir-Mitglieder (via ChoirMembers, aktiv) — nicht das generische Chor-Flag
    const churchChoir = (dataService.get('Choirs') || []).find(c => (c.Name || c.fields?.Name) === CHOIR_NAME_CHURCH);
    const churchChoirId = churchChoir ? String(churchChoir.id ?? churchChoir.fields?.id) : null;
    const memberIds = new Set(
        (dataService.get('ChoirMembers') || [])
            .filter(m => String(m.ChoirID) === churchChoirId && m.Active !== false && m.Active !== 0 && m.Active !== '0')
            .map(m => String(m.BenutzerID))
    );

    const members = (users || [])
        .filter(u => memberIds.has(String(u.BenutzerID || u.id)) && isActive(u))
        .sort((a, b) => (a.Nachname || '').localeCompare(b.Nachname || ''));

    grid.innerHTML = members.length
        ? members.map(u => {
            const id = u.BenutzerID || u.id;
            const name = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'N/A';
            return `<button type="button" class="member-tile" data-id="${id}">${escapeHtml(name)}</button>`;
        }).join('')
        : '<p class="member-grid-empty">No members found.</p>';

    grid.addEventListener('click', (e) => {
        const tile = e.target.closest('.member-tile');
        if (!tile) return;
        selectedMemberId = tile.dataset.id;
        selectedMemberName = tile.textContent.trim();
        updateView();
    });

    // Zurück zu den Namen
    $('#absBackBtn')?.addEventListener('click', () => {
        selectedMemberId = null;
        updateView();
    });
}

function updateView() {
    const prompt = $('#selectionPrompt');
    const container = $('#eventCardsContainer');
    const pickerCard = $('#memberGrid')?.closest('.toolbar-card');
    const backBar = $('#absBackBar');

    if (selectedMemberId) {
        // Schritt 2: Namen ausblenden, Abwesenheitsliste + Back-Button zeigen
        if (prompt) prompt.style.display = 'none';
        if (pickerMode) {
            if (pickerCard) pickerCard.style.display = 'none';
            if (backBar) backBar.style.display = 'flex';
            const nameEl = $('#absSelectedName');
            if (nameEl) nameEl.textContent = selectedMemberName || '';
        }
        renderEventCards();
    } else {
        // Schritt 1: nur die Namens-Kacheln
        if (pickerCard) pickerCard.style.display = '';
        if (backBar) backBar.style.display = 'none';
        if (prompt) prompt.style.display = pickerMode ? 'none' : 'flex';
        if (container) container.innerHTML = '';
    }
}

// ============================================================
// HELPER: Week calculation (Saturday start)
// ============================================================

// Samstag, mit dem die Woche beginnt ('YYYY-MM-DD')
function getWeekStart(dateStr) {
    return prevWeekday(String(dateStr).slice(0, 10), 6);
}

function formatWeekRange(weekStart) {
    const weekEnd = addDays(weekStart, 6);

    const startDay = dayParts(weekStart).date;
    const endDay = dayParts(weekEnd).date;
    const startMonth = formatDay(weekStart, { month: 'short' });
    const endMonth = formatDay(weekEnd, { month: 'short' });

    if (startMonth === endMonth) {
        return `${startMonth} ${startDay} - ${endDay}`;
    }
    return `${startMonth} ${startDay} - ${endMonth} ${endDay}`;
}

function toISODate(day) {
    return day;
}

// ============================================================
// RENDER
// ============================================================

async function renderEventCards() {
    const container = $('#eventCardsContainer');
    if (!container) return;

    try {
        const data = await dataService.loadMultiple(['Dienste', 'Benutzer', 'ServiceChoirs', 'Choirs']);
        const dienste = data.Dienste || [];
        const users = data.Benutzer || [];
        const absences = dataService.get('Absences') || [];

        // Church-Choir-ID ermitteln (nur dessen Messen/Proben sind relevant)
        const churchChoir = (data.Choirs || []).find(c => (c.Name || c.fields?.Name) === CHOIR_NAME_CHURCH);
        const churchChoirId = churchChoir ? String(churchChoir.id ?? churchChoir.ChoirsID ?? churchChoir.fields?.id) : null;

        // Check if selected member is a Section Leader
        const selectedUser = users?.find(u => String(u.BenutzerID || u.id) === String(selectedMemberId));
        const selectedIsSL = isSectionLeader(selectedUser);

        // Zeitraum = von heute bis Corpus Christi (Saison-Ende) im kommenden Jahr
        const today = parishToday();
        const startDate = today;
        const y = parseInt(today.slice(0, 4));
        const ccThis = corpusChristiISO(y);
        const endDate = today <= ccThis ? ccThis : corpusChristiISO(y + 1);

        // Filter services for choir
        const upcoming = (dienste || []).filter(d => {
            const datum = d.Datum;
            if (!datum) return false;

            // Vergangene Daten nie anzeigen (auch wenn availability_start in der Vergangenheit liegt)
            if (datum < today) return false;

            const inRange = datum >= startDate && datum <= endDate;
            if (!inRange) return false;

            // Nur Messen/Chorproben, an denen der Church Choir beteiligt ist
            if (!churchChoirId) return false;
            const choirIds = getChoirIdsForService(d.DiensteID ?? d.id);
            return choirIds.includes(churchChoirId);
        });

        upcoming.sort((a, b) => {
            const datumA = a.Datum || '';
            const datumB = b.Datum || '';
            const dateComp = datumA.localeCompare(datumB);
            if (dateComp !== 0) return dateComp;
            return (a.Uhrzeit || '').localeCompare(b.Uhrzeit || '');
        });

        // Group by week
        const weeks = new Map();

        upcoming.forEach(d => {
            const datum = d.Datum;
            const weekStart = getWeekStart(datum);
            const weekKey = toISODate(weekStart);

            if (!weeks.has(weekKey)) {
                weeks.set(weekKey, { start: weekStart, events: [] });
            }
            weeks.get(weekKey).events.push(d);
        });

        // Render weeks
        let html = '';

        const sortedWeeks = Array.from(weeks.entries()).sort((a, b) => a[0].localeCompare(b[0]));

        sortedWeeks.forEach(([weekKey, week]) => {
            const weekLabel = formatWeekRange(week.start);

            html += `
                <div class="week-section">
                    <div class="week-header">
                        <span class="week-label">Week of ${weekLabel}</span>
                    </div>
                    <div class="week-cards">
            `;

            week.events.forEach(d => {
                const dId = String(d.DiensteID);
                const datum = d.Datum;
                const uhrzeit = d.Uhrzeit;
                const eventType = getEventType(d.Auswahl);

                // Check absence record with status
                const absenceRecord = absences.find(a =>
                    String(a.DiensteID) === dId &&
                    String(a.BenutzerID) === String(selectedMemberId)
                );

                const absenceStatus = absenceRecord ? (absenceRecord.Status || 'approved').toLowerCase() : null;
                const isAbsent = absenceStatus === 'approved';
                const isPending = absenceStatus === 'pending';
                const isDenied = absenceStatus === 'denied';

                // Format date
                let dateDisplay = '--';
                let dayDisplay = '--';
                if (datum) {
                    const day = String(datum).slice(0, 10);
                    dateDisplay = formatDay(day, 'short') || '--';
                    dayDisplay = weekdayName(day) || '--';
                }

                const timeDisplay = formatClock(uhrzeit) || '--:--';

                // Status text & card class
                let statusText, cardState;
                if (isAbsent) {
                    statusText = 'Absent';
                    cardState = 'is-absent';
                } else if (isPending) {
                    statusText = 'Pending';
                    cardState = 'is-pending';
                } else if (isDenied) {
                    statusText = 'Denied';
                    cardState = 'is-denied';
                } else {
                    statusText = 'Present';
                    cardState = 'is-present';
                }

                const cardClass = `absence-card ${cardState} ${eventType.class}`;

                html += `
                    <div class="${cardClass}"
                         data-event-id="${dId}"
                         data-record-id="${absenceRecord?.AbsencesID || absenceRecord?.id || ''}"
                         data-status="${absenceStatus || ''}">
                        <div class="absence-card-header">
                            <span class="event-type-label">${eventType.label}</span>
                            <div class="status-indicator"></div>
                        </div>
                        <div class="absence-card-body">
                            <div class="day-label">${dayDisplay}</div>
                            <div class="date-big">${dateDisplay}</div>
                            <div class="time-label">${timeDisplay}</div>
                        </div>
                        <div class="absence-card-footer">
                            <span>${statusText}</span>
                        </div>
                    </div>
                `;
            });

            html += `
                    </div>
                </div>
            `;
        });

        if (html === '') {
            html = '<div class="empty-state"><p>No events found in this date range.</p></div>';
        }

        container.innerHTML = html;

        // Delegation: attach once per container
        if (!container._absenceDelegated) {
            container._absenceDelegated = true;
            container.addEventListener('click', (e) => {
                const card = e.target.closest('.absence-card');
                if (card) toggleAbsence(card);
            });
        }

    } catch (e) {
        logger.error('[AbsencesChoir] Render failed', e);
        container.innerHTML = '<p style="color: red;">Error loading events</p>';
    }
}

function getEventType(auswahl) {
    const code = Number(auswahl);
    return {
        label: getTypeName(code),
        class: getTypeCssClass(code)
    };
}

// ============================================================
// REASON PROMPT
// ============================================================

function promptReason() {
    return new Promise((resolve) => {
        // Remove any existing prompt
        const existing = document.getElementById('absence-reason-prompt');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'absence-reason-prompt';
        overlay.className = 'reason-prompt-overlay';
        overlay.innerHTML = `
            <div class="reason-prompt-box">
                <h3>Request Absence</h3>
                <p>Please provide a reason for your absence:</p>
                <input type="text" id="reasonPromptInput" class="reason-prompt-input" placeholder="e.g. Family event, vacation, illness..." maxlength="200" autofocus>
                <div class="reason-prompt-actions">
                    <button class="reason-prompt-btn cancel" id="reasonCancel">Cancel</button>
                    <button class="reason-prompt-btn submit" id="reasonSubmit">Request</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const input = overlay.querySelector('#reasonPromptInput');
        const submitBtn = overlay.querySelector('#reasonSubmit');
        const cancelBtn = overlay.querySelector('#reasonCancel');

        const cleanup = (value) => {
            overlay.remove();
            resolve(value);
        };

        submitBtn.addEventListener('click', () => {
            const val = input.value.trim();
            if (!val) {
                input.style.borderColor = '#ef4444';
                input.focus();
                return;
            }
            cleanup(val);
        });

        cancelBtn.addEventListener('click', () => cleanup(null));

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup(null);
        });
        bindEscapeClose(overlay, () => cleanup(null));   // ESC auch ohne Fokus im Eingabefeld

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const val = input.value.trim();
                if (val) cleanup(val);
                else {
                    input.style.borderColor = '#ef4444';
                }
            }
        });

        setTimeout(() => input.focus(), 50);
    });
}

// ============================================================
// TOGGLE ABSENCE (Create/Delete with Status)
// ============================================================

async function toggleAbsence(card) {
    if (card.dataset.busy === '1') return;

    const eventId = card.dataset.eventId;
    const recordId = card.dataset.recordId;
    const currentStatus = card.dataset.status;
    const footer = card.querySelector('.absence-card-footer span');

    // Section Leader requesting absence: prompt for reason BEFORE setting busy
    // Also allow re-requesting after denial
    let reason = '';
    if ((!currentStatus || currentStatus === 'denied') && !isAdmin) {
        reason = await promptReason();
        if (!reason) return; // User cancelled
    }

    card.dataset.busy = '1';

    const setUI = (state, newRecordId = '', newStatus = '') => {
        card.classList.remove('is-absent', 'is-present', 'is-pending', 'is-denied');
        card.classList.add(state);
        card.dataset.recordId = newRecordId;
        card.dataset.status = newStatus;
        if (state === 'is-absent') footer.textContent = 'Absent';
        else if (state === 'is-pending') footer.textContent = 'Pending';
        else if (state === 'is-denied') footer.textContent = 'Denied';
        else footer.textContent = 'Present';
    };

    try {
        let absences = dataService.get('Absences') || [];

        if (currentStatus === 'approved' && recordId) {
            if (!isAdmin) {
                notify.warning('Only an admin can remove approved absences');
                return;
            }

            const response = await fetch(`/api/db-proxy.php?table=Absences&id=${recordId}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' }
            });
            if (!response.ok) throw new Error(`Delete failed: ${response.status}`);

            absences = absences.filter(a => String(a.AbsencesID || a.id) !== String(recordId));
            dataService.setLocalData('Absences', absences);
            setUI('is-present', '', '');

        } else if (currentStatus === 'pending' && recordId) {
            const response = await fetch(`/api/db-proxy.php?table=Absences&id=${recordId}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' }
            });
            if (!response.ok) throw new Error(`Delete failed: ${response.status}`);

            absences = absences.filter(a => String(a.AbsencesID || a.id) !== String(recordId));
            dataService.setLocalData('Absences', absences);
            setUI('is-present', '', '');
            notify.info('Request cancelled');

        } else if (currentStatus === 'denied' && recordId) {
            // Re-request: update existing denied record to pending (SL) or approved (admin)
            const newStatus = isAdmin ? 'approved' : 'pending';
            const fields = { Status: newStatus };
            if (reason) fields.Grund = reason;

            const response = await fetch(`/api/db-proxy.php?table=Absences&id=${recordId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields })
            });
            if (!response.ok) throw new Error(`Update failed: ${response.status}`);

            const rec = absences.find(a => String(a.AbsencesID || a.id) === String(recordId));
            if (rec) {
                rec.Status = newStatus;
                if (reason) rec.Grund = reason;
            }
            dataService.setLocalData('Absences', absences);

            if (isAdmin) {
                setUI('is-absent', recordId, 'approved');
            } else {
                setUI('is-pending', recordId, 'pending');
                notify.info('Absence re-requested');
                sendRequestEmailFromChoir(eventId, reason);
            }

        } else {
            const status = isAdmin ? 'approved' : 'pending';
            const fields = {
                DiensteID: parseInt(eventId),
                BenutzerID: parseInt(selectedMemberId),
                Status: status
            };
            if (reason) fields.Grund = reason;

            const response = await fetch('/api/db-proxy.php?table=Absences', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields })
            });
            if (!response.ok) throw new Error(`Create failed: ${response.status}`);

            const result = await response.json();
            const newId = result.id || result.data?.id || result.AbsencesID;
            if (!newId) throw new Error('No ID returned from server');

            const newRecord = {
                AbsencesID: newId,
                DiensteID: parseInt(eventId),
                BenutzerID: parseInt(selectedMemberId),
                Status: status,
                Grund: reason
            };
            absences.push(newRecord);
            dataService.setLocalData('Absences', absences);

            if (isAdmin) {
                setUI('is-absent', String(newId), 'approved');
            } else {
                setUI('is-pending', String(newId), 'pending');
                notify.info('Absence requested');
                // Admin-Email wird serverseitig in db-proxy.php gesendet (siehe absences-helper.php).
            }
        }

    } catch (error) {
        logger.error('[AbsencesChoir] Toggle error:', error);
        if (currentStatus === 'approved') setUI('is-absent', recordId || '', 'approved');
        else if (currentStatus === 'pending') setUI('is-pending', recordId || '', 'pending');
        else if (currentStatus === 'denied') setUI('is-denied', recordId || '', 'denied');
        else setUI('is-present', '', '');
        notify.error('Error saving. Please try again.');
    } finally {
        delete card.dataset.busy;
    }
}

// ============================================================
// EMAIL HELPER (from AbsencesChoir)
// ============================================================

async function sendRequestEmailFromChoir(eventId, reason) {
    try {
        const webhookUrl = configService.get('kantor_webhook');
        if (!webhookUrl) return;

        const data = await dataService.loadMultiple(['Benutzer', 'Dienste']);
        const users = data.Benutzer || [];
        const dienste = data.Dienste || [];

        const user = users.find(u => String(u.BenutzerID || u.id) === String(selectedMemberId));
        const userName = user ? `${user.Vorname || ''} ${user.Nachname || ''}`.trim() : 'Section Leader';

        const service = dienste.find(d => String(d.DiensteID || d.id) === String(eventId));
        const datum = service?.Datum || '';
        let serviceDate = datum;
        if (datum) {
            serviceDate = formatDay(datum, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        }
        const zeit = service?.Uhrzeit || '';
        const serviceTime = formatClock(zeit) || zeit;
        const feastName = service?.Feast || 'Service';

        const adminEmail = configService.get('admin_email');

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

        logger.info('Absence request email sent from AbsencesChoir');
    } catch (error) {
        logger.error('Failed to send request email from AbsencesChoir', error);
    }
}

// ============================================================
// ADMIN: Pending Requests Overview
// ============================================================

async function renderPendingRequests() {
    const panel = $('#pendingRequestsPanel');
    const list = $('#pendingRequestsList');
    const countBadge = $('#pendingCount');
    if (!panel || !list) return;

    try {
        const absences = dataService.get('Absences') || [];
        const pending = absences.filter(a => (a.Status || '').toLowerCase() === 'pending');

        if (pending.length === 0) {
            panel.style.display = 'none';
            return;
        }

        panel.style.display = '';
        if (countBadge) countBadge.textContent = pending.length;

        const data = await dataService.loadMultiple(['Benutzer', 'Dienste']);
        const users = data.Benutzer || [];
        const dienste = data.Dienste || [];

        // Build lookup maps
        const userMap = {};
        (users || []).forEach(u => {
            const uid = String(u.BenutzerID || u.id);
            userMap[uid] = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || `User #${uid}`;
        });

        const serviceMap = {};
        (dienste || []).forEach(d => {
            const did = String(d.DiensteID || d.id);
            serviceMap[did] = d;
        });

        // Sort pending by service date
        pending.sort((a, b) => {
            const sA = serviceMap[String(a.DiensteID)] || {};
            const sB = serviceMap[String(b.DiensteID)] || {};
            return (sA.Datum || '').localeCompare(sB.Datum || '');
        });

        let html = '';
        pending.forEach(abs => {
            const absId = abs.AbsencesID || abs.id;
            const userName = userMap[String(abs.BenutzerID)] || `User #${abs.BenutzerID}`;
            const service = serviceMap[String(abs.DiensteID)] || {};
            const datum = service.Datum || '';
            const uhrzeit = service.Uhrzeit || '';
            const feast = service.Feast || '';
            const eventType = getEventType(service.Auswahl);

            const dateStr = datum ? formatDay(datum) : '--';
            const dayStr = datum ? weekdayName(datum) : '';

            const timeStr = formatClock(uhrzeit);

            const grund = abs.Grund || '';
            const reasonHtml = grund ? `<span class="pending-reason">"${escapeHtml(grund)}"</span>` : '';

            html += `
                <div class="pending-request-row" data-id="${absId}" data-user-id="${abs.BenutzerID}">
                    <div class="pending-request-info">
                        <span class="pending-user-name">${userName}</span>
                        <span class="pending-service-detail">
                            ${dayStr} ${dateStr}${timeStr ? ' · ' + timeStr : ''}${feast ? ' · ' + feast : ''}
                        </span>
                        <span class="pending-event-type">${eventType.label}</span>
                        ${reasonHtml}
                    </div>
                    <div class="pending-request-actions">
                        <button class="pending-approve-btn" data-id="${absId}" title="Approve">&#10003; Approve</button>
                        <button class="pending-deny-btn" data-id="${absId}" title="Deny">&#10007; Deny</button>
                    </div>
                </div>
            `;
        });

        list.innerHTML = html;

        // Delegation: attach once per list
        if (!list._pendingDelegated) {
            list._pendingDelegated = true;
            list.addEventListener('click', (e) => {
                const approveBtn = e.target.closest('.pending-approve-btn');
                if (approveBtn) { e.stopPropagation(); handlePendingAction(approveBtn.dataset.id, 'approve'); return; }
                const denyBtn = e.target.closest('.pending-deny-btn');
                if (denyBtn) { e.stopPropagation(); handlePendingAction(denyBtn.dataset.id, 'deny'); return; }
            });
        }

    } catch (error) {
        logger.error('[AbsencesChoir] renderPendingRequests failed', error);
    }
}

async function handlePendingAction(absenceId, action) {
    const row = document.querySelector(`.pending-request-row[data-id="${absenceId}"]`);
    if (row) row.style.opacity = '0.5';

    // Get user ID and service ID from the row data before modifying
    const userId = row?.dataset.userId;
    let absences = dataService.get('Absences') || [];
    const absRecord = absences.find(a => String(a.AbsencesID || a.id) === String(absenceId));
    const diensteId = absRecord ? String(absRecord.DiensteID) : '';

    try {
        if (action === 'approve') {
            const response = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { Status: 'approved' } })
            });
            if (!response.ok) throw new Error('Server error');

            absences = dataService.get('Absences') || [];
            const rec = absences.find(a => String(a.AbsencesID || a.id) === String(absenceId));
            if (rec) rec.Status = 'approved';
            dataService.setLocalData('Absences', absences);

            notify.success('Absence approved');
        } else {
            const response = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { Status: 'denied' } })
            });
            if (!response.ok) throw new Error('Server error');

            absences = dataService.get('Absences') || [];
            const rec = absences.find(a => String(a.AbsencesID || a.id) === String(absenceId));
            if (rec) rec.Status = 'denied';
            dataService.setLocalData('Absences', absences);

            notify.success('Request denied');
        }

        // Decision-Email wird serverseitig in db-proxy.php gesendet (siehe absences-helper.php).

        // Re-render both panels
        renderPendingRequests();
        if (selectedMemberId) renderEventCards();

    } catch (error) {
        logger.error('[AbsencesChoir] Pending action failed:', error);
        notify.error('Failed to process request');
        if (row) row.style.opacity = '1';
    }
}

async function sendDecisionEmailFromChoir(userId, diensteId, decision) {
    try {
        const webhookUrl = configService.get('kantor_webhook');
        if (!webhookUrl) return;

        const data = await dataService.loadMultiple(['Benutzer', 'Dienste']);
        const users = data.Benutzer || [];
        const dienste = data.Dienste || [];

        const user = users.find(u => String(u.BenutzerID || u.id) === String(userId));
        const email = user?.Email;
        if (!email) return;

        const userName = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Section Leader';
        const service = (dienste || []).find(d => String(d.DiensteID || d.id) === String(diensteId));

        const datum = service?.Datum || '';
        let serviceDate = datum;
        if (datum) {
            serviceDate = formatDay(datum, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        }
        const zeit = service?.Uhrzeit || '';
        const serviceTime = formatClock(zeit) || zeit;
        const feastName = service?.Feast || 'Service';

        const isApproved = decision === 'approved';
        const subject = `Absence ${isApproved ? 'Approved' : 'Denied'}: ${feastName} (${serviceDate})`;
        const body = `
            <p>Dear ${escapeHtml(userName)},</p>
            <p>Your absence request has been <strong>${decision}</strong> for:</p>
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
                emailBodyText: `Your absence request for ${feastName} on ${serviceDate} has been ${decision}.`,
                StatusHook: 'OnlyMail'
            })
        });

        logger.info(`Absence ${decision} email sent to ${email}`);
    } catch (error) {
        logger.error('Failed to send decision email from AbsencesChoir', error);
    }
}

export function activate() {
    if (isAdmin) renderPendingRequests();
    if (!selectedMemberId) return;
    renderEventCards();
}

export function cleanup() {
    selectedMemberId = null;
}
