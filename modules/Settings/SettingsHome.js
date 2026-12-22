/**
 * /modules/Settings/SettingsHome.js
 * Settings-Übersicht: Kacheln aller Seiten mit Live-Status, Suche über Seiten und
 * AppConfig-Einträge, Setup-Check mit Sprung zur richtigen Seite, letzte Änderungen.
 *
 * Der Seitenkatalog SETTINGS_GROUPS steht in settings-pages.js (die Beschriftungen in
 * Settings.php müssen gleich bleiben).
 * Seitenwechsel läuft über das DOM-Event 'settings-navigate' (Settings.js hört am Modul).
 */

import { dataService } from '/src/core/data-service.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { parishToday, addMonths } from '/src/core/parish-time.js';
import { formatUsDate } from '/src/core/us-datetime.js';
import { SETTINGS_GROUPS } from './settings-pages.js';

// ============================================================
// SEITENKATALOG
// ============================================================


const ALL_PAGES = SETTINGS_GROUPS.flatMap(g => g.pages.map(p => ({ ...p, group: g })));
const PAGE_BY_KEY = Object.fromEntries(ALL_PAGES.map(p => [p.key, p]));

// Icons (Linien-SVG, Farbe über currentColor)
const ICON_PATHS = {
    general: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    emails: '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
    mail: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    automation: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    timesheets: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
    servicetypes: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    servicetemplates: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    verse: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    hymnals: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    archivetypes: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    modalbuilder: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>',
};
const svg = (paths, size = 18) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

// AppConfig-Schlüssel, die nur intern benutzt werden (nicht in der Suche zeigen)
const INTERNAL_CONFIG_KEY = /^(ai_insights_cache|app_version|payroll_(emailed|warned)_)/i;


let homeRun = 0;

// ============================================================
// HILFSFUNKTIONEN
// ============================================================

