/**
 * /modale/UserEditForm.js
 *
 * EIN Benutzer-Formular für die ganze App. Bisher lag es nur in
 * modules/Settings/SettingsUsers.js; das Mitglieder-Fenster im Chor-Bereich
 * zeigte davon nur einen Ausschnitt (Rollen als Anzeige, Gruppen als Schalter).
 * Jetzt bauen beide Stellen dasselbe Formular aus diesem Modul — was hier
 * dazukommt, steht sofort an beiden Stellen.
 *
 * Aufbau: Karteireiter (Person · Rollen · Zugriff · Gruppen) statt einer langen
 * Rolle, damit das Ganze auch in einem Modal-Fenster ohne Scrollen lesbar ist.
 *
 * Benutzung:
 *   import { buildUserEditForm, mountUserEditForm } from '/modale/UserEditForm.js';
 *   root.innerHTML = buildUserEditForm(user, opts);
 *   const form = mountUserEditForm(root, user, opts);
 *   …
 *   const info = await form.save();     // PUT + Folgeänderungen + Cache
 *
 * `opts`:
 *   mode         'edit' (Vorgabe) | 'create' → neuer Benutzer: POST statt PUT, Dubletten-Prüfung,
 *                Gruppen-Sync erst nach erfolgreichem Anlegen
 *   voiceParts   Array  → Stimmlage-Auswahl im Reiter „Person" (VoiceID wird mitgespeichert)
 *   choirs       Array  → Reiter „Gruppen"
 *   memberships  Array  → ChoirMembers-Zeilen (alle, wird nach Benutzer gefiltert)
 *   readOnly     bool   → alles nur anzeigen (Nicht-Admins)
 *   passwordLink bool   → Knopf „Send password setup link" im Reiter „Person" (nur Admin, nur edit)
 *   users        Array  → bekannte Benutzer für die Dubletten-Prüfung (sonst dataService-Cache)
 *   payment      bool   → Reiter „Payment" (Zahlungsprofil, nur Admin, nur edit) — lädt beim Öffnen,
 *                         gespeichert wird mit save(), wenn sich dort etwas geändert hat
 *   initialTab   string → Reiter, der beim Öffnen aktiv ist (z. B. 'payment' aus Timesheets)
 *
 * save() liefert { message, fields, groupIds, id } — im create-Modus bei Abbruch/Validierung
 * stattdessen { ok: false, reason } (Meldung wurde dann schon angezeigt bzw. bewusst abgebrochen).
 * Schreibfehler werfen einen Error mit `userFacing = true` und lesbarer Meldung.
 *
 * WICHTIG — Datenquelle: die Modul-Zugriffsspalten (Dashboard, Services, Budget,
 * Archive, Payments, Availability, „Absences Choir", Schoolservice) fehlen im
 * ShareLink-Datensatz. Wer das Formular öffnet, muss den Benutzer vorher über
 * `loadFullUser(id)` frisch aus dem db-proxy holen, sonst stehen dort lauter
 * leere Häkchen und ein Speichern würde die Rechte löschen.
 */

import { escapeHtml, formatUsPhone } from '/src/core/utils.js';
import { parishToday, parishMonth, lastDayOfMonth } from '/src/core/parish-time.js';
import { choirMembershipFields } from '/src/core/payroll-rules.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { isSectionLeader, isKantor, isOrganist, isActive } from '/src/core/user-roles.js';
import { configService } from '/src/core/config-service.js';
import { FEE_DEFAULT_KEYS, feeAmount } from '/src/core/payroll-rules.js';
import { attachUsDateInput, formatUsDate, attachBirthdayInput } from '/src/core/us-datetime.js';
import { confirm } from '/src/core/confirmDialog.js';
import { parseCantorAvailability, serializeCantorAvailability } from '/src/core/cantor-availability.js';
import { loadPaymentProfile, renderPaymentFields, readPaymentFields, savePaymentProfile } from '/modale/PaymentProfileForm.js';
import { authService } from '/src/core/auth-service.js';
import { TABS } from '/src/core/tabs.js';
import { w9VaultHtml, mountW9Vault } from '/modale/W9Vault.js';

// ============================================================
// FELD-KATALOG — eine Liste, aus der Markup UND Speichern entstehen.
// Neue Rolle/Berechtigung: hier eintragen, sonst nirgends.
// ============================================================

/** [Datenbankspalte, Beschriftung] */
const ROLE_FIELDS = [
    ['Admin', 'Admin'],
    ['Kantor', 'Cantor'],
    ['Chor', 'Choir Member'],
    ['Section Leader', 'Section Leader'],
    ['Organist', 'Organist'],
    ['Pianist', 'Pianist'],
    ['Staff', 'Staff'],
    ['IsSubstitute', 'Substitute'],
];

export const ACCESS_GROUPS = [
    ['General', [
        ['Dashboard', 'Dashboard'],
        ['Services', 'Services'],
        ['Archive', 'Archive'],
        ['Todo', 'To-Do'],
        ['Schoolservice', 'School Mass'],
    ]],
    ['Choir', [
        ['Choir', 'Choir'],
        ['Absences Choir', 'Absences Choir'],
    ]],
    ['Administration', [
        ['Settings', 'Settings'],
        ['Budget', 'Budget'],
        ['Privat', 'Private'],
        ['Warmups', 'Warm-ups'],
        // Spalte heisst historisch `Complete` (frueheres Modul) — heute: Archiv bearbeiten
        ['Complete', 'Archive editing'],
        ['MusicEditor', 'Music Editor'],
        ['OrgChart', 'Org Chart'],
    ]],
];

/** Alle Zugriffsspalten flach (Reihenfolge wie im Formular). */
export const ACCESS_COLUMNS = ACCESS_GROUPS.flatMap(([, list]) => list.map(([c]) => c));

/*
 * MENÜ im Access-Reiter (05.11.2026): immer ALLE Menüpunkte aus src/core/tabs.js, damit neue Module
 * von selbst auftauchen. Hat ein Menüpunkt eine eigene Rechte-Spalte (ACCESS_COLUMNS), setzt der
 * Haken das Recht. Sonst wird er automatisch berechnet (Timesheets, Check Requests, Admin-/Superuser-
 * Menüs) — dann blendet der Haken ihn nur ein/aus (Benutzer.HiddenTabs, Migration 165); er erscheint
 * trotzdem nur, wenn die Bedingung erfüllt ist. Rechte-Spalten ohne Menüpunkt stehen unter „More rights".
 */
const MENU_GROUPS = [['home', 'Home'], ['liturgy', 'Liturgy'], ['planning', 'Planning'], ['more', 'More']];
const MENU_AUTO_NOTE = { '*': 'everyone', Admin: 'admins', Superuser: 'music director', Timesheets: 'timesheet pay' };
const tabPerms = (tab) => (Array.isArray(tab.permission) ? tab.permission : [tab.permission]);
/** Rechte-Spalte eines Menüpunkts oder null (= automatisch). */
const tabColumn = (tab) => tabPerms(tab).find(c => ACCESS_COLUMNS.includes(c)) || null;
const tabAutoNote = (tab) => tabPerms(tab).map(p => MENU_AUTO_NOTE[p]).find(Boolean) || 'automatic';
const EXTRA_RIGHTS = ACCESS_GROUPS.flatMap(([, list]) => list).filter(([c]) => !TABS.some(t => tabColumn(t) === c));
/** Benutzer.HiddenTabs (Never) / ForcedTabs (Always) → Liste der Tab-Keys. */
const parseHiddenTabs = (v) => String(v || '').split(',').map(k => k.trim()).filter(Boolean);
/** Menüs, die sich per „Always" erzwingen lassen (Server beachtet ForcedTabs nur dort, 08.11.2026). */
const FORCEABLE_TABS = new Set(['Timesheets']);

/**
 * Rollen-Vorlagen (Rechteverwaltung, 04.10.2026): welche Zugriffsspalten eine Person dieser Rolle
 * bekommt, ob sie Admin ist und welche Ausnahmen (Benutzer.Restrictions, api/user-restrictions.php)
 * dazugehören. Eine Vorlage setzt genau diese Spalten und nimmt alle übrigen Zugriffe weg; Admin
 * wird nur gesetzt bzw. genommen, wenn die Vorlage es festlegt (`admin`). Die Rolle selbst steht
 * in Benutzer.AccessRole (Anzeige + Vorauswahl). Ohne Admin bedeutet ein Modul: nur ansehen.
 *   noDeleteOrgan → noDeleteCategories = alle Archiv-Kategorien, deren Name mit „Organ" beginnt
 */
const ALL_MODULES_BUT_PRIVATE = ['Dashboard', 'Services', 'Archive', 'Todo', 'Schoolservice', 'Choir', 'Absences Choir',
    'Settings', 'Budget', 'Warmups', 'Complete', 'MusicEditor', 'OrgChart'];
export const ROLE_PRESETS = [
    ['assistant', 'Assistant', ALL_MODULES_BUT_PRIVATE,
        { admin: true, restrictions: { noDeleteOrgan: true, noApproveCheckRequests: true, noManageUsers: true } },
        'Everything like an admin — but no deleting organ pieces, no approving check requests, no changing access rights'],
    ['officeadmin', 'Office Admin', ['Dashboard', 'Services', 'Choir', 'Archive', 'Todo', 'OrgChart'], { admin: false },
        'Views all services, Choirs, Archive, To-Do and Org Chart; submits check requests'],
    ['bulletin', 'Bulletin', ['Dashboard', 'Services'], { admin: false, restrictions: { noEmail: true, noAi: true } },
        'Views Services and uses “Download All” for the bulletin — no emails, no AI'],
    ['cantor', 'Cantor', ['Dashboard', 'Services']],
    ['sectionleader', 'Section Leader', ['Dashboard', 'Services']],
    ['office', 'Office', ['Dashboard', 'Services']],
    ['choir', 'Choir member', []],
    // Kontakt (21.10.2026): nur Adressbuch — kein Login, kein Passwort-Link (login.php, user-invite.php …)
    ['contact', 'Contact (no login)', [], { admin: false },
        'Only a contact (name, email, phone) — cannot sign in and gets no invite or password link'],
];

/** Label einer Rolle (Benutzer.AccessRole) oder ''. */
export function accessRoleLabel(key) {
    return ROLE_PRESETS.find(([k]) => k === key)?.[1] || '';
}

/** Archiv-Kategorien laden ({id, name}) — für „Darf nicht löschen in …". */
export async function loadArchiveCategories() {
    try {
        const raw = await dataService.load('Category');
        return (raw || []).map(c => (c.fields ? { id: c.id, ...c.fields } : c))
            .map(c => ({ id: Number(c.id), name: String(c.Category || '').trim() }))
            .filter(c => c.id > 0 && c.name)
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
        logger.warn('[UserEditForm] categories', e);
        return [];
    }
}

