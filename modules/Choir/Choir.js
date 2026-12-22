/**
 * /modules/Choir/Choir.js
 * Choir Management Module
 * Handles choirs, members, substitutes, and fee tracking
 */

import { isEnsemble } from '/src/core/group-type.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { $, $$, escapeHtml, formatMoney, formatUsPhone, getField, isEmpty, normalizeText, pad2 } from '/src/core/utils.js';
import { smsHref } from '/src/core/text-message.js';

/** 💬-Link: öffnet die Nachrichten-App (iMessage/SMS) mit dieser Nummer (seit 21.11.2026). */
const textLink = (phone, cls = 'text-link') => { const h = smsHref(phone); return h ? ` <a href="${escapeHtml(h)}" class="${cls}" title="Text (opens Messages)" onclick="event.stopPropagation()">💬</a>` : ''; };
import { createSearchableSelect } from '/src/components/SearchableSelect.js';
import { confirm } from '/src/core/confirmDialog.js';
import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { renderSeatingChart, destroySeatingChart } from '/modules/Choir/SeatingChart.js';
import { attachUsDateInput, attachUsTimeInput } from '/src/core/us-datetime.js';
import { exceptionsToText, textToExceptions } from '/src/core/warmup-location.js';

let choirRehearsalTimeCtrl = null;
let choirServiceTimeCtrl = null;
let choirWarmUpTimeCtrl = null;
let choirSeasonStartCtrl = null;
let choirSeasonEndCtrl = null;
import { configService } from '/src/core/config-service.js';

/** Übungsseite je Chor (AppConfig practice_settings, api/practice-lib.php) — Haken im Chor-Formular */
function practiceSettings() {
    try { const j = JSON.parse(configService.get('practice_settings', '') || '{}'); return { choirs: j.choirs || {} }; } catch { return { choirs: {} }; }
}
function practiceEnabled(choirId) { return !!practiceSettings().choirs?.[String(choirId)]?.enabled; }
async function savePracticeEnabled(choirId, enabled) {
    const s = practiceSettings();
    const cur = s.choirs[String(choirId)] || {};
    if (!!cur.enabled === !!enabled) return;
    s.choirs[String(choirId)] = { ...cur, enabled: !!enabled };
    const ok = await configService.set('practice_settings', JSON.stringify(s));
    if (!ok) notify.warning('Could not save the practice page switch (admin only).');
}
import { sendChoirScheduleMail, pickScheduleEndDay } from '/src/core/choir-schedule-mail.js';
import { buildServiceChoirMap } from '/src/core/service-choirs.js';
import { isSectionLeader, isAdmin, isKantor, isChoirMember, isOrganist, isPianist, isSubstitute } from '/src/core/user-roles.js';
import { authService } from '/src/core/auth-service.js';
import { choirMembershipFields } from '/src/core/payroll-rules.js';
// Das Benutzer-Formular ist dasselbe wie unter Settings → Users.
import { buildUserEditForm, mountUserEditForm, loadFullUser, syncRoleGroup, SECTION_LEADER_CHOIR, findDuplicateUsers, emailInUseMessage } from '/modale/UserEditForm.js';
import { router } from '/src/core/router.js';
import { help } from '/src/core/help-tab.js';
import { formatClock, formatInstant, parishToday, formatDay } from '/src/core/parish-time.js';

// Aktiv/Pausiert-Schalter auf der Mitgliedskarte. Der Knopf zeigt die AKTION,
// nicht den Zustand: bei einem aktiven Mitglied das Pause-Zeichen (= pausieren),
// bei einem pausierten das Play-Zeichen (= zurueckholen). Ein Haken hatte hier
// vorher den Zustand gezeigt und las sich wie „bestaetigen".
const PAUSE_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
    <line x1="9" y1="5" x2="9" y2="19"></line><line x1="15" y1="5" x2="15" y2="19"></line></svg>`;
const PLAY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
    <polygon points="7 4 20 12 7 20"></polygon></svg>`;

// ============================================================
// STATE
// ============================================================

const state = {
    choirs: [],
    choirMembers: [],
    users: [],          // Alle Benutzer (inkl. Substitutes)
    subOnlyCantors: (() => { try { return localStorage.getItem('choir_sub_only_cantors') === '1'; } catch { return false; } })(),   // Substitute Pool: nur Kantoren
    subSort: (() => { try { return localStorage.getItem('choir_sub_sort') === 'cantor' ? 'cantor' : 'name'; } catch { return 'name'; } })(),   // Substitute Pool: 'name' | 'cantor'
    voiceParts: [],
    services: [],
    currentView: null,
    currentChoirId: null,
    editingChoirId: null,
    editingUserId: null, // Für Substitute-Editing (ist ein Benutzer)
    searchableSelects: {},
    // Collapsible state: Soprano/Alto together, Tenor/Bass together
    collapsedVoices: { sopranoAlto: true, tenorBass: true },   // zugeklappt starten (Wunsch: kompakte Uebersicht)
    contactsCollapsed: true,
    seatingChartActive: false
};

// Voice part colors (loaded from AppConfig with hardcoded fallbacks)
// Die statischen Voice-Toggle-Buttons (im Member-/Sub-Dialog, Choir.php) haben hartcodierte
// Default-Farben → hier auf die konfigurierten VOICE_COLORS (AppConfig) ziehen.
function applyVoiceButtonColors(root = document) {
    root.querySelectorAll('.voice-toggle-btn[data-voice]').forEach(btn => {
        const c = VOICE_COLORS[btn.dataset.voice] || VOICE_COLORS.default;
        if (c) btn.style.setProperty('--voice-color', c);
    });
}

function getVoiceColors() {
    return {
        'Soprano': configService.get('voice_color_soprano', '#ec4899'),
        'Alto':    configService.get('voice_color_alto', '#8b5cf6'),
        'Tenor':   configService.get('voice_color_tenor', '#3b82f6'),
        'Bass':    configService.get('voice_color_bass', '#059669'),
        'default': configService.get('voice_color_default', '#64748b')
    };
}

// Convenience getter (used throughout the module)
let VOICE_COLORS = getVoiceColors();

// ============================================================
// INIT
// ============================================================

const REPORT_VIEWS = ['substitutes', 'musicians', 'contacts', 'birthdays'];

/* Link: #/Choir/<choir id> or #/Choir/<report>. Anything else keeps the selection of the last visit. */
function readRoute(route) {
    const part = String(route?.path?.[0] || '');
    // #/Choir/<id>?seating=<DienstID> (Sitzplan-Todo): Sitzplan dieses Termins öffnen bzw. anlegen
    state.pendingSeating = Number(route?.params?.seating || 0) || null;
    if (REPORT_VIEWS.includes(part)) {
        state.currentView = part;
        state.currentChoirId = null;
    } else {
        const choir = state.choirs.find(c => String(c.id) === part);
        if (choir) state.currentChoirId = choir.id;
    }
}

function writeRoute() {
    router.setPath('Choir', [state.currentChoirId || state.currentView]);
    help.setView('Choir', state.currentChoirId ? 'choir' : state.currentView);
}

/** Back/Forward or a pasted link while Choirs is open (app.js). */
export function applyRoute(route) {
    readRoute(route);
    if (state.currentChoirId) selectChoir(state.currentChoirId);
    else if (REPORT_VIEWS.includes(state.currentView)) showView(state.currentView);
    openPendingSeating();
}

/** Nach readRoute: Sitzplan öffnen und den Plan des Termins zeigen/anlegen; der Parameter verschwindet dann aus der Adresse. */
async function openPendingSeating() {
    const dienstId = state.pendingSeating;
    if (!dienstId || !state.currentChoirId) return;
    state.pendingSeating = null;
    router.setPath('Choir', [state.currentChoirId], { seating: '' });
    if (state.seatingChartActive) destroySeatingChart();
    state.seatingChartActive = true;
    const sidebar = $('.choir-sidebar');
    if (sidebar) sidebar.style.display = 'none';
    await renderSeatingChart(state.currentChoirId, state, VOICE_COLORS, { dienstId });
}

export default async function init(route) {
    const container = $('#choir-module');
    if (container) container.style.opacity = '0';

    // Refresh voice colors from AppConfig
    VOICE_COLORS = getVoiceColors();
    applyVoiceButtonColors();   // statische Voice-Toggle-Buttons (Add Member/Sub) auf konfigurierte Farben setzen

    await loadData();
    readRoute(route);
    setupEventListeners();
    renderSidebar();

    // Standardmäßig „Church Choir" auswählen (statt leerem „Select Choir").
    // Fallback: erster echter Chor, sonst erste Gruppe — damit IMMER eine Auswahl
    // + der Chorname-Switcher sichtbar ist und man die Auswahl wechseln kann.
    //
    // Die Modul-Instanz (und damit `state`) überlebt Tab-Wechsel und Cmd/Strg+R
    // (reloadCurrentTab), das Markup nicht: loadTab setzt jedes Mal frisch
    // „Select a Choir" OHNE Umschalter ein. Deshalb hier IMMER die aktuelle Ansicht
    // neu rendern — eine noch gesetzte Auswahl zu überspringen ließ die Seite ohne
    // jede Auswahlmöglichkeit stehen.
    const selectionExists = state.currentChoirId
        && state.choirs.some(c => String(c.id) === String(state.currentChoirId));
    if (selectionExists) {
        selectChoir(state.currentChoirId);
    } else if (!state.currentChoirId && REPORT_VIEWS.includes(state.currentView)) {
        showView(state.currentView);
    } else {
        const realChoirs = [...state.choirs]
            .filter(c => !isNonChoirGroup(c))
            .sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
        const defChoir = realChoirs.find(c => (c.Name || '').trim().toLowerCase() === 'church choir')
            || realChoirs[0]
            || state.choirs[0];
        if (defChoir) selectChoir(defChoir.id);
        else renderEmptyState();   // gar keine Chöre geladen → wenigstens Umschalter + „Add Choir"
    }

    revealModule();
    openPendingSeating();
}

function revealModule() {
    const container = $('#choir-module');
    if (container) container.style.opacity = '1';
}

// ============================================================
// DATA LOADING
// ============================================================

async function loadData() {
    try {
        const data = await dataService.loadMultiple([
            'Choirs',
            'ChoirMembers',
            'Benutzer',
            'VoiceParts',
            'Dienste'
        ]);

        state.choirs = (data.Choirs || []).map(normalizeRecord);
        state.choirMembers = (data.ChoirMembers || []).map(normalizeRecord);
        // Alle aktiven Benutzer (inkl. Substitutes die IsSubstitute=true haben)
        state.users = (data.Benutzer || []).filter(u => {
            const r = u.fields || u;
            return r.Aktiv !== false && r.Aktiv !== 'false';
        }).map(normalizeRecord);
        state.voiceParts = (data.VoiceParts || []).map(normalizeRecord);
        state.services = (data.Dienste || []).map(normalizeRecord);
        await loadChoirLeaders();

        logger.info('Choir: Data loaded', {
            choirs: state.choirs.length,
            members: state.choirMembers.length,
            users: state.users.length
        });
    } catch (error) {
        logger.error('Choir: Failed to load data', error);
        notify.error('Failed to load choir data');
    }
}

function normalizeRecord(item) {
    const fields = item.fields || item;
    // Use the most specific ID field for each table
    // Priority: Ninox record id > table-specific ID field
    const id = item.id
        || fields.id
        || fields._id
        || fields.ChoirMemberID   // ChoirMembers table
        || fields.ChoirMembersID
        || fields.ChoirID         // Choirs table
        || fields.ChoirsID
        || fields.BenutzerID      // Benutzer table
        || fields.VoicePartsID    // VoiceParts table
        || fields.DiensteID       // Dienste table
        || fields.ServiceChoirsID; // ServiceChoirs table
    return {
        id: String(id),
        ...fields
    };
}

// ============================================================
// SIDEBAR RENDERING
// ============================================================

// Gruppen in der Choirs-Tabelle, die keine Chöre sind → eigene Sidebar-Sektion "Groups"
// + flache Mitgliederliste statt Stimmgruppen in der Detail-Ansicht
const NON_CHOIR_GROUPS = ['Priests', 'Music Groups'];
function isNonChoirGroup(choir) {
    return NON_CHOIR_GROUPS.some(n => (choir.Name || '').trim().toLowerCase() === n.toLowerCase());
}

function choirItemHtml(choir) {
    const memberCount = state.choirMembers.filter(m =>
        String(m.ChoirID) === String(choir.id) &&
        m.Active !== false && m.Active !== 'false'
    ).length;
    const color = choir.Color || '#CC9500';
    const isActive = String(state.currentChoirId) === String(choir.id);

    return `
        <button class="choir-item ${isActive ? 'active' : ''}"
                data-choir-id="${choir.id}"
                style="--choir-color: ${color}">
            <span class="choir-dot" style="background: ${color}"></span>
            <span class="choir-name">${escapeHtml(choir.Name || 'Unnamed')}</span>
            <span class="choir-count">${memberCount}</span>
        </button>
    `;
}

// Befüllt den Choir/Group-Filter (Toolbar) + setzt die aktiven Button-Zustände.
function renderSidebar() {
    const filter = $('#choirFilter');
    if (!filter) return;

    const sorted = [...state.choirs].sort((a, b) =>
        (a.Name || '').localeCompare(b.Name || '')
    );
    const activeChoirs = sorted.filter(c => !isNonChoirGroup(c) && !isEnsemble(c));
    const ensembles = sorted.filter(c => !isNonChoirGroup(c) && isEnsemble(c));
    const groups = sorted.filter(isNonChoirGroup);
    const opt = c => `<option value="${c.id}">${escapeHtml(c.Name || 'Unnamed')}</option>`;

    let html = '<option value="">— Select Choir —</option>';
    if (activeChoirs.length) html += `<optgroup label="Choirs">${activeChoirs.map(opt).join('')}</optgroup>`;
    if (ensembles.length) html += `<optgroup label="Ensembles">${ensembles.map(opt).join('')}</optgroup>`;
    if (groups.length) html += `<optgroup label="Groups">${groups.map(opt).join('')}</optgroup>`;
    filter.innerHTML = html;
    filter.value = state.currentChoirId || '';

    // Report-Buttons aktiv markieren (nur wenn kein Choir gewählt)
    $$('.choir-nav-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.view === state.currentView && !state.currentChoirId);
    });
}

// Optionen für das Chorname-Dropdown = komplette Navigation mit Kategorien
// (Choirs, Groups, Substitutes, Reports) — wie die alte Sidebar.
function choirSwitcherOptions() {
    const sorted = [...state.choirs].sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    const choirs = sorted.filter(c => !isNonChoirGroup(c) && !isEnsemble(c));
    const ensembles = sorted.filter(c => !isNonChoirGroup(c) && isEnsemble(c));
    const groups = sorted.filter(isNonChoirGroup);

    const choirOpt = c => `
        <button type="button" class="choir-name-option${String(c.id) === String(state.currentChoirId) ? ' active' : ''}" data-choir-id="${c.id}">
            <span class="choir-badge" style="background:${c.Color || 'var(--brand-gold)'}"></span>
            <span>${escapeHtml(c.Name || 'Unnamed')}</span>
        </button>`;
    const viewOpt = (view, icon, label) => `
        <button type="button" class="choir-name-option${(state.currentView === view && !state.currentChoirId) ? ' active' : ''}" data-view="${view}">
            <span class="nav-icon">${icon}</span><span>${label}</span>
        </button>`;
    const cat = (title, inner) => inner ? `<div class="choir-name-cat">${title}</div>${inner}` : '';

    return cat('Choirs', choirs.map(choirOpt).join(''))
        + cat('Ensembles', ensembles.map(choirOpt).join(''))
        + cat('Groups', groups.map(choirOpt).join(''))
        + cat('Substitutes', viewOpt('substitutes', '&#128101;', 'Substitute Pool') + viewOpt('musicians', '&#127929;', 'Musicians'))
        + cat('Reports', viewOpt('contacts', '&#128222;', 'Phone List') + viewOpt('birthdays', '&#127874;', 'Birthdays'));
}

// Header für Report-Ansichten (Substitutes/Phone/Birthdays): Name-Dropdown + Add Choir.
function reportHeader(label) {
    return `
        <div class="choir-header toolbar-card">
            <div class="choir-header-top">
                ${choirNameWrap(label, null)}
                <div class="choir-actions">
                    <button class="btn btn-secondary" id="btnAddChoir" title="Add Choir">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                        Add Choir
                    </button>
                </div>
            </div>
        </div>`;
}

// Wiederverwendbarer Name-Dropdown-Header (auch in Report-Ansichten, damit die Navigation bleibt).
function choirNameWrap(label, color) {
    return `
        <div class="choir-name-wrap">
            <button type="button" class="choir-name-trigger" id="choirNameTrigger" title="Switch">
                ${color ? `<span class="choir-badge" style="background:${color}"></span>` : ''}
                <span class="choir-name-text">${escapeHtml(label)}</span>
                <span class="choir-name-caret">&#9662;</span>
            </button>
            <div class="choir-name-dropdown" id="choirNameDropdown">${choirSwitcherOptions()}</div>
        </div>`;
}

// ============================================================
// EVENT LISTENERS
// ============================================================

let outsideClickBound = false;

