/**
 * /modules/Settings/SettingsAutomation.js
 * Freigabe-Oberfläche der Automations-Engine: zeigt die vom Cron erzeugten Mail-ENTWÜRFE
 * (Chor-Dank, Proben-Reminder, One-and-Done-Einladungen), erlaubt Bearbeiten, Neu-Generieren
 * (KI), Freigeben & Senden, Verwerfen — plus Verlauf (Sent/Dismissed), Einstellungen und
 * „Jetzt prüfen" (Hintergrund-Job mit Polling, der Proxy kappt nach 60 s).
 * Es wird NICHTS automatisch versendet — alles erst nach Freigabe.
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { formatMonth, formatInstantUs, weekdayOrNone } from '/src/core/parish-time.js';
import { confirm } from '/src/core/confirmDialog.js';
import { configService } from '/src/core/config-service.js';
import { dataService } from '/src/core/data-service.js';
import { formatUsDate, formatUsTime } from '/src/core/us-datetime.js';

const API = '/api/automation.php';

const TYPE_LABEL = {
    choir_thanks: 'Choir thank-you',
    rehearsal_reminder: 'Rehearsal reminder',
    oneanddone_invite: 'One-and-Done invitation',
    payroll_reminder: 'Payroll reminder',
};
const MILESTONE_LABEL = {
    'next-day': '1 day after rehearsal',
    '2d-before': '2 days before rehearsal',
    '14d': '14 days before',
    '7d': '7 days before',
};
const FILTERS = [
    { key: 'draft', label: 'Drafts' },
    { key: 'sent', label: 'Sent' },
    { key: 'dismissed', label: 'Dismissed' },
];

const ICON = {
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/></svg>',
    dollar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.8 7 7s2.2 3 5 3.5 5 1.5 5 3.5-2.2 3.5-5 3.5-5-1.1-5-3"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>',
};

// Modulweiter Zustand — überlebt Tab-Wechsel (gleiche Modul-Instanz), init() rendert immer neu.
const state = {
    panel: null,
    seq: 0,
    filter: 'draft',
    settings: {},
    users: [],
    drafts: [],        // Liste des aktiven Filters
    openCount: null,   // Anzahl offener Entwürfe (Summary)
    running: false,    // „Check now"-Job läuft
    baselines: new Map(),
    globalBound: false,
};

// ============================================================
// SANITIZER (Allowlist: p, br, strong, em, ul, ol, li, a[href])
// ============================================================

const SAFE_TAGS = new Set(['P', 'BR', 'STRONG', 'EM', 'UL', 'OL', 'LI', 'A']);
const RENAME_TAGS = { B: 'strong', I: 'em' };
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH', 'HEAD', 'TITLE', 'META', 'LINK', 'BASE', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

/**
 * KI-/Entwurfs-HTML auf wenige Basis-Tags reduzieren, bevor es in ein contenteditable geht.
 * DOMParser führt nichts aus und lädt keine Bilder; die Ausgabe wird neu aufgebaut (keine Attribute
 * außer href auf http/https/mailto). Unbekannte Tags werden ausgepackt, der Text bleibt.
 * Gegenstück serverseitig: autoSanitizeHtml() in api/automation.php.
 */
export function sanitizeBasicHtml(html) {
    if (!html) return '';
    const src = new DOMParser().parseFromString(String(html), 'text/html');
    const dst = document.implementation.createHTMLDocument('');
    const root = dst.createElement('div');
    const copy = (from, to) => {
        for (const node of Array.from(from.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE) { to.appendChild(dst.createTextNode(node.nodeValue)); continue; }
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const tag = node.tagName.toUpperCase();
            if (DROP_TAGS.has(tag)) continue;
            const name = RENAME_TAGS[tag] || (SAFE_TAGS.has(tag) ? tag.toLowerCase() : null);
            if (!name) {
                copy(node, to);
                // contenteditable erzeugt bei Enter <div>-Zeilen → als Zeilenumbruch erhalten
                if (tag === 'DIV' && node.nextSibling) to.appendChild(dst.createElement('br'));
                continue;
            }
            const el = dst.createElement(name);
            if (name === 'a') {
                const href = (node.getAttribute('href') || '').trim();
                if (/^(https?:|mailto:)/i.test(href)) el.setAttribute('href', href);
            }
            copy(node, el);
            to.appendChild(el);
        }
    };
    copy(src.body, root);
    return root.innerHTML;
}

// ============================================================
// API
// ============================================================

function apiErrorMessage(status, data) {
    if (status === 403) return 'Not allowed';
    if (status === 429) return 'Too many requests — please wait a minute';
    return (data && data.error) || `Request failed (HTTP ${status})`;
}