/**
 * Vorlage → Felder für Benutzer: Zugriffsspalten (genau diese), Admin (wenn festgelegt), AccessRole,
 * Restrictions (JSON oder null). `categories` aus loadArchiveCategories() für noDeleteOrgan.
 */
export function presetFields(key, categories = []) {
    const def = ROLE_PRESETS.find(([k]) => k === key);
    if (!def) return null;
    const [, , modules, extra = {}] = def;
    const allowed = new Set(modules);
    const fields = {};
    for (const col of ACCESS_COLUMNS) fields[col] = allowed.has(col);
    if (typeof extra.admin === 'boolean') fields.Admin = extra.admin;
    fields.AccessRole = key;
    const r = extra.restrictions;
    fields.Restrictions = r ? JSON.stringify({
        noDeleteCategories: r.noDeleteOrgan ? categories.filter(c => /^organ\b/i.test(c.name)).map(c => c.id) : [],
        noApproveCheckRequests: !!r.noApproveCheckRequests,
        noManageUsers: !!r.noManageUsers,
        noDeleteServices: !!r.noDeleteServices,
        noEmail: !!r.noEmail,
        noAi: !!r.noAi,
    }) : null;
    return fields;
}

/** Benutzer.Restrictions (JSON-Text) → Objekt. */
function parseRestrictions(raw) {
    let d = {};
    try { d = typeof raw === 'string' ? (JSON.parse(raw || '{}') || {}) : (raw || {}); } catch { d = {}; }
    return {
        noDeleteCategories: (d.noDeleteCategories || []).map(Number).filter(n => n > 0),
        noApproveCheckRequests: !!d.noApproveCheckRequests,
        noManageUsers: !!d.noManageUsers,
        noDeleteServices: !!d.noDeleteServices,
        noEmail: !!d.noEmail,
        noAi: !!d.noAi,
    };
}

/** Kurzbeschreibung der Ausnahmen für Listen („no organ deletes · no approvals"). */
export function restrictionSummary(raw, categories = []) {
    const r = parseRestrictions(raw);
    const parts = [];
    if (r.noDeleteCategories.length) {
        const names = r.noDeleteCategories.map(id => categories.find(c => c.id === id)?.name).filter(Boolean);
        parts.push(names.length && names.every(n => /^organ/i.test(n)) ? 'no organ deletes' : `no deletes in ${r.noDeleteCategories.length} categor${r.noDeleteCategories.length === 1 ? 'y' : 'ies'}`);
    }
    if (r.noApproveCheckRequests) parts.push('no check-request approval');
    if (r.noManageUsers) parts.push('no access rights');
    if (r.noDeleteServices) parts.push('no service deletes');
    if (r.noEmail) parts.push('no emails');
    if (r.noAi) parts.push('no AI');
    return parts.join(' · ');
}

/**
 * Rolle ⇄ Gruppe. Links die Spalte auf `Benutzer`, rechts der Name der Gruppe in
 * `Choirs` (klein geschrieben, verglichen wird ohne Gross-/Kleinschreibung).
 *
 * Beim Speichern werden BEIDE Richtungen abgeglichen: Rolle gesetzt → rein in die
 * Gruppe, Gruppe abgewaehlt → Rolle weg. Weichen beide Seiten voneinander ab, ohne
 * dass etwas geaendert wurde, gewinnt die gesetzte Seite — so heilt ein Speichern
 * auch Altbestaende, die auseinandergelaufen sind.
 *
 * Warum das zaehlt: Payments rechnet ausserhalb der Chorsaison nur Dienste ab, denen
 * eine Gruppe zugeordnet ist, in der die Person aktives Mitglied ist. Ohne die
 * Mitgliedschaft fehlen einem Section Leader dann die Zeilen.
 */
const ROLE_GROUP_SYNC = [
    ['Kantor', 'cantors'],
    ['Section Leader', 'section leaders'],
];

/**
 * Section Leader sind immer auch Chormitglieder: Rolle „Choir" (Benutzer.Chor) und — wenn die
 * Rolle neu gesetzt wird — Mitglied dieser Gruppe. Umgekehrt nimmt das Wegnehmen der
 * Section-Leader-Rolle NICHT aus dem Chor.
 */
export const SECTION_LEADER_CHOIR = 'church choir';

/** Beschriftung der Rolle fuer Meldungen. */
const roleLabel = (column) => (ROLE_FIELDS.find(([c]) => c === column) || [, column])[1];

/** Textfelder im Reiter „Person": [Spalte, Beschriftung, Typ] */
const TEXT_FIELDS = [
    ['Vorname', 'First Name', 'text'],
    ['Nachname', 'Last Name', 'text'],
    ['Email', 'Email', 'email'],
    ['GoogleEmail', 'Google account (if not the email above)', 'email'],   // „Sign in with Google“, api/google-signin.php
    ['Address', 'Address', 'text'],
    ['FamilyEmail', 'Family / CC email (gets a copy of every email)', 'email'],   // z. B. Eltern des Choir Scholars
];

/** Eine Zeile „Busy times“ (Kantoren-Verfügbarkeit): Wochentage + von/bis. */
const BUSY_DAYS = [[1, 'M'], [2, 'T'], [3, 'W'], [4, 'T'], [5, 'F'], [6, 'S'], [0, 'S']];
const BUSY_DAY_TITLES = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday' };
function busyRow(b = { days: [], from: '', to: '' }, ro = false) {
    const dis = ro ? ' disabled' : '';
    return `<div class="uef-busy-row">
        <span class="uef-busy-days">${BUSY_DAYS.map(([d, l]) => `<label class="uef-busy-day" title="${BUSY_DAY_TITLES[d]}"><input type="checkbox" value="${d}"${b.days.includes(d) ? ' checked' : ''}${dis}><span>${l}</span></label>`).join('')}</span>
        <input type="time" class="uef-input uef-busy-from" value="${escapeHtml(b.from)}"${dis} aria-label="From">
        <span>–</span>
        <input type="time" class="uef-input uef-busy-to" value="${escapeHtml(b.to)}"${dis} aria-label="To">
        ${ro ? '' : '<button type="button" class="uef-busy-del" title="Remove">×</button>'}
    </div>`;
}

/** Spalte → sichere DOM-Id (die Spalte „Absences Choir" hat ein Leerzeichen). */
const idFor = (column) => 'uef_' + String(column).replace(/[^A-Za-z0-9]/g, '_');

/** tinyint/Text/Boolean aus der DB → echtes Boolean. */
function asBool(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0 || v == null) return false;
    const s = String(v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes' || s === 'ja';
}

