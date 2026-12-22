/**
 * /modules/Settings/SettingsMail.js
 * Settings → Email Sending: über welches Konto die App Mails verschickt (Gmail, Microsoft 365 oder
 * ein SMTP-Server), Gmail = Google-Login einer Person, SMTP-Zugang, Absendername, Antwortadresse, Testmail.
 *
 * Alles über api/mail-settings.php (nur Admins). „Connect mailbox" öffnet api/ms-oauth.php in einem
 * Popup; schließt es sich, wird der Status neu
 * geladen. Passwörter kommen nie zurück — ein leeres Passwortfeld behält das gespeicherte.
 *
 * Lifecycle: init() rendert bei jedem Besuch frisch; Listener hängen nur an der neuen Seitenwurzel.
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml, isValidEmail } from '/src/core/utils.js';
import { formatInstant } from '/src/core/parish-time.js';
import { apiFetch } from '/src/core/api-client.js';
import { confirm } from '/src/core/confirmDialog.js';

const MAIL_SETTINGS_URL = '/api/mail-settings.php';
const MS_CONNECT_URL = '/api/ms-oauth.php?action=connect';

const PROVIDER_LABEL = { google: 'Gmail', microsoft: 'Microsoft 365', smtp: 'SMTP server' };
const SECURITY_OPTIONS = [
    ['starttls', 'STARTTLS (port 587)'],
    ['ssl', 'SSL/TLS (port 465)'],
    ['none', 'None (no login)'],
];
const DEFAULT_PORT = { starttls: 587, ssl: 465, none: 25 };

let initRun = 0;
let popupTimer = null;
let popupFocus = null;   // einmaliger focus-Listener nach dem Öffnen des Anmelde-Popups

export async function initMail(panel) {
    const run = ++initRun;
    stopPopupWatch();

    let st;
    try {
        st = await apiFetch(MAIL_SETTINGS_URL);
    } catch (err) {
        if (run !== initRun || !panel.isConnected) return;
        panel.innerHTML = renderShell(`
            <section class="settings-card gen-card"><div class="gen-card-body"><p class="gen-hint">${err.status === 403
                ? 'Only admins can see and change how email is sent.'
                : 'Could not load the email settings.'}</p></div></section>`);
        return;
    }
    if (run !== initRun || !panel.isConnected) return;

    panel.innerHTML = renderShell('<div class="gen-cards" data-role="cards"></div>');
    const root = panel.querySelector('.mail-page');
    root._dirty = new Set();
    bindPage(root);
    paint(root, st);
}

// ============================================================
// RENDER
// ============================================================

function renderShell(body) {
    return `
        <div class="settings-page gen-page mail-page">
            <header class="settings-page-head">
                <h2>Email Sending</h2>
                <p class="settings-page-desc">The account the app sends email from: schedules, reminders, absence and
                    payment notices, invitations, password resets and automations.</p>
            </header>
            ${body}
        </div>`;
}

function card(title, body, { active = false, desc = '' } = {}) {
    return `
        <section class="settings-card gen-card">
            <header class="settings-card-head">
                <h3>${escapeHtml(title)}</h3>
                ${active ? '<span class="ip-pill tint-green">In use</span>' : ''}
            </header>
            <div class="gen-card-body">
                ${desc ? `<p class="gen-card-desc">${desc}</p>` : ''}
                ${body}
            </div>
        </section>`;
}

const stateLine = (ok, html) => `<p class="gen-ai-state ${ok ? 'is-ok' : 'is-warn'}">${html}</p>`;
const statusSlot = (key) => `<span class="gen-status" data-status="${escapeHtml(key)}" aria-live="polite"></span>`;
const b = (s) => `<strong>${escapeHtml(s)}</strong>`;
// connected_at: a UTC moment with its offset (date('c')), shown on the parish's day
const fmtDate = (iso) => (iso ? formatInstant(iso, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

/**
 * Karten neu zeichnen. Felder, die der Nutzer geändert, aber noch nicht gespeichert hat
 * (root._dirty, Feld-IDs), behalten ihren Inhalt; auch der Fokus bleibt im Feld.
 */
