/**
 * /modules/Timesheets/Timesheets.js
 * Stundenzettel (Timesheets) und Check Requests je Abrechnungszeitraum — api/timesheets.php.
 *
 * Mitarbeiter: eigener Zettel (automatisch aus den Diensten gefüllt), Zeilen ändern/ergänzen,
 * mit Unterschrift einreichen (hinterlegt oder gezeichnet). Admin: Übersicht aller Zettel mit
 * Abweichungen zum automatischen Stand (grün neu, rot gelöscht, gelb geändert), zurückgeben,
 * genehmigen + unterschreiben (einzeln oder alle), Personen/Zahlungswege pflegen, PDFs an die
 * Buchhaltung. Alle Regeln (wer was darf, Unterschrift ↔ Inhalt) prüft der Server.
 */

import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { escapeHtml } from '/src/core/utils.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { configService } from '/src/core/config-service.js';
import { SignaturePad } from '/src/components/SignaturePad.js';
import { attachSignatureUpload } from '/src/components/signature-image.js';
import { buildPeriodFiles, buildPrintAllPdf, buildSheetPdf, shortUs, time12, money } from './TimesheetPdf.js';
import { buildUserEditForm, mountUserEditForm, loadFullUser } from '/modale/UserEditForm.js';
import { dayParts, formatClock, formatDay, weekdayName } from '/src/core/parish-time.js';
import { openText, phoneForText } from '/src/core/text-message.js';

const API = '/api/timesheets.php';
const VIEW_KEY = 'timesheets_view';

const S = {
    run: 0,
    boot: null,          // bootstrap: isAdmin, codes, methods, roles, me, hasSignature, config
    view: 'mine',        // overview | mine | people
    nav: null,           // { period, prevDate, nextDate, today }
    sheetId: null,       // offener Zettel (Detailansicht)
    full: null,          // Antwort von action=sheet
    editLine: null,      // id der Zeile im Bearbeiten-Modus, 'new' für neue Zeile
    peopleFilter: { onlyWithMethod: true, q: '' },
};
const openDialogs = new Set();

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => escapeHtml(v == null ? '' : String(v));

// ============================================================
// API
// ============================================================

async function api(action, params = {}) {
    const qs = new URLSearchParams({ action, ...params });
    const res = await fetch(`${API}?${qs}`, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

async function post(action, body = {}) {
    const res = await fetch(API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken() || '' },
        body: JSON.stringify({ action, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

// ============================================================
// FORMAT
// ============================================================

function dayLabel(iso, opts = { month: 'short', day: 'numeric' }) {
    if (!iso) return '';
    return formatDay(String(iso).slice(0, 10), opts);
}

function periodLabel(p) {
    const y = String(p.EndDate).slice(0, 4);
    return `${dayLabel(p.StartDate)} – ${dayLabel(p.EndDate)}, ${y}`;
}

/** SubmittedAt/ApprovedAt/SentAt: Wanduhrzeit der Pfarrei (tsNowLocal() in PHP), kein Zeitpunkt */
function dateTimeLabel(dt) {
    if (!dt) return '';
    const s = String(dt);
    const day = formatDay(s.slice(0, 10), 'short');
    if (!day) return s;
    const time = formatClock(s.slice(11, 16));
    return time ? `${day}, ${time}` : day;
}

function hours(n) {
    if (n === null || n === undefined || n === '') return '';
    return String(Math.round(Number(n) * 100) / 100);
}

function methodLabel(m) { return S.boot?.methods?.[m]?.label || m || '—'; }

function codeOf(code) { return (S.full?.codes || S.boot?.codes || []).find(c => c.Code === code); }

/** Anzeige eines Codes: Lohnart-Nummer der Gemeinde (207920), ohne Nummer die Bezeichnung (Cantor Rate). */
/** Code in der Zeilenansicht: die Bezeichnung (seit 05.11.2026, Nummer steht nur noch bei „By event code"). */
function codeName(code) { const c = codeOf(code); return c ? c.Label : String(code ?? ''); }
/** Satz einer Zeile: „$67.31/hr“ oder „$90.00“ (je Einsatz); ohne Satz „—“. */
function rateText(rate, type) { return rate === null || rate === undefined || rate === '' ? '—' : money(rate) + (type === 'hour' ? '/hr' : ''); }
/** Satz eines Codes für die Person des offenen Zettels als Zahl: { rate, type }. */
function codeRate(code) {
    const r = S.full?.rates?.[code];
    if (r) return { rate: r.rate ?? null, type: r.type || 'event' };
    const c = codeOf(code);
    return { rate: c?.Rate ?? null, type: c?.RateType || 'event' };
}
/** Betrag aus Satz und Stunden (wie tsCalcAmount im Server). */
function amountText(rate, type, hrs) {
    if (rate === null || rate === undefined || rate === '') return '—';
    if (type === 'hour') return hrs === null || hrs === undefined || hrs === '' ? '—' : money(Math.round(Number(rate) * Number(hrs) * 100) / 100);
    return money(Number(rate));
}
/** Satz eines Codes für die Person des offenen Zettels (persönlicher Satz vor Standard, action=sheet → rates); sonst Standard laut Code-Liste. */
function codeRateText(code) {
    const r = S.full?.rates?.[code];
    if (r) return r.rate === null || r.rate === undefined ? (r.type === 'hour' ? 'per hour' : 'set rate') : money(r.rate) + (r.type === 'hour' ? '/hr' : '');
    const c = codeOf(code);
    if (!c) return '';
    return c.Rate !== null ? money(c.Rate) + (c.RateType === 'hour' ? '/hr' : '') : (c.RateType === 'hour' ? 'per hour' : 'set rate');
}

const STATUS_TEXT = {
    timesheet: { draft: 'Waiting for employee', submitted: 'Signed by employee', returned: 'Returned', approved: 'Approved' },
    check_request: { draft: 'Ready to approve', submitted: 'Ready to approve', returned: 'Returned', approved: 'Approved' },
};

function statusBadge(sheet) {
    let t = STATUS_TEXT[sheet.Kind]?.[sheet.Status] || sheet.Status;
    if (sheet.Kind === 'timesheet' && sheet.Status === 'approved' && !sheet.EmployeeSignedAt) t = 'Approved · not signed by employee';
    // Vom Gruppenleiter angefordert (Reiter Check Requests, 24.10.2026)
    if (sheet.Kind === 'check_request' && sheet.Status === 'submitted' && sheet.RequesterName) t = `Requested by ${sheet.RequesterName}`;
    // Noch nicht vom Gruppenleiter angefordert (z. B. Ensemble-Musiker)
    if (sheet.Kind === 'check_request' && sheet.Status === 'draft' && sheet.WaitingFor) {
        return `<span class="ts-status ts-status--waiting" title="Not requested yet in Check Requests — you can still approve it yourself">Waiting for ${esc(sheet.WaitingFor)}</span>`;
    }
    // Vorab mit einem früheren Versand an die Buchhaltung gegangen (08.11.2026)
    if (sheet.SentWithPeriodID && sheet.SentWithStart && Number(sheet.SentWithPeriodID) !== Number(sheet.PeriodID)) {
        return `<span class="ts-status ts-status--approved" title="Already sent to accounting with that pay period — not sent again">Sent early with ${esc(shortUs(sheet.SentWithStart))} – ${esc(shortUs(sheet.SentWithEnd))}</span>`;
    }
    return `<span class="ts-status ts-status--${esc(sheet.Status)}">${esc(t)}</span>`;
}

// ============================================================
// DIALOGE (mm-modal am body, Position/Scroll-Lock über modalManager)
// ============================================================

function openDialog(html, { cls = '', onClose } = {}) {
    const el = document.createElement('div');
    el.className = `mm-modal ts-modal ${cls}`;
    el.innerHTML = html;
    document.body.appendChild(el);
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        openDialogs.delete(close);
        try { modalManager.close(el); } catch { /* schon zu */ }
        el.remove();
        onClose?.();
    };
    openDialogs.add(close);
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, onClose: close });
    return { el, close };
}

/**
 * Unterschrift einholen: hinterlegte verwenden oder zeichnen.
 * @returns {Promise<{mode:'stored'}|{mode:'drawn', image:string, remember:boolean}|null>}
 */
async function signatureDialog({ title, intro, confirmText }) {
    let stored = null;
    try { stored = (await api('signature')).signature; } catch (e) { logger.warn('[Timesheets] signature', e); }
    return new Promise((resolve) => {
        let result = null;
        const { el, close } = openDialog(`
            <div class="ts-modal-title">${esc(title)}</div>
            ${intro ? `<p class="ts-modal-sub">${esc(intro)}</p>` : ''}
            <div class="subnav ts-sign-tabs" ${stored ? '' : 'hidden'}>
                <button type="button" class="subtab is-active" data-mode="stored">Use my saved signature</button>
                <button type="button" class="subtab" data-mode="drawn">Draw a new one</button>
            </div>
            <div class="ts-sign-stored" ${stored ? '' : 'hidden'}>
                ${stored ? `<img src="${esc(stored.Image)}" alt="Saved signature">` : ''}
            </div>
            <div class="ts-sign-draw" ${stored ? 'hidden' : ''}>
                <canvas class="ts-sign-canvas" aria-label="Sign here"></canvas>
                <div class="ts-sign-stored ts-sign-upload-preview" hidden><img alt="Uploaded signature"></div>
                <div class="ts-sign-row">
                    <span class="ts-hint">Sign with your mouse, finger or pencil — or upload a picture of your signature.</span>
                    <label class="btn btn-ghost btn-sm">Upload picture<input type="file" accept="image/*" hidden data-upload></label>
                    <button type="button" class="btn btn-ghost btn-sm" data-act="clear">Clear</button>
                </div>
                <label class="checkbox-inline"><input type="checkbox" data-remember ${stored ? '' : 'checked'}> Save as my signature for next time</label>
            </div>
            <div class="ts-modal-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-act="ok">${esc(confirmText || 'Sign')}</button>
            </div>`, { cls: 'ts-sign-modal', onClose: () => { pad?.destroy(); resolve(result); } });

        let mode = stored ? 'stored' : 'drawn';
        const pad = new SignaturePad($('.ts-sign-canvas', el));
        // Hochgeladenes Bild ersetzt das Zeichenfeld (05.11.2026)
        const upload = attachSignatureUpload({ input: $('[data-upload]', el), canvas: $('.ts-sign-canvas', el),
            preview: $('.ts-sign-upload-preview', el), onError: (m) => notify.warning(m), onReset: () => requestAnimationFrame(() => pad._resize()) });
        const setMode = (m) => {
            mode = m;
            el.querySelectorAll('.ts-sign-tabs .subtab').forEach(b => b.classList.toggle('is-active', b.dataset.mode === m));
            $('.ts-sign-stored', el).hidden = m !== 'stored';
            $('.ts-sign-draw', el).hidden = m !== 'drawn';
            if (m === 'drawn') requestAnimationFrame(() => pad._resize());
        };
        el.querySelectorAll('.ts-sign-tabs .subtab').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
        el.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'clear') { pad.clear(); upload.reset(); }
            if (act === 'cancel') close();
            if (act === 'ok') {
                if (mode === 'stored') { result = { mode: 'stored' }; close(); return; }
                const image = upload.image || pad.toDataURL();
                if (!image) { notify.warning('Please sign in the box first.'); return; }
                result = { mode: 'drawn', image, remember: !!$('[data-remember]', el)?.checked };
                close();
            }
        });
        requestAnimationFrame(() => pad._resize());
    });
}

