/**
 * /modules/Services/Services.js
 * Services Module - Service Planning and Management
 * 
 * UPDATED: 
 * - Admin/Non-Admin Berechtigungen
 * - AppConfig availability_end (scheduleEndDay()) für Export-Dialoge und Schedule-Mails
 * - Status-Klick öffnet Modal
 * - isRegularRehearsal: Prüft gegen Chorgruppen-RehearsalDay/Time
 */

import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { configService } from '/src/core/config-service.js';

/** Kirchenname fuer Dateinamen: „Our Lady Queen of Angels" → „Our-Lady-Queen-of-Angels". */
const churchSlug = () => String(configService.get('church_name', 'St. Ignatius')).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { isSectionLeader, isKantor, isActive } from '/src/core/user-roles.js';
import { $, $$, escapeHtml, ymToString, ymdToString } from '/src/core/utils.js';
import { LiturgicalCalculator, liturgicalSeason } from '/src/core/LiturgicalCalculator.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager } from '/src/components/modal-manager.js';
import { getTypeName, isSpecialType, getTypeCategory } from '/src/core/service-types.js';
import { showAbsenceModal } from '/modale/AbsenceModal.js';
import { openChoirScheduleDialog } from './ChoirScheduleExporter.js';
import { sendChoirScheduleMail, scheduleEndDay } from '/src/core/choir-schedule-mail.js';
import { parishToday, parishNow, formatDayRange, formatDay, formatClock, weekdayName, weekdayOf, weekdayOrNone, daysInMonth as monthLength, startOfWeek, dayOf, addDays, nextWeekday, parseDay } from '/src/core/parish-time.js';
import { showEmailModal } from '/modale/Email.js';
import { resolveTemplateId } from '/modale/ServiceMailHelper.js';
import { showAddServiceModal } from '/modale/AddServiceModal.js';
import { PlanGenerator } from './PlanGenerator.js';
import { findLinkedMainMass as findLinkedMainMassShared, isLinkedSecondaryMass, isMainPlanMass, isWeekendEditAnchor, weekendMasses, linkedPreludeConcert } from '/modules/Services/linked-mass.js';
import { buildServiceChoirMap } from '/src/core/service-choirs.js';
import { generateCantorPDFBlob } from './CantorScheduleExporter.js';
import { loadLayout, showFromLayout, getLayoutNameForType } from '/src/core/ModalLayoutRenderer.js';
import { router, parseYearMonth } from '/src/core/router.js';
import { badgeLabel } from '/src/core/service-badge.js';
import { openMeetingDialog, openDayMarkerDialog } from '/modale/CalendarEntryDialogs.js';
import { extendMeetingTemplates } from '/src/core/meeting-templates.js';
import { cantorUnavailableReason, cantorBusyReason } from '/src/core/cantor-availability.js';
import { loadShareOptions, describeShare } from '/src/core/share-picker.js';
import { SVC_FUNERAL, SVC_WEDDING, SVC_SCHOOL, SVC_QUINCEANERA, PRIVATE_SERVICE_TYPES, RITUALS } from '/src/core/rituals.js';

// ============================================================
// DYNAMIC MODAL LOADER
// All service modals use JSON layouts from /layouts/ directory
// ============================================================

async function showDynamicModal(service, viewOnly = false, opts = {}) {
    // Sa 17:00 (Vigil) und So 07:30 sind musikalisch dieselbe Messe wie So 09:30 →
    // immer das 9:30-Hauptmessen-Modal öffnen (es trägt den Plan fürs ganze Wochenende).
    const clicked = service;
    service = findLinkedMainMass(service) || service;
    // OLQA-Wochenende: Messe-Leiste links im Plan-Fenster (vorgewaehlt = angeklickte Messe)
    const wk = weekendMasses(service, state.services);
    if (wk) opts = { ...opts, weekend: { masses: wk, selectedId: String(clicked.id) } };
    // Prelude-Konzert + Messe (Christmette): Seitenleiste zum Wechseln zwischen beiden Fenstern
    const lk = wk ? null : linkedPreludeConcert(service, state.services);
    if (lk) {
        opts = { ...opts, linked: { items: lk, selectedId: String(service.id), open: (id) => {
            const other = state.services.find(s => String(s.id) === String(id));
            if (other && String(other.id) !== String(service.id)) showDynamicModal(other, viewOnly);
        } } };
    }
    state._openServiceId = service.id;   // für ↑/↓-Navigation: zuletzt geöffneter Dienst
    const typCode = Number(service.typCode);
    const layoutName = getLayoutNameForType(typCode);

    if (!layoutName) {
        // Typen ohne eigenes Fenster (z. B. Baptism): Kantor/Organist werden direkt in der Liste eingeteilt
        notify.info('This service type has no detail window. Assign cantor and organist directly in the list.');
        return;
    }

    try {
        const layout = await loadLayout(layoutName);
        if (!layout) throw new Error(`Layout '${layoutName}' not found`);
        return showFromLayout(layout, service, viewOnly, opts);
    } catch (e) {
        logger.error(`Failed to load layout '${layoutName}':`, e);
        notify.error('Could not open service details');
    }
}

// Webhook URL from AppConfig
const getKantorHookUrl = () => configService.get('kantor_webhook');

// Helper: Replace placeholders in email templates
function replacePlaceholders(template, replacements) {
    let result = template;
    for (const [placeholder, value] of Object.entries(replacements)) {
        result = result.replace(new RegExp(placeholder.replace(/[{}]/g, '\\$&'), 'g'), value);
    }
    return result;
}

// ============================================================
// STATE
// ============================================================

const state = {
    services: [],
    cantors: [],
    organists: [],   // Benutzer mit Rolle „Organist" (Organist-Spalte in der Liste)
    allUsers: [],
    absences: [],
    serviceTypes: [],
    filter: 'all',
    showPast: false,
    actionFilter: '',             // Aufgaben-Leiste: '' | confirm | cantor | organist | pending
    hidden: new Set(),            // ausgeblendete Zeilenarten (VIEW_KINDS), dauerhaft je Benutzer
    auditionDates: [],            // Vorsinge-Termine aus Auditions (nur Admin)
    concertDates: [],             // Termine externer Konzerte (Menü Concerts, für alle)
    birthdays: [],                // Geburtstage der Mitglieder der Chöre, die man leitet (api/birthdays.php, I-10)
    requests: new Map(),          // Anfragen an Kantoren/Organisten: 'serviceId|role' → Map(userId → {status, note, …})
    payDeadlines: [],             // Payroll-Deadlines aus Timesheets (api/timesheets.php?action=deadlines)
    meetings: [],                 // Meetings (früher Year Calendar) — Server liefert nur sichtbare (aclMeetingVisible)
    shareOpts: { people: [], groups: [] },
    onlyMine: false,              // „Mine": nur Termine, an denen man beteiligt ist (wie der Kalender-Feed)
    myStaffChoirIds: [],          // Chöre, die man leitet (ChoirStaff)
    collapsedWeekends: new Set(), // eingeklappte Wochenend-Blöcke (Sonntags-Datum)
    year: parishNow().year,       // der Monat der Pfarrei, nicht der des Browsers
    month: parishNow().month,
    isAdmin: false,
    seesAllServices: false,       // Office Admin: alle Termine sehen (nur ansehen)
    isRealAdmin: false,           // NEU: Speichert den echten Admin-Status
    simulateUserView: false,      // NEU: Admin simuliert User-Ansicht
    simulatedUserId: null,        // BenutzerID des simulierten Users
    realCurrentUserId: null,      // Echte currentUserId für Restore
    realUserChoirIds: null,       // Echte userChoirIds für Restore
    choirMembersData: [],         // ChoirMembers für User-Simulation
    viewMode: 'table',            // NEU: 'table' oder 'calendar'
    currentUserId: null,
    currentUserAuthId: null,
    currentUserEmail: null,
    officeContact: null,
    liturgicalData: [],
    dayMarkers: {}                // 'YYYY-MM-DD' → { id, label, hideHint, note }
};
// ============================================================
// HELPER FUNCTIONS
// ============================================================
/**
 * Prüft ob eine Probe "regulär" ist anhand der Chorgruppen-Zeiten.
 * Ein Service gilt als regulär, wenn Wochentag + Uhrzeit mit einer
 * zugeordneten Chorgruppe übereinstimmen (oder mit irgendeiner, falls
 * keine Chorgruppe zugeordnet ist).
 */
function isRegularRehearsal(datum, uhrzeit, typCode = 5, choirIds = []) {
    if (!datum) return true;

    const dayOfWeek = weekdayOrNone(datum); // 0=Sonntag, 3=Mittwoch
    const time = (uhrzeit || '').slice(0, 5);

    // Relevante Chöre: zugeordnete oder alle mit Probezeit
    const choirsToCheck = choirIds.length > 0
        ? choirIds.map(id => state.choirMap?.[id]).filter(Boolean)
        : Object.values(state.choirMap || {});

    // Prüfe ob Tag + Uhrzeit mit irgendeinem Chor übereinstimmen
    return choirsToCheck.some(choir => {
        if (choir.rehearsalDay === null || choir.rehearsalDay === undefined) return false;
        if (choir.rehearsalDay !== dayOfWeek) return false;
        if (!time || !choir.rehearsalTime) return choir.rehearsalDay === dayOfWeek;
        return time === choir.rehearsalTime;
    });
}

/**
 * Findet am selben Tag eine FRUEHERE Probe? Dann ist der Raum bereits offen bzw. reserviert
 * (typischer Fall: zusaetzliche Section-Leader-Probe nach der Chorprobe am Mittwoch) und die
 * Tuer-Warnung waere nur Laerm. Abgesagte Proben (noRehearsal) zaehlen nicht als Vorgaenger.
 */
function hasEarlierRehearsalSameDay(s) {
    const time = (s.uhrzeit || '').slice(0, 5);
    if (!time) return false;
    return (state.services || []).some(o =>
        String(o.id) !== String(s.id)
        && String(o.datum) === String(s.datum)
        && (o.typCode === 5 || o.typCode === 6)
        && !o.noRehearsal
        && (o.uhrzeit || '').slice(0, 5) !== ''
        && (o.uhrzeit || '').slice(0, 5) < time
    );
}

function syncShowPastToSelection() {
    const { year: curYear, month: curMonth } = parishNow();

    const isPastSelection =
        (state.year < curYear) ||
        (state.year === curYear && state.month < curMonth);

    const isCurrentSelection =
        (state.year === curYear && state.month === curMonth);

    const cb = document.getElementById('showPastEvents');

    if (isPastSelection) {
        state.showPast = true;
        if (cb) cb.checked = true;
    } else if (isCurrentSelection) {
        state.showPast = false;
        if (cb) cb.checked = false;
    } else {
        state.showPast = false;
        if (cb) cb.checked = false;
    }
}

// $, $$, escapeHtml imported from utils.js; Tage und Uhrzeiten aus parish-time.js

function resolveLiturgicalColor(colorName) {
    if (!colorName) return '#9ca3af';
    const n = colorName.toLowerCase();
    if (/(grün|gruen|green)/.test(n)) return '#16a34a';
    if (/(weiß|weiss|white)/.test(n)) return '#e5e7eb';
    if (/(rot|red)/.test(n)) return '#dc2626';
    if (/(violett|purple|violet)/.test(n)) return '#7c3aed';
    if (/(rosa|rose)/.test(n)) return '#ec4899';
    if (/(schwarz|black)/.test(n)) return '#374151';
    if (/(gold)/.test(n)) return '#eab308';
    return '#9ca3af';
}

function getFeastNameByType(typeCode) {
    return isSpecialType(typeCode) ? getTypeName(typeCode) : '';
}

/**
 * Checks if a service is relevant for the current non-admin user.
 * Admins always see everything. Non-admins see:
 * - Services where they are the assigned cantor
 * - Services that have their choir(s) assigned via ServiceChoirs
 * - WithChoir services without specific choir assignment (visible to all choir members)
 * - Rehearsals (type 5/6) for their choir(s)
 */
/** Office Admin: dieselbe Liste wie Admins (Hinweise, Aufgaben-Leiste, Attendance-Zähler), aber nur zum Ansehen. */
function hasAdminView() {
    return state.isAdmin || (state.seesAllServices && !state.simulateUserView);
}

function isServiceRelevantForUser(s) {
    if (state.isAdmin) return true;
    if (state.seesAllServices && !state.simulateUserView) return true;
    if (!state.userChoirIds) return true;

    // Staff: sieht ALLE Messen und Gottesdienste (typCode 1–4 und eigene Typen der Kategorie „service",
    // z. B. Remembrance Mass, Vesper), aber KEINE Chorproben, Beerdigungen, Hochzeiten, Konzerte, Schulmessen.
    if (state.isStaff && isMassType(Number(s.typCode))) return true;

    // Cantor match - user is assigned as cantor
    if (s.kantorId && s.kantorId === state.currentUserId) return true;

    // Choir match via ServiceChoirs junction (masses, rehearsals, concerts)
    if (s.choirIds.length > 0) {
        return s.choirIds.some(cid => state.userChoirIds.includes(cid));
    }

    return false;
}

// ============================================================
// DATA MAPPING
// ============================================================

function mapCantors(rawUsers) {
    return (rawUsers || [])
        .map(raw => {
            const u = raw.fields || raw;
            const id = u.BenutzerID || u.KantorID || raw.id || u.id;
            const rawEmail = u.Email || u.email || u['E-Mail'] || u.Mail || '';

            return {
                id: String(id),
                name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'Unknown',
                email: rawEmail,
                availability: u.CantorAvailability || null,   // src/core/cantor-availability.js
                isSectionLeader: isSectionLeader(u),
                isCantor: isKantor(u),
                isActive: isActive(u)
            };
        })
        .filter(u => u.isCantor && u.isActive)
        .sort((a, b) => a.name.localeCompare(b.name));
}

