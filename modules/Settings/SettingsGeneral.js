/**
 * /modules/Settings/SettingsGeneral.js
 * Settings → General: EINE Seite mit Karten (Church info, Contacts, Music defaults,
 * PDF output, System, AI). Alle Werte liegen in AppConfig (configService) — außer dem
 * Anthropic-API-Key: der geht über api/ai-settings.php in den Secrets-Ordner (nur Admins).
 *
 * Speichern: einheitlich pro Feld — Textfelder bei change/Enter, Auswahllisten und Schalter
 * sofort. Neben dem Feld steht der Zustand („Saving…", „Saved", Fehler). configService.set()
 * wirft nicht, sondern liefert false — das Ergebnis wird immer geprüft.
 *
 * Lifecycle: init() rendert bei jedem Besuch frisch in das Panel; Listener hängen nur an der
 * neu erzeugten Seitenwurzel (kein Stapeln). SearchableSelect-Dropdowns hängen am body und
 * werden vor jedem Neurendern abgebaut.
 */

import { createSearchableSelect } from '/src/components/SearchableSelect.js';
import { notify } from '/src/core/notifications.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { escapeHtml, isValidEmail } from '/src/core/utils.js';
import { formatInstant } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { isActive } from '/src/core/user-roles.js';
import { apiFetch } from '/src/core/api-client.js';
import { DUTY_PAY_START_KEY } from '/src/core/payroll-rules.js';
import { confirm } from '/src/core/confirmDialog.js';

// ============================================================
// KATALOGE — Markup, Beschriftungen und Speichern entstehen daraus
// ============================================================

const CHURCH_FIELDS = [
    ['church_full_name', 'Full name', 'e.g. St. Ignatius Martyr Catholic Church'],
    ['church_address', 'Address', 'e.g. 126 W Oltorf St, Austin, TX 78704'],
    ['church_phone', 'Phone', 'e.g. (512) 442-3522'],
];

/** Kontakt-Auswahllisten: [AppConfig-Key, Beschriftung, darf alle aktiven Benutzer zeigen] */
const CONTACTS = [
    ['contact_priest', 'Priest', true],
    ['contact_office', 'Office', true],
    ['contact_music_office_assistant', 'Music Office Assistant', true],   // bekommt immer die Payroll-Erinnerung
    ['contact_advertising', 'Advertising', false],
    ['contact_principal_organist', 'Principal organist', false],
    ['contact_liturgical_coordinator', 'Liturgical coordinator', false],
    ['contact_funeral_coordinator', 'Funeral coordinator', true],
    ['contact_wedding_portal', 'Wedding portal notifications', true],   // bekommt Mail + Glocke bei jeder Einreichung im Wedding Portal (seit 25.10.2026)
];

/**
 * Payroll: Standard-Honorare je Rolle (persönlicher Satz im Benutzer schlägt sie, außer ein
 * Kantor-/Organisten-Standard ist 0 = Rolle unbezahlt) und der Stichtag für Kantoren/Organisten
 * (payroll-rules.js). Hochzeit/Beerdigung/Quinceañera laufen nie über die Payroll.
 * [key, Rolle, Art]
 */
const PAYROLL_DEFAULT_FIELDS = [
    ['payroll_fee_section_leader_service', 'Section leader', 'service'],
    ['payroll_fee_section_leader_rehearsal', 'Section leader', 'rehearsal'],
    ['payroll_fee_cantor_service', 'Cantor', 'service'],
    ['payroll_fee_organist_service', 'Organist', 'service'],
    ['payroll_fee_organist_rehearsal', 'Organist', 'rehearsal'],
];

/**
 * Beschriftungen für Meldungen + Metadaten für Keys, die es in AppConfig evtl. noch nicht gibt
 * (werden beim ersten Speichern damit angelegt statt generisch über configService.set()).
 */