/** Eigene hinterlegte Unterschrift ansehen, neu zeichnen, löschen. */
async function manageSignature() {
    let stored = null;
    try { stored = (await api('signature')).signature; } catch (e) { notify.error(e.message); return; }
    const { el, close } = openDialog(`
        <div class="ts-modal-title">My signature</div>
        <p class="ts-modal-sub">Your saved signature is used when you sign with one click. It is only visible to you and on the forms you sign.</p>
        <div class="ts-sign-stored">${stored ? `<img src="${esc(stored.Image)}" alt="Saved signature">` : '<span class="ts-hint">No signature saved yet.</span>'}</div>
        <div class="ts-modal-sub"><strong>Draw a new signature or upload a picture of it</strong></div>
        <canvas class="ts-sign-canvas" aria-label="Sign here"></canvas>
        <div class="ts-sign-stored ts-sign-upload-preview" hidden><img alt="Uploaded signature"></div>
        <div class="ts-sign-row">
            <span class="ts-hint">Sign with your mouse, finger or pencil — or upload a photo or scan (dark pen on white paper).</span>
            <label class="btn btn-ghost btn-sm">Upload picture<input type="file" accept="image/*" hidden data-upload></label>
            <button type="button" class="btn btn-ghost btn-sm" data-act="clear">Clear</button>
        </div>
        <div class="ts-modal-actions">
            ${stored ? '<button type="button" class="btn btn-danger" data-act="delete">Delete saved signature</button>' : ''}
            <span class="ts-spacer"></span>
            <button type="button" class="btn btn-secondary" data-act="cancel">Close</button>
            <button type="button" class="btn btn-primary" data-act="save">Save signature</button>
        </div>`, { cls: 'ts-sign-modal', onClose: () => pad.destroy() });
    const pad = new SignaturePad($('.ts-sign-canvas', el));
    const upload = attachSignatureUpload({ input: $('[data-upload]', el), canvas: $('.ts-sign-canvas', el),
        preview: $('.ts-sign-upload-preview', el), onError: (m) => notify.warning(m), onReset: () => requestAnimationFrame(() => pad._resize()) });
    requestAnimationFrame(() => pad._resize());
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'clear') { pad.clear(); upload.reset(); }
        if (act === 'cancel') close();
        if (act === 'save') {
            const image = upload.image || pad.toDataURL();
            if (!image) { notify.warning('Please sign in the box first.'); return; }
            try { await post('signature_save', { image }); S.boot.hasSignature = true; notify.success('Signature saved.'); close(); }
            catch (err) { notify.error(err.message); }
        }
        if (act === 'delete') {
            try { await post('signature_delete'); S.boot.hasSignature = false; notify.success('Signature deleted.'); close(); }
            catch (err) { notify.error(err.message); }
        }
    });
}

/**
 * Persönlicher Link zum Timesheet (19.11.2026): per Mail schicken, kopieren oder (05.12.2026) als
 * Textnachricht — die Nachrichten-App des Geräts öffnet sich mit Nummer und fertigem Text. Gültig bis Ende des Zeitraums.
 */
function sendLinkDialog(sheet) {
    return new Promise((resolve) => {
        const pl = sheet.personalLink;
        const last = pl ? `<p class="ts-modal-sub">Last link: ${esc(dateTimeLabel(pl.sentAt))}${pl.sentTo ? ` · ${pl.sentTo === 'copied' ? 'copied' : pl.sentTo === 'text' ? 'by text message' : 'to ' + esc(pl.sentTo)}` : ' · automatic reminder'}
            · ${pl.active ? `valid until ${esc(dateTimeLabel(pl.expiresAt))}` : 'expired'} · opened ${pl.uses}×</p>` : '';
        const hasPhone = !!phoneForText(sheet.PersonPhone);
        const { el, close } = openDialog(`
            <div class="ts-modal-title">Send link to ${esc(sheet.PersonName || 'employee')}</div>
            <p class="ts-modal-sub">A secure personal link opens only this person's timesheet — no password needed. It is valid until the end of the pay period
                (${esc(shortUs(sheet.EndDate))}, 11:59 PM) or until they submit; until then they can still fill it in and sign, even after the deadline.</p>
            ${last}
            <div class="ts-field" data-linkbox hidden><span>Link (personal — copy it into a text message)</span><input class="field-input" readonly></div>
            <div class="ts-modal-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Close</button>
                <button type="button" class="btn btn-secondary" data-act="copy">Copy link</button>
                <button type="button" class="btn btn-secondary" data-act="text" ${hasPhone ? 'title="Open Messages with the reminder and the link"' : 'disabled title="No phone number on file"'}>💬 Text</button>
                <button type="button" class="btn btn-primary" data-act="email" ${sheet.PersonEmail ? '' : 'disabled title="No email address on file"'}>Email${sheet.PersonEmail ? ' to ' + esc(sheet.PersonEmail) : ''}</button>
            </div>`, { onClose: () => resolve() });
        el.addEventListener('click', async (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'cancel') return close();
            if (act !== 'copy' && act !== 'email' && act !== 'text') return;
            const btns = el.querySelectorAll('button');
            btns.forEach(b => { b.disabled = true; });
            try {
                const res = await post('send_link', { sheetId: sheet.id, mode: act });
                if (S.full) S.full.sheet = { ...S.full.sheet, ...res.sheet };
                if (act === 'email') {
                    notify.success(`Link sent to ${res.to} (valid until ${res.validUntil}).`);
                    return close();
                }
                const box = el.querySelector('[data-linkbox]');
                const input = box.querySelector('input');
                input.value = res.link;
                box.hidden = false;
                input.select();
                if (act === 'text') {
                    if (openText(res.phone, res.text)) notify.success(`Messages opened with the reminder for ${sheet.PersonName || 'the employee'} — send it there.`);
                    else notify.error('No phone number on file.');
                } else
                try { await navigator.clipboard.writeText(res.link); notify.success(`Link copied (valid until ${res.validUntil}).`); }
                catch { notify.info('Select the link and copy it.'); }
            } catch (err) { notify.error(err.message); }
            btns.forEach(b => { b.disabled = (b.dataset.act === 'email' && !sheet.PersonEmail) || (b.dataset.act === 'text' && !hasPhone); });
        });
    });
}

function textDialog({ title, intro, label, confirmText, danger = false }) {
    return new Promise((resolve) => {
        let result = null;
        const { el, close } = openDialog(`
            <div class="ts-modal-title">${esc(title)}</div>
            ${intro ? `<p class="ts-modal-sub">${esc(intro)}</p>` : ''}
            <label class="ts-field"><span>${esc(label)}</span><textarea class="field-input" rows="4"></textarea></label>
            <div class="ts-modal-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
                <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${esc(confirmText)}</button>
            </div>`, { onClose: () => resolve(result) });
        const ta = $('textarea', el);
        setTimeout(() => ta.focus(), 50);
        el.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'cancel') close();
            if (act === 'ok') {
                if (ta.value.trim().length < 3) { notify.warning('Please write a short note.'); return; }
                result = ta.value.trim(); close();
            }
        });
    });
}

// ============================================================
// INIT / NAVIGATION
// ============================================================

export default async function init() {
    openDialogs.forEach(c => c());
    const run = ++S.run;
    const root = $('#timesheets-module');
    if (!root) return;
    S.sheetId = null; S.full = null; S.editLine = null;

    try {
        S.boot = await api('bootstrap');
    } catch (e) {
        $('#tsContent').innerHTML = `<div class="ts-empty">${esc(e.message)}</div>`;
        return;
    }
    if (run !== S.run) return;

    let saved = null;
    try { saved = localStorage.getItem(VIEW_KEY); } catch { /* privat */ }
    S.view = S.boot.isAdmin ? (['overview', 'mine', 'people'].includes(saved) ? saved : 'overview') : 'mine';

    const nav = $('#tsViewNav');
    nav.hidden = !S.boot.isAdmin;
    nav.addEventListener('click', (e) => {
        const b = e.target.closest('[data-view]');
        if (!b) return;
        setView(b.dataset.view);
    });
    $('#tsPrev').addEventListener('click', () => S.nav && loadPeriod(S.nav.prevDate));
    $('#tsNext').addEventListener('click', () => S.nav && loadPeriod(S.nav.nextDate));
    $('#tsCurrent').addEventListener('click', () => loadPeriod(S.boot.today));
    $('#tsSignatureBtn').addEventListener('click', manageSignature);
    $('#tsContent').addEventListener('click', onContentClick);
    $('#tsContent').addEventListener('change', onContentChange);
    $('#tsContent').addEventListener('input', onContentInput);
    document.removeEventListener('keydown', onKeyNav);
    document.addEventListener('keydown', onKeyNav);

    const notes = [];
    if (S.boot.isAdmin && S.boot.config?.testEmail) notes.push(`Test mode: all timesheet emails go only to ${S.boot.config.testEmail}.`);
    if (S.boot.isAdmin && !S.boot.enabled) notes.push('Timesheets are only visible to you until you switch them on for employees in Settings → Payroll & Timesheets.');
    if (notes.length) showNotice(notes.join(' '), S.boot.config?.testEmail ? 'warning' : 'info');
    await loadPeriod(S.boot.startDate || S.boot.today);
}

export function cleanup() {
    openDialogs.forEach(c => c());
    document.removeEventListener('keydown', onKeyNav);
}