async function apiGet(qs) {
    const r = await fetch(`${API}?${qs}`, { credentials: 'same-origin' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) { const e = new Error(apiErrorMessage(r.status, d)); e.status = r.status; throw e; }
    return d;
}

async function apiPost(body) {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) { const e = new Error(apiErrorMessage(r.status, d)); e.status = r.status; throw e; }
    return d;
}

// ============================================================
// INIT
// ============================================================

export async function initAutomation(panel) {
    const seq = ++state.seq;
    state.panel = panel;
    state.baselines.clear();
    bindGlobalOnce();

    panel.innerHTML = `
        <div class="settings-page sa-page">
            <header class="settings-page-head">
                <h2>Automations</h2>
                <p class="settings-page-desc">The daily check creates email drafts. Review, edit and send them here — nothing goes out automatically (except the payroll reminder once you turn it on).</p>
            </header>
            <div class="ip-summary-grid sa-summary" id="saSummary"></div>

            <section class="sa-section sa-payroll" id="saPayroll" aria-labelledby="saPayrollTitle">
                <h3 class="sa-section-title" id="saPayrollTitle">Payroll reminder</h3>
                <div class="sa-empty">Loading…</div>
            </section>

            <section class="sa-section" aria-labelledby="saDraftsTitle">
                <div class="toolbar-card">
                    <div class="toolbar-row">
                        <div class="toolbar-group"><h3 class="sa-section-title" id="saDraftsTitle">Email drafts</h3></div>
                        <div class="toolbar-group">
                            <span class="sa-run-status" id="saRunStatus" hidden></span>
                            <button type="button" class="btn btn-primary" id="saRun">${ICON.refresh}<span>Check for new drafts now</span></button>
                        </div>
                    </div>
                </div>
                <div class="filter-bar">
                    <div class="filter-group" id="saFilters">
                        ${FILTERS.map(f => `<button type="button" class="filter-btn${f.key === state.filter ? ' active' : ''}" data-filter="${f.key}">${f.label}</button>`).join('')}
                    </div>
                </div>
                <div id="saDrafts" class="sa-drafts"><div class="sa-empty">Loading…</div></div>
            </section>

            <section class="sa-section sa-settings" id="saSettings" aria-labelledby="saSettingsTitle">
                <h3 class="sa-section-title" id="saSettingsTitle">Settings</h3>
                <div class="sa-empty">Loading…</div>
            </section>
        </div>`;

    panel.querySelector('#saRun').addEventListener('click', onRunClick);
    panel.querySelector('#saFilters').addEventListener('click', onFilterClick);
    panel.querySelector('#saDrafts').addEventListener('click', onDraftAction);
    panel.querySelector('#saDrafts').addEventListener('input', onDraftInput);
    syncRunButton();

    try {
        const [settingsRes, users] = await Promise.all([
            apiGet('action=settings'),
            dataService.load('Benutzer').catch(() => []),
            configService.load()
        ]);
        if (seq !== state.seq || !panel.isConnected) return;
        state.settings = settingsRes.settings || {};
        state.users = Array.isArray(users) ? users : [];
        renderSettings();
        loadPayroll(seq);
        await loadDrafts(seq);
    } catch (e) {
        logger.error('[Automation] load', e);
        if (seq !== state.seq || !panel.isConnected) return;
        panel.querySelector('#saDrafts').innerHTML = `<div class="sa-empty">Could not load automations: ${escapeHtml(e.message)}</div>`;
        panel.querySelector('#saSettings .sa-empty')?.remove();
    }
}

/** document/window-Listener nur einmal pro Modul-Instanz. */
function bindGlobalOnce() {
    if (state.globalBound) return;
    state.globalBound = true;
    window.addEventListener('beforeunload', (e) => {
        if (state.panel?.isConnected && anyDirty()) { e.preventDefault(); e.returnValue = ''; }
    });
}

async function loadDrafts(seq = state.seq) {
    const list = state.panel?.querySelector('#saDrafts');
    if (!list) return;
    try {
        const reqs = [apiGet(`action=list&status=${state.filter}`)];
        if (state.filter !== 'draft') reqs.push(apiGet('action=list&status=draft'));
        const [res, openRes] = await Promise.all(reqs);
        if (seq !== state.seq || !state.panel.isConnected) return;
        state.drafts = res.drafts || [];
        state.openCount = (state.filter === 'draft' ? state.drafts : (openRes?.drafts || [])).length;
        renderDrafts();
        renderSummary();
    } catch (e) {
        logger.error('[Automation] list', e);
        if (seq !== state.seq || !state.panel.isConnected) return;
        list.innerHTML = `<div class="sa-empty">Could not load drafts: ${escapeHtml(e.message)}</div>`;
    }
}

// ============================================================
// RENDER
// ============================================================