/** Leeres Honorarfeld bleibt null — 0 würde „umsonst" statt „nicht hinterlegt" heißen. */
function feeOrNull(v) {
    const s = String(v ?? '').trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

const feeValue = (v) => (v === null || v === undefined || v === '') ? '' : String(v);

/** Rollen mit Payroll (Honorarfelder sichtbar): Section Leader, Kantor, Organist. */
const PAYROLL_ROLE_FIELDS = [['Section Leader', 'sectionLeader', 'Section leader'], ['Kantor', 'cantor', 'Cantor'], ['Organist', 'organist', 'Organist']];

/** „Section leader $70 · Cantor $60" — Standard-Honorare aus Settings → General → Payroll. */
function defaultFeesText(kind) {
    const parts = PAYROLL_ROLE_FIELDS.map(([, role, label]) => {
        const key = FEE_DEFAULT_KEYS[role][kind];
        const n = key ? feeAmount(configService.get(key, '')) : null;
        return n === null ? null : `${label} $${n}`;
    }).filter(Boolean);
    return parts.length ? parts.join(' · ') : 'none set';
}

/** Letzter Tag des laufenden Monats der Pfarrei als ISO — Vorgabe-Stichtag beim Deaktivieren. */
function endOfCurrentMonthISO() {
    return lastDayOfMonth(parishMonth());
}

/**
 * Gültigkeit des Einladungslinks als Satzteil („valid for 7 days"). Die Zahl kommt vom Server
 * (api/user-invite-config.php → index.php → window.appSettings), damit sie nicht doppelt gepflegt wird.
 */
function inviteValidityText() {
    const days = Number(window.appSettings?.inviteValidityDays);
    if (!Number.isInteger(days) || days < 1) return 'valid for a limited time';
    return `valid for ${days} ${days === 1 ? 'day' : 'days'}`;
}

/** Lesbare Meldung zu einem HTTP-Status des db-proxy. */
export function httpErrorMessage(status) {
    if (status === 401) return 'Your session has expired. Please sign in again.';
    if (status === 403) return 'Not allowed.';
    if (status === 429) return 'Too many requests. Please wait a minute and try again.';
    return `Server error (${status || 'network'}).`;
}

/** Abgelehnter Benutzer-Write als Fehler fürs UI. 409 (E-Mail schon vergeben) und 403 (Admin-Ausnahme,
 *  z. B. „Only the music director can change access rights") bringen eine eigene Meldung mit. */
async function rejectedWriteError(res, prefix) {
    if (res.status === 409 || res.status === 403) {
        const data = await res.json().catch(() => ({}));
        if (data.error) return userFacingError(data.error);
    }
    return userFacingError(`${prefix} ${httpErrorMessage(res.status)}`);
}

/** Error, dessen Text so im UI stehen darf (showModal zeigt err.message bei userFacing). */
function userFacingError(message) {
    const err = new Error(message);
    err.userFacing = true;
    return err;
}

const norm = (v) => String(v ?? '').trim().toLowerCase();

/**
 * Mögliche Dubletten zu neuen Benutzerdaten finden: gleiche E-Mail ODER gleicher Vor- + Nachname.
 * @returns {{ byEmail: object|null, byName: object|null }}
 */
export function findDuplicateUsers(fields, users, excludeId = null) {
    const list = (users || []).map(u => u.fields ? { id: u.id, ...u.fields } : u)
        .filter(u => excludeId == null || String(u.id ?? u.BenutzerID) !== String(excludeId));
    const email = norm(fields.Email);
    const first = norm(fields.Vorname);
    const last = norm(fields.Nachname);
    return {
        byEmail: email ? (list.find(u => norm(u.Email) === email) || null) : null,
        byName: (first && last) ? (list.find(u => norm(u.Vorname) === first && norm(u.Nachname) === last) || null) : null,
    };
}

const displayName = (u) => `${u.Vorname || ''} ${u.Nachname || ''}`.trim() || u.Email || 'Unknown';

/** Meldung zu `findDuplicateUsers(...).byEmail` — gleicher Wortlaut wie api/benutzer-email-lib.php. */
export function emailInUseMessage(other) {
    return `The email address ${String(other.Email || '').trim()} is already used by another account (${displayName(other)}${isActive(other) ? '' : ', inactive'}).`;
}

// ============================================================
// DATEN LADEN
// ============================================================

/**
 * Vollen Benutzer-Datensatz holen. Muss über den db-proxy laufen, nicht über
 * den ShareLink-Cache: dort fehlen die Modul-Zugriffsspalten (siehe Kopf).
 * @returns {Promise<object|null>} flaches Objekt inkl. `id`
 */
export async function loadFullUser(userId) {
    try {
        const res = await fetch(`/api/db-proxy.php?table=Benutzer&id=${encodeURIComponent(userId)}`, {
            credentials: 'include'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rec = await res.json();
        return { id: rec.id ?? userId, ...(rec.fields || rec) };
    } catch (err) {
        logger.error('[UserEditForm] Could not load the user record', err);
        return null;
    }
}

// ============================================================
// MARKUP
// ============================================================

/** Instrumente (Benutzer.Instruments, Migration 167) — gleiche Namen wie api/instruments-lib.php */
const INSTRUMENTS = ['Violin', 'Viola', 'Cello', 'Double Bass', 'Bass', 'Guitar', 'Flute', 'Oboe', 'Clarinet', 'Bassoon',
    'Saxophone', 'Trumpet', 'Trombone', 'Horn', 'Tuba', 'Timpani', 'Percussion', 'Drums', 'Harp', 'Handbells', 'Piano', 'Organ',
    'Keyboard', 'Bagpipes'];
const parseInstruments = (raw) => String(raw || '').split(',').map(s => s.trim()).filter(Boolean);

function instrumentsBlock(user, ro) {
    const have = parseInstruments(user.Instruments);
    const other = have.filter(i => !INSTRUMENTS.includes(i)).join(', ');
    return `
            <div class="uef-sep"></div>
            <div class="uef-block">
                <span class="uef-block-title">Instruments</span>
                <div class="uef-pills">${INSTRUMENTS.map(i => `
                    <label class="uef-pill"><input type="checkbox" data-uef-instr="${escapeHtml(i)}" ${have.includes(i) ? 'checked' : ''}${ro ? ' disabled' : ''}><span>${escapeHtml(i)}</span></label>`).join('')}
                </div>
                <div class="uef-field" style="margin-top:8px;max-width:360px">
                    <label class="uef-label" for="uef_InstrumentsOther">Other instruments</label>
                    <input type="text" class="uef-input" id="uef_InstrumentsOther" value="${escapeHtml(other)}" placeholder="e.g. Recorder, Mandolin"${ro ? ' disabled' : ''}>
                </div>
                <small class="uef-hint">Suggested when you add this person as an additional musician in attendance.</small>
            </div>`;
}

function pill(column, label, checked, readOnly) {
    return `
        <label class="uef-pill">
            <input type="checkbox" id="${idFor(column)}" data-uef-field="${escapeHtml(column)}"
                   ${checked ? 'checked' : ''}${readOnly ? ' disabled' : ''}>
            <span>${escapeHtml(label)}</span>
        </label>`;
}

function textField(column, label, type, value, readOnly) {
    return `
        <div class="uef-field">
            <label class="uef-label" for="${idFor(column)}">${escapeHtml(label)}</label>
            <input type="${type}" class="uef-input" id="${idFor(column)}"
                   value="${escapeHtml(value ?? '')}"${readOnly ? ' disabled' : ''}>
        </div>`;
}

/**
 * Formular-HTML bauen.
 * @param {object} user  voller Benutzer-Datensatz (siehe loadFullUser)
 * @param {object} opts  { voiceParts, choirs, memberships, readOnly }
 */
export function buildUserEditForm(user = {}, opts = {}) {
    const ro = !!opts.readOnly;
    const creating = opts.mode === 'create';
    const voiceParts = opts.voiceParts || null;
    const choirs = opts.choirs || null;
    const myGroups = new Set((opts.memberships || [])
        .filter(m => String(m.BenutzerID) === String(user.id ?? user.BenutzerID))
        .filter(m => m.Active !== false && m.Active !== 'false' && m.Active !== 0 && m.Active !== '0')
        .map(m => String(m.ChoirID)));

    const active = isActive(user);
    // Rechte (Admin, Module, Rolle, Ausnahmen) ändert nur, wer Admin ohne die Ausnahme „keine Rechte vergeben" ist
    const rightsRO = ro || !authService.canManageRights();
    const restr = parseRestrictions(user.Restrictions);
    const hiddenTabs = new Set(parseHiddenTabs(user.HiddenTabs));
    const forcedTabs = new Set(parseHiddenTabs(user.ForcedTabs));
    const sl = isSectionLeader(user);
    const paid = sl || isKantor(user) || isOrganist(user);
    const ca = parseCantorAvailability(user.CantorAvailability);

    /** Ein Textfeld aus TEXT_FIELDS rendern — die Reihenfolge im Markup bestimmt das Layout,
     *  der Katalog bleibt die Quelle fuers Einsammeln. */
    const text = (column) => {
        const def = TEXT_FIELDS.find(([c]) => c === column);
        return def ? textField(def[0], def[1], def[2], user[def[0]], ro) : '';
    };

    const voiceField = voiceParts ? `
        <div class="uef-field">
            <label class="uef-label" for="uef_VoiceID">Voice</label>
            <select class="uef-input" id="uef_VoiceID"${ro ? ' disabled' : ''}>
                <option value="">– none –</option>
                ${voiceParts.map(v => {
                    const label = v.Voice || v.Name || v.VoicePart || v.Bezeichnung || 'Voice';
                    const on = String(user.VoiceID ?? '') === String(v.id);
                    return `<option value="${escapeHtml(String(v.id))}"${on ? ' selected' : ''}>${escapeHtml(label)}</option>`;
                }).join('')}
            </select>
        </div>` : '';

    const tabs = [
        ['person', 'Person'],
        ['roles', 'Roles'],
        ['access', 'Access'],
    ];
    if (choirs) tabs.push(['groups', 'Groups']);
    const withPayment = !!opts.payment && !ro && !creating;
    if (withPayment) tabs.push(['payment', 'Payment']);

    // Passwort-Link: nur beim Bearbeiten, nur mit E-Mail und aktivem Benutzer (der Server
    // verschickt an inaktive Konten bewusst nichts und meldet trotzdem Erfolg).
    const canLink = !!(user.Email && active);
    const passwordBlock = (opts.passwordLink && !ro && !creating) ? `
            <div class="uef-sep"></div>
            <div class="uef-block">
                <span class="uef-block-title">Sign-in</span>
                <button type="button" class="uef-link-btn" data-uef-password-link${canLink ? '' : ' disabled'}>
                    Send password setup link
                </button>
                <small class="uef-hint">${canLink
                    ? `Emails a link to ${escapeHtml(user.Email)}. The person chooses their own password; the link is ${inviteValidityText()}.`
                    : 'Needs an email address and an active account.'}</small>
            </div>` : '';

    return `
    <div class="uef" data-uef-root>
        <div class="uef-tabs" role="tablist">
            ${tabs.map(([key, label], i) => `
                <button type="button" class="uef-tab${i === 0 ? ' active' : ''}" data-uef-tab="${key}"
                        role="tab" aria-selected="${i === 0}">${escapeHtml(label)}</button>`).join('')}
        </div>

        <!-- ---------------- Person ---------------- -->
        <section class="uef-panel active" data-uef-panel="person">
            <div class="uef-grid">
                ${text('Vorname')}${text('Nachname')}
                ${text('Email')}
                <div class="uef-field">
                    <label class="uef-label" for="uef_Geburtstag">Birthday</label>
                    <input type="text" class="uef-input" id="uef_Geburtstag"
                           data-initial="${escapeHtml(user.Geburtstag || '')}"${ro ? ' disabled' : ''}>
                </div>
                <div class="uef-field">
                    <label class="uef-label" for="uef_Phone">Phone</label>
                    <input type="tel" class="uef-input" id="uef_Phone"
                           value="${escapeHtml(formatUsPhone(user.Phone || ''))}"${ro ? ' disabled' : ''}>
                </div>
                ${text('Address')}${voiceField}
                ${text('FamilyEmail')}${text('GoogleEmail')}
                <div class="uef-field">
                    <label class="uef-label">Sending emails</label>
                    <div class="uef-pills">${pill('SendViaStandardAccount', 'May send via the standard account', asBool(user.SendViaStandardAccount), ro)}</div>
                </div>
            </div>
            <small class="uef-hint">Without their own Google account, emails this person writes go out from the
                standard account as “Name via …”; replies come to their email above. A connected Google account always wins.</small>

            <div class="uef-sep"></div>

            <div class="uef-block">
                <span class="uef-block-title">Status</span>
                <div class="uef-grid">
                    <div class="uef-field">
                        <label class="uef-label">Membership</label>
                        <div class="uef-pills">${pill('Aktiv', 'Active member', active, ro)}</div>
                    </div>
                    ${creating ? '' : `
                    <div class="uef-field">
                        <label class="uef-label" for="uef_AktivBis">Last active day</label>
                        <input type="text" class="uef-input" id="uef_AktivBis"
                               data-initial="${escapeHtml(user.AktivBis || '')}"${ro ? ' disabled' : ''}>
                    </div>`}
                </div>
                ${creating ? '' : `
                <small class="uef-hint">Date set and <b>still active</b>: stays in every choir and keeps
                    getting group emails until that day, then the nightly job takes over.
                    <b>Active member</b> unchecked: inactive at once and out of all choirs.
                    Services and statements up to the cutoff date are kept either way.</small>`}
            </div>
            ${authService.isAdmin?.() ? `
            <div class="uef-sep"></div>
            <div class="uef-block">
                <span class="uef-block-title">Payment paperwork <small class="uef-notes-tag">admins only</small></span>
                <div class="uef-pills">
                    <label class="uef-pill"><input type="checkbox" id="uef_W9OnFile" ${Number(user.W9OnFile) ? 'checked' : ''}${ro ? ' disabled' : ''}><span>W-9 on file</span></label>
                </div>
                <small class="uef-hint">Needed before a check request can be paid. Shown in the ensemble list in attendance.</small>
                ${creating ? '' : w9VaultHtml()}
            </div>
            <div class="uef-sep"></div>
            <div class="uef-block">
                <span class="uef-block-title">Notes <small class="uef-notes-tag">admins only</small></span>
                <textarea class="uef-input uef-notes" id="uef_AdminNotes" rows="3"
                          placeholder="e.g. spelling of the name or email not confirmed yet"${ro ? ' disabled' : ''}>${escapeHtml(user.AdminNotes || '')}</textarea>
            </div>` : ''}
            ${instrumentsBlock(user, ro)}
            ${passwordBlock}
        </section>

        <!-- ---------------- Roles ---------------- -->
        <section class="uef-panel" data-uef-panel="roles">
            <div class="uef-block">
                <span class="uef-block-title">Roles</span>
                <div class="uef-pills">${ROLE_FIELDS.map(([c, l]) => pill(c, l, asBool(c === 'Section Leader' ? sl : user[c]), ro || (c === 'Admin' && rightsRO))).join('')}</div>
            </div>

            <div class="uef-block" id="uefPayrollBlock"${paid ? '' : ' hidden'}>
                <span class="uef-block-title">Payroll</span>
                <div class="uef-grid">
                    <div class="uef-field">
                        <label class="uef-label" for="uef_FeeService">Service fee (USD)</label>
                        <input type="number" min="0" step="1" class="uef-input" id="uef_FeeService" placeholder="Default"
                               value="${escapeHtml(feeValue(user.FeeService))}"${ro ? ' disabled' : ''}>
                        <small class="uef-hint">Default: ${escapeHtml(defaultFeesText('service'))}</small>
                    </div>
                    <div class="uef-field">
                        <label class="uef-label" for="uef_FeeRehearsal">Rehearsal fee (USD)</label>
                        <input type="number" min="0" step="1" class="uef-input" id="uef_FeeRehearsal" placeholder="Default"
                               value="${escapeHtml(feeValue(user.FeeRehearsal))}"${ro ? ' disabled' : ''}>
                        <small class="uef-hint">Default: ${escapeHtml(defaultFeesText('rehearsal'))}</small>
                    </div>
                </div>
                <small class="uef-hint">Leave empty to use the role's default fee (Settings &rarr; General &rarr; Payroll).
                    A fee entered here applies to every role this person is paid for. Enter <b>0</b> for someone who is not paid.
                    Staff members are not paid through payroll.</small>
            </div>

            <div class="uef-block" id="uefCantorAvail"${asBool(user.Kantor) ? '' : ' hidden'}>
                <span class="uef-block-title">Cantor availability</span>
                <div class="uef-grid">
                    <div class="uef-field">
                        <label class="uef-label" for="uef_caWeddings">Weddings</label>
                        <select class="uef-input" id="uef_caWeddings"${ro ? ' disabled' : ''}>
                            <option value="1" ${ca.weddings ? 'selected' : ''}>Yes</option><option value="0" ${ca.weddings ? '' : 'selected'}>No — don't ask</option></select>
                    </div>
                    <div class="uef-field">
                        <label class="uef-label" for="uef_caFunerals">Funerals</label>
                        <select class="uef-input" id="uef_caFunerals"${ro ? ' disabled' : ''}>
                            <option value="1" ${ca.funerals ? 'selected' : ''}>Yes</option><option value="0" ${ca.funerals ? '' : 'selected'}>No — don't ask</option></select>
                    </div>
                    <div class="uef-field">
                        <label class="uef-label" for="uef_caMasses">Masses</label>
                        <select class="uef-input" id="uef_caMasses"${ro ? ' disabled' : ''}>
                            <option value="all" ${ca.masses === 'all' ? 'selected' : ''}>All masses</option>
                            <option value="evening" ${ca.masses === 'evening' ? 'selected' : ''}>Evening masses only (from 4 pm)</option>
                            <option value="none" ${ca.masses === 'none' ? 'selected' : ''}>No masses</option></select>
                    </div>
                    <div class="uef-field">
                        <label class="uef-label" for="uef_caNote">Note</label>
                        <input type="text" class="uef-input" id="uef_caNote" maxlength="200" placeholder="e.g. currently only Sunday 5 pm" value="${escapeHtml(ca.note)}"${ro ? ' disabled' : ''}>
                    </div>
                </div>
                <div class="uef-field uef-field-wide">
                    <span class="uef-label">Busy times (e.g. teaching) — not shown in 📞 requests then</span>
                    <div class="uef-busy-list" id="uefBusyList">${ca.busy.map(b => busyRow(b, ro)).join('')}</div>
                    ${ro ? '' : '<button type="button" class="uef-busy-add" id="uefBusyAdd">+ Add busy time</button>'}
                </div>
                <small class="uef-hint">Services lists this person under “Not available” for services that don't fit, and the 📞 request window greys them out.</small>
            </div>
        </section>

        <!-- ---------------- Access ---------------- -->
        <section class="uef-panel" data-uef-panel="access">
            <div class="uef-block">
                <span class="uef-block-title">Access role</span>
                <div class="uef-field uef-field-wide">
                    <select class="uef-input" id="uef_AccessRole"${rightsRO ? ' disabled' : ''}>
                        <option value="">Custom</option>
                        ${ROLE_PRESETS.map(([k, l]) => `<option value="${escapeHtml(k)}" ${user.AccessRole === k ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
                    </select>
                </div>
                <small class="uef-hint" id="uefRoleHint">${escapeHtml(ROLE_PRESETS.find(([k]) => k === user.AccessRole)?.[4] || 'Choosing a role sets the modules below (and Admin and limits, where the role defines them). Without Admin, a module can only be viewed.')}</small>
                ${rightsRO && !ro ? '<small class="uef-hint">Only the music director can change access rights.</small>' : ''}
            </div>
            ${MENU_GROUPS.map(([g, title]) => {
                const list = TABS.filter(t => t.group === g);
                return list.length ? `
                <div class="uef-block">
                    <span class="uef-block-title">Menu · ${escapeHtml(title)}</span>
                    <div class="uef-pills">${list.filter(t => tabColumn(t)).map(t => {
                        const col = tabColumn(t);
                        return pill(col, t.label, asBool(user[col]) && !hiddenTabs.has(t.key), ro || rightsRO);
                    }).join('')}</div>
                    ${list.filter(t => !tabColumn(t)).map(t => {
                        // Automatische Menüs (08.11.2026): Auto / Always / Never, daneben das Ergebnis für diese Person mit Grund
                        const mode = hiddenTabs.has(t.key) ? 'never' : forcedTabs.has(t.key) ? 'always' : 'auto';
                        return `
                    <div class="uef-auto" data-uef-menu-perm="${escapeHtml(tabPerms(t).join(','))}">
                        <span class="uef-auto-name">${escapeHtml(t.label)}</span>
                        <select class="uef-input uef-auto-sel" data-uef-menu="${escapeHtml(t.key)}" aria-label="${escapeHtml(t.label)}"${ro || rightsRO ? ' disabled' : ''}>
                            <option value="auto"${mode === 'auto' ? ' selected' : ''}>Auto</option>
                            ${FORCEABLE_TABS.has(t.key) ? `<option value="always"${mode === 'always' ? ' selected' : ''}>Always</option>` : ''}
                            <option value="never"${mode === 'never' ? ' selected' : ''}>Never</option>
                        </select>
                        <span class="uef-auto-why" data-uef-why>…</span>
                    </div>`;
                    }).join('')}
                </div>` : '';
            }).join('')}
            <small class="uef-hint" style="display:block;margin:6px 0 14px">Menus with Auto/Always/Never appear by a rule (shown on the right for this person). Never hides the menu, Always shows it regardless of the rule.</small>
            ${EXTRA_RIGHTS.length ? `
                <div class="uef-block">
                    <span class="uef-block-title">More rights</span>
                    <div class="uef-pills">${EXTRA_RIGHTS.map(([c, l]) => pill(c, l, asBool(user[c]), ro || rightsRO)).join('')}</div>
                </div>` : ''}
            <div class="uef-block" id="uefLimits"${asBool(user.Admin) ? '' : ' hidden'}>
                <span class="uef-block-title">Admin limits</span>
                <div class="uef-pills">
                    ${pill('limitApprove', 'May not approve check requests', restr.noApproveCheckRequests, rightsRO)}
                    ${pill('limitUsers', 'May not change access rights', restr.noManageUsers, rightsRO)}
                    ${pill('limitSvcDelete', 'May not delete services', restr.noDeleteServices, rightsRO)}
                </div>
                <span class="uef-label" style="margin-top:8px">May not delete pieces in</span>
                <div class="uef-pills" id="uefLimitCats" data-selected="${escapeHtml(restr.noDeleteCategories.join(','))}"><span class="uef-empty">Loading…</span></div>
                <small class="uef-hint">An admin with limits can do everything else. Only the music director can set limits.</small>
            </div>
            <div class="uef-block">
                <span class="uef-block-title">Limits</span>
                <div class="uef-pills">
                    ${pill('limitEmail', 'May not send emails', restr.noEmail, rightsRO)}
                    ${pill('limitAi', 'May not use AI', restr.noAi, rightsRO)}
                </div>
            </div>
        </section>

        <!-- ---------------- Groups ---------------- -->
        ${choirs ? `
        <section class="uef-panel" data-uef-panel="groups">
            <div class="uef-block">
                <span class="uef-block-title">Choirs &amp; Groups</span>
                <div class="uef-groups">
                    ${choirs.length ? choirs.map(c => `
                        <label class="uef-group">
                            <input type="checkbox" data-uef-choir="${escapeHtml(String(c.id))}"
                                   ${myGroups.has(String(c.id)) ? 'checked' : ''}${ro ? ' disabled' : ''}>
                            <span class="uef-group-dot" style="background:${escapeHtml(c.Color || 'var(--brand-gold)')}"></span>
                            <span class="uef-group-name">${escapeHtml(c.Name || 'Unnamed')}</span>
                        </label>`).join('')
                    : '<span class="uef-empty">No groups defined.</span>'}
                </div>
                <small class="uef-hint">Applied when you save. Removing a group keeps the record and moves
                    the member to &bdquo;Inactive Members&ldquo; there, so a later return does not create a
                    second entry.</small>
            </div>
        </section>` : ''}

        <!-- ---------------- Payment (Zahlungsprofil, lädt beim Öffnen) ---------------- -->
        ${withPayment ? `
        <section class="uef-panel" data-uef-panel="payment">
            <div data-uef-payment><span class="uef-empty">Loading…</span></div>
        </section>` : ''}
    </div>`;
}

// ============================================================
// VERDRAHTEN
// ============================================================

/**
 * Formular im DOM lebendig machen.
 * @returns {{collect: Function, save: Function}} `save()` schreibt und liefert eine Meldung
 */
export function mountUserEditForm(root, user = {}, opts = {}) {
    injectUserEditStyles();
    const creating = opts.mode === 'create';
    const id = creating ? null : (user.id ?? user.BenutzerID);
    const ro = !!opts.readOnly;
    const wasActive = creating ? true : isActive(user);
    const hasGroups = !!opts.choirs;
    const hasVoice = !!opts.voiceParts;
    // Honorare kommen nur für Admin/Budget oder die eigene Zeile vom Server. Fehlen sie im
    // Datensatz, dürfen sie beim Speichern nicht als null zurückgeschrieben werden.
    const hasFees = creating || ('FeeService' in user) || ('FeeRehearsal' in user);

    /** Rollenwert VOR dem Bearbeiten — Grundlage fuer „was hat sich geaendert". */
    const roleWas = (column) => column === 'Section Leader'
        ? isSectionLeader(user)
        : asBool(user[column]);

    /** Gruppen VOR dem Bearbeiten (nur aktive Mitgliedschaften). */
    const groupsWere = new Set((opts.memberships || [])
        .filter(m => String(m.BenutzerID) === String(id))
        .filter(m => m.Active !== false && m.Active !== 'false' && m.Active !== 0 && m.Active !== '0')
        .map(m => String(m.ChoirID)));

    const q = (sel) => root.querySelector(sel);
    const byField = (column) => root.querySelector(`#${idFor(column)}`);

    // W-9 (nur oberster Admin): verschlüsselte Ablage, hält den Haken „W-9 on file" mit
    if (id) mountW9Vault(root, id, { onChange: (has) => { const cb = q('#uef_W9OnFile'); if (cb) cb.checked = has; user.W9OnFile = has ? 1 : 0; } });

    // Karteireiter
    root.querySelectorAll('[data-uef-tab]').forEach(btn => {
        btn.addEventListener('click', () => showTab(btn.dataset.uefTab));
    });
    // Zahlungsprofil (Reiter „Payment"): laden, Änderungen merken, mit save() speichern
    const payBox = q('[data-uef-payment]');
    let payLoaded = false, payDirty = false;
    if (payBox && id) {
        loadPaymentProfile(id).then(data => {
            payBox.innerHTML = renderPaymentFields(data);
            payLoaded = data.scope !== 'none';   // Gruppenleiter: eingeschränkt; fremde Person: nur Hinweis
            payBox.addEventListener('input', () => { payDirty = true; });
            payBox.addEventListener('change', () => { payDirty = true; });
        }).catch(err => {
            logger.warn('[UserEditForm] payment profile not loaded', err);
            payBox.innerHTML = '<span class="uef-empty">Payment profile could not be loaded.</span>';
        });
    }
    if (opts.initialTab) setTimeout(() => showTab(opts.initialTab), 0);

    function showTab(key) {
        root.querySelectorAll('[data-uef-tab]').forEach(b => {
            const on = b.dataset.uefTab === key;
            b.classList.toggle('active', on);
            b.setAttribute('aria-selected', String(on));
        });
        root.querySelectorAll('[data-uef-panel]').forEach(p => {
            p.classList.toggle('active', p.dataset.uefPanel === key);
        });
    }

    // US-Datumsfelder
    const birthdayInput = q('#uef_Geburtstag');
    const aktivBisInput = q('#uef_AktivBis');
    const birthdayCtrl = birthdayInput
        ? attachBirthdayInput(birthdayInput, { initial: birthdayInput.dataset.initial || '' }) : null;
    const aktivBisCtrl = aktivBisInput
        ? attachUsDateInput(aktivBisInput, { initial: aktivBisInput.dataset.initial || '' }) : null;

    // Telefon live als +1 (123) 456-7890
    const phone = q('#uef_Phone');
    if (phone && !ro) {
        phone.addEventListener('input', () => {
            const atEnd = phone.selectionStart === phone.value.length;
            phone.value = formatUsPhone(phone.value);
            if (atEnd) phone.setSelectionRange(phone.value.length, phone.value.length);
        });
        phone.addEventListener('blur', () => { phone.value = formatUsPhone(phone.value); });
    }

    // Honorarfelder nur, solange eine Payroll-Rolle gesetzt ist (Section Leader, Kantor, Organist)
    const payrollToggles = PAYROLL_ROLE_FIELDS.map(([c]) => byField(c)).filter(Boolean);
    // Kantoren-Verfügbarkeit nur bei Kantoren zeigen
    const caBlock = q('#uefCantorAvail');
    const kantorBox = byField('Kantor');
    if (caBlock && kantorBox) kantorBox.addEventListener('change', () => { caBlock.hidden = !kantorBox.checked; });
    const busyList = q('#uefBusyList');
    q('#uefBusyAdd')?.addEventListener('click', () => busyList.insertAdjacentHTML('beforeend', busyRow({ days: [1, 2, 3, 4, 5], from: '', to: '' })));
    busyList?.addEventListener('click', (e) => { if (e.target.closest('.uef-busy-del')) e.target.closest('.uef-busy-row').remove(); });

    const payroll = q('#uefPayrollBlock');
    if (payroll) {
        const sync = () => { payroll.hidden = !payrollToggles.some(t => t.checked); };
        payrollToggles.forEach(t => t.addEventListener('change', sync));
    }

    // Rechte: Rolle wählen setzt die Module (+ Admin/Ausnahmen der Vorlage); Ausnahmen nur bei Admin
    const canRights = !ro && authService.canManageRights();
    let categories = [];
    const limits = q('#uefLimits');
    const limitCats = q('#uefLimitCats');
    const renderLimitCats = (selected) => {
        if (!limitCats) return;
        limitCats.innerHTML = categories.length ? categories.map(c => `
            <label class="uef-pill"><input type="checkbox" data-uef-limitcat="${c.id}" ${selected.has(c.id) ? 'checked' : ''}${canRights ? '' : ' disabled'}>
            <span>${escapeHtml(c.name)}</span></label>`).join('') : '<span class="uef-empty">No categories.</span>';
    };
    if (limitCats) {
        loadArchiveCategories().then(list => {
            categories = list;
            renderLimitCats(new Set(String(limitCats.dataset.selected || '').split(',').map(Number).filter(Boolean)));
            syncMenuAvail();
        });
    }
    byField('Admin')?.addEventListener('change', () => { if (limits) limits.hidden = !byField('Admin').checked; });

    // Automatische Menüpunkte, die diese Person nach Admin/Ausnahmen gar nicht bekommt, ausgrauen
    // (Superuser = Admin ohne Ausnahmen; Timesheets hängt am Zahlungsweg → bleibt offen)
    // Ergebnis der Regeln (api/user-access.php); Admin/Superuser folgen live den Haken im Formular
    let accessRules = null;
    const syncMenuAvail = () => {
        const admin = !!byField('Admin')?.checked;
        const limited = ['limitApprove', 'limitUsers', 'limitSvcDelete', 'limitEmail', 'limitAi'].some(k => byField(k)?.checked)
            || !!root.querySelector('[data-uef-limitcat]:checked');
        const rules = {
            ...(accessRules || {}),
            '*': { on: true, why: 'everyone' },
            Admin: { on: admin, why: admin ? 'admin' : 'admins only' },
            Superuser: { on: admin && !limited, why: admin && !limited ? 'admin without limits' : 'music director only' },
        };
        root.querySelectorAll('[data-uef-menu-perm]').forEach(row => {
            const perms = row.dataset.uefMenuPerm.split(',');
            const mode = row.querySelector('[data-uef-menu]')?.value || 'auto';
            const why = row.querySelector('[data-uef-why]');
            if (!why) return;
            let on, text;
            if (mode === 'never') { on = false; text = 'hidden for this person'; }
            else if (mode === 'always') { on = true; text = 'always shown'; }
            else {
                const known = perms.map(p => rules[p]).filter(Boolean);
                if (!known.length) { why.textContent = user.id ? 'Loading…' : 'Auto · shown after saving'; why.className = 'uef-auto-why'; return; }
                const hit = known.find(r => r.on);
                on = !!hit;
                text = 'auto: ' + (hit || known[0]).why;
            }
            why.textContent = `${on ? '✓ visible' : '✗ not visible'} · ${text}`;
            why.className = 'uef-auto-why ' + (on ? 'is-on' : 'is-off');
        });
    };
    root.querySelector('[data-uef-panel="access"]')?.addEventListener('change', syncMenuAvail);
    if (user.id) {
        fetch(`/api/user-access.php?id=${encodeURIComponent(user.id)}`, { credentials: 'same-origin' })
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (d?.rules) { accessRules = d.rules; syncMenuAvail(); } })
            .catch(() => {});
    }
    syncMenuAvail();
    const roleSel = q('#uef_AccessRole');
    roleSel?.addEventListener('change', () => {
        const key = roleSel.value;
        const hint = q('#uefRoleHint');
        if (hint) hint.textContent = ROLE_PRESETS.find(([k]) => k === key)?.[4] || 'Custom access — set the modules below.';
        if (!key) return;
        const f = presetFields(key, categories);
        for (const col of ACCESS_COLUMNS) { const cb = byField(col); if (cb) cb.checked = !!f[col]; }
        if ('Admin' in f && byField('Admin')) byField('Admin').checked = f.Admin;
        const r = parseRestrictions(f.Restrictions);
        if (byField('limitApprove')) byField('limitApprove').checked = r.noApproveCheckRequests;
        if (byField('limitUsers')) byField('limitUsers').checked = r.noManageUsers;
        if (byField('limitSvcDelete')) byField('limitSvcDelete').checked = r.noDeleteServices;
        if (byField('limitEmail')) byField('limitEmail').checked = r.noEmail;
        if (byField('limitAi')) byField('limitAi').checked = r.noAi;
        renderLimitCats(new Set(r.noDeleteCategories));
        if (limits) limits.hidden = !byField('Admin')?.checked;
    });

    // Passwort-Link (nur Admin, nur edit — Markup entscheidet buildUserEditForm)
    const linkBtn = q('[data-uef-password-link]');
    if (linkBtn) {
        linkBtn.addEventListener('click', async () => {
            linkBtn.disabled = true;
            try {
                await offerPasswordSetupLink(user);
            } finally {
                linkBtn.disabled = false;
            }
        });
    }

    // Browser-Autofill füllt leere Felder eines neuen Benutzers gern mit dem zuletzt
    // angelegten — direkt und nach einem Tick leeren.
    if (creating) {
        const inputs = [...TEXT_FIELDS.map(([c]) => byField(c)), phone].filter(Boolean);
        const typed = new WeakSet();   // Autofill löst kein keydown aus — getippte Felder bleiben stehen
        inputs.forEach(el => {
            el.setAttribute('autocomplete', 'off');
            el.addEventListener('keydown', () => typed.add(el), { once: true });
        });
        const clear = () => inputs.forEach(el => {
            if (!typed.has(el) && el !== document.activeElement) el.value = '';
        });
        clear();
        setTimeout(clear, 50);
    }

    /** Alle Eingaben einsammeln. */
    function collect() {
        const fields = {};
        for (const [c] of TEXT_FIELDS) fields[c] = (byField(c)?.value ?? '').trim();
        fields.Geburtstag = birthdayCtrl?.getValue() || null;
        fields.Phone = formatUsPhone(q('#uef_Phone')?.value || '');
        for (const [c] of ROLE_FIELDS) fields[c] = !!byField(c)?.checked;
        if (byField('SendViaStandardAccount')) fields.SendViaStandardAccount = byField('SendViaStandardAccount').checked;
        if (q('#uef_AdminNotes')) fields.AdminNotes = q('#uef_AdminNotes').value.trim() || null;   // nur Admins (Migration 216)
        if (q('#uef_W9OnFile')) fields.W9OnFile = q('#uef_W9OnFile').checked ? 1 : 0;              // nur Admins (Migration 230)
        if (root.querySelector('[data-uef-instr]')) {
            const list = [...root.querySelectorAll('[data-uef-instr]:checked')].map(c => c.dataset.uefInstr)
                .concat(parseInstruments(q('#uef_InstrumentsOther')?.value));
            fields.Instruments = [...new Set(list)].join(', ') || null;
        }
        for (const [, list] of ACCESS_GROUPS) for (const [c] of list) fields[c] = !!byField(c)?.checked;
        if (canRights) {
            fields.AccessRole = q('#uef_AccessRole')?.value || null;
            // Ausgeblendete Menüpunkte: abgehakte automatische + unbekannte alte Keys behalten (z. B. Uploads)
            const known = new Set(TABS.map(t => t.key));
            const sels = [...root.querySelectorAll('[data-uef-menu]')];
            const hidden = parseHiddenTabs(user.HiddenTabs).filter(k => !known.has(k))
                .concat(sels.filter(s => s.value === 'never').map(s => s.dataset.uefMenu));
            fields.HiddenTabs = hidden.join(',') || null;
            const forced = parseHiddenTabs(user.ForcedTabs).filter(k => !known.has(k))
                .concat(sels.filter(s => s.value === 'always').map(s => s.dataset.uefMenu));
            fields.ForcedTabs = forced.join(',') || null;
            const isAdmin = !!byField('Admin')?.checked;
            const r = {
                noDeleteCategories: isAdmin ? [...root.querySelectorAll('[data-uef-limitcat]:checked')].map(i => Number(i.dataset.uefLimitcat)) : [],
                noApproveCheckRequests: isAdmin && !!byField('limitApprove')?.checked,
                noManageUsers: isAdmin && !!byField('limitUsers')?.checked,
                noDeleteServices: isAdmin && !!byField('limitSvcDelete')?.checked,
                noEmail: !!byField('limitEmail')?.checked,
                noAi: !!byField('limitAi')?.checked,
            };
            fields.Restrictions = (r.noDeleteCategories.length || r.noApproveCheckRequests || r.noManageUsers || r.noDeleteServices || r.noEmail || r.noAi) ? JSON.stringify(r) : null;
        }
        if (hasFees) {
            fields.FeeService = feeOrNull(q('#uef_FeeService')?.value);
            fields.FeeRehearsal = feeOrNull(q('#uef_FeeRehearsal')?.value);
        }
        if (q('#uefCantorAvail')) {
            fields.CantorAvailability = serializeCantorAvailability({
                weddings: q('#uef_caWeddings')?.value !== '0', funerals: q('#uef_caFunerals')?.value !== '0',
                masses: q('#uef_caMasses')?.value || 'all', note: q('#uef_caNote')?.value || '',
                // unvollständige Zeilen (keine Tage, keine Zeiten) verwirft parseCantorAvailability
                busy: [...root.querySelectorAll('.uef-busy-row')].map(r => ({
                    days: [...r.querySelectorAll('.uef-busy-days input:checked')].map(i => Number(i.value)),
                    from: r.querySelector('.uef-busy-from')?.value || '', to: r.querySelector('.uef-busy-to')?.value || '',
                })),
            });
        }
        if (hasVoice) {
            const v = q('#uef_VoiceID')?.value;
            fields.VoiceID = v ? Number(v) : null;
        }

        // Aktiv + Stichtag. Wird immer mitgeschrieben:
        //  aktiv + Datum in der Zukunft → geplant, der Cron deaktiviert später
        //  aktiv abgewählt ohne Datum   → sofort, Stichtag = Monatsende
        const aktivNow = !!byField('Aktiv')?.checked;
        fields.Aktiv = aktivNow;
        const bis = aktivBisCtrl?.getValue() || null;
        fields.AktivBis = (!aktivNow && !bis) ? endOfCurrentMonthISO() : bis;

        const groupIds = hasGroups
            ? [...root.querySelectorAll('[data-uef-choir]')].filter(cb => cb.checked).map(cb => cb.dataset.uefChoir)
            : null;

        if (asBool(fields['Section Leader'])) fields.Chor = true;   // Section Leader singen im Chor

        return { fields, groupIds };
    }

    /**
     * Rolle und Gruppe zur Deckung bringen, BEVOR geschrieben wird — rein rechnerisch, ohne
     * Schreibzugriff. Ändert `fields` in place und liefert die bereinigte Gruppenliste sowie die
     * Rolle→Gruppe-Abgleiche, die erst NACH dem erfolgreichen Benutzer-PUT ausgeführt werden.
     */
    async function planRoleGroups(fields, groupIds) {
        const notes = [];
        const roleSyncs = [];                   // [groupName, shouldBeMember, shownName]
        const wanted = groupIds ? new Set(groupIds.map(String)) : null;

        // Gruppen-Ids nach Namen. Im Chor-Bereich liegen sie schon vor, in Settings nicht.
        let list = opts.choirs;
        if (!list) {
            const raw = await dataService.load('Choirs');
            list = (raw || []).map(c => (c.fields ? { id: c.id, ...c.fields } : c));
        }
        // Kleinschreibung zum Suchen, echter Name fuer die Meldungen.
        const idByName = new Map(list.map(c => [String(c.Name || '').trim().toLowerCase(), c.id]));
        const nameByKey = new Map(list.map(c => [String(c.Name || '').trim().toLowerCase(), String(c.Name || '').trim()]));

        for (const [roleCol, groupName] of ROLE_GROUP_SYNC) {
            const choirId = idByName.get(groupName);
            if (choirId == null) {
                logger.warn(`[UserEditForm] No group named "${groupName}" — role sync skipped`);
                continue;
            }
            const cid = String(choirId);
            const label = roleLabel(roleCol);
            const shown = nameByKey.get(groupName) || groupName;
            const rBefore = roleWas(roleCol);
            const rAfter = !!fields[roleCol];

            // Ohne Gruppen-Reiter (Settings) gibt es nur die Richtung Rolle → Gruppe.
            if (!wanted) {
                if (rAfter || rBefore) roleSyncs.push([groupName, rAfter, shown]);
                continue;
            }

            const gBefore = groupsWere.has(cid);
            const gAfter = wanted.has(cid);
            const setGroup = (on) => { if (on) wanted.add(cid); else wanted.delete(cid); };

            if (rAfter !== rBefore && gAfter === gBefore) {
                setGroup(rAfter);                       // Rolle geaendert → Gruppe nachziehen
            } else if (gAfter !== gBefore && rAfter === rBefore) {
                fields[roleCol] = gAfter;               // Gruppe geaendert → Rolle nachziehen
                notes.push(gAfter ? `role ${label} set` : `role ${label} cleared`);
            } else if (rAfter !== rBefore && gAfter !== gBefore) {
                setGroup(rAfter);                       // beides, aber gegensaetzlich → Rolle gewinnt
                notes.push(`${label} and its group kept in step`);
            } else if (rAfter !== gAfter) {
                // Nichts geaendert, Rolle und Gruppe passen aber nicht zusammen
                // (Altbestand): die gesetzte Seite gewinnt.
                if (rAfter) setGroup(true);
                else { fields[roleCol] = true; notes.push(`role ${label} set from the group`); }
            }
        }
        // Neu Section Leader → auch in den Chor (SECTION_LEADER_CHOIR)
        const choirId = idByName.get(SECTION_LEADER_CHOIR);
        if (asBool(fields['Section Leader']) && !roleWas('Section Leader') && choirId != null) {
            if (wanted) wanted.add(String(choirId));
            else roleSyncs.push([SECTION_LEADER_CHOIR, true, nameByKey.get(SECTION_LEADER_CHOIR) || SECTION_LEADER_CHOIR]);
        }
        return { groups: wanted ? [...wanted] : null, notes, roleSyncs };
    }

    /**
     * Neuen Benutzer anlegen: Pflichtfelder, Dubletten-Rückfrage, POST, danach Gruppen.
     * Abbruch/Validierung → { ok:false, reason } ohne Fehler.
     */
    async function create() {
        const { fields } = collect();
        if (!fields.Vorname || !fields.Nachname) {
            notify.error('First and last name are required.');
            showTab('person');
            return { ok: false, reason: 'invalid' };
        }
        if (fields.FamilyEmail && !fields.FamilyEmail.split(/[,;\s]+/).filter(Boolean).every(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
            notify.error('Please check the family / CC email address.');
            return { ok: false, reason: 'invalid' };
        }
        if (fields.Email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.Email)) {
            notify.error('Please enter a valid email address.');
            showTab('person');
            return { ok: false, reason: 'invalid' };
        }

        const known = opts.users || await dataService.load('Benutzer') || [];
        const { byEmail, byName } = findDuplicateUsers(fields, known);
        // Gleiche E-Mail ist hart gesperrt (Login läuft über die E-Mail, db-proxy lehnt ab);
        // gleicher Name kann ein echter Namensvetter sein → nur Rückfrage.
        if (byEmail) {
            notify.error(emailInUseMessage(byEmail));
            showTab('person');
            return { ok: false, reason: 'invalid' };
        }
        if (byName) {
            const ok = await confirm({
                title: 'Possible duplicate',
                message: 'A user with the same name already exists. Create this user anyway?',
                details: `Same name: ${displayName(byName)}${byName.Email ? ` (${byName.Email})` : ''}${isActive(byName) ? '' : ', inactive'}`,
                confirmText: 'Create anyway',
                cancelText: 'Go back',
            });
            if (!ok) return { ok: false, reason: 'cancelled' };
        }

        const res = await fetch('/api/db-proxy.php?table=Benutzer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ fields })
        });
        if (!res.ok) throw await rejectedWriteError(res, 'User could not be created.');
        const result = await res.json().catch(() => ({}));
        const newId = result.id ?? result.data?.id ?? (Array.isArray(result.data) ? result.data[0]?.id : null);

        // Rollen mit fester Gruppe (Cantor, Section Leader) erst jetzt eintragen.
        const joined = newId != null ? await syncRoleGroupsForUser(newId, fields) : [];
        const base = 'User created';
        return { message: joined.length ? `${base} · ${joined.join(' · ')}` : base, fields, groupIds: null, id: newId };
    }

    /** Speichern inklusive Folgeänderungen. Wirft bei Fehlern. */
    async function save() {
        if (ro) return { message: '' };
        if (creating) return create();

        const { fields, groupIds } = collect();
        const aktivNow = fields.Aktiv;
        const notes = [];

        // Rolle ⇄ Gruppe zuerst nur PLANEN — geschrieben wird an ChoirMembers erst, wenn der
        // Benutzer-PUT durch ist. Beim Deaktivieren entfaellt das, dort fliegen ohnehin alle
        // Mitgliedschaften raus.
        let wantedGroups = groupIds;
        let roleSyncs = [];
        if (aktivNow) {
            const plan = await planRoleGroups(fields, groupIds);
            wantedGroups = plan.groups;
            roleSyncs = plan.roleSyncs;
            notes.push(...plan.notes);
        }

        const res = await fetch(`/api/db-proxy.php?table=Benutzer&id=${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ fields })
        });
        if (!res.ok) throw await rejectedWriteError(res, 'User could not be saved.');
        // Den Cache (dataService) pflegt der fetch-interceptor mit dem Server-Record.

        // Sofortige Deaktivierung → aus allen Chorgruppen nehmen. Eine GEPLANTE
        // Deaktivierung (noch aktiv, Stichtag gesetzt) macht der Cron zum Termin.
        if (wasActive && !aktivNow) {
            const n = await deactivateChoirMemberships(id, fields.AktivBis);
            if (n > 0) notes.push(`removed from ${n} choir group${n === 1 ? '' : 's'}`);
        } else {
            for (const [groupName, on, shown] of roleSyncs) {
                const change = await syncRoleGroup(id, groupName, on);
                if (change === 'added') notes.push(`added to ${shown}`);
                if (change === 'removed') notes.push(`removed from ${shown}`);
            }
            if (wantedGroups) {
                const n = await applyGroupMemberships(id, wantedGroups, opts.memberships || []);
                if (n > 0) notes.push(`${n} group change${n === 1 ? '' : 's'}`);
            }
        }

        // Zahlungsprofil nur, wenn der Reiter geladen und geändert wurde
        if (payLoaded && payDirty) {
            try {
                await savePaymentProfile(id, readPaymentFields(payBox), authService.getCsrfToken?.() || '');
                notes.push('payment updated');
                payDirty = false;
            } catch (err) {
                throw userFacingError(`User saved, but the payment profile could not be saved: ${err.message}`);
            }
        }

        const scheduled = aktivNow && fields.AktivBis;
        const base = (wasActive && !aktivNow) ? 'User deactivated'
            : scheduled ? `Departure scheduled for ${formatUsDate(fields.AktivBis)}`
            : 'User updated';
        return { message: notes.length ? `${base} · ${notes.join(' · ')}` : base, fields, groupIds: wantedGroups, id };
    }

    return { collect, save };
}

// ============================================================
// KONTO-AKTIONEN (Aktiv-Status, Passwort-Link)
// ============================================================

/**
 * Benutzer aktivieren oder deaktivieren (Aktiv-Spalte, kein Löschen).
 * Deaktivieren: Stichtag bleibt, falls gesetzt, sonst Monatsende; Chor-Mitgliedschaften → Active=0.
 * Aktivieren: Stichtag wird geleert (sonst würde der nächtliche Job gleich wieder deaktivieren).
 * @returns {Promise<{removedGroups:number}>} wirft userFacing-Error bei Serverfehler
 */
export async function setUserActive(user, active) {
    const id = user.id ?? user.BenutzerID;
    const fields = active
        ? { Aktiv: true, AktivBis: null }
        : { Aktiv: false, AktivBis: user.AktivBis || endOfCurrentMonthISO() };
    const res = await fetch(`/api/db-proxy.php?table=Benutzer&id=${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ fields })
    });
    if (!res.ok) throw userFacingError(`${active ? 'Activation' : 'Deactivation'} failed. ${httpErrorMessage(res.status)}`);
    const removedGroups = active ? 0 : await deactivateChoirMemberships(id, fields.AktivBis);
    return { removedGroups };
}