function setView(v) {
    S.view = v;
    S.sheetId = null; S.full = null; S.editLine = null; S.followEmpty = null;
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* privat */ }
    render();
}

function showNotice(text, kind = 'info') {
    const el = $('#tsNotice');
    if (!el) return;
    el.hidden = !text;
    el.className = `ts-notice ts-notice--${kind}`;
    el.textContent = text || '';
}

async function loadPeriod(date) {
    // Admin sieht gerade den Zettel einer Person (aus der Übersicht) → im neuen Zeitraum bei ihr bleiben
    const follow = S.boot?.isAdmin && S.view === 'overview' && S.full
        ? { uid: String(S.full.sheet.BenutzerID), kind: S.full.sheet.Kind, name: S.full.sheet.PersonName || S.full.sheet.EmployeeName }
        : null;
    try {
        S.nav = await api('period', { date });
        S.sheetId = null; S.full = null; S.editLine = null; S.followEmpty = null;
        renderPeriodHeader();
        if (follow) {
            const ov = await api('overview', { periodId: S.nav.period.id });
            S.nav.period = ov.period;
            overview = ov;
            const hit = ov.sheets.find(x => String(x.BenutzerID) === follow.uid && x.Kind === follow.kind)
                || ov.sheets.find(x => String(x.BenutzerID) === follow.uid);
            if (hit) { S.sheetId = hit.id; S.fromOverview = true; }
            else {
                S.followEmpty = { ...follow, canCreate: ov.period.Status === 'open' && ov.without.some(w => String(w.BenutzerID) === follow.uid) };
            }
        }
        await render();
    } catch (e) {
        notify.error(e.message);
    }
}

/** Person im neuen Zeitraum ohne Zettel: Hinweis mit ihrem Namen statt zurück zur Übersicht. */
function renderFollowEmpty() {
    const f = S.followEmpty;
    $('#tsContent').innerHTML = `
        <button type="button" class="btn btn-ghost btn-sm ts-back" data-act="back">‹ All timesheets</button>
        <div class="ts-card">
            <div class="ts-sheet-name">${esc(f.name)}</div>
            <div class="ts-empty">No ${f.kind === 'check_request' ? 'check request' : 'timesheet'} in this pay period.
                ${f.canCreate ? `<div><button type="button" class="btn btn-primary" data-act="create-for" data-user="${esc(f.uid)}">Create form</button></div>` : ''}</div>
        </div>`;
}