const CONFIG_META = {
    church_full_name: { label: 'Church full name' },
    church_address: { label: 'Church address' },
    church_phone: { label: 'Church phone' },
    contact_music_director: { label: 'Music Director' },
    music_director_name: { label: 'Music Director name' },
    music_director_title: { label: 'Music Director title' },
    admin_email: { label: 'Admin email' },
    contact_priest: { label: 'Priest' },
    contact_office: { label: 'Office' },
    contact_music_office_assistant: { label: 'Music Office Assistant' },
    contact_advertising: { label: 'Advertising' },
    contact_principal_organist: { label: 'Principal organist' },
    contact_liturgical_coordinator: { label: 'Liturgical coordinator' },
    contact_funeral_coordinator: { label: 'Funeral coordinator' },
    contact_wedding_portal: { label: 'Wedding portal notifications', description: 'Receives the email and bell notice when a couple submits or changes their music in the wedding portal. Empty = the Music Director.' },
    school_psalm_collection: { label: 'School Mass psalm collection' },
    school_hymnal: { label: 'School Mass hymnal' },
    school_default_gloria: { label: 'School Mass Gloria default' },
    school_default_gospel: { label: 'School Mass Gospel Acclamation default' },
    cantor_welcome_wedding: {
        label: 'Cantor welcome (weddings)', category: 'pdf',
        description: 'Standard welcome the cantor reads at weddings and quinceañeras. Printed on its own page in the Cantor PDF.'
    },
    cantor_welcome_funeral: {
        label: 'Cantor welcome (funerals)', category: 'pdf',
        description: 'Standard welcome the cantor reads at funerals. Printed on its own page in the Cantor PDF.'
    },
    pdf_include_acclamations: {
        label: 'Acclamations in PDFs', type: 'boolean',
        description: 'Print Kyrie, Gloria, Holy, Mystery of Faith, Amen and Lamb of God in the generated Choir PDF. Cantor and Organist PDFs always contain them.'
    },
    pdf_include_choir_piece: {
        label: 'Choir piece in PDFs', type: 'boolean',
        description: 'Print the choir\'s Offertory piece in the generated Choir PDF. Cantor and Organist PDFs always contain it.'
    },
    pdf_include_children_dismissal: {
        label: "Children's Dismissal in PDFs", type: 'boolean',
        description: "Print the Children's Dismissal in the generated Choir PDF. Cantor and Organist PDFs always contain it."
    },
    pdf_include_ocia_dismissal: {
        label: 'OCIA Dismissal in PDFs', type: 'boolean',
        description: 'Print the OCIA Dismissal in the generated Choir PDF. Cantor and Organist PDFs always contain it.'
    },
    ...Object.fromEntries(PAYROLL_DEFAULT_FIELDS.map(([key, role, kind]) => [key, {
        label: `Default ${role.toLowerCase()} ${kind} fee`, type: 'number', category: 'payroll',
        description: `Paid per ${kind} unless the person has their own ${kind} fee (USD).`
    }])),
    availability_start: {
        label: 'Planning period start', type: 'date',
        description: 'Start of the current planning period (absence requests, schedules).'
    },
    availability_end: {
        label: 'Planning period end', type: 'date',
        description: 'End of the current planning period: absence requests, Dashboard and the cantor/choir schedules run until this date.'
    },
    [DUTY_PAY_START_KEY]: {
        label: 'Cantor and organist pay starts', type: 'date', category: 'payroll',
        description: 'Services before this date get no cantor or organist payroll lines. Empty = no start date.'
    },
};

const CHECK_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

// ============================================================
// STATE
// ============================================================

let initRun = 0;
let data = { all: [], active: [], staff: [], psalmCollections: [], alleluiaWorks: [] };
const selectsByKey = new Map();     // AppConfig-Key → SearchableSelect
const showAllUsers = new Set();     // Kontakt-Keys, bei denen der Nutzer „alle aktiven" gewählt hat
const statusTimers = new WeakMap();

export async function initGeneral(panel) {
    const run = ++initRun;
    destroySelects();

    const [usersData, worksData, categoryData] = await Promise.all([
        dataService.load('Benutzer').catch(() => []),
        dataService.load('Works').catch(() => []),
        dataService.load('Category').catch(() => []),
        configService.waitFor(),
    ]);
    if (run !== initRun || !panel.isConnected) return;

    const all = (usersData || []).map(u => (u.fields ? { id: u.id, ...u.fields } : u)).sort(byName);
    data = {
        all,
        active: all.filter(u => isActive(u)),
        staff: all.filter(u => isActive(u) && asBool(u.Staff)),
        // Nur Werke der Psalm-Kategorie mit Untereinträgen — ein Einzelstück als Sammelband
        // würde das Dropdown im Dienst leerlaufen lassen.
        psalmCollections: buildPsalmCollections(worksData || [], categoryData || []),
        alleluiaWorks: buildAlleluiaWorks(worksData || [], categoryData || []),
    };

    render(panel);
}

// ============================================================
// DATEN-HELFER
// ============================================================

function asBool(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0 || v == null) return false;
    const s = String(v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes' || s === 'ja';
}

const idOf = (u) => String(u.id ?? u.BenutzerID);
const nameOf = (u) => `${u.Nachname || ''}, ${u.Vorname || ''}`.trim().replace(/^,\s*/, '').replace(/,\s*$/, '') || u.Email || 'Unnamed';

function byName(a, b) {
    return `${a.Nachname || ''} ${a.Vorname || ''}`.trim().toLowerCase()
        .localeCompare(`${b.Nachname || ''} ${b.Vorname || ''}`.trim().toLowerCase());
}

/** Rohwert aus AppConfig ('' wenn der Key fehlt) — get() ersetzt leere Werte durch den Default. */
function rawConfig(key) {
    const entry = configService.getAll().find(c => c.key === key);
    return entry ? String(entry.value ?? '') : null;
}

const labelFor = (key) => CONFIG_META[key]?.label || key;