function paint(root, st) {
    root._mailStatus = st;
    const cards = root.querySelector('[data-role="cards"]');
    if (!cards) return;
    const kept = [...(root._dirty || [])].map(id => [id, cards.querySelector(`#${CSS.escape(id)}`)?.value]);
    const focused = cards.contains(document.activeElement) ? document.activeElement.id : '';
    const showMicrosoft = st.microsoft.ready || st.provider === 'microsoft';
    cards.innerHTML = [
        renderSummaryCard(st),
        renderGmailCard(st),
        renderSmtpCard(st),
        showMicrosoft ? renderMicrosoftCard(st) : '',
    ].join('');
    for (const [id, value] of kept) {
        const el = cards.querySelector(`#${CSS.escape(id)}`);
        if (el && value !== undefined) el.value = value;
    }
    if (focused) cards.querySelector(`#${CSS.escape(focused)}`)?.focus();
}

/** Ungespeicherte Änderungen verwerfen (nach erfolgreichem Speichern). */
function clearDirty(root, prefix) {
    for (const id of [...(root._dirty || [])]) if (id.startsWith(prefix)) root._dirty.delete(id);
}

function senderOf(st, provider) {
    if (provider === 'google') return st.google.sender;
    if (provider === 'microsoft') return st.microsoft.account || st.microsoft.mailbox;
    return st.smtp.from_email;
}

function renderSummaryCard(st) {
    const p = st.provider;
    const ready = st[p]?.ready;
    const via = p === 'smtp' ? `the SMTP server ${b(st.smtp.host)}` : b(PROVIDER_LABEL[p]);
    const source = st.provider_source === 'server' ? ' (server default)' : '';
    const summary = ready
        ? `Emails are sent via ${via} as ${b(senderOf(st, p))}${source}.`
        : `Emails are set to go via ${via}${source}, but it is not set up yet — no email can be sent. Connect an account below.`;

    return card('Sending', `
        ${stateLine(ready, summary)}
        <div class="gen-grid">
            <div class="field-group gen-field">
                <div class="gen-field-head"><label for="mail_from_name">Sender name</label>${statusSlot('from_name')}</div>
                <input type="text" class="field-input" id="mail_from_name" data-from-name maxlength="100"
                       value="${escapeHtml(st.from_name || '')}" placeholder="e.g. St. Ignatius Music" autocomplete="off">
                <p class="gen-hint">Shown as the sender for Gmail and the SMTP server.
                    Microsoft 365 uses its own setting.</p>
            </div>
            <div class="field-group gen-field">
                <div class="gen-field-head"><label for="mail_reply_to">Reply-to address</label>${statusSlot('reply_to')}</div>
                <input type="email" class="field-input" id="mail_reply_to" data-reply-to maxlength="255"
                       value="${escapeHtml(st.reply_to || '')}" placeholder="e.g. music@example.org" autocomplete="off" spellcheck="false">
                <p class="gen-hint">Where replies go. Leave empty to send replies to the sending account<span data-reply-to-source>${replyToSource(st)}</span>.</p>
                <label class="checkbox-inline gen-allusers mail-reply-all">
                    <input type="checkbox" data-reply-to-all${st.reply_to_all ? ' checked' : ''}>
                    Use for all emails
                </label>
                <p class="gen-hint">When off, replies to emails someone sends from the app themselves (cantor and service emails) go to that person. When on, it also applies to emails the owner of the default account sends from their own Google account.</p>
            </div>
            <div class="field-group gen-field">
                <div class="gen-field-head"><label for="mail_test">Test</label></div>
                <div><button type="button" class="btn btn-secondary gen-btn" id="mail_test" data-action="test"${ready ? '' : ' disabled'}>Send test email</button></div>
                <p class="gen-hint">${st.me ? `Goes to ${escapeHtml(st.me)}.` : 'Your user account has no email address.'}</p>
            </div>
        </div>`);
}

const replyToSource = (st) => (st.reply_to_source === 'server' && st.reply_to ? ' (currently set on the server)' : '');