function renderPeriodHeader() {
    const p = S.nav?.period;
    if (!p) return;
    $('#tsPeriodDates').textContent = periodLabel(p);
    const meta = [];
    if (p.Status === 'closed') meta.push(p.SentAt ? `Sent ${dateTimeLabel(p.SentAt)}` : 'Closed');
    else if (p.Deadline) {
        // Uhrzeit der Frist (Settings → Timesheets), z. B. „Due Mon, Oct 12, 5:00 PM"
        const [h, m] = String(S.nav.deadlineTime || '').split(':').map(Number);
        const t = Number.isFinite(h) && Number.isFinite(m) ? `, ${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : '';
        meta.push(`Due ${dayLabel(p.Deadline, { weekday: 'short', month: 'short', day: 'numeric' })}${t}`);
    }
    if (S.nav.today >= p.StartDate && S.nav.today <= p.EndDate) meta.push('current');
    $('#tsPeriodMeta').textContent = meta.join(' · ');
    $('#tsPeriodMeta').classList.toggle('is-closed', p.Status === 'closed');
    document.querySelectorAll('#tsViewNav .subtab').forEach(b => b.classList.toggle('is-active', b.dataset.view === S.view));
}

async function render() {
    renderPeriodHeader();
    const box = $('#tsContent');
    if (!box) return;
    try {
        if (S.sheetId) return await renderSheet();
        if (S.followEmpty && S.view === 'overview') return renderFollowEmpty();
        if (S.view === 'overview' && S.boot.isAdmin) return await renderOverview();
        if (S.view === 'people' && S.boot.isAdmin) return await renderPeople();
        return await renderMine();
    } catch (e) {
        logger.error('[Timesheets] render', e);
        box.innerHTML = `<div class="ts-empty">${esc(e.message)}</div>`;
    }
}

// ============================================================
// ÜBERSICHT (Admin)
// ============================================================

let overview = null;

async function renderOverview() {
    const box = $('#tsContent');
    box.innerHTML = '<div class="ts-empty">Loading…</div>';
    overview = await api('overview', { periodId: S.nav.period.id });
    S.nav.period = overview.period;
    renderPeriodHeader();
    const p = overview.period;
    const sheets = overview.sheets;
    const open = p.Status === 'open';
    const count = (st) => sheets.filter(s => s.Status === st).length;
    const approvable = sheets.filter(isApprovable);
    const approved = sheets.filter(s => s.Status === 'approved' && s.counts.lines > 0);

    const rows = sheets.map(s => {
        const c = s.counts;
        const chg = [c.added ? `<span class="ts-chip ts-chip--added">+${c.added}</span>` : '',
                     c.deleted ? `<span class="ts-chip ts-chip--deleted">−${c.deleted}</span>` : '',
                     c.changed ? `<span class="ts-chip ts-chip--changed">~${c.changed}</span>` : ''].join('');
        const warn = s.Status === 'submitted' && !s.employeeSignatureValid ? ' <span class="ts-warn" title="Content changed after signing">⚠</span>' : '';
        return `<tr data-open-sheet="${s.id}" class="ts-row-link">
            <td><strong>${esc(s.PersonName)}</strong>${s.LegalName ? `<div class="ts-sub">${esc(s.LegalName)}</div>` : ''}</td>
            <td>${esc(methodLabel(s.PayMethod))}${s.Employer ? `<div class="ts-sub">${esc(s.Employer)}</div>` : ''}</td>
            <td>${s.Kind === 'check_request' ? 'Check request' : 'Timesheet'}</td>
            <td class="num">${c.lines}</td>
            <td>${chg || '<span class="ts-sub">—</span>'}</td>
            <td class="num">${hours(s.hours)}</td>
            <td class="num">${money(s.amount)}${s.amountMissing ? ' <span class="ts-warn" title="Some entries have no amount">⚠</span>' : ''}</td>
            <td>${statusBadge(s)}${warn}</td>
            <td class="ts-row-go">›</td>
        </tr>`;
    }).join('');

    const without = overview.without.length ? `
        <div class="ts-without">
            <span>No form yet this period:</span>
            <select class="field-select" id="tsCreateFor">
                ${overview.without.map(w => `<option value="${w.BenutzerID}">${esc(w.name)} — ${esc(methodLabel(w.PayMethod))}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-secondary btn-sm" data-act="create-sheet" ${open ? '' : 'disabled'}>Create form</button>
        </div>` : '';

    // Mitgewirkt, aber noch kein Zahlungsweg → erscheinen sonst nirgends
    const noProfile = overview.noProfile || [];
    const noProfileNotice = noProfile.length ? `<div class="ts-notice ts-notice--warning"><strong>Took part this period but have no payment method yet:</strong>
        ${esc(noProfile.map(n => `${n.name} (${n.count})`).join(', '))}. Set it under “People &amp; payment”, then their form appears here.</div>` : '';
    const openAtt = overview.openAttendance || [];
    const attNotice = openAtt.length ? `<div class="ts-notice ts-notice--warning"><strong>Attendance not confirmed yet</strong> for ${openAtt.length} service(s) with paid ensemble members:
        ${esc(openAtt.map(a => `${dayLabel(String(a.Datum).slice(0, 10))} ${String(a.Uhrzeit || '').slice(0, 5)} ${a.ChoirName}`).join(', '))}.
        Their pay is added once you confirm who was there (Services → Absences column).</div>` : '';

    box.innerHTML = `
        ${attNotice}
        ${noProfileNotice}
        ${open ? '' : `<div class="ts-notice ts-notice--info">This pay period is closed${p.SentAt ? ` (sent ${esc(dateTimeLabel(p.SentAt))})` : ''}. It is no longer filled in from the schedule and nothing can be changed. Reopen it to update it.</div>`}
        <div class="ts-card">
            <div class="ts-card-head">
                <div class="ts-stats">
                    <span class="ts-stat"><b>${sheets.length}</b> forms</span>
                    <span class="ts-stat"><b>${count('draft')}</b> open</span>
                    <span class="ts-stat"><b>${count('submitted')}</b> signed</span>
                    <span class="ts-stat"><b>${count('returned')}</b> returned</span>
                    <span class="ts-stat"><b>${count('approved')}</b> approved</span>
                </div>
                <div class="ts-actions">
                    ${open ? `<button type="button" class="btn btn-primary" data-act="approve-all" ${approvable.length ? '' : 'disabled'}>Approve &amp; sign (${approvable.length})</button>` : ''}
                    <button type="button" class="btn btn-secondary" data-act="email-people" ${sheets.length ? '' : 'disabled'} title="Write to the people in this list">✉ Email people</button>
                    <button type="button" class="btn btn-secondary" data-act="print-all" ${sheets.length ? '' : 'disabled'} title="All forms of this period in one PDF, for printing">🖨 Print all</button>
                    <button type="button" class="btn btn-secondary" data-act="download-period" ${approved.length ? '' : 'disabled'}>Download PDFs</button>
                    <button type="button" class="btn btn-secondary" data-act="send-period" ${approved.length ? '' : 'disabled'}>Send to accounting</button>
                    ${open ? '<button type="button" class="btn btn-ghost" data-act="close-period">Close period</button>'
                           : '<button type="button" class="btn btn-ghost" data-act="reopen-period">Reopen period</button>'}
                </div>
            </div>
            ${sheets.length ? `
            <div class="ts-table-wrap">
                <table class="data-table ts-table">
                    <thead><tr><th>Person</th><th>Payment</th><th>Form</th><th class="num">Entries</th><th>Changes</th>
                        <th class="num">Hours</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>` : `<div class="ts-empty">No timesheets or check requests in this pay period yet. They are created automatically from the schedule for everyone with a payment method (see “People &amp; payment”).</div>`}
            ${without}
        </div>`;
}

/**
 * Rundmail an die Leute der aktuellen Übersicht, wählbar nach Zahlungsweg (Paid by AP, Non-exempt …).
 * Öffnet danach das normale Mail-Fenster (eigenes Google-Konto), alle Empfänger in Bcc.
 */
function emailPeople() {
    const people = new Map();
    for (const s of overview?.sheets || []) {
        if (!s.PersonEmail || people.has(s.BenutzerID)) continue;
        people.set(s.BenutzerID, { id: s.BenutzerID, name: s.PersonName, email: s.PersonEmail, method: s.PayMethod || '' });
    }
    const list = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
    const noMail = (overview?.sheets || []).filter(s => !s.PersonEmail).map(s => s.PersonName);
    const methods = [...new Set(list.map(p => p.method))].sort((a, b) => methodLabel(a).localeCompare(methodLabel(b)));
    const { el, close } = openDialog(`
        <div class="ts-modal-title">✉ Email people</div>
        <div class="ts-sub" style="margin:4px 0 12px">${esc(dayLabel(S.nav.period.StartDate))} – ${esc(dayLabel(S.nav.period.EndDate))} · choose who gets it. Everyone goes in Bcc.</div>
        <div class="ts-mail-cats">${methods.map(m => `<label class="ts-mail-cat"><input type="checkbox" data-cat="${esc(m)}" checked>
            ${esc(methodLabel(m))} <span class="ts-sub">(${list.filter(p => p.method === m).length})</span></label>`).join('')}</div>
        <div class="ts-mail-people">${list.map(p => `<label class="ts-mail-person" data-method="${esc(p.method)}"><input type="checkbox" value="${p.id}" checked>
            <span><strong>${esc(p.name)}</strong> <span class="ts-sub">${esc(p.email)} · ${esc(methodLabel(p.method))}</span></span></label>`).join('')}</div>
        ${noMail.length ? `<div class="ts-sub" style="margin-top:8px">No email address: ${esc(noMail.join(', '))}</div>` : ''}
        <div class="ts-modal-actions"><span class="ts-sub" data-count style="margin-right:auto"></span>
            <button type="button" class="btn btn-secondary" data-x="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-x="ok">Write email</button></div>`, { cls: 'ts-mail-dlg' });
    const sync = () => {
        const on = new Set([...el.querySelectorAll('[data-cat]:checked')].map(c => c.dataset.cat));
        el.querySelectorAll('.ts-mail-person').forEach(row => { row.hidden = !on.has(row.dataset.method); });
        const n = [...el.querySelectorAll('.ts-mail-person:not([hidden]) input:checked')].length;
        el.querySelector('[data-count]').textContent = `${n} recipient${n === 1 ? '' : 's'}`;
    };
    el.addEventListener('change', sync);
    sync();
    el.addEventListener('click', async (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (x === 'cancel') close();
        if (x !== 'ok') return;
        const ids = new Set([...el.querySelectorAll('.ts-mail-person:not([hidden]) input:checked')].map(i => Number(i.value)));
        const rec = list.filter(p => ids.has(Number(p.id))).map(p => ({ email: p.email, name: p.name }));
        if (!rec.length) { notify.info('Nobody selected'); return; }
        close();
        const { showEmailModal } = await import('/modale/Email.js');
        await showEmailModal({ title: `✉ Email ${rec.length} ${rec.length === 1 ? 'person' : 'people'}`, subject: '', bccRecipients: rec, bodyText: '' });
    });
}

function isApprovable(s) {
    if (s.Status === 'approved' || !s.counts.lines) return false;
    if (s.Kind === 'timesheet') return s.Status === 'submitted' && s.employeeSignatureValid;
    // „Alle genehmigen“ wartet auf den Gruppenleiter; einzeln geht es trotzdem
    return ['draft', 'submitted'].includes(s.Status) && !s.amountMissing && !s.WaitingFor;
}

async function approveAll() {
    const ids = overview.sheets.filter(isApprovable).map(s => s.id);
    if (!ids.length) return;
    const sig = await signatureDialog({
        title: `Approve ${ids.length} ${ids.length === 1 ? 'form' : 'forms'}`,
        intro: 'Your signature goes on every selected timesheet and check request as supervisor approval.',
        confirmText: 'Approve & sign',
    });
    if (!sig) return;
    try {
        const res = await post('approve', { sheetIds: ids, signature: sig });
        if (sig.mode === 'drawn' && sig.remember) S.boot.hasSignature = true;
        const skipped = Object.entries(res.skipped || {});
        notify.success(`${res.approved.length} approved.`);
        if (skipped.length) notify.warning(`${skipped.length} not approved: ${skipped.map(([, why]) => why).join(', ')}`);
        await render();
    } catch (e) { notify.error(e.message); }
}

async function periodExportFiles() {
    const exp = await api('export', { periodId: S.nav.period.id });
    exp.methods = S.boot.methods;
    const pending = exp.sheets.filter(f => f.sheet.Status !== 'approved' && f.lines.some(l => !Number(l.Deleted)));
    const files = await buildPeriodFiles(exp);
    return { exp, files, pending };
}

async function downloadPeriod() {
    try {
        const { files, pending } = await periodExportFiles();
        if (!files.length) { notify.warning('Nothing approved yet.'); return; }
        files.forEach(f => f.pdf.save(f.name));
        if (pending.length) notify.warning(`${pending.length} form(s) are not approved and are not included.`);
    } catch (e) { notify.error('PDF export failed: ' + e.message); }
}

/** Alle Zettel des Zeitraums als eine PDF zum Drucken (05.12.2026) */
async function printAllPeriod() {
    try {
        const exp = await api('export', { periodId: S.nav.period.id });
        const res = await buildPrintAllPdf(exp);
        if (!res) { notify.warning('No forms with entries in this period.'); return; }
        res.pdf.save(res.name);
        notify.success(`${res.count} form(s) in one PDF.`);
        if (res.unapproved) notify.warning(`${res.unapproved} of them are not approved yet.`);
    } catch (e) { notify.error('PDF export failed: ' + e.message); }
}

async function sendPeriod() {
    let pack;
    try { pack = await periodExportFiles(); } catch (e) { notify.error('PDF export failed: ' + e.message); return; }
    const { pending, exp } = pack;
    let files = pack.files;
    // Genehmigte Check Requests späterer Zeiträume zum Mitschicken (08.11.2026), standardmäßig angehakt
    const early = exp.early || [];
    const earlyOn = new Set(early.map(f => f.sheet.id));
    if (!files.length && !early.length) { notify.warning('Nothing approved yet.'); return; }
    // Angehakte „Pay early“-Zettel gehören von Anfang an in alle PDFs (Check Requests + Payroll Names)
    if (early.length) {
        try { files = await buildPeriodFiles({ ...exp, sheets: [...exp.sheets, ...early] }); }
        catch (e) { notify.error('PDF export failed: ' + e.message); return; }
    }
    const to = exp.config?.accountingEmail || S.boot.config?.accountingEmail || '';
    const p = exp.period;
    const test = !!exp.config?.testEmail;
    const sendLabel = test ? 'Send test email' : 'Send &amp; close period';
    // Vorformulierte Mail an Payroll (seit 30.09.2026): Hochzeiten automatisch, Anomalies zum Ausfüllen — alles änderbar
    const wd = (iso) => { const p = dayParts(iso); return `${weekdayName(iso)} ${p.month}/${p.date}`; };
    const tm = (t) => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? ` ${(h % 12) || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : ''; };
    const weddings = exp.weddings || [];
    let ownSig = '', sigBlock = '';
    try { const m = await import('/src/core/email-signature.js'); ownSig = await m.getSignature(); sigBlock = m.signaturePreviewBlock(ownSig); } catch { /* ohne Signatur */ }
    const range = `${shortUs(p.StartDate)} – ${shortUs(p.EndDate)}`;
    // Non-exempt elsewhere (08.11.2026 statt „Anomalies“): Namen aus den genehmigten Zetteln dieses Versands
    const elsewhere = [...new Set(exp.sheets
        .filter(f => f.sheet.Status === 'approved' && f.sheet.PayMethod === 'nonexempt_elsewhere' && f.lines.some(l => !Number(l.Deleted)))
        .map(f => f.sheet.legalName || f.sheet.EmployeeName || f.sheet.PersonName))].sort((a, b) => a.localeCompare(b));
    const draft = [
        'Hello,',
        '',
        `Attached are the timesheets and check requests for the pay period ${range}.`,
        'The new timesheets now contain the exact event rates. Please always double-check them, as not everything has been set up in ADP yet.',
        '',
        `Weddings in this pay period: ${weddings.length}${weddings.length ? ` (${weddings.map(w => wd(w.date) + tm(w.time)).join('; ')})` : ''}`,
        '',
        'Non-exempt elsewhere:',
        ...(elsewhere.length ? elsewhere.map(n => `- ${n}`) : ['- none']),
        '',
        'Please let me know if you have any questions.',
        "All copies are in Sarah's mailbox.",
        '',
        'Thank you,',
        ...(ownSig ? [] : [exp.signoff || exp.director || '']),   // eigene Signatur hängt der Server an
    ].join('\n');
    // Zusammenfassung für die Seitenleiste: genehmigte Zettel und Summe
    const sumOf = (f) => f.lines.filter(l => !Number(l.Deleted)).reduce((b, l) => b + Number(l.Amount || 0), 0);
    const chosenEarly = () => early.filter(f => earlyOn.has(f.sheet.id));
    const summary = () => {
        const list = [...exp.sheets.filter(f => f.sheet.Status === 'approved' && f.lines.some(l => !Number(l.Deleted))), ...chosenEarly()];
        return `Pay period ${esc(range)} · ${list.length} approved ${list.length === 1 ? 'form' : 'forms'} · ${esc(money(list.reduce((a, f) => a + sumOf(f), 0)))}`;
    };
    const fileRows = () => files.map((f, i) => `<li><button type="button" class="ts-file" data-file="${i}" title="Download this PDF"><span class="ts-file-ic">📄</span><span class="ts-file-name">${esc(f.name)}</span><span class="ts-file-meta">${f.pdf.getNumberOfPages()} p.</span></button></li>`).join('');
    const sentElsewhere = exp.sentElsewhere || [];
    const { el, close } = openDialog(`
        <div class="ts-send-hd">
            <div>
                <div class="ts-modal-title">Send to accounting</div>
                <div class="ts-modal-sub" data-summary>${summary()}</div>
            </div>
            <button type="button" class="ts-send-close" data-act="cancel" aria-label="Close">×</button>
        </div>
        <div class="ts-send-bd">
            <div class="ts-send-mail">
                <label class="ts-field"><span>To</span><input type="text" class="field-input" data-to value="${esc(to)}" placeholder="accounting@…"></label>
                <label class="ts-field"><span>Subject</span><input type="text" class="field-input" data-subject value="${esc(`OLQA Payroll — pay period ${range}`)}"></label>
                <label class="ts-field ts-send-msg"><span>Message <small>— please check it before sending</small></span><textarea class="field-input" rows="14" data-msg>${esc(draft)}</textarea></label>
                ${sigBlock ? `<details class="ts-send-sig"><summary>Your email signature is added when sending</summary>${sigBlock}</details>` : ''}
            </div>
            <aside class="ts-send-side">
                ${test ? `<div class="ts-notice ts-notice--warning"><strong>Test mode:</strong> the email goes only to ${esc(exp.config.testEmail)}, whatever is entered under “To”. The pay period stays open.</div>`
                       : `<div class="ts-notice ts-notice--info">Sending closes the pay period. Nobody can change these forms afterwards; you can reopen the period if needed.</div>`}
                <div class="ts-send-block">
                    <div class="ts-send-block-title">Attachments <span class="ts-send-count">${files.length}</span></div>
                    <ul class="ts-files" data-files>${fileRows()}</ul>
                    <div class="ts-hint">Click a file to download it.</div>
                </div>
                ${early.length ? `<div class="ts-send-block">
                    <div class="ts-send-block-title">Pay early <span class="ts-send-count">${early.length}</span></div>
                    <ul class="ts-send-pending">${early.map(f => `<li><label><input type="checkbox" data-early="${f.sheet.id}" checked> ${esc(f.sheet.PersonName)} <span class="ts-sub">check request · ${esc(shortUs(f.sheet.StartDate))} – ${esc(shortUs(f.sheet.EndDate))} · ${esc(money(sumOf(f)))}</span></label></li>`).join('')}</ul>
                    <div class="ts-hint">Already approved for a later pay period. Ticked ones go out now and are not sent again with their own period.</div>
                </div>` : ''}
                ${sentElsewhere.length ? `<div class="ts-send-block">
                    <div class="ts-send-block-title">Already sent <span class="ts-send-count">${sentElsewhere.length}</span></div>
                    <ul class="ts-send-pending">${sentElsewhere.map(s => `<li>${esc(s.PersonName)} <span class="ts-sub">sent early with ${esc(shortUs(s.SentWithStart))} – ${esc(shortUs(s.SentWithEnd))}</span></li>`).join('')}</ul>
                    <div class="ts-hint">Not included again.</div>
                </div>` : ''}
                ${pending.length ? `<div class="ts-send-block">
                    <div class="ts-send-block-title">Not included <span class="ts-send-count ts-send-count--warn">${pending.length}</span></div>
                    <ul class="ts-send-pending">${pending.map(f => `<li>${esc(f.sheet.PersonName)} <span class="ts-sub">${f.sheet.Kind === 'check_request' ? 'check request' : 'timesheet'} · ${esc(STATUS_TEXT[f.sheet.Kind]?.[f.sheet.Status] || f.sheet.Status)}</span></li>`).join('')}</ul>
                    <div class="ts-hint">Approve them first if they belong in this run.</div>
                </div>` : ''}
            </aside>
        </div>
        <div class="ts-send-ft">
            <span class="ts-hint">${test ? 'Test email — nothing is closed.' : 'Closes the pay period after sending.'}</span>
            <div class="ts-send-ft-actions">
                <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-act="send">${sendLabel}</button>
            </div>
        </div>`, { cls: 'ts-send-modal' });
    el.addEventListener('change', async (e) => {
        const id = e.target.closest('[data-early]')?.dataset.early;
        if (id === undefined) return;
        if (e.target.checked) earlyOn.add(Number(id)); else earlyOn.delete(Number(id));
        try { files = await buildPeriodFiles({ ...exp, sheets: [...exp.sheets, ...chosenEarly()] }); }
        catch (err) { notify.error('PDF export failed: ' + err.message); return; }
        $('[data-files]', el).innerHTML = fileRows();
        $('[data-summary]', el).innerHTML = summary();
    });
    el.addEventListener('click', async (e) => {
        const fi = e.target.closest('[data-file]')?.dataset.file;
        if (fi !== undefined) { files[+fi].pdf.save(files[+fi].name); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act === 'send') {
            const btn = e.target.closest('button');
            if (!files.length) { notify.warning('Nothing to send.'); return; }
            btn.disabled = true; btn.textContent = 'Sending…';
            try {
                await post('period_send', {
                    periodId: p.id,
                    to: $('[data-to]', el).value,
                    message: $('[data-msg]', el).value,
                    subject: $('[data-subject]', el).value,
                    signature: !!ownSig,
                    earlyIds: chosenEarly().map(f => f.sheet.id),
                    files: files.map(f => ({ name: f.name, data: f.pdf.output('datauristring').split(',')[1] })),
                });
                notify.success(test ? `Test email sent to ${exp.config.testEmail}. The pay period stays open.` : 'Sent to accounting. The pay period is closed.');
                close();
                await render();
            } catch (err) {
                notify.error(err.message);
                btn.disabled = false; btn.innerHTML = sendLabel;
            }
        }
    });
}

// ============================================================
// MEIN ZETTEL
// ============================================================

async function renderMine() {
    const box = $('#tsContent');
    box.innerHTML = '<div class="ts-empty">Loading…</div>';
    const d = await api('mine', { periodId: S.nav.period.id });
    S.nav.period = d.period;
    renderPeriodHeader();
    if (d.sheets.length === 1) {
        S.sheetId = d.sheets[0].id;
        S.fromOverview = false;
        return renderSheet({ history: d.history });
    }
    const list = d.sheets.map(s => `<button type="button" class="ts-list-item" data-open-sheet="${s.id}">
            <span>${s.Kind === 'check_request' ? 'Check request' : 'Timesheet'} · ${s.counts.lines} entries</span>${statusBadge(s)}</button>`).join('');
    box.innerHTML = `
        <div class="ts-card">
            ${list || `<div class="ts-empty">${d.canStart
                ? 'You have no timesheet for this pay period yet. Nothing from the schedule needed one — start one if you worked (for example office hours).'
                : 'Nothing to fill in for this pay period.'}
                ${d.canStart ? '<div><button type="button" class="btn btn-primary" data-act="start-mine">Start my timesheet</button></div>' : ''}</div>`}
        </div>
        ${historyHtml(d.history)}`;
}

function historyHtml(history) {
    if (!history?.length) return '';
    return `<div class="ts-card ts-history">
        <div class="ts-card-title">Recent timesheets</div>
        ${history.map(h => {
            const cur = S.full && String(S.full.sheet.id) === String(h.id) ? S.full.sheet : h;   // aktueller Stand des offenen Zettels
            return `<button type="button" class="ts-list-item" data-goto-date="${esc(h.StartDate)}">
            <span>${esc(periodLabel(h))}</span>${statusBadge(cur)}</button>`;
        }).join('')}
    </div>`;
}

// ============================================================
// ZETTEL (Detail)
// ============================================================

// ---- Blättern zwischen den Zetteln der Übersicht (Knöpfe und Pfeiltasten ← / →, 05.12.2026) ----

/** Platz des offenen Zettels in der Liste der Übersicht; null, wenn die Liste ihn (noch) nicht kennt. */
function sheetPos() {
    if (!S.sheetId || !overview || String(overview.period?.id) !== String(S.nav?.period?.id)) return null;
    const list = overview.sheets || [];
    const i = list.findIndex(x => String(x.id) === String(S.sheetId));
    return i < 0 ? null : { i, n: list.length, prev: list[i - 1]?.id ?? null, next: list[i + 1]?.id ?? null };
}

let stepping = false;
async function stepSheet(dir) {
    if (stepping || !S.sheetId || !S.fromOverview || !S.boot?.isAdmin) return;
    stepping = true;
    const from = S.sheetId;
    try {
        let pos = sheetPos();
        if (!pos) {   // gerade erst angelegter Zettel o. Ä. → Liste neu holen
            overview = await api('overview', { periodId: S.nav.period.id });
            if (String(S.sheetId) !== String(from)) return;
            pos = sheetPos();
        }
        const id = pos && (dir < 0 ? pos.prev : pos.next);
        if (id) await openSheet(id, true);
    } catch (e) {
        notify.error(e.message);
    } finally {
        stepping = false;
    }
}

function onKeyNav(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!S.sheetId || !S.fromOverview || S.editLine) return;
    const root = $('#timesheets-module');
    if (!root || !root.getClientRects().length) return;   // anderer Reiter
    if (modalManager.count > 0 || openDialogs.size || $('.confirm-dialog-backdrop.show')) return;
    const t = e.target;
    if (t instanceof Element && t.closest('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    stepSheet(e.key === 'ArrowLeft' ? -1 : 1);
}

async function openSheet(id, fromOverview = false) {
    S.sheetId = id;
    S.fromOverview = fromOverview;
    S.editLine = null;
    await render();
}

async function renderSheet(extra = {}) {
    const box = $('#tsContent');
    if (!S.full || String(S.full.sheet.id) !== String(S.sheetId)) {
        box.innerHTML = '<div class="ts-empty">Loading…</div>';
        S.full = await api('sheet', { id: S.sheetId });
    }
    if (extra.history) S.history = extra.history;
    drawSheet();
}

function drawSheet() {
    const box = $('#tsContent');
    const { sheet, lines, summary, person } = S.full;
    const admin = S.boot.isAdmin;
    const isCR = sheet.Kind === 'check_request';
    const canEdit = !!sheet.canEdit;
    const periodOpen = sheet.PeriodStatus === 'open';
    const activeLines = lines.filter(l => !Number(l.Deleted));
    const totalHours = activeLines.reduce((a, l) => a + Number(l.Hours || 0), 0);
    const totalAmount = activeLines.reduce((a, l) => a + Number(l.Amount || 0), 0);

    const notices = [];
    if (sheet.Status === 'returned' && sheet.ReturnNote) notices.push(`<div class="ts-notice ts-notice--warning"><strong>Returned by the music director:</strong> ${esc(sheet.ReturnNote)}</div>`);
    if (sheet.Status === 'submitted' && !sheet.employeeSignatureValid) notices.push('<div class="ts-notice ts-notice--error">This timesheet changed after the employee signed it. The signature is no longer valid.</div>');
    if (sheet.Status === 'approved' && !sheet.supervisorSignatureValid) notices.push('<div class="ts-notice ts-notice--error">This form changed after it was approved. The approval signature is no longer valid.</div>');
    if (!periodOpen) notices.push('<div class="ts-notice ts-notice--info">This pay period is closed. Nothing can be changed.</div>');
    if (!isCR && sheet.isOwner && !admin && sheet.deadlinePassed && sheet.Status === 'draft' && periodOpen) notices.push('<div class="ts-notice ts-notice--warning">The deadline has passed, so this timesheet is locked. If something needs to change, please contact the music director — he can send it back to you.</div>');
    if (!isCR && sheet.isOwner && canEdit) notices.push('<div class="ts-notice ts-notice--info">This timesheet was filled in from the schedule. Please check the times, correct or add what is missing, then sign it.</div>');

    const colCount = isCR ? 11 : 9;   // Satz steht unten bei „By event code“ (04.11.2026)
    const rows = lines.map(l => String(S.editLine) === String(l.id) ? editRowHtml(l, isCR, admin) : lineRowHtml(l, { isCR, admin, canEdit })).join('');
    const newRow = S.editLine === 'new' ? editRowHtml(null, isCR, admin) : '';

    const codeOrder = (S.full?.codes || S.boot?.codes || []).map(c => c.Code);
    const ord = (code) => { const i = codeOrder.indexOf(code); return i < 0 ? 999 : i; };
    const summaryRows = Object.entries(summary).sort(([a], [b]) => ord(a) - ord(b)).map(([code, s]) => {
        const c = codeOf(code);
        // Satz, mit dem die Zeilen dieses Codes gerechnet wurden (persönlicher Satz der Person)
        const rates = [...new Set(activeLines.filter(l => l.Code === code).map(l => rateText(l.Rate, l.RateType)))].join(' / ') || codeRateText(code);
        return `<tr${s.count ? '' : ' class="ts-summary-unused"'}><td>${esc(c?.PayrollCode || '—')}</td><td>${esc(c?.Label || code)}</td><td class="num">${s.count}${s.sick ? ` <span class="ts-hint">(${s.sick} sick)</span>` : ''}</td>
            <td class="num">${hours(s.hours)}</td><td class="num">${esc(rates)}</td><td class="num">${money(s.amount)}${s.amountMissing ? ' <span class="ts-warn" title="Amount missing">⚠</span>' : ''}</td></tr>`;
    }).join('');

    const sigBox = (label, img, when, valid) => `
        <div class="ts-sig">
            <div class="ts-sig-label">${esc(label)}</div>
            <div class="ts-sig-img">${img ? `<img src="${esc(img)}" alt="">` : `<span class="ts-hint">${valid === false ? 'Not valid anymore' : 'Not signed'}</span>`}</div>
            <div class="ts-sig-date">${when && img ? esc(dateTimeLabel(when)) : ''}</div>
        </div>`;

    const actions = [];
    if (!isCR && sheet.isOwner && canEdit && ['draft', 'returned'].includes(sheet.Status)) actions.push('<button type="button" class="btn btn-primary" data-act="submit">Sign &amp; submit</button>');
    if (!isCR && sheet.isOwner && sheet.Status === 'submitted' && periodOpen && !sheet.deadlinePassed) actions.push('<button type="button" class="btn btn-secondary" data-act="withdraw">Withdraw</button>');
    if (admin && periodOpen) {
        if ((!isCR && sheet.Status === 'submitted') || (isCR && ['draft', 'submitted'].includes(sheet.Status))) {
            actions.push('<button type="button" class="btn btn-primary" data-act="approve">Approve &amp; sign</button>');
        }
        // Abhaken ohne Unterschrift des Mitarbeiters (z. B. wenn er nicht reagiert) — ausdrücklich je Zettel
        if (!isCR && ['draft', 'returned'].includes(sheet.Status) && activeLines.length) actions.push('<button type="button" class="btn btn-secondary" data-act="approve-unsigned" title="Approve this timesheet although the employee has not signed it">Approve without employee signature</button>');
        if (!isCR && ['draft', 'returned'].includes(sheet.Status)) actions.push('<button type="button" class="btn btn-secondary" data-act="send-link" title="Send a secure personal link — no password needed, valid until the end of the pay period">✉ Send link</button>');
        if (!isCR && (['submitted', 'approved'].includes(sheet.Status) || (sheet.Status === 'draft' && sheet.deadlinePassed))) actions.push('<button type="button" class="btn btn-secondary" data-act="return">Return to employee</button>');
        if (sheet.Status === 'approved') actions.push('<button type="button" class="btn btn-ghost" data-act="unapprove">Undo approval</button>');
    }
    actions.push('<button type="button" class="btn btn-secondary" data-act="sheet-pdf">PDF</button>');

    const legend = admin ? `<div class="ts-legend"><span class="ts-chip ts-chip--added">added</span><span class="ts-chip ts-chip--deleted">removed</span><span class="ts-chip ts-chip--changed">changed</span><span class="ts-hint">compared with the schedule</span></div>` : '';

    const pos = S.fromOverview && admin ? sheetPos() : null;
    const stepNav = S.fromOverview && admin ? `<span class="ts-sheetnav-step">
                <button type="button" class="btn btn-ghost btn-sm" data-act="prev-sheet" title="Previous form (← key)" ${pos && !pos.prev ? 'disabled' : ''}>‹ Previous</button>
                ${pos ? `<span class="ts-hint">${pos.i + 1} of ${pos.n}</span>` : ''}
                <button type="button" class="btn btn-ghost btn-sm" data-act="next-sheet" title="Next form (→ key)" ${pos && !pos.next ? 'disabled' : ''}>Next ›</button>
            </span>` : '';

    box.innerHTML = `
        ${S.fromOverview ? `<div class="ts-sheetnav"><button type="button" class="btn btn-ghost btn-sm ts-back" data-act="back">‹ All timesheets</button>${stepNav}</div>` : ''}
        <div class="ts-card">
            <div class="ts-sheet-head">
                <div>
                    <div class="ts-sheet-name">${esc(sheet.PersonName || sheet.EmployeeName)}</div>
                    <div class="ts-sub">${isCR ? 'Check request' : 'Timesheet'} · ${esc(methodLabel(sheet.PayMethod))}${person?.Employer ? ` (${esc(person.Employer)})` : ''}${sheet.legalName && sheet.legalName !== sheet.PersonName ? ` · for accounting: ${esc(sheet.legalName)}` : ''}</div>
                    ${S.full.sickLeave && (admin || S.full.sickLeave.count) ? `<div class="ts-sub ts-sick-count" title="${esc((S.full.sickLeave.dates || []).map(shortUs).join(', '))}">Sick leave ${esc(String(S.full.sickLeave.year))}: ${S.full.sickLeave.count ? `${S.full.sickLeave.count} ${S.full.sickLeave.count === 1 ? 'entry' : 'entries'} on ${S.full.sickLeave.days} ${S.full.sickLeave.days === 1 ? 'day' : 'days'}` : 'none'}</div>` : ''}
                </div>
                <div class="ts-sheet-status">${statusBadge(sheet)}</div>
            </div>
            ${notices.join('')}
            ${legend}
            <div class="ts-table-wrap">
                <table class="data-table ts-table ts-lines">
                    <colgroup><col class="c-date"><col><col class="c-code"><col class="c-time"><col class="c-time"><col class="c-hours"><col class="c-amount">${isCR ? '<col class="c-acct"><col class="c-class">' : ''}<col class="c-note"><col class="c-act"></colgroup>
                    <thead><tr>
                        <th>Date</th><th>Event</th><th>Code</th><th>Start</th><th>End</th><th class="num">Hours</th><th class="num">Amount</th>
                        ${isCR ? '<th>Acct #</th><th>Class code</th>' : ''}<th>Note</th><th></th>
                    </tr></thead>
                    <tbody>${rows}${newRow}
                        ${!lines.length && S.editLine !== 'new' ? `<tr><td colspan="${colCount}" class="ts-empty-row">No entries.</td></tr>` : ''}
                    </tbody>
                    <tfoot><tr><td colspan="5"><strong>Total</strong></td><td class="num"><strong>${hours(totalHours)}</strong></td><td class="num"><strong>${money(totalAmount)}</strong></td><td colspan="${colCount - 7}"></td></tr></tfoot>
                </table>
            </div>
            ${canEdit && S.editLine !== 'new' ? '<button type="button" class="btn btn-secondary btn-sm ts-add" data-act="add-line">+ Add entry</button>' : ''}
        </div>
        <div class="ts-grid">
            <div class="ts-card">
                <div class="ts-card-title">By event code</div>
                ${summaryRows ? `<table class="data-table ts-table ts-summary"><thead><tr><th>Code</th><th>Description</th><th class="num">Events</th><th class="num">Hours</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>${summaryRows}</tbody></table>` : '<div class="ts-hint">No entries.</div>'}
            </div>
            <div class="ts-card">
                <div class="ts-card-title">Signatures</div>
                <div class="ts-sigs">
                    ${isCR ? '' : sigBox('Employee', sheet.employeeSignatureValid ? sheet.EmployeeSignature : null, sheet.EmployeeSignedAt, sheet.EmployeeHash ? sheet.employeeSignatureValid : null)}
                    ${sigBox('Supervisor', sheet.supervisorSignatureValid ? sheet.SupervisorSignature : null, sheet.ApprovedAt, sheet.ApprovedAt ? sheet.supervisorSignatureValid : null)}
                </div>
            </div>
        </div>
        <div class="ts-actionbar">${actions.join('')}</div>
        ${S.fromOverview ? '' : historyHtml(S.history)}`;

    if (S.editLine) setTimeout(() => $('.ts-edit-row [data-f="EventName"]')?.focus(), 30);
}

/** Sick leave (29.11.2026): Haken auf der Zeile, Code und Satz bleiben; alte Zeilen mit dem Code „Sick“ zählen mit. */
function isSick(l) { return Number(l?.Sick) === 1 || l?.Code === 'Sick'; }

function lineRowHtml(l, { isCR, admin, canEdit }) {
    const diff = l.diff || {};
    const state = diff.state;
    const was = (f, fmt = (v) => v) => (state === 'changed' && Object.prototype.hasOwnProperty.call(diff.fields || {}, f))
        ? `<div class="ts-was">was ${esc(fmt(diff.fields[f]) || '—')}</div>` : '';
    const cls = (f) => (state === 'changed' && Object.prototype.hasOwnProperty.call(diff.fields || {}, f)) ? ' class="ts-cell-changed"' : '';
    const deleted = state === 'deleted';
    const btns = [];
    if (canEdit && !deleted) {
        btns.push(`<button type="button" class="ts-icon-btn" data-act="edit-line" data-line="${l.id}" title="Edit">✎</button>`);
        btns.push(`<button type="button" class="ts-icon-btn" data-act="delete-line" data-line="${l.id}" title="Remove">✕</button>`);
    }
    if (canEdit && deleted) btns.push(`<button type="button" class="btn btn-ghost btn-sm" data-act="restore-line" data-line="${l.id}">Restore</button>`);
    if (canEdit && admin && state === 'changed') btns.push(`<button type="button" class="btn btn-ghost btn-sm" data-act="revert-line" data-line="${l.id}" title="Back to the values from the schedule">Reset</button>`);

    return `<tr class="ts-line${state ? ` ts-line--${state}` : ''}">
        <td${cls('EventDate')}>${esc(shortUs(l.EventDate))}${was('EventDate', shortUs)}</td>
        <td${cls('EventName')}>${esc(l.EventName)}${isSick(l) ? ` <span class="ts-chip ts-chip--sick${state === 'changed' && 'Sick' in (diff.fields || {}) ? ' ts-chip--sick-new' : ''}" title="Sick leave — paid at the normal rate of this code">Sick</span>` : ''}${was('EventName')}${state === 'changed' && 'Sick' in (diff.fields || {}) && !isSick(l) ? '<div class="ts-was">was sick</div>' : ''}</td>
        <td${cls('Code')}>${esc(codeName(l.Code))}${was('Code', codeName)}</td>
        <td${cls('StartTime')}>${esc(time12(l.StartTime))}${was('StartTime', time12)}</td>
        <td${cls('EndTime')}>${esc(time12(l.EndTime))}${was('EndTime', time12)}</td>
        <td class="num${cls('Hours') ? ' ts-cell-changed' : ''}">${esc(hours(l.Hours))}${was('Hours', hours)}</td>
        <td class="num${cls('Amount') ? ' ts-cell-changed' : ''}">${l.Amount === null ? '<span class="ts-warn" title="No rate for this code — the music director sets the amount">—</span>' : esc(money(l.Amount))}${was('Amount', money)}</td>
        ${isCR ? `<td${cls('Acct')}>${esc(l.Acct || '')}${was('Acct')}</td><td${cls('ClassCode')}>${esc(l.ClassCode || '')}${was('ClassCode')}</td>` : ''}
        <td class="ts-note">${esc(l.Note || '')}</td>
        <td class="ts-line-actions">${btns.join('')}</td>
    </tr>`;
}

/** Auswahlliste der Codes (05.11.2026): nur die Bezeichnung, ohne Nummer und Satz, und nur die Raten,
 *  die die Person hat (eigener Satz aus der Employee Database, S.full.rates[code].own) — plus der Code
 *  der Zeile. Hat die Person noch gar keinen eigenen Satz, bleiben alle aktiven Codes zur Auswahl. */
function codeOptions(selected) {
    const codes = S.full?.codes || S.boot.codes;
    const rates = S.full?.rates || {};
    const hasOwn = Object.values(rates).some(r => r?.own);
    return codes.filter(c => c.Code === selected || (Number(c.Active) && (!hasOwn || rates[c.Code]?.own))).map(c => {
        return `<option value="${esc(c.Code)}" ${c.Code === selected ? 'selected' : ''}>${esc(c.Label)}</option>`;
    }).join('');
}

function editRowHtml(l, isCR, admin) {
    const p = S.full.sheet;
    // Neue Zeile: persönlicher Code der Person (PayCodes.BenutzerID) vor „Default“
    // seit 05.11.2026: sonst die erste eigene Rate der Person (Employee Database), sonst „Default"
    const ownCode = (S.full?.codes || []).find(c => Number(c.Active) && c.BenutzerID)?.Code
        || (S.full?.codes || []).find(c => Number(c.Active) && S.full?.rates?.[c.Code]?.own)?.Code || 'Default';
    const v = l || { EventDate: S.nav.today >= p.StartDate && S.nav.today <= p.EndDate ? S.nav.today : p.StartDate, EventName: '', Code: ownCode, StartTime: '', EndTime: '', Note: '' };
    // Satz der Zeile (bzw. der Person für den Code); der Betrag wird daraus gerechnet, nicht mehr eingegeben (04.11.2026)
    const r0 = l ? { rate: l.Rate, type: l.RateType } : codeRate(v.Code);
    return `<tr class="ts-edit-row" data-line="${l ? l.id : 'new'}" data-rate="${esc(r0.rate ?? '')}" data-rtype="${esc(r0.type || 'event')}">
        <td><input type="date" class="field-input" data-f="EventDate" value="${esc(v.EventDate)}" min="${esc(p.StartDate)}" max="${esc(p.EndDate)}"></td>
        <td><input type="text" class="field-input" data-f="EventName" value="${esc(v.EventName)}" placeholder="e.g. 10:15 AM Mass">
            <label class="ts-sick-toggle" title="Sick leave — paid at the normal rate of the chosen code"><input type="checkbox" data-f="Sick" ${Number(v.Sick) ? 'checked' : ''}> Sick leave</label></td>
        <td><select class="field-select" data-f="Code">${codeOptions(v.Code)}</select></td>
        <td><input type="time" class="field-input" data-f="StartTime" value="${esc(v.StartTime || '')}"></td>
        <td><input type="time" class="field-input" data-f="EndTime" value="${esc(v.EndTime || '')}"></td>
        <td class="num ts-calc-hours">${esc(hours(v.Hours))}</td>
        <td class="num ts-calc-amount">${esc(amountText(r0.rate, r0.type, v.Hours))}</td>
        ${isCR ? `<td><input type="text" class="field-input" data-f="Acct" value="${esc(v.Acct || '')}" ${admin ? '' : 'disabled'}></td>
                  <td><input type="text" class="field-input" data-f="ClassCode" value="${esc(v.ClassCode || '')}" ${admin ? '' : 'disabled'}></td>` : ''}
        <td><input type="text" class="field-input" data-f="Note" value="${esc(v.Note || '')}" placeholder="optional"></td>
        <td class="ts-line-actions">
            <button type="button" class="btn btn-primary btn-sm" data-act="save-line">Save</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="cancel-line">Cancel</button>
        </td>
    </tr>`;
}

async function saveEditRow(row) {
    const id = row.dataset.line;
    const fields = {};
    row.querySelectorAll('[data-f]').forEach(inp => { if (!inp.disabled) fields[inp.dataset.f] = inp.type === 'checkbox' ? (inp.checked ? '1' : '0') : inp.value; });
    try {
        S.full = { ...(await post('line_save', { sheetId: S.sheetId, lineId: id === 'new' ? 0 : +id, fields })), codes: S.full.codes };
        S.editLine = null;
        drawSheet();
    } catch (e) { notify.error(e.message); }
}

async function lineAction(action, lineId, confirmOpts) {
    if (confirmOpts && !(await confirm(confirmOpts))) return;
    try {
        S.full = { ...(await post(action, { sheetId: S.sheetId, lineId: +lineId })), codes: S.full.codes };
        drawSheet();
    } catch (e) { notify.error(e.message); }
}

async function sheetAction(act) {
    const sheet = S.full.sheet;
    try {
        if (act === 'submit') {
            const sig = await signatureDialog({
                title: 'Sign & submit your timesheet',
                intro: 'By signing you confirm that this timesheet is correct. After submitting you cannot change it unless you withdraw it.',
                confirmText: 'Sign & submit',
            });
            if (!sig) return;
            S.full = { ...(await post('submit', { sheetId: sheet.id, signature: sig })), codes: S.full.codes };
            if (sig.mode === 'drawn' && sig.remember) S.boot.hasSignature = true;
            notify.success('Timesheet signed and submitted.');
        } else if (act === 'withdraw') {
            if (!(await confirm({ title: 'Withdraw timesheet?', message: 'Your signature is removed and you can change the timesheet again. You need to sign it again afterwards.', confirmText: 'Withdraw' }))) return;
            S.full = { ...(await post('withdraw', { sheetId: sheet.id })), codes: S.full.codes };
        } else if (act === 'approve' || act === 'approve-unsigned') {
            const unsigned = act === 'approve-unsigned';
            if (unsigned && !(await confirm({ title: 'Approve without employee signature?', message: `${sheet.PersonName || 'The employee'} has not signed this timesheet. It is approved and booked with your signature only; the employee line on the form stays empty. You can undo the approval later.`, confirmText: 'Continue' }))) return;
            const sig = await signatureDialog({ title: 'Approve & sign', intro: 'Your signature goes on this form as supervisor approval.', confirmText: 'Approve & sign' });
            if (!sig) return;
            const res = await post('approve', { sheetIds: [sheet.id], signature: sig, unsigned });
            if (sig.mode === 'drawn' && sig.remember) S.boot.hasSignature = true;
            const why = res.skipped?.[sheet.id];
            if (why) { notify.warning(`Not approved: ${why}`); return; }
            notify.success('Approved.');
            S.full = null;
        } else if (act === 'send-link') {
            await sendLinkDialog(sheet);
        } else if (act === 'return') {
            const note = await textDialog({ title: 'Return to employee', intro: 'The employee sees your note, corrects the timesheet and signs it again.', label: 'What needs to be fixed?', confirmText: 'Return' });
            if (!note) return;
            S.full = { ...(await post('return', { sheetId: sheet.id, note })), codes: S.full.codes };
            notify.success('Returned to the employee.');
        } else if (act === 'unapprove') {
            if (!(await confirm({ title: 'Undo approval?', message: 'Your approval signature is removed from this form.', confirmText: 'Undo approval' }))) return;
            S.full = { ...(await post('unapprove', { sheetId: sheet.id })), codes: S.full.codes };
        } else if (act === 'sheet-pdf') {
            const pdf = await buildSheetPdf(S.full, S.full.codes, configService.get('music_director_name', ''));
            const who = (sheet.legalName || sheet.PersonName || 'form').replace(/[^\w.-]+/g, '-');
            pdf.save(`${sheet.Kind === 'check_request' ? 'Check Request' : 'TS'}.${who}.${shortUs(sheet.EndDate).replace(/\//g, '.')}.pdf`);
            return;
        }
        await renderSheet();
    } catch (e) { notify.error(e.message); }
}

// ============================================================
// PERSONEN & ZAHLUNGSWEGE (Admin)
// ============================================================

let people = [];
let peopleMeta = { choirs: [], choirFunctions: {}, codes: [] };

async function renderPeople() {
    const box = $('#tsContent');
    box.innerHTML = '<div class="ts-empty">Loading…</div>';
    const d = await api('people');
    people = d.people;
    peopleMeta = { choirs: d.choirs || [], choirFunctions: d.choirFunctions || {}, codes: d.codes || [] };
    drawPeople();
}

function drawPeople() {
    const box = $('#tsContent');
    const f = S.peopleFilter;
    const q = f.q.trim().toLowerCase();
    const list = people.filter(p => (!f.onlyWithMethod || p.PayMethod) && (!q || `${p.Vorname} ${p.Nachname} ${p.LegalName || ''}`.toLowerCase().includes(q)));
    // Codes aus der Personen-Antwort (alle, auch persönliche), sonst die aus dem Bootstrap
    const cOf = (code) => (peopleMeta.codes || []).find(c => c.Code === code) || codeOf(code);
    const cName = (code) => { const c = cOf(code); return c ? `${c.PayrollCode ? c.PayrollCode + " " : ""}${c.Label}` : String(code); };   // „207920 Section Leader“
    const rates = (p) => {
        const r = [];
        // persönliche Sätze je Lohnart (PayRates) — Personen ohne Eintrag zahlen den Standardsatz des Codes
        for (const [code, v] of Object.entries(p.Rates || {})) { const c = cOf(code); r.push(`${cName(code)} ${money(v)}${c?.RateType === 'hour' ? '/hr' : ''}`); }
        const codes = Object.entries(p.RoleCodes || {});
        if (codes.length) r.push(codes.map(([role, c]) => `${S.boot.roles[role] || role}: ${cName(c)}`).join(', '));
        for (const cs of p.ChoirStaff || []) r.push(`${peopleMeta.choirFunctions[cs.Function] || cs.Function}, ${cs.ChoirName || 'choir'}${cs.Code ? ` (${cName(cs.Code)})` : ''}`);
        for (const c of p.PersonalCodes || []) if (p.Rates?.[c.Code] === undefined) r.push(`own code ${cName(c.Code)}`);
        return r.join(' · ');
    };
    const validity = (p) => [p.ActiveFrom ? `from ${shortUs(p.ActiveFrom)}` : '', p.ActiveUntil ? `until ${shortUs(p.ActiveUntil)}` : ''].filter(Boolean).join(' ');
    box.innerHTML = `
        <div class="ts-card">
            <div class="ts-card-head">
                <div class="ts-people-filter">
                    <input type="search" class="field-input" id="tsPeopleSearch" placeholder="Search people…" value="${esc(f.q)}">
                    <label class="checkbox-inline"><input type="checkbox" id="tsOnlyWithMethod" ${f.onlyWithMethod ? 'checked' : ''}> Only people with a payment method</label>
                </div>
                <div class="ts-hint">The payment method decides the form: timesheet (exempt: weddings and funerals only) or check request. Click a person to edit — it opens their user record on the “Payment” tab.</div>
            </div>
            <div class="ts-table-wrap">
                <table class="data-table ts-table">
                    <thead><tr><th>Name</th><th>Payment method</th><th>Employer</th><th>Name for accounting</th><th>Personal rates (per payroll code)</th><th></th></tr></thead>
                    <tbody>${list.map(p => `<tr data-edit-person="${p.BenutzerID}" class="ts-row-link">
                        <td><strong>${esc(p.Vorname)} ${esc(p.Nachname)}</strong>${Number(p.Aktiv) ? '' : ' <span class="ts-sub">(inactive)</span>'}</td>
                        <td>${p.PayMethod ? esc(methodLabel(p.PayMethod)) : '<span class="ts-sub">—</span>'}${validity(p) ? `<div class="ts-sub">${esc(validity(p))}</div>` : ''}</td>
                        <td>${esc(p.Employer || '')}</td>
                        <td>${esc(p.LegalName || '')}</td>
                        <td class="ts-sub">${esc(rates(p))}</td>
                        <td class="ts-row-go">✎</td>
                    </tr>`).join('') || `<tr><td colspan="6" class="ts-empty-row">Nobody found.</td></tr>`}</tbody>
                </table>
            </div>
        </div>`;
}

/** Person bearbeiten = Benutzerformular (modale/UserEditForm.js) auf dem Reiter „Payment" — das
 *  Zahlungsprofil wird nur noch dort gepflegt, hier ist die Übersicht (29.09.2026). */
async function editPerson(uid) {
    const full = await loadFullUser(uid);
    if (!full) { notify.error('This person could not be loaded.'); return; }
    const opts = { payment: true, passwordLink: true, initialTab: 'payment' };
    const { el, close } = openDialog(`
        <div class="ts-modal-title">${esc(full.Vorname || '')} ${esc(full.Nachname || '')}</div>
        <div data-user-form>${buildUserEditForm(full, opts)}</div>
        <div class="ts-modal-actions">
            <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary" data-act="save">Save</button>
        </div>`, { cls: 'ts-person-modal' });
    const form = mountUserEditForm(el.querySelector('[data-user-form]'), full, opts);
    el.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'cancel') close();
        if (act !== 'save') return;
        const btn = e.target.closest('[data-act]');
        btn.disabled = true;
        try {
            const { message } = await form.save();
            notify.success(message || 'Saved.');
            close();
            await renderPeople();
        } catch (err) {
            notify.error(err?.userFacing ? err.message : 'Could not save.');
            btn.disabled = false;
        }
    });
}