// Psalm-Sammelbände: Top-Level-Werke der Psalm-Kategorie mit mindestens einem Untereintrag.
function buildPsalmCollections(worksData, categoryData) {
    const psalmCatIds = new Set(
        categoryData
            .filter(c => /psalm/i.test(String(c.Category ?? c.fields?.Category ?? '')))
            .map(c => String(c.CategoryID ?? c.id))
    );
    const childCount = new Map();
    for (const w of worksData) {
        const pid = w.ParentWorkID ?? w.fields?.ParentWorkID;
        if (pid) childCount.set(String(pid), (childCount.get(String(pid)) || 0) + 1);
    }
    return worksData
        .filter(w => {
            const id = String(w.WorksID ?? w.id ?? '');
            const cat = String(w.CategoryID ?? w.fields?.CategoryID ?? '');
            const pid = w.ParentWorkID ?? w.fields?.ParentWorkID;
            return id && !pid && psalmCatIds.has(cat) && (childCount.get(id) || 0) > 0;
        })
        .map(w => ({
            id: String(w.WorksID ?? w.id),
            title: String(w.Title ?? w.fields?.Title ?? 'Untitled'),
            count: childCount.get(String(w.WorksID ?? w.id)) || 0
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
}

// Werke der Alleluia-Kategorie (Gospel Acclamation) — flach, alphabetisch.
function buildAlleluiaWorks(worksData, categoryData) {
    const catIds = new Set(
        categoryData
            .filter(c => /alleluia/i.test(String(c.Category ?? c.fields?.Category ?? '')))
            .map(c => String(c.CategoryID ?? c.id))
    );
    return worksData
        .filter(w => catIds.has(String(w.CategoryID ?? w.fields?.CategoryID ?? '')))
        .map(w => ({ id: String(w.WorksID ?? w.id), title: String(w.Title ?? w.fields?.Title ?? 'Untitled') }))
        .filter(w => w.id)
        .sort((a, b) => a.title.localeCompare(b.title));
}

// ============================================================
// RENDER
// ============================================================

function render(panel) {
    panel.innerHTML = `
        <div class="settings-page gen-page">
            <header class="settings-page-head">
                <h2>General</h2>
                <p class="settings-page-desc">Church details, contacts and defaults used across the app,
                    in emails and in generated PDFs. Every change is saved as soon as you leave the field.</p>
            </header>
            <div class="gen-cards">
                ${renderChurchCard()}
                ${renderContactsCard()}
                ${renderMusicDefaultsCard()}
                ${renderPlanningCard()}
                ${renderPayrollCard()}
                ${renderPdfCard()}
                ${renderWelcomeCard()}
                ${renderSystemCard()}
                ${renderAiCard()}
            </div>
        </div>`;

    const root = panel.querySelector('.gen-page');
    bindPage(root);
    mountSelects(root);
    updateAdminEmailHint(root);
    if (!String(rawConfig('admin_email') || '').trim()) setStatus(root, 'admin_email', 'error', 'Required');
    loadAiStatus(root);
}

const statusSlot = (key) => `<span class="gen-status" data-status="${escapeHtml(key)}" aria-live="polite"></span>`;

function fieldHead(id, key, label, { required = false } = {}) {
    const mark = required ? ' <span class="gen-req" aria-hidden="true">*</span>' : '';
    return `<div class="gen-field-head"><label for="${id}">${escapeHtml(label)}${mark}</label>${statusSlot(key)}</div>`;
}

function textField(key, label, placeholder, { type = 'text', value } = {}) {
    const id = `gen_${key}`;
    const v = value ?? rawConfig(key) ?? '';
    return `
        <div class="field-group gen-field">
            ${fieldHead(id, key, label)}
            <input type="${type}" class="field-input" id="${id}" data-text-key="${escapeHtml(key)}"
                   value="${escapeHtml(v)}" placeholder="${escapeHtml(placeholder || '')}" autocomplete="off">
        </div>`;
}

function card(title, desc, body, extraClass = '') {
    return `
        <section class="settings-card gen-card ${extraClass}">
            <header class="settings-card-head"><h3>${escapeHtml(title)}</h3></header>
            <div class="gen-card-body">
                ${desc ? `<p class="gen-card-desc">${desc}</p>` : ''}
                ${body}
            </div>
        </section>`;
}

function renderChurchCard() {
    return card('Church info', 'Shown in email footers, PDFs and the app header.', `
        <div class="gen-grid">
            ${CHURCH_FIELDS.map(([key, label, ph]) => textField(key, label, ph)).join('')}
        </div>`);
}

/** Optionen einer Benutzer-Auswahl. Ein gewählter Benutzer, den der Filter ausblendet, bleibt sichtbar. */
function userOptions(key, allowAll) {
    const selected = String(rawConfig(key) || '');
    const pool = (allowAll && showAll(key)) ? data.active : data.staff;
    const list = pool.map(u => ({ id: idOf(u), label: nameOf(u) }));
    if (selected && !list.some(o => o.id === selected)) {
        const u = data.all.find(x => idOf(x) === selected);
        const note = !u ? '' : (!isActive(u) ? ' (inactive)' : (!asBool(u.Staff) ? ' (not staff)' : ''));
        list.unshift({ id: selected, label: u ? `${nameOf(u)}${note}` : `Unknown user #${selected}` });
    }
    return `<option value="">– None –</option>` + list.map(o =>
        `<option value="${escapeHtml(o.id)}"${o.id === selected ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

/** „Alle aktiven Benutzer" an, wenn gewählt ODER der gespeicherte Kontakt kein Staff ist. */
function showAll(key) {
    if (showAllUsers.has(key)) return true;
    const selected = String(rawConfig(key) || '');
    if (!selected) return false;
    const u = data.all.find(x => idOf(x) === selected);
    return !!u && isActive(u) && !asBool(u.Staff);
}

function userSelectField(key, label, allowAll) {
    const id = `gen_${key}`;
    return `
        <div class="field-group gen-field">
            ${fieldHead(id, key, label)}
            <div class="gen-select-host" data-select-host="${escapeHtml(key)}">
                <select class="field-select" id="${id}" data-user-select="${escapeHtml(key)}" data-allow-all="${allowAll ? '1' : ''}">
                    ${userOptions(key, allowAll)}
                </select>
            </div>
            ${allowAll ? `
            <label class="checkbox-inline gen-allusers">
                <input type="checkbox" data-allusers="${escapeHtml(key)}"${showAll(key) ? ' checked' : ''}>
                Choose from all active users
            </label>` : ''}
        </div>`;
}

function renderContactsCard() {
    const desc = `The lists show <strong>active users marked as Staff</strong> (Settings &rarr; Users &rarr; Roles).
        Priest, Office and Music Office Assistant can also be chosen from all active users. These contacts appear in emails, PDFs and service details.
        <strong>Wedding portal notifications</strong> gets the email when a couple submits their music (empty = the Music Director).`;
    return card('Contacts', desc, `
        <div class="gen-grid">
            ${userSelectField('contact_music_director', 'Music Director', false)}
            ${textField('music_director_title', 'Music Director title', 'e.g. Director of Worship & Sacred Music')}
            <div class="field-group gen-field gen-field-wide">
                ${fieldHead('gen_admin_email', 'admin_email', 'Admin email', { required: true })}
                <input type="email" class="field-input" id="gen_admin_email" data-admin-email required aria-required="true"
                       value="${escapeHtml(rawConfig('admin_email') || '')}" placeholder="name@example.org" autocomplete="off">
                <p class="gen-hint">Receives absence and payment requests and appears on the choir schedule and in
                    One &amp; Done invitations. Picking a Music Director fills it in only while it is empty.</p>
                <p class="gen-hint" data-role="md-email-hint" hidden></p>
            </div>
            ${CONTACTS.map(([key, label, allowAll]) => userSelectField(key, label, allowAll)).join('')}
        </div>`);
}

function renderMusicDefaultsCard() {
    const psalm = String(rawConfig('school_psalm_collection') || '');
    const gloria = String(rawConfig('school_default_gloria') || '');
    const gospel = String(rawConfig('school_default_gospel') || '');
    const hymnal = String(rawConfig('school_hymnal') || '');
    const hymnals = (dataService.get('Hymnals') || []).map(h => h.fields || h)
        .map(h => ({ id: String(h.HymnalsID ?? h.id), name: String(h.Name || '') })).filter(h => h.name)
        .sort((a, b) => a.name.localeCompare(b.name));
    const hymnalOpts = hymnals.map(h => `<option value="${escapeHtml(h.id)}"${hymnal === h.id ? ' selected' : ''}>${escapeHtml(h.name)}</option>`).join('');

    const psalmOpts = data.psalmCollections.map(c =>
        `<option value="${escapeHtml(c.id)}"${psalm === c.id ? ' selected' : ''}>${escapeHtml(c.title)} (${c.count})</option>`).join('');
    const gospelOpts = data.alleluiaWorks.map(w =>
        `<option value="${escapeHtml(w.id)}"${gospel === w.id ? ' selected' : ''}>${escapeHtml(w.title)}</option>`).join('');
    // Gespeicherter Wert, der nicht mehr in der Liste steht, bleibt sichtbar statt still „leer" zu wirken.
    const missing = (value, list) => value && !list.some(x => x.id === value)
        ? `<option value="${escapeHtml(value)}" selected>Unknown work #${escapeHtml(value)}</option>` : '';

    const select = (key, label, options, hint) => `
        <div class="field-group gen-field">
            ${fieldHead(`gen_${key}`, key, label)}
            <select class="field-select" id="gen_${key}" data-plain-select="${escapeHtml(key)}">${options}</select>
            ${hint ? `<p class="gen-hint">${hint}</p>` : ''}
        </div>`;

    return card('Music defaults', 'Defaults for School Masses <strong>newly created by the plan generator</strong>. Existing services are never changed.', `
        <div class="gen-grid">
            ${select('school_psalm_collection', 'School Mass: responsorial psalm collection',
                `<option value="">All psalms (no restriction)</option>${missing(psalm, data.psalmCollections)}${psalmOpts}`,
                'Only pieces from this collection are offered in the Psalm slot. A psalm already chosen on a service always stays selectable.')}
            ${select('school_hymnal', 'School Mass: hymnal',
                `<option value="">All hymns (no restriction)</option>${hymnalOpts}`,
                'Opening, Offertory, Communion and Closing Hymn offer only this hymnal plus pieces with the occasion “School Service”. A piece already chosen always stays selectable.')}
            ${select('school_default_gloria', 'School Mass: Gloria default', `
                <option value=""${gloria === '' ? ' selected' : ''}>No default</option>
                <option value="-2"${gloria === '-2' ? ' selected' : ''}>Omitted</option>
                <option value="-1"${gloria === '-1' ? ' selected' : ''}>Spoken</option>`)}
            ${select('school_default_gospel', 'School Mass: Gospel Acclamation default',
                `<option value="">No default</option>${missing(gospel, data.alleluiaWorks)}${gospelOpts}`)}
        </div>`);
}

function switchRow(key, label, hint, on, { onText, offText } = {}) {
    const lbl = `gen_lbl_${key}`;
    return `
        <div class="gen-switch-row">
            <div class="gen-switch-text">
                <span class="gen-switch-label" id="${lbl}">${escapeHtml(label)}</span>
                ${hint ? `<span class="gen-switch-hint">${escapeHtml(hint)}</span>` : ''}
            </div>
            ${statusSlot(key)}
            <span class="gen-switch-state${on ? ' is-on' : ''}" data-switch-state="${escapeHtml(key)}"
                  data-on-text="${escapeHtml(onText)}" data-off-text="${escapeHtml(offText)}">${escapeHtml(on ? onText : offText)}</span>
            <label class="gen-switch">
                <input type="checkbox" role="switch" data-switch="${escapeHtml(key)}" aria-labelledby="${lbl}"${on ? ' checked' : ''}>
                <span class="gen-switch-track" aria-hidden="true"></span>
            </label>
        </div>`;
}

// Planungszeitraum — früher im Modul Availability gepflegt (am 04.10.2026 entfernt), die Werte
// nutzen weiterhin Abwesenheiten, Dashboard und die Kantoren-/Chor-Pläne.
function renderPlanningCard() {
    return card('Planning period', 'Absence requests, the Dashboard and the cantor and choir schedules (Services → Download schedule) cover this period.', `
        <div class="gen-grid">
            ${textField('availability_start', 'Start', '', { type: 'date', value: String(rawConfig('availability_start') || '').slice(0, 10) })}
            ${textField('availability_end', 'End', '', { type: 'date', value: String(rawConfig('availability_end') || '').slice(0, 10) })}
        </div>`);
}

function renderPayrollCard() {
    const money = (key, label) => textField(key, label, 'Not set', { type: 'number' });
    return card('Payroll', `Default fees for <strong>Payments</strong>. A fee entered on a person (Settings &rarr; Users &rarr; Payroll)
        wins over the default; enter 0 there for someone who is not paid. <strong>A cantor or organist default of 0 means
        this parish does not pay that role at all</strong> &mdash; section leaders who cantor a service without choir are
        still paid their section leader service fee. Staff members are not paid through payroll. Weddings, funerals and quinceañeras are private arrangements and never
        appear in payroll.`, `
        <div class="gen-grid">
            ${PAYROLL_DEFAULT_FIELDS.map(([key, role, kind]) => money(key, `${role}: ${kind} (USD)`)).join('')}
            ${textField(DUTY_PAY_START_KEY, 'Cantor & organist pay starts on', '', { type: 'date' })}
        </div>`);
}

// Seit 29.09.2026 je Chor (Choir → Edit group, src/core/choir-pdf-settings.js); die alten
// pdf_include_*-Werte gelten dort nur noch als Standard fuer Choere ohne eigene Einstellung.
function renderPdfCard() {
    return card('PDF output', 'What goes into the generated <strong>Choir</strong> PDF is now set for each choir and ensemble: <strong>Choir → Edit group → Choir PDF</strong>. Cantor and Organist PDFs always contain everything.', '');
}

// Begrüßung durch den Kantor (24.10.2026): Standardtext je Feier, eigene Seite im Cantor-PDF.
// Im Hochzeits-/Beerdigungsfenster lässt er sich für die einzelne Feier überschreiben (Feld „Cantor welcome").
function renderWelcomeCard() {
    const area = (key, label) => {
        const id = `gen_${key}`;
        return `
        <div class="field-group gen-field">
            ${fieldHead(id, key, label)}
            <textarea class="field-input" id="${id}" data-text-key="${escapeHtml(key)}" rows="7"
                      style="min-height:150px;height:auto;font-family:inherit;line-height:1.5;resize:vertical;"
                      placeholder="Good morning and welcome to …">${escapeHtml(rawConfig(key) ?? '')}</textarea>
        </div>`;
    };
    return card('Cantor welcome',
        'The welcome the cantor reads before a wedding or funeral. It is printed on its own page in the <strong>Cantor PDF</strong>. For a single wedding or funeral, write a different text in its window (field “Cantor welcome”).', `
        ${area('cantor_welcome_wedding', 'Weddings & quinceañeras')}
        ${area('cantor_welcome_funeral', 'Funerals')}`);
}

function renderSystemCard() {
    return card('System', '', `
        <div class="gen-switch-list">
            <div class="gen-switch-row">
                <div class="gen-switch-text">
                    <span class="gen-switch-label">Parish calendar sync</span>
                    <span class="gen-switch-hint">Weddings from the parish Google calendar are added automatically every day at 5:30 AM and announced via the bell (rehearsals, “NO WEDDINGS” and “Possible” entries are skipped). The calendar always wins: when a wedding moves there, its date and time are updated here too. Open the preview to run a scan by hand.</span>
                </div>
                <button type="button" class="btn btn-secondary gen-btn" data-action="parish-scan">Open preview</button>
            </div>
        </div>`);
}

// ============================================================
// AI (CLAUDE) — eigener Anthropic-API-Key der Pfarrei
// ============================================================

const AI_SETTINGS_URL = '/api/ai-settings.php';

function renderAiCard() {
    return card('AI (Claude)',
        `The AI features (assistant, suggestions, sheet music analysis, insights) run on Claude.
         Enter the parish's own Anthropic API key so usage is billed to the parish account.
         Create one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>.`,
        `<div data-role="ai-body"><p class="gen-hint">Loading…</p></div>`);
}

async function loadAiStatus(root) {
    const body = root.querySelector('[data-role="ai-body"]');
    if (!body) return;
    try {
        paintAi(root, await apiFetch(AI_SETTINGS_URL));
    } catch (err) {
        if (!body.isConnected) return;
        body.innerHTML = `<p class="gen-hint">${err.status === 403
            ? 'Only admins can see and change the AI key.'
            : 'Could not load the AI settings.'}</p>`;
    }
}

function aiStatusText(st) {
    if (st.provider === 'anthropic') {
        const when = st.saved_at ? ` · saved ${formatInstant(st.saved_at, { month: 'numeric', day: 'numeric', year: 'numeric' })}${st.saved_by ? ` by ${st.saved_by}` : ''}` : '';
        return `Using the parish's Anthropic key ${st.masked}${when}.`;
    }
    if (st.provider === 'bedrock') {
        return 'No parish key yet. AI currently runs on a temporary account (AWS Bedrock) that can be switched off at any time — please add a key.';
    }
    return 'AI is switched off: no API key is set.';
}

function paintAi(root, st) {
    const body = root.querySelector('[data-role="ai-body"]');
    if (!body) return;
    const hasSettingsKey = st.source === 'settings';
    const hasKey = st.provider === 'anthropic';
    body.innerHTML = `
        <p class="gen-ai-state ${hasKey ? 'is-ok' : 'is-warn'}">${escapeHtml(aiStatusText(st))}</p>
        <div class="field-group gen-field">
            <div class="gen-field-head"><label for="gen_ai_key">${hasSettingsKey ? 'Replace API key' : 'Anthropic API key'}</label>${statusSlot('ai_key')}</div>
            <div class="gen-ai-row">
                <input type="password" class="field-input" id="gen_ai_key" data-ai-key
                       placeholder="sk-ant-…" autocomplete="off" spellcheck="false">
                <button type="button" class="btn btn-primary gen-btn" data-action="ai-save">Save &amp; test</button>
            </div>
            <p class="gen-hint">The key is checked with Anthropic before it is saved. It is stored on the server only and never shown again.</p>
        </div>
        ${hasKey || hasSettingsKey ? `
        <div class="gen-ai-row">
            ${hasKey ? '<button type="button" class="btn btn-secondary gen-btn" data-action="ai-test">Test connection</button>' : ''}
            ${hasSettingsKey ? '<button type="button" class="btn btn-secondary gen-btn" data-action="ai-remove">Remove key</button>' : ''}
        </div>` : ''}`;
}

async function onAiSave(root, btn) {
    const input = root.querySelector('[data-ai-key]');
    const key = (input?.value || '').trim();
    if (!key) { setStatus(root, 'ai_key', 'error', 'Enter a key'); input?.focus(); return; }
    btn.disabled = true;
    setStatus(root, 'ai_key', 'saving');
    try {
        const st = await apiFetch(AI_SETTINGS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'save', key }),
        });
        if (!root.isConnected) return;
        paintAi(root, st);
        setStatus(root, 'ai_key', 'saved');
        notify.success('API key saved — AI now runs on the parish account.');
    } catch (err) {
        logger.error('[SettingsGeneral] Saving AI key failed', err);
        if (!root.isConnected) return;
        btn.disabled = false;
        setStatus(root, 'ai_key', 'error', 'Not saved');
        notify.error(err.message || 'The API key could not be saved.');
    }
}

async function onAiTest(btn) {
    btn.disabled = true;
    try {
        const r = await apiFetch(AI_SETTINGS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'test' }),
        });
        if (r.ok) notify.success('Connection to Claude works.');
        else notify.error(`Anthropic says: ${r.error || 'key not accepted'}`);
    } catch (err) {
        notify.error(err.message || 'The test failed.');
    } finally {
        if (btn.isConnected) btn.disabled = false;
    }
}