const isOn = (v) => v === true || v === 1 || v === '1' || v === 'true';
const isOff = (v) => v === false || v === 0 || v === '0' || v === 'false';
const isActiveUser = (u) => !isOff(u.Aktiv);
const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const recId = (r) => r.id ?? r.BenutzerID;
const userName = (u) => [u.Vorname, u.Nachname].filter(Boolean).join(' ').trim() || u.Email || `User #${recId(u)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function pageForConfigKey(key) {
    const k = String(key || '').toLowerCase();
    if (k.startsWith('email_')) return 'emails';
    if (k.startsWith('automation_') || k.startsWith('funeral_')) return 'automation';
    return 'general';   // church_*, contact_*, music_director_*, admin_email, pdf_* und Rest
}

async function getJson(url) {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return res.json();
}

function navigate(panel, key) {
    panel.dispatchEvent(new CustomEvent('settings-navigate', { bubbles: true, detail: { key } }));
}

function namesPreview(names, max = 4) {
    if (!names.length) return '';
    const shown = names.slice(0, max).map(escapeHtml).join(', ');
    return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

// ============================================================
// INIT
// ============================================================

export async function initHome(panel) {
    const run = ++homeRun;
    panel.innerHTML = renderSkeleton();
    bindPanel(panel);

    const [users, types, templates, config, services, calendar, categories] = await Promise.all([
        dataService.load('Benutzer'),
        dataService.load('ServiceTypes'),
        dataService.load('ServiceTemplates'),
        dataService.load('AppConfig'),
        dataService.load('Dienste'),
        dataService.load('LiturgicalCalendar'),
        dataService.load('Category'),
    ].map(p => p.catch(err => { logger.warn('[SettingsHome] load failed', err); return []; })));

    if (run !== homeRun || !panel.isConnected) return;

    const data = {
        users: users || [], types: types || [], templates: templates || [],
        config: dedupeConfig(config || []), services: services || [],
        calendar: calendar || [], categories: categories || [],
    };
    panel._settingsHomeData = data;

    fillTileStatus(panel, data);
    renderSetupCheck(panel, data);
    applySearch(panel);   // falls schon getippt wurde, während geladen wurde

    // Nachgeladene Zusatzinfos (einzeln, Fehler blenden nur die jeweilige Angabe aus)
    loadAutomationStatus(panel, run);
    loadLayoutStatus(panel, run);
}

function dedupeConfig(rows) {
    const byKey = new Map();
    for (const r of rows) {
        const key = r.Key;
        if (!key || INTERNAL_CONFIG_KEY.test(key)) continue;
        if (!byKey.has(key)) byKey.set(key, r);
    }
    return [...byKey.values()];
}

// ============================================================
// RENDER
// ============================================================

function renderSkeleton() {
    const groups = SETTINGS_GROUPS.map(g => `
        <section class="settings-home-group" data-group="${g.key}">
            <h3 class="settings-home-group-title">${escapeHtml(g.label)}</h3>
            <div class="settings-home-tiles">
                ${g.pages.map(p => renderTile(p, g)).join('')}
            </div>
        </section>`).join('');

    return `
        <div class="settings-page settings-home">
            <header class="settings-page-head">
                <h2>Overview</h2>
                <p class="settings-page-desc">Everything that shapes how the app works for your music ministry. Open an area, or search for a single setting.</p>
            </header>

            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group settings-home-search">
                        <div class="field-group">
                            <label for="settingsHomeSearch">Search settings</label>
                            <input type="search" id="settingsHomeSearch" class="field-input" placeholder="e.g. organist, PDF, wedding" autocomplete="off">
                        </div>
                    </div>
                </div>
            </div>

            <section class="settings-card settings-home-results" hidden>
                <header class="settings-card-head">
                    <h3>Matching settings</h3>
                    <span class="ip-pill tint-slate settings-home-results-count"></span>
                </header>
                <div class="settings-home-results-list"></div>
            </section>

            <div class="settings-home-layout">
                <div class="settings-home-groups">
                    ${groups}
                    <div class="settings-empty settings-home-noresult" hidden>No settings page or setting matches your search.</div>
                </div>
                <aside class="settings-home-side">
                    <section class="settings-card settings-home-check" aria-live="polite">
                        <header class="settings-card-head">
                            <h3>Setup check</h3>
                            <span class="ip-pill tint-slate settings-home-check-summary">Checking…</span>
                        </header>
                        <div class="settings-home-check-list">
                            <div class="settings-loading">Checking your setup…</div>
                        </div>
                    </section>
                </aside>
            </div>
        </div>`;
}

function renderTile(page, group) {
    const search = `${page.title} ${page.desc} ${page.key} ${group.label} ${page.keywords || ''}`.toLowerCase();
    return `
        <button type="button" class="ip-summary-card settings-home-tile" data-open="${page.key}" data-search="${escapeHtml(search)}">
            <span class="ip-icon-chip tint-${group.tint}">${svg(ICON_PATHS[page.key] || '')}</span>
            <span class="settings-home-tile-text">
                <span class="settings-home-tile-title">${escapeHtml(page.title)}</span>
                <span class="settings-home-tile-desc">${escapeHtml(page.desc)}</span>
                <span class="settings-home-tile-status" data-status-for="${page.key}"></span>
            </span>
        </button>`;
}

function bindPanel(panel) {
    // Panel-Element bleibt über Seitenwechsel bestehen → nur einmal binden
    if (panel.dataset.homeBound) return;
    panel.dataset.homeBound = '1';

    panel.addEventListener('click', (e) => {
        const target = e.target.closest('[data-open]');
        if (target && panel.contains(target)) navigate(panel, target.dataset.open);
    });
    panel.addEventListener('input', (e) => {
        if (e.target.id === 'settingsHomeSearch') applySearch(panel);
    });
    panel.addEventListener('keydown', (e) => {
        if (e.target.id === 'settingsHomeSearch' && e.key === 'Escape' && e.target.value) {
            e.target.value = '';
            applySearch(panel);
            e.stopPropagation();
        }
    });
}

function setStatus(panel, key, text, tone = '') {
    const el = panel.querySelector(`[data-status-for="${key}"]`);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-attention', tone === 'attention');
}

function fillTileStatus(panel, d) {
    const activeUsers = d.users.filter(isActiveUser);
    const inactive = d.users.length - activeUsers.length;
    setStatus(panel, 'users', d.users.length
        ? `${plural(activeUsers.length, 'active user')}${inactive ? ` · ${inactive} inactive` : ''}` : '');

    const cfg = (key) => d.config.find(r => r.Key === key)?.Value;
    const churchName = cfg('church_full_name') || cfg('church_name') || '';
    setStatus(panel, 'general', churchName);

    const tmplCount = countEmailTemplates(d.config);
    setStatus(panel, 'emails', tmplCount ? plural(tmplCount, 'template') : '');

    setStatus(panel, 'servicetypes', d.types.length ? plural(d.types.length, 'type') : '');

    const realTemplates = d.templates.filter(t => !isOn(t.IsGhost));
    const inactiveTmpl = realTemplates.filter(t => !isOn(t.Active)).length;
    setStatus(panel, 'servicetemplates', realTemplates.length
        ? `${realTemplates.length - inactiveTmpl} active${inactiveTmpl ? ` · ${inactiveTmpl} inactive` : ''}` : '');

    setStatus(panel, 'verse', d.calendar.length ? plural(d.calendar.length, 'feast') : '');
    setStatus(panel, 'archivetypes', d.categories.length ? plural(d.categories.length, 'type') : '');
}

function countEmailTemplates(config) {
    const subjects = config.filter(r => /^email_.+_subject$/i.test(r.Key)).length;
    let custom = 0;
    const raw = config.find(r => r.Key === 'email_custom_templates')?.Value;
    if (raw) {
        try { const arr = JSON.parse(raw); if (Array.isArray(arr)) custom = arr.length; } catch { /* ungültig → 0 */ }
    }
    return subjects + custom;
}

async function loadAutomationStatus(panel, run) {
    try {
        const res = await getJson('/api/automation.php?action=list&status=draft');
        if (run !== homeRun || !panel.isConnected) return;
        const n = Array.isArray(res.drafts) ? res.drafts.length : 0;
        setStatus(panel, 'automation', n ? `${plural(n, 'draft')} to approve` : 'Nothing to approve', n ? 'attention' : '');
    } catch (err) {
        if (err.status !== 403) logger.warn('[SettingsHome] automation status', err);
    }
}

async function loadLayoutStatus(panel, run) {
    try {
        const list = await getJson('/api/modal-layouts.php?list=true');
        if (run !== homeRun || !panel.isConnected) return;
        if (Array.isArray(list)) setStatus(panel, 'modalbuilder', plural(list.length, 'layout'));
    } catch (err) {
        logger.warn('[SettingsHome] layout status', err);
    }
}

// ============================================================
// SUCHE
// ============================================================

function applySearch(panel) {
    const input = panel.querySelector('#settingsHomeSearch');
    if (!input) return;
    const q = input.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const matches = (text) => terms.every(t => text.includes(t));

    let visibleTiles = 0;
    panel.querySelectorAll('.settings-home-group').forEach(section => {
        let inGroup = 0;
        section.querySelectorAll('.settings-home-tile').forEach(tile => {
            const show = !terms.length || matches(tile.dataset.search || '');
            tile.hidden = !show;
            if (show) inGroup++;
        });
        section.hidden = inGroup === 0;
        visibleTiles += inGroup;
    });

    const resultsCard = panel.querySelector('.settings-home-results');
    const list = panel.querySelector('.settings-home-results-list');
    const config = panel._settingsHomeData?.config || [];
    let found = [];
    if (terms.length) {
        found = config.filter(r => matches(`${r.Label || ''} ${r.Description || ''} ${r.Key} ${r.Category || ''}`.toLowerCase()));
    }
    if (resultsCard && list) {
        resultsCard.hidden = found.length === 0;
        const max = 25;
        list.innerHTML = found.slice(0, max).map(r => {
            const page = PAGE_BY_KEY[pageForConfigKey(r.Key)];
            const label = r.Label && r.Label !== r.Key ? r.Label : humanizeKey(r.Key);
            return `
                <button type="button" class="settings-home-result" data-open="${page.key}">
                    <span class="settings-home-result-main">
                        <span class="settings-home-result-label">${escapeHtml(label)}</span>
                        ${r.Description ? `<span class="settings-home-result-desc">${escapeHtml(r.Description)}</span>` : ''}
                        <code class="settings-home-result-key">${escapeHtml(r.Key)}</code>
                    </span>
                    <span class="ip-pill tint-slate">${escapeHtml(page.title)}</span>
                </button>`;
        }).join('') + (found.length > max ? `<p class="settings-home-more">${found.length - max} more — refine your search.</p>` : '');
        const count = panel.querySelector('.settings-home-results-count');
        if (count) count.textContent = String(found.length);
    }

    const empty = panel.querySelector('.settings-home-noresult');
    if (empty) empty.hidden = !(terms.length && visibleTiles === 0 && found.length === 0);
}

function humanizeKey(key) {
    const s = String(key || '').replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

// ============================================================
// SETUP-CHECK
// ============================================================

function buildChecks(d) {
    const checks = [];
    const today = parishToday();
    const active = d.users.filter(isActiveUser);

    // Aktive Benutzer ohne E-Mail
    const noEmail = active.filter(u => blank(u.Email));
    checks.push(noEmail.length
        ? { level: 'warn', page: 'users', title: `${plural(noEmail.length, 'active user')} without email`,
            detail: `${namesPreview(noEmail.map(userName))} — they get no schedules, reminders or password resets.` }
        : { level: 'ok', page: 'users', title: 'All active users have an email address' });

    // Staff ohne Telefon/E-Mail
    const staffMissing = active.filter(u => isOn(u.Staff) && (blank(u.Phone) || blank(u.Email)));
    if (active.some(u => isOn(u.Staff))) {
        checks.push(staffMissing.length
            ? { level: 'warn', page: 'users', title: `${plural(staffMissing.length, 'staff member')} without phone or email`,
                detail: namesPreview(staffMissing.map(u => {
                    const miss = [blank(u.Phone) ? 'phone' : '', blank(u.Email) ? 'email' : ''].filter(Boolean).join(' + ');
                    return `${userName(u)} (${miss})`;
                })) }
            : { level: 'ok', page: 'users', title: 'Staff contact details are complete' });
    }

    // Deaktivierungsdatum überschritten, Konto noch aktiv
    const expired = active.filter(u => !blank(u.AktivBis) && String(u.AktivBis).slice(0, 10) < today);
    checks.push(expired.length
        ? { level: 'warn', page: 'users', title: `${plural(expired.length, 'user')} past their end date but still active`,
            detail: namesPreview(expired.map(u => `${userName(u)} (until ${formatUsDate(String(u.AktivBis).slice(0, 10))})`)) }
        : { level: 'ok', page: 'users', title: 'No user is past their end date' });

    // Service Types ohne Dienste in den letzten und nächsten 12 Monaten (nur Info)
    if (d.types.length && d.services.length) {
        const from = addMonths(today, -12), to = addMonths(today, 12);
        const used = new Set();
        for (const s of d.services) {
            const day = String(s.Datum || '').slice(0, 10);
            if (day && day >= from && day <= to && s.Auswahl != null) used.add(String(s.Auswahl));
        }
        const idle = d.types.filter(t => !used.has(String(recId(t))));
        checks.push(idle.length
            ? { level: 'info', page: 'servicetypes', title: `${plural(idle.length, 'service type')} not used in the last or next 12 months`,
                detail: namesPreview(idle.map(t => t.Service || `Type #${recId(t)}`)) }
            : { level: 'ok', page: 'servicetypes', title: 'Every service type is in use' });
    }

    // Wiederkehrende Dienste inaktiv (nur Info)
    const realTemplates = d.templates.filter(t => !isOn(t.IsGhost));
    const inactiveTmpl = realTemplates.filter(t => !isOn(t.Active));
    if (inactiveTmpl.length) {
        checks.push({ level: 'info', page: 'servicetemplates', title: `${plural(inactiveTmpl.length, 'recurring service')} switched off`,
            detail: `${namesPreview(inactiveTmpl.map(t => t.Name || `#${recId(t)}`))} — not generated in new plans.` });
    }

    // E-Mail-Vorlagen (nur Info)
    const tmplCount = countEmailTemplates(d.config);
    checks.push(tmplCount
        ? { level: 'ok', page: 'emails', title: `${plural(tmplCount, 'email template')} set up` }
        : { level: 'warn', page: 'emails', title: 'No email templates set up yet',
            detail: 'Emails to cantors and organists fall back to the built-in wording.' });

    return checks;
}

function renderSetupCheck(panel, d) {
    const list = panel.querySelector('.settings-home-check-list');
    const summary = panel.querySelector('.settings-home-check-summary');
    if (!list) return;

    const checks = buildChecks(d);
    const order = { warn: 0, info: 1, ok: 2 };
    checks.sort((a, b) => order[a.level] - order[b.level]);

    const warn = checks.filter(c => c.level === 'warn').length;
    if (summary) {
        summary.className = `ip-pill settings-home-check-summary tint-${warn ? 'amber' : 'green'}`;
        summary.textContent = warn ? `${warn} to fix` : 'All good';
    }

    const LEVEL = { warn: ['Fix', 'amber'], info: ['Note', 'blue'], ok: ['OK', 'green'] };
    list.innerHTML = checks.map(c => {
        const [lbl, tint] = LEVEL[c.level];
        const page = PAGE_BY_KEY[c.page];
        return `
            <div class="settings-home-check-item is-${c.level}">
                <span class="ip-pill tint-${tint}">${lbl}</span>
                <div class="settings-home-check-text">
                    <span class="settings-home-check-title">${escapeHtml(c.title)}</span>
                    ${c.detail ? `<span class="settings-home-check-detail">${c.detail}</span>` : ''}
                </div>
                ${c.level !== 'ok' && page ? `<button type="button" class="btn btn-secondary" data-open="${page.key}">Open ${escapeHtml(page.title)}</button>` : ''}
            </div>`;
    }).join('');
}