/**
 * Passwort-Link anfordern — Admin-Einladung über api/user-invite.php (nicht der öffentliche
 * „Forgot password"-Ablauf): Mail „Set up your account" mit Link auf reset-password.php,
 * gültig für USER_INVITE_VALIDITY_DAYS Tage (api/user-invite-config.php). Fehler (inaktiv,
 * keine E-Mail, Versand fehlgeschlagen) meldet der Server offen.
 */
async function sendPasswordSetupLink(userId) {
    const res = await fetch('/api/user-invite.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ user_id: Number(userId) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
        throw userFacingError(data.error || httpErrorMessage(res.status));
    }
    return data;
}

/** Rückfrage + Versand + Meldung. Nur für aktive Benutzer mit E-Mail sinnvoll. */
export async function offerPasswordSetupLink(user, { afterCreate = false } = {}) {
    const email = String(user?.Email || '').trim();
    if (!email) return false;
    const ok = await confirm({
        title: afterCreate ? 'Send password setup link?' : 'Send password setup link',
        message: `Email a password setup link to ${displayName(user)} (${email})?`,
        details: `The email invites them to choose their own password. The link is ${inviteValidityText()}; sending a new one replaces the old link.`,
        confirmText: 'Send link',
        cancelText: afterCreate ? 'Not now' : 'Cancel',
    });
    if (!ok) return false;
    try {
        await sendPasswordSetupLink(user.id ?? user.BenutzerID);
        notify.success(`Password setup link sent to ${email}`);
        return true;
    } catch (err) {
        logger.error('[UserEditForm] Password setup link failed', err);
        notify.error(err.userFacing ? err.message : 'The link could not be sent.');
        return false;
    }
}