async function onAiRemove(root, btn) {
    const ok = await confirm({
        title: 'Remove API key',
        message: 'Remove the parish Anthropic key? AI features stop working unless another account is configured on the server.',
        confirmText: 'Remove', danger: true,
    });
    if (!ok) return;
    btn.disabled = true;
    try {
        const st = await apiFetch(AI_SETTINGS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'remove' }),
        });
        if (root.isConnected) paintAi(root, st);
        notify.success('API key removed.');
    } catch (err) {
        if (btn.isConnected) btn.disabled = false;
        notify.error(err.message || 'The key could not be removed.');
    }
}

// ============================================================
// SPEICHERN + ZUSTANDSANZEIGE
// ============================================================

function setStatus(root, key, kind, text = '') {
    const el = root?.querySelector(`[data-status="${CSS.escape(key)}"]`);
    if (!el) return;
    clearTimeout(statusTimers.get(el));
    el.className = kind ? `gen-status is-${kind}` : 'gen-status';
    el.innerHTML = kind === 'saving' ? 'Saving…'
        : kind === 'saved' ? `${CHECK_SVG}<span>Saved</span>`
        : kind === 'error' ? escapeHtml(text || 'Not saved')
        : '';
    if (kind === 'error') el.setAttribute('role', 'alert'); else el.removeAttribute('role');
    if (kind === 'saved') {
        statusTimers.set(el, setTimeout(() => {
            if (!el.isConnected) return;
            el.className = 'gen-status';
            el.innerHTML = '';
        }, 2500));
    }
}