function setupEventListeners() {
    // US date/time inputs for choir dialog (calendar popup + auto-format)
    choirRehearsalTimeCtrl = attachUsTimeInput($('#choirRehearsalTime'));
    choirServiceTimeCtrl = attachUsTimeInput($('#choirServiceTime'));
    choirWarmUpTimeCtrl = attachUsTimeInput($('#choirWarmUpTime'));
    choirSeasonStartCtrl = attachUsDateInput($('#choirSeasonStart'));
    choirSeasonEndCtrl = attachUsDateInput($('#choirSeasonEnd'));

    // Chorname-Dropdown bei Klick außerhalb schließen (Trigger/Optionen + Add Choir laufen
    // über die #choirContent-Delegation, da sie pro Ansicht neu gerendert werden).
    // Nur einmal pro Modul-Instanz — init() läuft bei jedem Tab-Aufruf erneut.
    if (!outsideClickBound) {
        outsideClickBound = true;
        document.addEventListener('click', (e) => {
            const dd = document.getElementById('choirNameDropdown');
            if (dd?.classList.contains('open') && !e.target.closest('.choir-name-wrap')) dd.classList.remove('open');
        });
    }

    // Save & Delete choir buttons
    $('#btnSaveChoir')?.addEventListener('click', handleSaveChoir);
    $('#btnDeleteChoir')?.addEventListener('click', handleDeleteChoir);

    // Save members button
    $('#btnSaveMembers')?.addEventListener('click', handleSaveMembers);

    // Save substitute button
    $('#btnSaveSubstitute')?.addEventListener('click', handleSaveSubstitute);

    // Color picker - update display value and header
    $('#choirColor')?.addEventListener('input', (e) => {
        const color = e.target.value;
        $('#choirColorValue').textContent = color;
        updateModalHeaderColor(color);
    });

    // Rehearsal type toggle - show/hide day/time fields
    $$('input[name="rehearsalType"]').forEach(radio => {
        radio.addEventListener('change', () => {
            updateRehearsalFieldsVisibility();
        });
    });

    // Service frequency dropdown - show/hide day/time fields
    $('#choirServiceFrequency')?.addEventListener('change', () => {
        updateServiceFieldsVisibility();
    });

    // IgnoreSeason toggle - show/hide season start/end
    $('#choirIgnoreSeason')?.addEventListener('change', () => {
        updateSeasonFieldsVisibility();
    });

    // Modals close only via X button or ESC - no backdrop click

    // Cleanup SearchableSelects when member dialog closes
    document.getElementById('memberDialog')?.addEventListener('close', () => {
        cleanupSearchableSelects();
    });

    // Die Gruppen des Mitglieds haengen jetzt im Formular (Reiter „Groups“) und
    // werden beim Speichern uebernommen — kein Sofort-Schreiben pro Klick mehr.

    // Delegated event listener for all dynamic choir content
    $('#choirContent')?.addEventListener('click', (e) => {
        // Chorname-Dropdown: Trigger toggeln / Option wählen
        if (e.target.closest('#choirNameTrigger')) {
            e.stopPropagation();
            $('#choirNameDropdown')?.classList.toggle('open');
            return;
        }
        const nameOption = e.target.closest('.choir-name-option');
        if (nameOption) {
            e.stopPropagation();
            $('#choirNameDropdown')?.classList.remove('open');
            if (nameOption.dataset.view) showView(nameOption.dataset.view);
            else selectChoir(nameOption.dataset.choirId);
            return;
        }

        // Voice header toggle
        const voiceHeader = e.target.closest('.voice-header.clickable[data-toggle-pair]');
        if (voiceHeader) {
            const pairKey = voiceHeader.dataset.togglePair;
            // Check if we're in substitutes view - if so, re-render
            if (state.currentView === 'substitutes') {
                state.collapsedVoices[pairKey] = !state.collapsedVoices[pairKey];
                renderSubstitutesView();
                return;
            }
            state.collapsedVoices[pairKey] = !state.collapsedVoices[pairKey];
            const isCollapsed = state.collapsedVoices[pairKey];
            $$(`[data-voice-pair="${pairKey}"]`).forEach(section => {
                section.querySelector('.voice-toggle')?.classList.toggle('collapsed', isCollapsed);
                section.querySelector('.voice-members')?.classList.toggle('collapsed', isCollapsed);
            });
            return;
        }

        // Member/Substitute actions (data-action pattern)
        const actionBtn = e.target.closest('[data-action]');
        if (actionBtn) {
            e.stopPropagation();
            const action = actionBtn.dataset.action;
            switch (action) {
                case 'remove-member': removeMember(actionBtn.dataset.memberId); break;
                case 'toggle-sl': toggleSectionLeader(actionBtn.dataset.memberId); break;
                case 'toggle-active': toggleMemberActive(actionBtn.dataset.memberId); break;
                case 'change-voice': showVoiceDropdown(actionBtn, actionBtn.dataset.userId); break;
                case 'edit-role': editMemberRole(actionBtn); break;
                case 'edit-sub': openSubstituteModal(actionBtn.dataset.subId); break;
                case 'delete-sub': removeSubstitute(actionBtn.dataset.subId); break;
                case 'change-sub-voice': showSubstituteVoiceDropdown(actionBtn, actionBtn.dataset.userId); break;
                case 'toggle-heard': toggleSubHeard(actionBtn.dataset.userId); break;
                case 'sub-only-cantors': {
                    state.subOnlyCantors = !state.subOnlyCantors;
                    try { localStorage.setItem('choir_sub_only_cantors', state.subOnlyCantors ? '1' : ''); } catch { /* egal */ }
                    renderSubstitutesView();
                    break;
                }
                case 'sub-sort': {
                    state.subSort = actionBtn.dataset.sort === 'cantor' ? 'cantor' : 'name';
                    try { localStorage.setItem('choir_sub_sort', state.subSort); } catch { /* egal */ }
                    renderSubstitutesView();
                    break;
                }
                case 'sub-rating': {
                    const u = state.users.find(x => String(x.id) === String(actionBtn.dataset.userId));
                    const v = actionBtn.dataset.rating;
                    saveSubField(actionBtn.dataset.userId, { SubRating: u?.SubRating === v ? null : v });
                    break;
                }
                case 'sub-comment': {
                    state.subCommentOpen = actionBtn.dataset.userId;
                    renderSubstitutesView();
                    const ta = document.querySelector(`[data-sub-comment="${actionBtn.dataset.userId}"]`);
                    if (ta) {
                        ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
                        ta.addEventListener('blur', () => { state.subCommentOpen = null; saveSubField(ta.dataset.subComment, { SubComment: ta.value.trim() || null }); }, { once: true });
                        ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); ta.value = (state.users.find(x => String(x.id) === ta.dataset.subComment)?.SubComment) || ''; ta.blur(); } });
                    }
                    break;
                }
                case 'open-user': openUserInfo(actionBtn.dataset.userId); break;
                case 'mus-filter': state.musFilter = actionBtn.dataset.instrument || ''; renderMusiciansView(); break;
            }
            return;
        }

        // Inactive section toggle
        if (e.target.closest('.inactive-header')) {
            const toggle = $('.inactive-header .section-toggle');
            const content = $('.inactive-members');
            toggle?.classList.toggle('collapsed');
            content?.classList.toggle('collapsed');
            return;
        }

        // Contact section toggle
        if (e.target.closest('.contact-header')) {
            state.contactsCollapsed = !state.contactsCollapsed;
            $('.contact-header .section-toggle')?.classList.toggle('collapsed', state.contactsCollapsed);
            $('.contact-body')?.classList.toggle('collapsed', state.contactsCollapsed);
            return;
        }

        // Contact tabs
        const contactTab = e.target.closest('.contact-tab');
        if (contactTab) {
            $$('.contact-tab').forEach(t => t.classList.remove('active'));
            contactTab.classList.add('active');
            const type = contactTab.dataset.contact;
            const contactContent = $('#contactContent');
            if (contactContent && state.activeMembers) {
                if (type === 'phone') {
                    contactContent.innerHTML = renderPhoneList(state.activeMembers);
                } else {
                    contactContent.innerHTML = renderEmailList(state.activeMembers);
                }
            }
            return;
        }

        // Header buttons
        if (e.target.closest('#btnAddChoir')) { openChoirModal(); return; }
        if (e.target.closest('#btnEditChoir')) { openChoirModal(state.currentChoirId); return; }
        if (e.target.closest('#btnAddMember')) { openMemberModal(); return; }
        if (e.target.closest('#btnEmailSchedule')) { handleEmailScheduleToChoir(state.currentChoirId); return; }
        if (e.target.closest('#btnGenerateList')) { generateChoirListPDF(state.currentChoirId); return; }
        if (e.target.closest('#btnNameTags')) { generateNameTagsPDF(state.currentChoirId); return; }
        if (e.target.closest('#btnPrintLabels')) { printMemberLabels(state.currentChoirId); return; }
        if (e.target.closest('#btnSeatingChart')) { toggleSeatingChart(); return; }
        if (e.target.closest('#btnChoirJournal')) {   // Chor-Journal (ChoirJournal.js, api/choir-journal.php)
            const choir = state.choirs.find(c => String(c.id) === String(state.currentChoirId));
            if (choir) import('/modules/Choir/ChoirJournal.js').then(m => m.openChoirJournal(choir));
            return;
        }
        if (e.target.closest('#btnPracticePage')) {   // Übungsseite (PracticePage.js, api/practice.php)
            const choir = state.choirs.find(c => String(c.id) === String(state.currentChoirId));
            if (choir) import('/modules/Choir/PracticePage.js').then(m => m.openPracticePage(choir));
            return;
        }
        if (e.target.closest('#btnAddSubstitute')) { openSubstituteModal(); return; }
        if (e.target.closest('#btnPrintSubstitutes')) { printSubstituteList(); return; }

        // Mitgliedskarte: ein Klick oeffnet das Mitglieder-Fenster. Die
        // Aktions-Buttons der Karte sind oben schon abgefangen; Kontaktlinks
        // (mailto:/tel:) bleiben hier ausgenommen.
        const memberCard = e.target.closest('.member-card[data-member-id]');
        if (memberCard && !e.target.closest('a[href]')) {
            openMemberInfo(memberCard.dataset.memberId);
            return;
        }
    });
}

// ============================================================
// VIEW SWITCHING
// ============================================================

function selectChoir(choirId) {
    // Close seating chart if open and switching choirs
    if (state.seatingChartActive) {
        destroySeatingChart();
        state.seatingChartActive = false;
        const sidebar = $('.choir-sidebar');
        if (sidebar) sidebar.style.display = '';
    }
    state.currentChoirId = choirId;
    state.currentView = 'choir';
    writeRoute();
    renderSidebar();
    renderChoirDetail();
}

function showView(viewName) {
    if (state.seatingChartActive) {
        destroySeatingChart();
        state.seatingChartActive = false;
        const sidebar = $('.choir-sidebar');
        if (sidebar) sidebar.style.display = '';
    }
    state.currentView = viewName;
    state.currentChoirId = null;
    writeRoute();
    renderSidebar();

    switch(viewName) {
        case 'substitutes':
            renderSubstitutesView();
            break;
        case 'musicians':
            renderMusiciansView();
            break;
        case 'contacts':
            renderContactsView();
            break;
        case 'birthdays':
            renderBirthdaysView();
            break;
        default:
            renderEmptyState();
    }
}

function renderEmptyState() {
    const content = $('#choirContent');
    if (!content) return;

    // Switcher-Header mitrendern, damit man auch ohne ausgewählten Chor navigieren kann.
    content.innerHTML = `
        ${reportHeader('Select a Choir')}
        <div class="empty-state">
            <div class="empty-icon">&#127925;</div>
            <h3>Select a Choir</h3>
            <p>Choose a choir or group above to view and manage its members.</p>
        </div>
    `;
}

// ============================================================
// CHOIR DETAIL VIEW
// ============================================================

// Ensemble-Ansicht: Mitglieder nach ihrer Rolle in der Gruppe (ChoirMembers.Role) bzw. ihren
// Instrumenten (Benutzer.Instruments) — Stimmlagen spielen hier keine Rolle.
const VOCAL_ROLE = /cantor|singer|vocal|voice|soprano|alto|tenor|baritone|^bass\b(?!.*(player|guitar))/i;
function ensembleKind(m) {
    const role = String(m.Role || '').trim();
    if (role && VOCAL_ROLE.test(role)) return 'vocals';
    if (role || String(m.user?.Instruments || '').trim()) return 'instruments';
    return 'none';
}

function ensembleSectionsHtml(activeMembers) {
    const groups = { vocals: [], instruments: [], none: [] };
    activeMembers.forEach(member => {
        const user = state.users.find(u => String(u.id) === String(member.BenutzerID));
        if (!user) return;
        const m = { ...member, user, voiceLabel: '' };
        groups[ensembleKind(m)].push(m);
    });
    const byRole = (x, y) => String(x.Role || x.user.Instruments || '').localeCompare(String(y.Role || y.user.Instruments || ''))
        || `${x.user.Nachname || ''}`.localeCompare(`${y.user.Nachname || ''}`);
    const section = (title, list, hint = '') => `
        <div class="role-section">
            <div class="role-section-header">
                <h4>${title}</h4>
                <span class="voice-count">${list.length}</span>
            </div>
            <div class="role-section-members">
                ${list.length ? list.sort(byRole).map(m => renderMemberCard(m, { flat: true })).join('') : '<div class="voice-empty">No members</div>'}
            </div>
            ${hint ? `<div class="voice-empty" style="padding:4px 12px 10px">${hint}</div>` : ''}
        </div>`;
    return section('&#127908; Vocals', groups.vocals)
        + section('&#127928; Instruments', groups.instruments)
        + (groups.none.length ? section('No role yet', groups.none, 'Click &ldquo;+ Role&rdquo; to add the instrument or what they sing.') : '');
}