// ============================================================
// FOLGEÄNDERUNGEN AN ChoirMembers
// ============================================================

/**
 * Gruppen-Auswahl auf ChoirMembers übertragen. Ausgetragen wird per Active=0,
 * nicht per DELETE — der Record bleibt unter „Inactive Members" sichtbar und
 * eine Rückkehr reaktiviert ihn, statt eine zweite Zeile anzulegen.
 * @returns {Promise<number>} Anzahl der Änderungen
 */
async function applyGroupMemberships(benutzerId, wantedChoirIds, knownMemberships) {
    const wanted = new Set(wantedChoirIds.map(String));
    let changes = 0;
    try {
        const all = knownMemberships.length ? knownMemberships : (await dataService.load('ChoirMembers', true) || []);
        const mine = all
            .map(m => m.fields ? { id: m.id, ...m.fields } : m)
            .filter(m => String(m.BenutzerID) === String(benutzerId));
        const seen = new Set();

        for (const m of mine) {
            const cid = String(m.ChoirID);
            seen.add(cid);
            const on = m.Active !== false && m.Active !== 'false' && m.Active !== 0 && m.Active !== '0';
            if (wanted.has(cid) === on) continue;
            const ok = await dataService.update('ChoirMembers', m.id, choirMembershipFields(wanted.has(cid), parishToday()));
            if (ok) changes++;
        }
        for (const cid of wanted) {
            if (seen.has(cid)) continue;
            const created = await dataService.create('ChoirMembers', {
                ChoirID: Number(cid), BenutzerID: Number(benutzerId), Active: true
            });
            if (created) changes++;
        }
    } catch (err) {
        logger.error('[UserEditForm] Group memberships could not be applied', err);
        notify.warning('User saved, but the groups could not be updated.');
    }
    return changes;
}