/**
 * Einen AppConfig-Wert speichern. Unverändert → nichts tun. Fehlender Key mit Metadaten →
 * sauber anlegen. Liefert true/false; Fehler werden am Feld und als Meldung angezeigt.
 */
async function saveConfig(root, key, value, statusKey = key) {
    const next = String(value ?? '');
    const raw = rawConfig(key);
    if ((raw ?? '') === next) return true;

    setStatus(root, statusKey, 'saving');
    let ok = false;
    try {
        const meta = CONFIG_META[key];
        if (raw === null && meta) {
            ok = await configService.create({
                key, value: next, type: meta.type || 'text', category: meta.category || 'general',
                label: meta.label || key, description: meta.description || ''
            });
        } else {
            ok = await configService.set(key, next);
        }
    } catch (err) {
        logger.error(`[SettingsGeneral] Saving "${key}" failed`, err);
        ok = false;
    }

    if (root?.isConnected) setStatus(root, statusKey, ok ? 'saved' : 'error', ok ? '' : 'Not saved');
    if (!ok) notify.error(`${labelFor(key)} could not be saved. Please try again.`);
    return ok;
}

// ============================================================
// EVENTS
// ============================================================

function bindPage(root) {
    // Textfelder: change feuert beim Verlassen, wenn sich etwas geändert hat
    root.addEventListener('change', async (e) => {
        const t = e.target;
        if (t.matches('[data-text-key]')) {
            t.value = t.value.trim();
            await saveConfig(root, t.dataset.textKey, t.value);
            return;
        }
        if (t.matches('[data-admin-email]')) {
            await onAdminEmailChange(root, t);
            return;
        }
        if (t.matches('[data-plain-select]')) {
            const key = t.dataset.plainSelect;
            const before = rawConfig(key) ?? '';
            const ok = await saveConfig(root, key, t.value);
            if (!ok && t.isConnected) t.value = before;
            return;
        }
        if (t.matches('[data-switch]')) {
            await onSwitchChange(root, t);
            return;
        }
        if (t.matches('[data-allusers]')) {
            const key = t.dataset.allusers;
            if (t.checked) showAllUsers.add(key); else showAllUsers.delete(key);
            remountUserSelect(root, key);
        }
    });

    root.addEventListener('keydown', (e) => {
        // Mehrzeilige Felder (Cantor welcome): Enter = neue Zeile, gespeichert wird beim Verlassen
        if (e.key === 'Enter' && e.target.matches('[data-text-key], [data-admin-email]') && e.target.tagName !== 'TEXTAREA') {
            e.preventDefault();
            e.target.blur();
        }
        if (e.key === 'Enter' && e.target.matches('[data-ai-key]')) {
            e.preventDefault();
            const btn = root.querySelector('[data-action="ai-save"]');
            if (btn && !btn.disabled) onAiSave(root, btn);
        }
    });

    root.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        if (btn.dataset.action === 'ai-save') { await onAiSave(root, btn); return; }
        if (btn.dataset.action === 'ai-test') { await onAiTest(btn); return; }
        if (btn.dataset.action === 'ai-remove') { await onAiRemove(root, btn); return; }
        if (btn.dataset.action === 'parish-scan') {
            const { openParishCalendarSync } = await import('/modale/ParishCalendarSync.js');
            openParishCalendarSync();
        }
        if (btn.dataset.action === 'use-md-email') {
            const md = musicDirectorUser();
            const input = root.querySelector('#gen_admin_email');
            if (md?.Email && input) {
                input.value = String(md.Email).trim();
                await onAdminEmailChange(root, input);
            }
        }
    });
}

