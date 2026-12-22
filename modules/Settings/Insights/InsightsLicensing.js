/**
 * /modules/Settings/Insights/InsightsLicensing.js
 * Licensing — the weekly license report (OneLicense and others): every piece used from Monday to
 * Sunday with its reprint count (services that used it) and podcast count (livestreamed ones),
 * and the "reported" mark per service. Reporting itself stays manual.
 *
 * The counting rules live in /src/core/license-report.js. This view loads the data, resolves
 * linked Masses (modules/Services/linked-mass.js) and draws the week.
 *
 * Data: Dienste and ServiceTypes are fetched on every visit, Works and Composer come from the
 *       cache. Every draw reads the rows from dataService again, so a save here, in the archive
 *       window or by someone else (WebSocket reload) shows up without leaving the tab.
 * Writes: Dienste.Livestreamed and Works.LicenseSource/LicenseNumber through dataService,
 *         Dienste.ReportedAt through /api/license-report.php (the server sets the time).
 *
 * It has its own week picker and ignores the shared Insights period.
 */

import { escapeHtml } from '/src/core/utils.js';
import { formatClock } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { setOneLicenseHymnals, setWorkIndex, copyrightLine } from '/src/core/license-info.js';
import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { findLinkedMainMass, isLinkedSecondaryMass } from '/modules/Services/linked-mass.js';
import {
    LICENSE_SOURCES, UNKNOWN_SOURCE, FILTER_REPORT, FILTER_ALL, FILTER_UNKNOWN,
    addDays, lastCompletedWeekStart, weekRange, zonedNow, formatDay, weekdayName, weekLabel,
    collectWeek, weekStatus, serviceTypeId, sourceOf, matchesSourceFilter, rowTitle, sortRows,
    groupFreeText, linkShape,
} from '/src/core/license-report.js';

// View state. weekStart survives a tab switch, the rest starts over with every visit.
const ui = {
    weekStart: null,          // Monday as 'YYYY-MM-DD'. null = follow the most recent completed week
    source: FILTER_REPORT,    // FILTER_* or a LICENSE_SOURCES value
    editing: new Set(),       // work ids whose license fields are open for editing
    drafts: new Map(),        // work id → { source, number } the user typed or chose, not saved yet
    pending: new Map(),       // service id → livestream value being saved
    saving: new Set(),        // 'work:<id>' / 'service:<id>': a license save or an undo is running
    marking: false,           // a mark request is running
};

const TABLES = ['Dienste', 'Works', 'ServiceTypes', 'Composer'];
const idOf = r => String(r?.id ?? '');
const sourceLabel = v => LICENSE_SOURCES.find(s => s.value === v)?.label || (v ? v : 'Unknown');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Own sequence for reloads inside the view, and the bus listener of the current render
let loadSeq = 0;
let stopListening = null;

export async function render(ctx) {
    const seq = ++loadSeq;
    const isCurrent = () => seq === loadSeq && ctx.isCurrent();
    stopListening?.();
    stopListening = null;
    ui.source = FILTER_REPORT;
    ui.editing.clear();
    ui.drafts.clear();
    ui.pending.clear();
    ui.saving.clear();
    ui.marking = false;

    const [clock, fresh] = await Promise.all([
        parishClock(),
        loadFresh('Dienste'),
        dataService.load('ServiceTypes', true),
        dataService.load('Works'),
        dataService.load('Composer'),
        dataService.load('Hymnals').then(setOneLicenseHymnals).catch(() => {}),
    ]);
    if (!isCurrent()) return;

    const view = { ctx, isCurrent, timeZone: clock.timeZone, fresh, draw: null, queued: false };
    view.draw = () => draw(view);

    // Redraw when the rows change under the view: a save in the archive window, another user's edit.
    const off = eventBus.on(EVENTS.DATA_UPDATED, (e) => {
        if (!isCurrent()) { off(); return; }
        if (TABLES.includes(e?.table)) queueDraw(view);
    });
    stopListening = off;

    view.draw();
}

/**
 * The parish time zone, so "has this service taken place" does not depend on where the browser
 * is. Without an answer the browser's own zone is used.
 */