// Gmail = immer der Google-Login einer Person (OLQA, 07.10.2026) — keine eigene Gmail-Verbindung mehr.
// Der Zugang aus „Sign in with Google" wird bei jeder Anmeldung erneuert (api/user-gmail.php, GoogleAuth).
function renderGmailCard(st) {
    const g = st.google;
    const active = st.provider === 'google';
    let state;
    if (g.login_user && g.login_error) {
        state = stateLine(false, `Google login of ${b(g.login_name || 'the chosen person')} no longer works (${escapeHtml(g.login_error)}). They need to sign in with Google again.`);
    } else if (g.mode === 'login') {
        state = stateLine(true, `Sends as ${b(g.sender)} · Google login of ${escapeHtml(g.login_name || '')}`);
    } else {
        state = stateLine(false, 'No Google login chosen for sending.');
    }

    const buttons = [
        g.my_login && !g.my_login_used ? `<button type="button" class="btn btn-primary gen-btn" data-action="gmail-use-login">Send from my Google login (${escapeHtml(g.my_login)})</button>` : '',
        g.ready && !active ? `<button type="button" class="btn btn-secondary gen-btn" data-action="use" data-provider="google">Use Gmail</button>` : '',
        g.login_user ? '<button type="button" class="btn btn-secondary gen-btn" data-action="gmail-disconnect">Stop using</button>' : '',
    ].join('');

    const hint = !g.signin_ready
        ? '<p class="gen-hint">Sign in with Google is not set up on the server (GSIGNIN_CLIENT_ID / GSIGNIN_CLIENT_SECRET).</p>'
        : !g.my_login
            ? '<p class="gen-hint">To send from your Google account, log out and use <strong>Sign in with Google</strong> on the login page, allowing the app to send email. Then come back here.</p>'
            : '<p class="gen-hint">Uses the access from <strong>Sign in with Google</strong>; it is renewed every time that person signs in. Google only grants permission to send email; the app cannot read the mailbox.</p>';

    return card('Gmail (Google)', `
        ${state}
        ${buttons ? `<div class="gen-ai-row">${buttons}</div>` : ''}
        ${hint}`, {
        active,
        desc: 'Emails from the app go out from the Google account someone uses to sign in.',
    });
}