async function onSwitchChange(root, input) {
    const key = input.dataset.switch;
    const on = input.checked;
    updateSwitchState(root, key, on);
    input.disabled = true;
    const saved = await saveConfig(root, key, on ? 'true' : 'false');
    if (!input.isConnected) return;
    input.disabled = false;
    if (!saved) {
        input.checked = !on;
        updateSwitchState(root, key, !on);
    }
}

function updateSwitchState(root, key, on) {
    const el = root.querySelector(`[data-switch-state="${CSS.escape(key)}"]`);
    if (!el) return;
    el.classList.toggle('is-on', on);
    el.textContent = on ? el.dataset.onText : el.dataset.offText;
}

async function onAdminEmailChange(root, input) {
    const previous = rawConfig('admin_email') || '';
    const value = input.value.trim();
    if (!value) {
        // Nie leer schreiben: Anträge und Abwesenheiten würden sonst an niemanden gehen.
        input.value = previous;
        setStatus(root, 'admin_email', 'error', 'Required');
        notify.error('The admin email cannot be empty.');
        return;
    }
    if (!isValidEmail(value)) {
        setStatus(root, 'admin_email', 'error', 'Invalid email');
        return;
    }
    input.value = value;
    await saveConfig(root, 'admin_email', value);
    updateAdminEmailHint(root);
}

