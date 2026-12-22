/**
 * /modules/Settings/SettingsEmailTemplates.js
 * E-Mail-Vorlagen: links Liste (nach Bereich gruppiert, Suche + Filter), rechts Editor mit
 * Betreff, Text, Platzhalter-Chips, Live-Vorschau mit Beispielwerten, Warnung bei Platzhaltern,
 * die der Auslöser nicht ersetzt, „Used by" (echte Auslöser) und Test-Mail an die eigene Adresse.
 *
 * Datenformat (unverändert, die Sender lesen es direkt über configService):
 *   email_<templateId>_subject / email_<templateId>_body   → Inhalt
 *   email_context_<contextId>                             → welche Vorlage ein Auslöser nutzt
 *   email_custom_templates                                → JSON-Registry [{id,title,description}]
 *   email_oneanddone_choirs                               → JSON [ChoirID] (One & Done Empfänger)
 * Sender: modale/ServiceMailHelper.js, src/core/behaviors/service-emails.js, modules/Services/Services.js,
 *         src/core/choir-schedule-mail.js
 */

import { showModal } from './Settings.js';
import { configService } from '/src/core/config-service.js';
import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';

// ============================================================
// BEREICHE (Filter/Gruppen der Liste)
// ============================================================
const CATEGORIES = [
    { key: 'service', label: 'Service music' },
    { key: 'scheduling', label: 'Scheduling' },
    { key: 'notifications', label: 'Notifications' },
    { key: 'custom', label: 'Custom' },
];

// ============================================================
// AUSLÖSER (Kontexte)
// Zuordenbar = Sender lösen die Vorlage über email_context_<id> auf (resolveTemplateId).
// Dynamische Kontexte kommen aus den Layout-JSONs (Behaviors), statische sind fest im Code.
// ============================================================
const STATIC_CONTEXTS = [
    { id: 'substitute', label: 'Substitute request', where: 'Services → cantor asks colleagues for a substitute', defaultTemplate: 'substitute' },
    { id: 'room', label: 'Room reservation', where: 'Services → room reservation request to the office', defaultTemplate: 'room' },
    { id: 'schedule', label: 'Cantor schedule', where: 'Services → “Email Schedule” to all cantors', defaultTemplate: 'schedule' },
    { id: 'choir_schedule', label: 'Choir schedule', where: 'Services / Choir → “Email Schedule” to a choir', defaultTemplate: 'choir_schedule' },
];

// Feste Auslöser ohne Zuordnung (Sender lesen die Vorlagen-ID direkt)
const FIXED_TRIGGERS = {
    funeral_cantor: [{ label: 'Funeral — cantor assigned', where: 'Services → sent automatically to the chosen contact (Settings → Automations)', funeral: true }],
    funeral_cantor_changed: [{ label: 'Funeral — cantor changed', where: 'Services → sent automatically to the chosen contact (Settings → Automations)', funeral: true }],
    oneanddone: [{ label: 'One-and-Done invitation drafts', where: 'Settings → Automations → drafts 14 and 7 days before each service of the One & Done choir' }],
};