async function parishClock() {
    try {
        const res = await fetch('/api/license-report.php', { credentials: 'same-origin' });
        const json = res.ok ? await res.json() : null;
        if (json?.timeZone) return { timeZone: json.timeZone };
    } catch (err) {
        logger.warn('[InsightsLicensing] Parish clock unavailable, using the browser clock', err);
    }
    return { timeZone: undefined };
}

/** dataService.load answers a failed fetch with its cache. Here that must not pass unnoticed. */
async function loadFresh(table) {
    let fresh = false;
    const off = eventBus.on(EVENTS.DATA_LOADED, (e) => { if (e?.table === table) fresh = true; });
    try {
        await dataService.load(table, true);
    } finally {
        off();
    }
    return fresh;
}

/** The rows as dataService holds them right now, with the lookups the view needs. */
function snapshot() {
    const services = dataService.get('Dienste') || [];
    const works = dataService.get('Works') || [];
    const serviceById = new Map(services.map(s => [idOf(s), s]));
    const shapes = new Map(services.map(s => [idOf(s), linkShape(s)]));
    const allShapes = [...shapes.values()];
    return {
        services, works, serviceById,
        serviceTypes: dataService.get('ServiceTypes') || [],
        workById: new Map(works.map(w => [idOf(w), w])),
        composerById: new Map((dataService.get('Composer') || []).map(c => [String(c.ComposerID ?? c.id), c])),
        // linked-mass.js works on the mapped shape of the Services module, the report on raw rows.
        isLinked: raw => isLinkedSecondaryMass(shapes.get(idOf(raw))),
        mainOf: raw => {
            const main = findLinkedMainMass(shapes.get(idOf(raw)), allShapes);
            return main ? serviceById.get(main.id) || null : null;
        },
    };
}

/**
 * A redraw asked for by a data change, not by the user. Several changes in a row (marking a week
 * updates one row after the other) end in one redraw, and an open dropdown or a text being
 * composed is left alone until the user is done with it.
 */
function queueDraw(view) {
    if (view.queued) return;
    view.queued = true;
    requestAnimationFrame(() => {
        view.queued = false;
        if (!view.isCurrent()) return;
        const host = view.ctx.host;
        const busy = host.querySelector('select:focus') || view.composing;
        if (!busy) { view.draw(); return; }
        const later = () => {
            host.removeEventListener('focusout', later);
            host.removeEventListener('change', later);
            host.removeEventListener('compositionend', later);
            queueDraw(view);
        };
        host.addEventListener('focusout', later);
        host.addEventListener('change', later);
        host.addEventListener('compositionend', later);
    });
}

function draw(view) {
    if (!view.isCurrent()) return;
    const host = view.ctx.host;
    const focus = focusState(host);
    // The markup is replaced: a composition in it is over, whether or not the browser says so.
    view.composing = false;

    const now = zonedNow(view.timeZone);
    // A week the user stepped to that has since become the most recent completed one is
    // followed again, like the default.
    if (ui.weekStart === lastCompletedWeekStart(now.today)) ui.weekStart = null;
    const data = snapshot();
    setWorkIndex(data.works);   // Messteile/Verse erben Lizenz vom Sammelband (license-info.js)
    const week = collectWeek({
        services: data.services, works: data.works, serviceTypes: data.serviceTypes,
        weekStart: ui.weekStart || lastCompletedWeekStart(now.today),
        today: now.today, nowTime: now.time, mainOf: data.mainOf, isLinked: data.isLinked,
    });

    host.innerHTML = renderWeek(week, data, now.today, view.fresh);
    const root = host.firstElementChild;
    if (!root) return;
    bind(root, view, week);
    restoreFocus(root, focus);
}