function musicDirectorUser() {
    const id = String(rawConfig('contact_music_director') || '');
    return id ? data.all.find(u => idOf(u) === id) || null : null;
}

/** Hinweis „Music Director's email is …" mit Übernahme-Knopf, wenn beide auseinanderlaufen. */
function updateAdminEmailHint(root) {
    const hint = root?.querySelector('[data-role="md-email-hint"]');
    if (!hint) return;
    const md = musicDirectorUser();
    const mdEmail = String(md?.Email || '').trim();
    const admin = String(rawConfig('admin_email') || '').trim();
    if (!mdEmail || mdEmail.toLowerCase() === admin.toLowerCase()) {
        hint.hidden = true;
        hint.innerHTML = '';
        return;
    }
    hint.hidden = false;
    hint.innerHTML = `The Music Director's email is ${escapeHtml(mdEmail)}.
        <button type="button" class="gen-link-btn" data-action="use-md-email">Use it as admin email</button>`;
}

async function onMusicDirectorChange(root, value) {
    const before = rawConfig('contact_music_director') ?? '';
    const ok = await saveConfig(root, 'contact_music_director', value || '');
    if (!ok) selectsByKey.get('contact_music_director')?.setValue(before);
    const user = ok && value ? data.all.find(u => idOf(u) === String(value)) : null;
    if (user) {
        const fullName = `${user.Vorname || ''} ${user.Nachname || ''}`.trim();
        if (fullName) await saveConfig(root, 'music_director_name', fullName, 'contact_music_director');
        // admin_email nur vorbefüllen, solange sie leer ist — nie still überschreiben.
        const email = String(user.Email || '').trim();
        if (email && !String(rawConfig('admin_email') || '').trim()) {
            if (await saveConfig(root, 'admin_email', email)) {
                const input = root.querySelector('#gen_admin_email');
                if (input) input.value = email;
            }
        }
    }
    updateAdminEmailHint(root);
}