// ============================================================
// EINGEBAUTE VORLAGEN
// Platzhalter-Listen = was der jeweilige Sender WIRKLICH ersetzt (geprüft 13.09.2026).
// Werte aus den Einstellungen, die der Sender NICHT als Platzhalter ersetzt (Name, Kirche,
// Honorare), stehen als [[setting:key|fallback]] / [[money:key]] im Standardtext und werden beim
// Anzeigen/Zurücksetzen aus General-Settings eingesetzt — so steht nichts Persönliches im Code.
// ============================================================
const BUILTIN_TEMPLATES = [
    {
        id: 'cantor',
        category: 'service',
        title: 'PDF for Cantor',
        description: 'Email with the music PDFs for the cantors of a service weekend',
        defaultSubject: 'Music for {feast} - {serviceDate}',
        defaultBody: '{greeting}<br><br>Please find attached the music for the upcoming services:<br><br><strong>Cantor Schedule for this weekend:</strong><br><strong>Feast:</strong> {feast}<br>{kantorSchedule}<br>Please review the attached PDFs and let me know if you have any questions.<br><br>Best regards,<br>{userName}',
        placeholders: ['{greeting}', '{cantorFirstName}', '{feast}', '{serviceDate}', '{kantorSchedule}', '{userName}']
    },
    {
        id: 'casual_cantor',
        category: 'service',
        title: 'PDF for Cantor (Wedding/Funeral)',
        description: 'Email with the music PDFs to the cantor of a wedding or funeral — personal greeting, the signature closes the mail',
        defaultSubject: 'Music for {feast} - {serviceDate}',
        defaultBody: 'Hi {cantorFirstName},<br><br>Please find attached the music for the upcoming services:<br><br><strong>Cantor Schedule for this weekend:</strong><br><strong>Feast:</strong> {feast}<br>{kantorSchedule}<br>If you have any questions, please let me know.',
        placeholders: ['{cantorFirstName}', '{greeting}', '{feast}', '{serviceDate}', '{kantorSchedule}', '{userName}'],
        sample: { '{cantorFirstName}': 'Kellee' }
    },
    {
        id: 'mass_organist',
        category: 'service',
        title: 'PDF for Organist (Mass)',
        description: 'Automatic email to the organists of the weekend, sent after the cantor email, with a download link valid until the service',
        defaultSubject: 'Organ music for {feast} - {serviceDate}',
        defaultBody: '{greeting}<br><br>Please find the music for the upcoming services:<br><br><strong>Organist Schedule for this weekend:</strong><br><strong>Feast:</strong> {feast}<br>{organistSchedule}<br>Please review the music via the download link below and let me know if you have any questions.<br><br>Best regards,<br>{userName}',
        placeholders: ['{greeting}', '{feast}', '{serviceDate}', '{serviceTime}', '{organistSchedule}', '{userName}'],
        sample: { '{greeting}': 'Dear Organists,' }
    },
    {
        id: 'organist',
        category: 'service',
        title: 'PDF for Organist',
        description: 'Email with the music PDFs for the organist of a School Mass',
        defaultSubject: 'School Mass Music - {serviceDate}',
        defaultBody: '{greeting}<br><br>Please find attached the music for the upcoming School Mass:<br><br><ul style="margin: 10px 0; padding-left: 20px;"><li style="margin: 5px 0;"><strong>Date:</strong> {serviceDate}</li><li style="margin: 5px 0;"><strong>Time:</strong> {serviceTime}</li><li style="margin: 5px 0;"><strong>Occasion:</strong> {feast}</li></ul><br>Please review the attached PDFs and let me know if you have any questions.<br><br>Best regards,<br>{userName}',
        placeholders: ['{greeting}', '{serviceDate}', '{serviceTime}', '{feast}', '{userName}'],
        sample: { '{greeting}': 'Dear Organist,', '{serviceDate}': 'Friday, October 2', '{feast}': 'All Saints School Mass' }
    },
    {
        id: 'wedding_contact',
        category: 'service',
        title: 'Wedding Initial Contact',
        description: 'First email to a wedding couple (opens in the email window for review)',
        defaultSubject: 'Wedding Music at [[setting:church_name|our church]]',
        defaultBody: 'Hello {coupleName}!<br><br>' +
            'Thank you so much for reaching out to me — and congratulations! I look forward to helping you plan the music for your wedding liturgy!<br><br>' +
            'Please go to [[setting:wedding_music_url|our website]] where you will be able to see information about our wedding music guidelines. ' +
            'There are two forms that will send me your information and music choices. You can also let me know which cantor/singer you prefer by listening.<br><br>' +
            'Aside from the two forms, please continue to use this email thread so that I can keep track of all your details and not confuse you with another wedding couple!<br><br>' +
            'Blessings!<br>{userName}',
        placeholders: ['{coupleName}', '{serviceDate}', '{serviceTime}', '{userName}', '{adminEmail}']
    },
    {
        id: 'oneanddone',
        category: 'service',
        title: 'One & Done Choir',
        description: 'Invitation to the selected choirs for an open rehearsal + Mass',
        defaultSubject: 'One & Done Choir – {date}',
        defaultBody: 'Dear all,<br><br>' +
            'Whether you’re a regular choir member, a cantor, someone who loves to sing, or simply curious — this invitation is for you!<br>' +
            'On {date}, we’ll be launching our One and Done Choir here at [[setting:church_name|our parish]] — and everyone is welcome.<br><br>' +
            '<strong>What is the One and Done Choir?</strong><br>' +
            'It’s a simple and joyful concept:<br>' +
            'We meet once to rehearse together, and then sing once during Mass — all in the same morning. No weekly commitment, no pressure. Just the joy of singing with others in a welcoming, relaxed environment.<br><br>' +
            'This time, we’ll be singing (among others):<br>' +
            '{pieces}' +
            '<strong>Details:</strong><br>' +
            '\uD83D\uDDD3 {date}<br>' +
            '\uD83C\uDFB5 Rehearsal/Warm-up at {warmUpTime} (right after the early Mass, upstairs at the organ in the choir loft)<br>' +
            '\uD83C\uDFB6 Singing during Mass at {massTime}<br><br>' +
            'Bring your voice, your energy, and — if you’d like — a friend or two! Beginners are just as welcome as seasoned singers.<br><br>' +
            'If you have any questions or want to let me know you’re planning to come, feel free to email me at:<br>' +
            '\uD83D\uDCE7 {adminEmail}<br>' +
            'But you’re also more than welcome to just show up — no RSVP required.<br><br>' +
            'Looking forward to making music together,<br>Warm regards,<br>[[setting:music_director_name|Music Director]]',
        placeholders: ['{date}', '{pieces}', '{warmUpTime}', '{massTime}', '{adminEmail}']
    },
    {
        id: 'substitute',
        category: 'scheduling',
        title: 'Substitute Request',
        description: 'Email to the other cantors when a cantor needs a substitute',
        defaultSubject: 'Substitute Needed: {serviceDate} at {serviceTime}',
        defaultBody: 'Dear Fellow Cantors,<br><br>I am scheduled to cantor at <strong>{feastName}</strong> on <strong>{serviceDate}</strong> at <strong>{serviceTime}</strong>, but unfortunately I am no longer available for this service.<br><br>Would any of you be able to substitute for me?<br><br>Thank you so much!<br><br>{userName}',
        placeholders: ['{serviceDate}', '{serviceTime}', '{feastName}', '{userName}'],
        sample: { '{userName}': 'Sarah Johnson' }
    },
    {
        id: 'room',
        category: 'scheduling',
        title: 'Room Reservation',
        description: 'Email to the office to reserve the church',
        defaultSubject: 'Room Reservation Request: {serviceDate} at {serviceTime}',
        defaultBody: 'Hi {officeName},<br><br>Could you please reserve the church on <strong>{serviceDate}</strong> at <strong>{serviceTime}</strong>?<br>I would like to hold a <strong>{eventType}</strong> there.<br><br>Thanks so much!<br><br>{userName}',
        placeholders: ['{serviceDate}', '{serviceTime}', '{eventType}', '{officeName}', '{userName}']
    },
    {
        id: 'schedule',
        category: 'scheduling',
        title: 'Cantor Schedule',
        description: 'Email to all cantors with the schedule PDF',
        defaultSubject: 'Cantor Schedule ({dateRange})',
        defaultBody: 'Dear Cantors,<br><br>Please find attached the <strong>Cantor Schedule</strong> for the period: <strong>{dateRange}</strong>.<br>If you need to make any changes, please coordinate with your colleagues and let me know.<br><br>Best regards,<br>{userName}',
        placeholders: ['{dateRange}', '{userName}']
    },
    {
        id: 'choir_schedule',
        category: 'scheduling',
        title: 'Choir Schedule',
        description: 'Email to the members of a choir with its schedule PDF',
        defaultSubject: 'Choir Schedule - {choirName} ({dateRange})',
        defaultBody: 'Dear {choirName} members,<br><br>Please find attached the choir schedule for <strong>{dateRange}</strong>.<br><br>Best regards,<br>{userName}',
        placeholders: ['{dateRange}', '{choirName}', '{userName}']
    },
    {
        id: 'funeral_cantor',
        category: 'notifications',
        title: 'Funeral – Cantor Assigned',
        description: 'Sent automatically to the chosen contact when a cantor is assigned to a funeral',
        defaultSubject: 'Cantor for the funeral on {serviceDate}: {cantorName}',
        defaultBody: 'Hi {officeName},<br><br>Just a quick heads-up — {cantorName} will be the cantor for the funeral on {serviceDate} at {serviceTime}.<br><br>Thanks!',
        placeholders: ['{officeName}', '{cantorName}', '{serviceDate}', '{serviceTime}', '{feastName}'],
        sample: { '{feastName}': 'Funeral' }
    },
    {
        id: 'funeral_cantor_changed',
        category: 'notifications',
        title: 'Funeral – Cantor Changed',
        description: 'Sent automatically to the chosen contact when the cantor for a funeral changes',
        defaultSubject: 'Cantor change for the funeral on {serviceDate}',
        defaultBody: 'Hi {officeName},<br><br>Quick update — the cantor for the funeral on {serviceDate} has changed to {cantorName}.<br><br>Thanks!',
        placeholders: ['{officeName}', '{cantorName}', '{previousCantor}', '{serviceDate}', '{serviceTime}', '{feastName}'],
        sample: { '{feastName}': 'Funeral' }
    },
];