function renderChoirDetail() {
    const content = $('#choirContent');
    if (!content) return;

    const choir = state.choirs.find(c => String(c.id) === String(state.currentChoirId));
    if (!choir) {
        renderEmptyState();
        return;
    }

    // Separate active and inactive members
    const allMembers = state.choirMembers.filter(m =>
        String(m.ChoirID) === String(choir.id)
    );
    const activeMembers = allMembers.filter(m => m.Active !== false && m.Active !== 'false');
    const inactiveMembers = allMembers.filter(m => m.Active === false || m.Active === 'false');

    // Nicht-Chor-Gruppen (Priests, Music Groups): flache Mitgliederliste ohne Stimmgruppen
    if (isNonChoirGroup(choir)) {
        renderGroupDetail(choir, content, activeMembers, inactiveMembers);
        return;
    }

    // Ensemble (Choirs.GroupType): keine Stimmgruppen — Gesang / Instrumente nach der Rolle in der Gruppe
    const ens = isEnsemble(choir);
    const ensembleHtml = ens ? ensembleSectionsHtml(activeMembers) : '';

    // Group active members by main voice category
    const mainVoiceGroups = {
        'Soprano': { name: 'Soprano', color: VOICE_COLORS['Soprano'], members: [] },
        'Alto': { name: 'Alto', color: VOICE_COLORS['Alto'], members: [] },
        'Tenor': { name: 'Tenor', color: VOICE_COLORS['Tenor'], members: [] },
        'Bass': { name: 'Bass', color: VOICE_COLORS['Bass'], members: [] }
    };

    const unassignedMembers = [];
    const roleMembers = [];   // ohne Stimmlage, aber mit Rolle (Instrumente, Leitung …)

    const getMainVoice = (voiceName) => {
        if (!voiceName) return null;
        const v = voiceName.toUpperCase();
        if (v.startsWith('S') || v.includes('SOPRAN')) return 'Soprano';
        if (v.startsWith('A') || v.includes('ALT')) return 'Alto';
        if (v.startsWith('T') || v.includes('TENOR')) return 'Tenor';
        if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) return 'Bass';
        return null;
    };

    activeMembers.forEach(member => {
        const user = state.users.find(u => String(u.id) === String(member.BenutzerID));
        if (!user) return;

        // Voice aus Benutzer-Tabelle lesen (nicht aus ChoirMembers)
        const voicePart = state.voiceParts.find(v => String(v.id) === String(user.VoiceID));
        const voiceName = voicePart?.Voice || '';
        const mainVoice = getMainVoice(voiceName);

        const memberData = {
            ...member,
            user,
            voiceLabel: voiceName || ''
        };

        if (mainVoice && mainVoiceGroups[mainVoice]) {
            mainVoiceGroups[mainVoice].members.push(memberData);
        } else if (String(member.Role || '').trim()) {
            roleMembers.push(memberData);
        } else {
            unassignedMembers.push(memberData);
        }
    });

    // Rehearsal info
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const rehearsalDay = choir.RehearsalDay !== null && choir.RehearsalDay !== ''
        ? days[parseInt(choir.RehearsalDay)]
        : null;
    const rehearsalTime = choir.RehearsalTime || '';

    // Service info
    const serviceDay = choir.ServiceDay !== null && choir.ServiceDay !== ''
        ? days[parseInt(choir.ServiceDay)]
        : null;
    const serviceTime = choir.ServiceTime || '';

    // Frequency label
    const FREQ_LABELS = { '1': '1st of Month', '2': '2nd of Month', '3': '3rd of Month', '4': '4th of Month' };
    const freqLabel = choir.ServiceType === 'ondemand' ? 'On Demand'
        : choir.ServiceFrequency ? FREQ_LABELS[choir.ServiceFrequency] || ''
        : 'Weekly';

    content.innerHTML = `
        <div class="choir-detail">
            <div class="choir-header toolbar-card">
                <div class="choir-header-top">
                    ${choirNameWrap(choir.Name || 'Unnamed Choir', choir.Color || '#CC9500')}
                    <div class="choir-actions">
                    <button class="btn btn-secondary" id="btnAddChoir" title="Add Choir">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                        </svg>
                        Add Choir
                    </button>
                    <button class="btn btn-outline" id="btnChoirJournal" title="Notes after rehearsals and services">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
                            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
                            <line x1="9" y1="7" x2="16" y2="7"></line>
                            <line x1="9" y1="11" x2="14" y2="11"></line>
                        </svg>
                        Journal
                    </button>
                    <button class="btn btn-outline" id="btnPracticePage" title="Practice page: music, recordings and videos for members to prepare at home"${(ens || !practiceEnabled(choir.id)) ? ' style="display:none"' : ''}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M9 18V5l12-2v13"></path>
                            <circle cx="6" cy="18" r="3"></circle>
                            <circle cx="18" cy="16" r="3"></circle>
                        </svg>
                        Practice
                    </button>
                    <button class="btn btn-outline" id="btnSeatingChart" title="Seating Chart"${ens ? ' style="display:none"' : ''}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="3" y="3" width="7" height="7" rx="1"></rect>
                            <rect x="14" y="3" width="7" height="7" rx="1"></rect>
                            <rect x="3" y="14" width="7" height="7" rx="1"></rect>
                            <rect x="14" y="14" width="7" height="7" rx="1"></rect>
                        </svg>
                        Seating
                    </button>
                    <button class="btn btn-outline" id="btnGenerateList" title="Generate choir list PDF">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                            <line x1="16" y1="13" x2="8" y2="13"></line>
                            <line x1="16" y1="17" x2="8" y2="17"></line>
                        </svg>
                        ${ens ? 'Member List' : 'Choir List'}
                    </button>
                    <button class="btn btn-outline" id="btnNameTags" title="Generate name tags PDF">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="2" y="4" width="20" height="16" rx="2"></rect>
                            <line x1="7" y1="12" x2="17" y2="12"></line>
                            <line x1="9" y1="16" x2="15" y2="16"></line>
                        </svg>
                        Name Tags
                    </button>
                    <button class="btn btn-outline" id="btnPrintLabels" title="Print member name labels (label sheet)">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                            <line x1="7" y1="7" x2="7.01" y2="7"></line>
                        </svg>
                        Labels
                    </button>
                    <button class="btn btn-outline" id="btnEmailSchedule" title="Email choir schedule to all members">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                            <line x1="16" y1="2" x2="16" y2="6"></line>
                            <line x1="8" y1="2" x2="8" y2="6"></line>
                            <line x1="3" y1="10" x2="21" y2="10"></line>
                            <path d="M16 14l-4 4-2-2"></path>
                        </svg>
                        Email Schedule
                    </button>
                    <button class="btn btn-outline" id="btnEditChoir" title="Edit choir settings">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                        </svg>
                        Edit
                    </button>
                    <button class="btn btn-primary" id="btnAddMember">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
                            <circle cx="8.5" cy="7" r="4"></circle>
                            <line x1="20" y1="8" x2="20" y2="14"></line>
                            <line x1="23" y1="11" x2="17" y2="11"></line>
                        </svg>
                        Add Member
                    </button>
                    </div>
                </div>
                <div class="choir-meta">
                    ${serviceDay ? `
                        <span>&#9962; ${serviceDay}${serviceTime ? ` at ${formatTime12(serviceTime)}` : ''} (${freqLabel})</span>
                    ` : choir.ServiceType === 'ondemand' ? `
                        <span>&#9962; On Demand</span>
                    ` : ''}
                    ${rehearsalDay ? `
                        <span>&#127925; ${rehearsalDay}${rehearsalTime ? ` at ${formatTime12(rehearsalTime)}` : ''}</span>
                    ` : ''}
                    <span>&#128101; ${activeMembers.length} member${activeMembers.length !== 1 ? 's' : ''}</span>
                    ${choirLeadersHtml(choir)}
                </div>
            </div>

            <!-- Voice Sections: 2x2 Grid with collapsible pairs (Ensembles: Gesang/Instrumente) -->
            ${ens ? ensembleHtml : `<div class="voice-sections">
                ${['Soprano', 'Alto', 'Tenor', 'Bass'].map(key => {
                    const group = mainVoiceGroups[key];
                    const pairKey = (key === 'Soprano' || key === 'Alto') ? 'sopranoAlto' : 'tenorBass';
                    const isCollapsed = state.collapsedVoices[pairKey];
                    return `
                        <div class="voice-section" data-voice-pair="${pairKey}">
                            <div class="voice-header clickable" data-toggle-pair="${pairKey}" style="--voice-color: ${group.color}; background: ${group.color}">
                                <span class="voice-toggle ${isCollapsed ? 'collapsed' : ''}">&#9660;</span>
                                <h4>${escapeHtml(group.name)}</h4>
                                <span class="voice-count">${group.members.length}</span>
                            </div>
                            <div class="voice-members ${isCollapsed ? 'collapsed' : ''}" data-voice="${key}">
                                ${group.members.length === 0
                                    ? '<div class="voice-empty">No members</div>'
                                    : group.members.map(m => renderMemberCard(m)).join('')
                                }
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>`}

            ${!ens && roleMembers.length > 0 ? `
                <div class="role-section">
                    <div class="role-section-header">
                        <h4>Instruments &amp; other roles</h4>
                        <span class="voice-count">${roleMembers.length}</span>
                    </div>
                    <div class="role-section-members">
                        ${roleMembers.map(m => renderMemberCard(m, { roleOnly: true })).join('')}
                    </div>
                </div>
            ` : ''}

            ${!ens && unassignedMembers.length > 0 ? `
                <div class="unassigned-section">
                    <div class="unassigned-header">
                        <h4>&#9888; Unassigned</h4>
                        <span class="voice-count">${unassignedMembers.length}</span>
                    </div>
                    <div class="unassigned-members">
                        ${unassignedMembers.map(m => renderMemberCard(m)).join('')}
                    </div>
                </div>
            ` : ''}

            ${inactiveMembers.length > 0 ? `
                <div class="inactive-section">
                    <div class="inactive-header" data-toggle="inactive">
                        <span class="section-toggle collapsed">&#9660;</span>
                        <h4>Inactive Members</h4>
                        <span class="voice-count">${inactiveMembers.length}</span>
                    </div>
                    <div class="inactive-members collapsed">
                        ${inactiveMembers.map(m => {
                            const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
                            if (!user) return '';
                            // Voice aus Benutzer-Tabelle lesen
                            const voicePart = state.voiceParts.find(v => String(v.id) === String(user.VoiceID));
                            return renderMemberCard({ ...m, user, voiceLabel: voicePart?.Voice || '' }, ens ? { flat: true } : {});
                        }).filter(Boolean).join('')}
                    </div>
                </div>
            ` : ''}

            <div class="contact-section ${state.contactsCollapsed ? 'collapsed' : ''}">
                <div class="contact-header" data-toggle="contacts">
                    <span class="section-toggle ${state.contactsCollapsed ? 'collapsed' : ''}">&#9660;</span>
                    <h3>&#128222; Quick Contact</h3>
                </div>
                <div class="contact-body ${state.contactsCollapsed ? 'collapsed' : ''}">
                    <div class="contact-tabs">
                        <button class="contact-tab active" data-contact="phone">Phone List</button>
                        <button class="contact-tab" data-contact="email">Email List</button>
                    </div>
                    <div id="contactContent">
                        ${renderPhoneList(activeMembers)}
                    </div>
                </div>
            </div>
        </div>
    `;

    // Store activeMembers in state for contact tab delegation
    state.activeMembers = activeMembers;
}

// Detail-Ansicht für Nicht-Chor-Gruppen: flache Mitgliederliste, keine Stimmgruppen,
// keine chor-spezifischen Aktionen (Seating, Name Tags, Choir List, Email Schedule)
function renderGroupDetail(choir, content, activeMembers, inactiveMembers) {
    const withUser = (m) => {
        const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
        return user ? { ...m, user, voiceLabel: '' } : null;
    };
    const byName = (a, b) =>
        `${a.user.Nachname || ''} ${a.user.Vorname || ''}`.localeCompare(`${b.user.Nachname || ''} ${b.user.Vorname || ''}`);
    const members = activeMembers.map(withUser).filter(Boolean).sort(byName);
    const inactive = inactiveMembers.map(withUser).filter(Boolean).sort(byName);

    content.innerHTML = `
        <div class="choir-detail">
            <div class="choir-header toolbar-card">
                <div class="choir-header-top">
                    ${choirNameWrap(choir.Name || 'Unnamed Group', choir.Color || '#CC9500')}
                    <div class="choir-actions">
                    <button class="btn btn-secondary" id="btnAddChoir" title="Add Choir">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                        Add Choir
                    </button>
                    <button class="btn btn-outline" id="btnEditChoir" title="Edit group settings">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                        </svg>
                        Edit
                    </button>
                    <button class="btn btn-primary" id="btnAddMember">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
                            <circle cx="8.5" cy="7" r="4"></circle>
                            <line x1="20" y1="8" x2="20" y2="14"></line>
                            <line x1="23" y1="11" x2="17" y2="11"></line>
                        </svg>
                        Add Member
                    </button>
                    </div>
                </div>
                <div class="choir-meta">
                    <span>&#128101; ${members.length} member${members.length !== 1 ? 's' : ''}</span>
                    ${choirLeadersHtml(choir)}
                </div>
            </div>

            <div class="group-members">
                ${members.length === 0
                    ? '<div class="voice-empty">No members</div>'
                    : members.map(m => renderMemberCard(m, { flat: true })).join('')
                }
            </div>

            ${inactive.length > 0 ? `
                <div class="inactive-section">
                    <div class="inactive-header" data-toggle="inactive">
                        <span class="section-toggle collapsed">&#9660;</span>
                        <h4>Inactive Members</h4>
                        <span class="voice-count">${inactive.length}</span>
                    </div>
                    <div class="inactive-members collapsed">
                        ${inactive.map(m => renderMemberCard(m, { flat: true })).join('')}
                    </div>
                </div>
            ` : ''}

            <div class="contact-section ${state.contactsCollapsed ? 'collapsed' : ''}">
                <div class="contact-header" data-toggle="contacts">
                    <span class="section-toggle ${state.contactsCollapsed ? 'collapsed' : ''}">&#9660;</span>
                    <h3>&#128222; Quick Contact</h3>
                </div>
                <div class="contact-body ${state.contactsCollapsed ? 'collapsed' : ''}">
                    <div class="contact-tabs">
                        <button class="contact-tab active" data-contact="phone">Phone List</button>
                        <button class="contact-tab" data-contact="email">Email List</button>
                    </div>
                    <div id="contactContent">
                        ${renderPhoneList(activeMembers)}
                    </div>
                </div>
            </div>
        </div>
    `;

    // Store activeMembers in state for contact tab delegation
    state.activeMembers = activeMembers;
}

function renderMemberCard(member, opts = {}) {
    const user = member.user;
    const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || user.Email || 'Unknown';
    const initials = getInitials(name);
    // Section Leader is now stored in Benutzer table, not ChoirMembers
    const isSL = isSectionLeader(user);
    const isActive = member.Active !== false && member.Active !== 'false';
    const voiceLabel = member.voiceLabel || '';

    // Voice badge is clickable to change voice (hidden for flat group lists)
    const voiceBadgeHtml = opts.flat || opts.roleOnly ? ''   // Instrumente/Leitung: keine Stimmlage nötig
        : voiceLabel
        ? `<button class="voice-badge voice-clickable" data-action="change-voice" data-user-id="${user.id}" title="Click to change voice">${escapeHtml(voiceLabel)}</button>`
        : `<button class="voice-badge voice-unassigned voice-clickable" data-action="change-voice" data-user-id="${user.id}" title="Click to assign voice">Unassigned</button>`;

    return `
        <div class="member-card ${!isActive ? 'inactive' : ''}" data-member-id="${member.id}" title="Click for member details">
            <div class="member-avatar">${initials}</div>
            <div class="member-info">
                <div class="member-name-row">
                    <span class="member-name">${escapeHtml(name)}</span>
                    ${voiceBadgeHtml}
                    ${isSL && !opts.flat ? '<span class="badge-sl">SL</span>' : ''}
                    <button class="member-role${member.Role ? '' : ' is-empty'}" data-action="edit-role" data-member-id="${member.id}"
                            title="Role in this group — click to edit">${escapeHtml(member.Role || '+ Role')}</button>
                </div>
            </div>
            <div class="member-actions">
                ${opts.flat ? '' : `
                <button class="btn-icon ${isSL ? 'btn-sl-active' : 'btn-sl'}" data-action="toggle-sl" data-member-id="${member.id}"
                        title="${isSL ? 'Remove Section Leader' : 'Make Section Leader'}">
                    &#9733;
                </button>`}
                <button class="btn-icon btn-toggle-active${isActive ? '' : ' is-paused'}" data-action="toggle-active" data-member-id="${member.id}"
                        title="${isActive ? 'Pause \u2014 mark as inactive' : 'Reactivate \u2014 mark as active'}">
                    ${isActive ? PAUSE_ICON : PLAY_ICON}
                </button>
                <button class="btn-icon btn-remove" data-action="remove-member" data-member-id="${member.id}" title="Remove from choir">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="18" y1="6" x2="6" y2="18"></line>
                        <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                </button>
            </div>
        </div>
    `;
}

function renderPhoneList(members) {
    if (members.length === 0) {
        return '<p class="empty-message">No members in this choir.</p>';
    }

    const rows = members.map(m => {
        const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
        if (!user) return '';
        const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown';
        const phone = formatUsPhone(user.Phone || user.Telefon) || '-';
        return `
            <tr>
                <td>${escapeHtml(name)}</td>
                <td><a href="tel:${escapeHtml(phone)}">${escapeHtml(phone)}</a>${textLink(phone)}</td>
            </tr>
        `;
    }).filter(Boolean).join('');

    return `
        <table class="contacts-table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Phone</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
    `;
}

function renderEmailList(members) {
    if (members.length === 0) {
        return '<p class="empty-message">No members in this choir.</p>';
    }

    const rows = members.map(m => {
        const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
        if (!user) return '';
        const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown';
        const email = user.Email || user.email || '-';
        return `
            <tr>
                <td>${escapeHtml(name)}</td>
                <td><a href="mailto:${email}">${escapeHtml(email)}</a></td>
            </tr>
        `;
    }).filter(Boolean).join('');

    return `
        <table class="contacts-table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Email</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
    `;
}

// ============================================================
// SUBSTITUTES VIEW
// ============================================================

function renderSubstitutesView() {
    const content = $('#choirContent');
    if (!content) return;
    // Payroll-Profile (nur Admins lesbar) für den Hinweis „employed elsewhere“ — einmal nachladen, dann neu zeichnen
    if (authService.isAdmin() && !state.payProfiles && !state.payProfilesLoading) {
        state.payProfilesLoading = true;
        fetch('/api/timesheets.php?action=employment', { credentials: 'same-origin' }).then(r => r.json()).then(d => {
            state.payProfiles = new Map((d.employment || []).map(f => [String(f.BenutzerID), f]));
        }).catch(() => { state.payProfiles = new Map(); }).finally(() => { state.payProfilesLoading = false; if (state.currentView === 'substitutes' || document.querySelector('.substitutes-view')) renderSubstitutesView(); });
    }

    // Substitutes sind Benutzer mit IsSubstitute=true
    const allSubs = state.users.filter(u => u.IsSubstitute === true || u.IsSubstitute === 'true');
    const cantorCount = allSubs.filter(isSubCantor).length;
    const subs = allSubs
        .filter(u => !state.subOnlyCantors || isSubCantor(u))   // „Only cantors“ (23.11.2026)
        .sort((a, b) => {
            // „Cantors first“ (22.11.2026): Kantoren oben, darunter alphabetisch
            if (state.subSort === 'cantor') {
                const d = Number(isSubCantor(b)) - Number(isSubCantor(a));
                if (d) return d;
            }
            const nameA = `${a.Nachname || ''} ${a.Vorname || ''}`;
            const nameB = `${b.Nachname || ''} ${b.Vorname || ''}`;
            return nameA.localeCompare(nameB);
        });

    // Group by main voice category (like Choir)
    const voiceGroups = {
        'Soprano': { name: 'Soprano', color: VOICE_COLORS['Soprano'], subs: [] },
        'Alto': { name: 'Alto', color: VOICE_COLORS['Alto'], subs: [] },
        'Tenor': { name: 'Tenor', color: VOICE_COLORS['Tenor'], subs: [] },
        'Bass': { name: 'Bass', color: VOICE_COLORS['Bass'], subs: [] }
    };
    const unassignedSubs = [];

    const getMainVoice = (voiceName) => {
        if (!voiceName) return null;
        const v = voiceName.toUpperCase();
        if (v.startsWith('S') || v.includes('SOPRAN')) return 'Soprano';
        if (v.startsWith('A') || v.includes('ALT')) return 'Alto';
        if (v.startsWith('T') || v.includes('TENOR')) return 'Tenor';
        if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) return 'Bass';
        return null;
    };

    subs.forEach(sub => {
        const voicePart = state.voiceParts.find(v => String(v.id) === String(sub.VoiceID));
        const voiceName = voicePart?.Voice || '';
        const mainVoice = getMainVoice(voiceName);

        const subData = {
            ...sub,
            voiceLabel: mainVoice || ''  // Nur Hauptstimme (Soprano, Alto, Tenor, Bass)
        };

        if (mainVoice && voiceGroups[mainVoice]) {
            voiceGroups[mainVoice].subs.push(subData);
        } else {
            unassignedSubs.push(subData);
        }
    });

    // Druckliste (16.12.2026): dieselbe Auswahl/Sortierung wie auf dem Bildschirm
    state.subPrint = {
        groups: [...['Soprano', 'Alto', 'Tenor', 'Bass'].map(k => [k, voiceGroups[k].subs]), ['Unassigned', unassignedSubs]].filter(([, l]) => l.length),
        onlyCantors: !!state.subOnlyCantors,
    };

    content.innerHTML = `
        ${reportHeader('Substitute Pool')}
        <div class="substitutes-view">
            <div class="substitutes-header">
                <div class="substitutes-info">
                    <h2>&#128101; Substitute Pool</h2>
                    <span class="substitutes-count">${state.subOnlyCantors ? `${subs.length} cantors (of ${allSubs.length} substitutes)` : `${subs.length} substitutes · ${cantorCount} cantors`}</span>
                    <span class="sub-sort" role="group" aria-label="Sort">
                        <span class="sub-sort-label">Sort:</span>
                        <button type="button" class="sub-sort-btn${state.subSort !== 'cantor' ? ' is-on' : ''}" data-action="sub-sort" data-sort="name">A–Z</button>
                        <button type="button" class="sub-sort-btn${state.subSort === 'cantor' ? ' is-on' : ''}" data-action="sub-sort" data-sort="cantor">Cantors first</button>
                        <button type="button" class="sub-sort-btn sub-filter-btn${state.subOnlyCantors ? ' is-on' : ''}" data-action="sub-only-cantors" title="Show only substitutes who also sing as cantor">🎤 Only cantors</button>
                    </span>
                </div>
                <span class="sub-header-actions">
                <button class="btn btn-outline" id="btnPrintSubstitutes" title="Substitute list as PDF (landscape) to print">🖨️ Print</button>
                <button class="btn btn-primary" id="btnAddSubstitute">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                    Add Substitute
                </button>
                </span>
            </div>

            ${subs.length === 0 ? `
                <div class="empty-state">
                    <div class="empty-icon">&#128101;</div>
                    <h3>No Substitutes</h3>
                    <p>Add substitute singers to your pool.</p>
                </div>
            ` : `
                <!-- Voice Sections: 2x2 Grid -->
                <div class="voice-sections">
                    ${['Soprano', 'Alto', 'Tenor', 'Bass'].map(key => {
                        const group = voiceGroups[key];
                        const pairKey = (key === 'Soprano' || key === 'Alto') ? 'sopranoAlto' : 'tenorBass';
                        const isCollapsed = state.collapsedVoices[pairKey];
                        return `
                            <div class="voice-section" data-voice-pair="${pairKey}">
                                <div class="voice-header clickable" data-toggle-pair="${pairKey}" style="--voice-color: ${group.color}; background: ${group.color}">
                                    <span class="voice-toggle ${isCollapsed ? 'collapsed' : ''}">&#9660;</span>
                                    <h4>${escapeHtml(group.name)}</h4>
                                    <span class="voice-count">${group.subs.length}</span>
                                </div>
                                <div class="voice-members ${isCollapsed ? 'collapsed' : ''}" data-voice="${key}">
                                    ${group.subs.length === 0
                                        ? '<div class="voice-empty">No substitutes</div>'
                                        : group.subs.map(s => renderSubstituteCard(s)).join('')
                                    }
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>

                ${unassignedSubs.length > 0 ? `
                    <div class="unassigned-section">
                        <div class="unassigned-header">
                            <h4>&#9888; Unassigned</h4>
                            <span class="voice-count">${unassignedSubs.length}</span>
                        </div>
                        <div class="unassigned-members">
                            ${unassignedSubs.map(s => renderSubstituteCard(s)).join('')}
                        </div>
                    </div>
                ` : ''}
            `}
        </div>
    `;

    // All event listeners handled by delegation on #choirContent in setupEventListeners()
}

/** Ampel grün/gelb/rot (Benutzer.SubRating, Migration 232, nur Admins) — Klick setzt, Klick auf die aktive Farbe löscht. */
const SUB_RATINGS = [['green', 'Good — would book again'], ['yellow', 'Okay / with reservations'], ['red', 'Not again']];
function ratingLights(sub) {
    if (!authService.isAdmin()) return '';
    const cur = sub.SubRating || '';
    return `<span class="sub-rating" title="Your rating (only admins see it)">${SUB_RATINGS.map(([c, t]) =>
        `<button type="button" class="sub-light sub-light-${c}${cur === c ? ' is-on' : ''}" data-action="sub-rating" data-user-id="${sub.id}" data-rating="${c}" title="${t}${cur === c ? ' — click to clear' : ''}"></button>`).join('')}</span>`;
}
/** Kommentar (Benutzer.SubComment, nur Admins): 💬 klappt ein Feld auf, Speichern beim Verlassen. */
function commentBits(sub) {
    if (!authService.isAdmin()) return { btn: '', box: '' };
    const c = sub.SubComment || '';
    const open = state.subCommentOpen === String(sub.id);
    return {
        btn: `<button type="button" class="contact-link sub-comment-btn${c ? ' has-comment' : ''}" data-action="sub-comment" data-user-id="${sub.id}" title="${c ? escapeHtml(c) : 'Add a comment (only admins see it)'}">💬</button>`,
        box: open ? `<textarea class="sub-comment-input" data-sub-comment="${sub.id}" rows="2" placeholder="Comment — only admins see it">${escapeHtml(c)}</textarea>`
            : (c ? `<div class="sub-comment-text" data-action="sub-comment" data-user-id="${sub.id}" title="Click to edit">${escapeHtml(c)}</div>` : ''),
    };
}
/** Woanders angestellt (Payroll-Profil „… elsewhere“, mit Arbeitgeber) bzw. bei OLQA angestellt. */
/** Andere Kirche (Benutzer.OtherChurch, Migration 258, 16.12.2026): reine Markierung, unabhängig vom Zahlungsweg. */
function otherChurchBadge(sub) {
    const ch = String(sub.OtherChurch || '').trim();
    if (!ch) return '';
    const generic = /^other church$/i.test(ch);
    return `<span class="other-church-badge" title="Sings or works at ${generic ? 'another church' : escapeHtml(ch)}">⛪ ${generic ? 'Other church' : escapeHtml(ch)}</span>`;
}

function employedBadge(sub) {
    const p = state.payProfiles?.get(String(sub.id));
    const m = p?.PayMethod || '';
    // Kirche schon als ⛪ markiert → derselbe Name nicht noch einmal als 🏢
    if (/_elsewhere$/.test(m) && String(sub.OtherChurch || '').trim() && String(p.Employer || '').trim().toLowerCase() === String(sub.OtherChurch).trim().toLowerCase()) return '';
    if (/_elsewhere$/.test(m)) {
        const emp = String(p.Employer || '').trim();
        return `<span class="sub-employed" title="Payroll profile: ${m.startsWith('exempt') ? 'Exempt' : 'Non-exempt'} elsewhere${emp ? ' — ' + escapeHtml(emp) : ''}">🏢 ${emp ? escapeHtml(emp) : 'Employed elsewhere'}</span>`;
    }
    if (/_olqa$/.test(m)) return `<span class="sub-employed sub-employed-olqa" title="Payroll profile: ${m.startsWith('exempt') ? 'Exempt' : 'Non-exempt'} at OLQA">OLQA staff</span>`;
    return '';
}
async function saveSubField(userId, fields) {
    const user = state.users.find(u => String(u.id) === String(userId));
    if (!user) return;
    try {
        if (!await dataService.update('Benutzer', userId, fields)) throw new Error('Update failed');
        Object.assign(user, fields);
    } catch (error) {
        logger.error('Failed to save substitute field', error);
        notify.error('Could not save');
    }
    renderSubstitutesView();
}

/** „Schon singen gehört“ (Benutzer.SubHeardAt, Migration 177) — Klick schaltet um. */
function heardBadge(sub) {
    const d = sub.SubHeardAt ? String(sub.SubHeardAt).slice(0, 10) : '';
    const when = d ? formatDay(d, 'medium') : '';
    return d
        ? `<button class="heard-badge is-heard" data-action="toggle-heard" data-user-id="${sub.id}" title="Heard them sing (marked ${escapeHtml(when)}) — click to undo">👂 Heard</button>`
        : `<button class="heard-badge" data-action="toggle-heard" data-user-id="${sub.id}" title="Click once you have heard them sing">Not heard yet</button>`;
}

async function toggleSubHeard(userId) {
    const user = state.users.find(u => String(u.id) === String(userId));
    if (!user) return;
    const value = user.SubHeardAt ? null : parishToday();
    try {
        if (!await dataService.update('Benutzer', userId, { SubHeardAt: value })) throw new Error('Update failed');
        user.SubHeardAt = value;
        renderSubstitutesView();
    } catch (error) {
        logger.error('Failed to update heard mark', error);
        notify.error('Could not save');
    }
}

/** Kann auch Kantor (22.11.2026): Häkchen „Kantor“ am Benutzer oder „cantor“ in den Notizen (so hat Elizabeth es eingetragen). */
/** Substitute-Liste drucken (16.12.2026): PDF im Querformat (jsPDF + autoTable, Safari ignoriert @page landscape),
 *  nach Stimme gruppiert, wie gerade gefiltert/sortiert — Name, Kantor, Telefon, E-Mail, andere Kirche, gehört, Notizen. */
async function loadJsPdfTable() {
    const add = src => new Promise((res, rej) => { const sc = Object.assign(document.createElement('script'), { src }); sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); });
    if (!window.jspdf) await add('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    if (!window.jspdf.jsPDF.API.autoTable) await add('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js');
    return window.jspdf.jsPDF;
}
async function printSubstituteList() {
    const sp = state.subPrint;
    if (!sp || !sp.groups.length) { notify.warning('No substitutes to print'); return; }
    const win = window.open('', '_blank');   // sofort öffnen, sonst blockt der Browser das Fenster nach dem Laden
    try {
        const jsPDF = await loadJsPdfTable();
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
        const W = pdf.internal.pageSize.getWidth(), M = 30;
        const total = sp.groups.reduce((n, [, l]) => n + l.length, 0);
        const title = 'Substitute Pool' + (sp.onlyCantors ? ' \u2014 cantors' : '');
        const sub = `${total} substitutes \u00b7 ${formatDay(parishToday(), 'long')}`;
        // Ampel (Benutzer.SubRating) nur für Admins — wie auf dem Bildschirm (17.12.2026)
        const showRating = authService.isAdmin();
        const LIGHT = { green: [34, 197, 94], yellow: [234, 179, 8], red: [239, 68, 68] };
        const cols = showRating ? 7 : 6;
        const body = [];
        for (const [g, list] of sp.groups) {
            body.push([{ content: `${g.toUpperCase()} (${list.length})`, colSpan: cols, styles: { fillColor: [226, 232, 240], fontStyle: 'bold', textColor: [30, 41, 59] } }]);
            for (const u of list) body.push([
                `${u.Vorname || ''} ${u.Nachname || ''}`.trim() + (isSubCantor(u) ? '\n(cantor)' : ''),
                formatUsPhone(u.Phone || u.Telefon) || '',
                u.Email || '',
                String(u.OtherChurch || '').trim(),
                u.SubHeardAt ? 'yes' : '',
                ...(showRating ? [{ content: '', rating: LIGHT[u.SubRating] ? u.SubRating : '' }] : []),
                String(u.SubstituteNotes || '').trim(),
            ]);
        }
        pdf.autoTable({
            head: [['Name', 'Phone', 'Email', 'Other church', 'Heard', ...(showRating ? ['Rating'] : []), 'Notes']],
            body, theme: 'grid', margin: { top: 52, left: M, right: M, bottom: 28 },
            styles: { font: 'helvetica', fontSize: 8, cellPadding: 3, overflow: 'linebreak', valign: 'top', lineColor: [190, 190, 190], lineWidth: 0.4 },
            headStyles: { fillColor: [30, 58, 95], textColor: 255, fontSize: 8 },
            columnStyles: { 0: { cellWidth: 118, fontStyle: 'bold' }, 1: { cellWidth: 92 }, 2: { cellWidth: 150 }, 3: { cellWidth: 118 }, 4: { cellWidth: 34, halign: 'center' },
                ...(showRating ? { 5: { cellWidth: 36, halign: 'center' }, 6: { cellWidth: 'auto' } } : { 5: { cellWidth: 'auto' } }) },
            // Ampel als farbiger Punkt in der Zelle „Rating"
            didDrawCell: data => {
                const r = data.section === 'body' && data.cell.raw && data.cell.raw.rating;
                if (!r) return;
                const c = LIGHT[r];
                pdf.setFillColor(c[0], c[1], c[2]); pdf.setDrawColor(c[0] - 30 < 0 ? 0 : c[0] - 30, c[1] - 30 < 0 ? 0 : c[1] - 30, c[2] - 30 < 0 ? 0 : c[2] - 30); pdf.setLineWidth(0.5);
                pdf.circle(data.cell.x + data.cell.width / 2, data.cell.y + 9, 4.2, 'FD');
            },
            didDrawPage: () => {
                pdf.setFont('helvetica', 'bold'); pdf.setFontSize(14); pdf.setTextColor(30, 58, 95); pdf.text(title, M, 34);
                pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.5); pdf.setTextColor(90); pdf.text(sub, W - M, 34, { align: 'right' });
                pdf.setDrawColor(30, 58, 95); pdf.setLineWidth(1.2); pdf.line(M, 40, W - M, 40);
            },
        });
        const n = pdf.internal.getNumberOfPages();
        for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(7.5); pdf.setTextColor(120); pdf.text(`Page ${i} of ${n}`, W - M, pdf.internal.pageSize.getHeight() - 14, { align: 'right' }); }
        const url = URL.createObjectURL(pdf.output('blob'));
        if (win) win.location.href = url; else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (e) {
        if (win) win.close();
        logger.error('Substitute list PDF failed', e);
        notify.error('Could not create the substitute list');
    }
}

function isSubCantor(sub) {
    const k = sub?.Kantor;
    if (k === true || k === 'true' || Number(k) === 1) return true;
    return /\bcantor\b/i.test(String(sub?.SubstituteNotes || ''));
}
function cantorBadge(sub) {
    return isSubCantor(sub) ? `<span class="sub-cantor-badge" title="Also sings as cantor">🎤 Cantor</span>` : '';
}

/** „Suggested by …“ (Benutzer.SuggestedBy, Migration 235): Vorname als Badge, voller Name im Tooltip. */
function suggestedBadge(sub) {
    const by = String(sub.SuggestedBy || '').trim();
    if (!by) return '';
    return `<span class="suggested-badge" title="Suggested by ${escapeHtml(by)}">Suggested by ${escapeHtml(by.split(/\s+/)[0])}</span>`;
}

function renderSubstituteCard(sub) {
    // sub ist ein Benutzer mit IsSubstitute=true
    const name = `${sub.Vorname || ''} ${sub.Nachname || ''}`.trim() || 'Unnamed';
    const initials = getInitials(name);
    const voiceLabel = sub.voiceLabel || '';
    const email = sub.Email || sub.email || '';
    const phone = formatUsPhone(sub.Phone || sub.Telefon);
    const fee = sub.SubstituteFee || null;
    const notes = sub.SubstituteNotes || '';
    const cm = commentBits(sub);

    // Voice badge is clickable to change voice
    const voiceBadgeHtml = voiceLabel
        ? `<button class="voice-badge voice-clickable" data-action="change-sub-voice" data-user-id="${sub.id}" title="Click to change voice">${escapeHtml(voiceLabel)}</button>`
        : `<button class="voice-badge voice-unassigned voice-clickable" data-action="change-sub-voice" data-user-id="${sub.id}" title="Click to assign voice">Unassigned</button>`;

    return `
        <div class="member-card substitute-member" data-sub-id="${sub.id}">
            <div class="member-avatar">${initials}</div>
            <div class="member-info">
                <div class="member-name-row">
                    <span class="member-name">${escapeHtml(name)}</span>
                    ${voiceBadgeHtml}
                    ${cantorBadge(sub)}
                    ${fee ? `<span class="fee-badge">${formatMoney(fee)}</span>` : ''}
                    ${otherChurchBadge(sub)}
                    ${suggestedBadge(sub)}
                    ${heardBadge(sub)}
                    ${ratingLights(sub)}
                    ${employedBadge(sub)}
                </div>
                <div class="member-contact-row">
                    ${email ? `<a href="mailto:${escapeHtml(email)}" class="contact-link" title="${escapeHtml(email)}">&#128231;</a>` : ''}
                    ${phone ? `<a href="tel:${escapeHtml(phone)}" class="contact-link" title="${escapeHtml(phone)}">&#128222;</a>${textLink(phone, 'contact-link')}` : ''}
                    ${notes ? `<span class="notes-indicator" title="${escapeHtml(notes)}">&#128221;</span>` : ''}
                    ${cm.btn}
                </div>
                ${cm.box}
            </div>
            <div class="member-actions">
                <button class="btn-icon btn-edit" data-action="edit-sub" data-sub-id="${sub.id}" title="Edit">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                    </svg>
                </button>
                <button class="btn-icon btn-remove" data-action="delete-sub" data-sub-id="${sub.id}" title="Remove from Pool">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="18" y1="6" x2="6" y2="18"></line>
                        <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                </button>
            </div>
        </div>
    `;
}

// ============================================================
// CONTACTS VIEW
// ============================================================

function renderContactsView() {
    const content = $('#choirContent');
    if (!content) return;

    // Get all unique members across all choirs
    const memberUserIds = new Set(state.choirMembers.map(m => String(m.BenutzerID)));
    const choirUsers = state.users.filter(u => memberUserIds.has(String(u.id)));

    content.innerHTML = `
        ${reportHeader('Phone List')}
        <div class="contacts-view">
            ${choirUsers.length === 0 ? `
                <div class="empty-state">
                    <p>No choir members found.</p>
                </div>
            ` : `
                <table class="contacts-table">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Phone</th>
                            <th>Email</th>
                            <th>Choir(s)</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${choirUsers.sort((a, b) => {
                            const nameA = `${a.Nachname || ''} ${a.Vorname || ''}`;
                            const nameB = `${b.Nachname || ''} ${b.Vorname || ''}`;
                            return nameA.localeCompare(nameB);
                        }).map(user => {
                            const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown';
                            const phone = formatUsPhone(user.Phone || user.Telefon) || '-';
                            const email = user.Email || user.email || '-';
                            const memberChoirs = state.choirMembers
                                .filter(m => String(m.BenutzerID) === String(user.id))
                                .map(m => {
                                    const choir = state.choirs.find(c => String(c.id) === String(m.ChoirID));
                                    return choir?.Name || '';
                                })
                                .filter(Boolean)
                                .join(', ');

                            return `
                                <tr>
                                    <td><strong>${escapeHtml(name)}</strong></td>
                                    <td><a href="tel:${phone}">${escapeHtml(phone)}</a>${textLink(phone)}</td>
                                    <td><a href="mailto:${email}">${escapeHtml(email)}</a></td>
                                    <td>${escapeHtml(memberChoirs)}</td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            `}
        </div>
    `;
}

// ============================================================
// MUSICIANS VIEW (24.10.2026)
// Alle aktiven Personen mit Instrument (Benutzer.Instruments, dazu Organist/Pianist-Häkchen) —
// nach Instrument gruppiert, mit Suche und Instrument-Filter. Klick öffnet das Benutzer-Fenster.
// ============================================================

function musicianInstruments(u) {
    const list = String(u.Instruments || '').split(',').map(x => x.trim()).filter(Boolean);
    const yes = (v) => v === true || v === 1 || v === '1' || v === 'true';
    if (yes(u.Organist) && !list.some(i => /organ/i.test(i))) list.push('Organ');
    if (yes(u.Pianist) && !list.some(i => /piano/i.test(i))) list.push('Piano');
    return list;
}

function renderMusiciansView() {
    const content = $('#choirContent');
    if (!content) return;
    const prevQ = $('#musSearch')?.value ?? state.musQuery ?? '';
    const all = state.users.map(u => ({ u, inst: musicianInstruments(u) })).filter(x => x.inst.length);
    const counts = new Map();
    all.forEach(x => x.inst.forEach(i => counts.set(i, (counts.get(i) || 0) + 1)));
    const instruments = [...counts.keys()].sort((a, b) => (counts.get(b) - counts.get(a)) || a.localeCompare(b));
    const filter = instruments.includes(state.musFilter) ? state.musFilter : '';
    const q = normalizeText(prevQ.trim());
    const matches = (x) => !q || normalizeText(`${x.u.Vorname || ''} ${x.u.Nachname || ''} ${x.inst.join(' ')} ${x.u.SubstituteNotes || ''}`).includes(q);
    const byName = (a, b) => `${a.u.Nachname || ''} ${a.u.Vorname || ''}`.localeCompare(`${b.u.Nachname || ''} ${b.u.Vorname || ''}`);
    const groups = (filter ? [filter] : instruments).map(i => ({ inst: i, people: all.filter(x => x.inst.includes(i) && matches(x)).sort(byName) }))
        .filter(g => g.people.length);
    const shown = new Set(groups.flatMap(g => g.people.map(x => x.u.id))).size;

    const row = (x) => {
        const u = x.u;
        const name = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'Unnamed';
        const phone = formatUsPhone(u.Phone || u.Telefon) || '';
        const email = u.Email || '';
        const sub = u.IsSubstitute === true || u.IsSubstitute === 'true' || u.IsSubstitute === 1;
        return `<tr class="mus-row" data-action="open-user" data-user-id="${escapeHtml(String(u.id))}" title="Open ${escapeHtml(name)}">
            <td><strong>${escapeHtml(name)}</strong>${sub ? ' <span class="mus-sub">Substitute</span>' : ''}</td>
            <td>${escapeHtml(x.inst.join(', '))}</td>
            <td>${phone ? `<a href="tel:${escapeHtml(phone)}" onclick="event.stopPropagation()">${escapeHtml(phone)}</a>${textLink(phone)}` : '–'}</td>
            <td>${email ? `<a href="mailto:${escapeHtml(email)}" onclick="event.stopPropagation()">${escapeHtml(email)}</a>` : '–'}</td>
            <td class="mus-notes">${escapeHtml(u.SubstituteNotes || '')}</td>
        </tr>`;
    };

    content.innerHTML = `
        ${reportHeader('Musicians')}
        <div class="contacts-view musicians-view">
            <div class="mus-toolbar">
                <input type="search" id="musSearch" class="form-input" placeholder="Search name, instrument, notes…" value="${escapeHtml(prevQ)}">
                <div class="mus-chips">
                    <button type="button" class="mus-chip${filter ? '' : ' active'}" data-action="mus-filter" data-instrument="">All <span>${all.length}</span></button>
                    ${instruments.map(i => `<button type="button" class="mus-chip${filter === i ? ' active' : ''}" data-action="mus-filter" data-instrument="${escapeHtml(i)}">${escapeHtml(i)} <span>${counts.get(i)}</span></button>`).join('')}
                </div>
            </div>
            ${groups.length ? groups.map(g => `
                <h3 class="mus-group">${escapeHtml(g.inst)} <span>${g.people.length}</span></h3>
                <table class="contacts-table mus-table">
                    <thead><tr><th>Name</th><th>Instruments</th><th>Phone</th><th>Email</th><th>Notes</th></tr></thead>
                    <tbody>${g.people.map(row).join('')}</tbody>
                </table>`).join('') : `<div class="empty-state"><p>${all.length ? 'Nobody matches the search.' : 'No musicians yet — add instruments in a person’s record (Settings → Users or a member window).'}</p></div>`}
            <p class="mus-foot">${shown} of ${all.length} musicians · from the instruments in each person’s record (organist/pianist role counts as Organ/Piano).</p>
        </div>`;

    const inp = $('#musSearch');
    if (inp) {
        inp.oninput = () => { state.musQuery = inp.value; const pos = inp.selectionStart; renderMusiciansView(); const n = $('#musSearch'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
    }
}

// ============================================================
// BIRTHDAYS VIEW
// ============================================================

function renderBirthdaysView() {
    const content = $('#choirContent');
    if (!content) return;

    const memberUserIds = new Set(state.choirMembers.map(m => String(m.BenutzerID)));
    const choirUsers = state.users.filter(u =>
        memberUserIds.has(String(u.id)) && (u.Geburtstag || u.Birthday)
    );

    const todayMD = parishToday().slice(5);   // 'MM-DD' of the parish's today

    // Sort by upcoming birthday
    const sortedUsers = choirUsers.sort((a, b) => {
        const bdayA = a.Geburtstag || a.Birthday || '';
        const bdayB = b.Geburtstag || b.Birthday || '';
        const mdA = bdayA.slice(5);
        const mdB = bdayB.slice(5);

        // Put past birthdays at the end
        const isPastA = mdA < todayMD;
        const isPastB = mdB < todayMD;

        if (isPastA && !isPastB) return 1;
        if (!isPastA && isPastB) return -1;

        return mdA.localeCompare(mdB);
    });

    content.innerHTML = `
        ${reportHeader('Birthdays')}
        <div class="birthdays-view">
            ${sortedUsers.length === 0 ? `
                <div class="empty-state">
                    <p>No birthdays on record.</p>
                </div>
            ` : `
                <table class="contacts-table">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Birthday</th>
                            <th>Choir(s)</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${sortedUsers.map(user => {
                            const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown';
                            const bday = user.Geburtstag || user.Birthday || '';
                            const bdayMD = bday.slice(5);
                            const isToday = bdayMD === todayMD;
                            const memberChoirs = state.choirMembers
                                .filter(m => String(m.BenutzerID) === String(user.id))
                                .map(m => {
                                    const choir = state.choirs.find(c => String(c.id) === String(m.ChoirID));
                                    return choir?.Name || '';
                                })
                                .filter(Boolean)
                                .join(', ');

                            return `
                                <tr>
                                    <td><strong>${escapeHtml(name)}</strong></td>
                                    <td>
                                        <span class="birthday-date">
                                            ${formatBirthday(bday)}
                                            ${isToday ? '<span class="birthday-today">Today!</span>' : ''}
                                        </span>
                                    </td>
                                    <td>${escapeHtml(memberChoirs)}</td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            `}
        </div>
    `;
}

// ============================================================
// MITGLIEDER-FENSTER (Doppelklick auf eine Karte)
// ============================================================

/** Stimme eines Benutzers als Text — tolerant gegenueber der Feldbenennung in VoiceParts. */
function voiceLabelForUser(user) {
    if (!user?.VoiceID) return '';
    const v = (state.voiceParts || []).find(x => String(x.id) === String(user.VoiceID));
    if (!v) return '';
    return v.Voice || v.Name || v.VoicePart || v.Bezeichnung || '';
}

/** Oeffnet das Mitglieder-Fenster. Gefuehrt wird es ueber den BENUTZER, nicht die
 *  ChoirMembers-Zeile: wird die Gruppe abgewaehlt, aus der man kam, bleibt es nutzbar. */
async function openMemberInfo(memberId) {
    const member = state.choirMembers.find(m => String(m.id) === String(memberId));
    if (member) await openUserInfo(String(member.BenutzerID));
}

/** Benutzer-Fenster direkt über die Benutzer-ID (Musikerliste, 24.10.2026). */
async function openUserInfo(userId) {
    userId = String(userId || '');
    if (!userId) return;
    const dlg = document.getElementById('memberInfoDialog');
    if (!dlg) return;

    const body = document.getElementById('memberInfoBody');
    const saveBtn = document.getElementById('btnSaveMemberInfo');

    // Kopfzeile sofort aus dem Cache fuellen, damit das Fenster nicht leer aufgeht.
    setMemberInfoHead((state.users || []).find(u => String(u.id) === String(userId)));
    if (body) body.innerHTML = '<p class="member-info-empty">Loading\u2026</p>';
    if (saveBtn) saveBtn.hidden = true;
    if (!dlg.open) dlg.showModal();

    // Der ShareLink-Datensatz kennt die Modul-Zugriffsspalten nicht (Dashboard,
    // Services, Budget \u2026) \u2014 deshalb den Benutzer voll aus dem db-proxy nachladen.
    // Ohne das staenden dort lauter leere Haekchen und Speichern wuerde Rechte loeschen.
    const user = await loadFullUser(userId);
    if (!dlg.open) return;                      // zwischenzeitlich geschlossen
    if (!user) {
        if (body) body.innerHTML = '<p class="member-info-empty">This user could not be loaded.</p>';
        return;
    }
    setMemberInfoHead(user);
    renderMemberInfo(user);
}

/** Titelzeile des Mitglieder-Fensters: Name, darunter Stimmlage \u00b7 E-Mail \u00b7 Telefon. */
function setMemberInfoHead(user) {
    const title = document.getElementById('memberInfoTitle');
    const sub = document.getElementById('memberInfoSub');
    if (!user) {
        if (title) title.textContent = 'Member';
        if (sub) sub.textContent = '';
        return;
    }
    const name = `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || user.Email || 'Unknown';
    if (title) title.textContent = name;
    if (sub) {
        sub.textContent = [voiceLabelForUser(user), user.Email || '',
            user.Phone ? formatUsPhone(user.Phone) : ''].filter(Boolean).join('  \u00b7  ');
    }
}

/**
 * Das vollstaendige Benutzer-Formular ins Mitglieder-Fenster setzen \u2014 dieselben
 * Felder wie unter Settings \u2192 Users (modale/UserEditForm.js), dazu die Stimmlage
 * und die Gruppen dieses Benutzers.
 *
 * Aendern darf nur ein Admin. Alle anderen sehen dieselbe Ansicht schreibgeschuetzt;
 * die Serverregel fuer die Tabelle Benutzer ist ohnehin `admin_or_self`.
 */
function renderMemberInfo(user) {
    const body = document.getElementById('memberInfoBody');
    const saveBtn = document.getElementById('btnSaveMemberInfo');
    if (!body) return;

    const readOnly = !authService.isAdmin();
    const opts = {
        readOnly,
        voiceParts: state.voiceParts || [],
        // Choere zuerst, danach die uebrigen Gruppen (Cantors, Priests \u2026)
        choirs: [...(state.choirs || [])].sort((a, b) => {
            const ga = isNonChoirGroup(a) ? 1 : 0, gb = isNonChoirGroup(b) ? 1 : 0;
            return ga - gb || String(a.Name || '').localeCompare(String(b.Name || ''));
        }),
        memberships: state.choirMembers || [],
        payment: !readOnly            // Reiter „Payment" (Zahlungsprofil) nur für Admins
    };

    body.innerHTML = buildUserEditForm(user, opts);
    const form = mountUserEditForm(body, user, opts);

    if (!saveBtn) return;
    saveBtn.hidden = readOnly;
    saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving\u2026';
        try {
            const { message } = await form.save();
            notify.success(message);
            await loadData();               // Rollen, Gruppen und Stimmlage frisch ziehen
            renderSidebar();
            if (state.seatingChartActive) {
                // Sitzplan offen (Doppelklick): nur ihn neu aufbauen, Name und Stimme auf den Plätzen
                destroySeatingChart();
                await renderSeatingChart(state.currentChoirId, state, VOICE_COLORS);
            } else {
                refreshCurrentView();
            }
            document.getElementById('memberInfoDialog')?.close();
        } catch (error) {
            logger.error('Member save failed', error);
            notify.error('Could not save this member');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    };
}

/** Die gerade sichtbare Ansicht neu zeichnen (Chor-Detail oder eine der Reports). */
function refreshCurrentView() {
    if (state.currentChoirId) renderChoirDetail();
    else if (state.currentView) showView(state.currentView);
}

// ============================================================
// CHORLEITUNG (ChoirStaff über api/timesheets.php — bezahlt über Timesheets)
// ============================================================

const CHOIR_STAFF_API = '/api/timesheets.php';
let choirStaffMeta = { codes: [], functions: {} };

/** Namen der Chorleitung aller Chöre (für jeden sichtbar). */
async function loadChoirLeaders() {
    try {
        const res = await fetch(`${CHOIR_STAFF_API}?action=choir_leaders`, { credentials: 'same-origin' });
        const data = await res.json();
        state.choirLeaders = res.ok && data.success ? data.leaders : [];
    } catch (e) {
        state.choirLeaders = [];
        logger.warn('Choir: leaders not loaded', e);
    }
}

const CHOIR_FUNCTION_LABELS = { director: 'Director', assistant: 'Assistant', accompanist: 'Accompanist' };

/** „🎼 Director: Natalie van der Roest" neben der Mitgliederzahl. */
function choirLeadersHtml(choir) {
    const list = (state.choirLeaders || []).filter(l => String(l.ChoirID) === String(choir.id));
    if (!list.length) return '';
    const byFn = {};
    for (const l of list) (byFn[l.Function] ||= []).push(l.name);
    return Object.entries(byFn).map(([fn, names]) =>
        `<span>&#127932; ${escapeHtml(CHOIR_FUNCTION_LABELS[fn] || fn)}: ${escapeHtml(names.join(', '))}</span>`).join('');
}

/** Festangestellte (Benutzer.Staff) werden nicht über Timesheets bezahlt → Code und Minuten ausblenden. */
function isStaffUser(uid) {
    const u = state.users.find(x => String(x.id) === String(uid));
    const v = u?.Staff ?? u?.fields?.Staff;
    return v === true || v === 1 || v === '1' || v === 'true';
}

function choirStaffRowHtml(r = {}) {
    const users = [...state.users].sort((a, b) => `${a.Nachname} ${a.Vorname}`.localeCompare(`${b.Nachname} ${b.Vorname}`));
    const num = (k, label) => `<label><span>${label}</span><input type="number" min="0" class="form-input" data-cs="${k}" value="${escapeHtml(String(r[k] ?? ''))}" placeholder="min"></label>`;
    const codeLabel = (c) => c.PayrollCode ? `${c.PayrollCode} — ${c.Label}` : c.Label;   // Lohnart der Gemeinde, sonst Bezeichnung
    return `<div class="choir-staff-row${isStaffUser(r.BenutzerID) ? ' is-staff' : ''}">
        <select class="form-input" data-cs="BenutzerID"><option value="">— person —</option>
            ${users.map(u => `<option value="${u.id}" ${String(u.id) === String(r.BenutzerID) ? 'selected' : ''}>${escapeHtml(`${u.Vorname || ''} ${u.Nachname || ''}`.trim())}</option>`).join('')}</select>
        <select class="form-input" data-cs="Function">
            ${Object.entries(choirStaffMeta.functions).map(([k, v]) => `<option value="${k}" ${r.Function === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}</select>
        <select class="form-input" data-cs="Code"><option value="">Standard code</option>
            ${choirStaffMeta.codes.filter(c => Number(c.Active) || c.Code === r.Code).map(c => `<option value="${escapeHtml(c.Code)}" ${c.Code === r.Code ? 'selected' : ''}>${escapeHtml(codeLabel(c))}</option>`).join('')}</select>
        <button type="button" class="choir-staff-remove" title="Remove">&times;</button>
        <div class="choir-staff-times">
            <span class="choir-staff-times-label">Rehearsal, extra minutes</span>${num('RehBefore', 'before')}${num('RehAfter', 'after')}
        </div>
        <div class="choir-staff-times">
            <span class="choir-staff-times-label">Mass, extra minutes</span>${num('SvcBefore', 'before')}${num('SvcAfter', 'after')}
        </div>
        <div class="choir-staff-note">Staff — paid by salary, not through timesheets.</div>
    </div>`;
}

/** Abschnitt „Choir leadership" im Edit-Dialog (nur Admin). */
async function openChoirStaffSection(choirId) {
    const section = $('#choirStaffSection');
    const list = $('#choirStaffList');
    if (!section || !list) return;
    section.hidden = !authService.isAdmin();
    list.innerHTML = '';
    if (section.hidden) return;
    let staff = [];
    try {
        const res = await fetch(`${CHOIR_STAFF_API}?action=choir_staff&choirId=${encodeURIComponent(choirId || 0)}`, { credentials: 'same-origin' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        choirStaffMeta = { codes: data.codes || [], functions: data.functions || {} };
        staff = choirId ? data.staff : [];
    } catch (e) {
        logger.warn('Choir: staff not loaded', e);
        section.hidden = true;
        return;
    }
    list.innerHTML = staff.map(choirStaffRowHtml).join('');
    $('#btnAddChoirStaff').onclick = () => list.insertAdjacentHTML('beforeend', choirStaffRowHtml({}));
    list.onclick = (e) => { if (e.target.closest('.choir-staff-remove')) e.target.closest('.choir-staff-row')?.remove(); };
    list.onchange = (e) => {
        if (e.target.dataset.cs !== 'BenutzerID') return;
        e.target.closest('.choir-staff-row')?.classList.toggle('is-staff', isStaffUser(e.target.value));
    };
}

async function saveChoirStaff(choirId) {
    const section = $('#choirStaffSection');
    if (!choirId || !section || section.hidden) return;
    const rows = [...document.querySelectorAll('#choirStaffList .choir-staff-row')].map(row => {
        const o = {};
        row.querySelectorAll('[data-cs]').forEach(i => { o[i.dataset.cs] = i.value; });
        return o;
    }).filter(o => o.BenutzerID);
    try {
        const res = await fetch(CHOIR_STAFF_API, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
            body: JSON.stringify({ action: 'choir_staff_save', choirId, rows }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        await loadChoirLeaders();
    } catch (e) {
        notify.error('Choir leadership not saved: ' + e.message);
    }
}

// ============================================================
// MODAL HANDLERS
// ============================================================

/** Choir-PDF-Schalter des Chors ins Formular (neuer Chor: pfarreiweiter Standard). */
async function fillChoirPdfSwitches(choirId) {
    const { CHOIR_PDF_SWITCHES, choirPdfSwitch } = await import('/src/core/choir-pdf-settings.js');
    for (const [sw] of CHOIR_PDF_SWITCHES) {
        const box = document.getElementById(`choirPdf_${sw}`);
        if (box) box.checked = choirPdfSwitch(choirId, sw);
    }
}

/** Choir-PDF-Schalter speichern; Fehler melden, das Speichern des Chors bleibt gueltig. */
async function saveChoirPdfSwitches(choirId) {
    if (!choirId) return;
    try {
        const { CHOIR_PDF_SWITCHES, saveChoirPdfSwitch } = await import('/src/core/choir-pdf-settings.js');
        for (const [sw] of CHOIR_PDF_SWITCHES) {
            const box = document.getElementById(`choirPdf_${sw}`);
            if (box) await saveChoirPdfSwitch(choirId, sw, box.checked);
        }
    } catch (e) {
        logger.error('Saving choir PDF settings failed', e);
        notify.error('Choir PDF settings could not be saved');
    }
}

function openChoirModal(choirId = null) {
    state.editingChoirId = choirId;
    fillChoirPdfSwitches(choirId);
    const dialog = $('#choirDialog');
    const title = $('#choirDialogTitle');

    let selectedColor = '#CC9500';

    if (choirId) {
        const choir = state.choirs.find(c => String(c.id) === String(choirId));
        if (!choir) return;

        title.textContent = isEnsemble(choir) ? 'Edit Ensemble' : 'Edit Choir';
        $('#choirName').value = choir.Name || '';
        if ($('#choirGroupType')) $('#choirGroupType').value = isEnsemble(choir) ? 'ensemble' : 'choir';
        $('#choirDescription').value = choir.Description || '';
        selectedColor = choir.Color || '#CC9500';

        // Rehearsal fields
        $('#choirRehearsalDay').value = choir.RehearsalDay ?? '';
        choirRehearsalTimeCtrl?.setValue(choir.RehearsalTime || '19:15');
        $('#choirRehearsalDuration').value = choir.RehearsalDuration ?? '';
        const rehearsalType = choir.RehearsalType || 'weekly';
        $$('input[name="rehearsalType"]').forEach(r => {
            r.checked = r.value === rehearsalType;
        });

        // Service fields
        $('#choirServiceDay').value = choir.ServiceDay ?? '';
        choirServiceTimeCtrl?.setValue(choir.ServiceTime || '10:30');

        // Frequency: "ondemand" wenn ServiceType=ondemand, sonst ServiceFrequency-Wert
        if (choir.ServiceType === 'ondemand') {
            $('#choirServiceFrequency').value = 'ondemand';
        } else {
            $('#choirServiceFrequency').value = choir.ServiceFrequency || '';
        }

        // Warm-Up Time + Ort
        choirWarmUpTimeCtrl?.setValue(choir.WarmUpTime || '10:00');
        if ($('#choirWarmUpLocation')) $('#choirWarmUpLocation').value = choir.WarmUpLocation || '';
        if ($('#choirWarmUpExceptions')) $('#choirWarmUpExceptions').value = exceptionsToText(choir.WarmUpLocationExceptions);

        // Season fields
        choirSeasonStartCtrl?.setValue(choir.SeasonStart || '');
        choirSeasonEndCtrl?.setValue(choir.SeasonEnd || '');

        // IgnoreSeason
        $('#choirIgnoreSeason').checked = !!choir.IgnoreSeason;
        // Show in Year Calendar (Default an, wenn Spalte fehlt)
        $('#choirShowInYearCal').checked = choir.ShowInYearCalendar == null ? true : !!Number(choir.ShowInYearCalendar);
        $('#choirPracticePage').checked = practiceEnabled(choir.id);
        // Bezahlung der Ensemble-Mitglieder (Timesheets / Check Requests)
        $('#choirPayRate').value = choir.PayRate ?? '';
        fillChoirAcctOptions(choir.PayAcct || '');
        $('#choirPayClass').value = choir.PayClass || '';
    } else {
        title.textContent = 'New Choir';
        if ($('#choirGroupType')) $('#choirGroupType').value = 'choir';
        $('#choirName').value = '';
        $('#choirDescription').value = '';
        selectedColor = '#CC9500';

        // Rehearsal defaults
        $('#choirRehearsalDay').value = '';
        choirRehearsalTimeCtrl?.setValue('19:15');
        $('#choirRehearsalDuration').value = '';
        $$('input[name="rehearsalType"]').forEach(r => {
            r.checked = r.value === 'weekly';
        });

        // Service defaults
        $('#choirServiceFrequency').value = '';
        $('#choirServiceDay').value = '';
        choirServiceTimeCtrl?.setValue('10:30');
        choirWarmUpTimeCtrl?.setValue('10:00');
        if ($('#choirWarmUpLocation')) $('#choirWarmUpLocation').value = '';
        if ($('#choirWarmUpExceptions')) $('#choirWarmUpExceptions').value = '';

        // Season defaults
        choirSeasonStartCtrl?.setValue('');
        choirSeasonEndCtrl?.setValue('');
        $('#choirIgnoreSeason').checked = false;
        $('#choirShowInYearCal').checked = true;   // neue Chöre standardmäßig im Service-Fenster wählbar
        $('#choirPracticePage').checked = false;
        $('#choirPayRate').value = '';
        fillChoirAcctOptions('');
        $('#choirPayClass').value = '';
    }

    // Show/hide delete button (only in edit mode)
    const deleteBtn = $('#btnDeleteChoir');
    if (deleteBtn) deleteBtn.style.display = choirId ? 'inline-flex' : 'none';

    // Set color picker and display value
    $('#choirColor').value = selectedColor;
    $('#choirColorValue').textContent = selectedColor;
    updateModalHeaderColor(selectedColor);

    // Show/hide rehearsal and service day/time based on type
    updateRehearsalFieldsVisibility();
    updateServiceFieldsVisibility();
    updateSeasonFieldsVisibility();

    openChoirStaffSection(choirId);

    dialog.showModal();
}

async function handleDeleteChoir() {
    if (!state.editingChoirId) return;

    const choir = state.choirs.find(c => String(c.id) === String(state.editingChoirId));
    if (!choir) return;

    const memberCount = state.choirMembers.filter(m => String(m.ChoirID) === String(state.editingChoirId)).length;
    const details = memberCount > 0
        ? `This choir has ${memberCount} member${memberCount > 1 ? 's' : ''}. They will be removed from this choir.`
        : null;

    const ok = await confirm({
        title: `Delete "${choir.Name || 'Choir'}"?`,
        message: 'This action cannot be undone.',
        details,
        confirmText: 'Delete',
        danger: true
    });
    if (!ok) return;

    try {
        // Delete all members of this choir first
        const members = state.choirMembers.filter(m => String(m.ChoirID) === String(state.editingChoirId));
        for (const m of members) {
            await dataService.delete('ChoirMembers', m.id);
        }

        await dataService.delete('Choirs', state.editingChoirId);

        // Update local state
        state.choirs = state.choirs.filter(c => String(c.id) !== String(state.editingChoirId));
        state.choirMembers = state.choirMembers.filter(m => String(m.ChoirID) !== String(state.editingChoirId));

        // If we were viewing this choir, clear the view
        if (String(state.currentChoirId) === String(state.editingChoirId)) {
            state.currentChoirId = null;
            renderEmptyState();   // mit Umschalter — sonst hängt man ohne Auswahlmöglichkeit fest
        }

        $('#choirDialog').close();
        renderSidebar();
        notify.success('Choir deleted');
    } catch (error) {
        logger.error('Failed to delete choir', error);
        notify.error('Failed to delete choir');
    }
}

function checkChoirConflicts(name, serviceDay, serviceTime, frequency, editingId) {
    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const FREQ_LABELS = { '': 'every week', '1': '1st', '2': '2nd', '3': '3rd', '4': '4th' };

    if (serviceDay === null || serviceDay === '' || !serviceTime || frequency === 'ondemand') return null;

    const day = parseInt(serviceDay);
    const timeShort = (serviceTime || '').substring(0, 5);

    // Find other choirs with same day + time
    const overlapping = state.choirs.filter(c => {
        if (editingId && String(c.id) === String(editingId)) return false;
        if (c.ServiceType === 'ondemand') return false;
        const cDay = parseInt(c.ServiceDay);
        const cTime = (c.ServiceTime || '').substring(0, 5);
        return cDay === day && cTime === timeShort;
    });

    if (overlapping.length === 0) return null;

    const freq = frequency || '';
    const conflicts = [];

    for (const other of overlapping) {
        const otherFreq = other.ServiceFrequency || '';
        const otherName = other.Name || 'Unnamed Choir';

        if (freq === otherFreq) {
            // Same frequency = true conflict (cannot coexist)
            const freqDesc = freq ? `${FREQ_LABELS[freq]} ${DAY_NAMES[day]}` : `every ${DAY_NAMES[day]}`;
            return {
                type: 'error',
                message: `"${otherName}" already sings ${freqDesc} at ${formatClock(serviceTime)}.\nTwo choirs cannot share the same schedule.`
            };
        }

        // Different frequencies = displacement warning
        if (!freq && otherFreq) {
            // New choir is weekly, existing is specific → existing displaces new on those weeks
            conflicts.push(`On the ${FREQ_LABELS[otherFreq]} ${DAY_NAMES[day]}, "${otherName}" will sing instead of "${name}".`);
        } else if (freq && !otherFreq) {
            // New choir is specific, existing is weekly → new displaces existing on those weeks
            conflicts.push(`On the ${FREQ_LABELS[freq]} ${DAY_NAMES[day]}, "${name}" will replace "${otherName}".`);
        }
        // Both specific but different frequencies → no conflict
    }

    if (conflicts.length > 0) {
        return {
            type: 'warning',
            message: `"${name}" shares the same day and time with other choirs.`,
            details: conflicts.join(' ')
        };
    }

    return null;
}

async function handleSaveChoir() {
    const name = $('#choirName').value.trim();
    if (!name) {
        notify.error('Please enter a choir name');
        return;
    }

    const freqVal = $('#choirServiceFrequency').value;
    const fields = {
        Name: name,
        Description: $('#choirDescription').value.trim(),
        Color: $('#choirColor').value || '#CC9500',
        // Rehearsal
        RehearsalDay: $('#choirRehearsalDay').value !== '' ? parseInt($('#choirRehearsalDay').value) : null,
        RehearsalTime: choirRehearsalTimeCtrl?.getValue() || null,
        // Standard-Dauer (Minuten) → Endzeit neuer Proben (Dienste.EndTime), Grundlage der Timesheets
        RehearsalDuration: $('#choirRehearsalDuration').value !== '' ? parseInt($('#choirRehearsalDuration').value) : null,
        RehearsalType: document.querySelector('input[name="rehearsalType"]:checked')?.value || 'weekly',
        // Service
        ServiceDay: $('#choirServiceDay').value !== '' ? parseInt($('#choirServiceDay').value) : null,
        ServiceTime: choirServiceTimeCtrl?.getValue() || null,
        ServiceType: freqVal === 'ondemand' ? 'ondemand' : 'weekly',
        ServiceFrequency: (freqVal && freqVal !== 'ondemand') ? freqVal : null,
        WarmUpTime: (freqVal !== 'ondemand') ? (choirWarmUpTimeCtrl?.getValue() || null) : null,
        WarmUpLocation: $('#choirWarmUpLocation')?.value.trim() || null,
        GroupType: $('#choirGroupType')?.value === 'ensemble' ? 'ensemble' : 'choir',
        WarmUpLocationExceptions: textToExceptions($('#choirWarmUpExceptions')?.value),
        // Season
        SeasonStart: choirSeasonStartCtrl?.getValue() || null,
        SeasonEnd: choirSeasonEndCtrl?.getValue() || null,
        IgnoreSeason: $('#choirIgnoreSeason').checked,
        ShowInYearCalendar: $('#choirShowInYearCal').checked ? 1 : 0,
        // Bezahlung: leer = Pay Code der Person bzw. Konto aus den Timesheet-Einstellungen
        PayRate: $('#choirPayRate').value !== '' ? Math.round(parseFloat($('#choirPayRate').value) * 100) / 100 : null,
        PayAcct: $('#choirPayAcct').value.trim() || null,
        PayClass: $('#choirPayClass').value.trim() || null
    };

    // Check for schedule conflicts
    const conflict = checkChoirConflicts(name, fields.ServiceDay, fields.ServiceTime, freqVal, state.editingChoirId);
    if (conflict) {
        if (conflict.type === 'error') {
            notify.error(conflict.message);
            return;
        }
        // Warning → ask user to confirm
        const ok = await confirm({
            title: 'Schedule Overlap',
            message: conflict.message,
            details: conflict.details,
            confirmText: 'Save Anyway'
        });
        if (!ok) return;
    }

    try {
        if (state.editingChoirId) {
            // dataService.update aktualisiert Server UND lokalen Cache
            const success = await dataService.update('Choirs', state.editingChoirId, fields);
            if (!success) throw new Error('Update failed');

            // State auch aktualisieren für sofortige UI-Reaktion
            const idx = state.choirs.findIndex(c => String(c.id) === String(state.editingChoirId));
            if (idx !== -1) {
                state.choirs[idx] = { ...state.choirs[idx], ...fields };
            }

            notify.success('Choir updated');
        } else {
            // dataService.create speichert auf Server UND im lokalen Cache
            const result = await dataService.create('Choirs', fields);
            if (!result) throw new Error('Create failed');

            const newId = result.id || result.data?.id;
            state.choirs.push({ id: String(newId), ...fields });
            notify.success('Choir created');
            state.editingChoirId = newId;
        }
        await saveChoirStaff(state.editingChoirId);
        await saveChoirPdfSwitches(state.editingChoirId);
        await savePracticeEnabled(state.editingChoirId, $('#choirPracticePage')?.checked);

        $('#choirDialog').close();
        renderSidebar();

        if (state.currentChoirId) {
            renderChoirDetail();
        }
    } catch (error) {
        logger.error('Failed to save choir', error);
        notify.error('Failed to save choir');
    }
}

function openMemberModal() {
    if (!state.currentChoirId) return;

    const dialog = document.getElementById('memberDialog');
    applyVoiceButtonColors(dialog || document);

    // Exclude users already in THIS choir
    const existingMemberIds = new Set(
        state.choirMembers
            .filter(m => String(m.ChoirID) === String(state.currentChoirId))
            .map(m => String(m.BenutzerID))
    );

    // Also exclude substitutes
    const availableUsers = state.users
        .filter(u =>
            !existingMemberIds.has(String(u.id)) &&
            !(u.IsSubstitute === true || u.IsSubstitute === 'true')
        )
        .map(u => {
            const name = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || u.Email || 'Unknown';
            const voice = u.VoiceID ? state.voiceParts.find(v => String(v.id) === String(u.VoiceID)) : null;
            const voiceLabel = voice ? (voice.Voice || voice.Name || '') : 'Unassigned';
            return { id: u.id, name, voiceLabel };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

    // Render checklist
    const checklist = document.getElementById('memberChecklist');
    checklist.innerHTML = availableUsers.length === 0
        ? '<div class="member-check-empty">No available users</div>'
        : availableUsers.map(u => `
            <label class="member-check-item" data-user-id="${u.id}" data-name="${normalizeText(u.name)}">
                <input type="checkbox" class="member-checkbox" value="${u.id}">
                <span class="member-check-name">${escapeHtml(u.name)}</span>
                <span class="member-check-voice">${escapeHtml(u.voiceLabel)}</span>
            </label>
        `).join('');

    // Update counter
    const updateCount = () => {
        const count = checklist.querySelectorAll('.member-checkbox:checked').length;
        document.getElementById('memberSelectCount').textContent = `${count} selected`;
        const btn = document.getElementById('btnSaveMembers');
        btn.disabled = count === 0;
        btn.textContent = count > 0 ? `Add ${count}` : 'Add';
    };

    // Checkbox toggle
    checklist.addEventListener('change', (e) => {
        if (e.target.classList.contains('member-checkbox')) {
            e.target.closest('.member-check-item').classList.toggle('checked', e.target.checked);
            updateCount();
        }
    });

    // Search filter + „nicht vorhanden? → neu anlegen"-Vorschlag
    const searchInput = document.getElementById('memberSearchInput');
    const createBox = document.getElementById('memberCreateNew');
    searchInput.value = '';
    if (createBox) createBox.hidden = true;
    searchInput.addEventListener('input', () => {
        const raw = searchInput.value.trim();
        const q = normalizeText(searchInput.value);
        let visible = 0;
        checklist.querySelectorAll('.member-check-item').forEach(item => {
            const show = item.dataset.name.includes(q);
            item.style.display = show ? '' : 'none';
            if (show) visible++;
        });
        // Kein Treffer + Eingabe vorhanden → Anlegen anbieten (Name ODER E-Mail).
        if (createBox) {
            if (raw && visible === 0) {
                createBox.hidden = false;
                createBox.innerHTML = `<button type="button" class="member-create-btn" id="btnCreateNewMember">
                    ➕ Add "${escapeHtml(raw)}" as a new member</button>`;
                createBox.querySelector('#btnCreateNewMember').onclick = () => openNewUserModal(raw);
            } else {
                createBox.hidden = true;
                createBox.innerHTML = '';
            }
        }
    });

    updateCount();
    dialog.showModal();
    searchInput.focus();
}

// Öffnet das Neu-Benutzer-Modal aus dem „Add Members"-Flow heraus.
// `prefill` ist die Sucheingabe: enthält sie „@" → E-Mail, sonst „Vorname Nachname".
/** Live-US-Formatierung (+1 (123) 456-7890) an ein Phone-Input hängen (einmalig pro Element). */
function wirePhoneInput(input) {
    if (!input || input._usPhoneWired) return;
    input._usPhoneWired = true;
    const fmt = () => {
        const atEnd = input.selectionStart === input.value.length;
        input.value = formatUsPhone(input.value);
        if (atEnd) input.setSelectionRange(input.value.length, input.value.length);
    };
    input.addEventListener('input', fmt);
    input.addEventListener('blur', () => { input.value = formatUsPhone(input.value); });
}

function openNewUserModal(prefill = '') {
    if (!state.currentChoirId) return;
    const dialog = document.getElementById('newUserDialog');

    const first = $('#newUserFirstName');
    const last = $('#newUserLastName');
    const email = $('#newUserEmail');
    const phone = $('#newUserPhone');
    first.value = ''; last.value = ''; email.value = ''; phone.value = '';
    wirePhoneInput(phone);
    dialog.querySelectorAll('input[name="newUserVoicePart"]').forEach(r => { r.checked = false; });

    const p = (prefill || '').trim();
    if (p.includes('@')) {
        email.value = p;
    } else if (p) {
        const parts = p.split(/\s+/);
        first.value = parts.shift() || '';
        last.value = parts.join(' ');
    }

    const saveBtn = $('#btnSaveNewUser');
    saveBtn.onclick = handleSaveNewUser;

    dialog.showModal();
    (p.includes('@') || first.value ? (last.value ? email : last) : first).focus();
}

/*
 * Der Server hat einen Benutzer-Write abgelehnt, den die Vorprüfung durchließ. dataService
 * meldet nur „fehlgeschlagen", deshalb frisch laden und nachsehen: war es die E-Mail (Cache
 * veraltet, ein anderer hat die Adresse inzwischen vergeben), bekommt der Fehler die Meldung fürs UI.
 */
async function benutzerWriteError(email, excludeId = null) {
    const err = new Error('Benutzer write failed');
    if (!email) return err;
    const { byEmail } = findDuplicateUsers({ Email: email }, await dataService.load('Benutzer', true), excludeId);
    if (byEmail) {
        err.message = emailInUseMessage(byEmail);
        err.userFacing = true;
    }
    return err;
}

// Legt einen neuen Benutzer (Chor-Rolle) an und fügt ihn sofort dem aktuellen Chor hinzu.
async function handleSaveNewUser() {
    const firstName = $('#newUserFirstName').value.trim();
    const lastName = $('#newUserLastName').value.trim();
    const emailVal = $('#newUserEmail').value.trim();

    if (!firstName && !lastName) { notify.error('Please enter a name'); return; }

    // Gleiche E-Mail ist gesperrt — gegen ALLE Benutzer, auch inaktive (state.users hat nur aktive)
    const { byEmail } = findDuplicateUsers({ Email: emailVal }, dataService.get('Benutzer') || state.users);
    if (byEmail) { notify.error(emailInUseMessage(byEmail)); return; }

    // Gleicher Name kann ein Namensvetter sein → nur Rückfrage
    const dup = state.users.find(u =>
        (u.Vorname || '').trim().toLowerCase() === firstName.toLowerCase() &&
        (u.Nachname || '').trim().toLowerCase() === lastName.toLowerCase());
    if (dup) {
        const ok = await confirm({
            title: 'Possible Duplicate',
            message: `A user "${escapeHtml(`${dup.Vorname || ''} ${dup.Nachname || ''}`.trim() || dup.Email || '')}" already exists. Create anyway?`,
            html: true, confirmText: 'Create Anyway', danger: true
        });
        if (!ok) return;
    }

    // Voice-Auswahl → passende VoiceID (gleiche Heuristik wie beim Substitute)
    const selectedVoice = $('input[name="newUserVoicePart"]:checked')?.value || null;
    let voiceId = null;
    if (selectedVoice) {
        const match = state.voiceParts.find(v => {
            const name = (v.Voice || '').toUpperCase();
            if (selectedVoice === 'Soprano' && (name.startsWith('S') || name.includes('SOPRAN'))) return true;
            if (selectedVoice === 'Alto' && (name.startsWith('A') || name.includes('ALT'))) return true;
            if (selectedVoice === 'Tenor' && (name.startsWith('T') || name.includes('TENOR'))) return true;
            if (selectedVoice === 'Bass' && (name.startsWith('B') || name.includes('BASS') || name.includes('BAR'))) return true;
            return false;
        });
        if (match) voiceId = match.id;
    }

    const saveBtn = $('#btnSaveNewUser');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
        const userFields = {
            Vorname: firstName,
            Nachname: lastName,
            Email: emailVal,
            Phone: formatUsPhone($('#newUserPhone').value),
            VoiceID: voiceId ? parseInt(voiceId) : null,
            Chor: true
        };
        const userRes = await dataService.create('Benutzer', userFields);
        if (!userRes) throw await benutzerWriteError(emailVal);
        const newUserId = userRes.id || userRes.data?.id;
        state.users.push({ id: String(newUserId), ...userFields });

        // Direkt dem aktuellen Chor zuordnen
        const memberFields = { ChoirID: Number(state.currentChoirId), BenutzerID: Number(newUserId), Active: true };
        const memberRes = await dataService.create('ChoirMembers', memberFields);
        if (!memberRes) throw new Error('Member create failed');
        const newMemberId = memberRes.id || memberRes.data?.id;
        state.choirMembers.push({ id: String(newMemberId), ...memberFields });
        const note = await syncGroupRole(state.currentChoirId, newUserId, true);

        $('#newUserDialog').close();
        $('#memberDialog').close();
        notify.success(`${firstName} ${lastName}`.trim() + ' created and added' + roleNote([note]));
        renderSidebar();
        renderChoirDetail();
    } catch (error) {
        logger.error('Failed to create new member', error);
        notify.error(error.userFacing ? error.message : 'Failed to create new member');
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Create & Add to Choir';
    }
}

function cleanupSearchableSelects() {
    Object.values(state.searchableSelects).forEach(ss => {
        if (ss && typeof ss.destroy === 'function') {
            ss.destroy();
        }
    });
    state.searchableSelects = {};
}


// Gruppen mit fester Rolle — Gegenstueck zu ROLE_GROUP_SYNC im Benutzer-Formular: wer in
// „Cantors" / „Section Leaders" ein- oder ausgetragen wird, bekommt bzw. verliert die Rolle.
const GROUP_ROLES = { 'cantors': ['Kantor', 'Cantor'], 'section leaders': ['Section Leader', 'Section Leader'] };
const isTrue = v => v === true || v === 1 || v === '1' || v === 'true';

/** Rolle an die Mitgliedschaft angleichen. Liefert einen Hinweis fuer die Meldung oder ''. */
async function syncGroupRole(choirId, userId, on) {
    const choir = state.choirs.find(c => String(c.id) === String(choirId));
    const [col, label] = GROUP_ROLES[String(choir?.Name || '').trim().toLowerCase()] || [];
    if (!col) return '';
    const user = state.users.find(u => String(u.id) === String(userId));
    if (user && isTrue(user[col]) === on) return '';
    try {
        // Section Leader sind immer auch Chormitglieder (Rolle + Gruppe, siehe SECTION_LEADER_CHOIR)
        const slJoins = on && col === 'Section Leader';
        if (!await dataService.update('Benutzer', userId, slJoins ? { [col]: on, Chor: true } : { [col]: on })) throw new Error('Update failed');
        if (user) { user[col] = on; if (slJoins) user.Chor = true; }
        if (slJoins && await syncRoleGroup(userId, SECTION_LEADER_CHOIR, true) === 'added') {
            state.choirMembers = (await dataService.load('ChoirMembers', true) || []).map(normalizeRecord);
            return `role ${label} set · added to the church choir`;
        }
        return on ? `role ${label} set` : `role ${label} cleared`;
    } catch (error) {
        logger.error('Failed to sync the role of a group member', error);
        notify.warning(`Membership saved, but the ${label} role could not be updated.`);
        return '';
    }
}

/** „ · role Cantor set (3)" — zusammengefasste Rollen-Hinweise fuer eine Meldung. */
function roleNote(notes) {
    const list = notes.filter(Boolean);
    if (!list.length) return '';
    return ` · ${list[0]}${list.length > 1 ? ` (${list.length})` : ''}`;
}

async function handleSaveMembers() {
    const checked = document.querySelectorAll('#memberChecklist .member-checkbox:checked');
    const userIds = Array.from(checked).map(cb => cb.value);

    if (userIds.length === 0) {
        notify.error('Please select at least one user');
        return;
    }

    const btn = document.getElementById('btnSaveMembers');
    btn.disabled = true;
    btn.textContent = 'Adding...';

    try {
        const notes = [];
        for (const userId of userIds) {
            const fields = {
                ChoirID: Number(state.currentChoirId),
                BenutzerID: Number(userId),
                Active: true
            };
            const result = await dataService.create('ChoirMembers', fields);
            if (!result) throw new Error('Create failed');
            const newId = result.id || result.data?.id;
            state.choirMembers.push({ id: String(newId), ...fields });
            notes.push(await syncGroupRole(state.currentChoirId, userId, true));
        }

        $('#memberDialog').close();
        notify.success(`${userIds.length} member${userIds.length > 1 ? 's' : ''} added${roleNote(notes)}`);
        renderSidebar();
        renderChoirDetail();
    } catch (error) {
        logger.error('Failed to add members', error);
        notify.error('Failed to add members');
    }
}

async function removeMember(memberId) {
    if (!await confirm({ message: 'Remove this member from the choir?', danger: true })) return;

    try {
        const member = state.choirMembers.find(m => String(m.id) === String(memberId));
        const success = await dataService.delete('ChoirMembers', memberId);
        if (!success) throw new Error('Delete failed');

        state.choirMembers = state.choirMembers.filter(m => String(m.id) !== String(memberId));
        const note = member ? await syncGroupRole(member.ChoirID, member.BenutzerID, false) : '';

        notify.success('Member removed' + roleNote([note]));
        renderSidebar();
        renderChoirDetail();
    } catch (error) {
        logger.error('Failed to remove member', error);
        notify.error('Failed to remove member');
    }
}

async function toggleSectionLeader(memberId) {
    const member = state.choirMembers.find(m => String(m.id) === String(memberId));
    if (!member) return;

    const user = state.users.find(u => String(u.id) === String(member.BenutzerID));
    if (!user) return;

    const currentSL = isSectionLeader(user);
    const newValue = !currentSL;

    try {
        // Update Benutzer table, not ChoirMembers
        // Section Leader sind immer auch Chormitglieder (Rolle „Choir" + Gruppe SECTION_LEADER_CHOIR)
        const success = await dataService.update('Benutzer', user.id, newValue ? { 'Section Leader': true, Chor: true } : { 'Section Leader': false });
        if (!success) throw new Error('Update failed');

        user['Section Leader'] = newValue;
        if (newValue) user.Chor = true;
        // Rolle → Gruppe „Section Leaders" nachziehen (wie im Benutzer-Formular)
        const change = await syncRoleGroup(user.id, 'section leaders', newValue);
        const joined = newValue && await syncRoleGroup(user.id, SECTION_LEADER_CHOIR, true) === 'added';
        if (change || joined) state.choirMembers = (await dataService.load('ChoirMembers', true) || []).map(normalizeRecord);
        notify.success((newValue ? 'Section Leader assigned' : 'Section Leader removed')
            + (change === 'added' ? ' · added to Section Leaders' : change === 'removed' ? ' · removed from Section Leaders' : ''));
        renderChoirDetail();
    } catch (error) {
        logger.error('Failed to update section leader', error);
        notify.error('Failed to update');
    }
}

// Show a dropdown to change voice part for a user
function showVoiceDropdown(buttonEl, userId) {
    // Remove any existing dropdown
    const existing = document.querySelector('.voice-dropdown-popup');
    if (existing) existing.remove();

    const user = state.users.find(u => String(u.id) === String(userId));
    if (!user) return;

    // Create dropdown
    const dropdown = document.createElement('div');
    dropdown.className = 'voice-dropdown-popup';

    const options = state.voiceParts.map(v => {
        const isSelected = String(user.VoiceID) === String(v.id);
        return `<div class="voice-option ${isSelected ? 'selected' : ''}" data-voice-id="${v.id}">${escapeHtml(v.Voice || v.Name || '')}</div>`;
    }).join('');

    dropdown.innerHTML = `
        <div class="voice-option" data-voice-id="">-- None --</div>
        ${options}
    `;

    // Position dropdown below button
    const rect = buttonEl.getBoundingClientRect();
    dropdown.style.position = 'fixed';
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.zIndex = '10000';

    document.body.appendChild(dropdown);

    // Handle selection
    dropdown.querySelectorAll('.voice-option').forEach(opt => {
        opt.addEventListener('click', async () => {
            const voiceId = opt.dataset.voiceId;
            dropdown.remove();
            await updateUserVoice(userId, voiceId);
        });
    });

    // Close on click outside
    const closeHandler = (e) => {
        if (!dropdown.contains(e.target) && e.target !== buttonEl) {
            dropdown.remove();
            document.removeEventListener('click', closeHandler);
        }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 10);
}

async function updateUserVoice(userId, voiceId) {
    try {
        const updateData = voiceId ? { VoiceID: Number(voiceId) } : { VoiceID: null };
        const success = await dataService.update('Benutzer', userId, updateData);
        if (!success) throw new Error('Update failed');

        // Update local state
        const user = state.users.find(u => String(u.id) === String(userId));
        if (user) {
            user.VoiceID = voiceId ? Number(voiceId) : null;
        }

        notify.success('Voice updated');

        // Re-render the correct view based on current state
        if (state.currentView === 'substitutes') {
            renderSubstitutesView();
        } else if (state.currentChoirId) {
            renderChoirDetail();
        }
    } catch (error) {
        logger.error('Failed to update voice', error);
        notify.error('Failed to update voice');
    }
}

// Show a simple dropdown with only 4 main voices for substitutes
function showSubstituteVoiceDropdown(buttonEl, userId) {
    // Remove any existing dropdown
    const existing = document.querySelector('.voice-dropdown-popup');
    if (existing) existing.remove();

    const user = state.users.find(u => String(u.id) === String(userId));
    if (!user) return;

    // Get current main voice
    const currentVoicePart = state.voiceParts.find(v => String(v.id) === String(user.VoiceID));
    const currentVoiceName = currentVoicePart?.Voice || '';
    let currentMainVoice = null;
    if (currentVoiceName) {
        const v = currentVoiceName.toUpperCase();
        if (v.startsWith('S') || v.includes('SOPRAN')) currentMainVoice = 'Soprano';
        else if (v.startsWith('A') || v.includes('ALT')) currentMainVoice = 'Alto';
        else if (v.startsWith('T') || v.includes('TENOR')) currentMainVoice = 'Tenor';
        else if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) currentMainVoice = 'Bass';
    }

    // Create dropdown with 4 main voices
    const dropdown = document.createElement('div');
    dropdown.className = 'voice-dropdown-popup';

    const mainVoices = [
        { name: 'Soprano', color: VOICE_COLORS['Soprano'] },
        { name: 'Alto', color: VOICE_COLORS['Alto'] },
        { name: 'Tenor', color: VOICE_COLORS['Tenor'] },
        { name: 'Bass', color: VOICE_COLORS['Bass'] }
    ];

    dropdown.innerHTML = `
        <div class="voice-option" data-voice="">-- None --</div>
        ${mainVoices.map(v => `
            <div class="voice-option ${currentMainVoice === v.name ? 'selected' : ''}"
                 data-voice="${v.name}"
                 style="border-left: 3px solid ${v.color}">
                ${v.name}
            </div>
        `).join('')}
    `;

    // Position dropdown below button
    const rect = buttonEl.getBoundingClientRect();
    dropdown.style.position = 'fixed';
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.zIndex = '10000';

    document.body.appendChild(dropdown);

    // Handle selection
    dropdown.querySelectorAll('.voice-option').forEach(opt => {
        opt.addEventListener('click', async () => {
            const selectedVoice = opt.dataset.voice;
            dropdown.remove();

            // Find a VoiceID that matches the selected main voice
            let voiceId = null;
            if (selectedVoice) {
                const matchingVoice = state.voiceParts.find(v => {
                    const name = (v.Voice || '').toUpperCase();
                    if (selectedVoice === 'Soprano' && (name.startsWith('S') || name.includes('SOPRAN'))) return true;
                    if (selectedVoice === 'Alto' && (name.startsWith('A') || name.includes('ALT'))) return true;
                    if (selectedVoice === 'Tenor' && (name.startsWith('T') || name.includes('TENOR'))) return true;
                    if (selectedVoice === 'Bass' && (name.startsWith('B') || name.includes('BASS') || name.includes('BAR'))) return true;
                    return false;
                });
                if (matchingVoice) voiceId = matchingVoice.id;
            }

            await updateUserVoice(userId, voiceId);
        });
    });

    // Close on click outside
    const closeHandler = (e) => {
        if (!dropdown.contains(e.target) && e.target !== buttonEl) {
            dropdown.remove();
            document.removeEventListener('click', closeHandler);
        }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 10);
}

function openSubstituteModal(userId = null) {
    state.editingUserId = userId;
    const dialog = $('#substituteDialog');
    const title = $('#substituteDialogTitle');

    // Helper to get main voice from VoiceID
    const getMainVoiceFromId = (voiceId) => {
        if (!voiceId) return null;
        const voicePart = state.voiceParts.find(v => String(v.id) === String(voiceId));
        if (!voicePart) return null;
        const name = (voicePart.Voice || '').toUpperCase();
        if (name.startsWith('S') || name.includes('SOPRAN')) return 'Soprano';
        if (name.startsWith('A') || name.includes('ALT')) return 'Alto';
        if (name.startsWith('T') || name.includes('TENOR')) return 'Tenor';
        if (name.startsWith('B') || name.includes('BASS') || name.includes('BAR')) return 'Bass';
        return null;
    };

    // Clear all voice radio buttons
    $$('input[name="subVoicePart"]').forEach(radio => radio.checked = false);

    if (userId) {
        // Editing existing substitute (Benutzer mit IsSubstitute=true)
        const user = state.users.find(u => String(u.id) === String(userId));
        if (!user) return;

        title.textContent = 'Edit Substitute';
        $('#subFirstName').value = user.Vorname || '';
        $('#subLastName').value = user.Nachname || '';
        $('#subEmail').value = user.Email || user.email || '';
        $('#subPhone').value = formatUsPhone(user.Phone || user.Telefon);
        wirePhoneInput($('#subPhone'));
        $('#subFee').value = user.SubstituteFee || '';
        $('#subNotes').value = user.SubstituteNotes || '';
        $('#subSuggestedBy').value = user.SuggestedBy || '';
        $('#subOtherChurch').value = user.OtherChurch || '';

        // Set voice radio button
        const mainVoice = getMainVoiceFromId(user.VoiceID);
        if (mainVoice) {
            const radio = $(`input[name="subVoicePart"][value="${mainVoice}"]`);
            if (radio) radio.checked = true;
        }
    } else {
        // New substitute
        title.textContent = 'New Substitute';
        $('#subFirstName').value = '';
        $('#subLastName').value = '';
        $('#subEmail').value = '';
        $('#subPhone').value = '';
        $('#subFee').value = '';
        $('#subNotes').value = '';
        $('#subSuggestedBy').value = '';
        $('#subOtherChurch').value = '';
        wirePhoneInput($('#subPhone'));
    }

    dialog.showModal();
}

async function handleSaveSubstitute() {
    const firstName = $('#subFirstName').value.trim();
    const lastName = $('#subLastName').value.trim();

    if (!firstName && !lastName) {
        notify.error('Please enter a name');
        return;
    }

    // Get selected voice from radio buttons
    const selectedVoice = $('input[name="subVoicePart"]:checked')?.value || null;

    // Find a VoiceID that matches the selected main voice
    let voiceId = null;
    if (selectedVoice) {
        const matchingVoice = state.voiceParts.find(v => {
            const name = (v.Voice || '').toUpperCase();
            if (selectedVoice === 'Soprano' && (name.startsWith('S') || name.includes('SOPRAN'))) return true;
            if (selectedVoice === 'Alto' && (name.startsWith('A') || name.includes('ALT'))) return true;
            if (selectedVoice === 'Tenor' && (name.startsWith('T') || name.includes('TENOR'))) return true;
            if (selectedVoice === 'Bass' && (name.startsWith('B') || name.includes('BASS') || name.includes('BAR'))) return true;
            return false;
        });
        if (matchingVoice) voiceId = matchingVoice.id;
    }

    // Substitutes werden in Benutzer-Tabelle gespeichert
    const fields = {
        Vorname: firstName,
        Nachname: lastName,
        Email: $('#subEmail').value.trim(),
        Phone: formatUsPhone($('#subPhone').value),
        VoiceID: voiceId ? parseInt(voiceId) : null,
        SubstituteFee: $('#subFee').value ? parseFloat($('#subFee').value) : null,
        SubstituteNotes: $('#subNotes').value.trim(),
        SuggestedBy: $('#subSuggestedBy').value.trim() || null,
        OtherChurch: $('#subOtherChurch').value.trim() || null,
        IsSubstitute: true
    };

    // Gleiche E-Mail wie ein anderes Konto ist gesperrt — gegen ALLE Benutzer, auch inaktive.
    // Eine unveränderte Adresse prüft (wie der Server) niemand: Altbestand blockiert sonst jede Änderung.
    const editing = state.editingUserId ? state.users.find(u => String(u.id) === String(state.editingUserId)) : null;
    const emailChanged = (editing?.Email || '').trim().toLowerCase() !== fields.Email.toLowerCase();
    const byEmail = emailChanged
        ? findDuplicateUsers(fields, dataService.get('Benutzer') || state.users, state.editingUserId).byEmail
        : null;
    if (byEmail) { notify.error(emailInUseMessage(byEmail)); return; }

    try {
        if (state.editingUserId) {
            // Update existing Benutzer
            const success = await dataService.update('Benutzer', state.editingUserId, fields);
            if (!success) throw await benutzerWriteError(emailChanged ? fields.Email : '', state.editingUserId);

            const idx = state.users.findIndex(u => String(u.id) === String(state.editingUserId));
            if (idx !== -1) {
                state.users[idx] = { ...state.users[idx], ...fields };
            }

            notify.success('Substitute updated');
        } else {
            // Create new Benutzer als Substitute
            const result = await dataService.create('Benutzer', fields);
            if (!result) throw await benutzerWriteError(fields.Email);

            const newId = result.id || result.data?.id;
            state.users.push({ id: String(newId), ...fields });
            notify.success('Substitute added');
        }

        $('#substituteDialog').close();
        renderSubstitutesView();
    } catch (error) {
        logger.error('Failed to save substitute', error);
        notify.error(error.userFacing ? error.message : 'Failed to save substitute');
    }
}

async function removeSubstitute(userId) {
    if (!await confirm({ message: 'Delete this substitute?', danger: true })) return;

    try {
        // Löscht den Benutzer komplett aus Ninox
        const success = await dataService.delete('Benutzer', userId);
        if (!success) throw new Error('Delete failed');

        // Aus lokalem State entfernen
        state.users = state.users.filter(u => String(u.id) !== String(userId));

        notify.success('Substitute deleted');
        renderSubstitutesView();
    } catch (error) {
        logger.error('Failed to delete substitute', error);
        notify.error('Failed to delete');
    }
}

// Email functionality using the existing Email modal
// ============================================================
// EMAIL CHOIR SCHEDULE
// ============================================================

/** Chorplan als PDF an die aktiven Mitglieder dieses Chores.
 *  Monatsauswahl, PDF, Upload, Betreff/Text und Mail-Modal liegen in
 *  src/core/choir-schedule-mail.js — dieselben Funktionen, die Services nutzt
 *  („Email Schedule" dort). Der Chor steht hier schon fest, daher wird nur noch
 *  „bis Ende von …" gefragt; Beginn ist immer heute. */
async function handleEmailScheduleToChoir(choirId) {
    const choir = state.choirs.find(c => String(c.id) === String(choirId));
    if (!choir) return;

    const endDay = await pickScheduleEndDay({ title: `📧 Email Schedule — ${escapeHtml(choir.Name || 'Choir')}` });
    if (!endDay) return;   // abgebrochen

    const btn = $('#btnEmailSchedule');
    const originalHTML = btn?.innerHTML;

    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Generating & Opening Email...'; }

        // Empfaenger: alle Mitglieder dieses Chores mit E-Mail-Adresse, auch inaktive (pausiert, 15.10.2026);
        // deaktivierte Konten nicht
        const recipients = state.choirMembers
            .filter(m => String(m.ChoirID) === String(choirId))
            .map(m => {
                const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
                if (!user || user.Aktiv === false || user.Aktiv === 'false' || String(user.Aktiv) === '0') return null;
                const email = user.Email || user.email;
                return email ? { name: `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || email, email } : null;
            })
            .filter(Boolean);

        // choirMap + Dienste in das Format bringen, das der ChoirScheduleExporter erwartet
        // (gleiche Abbildung wie in Services.mapServices)
        const choirMap = {};
        state.choirs.forEach(c => {
            choirMap[String(c.id)] = {
                name: c.Name || 'Choir',
                frequency: c.ServiceFrequency || '',
                color: c.Color || 'var(--brand-gold)',
                rehearsalDay: c.RehearsalDay !== null && c.RehearsalDay !== '' && c.RehearsalDay !== undefined ? parseInt(c.RehearsalDay) : null,
                rehearsalTime: (c.RehearsalTime || '').slice(0, 5)
            };
        });

        await dataService.load('ServiceChoirs');
        const serviceChoirMap = buildServiceChoirMap();
        const mappedServices = state.services.map(r => {
            const typCode = Number(r.Auswahl || r.typ_code || r.TypCode || 1);
            const choirIdsArr = serviceChoirMap[String(r.id)] || [];
            return {
                id: String(r.id),
                datum: (r.Datum || '').slice(0, 10),
                uhrzeit: (r.Uhrzeit || '').slice(0, 5),
                warmUp: r.WarmUp ? String(r.WarmUp).slice(0, 5) : '',
                typCode,
                feast: r.Feast || '',
                withChoir: r.WithChoir === true,
                noRehearsal: r.NoRehearsal === true,
                choirIds: choirIdsArr,
                choirName: choirIdsArr.map(cid => choirMap[cid]?.name).filter(Boolean).join(', ') || null,
                oneAndDone: choirIdsArr.some(cid => !!(choirMap[cid]?.frequency))
            };
        });

        await sendChoirScheduleMail({
            choirName: choir.Name || 'Choir',
            recipients,
            services: mappedServices,
            choirMap,
            endDay,
            webhookUrl: configService.get('kantor_webhook')
        });
    } catch (error) {
        logger.error('Email Choir Schedule failed', error);
        notify.error(error.message);
    } finally {
        if (btn) { btn.disabled = false; if (originalHTML) btn.innerHTML = originalHTML; }
    }
}

// Bezahlung je Gruppe (ChoirMembers.PayRole) wird seit 30.09.2026 im Benutzerformular gepflegt
// (Reiter „Payment“, modale/PaymentProfileForm.js) — in der Chor-Liste nicht mehr angezeigt.

/** Rolle in der Gruppe inline bearbeiten (Enter/Verlassen speichert, Esc bricht ab). */
function editMemberRole(btn) {
    const member = state.choirMembers.find(m => String(m.id) === String(btn.dataset.memberId));
    if (!member) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input member-role-input';
    input.maxLength = 100;
    input.value = member.Role || '';
    input.placeholder = 'e.g. Cantor, Oboe';
    input.dataset.action = 'role-input';   // Klick nicht als „Details öffnen" werten
    btn.replaceWith(input);
    input.focus();
    let done = false;
    const finish = async (save) => {
        if (done) return;
        done = true;
        const value = input.value.trim();
        if (!save || value === (member.Role || '')) { renderChoirDetail(); return; }
        try {
            const success = await dataService.update('ChoirMembers', member.id, { Role: value || null });
            if (!success) throw new Error('Update failed');
            member.Role = value || null;
            notify.success('Role saved');
        } catch (error) {
            logger.error('Failed to save role', error);
            notify.error('Failed to save role');
        }
        renderChoirDetail();
    };
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
}

// Toggle member active/inactive status
async function toggleMemberActive(memberId) {
    const member = state.choirMembers.find(m => String(m.id) === String(memberId));
    if (!member) return;

    const currentActive = member.Active !== false && member.Active !== 'false';
    const newValue = !currentActive;

    try {
        // Austragen hält den letzten Tag der Pfarrei fest (Payroll außerhalb der Saison, payroll-rules.js)
        const fields = choirMembershipFields(newValue, parishToday());
        const success = await dataService.update('ChoirMembers', memberId, fields);
        if (!success) throw new Error('Update failed');

        Object.assign(member, fields);
        const note = await syncGroupRole(member.ChoirID, member.BenutzerID, newValue);
        notify.success((newValue ? 'Member activated' : 'Member deactivated') + roleNote([note]));
        renderChoirDetail();
    } catch (error) {
        logger.error('Failed to toggle member status', error);
        notify.error('Failed to update');
    }
}


// Generate Choir List PDF (direct download like ChoirScheduleExporter)
async function generateChoirListPDF(choirId) {
    const choir = state.choirs.find(c => String(c.id) === String(choirId));
    if (!choir) return;

    const activeMembers = state.choirMembers.filter(m =>
        String(m.ChoirID) === String(choirId) &&
        m.Active !== false && m.Active !== 'false'
    );

    const btn = $('#btnGenerateList');
    const originalHTML = btn?.innerHTML;

    try {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = 'Generating...';
        }

        // Load jsPDF
        const jsPDF = await loadJsPDF();
        const doc = new jsPDF('p', 'pt', 'letter');

        // Constants
        const PAGE_W = 612;
        const PAGE_H = 792;
        const MARGIN = 50;

        // Build member data grouped by voice
        const getMainVoice = (voiceName) => {
            if (!voiceName) return 'Other';
            const v = voiceName.toUpperCase();
            if (v.startsWith('S') || v.includes('SOPRAN')) return 'Soprano';
            if (v.startsWith('A') || v.includes('ALT')) return 'Alto';
            if (v.startsWith('T') || v.includes('TENOR')) return 'Tenor';
            if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) return 'Bass';
            return 'Other';
        };

        const groups = { Soprano: [], Alto: [], Tenor: [], Bass: [], Other: [] };

        activeMembers.forEach(m => {
            const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
            if (!user) return;
            // Voice aus Benutzer-Tabelle lesen
            const voicePart = state.voiceParts.find(v => String(v.id) === String(user.VoiceID));
            const voiceName = voicePart?.Voice || '';
            const mainVoice = getMainVoice(voiceName);

            groups[mainVoice].push({
                name: `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown',
                voice: voiceName,
                phone: formatUsPhone(user.Phone || user.Telefon),
                email: user.Email || user.email || '',
                isSL: isSectionLeader(user)
            });
        });

        // Sort each group alphabetically
        Object.values(groups).forEach(g => g.sort((a, b) => a.name.localeCompare(b.name)));

        // Header
        doc.setFillColor(choir.Color || '#CC9500');
        doc.rect(0, 0, PAGE_W, 80, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(24);
        doc.setTextColor(255, 255, 255);
        doc.text(choir.Name, MARGIN, 45);

        doc.setFontSize(11);
        doc.setFont('helvetica', 'normal');
        doc.text(`Member Directory • ${activeMembers.length} members`, MARGIN, 65);

        let y = 110;
        const COL_NAME = MARGIN;
        const COL_VOICE = 200;
        const COL_PHONE = 280;
        const COL_EMAIL = 400;

        // Column headers
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 116, 139);
        doc.text('NAME', COL_NAME, y);
        doc.text('VOICE', COL_VOICE, y);
        doc.text('PHONE', COL_PHONE, y);
        doc.text('EMAIL', COL_EMAIL, y);
        y += 20;

        doc.setDrawColor(226, 232, 240);
        doc.line(MARGIN, y - 5, PAGE_W - MARGIN, y - 5);

        // Render each voice group
        const voiceColors = {
            'Soprano': [236, 72, 153],
            'Alto': [139, 92, 246],
            'Tenor': [59, 130, 246],
            'Bass': [5, 150, 105],
            'Other': [100, 116, 139]
        };

        ['Soprano', 'Alto', 'Tenor', 'Bass', 'Other'].forEach(voice => {
            const members = groups[voice];
            if (members.length === 0) return;

            // Check for page break
            if (y > PAGE_H - 100) {
                doc.addPage();
                y = MARGIN;
            }

            // Voice section header
            const [r, g, b] = voiceColors[voice];
            doc.setFillColor(r, g, b);
            doc.roundedRect(MARGIN, y, PAGE_W - 2 * MARGIN, 24, 4, 4, 'F');

            doc.setFont('helvetica', 'bold');
            doc.setFontSize(11);
            doc.setTextColor(255, 255, 255);
            doc.text(`${voice} (${members.length})`, MARGIN + 10, y + 16);
            y += 35;

            // Members
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(10);

            members.forEach(m => {
                if (y > PAGE_H - 50) {
                    doc.addPage();
                    y = MARGIN;
                }

                doc.setTextColor(30, 41, 59);
                doc.text(m.name + (m.isSL ? ' (SL)' : ''), COL_NAME, y);

                doc.setTextColor(100, 116, 139);
                doc.text(m.voice || '-', COL_VOICE, y);
                doc.text(m.phone || '-', COL_PHONE, y);
                doc.text(m.email || '-', COL_EMAIL, y, { maxWidth: 160 });

                y += 18;
            });

            y += 10;
        });

        // Footer
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        const generatedAt = formatInstant(new Date(), { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
        doc.text(`Generated on ${generatedAt}`, PAGE_W / 2, PAGE_H - 30, { align: 'center' });

        // Save
        const fileName = choir.Name.replace(/[^a-zA-Z0-9]/g, '_');
        doc.save(`${fileName}_Members.pdf`);

        notify.success('PDF generated successfully');
    } catch (error) {
        logger.error('Choir List PDF failed', error);
        notify.error('PDF generation failed');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHTML;
        }
    }
}

// Load jsPDF library dynamically
async function loadJsPDF() {
    if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;

    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        script.onload = () => {
            if (window.jspdf?.jsPDF) {
                resolve(window.jspdf.jsPDF);
            } else {
                reject(new Error('jsPDF not loaded'));
            }
        };
        script.onerror = () => reject(new Error('Failed to load jsPDF'));
        document.head.appendChild(script);
    });
}

// ============================================================
// NAME TAGS PDF
// ============================================================

async function generateNameTagsPDF(choirId) {
    const choir = state.choirs.find(c => String(c.id) === String(choirId));
    if (!choir) return;

    const activeMembers = state.choirMembers.filter(m =>
        String(m.ChoirID) === String(choirId) &&
        m.Active !== false && m.Active !== 'false'
    );

    if (activeMembers.length === 0) {
        notify.info('No active members in this choir');
        return;
    }

    const btn = $('#btnNameTags');
    const originalHTML = btn?.innerHTML;

    try {
        if (btn) { btn.disabled = true; btn.innerHTML = 'Generating...'; }

        const jsPDF = await loadJsPDF();
        // Letter landscape: 792 x 612 pt
        const doc = new jsPDF('l', 'pt', 'letter');
        const W = 792;
        const H = 612;

        const getMainVoice = (voiceName) => {
            if (!voiceName) return '';
            const v = voiceName.toUpperCase();
            if (v.startsWith('S') || v.includes('SOPRAN')) return 'Soprano';
            if (v.startsWith('A') || v.includes('ALT')) return 'Alto';
            if (v.startsWith('T') || v.includes('TENOR')) return 'Tenor';
            if (v.startsWith('B') || v.includes('BASS') || v.includes('BAR')) return 'Bass';
            return voiceName;
        };

        const members = activeMembers.map(m => {
            const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
            if (!user) return null;
            const voicePart = state.voiceParts.find(v => String(v.id) === String(user.VoiceID));
            return {
                name: `${user.Vorname || ''} ${user.Nachname || ''}`.trim() || 'Unknown',
                voice: getMainVoice(voicePart?.Voice || '')
            };
        }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));

        members.forEach((m, i) => {
            if (i > 0) doc.addPage('letter', 'l');

            // Name - bold, centered, large
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(72);
            doc.setTextColor(0, 0, 0);
            doc.text(m.name, W / 2, H / 2 - 20, { align: 'center' });

            // Voice part - below name, lighter
            if (m.voice) {
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(36);
                doc.setTextColor(100, 100, 100);
                doc.text(m.voice, W / 2, H / 2 + 40, { align: 'center' });
            }
        });

        doc.save(`NameTags_${(choir.Name || 'Choir').replace(/\s+/g, '_')}.pdf`);
        notify.success(`${members.length} name tags generated`);

    } catch (error) {
        logger.error('Name Tags PDF failed', error);
        notify.error('PDF generation failed');
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = originalHTML; }
    }
}

// ============================================================
// MEMBER LABELS (Etikettenbogen)
// ============================================================

// Namen der aktiven Chormitglieder auf den Etikettenbogen (30 Zellen) drucken —
// gleiche Vorlage wie die Archiv-Labels, aber Name gross + fett mit Pfeil dahinter.
async function printMemberLabels(choirId) {
    const choir = state.choirs.find(c => String(c.id) === String(choirId));
    if (!choir) return;

    const names = state.choirMembers
        .filter(m => String(m.ChoirID) === String(choirId) && m.Active !== false && m.Active !== 'false')
        .map(m => {
            const user = state.users.find(u => String(u.id) === String(m.BenutzerID));
            if (!user) return null;
            return `${user.Vorname || ''} ${user.Nachname || ''}`.trim();
        })
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));

    if (!names.length) {
        notify.info('No active members in this choir');
        return;
    }

    try {
        const { openChoirLabelModal } = await import('/modale/PrintLabelChoir.js');
        openChoirLabelModal({ choirName: choir.Name || 'Choir', names });
    } catch (error) {
        logger.error('Label modal failed', error);
        notify.error('Could not open label printing');
    }
}

// ============================================================
// CHOIR MODAL HELPERS
// ============================================================

function updateModalHeaderColor(color) {
    const header = $('#choirModalHeader');
    if (!header) return;

    // Create a complementary gradient
    const lighterColor = adjustColor(color, 40);
    header.style.background = `linear-gradient(135deg, ${color} 0%, ${lighterColor} 100%)`;
}

function adjustColor(hex, percent) {
    // Make color lighter
    const num = parseInt(hex.replace('#', ''), 16);
    const r = Math.min(255, (num >> 16) + percent);
    const g = Math.min(255, ((num >> 8) & 0x00FF) + percent);
    const b = Math.min(255, (num & 0x0000FF) + percent);
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function updateRehearsalFieldsVisibility() {
    const dayGroup = $('#rehearsalDayGroup');
    const timeGroup = $('#rehearsalTimeGroup');
    if (!dayGroup || !timeGroup) return;

    const selectedType = document.querySelector('input[name="rehearsalType"]:checked')?.value;
    const show = selectedType === 'weekly';
    dayGroup.style.display = show ? 'block' : 'none';
    timeGroup.style.display = show ? 'block' : 'none';
}

function updateServiceFieldsVisibility() {
    const dayGroup = $('#serviceDayGroup');
    const timeGroup = $('#serviceTimeGroup');
    const warmUpGroup = $('#warmUpTimeGroup');
    if (!dayGroup || !timeGroup) return;

    const show = $('#choirServiceFrequency')?.value !== 'ondemand';
    dayGroup.style.display = show ? 'block' : 'none';
    timeGroup.style.display = show ? 'block' : 'none';
    if (warmUpGroup) warmUpGroup.style.display = show ? 'block' : 'none';
}

function updateSeasonFieldsVisibility() {
    const ignoreSeason = $('#choirIgnoreSeason')?.checked;
    const startGroup = $('#seasonStartGroup');
    const endGroup = $('#seasonEndGroup');
    if (startGroup) startGroup.style.display = ignoreSeason ? 'none' : 'block';
    if (endGroup) endGroup.style.display = ignoreSeason ? 'none' : 'block';
}

// ============================================================
// SEATING CHART
// ============================================================

async function toggleSeatingChart() {
    if (state.seatingChartActive) {
        destroySeatingChart();
        state.seatingChartActive = false;
        // Restore left sidebar
        const sidebar = $('.choir-sidebar');
        if (sidebar) sidebar.style.display = '';
        renderChoirDetail();
    } else {
        state.seatingChartActive = true;
        // Hide left sidebar completely
        const sidebar = $('.choir-sidebar');
        if (sidebar) sidebar.style.display = 'none';
        await renderSeatingChart(state.currentChoirId, state, VOICE_COLORS);
    }
}

// Doppelklick auf ein Mitglied im Sitzplan: dasselbe Mitglieder-Fenster wie in der Chor-Ansicht
document.addEventListener('seatingchart:openmember', (e) => {
    if (state.seatingChartActive && e.detail?.memberId) openMemberInfo(e.detail.memberId);
});

// Listen for close event from SeatingChart module
document.addEventListener('seatingchart:close', () => {
    if (state.seatingChartActive) {
        destroySeatingChart();
        state.seatingChartActive = false;
        // Restore left sidebar
        const sidebar = $('.choir-sidebar');
        if (sidebar) sidebar.style.display = '';
        renderChoirDetail();
    }
});

// ============================================================
// HELPERS
// ============================================================

function getInitials(name) {
    return name
        .split(' ')
        .map(n => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);
}

function formatTime12(time24) {
    if (!time24) return '';
    const [hours, minutes] = time24.split(':');
    const h = parseInt(hours);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${h12}:${minutes} ${ampm}`;
}

function formatBirthday(dateStr) {
    if (!dateStr) return '-';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const parts = dateStr.split('-');
    if (parts.length < 3) return dateStr;
    const month = months[parseInt(parts[1]) - 1] || '';
    const day = parseInt(parts[2]);
    return `${month} ${day}`;
}

/**
 * Konto der Gruppen-Bezahlung: Auswahl aus dem Kontenplan (Budget → BudgetAccounts, seit 30.09.2026).
 * Ein alter Wert außerhalb des Kontenplans bleibt sichtbar; ohne Leserecht bleibt nur der aktuelle Wert.
 */
async function fillChoirAcctOptions(value) {
    const sel = $('#choirPayAcct');
    if (!sel) return;
    const v = String(value || '');
    const opt = (code, label, selected) => `<option value="${escapeHtml(code)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    sel.innerHTML = '<option value="">—</option>' + (v ? opt(v, v, true) : '');
    try {
        if (dataService.shareLinks && !dataService.shareLinks.BudgetAccounts) dataService.shareLinks.BudgetAccounts = '/api/db-proxy.php?table=BudgetAccounts';
        const accounts = ((await dataService.load('BudgetAccounts')) || []).map(a => (a.fields ? { id: a.id, ...a.fields } : a))
            .filter(a => !Number(a.IsGroup) && Number(a.Active ?? 1) !== 0)
            .sort((a, b) => String(a.Code).localeCompare(String(b.Code), undefined, { numeric: true }));
        const known = accounts.some(a => String(a.Code) === v);
        sel.innerHTML = '<option value="">—</option>'
            + (!known && v ? opt(v, `${v} (not in the chart of accounts)`, true) : '')
            + accounts.map(a => opt(a.Code, `${a.Code} · ${a.Name || ''}`, String(a.Code) === v)).join('');
    } catch (e) {
        logger.warn('[Choir] chart of accounts', e);
    }
}