function renderSmtpCard(st) {
    const s = st.smtp;
    const active = st.provider === 'smtp';
    const security = s.security || 'starttls';
    const field = (id, label, input, { wide = false, hint = '' } = {}) => `
        <div class="field-group gen-field${wide ? ' gen-field-wide' : ''}">
            <div class="gen-field-head"><label for="${id}">${escapeHtml(label)}</label></div>
            ${input}
            ${hint ? `<p class="gen-hint">${hint}</p>` : ''}
        </div>`;
    const input = (id, name, value, { type = 'text', placeholder = '', extra = '' } = {}) =>
        `<input type="${type}" class="field-input" id="${id}" data-smtp="${name}" value="${escapeHtml(value ?? '')}"
                placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false"${extra}>`;

    const state = s.ready
        ? stateLine(true, `Saved: ${b(s.host)}:${escapeHtml(String(s.port))} as ${b(s.from_email)}.`)
        : stateLine(false, 'No SMTP server saved.');

    return card('SMTP server', `
        ${state}
        <form class="gen-grid" data-role="smtp-form" autocomplete="off" novalidate>
            ${field('mail_smtp_host', 'Server', input('mail_smtp_host', 'host', s.host, { placeholder: 'smtp.example.org' }))}
            ${field('mail_smtp_security', 'Security', `
                <select class="field-select" id="mail_smtp_security" data-smtp="security">
                    ${SECURITY_OPTIONS.map(([v, l]) => `<option value="${v}"${v === security ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}
                </select>`)}
            ${field('mail_smtp_port', 'Port', input('mail_smtp_port', 'port', s.port ?? DEFAULT_PORT[security], { type: 'number', extra: ' min="1" max="65535"' }))}
            ${field('mail_smtp_username', 'Username', input('mail_smtp_username', 'username', s.username, { placeholder: 'Usually the full email address' }))}
            ${field('mail_smtp_password', 'Password', input('mail_smtp_password', 'password', '', {
                type: 'password', placeholder: s.has_password ? 'Saved — leave empty to keep' : '', extra: ' autocomplete="new-password"',
            }))}
            ${field('mail_smtp_from', 'Sender address', input('mail_smtp_from', 'from_email', s.from_email, { type: 'email', placeholder: 'music@example.org' }))}
        </form>
        <p class="gen-hint mail-gmail-hint">Using Gmail? <button type="button" class="gen-link-btn" data-action="smtp-gmail">Fill in Gmail's server</button>
            and sign in with the full Gmail address and an <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">app password</a>
            (needs 2-Step Verification). The sender address has to be that account or one of its “Send mail as” addresses.</p>
        <div class="gen-ai-row mail-actions">
            <button type="button" class="btn btn-primary gen-btn" data-action="smtp-save">Save, test &amp; use</button>
            ${s.ready && !active ? '<button type="button" class="btn btn-secondary gen-btn" data-action="use" data-provider="smtp">Use SMTP server</button>' : ''}
            ${s.ready ? '<button type="button" class="btn btn-secondary gen-btn" data-action="smtp-remove">Remove</button>' : ''}
            ${statusSlot('smtp')}
        </div>`, {
        active,
        desc: 'Any mail server that accepts SMTP, including Gmail and Google Workspace. The app checks the connection and login before it saves.',
    });
}

function renderMicrosoftCard(st) {
    const m = st.microsoft;
    const active = st.provider === 'microsoft';
    const state = !m.ready
        ? stateLine(false, 'Microsoft 365 is not set up on the server.')
        : m.connected
            ? stateLine(true, `Mailbox connected: ${b(m.account || m.mailbox)}.`)
            : stateLine(true, `Sends as ${b(m.mailbox)} with app permissions. Connect the mailbox if sending is refused.`);
    const buttons = [
        m.ready ? `<button type="button" class="btn btn-${m.connected ? 'secondary' : 'primary'} gen-btn" data-action="ms-connect">${m.connected ? 'Reconnect mailbox' : 'Connect mailbox'}</button>` : '',
        m.ready && !active ? '<button type="button" class="btn btn-secondary gen-btn" data-action="use" data-provider="microsoft">Use Microsoft 365</button>' : '',
    ].join('');
    return card('Microsoft 365', `${state}${buttons ? `<div class="gen-ai-row">${buttons}</div>` : ''}`, {
        active,
        desc: `Sign in as ${m.mailbox ? b(m.mailbox) : 'the mailbox set on the server'} to send in its name.`,
    });
}

// ============================================================
// AKTIONEN
// ============================================================

function bindPage(root) {
    root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || !root.contains(btn) || btn.disabled || root._busy) return;
        const action = btn.dataset.action;
        if (action === 'gmail-use-login') run(root, btn, { action: 'use_my_google_login' }, 'Gmail now sends from your Google login.');
        else if (action === 'ms-connect') openConnectPopup(root, MS_CONNECT_URL);
        else if (action === 'gmail-disconnect') onGmailDisconnect(root, btn);
        else if (action === 'use') onUse(root, btn);
        else if (action === 'smtp-save') onSmtpSave(root, btn);
        else if (action === 'smtp-remove') onSmtpRemove(root, btn);
        else if (action === 'smtp-gmail') fillGmailSmtp(root);
        else if (action === 'test') onTest(root, btn);
    });

    root.addEventListener('input', (e) => {
        if (e.target.id && e.target.matches('[data-smtp], [data-from-name], [data-reply-to]')) root._dirty.add(e.target.id);
    });
    root.addEventListener('change', (e) => {
        if (e.target.matches('[data-from-name]')) onFromNameChange(root, e.target);
        else if (e.target.matches('[data-reply-to]')) onReplyToChange(root, e.target);
        else if (e.target.matches('[data-reply-to-all]')) onReplyToAllChange(root, e.target);
        else if (e.target.matches('[data-smtp="security"]')) onSecurityChange(root, e.target.value);
    });
    root.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        if (e.target.matches('[data-from-name], [data-reply-to]')) { e.preventDefault(); e.target.blur(); }
        else if (e.target.matches('[data-smtp]')) { e.preventDefault(); root.querySelector('[data-action="smtp-save"]')?.click(); }
    });
}

async function post(body) {
    return apiFetch(MAIL_SETTINGS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        timeout: 180_000,   // SMTP-Test und Testmail: Server wartet bis zu 30 s je Schritt, 120 s nach DATA
    });
}

/**
 * Alle Anfragen der Seite laufen nacheinander (Aktionen, Absendername, Testmail, Status nach dem
 * Popup) — zwei gleichzeitige Änderungen könnten sich sonst überholen.
 */
function enqueue(root, task) {
    const next = (root._queue || Promise.resolve()).then(task);
    root._queue = next.catch(() => {});
    return next;
}

/**
 * Alle Knöpfe sperren, solange eine Aktion läuft (root._busy zählt die laufenden). → Funktion zum
 * Entsperren; sie gibt nur Knöpfe frei, die noch im DOM sind (nach paint() sind es neue, schon
 * freie Knöpfe). Kam währenddessen ein Status, der nicht gezeichnet werden durfte
 * (root._pendingStatus, siehe openConnectPopup), wird er danach gezeichnet.
 */
function lockPage(root) {
    const locked = [...root.querySelectorAll('[data-action]')].filter(b => !b.disabled);
    locked.forEach(b => { b.disabled = true; });
    root._busy = (root._busy || 0) + 1;
    return () => {
        locked.forEach(b => { if (b.isConnected) b.disabled = false; });
        root._busy -= 1;
        if (!root._busy && root._pendingStatus && root.isConnected) {
            const st = root._pendingStatus;
            root._pendingStatus = null;
            paint(root, st);
        }
    };
}

/**
 * Aktion ausführen, danach neu zeichnen; Fehler als Meldung. onSuccess läuft vor dem Neuzeichnen.
 * → true bei Erfolg
 */
async function run(root, btn, body, successText, onSuccess) {
    const unlock = lockPage(root);
    try {
        const st = await enqueue(root, () => post(body));
        if (!root.isConnected) return true;
        onSuccess?.();
        root._pendingStatus = null;   // die Antwort der Aktion ist neuer
        paint(root, st);
        if (successText) notify.success(successText);
        return true;
    } catch (err) {
        logger.error(`[SettingsMail] ${body.action} failed`, err);
        notify.error(err.message || 'That did not work. Please try again.');
        return false;
    } finally {
        unlock();
    }
}

function onUse(root, btn) {
    const provider = btn.dataset.provider;
    const st = root._mailStatus;
    const sender = st ? senderOf(st, provider) : '';
    run(root, btn, { action: 'use', provider },
        `Emails are now sent via ${PROVIDER_LABEL[provider]}${sender ? ` as ${sender}` : ''}.`);
}

async function onGmailDisconnect(root, btn) {
    const st = root._mailStatus;
    const ok = await confirm({
        title: 'Stop sending through Gmail',
        message: `Stop sending from ${st?.google?.sender || 'this Gmail account'}? ${st?.provider === 'google'
            ? 'Sending goes back to the server default, which may not be set up.' : ''}`.trim(),
        confirmText: 'Stop using', danger: true,
    });
    if (!ok) return;
    run(root, btn, { action: 'disconnect_gmail' }, 'Gmail no longer used for sending.');
}

async function onSmtpRemove(root, btn) {
    const ok = await confirm({
        title: 'Remove SMTP server',
        message: 'Remove the saved SMTP server and password?',
        confirmText: 'Remove', danger: true,
    });
    if (!ok) return;
    run(root, btn, { action: 'remove_smtp' }, 'SMTP server removed.');
}

function smtpValues(root) {
    const v = {};
    // Passwort nie kürzen — Leerzeichen am Rand können dazugehören
    root.querySelectorAll('[data-smtp]').forEach(el => { v[el.dataset.smtp] = el.dataset.smtp === 'password' ? el.value : el.value.trim(); });
    v.port = Number(v.port) || 0;
    return v;
}

async function onSmtpSave(root, btn) {
    const v = smtpValues(root);
    const focus = (name) => root.querySelector(`[data-smtp="${name}"]`)?.focus();
    if (!v.host) { notify.error('Enter the SMTP server.'); focus('host'); return; }
    if (!v.port) { notify.error('Enter the port.'); focus('port'); return; }
    if (!v.from_email && isValidEmail(v.username)) {
        v.from_email = v.username;
        setField(root, 'from_email', v.username);
    }
    if (!isValidEmail(v.from_email)) { notify.error('Enter a valid sender address.'); focus('from_email'); return; }

    setStatus(root, 'smtp', 'saving', 'Connecting…');
    const ok = await run(root, btn, { action: 'save_smtp', ...v },
        `SMTP server saved — emails are now sent via ${v.host}.`, () => clearDirty(root, 'mail_smtp_'));
    if (!ok) setStatus(root, 'smtp', 'error', 'Not saved');
}

/** SMTP-Feld per Code füllen — gilt wie eine Eingabe, damit paint() den Wert nicht zurücksetzt. */
function setField(root, name, value) {
    const el = root.querySelector(`[data-smtp="${name}"]`);
    if (!el) return;
    el.value = value;
    root._dirty.add(el.id);
}

function fillGmailSmtp(root) {
    setField(root, 'host', 'smtp.gmail.com');
    setField(root, 'security', 'starttls');
    setField(root, 'port', '587');
    root.querySelector('[data-smtp="username"]')?.focus();
}

function onSecurityChange(root, security) {
    const port = root.querySelector('[data-smtp="port"]');
    if (!port) return;
    // Nur Standard-Ports mitziehen — einen eigenen Port lässt die Auswahl stehen
    if (!port.value || Object.values(DEFAULT_PORT).includes(Number(port.value))) setField(root, 'port', DEFAULT_PORT[security]);
}

/**
 * Absendername speichern (beim Verlassen des Felds). Sperrt die Knöpfe nicht: das Verlassen kommt
 * oft vom Klick auf einen Knopf, der sonst verloren ginge — die Warteschlange ordnet beides.
 */
async function onFromNameChange(root, input) {
    const sent = input.value.trim();
    setStatus(root, 'from_name', 'saving');
    try {
        const st = await enqueue(root, () => post({ action: 'from_name', from_name: sent }));
        if (!root.isConnected) return;
        root._mailStatus = st;
        // Feld kann inzwischen neu gezeichnet sein; unverändert → gespeicherten (bereinigten) Wert zeigen
        if (root._pendingStatus) root._pendingStatus = st;   // st ist neuer als ein zurückgestellter Status
        const cur = root.querySelector('[data-from-name]');
        if (cur && cur.value.trim() === sent) {
            cur.value = st.from_name || '';
            root._dirty.delete(cur.id);
        }
        setStatus(root, 'from_name', 'saved');
    } catch (err) {
        logger.error('[SettingsMail] Saving sender name failed', err);
        setStatus(root, 'from_name', 'error', 'Not saved');
        notify.error(err.message || 'The sender name could not be saved.');
    }
}

/** Antwortadresse speichern (beim Verlassen des Felds, wie der Absendername). */
async function onReplyToChange(root, input) {
    const sent = input.value.trim();
    if (sent && !isValidEmail(sent)) {
        setStatus(root, 'reply_to', 'error', 'Not saved');
        notify.error('Enter a valid reply-to address, or leave it empty.');
        return;
    }
    setStatus(root, 'reply_to', 'saving');
    try {
        const st = await enqueue(root, () => post({ action: 'reply_to', reply_to: sent }));
        if (!root.isConnected) return;
        root._mailStatus = st;
        if (root._pendingStatus) root._pendingStatus = st;
        const cur = root.querySelector('[data-reply-to]');
        if (cur && cur.value.trim() === sent) {
            cur.value = st.reply_to || '';
            root._dirty.delete(cur.id);
        }
        const src = root.querySelector('[data-reply-to-source]');
        if (src) src.textContent = replyToSource(st);
        setStatus(root, 'reply_to', 'saved');
    } catch (err) {
        logger.error('[SettingsMail] Saving reply-to failed', err);
        setStatus(root, 'reply_to', 'error', 'Not saved');
        notify.error(err.message || 'The reply-to address could not be saved.');
    }
}

async function onReplyToAllChange(root, box) {
    const on = box.checked;
    setStatus(root, 'reply_to', 'saving');
    try {
        const st = await enqueue(root, () => post({ action: 'reply_to', reply_to_all: on }));
        if (!root.isConnected) return;
        root._mailStatus = st;
        if (root._pendingStatus) root._pendingStatus = st;
        setStatus(root, 'reply_to', 'saved');
    } catch (err) {
        logger.error('[SettingsMail] Saving reply-to scope failed', err);
        const cur = root.querySelector('[data-reply-to-all]');
        if (cur) cur.checked = !on;
        setStatus(root, 'reply_to', 'error', 'Not saved');
        notify.error(err.message || 'The setting could not be saved.');
    }
}

async function onTest(root, btn) {
    const unlock = lockPage(root);
    const label = btn.textContent;
    btn.textContent = 'Sending…';
    try {
        const r = await enqueue(root, () => post({ action: 'test' }));
        if (r.ok) notify.success(`Test email sent to ${r.to}. Check the inbox (and the spam folder).`);
        else notify.error(`Sending failed: ${r.error || 'unknown error'}`);
    } catch (err) {
        notify.error(err.message || 'The test email could not be sent.');
    } finally {
        if (btn.isConnected) btn.textContent = label;
        unlock();
    }
}

// ============================================================
// POPUP (Google / Microsoft Anmeldung)
// ============================================================

function openConnectPopup(root, url) {
    const w = window.open(url, 'mail-connect', 'width=520,height=700');
    if (!w) {
        notify.error('Your browser blocked the sign-in window. Allow pop-ups for this site and try again.');
        return;
    }
    stopPopupWatch();
    popupTimer = setInterval(() => {
        if (!root.isConnected) { stopPopupWatch(); return; }
        if (!w.closed) return;
        clearInterval(popupTimer);
        popupTimer = null;
        reloadStatus(root);
    }, 800);
    /*
     * Anmeldeseiten mit COOP (Google, Microsoft) trennen das Popup vom Opener — w.closed ist dann
     * schon kurz nach dem Öffnen true. Deshalb den Status zusätzlich laden, sobald das App-Fenster
     * wieder den Fokus bekommt (das Popup ist dann zu oder im Hintergrund).
     */
    popupFocus = () => { if (root.isConnected) reloadStatus(root); };
    window.addEventListener('focus', popupFocus, { once: true });
}

async function reloadStatus(root) {
    try {
        const st = await enqueue(root, () => apiFetch(MAIL_SETTINGS_URL));
        // Läuft gerade eine Aktion, erst danach zeichnen — sonst höbe paint() ihre Sperre auf
        if (!root.isConnected) return;
        if (root._busy) root._pendingStatus = st;
        else paint(root, st);
    } catch (err) {
        logger.warn('[SettingsMail] Reload after sign-in failed', err);
    }
}

function stopPopupWatch() {
    if (popupTimer) clearInterval(popupTimer);
    popupTimer = null;
    if (popupFocus) window.removeEventListener('focus', popupFocus);
    popupFocus = null;
}

// ============================================================
// ZUSTANDSANZEIGE (wie SettingsGeneral)
// ============================================================

function setStatus(root, key, kind, text = '') {
    const el = root?.querySelector(`[data-status="${CSS.escape(key)}"]`);
    if (!el) return;
    el.className = `gen-status${kind === 'saved' ? ' is-saved' : kind === 'error' ? ' is-error' : ''}`;
    el.textContent = text || (kind === 'saving' ? 'Saving…' : kind === 'saved' ? 'Saved' : '');
    if (kind === 'saved') setTimeout(() => { if (el.isConnected && el.textContent === 'Saved') el.textContent = ''; }, 2500);
}