function renderSummary() {
    const host = state.panel?.querySelector('#saSummary');
    if (!host) return;
    const s = state.settings;
    const onOff = (v) => v ? 'On' : 'Off';
    const funeralOn = configService.get('funeral_cantor_notify_enabled') === 'true';
    const cards = [
        { label: 'Open drafts', value: state.openCount ?? '–', icon: ICON.mail, tint: state.openCount ? 'amber' : 'slate' },
        { label: 'Choir thank-you', value: onOff(s.choir_thanks_enabled), icon: ICON.heart, tint: s.choir_thanks_enabled ? 'green' : 'slate' },
        { label: 'Rehearsal reminder', value: onOff(s.rehearsal_reminder_enabled), icon: ICON.clock, tint: s.rehearsal_reminder_enabled ? 'green' : 'slate' },
        { label: 'One-and-Done', value: onOff(s.oneanddone_enabled), icon: ICON.users, tint: s.oneanddone_enabled ? 'green' : 'slate' },
        { label: 'Funeral notification', value: onOff(funeralOn), icon: ICON.bell, tint: funeralOn ? 'green' : 'slate' },
    ];
    host.innerHTML = cards.map(c => `
        <div class="ip-summary-card">
            <span class="ip-icon-chip tint-${c.tint}">${c.icon}</span>
            <span class="ip-summary-text">
                <span class="ip-summary-label">${escapeHtml(c.label)}</span>
                <span class="ip-summary-value">${escapeHtml(String(c.value))}</span>
            </span>
        </div>`).join('');
}