// Organisten für die Organist-Spalte — Rolle „Organist" am Benutzer.
// Der Music Director (Settings → Contacts) steht immer in der Liste, auch ohne die Rolle.
function mapOrganists(rawUsers) {
    const mdId = String(configService.get('contact_music_director') || '');
    return (rawUsers || [])
        .map(raw => {
            const u = raw.fields || raw;
            return {
                id: String(u.BenutzerID || u.KantorID || raw.id || u.id || ''),
                rawId: String(raw.id || u.id || ''),
                name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'Unknown',
                isOrganist: u.Organist === true || u.Organist === 1,
                isActive: isActive(u)
            };
        })
        .filter(u => u.id && u.isActive
            && (u.isOrganist || (mdId && (u.id === mdId || u.rawId === mdId))))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function mapAllMembers(rawUsers) {
    return (rawUsers || [])
        .map(raw => {
            const u = raw.fields || raw;
            const id = u.BenutzerID || u.KantorID || raw.id || u.id;
            return {
                id: String(id),
                name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'Unknown',
                email: u.Email || u.email || '',
                isSectionLeader: isSectionLeader(u),
                isActive: isActive(u)
            };
        })
        .filter(u => u.isActive);
}

// ── Tages-Marker (DayMarkers): Hints ausblenden + Info-Banner pro Tag ──
/** Zusätzliche Musiker (Hochzeit/Beerdigung) je Dienst — Admin, eigener Endpoint (api/timesheets.php). */
const EXTRA_MUSICIAN_TYPES = PRIVATE_SERVICE_TYPES;
async function loadMusicians() {
    state.musiciansBySvc = {};
    if (!state.isAdmin) return;
    try {
        const start = parishToday(-400);
        const end = parishToday(550);
        const res = await fetch(`/api/timesheets.php?action=musicians_range&start=${start}&end=${end}`, { credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (res.ok) state.musiciansBySvc = data.musicians || {};
    } catch (e) {
        logger.warn('[Services] musicians not loaded', e);
    }
}

function musiciansLineHtml(s) {
    const list = state.musiciansBySvc?.[s.id] || [];
    if (!list.length) return '';
    const txt = list.map(m => `${m.name}${m.role ? ` (${m.role})` : ''}`).join(' · ');
    return `<div class="feast-musicians" title="Additional musicians: ${escapeHtml(txt)}">+ ${escapeHtml(txt)}</div>`;
}

/** Meetings (einzeln + Serien) — einzeln gelöschte Serientermine (Skipped) fehlen. */
async function loadMeetings() {
    state.meetings = [];
    try {
        const res = await fetch('/api/db-proxy.php?table=Meetings', { credentials: 'same-origin' });
        const data = await res.json().catch(() => []);
        const rows = Array.isArray(data) ? data : (data.data || []);
        state.meetings = rows.map(m => {
            const r = m.fields || m;
            if (r.Skipped === true || r.Skipped === 1 || r.Skipped === '1') return null;
            return { id: String(m.id ?? r.id), day: String(r.Day || '').slice(0, 10), time: (r.Time || '').slice(0, 5),
                     endDay: String(r.EndDay || '').slice(0, 10), endTime: (r.EndTime || '').slice(0, 5), kind: r.Kind || '',
                     title: r.Title || '', note: r.Note || '', templateId: r.TemplateID || null,
                     owner: String(r.Owner ?? ''), sharedWith: r.SharedWith || '',
                     pending: r.Pending === true || r.Pending === 1 || r.Pending === '1' };
        }).filter(m => m && m.day);
        state.shareOpts = await loadShareOptions().catch(() => ({ people: [], groups: [] }));
    } catch (e) { logger.warn('[Services] Meetings load failed', e); }
}

/** Zeilenarten, die man über „👁 Show“ ausblenden kann (gespeichert als Pref 'services.hide'). */
const VIEW_KINDS = [
    ['meetings', 'Meetings'],
    ['events', 'Events'],
    ['payroll', 'Payroll deadlines'],
    ['auditions', 'Auditions (admins)'],
    ['concerts', 'Concerts (outside groups)'],
    ['dayinfo', 'Day infos (e.g. Office Closed)'],
    ['birthdays', 'Birthdays (choirs you lead)'],
    ['feasts', 'Feast days without a service'],
];
let _showPopDocBound = false;
const meetingKind = (m) => (m.concert ? 'concerts' : m.audition ? 'auditions' : m.deadline ? 'payroll' : m.kind === 'event' ? 'events' : 'meetings');

async function loadViewPrefs() {
    try {
        const res = await fetch('/api/user-prefs.php', { credentials: 'same-origin' });
        const data = res.ok ? await res.json() : {};
        const hide = data?.prefs?.['services.hide'];
        state.hidden = new Set(Array.isArray(hide) ? hide.filter(k => VIEW_KINDS.some(([v]) => v === k)) : []);
    } catch (e) { logger.warn('[Services] view prefs not loaded', e); }
    renderShowButton();
}

function renderShowButton() {
    const btn = document.getElementById('btnSvcShow');
    if (!btn) return;
    const n = state.hidden.size;
    btn.textContent = n ? `👁 Show · ${n} hidden ▾` : '👁 Show ▾';
    btn.classList.toggle('active', n > 0);
}

function toggleShowPopover(open) {
    const pop = document.getElementById('svcShowPop');
    const btn = document.getElementById('btnSvcShow');
    if (!pop || !btn) return;
    const willOpen = open ?? pop.hidden;
    if (willOpen) {
        pop.innerHTML = `<div class="svc-show-title">Show in the list</div>` + VIEW_KINDS.map(([k, label]) =>
            `<label><input type="checkbox" data-view-kind="${k}" ${state.hidden.has(k) ? '' : 'checked'}> ${escapeHtml(label)}</label>`).join('')
            + `<div class="svc-show-hint">Saved for you on every device.</div>`;
    }
    pop.hidden = !willOpen;
    btn.setAttribute('aria-expanded', String(willOpen));
}

async function onShowKindChange(e) {
    const k = e.target.dataset.viewKind;
    if (!k) return;
    if (e.target.checked) state.hidden.delete(k); else state.hidden.add(k);
    renderShowButton();
    render();
    try {
        const res = await fetch('/api/user-prefs.php', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: 'services.hide', value: [...state.hidden] }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) { logger.warn('[Services] view prefs not saved', err); notify.error('Could not save this setting'); }
}

/** Anfragen an Kantoren/Organisten (api/service-requests.php) — wer gefragt wurde, wer abgesagt/zugesagt hat. */
async function loadServiceRequests() {
    state.requests = new Map();
    if (!state.isAdmin) return;
    try {
        const res = await fetch('/api/service-requests.php?action=list', { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        for (const r of data.requests || []) {
            const key = `${r.DiensteID}|${r.Role}`;
            if (!state.requests.has(key)) state.requests.set(key, new Map());
            state.requests.get(key).set(String(r.BenutzerID), { status: r.Status, note: r.Note || '', respondedAt: r.RespondedAt, via: r.RespondedVia, askedAt: r.AskedAt });
        }
    } catch (e) { logger.warn('[Services] service requests not loaded', e); }
}
const requestsFor = (s, role) => state.requests.get(`${s.id}|${role}`) || new Map();
/** Hochzeiten (8) und Beerdigungen (7): Anfragen mit 📞 */
const REQUEST_TYPES = new Set(RITUALS.map(r => r.serviceType));
/** Seit 25.10.2026 auch Messen (Typ 1) — außer Sonntag 17:00 (Sunday Night Ensemble, kein Kantor) */
const SVC_MASS = 1;
const isSundayEvening = (s) => weekdayOrNone(String(s.datum).slice(0, 10)) === 0 && s.uhrzeit === '17:00';
const hasRequests = (s) => REQUEST_TYPES.has(Number(s.typCode)) || (Number(s.typCode) === SVC_MASS && !isSundayEvening(s));

/** Optionen einer Personen-Auswahl, gruppiert: zugesagt · verfügbar · angefragt · übrige · abgesagt */
function groupedPersonOptions(service, role, people, selectedId) {
    const req = requestsFor(service, role);
    const opt = (p, suffix = '') => `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>${escapeHtml(p.name + suffix)}</option>`;
    // Kantoren, die für diese Art Dienst nicht zur Verfügung stehen (Benutzer → Roles → Cantor availability):
    // eigene graue Gruppe ganz unten, weiterhin auswählbar
    const naReason = (p) => role === 'cantor' ? cantorUnavailableReason(p.availability, service) : '';
    const notAvail = people.filter(p => naReason(p));
    const naGroup = notAvail.length ? `<optgroup label="Not available for this">${notAvail.map(p => opt(p, ` — ${naReason(p)}`)).join('')}</optgroup>` : '';
    people = people.filter(p => !naReason(p));
    if (!req.size) {
        return naGroup ? `<optgroup label="Cantors">${people.map(p => opt(p)).join('')}</optgroup>${naGroup}` : people.map(p => opt(p)).join('');
    }
    const st = (p) => req.get(String(p.id))?.status;
    const yes = people.filter(p => st(p) === 'accepted');
    const asked = people.filter(p => st(p) === 'asked');
    const declined = people.filter(p => st(p) === 'declined');
    const other = people.filter(p => !st(p));
    const grp = (label, list, suffix) => list.length ? `<optgroup label="${label}">${list.map(p => opt(p, suffix ? suffix(p) : '')).join('')}</optgroup>` : '';
    return grp('✓ Said yes', yes) + grp('⏳ Asked – waiting', asked) + grp('Other', other)
        + grp('✗ Declined', declined, () => ' — declined') + naGroup;
}

/** 📞-Knopf + Kurzstand („✓1 · ⏳2 · ✗1") neben der Auswahl */
function requestControls(service, role) {
    if (!hasRequests(service)) return '';
    // Sobald jemand eingetragen ist (oder bewusst keiner), braucht es keine Anfragen mehr — der Knopf
    // bleibt im Markup (hidden), damit er nach dem Leeren der Auswahl ohne Neuaufbau wiederkommt
    const filled = role === 'cantor' ? (service.kantorId || service.noCantor) : (service.organistId || service.noOrganist);
    // Kurzstand (✓/⏳/✗) unter der Auswahl bewusst nicht angezeigt (Nutzerwunsch) — die Auswahl-Liste sortiert schon
    return { btn: `<button type="button" class="btn-req" data-action="requests" data-id="${service.id}" data-role="${role}"${filled ? ' hidden' : ''} title="Requests: who was asked, who declined — send a request email">📞</button>`, hint: '' };
}

/** Nach einer Auswahl: 📞 aus- bzw. wieder einblenden (ohne die Zeile neu zu zeichnen). */
function syncRequestButton(selectEl, filled) {
    const b = selectEl?.closest('.person-req-wrap')?.querySelector('.btn-req');
    if (b) b.hidden = !!filled;
}

/** Termine externer Konzerte (Menü Concerts, seit 09.10.2026) — für alle sichtbar: die Kirche ist dann belegt. */
async function loadConcertDates() {
    state.concertDates = [];
    try {
        const y = parishNow().year;
        const res = await fetch(`/api/concerts.php?action=calendar&from=${y - 1}-01-01&to=${y + 2}-12-31`, { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        const STATUS_NOTE = { inquiry: 'inquiry', sent: 'agreement not signed yet', signed: 'signed' };
        state.concertDates = (data.dates || []).map(d => ({
            id: `con-${d.id}`, concert: true, concertId: d.concertId, day: d.day, time: d.start, endDay: '', endTime: d.end || '', kind: 'concert',
            title: d.kind === 'performance' ? `Concert: ${d.title}` : `${d.org}: ${d.kind === 'setup' ? 'set-up' : 'rehearsal'}`,
            note: [d.kind === 'performance' ? d.org : d.title, d.facility, STATUS_NOTE[d.status] || '', d.note].filter(Boolean).join(' · '),
            owner: '', sharedWith: '', templateId: null,
        })).concat((data.todos || []).map(t => ({
            // To-dos der Konzerte (06.11.2026): am Fälligkeitstag, ohne Uhrzeit
            id: `contodo-${t.id}`, concert: true, concertId: t.concertId, day: t.day, time: '', endDay: '', endTime: '', kind: 'concert',
            title: `☑ To-do: ${t.what}`, note: [t.title, t.note].filter(Boolean).join(' · '),
            owner: '', sharedWith: '', templateId: null,
        })));
    } catch (e) { logger.warn('[Services] concert dates not loaded', e); }
}

/** Geburtstage der Mitglieder der Chöre, die man leitet — dieselbe Regel wie im Kalender-Feed (api/birthdays-lib.php). */
async function loadBirthdays() {
    state.birthdays = [];
    try {
        const y = parishNow().year;
        const res = await fetch(`/api/birthdays.php?from=${y - 1}-01-01&to=${y + 1}-12-31`, { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        state.birthdays = Array.isArray(data.birthdays) ? data.birthdays : [];
    } catch (e) { logger.warn('[Services] birthdays not loaded', e); }
}

/** Vorsinge-Termine aus Auditions (nur Admin — Bewerberdaten). */
async function loadAuditionDates() {
    state.auditionDates = [];
    if (!state.isRealAdmin) return;
    try {
        const y = parishNow().year;
        const res = await fetch(`/api/auditions.php?action=calendar&from=${y - 1}-01-01&to=${y + 2}-12-31`, { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        state.auditionDates = (data.auditions || []).map(a => {
            const choir = a.Track === 'choir';
            const name = `${a.FirstName || ''} ${a.LastName || ''}`.trim() || 'Applicant';
            return {
                id: `aud-${a.id}`, audition: true, applicantId: a.id, day: String(a.AuditionAt).slice(0, 10), time: String(a.AuditionAt).slice(11, 16),
                endDay: '', endTime: '', kind: 'audition', title: `${choir ? 'Voice check' : 'Audition'}: ${name}`,
                note: [choir ? (a.ChoirName || 'Choir') : 'Section Leader', a.VoicePart].filter(Boolean).join(' · '),
                owner: '', sharedWith: '', templateId: null,
            };
        });
    } catch (e) { logger.warn('[Services] audition dates not loaded', e); }
}

/** Payroll-Deadlines aus Timesheets (Settings → Timesheets) als Termin — nur wer Timesheets sieht, sonst 403 → leer. */
async function loadPayDeadlines() {
    state.payDeadlines = [];
    try {
        const y = parishNow().year;
        const res = await fetch(`/api/timesheets.php?action=deadlines&from=${y - 1}-01-01&to=${y + 2}-12-31`, { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        const row = (id, day, time, title, note) => ({ id, deadline: true, day, time: time || '', endDay: '', endTime: '', kind: 'deadline',
            title, note, owner: '', sharedWith: '', templateId: null });
        const wd = (iso) => `${weekdayName(iso)} ${formatDay(iso)}`;
        // Samstag: Abgabe der Mitarbeiter (mit Zeitraum + Zahltag); Montag: Abgabe an Payroll — nur Admin (Music Director)
        state.payDeadlines = (data.deadlines || []).flatMap(d => [
            row(`pay-${d.day}`, d.day, d.time, 'Timesheets due',
                `Pay period ${formatDay(d.start)} – ${formatDay(d.end)} · Payday ${wd(d.payday)}`),
            ...(state.isRealAdmin && d.payrollDay ? [row(`payroll-${d.payrollDay}`, d.payrollDay, d.payrollTime, 'Payroll deadline',
                `Send timesheets to payroll · pay period ${formatDay(d.start)} – ${formatDay(d.end)} · Payday ${wd(d.payday)}`)] : []),
        ]);
    } catch (e) { logger.warn('[Services] payroll deadlines not loaded', e); }
}

/** Chöre, die man leitet (ChoirStaff) — für „Mine". Nicht-Admins dürfen die Tabelle nicht lesen → leer. */
/** Wer Event coordination machen kann: Personen mit diesem Satz in der Employee Database (seit 04.11.2026). */
async function loadCoordinators() {
    state.coordinators = [];
    if (!state.isAdmin) return;
    try {
        const res = await fetch('/api/timesheets.php?action=coordinators', { credentials: 'same-origin' });
        if (res.ok) state.coordinators = (await res.json()).coordinators || [];
    } catch (e) { logger.warn('[Services] coordinators not loaded', e); }
}

/** Auswahl „Coordinator" an der Stelle des Kantors (Terminart mit hasCoordinator). */
function renderCoordinatorSelect(s) {
    const list = state.coordinators || [];
    const nameOf = (id) => list.find(c => c.id === id)?.name
        || [...(state.cantors || []), ...(state.organists || [])].find(c => String(c.id) === id)?.name || `#${id}`;
    if (!state.isAdmin) return s.coordinatorId ? `<span class="cantor-name">${escapeHtml(nameOf(s.coordinatorId))}</span>` : '–';
    const opts = [...list];
    if (s.coordinatorId && !opts.some(c => c.id === s.coordinatorId)) opts.push({ id: s.coordinatorId, name: nameOf(s.coordinatorId) });
    return `<select class="coord-select" data-id="${s.id}" title="Event coordination — paid at the person's Event coordination rate">
        <option value="">– Select –</option>
        ${opts.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === s.coordinatorId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
    </select>`;
}

async function handleCoordinatorChange(e) {
    const sel = e.target.closest('.coord-select');
    const service = state.services.find(x => x.id === sel.dataset.id);
    if (!service) return;
    const before = service.coordinatorId;
    const v = sel.value || '';
    service.coordinatorId = v;
    dataService.updateLocalRecord('Dienste', service.id, { CoordinatorID: v ? Number(v) : null });
    try {
        const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${service.id}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { CoordinatorID: v ? Number(v) : null } }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        notify.success(v ? `Coordinator: ${sel.selectedOptions[0]?.textContent || ''}` : 'Coordinator removed');
    } catch (err) {
        logger.error('Coordinator update failed', err);
        service.coordinatorId = before;
        sel.value = before;
        dataService.updateLocalRecord('Dienste', service.id, { CoordinatorID: before ? Number(before) : null });
        notify.error('Could not save the coordinator');
    }
}

async function loadStaffChoirs() {
    state.myStaffChoirIds = [];
    try {
        const res = await fetch('/api/db-proxy.php?table=ChoirStaff', { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json().catch(() => []);
        const rows = Array.isArray(data) ? data : (data.data || []);
        const me = String(authService.getUser()?.id ?? '');
        state.myStaffChoirIds = rows.map(r => r.fields || r).filter(r => String(r.BenutzerID) === me).map(r => String(r.ChoirID));
    } catch { /* ohne Chorleitung */ }
}

async function loadDayMarkers() {
    state.dayMarkers = {};
    try {
        const res = await fetch('/api/db-proxy.php?table=DayMarkers', { credentials: 'same-origin' });
        const data = await res.json().catch(() => []);
        const rows = Array.isArray(data) ? data : (data.data || []);
        for (const raw of rows) {
            const r = raw.fields || raw;
            const day = String(r.Day || '').slice(0, 10);
            if (!day) continue;
            state.dayMarkers[day] = {
                id: raw.id ?? r.id,
                label: r.Label || '',
                hideHint: r.HideHint === true || r.HideHint === 1,
                note: r.Note || ''
            };
        }
    } catch (e) { logger.warn('[Services] DayMarkers load failed', e); }
}

function mapServices(rawServices) {
    return (rawServices || []).map(raw => {
        const hasFields = raw.fields && typeof raw.fields === 'object';
        const r = hasFields ? raw.fields : raw;
        const id = r.DiensteID || r.DienstID || raw.id || r.id;

        const typCode = Number(r.Auswahl || r.typ_code || r.TypCode || 1);
        const datum = (r.Datum || '').slice(0, 10);

        let kId = '';
        if (r.BenutzerID) kId = String(r.BenutzerID);
        else if (r.KantorID) kId = String(r.KantorID);
        else if (r.Kantor) kId = String(r.Kantor);

        let mappedWarmUp = '';
        if (r.WarmUp) {
            // Warm-up je Chor als JSON {choirId: "HH:MM"} (mehrere Choere) → frueheste Zeit fuer die Liste
            const raw = String(r.WarmUp);
            if (raw.startsWith('{')) {
                try { mappedWarmUp = Object.values(JSON.parse(raw)).map(v => String(v).slice(0, 5)).filter(Boolean).sort()[0] || ''; } catch { mappedWarmUp = ''; }
            } else mappedWarmUp = raw.slice(0, 5);
        }

        // Junction-Table Lookup
        const choirIdsArr = state.serviceChoirMap?.[String(id)] || [];

return {
    id: String(id),
    standalone: Number(r.Standalone) === 1 || r.Standalone === true,   // nicht Teil des Wochenend-Zyklus
    datum: datum,
    uhrzeit: (r.Uhrzeit || '').slice(0, 5),
    warmUp: mappedWarmUp,
    typCode: typCode,
    feast: r.Feast || getFeastNameByType(typCode),
    rang: r.Rang || '',
    farbe: r.Farbe || r.Farbe_en || '',
    farbeHex: resolveLiturgicalColor(r.Farbe || r.Farbe_en),
    kantorId: kId,
    status: r.Status || '',
    bemerkung: r.Bemerkung || '',
    badge: r.Badge || '',
    coordinatorId: r.CoordinatorID ? String(r.CoordinatorID) : '',   // Event coordination (Dienste.CoordinatorID)                 // z. B. „Brass Ensemble" — Badge vor der Uhrzeit (Dienste.Badge)
    ort: r.Ort || configService.get('church_name', 'St. Ignatius'),
    withChoir: r.WithChoir === true,
    noRehearsal: r.NoRehearsal === true,
    dressRehearsal: r.DressRehearsal === true || r.DressRehearsal === 1,   // wichtiger Termin → farbig
    location: String(r.Location || '').trim(),   // abweichender Ort (Dienste.Location), z. B. „Church"
    autoImported: (r._meta?.createdBy ?? r.created_by ?? r.createdBy) === 'parish-cron',
    notResponsible: r.NotResponsible === true || r.NotResponsible === 1,
    calendarGone: !!r.CalendarGoneAt,   // Termin steht nicht mehr im Pfarrkalender (parish-calendar-cron)
    // Beerdigung/Hochzeit/Quinceañera/Taufe von Hand eingetragen, steht noch nicht im Pfarrkalender (15.12.2026) — der Sync verknüpft sie, sobald sie dort auftaucht
    calendarMissing: [7, 8, 15, 19].includes(Number(r.Auswahl)) && !r.CalendarUID && !r.CalendarGoneAt,
    choirIds: choirIdsArr,
    choirId: choirIdsArr[0] || null,
    choirName: choirIdsArr.map(cid => state.choirMap?.[cid]?.name).filter(Boolean).join(', ') || null,
    choirColor: choirIdsArr[0] ? (state.choirMap?.[choirIdsArr[0]]?.color || null) : null,
    // One & Done = der One & Done Choir (per Name, wie modale/ServiceMailHelper.js) — nicht jeder Chor mit
    // Dienst-Häufigkeit (die Section Leaders haben auch eine; 13.11.2026)
    oneAndDone: choirIdsArr.some(cid => /one\s*(&|and)\s*done/i.test(String(state.choirMap?.[cid]?.name || ''))),
    roomReserved: r.RoomReserved === true,
    organistId: r.OrganistID ? String(r.OrganistID) : '',
    // Stipend-Häkchen: null = Standard nach Rolle, true/false = bewusst gesetzt
    cantorStipend: stipendValue(r.CantorStipend),
    organistStipend: stipendValue(r.OrganistStipend),
    paid: r.Paid === true,
    attendanceConfirmed: !!r.AttendanceConfirmedAt,
    // „— None —" bewusst gewählt: kein Kantor/Organist nötig (sonst leer = „missing")
    noCantor: r.NoCantor === true || r.NoCantor === 1 || r.NoCantor === '1',
    noOrganist: r.NoOrganist === true || r.NoOrganist === 1 || r.NoOrganist === '1'
};
    });
}

function mapAbsences(rawAbsences) {
    return (rawAbsences || []).map(raw => {
        const r = raw.fields || raw;
        return {
            id: String(r.AbsencesID || r.id),
            userId: String(r.BenutzerID),
            serviceId: String(r.DiensteID),
            status: (r.Status || 'approved').toLowerCase(),
            reason: r.Grund || ''
        };
    });
}

// ============================================================
// INIT & LOGIC
// ============================================================

/* Link: #/Services/<YYYY-MM>?view=calendar&service=<id>. Parts the link leaves out keep the
   state of the last visit. */
function readRoute(route) {
    const ym = parseYearMonth(route?.path?.[0]);
    if (ym) { state.year = ym.year; state.month = ym.month; }
    const view = route?.params?.view;
    if (view === 'calendar' || view === 'table') state.viewMode = view;
}

function writeRoute() {
    router.setPath('Services', [ymToString(state.year, state.month)], {
        view: state.viewMode === 'calendar' ? 'calendar' : null,
    });
}

/** ?service=<id>: open that service, on its own month unless the link names one. */
async function openLinkedService(route) {
    const id = route?.params?.service;
    if (!id) return;
    const service = state.services.find(s => String(s.id) === String(id));
    if (!service || !isServiceRelevantForUser(service)) {
        notify.warning('The linked service could not be found.');
        router.setParam('service', null);
        return;
    }
    const ym = parseYearMonth(String(service.datum || '').slice(0, 7));
    if (ym && !parseYearMonth(route?.path?.[0]) && (ym.year !== state.year || ym.month !== state.month)) {
        state.year = ym.year;
        state.month = ym.month;
        setupMonthYearOptions();
        syncShowPastToSelection();
        render();
    }
    await openServiceModal(service);
}

let initRun = 0;   // only the latest init() run opens a linked service

export default async function init(route) {
    const run = ++initRun;
    logger.info('Services: Initializing...');
    modalManager.closeAll();
    readRoute(route);

    // Admin-Status ermitteln
    const permissions = authService.getPermissions();
    state.isRealAdmin = permissions.Admin === true;
    state.isSuperuser = permissions.Superuser === true;   // Menü Concerts (↗ an Konzert-Terminen)
    state.isAdmin = state.isRealAdmin;
    state.isStaff = permissions.Staff === true;   // Staff sieht alle regulären Messen (auch ohne Chor)
    // Office Admin (Benutzer.AccessRole): sieht alle Termine, aber nur zum Ansehen
    state.seesAllServices = authService.getUser()?.accessRole === 'officeadmin';
    state.simulateUserView = false;
    authService.setUserViewSimulation(false);

    // User-ID ermitteln: Wir brauchen die BenutzerID, nicht die Ninox Record-ID
    const currentUserData = authService.getUser();

    // Die ID aus authService ist die Ninox Record-ID
    // Wir müssen später die BenutzerID aus den Benutzer-Daten holen
    state.currentUserId = null; // Wird nach loadData gesetzt
    state.currentUserAuthId = currentUserData?.id ? String(currentUserData.id) : null;
    state.currentUserEmail = (currentUserData?.email || '').toLowerCase();

    logger.info(`Services: isAdmin=${state.isAdmin}, authId=${state.currentUserAuthId}, email=${state.currentUserEmail}`);

    setupMonthYearPicker();
    setupFilterButtons();
    setupToolbarButtons();
    setupViewToggle();
    setupAdminViewToggle();
    setupTableDelegation();
    setupCalendarDelegation();

    // Admin-Only Buttons verstecken
    applyAdminVisibility();

    await loadData();
    // Tab left or reloaded while the data was loading: no dialog on top of another view
    if (run === initRun && $('#kantoren-module')) await openLinkedService(route);
    logger.success('Services: Ready');

    // Wiederkehrende Meetings (Settings → Recurring Services) bis zum Horizont anlegen — still im Hintergrund
    if (state.isRealAdmin) {
        fetch('/api/db-proxy.php?table=ServiceTemplates', { credentials: 'same-origin' })
            .then(r => r.json()).then(d => Array.isArray(d) ? d : (d.data || []))
            .then(extendMeetingTemplates)
            .then(async (added) => { if (added && document.getElementById('servicesTable')) await reloadCalendarEntries(); })
            .catch(err => logger.warn('[Services] recurring meetings not extended', err));
    }
}

/**
 * Versteckt Buttons die nur für Admins sichtbar sein sollen
 * Berücksichtigt sowohl echten Admin-Status als auch simulierten User-View
 */
function applyAdminVisibility() {
    const btnExtra = $('#btnExtra');
    const btnEmailSchedule = $('#btnEmailSchedule');
    const btnGenerate = $('#btnGenerate');

    // When simulating user view or not admin, hide admin-only buttons
    const showAdminButtons = state.isAdmin;

    if (btnExtra) btnExtra.style.display = showAdminButtons ? '' : 'none';
    const btnDayInfo = $('#btnAddDayInfo');
    if (btnDayInfo) btnDayInfo.style.display = showAdminButtons ? '' : 'none';
    if (btnEmailSchedule) btnEmailSchedule.style.display = showAdminButtons ? '' : 'none';
    if (btnGenerate) btnGenerate.style.display = showAdminButtons ? '' : 'none';

    // Staff (kein Admin): Cantor-/Choir-Schedule-Export + Filterleiste ausblenden (schlanke Lese-Ansicht).
    const staffLean = state.isStaff && !state.isAdmin;
    const btnDownloadSchedule = $('#btnDownloadSchedule');
    const filterGroup = document.querySelector('.filter-bar .filter-group');
    if (btnDownloadSchedule) btnDownloadSchedule.style.display = staffLean ? 'none' : '';
    const btnOverviewPdf = $('#btnOverviewPdf');
    if (btnOverviewPdf) btnOverviewPdf.style.display = staffLean ? 'none' : '';
    if (filterGroup) filterGroup.style.display = staffLean ? 'none' : '';

    // Admin View Toggle bleibt immer sichtbar für echte Admins
    const adminViewToggle = $('#adminViewToggle');
    if (adminViewToggle) {
        adminViewToggle.style.display = state.isRealAdmin ? 'flex' : 'none';
    }
}

async function loadData() {
    showLoadingState();
    try {
        const [users, services, absences, types, choirs, serviceChoirs, choirMembers] = await Promise.all([
            dataService.load('Benutzer'),
            dataService.load('Dienste'),
            dataService.load('Absences'),
            dataService.load('ServiceTypes'),
            dataService.load('Choirs'),
            dataService.load('ServiceChoirs'),
            dataService.load('ChoirMembers')
        ]);

        // Alle Benutzer (Organisten-, Office- und Kantor-Lookups)
        state.allUsers = users || [];

        // Tages-Marker (ausgeblendete Hints + Info-Banner) — eigener Endpoint, da nicht im Preload
        await Promise.all([loadDayMarkers(), loadMusicians(), loadMeetings(), loadStaffChoirs(), loadPayDeadlines(), loadAuditionDates(), loadConcertDates(), loadBirthdays(), loadServiceRequests(), loadViewPrefs(), loadCoordinators()]);

        // Choir-Lookup für Badge, Farbe und Frequency-Check
        // Key = Ninox Record-ID (c.id), konsistent mit ServiceModal und PlanGenerator
        state.choirMap = {};
        (choirs || []).forEach(c => {
            const r = c.fields || c;
            const id = String(c.id || r.id || r.ChoirsID || r.ChoirID);
            state.choirMap[id] = {
                name: r.Name || 'Choir',
                frequency: r.ServiceFrequency || '',
                color: r.Color || '#6366f1',
                rehearsalDay: r.RehearsalDay !== null && r.RehearsalDay !== '' && r.RehearsalDay !== undefined ? parseInt(r.RehearsalDay) : null,
                rehearsalTime: (r.RehearsalTime || '').slice(0, 5)
            };
        });
        state.serviceChoirMap = buildServiceChoirMap();
        // Chöre mit bezahlten Mitgliedern (ChoirMembers.PayRole) → Anwesenheit nach der Messe abhaken
        state.paidChoirIds = new Set((choirMembers || []).map(m => m.fields || m)
            .filter(m => m.PayRole && (m.Active === true || m.Active === 1 || m.Active === '1'))
            .map(m => String(m.ChoirID)));
        state.cantors = mapCantors(users);
        state.organists = mapOrganists(users);
        state.allMembers = mapAllMembers(users);
        // Section Leaders je Chor (aktive Mitglieder, ohne bezahlte Ensembles — dort zählt die Anwesenheit).
        // Nur wo einer dieser Chöre eingetragen ist, gibt es Abwesenheiten (Church Choir, Gruppe „Section Leaders" …).
        const slIds = new Set(state.allMembers.filter(m => m.isSectionLeader).map(m => String(m.id)));
        state.slByChoir = new Map();
        (choirMembers || []).map(m => m.fields || m)
            .filter(m => (m.Active === true || m.Active === 1 || m.Active === '1') && slIds.has(String(m.BenutzerID)) && !state.paidChoirIds.has(String(m.ChoirID))
                && !NO_ATTENDANCE_CHOIR_IDS.has(String(m.ChoirID)))
            .forEach(m => {
                const cid = String(m.ChoirID);
                if (!state.slByChoir.has(cid)) state.slByChoir.set(cid, new Set());
                state.slByChoir.get(cid).add(String(m.BenutzerID));
            });
        // Staff (fest angestellt) → Stipend-Häkchen standardmäßig aus (payroll-rules.js stipendDefault)
        state.staffIds = new Set((users || []).map(raw => raw.fields || raw)
            .filter(u => u.Staff === true || u.Staff === 1 || u.Staff === '1')
            .map(u => String(u.BenutzerID || u.id || '')));
        state.services = mapServices(services);
        state.absences = mapAbsences(absences);
        // DiensteID → Set(verfügbare Kantoren) für das Admin-Dropdown (Zusage − Absage).

        // NEU: currentUserId aus Benutzer-Daten ermitteln (BenutzerID)
        if (state.currentUserEmail && users) {
            const currentUserRecord = users.find(u => {
                const fields = u.fields || u;
                const uEmail = (fields.Email || '').toLowerCase();
                return uEmail === state.currentUserEmail;
            });
            if (currentUserRecord) {
                const fields = currentUserRecord.fields || currentUserRecord;
                state.currentUserId = String(fields.BenutzerID || currentUserRecord.id);
                logger.info(`Services: Found BenutzerID=${state.currentUserId} for ${state.currentUserEmail}`);
            }
        }

        // Save choirMembers for user simulation
        state.choirMembersData = choirMembers || [];

        // User's choir memberships for non-admin filtering
        state.userChoirIds = (choirMembers || [])
            .filter(m => {
                const f = m.fields || m;
                return String(f.BenutzerID) === state.currentUserId && f.Active !== false;
            })
            .map(m => String((m.fields || m).ChoirID));

        // Backup real values for admin simulation restore
        state.realCurrentUserId = state.currentUserId;
        state.realUserChoirIds = [...state.userChoirIds];

        if (!state.isRealAdmin) {
            logger.info(`Services: userChoirIds=[${state.userChoirIds.join(',')}] for user ${state.currentUserId}`);
        }

        state.serviceTypes = (types || [])
            .map(t => t.fields || t)
            .sort((a, b) => a.ServiceTypesID - b.ServiceTypesID);

        // Feature-Map pro ServiceType aufbauen (aus JSON "Features" Feld)
        state.typeFeatureMap = {};
        state.serviceTypes.forEach(t => {
            const code = String(t.ServiceTypesID || t.id);
            let feat = {};
            if (t.Features) {
                try { feat = typeof t.Features === 'string' ? JSON.parse(t.Features) : t.Features; } catch {}
            }
            state.typeFeatureMap[code] = {
                hasCantor: feat.hasCantor === true,
                hasColor: feat.hasColor === true,
                hasMusicSent: feat.hasMusicSent === true,
                hasAbsence: feat.hasAbsence === true,
                hasCoordinator: feat.hasCoordinator === true   // Event coordination statt Kantor (Concert, seit 04.11.2026)
            };
        });

        // Office-Kontakt aus AppConfig
        const officeContactId = configService.get('contact_office');
        if (officeContactId) {
            const officeUserId = String(officeContactId);
            const allUsers = (users || []).map(u => u.fields || u);
            const officeUser = allUsers.find(u => String(u.BenutzerID) === officeUserId);
            if (officeUser) {
                state.officeContact = {
                    vorname: officeUser.Vorname || '',
                    nachname: officeUser.Nachname || '',
                    email: officeUser.Email || officeUser['E-Mail'] || ''
                };
                logger.info(`Services: Office contact = ${state.officeContact.vorname} ${state.officeContact.nachname}`);
            } else {
                state.officeContact = null;
                logger.warn('Services: Office user not found for ID', officeUserId);
            }
        } else {
            state.officeContact = null;
        }

        // Funeral-Kantor-Automation (opt-in via Settings → Automations).
        // Empfänger ist ein frei wählbarer Benutzer (funeral_cantor_notify_contact).
        state.funeralCantorNotify = { enabled: false, contact: null };
        if (configService.get('funeral_cantor_notify_enabled') === 'true') {
            state.funeralCantorNotify.enabled = true;
            const notifyId = configService.get('funeral_cantor_notify_contact');
            if (notifyId) {
                const allU = (users || []).map(u => u.fields || u);
                const nu = allU.find(u => String(u.BenutzerID) === String(notifyId));
                if (nu) {
                    state.funeralCantorNotify.contact = {
                        vorname: nu.Vorname || '',
                        nachname: nu.Nachname || '',
                        email: nu.Email || nu['E-Mail'] || ''
                    };
                }
            }
        }

        // Pre-load LiturgicalCalendar for feast-day hints
        state.liturgicalData = await PlanGenerator.loadLiturgicalData().catch(() => []);

        render();
    } catch (error) {
        logger.error('Services: Load failed', error);
        notify.error('Failed to load data');
        showErrorState('Failed to load data. Please try again.');
    }
}

// --- RENDER FUNCTIONS ---
function render() {
    writeRoute();
    const monthStr = ymToString(state.year, state.month);
    const btnGenerate = $('#btnGenerate');

    const hasSundayMasses = state.services.some(s =>
        s.datum &&
        s.datum.startsWith(monthStr) &&
        Number(s.typCode) === 3
    );

    if (btnGenerate && state.isRealAdmin) {
        if (hasSundayMasses || state.simulateUserView) {
            btnGenerate.style.display = 'none';
        } else {
            btnGenerate.style.display = '';
            btnGenerate.disabled = false;
            btnGenerate.textContent = 'Generate Plan';
        }
    }

    updateActionBar();   // blendet sich in der Kalenderansicht aus
    // Render based on view mode
    if (state.viewMode === 'calendar') {
        renderCalendar();
    } else {
        renderTable();
    }
}

/**
 * Render Table View
 */
function renderTable() {
    const tbody = $('#servicesTable tbody');
    if (!tbody) return;


    const monthStr = ymToString(state.year, state.month);
    const today = parishToday();

    let filtered = state.services.filter(s => {
        if (!s.datum) return false;
        if (!s.datum.startsWith(monthStr)) return false;
        if (state.actionFilter) return matchesActionFilter(s, today);
        if (!state.showPast && s.datum < today && !needsConfirmation(s)) return false;

        return matchesTypeFilter(s.typCode);
    });

    // Non-admin user filter: only show relevant services
    filtered = filtered.filter(isServiceRelevantForUser);
    if (state.onlyMine) filtered = filtered.filter(isMine);

    const daysInMonth = monthLength(state.year, state.month);
    const datesWithServices = new Set(filtered.map(s => s.datum));

    // Liturgical feast-day hints: admin + "all" filter only
    const hintItems = [];
    if (hasAdminView() && state.filter === 'all' && state.liturgicalData?.length) {
        for (let day = 1; day <= daysInMonth; day++) {
            const isoDate = ymdToString(state.year, state.month, day);
            if (!state.showPast && isoDate < today) continue;
            if (datesWithServices.has(isoDate)) continue;

            if (state.dayMarkers[isoDate]?.hideHint) continue;   // im Jahreskalender ausgeblendet

            const entry = PlanGenerator.findLiturgicalEntry(isoDate, state.liturgicalData);
            if (!entry || !['SOLEMNITY', 'FEAST', 'MEMORIAL', 'COMMEMORATION'].includes(entry.Rank)) continue;

            hintItems.push({
                _isHint: true,
                datum: isoDate,
                uhrzeit: '',
                feast: entry.Feast || '',
                farbe: entry.Color || '',
                farbeHex: resolveLiturgicalColor(entry.Color || '')
            });
        }
    }

    // Tag-Infos (z.B. „Office Closed") als eigene Tabellenzeile — wie ein Eintrag, mit 📌 unter
    // „Feast". uhrzeit '' → sortiert an den Tagesanfang; bei mehreren Einträgen erscheint das
    // Datum nur einmal (showDate). Gilt für ALLE Tage (mit und ohne Messe), alle Nutzer/Filter.
    const markerItems = [];
    for (let day = 1; day <= daysInMonth; day++) {
        const isoDate = ymdToString(state.year, state.month, day);
        if (!state.showPast && isoDate < today) continue;
        const mk = state.dayMarkers[isoDate];
        if (!mk || !mk.label) continue;                          // nur beschriftete Tag-Infos
        markerItems.push({ _isMarker: true, datum: isoDate, uhrzeit: '' });
    }
    // Geburtstage (I-10): eine Zeile je Person und Tag, wie eine Tag-Info, nur lesen
    const birthdayItems = state.hidden.has('birthdays') ? [] : state.birthdays
        .filter(b => b.day.startsWith(monthStr) && (state.showPast || b.day >= today))
        .map(b => ({ _isBirthday: true, datum: b.day, uhrzeit: '', birthday: b }));

    updateActionBar();
    // Meetings: bei „All" und „Meetings" (nicht in der Aufgaben-Ansicht)
    // Mehrtägige Events (EndDay) stehen an jedem ihrer Tage; Zeiten nur am ersten bzw. letzten Tag.
    // Payroll-Deadlines (Timesheets) laufen als Termin mit.
    const meetingItems = (state.actionFilter || !['all', 'meetings'].includes(state.filter)) ? [] : [...state.meetings, ...state.payDeadlines, ...state.auditionDates, ...state.concertDates]
        .flatMap(m => meetingDays(m).map((day, i, all) => ({ _isMeeting: true, datum: day, uhrzeit: i === 0 ? m.time : '',
            meeting: m, part: all.length > 1 ? { n: i + 1, of: all.length } : null })))
        .filter(it => it.datum.startsWith(monthStr) && (state.showPast || it.datum >= today))
        // „👁 Show“: ausgeblendete Arten weg — außer man hat ausdrücklich den Filter „Meetings“ gewählt
        .filter(it => state.filter === 'meetings' || !state.hidden.has(meetingKind(it.meeting)));
    // Festtags-Hinweise und Tag-Infos: nicht in der Aufgaben- und Meeting-Ansicht; bei „Mine" nur Tag-Infos
    const shownMarkers = state.hidden.has('dayinfo') ? [] : markerItems;
    const shownHints = state.hidden.has('feasts') ? [] : hintItems;
    const dayItems = (state.actionFilter || state.filter === 'meetings') ? []
        : state.onlyMine ? [...shownMarkers, ...birthdayItems] : [...shownHints, ...shownMarkers, ...birthdayItems];
    const allItems = [...(state.filter === 'meetings' ? [] : filtered), ...meetingItems, ...dayItems]
        .sort((a, b) => (a.datum + (a.uhrzeit || '')).localeCompare(b.datum + (b.uhrzeit || '')));

    if (allItems.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${SVC_COLS}" class="empty-state">No services found.</td></tr>`;
        return;
    }

    // Gruppierung (Nutzerwunsch 29.09.2026): je Woche (Mo–So) ein Trenner mit dem Sonntag (Anlass,
    // liturgische Farbe, Rang); Samstagabend- und Sonntagsmessen als einklappbarer „Weekend"-Block.
    // Das Datum steht je Tag nur einmal.
    const weeks = new Map();
    for (const it of allItems) {
        const k = weekSundayOf(it.datum);
        if (!weeks.has(k)) weeks.set(k, []);
        weeks.get(k).push(it);
    }
    const html = [];
    for (const [sun, items] of weeks) {
        const sunMass = state.services.find(x => x.datum === sun && x.typCode >= 1 && x.typCode <= 4)
            || state.services.find(x => weekSundayOf(x.datum) === sun && x.typCode >= 1 && x.typCode <= 4);
        const sundayFeast = sunMass?.feast || '';
        html.push(`<tr class="svc-week-row"><td colspan="${SVC_COLS}">
            <span class="svc-week-dot" style="background:${sunMass ? sunMass.farbeHex : '#cbd5e1'}"></span>
            <span class="svc-week-date">Week of ${escapeHtml(formatDay(sun))}</span>
            <span class="svc-week-feast">${escapeHtml(sundayFeast)}</span>
            ${sunMass?.rang && sunMass.rang !== 'SUNDAY' ? `<span class="rang-badge">${escapeHtml(sunMass.rang)}</span>` : ''}
        </td></tr>`);

        // Alle Dienste des Wochenendes (Sa ab 16 Uhr, So) stehen im Block in Uhrzeit-Reihenfolge — auch Taufe,
        // Remembrance Mass usw.; „N Masses" zählt nur die Messen.
        const weekend = items.filter(it => !it._isHint && !it._isMarker && !it._isBirthday && !it._isMeeting && isInWeekendBlock(it));
        const others = items.filter(it => !weekend.includes(it));
        let lastDateShown = null;
        const emit = (it, inWeekend) => {
            const showDate = it.datum !== lastDateShown;
            if (showDate) lastDateShown = it.datum;
            const ctx = { showDate, inWeekend, sundayFeast };
            return it._isMeeting ? renderMeetingRow(it.meeting, { ...ctx, day: it.datum, part: it.part }) : it._isMarker ? renderMarkerRow(it, ctx) : it._isBirthday ? renderBirthdayRow(it, ctx) : it._isHint ? renderHintRow(it, ctx) : renderRow(it, ctx);
        };
        const weekendHtml = () => {
            const open = !state.collapsedWeekends.has(sun);
            const todo = weekend.filter(needsConfirmation).length;
            const gaps = weekend.filter(x => personMissing(x, 'cantor') || personMissing(x, 'organist')).length;
            const masses = weekend.filter(isWeekendMass).length;
            const sum = [`${masses} Mass${masses === 1 ? '' : 'es'}`,
                todo ? `<span class="svc-sum-warn">${todo} to confirm</span>` : '',
                gaps ? `<span class="svc-sum-alert">${gaps} with gaps</span>` : ''].filter(Boolean).join(' · ');
            lastDateShown = null;
            return `<tr class="svc-weekend-row${open ? '' : ' is-collapsed'}" data-weekend="${sun}"><td colspan="${SVC_COLS}">
                    <span class="svc-caret">${open ? '▾' : '▸'}</span> Weekend <span class="svc-weekend-sum">${sum}</span>
                </td></tr>` + (open ? weekend.map(x => emit(x, true)).join('') : '');
        };
        // chronologisch; der Wochenend-Block steht an der Stelle seiner ersten Messe
        let placed = false;
        const first = weekend[0];
        for (const it of others) {
            if (!placed && first && (it.datum + (it.uhrzeit || '')) > (first.datum + first.uhrzeit)) {
                html.push(weekendHtml()); placed = true; lastDateShown = null;
            }
            html.push(emit(it, false));
        }
        if (!placed && weekend.length) html.push(weekendHtml());
    }
    tbody.innerHTML = html.join('');

    // Non-admin: rows are clickable
    if (!state.isAdmin) {
        tbody.style.cursor = 'pointer';
    } else {
        tbody.style.cursor = '';
    }

    checkOverflow();

}

/**
 * Render Calendar View
 */
function renderCalendar() {
    const container = $('#servicesCalendar');
    if (!container) return;

    const year = state.year;
    const month = state.month;
    const today = parishToday();

    // Days of the month
    const daysInMonth = monthLength(year, month);

    // Day of week for first day (0 = Sunday)
    const startDayOfWeek = weekdayOf(dayOf(year, month, 1));

    // Get services for this month
    const monthStr = ymToString(year, month);
    const monthServices = state.services
        .filter(s => s.datum && s.datum.startsWith(monthStr))
        .filter(isServiceRelevantForUser);

    // Group services by date
    const servicesByDate = {};
    monthServices.forEach(s => {
        if (!servicesByDate[s.datum]) servicesByDate[s.datum] = [];
        servicesByDate[s.datum].push(s);
    });

    // Sort services by time within each day
    Object.keys(servicesByDate).forEach(date => {
        servicesByDate[date].sort((a, b) => (a.uhrzeit || '').localeCompare(b.uhrzeit || ''));
    });

    // Month name
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                        'July', 'August', 'September', 'October', 'November', 'December'];

    // Build calendar HTML
    let html = `
        <div class="calendar-header">
            <button class="calendar-nav" data-action="prev-month">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M15 18l-6-6 6-6"/>
                </svg>
            </button>
            <span class="calendar-title">${monthNames[month - 1]} ${year}</span>
            <button class="calendar-nav" data-action="next-month">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M9 18l6-6-6-6"/>
                </svg>
            </button>
        </div>
        <div class="calendar-grid">
    `;

    // Weekday headers
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    weekdays.forEach(day => {
        html += `<div class="calendar-weekday">${day}</div>`;
    });

    // Days from previous month
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    const daysInPrevMonth = monthLength(prevYear, prevMonth);

    for (let i = startDayOfWeek - 1; i >= 0; i--) {
        const day = daysInPrevMonth - i;
        const dateStr = ymdToString(prevYear, prevMonth, day);
        html += renderCalendarDay(day, dateStr, true, today, servicesByDate[dateStr] || []);
    }

    // Current month days
    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = ymdToString(year, month, day);
        const isToday = dateStr === today;
        html += renderCalendarDay(day, dateStr, false, today, servicesByDate[dateStr] || [], isToday);
    }

    // Days from next month (fill to complete 6 rows = 42 cells)
    const totalCells = startDayOfWeek + daysInMonth;
    const remainingCells = (7 - (totalCells % 7)) % 7;

    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;

    for (let day = 1; day <= remainingCells; day++) {
        const dateStr = ymdToString(nextYear, nextMonth, day);
        html += renderCalendarDay(day, dateStr, true, today, servicesByDate[dateStr] || []);
    }

    html += '</div>';
    container.innerHTML = html;
}

/**
 * Render a single calendar day
 */
function renderCalendarDay(day, dateStr, isOtherMonth, today, services, isToday = false) {
    const isPast = dateStr < today;
    let classes = 'calendar-day';
    if (isOtherMonth) classes += ' other-month';
    if (isToday) classes += ' today';
    if (isPast && !state.showPast) classes += ' past-day';

    // Filter services by current filter
    let filteredServices = services.filter(s => {
        return matchesTypeFilter(s.typCode);
    });

    // If showPast is false, still show all for today and future
    if (!state.showPast && isPast) {
        filteredServices = [];
    }

    // Limit displayed events
    const maxVisible = 3;
    const visibleServices = filteredServices.slice(0, maxVisible);
    const moreCount = filteredServices.length - maxVisible;

    let eventsHtml = '<div class="calendar-events">';
    visibleServices.forEach(s => {
        eventsHtml += renderCalendarEvent(s);
    });
    if (moreCount > 0) {
        eventsHtml += `<div class="calendar-more" data-date="${dateStr}">+${moreCount} more</div>`;
    }
    eventsHtml += '</div>';

    // Tag-Info (Verwaltung im Jahreskalender) als kleines Label oben im Tag anzeigen
    const marker = state.dayMarkers[dateStr];
    const markerHtml = marker?.label
        ? `<div class="calendar-daymarker" title="${escapeHtml(marker.note || marker.label)}">📌 ${escapeHtml(marker.label)}</div>`
        : '';

    return `
        <div class="${classes}" data-date="${dateStr}">
            <span class="calendar-date">${day}</span>
            ${markerHtml}
            ${eventsHtml}
        </div>
    `;
}

/**
 * Render a calendar event pill
 */
function renderCalendarEvent(service) {
    let eventClass = 'calendar-event';
    let label = formatClock(service.uhrzeit);
    if (service.badge) label = `${badgeLabel(service.badge)} · ${label}`;

    const tc = service.typCode;

    // Determine event type class
    if (service.noRehearsal) {
        eventClass += ' event-no-rehearsal';
        label = 'No Rehearsal';
    } else if (service.dressRehearsal && (tc === 5 || tc === 6)) {
        eventClass += ' event-dress-rehearsal';
        label += ' Dress Rehearsal';
    } else if (tc === 5) {
        eventClass += ' event-rehearsal';
        label += ' Rehearsal';
    } else if (tc === 6) {
        eventClass += ' event-section-rehearsal';
        label += ' SL Rehearsal';
    } else if (tc === SVC_FUNERAL) {
        eventClass += ' event-funeral';
        label += ' Funeral';
    } else if (tc === SVC_WEDDING) {
        eventClass += ' event-wedding';
        label += ' Wedding';
    } else if (tc === SVC_QUINCEANERA) {
        eventClass += ' event-wedding';
        label += ' Quinceañera';
    } else if (tc === 9) {
        eventClass += ' event-concert';
        label += ' Concert';
    } else if (tc === 10) {
        eventClass += ' event-school';
        label += ' School';
    } else if (service.withChoir || service.oneAndDone) {
        eventClass += ' event-with-choir';
        label += ' Mass';
    } else {
        eventClass += ' event-mass';
        label += ' Mass';
    }

    return `<div class="${eventClass}" data-id="${service.id}" title="${escapeHtml(service.feast)}">${label}</div>`;
}

/**
 * Setup delegated event listener on #servicesCalendar (called once in init)
 */
function setupCalendarDelegation() {
    const cal = $('#servicesCalendar');
    if (!cal) return;

    cal.addEventListener('click', async (e) => {
        // Month navigation
        const prevBtn = e.target.closest('[data-action="prev-month"]');
        if (prevBtn) {
            if (state.month === 1) { state.month = 12; state.year--; }
            else { state.month--; }
            syncSelectorsToState();
            syncShowPastToSelection();
            render();
            return;
        }
        const nextBtn = e.target.closest('[data-action="next-month"]');
        if (nextBtn) {
            if (state.month === 12) { state.month = 1; state.year++; }
            else { state.month++; }
            syncSelectorsToState();
            syncShowPastToSelection();
            render();
            return;
        }

        // Click on event
        const eventEl = e.target.closest('.calendar-event[data-id]');
        if (eventEl) {
            e.stopPropagation();
            const service = state.services.find(s => s.id === eventEl.dataset.id);
            if (service) await openServiceModal(service);
            return;
        }

        // Click on "more" link
        if (e.target.closest('.calendar-more')) {
            e.stopPropagation();
            state.viewMode = 'table';
            $$('.view-btn').forEach(b => b.classList.remove('active'));
            $('[data-view="table"]')?.classList.add('active');
            updateViewVisibility();
            render();
            return;
        }
    });
}

/**
 * Sync month/year selectors to state
 */
function syncSelectorsToState() {
    const monthSelect = $('#monthSelect');
    const yearSelect = $('#yearSelect');
    if (monthSelect) monthSelect.value = String(state.month);
    if (yearSelect) yearSelect.value = String(state.year);
    const label = $('#btnMonthLabel');
    if (label) label.textContent = `${MONTH_NAMES[state.month - 1]} ${state.year}`;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Zu einem Monat springen (Pfeile, Monatsauswahl, Sprung aus der Aufgaben-Leiste). */
function goToMonth(year, month) {
    state.year = year;
    state.month = month;
    syncSelectorsToState();
    syncShowPastToSelection();
    render();
}

/** Monatsauswahl: ein Jahr mit seinen 12 Monaten, Jahr per ‹ › wechseln. */
let _pickerYear = null;
function renderMonthPicker() {
    const box = $('#monthPicker');
    if (!box) return;
    const now = parishNow();
    const y = _pickerYear ?? state.year;
    const counts = new Map();   // Monat → Anzahl Termine im angezeigten Jahr
    for (const s of state.services) {
        if (!s.datum || Number(s.datum.slice(0, 4)) !== y) continue;
        const m = Number(s.datum.slice(5, 7));
        counts.set(m, (counts.get(m) || 0) + 1);
    }
    box.innerHTML = `
        <div class="mp-head">
            <button type="button" class="mp-nav" data-year-step="-1" title="Previous year">‹</button>
            <span class="mp-year-label">${y}</span>
            <button type="button" class="mp-nav" data-year-step="1" title="Next year">›</button>
        </div>
        <div class="mp-months">${MONTH_NAMES.map((name, i) => {
            const m = i + 1, n = counts.get(m) || 0;
            const cls = ['mp-month', n ? 'has-services' : '',
                y === state.year && m === state.month ? 'is-current' : '',
                y === now.year && m === now.month ? 'is-today' : ''].filter(Boolean).join(' ');
            return `<button type="button" class="${cls}" data-ym="${y}-${m}" title="${n ? `${n} services` : 'No services'}">${name.slice(0, 3)}</button>`;
        }).join('')}</div>`;
}

function toggleMonthPicker(open) {
    const box = $('#monthPicker');
    if (!box) return;
    const show = open ?? box.hidden;
    if (show) { _pickerYear = state.year; renderMonthPicker(); }
    box.hidden = !show;
    $('#btnMonthLabel')?.setAttribute('aria-expanded', String(show));
}
let _monthPickerDocBound = false;

/**
 * Open the appropriate modal for a service
 * Now uses dynamic modal loading based on ServiceTypes.Modal field
 */
async function openServiceModal(service, { keepScroll = false } = {}) {
    if (!keepScroll) state._preModalScrollY = window.scrollY;
    state._openServiceId = service.id;
    const viewOnly = !state.isAdmin;
    const opts = {};
    if (state.simulateUserView) opts.isAdmin = false;
    await showDynamicModal(service, viewOnly, opts);
}

// ============================================================
// PFEILTASTEN-NAVIGATION: bei geöffnetem Service-Modal mit ↑/↓ zum
// vorherigen/nächsten Gottesdienst „sliden". Chronologisch über alle
// Monate hinweg, gefiltert wie die Tabelle (Kategorie + User-Relevanz).
// ============================================================

// Alle real öffnenbaren Services in Anzeige-Reihenfolge (über Monatsgrenzen hinweg).
function getNavigableServices() {
    return state.services
        .filter(s => {
            if (!s.datum) return false;
            return matchesTypeFilter(s.typCode);
        })
        .filter(isServiceRelevantForUser)
        // Sa 17:00 + So 07:30 sind an die 9:30-Hauptmesse gekoppelt → nicht als eigene
        // Slide-Stationen führen (sonst öffnet ↑/↓ nur wieder dasselbe 9:30-Modal).
        .filter(s => !findLinkedMainMass(s))
        .sort((a, b) => (a.datum + (a.uhrzeit || '')).localeCompare(b.datum + (b.uhrzeit || '')));
}

// dir: +1 = nächster, -1 = vorheriger Gottesdienst.
function navigateService(dir) {
    const list = getNavigableServices();
    const idx = list.findIndex(s => String(s.id) === String(state._openServiceId));
    if (idx < 0) return;
    const next = list[idx + dir];
    if (!next) return;   // am Anfang/Ende der Liste

    // Tabelle dem Zielmonat folgen lassen, damit Schließen den richtigen Monat zeigt.
    const [y, m] = next.datum.split('-').map(Number);
    if (y !== state.year || m !== state.month) {
        state.year = y;
        state.month = m;
        syncSelectorsToState();
        syncShowPastToSelection();
        render();
    }
    openServiceModal(next, { keepScroll: true });
}

// Einmalig (Modul-Scope): ↑/↓ navigiert nur bei offenem Service-Modal und nur,
// wenn kein Eingabefeld fokussiert ist (dort behalten die Pfeile ihre Funktion).
document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const dlg = document.getElementById('dynamicLayoutDialog');
    if (!dlg || !dlg.classList.contains('modal-active')) return;
    const t = e.target;
    if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
    e.preventDefault();
    navigateService(e.key === 'ArrowDown' ? 1 : -1);
});




function renderRow(s, ctx = {}) {
    // Prüfen ob Room-Warnung nötig ist - jetzt mit typCode Parameter
    const isRehearsalType = s.typCode === 5 || s.typCode === 6;
    const isSpecialRehearsalRow = isRehearsalType && !isRegularRehearsal(s.datum, s.uhrzeit, s.typCode, s.choirIds || []);
    const isConcert = s.typCode === 9;
    const needsRoomWarning = (isSpecialRehearsalRow || isConcert) && !s.roomReserved && !s.noRehearsal
        && !(isRehearsalType && hasEarlierRehearsalSameDay(s));   // Raum schon durch die fruehere Probe offen

    // Wedding/Quinceañera unpaid warning (höchste Priorität) — Quinces (15) wie Weddings (8)
    const isWeddingUnpaid = (s.typCode === SVC_WEDDING || s.typCode === SVC_QUINCEANERA) && !s.paid;

    // Row-Class bestimmen
    let rowClass = '';
    let rowStyle = '';
    if ((s.status || '').toLowerCase() === 'ghost') {
        rowClass = 'ghost-row';
    } else if (isWeddingUnpaid) {
        rowClass = 'wedding-unpaid-row';
    } else if (s.noRehearsal) rowClass = 'no-rehearsal-row';
    else if (s.dressRehearsal && isRehearsalType) rowClass = 'dress-rehearsal-row';
    else if (needsRoomWarning) rowClass = 'needs-room-row';
    // Sonst neutrale Zeilen — der Chor steht als Badge am Anlass (Chor-Tönung entfällt, 29.09.2026)

    let feastHtml = '';
    let badgeHtml = '';
    if (s.noRehearsal && (s.typCode === 5 || s.typCode === 6)) {
        feastHtml = '<strong class="no-rehearsal-text">NO REHEARSAL</strong>';
    } else {
        // Im Wochenend-Block steht der Sonntag im Trenner — hier nur Abweichungen (z. B. „French Mass")
        const sameAsSunday = ctx.inWeekend && s.feast === ctx.sundayFeast;
        // Außerhalb des Wochenendes: liturgische Farbe + Rang direkt am Anlass (eigene Spalten entfallen)
        const litMark = !ctx.inWeekend && s.typCode >= 1 && s.typCode <= 4 && s.farbe
            ? `<span class="color-dot" style="background:${s.farbeHex}" title="${escapeHtml(s.farbe)}"></span> ` : '';
        const rankMark = !ctx.inWeekend && s.rang && s.rang !== 'SUNDAY' ? ` <span class="rang-badge">${escapeHtml(s.rang)}</span>` : '';
        feastHtml = `${s.notResponsible ? '<span class="not-resp-badge" title="Not responsible — shown for reference only">🔒</span> ' : ''}${litMark}<span class="feast-text${sameAsSunday ? ' feast-same' : ''}"${state.isAdmin ? ' title="Double-click to edit"' : ''}>${escapeHtml(s.feast)}</span>${rankMark}${s.location ? ` <span class="svc-location" title="Location">📍 ${escapeHtml(s.location)}</span>` : ''}`;
        
        // Choir-Name Badges: Je ein Badge pro zugewiesenem Choir
        if (s.choirIds?.length > 0) {
            for (const cid of s.choirIds) {
                const choir = state.choirMap?.[cid];
                if (choir) {
                    const color = choir.color || '#6366f1';
                    badgeHtml += `<span class="choir-label" style="background:${color}22; color:${color}">${escapeHtml(choir.name)}</span>`;
                }
            }
        }
        // OLQA: kein eigenes Chorstueck-Feld — das Chorstueck ist das Chorwerk im Offertory (keine ⚠-Warnung)
        
				// Room Reserved Warnung für Konzerte und spezielle Proben
				if (needsRoomWarning) {
				    badgeHtml += `<span class="room-warning clickable" data-action="room-request" data-id="${s.id}" title="Click to request room reservation">🚪</span>`;
				}
    }
    
    // Feature-Flags aus ServiceTypes (konfigurierbar in Settings)
    const features = state.typeFeatureMap?.[String(s.typCode)] || {};

    // Chorproben (typ 5/6) haben keinen Rang/Farbe/Kantor/Status → leere Zellen statt „–".
    const emptyCell = isRehearsalType ? '' : '–';

    
// KANTOR: Admin sieht Select, Non-Admin nur den Namen + Find Substitute Button
// KANTOR: Admin sieht Select, Non-Admin nur den Namen + Find Substitute Button
let kantorHtml = emptyCell;
if (s.notResponsible) {
    // Nicht zuständig → keine Cantorwahl nötig
    kantorHtml = '<span class="no-music-tag">No Music provided</span>';
} else if (Number(s.typCode) === 10) {
    // School Service: singen die Schüler, kein Kantor
    kantorHtml = '<span class="school-cantor">School</span>';
} else if (features.hasCoordinator && (s.coordinatorId || /^Rental:/.test(s.bemerkung || ''))) {
    // Konzerte u. a.: statt Kantor die Event-Koordination (bezahlt mit der Rate „Event coordination").
    // Nur bei Vermietungen (Notiz „Rental: …" aus api/concerts.php) oder wenn schon jemand eingetragen ist —
    // eigene Konzerte (Prelude-Konzert, Recitals) brauchen keine Auswahl (Nutzer 13.11.2026).
    kantorHtml = renderCoordinatorSelect(s);
} else if (features.hasCantor) {
    if (state.isAdmin) {
        kantorHtml = renderCantorSelect(s);
    } else {
        const cantor = state.cantors.find(c => c.id === s.kantorId);
        if (cantor) {
            // Prüfen ob aktueller User der zugewiesene Kantor ist UND selbst Kantor ist
            const currentUserCantor = state.cantors.find(c => c.id === state.currentUserId);
            const isOwnService = state.currentUserId === s.kantorId;
            const isUserCantor = currentUserCantor?.isCantor === true;
            
            const substituteBtn = (isOwnService && isUserCantor)
                ? `<button class="btn-substitute" data-action="substitute" data-id="${s.id}" title="Find Substitute">🔄</button>` 
                : '';
            // NEU: Wrapper div mit flex
            kantorHtml = `<div class="cantor-with-btn"><span class="cantor-name">${escapeHtml(cantor.name)}</span>${substituteBtn}</div>`;
        } else {
            kantorHtml = '–';
        }
    }
}

    // ORGANIST: alle Gottesdienste außer Proben und Konzerten (NO_ORGANIST_TYPE_CODES).
    // Admin wählt aus, alle anderen sehen nur den Namen. Abgesagte Probe (NoRehearsal): keine Auswahl (21.10.2026).
    let organistHtml = '';
    if (!NO_ORGANIST_TYPE_CODES.has(Number(s.typCode)) && !s.notResponsible && !(isRehearsalType && s.noRehearsal)) {
        if (state.isAdmin) {
            organistHtml = renderOrganistSelect(s);
        } else {
            const org = state.organists.find(o => o.id === s.organistId);
            organistHtml = org ? `<span class="cantor-name">${escapeHtml(org.name)}</span>` : emptyCell;
        }
    }

    // STATUS: Klickbar machen wenn "Music Sent" / "Noten verschickt"
    const statusLower = (s.status || '').toLowerCase();
    const isSent = statusLower.includes('sent') || statusLower.includes('verschickt');
    const isGhost = statusLower === 'ghost';
    const statusDisplay = isSent ? 'Music Sent' : isGhost ? 'Tentative' : s.status;

    let statusHtml = emptyCell;
    if (s.status) {
        if (state.isAdmin && isSent) {
            // Admin: Klick auf "Music Sent" setzt den Status wieder zurück (Toggle)
            statusHtml = `<span class="status-badge status-sent clickable-status" data-action="unset-status" data-id="${s.id}" title="Click to reset Music sent">${escapeHtml(statusDisplay)}</span>`;
        } else {
            statusHtml = `<span class="status-badge ${isSent ? 'status-sent' : ''} ${isGhost ? 'status-ghost' : ''} clickable-status" data-action="status" data-id="${s.id}">${escapeHtml(statusDisplay)}</span>`;
        }
    } else if (state.isAdmin && features.hasMusicSent) {
        statusHtml = `<span class="status-empty clickable-status" data-action="set-status" data-id="${s.id}" title="Click to set Music sent">–</span>`;
    }

    const absenceHtml = buildAbsenceCellHtml(s);

    // Gekoppelte Neben-Messen (OLQA: Sa-Vigil + uebrige Sonntagsmessen → So 10:15; Ash Wednesday → 07:30)
    const isLinkedService = isLinkedSecondaryMass(s, state.services) && !!findLinkedMainMass(s);

    // Verlinkte Dienste erben den Plan der Hauptmesse → sie zeigen DEREN Status („Music Sent" hinter
    // jeder Messe der Gruppe, Nutzer 07.12.2026). Nur Anzeige: gesetzt und zurueckgenommen wird am Master.
    if (isLinkedService) {
        const mainStatus = String(findLinkedMainMass(s)?.status || '');
        const mainSent = /sent|verschickt/i.test(mainStatus);
        statusHtml = mainSent
            ? '<span class="status-badge status-sent" title="Music sent (set at the first Mass of the group)">Music Sent</span>'
            : '';
    }

    // ACTIONS: Edit & Delete nur für Admins. Wochenende (OLQA): Icon an der nächsten noch nicht
    // vorbeigegangenen Messe (Sa 17:00 → So 07:00 → …); es öffnet immer den Master.
    const weekendAnchor = isWeekendEditAnchor(s, state.services);
    const showActions = weekendAnchor === null ? !isLinkedService : weekendAnchor;
    let actionsHtml = '';
    if (state.isAdmin && showActions) {
        // 🤖 = automatisch aus dem Pfarrkalender importiert; steht RECHTS neben dem Mülleimer.
        const autoIcon = s.autoImported
            ? `<span class="auto-import-icon" title="Automatically imported from the parish calendar" style="margin-left:6px;cursor:help">🤖</span>`
            : '';
        actionsHtml = `
            <button class="btn-icon" data-action="edit" data-id="${s.id}" title="Edit">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            ${authService.canDeleteServices() ? `<button class="btn-icon delete-btn" data-action="delete" data-id="${s.id}" title="Delete" style="margin-left: 2px;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="3 6 5 6 21 6"></polyline>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                </svg>
            </button>` : ''}
            ${autoIcon}
        `;
    }

    // Datum nur in der ersten Zeile des Tages (showDate). Wochen-Schiene links (wk-alt = jede
    // zweite Kalenderwoche), damit aufeinanderfolgende Wochenenden unterscheidbar sind.
    // Kein 📌-Button mehr pro Zeile — Tag-Infos werden im Jahreskalender gepflegt.
    const dayCls = ctx.weekParity ? 'wk-alt' : '';
    // Liturgische Saison-Schiene NUR bei Messen, nicht bei Chorproben (typ 5/6). Die CSS-Regeln
    // (per data-liturgical-season) setzen die Saison-Farbe als border-left an DERSELBEN Stelle
    // wie die Wochen-Schiene → konsistente Optik, kein versetzter inset-Schatten.
    const litSeason = isRehearsalType ? '' : liturgicalSeason(s.datum);
    return `
        <tr class="${rowClass} ${dayCls} ${ctx.inWeekend ? 'weekend-mass' : ''} ${needsConfirmation(s) ? 'needs-confirm' : ''} ${s.datum < parishToday() ? 'is-past' : ''} ${isLinkedService ? 'linked-service-row' : ''} ${s.notResponsible ? 'not-responsible' : ''} ${s.calendarGone ? 'calendar-gone' : ''}" ${rowStyle ? `style="${rowStyle}"` : ''} data-id="${s.id}" data-day="${s.datum}" data-liturgical-season="${litSeason}">
            <td class="date-cell ${ctx.showDate ? 'day-col' : ''}">${ctx.showDate ? `${weekdayName(s.datum)} ${formatDay(s.datum)}` : ''}${renderTimeBadge(s)}</td>
            <td class="time-cell">${formatClock(s.uhrzeit)}</td>
            <td class="feast-cell"><div><div class="feast-content">${feastHtml}${s.calendarGone ? '<span class="cal-gone-note" title="This entry came from the parish calendar and is no longer there. Delete it if it was canceled.">⚠ No longer in the parish calendar</span>' : ''}${s.calendarMissing && s.datum >= parishToday() ? '<span class="cal-missing-note" title="Entered by hand — not in the parish calendar yet. As soon as it appears there (same day), the daily sync links it; a different time is taken from the calendar and reported.">📅 Not in the parish calendar yet</span>' : ''}${musiciansLineHtml(s)}</div>${badgeHtml ? `<div class="feast-badges">${badgeHtml}</div>` : ''}</div></td>
            <td class="kantor-cell">${kantorHtml}</td>
            <td class="organist-cell">${organistHtml}</td>
            <td>${statusHtml}</td>
            <td class="absence-cell">${absenceHtml}</td>
            <td class="actions-cell">${actionsHtml}</td>
        </tr>
    `;
}

// Tag-Info als eigene Tabellenzeile (wie ein Eintrag): Datum-Spalte (1×/Tag via showDate),
// unter „Feast" die 📌 mit Label + Notiz. Verwaltung im Jahreskalender, hier nur Anzeige.
function renderMarkerRow(s, ctx = {}) {
    const m = state.dayMarkers[s.datum] || {};
    const noteHtml = m.note ? `<span class="day-banner-note">${escapeHtml(m.note)}</span>` : '';
    const edit = state.isAdmin ? `<button class="btn-icon" data-action="edit-daymarker" data-day="${s.datum}" title="Edit day info">✎</button>` : '';
    return `
        <tr class="day-marker-row" data-day="${s.datum}">
            <td class="${ctx.showDate ? 'day-col' : ''}">${ctx.showDate ? `${weekdayName(s.datum)} ${formatDay(s.datum)}` : ''}</td>
            <td colspan="${SVC_COLS - 2}" class="day-marker-cell"><span class="day-banner-icon">📌</span><span class="day-banner-text">${escapeHtml(m.label || '')}</span>${noteHtml}</td>
            <td class="actions-cell">${edit}</td>
        </tr>`;
}

// Geburtstag (I-10) als Tageszeile wie eine Tag-Info: 🎂 Name, dahinter der Chor. Nur Anzeige, kein ✎.
function renderBirthdayRow(s, ctx = {}) {
    const b = s.birthday || {};
    const choirs = b.choirs ? `<span class="day-banner-note">${escapeHtml(b.choirs)}</span>` : '';
    return `
        <tr class="day-marker-row birthday-row" data-day="${s.datum}">
            <td class="${ctx.showDate ? 'day-col' : ''}">${ctx.showDate ? `${weekdayName(s.datum)} ${formatDay(s.datum)}` : ''}</td>
            <td colspan="${SVC_COLS - 2}" class="day-marker-cell"><span class="day-banner-icon">🎂</span><span class="day-banner-text">Birthday: ${escapeHtml(b.name || '')}</span>${choirs}</td>
            <td class="actions-cell"></td>
        </tr>`;
}

/** Tage eines Termins: eintägig = [Day], Event mit EndDay = Day … EndDay (höchstens 60 Tage). */
function meetingDays(m) {
    if (!m.endDay || m.endDay <= m.day) return [m.day];
    const out = [];
    if (!parseDay(m.day)) return [m.day];
    for (let i = 0, iso = m.day; i < 60 && iso <= m.endDay; i++, iso = addDays(iso, 1)) out.push(iso);
    return out;
}

/** Meeting / Event / Payroll-Deadline als eigene Zeile: Titel, Notiz, mit wem geteilt. */
function renderMeetingRow(m, ctx = {}) {
    const day = ctx.day || m.day;
    const part = ctx.part;
    const me = String(authService.getUser()?.id ?? '');
    const who = m.deadline ? '' : describeShare(m.sharedWith, state.shareOpts, { ownerId: m.owner, meId: me });
    const owner = m.owner && m.owner !== me ? state.shareOpts.people.find(p => p.id === m.owner)?.name : '';
    // Zeit: „9:30 – 11:30 AM"; mehrtägig: Beginn am ersten, Ende am letzten Tag
    const first = !part || part.n === 1;
    const last = !part || part.n === part.of;
    const time = first && m.time ? formatClock(m.time) + (m.endTime && last ? ` – ${formatClock(m.endTime)}` : '')
        : last && m.endTime ? `until ${formatClock(m.endTime)}` : '';
    const span = part ? `Day ${part.n} of ${part.of} (${formatDay(m.day)} – ${formatDay(m.endDay)})` : '';
    const meta = [span, m.note, owner ? `from ${owner}` : '', who ? `${m.kind === 'event' ? '🧳' : '👥'} ${who}` : ''].filter(Boolean).join(' · ');
    const edit = m.concert ? (state.isSuperuser ? `<button class="btn-icon" data-action="open-concert" data-concert="${m.concertId}" title="Open in Concerts">↗</button>` : '')
        : m.audition ? `<button class="btn-icon" data-action="open-audition" data-applicant="${m.applicantId}" title="Open in Auditions">↗</button>`
        : !m.deadline && canEditMeeting(m) ? `<button class="btn-icon" data-action="edit-meeting" data-meeting="${m.id}" title="Edit ${m.kind === 'event' ? 'event' : 'meeting'}">✎</button>` : '';
    const icon = m.concert ? '🎼' : m.audition ? '🎤' : m.deadline ? '💰' : m.kind === 'event' ? '📍' : m.templateId ? '🔁' : '🗓';
    const tip = m.deadline ? ' title="From Timesheets — pay periods and deadline are set in Settings → Timesheets"'
        : m.templateId ? ' title="Recurring meeting — change the series in Settings → Recurring Services"' : '';
    return `
        <tr class="meeting-row${m.concert ? ' is-concert' : ''}${m.audition ? ' is-audition' : ''}${m.kind === 'event' ? ' is-event' : ''}${m.deadline ? ' is-deadline' : ''}${m.pending ? ' is-pending' : ''}${day < parishToday() ? ' is-past' : ''}" data-day="${day}">
            <td class="date-cell ${ctx.showDate ? 'day-col' : ''}">${ctx.showDate ? `${weekdayName(day)} ${formatDay(day)}` : ''}</td>
            <td class="time-cell">${escapeHtml(time)}</td>
            <td colspan="${SVC_COLS - 3}" class="meeting-cell"${tip}>
                <span class="meeting-icon">${icon}</span> <span class="meeting-title">${escapeHtml(m.title)}</span>${m.pending ? ' <span class="meeting-pending" title="Not confirmed yet">Pending</span>' : ''}
                ${meta ? `<span class="meeting-meta">${escapeHtml(meta)}</span>` : ''}
            </td>
            <td class="actions-cell">${edit}</td>
        </tr>`;
}

function renderHintRow(hint, ctx = {}) {
    const colorDot = `<span class="color-dot" style="background:${hint.farbeHex}" title="${escapeHtml(hint.farbe)}"></span>`;
    // Tag-Infos / Festtag-Ausblenden werden im Jahreskalender gepflegt — hier keine Inline-Aktionen.
    return `
        <tr class="liturgical-hint-row" data-date="${hint.datum}" data-day="${hint.datum}" title="No service scheduled – ${escapeHtml(hint.feast)}">
            <td class="hint-date">${ctx.showDate ? `${weekdayName(hint.datum)} ${formatDay(hint.datum)}` : ''}</td>
            <td>–</td>
            <td class="feast-cell hint-feast">${colorDot} <span class="hint-label">📅</span> <span class="feast-text">${escapeHtml(hint.feast)}</span></td>
            <td colspan="4" class="hint-note">no service scheduled</td>
            <td class="actions-cell hint-actions"></td>
        </tr>`;
}

// Organist-Spalte: ALLE Gottesdienste haben einen Organisten — Messe, Funeral, Wedding,
// Schoolservice, Stations of the Cross, Quinceañera, Vesper, Tenebrae, Lauds — und die Proben
// (5 Chor, 6 Section Leader), damit ein begleitender Organist sein Proben-Honorar bekommt.
// Ausnahme (Zelle bleibt leer): Konzert (9).
// Neue Gottesdienst-Typen bekommen die Spalte damit automatisch.
const NO_ORGANIST_TYPE_CODES = new Set([9]);

// ============================================================
// STIPEND (Payroll): Dienste.CantorStipend / OrganistStipend
// ============================================================
// NULL = Standard (Staff nein, alle anderen ja; src/core/payroll-rules.js → stipendApplies).
// Das $-Häkchen in der Liste gibt es nicht mehr (Nutzerwunsch 24.09.2026) — die Felder werden
// beim Personenwechsel weiter auf NULL gesetzt, damit ein alter Wert nicht an der neuen Person hängt.
function stipendValue(v) {
    if (v === null || v === undefined || v === '') return null;
    return v === true || v === 1 || v === '1' || v === 'true';
}

// Organist-Dropdown (Admin) — Liste aller aktiven Benutzer mit der Rolle „Organist".
function renderOrganistSelect(service) {
    if (state.organists.length === 0) return '<span class="text-muted">–</span>';
    const body = groupedPersonOptions(service, 'organist', state.organists, service.organistId, null);
    const sel = `<select class="organist-select ${personSelectState(service, 'organist')}" data-id="${service.id}" data-prev="${service.organistId || (service.noOrganist ? 'none' : '')}">${emptyPersonOptions(service, 'organist')}${body}</select>`;
    const ctl = requestControls(service, 'organist');
    return ctl ? `<div class="person-req-wrap"><div class="prw-row">${sel}${ctl.btn}</div>${ctl.hint}</div>` : sel;
}

/** Diese Dienste brauchen einen Kantor/Organisten — sonst zeigt die Liste „Missing". */
const PERSON_REQUIRED_TYPES = new Set([1, 2, 3, 4, 7, 8, 15]);
function personMissing(s, role) {
    if (s.notResponsible || !PERSON_REQUIRED_TYPES.has(Number(s.typCode))) return false;
    return role === 'cantor' ? (!s.kantorId && !s.noCantor) : (!s.organistId && !s.noOrganist);
}
function personSelectState(s, role) {
    const id = role === 'cantor' ? s.kantorId : s.organistId;
    return id ? 'has-value' : personMissing(s, role) ? 'is-missing' : '';
}
/** Leere Einträge: „⚠ Missing" (noch offen) bzw. „– Select –", dazu „— None —" (bewusst keiner). */
function emptyPersonOptions(s, role) {
    const none = role === 'cantor' ? s.noCantor : s.noOrganist;
    const id = role === 'cantor' ? s.kantorId : s.organistId;
    const required = !s.notResponsible && PERSON_REQUIRED_TYPES.has(Number(s.typCode));
    return `<option value="" ${!id && !none ? 'selected' : ''}>${required ? '⚠ Missing' : '– Select –'}</option>`
         + `<option value="none" ${!id && none ? 'selected' : ''}>— None —</option>`;
}

function renderCantorSelect(service) {
    if (state.cantors.length === 0) return '<span class="text-muted">–</span>';
    // Mit Anfragen (📞): zugesagt oben, angefragt in der Mitte, abgesagt grau unten.
    const body = groupedPersonOptions(service, 'cantor', state.cantors, service.kantorId);
    const sel = `<select class="cantor-select ${personSelectState(service, 'cantor')}" data-id="${service.id}" data-prev="${service.kantorId || (service.noCantor ? 'none' : '')}">${emptyPersonOptions(service, 'cantor')}${body}</select>`;
    const ctl = requestControls(service, 'cantor');
    return ctl ? `<div class="person-req-wrap"><div class="prw-row">${sel}${ctl.btn}</div>${ctl.hint}</div>` : sel;
}

// ============================================================
// EVENT HANDLERS
// ============================================================

/**
 * Setup delegated event listener on #servicesTable (called once in init)
 */
function setupTableDelegation() {
    const table = $('#servicesTable');
    if (!table) return;

    table.addEventListener('click', (e) => {
        const sr = e.target.closest('[data-action="singer-requests"]');
        if (sr) {
            const svc = state.services.find(x => String(x.id) === sr.dataset.id);
            if (svc) import('/modules/Services/SingerRequests.js').then(m => m.openSingerRequestsDialog(svc, {
                requests: requestsFor(svc, 'singer'),
                rehearsal: dressRehearsalFor(svc),
                onChange: async () => { await loadServiceRequests(); render(); },
            }));
            return;
        }
        const rq = e.target.closest('[data-action="requests"]');
        if (rq) {
            const svc = state.services.find(x => String(x.id) === rq.dataset.id);
            if (svc) import('/modules/Services/ServiceRequests.js').then(m => m.openRequestsDialog(svc, rq.dataset.role, {
                people: rq.dataset.role === 'organist' ? state.organists : state.cantors,
                requests: requestsFor(svc, rq.dataset.role),
                unavailable: (p) => rq.dataset.role === 'cantor' ? cantorUnavailableReason(p.availability, svc) : '',
                // Feste Sperrzeiten (z. B. Unterricht): gar nicht erst anzeigen
                hidden: (p) => rq.dataset.role === 'cantor' && !!cantorBusyReason(p.availability, svc),
                onChange: async () => { await loadServiceRequests(); render(); },
            }));
            return;
        }
        const oc = e.target.closest('[data-action="open-concert"]');
        if (oc) {
            // Concerts öffnen und dort das Konzert aufklappen (Concerts.js liest den Merker)
            try { sessionStorage.setItem('concerts.open', oc.dataset.concert); } catch { /* egal */ }
            document.querySelector('[data-tab="Concerts"]')?.click();
            return;
        }
        const oa = e.target.closest('[data-action="open-audition"]');
        if (oa) {
            // Auditions öffnen und dort den Eintrag aufklappen (Auditions.js liest den Merker)
            try { sessionStorage.setItem('auditions.open', oa.dataset.applicant); } catch { /* egal */ }
            document.querySelector('[data-tab="Auditions"]')?.click();
            return;
        }
        const mt = e.target.closest('[data-action="edit-meeting"]');
        if (mt) {
            const m = state.meetings.find(x => x.id === mt.dataset.meeting);
            if (m) openMeetingDialog(m, { meId: String(authService.getUser()?.id ?? ''), onSaved: reloadCalendarEntries });
            return;
        }
        const dm = e.target.closest('[data-action="edit-daymarker"]');
        if (dm) {
            const d = state.dayMarkers[dm.dataset.day];
            if (d) openDayMarkerDialog({ ...d, day: dm.dataset.day }, { onSaved: reloadCalendarEntries });
            return;
        }
        // Wochenend-Block auf-/zuklappen
        const wk = e.target.closest('tr.svc-weekend-row');
        if (wk) {
            const k = wk.dataset.weekend;
            if (state.collapsedWeekends.has(k)) state.collapsedWeekends.delete(k); else state.collapsedWeekends.add(k);
            renderTable();
            return;
        }
        // Edit (admin)
        const editBtn = e.target.closest('[data-action="edit"]');
        if (editBtn) { handleEditClick(editBtn.dataset.id); return; }

        // Delete (admin)
        const delBtn = e.target.closest('[data-action="delete"]');
        if (delBtn) { handleDeleteClick({ currentTarget: delBtn }); return; }

        // Absence (Admin / Section Leader → Modal)
        const absBtn = e.target.closest('[data-action="absence"]');
        if (absBtn) { handleAbsenceClick({ target: absBtn }); return; }

        // Quick-Absence (normales Mitglied → Ein-Klick-Toggle, kein Modal)
        const quickAbs = e.target.closest('[data-action="quick-absence"]');
        if (quickAbs) { handleQuickAbsence(quickAbs.dataset.id, quickAbs.dataset.absenceId); return; }

        // 👁 Öffnen (Staff) → Dienst-Modal (view-only)
        const viewBtn = e.target.closest('[data-action="view"]');
        if (viewBtn) {
            const svc = state.services.find(x => String(x.id) === String(viewBtn.dataset.id));
            if (svc) openServiceModal(svc);
            return;
        }

        // Status (existing)
        const statusBtn = e.target.closest('[data-action="status"]');
        if (statusBtn) { handleStatusClick({ target: statusBtn }); return; }

        // Status empty → set "Music sent" (admin only)
        const setStatusBtn = e.target.closest('[data-action="set-status"]');
        if (setStatusBtn && state.isAdmin) { handleSetMusicSent(setStatusBtn.dataset.id); return; }

        // Badge vor der Uhrzeit setzen/aendern (Admin)
        const badgeBtn = e.target.closest('[data-action="svc-badge"]');
        if (badgeBtn && state.isAdmin) { openBadgeDialog(badgeBtn.dataset.id); return; }

        // Music sent zurücknehmen (Admin)
        const unsetStatusBtn = e.target.closest('[data-action="unset-status"]');
        if (unsetStatusBtn && state.isAdmin) { handleUnsetMusicSent(unsetStatusBtn.dataset.id); return; }

        // Substitute (cantor self-service)
        const subBtn = e.target.closest('[data-action="substitute"]');
        if (subBtn) { handleSubstituteClick({ currentTarget: subBtn }); return; }

        // Room Request
        const roomBtn = e.target.closest('[data-action="room-request"]');
        if (roomBtn) { handleRoomRequestClick({ currentTarget: roomBtn, stopPropagation: () => e.stopPropagation() }); return; }

        // Row click (non-admin → open modal view-only)
        if (!state.isAdmin) {
            const row = e.target.closest('tr[data-id]');
            if (row && !e.target.closest('button, select, input, a, [data-action]')) {
                handleRowClick({ currentTarget: row, target: e.target });
            }
        }
    });

    // Change-Event for Cantor-Selects (bubbles in modern browsers)
    table.addEventListener('change', (e) => {
        if (e.target.closest('.cantor-select')) handleCantorChange(e);
        if (e.target.closest('.organist-select')) handleOrganistChange(e);
        if (e.target.closest('.coord-select')) handleCoordinatorChange(e);
    });

    // Feast inline bearbeiten (Admin): Doppelklick auf den Festtag-Text
    table.addEventListener('dblclick', (e) => {
        if (!state.isAdmin) return;
        const feast = e.target.closest('.feast-text');
        if (feast) { e.preventDefault(); startFeastEdit(feast); }
    });
}

/**
 * Feast eines Dienstes per Inline-Input ändern (Admin, Doppelklick).
 * Enter/Blur = speichern, Escape = abbrechen.
 */
function startFeastEdit(span) {
    if (!state.isAdmin || span.dataset.editing) return;
    const tr = span.closest('tr[data-id]');
    if (!tr) return;
    const serviceId = tr.dataset.id;
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    const current = service.feast || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'feast-edit-input';
    input.value = current;
    span.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const finish = async (save) => {
        if (done) return;
        done = true;
        const newVal = input.value.trim();
        if (!save || !newVal || newVal === current) { render(); return; }

        service.feast = newVal;
        dataService.updateLocalRecord('Dienste', serviceId, { Feast: newVal });
        render();
        try {
            await fetch(`/api/db-proxy.php?table=Dienste&id=${serviceId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { Feast: newVal } })
            });
            notify.success('Feast updated');
        } catch (error) {
            logger.error('[Services] Feast update failed', error);
            notify.error('Failed to update feast');
            await loadData();
        }
    };

    input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
}

/**
 * Row-Click Handler für Non-Admins
 * Öffnet das passende Modal im View-Mode
 */
async function handleRowClick(e) {
    // Ignoriere Klicks auf interaktive Elemente
    const target = e.target;
    const isInteractive = target.closest('button, select, input, a, [data-action]');
    if (isInteractive) return;

    const row = e.currentTarget;
    const serviceId = row.dataset.id;
    let service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    let typeCode = Number(service.typCode);

    // Gekoppelte Neben-Messen → stattdessen die plan-tragende Hauptmesse öffnen
    // (Sonntag → 09:30; Ash Wednesday → 07:30). Findet sich keine, öffnet der Dienst sich selbst.
    if (typeCode === 1) {
        const linkedService = findLinkedMainMass(service);
        if (linkedService) {
            service = linkedService;
            typeCode = Number(service.typCode);
        }
    }

    // Use dynamic modal loading (viewOnly = true for non-admins)
    const opts = {};
    if (state.simulateUserView) opts.isAdmin = false;
    await showDynamicModal(service, true, opts);
}

/**
 * Findet die plan-tragende Hauptmesse für eine gekoppelte Neben-Messe.
 *  - Sonntag:       Sa 17:00 / So 07:30 → So 09:30
 *  - Ash Wednesday: alle übrigen Messen → 07:30-Amt desselben Tages
 * Zentrale Logik in /modules/Services/linked-mass.js; hier nur mit state.services gefüttert.
 */
function findLinkedMainMass(service) {
    return findLinkedMainMassShared(service, state.services);
}

/**
 * Baut den Inhalt der ABS-Zelle für einen Dienst.
 * Leer, wenn kein Chor singt; sonst Admin-Zähler / SL-Antrag / Mitglieder-Toggle.
 */
/** Nach Meeting-/Tag-Info-Änderungen: nur diese Daten neu laden und zeichnen. */
async function reloadCalendarEntries() {
    await Promise.all([loadMeetings(), loadDayMarkers()]);
    render();
}

/** Beteiligt (wie der Kalender-Feed): Kantor, Organist, Zusatzmusiker oder ein eigener/geleiteter Chor. */
function isMine(s) {
    const me = String(state.currentUserId || '');
    if (!me) return false;
    if (String(s.kantorId) === me || String(s.organistId) === me) return true;
    if ((state.musiciansBySvc?.[s.id] || []).some(m => String(m.id) === me)) return true;
    const mine = new Set([...(state.userChoirIds || []), ...(state.myStaffChoirIds || [])].map(String));
    return (s.choirIds || []).some(c => mine.has(String(c)));
}

function canEditMeeting(m) {
    const me = String(authService.getUser()?.id ?? '');
    if (m.owner && m.owner === me) return true;
    return state.isRealAdmin && (!!m.templateId || !m.owner);
}

/** Filter-Knöpfe über der Liste (All, Rehearsals, Masses, School Service, …) — für Liste, Kalender, Export. */
function matchesTypeFilter(tc) {
    switch (state.filter) {
        case 'chorproben': return tc === 5 || tc === 6;
        case 'messen': return isMassType(tc);
        case 'schoolservice': return tc === SVC_SCHOOL;
        case 'funeral': return tc === SVC_FUNERAL;
        case 'wedding': return tc === SVC_WEDDING;
        case 'concerts': return tc === 9;
        default: return true;
    }
}

// ── Listen-Gruppierung & Aufgaben-Leiste (29.09.2026) ──
const SVC_COLS = 8;   // Date · Time · Service · Cantor · Organist · Music · Attendance · Aktionen

/** Sonntag, mit dem die Woche (Mo–So) endet — Schlüssel für den Wochen-Trenner. */
function weekSundayOf(iso) {
    return parseDay(iso) ? nextWeekday(iso, 0) : iso;
}
/** Liegt im Wochenend-Fenster: Samstagabend (ab 16 Uhr) oder Sonntag. */
function isInWeekendBlock(s) {
    const wd = weekdayOrNone(s.datum);
    return wd === 0 || (wd === 6 && (s.uhrzeit || '') >= '16:00');
}
/** Zählt als Messe des Wochenendes: Messe oder Gottesdienst eigenen Typs (Kategorie „service",
 *  z. B. Remembrance Mass), keine Schulmesse. */
function isWeekendMass(s) {
    return isMassType(s.typCode) && isInWeekendBlock(s);
}
/** Messe oder Gottesdienst: Typ 1–4 oder eigener Typ der Kategorie „service" (keine Schulmesse). */
function isMassType(tc) {
    return (tc >= 1 && tc <= 4) || (tc !== SVC_SCHOOL && getTypeCategory(tc) === 'service');
}
/** Filter der Aufgaben-Leiste (Monat bleibt; „to confirm" auch vergangene Termine). */
function matchesActionFilter(s, today) {
    switch (state.actionFilter) {
        case 'confirm': return needsConfirmation(s);
        case 'cantor': return s.datum >= today && personMissing(s, 'cantor');
        case 'organist': return s.datum >= today && personMissing(s, 'organist');
        case 'pending': return state.absences.some(a => a.serviceId === s.id && a.status === 'pending');
        default: return true;
    }
}
/** Aufgaben-Leiste über der Tabelle: offene Punkte zählen, Klick filtert die Liste darauf. */
function updateActionBar() {
    const bar = document.getElementById('svcActionBar');
    if (!bar) return;
    if (!hasAdminView() || state.viewMode === 'calendar') { bar.hidden = true; return; }
    const today = parishToday();
    const monthStr = ymToString(state.year, state.month);
    const inMonth = state.services.filter(s => s.datum && s.datum.startsWith(monthStr));
    const confirmAll = state.services.filter(needsConfirmation);   // monatsübergreifend
    const upcoming = inMonth.filter(s => s.datum >= today);
    const pendingIds = new Set(state.absences.filter(a => a.status === 'pending').map(a => a.serviceId));
    const items = [
        ['confirm', confirmAll.length, 'to confirm', 'warn'],
        ['cantor', upcoming.filter(s => personMissing(s, 'cantor')).length, 'cantors missing', 'alert'],
        ['organist', upcoming.filter(s => personMissing(s, 'organist')).length, 'organists missing', 'alert'],
        ['pending', inMonth.filter(s => s.datum >= today && pendingIds.has(s.id)).length, 'absence requests', 'info'],
    ];
    let html = items.map(([k, n, label, tone]) => `<button type="button" class="svc-action svc-action--${tone}${state.actionFilter === k ? ' is-on' : ''}${n ? '' : ' is-zero'}" data-action-filter="${k}"><strong>${n}</strong> ${label}</button>`).join('');
    if (state.actionFilter) html += '<button type="button" class="svc-action svc-action--plain" data-action-filter="">Show all</button>';
    // Offene Bestätigungen in anderen Monaten → Sprung dorthin
    const other = confirmAll.filter(s => !s.datum.startsWith(monthStr)).sort((a, b) => a.datum.localeCompare(b.datum));
    if (state.actionFilter === 'confirm' && other.length) {
        const [y, m] = other[0].datum.split('-').map(Number);
        html += `<button type="button" class="svc-action svc-action--plain" data-jump-month="${y}-${m}">${other.length} more in ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m - 1]} →</button>`;
    }
    bar.innerHTML = html;
    bar.hidden = false;
}

/** Chöre ohne Anwesenheitserfassung, auch wenn ein Section Leader mitmacht (54 = Theatrical Arts Program). */
const NO_ATTENDANCE_CHOIR_IDS = new Set(['54']);

/** Anwesenheit bestätigen gibt es ab diesem Tag (ältere Termine laufen wie bisher). */
const ATTENDANCE_START = '2026-10-01';

/** Vergangener Termin (ab Oktober), bei dem die Anwesenheit noch bestätigt werden muss (Admin):
 *  bezahltes Ensemble, mitsingende Section Leaders oder geplante Zusatzmusiker. Solche Termine
 *  zeigen „Confirm" und bleiben auch ohne „Show Past" sichtbar, bis sie bestätigt sind. */
function needsConfirmation(s) {
    if (!hasAdminView() || !s.datum || s.attendanceConfirmed) return false;
    if (s.datum < ATTENDANCE_START || s.datum > parishToday()) return false;
    if (EXTRA_MUSICIAN_TYPES.includes(s.typCode)) return (state.musiciansBySvc?.[s.id] || []).length > 0;
    if (s.noRehearsal || !(s.choirIds && s.choirIds.length)) return false;
    const paidEnsemble = s.choirIds.some(cid => state.paidChoirIds?.has(String(cid)));
    return paidEnsemble || sectionLeadersForService(s).size > 0;
}

/** Section Leaders, die in diesem Dienst mitsingen (über die eingetragenen Chöre). */
function sectionLeadersForService(s) {
    const ids = new Set();
    (s.choirIds || []).forEach(cid => state.slByChoir?.get(String(cid))?.forEach(id => ids.add(id)));
    return ids;
}

function buildAbsenceCellHtml(s) {
    // Staff (kein Admin): KEINE Absence-Funktion. 👁 zum Öffnen des Modals NUR an der plan-
    // tragenden Hauptmesse (So 9:30; Ash Wednesday 7:30) — sie trägt den Plan für alle
    // gekoppelten Messen des Tages (Wochenend-Messen sind alle typCode 1, per Uhrzeit getrennt).
    if (state.isStaff && !state.isAdmin) {
        return isMainPlanMass(s, state.services)
            ? `<button class="btn-icon" data-action="view" data-id="${s.id}" title="Open">👁</button>`
            : '';
    }

    // Hochzeit/Beerdigung (Admin): zusätzliche Musiker planen und nach dem Termin bestätigen
    if (state.isAdmin && EXTRA_MUSICIAN_TYPES.includes(s.typCode)) {
        const n = (state.musiciansBySvc?.[s.id] || []).length;
        const attr = `data-action="absence" data-id="${s.id}"`;
        if (!n) return `<button type="button" class="att-chip" ${attr} title="Add a second cantor or instrumentalists">+ Musicians</button>`;
        if (s.attendanceConfirmed) return `<button type="button" class="att-chip att-chip--ok" ${attr}>✓ Confirmed</button>`;
        if (needsConfirmation(s)) return `<button type="button" class="att-confirm" ${attr} title="Check who played and confirm">Confirm</button>`;
        return `<button type="button" class="att-chip att-chip--pending" ${attr}>${n} musician${n > 1 ? 's' : ''}</button>`;
    }

    const isRehearsalType = s.typCode === 5 || s.typCode === 6;
    // NUR bei echter Chor-Zuordnung (ServiceChoirs → choirIds), NICHT beim stale WithChoir-Flag —
    // ohne Chorgruppe gibt es keine Absence.
    const choirAssigned = !!(s.choirIds && s.choirIds.length > 0);
    if (s.noRehearsal || !(choirAssigned || isRehearsalType)) return '';

    if (hasAdminView()) {
        // Attendance-Spalte: offene Bestätigung als Button (sofort sichtbar), danach grün;
        // sonst ein ruhiger Zähler der Abwesenheiten (grau 0, rot abwesend, gelb offene Anträge).
        const mine = state.absences.filter(a => a.serviceId === s.id);
        const absent = mine.filter(a => a.status === 'approved').length;
        const pending = mine.filter(a => a.status === 'pending').length;
        const paidEnsemble = (s.choirIds || []).some(cid => state.paidChoirIds?.has(String(cid)));
        const withSL = sectionLeadersForService(s).size > 0;
        // Weder bezahltes Ensemble noch Section Leaders (z. B. Children's Choir) → nichts zu erfassen
        if (!paidEnsemble && !withSL && !mine.length) return '';
        // Office Admin sieht die Zähler, kann aber nichts bestätigen/eintragen
        const attr = state.isAdmin ? `data-action="absence" data-id="${s.id}"` : 'disabled style="cursor:default"';
        if (paidEnsemble && s.attendanceConfirmed) {
            return `<button type="button" class="att-chip att-chip--ok" ${attr} title="Attendance confirmed${absent ? ` · ${absent} absent` : ''}">✓ Confirmed</button>`;
        }
        if (withSL && s.attendanceConfirmed) {
            return `<button type="button" class="att-chip att-chip--ok" ${attr} title="Attendance confirmed${absent ? ` · ${absent} absent` : ''}">✓ Confirmed</button>`;
        }
        if (needsConfirmation(s)) {
            return `<button type="button" class="att-confirm" ${attr} title="Check who was there and confirm">Confirm</button>`;
        }
        if (pending) {
            return `<button type="button" class="att-chip att-chip--pending" ${attr} title="${pending} request(s) waiting for approval">${pending} pending${absent ? ` · ${absent} absent` : ''}</button>`;
        }
        if (absent) return `<button type="button" class="att-chip att-chip--absent" ${attr}>${absent} absent</button>`;
        return withSL
            ? `<button type="button" class="att-chip" ${attr} title="No absences">0 absent</button>`
            : `<button type="button" class="att-chip" ${attr} title="Confirm attendance after the service">after Mass</button>`;
    }

    const currentMember = state.allMembers.find(m => String(m.id) === String(state.currentUserId));
    const isSL = !!(currentMember && currentMember.isSectionLeader);
    if (isSL) {
        // Nur wo der Section Leader mitsingt (Chor eingetragen, in dem er Mitglied ist)
        if (!sectionLeadersForService(s).has(String(state.currentUserId))) return '';
        // Section Leader: Antrag mit Begründung + Genehmigung → öffnet das Absenz-Modal
        return `<button class="btn-request-absence" data-action="absence" data-id="${s.id}" title="Request Absence">✋ Request Absence</button>`;
    }
    // Normales Mitglied: Ein-Klick, keine Begründung/Genehmigung — Button schaltet um
    const own = state.absences.find(a => a.serviceId === s.id && String(a.userId) === String(state.currentUserId) && a.status !== 'denied');
    return own
        ? `<button class="btn-absence-marked" data-action="quick-absence" data-id="${s.id}" data-absence-id="${own.id}" title="Cancel absence"><span class="absence-check">✓</span> Absence</button>`
        : `<button class="btn-request-absence" data-action="quick-absence" data-id="${s.id}" title="Request Absence">✋ Request Absence</button>`;
}

/** Kantor-Dropdown einer Zeile auf den Stand vom Server bringen (ohne erneutes Speichern). */
function syncCantorCell(service, cantorId) {
    const id = cantorId ? String(cantorId) : '';
    if (String(service.kantorId || '') === id) return;
    service.kantorId = id;
    service.cantorStipend = null;
    if (id) service.noCantor = false;
    dataService.updateLocalRecord('Dienste', service.id, { BenutzerID: cantorId || null, CantorStipend: null, ...(id ? { NoCantor: 0 } : {}) });
    const sel = document.querySelector(`.cantor-select[data-id="${service.id}"]`);
    if (!sel) return;
    if (id && ![...sel.options].some(o => o.value === id)) {
        const m = state.allMembers.find(u => String(u.id) === id);
        sel.add(new Option(m?.name || `#${id}`, id));
    }
    sel.value = id || (service.noCantor ? 'none' : '');
    sel.setAttribute('data-prev', sel.value);
    sel.classList.remove('has-value', 'is-missing');
    const st = personSelectState(service, 'cantor'); if (st) sel.classList.add(st);
    updateActionBar();
}

/**
 * Rendert NUR die Attendance-Zelle eines Dienstes neu (kein voller Tabellen-Reload).
 */
function refreshAbsenceCell(serviceId) {
    const service = state.services.find(s => String(s.id) === String(serviceId));
    if (!service) return;
    const cell = document.querySelector(`tr[data-id="${serviceId}"] .absence-cell`);
    if (cell) cell.innerHTML = buildAbsenceCellHtml(service);
}

/**
 * Quick-Absence für normale Chormitglieder: keine Begründung, keine Genehmigung.
 * Klick legt eine genehmigte Absence an bzw. nimmt sie wieder zurück (Toggle).
 */
async function handleQuickAbsence(serviceId, absenceId) {
    if (!state.currentUserId) return;
    try {
        if (absenceId) {
            const res = await fetch(`/api/db-proxy.php?table=Absences&id=${absenceId}`, { method: 'DELETE' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            // Lokal entfernen
            state.absences = state.absences.filter(a => String(a.id) !== String(absenceId));
        } else {
            const res = await fetch('/api/db-proxy.php?table=Absences', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: {
                    BenutzerID: Number(state.currentUserId),
                    DiensteID: Number(serviceId),
                    Status: 'approved'
                } })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const result = await res.json().catch(() => ({}));
            const newId = String(result?.data?.id ?? result?.data?.AbsencesID ?? `tmp-${serviceId}-${state.currentUserId}`);
            // Lokal hinzufügen
            state.absences.push({
                id: newId,
                userId: String(state.currentUserId),
                serviceId: String(serviceId),
                status: 'approved',
                reason: ''
            });
        }
        // Nur die betroffene Zelle neu rendern — Tabelle bleibt sichtbar
        refreshAbsenceCell(serviceId);
        // Cache im Hintergrund auffrischen (ohne Re-Render)
        dataService.load('Absences', true).catch(() => {});
    } catch (err) {
        logger.error('[Services] Quick-Absence fehlgeschlagen:', err);
        notify.error('Action failed.');
    }
}

function handleAbsenceClick(e) {
    const serviceId = e.target.dataset.id;
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    const currentAbsences = state.absences.filter(a => a.serviceId === serviceId);

    // Alle Members für die Namensanzeige (nicht nur Cantors)
    const allMembers = state.allMembers;

    // Admin: nur Section Leaders, die in diesem Dienst mitsingen; Non-Admins nur sich selbst
    const slHere = sectionLeadersForService(service);
    let selectableUsers = state.allMembers.filter(m => slHere.has(String(m.id)));

    if (!state.isAdmin && state.currentUserId) {
        const currentMember = state.allMembers.find(m => m.id === state.currentUserId);
        if (currentMember && currentMember.isSectionLeader) {
            selectableUsers = [currentMember];
        } else {
            selectableUsers = [];
        }
    }

    showAbsenceModal(service, currentAbsences, allMembers, selectableUsers, async (info) => {
        // Anwesenheit bestätigt: der Stamm-Kantor (oder seine Aushilfe) ist jetzt Kantor der Messe
        if (info && 'cantorId' in info) syncCantorCell(service, info.cantorId);
        // Zusätzliche Musiker geändert → Zeile (Anlass + Spalte) neu zeichnen
        if (info && Array.isArray(info.musicians)) {
            state.musiciansBySvc[service.id] = info.musicians;
            const row = document.querySelector(`tr[data-id="${service.id}"] .feast-content`);
            if (row) { row.querySelector('.feast-musicians')?.remove(); row.insertAdjacentHTML('beforeend', musiciansLineHtml(service)); }
        }
        // Sänger-Anfragen im Anwesenheitsfenster geändert → 🎤-Zähler der Zeile nachziehen
        if (info && info.singerRequests) { await loadServiceRequests(); render(); return; }
        // Nur Absences neu laden + die betroffene Zelle rendern — Tabelle bleibt stehen
        const fresh = await dataService.load('Absences', true);
        state.absences = mapAbsences(fresh);
        refreshAbsenceCell(serviceId);
    }, state.currentUserId, state.isAdmin);
}

/**
 * Öffnet Email-Modal um Ersatz zu finden (nur für Non-Admins)
 */
async function handleSubstituteClick(e) {
    const serviceId = e.currentTarget.dataset.id;
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    // Aktuellen User finden
    const currentUser = state.cantors.find(c => c.id === state.currentUserId);
    if (!currentUser) {
        notify.error('Could not find your user information');
        return;
    }

    // Alle anderen Kantoren als Empfänger (außer sich selbst)
    const recipients = state.cantors
        .filter(c => c.id !== state.currentUserId && c.email && c.email.trim().length > 0)
        .map(c => ({ name: c.name, email: c.email }));

    if (recipients.length === 0) {
        notify.error('No other cantors found to contact');
        return;
    }

    // Datum und Zeit formatieren
    const serviceDate = formatDay(service.datum, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const serviceTime = formatClock(service.uhrzeit);
    const feastName = service.feast || 'Mass';

    // Resolve template via context mapping
    const templateId = resolveTemplateId('substitute', 'substitute');

    // Email template from AppConfig
    const subjectTemplate = configService.get(`email_${templateId}_subject`);
    const bodyTemplate = configService.get(`email_${templateId}_body`);

    // Replace placeholders
    const replacements = {
        '{serviceDate}': serviceDate,
        '{serviceTime}': serviceTime,
        '{feastName}': feastName,
        '{userName}': currentUser.name
    };

    const subject = replacePlaceholders(subjectTemplate, replacements);
    const htmlBody = replacePlaceholders(bodyTemplate, replacements);

    try {
        await showEmailModal({
            subject: subject,
            recipients: recipients,
            bodyText: htmlBody,
            webhookUrl: getKantorHookUrl()
        });
    } catch (error) {
        logger.error('Substitute email failed', error);
        notify.error('Could not open email');
    }
}


/**
 * Öffnet Email-Modal um Raumreservierung anzufragen
 */
async function handleRoomRequestClick(e) {
    e.stopPropagation(); // Verhindert dass die Row-Click-Events ausgelöst werden

    const serviceId = e.currentTarget.dataset.id;
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    // Office-Kontakt aus Settings holen
    if (!state.officeContact) {
        notify.error('No office contact configured in Settings');
        return;
    }

    // Event-Typ bestimmen
    const isConcert = service.typCode === 9;
    const eventType = isConcert ? 'concert' : 'choir rehearsal';

    // Datum und Zeit formatieren
    const serviceDate = formatDay(service.datum, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
    const serviceTime = formatClock(service.uhrzeit);

    // Get current user name
    const currentUser = state.cantors.find(c => c.id === state.currentUserId);
    const userName = currentUser?.name || 'Music Director';

    // Resolve template via context mapping
    const templateId = resolveTemplateId('room', 'room');

    // Email template from AppConfig
    const subjectTemplate = configService.get(`email_${templateId}_subject`);
    const bodyTemplate = configService.get(`email_${templateId}_body`);

    // Replace placeholders
    const replacements = {
        '{serviceDate}': serviceDate,
        '{serviceTime}': serviceTime,
        '{eventType}': eventType,
        '{officeName}': state.officeContact.vorname,
        '{userName}': userName
    };

    const subject = replacePlaceholders(subjectTemplate, replacements);
    const htmlBody = replacePlaceholders(bodyTemplate, replacements);

    try {
        await showEmailModal({
            subject: subject,
            recipients: [{
                name: `${state.officeContact.vorname} ${state.officeContact.nachname}`.trim(),
                email: state.officeContact.email
            }],
            bodyText: htmlBody,
            webhookUrl: getKantorHookUrl()
        });
    } catch (error) {
        logger.error('Room request email failed', error);
        notify.error('Could not open email');
    }
}


/**
 * Status-Klick öffnet das passende Modal
 * Now uses dynamic modal loading based on ServiceTypes.Modal field
 */
async function handleStatusClick(e) {
    const serviceId = e.target.dataset.id;
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    const viewOnly = !state.isAdmin;
    const opts = {};
    if (state.simulateUserView) opts.isAdmin = false;
    await showDynamicModal(service, viewOnly, opts);
}

/**
 * Klick auf leeren Status: Setzt Status direkt auf "Music sent" (nur Admin)
 */
// ============================================================
// BADGE in der Datumsspalte vor der Uhrzeit (Dienste.Badge; die Uhrzeit bleibt an ihrem Platz): besondere Besetzung einer Messe, z. B. „Brass Ensemble"
// — eingekaufte Musiker, die keine feste Gruppe sind (Nutzerwunsch 25.09.2026, nur OLQA)
// ============================================================
function renderTimeBadge(s) {
    if (s.badge) {
        return state.isAdmin
            ? `<button type="button" class="svc-badge" data-action="svc-badge" data-id="${s.id}" title="Change or remove the badge">${escapeHtml(badgeLabel(s.badge))}</button>${singerButton(s)}`
            : `<span class="svc-badge">${escapeHtml(badgeLabel(s.badge))}</span>`;
    }
    return state.isAdmin && !isRehearsalTypeCode(s.typCode)
        ? `<button type="button" class="svc-badge-add" data-action="svc-badge" data-id="${s.id}" title="Add a badge (e.g. Brass)">+</button>`
        : '';
}
/** 🎤 Zusatzsänger anfragen (Sondermesse mit Badge, seit 31.10.2026) — Zähler ✓ Zusagen, ⏳ offen */
function singerButton(s) {
    if (isRehearsalTypeCode(s.typCode)) return '';
    const n = { accepted: 0, asked: 0 };
    for (const r of requestsFor(s, 'singer').values()) if (n[r.status] !== undefined) n[r.status]++;
    const cnt = n.accepted || n.asked ? ` <span class="svc-singers-n">${n.accepted ? `✓${n.accepted}` : ''}${n.asked ? ` ⏳${n.asked}` : ''}</span>` : '';
    return `<button type="button" class="svc-singers" data-action="singer-requests" data-id="${s.id}" title="Extra singers: who was asked, who is not available, who said yes">🎤${cnt}</button>`;
}
/** Generalprobe zur Sondermesse: DressRehearsal bis 7 Tage vorher mit gleichem Anlass im Namen */
function dressRehearsalFor(s) {
    const feast = String(s.feast || '').toLowerCase();
    const min = addDays(s.datum, -7);
    return state.services.filter(r => r.dressRehearsal && r.datum < s.datum && r.datum >= min && (!feast || String(r.feast || '').toLowerCase().includes(feast)))
        .sort((a, b) => b.datum.localeCompare(a.datum))[0] || null;
}
function isRehearsalTypeCode(tc) { return Number(tc) === 5 || Number(tc) === 6; }

function openBadgeDialog(serviceId) {
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;
    const used = [...new Set(state.services.map(s => s.badge).filter(Boolean))].sort();
    const picks = [...new Set([...used, 'Brass', 'Strings', 'Trumpet', 'Flute', 'Handbells'])];
    const wrap = document.createElement('div');
    wrap.className = 'svc-badge-overlay';
    wrap.innerHTML = `
        <div class="svc-badge-box" role="dialog" aria-label="Badge">
            <div class="svc-badge-title">Badge</div>
            <div class="svc-badge-sub">${escapeHtml(formatDay(service.datum))} · ${escapeHtml(formatClock(service.uhrzeit))} · ${escapeHtml(service.feast || '')}</div>
            <input type="text" class="field-input svc-badge-input" maxlength="64" placeholder="e.g. Brass" value="${escapeHtml(service.badge)}">
            <div class="svc-badge-picks">${picks.map(p => `<button type="button" class="svc-badge-pick" data-v="${escapeHtml(p)}">${escapeHtml(badgeLabel(p))}</button>`).join('')}</div>
            <div class="svc-badge-actions">
                ${service.badge ? '<button type="button" class="btn btn-secondary" data-b="remove">Remove</button>' : '<span></span>'}
                <span class="svc-badge-spacer"></span>
                <button type="button" class="btn btn-secondary" data-b="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-b="save">Save</button>
            </div>
        </div>`;
    document.body.appendChild(wrap);
    const input = wrap.querySelector('.svc-badge-input');
    const close = () => modalManager.close(wrap);
    const save = async (value) => {
        const v = String(value || '').trim().slice(0, 64);
        close();
        if (v === (service.badge || '')) return;
        const before = service.badge;
        service.badge = v;
        dataService.updateLocalRecord('Dienste', serviceId, { Badge: v || null });
        render();
        try {
            const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${serviceId}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: { Badge: v || null } }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            notify.success(v ? `Badge „${v}“ set` : 'Badge removed');
        } catch (err) {
            logger.error('Badge update failed', err);
            service.badge = before;
            render();
            notify.error('Could not save the badge');
        }
    };
    wrap.querySelectorAll('.svc-badge-pick').forEach(b => { b.onclick = () => { input.value = b.dataset.v; input.focus(); }; });
    wrap.querySelector('[data-b="save"]').onclick = () => save(input.value);
    wrap.querySelector('[data-b="cancel"]').onclick = close;
    wrap.querySelector('[data-b="remove"]')?.addEventListener('click', () => save(''));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(input.value); } });
    modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, anchorToPrevious: false, onClose: () => wrap.remove() });
    requestAnimationFrame(() => input.focus());
}

async function handleSetMusicSent(serviceId) {
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    const newStatus = 'Music sent';

    // Optimistic UI update
    service.status = newStatus;
    dataService.updateLocalRecord('Dienste', serviceId, { Status: newStatus });
    render();

    try {
        await fetch(`/api/db-proxy.php?table=Dienste&id=${serviceId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Status: newStatus } })
        });
        notify.success('Status → Music sent');
    } catch (error) {
        logger.error('Status update failed', error);
        notify.error('Failed to update status');
        await loadData();
    }
}

/**
 * Nimmt den "Music sent"-Status wieder zurück (nur Admin) — Status auf leer.
 */
async function handleUnsetMusicSent(serviceId) {
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    const prev = service.status;

    // Optimistic UI update
    service.status = '';
    dataService.updateLocalRecord('Dienste', serviceId, { Status: '' });
    render();

    try {
        const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${serviceId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Status: '' } })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        notify.success('Music sent reverted');
    } catch (error) {
        logger.error('Status revert failed', error);
        notify.error('Revert failed');
        service.status = prev;
        await loadData();
    }
}

async function handleCantorChange(e) {
    e.target.blur();
    const selectEl = e.target;
    const serviceId = selectEl.dataset.id;
    const rawValue = selectEl.value;
    const oldDetails = selectEl.getAttribute('data-prev');
    let benutzerId = (rawValue && rawValue !== 'null' && rawValue !== 'none') ? Number(rawValue) : null;
    const noCantor = rawValue === 'none';

    selectEl.setAttribute('data-prev', rawValue);

    // Gemappten State mitziehen: Re-Render und die PDF-Exporte (Cantor Schedule,
    // Email Schedule) lesen aus state.services, nicht aus dem DOM/dataService-Cache.
    // Ohne das bleibt der Kantor bis zum naechsten loadData() unsichtbar.
    const service = state.services.find(s => String(s.id) === String(serviceId));
    const prevStipend = service ? service.cantorStipend : null;
    const prevNoCantor = service ? service.noCantor : false;
    if (service) { service.kantorId = benutzerId ? String(benutzerId) : ''; service.cantorStipend = null; service.noCantor = noCantor; }
    if (service) { selectEl.classList.remove('has-value', 'is-missing'); const st = personSelectState(service, 'cantor'); if (st) selectEl.classList.add(st); }
    syncRequestButton(selectEl, benutzerId || noCantor);

    // Neue Person → Stipend-Häkchen zurück auf ihren Standard (Staff nein, sonst ja)
    dataService.updateLocalRecord('Dienste', serviceId, { BenutzerID: benutzerId, CantorStipend: null, NoCantor: noCantor ? 1 : 0 });

    try {
        const url = `/api/db-proxy.php?table=Dienste&id=${serviceId}`;
        const res = await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { BenutzerID: benutzerId, CantorStipend: null, NoCantor: noCantor ? 1 : 0 } })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        notify.success(noCantor ? 'No cantor needed' : benutzerId ? 'Cantor assigned' : 'Cantor removed');
        updateActionBar();

        // Funeral (typCode 7): konfigurierten Kontakt automatisch informieren,
        // sobald ein Kantor gesetzt/geändert wird. „assigned" vs. „changed" ergibt
        // sich aus dem vorherigen Wert. Opt-in über Settings → Automations.
        // Fehler brechen die Zuweisung NICHT ab — die Mail ist ein Nebeneffekt.
        if (benutzerId) {
            if (service && service.typCode === SVC_FUNERAL) {
                const prevId = (oldDetails && oldDetails !== 'null') ? Number(oldDetails) : null;
                const isChange = !!prevId && prevId !== benutzerId;
                notifyOfficeFuneralCantor(service, benutzerId, prevId, isChange);
            }
        }
    } catch (error) {
        logger.error('Services: Cantor update failed', error);
        notify.error('Failed to assign. Reverting...');
        const prevId = (oldDetails && oldDetails !== 'null' && oldDetails !== 'none') ? Number(oldDetails) : null;
        selectEl.value = oldDetails;
        selectEl.setAttribute('data-prev', oldDetails);
        if (service) { service.kantorId = prevId ? String(prevId) : ''; service.cantorStipend = prevStipend; service.noCantor = prevNoCantor; }
        if (service) { selectEl.classList.remove('has-value', 'is-missing'); const st = personSelectState(service, 'cantor'); if (st) selectEl.classList.add(st); }
        dataService.updateLocalRecord('Dienste', serviceId, { BenutzerID: prevId, CantorStipend: prevStipend, NoCantor: prevNoCantor ? 1 : 0 });
    }
}

// Organist zuweisen — wie handleCantorChange, aber ohne Benachrichtigungen.
async function handleOrganistChange(e) {
    e.target.blur();
    const selectEl = e.target;
    const serviceId = selectEl.dataset.id;
    const rawValue = selectEl.value;
    const oldValue = selectEl.getAttribute('data-prev');
    const organistId = (rawValue && rawValue !== 'null' && rawValue !== 'none') ? Number(rawValue) : null;
    const noOrganist = rawValue === 'none';

    selectEl.setAttribute('data-prev', rawValue);

    // Gemappten State mitziehen (Re-Render + Exporte lesen aus state.services).
    const service = state.services.find(s => String(s.id) === String(serviceId));
    const prevStipend = service ? service.organistStipend : null;
    const prevNoOrganist = service ? service.noOrganist : false;
    const restyle = () => { if (!service) return; selectEl.classList.remove('has-value', 'is-missing'); const st = personSelectState(service, 'organist'); if (st) selectEl.classList.add(st); };
    if (service) { service.organistId = organistId ? String(organistId) : ''; service.organistStipend = null; service.noOrganist = noOrganist; }
    restyle();
    syncRequestButton(selectEl, organistId || noOrganist);

    // Neue Person → Stipend-Häkchen zurück auf ihren Standard (Staff nein, sonst ja)
    dataService.updateLocalRecord('Dienste', serviceId, { OrganistID: organistId, OrganistStipend: null, NoOrganist: noOrganist ? 1 : 0 });

    try {
        const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${serviceId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { OrganistID: organistId, OrganistStipend: null, NoOrganist: noOrganist ? 1 : 0 } })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        notify.success(noOrganist ? 'No organist needed' : organistId ? 'Organist assigned' : 'Organist removed');
        updateActionBar();
    } catch (error) {
        logger.error('Services: Organist update failed', error);
        notify.error('Failed to assign. Reverting...');
        selectEl.value = oldValue;
        selectEl.setAttribute('data-prev', oldValue);
        const prevId = (oldValue && oldValue !== 'null' && oldValue !== 'none') ? String(oldValue) : '';
        if (service) { service.organistId = prevId; service.organistStipend = prevStipend; service.noOrganist = prevNoOrganist; }
        restyle();
        dataService.updateLocalRecord('Dienste', serviceId, { OrganistID: prevId || null, OrganistStipend: prevStipend, NoOrganist: prevNoOrganist ? 1 : 0 });
    }
}

// Default-Vorlagen (Fallback, falls in „Email Templates" noch nicht angepasst).
// Müssen inhaltlich zu den BUILTIN_TEMPLATES in SettingsEmailTemplates.js passen.
const FUNERAL_CANTOR_DEFAULTS = {
    assigned: {
        subject: 'Cantor for the funeral on {serviceDate}: {cantorName}',
        body: `Hi {officeName},<br><br>Just a quick heads-up — {cantorName} will be the cantor for the funeral on {serviceDate} at {serviceTime}.<br><br>Thanks!`
    },
    changed: {
        subject: 'Cantor change for the funeral on {serviceDate}',
        body: `Hi {officeName},<br><br>Quick update — the cantor for the funeral on {serviceDate} has changed to {cantorName}.<br><br>Thanks!`
    }
};

/**
 * Informiert den in den Einstellungen gewählten Kontakt automatisch, sobald für
 * eine Funeral ein Kantor gesetzt oder geändert wird. Opt-in über
 * „Settings → Automations" (state.funeralCantorNotify). Läuft "fire-and-forget" —
 * Fehler werden nur geloggt, die Kantor-Zuweisung selbst bleibt unberührt.
 */
async function notifyOfficeFuneralCantor(service, benutzerId, prevBenutzerId, isChange) {
    try {
        const cfg = state.funeralCantorNotify;
        if (!cfg || !cfg.enabled) return;                 // Automation nicht aktiviert
        const contact = cfg.contact;
        if (!contact || !contact.email) {
            logger.warn('Services: funeral cantor notify is on but no valid contact configured');
            return;
        }

        const cantorName = state.cantors.find(c => c.id === String(benutzerId))?.name || `Cantor #${benutzerId}`;
        const previousCantor = prevBenutzerId
            ? (state.cantors.find(c => c.id === String(prevBenutzerId))?.name || `Cantor #${prevBenutzerId}`)
            : '';

        const serviceDate = service.datum
            ? formatDay(service.datum, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
            : '';
        const serviceTime = service.uhrzeit ? formatClock(service.uhrzeit) : '';

        const templateId = isChange ? 'funeral_cantor_changed' : 'funeral_cantor';
        const defaults = isChange ? FUNERAL_CANTOR_DEFAULTS.changed : FUNERAL_CANTOR_DEFAULTS.assigned;
        const subjectTemplate = configService.get(`email_${templateId}_subject`) || defaults.subject;
        const bodyTemplate = configService.get(`email_${templateId}_body`) || defaults.body;

        const replacements = {
            '{officeName}': contact.vorname || 'there',
            '{cantorName}': cantorName,
            '{previousCantor}': previousCantor,
            '{serviceDate}': serviceDate,
            '{serviceTime}': serviceTime,
            '{feastName}': service.feast || 'Funeral'
        };
        const subject = replacePlaceholders(subjectTemplate, replacements);
        const htmlBody = replacePlaceholders(bodyTemplate, replacements);
        const textBody = htmlBody.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();

        const response = await fetch('/api/mail-send.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                kantorEmails: [contact.email],
                emailSubject: subject,
                emailBodyHtml: htmlBody,
                emailBodyText: textBody,
                serviceId: Number(service.id)
            })
        });
        if (!response.ok) throw new Error(`mail-send HTTP ${response.status}`);
        notify.success(isChange ? 'Office notified (cantor changed)' : 'Office notified');
    } catch (error) {
        logger.error('Services: funeral cantor office notification failed', error);
    }
}

async function handleEditClick(serviceId) {
    const service = state.services.find(s => s.id === serviceId);
    if (!service) return;

    // Admin edit - viewOnly = false
    const opts = {};
    if (state.simulateUserView) opts.isAdmin = false;
    await showDynamicModal(service, false, opts);
}

async function handleDeleteClick(e) {
    const btn = e.currentTarget;
    const id = btn.dataset.id;

    const service = state.services.find(s => s.id === id);
    if (!authService.canDeleteServices()) { notify.info('Only the music director can delete services.'); return; }
    if (service && [1, 2].includes(Number(service.typCode)) && !state.isRealAdmin) {
        notify.info('This service is locked.');
        return;
    }

    if (!await confirm({ message: 'Delete this service?', danger: true })) return;

    const row = $(`tr[data-id="${id}"]`);
    if (row) row.style.opacity = '0.3';

    try {
        logger.info(`Deleting service ${id}...`);
        const response = await fetch(`/api/db-proxy.php?table=Dienste&id=${id}`, {
            method: 'DELETE'
        });

        if (!response.ok) throw new Error(`Delete failed: ${response.status}`);

        const cacheKey = 'church_data_Dienste';
        let localData = JSON.parse(localStorage.getItem(cacheKey) || '[]');
        localData = localData.filter(d => {
            const rId = d.id || d.DiensteID;
            return String(rId) !== String(id);
        });
        localStorage.setItem(cacheKey, JSON.stringify(localData));

        state.services = state.services.filter(s => s.id !== id);

        if (row) row.remove();
        if (state.services.length === 0) render();

        notify.success('Service deleted');
    } catch (error) {
        logger.error('Delete failed', error);
        notify.error('Could not delete service');
        if (row) row.style.opacity = '1';
        await loadData();
    }
}

// ============================================================
// GENERATE PLAN & EMAIL LOGIC
// ============================================================

async function handleGeneratePlan() {
    const btn = $('#btnGenerate');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Analyzing Ordo & Generating...';

    try {
        const newServices = await PlanGenerator.generateMonthPlan(state.year, state.month);

        if (newServices.length === 0) {
            notify.info('No new services to add for this month.');
            return;
        }

        await syncNewServices(newServices);

        notify.success(`Successfully created ${newServices.length} services!`);
    } catch (error) {
        logger.error('Generate Plan failed', error);
        notify.error(`Generation failed: ${error.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
}

// POST über db-proxy mit Warten bei 429: Das Server-Limit (60 Writes/Minute) reicht nicht für einen
// ganzen Monat samt Chor-Zuordnungen (März 2027, 06.10.2026: 76 von 115 Anfragen abgelehnt).
// Bei 429 wird gewartet, bis das Minutenfenster frei ist, und erneut gesendet.
async function postWithRateLimit(table, fields, onWait) {
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });
        if (response.status !== 429 || attempt >= 12) return response;
        onWait?.();
        await new Promise(r => setTimeout(r, 10000));
    }
}

async function syncNewServices(newRawServices) {
    logger.info(`Syncing ${newRawServices.length} new services...`);

    const mappedForState = [];
    // Hole Daten über dataService (RAM + Storage synchron)
    let localData = dataService.get('Dienste') || [];

    // Temporäre IDs für spätere Zuordnung
    const tempIds = [];

    for (const raw of newRawServices) {
        const tempId = 'TEMP_' + Date.now() + Math.floor(Math.random() * 1000);
        tempIds.push({ tempId, datum: raw.Datum, uhrzeit: raw.Uhrzeit });

        // Konvertiere Feldnamen von PlanGenerator zu Ninox-Format für den Cache
        const normalizedFields = {
            Datum: raw.Datum,
            Uhrzeit: raw.Uhrzeit,
            EndTime: raw.EndTime || null,
            Standalone: raw.Standalone ? 1 : 0,
            Auswahl: raw.Auswahl,
            Feast: raw.Feast,
            Bemerkung: raw.Bemerkung || '',
            WithChoir: raw.WithChoir === true,
            NoRehearsal: raw.NoRehearsal === true,
            WarmUp: raw.WarmUp || null,
            Rang: raw.Rang,
            Jahreskreis: raw.Jahreskreis,
            Farbe: raw.Farbe_en || raw.Farbe || '',
            'Lesung 1': raw.L1_en || raw['Lesung 1'] || '',
            'Lesung 2': raw.L2_en || raw['Lesung 2'] || '',
            Evangelium: raw.EV_en || raw.Evangelium || '',
            Psalm: raw.AP_en || raw.Psalm || '',
            ...(raw.Livestreamed === true ? { Livestreamed: true } : {})
        };

        const optimisticRecord = {
            id: tempId,
            DiensteID: tempId,
            fields: normalizedFields,
            ...normalizedFields
        };

        localData.push(optimisticRecord);

        const mapped = mapServices([optimisticRecord])[0];
        if (mapped) mappedForState.push(mapped);
    }

    // Speichere über dataService (RAM + localStorage synchron)
    dataService.setLocalData('Dienste', localData);
    state.services.push(...mappedForState);
    state.services.sort((a, b) => (a.datum + a.uhrzeit).localeCompare(b.datum + b.uhrzeit));
    render();

    let successCount = 0;
    const total = newRawServices.length;
    const createdMassIds = [];   // IDs neuer Messen mit Lesungen → KI-Übersicht im Hintergrund

    // Fortschrittsanzeige (notify gibt Element zurück, duration=999999 für "persistent")
    const progressNotification = notify.info(`Saving services: 0/${total}...`, 999999);
    const failedTempIds = [];

    for (let i = 0; i < newRawServices.length; i++) {
        const raw = newRawServices[i];
        const tempId = tempIds[i].tempId;

        const cleanFields = {
            Datum: raw.Datum,
            Uhrzeit: raw.Uhrzeit,
            ...(raw.EndTime ? { EndTime: raw.EndTime } : {}),
            ...(raw.Standalone ? { Standalone: 1 } : {}),
            Auswahl: Number(raw.Auswahl),
            Feast: raw.Feast,
            Bemerkung: raw.Bemerkung || '',

            WithChoir: raw.WithChoir === true,
            NoRehearsal: raw.NoRehearsal === true,
            WarmUp: raw.WarmUp || null,
            // Standard-Organist aus der Vorlage (PlanGenerator)
            ...(Number(raw.OrganistID) > 0 ? { OrganistID: Number(raw.OrganistID) } : {}),

            Rang: raw.Rang,
            Jahreskreis: raw.Jahreskreis,
            // PlanGenerator liefert „Lesung 1"/„Evangelium"/„Farbe" … — die *_en-Namen stammen noch aus
            // Ninox und waren immer leer (Lesungen + Farbe wurden bis 25.09.2026 nie gespeichert).
            Farbe: raw.Farbe_en || raw.Farbe || '',

            'Lesung 1': raw.L1_en || raw['Lesung 1'] || '',
            'Lesung 2': raw.L2_en || raw['Lesung 2'] || '',
            Evangelium: raw.EV_en || raw.Evangelium || '',
            Psalm: raw.AP_en || raw.Psalm || '',
            ...(raw.Livestreamed === true ? { Livestreamed: true } : {})
        };

        const showWaiting = () => {
            const msgEl = progressNotification?.querySelector('span:nth-child(2)');
            if (msgEl) msgEl.textContent = `Saving services: ${i}/${total} — server busy, waiting…`;
        };

        try {
            const response = await postWithRateLimit('Dienste', cleanFields, showWaiting);

            if (!response.ok) {
                const errText = await response.text();
                throw new Error(`HTTP ${response.status} - ${errText}`);
            }

            const serverRes = await response.json();

            let realId = null;
            if (serverRes.data && serverRes.data.id) realId = serverRes.data.id;
            else if (serverRes.id) realId = serverRes.id;
            else if (Array.isArray(serverRes) && serverRes[0]?.id) realId = serverRes[0].id;

            if (realId) {
                // Ersetze temporäre ID im dataService Cache
                dataService.replaceLocalId('Dienste', tempId, realId);

                // Auch im state.services aktualisieren
                const stateIndex = state.services.findIndex(s =>
                    s.datum === raw.Datum &&
                    s.uhrzeit.startsWith(raw.Uhrzeit.slice(0, 5)) &&
                    String(s.id) === tempId
                );
                if (stateIndex !== -1) state.services[stateIndex].id = String(realId);

                // Junction-Records für Choirs erstellen
                if (raw._choirIds?.length) {
                    for (const cid of raw._choirIds) {
                        try {
                            const scFields = { DiensteID: Number(realId), ChoirID: Number(cid) };
                            const scRes = await postWithRateLimit('ServiceChoirs', scFields, showWaiting);
                            if (!scRes.ok) throw new Error(`HTTP ${scRes.status}`);
                            const scJson = await scRes.json().catch(() => ({}));
                            const scId = scJson?.data?.id || scJson?.id;
                            if (scId) dataService.addLocalRecord('ServiceChoirs', { id: scId, ...scFields });
                        } catch (e) {
                            logger.warn(`ServiceChoir create failed for ${realId}/${cid}`, e);
                        }
                    }
                }

                // Messen mit Lesungen für die KI-Readings-Übersicht vormerken
                if (raw.EV_en || raw.Evangelium) createdMassIds.push(Number(realId));

                successCount++;
            }
        } catch (e) {
            logger.error(`Failed to save service ${raw.Datum}`, e);
            failedTempIds.push(tempId);
        }

        // Fortschritt aktualisieren
        if (progressNotification) {
            const msgEl = progressNotification.querySelector('span:nth-child(2)');
            if (msgEl) msgEl.textContent = `Saving services: ${i + 1}/${total}...`;
        }
    }

    // Fehlgeschlagene Services aus Cache/Storage entfernen
    if (failedTempIds.length > 0) {
        const cached = dataService.get('Dienste');
        if (cached) {
            const failedSet = new Set(failedTempIds);
            const cleaned = cached.filter(r => !failedSet.has(String(r.id)));
            dataService.setLocalData('Dienste', cleaned);
            logger.info(`Removed ${failedTempIds.length} failed services from cache`);
        }
        // Auch aus state.services entfernen
        const failedSet = new Set(failedTempIds);
        state.services = state.services.filter(s => !failedSet.has(String(s.id)));
    }

    // Fortschrittsanzeige entfernen
    if (progressNotification && progressNotification.parentNode) {
        progressNotification.parentNode.removeChild(progressNotification);
    }
    render();

    if (successCount === newRawServices.length) {
        logger.success('All services synced successfully.');
    } else {
        notify.warning(`Saved ${successCount} of ${newRawServices.length} services. Check logs.`);
    }

    // KI-Readings-Übersicht für die neuen Messen im Hintergrund erzeugen (nicht blockierend)
    triggerReadingsOverview(createdMassIds);
}

/**
 * Stößt die KI-Generierung der Readings-Übersicht für neu angelegte Messen an.
 * Läuft serverseitig (dedupliziert nach Lesungen) und blockiert die UI nicht.
 */
function triggerReadingsOverview(ids) {
    if (!ids?.length) return;
    fetch('/api/readings-overview-generate.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ids })
    })
        .then(r => r.json())
        .then(d => {
            if (d?.updated) {
                logger.info(`[ReadingsOverview] ${d.updated} Messen mit KI-Übersicht versehen`);
                dataService.load('Dienste', true).catch(() => {});
            }
        })
        .catch(err => logger.warn('[ReadingsOverview] Hintergrund-Generierung fehlgeschlagen', err));
}

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

/**
 * „Email Schedule" fragt zuerst, WAS an WEN geht:
 *   • Kantorenplan  → alle aktiven Kantoren (bisheriges Verhalten)
 *   • Chorplan      → die Mitglieder EINES Chores (wie im Chor-Bereich)
 * Zeitraum jeweils ab heute bis zum Ende der Verfügbarkeitsplanung — wie beim Kantorenplan.
 */
function openScheduleMailChooser() {
    const choirs = Object.entries(state.choirMap || {})
        .map(([id, c]) => ({ id, name: c.name || 'Choir' }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const cantorCount = state.cantors.filter(c => c.email && c.email.trim()).length;

    let dlg = document.querySelector('#scheduleMailDialog');
    if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'scheduleMailDialog';
        dlg.className = 'email-draft-dialog';
        document.body.appendChild(dlg);
    }
    dlg.innerHTML = `
        <div class="email-modal-content" style="width: 460px;">
            <div class="email-modal-header">
                <h2>📧 Email Schedule</h2>
                <button type="button" class="email-close-btn" data-action="close">×</button>
            </div>
            <div class="email-modal-body">
                <p style="margin-bottom: 1rem; font-size: .9rem;">Which schedule would you like to send?</p>
                <div class="sched-mail-opt">
                    <label><input type="radio" name="schedMailKind" value="cantor" checked> <strong>Cantor Schedule</strong> — to all cantors (${cantorCount})</label>
                </div>
                <div class="sched-mail-opt">
                    <label><input type="radio" name="schedMailKind" value="choir"${choirs.length ? '' : ' disabled'}> <strong>Choir Schedule</strong> — to the members of one choir</label>
                    <div class="email-form-group">
                        <label for="schedMailChoir">CHOIR</label>
                        <select id="schedMailChoir" class="email-form-control"${choirs.length ? '' : ' disabled'}>
                            ${choirs.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')}
                        </select>
                    </div>
                </div>
            </div>
            <div class="email-modal-footer">
                <button type="button" class="email-btn email-btn-cancel" data-action="close">Cancel</button>
                <button type="button" id="schedMailGo" class="email-btn email-btn-primary">Continue</button>
            </div>
        </div>`;

    dlg.querySelectorAll('[data-action="close"]').forEach(b => { b.onclick = () => dlg.close(); });
    dlg.querySelector('#schedMailGo').onclick = () => {
        const kind = dlg.querySelector('input[name="schedMailKind"]:checked')?.value;
        const choirId = dlg.querySelector('#schedMailChoir')?.value;
        dlg.close();
        if (kind === 'choir') handleEmailScheduleToChoir(choirId);
        else handleEmailScheduleToAll();
    };
    dlg.showModal();
}

/** Chorplan als PDF an die aktiven Mitglieder EINES Chores.
 *  Erzeugen, Hochladen und Mail-Modal liegen in src/core/choir-schedule-mail.js —
 *  der Chor-Bereich ruft dieselbe Funktion. */
async function handleEmailScheduleToChoir(choirId) {
    const choir = state.choirMap?.[String(choirId)];
    if (!choir) { notify.error('Choir not found'); return; }
    const btn = $('#btnEmailSchedule');
    const originalHTML = btn?.innerHTML;
    if (btn) { btn.disabled = true; btn.textContent = 'Generating & Opening Email...'; }

    try {
        // Empfaenger: aktive Mitglieder dieses Chores mit E-Mail-Adresse.
        const recipients = (state.choirMembersData || [])
            .map(m => m.fields || m)
            .filter(m => String(m.ChoirID) === String(choirId) && m.Active !== false && m.Active !== 'false')
            .map(m => {
                const u = (state.allUsers || []).map(x => ({ id: x.id, ...(x.fields || x) }))
                    .find(x => String(x.id) === String(m.BenutzerID));
                if (!u) return null;
                const email = u.Email || u.email;
                return email ? { name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || email, email } : null;
            })
            .filter(Boolean);

        const currentUser = state.cantors.find(c => c.id === state.currentUserId);
        await sendChoirScheduleMail({
            choirName: choir.name,
            recipients,
            services: state.services,
            choirMap: state.choirMap,
            endDay: scheduleEndDay(),
            userName: currentUser?.name,
            webhookUrl: getKantorHookUrl()
        });
    } catch (error) {
        logger.error('Email Choir Schedule failed', error);
        notify.error(error.message);
    } finally {
        if (btn) { btn.disabled = false; if (originalHTML) btn.innerHTML = originalHTML; }
    }
}

async function handleEmailScheduleToAll() {
    const btn = $('#btnEmailSchedule');
    if (btn) { 
        btn.disabled = true; 
        btn.textContent = 'Generating & Opening Email...'; 
    }

    try {
        const recipients = state.cantors
            .filter(c => c.email && c.email.trim().length > 0)
            .map(c => ({ name: c.name, email: c.email }));

        if (recipients.length === 0) throw new Error('No active cantors found.');

        // Ab heute (Pfarrei) bis zum Ende der Verfügbarkeitsplanung, wie beim Download
        const startDay = parishToday();
        const endDay = scheduleEndDay();

        const pdfBlob = await generateCantorPDFBlob(startDay, endDay, state.services, state.cantors);

        // Upload PDF to server and get URL (same pattern as Choir schedule)
        const pdfFileName = `Cantor-Schedule-${churchSlug()}.pdf`;
        const pdfBase64 = await blobToBase64(pdfBlob);
        const uploadResp = await fetch('/api/temp-pdf.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ pdfData: pdfBase64, fileName: pdfFileName })
        });
        if (!uploadResp.ok) throw new Error(`PDF upload failed: ${uploadResp.status}`);
        const { url: pdfUrl } = await uploadResp.json();

        const dateRangeStr = formatDayRange(startDay, endDay);

        // Get current user name
        const currentUser = state.cantors.find(c => c.id === state.currentUserId);
        const userName = currentUser?.name || 'Music Director';

        // Resolve template via context mapping
        const templateId = resolveTemplateId('schedule', 'schedule');

        // Email template from AppConfig
        const subjectTemplate = configService.get(`email_${templateId}_subject`);
        const bodyTemplate = configService.get(`email_${templateId}_body`);

        // Replace placeholders
        const replacements = {
            '{dateRange}': dateRangeStr,
            '{userName}': userName
        };

        const subject = replacePlaceholders(subjectTemplate, replacements);
        const htmlBody = replacePlaceholders(bodyTemplate, replacements);

        await showEmailModal({
            subject: subject,
            recipients: recipients,
            bodyText: htmlBody,
            webhookUrl: getKantorHookUrl(),
            customData: {
                StatusHook: 'schedule_email',
                pdfUrl: pdfUrl,
                dienstName: `Cantor-Schedule-${churchSlug()}`
            }
        });

    } catch (error) {
        logger.error('Email Schedule failed', error);
        notify.error(error.message);
    } finally {
        if (btn) { 
            btn.disabled = false; 
            btn.textContent = '📧 Email Schedule to All'; 
        }
    }
}

/**
 * „Download Schedule" fragt zuerst, WELCHER Plan heruntergeladen wird:
 *   • Cantor Schedule → PDF sofort (ab heute bis Ende der Verfügbarkeitsplanung)
 *   • Choir Schedule  → Monats-Dialog des Chorplan-Exports
 * Ersetzt die früheren zwei Knöpfe „Cantor Schedule" und „Choir Schedule".
 */
function openScheduleDownloadChooser() {
    let dlg = document.querySelector('#scheduleDownloadDialog');
    if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'scheduleDownloadDialog';
        dlg.className = 'email-draft-dialog';
        document.body.appendChild(dlg);
    }
    dlg.innerHTML = `
        <div class="email-modal-content" style="width: 440px;">
            <div class="email-modal-header">
                <h2>📄 Download Schedule</h2>
                <button type="button" class="email-close-btn" data-action="close">×</button>
            </div>
            <div class="email-modal-body">
                <p style="margin-bottom: 1rem; font-size: .9rem;">Which schedule would you like to download?</p>
                <div class="sched-mail-opt">
                    <label><input type="radio" name="schedDlKind" value="cantor" checked> <strong>Cantor Schedule</strong> — who sings when, until the end of the availability planning</label>
                </div>
                <div class="sched-mail-opt">
                    <label><input type="radio" name="schedDlKind" value="choir"> <strong>Choir Schedule</strong> — services by month, you pick the end month next</label>
                </div>
            </div>
            <div class="email-modal-footer">
                <button type="button" class="email-btn email-btn-cancel" data-action="close">Cancel</button>
                <button type="button" id="schedDlGo" class="email-btn email-btn-primary">Continue</button>
            </div>
        </div>`;
    dlg.querySelectorAll('[data-action="close"]').forEach(b => { b.onclick = () => dlg.close(); });
    dlg.querySelector('#schedDlGo').onclick = () => {
        const kind = dlg.querySelector('input[name="schedDlKind"]:checked')?.value;
        dlg.close();
        if (kind === 'choir') openChoirScheduleDialog(state.services, scheduleEndDay().slice(0, 7), state.choirMap);
        else handleDownloadCantorSchedule();
    };
    dlg.showModal();
}

async function handleDownloadCantorSchedule() {
    const btn = $('#btnDownloadSchedule');
    // innerHTML sichern, nicht textContent: der Knopf enthaelt ein SVG-Icon, das sonst verloren geht.
    const originalHTML = btn?.innerHTML;

    try {
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Generating PDF...';
        }

        // Ab heute (Pfarrei) bis zum Ende der Verfügbarkeitsplanung, kein Dialog
        const pdfBlob = await generateCantorPDFBlob(
            parishToday(),
            scheduleEndDay(),
            state.services,
            state.cantors
        );

        const url = window.URL.createObjectURL(pdfBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Cantor-Schedule-${churchSlug()}.pdf`;
        document.body.appendChild(a);
        a.click();
        
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
        notify.success('Download started');
    } catch (error) {
        logger.error('Download failed', error);
        notify.error('PDF Error: ' + error.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            if (originalHTML) btn.innerHTML = originalHTML;
        }
    }
}

// ============================================================
// SETUP
// ============================================================

function setupMonthYearPicker() {
    const monthSelect = $('#monthSelect');
    const yearSelect = $('#yearSelect');
    if (!monthSelect || !yearSelect) return;

    setupMonthYearOptions();

    monthSelect.addEventListener('change', () => { 
        state.month = parseInt(monthSelect.value); 
        syncSelectorsToState();
        syncShowPastToSelection();
        render(); 
    });

    // ‹ Monat › und Monatsauswahl
    $('#btnPrevMonth')?.addEventListener('click', () => goToMonth(state.month === 1 ? state.year - 1 : state.year, state.month === 1 ? 12 : state.month - 1));
    $('#btnNextMonth')?.addEventListener('click', () => goToMonth(state.month === 12 ? state.year + 1 : state.year, state.month === 12 ? 1 : state.month + 1));
    $('#btnMonthLabel')?.addEventListener('click', (e) => { e.stopPropagation(); toggleMonthPicker(); });
    $('#monthPicker')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const step = e.target.closest('[data-year-step]');
        if (step) { _pickerYear = (_pickerYear ?? state.year) + Number(step.dataset.yearStep); renderMonthPicker(); return; }
        const b = e.target.closest('[data-ym]');
        if (!b) return;
        const [y, m] = b.dataset.ym.split('-').map(Number);
        toggleMonthPicker(false);
        goToMonth(y, m);
    });
    // Schließen bei Klick daneben oder ESC — nur einmal pro Modul-Instanz registrieren
    if (!_monthPickerDocBound) {
        _monthPickerDocBound = true;
        document.addEventListener('click', (e) => { if (!e.target.closest?.('#monthNav')) toggleMonthPicker(false); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#monthPicker')?.hidden) toggleMonthPicker(false); });
    }
    syncSelectorsToState();
    yearSelect.addEventListener('change', () => { 
        state.year = parseInt(yearSelect.value); 
        syncShowPastToSelection();
        render(); 
    });

    syncShowPastToSelection();
}

/** Fills both selects for state.year/state.month (the shown year is always among the options). */
function setupMonthYearOptions() {
    const monthSelect = $('#monthSelect');
    const yearSelect = $('#yearSelect');
    if (!monthSelect || !yearSelect) return;

    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    monthSelect.innerHTML = months
        .map((m, i) => `<option value="${i + 1}" ${i + 1 === state.month ? 'selected' : ''}>${m}</option>`)
        .join('');

    const currentYear = parishNow().year;
    // Planung reicht bis zu zwei Jahre voraus; das angezeigte Jahr steht immer mit drin
    const years = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];
    if (!years.includes(state.year)) years.push(state.year);
    years.sort((x, y) => x - y);
    yearSelect.innerHTML = years
        .map(y => `<option value="${y}" ${y === state.year ? 'selected' : ''}>${y}</option>`)
        .join('');
}

function setupFilterButtons() {
    $$('.filter-btn[data-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
            $$('.filter-btn[data-filter]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.filter = btn.dataset.filter;
            render();
        });
    });
    $('#showPastEvents')?.addEventListener('change', (e) => { state.showPast = e.target.checked; render(); });
    // Meetings / Tag-Infos anlegen, „Mine" umschalten
    $('#btnAddMeeting')?.addEventListener('click', () => openMeetingDialog(null, { meId: String(authService.getUser()?.id ?? ''), onSaved: reloadCalendarEntries }));
    $('#btnAddEvent')?.addEventListener('click', () => openMeetingDialog(null, { kind: 'event', meId: String(authService.getUser()?.id ?? ''), onSaved: reloadCalendarEntries }));
    $('#btnAddDayInfo')?.addEventListener('click', () => openDayMarkerDialog(null, { onSaved: reloadCalendarEntries }));
    $('#btnOnlyMine')?.classList.toggle('active', state.onlyMine);   // Zustand überlebt Tab-Wechsel
    $$('.filter-btn[data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === state.filter));
    $('#btnOnlyMine')?.addEventListener('click', (e) => {
        state.onlyMine = !state.onlyMine;
        e.currentTarget.classList.toggle('active', state.onlyMine);
        render();
    });
    // Aufgaben-Leiste: Klick filtert (nochmal Klick oder „Show all" hebt auf); Sprung in anderen Monat
    $('#svcActionBar')?.addEventListener('click', (e) => {
        const jump = e.target.closest('[data-jump-month]');
        if (jump) {
            const [y, m] = jump.dataset.jumpMonth.split('-').map(Number);
            goToMonth(y, m);
            return;
        }
        const b = e.target.closest('[data-action-filter]');
        if (!b) return;
        state.actionFilter = state.actionFilter === b.dataset.actionFilter ? '' : b.dataset.actionFilter;
        render();
    });
}

function setupToolbarButtons() {
    $('#btnGenerate')?.addEventListener('click', handleGeneratePlan);

    $('#btnExtra')?.addEventListener('click', () => {
        // Datum im gerade betrachteten Monat vorbelegen: ist es der aktuelle Monat → heute,
        // sonst der 1. des angezeigten Monats (Kalender startet dort, spart Extra-Klicks).
        const now = parishNow();
        const viewingCurrentMonth = state.year === now.year && state.month === now.month;
        const defaultDate = viewingCurrentMonth ? now.day : ymdToString(state.year, state.month, 1);
        showAddServiceModal(state.serviceTypes, defaultDate);
    });


    
    $('#btnDownloadSchedule')?.addEventListener('click', openScheduleDownloadChooser);
    // „👁 Show“: Zeilenarten ein-/ausblenden (dauerhaft je Benutzer)
    $('#btnSvcShow')?.addEventListener('click', (e) => { e.stopPropagation(); toggleShowPopover(); });
    $('#svcShowPop')?.addEventListener('change', onShowKindChange);
    $('#svcShowPop')?.addEventListener('click', (e) => e.stopPropagation());
    if (!_showPopDocBound) {   // nur einmal pro Modul-Instanz (init läuft bei jedem Tab-Wechsel)
        _showPopDocBound = true;
        document.addEventListener('click', () => toggleShowPopover(false));
    }
    // Gesamtübersicht: alle Übersichtsblätter eines Zeitraums in einem PDF (modules/Services/OverviewPrint.js)
    $('#btnOverviewPdf')?.addEventListener('click', () => import('/modules/Services/OverviewPrint.js').then(m => m.openOverviewPrintDialog()));
    $('#btnEmailSchedule')?.addEventListener('click', openScheduleMailChooser);
}

/**
 * Setup View Toggle (Table / Calendar)
 */
function setupViewToggle() {
    // Fresh markup starts on the table: bring it in line with the view kept in state or named by the link
    $$('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === state.viewMode));
    updateViewVisibility();

    $$('.view-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const view = btn.dataset.view;
            if (view === state.viewMode) return;

            // Toggle active state
            $$('.view-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            state.viewMode = view;
            updateViewVisibility();
            render();
        });
    });
}

/**
 * Setup Admin View Toggle (simulate user view)
 */
function setupAdminViewToggle() {
    const toggle = $('#adminViewToggle');
    const checkbox = $('#simulateUserView');
    const select = $('#simulateUserSelect');

    if (!toggle || !checkbox) return;

    // Show toggle only for real admins
    if (state.isRealAdmin) {
        toggle.style.display = 'flex';
    }

    checkbox.addEventListener('change', () => {
        state.simulateUserView = checkbox.checked;
        state.isAdmin = state.isRealAdmin && !state.simulateUserView;
        // Auch Archiv-Werk-Modale (aus dem Dienst-Modal) schreibgeschützt zeigen
        authService.setUserViewSimulation(state.simulateUserView);

        if (select) {
            if (state.simulateUserView) {
                populateUserViewSelect();
                select.style.display = '';
            } else {
                select.style.display = 'none';
                select.value = '';
                state.simulatedUserId = null;
                // Restore real values
                state.currentUserId = state.realCurrentUserId;
                state.userChoirIds = [...state.realUserChoirIds];
            }
        }

        logger.info(`Services: simulateUserView=${state.simulateUserView}, effective isAdmin=${state.isAdmin}`);

        // Update visibility and re-render
        applyAdminVisibility();
        render();
    });

    if (select) {
        select.addEventListener('change', () => {
            state.simulatedUserId = select.value || null;
            recalcUserFilterForSimulation();
            render();
        });
    }
}

/**
 * Populate the user view select dropdown with non-admin active users
 */
function populateUserViewSelect() {
    const select = $('#simulateUserSelect');
    if (!select) return;

    // Keep the default option, remove old dynamic options
    select.innerHTML = '<option value="">– All Users –</option>';

    const users = (state.allUsers || [])
        .map(raw => {
            const u = raw.fields || raw;
            const id = String(u.BenutzerID || raw.id || u.id);
            const name = `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || 'Unknown';
            const isActive = u.Aktiv !== false;
            const isAdmin = u.Admin === true;
            return { id, name, isActive, isAdmin };
        })
        .filter(u => u.isActive && !u.isAdmin)
        .sort((a, b) => a.name.localeCompare(b.name));

    users.forEach(u => {
        const opt = document.createElement('option');
        opt.value = u.id;
        opt.textContent = u.name;
        select.appendChild(opt);
    });
}

/**
 * Recalculate userChoirIds and currentUserId for the simulated user
 */
function recalcUserFilterForSimulation() {
    if (state.simulatedUserId) {
        state.currentUserId = state.simulatedUserId;
        state.userChoirIds = state.choirMembersData
            .filter(m => {
                const f = m.fields || m;
                return String(f.BenutzerID) === state.simulatedUserId && f.Active !== false;
            })
            .map(m => String((m.fields || m).ChoirID));
        logger.info(`Services: Simulating user ${state.simulatedUserId}, choirIds=[${state.userChoirIds.join(',')}]`);
    } else {
        // "All Users" - generic user view with no choir memberships
        state.currentUserId = state.realCurrentUserId;
        state.userChoirIds = [];
        logger.info('Services: Simulating generic user (no choir memberships)');
    }
}

/**
 * Updates visibility of table vs calendar containers
 */
function updateViewVisibility() {
    const tableContainer = $('#tableViewContainer');
    const calendarContainer = $('#calendarViewContainer');

    if (state.viewMode === 'table') {
        if (tableContainer) tableContainer.style.display = '';
        if (calendarContainer) calendarContainer.style.display = 'none';
    } else {
        if (tableContainer) tableContainer.style.display = 'none';
        if (calendarContainer) calendarContainer.style.display = '';
    }
}

// ============================================================
// UI HELPERS
// ============================================================

function showLoadingState() {
    const tbody = $('#servicesTable tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="loading-state"><div class="spinner"></div>Loading services...</td></tr>`;
}

function showErrorState(message) {
    const tbody = $('#servicesTable tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="error-state">⚠️ ${escapeHtml(message)}</td></tr>`;
}

function checkOverflow() {
    $$('.feast-content').forEach(el => {
        el.classList.remove('is-truncated');
        if (el.scrollWidth > el.clientWidth) el.classList.add('is-truncated');
    });
}

// Nach dem Kantoren-Versand setzt ServiceMailHelper „Music sent" fuer alle Dienste des
// Wochenendes und meldet das hier — die Status-Spalte springt dadurch sofort um, ohne Neuladen.
window.addEventListener('dienste-status-updated', (e) => {
    const ids = (e.detail?.ids || []).map(String);
    const status = e.detail?.status || '';
    if (!ids.length || !status) return;
    let touched = false;
    for (const s of (state.services || [])) {
        if (ids.includes(String(s.id))) { s.status = status; touched = true; }
    }
    if (touched) render();
});

window.addEventListener('resize', () => {
    clearTimeout(window.resizeTimer);
    window.resizeTimer = setTimeout(checkOverflow, 200);
});

window.rerenderServices = (newRecord = null) => {
    const savedScroll = state._preModalScrollY;

    // ServiceChoirMap immer neu bauen (kann sich durch Modal-Saves geändert haben)
    state.serviceChoirMap = buildServiceChoirMap();

    if (newRecord) {
        logger.info('Services: Injecting optimistic record directly', newRecord);
        const mapped = mapServices([newRecord])[0];
        if (mapped) {
            state.services.push(mapped);
            state.services.sort((a, b) => (a.datum + a.uhrzeit).localeCompare(b.datum + b.uhrzeit));
            // Neue Hochzeit/Beerdigung/Quinceañera: gleich das Fenster dazu öffnen (Musik, Kantor,
            // Angehörige …), dafür die Liste in den Monat des Eintrags stellen, damit Schließen ihn zeigt.
            const openNow = PRIVATE_SERVICE_TYPES.includes(Number(mapped.typCode)) && state.isAdmin && mapped.datum;
            if (openNow) {
                const [y, m] = mapped.datum.split('-').map(Number);
                if (y !== state.year || m !== state.month) {
                    state.year = y;
                    state.month = m;
                    syncSelectorsToState();
                    syncShowPastToSelection();
                }
            }
            render();
            notify.success('Schedule updated locally');
            // Erst nach dem Schließen des Anlege-Dialogs (modalManager), sonst überlagern sich die Fenster
            if (openNow) setTimeout(() => openServiceModal(mapped), 150);
        }
    } else {
        // Aus Cache re-mappen statt vollem loadData() - verhindert Loading-Spinner + Scroll-Reset
        const cachedServices = dataService.get('Dienste');
        if (cachedServices) {
            state.services = mapServices(cachedServices);
            render();
        } else {
            loadData();
        }
    }

    // Scroll-Position wiederherstellen nach Modal-Close
    if (savedScroll != null) {
        state._preModalScrollY = null;
        requestAnimationFrame(() => window.scrollTo(0, savedScroll));
        setTimeout(() => window.scrollTo(0, savedScroll), 50);
    }
};

// Legacy support
window.rerenderKantoren = window.rerenderServices;