// ============================================================
// EVENTS
// ============================================================

async function onContentClick(e) {
    const openEl = e.target.closest('[data-open-sheet]');
    const actEl = e.target.closest('[data-act]');
    if (openEl && !actEl) { openSheet(openEl.dataset.openSheet, S.view === 'overview'); return; }
    const gotoEl = e.target.closest('[data-goto-date]');
    if (gotoEl) { S.view = S.boot.isAdmin ? 'mine' : S.view; loadPeriod(gotoEl.dataset.gotoDate); return; }
    const personEl = e.target.closest('[data-edit-person]');
    if (personEl) { editPerson(personEl.dataset.editPerson); return; }
    if (!actEl) return;
    const act = actEl.dataset.act;
    const lineId = actEl.dataset.line;
    switch (act) {
        case 'back': S.sheetId = null; S.full = null; S.editLine = null; S.followEmpty = null; render(); break;
        case 'create-for':
            try {
                const res = await post('sheet_create', { periodId: S.nav.period.id, userId: +actEl.dataset.user });
                S.followEmpty = null; S.full = res; S.sheetId = res.sheet.id; S.fromOverview = true; drawSheet();
            } catch (err) { notify.error(err.message); }
            break;
        case 'prev-sheet': stepSheet(-1); break;
        case 'next-sheet': stepSheet(1); break;
        case 'approve-all': approveAll(); break;
        case 'email-people': emailPeople(); break;
        case 'print-all': printAllPeriod(); break;
        case 'download-period': downloadPeriod(); break;
        case 'send-period': sendPeriod(); break;
        case 'close-period':
            if (await confirm({ title: 'Close this pay period?', message: 'Nobody can change timesheets or check requests of this period anymore. You can reopen it.', confirmText: 'Close period' })) {
                try { await post('period_close', { periodId: S.nav.period.id }); await render(); } catch (err) { notify.error(err.message); }
            }
            break;
        case 'reopen-period':
            if (await confirm({ title: 'Reopen this pay period?', message: 'Timesheets and check requests can be changed again. If you already sent the forms to accounting, send the corrected ones again.', confirmText: 'Reopen' })) {
                try { await post('period_reopen', { periodId: S.nav.period.id }); await render(); } catch (err) { notify.error(err.message); }
            }
            break;
        case 'create-sheet': {
            const uid = $('#tsCreateFor')?.value;
            if (!uid) return;
            try {
                const res = await post('sheet_create', { periodId: S.nav.period.id, userId: +uid });
                S.full = res; S.sheetId = res.sheet.id; S.fromOverview = true; drawSheet();
            } catch (err) { notify.error(err.message); }
            break;
        }
        case 'start-mine':
            try {
                const res = await post('sheet_create', { periodId: S.nav.period.id, userId: S.boot.userId });
                S.full = res; S.sheetId = res.sheet.id; S.editLine = 'new'; drawSheet();
            } catch (err) { notify.error(err.message); }
            break;
        case 'add-line': S.editLine = 'new'; drawSheet(); break;
        case 'edit-line': S.editLine = lineId; drawSheet(); break;
        case 'cancel-line': S.editLine = null; drawSheet(); break;
        case 'save-line': saveEditRow(actEl.closest('.ts-edit-row')); break;
        case 'delete-line': lineAction('line_delete', lineId); break;
        case 'restore-line': lineAction('line_restore', lineId); break;
        case 'revert-line': lineAction('line_revert', lineId, { title: 'Reset this entry?', message: 'The entry goes back to the values from the schedule.', confirmText: 'Reset' }); break;
        default: sheetAction(act);
    }
}