// ============================================================
// SEARCHABLE SELECTS (Kontakte)
// ============================================================

function mountSelects(root) {
    root.querySelectorAll('select[data-user-select]').forEach(el => mountUserSelect(root, el));
}

function mountUserSelect(root, el) {
    const key = el.dataset.userSelect;
    const inst = createSearchableSelect(el, {
        placeholder: '– None –',
        onChange: async (value) => {
            if (key === 'contact_music_director') {
                await onMusicDirectorChange(root, value);
                return;
            }
            const before = rawConfig(key) ?? '';
            const ok = await saveConfig(root, key, value || '');
            if (!ok && selectsByKey.get(key) === inst) inst.setValue(before);
        }
    });
    if (inst) selectsByKey.set(key, inst);
}

/** Auswahlliste nach Umschalten „alle aktiven Benutzer" neu aufbauen. */
function remountUserSelect(root, key) {
    const host = root.querySelector(`[data-select-host="${CSS.escape(key)}"]`);
    if (!host) return;
    selectsByKey.get(key)?.destroy();
    selectsByKey.delete(key);
    const allowAll = !!CONTACTS.find(([k]) => k === key)?.[2];
    host.innerHTML = `<select class="field-select" id="gen_${escapeHtml(key)}" data-user-select="${escapeHtml(key)}" data-allow-all="${allowAll ? '1' : ''}">${userOptions(key, allowAll)}</select>`;
    mountUserSelect(root, host.querySelector('select'));
}

function destroySelects() {
    for (const inst of selectsByKey.values()) {
        try { inst.destroy(); } catch (err) { logger.warn('[SettingsGeneral] select cleanup failed', err); }
    }
    selectsByKey.clear();
}