/**
 * Eine einzelne Rolle-zu-Gruppe-Mitgliedschaft herstellen oder aufloesen.
 *
 * Ausgetragen wird per Active=0, nicht per DELETE — der Record bleibt in der
 * Chor-Ansicht unter „Inactive Members" sichtbar und eine Rueckkehr reaktiviert
 * ihn, statt eine zweite Zeile anzulegen.
 *
 * @param {string|number} benutzerId
 * @param {string} groupName        Name der Gruppe in `Choirs`, klein geschrieben
 * @param {boolean} shouldBeMember  true = Rolle gesetzt, false = Rolle entfernt
 * @returns {Promise<'added'|'removed'|null>} was tatsaechlich geaendert wurde
 */
export async function syncRoleGroup(benutzerId, groupName, shouldBeMember) {
    try {
        const choirs = await dataService.load('Choirs');
        const choir = (choirs || []).find(c =>
            String((c.fields || c).Name || '').trim().toLowerCase() === String(groupName).trim().toLowerCase());
        if (!choir) {
            logger.warn(`[UserEditForm] No group named "${groupName}" — role sync skipped`);
            return null;
        }
        const choirId = choir.id ?? (choir.fields || choir).id;

        const all = await dataService.load('ChoirMembers', true);
        const existing = (all || []).find(m => {
            const r = m.fields || m;
            return String(r.BenutzerID) === String(benutzerId) && String(r.ChoirID) === String(choirId);
        });
        const rec = existing ? (existing.fields || existing) : null;
        const isActiveMember = !!rec &&
            rec.Active !== false && rec.Active !== 'false' && rec.Active !== 0 && rec.Active !== '0';

        if (shouldBeMember) {
            if (isActiveMember) return null;
            if (!existing) {
                const created = await dataService.create('ChoirMembers', {
                    ChoirID: Number(choirId), BenutzerID: Number(benutzerId), Active: true
                });
                return created ? 'added' : null;
            }
            const ok = await dataService.update('ChoirMembers', existing.id ?? rec.id, choirMembershipFields(true));
            return ok ? 'added' : null;
        }

        if (!isActiveMember) return null;
        const ok = await dataService.update('ChoirMembers', existing.id ?? rec.id, choirMembershipFields(false, parishToday()));
        return ok ? 'removed' : null;
    } catch (err) {
        logger.error(`[UserEditForm] Failed to sync the ${groupName} group`, err);
        notify.warning(`User saved, but the ${groupName} group could not be updated.`);
        return null;
    }
}