/** A selector for the focused control that still matches after the view is rebuilt. */
function focusState(host) {
    const el = document.activeElement;
    if (!el || !host.contains(el)) return null;
    let selector = null;
    const editor = el.closest('[data-edit]');
    if (el.id) selector = `#${CSS.escape(el.id)}`;
    else if (editor) {
        const part = el.classList.contains('lic-edit-source') ? '.lic-edit-source'
            : el.classList.contains('lic-edit-number') ? '.lic-edit-number' : '[data-save-license]';
        selector = `[data-edit="${CSS.escape(editor.dataset.edit)}"] ${part}`;
    } else {
        for (const attr of ['data-livestream', 'data-week', 'data-unmark', 'data-edit-license', 'data-open-work', 'data-copy', 'data-action']) {
            if (el.hasAttribute(attr)) { selector = `[${attr}="${CSS.escape(el.getAttribute(attr))}"]`; break; }
        }
    }
    if (!selector) return null;
    const caret = el.matches('input[type="text"]') ? [el.selectionStart, el.selectionEnd] : null;
    return { selector, caret };
}

function restoreFocus(root, focus) {
    if (!focus) return;
    const el = root.querySelector(focus.selector);
    if (!el || el.disabled) return;
    if (el === document.activeElement) return;
    el.focus({ preventScroll: true });
    if (focus.caret && el.setSelectionRange) el.setSelectionRange(focus.caret[0], focus.caret[1]);
}

// ============================================================
// MARKUP
// ============================================================

function renderWeek(week, data, today, fresh) {
    const status = weekStatus(week.services);
    const partial = status.state === 'partial';
    const thisWeek = weekRange(today).start;
    const lastWeek = lastCompletedWeekStart(today);
    // In a partly reported week only what is still outstanding is listed, text entries included.
    const open = new Set(week.services.filter(e => !e.reportedAt).map(e => e.id));
    const groups = groupFreeText(partial ? week.freeText.filter(f => open.has(f.serviceId)) : week.freeText);
    const short = id => serviceShort(data.serviceById.get(id));

    return `
        <div class="insights-licensing">
            <div class="insights-view-head">
                <div>
                    <h2>License report</h2>
                    <p class="insights-desc">Music used from Monday to Sunday, for reporting to OneLicense. Reprint counts the services that used a piece, podcast the livestreamed ones. Only services in this app are counted.</p>
                </div>
                <div class="insights-view-actions lic-week-nav">
                    <button type="button" class="btn btn-secondary" data-week="prev" aria-label="Previous week">‹</button>
                    <span class="lic-week-label" aria-live="polite">${escapeHtml(weekLabel(week.start, week.end))}</span>
                    <button type="button" class="btn btn-secondary" data-week="next" aria-label="Next week" ${week.start >= thisWeek ? 'disabled' : ''}>›</button>
                    ${week.start !== lastWeek ? '<button type="button" class="btn btn-secondary" data-week="last">Last week</button>' : ''}
                </div>
            </div>

            ${fresh ? '' : '<div class="insights-error" role="alert">The services could not be refreshed. This is the copy saved on this device and may be out of date. Reload the page before you report.</div>'}
            ${renderStatus(status, week, fresh)}

            <section class="insights-card">
                <div class="insights-card-head">
                    <h3>Services</h3>
                    <span class="insights-muted">Livestreamed is for reporting purposes only.</span>
                </div>
                <div class="insights-table-wrap">
                    <table class="data-table lic-services">
                        <thead><tr><th>Date</th><th>Time</th><th>Service</th><th class="num">Pieces</th><th>Livestreamed</th><th>Reported</th></tr></thead>
                        <tbody>${week.services.length
                            ? week.services.map(e => serviceRow(e, data)).join('')
                            : '<tr><td colspan="6" class="insights-empty">No reportable services have taken place in this week.</td></tr>'}</tbody>
                    </table>
                </div>
            </section>

            <section class="insights-card">
                <div class="insights-card-head">
                    <h3>${partial ? 'Pieces still to report' : 'Pieces'}</h3>
                    <div class="field-group lic-source-filter">
                        <label for="licSource">License</label>
                        <select id="licSource" class="field-select">${sourceFilterOptions(week, partial)}</select>
                    </div>
                </div>
                ${partial ? '<p class="insights-hint">Part of this week is already reported. The counts below cover only the services that are still outstanding.</p>' : ''}
                <div class="insights-table-wrap">
                    <table class="data-table lic-pieces">
                        <thead><tr><th>Title</th><th>Composer</th><th>License</th><th class="num">Reprint</th><th class="num">Podcast</th><th>Used in</th></tr></thead>
                        <tbody>${pieceRows(week, data, partial)}</tbody>
                    </table>
                </div>
            </section>

            ${groups.length ? `
            <section class="insights-card">
                <div class="insights-card-head"><h3>Entered as text</h3><span class="insights-muted">Not linked to a piece in the archive. Check these by hand.</span></div>
                <ul class="lic-free-text">${groups.map(f => `
                    <li><strong>${escapeHtml(f.text)}</strong> <span class="insights-muted">${escapeHtml(f.column)} · ${escapeHtml(f.serviceIds.map(short).join(', '))}</span></li>`).join('')}
                </ul>
            </section>` : ''}

            <section class="insights-card">
                <div class="insights-card-head"><h3>Download a period</h3><span class="insights-muted">For whoever enters the report on OneLicense / CCLI: every piece with license, song number, reprint and stream counts. Only services that have taken place.</span></div>
                <div class="lic-period">
                    <label>From <input type="date" data-period="from" value="${escapeHtml(ui.periodFrom || week.start)}"></label>
                    <label>To <input type="date" data-period="to" value="${escapeHtml(ui.periodTo || week.end)}"></label>
                    <button type="button" class="btn btn-secondary" data-action="period">Download (CSV)</button>
                </div>
            </section>
        </div>`;
}