// Alle Platzhalter: Beschreibung + Beispielwert (HTML-sicher) für die Vorschau
const ALL_PLACEHOLDERS = [
    { code: '{serviceDate}', desc: 'Full date of the service', sample: () => 'Sunday, October 4, 2026' },
    { code: '{serviceTime}', desc: 'Time of the service', sample: () => '9:30 AM' },
    { code: '{feastName}', desc: 'Name of the feast or service', sample: () => 'Twenty-seventh Sunday in Ordinary Time' },
    { code: '{feast}', desc: 'Feast name (music emails)', sample: () => 'Twenty-seventh Sunday in Ordinary Time' },
    { code: '{eventType}', desc: 'Event type (concert, rehearsal …)', sample: () => 'choir rehearsal' },
    { code: '{dateRange}', desc: 'Date range of a schedule', sample: () => 'Oct 1 - Nov 30, 2026' },
    { code: '{userName}', desc: 'Signature name (Music Director or the sending user)', sample: () => escapeHtml(configService.get('music_director_name', 'Music Director')) },
    { code: '{officeName}', desc: 'First name of the office contact', sample: () => 'Maria' },
    { code: '{cantorName}', desc: 'Name of the assigned cantor', sample: () => 'Sarah Johnson' },
    { code: '{cantorFirstName}', desc: 'First name of the cantor of this service (“Hi Sarah,”)', sample: () => 'Sarah' },
    { code: '{previousCantor}', desc: 'Name of the previous cantor', sample: () => 'David Miller' },
    { code: '{greeting}', desc: '“Dear Cantor(s),” / “Dear Organist(s),” — chosen automatically', sample: () => 'Dear Cantors,' },
    { code: '{kantorSchedule}', desc: 'List of the weekend services with their cantors', sample: () => '<ul style="margin: 10px 0; padding-left: 20px;"><li><strong>Sat, Oct 3, 5:00 PM:</strong> Sarah Johnson</li><li><strong>Sun, Oct 4, 9:30 AM:</strong> David Miller</li><li><strong>Sun, Oct 4, 11:30 AM:</strong> TBD</li></ul>' },
    { code: '{organistSchedule}', desc: 'List of the weekend services with their organists', sample: () => '<ul style="margin: 10px 0; padding-left: 20px;"><li><strong>Sat, Oct 3, 5:00 PM:</strong> Anna Weber (Cantor: Sarah Johnson)</li><li><strong>Sun, Oct 4, 9:30 AM:</strong> Anna Weber (Cantor: David Miller)</li></ul>' },
    { code: '{firstName}', desc: 'First name of the recipient', sample: () => 'Sarah' },
    { code: '{fullName}', desc: 'Full name of the recipient', sample: () => 'Sarah Johnson' },
    { code: '{monthName}', desc: 'Month and year', sample: () => 'September 2026' },
    { code: '{churchName}', desc: 'Full church name (Settings → General)', sample: () => escapeHtml(configService.get('church_full_name', 'St. Example Parish')) },
    { code: '{date}', desc: 'Service date without year', sample: () => 'Sunday, October 4' },
    { code: '{pieces}', desc: 'List of the pieces with composers', sample: () => '<ul><li>Ave verum corpus by Wolfgang Amadeus Mozart</li><li>Locus iste by Anton Bruckner</li></ul>' },
    { code: '{warmUpTime}', desc: 'Warm-up time', sample: () => '8:30 a.m.' },
    { code: '{massTime}', desc: 'Mass time', sample: () => '9:30 a.m.' },
    { code: '{adminEmail}', desc: 'Admin email address (Settings → General)', sample: () => escapeHtml(configService.get('admin_email', 'office@example.org')) },
    { code: '{choirName}', desc: 'Name of the choir', sample: () => 'Church Choir' },
    { code: '{coupleName}', desc: 'Names of the couple — not filled in automatically yet, replace it in the email window before sending', sample: () => 'Anna &amp; Michael' },
];
const PLACEHOLDER_BY_CODE = new Map(ALL_PLACEHOLDERS.map(p => [p.code, p]));
const PLACEHOLDER_RE = /\{[A-Za-z][A-Za-z0-9_]*\}/g;

// ============================================================
// MODUL-ZUSTAND (überlebt Tab-Wechsel; init() rendert immer aus dem State)
// ============================================================
const state = {
    panel: null,
    seq: 0,
    selectedId: null,
    search: '',
    category: 'all',
    contexts: [],              // zuordenbare Auslöser
    fixedTriggers: {},         // templateId → [{label, where}]
    layoutsFailed: false,
    customTemplates: [],       // Registry
    baseline: null,            // { subject, body } — Stand nach dem Laden in den Editor
    previewTimer: 0,
    lastField: 'body',
    choirs: null,
    globalBound: false,
};

// ============================================================
// SANITIZER für Vorlagen-HTML (Formatierung inkl. style bleibt, Gefährliches fliegt raus)
// ============================================================
const TEMPLATE_DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'MATH']);