function renderDrafts() {
    const list = state.panel?.querySelector('#saDrafts');
    if (!list) return;
    state.baselines.clear();
    state.panel.querySelectorAll('#saFilters .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === state.filter));
    if (!state.drafts.length) {
        const empty = { draft: 'No open drafts.', sent: 'No sent emails yet.', dismissed: 'No dismissed drafts.' }[state.filter];
        list.innerHTML = `<div class="sa-empty">${empty}</div>`;
        return;
    }
    list.innerHTML = state.drafts.map(draftCard).join('');
    // Ausgangsstand je Karte merken (nach dem Einsetzen — der Browser normalisiert innerHTML)
    list.querySelectorAll('.sa-draft[data-editable="1"]').forEach(card => {
        state.baselines.set(card.dataset.id, readCard(card));
    });
}

/**
 * Umschlag eines Entwurfs. One & Done: To = Music Director und Liturgical coordinator, der Rest im
 * Bcc — beides rechnet der Server (api/automation.php → list: SendTo, BccCount).
 */
function envelopeOf(d) {
    const count = Array.isArray(d?.Recipients) ? d.Recipients.length : 0;
    if (!Array.isArray(d?.SendTo)) return { split: false, to: '', count };
    return { split: true, to: d.SendTo.map(r => r.name || r.email).join(' and '), count: Number(d.BccCount ?? count) };
}

const plural = (n) => `${n} recipient${n === 1 ? '' : 's'}`;

function recipientSummary(d) {
    const env = envelopeOf(d);
    if (!env.split) return plural(env.count);
    if (!env.to) return `${plural(env.count)} in Bcc · no Music Director chosen in Settings → General`;
    return `To ${escapeHtml(env.to)} · ${plural(env.count)} in Bcc`;
}

function draftCard(d) {
    const editable = d.Status === 'draft';
    const recips = Array.isArray(d.Recipients) ? d.Recipients : [];
    const meta = [];
    if (d.TriggerDate) meta.push(`Created ${escapeHtml(formatUsDate(d.TriggerDate))}`);
    if (d.ChoirName) meta.push(`Choir: ${escapeHtml(d.ChoirName)}`);
    if (d.ServiceDate) {
        const when = [formatUsDate(d.ServiceDate), formatUsTime(d.ServiceTime)].filter(Boolean).join(' ');
        meta.push(`Service: ${escapeHtml(when)}${d.ServiceFeast ? ` · ${escapeHtml(d.ServiceFeast)}` : ''}`);
    }
    const statusPill = d.Status === 'sent'
        ? `<span class="ip-pill tint-green">Sent ${escapeHtml(formatInstantUs(d.sent_at))}</span>`
        : d.Status === 'dismissed' ? '<span class="ip-pill tint-slate">Dismissed</span>' : '';
    const body = sanitizeBasicHtml(d.BodyHtml || '');

    return `
        <article class="sa-draft" data-id="${escapeHtml(String(d.id))}" data-editable="${editable ? 1 : 0}">
            <header class="sa-draft-hd">
                <div class="sa-draft-title">
                    <span class="sa-type">${escapeHtml(TYPE_LABEL[d.Type] || d.Type || 'Email')}</span>
                    ${d.Milestone ? `<span class="ip-pill tint-blue">${escapeHtml(MILESTONE_LABEL[d.Milestone] || d.Milestone)}</span>` : ''}
                    ${statusPill}
                    <span class="ip-pill tint-amber sa-dirty" hidden>Unsaved changes</span>
                </div>
                ${meta.length ? `<div class="sa-draft-meta">${meta.map(m => `<span>${m}</span>`).join('')}</div>` : ''}
            </header>
            ${editable ? `
                <div class="field-group">
                    <label for="saSubj-${escapeHtml(String(d.id))}">Subject</label>
                    <input type="text" class="field-input sa-subj" id="saSubj-${escapeHtml(String(d.id))}" value="${escapeHtml(d.Subject || '')}">
                </div>
                <div class="field-group">
                    <label>Message</label>
                    <div class="sa-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message">${body}</div>
                </div>` : `
                <div class="sa-subj-ro">${escapeHtml(d.Subject || '')}</div>
                <div class="sa-body is-readonly">${body}</div>`}
            <footer class="sa-draft-ft">
                <details class="sa-recips">
                    <summary>${recipientSummary(d)}</summary>
                    <div class="sa-recip-list">${recips.map(r => `<span title="${escapeHtml(r.email || '')}">${escapeHtml(r.name || r.email || '')}</span>`).join('')}</div>
                </details>
                ${editable ? `
                <div class="sa-actions">
                    ${d.Type === 'choir_thanks' ? '<button type="button" class="btn btn-secondary" data-act="regen" title="Write a new AI text">Regenerate</button>' : ''}
                    <button type="button" class="btn btn-secondary" data-act="save">Save draft</button>
                    <button type="button" class="btn btn-secondary" data-act="dismiss">Discard</button>
                    <button type="button" class="btn btn-primary" data-act="approve">Approve &amp; send</button>
                </div>` : ''}
            </footer>
        </article>`;
}

function renderSettings() {
    const host = state.panel?.querySelector('#saSettings');
    if (!host) return;
    const s = state.settings;
    const contactId = String(configService.get('funeral_cantor_notify_contact', '') || '');
    const contacts = activeContacts();
    const hasCurrent = !contactId || contacts.some(c => c.id === contactId);
    const currentUser = !hasCurrent ? state.users.map(raw => raw.fields || raw).find(u => String(u.BenutzerID ?? u.id) === contactId) : null;

    host.innerHTML = `
        <h3 class="sa-section-title" id="saSettingsTitle">Settings</h3>
        <div class="sa-settings-grid">
            <fieldset class="sa-fieldset">
                <legend>Draft types</legend>
                <label class="checkbox-inline"><input type="checkbox" id="saChoirThanks" ${s.choir_thanks_enabled ? 'checked' : ''}> Choir thank-you email (1 day after rehearsal, AI-written)</label>
                <label class="checkbox-inline"><input type="checkbox" id="saRehearsal" ${s.rehearsal_reminder_enabled ? 'checked' : ''}> Rehearsal reminder (2 days before)</label>
                <label class="checkbox-inline"><input type="checkbox" id="saOneAndDone" ${s.oneanddone_enabled ? 'checked' : ''}> One-and-Done invitations (14 and 7 days before each service the One &amp; Done choir sings)</label>
            </fieldset>

            <fieldset class="sa-fieldset">
                <legend>AI writing style</legend>
                <div class="field-group">
                    <label for="saDirector">Sender name used in the text</label>
                    <input type="text" class="field-input" id="saDirector" value="${escapeHtml(s.director_name || '')}">
                </div>
                <div class="field-group">
                    <label for="saStyle">Style examples</label>
                    <textarea class="field-input sa-style" id="saStyle" rows="7" placeholder="Paste 1–3 of your typical emails to the choir here…">${escapeHtml(s.style_examples || '')}</textarea>
                    <p class="sa-hint">Your own sample emails — the more you add, the better the AI matches your tone.</p>
                </div>
            </fieldset>

            <fieldset class="sa-fieldset">
                <legend>Funeral — cantor notification</legend>
                <p class="sa-hint">When a cantor is assigned to — or changed for — a funeral, the chosen contact gets a short email right away. The wording is in Email Templates (“Funeral – Cantor Assigned / Changed”).</p>
                <label class="checkbox-inline"><input type="checkbox" id="saFuneralCantor" ${configService.get('funeral_cantor_notify_enabled') === 'true' ? 'checked' : ''}> Notify a contact when a cantor is assigned or changed for a funeral</label>
                <div class="field-group">
                    <label for="saFuneralContact">Send to</label>
                    <select id="saFuneralContact" class="field-select sa-select">
                        <option value="">Select contact…</option>
                        ${!hasCurrent ? `<option value="${escapeHtml(contactId)}" selected>${escapeHtml(currentUser ? `${userName(currentUser)} (inactive or no email)` : `User #${contactId} (not found)`)}</option>` : ''}
                        ${contacts.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === contactId ? 'selected' : ''}>${escapeHtml(`${c.name} (${c.email})`)}</option>`).join('')}
                    </select>
                </div>
            </fieldset>
        </div>
        <div class="sa-settings-actions">
            <button type="button" class="btn btn-primary" id="saSaveSettings">Save settings</button>
        </div>`;
    host.querySelector('#saSaveSettings').addEventListener('click', onSaveSettings);
}

// ============================================================
// PAYROLL-ERINNERUNG (api/payroll-reminder-lib.php) — seit 30.09.2026
// Vor jeder Abgabefrist eine KI-formulierte Mail mit persönlichem Timesheet-Link an alle, die per
// Timesheet bezahlt werden. Versendet wird erst, wenn hier „Turn on" bestätigt wurde; vorher nur Vorschau.
// ============================================================

const LINK_LABEL = { personal: 'Personal link', 'sign-in': 'Sign-in link (admin)', none: 'No email — not sent' };
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (iso) => DAY_NAMES[weekdayOrNone(String(iso).slice(0, 10))] || '';

async function loadPayroll(seq = state.seq, withText = false) {
    const host = state.panel?.querySelector('#saPayroll');
    if (!host) return;
    try {
        const data = await apiGet(`action=payroll_preview&text=${withText ? 1 : 0}`);
        if (seq !== state.seq || !host.isConnected) return;
        state.payroll = data;
        renderPayroll();
    } catch (e) {
        logger.error('[Automation] payroll preview', e);
        if (seq === state.seq) host.querySelector('.sa-empty, .sa-pr-body')?.replaceWith(Object.assign(document.createElement('div'), { className: 'sa-empty', textContent: `Could not load: ${e.message}` }));
    }
}

function renderPayroll() {
    const host = state.panel?.querySelector('#saPayroll');
    const p = state.payroll;
    if (!host || !p) return;
    const n = p.next;
    const sendable = (p.recipients || []).filter(r => r.link !== 'none');
    const warn = [];
    if (n && !p.timesheetsOn) warn.push('Timesheets are not shown to employees yet (Settings → Payroll & Timesheets → “Show Timesheets to employees”). Until then the personal links open an empty page.');
    if (n && p.testEmail) warn.push(`Timesheets test mode is on: every email goes only to ${escapeHtml(p.testEmail)}, not to the staff.`);
    const daysOpts = [1, 2, 3, 4, 5, 6].map(d => `<option value="${d}" ${d === p.daysBefore ? 'selected' : ''}>${d} day${d > 1 ? 's' : ''} before</option>`).join('');
    const sample = p.sample ? `
        <div class="sa-pr-sample">
            <div class="sa-pr-sample-head"><strong>Example email</strong> — to ${escapeHtml(p.sample.to)}${p.sample.ai ? ' · written by AI, new wording every time' : ' · AI unavailable, fallback text'}</div>
            <div class="sa-pr-subject">Subject: ${escapeHtml(p.sample.subject)}</div>
            <iframe class="sa-pr-frame" sandbox="" title="Example email" srcdoc="${escapeHtml(`<body style="font-family:system-ui,sans-serif;font-size:14px;color:#1e293b;margin:14px">${p.sample.html}</body>`)}"></iframe>
        </div>` : '';
    host.innerHTML = `
        <h3 class="sa-section-title" id="saPayrollTitle">Payroll reminder</h3>
        <div class="sa-pr-body">
            <p class="sa-hint">Before each timesheet deadline, everyone paid by timesheet — plus, always, the Music Office Assistant (Settings → General) and all Section Leaders — gets a friendly email (worded by AI, different every time) with the pay period, the due date, payday and a personal link that opens only their own timesheet. Dates come from Settings → Payroll &amp; Timesheets.</p>
            <div class="sa-pr-status ${p.enabled ? 'is-on' : 'is-off'}">
                <span>${p.enabled ? '● Automatic sending is ON' : '○ Automatic sending is OFF — nothing is sent'}</span>
                <button type="button" class="btn ${p.enabled ? 'btn-secondary' : 'btn-primary'}" id="saPrToggle">${p.enabled ? 'Turn off' : 'Turn on automatic sending'}</button>
            </div>
            ${warn.map(w => `<p class="sa-pr-warn">⚠ ${w}</p>`).join('')}
            <div class="sa-pr-grid">
                <label class="field-group"><span>Send</span><select class="field-select" id="saPrDays">${daysOpts}</select></label>
                ${n ? `<div class="sa-pr-next">
                    <div><span>Next email</span><strong>${escapeHtml(weekdayOf(n.sendDate))}, ${escapeHtml(formatUsDate(n.sendDate))}${p.alreadySent ? ' (already sent)' : ''}</strong></div>
                    ${Object.entries(n.facts).map(([k, v]) => `<div><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join('')}
                </div>` : '<p class="sa-hint">No upcoming pay period found.</p>'}
            </div>
            ${n ? `<details class="sa-pr-recips" ${p.sample ? 'open' : ''}>
                <summary>${sendable.length} recipient${sendable.length === 1 ? '' : 's'}${sendable.length !== p.recipients.length ? ` · ${p.recipients.length - sendable.length} without email` : ''}</summary>
                <table class="data-table"><thead><tr><th>Name</th><th>Email</th><th>Paid as</th><th>Link</th></tr></thead><tbody>
                ${p.recipients.map(r => `<tr class="${r.link === 'none' || !r.onPayroll ? 'sa-pr-missing' : ''}"><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.email || '—')}</td><td>${escapeHtml(r.method)}${r.onPayroll ? '' : '<br><small>Set a timesheet pay method in Timesheets → People &amp; payment, otherwise the link opens nothing.</small>'}</td><td>${LINK_LABEL[r.link]}</td></tr>`).join('')}
                </tbody></table>
            </details>` : ''}
            ${sample}
            <div class="sa-pr-actions">
                <button type="button" class="btn btn-secondary" id="saPrPreview" ${n ? '' : 'disabled'}>${p.sample ? 'New example (AI)' : 'Preview email'}</button>
                <button type="button" class="btn btn-secondary" id="saPrTest" ${n ? '' : 'disabled'}>Send example to me</button>
            </div>
        </div>`;
    host.querySelector('#saPrToggle').addEventListener('click', onPayrollToggle);
    host.querySelector('#saPrDays').addEventListener('change', onPayrollDays);
    host.querySelector('#saPrPreview')?.addEventListener('click', async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = 'Writing example…';
        await loadPayroll(state.seq, true);
    });
    host.querySelector('#saPrTest')?.addEventListener('click', async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = 'Sending…';
        try { const r = await apiPost({ action: 'payroll_test' }); notify.success(`Example sent to ${r.to}`); }
        catch (err) { notify.error(err.message); }
        b.disabled = false; b.textContent = 'Send example to me';
    });
}