/**
 * Alle in ROLE_GROUP_SYNC hinterlegten Rollen eines Benutzers auf ihre Gruppen
 * uebertragen. Fuer Stellen, die kein Formular haben — etwa das Anlegen eines
 * neuen Benutzers.
 * @param {string|number} benutzerId
 * @param {object} roleFlags  z. B. { Kantor: true, 'Section Leader': false }
 * @returns {Promise<string[]>} Meldungen ueber tatsaechliche Aenderungen
 */
async function syncRoleGroupsForUser(benutzerId, roleFlags = {}) {
    const notes = [];
    for (const [roleCol, groupName] of ROLE_GROUP_SYNC) {
        const on = roleCol === 'Section Leader'
            ? isSectionLeader(roleFlags)
            : asBool(roleFlags[roleCol]);
        if (!on) continue;                       // beim Anlegen nur eintragen, nie austragen
        const change = await syncRoleGroup(benutzerId, groupName, true);
        if (change === 'added') notes.push(`added to ${groupName}`);
    }
    if (isSectionLeader(roleFlags) && await syncRoleGroup(benutzerId, SECTION_LEADER_CHOIR, true) === 'added') {
        notes.push(`added to ${SECTION_LEADER_CHOIR}`);
    }
    return notes;
}

/**
 * Alle aktiven Mitgliedschaften eines Benutzers auf Active=0 setzen (soft).
 * `untilISO` (= AktivBis, sonst heute) wird als ActiveUntil gespeichert: bis zu diesem Tag zählt die
 * Mitgliedschaft für die Payroll außerhalb der Saison weiter (Payments → payroll-rules.js).
 * @returns {Promise<number>}
 */