function renderStatus(status, week, fresh) {
    const n = status.total;
    let cls = 'lic-status-open';
    let text;
    let button = '';
    if (status.state === 'empty') {
        cls = 'lic-status-empty';
        text = 'Nothing to report yet.';
    } else if (status.state === 'reported') {
        cls = 'lic-status-done';
        text = `Reported on ${formatDay(status.latest)}.`;
    } else if (status.state === 'partial') {
        text = `${status.outstanding} of ${plural(n, 'service')} outstanding.`;
        button = `Mark ${plural(status.outstanding, 'service')} as reported`;
    } else {
        text = `Not reported yet. ${plural(n, 'service')}.`;
        button = 'Mark week as reported';
    }
    const upcoming = week.upcoming.length
        ? ` <span class="insights-muted">${plural(week.upcoming.length, 'service')} of this week ${week.upcoming.length === 1 ? 'has' : 'have'} not taken place yet.</span>` : '';
    return `
        <div class="lic-status ${cls}" role="status">
            <span><strong>${escapeHtml(text)}</strong>${upcoming}</span>
            ${button ? `<button type="button" class="btn btn-primary" data-action="mark" ${ui.marking || ui.pending.size || !fresh ? 'disabled' : ''}>${escapeHtml(button)}</button>` : ''}
        </div>`;
}

function serviceName(entry) {
    const s = entry.service;
    const type = entry.type?.Service || `Type ${serviceTypeId(s)}`;
    const feast = String(s.Feast || '').trim();
    return feast && feast.toLowerCase() !== type.toLowerCase() ? `${type} · ${feast}` : type;
}

/** "Sat 5:00 PM" — enough to tell the services of one week apart. */
function serviceShort(s) {
    if (!s) return '';
    const time = String(s.Uhrzeit || '').slice(0, 5);
    return `${weekdayName(s.Datum)}${time ? ` ${formatClock(time)}` : ''}`;
}