async function onPayrollToggle() {
    const p = state.payroll;
    const on = !p.enabled;
    if (on) {
        const n = (p.recipients || []).filter(r => r.link !== 'none').length;
        if (!(await confirm({ title: 'Turn on payroll reminders', confirmText: 'Turn on',
            message: `From now on, the reminder goes out automatically ${p.daysBefore} day${p.daysBefore > 1 ? 's' : ''} before each timesheet deadline — next on ${p.next ? `${weekdayOf(p.next.sendDate)}, ${formatUsDate(p.next.sendDate)}` : '—'} to ${n} people.`,
        }))) return;
    }
    try {
        await apiPost({ action: 'payroll_settings', enabled: on });
        notify.success(on ? 'Payroll reminders are on' : 'Payroll reminders are off');
        await loadPayroll(state.seq, !!p.sample);
    } catch (e) { notify.error(e.message); }
}

async function onPayrollDays(e) {
    try {
        await apiPost({ action: 'payroll_settings', days_before: Number(e.target.value) });
        await loadPayroll(state.seq, false);
    } catch (err) { notify.error(err.message); }
}

// ============================================================
// HELPERS
// ============================================================

function toBool(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

function userName(u) {
    return `${(u.Vorname || '').trim()} ${(u.Nachname || '').trim()}`.trim() || u.Email || `User #${u.BenutzerID ?? u.id}`;
}

/** Nur aktive Benutzer mit E-Mail-Adresse, alphabetisch. */
function activeContacts() {
    return state.users
        .map(raw => raw.fields || raw)
        .filter(u => (u.BenutzerID ?? u.id) && (u.Aktiv === undefined || u.Aktiv === null || toBool(u.Aktiv)))
        .map(u => ({ id: String(u.BenutzerID ?? u.id), name: userName(u), email: String(u.Email || u['E-Mail'] || '').trim() }))
        .filter(c => c.email)
        .sort((a, b) => a.name.localeCompare(b.name));
}

function readCard(card) {
    return {
        subject: card.querySelector('.sa-subj')?.value ?? '',
        body: card.querySelector('.sa-body')?.innerHTML ?? '',
    };
}

function isDirty(card) {
    const base = state.baselines.get(card.dataset.id);
    if (!base) return false;
    const cur = readCard(card);
    return cur.subject !== base.subject || cur.body !== base.body;
}

function anyDirty() {
    const list = state.panel?.querySelector('#saDrafts');
    if (!list) return false;
    return [...list.querySelectorAll('.sa-draft[data-editable="1"]')].some(isDirty);
}

function markClean(card) {
    state.baselines.set(card.dataset.id, readCard(card));
    const pill = card.querySelector('.sa-dirty');
    if (pill) pill.hidden = true;
}

function removeCard(card) {
    state.baselines.delete(card.dataset.id);
    state.drafts = state.drafts.filter(d => String(d.id) !== card.dataset.id);
    card.remove();
    if (state.filter === 'draft') state.openCount = state.drafts.length;
    if (!state.drafts.length) renderDrafts();
    renderSummary();
}

async function confirmDiscardEdits(message) {
    if (!anyDirty()) return true;
    return confirm({ title: 'Unsaved changes', message, confirmText: 'Discard changes', danger: true });
}

// ============================================================
// EVENTS
// ============================================================

function onDraftInput(e) {
    const card = e.target.closest('.sa-draft');
    if (!card) return;
    const pill = card.querySelector('.sa-dirty');
    if (pill) pill.hidden = !isDirty(card);
}

async function onFilterClick(e) {
    const btn = e.target.closest('.filter-btn');
    if (!btn || btn.dataset.filter === state.filter) return;
    if (!await confirmDiscardEdits('You have unsaved changes in a draft. Switch the list anyway?')) return;
    state.filter = btn.dataset.filter;
    state.panel.querySelectorAll('#saFilters .filter-btn').forEach(b => b.classList.toggle('active', b === btn));
    state.panel.querySelector('#saDrafts').innerHTML = '<div class="sa-empty">Loading…</div>';
    await loadDrafts();
}

async function onDraftAction(e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.sa-draft');
    const id = Number(card?.dataset.id);
    if (!card || !id) return;
    const act = btn.dataset.act;

    const setBusy = (busy, label) => {
        card.querySelectorAll('.sa-actions button').forEach(b => { b.disabled = busy; });
        if (label !== undefined) btn.textContent = label;
    };
    /** 409: Entwurf wurde anderswo gesendet/verworfen → Liste neu laden. */
    const handleError = async (err, prefix) => {
        notify.error(`${prefix}: ${err.message}`);
        if (err.status === 409 || err.status === 404) await loadDrafts();
    };

    if (act === 'save') {
        const orig = btn.textContent;
        setBusy(true, 'Saving…');
        try {
            const { subject, body } = readCard(card);
            const r = await apiPost({ action: 'update', id, subject, body_html: sanitizeBasicHtml(body) });
            const bodyEl = card.querySelector('.sa-body');
            if (bodyEl && typeof r.body_html === 'string') bodyEl.innerHTML = sanitizeBasicHtml(r.body_html);
            markClean(card);
            notify.success('Draft saved');
        } catch (err) { await handleError(err, 'Could not save draft'); }
        finally { if (card.isConnected) setBusy(false, orig); }
        return;
    }

    if (act === 'regen') {
        if (isDirty(card) && !await confirm({ title: 'Replace your edits?', message: 'Regenerating writes a new AI text and replaces your unsaved changes.', confirmText: 'Regenerate' })) return;
        const orig = btn.textContent;
        setBusy(true, 'Writing…');
        try {
            const r = await apiPost({ action: 'regenerate', id });
            card.querySelector('.sa-subj').value = r.subject || '';
            card.querySelector('.sa-body').innerHTML = sanitizeBasicHtml(r.body_html || '');
            markClean(card);   // Server hat den neuen Text bereits gespeichert
            notify.success('New text generated');
        } catch (err) { await handleError(err, 'Could not regenerate'); }
        finally { if (card.isConnected) setBusy(false, orig); }
        return;
    }

    if (act === 'dismiss') {
        const msg = isDirty(card) ? 'Discard this draft? Your unsaved changes are lost as well.' : 'Discard this draft? It will not be sent.';
        if (!await confirm({ title: 'Discard draft', message: msg, confirmText: 'Discard', danger: true })) return;
        setBusy(true);
        try {
            await apiPost({ action: 'dismiss', id });
            removeCard(card);
            notify.info('Draft discarded');
        } catch (err) { if (card.isConnected) setBusy(false); await handleError(err, 'Could not discard'); }
        return;
    }

    if (act === 'approve') {
        const draft = state.drafts.find(d => Number(d.id) === id);
        const env = envelopeOf(draft);
        if (env.split && !env.to) { notify.error('Choose a Music Director in Settings → General before sending this invitation.'); return; }
        const message = env.split
            ? `Send this email now to ${env.to}, with ${plural(env.count)} in Bcc?`
            : `Send this email now to ${plural(env.count)}?`;
        if (!await confirm({ title: 'Send email', message, confirmText: 'Send' })) return;
        const orig = btn.textContent;
        setBusy(true, 'Sending…');
        try {
            const { subject, body } = readCard(card);
            const r = await apiPost({ action: 'approve', id, subject, body_html: sanitizeBasicHtml(body) });
            notify.success(`Sent to ${r.sent_to} recipient${r.sent_to === 1 ? '' : 's'}`);
            removeCard(card);
        } catch (err) {
            if (card.isConnected) setBusy(false, orig);
            await handleError(err, 'Sending failed');
        }
    }
}

async function onSaveSettings(e) {
    const btn = e.currentTarget;
    const host = state.panel?.querySelector('#saSettings');
    if (!host) return;
    const q = (sel) => host.querySelector(sel);
    const funeralEnabled = q('#saFuneralCantor').checked;
    const contactId = q('#saFuneralContact').value || '';
    if (funeralEnabled && !contactId) { notify.error('Please choose a contact for the funeral notification'); return; }

    const values = {
        choir_thanks_enabled: q('#saChoirThanks').checked,
        rehearsal_reminder_enabled: q('#saRehearsal').checked,
        oneanddone_enabled: q('#saOneAndDone').checked,
        director_name: q('#saDirector').value.trim(),
        style_examples: q('#saStyle').value,
    };

    btn.disabled = true;
    btn.textContent = 'Saving…';
    const failed = [];
    try {
        try {
            await apiPost({ action: 'save_settings', ...values });
            Object.assign(state.settings, values);
        } catch (err) { failed.push(`automation settings (${err.message})`); }

        // Funeral-Keys über configService, damit der Client-Cache (Services) sofort stimmt; nur Änderungen schreiben
        const wantEnabled = funeralEnabled ? 'true' : 'false';
        if ((configService.get('funeral_cantor_notify_enabled') || 'false') !== wantEnabled) {
            if (!await configService.set('funeral_cantor_notify_enabled', wantEnabled)) failed.push('funeral notification on/off');
        }
        if (String(configService.get('funeral_cantor_notify_contact', '') || '') !== contactId) {
            if (!await configService.set('funeral_cantor_notify_contact', contactId)) failed.push('funeral contact');
        }

        if (failed.length) notify.error(`Could not save: ${failed.join(', ')}`);
        else notify.success('Settings saved');
        renderSummary();
    } finally {
        if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Save settings'; }
    }
}

// ============================================================
// „CHECK NOW" — Hintergrund-Job mit Polling
// ============================================================

function syncRunButton() {
    const btn = state.panel?.querySelector('#saRun');
    const status = state.panel?.querySelector('#saRunStatus');
    if (!btn) return;
    btn.disabled = state.running;
    btn.querySelector('span').textContent = state.running ? 'Checking…' : 'Check for new drafts now';
    if (status) { status.hidden = !state.running; status.textContent = state.running ? 'This can take a minute (AI texts).' : ''; }
}

async function onRunClick() {
    if (state.running) return;
    if (!await confirmDiscardEdits('The list is reloaded after the check — unsaved changes in drafts are lost. Continue?')) return;
    state.running = true;
    syncRunButton();
    try {
        const t = await runCheckJob();
        const parts = [
            `${t.choir_thanks || 0} thank-you`,
            `${t.rehearsal_reminder || 0} reminder`,
            `${t.oneanddone_invite || 0} invitation`,
        ];
        // Eine Meldung: was neu ist, und was die Prüfung nicht anlegen konnte und warum (z. B. One & Done ohne Empfänger)
        const notices = Array.isArray(t.notices) ? t.notices.map(String) : [];
        const summary = `Check complete — new: ${parts.join(', ')}`;
        const message = `${summary}. ${notices.join(' ')}`;
        if (notices.length) notify.warning(message, Math.max(8000, message.length * 60));   // lange Meldungen länger zeigen
        else notify.success(summary);
        state.filter = 'draft';
        if (state.panel?.isConnected) await loadDrafts();
    } catch (err) {
        if (err.unknown) notify.warning(`${err.message} Reload the page in a few minutes to see new drafts.`);
        else notify.error(`Check failed: ${err.message}`);
    } finally {
        state.running = false;
        syncRunButton();
    }
}

async function runCheckJob() {
    const start = await apiPost({ action: 'run' });
    if (start.result) return start.result;              // Server ohne Job-Modus: Ergebnis direkt
    if (!start.job) throw new Error('No job started');
    const t0 = Date.now();
    let misses = 0;
    while (Date.now() - t0 < 15 * 60 * 1000) {
        await new Promise(r => setTimeout(r, 2500));
        let st;
        try { st = await apiPost({ action: 'run_status', job: start.job }); }
        catch (err) {
            if (err.status === 404) throw err;
            // kurze Aussetzer tolerieren; danach ist der Ausgang offen — nie Erfolg oder Misserfolg behaupten
            if (++misses >= 5) { const e = new Error('Lost contact with the server — the check may still be running.'); e.unknown = true; throw e; }
            continue;
        }
        misses = 0;
        if (st.status === 'done') return st.result || {};
        if (st.status === 'error') throw new Error(st.error || 'The check failed');
    }
    const e = new Error('The check is taking unusually long.');
    e.unknown = true;
    throw e;
}