function onContentChange(e) {
    if (e.target.id === 'tsOnlyWithMethod') { S.peopleFilter.onlyWithMethod = e.target.checked; drawPeople(); }
}

function onContentInput(e) {
    if (e.target.id === 'tsPeopleSearch') {
        S.peopleFilter.q = e.target.value;
        const pos = e.target.selectionStart;
        drawPeople();
        const inp = $('#tsPeopleSearch');
        inp.focus(); inp.setSelectionRange(pos, pos);
        return;
    }
    // Stunden in der Bearbeiten-Zeile live mitrechnen
    const row = e.target.closest('.ts-edit-row');
    if (row && e.target.dataset.f === 'Code') {
        const r = codeRate(e.target.value);
        row.dataset.rate = r.rate ?? ''; row.dataset.rtype = r.type;
    }
    if (row && ['StartTime', 'EndTime'].includes(e.target.dataset.f)) {
        const s = $('[data-f="StartTime"]', row).value, en = $('[data-f="EndTime"]', row).value;
        let h = '';
        if (/^\d{2}:\d{2}$/.test(s) && /^\d{2}:\d{2}$/.test(en)) {
            let d = (+en.slice(0, 2) * 60 + +en.slice(3)) - (+s.slice(0, 2) * 60 + +s.slice(3));
            if (d <= 0) d += 1440;
            h = hours(d / 60);
        }
        $('.ts-calc-hours', row).textContent = h;
        row.dataset.hours = h;
    }
    if (row) {
        const h = row.dataset.hours ?? $('.ts-calc-hours', row).textContent;
        $('.ts-calc-amount', row).textContent = amountText(row.dataset.rate, row.dataset.rtype, h === '' ? null : h);
    }
}