async function deactivateChoirMemberships(benutzerId, untilISO = null) {
    try {
        const all = await dataService.load('ChoirMembers');
        const mine = (all || []).filter(m => {
            const r = m.fields || m;
            const active = r.Active !== false && r.Active !== 'false' && r.Active !== 0 && r.Active !== '0';
            return String(r.BenutzerID) === String(benutzerId) && active;
        });
        let count = 0;
        for (const m of mine) {
            const ok = await dataService.update('ChoirMembers', m.id ?? (m.fields || m).id, choirMembershipFields(false, untilISO || parishToday()));
            if (ok) count++;
        }
        return count;
    } catch (err) {
        logger.error('[UserEditForm] Failed to deactivate choir memberships', err);
        notify.warning('Status saved, but the choir groups could not be updated.');
        return 0;
    }
}

// ============================================================
// STYLES — eigener Namensraum `uef-`, damit das Formular in Settings UND im
// Chor-Bereich identisch aussieht, egal welches Modul-CSS gerade geladen ist.
// ============================================================

function injectUserEditStyles() {
    if (document.getElementById('user-edit-form-css')) return;
    const style = document.createElement('style');
    style.id = 'user-edit-form-css';
    style.textContent = `
.uef { display: flex; flex-direction: column; min-height: 0; }

/* Karteireiter */
.uef-tabs {
    display: flex;
    gap: 4px;
    padding: 0 0 12px;
    border-bottom: 1px solid var(--hairline, rgba(0,0,0,.08));
    margin-bottom: 16px;
    flex-wrap: wrap;
}
.uef-tab {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 8px 14px;
    border: 1px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--slate, #475569);
    font-size: .85rem;
    font-weight: 600;
    cursor: pointer;
    transition: background .15s, color .15s;
}
.uef-tab:hover { background: var(--nested-bg, #f1f5f9); }
.uef-tab.active {
    background: var(--brand-gold);
    border-color: var(--brand-gold);
    color: #fff;
}

.uef-panel { display: none; }
.uef-panel.active { display: block; }

/* Felder */
.uef-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px 16px;
}
.uef-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.uef-field--wide { grid-column: 1 / -1; }
.uef-check { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 0.85rem; color: var(--color-text-secondary); }
.uef-pp-staff { display: flex; flex-direction: column; gap: 3px; font-size: 0.85rem; margin-top: 4px; }
[data-uef-payment] .uef-block + .uef-block { margin-top: 14px; }
[data-uef-payment] input.uef-input, [data-uef-payment] select.uef-input { height: 40px; box-sizing: border-box; }
[data-uef-payment] .uef-rates { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 0.86rem; }
[data-uef-payment] .uef-rates th { text-align: left; font-size: 0.7rem; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: var(--color-text-muted, #6b7280); padding: 2px 10px 4px 0; }
[data-uef-payment] .uef-rates td { padding: 3px 10px 3px 0; border-top: 1px solid var(--color-border, #e5e7eb); vertical-align: middle; }
[data-uef-payment] .uef-rates .uef-rate-no { font-weight: 600; white-space: nowrap; }
[data-uef-payment] .uef-rates .uef-rate-per { color: var(--color-text-secondary, #6b7280); white-space: nowrap; }
[data-uef-payment] .uef-rates .uef-pending { font-weight: 400; font-size: 0.75rem; color: var(--amber-text, #b45309); }
[data-uef-payment] .uef-rates tr.uef-rate-off td { color: var(--color-text-secondary, #6b7280); }
[data-uef-payment] .uef-rates input.uef-rate { width: 150px; height: 32px; text-align: right; }
.uef-field-wide { grid-column: 1 / -1; margin-top: 12px; }
.uef-busy-list { display: flex; flex-direction: column; gap: 8px; }
.uef-busy-list:empty { display: none; }
.uef-busy-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.uef-busy-row .uef-input { width: 150px; }
.uef-busy-days { display: inline-flex; gap: 3px; }
.uef-busy-day input { position: absolute; opacity: 0; pointer-events: none; }
.uef-busy-day span { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid var(--hairline, #e2e8f0); border-radius: 6px; font-size: .78rem; font-weight: 600; cursor: pointer; color: var(--color-text-secondary); }
.uef-busy-day input:checked + span { background: var(--brand-gold); border-color: var(--brand-gold); color: #fff; }
.uef-busy-day input:focus-visible + span { outline: 2px solid var(--brand-gold); outline-offset: 1px; }
.uef-busy-del { border: none; background: none; font-size: 1.2rem; line-height: 1; cursor: pointer; color: var(--color-text-muted, #94a3b8); padding: 0 4px; }
.uef-busy-del:hover { color: #b91c1c; }
.uef-busy-add { align-self: flex-start; margin-top: 6px; border: 1px dashed var(--hairline, #cbd5e1); background: none; border-radius: 7px; padding: 5px 10px; font-size: .8rem; cursor: pointer; color: var(--color-text-secondary); }
.uef-busy-add:hover { border-color: var(--brand-gold); }
.uef-label {
    font-size: .68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .05em;
    color: var(--color-text-muted, #94a3b8);
}
.uef-input {
    width: 100%;
    box-sizing: border-box;
    padding: 9px 12px;
    border: 1px solid var(--hairline, #e2e8f0);
    border-radius: 8px;
    background: #fff;
    color: var(--color-text, #1e293b);
    font-size: .9rem;
    font-family: inherit;
    outline: none;
    transition: border-color .15s, box-shadow .15s;
}
.uef-input:focus {
    border-color: var(--brand-gold);
    box-shadow: 0 0 0 3px var(--brand-gold-18, rgb(var(--brand-rgb) / .18));
}
.uef-notes { resize: vertical; min-height: 64px; background: #fffbeb; border-color: #fde68a; }
.uef-notes-tag { font-size: .68rem; font-weight: 600; color: #92400e; background: #fef3c7; border-radius: 6px; padding: 1px 6px; margin-left: 6px; text-transform: none; letter-spacing: 0; }
.uef-input:disabled { background: var(--nested-bg, #f8fafc); color: var(--slate, #64748b); cursor: not-allowed; }
select.uef-input { cursor: pointer; }

.uef-sep { height: 1px; background: var(--hairline, rgba(0,0,0,.08)); margin: 18px 0; }

/* Blöcke */
.uef-block { margin-bottom: 18px; }
.uef-block:last-child { margin-bottom: 0; }
.uef-block-title {
    display: block;
    font-size: .68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .05em;
    color: var(--color-text-muted, #94a3b8);
    margin-bottom: 9px;
}
.uef-hint {
    display: block;
    margin-top: 8px;
    color: var(--slate, #64748b);
    font-size: .78rem;
    line-height: 1.4;
}
.uef-empty { color: var(--slate, #64748b); font-size: .82rem; }
.uef-link-btn {
    display: inline-flex;
    align-items: center;
    padding: 7px 14px;
    border: 1px solid var(--color-border, rgba(0,0,0,.08));
    border-radius: var(--radius-md, 8px);
    background: var(--color-bg-elevated, #fff);
    color: var(--color-primary, #1e3a5f);
    font-size: .85rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
}
.uef-link-btn:hover:not(:disabled) { border-color: var(--color-primary, #1e3a5f); }
.uef-link-btn:disabled { color: var(--color-text-muted, #94a3b8); cursor: not-allowed; }

/* Häkchen-Pillen */
.uef-pills { display: flex; flex-wrap: wrap; gap: 8px; }
.uef-auto { display: grid; grid-template-columns: minmax(110px, 160px) 110px 1fr; align-items: center; gap: 10px; margin-top: 8px; }
.uef-auto-name { font-size: .85rem; font-weight: 500; color: var(--slate, #475569); }
.uef-auto-sel { padding: 4px 8px; font-size: .85rem; }
.uef-auto-why { font-size: .8rem; color: var(--slate, #64748b); }
.uef-auto-why.is-on { color: var(--color-success, #15803d); }
.uef-auto-why.is-off { color: var(--color-text-muted, #94a3b8); }
@media (max-width: 560px) { .uef-auto { grid-template-columns: 1fr 110px; } .uef-auto-why { grid-column: 1 / -1; margin-top: -4px; } }
.uef-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 14px;
    border: 1px solid var(--hairline, #e2e8f0);
    border-radius: 999px;
    background: var(--nested-bg, #f8fafc);
    cursor: pointer;
    user-select: none;
    transition: background .15s, border-color .15s;
}
.uef-pill:hover { border-color: var(--slate, #94a3b8); }
.uef-pill input { width: 15px; height: 15px; accent-color: var(--brand-gold); cursor: pointer; margin: 0; }
.uef-pill span { font-size: .85rem; font-weight: 500; color: var(--slate, #475569); white-space: nowrap; }
.uef-pill:has(input:checked) { background: var(--brand-gold-18, rgb(var(--brand-rgb) / .18)); border-color: var(--brand-gold); }
.uef-pill:has(input:checked) span { color: var(--navy, #1e3a5f); font-weight: 600; }
.uef-pill:has(input:disabled) { cursor: default; opacity: .8; }

/* Gruppenliste */
.uef-groups { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 10px; }
.uef-group {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 8px 12px;
    border: 1px solid var(--hairline, #e2e8f0);
    border-radius: 10px;
    background: #fff;
    cursor: pointer;
    user-select: none;
    min-width: 0;
}
.uef-group:hover { border-color: var(--slate, #94a3b8); }
.uef-group input { width: 15px; height: 15px; accent-color: var(--brand-gold); cursor: pointer; margin: 0; flex: 0 0 auto; }
.uef-group-dot { width: 10px; height: 10px; border-radius: 50%; flex: 0 0 auto; }
.uef-group-name {
    font-size: .85rem;
    color: var(--color-text, #1e293b);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.uef-group:has(input:checked) { background: var(--brand-gold-18, rgb(var(--brand-rgb) / .18)); border-color: var(--brand-gold); }
.uef-group:has(input:checked) .uef-group-name { font-weight: 600; }

@media (max-width: 720px) {
    .uef-grid, .uef-groups { grid-template-columns: 1fr; }
}
`;
    document.head.appendChild(style);
}