function sanitizeTemplateHtml(html) {
    if (!html) return '';
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');   // führt nichts aus, lädt nichts
    const walk = (node) => {
        for (const child of Array.from(node.children)) {
            if (TEMPLATE_DROP_TAGS.has(child.tagName.toUpperCase())) { child.remove(); continue; }
            for (const attr of Array.from(child.attributes)) {
                const name = attr.name.toLowerCase();
                const value = attr.value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
                if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction'
                    || (['href', 'src', 'xlink:href', 'action'].includes(name) && /^(javascript|vbscript|data):/.test(value))
                    || (name === 'style' && /expression\(|url\(\s*['"]?\s*javascript:/.test(value))) {
                    child.removeAttribute(attr.name);
                }
            }
            walk(child);
        }
    };
    walk(doc.body);
    return doc.body.innerHTML;
}

// ============================================================
// DATEN-HELFER
// ============================================================

function configKeyExists(key) {
    return configService.getAll().some(entry => entry.key === key);
}

/** Wert schreiben: vorhandenen Key setzen, fehlenden anlegen. → true/false (configService wirft nicht). */
async function upsertConfig(key, value, label, description = '') {
    if (configKeyExists(key)) return configService.set(key, value);
    return configService.create({ key, value, type: 'text', category: 'emails', label, description });
}

/** Rückgängig machen: angelegte Keys entfernen, überschriebene auf den alten Wert setzen. */
async function rollbackConfig(changes) {
    let ok = true;
    for (const { key, prev } of [...changes].reverse()) {
        const done = prev === null ? await configService.remove(key) : await configService.set(key, prev);
        if (!done) ok = false;
    }
    return ok;
}

function loadCustomTemplates() {
    try {
        const parsed = JSON.parse(configService.get('email_custom_templates', '[]'));
        state.customTemplates = Array.isArray(parsed) ? parsed.filter(t => t && t.id) : [];
    } catch {
        state.customTemplates = [];
    }
}

function resolveSettingTokens(str) {
    return String(str || '')
        .replace(/\[\[setting:([a-z0-9_]+)\|([^\]]*)\]\]/g, (_, key, fallback) => configService.get(key, fallback) || fallback)
        .replace(/\[\[money:([a-z0-9_]+)\]\]/g, (_, key) => {
            const v = String(configService.get(key, '')).trim();
            if (!v) return '(fee not set)';
            const n = Number(v.replace(/[$,]/g, ''));
            return Number.isFinite(n) ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : v;
        });
}

function getAllTemplates() {
    const all = BUILTIN_TEMPLATES.map(t => ({
        ...t,
        subjectKey: `email_${t.id}_subject`,
        bodyKey: `email_${t.id}_body`,
        isBuiltin: true,
    }));
    for (const ct of state.customTemplates) {
        if (all.some(t => t.id === ct.id)) continue;
        all.push({
            id: ct.id,
            category: 'custom',
            title: ct.title || ct.id,
            description: ct.description || 'Custom template',
            subjectKey: `email_${ct.id}_subject`,
            bodyKey: `email_${ct.id}_body`,
            defaultSubject: '',
            defaultBody: '',
            placeholders: ALL_PLACEHOLDERS.map(p => p.code),
            isBuiltin: false,
        });
    }
    return all;
}

function findTemplate(id) {
    return getAllTemplates().find(t => t.id === id) || null;
}

function getDefaults(t) {
    return { subject: resolveSettingTokens(t.defaultSubject), body: resolveSettingTokens(t.defaultBody) };
}

function getStored(t) {
    const d = getDefaults(t);
    return {
        subject: configService.get(t.subjectKey, d.subject),
        body: configService.get(t.bodyKey, d.body),
    };
}

/** Eingebaute Vorlage nie gespeichert → der Sender nutzt seinen eigenen eingebauten Text. */
function isUnsaved(t) {
    return t.isBuiltin && (!configKeyExists(t.subjectKey) || !configKeyExists(t.bodyKey));
}

function isCustomized(t) {
    if (!t.isBuiltin || isUnsaved(t)) return false;
    const d = getDefaults(t);
    const s = getStored(t);
    return s.subject !== d.subject || s.body !== d.body;
}

function assignedTemplate(ctx) {
    return configService.get(`email_context_${ctx.id}`, ctx.defaultTemplate);
}

/** Wo wird die Vorlage wirklich ausgelöst? Zuordenbare Kontexte + feste Auslöser. */
function usageFor(templateId) {
    const uses = state.contexts
        .filter(ctx => assignedTemplate(ctx) === templateId)
        .map(ctx => ({ label: ctx.label, where: ctx.where, contextId: ctx.id, placeholders: placeholdersOfTemplateId(ctx.defaultTemplate) }));
    for (const f of state.fixedTriggers[templateId] || []) {
        uses.push({ ...f, fixed: true, placeholders: placeholdersOfTemplateId(templateId) });
    }
    return uses;
}

function placeholdersOfTemplateId(id) {
    return BUILTIN_TEMPLATES.find(t => t.id === id)?.placeholders || ALL_PLACEHOLDERS.map(p => p.code);
}

/** Platzhalter, die ALLE Auslöser dieser Vorlage ersetzen. null = keine Prüfung möglich (unbenutzte eigene Vorlage). */
function validPlaceholders(t) {
    const uses = usageFor(t.id);
    if (!uses.length) return t.isBuiltin ? new Set(t.placeholders) : null;
    let set = null;
    for (const u of uses) {
        const s = new Set(u.placeholders);
        set = set ? new Set([...set].filter(code => s.has(code))) : s;
    }
    return set;
}

function htmlToText(html) {
    return String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

// ============================================================
// AUSLÖSER AUS DEN LAYOUTS
// ============================================================

async function discoverContexts() {
    const dynamic = [];
    const fixed = { ...FIXED_TRIGGERS, oneanddone: [...FIXED_TRIGGERS.oneanddone] };
    let failed = false;
    try {
        const resp = await fetch('/api/modal-layouts.php?list=true', { credentials: 'same-origin' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const layouts = await resp.json();
        for (const layout of Array.isArray(layouts) ? layouts : []) {
            const names = (layout.behaviors || []).map(b => (typeof b === 'string' ? b : b?.name)).filter(Boolean);
            const title = layout.modalTitle || layout.name;
            const add = (ctx) => { if (!dynamic.some(c => c.id === ctx.id)) dynamic.push(ctx); };
            if (names.includes('cantor-email')) {
                add({ id: `${layout.prefix}_cantor`, label: `${title} — cantor email`, where: `Service window “${title}” → “PDF for Musicians” button`, defaultTemplate: 'cantor', dynamic: true });
            }
            if (names.includes('organist-email')) {
                add({ id: `${layout.prefix}_organist`, label: `${title} — organist email`, where: `Service window “${title}” → “Email Organist” button`, defaultTemplate: 'organist', dynamic: true });
            } else if (names.includes('cantor-email')) {
                // ServiceMailHelper: nach der Kantoren-Mail automatisch die Organisten-Mail („X_cantor" → „X_organist")
                add({ id: `${layout.prefix}_organist`, label: `${title} — organist email (automatic)`, where: `Service window “${title}” → sent automatically after the cantor email`, defaultTemplate: 'mass_organist', dynamic: true });
            }
            if (names.includes('couple-email')) {
                add({ id: `${layout.prefix}_couple`, label: `${title} — couple email`, where: `Service window “${title}” → “Email Couple” button`, defaultTemplate: 'wedding_contact', dynamic: true });
            }
            if (names.includes('oneanddone-invite')) {
                fixed.oneanddone.push({ label: `${title} — One & Done invite`, where: `Service window “${title}” → “One & Done Invite” button` });
            }
        }
    } catch (err) {
        logger.error('[EmailTemplates] layouts could not be loaded', err);
        failed = true;
    }
    state.contexts = [...dynamic, ...STATIC_CONTEXTS];
    state.fixedTriggers = fixed;
    state.layoutsFailed = failed;
}

// ============================================================
// INIT
// ============================================================

export async function initEmailTemplates(panel) {
    const seq = ++state.seq;
    state.panel = panel;
    state.baseline = null;
    bindGlobalOnce();
    panel.innerHTML = '<div class="settings-loading">Loading email templates…</div>';

    await configService.load();
    await discoverContexts();
    if (seq !== state.seq || !panel.isConnected) return;

    loadCustomTemplates();
    if (!state.selectedId || !findTemplate(state.selectedId)) state.selectedId = BUILTIN_TEMPLATES[0].id;
    renderPage();
}

function bindGlobalOnce() {
    if (state.globalBound) return;
    state.globalBound = true;
    window.addEventListener('beforeunload', (e) => {
        if (state.panel?.isConnected && isDirty()) { e.preventDefault(); e.returnValue = ''; }
    });
}

// ============================================================
// RENDER
// ============================================================

function renderPage() {
    const panel = state.panel;
    panel.innerHTML = `
        <div class="settings-page et-page">
            <header class="settings-page-head">
                <h2>Email Templates</h2>
                <p class="settings-page-desc">Wording of the emails the app prepares or sends. Placeholders like <code>{serviceDate}</code> are filled in when the email is created.</p>
            </header>
            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group et-search">
                            <label for="etSearch">Search</label>
                            <input type="search" id="etSearch" class="field-input" placeholder="Name or text…" value="${escapeHtml(state.search)}">
                        </div>
                    </div>
                    <div class="toolbar-group">
                        <button type="button" class="btn btn-secondary" id="etAssignments">Trigger assignments</button>
                        <button type="button" class="btn btn-primary" id="etNew">New template</button>
                    </div>
                </div>
            </div>
            <div class="filter-bar">
                <div class="filter-group" id="etFilters"></div>
            </div>
            ${state.layoutsFailed ? '<div class="et-notice" role="status">The service windows could not be loaded — “Used by” may be incomplete.</div>' : ''}
            <div class="et-layout">
                <nav class="et-list" id="etList" aria-label="Email templates"></nav>
                <section class="et-editor" id="etEditor" aria-live="polite"></section>
            </div>
        </div>`;

    panel.querySelector('#etSearch').addEventListener('input', (e) => { state.search = e.target.value; renderList(); });
    panel.querySelector('#etFilters').addEventListener('click', (e) => {
        const btn = e.target.closest('.filter-btn');
        if (!btn) return;
        state.category = btn.dataset.category;
        renderFilters();
        renderList();
    });
    panel.querySelector('#etList').addEventListener('click', async (e) => {
        const item = e.target.closest('.et-list-item');
        if (!item || item.dataset.id === state.selectedId) return;
        if (!await confirmLeaveEditor()) return;
        selectTemplate(item.dataset.id);
    });
    panel.querySelector('#etNew').addEventListener('click', openCreateModal);
    panel.querySelector('#etAssignments').addEventListener('click', openAssignmentsModal);

    renderFilters();
    renderList();
    renderEditor();
}

function selectTemplate(id) {
    state.selectedId = id;
    renderList();
    renderEditor();
}

function renderFilters() {
    const host = state.panel?.querySelector('#etFilters');
    if (!host) return;
    const all = getAllTemplates();
    const btn = (key, label, n) => `<button type="button" class="filter-btn${state.category === key ? ' active' : ''}" data-category="${key}">${escapeHtml(label)} <span class="et-count">${n}</span></button>`;
    host.innerHTML = btn('all', 'All', all.length) + CATEGORIES
        .map(c => ({ ...c, n: all.filter(t => t.category === c.key).length }))
        .filter(c => c.n > 0 || c.key === 'custom')
        .map(c => btn(c.key, c.label, c.n)).join('');
}

function renderList() {
    const host = state.panel?.querySelector('#etList');
    if (!host) return;
    const q = state.search.trim().toLowerCase();
    const all = getAllTemplates().filter(t => {
        if (state.category !== 'all' && t.category !== state.category) return false;
        if (!q) return true;
        const s = getStored(t);
        return `${t.title} ${t.description} ${s.subject} ${htmlToText(s.body)}`.toLowerCase().includes(q);
    });
    if (!all.length) {
        host.innerHTML = '<div class="settings-empty">No templates match.</div>';
        return;
    }
    host.innerHTML = CATEGORIES.map(cat => {
        const items = all.filter(t => t.category === cat.key);
        if (!items.length) return '';
        return `
            <div class="et-list-group">
                <div class="et-list-group-title">${escapeHtml(cat.label)}</div>
                ${items.map(listItem).join('')}
            </div>`;
    }).join('');
}

function listItem(t) {
    const active = t.id === state.selectedId;
    const pills = [];
    if (!t.isBuiltin) pills.push('<span class="ip-pill tint-purple">Custom</span>');
    if (isCustomized(t)) pills.push('<span class="ip-pill tint-amber">Customized</span>');
    if (!usageFor(t.id).length) pills.push('<span class="ip-pill tint-slate">Not used</span>');
    return `
        <button type="button" class="et-list-item${active ? ' is-active' : ''}" data-id="${escapeHtml(t.id)}" ${active ? 'aria-current="true"' : ''}>
            <span class="et-list-title">${escapeHtml(t.title)}</span>
            <span class="et-list-desc">${escapeHtml(t.description)}</span>
            ${pills.length ? `<span class="et-list-pills">${pills.join('')}</span>` : ''}
        </button>`;
}

function renderEditor() {
    const host = state.panel?.querySelector('#etEditor');
    if (!host) return;
    const t = findTemplate(state.selectedId);
    if (!t) { host.innerHTML = '<div class="settings-empty">Select a template.</div>'; state.baseline = null; return; }

    const stored = getStored(t);
    const uses = usageFor(t.id);
    const valid = validPlaceholders(t);
    const chipCodes = valid ? [...valid] : ALL_PLACEHOLDERS.map(p => p.code);
    const funeralOff = configService.get('funeral_cantor_notify_enabled') !== 'true';
    const deleteBlocked = !t.isBuiltin && uses.length > 0;

    host.innerHTML = `
        <div class="et-editor-head">
            <div class="et-editor-titles">
                <h3>${escapeHtml(t.title)}</h3>
                <p>${escapeHtml(t.description)}</p>
                <div class="et-pills">
                    ${t.isBuiltin ? '<span class="ip-pill tint-slate">Built-in</span>' : '<span class="ip-pill tint-purple">Custom</span>'}
                    ${isCustomized(t) ? '<span class="ip-pill tint-amber">Customized</span>' : ''}
                    ${isUnsaved(t) ? '<span class="ip-pill tint-blue" title="Until you save, the app uses its own built-in wording for this email">Default text, not saved yet</span>' : ''}
                    <span class="ip-pill tint-red" id="etDirty" hidden>Unsaved changes</span>
                </div>
            </div>
            <div class="et-editor-actions">
                <button type="button" class="btn btn-secondary" id="etTest" title="Send the preview with sample values to your own email address">Send test to me</button>
                ${t.isBuiltin
                    ? `<button type="button" class="btn btn-secondary" id="etReset" ${isCustomized(t) || isUnsaved(t) ? '' : 'disabled title="Already the default text"'}>${isUnsaved(t) ? 'Save default text' : 'Reset to default'}</button>`
                    : `<button type="button" class="btn btn-danger" id="etDelete" ${deleteBlocked ? `disabled title="Used by ${uses.length} trigger${uses.length === 1 ? '' : 's'} — assign another template first"` : ''}>Delete</button>`}
                <button type="button" class="btn btn-primary" id="etSave" disabled>Save</button>
            </div>
        </div>

        <div class="et-usedby">
            <div class="et-label">Used by</div>
            ${uses.length ? `<ul class="et-usedby-list">${uses.map(u => `
                <li>
                    <span class="et-usedby-label">${escapeHtml(u.label)}</span>
                    <span class="et-usedby-where">${escapeHtml(u.where)}${u.funeral && funeralOff ? ' — <strong>currently switched off</strong>' : ''}</span>
                </li>`).join('')}</ul>`
                : `<p class="et-muted">${t.isBuiltin ? 'No trigger uses this template at the moment (see Trigger assignments).' : 'Not used by any trigger yet — assign it under Trigger assignments.'}</p>`}
        </div>

        <div class="et-editor-grid">
            <div class="et-edit-col">
                <div class="field-group">
                    <label for="etSubject">Subject</label>
                    <input type="text" id="etSubject" class="field-input" value="${escapeHtml(stored.subject)}">
                </div>
                <div class="field-group">
                    <label id="etBodyLabel">Message</label>
                    <div class="et-rte">
                        <div class="et-rte-toolbar" role="toolbar" aria-label="Formatting">
                            <button type="button" class="et-rte-btn" data-cmd="bold" aria-label="Bold"><strong>B</strong></button>
                            <button type="button" class="et-rte-btn" data-cmd="italic" aria-label="Italic"><em>I</em></button>
                            <button type="button" class="et-rte-btn" data-cmd="insertUnorderedList" aria-label="Bulleted list">List</button>
                        </div>
                        <div id="etBody" class="et-rte-body" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="etBodyLabel">${sanitizeTemplateHtml(stored.body)}</div>
                    </div>
                </div>
                <div class="et-placeholders">
                    <div class="et-label">Placeholders <span class="et-muted">click to insert at the cursor</span></div>
                    <div class="et-chips">
                        ${chipCodes.map(code => `<button type="button" class="et-chip" data-code="${escapeHtml(code)}" title="${escapeHtml(PLACEHOLDER_BY_CODE.get(code)?.desc || '')}">${escapeHtml(code)}</button>`).join('')}
                    </div>
                    ${valid ? '' : '<p class="et-muted">This template is not used by any trigger, so it is not known which placeholders will be filled in.</p>'}
                </div>
                <div class="et-warning" id="etWarning" role="alert" hidden></div>
                ${t.id === 'oneanddone' ? `
                <div class="et-recipients">
                    <div class="et-label">Recipient choirs <span class="et-muted">saved immediately</span></div>
                    <div id="etChoirs" class="et-choirs"><span class="et-muted">Loading choirs…</span></div>
                    <p class="et-muted">Selected choirs receive the One &amp; Done invitation when the button is clicked in a service window, and the drafts in Settings → Automations are addressed to them. With no choir selected, the drafts go to the members of the One &amp; Done choir.</p>
                </div>` : ''}
            </div>
            <div class="et-preview-col">
                <div class="et-label">Preview <span class="et-muted">with sample values</span></div>
                <div class="et-preview">
                    <div class="et-preview-subject"><span class="et-muted">Subject</span> <strong id="etPreviewSubject"></strong></div>
                    <iframe id="etPreviewFrame" class="et-preview-frame" sandbox="allow-same-origin" title="Email preview"></iframe>
                </div>
            </div>
        </div>`;

    const subject = host.querySelector('#etSubject');
    const body = host.querySelector('#etBody');
    state.baseline = { subject: subject.value, body: body.innerHTML };
    state.lastField = 'body';

    const onChange = () => { updateDirty(); updateWarning(); schedulePreview(); };
    subject.addEventListener('input', onChange);
    subject.addEventListener('focus', () => { state.lastField = 'subject'; });
    body.addEventListener('input', onChange);
    body.addEventListener('focus', () => { state.lastField = 'body'; });
    body.addEventListener('keydown', (e) => {
        // Vorlagen nutzen <br> statt <div>/<p> je Zeile
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault();
            document.execCommand('insertLineBreak');
        }
    });
    body.addEventListener('paste', (e) => {
        // Nur Text einfügen — fremdes HTML (Word, Webseiten) bläht die Vorlage auf
        e.preventDefault();
        const text = e.clipboardData?.getData('text/plain') || '';
        document.execCommand('insertText', false, text);
    });

    // mousedown verhindern → Fokus/Cursor bleiben im Feld, Klick fügt an der Cursorposition ein
    host.querySelectorAll('.et-rte-btn, .et-chip').forEach(b => b.addEventListener('mousedown', (e) => e.preventDefault()));
    host.querySelectorAll('.et-rte-btn').forEach(b => b.addEventListener('click', () => {
        body.focus();
        document.execCommand(b.dataset.cmd, false, null);
        onChange();
    }));
    host.querySelectorAll('.et-chip').forEach(b => b.addEventListener('click', () => insertPlaceholder(b.dataset.code)));

    host.querySelector('#etSave').addEventListener('click', saveCurrent);
    host.querySelector('#etReset')?.addEventListener('click', resetCurrent);
    host.querySelector('#etDelete')?.addEventListener('click', deleteCurrent);
    host.querySelector('#etTest').addEventListener('click', sendTest);
    host.querySelector('#etPreviewFrame').addEventListener('load', sizePreviewFrame);

    updateWarning();
    renderPreview();
    if (t.id === 'oneanddone') renderChoirPicker();
}

// ============================================================
// EDITOR-LOGIK
// ============================================================

function editorEls() {
    const host = state.panel?.querySelector('#etEditor');
    return {
        host,
        subject: host?.querySelector('#etSubject'),
        body: host?.querySelector('#etBody'),
    };
}

function isDirty() {
    const { subject, body } = editorEls();
    if (!subject || !body || !state.baseline) return false;
    return subject.value !== state.baseline.subject || body.innerHTML !== state.baseline.body;
}

function updateDirty() {
    const { host } = editorEls();
    if (!host) return;
    const dirty = isDirty();
    host.querySelector('#etDirty').hidden = !dirty;
    host.querySelector('#etSave').disabled = !dirty;
}

async function confirmLeaveEditor() {
    if (!isDirty()) return true;
    return confirm({
        title: 'Unsaved changes',
        message: 'This template has unsaved changes. Discard them?',
        confirmText: 'Discard changes',
        danger: true
    });
}

function insertPlaceholder(code) {
    const { subject, body } = editorEls();
    if (!subject || !body) return;
    if (state.lastField === 'subject') {
        const start = subject.selectionStart ?? subject.value.length;
        const end = subject.selectionEnd ?? start;
        subject.focus();
        subject.setRangeText(code, start, end, 'end');
        subject.dispatchEvent(new Event('input', { bubbles: true }));
        return;
    }
    const sel = window.getSelection();
    const inBody = sel && sel.rangeCount && body.contains(sel.getRangeAt(0).commonAncestorContainer);
    body.focus();
    if (!inBody) {
        // Noch kein Cursor im Text → ans Ende
        const range = document.createRange();
        range.selectNodeContents(body);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
    }
    document.execCommand('insertText', false, code);
}

function currentValues() {
    const { subject, body } = editorEls();
    return { subject: subject?.value.trim() || '', body: sanitizeTemplateHtml(body?.innerHTML || '') };
}

function updateWarning() {
    const { host } = editorEls();
    const t = findTemplate(state.selectedId);
    const box = host?.querySelector('#etWarning');
    if (!box || !t) return;
    const valid = validPlaceholders(t);
    if (!valid) { box.hidden = true; return; }
    const { subject, body } = currentValues();
    const used = new Set([...(subject.match(PLACEHOLDER_RE) || []), ...(body.match(PLACEHOLDER_RE) || [])]);
    const invalid = [...used].filter(code => !valid.has(code));
    if (!invalid.length) { box.hidden = true; return; }
    const unknown = invalid.filter(code => !PLACEHOLDER_BY_CODE.has(code));
    box.innerHTML = `<strong>Not filled in for this email:</strong> ${invalid.map(c => `<code>${escapeHtml(c)}</code>`).join(' ')}
        <span>${unknown.length ? 'Unknown placeholders and ' : ''}placeholders that ${usageFor(t.id).length > 1 ? 'not every trigger' : 'the trigger'} of this template does not replace will appear literally in the email.</span>`;
    box.hidden = false;
}

/** Platzhalter mit Beispielwerten ersetzen; ungültige in der Vorschau markieren. */
function renderWithSamples(t, text, { html }) {
    const valid = validPlaceholders(t);
    return String(text || '').replace(PLACEHOLDER_RE, (code) => {
        const def = PLACEHOLDER_BY_CODE.get(code);
        if (!def || (valid && !valid.has(code))) return html ? `<mark>${escapeHtml(code)}</mark>` : code;
        const sample = t.sample?.[code] ?? def.sample();
        return html ? sample : htmlToText(sample.replace(/&amp;/g, '&'));
    });
}

function schedulePreview() {
    clearTimeout(state.previewTimer);
    state.previewTimer = setTimeout(renderPreview, 150);
}

function renderPreview() {
    const { host } = editorEls();
    const t = findTemplate(state.selectedId);
    const frame = host?.querySelector('#etPreviewFrame');
    if (!frame || !t) return;
    const { subject, body } = currentValues();
    host.querySelector('#etPreviewSubject').textContent = renderWithSamples(t, subject, { html: false }) || '(no subject)';
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0}
        body{padding:14px 16px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:CanvasText;background:Canvas;overflow-wrap:anywhere}
        mark{background:Mark;color:MarkText;border-radius:3px;padding:0 2px}
        a{color:LinkText}
    </style></head><body>${sanitizeTemplateHtml(renderWithSamples(t, body, { html: true })) || '<em>(empty)</em>'}</body></html>`;
}

function sizePreviewFrame() {
    const frame = state.panel?.querySelector('#etPreviewFrame');
    try {
        const doc = frame?.contentDocument;
        if (doc?.documentElement) frame.style.height = `${Math.max(240, doc.documentElement.scrollHeight + 4)}px`;
    } catch { /* Vorschau ohne Zugriff (Sandbox) → feste Höhe aus CSS */ }
}

async function renderChoirPicker() {
    const seq = state.seq;
    const templateId = state.selectedId;
    let host = state.panel?.querySelector('#etChoirs');
    if (!host) return;
    try {
        const choirs = await dataService.load('Choirs');
        state.choirs = Array.isArray(choirs) ? choirs : [];
    } catch (err) {
        logger.error('[EmailTemplates] choirs', err);
        host.innerHTML = '<span class="et-muted">Could not load choirs.</span>';
        return;
    }
    host = state.panel?.querySelector('#etChoirs');
    if (seq !== state.seq || templateId !== state.selectedId || !host) return;

    let selected = [];
    try { selected = JSON.parse(configService.get('email_oneanddone_choirs', '[]')); } catch { selected = []; }
    const selectedSet = new Set((Array.isArray(selected) ? selected : []).map(String));
    const sorted = state.choirs.map(c => c.fields || c).sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    host.innerHTML = sorted.length ? sorted.map(c => `
        <label class="checkbox-inline">
            <input type="checkbox" data-choir-id="${escapeHtml(String(c.id))}" ${selectedSet.has(String(c.id)) ? 'checked' : ''}>
            <span>${escapeHtml(c.Name || `Choir #${c.id}`)}</span>
        </label>`).join('') : '<span class="et-muted">No choirs found.</span>';

    host.addEventListener('change', async (e) => {
        const cb = e.target.closest('input[type="checkbox"]');
        if (!cb) return;
        const ids = [...host.querySelectorAll('input[type="checkbox"]:checked')]
            .map(el => Number(el.dataset.choirId)).filter(n => Number.isFinite(n));
        host.querySelectorAll('input').forEach(i => { i.disabled = true; });
        const ok = await upsertConfig('email_oneanddone_choirs', JSON.stringify(ids), 'One & Done recipient choirs', 'JSON list of ChoirIDs that receive the One & Done invitation');
        host.querySelectorAll('input').forEach(i => { i.disabled = false; });
        if (ok) notify.success('Recipient choirs saved');
        else { cb.checked = !cb.checked; notify.error('Could not save the recipient choirs'); }
    });
}

// ============================================================
// SPEICHERN / ZURÜCKSETZEN / LÖSCHEN
// ============================================================

/** Betreff + Text schreiben — alles oder nichts: scheitert der Text, wird der Betreff zurückgesetzt. */
async function writeTemplate(t, subject, body) {
    const prevSubject = configKeyExists(t.subjectKey) ? configService.get(t.subjectKey, '') : null;
    const okSubject = await upsertConfig(t.subjectKey, subject, `${t.title} - Subject`, `Subject line for the "${t.title}" email template`);
    if (!okSubject) { notify.error('Could not save the template. Nothing was changed.'); return false; }
    const okBody = await upsertConfig(t.bodyKey, body, `${t.title} - Body`, `Email body for the "${t.title}" email template`);
    if (!okBody) {
        const restored = await rollbackConfig([{ key: t.subjectKey, prev: prevSubject }]);
        notify.error(restored
            ? 'Could not save the template. Nothing was changed.'
            : 'Could not save the message, and the subject could not be restored — please reload and check this template.');
        return false;
    }
    return true;
}

async function saveCurrent() {
    const t = findTemplate(state.selectedId);
    const { host, body: bodyEl } = editorEls();
    if (!t || !host) return;
    const { subject, body } = currentValues();
    if (!subject) { notify.error('The subject cannot be empty'); return; }
    const btn = host.querySelector('#etSave');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const ok = await writeTemplate(t, subject, body);
    if (!state.panel?.isConnected || state.selectedId !== t.id) return;
    btn.textContent = 'Save';
    if (!ok) { updateDirty(); return; }
    notify.success('Template saved');
    if (bodyEl.innerHTML !== body) bodyEl.innerHTML = body;
    renderList();
    renderEditor();
}

async function resetCurrent() {
    const t = findTemplate(state.selectedId);
    if (!t?.isBuiltin) return;
    const unsaved = isUnsaved(t);
    const ok = await confirm({
        title: unsaved ? `Save the default text of “${t.title}”?` : `Reset “${t.title}”?`,
        message: (unsaved
            ? 'From then on the app uses this default text for the email instead of its built-in wording.'
            : 'The saved text is replaced by the default text.')
            + (isDirty() ? ' Your unsaved changes are lost.' : ''),
        confirmText: unsaved ? 'Save' : 'Reset'
    });
    if (!ok) return;
    const d = getDefaults(t);
    if (!await writeTemplate(t, d.subject, d.body)) return;
    notify.success(unsaved ? 'Default text saved' : 'Template reset to default');
    renderList();
    renderEditor();
}

async function deleteCurrent() {
    const t = findTemplate(state.selectedId);
    if (!t || t.isBuiltin) return;
    const uses = usageFor(t.id);
    if (uses.length) { notify.error(`Still used by ${uses.map(u => u.label).join(', ')} — assign another template first`); return; }
    if (!await confirm({ title: `Delete “${t.title}”?`, message: 'This permanently removes the custom template.', confirmText: 'Delete', danger: true })) return;

    // 1) Registry zuerst — scheitert sie, ist nichts verändert
    const next = state.customTemplates.filter(ct => ct.id !== t.id);
    if (!await upsertConfig('email_custom_templates', JSON.stringify(next), 'Custom Email Templates Registry', 'JSON registry of user-created email templates')) {
        notify.error('Could not delete the template. Nothing was changed.');
        return;
    }
    state.customTemplates = next;
    // 2) Inhalte entfernen — Reste wären harmlos (ohne Registry-Eintrag unsichtbar)
    let leftovers = false;
    for (const key of [t.subjectKey, t.bodyKey]) {
        if (configKeyExists(key) && !await configService.remove(key)) leftovers = true;
    }
    if (leftovers) notify.warning('Template deleted, but its stored text could not be removed completely.');
    else notify.success('Template deleted');
    state.selectedId = BUILTIN_TEMPLATES[0].id;
    state.baseline = null;
    renderFilters();
    renderList();
    renderEditor();
}

// ============================================================
// TEST-MAIL (nur an die eigene Adresse — Server erzwingt den Empfänger)
// ============================================================

async function sendTest() {
    const t = findTemplate(state.selectedId);
    const { host } = editorEls();
    if (!t || !host) return;
    const email = String(authService.getUser()?.email || '').trim();
    if (!email) { notify.error('Your user account has no email address.'); return; }
    const { subject, body } = currentValues();
    if (!subject || !htmlToText(body)) { notify.error('Subject and message are required for a test email'); return; }

    const ok = await confirm({
        title: 'Send test email',
        message: `Send this preview with sample values to your own address ${email}?`,
        details: 'Only you receive it. Unsaved changes are included; nothing is saved.',
        confirmText: 'Send test'
    });
    if (!ok) return;

    const btn = host.querySelector('#etTest');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
        const res = await fetch('/api/automation.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
                action: 'send_template_test',
                subject: renderWithSamples(t, subject, { html: false }),
                body_html: sanitizeTemplateHtml(renderWithSamples(t, body, { html: true }).replace(/<\/?mark>/g, ''))
            })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
            const msg = res.status === 403 ? 'Not allowed' : res.status === 429 ? 'Too many requests — please wait a minute' : (data?.error || `HTTP ${res.status}`);
            throw new Error(msg);
        }
        notify.success(`Test email sent to ${data.sent_to || email}`);
    } catch (err) {
        logger.error('[EmailTemplates] test mail', err);
        notify.error(`Test email failed: ${err.message}`);
    } finally {
        if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Send test to me'; }
    }
}

// ============================================================
// NEUE EIGENE VORLAGE (alles oder nichts)
// ============================================================

async function openCreateModal() {
    if (!await confirmLeaveEditor()) return;
    const all = getAllTemplates();
    const bodyHtml = `
        <div class="et-modal-form">
            <div class="field-group">
                <label for="etNewTitle">Template name</label>
                <input type="text" class="field-input" id="etNewTitle" maxlength="60" placeholder="e.g. Wedding cantor email">
            </div>
            <div class="field-group">
                <label for="etNewDesc">Description (optional)</label>
                <input type="text" class="field-input" id="etNewDesc" maxlength="160" placeholder="e.g. Custom email for wedding services">
            </div>
            <div class="field-group">
                <label for="etNewSource">Start from</label>
                <select class="field-select" id="etNewSource">
                    <option value="">Blank template</option>
                    ${all.map(t => `<option value="${escapeHtml(t.id)}">Copy of “${escapeHtml(t.title)}”</option>`).join('')}
                </select>
            </div>
            <p class="et-muted">After creating it, assign the template to a trigger under “Trigger assignments”.</p>
        </div>`;

    showModal('New email template', bodyHtml, async () => {
        const modal = document.getElementById('settingsModal') || document;
        const title = modal.querySelector('#etNewTitle')?.value.trim() || '';
        const description = modal.querySelector('#etNewDesc')?.value.trim() || '';
        const sourceId = modal.querySelector('#etNewSource')?.value || '';
        if (!title) { notify.error('Please enter a template name'); return false; }

        let id = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').substring(0, 30);
        if (!id) id = `template_${Date.now().toString(36)}`;
        if (getAllTemplates().some(t => t.id === id) || STATIC_CONTEXTS.some(c => c.id === id)) {
            notify.error('A template with a similar name already exists');
            return false;
        }

        const source = sourceId ? findTemplate(sourceId) : null;
        const content = source ? getStored(source) : { subject: title, body: '' };
        const subjectKey = `email_${id}_subject`;
        const bodyKey = `email_${id}_body`;
        const changes = [];
        const fail = async () => {
            const undone = await rollbackConfig(changes);
            const err = new Error(undone
                ? 'Could not create the template. Nothing was changed.'
                : 'Could not create the template, and some entries could not be removed again — please reload the page.');
            err.userFacing = true;
            throw err;
        };

        for (const [key, value, label] of [[subjectKey, content.subject, `${title} - Subject`], [bodyKey, content.body, `${title} - Body`]]) {
            // Verwaiste Einträge (früher abgebrochene Anlage) werden überschrieben und im Fehlerfall wiederhergestellt
            const prev = configKeyExists(key) ? configService.get(key, '') : null;
            if (!await upsertConfig(key, value, label, `Custom email template "${title}"`)) await fail();
            changes.push({ key, prev });
        }
        const registryPrev = configKeyExists('email_custom_templates') ? configService.get('email_custom_templates', '[]') : null;
        const next = [...state.customTemplates, { id, title, description }];
        if (!await upsertConfig('email_custom_templates', JSON.stringify(next), 'Custom Email Templates Registry', 'JSON registry of user-created email templates')) {
            await fail();
        }
        changes.push({ key: 'email_custom_templates', prev: registryPrev });

        state.customTemplates = next;
        state.selectedId = id;
        notify.success(`Template “${title}” created`);
        if (state.panel?.isConnected) { renderFilters(); renderList(); renderEditor(); }
    }, { saveLabel: 'Create' });
}

// ============================================================
// AUSLÖSER-ZUORDNUNG
// ============================================================

async function openAssignmentsModal() {
    if (!await confirmLeaveEditor()) return;
    const all = getAllTemplates();
    const row = (ctx) => {
        const current = assignedTemplate(ctx);
        const known = all.some(t => t.id === current);
        return `
            <div class="et-assign-row">
                <div class="et-assign-text">
                    <label for="etAssign-${escapeHtml(ctx.id)}">${escapeHtml(ctx.label)}</label>
                    <span>${escapeHtml(ctx.where)}</span>
                </div>
                <select class="field-select" id="etAssign-${escapeHtml(ctx.id)}" data-context="${escapeHtml(ctx.id)}" data-current="${escapeHtml(current)}">
                    ${known ? '' : `<option value="${escapeHtml(current)}" selected>Missing template (${escapeHtml(current)})</option>`}
                    ${all.map(t => `<option value="${escapeHtml(t.id)}" ${t.id === current ? 'selected' : ''}>${escapeHtml(t.title)}${t.isBuiltin ? '' : ' (custom)'}</option>`).join('')}
                </select>
            </div>`;
    };
    const dynamic = state.contexts.filter(c => c.dynamic);
    const other = state.contexts.filter(c => !c.dynamic);
    const fixed = Object.entries(state.fixedTriggers).flatMap(([tid, list]) => list.map(f => ({ ...f, template: findTemplate(tid)?.title || tid })));

    const bodyHtml = `
        <div class="et-assign">
            <p class="et-muted">Choose which template each trigger uses. Custom templates only work where their placeholders are filled in.</p>
            ${dynamic.length ? `<div class="et-assign-group"><div class="et-label">Service windows</div>${dynamic.map(row).join('')}</div>` : ''}
            <div class="et-assign-group"><div class="et-label">Other emails</div>${other.map(row).join('')}</div>
            ${fixed.length ? `<div class="et-assign-group"><div class="et-label">Fixed (not changeable)</div>
                ${fixed.map(f => `<div class="et-assign-row is-fixed"><div class="et-assign-text"><span class="et-assign-fixed-label">${escapeHtml(f.label)}</span><span>${escapeHtml(f.where)}</span></div><span class="et-assign-fixed-tpl">${escapeHtml(f.template)}</span></div>`).join('')}
            </div>` : ''}
        </div>`;

    showModal('Trigger assignments', bodyHtml, async () => {
        const modal = document.getElementById('settingsModal') || document;
        const changed = [...modal.querySelectorAll('select[data-context]')].filter(s => s.value !== s.dataset.current);
        if (!changed.length) return;
        const failed = [];
        for (const sel of changed) {
            const ctx = state.contexts.find(c => c.id === sel.dataset.context);
            const label = ctx?.label || sel.dataset.context;
            const ok = await upsertConfig(`email_context_${sel.dataset.context}`, sel.value, `Email Context: ${label}`, `Template mapping for ${label} emails`);
            if (ok) sel.dataset.current = sel.value;
            else failed.push(label);
        }
        if (state.panel?.isConnected) { renderList(); renderEditor(); }
        if (failed.length) {
            const err = new Error(`Could not save: ${failed.join(', ')}. The other changes were saved.`);
            err.userFacing = true;
            throw err;
        }
        notify.success('Assignments saved');
    }, { wide: true });
}