function serviceRow(entry, data) {
    const s = entry.service;
    const time = String(s.Uhrzeit || '').slice(0, 5);
    const notes = [];
    if (entry.mainId) {
        notes.push(`Shares the plan of ${escapeHtml(serviceShort(data.serviceById.get(entry.mainId)))}`);
        if (entry.ownMassParts.length) notes.push(`Counted with its own ${escapeHtml(entry.ownMassParts.join(', '))}`);
    } else if (entry.mainMissing) {
        notes.push('Main Mass not found, counted from its own entries');
    }
    const saving = ui.pending.has(entry.id);
    const live = saving ? ui.pending.get(entry.id) : entry.livestreamed;
    const reported = entry.reportedAt
        ? `<span class="nowrap">${escapeHtml(formatDay(entry.reportedAt))}</span> <button type="button" class="insights-link" data-unmark="${escapeHtml(entry.id)}" title="Clear the reported mark of this service" ${ui.saving.has(`service:${entry.id}`) ? 'disabled' : ''}>Undo</button>`
        : '<span class="insights-muted">—</span>';
    return `
        <tr>
            <td class="nowrap">${weekdayName(s.Datum)}, ${escapeHtml(formatDay(s.Datum, false))}</td>
            <td class="nowrap">${time ? escapeHtml(formatClock(time)) : ''}</td>
            <td>${escapeHtml(serviceName(entry))}${notes.length ? `<div class="insights-muted lic-note">${notes.join(' · ')}</div>` : ''}</td>
            <td class="num">${entry.pieceCount}</td>
            <td>
                <label class="checkbox-inline lic-livestream" title="For reporting purposes only">
                    <input type="checkbox" data-livestream="${escapeHtml(entry.id)}" ${live ? 'checked' : ''} ${saving ? 'aria-busy="true"' : ''} aria-label="Livestreamed: ${escapeHtml(serviceShort(s))}">
                    ${saving || entry.livestreamExplicit ? '' : '<span class="insights-muted">default</span>'}
                </label>
            </td>
            <td>${reported}</td>
        </tr>`;
}

/** In a partly reported week only what is still outstanding is listed. */
const listedRows = (week, partial) => (partial ? week.rows.filter(r => r.reprintOpen > 0) : week.rows);

function sourceFilterOptions(week, partial) {
    const rows = listedRows(week, partial);
    const count = filter => rows.filter(r => matchesSourceFilter(r, filter)).length;
    const opts = [
        { value: FILTER_REPORT, label: 'To report (OneLicense and unknown)' },
        { value: FILTER_ALL, label: 'All pieces' },
        { value: FILTER_UNKNOWN, label: 'Unknown' },
        ...LICENSE_SOURCES,
    ];
    return opts.map(o => `<option value="${escapeHtml(o.value)}"${o.value === ui.source ? ' selected' : ''}>${escapeHtml(o.label)} (${count(o.value)})</option>`).join('');
}

function pieceRows(week, data, partial) {
    const listed = listedRows(week, partial);
    const rows = sortRows(listed.filter(r => matchesSourceFilter(r, ui.source)));
    if (!rows.length) {
        const none = listed.length ? 'No pieces for this filter.'
            : week.rows.length ? 'The outstanding services have no pieces. Nothing is left to enter.'
            : 'No pieces were used in this week.';
        return `<tr><td colspan="6" class="insights-empty">${none}</td></tr>`;
    }
    return rows.map(r => pieceRow(r, data, partial)).join('');
}

function pieceRow(row, data, partial) {
    const w = row.work;
    const parent = w?.ParentWorkID ? data.workById.get(String(w.ParentWorkID)) : null;
    const composer = w?.ComposerID ? data.composerById.get(String(w.ComposerID)) : null;
    const composerName = composer ? [composer.FirstName, composer.LastName].filter(Boolean).join(' ') : '';
    const usedIn = (partial ? row.openServiceIds : row.serviceIds)
        .map(id => serviceShort(data.serviceById.get(id)))
        .filter(Boolean).join(', ');
    const title = w
        ? `<button type="button" class="insights-link" data-open-work="${escapeHtml(row.workId)}" title="Open in Archive">${escapeHtml(rowTitle(row))}</button>`
        : `<span class="insights-muted">${escapeHtml(rowTitle(row))}</span>`;
    return `
        <tr${w && sourceOf(w) === UNKNOWN_SOURCE ? ' class="lic-unknown"' : ''}>
            <td>${title}${parent ? `<div class="insights-muted lic-note">${escapeHtml(parent.Title || '')}</div>` : ''}</td>
            <td>${escapeHtml(composerName) || '<span class="insights-muted">—</span>'}</td>
            <td>${w ? licenseCell(row) : '<span class="insights-muted">—</span>'}</td>
            <td class="num">${partial ? row.reprintOpen : row.reprint}</td>
            <td class="num">${partial ? row.podcastOpen : row.podcast}</td>
            <td class="lic-used-in">${escapeHtml(usedIn)}</td>
        </tr>`;
}

function licenseCell(row) {
    const w = row.work;
    const stored = { source: sourceOf(w), number: String(w.LicenseNumber || '').trim() };
    const id = escapeHtml(row.workId);

    if (stored.source === UNKNOWN_SOURCE || ui.editing.has(row.workId)) {
        const { source, number } = ui.drafts.get(row.workId) || stored;
        const options = [{ value: UNKNOWN_SOURCE, label: 'Unknown' }, ...LICENSE_SOURCES]
            .map(o => `<option value="${escapeHtml(o.value)}"${o.value === source ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
        return `
            <div class="lic-edit" data-edit="${id}">
                <select class="field-select lic-edit-source" aria-label="License source">${options}</select>
                <input type="text" class="field-input lic-edit-number" value="${escapeHtml(number)}" maxlength="32" placeholder="Number" aria-label="License number" autocomplete="off">
                <button type="button" class="btn btn-secondary" data-save-license="${id}" ${ui.saving.has(`work:${row.workId}`) ? 'disabled' : ''}>Save</button>
            </div>`;
    }
    return `
        <div class="lic-license">
            <span class="ip-pill tint-slate">${escapeHtml(sourceLabel(stored.source))}</span>
            ${stored.number ? `<code>${escapeHtml(stored.number)}</code>
            <button type="button" class="insights-link" data-copy="${escapeHtml(stored.number)}" title="Copy the number">Copy</button>` : ''}
            <button type="button" class="insights-link" data-edit-license="${id}">Edit</button>
        </div>`;
}

// ============================================================
// EVENTS
// ============================================================

function bind(root, view, week) {
    root.querySelector('#licSource')?.addEventListener('change', (e) => {
        ui.source = e.target.value;
        view.draw();
    });

    root.addEventListener('change', (e) => {
        const box = e.target.closest('[data-livestream]');
        if (box) saveLivestream(box, view);
    });

    // What the user types or chooses in a license editor is kept until it is saved. Only real
    // input counts: an editor nobody touched must show the stored values, also after someone
    // else has changed them.
    const keepDraft = (e) => {
        const editor = e.target.closest('.lic-edit[data-edit]');
        if (!editor) return;
        ui.drafts.set(editor.dataset.edit, {
            source: editor.querySelector('.lic-edit-source').value,
            number: editor.querySelector('.lic-edit-number').value,
        });
    };
    root.addEventListener('input', keepDraft);
    root.addEventListener('change', keepDraft);
    root.addEventListener('compositionstart', () => { view.composing = true; });
    root.addEventListener('compositionend', () => { view.composing = false; });

    root.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || !e.target.closest('.lic-edit')) return;
        e.preventDefault();
        e.target.closest('.lic-edit').querySelector('[data-save-license]')?.click();
    });

    root.addEventListener('click', async (e) => {
        const nav = e.target.closest('[data-week]');
        if (nav) {
            // On the most recent completed week the view follows the calendar (null), however it
            // got there, so a tab opened again a week later is on the week that is due.
            const target = nav.dataset.week === 'last' ? null : addDays(week.start, nav.dataset.week === 'prev' ? -7 : 7);
            ui.weekStart = target === lastCompletedWeekStart(zonedNow(view.timeZone).today) ? null : target;
            ui.editing.clear();
            ui.drafts.clear();
            view.draw();
            return;
        }
        if (e.target.closest('[data-action="mark"]')) return markWeek(view, week);
        if (e.target.closest('[data-action="period"]')) return downloadPeriod(root, view);
        const undo = e.target.closest('[data-unmark]');
        if (undo) return unmark(undo, view);
        const edit = e.target.closest('[data-edit-license]');
        if (edit) {
            // Start from what is stored now, not from an earlier unsaved attempt.
            ui.drafts.delete(edit.dataset.editLicense);
            ui.editing.add(edit.dataset.editLicense);
            view.draw();
            return;
        }
        const save = e.target.closest('[data-save-license]');
        if (save) return saveLicense(save, view);
        const copy = e.target.closest('[data-copy]');
        if (copy) return copyNumber(copy.dataset.copy);
        const open = e.target.closest('[data-open-work]');
        if (open) await openWork(open);
    });
}

async function saveLivestream(box, view) {
    const id = box.dataset.livestream;
    // A second click while the first is being saved: put the box back, the save decides. The same
    // while a mark is running, which writes down the value the week was counted with.
    if (ui.pending.has(id) || ui.marking) { view.draw(); return; }
    // The box shows the value being saved until the answer is in, also across a redraw from
    // elsewhere. It stays enabled so the keyboard focus stays on it.
    const value = box.checked;
    ui.pending.set(id, value);
    view.draw();
    const ok = await dataService.update('Dienste', id, { Livestreamed: value });
    ui.pending.delete(id);
    if (!ok) notify.error('Could not save the livestream setting.');
    queueDraw(view);
}

async function saveLicense(btn, view) {
    const workId = btn.dataset.saveLicense;
    const wrap = btn.closest('.lic-edit');
    const fields = {
        LicenseSource: wrap.querySelector('.lic-edit-source').value || null,
        LicenseNumber: wrap.querySelector('.lic-edit-number').value.trim() || null,
    };
    const key = `work:${workId}`;
    if (ui.saving.has(key)) return;
    // The values go into the draft too: a redraw while the save runs shows them, and after a
    // failed save they are still there.
    ui.drafts.set(workId, { source: fields.LicenseSource || UNKNOWN_SOURCE, number: fields.LicenseNumber || '' });
    ui.saving.add(key);
    view.draw();
    const ok = await dataService.update('Works', workId, fields);
    ui.saving.delete(key);
    if (ok) {
        ui.editing.delete(workId);
        ui.drafts.delete(workId);
    } else {
        notify.error('Could not save the license of this piece.');
    }
    queueDraw(view);
}

async function copyNumber(number) {
    try {
        await navigator.clipboard.writeText(number);
        notify.success(`Copied ${number}`, 1500);
    } catch {
        notify.error('Could not copy the number.');
    }
}

async function postReport(body) {
    const res = await fetch('/api/license-report.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json || {};
}

/**
 * OLQA: Zeitraum als CSV — ein Eintrag je Stück (Lizenz, Liednummer, Copyright, Reprint/Stream,
 * Termine). Reprint nur für Gemeindegesang (license-info.js), Stream für die gestreamten Gottesdienste.
 */
function downloadPeriod(root, view) {
    const from = root.querySelector('[data-period="from"]')?.value;
    const to = root.querySelector('[data-period="to"]')?.value;
    if (!from || !to || to < from) { notify.warning('Choose a valid period.'); return; }
    ui.periodFrom = from;
    ui.periodTo = to;
    const data = snapshot();
    setWorkIndex(data.works);
    const now = zonedNow(view.timeZone);
    const inRange = data.services.filter(s => { const d = String(s.Datum || '').slice(0, 10); return d >= from && d <= to; });
    const byWork = new Map();
    for (let wk = weekRange(from).start; wk <= to; wk = addDays(wk, 7)) {
        const week = collectWeek({
            services: inRange, works: data.works, serviceTypes: data.serviceTypes, weekStart: wk,
            today: now.today, nowTime: now.time, mainOf: data.mainOf, isLinked: data.isLinked,
        });
        for (const r of week.rows) {
            const acc = byWork.get(r.workId) || { row: r, reprint: 0, podcast: 0, ids: [] };
            acc.reprint += r.reprint;
            acc.podcast += r.podcast;
            acc.ids.push(...r.serviceIds);
            byWork.set(r.workId, acc);
        }
    }
    if (!byWork.size) { notify.info('No music in this period.'); return; }
    const label = v => (LICENSE_SOURCES.find(o => o.value === v)?.label) || 'Unknown';
    const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['License', 'Song no.', 'Title', 'Composer', 'Copyright', 'Reprint', 'Stream', 'Used on'].map(cell).join(',')];
    const rows = [...byWork.values()].map(a => {
        const w = a.row.work;
        const composer = w?.ComposerID ? data.composerById.get(String(w.ComposerID)) : null;
        const used = [...new Set(a.ids)].map(id => data.serviceById.get(id)).filter(Boolean)
            .sort((x, y) => (String(x.Datum) + String(x.Uhrzeit)).localeCompare(String(y.Datum) + String(y.Uhrzeit)))
            .map(s => `${String(s.Datum).slice(0, 10)} ${formatClock(String(s.Uhrzeit || '').slice(0, 5))}`.trim());
        return { source: w ? sourceOf(w) : '', w, composer, used, a };
    }).sort((x, y) => (label(x.source) + rowTitle(x.a.row)).localeCompare(label(y.source) + rowTitle(y.a.row)));
    for (const { source, w, composer, used, a } of rows) {
        lines.push([
            label(source), w?.LicenseNumber || '', rowTitle(a.row),
            composer ? [composer.FirstName, composer.LastName].filter(Boolean).join(' ') : '',
            copyrightLine(w), a.reprint, a.podcast, used.join('; '),
        ].map(cell).join(','));
    }
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `License-report_${from}_${to}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function markWeek(view, week) {
    // Not while a livestream save is running: the week would be marked with the value from before
    // it, and the save would then change a service that is already reported.
    if (ui.marking || ui.pending.size) return;
    const open = week.services.filter(e => !e.reportedAt);
    if (!open.length) return;

    const empty = open.filter(e => e.pieceCount === 0).map(e => serviceShort(e.service));
    const ok = await confirm({
        title: 'Mark as reported',
        message: `Mark ${plural(open.length, 'service')} of ${weekLabel(week.start, week.end)} as reported? Do this after you have entered the week in OneLicense.`
            + (empty.length ? ` ${plural(empty.length, 'service')} ${empty.length === 1 ? 'has' : 'have'} no music entered (${empty.join(', ')}). Music added there later will not show as outstanding.` : ''),
        confirmText: 'Mark as reported',
    });
    if (!ok || ui.marking || ui.pending.size) return;

    ui.marking = true;
    view.draw();
    try {
        const r = await postReport({ action: 'mark', ids: open.map(e => Number(e.id)) });
        const marked = (r.marked || []).map(String);
        // Into the cache, which is what the next draw reads. The server wrote down the livestream
        // value of a service that had none of its own (its type default, which this view counted
        // with). A value set since, by a save that was still running, is left alone.
        const byId = new Map((dataService.get('Dienste') || []).map(s => [idOf(s), s]));
        const counted = new Map(open.map(e => [e.id, e.livestreamed]));
        for (const id of marked) {
            const own = byId.get(id)?.Livestreamed;
            const fields = { ReportedAt: r.reportedAt };
            if (own === null || own === undefined || own === '') fields.Livestreamed = counted.get(id) === true;
            dataService.updateLocalRecord('Dienste', id, fields);
        }
        if (marked.length === open.length) {
            notify.success('Week marked as reported.');
        } else {
            // Someone else was faster, or a service has not taken place after all: show what is true.
            notify.warning(`${marked.length} of ${plural(open.length, 'service')} marked. The list has been refreshed.`);
            view.fresh = await loadFresh('Dienste');
        }
    } catch (err) {
        logger.error('[InsightsLicensing] Mark failed:', err);
        notify.error(`Could not mark the week: ${err.message}`);
    } finally {
        ui.marking = false;
    }
    queueDraw(view);
}

async function unmark(btn, view) {
    const id = btn.dataset.unmark;
    const key = `service:${id}`;
    if (ui.saving.has(key)) return;
    ui.saving.add(key);
    view.draw();
    try {
        await postReport({ action: 'unmark', id: Number(id) });
        dataService.updateLocalRecord('Dienste', id, { ReportedAt: null });
    } catch (err) {
        logger.error('[InsightsLicensing] Unmark failed:', err);
        notify.error(`Could not clear the mark: ${err.message}`);
    } finally {
        ui.saving.delete(key);
    }
    queueDraw(view);
}

/** Open the piece in the archive detail window (needs Works and Category in the cache). */
async function openWork(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
        const [renderer] = await Promise.all([
            import('/src/core/ModalLayoutRenderer.js'),
            dataService.load('Works'),
            dataService.load('Category'),
        ]);
        await renderer.openWorkDetailById(btn.dataset.openWork);
    } catch (err) {
        logger.error('[InsightsLicensing] Open work failed:', err);
        notify.error('Could not open this work.');
    } finally {
        if (btn.isConnected) btn.disabled = false;
    }
}
