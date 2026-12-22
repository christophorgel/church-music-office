/**
 * /modules/Settings/SettingsServiceTemplates.js
 * Settings → Services → Recurring Services (Tabelle ServiceTemplates)
 *
 * Vorlagen, aus denen der PlanGenerator (modules/Services/PlanGenerator.js) Dienste erzeugt:
 *  - Mode "recurring": wöchentlich (DayOfWeek + Season)
 *  - Mode "date":      datumsbezogen (DateCode "25.12." oder Schlüsselwort wie ASH_WEDNESDAY)
 *  - Mode "meeting":   wiederkehrendes Meeting (DayOfWeek + Recurrence + Season) — erzeugt keine
 *                      Dienste, sondern Termine in Meetings (Year Calendar), src/core/meeting-templates.js
 *
 * DateCode wird mit LiturgicalCalendar.resolveDateCode aufgelöst — dieselbe Funktion wie im
 * Generator. Die „Next dates"-Vorschau nutzt zusätzlich PlanGenerator.isInTemplateSeason,
 * damit Formular und Generator nicht auseinanderlaufen.
 */

import { showModal } from './Settings.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { parishToday, isDay, addDays, weekdayOf } from '/src/core/parish-time.js';
import { confirm } from '/src/core/confirmDialog.js';
import { notify } from '/src/core/notifications.js';
import { attachUsDateInput, attachUsTimeInput, formatUsDate, formatUsTime } from '/src/core/us-datetime.js';
import { RECURRENCES, recurrenceLabel, meetingDates, syncMeetingTemplate, firstWeekday } from '/src/core/meeting-templates.js';
import { loadShareOptions, renderSharePicker, readSharePicker } from '/src/core/share-picker.js';
import { authService } from '/src/core/auth-service.js';
import { LiturgicalCalendar } from '/modules/Services/LiturgicalCalendar.js';
import { PlanGenerator } from '/modules/Services/PlanGenerator.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_ABBR = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Schlüsselwörter, die LiturgicalCalendar.resolveDateCode auflöst — dort neue mitpflegen.
const DATE_KEYWORDS = {
    ASH_WEDNESDAY:  'Ash Wednesday',
    HOLY_WEDNESDAY: 'Holy Wednesday',
    HOLY_THURSDAY:  'Holy Thursday',
    GOOD_FRIDAY:    'Good Friday',
    HOLY_SATURDAY:  'Holy Saturday',
    EASTER_SUNDAY:  'Easter Sunday',
    THANKSGIVING:   'Thanksgiving',
    ANNUNCIATION:   'Annunciation',
};

const FILTERS = [
    { key: 'all',       label: 'All' },
    { key: 'recurring', label: 'Recurring' },
    { key: 'date',      label: 'Date-specific' },
    { key: 'meeting',   label: 'Meetings' },
    { key: 'inactive',  label: 'Inactive' },
];

const ICON_EDIT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
const ICON_DELETE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

const state = {
    run: 0,
    templates: [],
    types: [],
    filter: 'all',
    query: '',
};

const tplId = (t) => t.ServiceTemplatesID ?? t.id;

// Livestreamed exists from migration 169 (church-app: 114) on. Before that the db-proxy would drop the field,
// so the checkbox only shows once a template has the column. An empty list cannot tell, and
// there the checkbox shows: without the migration the app lets nobody but an admin in anyway.
const hasLivestreamColumn = () => {
    const list = state.templates || [];
    return !list.length || list.some(t => Object.prototype.hasOwnProperty.call(t, 'Livestreamed'));
};

/** tinyint(1) kommt als Boolean; null = nie gesetzt → Default des Generators. */
function flag(value, dflt) {
    if (value === null || value === undefined || value === '') return dflt;
    return value === true || value === 1 || value === '1' || value === 'true';
}

const isActive = (t) => flag(t.Active, false);
const modeOf = (t) => (t.Mode === 'date' ? 'date' : t.Mode === 'meeting' ? 'meeting' : 'recurring');

// „Custom date range" gibt es bewusst nicht: ServiceTemplates hat keine Spalten
// SeasonStart/SeasonEnd (db-proxy verwirft sie still) — die Auswahl wirkte wie „Year-round".
function getSeasons() {
    const start = configService.getNumber('school_year_start', 9);
    const end = configService.getNumber('school_year_end', 5);
    return [
        { value: 'year-round',  label: 'Year-round' },
        { value: 'school-year', label: `School year (${MONTH_ABBR[start]}–${MONTH_ABBR[end]})` },
        { value: 'lent',        label: 'Lent' },
        { value: 'advent',      label: 'Advent' },
    ];
}

function userError(message) {
    const err = new Error(message);
    err.userFacing = true;
    return err;
}

/** db-proxy-Write mit res.ok-Prüfung. Der fetch-interceptor pflegt danach den Cache. */
async function proxyWrite(method, id, fields) {
    const url = '/api/db-proxy.php?table=ServiceTemplates' + (id != null ? `&id=${encodeURIComponent(id)}` : '');
    let res;
    try {
        res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: fields ? JSON.stringify({ fields }) : undefined,
        });
    } catch {
        throw userError('Network error. Please try again.');
    }
    if (!res.ok) {
        if (res.status === 403) throw userError('Not allowed.');
        if (res.status === 429) throw userError('Too many requests. Please wait a minute and try again.');
        const verb = method === 'DELETE' ? 'delete' : 'save';
        throw userError(`Could not ${verb} the recurring service (HTTP ${res.status}).`);
    }
    return res.json().catch(() => ({}));
}

// ============================================================
// DATE CODE — Prüfen, Anzeigen, nächste Termine
// ============================================================

/**
 * Eingabe → gespeicherter DateCode. Akzeptiert US "12/25", das Speicherformat "25.12."
 * und Schlüsselwörter (auch klein / mit Leerzeichen: "ash wednesday").
 * @returns {{ code: string|null, error: string|null }}
 */
function normalizeDateCode(input) {
    const raw = String(input || '').trim();
    if (!raw) return { code: null, error: 'Date code is required.' };

    const keyword = raw.toUpperCase().replace(/[\s-]+/g, '_');
    if (DATE_KEYWORDS[keyword]) return { code: keyword, error: null };

    let day, month;
    const m = /^(\d{1,2})\/(\d{1,2})$/.exec(raw);            // US: MM/DD
    if (m) { month = +m[1]; day = +m[2]; }
    const dm = /^(\d{1,2})\.(\d{1,2})\.?$/.exec(raw);         // Speicherformat: DD.MM.
    if (dm) { day = +dm[1]; month = +dm[2]; }

    if (day === undefined) {
        return { code: null, error: 'Unknown date code. Use MM/DD (e.g. 12/25) or a keyword such as ASH_WEDNESDAY.' };
    }
    // 2024 = Schaltjahr → 02/29 bleibt erlaubt
    if (month < 1 || month > 12 || !isDay(`2024-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)) {
        return { code: null, error: 'That date does not exist.' };
    }
    return { code: `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.`, error: null };
}

/** Gespeicherter DateCode → lesbare US-Form ("Dec 25", "Ash Wednesday"). */
function humanDateCode(code) {
    const c = String(code || '').trim();
    if (!c) return '';
    if (DATE_KEYWORDS[c.toUpperCase()]) return DATE_KEYWORDS[c.toUpperCase()];
    const m = /^(\d{2})\.(\d{2})\.$/.exec(c);
    if (m && MONTH_ABBR[+m[2]]) return `${MONTH_ABBR[+m[2]]} ${+m[1]}`;
    return c;
}

/**
 * Die nächsten `count` Termine, die der PlanGenerator für diese Vorlage erzeugen würde
 * (ohne Dubletten-Prüfung gegen bestehende Dienste und ohne SchoolMassRule-Wochenlogik).
 */
function nextDates(tpl, count = 3) {
    const today = parishToday();
    const out = [];

    if (modeOf(tpl) === 'meeting') return meetingDates(tpl, today, addDays(today, 400)).slice(0, count);

    if (modeOf(tpl) === 'date') {
        const code = String(tpl.DateCode || '').trim();
        if (!code) return out;
        const startYear = +today.slice(0, 4);
        for (let y = startYear; y < startYear + 8 && out.length < count; y++) {
            const iso = LiturgicalCalendar.resolveDateCode(code, y);
            if (!iso || !isDay(iso) || iso < today) continue;
            // Generator-Regel: feste Daten am Wochenende entfallen (außer Weihnachten)
            if (flag(tpl.SkipWeekend, true) && code.includes('.')) {
                const dow = weekdayOf(iso);
                const isChristmas = code.includes('24.12') || code.includes('25.12');
                if ((dow === 0 || dow === 6) && !isChristmas) continue;
                // … und die Vorabendmesse (Ordo offset > 0) entfaellt, wenn ihr Festtag aufs Wochenende faellt
                const vigilOffset = Number(tpl.OrdoOffset) || 0;
                if (vigilOffset > 0 && !isChristmas) {
                    const feastDow = weekdayOf(addDays(iso, vigilOffset));
                    if (feastDow === 0 || feastDow === 6) continue;
                }
            }
            out.push(iso);
        }
        return out;
    }

    const dow = Number(tpl.DayOfWeek);
    if (tpl.DayOfWeek === null || tpl.DayOfWeek === undefined || tpl.DayOfWeek === '' || !(dow >= 0 && dow <= 6)) return out;
    let iso = addDays(today, (dow - weekdayOf(today) + 7) % 7);
    for (let i = 0; i < 120 && out.length < count; i++, iso = addDays(iso, 7)) {
        const year = +iso.slice(0, 4);
        const month = +iso.slice(5, 7);
        if (!PlanGenerator.isInTemplateSeason(iso, tpl, year, month)) continue;
        // Ausnahmen wie im Generator (PlanGenerator.generate)
        const feast = LiturgicalCalendar.getFeastCodeForDate(iso);
        if (Number(tpl.ServiceType) === 14 && feast === 'GOOD_FRIDAY') continue;
        if (flag(tpl.SkipChristmasBreak, false) && PlanGenerator.inChristmasBreak(iso)) continue;
        if (Number(tpl.ServiceType) === 1 && feast === 'HOLY_SATURDAY') continue;
        out.push(iso);
    }
    return out;
}

function formatNext(iso) {
    return `${formatUsDate(iso)} (${DAY_NAMES[weekdayOf(iso)].slice(0, 3)})`;
}

/**
 * Liturgische Sortierung für datumsbezogene Vorlagen:
 * Thanksgiving → Advent/Weihnachten → Jan/Feb → Fastenzeit/Karwoche → Ostern → Jahreskreis.
 */
function getLiturgicalOrder(item) {
    const code = (item.DateCode || '').toUpperCase();
    if (code.includes('THANKSGIVING')) return 90;
    const fixed = code.match(/^(\d{2})\.(\d{2})\./);
    if (fixed) {
        const day = +fixed[1];
        const month = +fixed[2];
        if (month === 12) return 110 + day;
        if (month === 1) return 150 + day;
        if (month === 2) return 180 + day;
        if (month >= 3 && month <= 5) return 300 + (month - 3) * 30 + day;
        return 400 + month * 31 + day;
    }
    if (code.includes('ASH_WEDNESDAY')) return 200;
    if (code.includes('ANNUNCIATION')) return 225;
    if (code.includes('HOLY_WEDNESDAY')) return 250;
    if (code.includes('HOLY_THURSDAY')) return 251;
    if (code.includes('GOOD_FRIDAY')) return 252;
    if (code.includes('HOLY_SATURDAY')) return 253;
    if (code.includes('EASTER_SUNDAY')) return 260;
    return 999;
}

function sortTemplates(list) {
    return [...list].sort((a, b) => {
        const order = { recurring: 0, meeting: 1, date: 2 };
        const modeA = order[modeOf(a)];
        const modeB = order[modeOf(b)];
        if (modeA !== modeB) return modeA - modeB;
        if (modeA !== 2) {
            const dayDiff = (Number(a.DayOfWeek) || 0) - (Number(b.DayOfWeek) || 0);
            if (dayDiff !== 0) return dayDiff;
            return (a.Time || '').localeCompare(b.Time || '');
        }
        return getLiturgicalOrder(a) - getLiturgicalOrder(b) || (a.Time || '').localeCompare(b.Time || '');
    });
}

// ============================================================
// INIT
// ============================================================

export async function initServiceTemplates(panel) {
    const run = ++state.run;
    state.query = '';

    panel.innerHTML = `
        <div class="settings-page stp-page">
            <header class="settings-page-head">
                <h2>Recurring Services</h2>
                <p class="settings-page-desc">Templates the plan generator uses to create services: weekly services and fixed feast days. Recurring meetings go straight into Services. Inactive templates are skipped.</p>
            </header>
            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <div class="field-group">
                            <label for="stpSearch">Search</label>
                            <input type="search" id="stpSearch" class="field-input stp-search" placeholder="Name, feast, date…" autocomplete="off">
                        </div>
                    </div>
                    <div class="toolbar-group">
                        <button type="button" class="btn btn-secondary" data-action="add-meeting">${ICON_PLUS} Add Recurring Meeting</button>
                        <button type="button" class="btn btn-primary" data-action="add">${ICON_PLUS} Add Recurring Service</button>
                    </div>
                </div>
            </div>
            <div class="filter-bar">
                <div class="filter-group stp-filters" role="group" aria-label="Filter"></div>
            </div>
            <div class="settings-table-wrap">
                <table class="data-table stp-table">
                    <thead>
                        <tr>
                            <th class="stp-col-active">Active</th>
                            <th>Name</th>
                            <th>Mode</th>
                            <th>When</th>
                            <th>Time</th>
                            <th>Type</th>
                            <th>Next</th>
                            <th class="stp-col-actions"><span class="stp-sr">Actions</span></th>
                        </tr>
                    </thead>
                    <tbody><tr><td colspan="8" class="settings-loading">Loading recurring services…</td></tr></tbody>
                </table>
            </div>
            <p class="stp-foot" aria-live="polite"></p>
        </div>`;

    const root = panel.querySelector('.stp-page');
    bindPage(root);

    const [templates, types] = await Promise.all([
        dataService.load('ServiceTemplates'),
        dataService.load('ServiceTypes'),
    ]);
    if (run !== state.run || !root.isConnected) return;
    state.templates = templates || [];
    state.types = types || [];
    renderAll(root);
}

// ============================================================
// RENDER
// ============================================================

function bindPage(root) {
    root.querySelector('#stpSearch').addEventListener('input', (e) => {
        state.query = e.target.value.trim().toLowerCase();
        renderAll(root);
    });

    root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn || btn.disabled) return;
        const item = state.templates.find(t => String(tplId(t)) === btn.dataset.id);
        switch (btn.dataset.action) {
            case 'add': openForm(null, root); break;
            case 'add-meeting': openForm(null, root, 'meeting'); break;
            case 'edit': if (item) openForm(item, root); break;
            case 'delete': if (item) deleteTemplate(item, root); break;
            case 'filter':
                state.filter = btn.dataset.filter;
                renderAll(root);
                break;
        }
    });

    root.addEventListener('change', (e) => {
        const cb = e.target.closest('[data-action="toggle"]');
        if (cb) toggleActive(cb, root);
    });
}

function matchesFilter(t, filter) {
    if (filter === 'inactive') return !isActive(t);
    if (filter === 'recurring') return modeOf(t) === 'recurring';
    if (filter === 'date') return modeOf(t) === 'date';
    if (filter === 'meeting') return modeOf(t) === 'meeting';
    return true;
}

function typeName(id) {
    if (id === null || id === undefined || id === '') return '—';
    const t = state.types.find(x => Number(x.ServiceTypesID ?? x.id) === Number(id));
    return t?.Service || `Type ${id}`;
}

function renderAll(root) {
    const q = state.query;
    const searched = state.templates.filter(t => !q || [t.Name, t.Feast, t.DateCode, humanDateCode(t.DateCode), typeName(t.ServiceType)]
        .some(v => String(v || '').toLowerCase().includes(q)));

    const filtersEl = root.querySelector('.stp-filters');
    filtersEl.innerHTML = FILTERS.map(f => {
        const n = searched.filter(t => matchesFilter(t, f.key)).length;
        const active = state.filter === f.key;
        return `<button type="button" class="filter-btn${active ? ' active' : ''}" data-action="filter" data-filter="${f.key}" aria-pressed="${active}">${f.label} <span class="stp-count">${n}</span></button>`;
    }).join('');

    const rows = sortTemplates(searched.filter(t => matchesFilter(t, state.filter)));
    const tbody = root.querySelector('.stp-table tbody');
    tbody.innerHTML = rows.length
        ? rows.map(renderRow).join('')
        : `<tr><td colspan="8" class="settings-empty">${state.templates.length ? 'No recurring services match.' : 'No recurring services yet.'}</td></tr>`;

    root.querySelector('.stp-foot').textContent = `${rows.length} of ${state.templates.length} recurring services`;
}

function renderRow(t) {
    const id = tplId(t);
    const active = isActive(t);
    const mode = modeOf(t);
    const name = t.Name || '—';

    let when;
    if (mode === 'meeting') {
        const season = t.Season || 'year-round';
        const seasonLabel = getSeasons().find(s => s.value === season)?.label || season;
        const label = recurrenceLabel(t.Recurrence, t.DayOfWeek);
        when = `${label ? escapeHtml(label) : '<span class="ip-pill tint-red">No weekday</span>'}<span class="stp-sub">${escapeHtml(seasonLabel)}</span>`;
    } else if (mode === 'recurring') {
        const day = DAY_NAMES[Number(t.DayOfWeek)];
        const season = t.Season || 'year-round';
        const seasonLabel = getSeasons().find(s => s.value === season)?.label || season;
        const monthly = /^monthly-/.test(String(t.Recurrence || '')) ? recurrenceLabel(t.Recurrence, t.DayOfWeek) : '';
        when = `${monthly ? escapeHtml(monthly) : day ? `${day}s` : '<span class="ip-pill tint-red">No weekday</span>'}${flag(t.Standalone, false) ? ' <span class="stp-muted">· standalone</span>' : ''}<span class="stp-sub">${escapeHtml(seasonLabel)}${flag(t.SkipChristmasBreak, false) ? ' · no Christmas break' : ''}</span>`;
    } else {
        const { error } = normalizeDateCode(t.DateCode);
        when = error
            ? `<span class="ip-pill tint-red" title="${escapeHtml(error)}">Invalid: ${escapeHtml(t.DateCode || 'empty')}</span>`
            : `<span title="Date code: ${escapeHtml(t.DateCode)}">${escapeHtml(humanDateCode(t.DateCode))}</span>`;
    }

    const next = nextDates(t, 1)[0];
    const nextCell = !active
        ? '<span class="stp-muted" title="Inactive templates are not generated">—</span>'
        : next ? escapeHtml(formatNext(next)) : '<span class="stp-muted">None</span>';

    return `
        <tr class="${active ? '' : 'stp-inactive'}">
            <td class="stp-col-active">
                <label class="stp-switch">
                    <input type="checkbox" role="switch" data-action="toggle" data-id="${escapeHtml(id)}" ${active ? 'checked' : ''} aria-label="Active: ${escapeHtml(name)}">
                    <span class="stp-switch-track" aria-hidden="true"></span>
                </label>
            </td>
            <td class="stp-dim">
                <strong>${escapeHtml(name)}</strong>
                ${flag(t.WithChoir, false) ? `<span class="ip-pill tint-green stp-choir">Choir${t.WarmUpTime ? ` · warm-up ${escapeHtml(formatUsTime(t.WarmUpTime.slice(0, 5)))}` : ''}</span>` : ''}
                ${flag(t.Livestreamed, false) ? '<span class="ip-pill tint-slate stp-choir" title="For reporting purposes only">Livestreamed</span>' : ''}
                ${t.Feast ? `<span class="stp-sub">${escapeHtml(t.Feast)}</span>` : ''}
            </td>
            <td class="stp-dim"><span class="ip-pill ${{ recurring: 'tint-blue', meeting: 'tint-green', date: 'tint-amber' }[mode]}">${{ recurring: 'Weekly', meeting: 'Meeting', date: 'Date' }[mode]}</span></td>
            <td class="stp-dim">${when}</td>
            <td class="stp-dim stp-nowrap">${escapeHtml(formatUsTime((t.Time || '').slice(0, 5)))}</td>
            <td class="stp-dim">${mode === 'meeting' ? '<span class="stp-muted">Meeting</span>' : escapeHtml(typeName(t.ServiceType))}</td>
            <td class="stp-dim stp-nowrap">${nextCell}</td>
            <td class="stp-col-actions">
                <div class="stp-actions">
                    <button type="button" class="settings-icon-btn" data-action="edit" data-id="${escapeHtml(id)}" aria-label="Edit ${escapeHtml(name)}" title="Edit">${ICON_EDIT}</button>
                    <button type="button" class="settings-icon-btn is-delete" data-action="delete" data-id="${escapeHtml(id)}" aria-label="Delete ${escapeHtml(name)}" title="Delete">${ICON_DELETE}</button>
                </div>
            </td>
        </tr>`;
}

// ============================================================
// ACTIONS
// ============================================================

async function reloadFromCache(root) {
    state.templates = (await dataService.load('ServiceTemplates')) || [];
    if (root.isConnected) renderAll(root);
}

async function toggleActive(cb, root) {
    const newActive = cb.checked;
    cb.disabled = true;
    try {
        await proxyWrite('PUT', cb.dataset.id, { Active: newActive });
        const item = state.templates.find(t => String(tplId(t)) === cb.dataset.id);
        if (item && modeOf(item) === 'meeting') {
            const r = await syncMeetingTemplate({ ...item, Active: newActive }, { rebuild: true });
            notify.success(newActive ? `Recurring meeting activated · ${r.added} meetings in Services`
                : `Recurring meeting deactivated · ${r.removed} upcoming meetings removed`);
        } else {
            notify.success(newActive ? 'Recurring service activated' : 'Recurring service deactivated');
        }
    } catch (err) {
        cb.checked = !newActive;
        notify.error(err.message);
    } finally {
        cb.disabled = false;
    }
    await reloadFromCache(root);
}

async function deleteTemplate(item, root) {
    const meeting = modeOf(item) === 'meeting';
    const ok = await confirm({
        message: `Delete the recurring ${meeting ? 'meeting' : 'service'} "${item.Name || 'Untitled'}"?`,
        details: meeting
            ? 'Its upcoming meetings are removed from Services; past ones stay. To pause it instead, switch it to inactive.'
            : 'Services already created from it stay in the plan. To pause it instead, switch it to inactive.',
        danger: true,
    });
    if (!ok) return;
    try {
        if (meeting) await syncMeetingTemplate(item, { remove: true });
        await proxyWrite('DELETE', tplId(item));
    } catch (err) {
        notify.error(err.message);
        return;
    }
    notify.success('Recurring service deleted');
    await reloadFromCache(root);
}

// ============================================================
// FORM
// ============================================================

function openForm(item, root, newMode = 'recurring') {
    const isEdit = !!item;
    const mode = item ? modeOf(item) : newMode;
    const recurrence = item?.Recurrence || 'weekly';
    const season = item?.Season || 'year-round';
    const useOrdo = flag(item?.UseOrdo, true);
    // Neue Vorlagen starten aktiv; bestehende behalten ihren Wert.
    const active = isEdit ? isActive(item) : true;

    const typeOptions = state.types.map(t => {
        const id = t.ServiceTypesID ?? t.id;
        return `<option value="${escapeHtml(id)}"${Number(item?.ServiceType ?? 1) === Number(id) ? ' selected' : ''}>${escapeHtml(t.Service || `Type ${id}`)}</option>`;
    }).join('');
    const dayOptions = DAY_NAMES.map((n, i) =>
        `<option value="${i}"${Number(item?.DayOfWeek ?? 0) === i ? ' selected' : ''}>${n}</option>`).join('');
    const seasonOptions = getSeasons().map(s =>
        `<option value="${s.value}"${season === s.value ? ' selected' : ''}>${escapeHtml(s.label)}</option>`).join('');
    const recurrenceOptions = RECURRENCES.map(([v, label]) =>
        `<option value="${v}"${recurrence === v ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');
    const keywordOptions = Object.entries(DATE_KEYWORDS).map(([k, label]) =>
        `<option value="${k}">${escapeHtml(label)}</option>`).join('');

    const body = `
        <div class="stp-form${mode === 'meeting' ? ' is-meeting' : ''}">
            <div class="stp-form-grid">
                <div class="field-group stp-span-2">
                    <label for="stpName">Name *</label>
                    <input type="text" id="stpName" class="field-input" value="${escapeHtml(item?.Name || '')}" placeholder="${mode === 'meeting' ? 'e.g. Staff Meeting' : 'e.g. Saturday Vigil Mass'}" maxlength="255">
                </div>
                <div class="field-group">
                    <label for="stpActive">Status</label>
                    <label class="stp-switch stp-switch-labeled">
                        <input type="checkbox" role="switch" id="stpActive" ${active ? 'checked' : ''}>
                        <span class="stp-switch-track" aria-hidden="true"></span>
                        <span class="stp-switch-text">Active</span>
                    </label>
                </div>
                <div class="field-group">
                    <label for="stpMode">Mode *</label>
                    <select id="stpMode" class="field-select">
                        <option value="recurring"${mode === 'recurring' ? ' selected' : ''}>Weekly</option>
                        <option value="date"${mode === 'date' ? ' selected' : ''}>Date-specific</option>
                        <option value="meeting"${mode === 'meeting' ? ' selected' : ''}>Meeting (Services)</option>
                    </select>
                </div>
            </div>

            <section class="stp-section" id="stpRecurring" ${mode !== 'date' ? '' : 'hidden'}>
                <div class="stp-form-grid stp-meeting-only">
                    <div class="field-group">
                        <label for="stpRecurrence">Repeats</label>
                        <select id="stpRecurrence" class="field-select">${recurrenceOptions}</select>
                    </div>
                    <div class="field-group">
                        <label for="stpStart">Starting</label>
                        <input type="text" id="stpStart" class="field-input">
                        <span class="stp-hint">First meeting. Empty = from today.</span>
                    </div>
                </div>
                <div class="stp-form-grid">
                    <div class="field-group">
                        <label for="stpDay">Day of week</label>
                        <select id="stpDay" class="field-select">${dayOptions}</select>
                    </div>
                    <div class="field-group">
                        <label for="stpSeason">Season</label>
                        <select id="stpSeason" class="field-select">${seasonOptions}</select>
                    </div>
                </div>
                <div class="stp-form-grid stp-svc-only">
                    <div class="field-group">
                        <label for="stpSvcRecurrence">Repeats</label>
                        <select id="stpSvcRecurrence" class="field-select">
                            ${[['weekly', 'Every week'], ['monthly-1', '1st of the month'], ['monthly-2', '2nd of the month'], ['monthly-3', '3rd of the month'],
                               ['monthly-4', '4th of the month'], ['monthly-last', 'Last of the month']]
                                .map(([v, l]) => `<option value="${v}"${(item?.Recurrence || 'weekly') === v ? ' selected' : ''}>${l}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <label class="checkbox-inline stp-svc-only">
                    <input type="checkbox" id="stpStandalone" ${flag(item?.Standalone, false) ? 'checked' : ''}>
                    Standalone Mass — not part of the weekend (e.g. French Mass on Saturday evening)
                </label>
                <label class="checkbox-inline stp-svc-only">
                    <input type="checkbox" id="stpSchoolRule" ${flag(item?.SchoolMassRule, false) ? 'checked' : ''}>
                    School Mass rule (at most one School Mass per week)
                </label>
                <label class="checkbox-inline stp-svc-only">
                    <input type="checkbox" id="stpSkipXmas" ${flag(item?.SkipChristmasBreak, false) ? 'checked' : ''}>
                    Skip the Christmas break (Dec 24 until Epiphany Sunday)
                </label>
            </section>

            <section class="stp-section" id="stpDate" ${mode === 'date' ? '' : 'hidden'}>
                <div class="stp-form-grid">
                    <div class="field-group stp-span-2">
                        <label for="stpDateCode">Date *</label>
                        <input type="text" id="stpDateCode" class="field-input" list="stpDateKeywords" autocomplete="off"
                               value="${escapeHtml(item?.DateCode ? (/^\d{2}\.\d{2}\.$/.test(item.DateCode) ? `${item.DateCode.slice(3, 5)}/${item.DateCode.slice(0, 2)}` : item.DateCode) : '')}"
                               placeholder="12/25 or ASH_WEDNESDAY" aria-describedby="stpDateHint">
                        <datalist id="stpDateKeywords">${keywordOptions}</datalist>
                        <span class="stp-hint" id="stpDateHint">A fixed date as MM/DD, or a movable feast: ${Object.keys(DATE_KEYWORDS).join(', ')}.</span>
                    </div>
                    <div class="field-group">
                        <label for="stpOrdo">Ordo override</label>
                        <input type="text" id="stpOrdo" class="field-input" value="${escapeHtml(item?.Ordo || '')}" placeholder="e.g. 08.05.">
                        <span class="stp-hint">Use the readings of this date (DD.MM.).</span>
                    </div>
                    <div class="field-group">
                        <label for="stpOrdoArray">Ordo array index</label>
                        <input type="number" id="stpOrdoArray" class="field-input" value="${escapeHtml(String(item?.OrdoArray ?? ''))}" min="1" placeholder="1">
                    </div>
                </div>
                <label class="checkbox-inline">
                    <input type="checkbox" id="stpSkipWeekend" ${flag(item?.SkipWeekend, true) ? 'checked' : ''}>
                    Skip fixed dates that fall on a weekend (except Christmas)
                </label>
            </section>

            <p class="stp-next" id="stpNext" aria-live="polite"></p>

            <div class="stp-form-grid stp-section">
                <div class="field-group">
                    <label for="stpTime">Time *</label>
                    <input type="text" id="stpTime" class="field-input">
                </div>
                <div class="field-group stp-meeting-only">
                    <label for="stpEndTime">Until (optional)</label>
                    <input type="text" id="stpEndTime" class="field-input">
                </div>
                <div class="field-group stp-svc-only">
                    <label for="stpType">Service type</label>
                    <select id="stpType" class="field-select">${typeOptions}</select>
                </div>
                <div class="field-group stp-svc-only">
                    <label for="stpOrganist">Default organist</label>
                    <select id="stpOrganist" class="field-select"><option value="">— None —</option></select>
                    <span class="stp-hint">Set on every service this template creates.</span>
                </div>
                <div class="field-group stp-svc-only">
                    <label for="stpWarmUp">Choir warm-up</label>
                    <input type="text" id="stpWarmUp" class="field-input">
                    <span class="stp-hint">Empty = the choir's usual warm-up time.</span>
                </div>
                <div class="field-group stp-span-2 stp-svc-only">
                    <label class="checkbox-inline">
                        <input type="checkbox" id="stpWithChoir" ${flag(item?.WithChoir, false) ? 'checked' : ''}>
                        With choir
                    </label>
                    <label class="checkbox-inline">
                        <input type="checkbox" id="stpUseOrdo" ${useOrdo ? 'checked' : ''}>
                        Load liturgical data (Ordo)
                    </label>
                    ${hasLivestreamColumn() ? `
                    <label class="checkbox-inline" title="For reporting purposes only">
                        <input type="checkbox" id="stpLivestreamed" ${flag(item?.Livestreamed, false) ? 'checked' : ''}>
                        Livestreamed <span class="stp-hint">For reporting purposes only (Insights → Licensing).</span>
                    </label>` : ''}
                </div>
                <div class="field-group stp-svc-only" id="stpOrdoOffsetGroup" ${useOrdo ? '' : 'hidden'}>
                    <label for="stpOrdoOffset">Ordo offset (days)</label>
                    <input type="number" id="stpOrdoOffset" class="field-input" value="${escapeHtml(String(item?.OrdoOffset ?? 0))}" min="-7" max="7">
                    <span class="stp-hint">+1 for a Saturday vigil (uses Sunday readings).</span>
                </div>
                <div class="field-group stp-span-2 stp-svc-only">
                    <label for="stpFeast">Default feast name</label>
                    <input type="text" id="stpFeast" class="field-input" value="${escapeHtml(item?.Feast || '')}" placeholder="e.g. Stations of the Cross">
                    <span class="stp-hint">Overrides the liturgical feast name. Leave empty to use the Ordo.</span>
                </div>
                <div class="field-group stp-span-2 stp-meeting-only" id="stpShare"></div>
                <div class="field-group stp-span-2">
                    <label for="stpNotes">Notes</label>
                    <input type="text" id="stpNotes" class="field-input" value="${escapeHtml(item?.Bemerkung || '')}" placeholder="${mode === 'meeting' ? 'Shown with each meeting in Services' : 'Default notes for created services'}">
                </div>
            </div>
        </div>`;

    let timeCtrl = null;
    let endTimeCtrl = null;
    let warmUpCtrl = null;
    let startCtrl = null;
    const noun = mode === 'meeting' ? 'Recurring Meeting' : 'Recurring Service';

    showModal(isEdit ? `Edit ${noun}` : `Add ${noun}`, body, async () => {
        const $ = (id) => document.getElementById(id);
        const modeVal = $('stpMode').value;
        const time = timeCtrl?.getValue() || null;

        const fields = {
            Name: $('stpName').value.trim(),
            Mode: modeVal,
            Active: $('stpActive').checked,
            Time: time ? `${time}:00` : null,
            ServiceType: Number($('stpType').value) || 1,
            WithChoir: $('stpWithChoir').checked,
            DefaultOrganistID: modeVal === 'meeting' ? null : (Number($('stpOrganist')?.value) || null),
            WarmUpTime: warmUpCtrl?.getValue() ? `${warmUpCtrl.getValue()}:00` : null,
            UseOrdo: $('stpUseOrdo').checked,
            OrdoOffset: Number($('stpOrdoOffset').value) || 0,
            Feast: $('stpFeast').value.trim() || null,
            Bemerkung: $('stpNotes').value.trim() || null,
        };
        // A meeting is never livestreamed, whatever the hidden checkbox still holds.
        if (hasLivestreamColumn()) fields.Livestreamed = modeVal !== 'meeting' && $('stpLivestreamed').checked;

        if (!fields.Name) { notify.error('Name is required'); $('stpName').focus(); return false; }
        if (!fields.Time) { notify.error('Enter a valid time'); $('stpTime').focus(); return false; }

        if (modeVal === 'meeting') {
            const day = Number($('stpDay').value);
            const rec = $('stpRecurrence').value;
            // „Alle 2 Wochen" braucht einen festen ersten Termin — sonst wandert der Rhythmus mit „heute"
            const start = startCtrl?.getValue() || (rec === 'biweekly' ? firstWeekday(parishToday(), day) : null);
            // Wer die Serie sieht (Ersteller + „Shared with"), gilt fuer alle ihre Termine
            fields.MeetingEndTime = endTimeCtrl?.getValue() || null;   // Ende, z. B. 11:30
            if (fields.MeetingEndTime && fields.MeetingEndTime <= fields.Time) { notify.error('The end time must be after the start time'); $('stpEndTime').focus(); return false; }
            fields.MeetingSharedWith = $('stpShare') ? readSharePicker($('stpShare')) : (item?.MeetingSharedWith ?? null);
            if (!item?.MeetingOwner) fields.MeetingOwner = Number(authService.getUser()?.id) || null;
            Object.assign(fields, {
                DayOfWeek: day, Season: $('stpSeason').value, Recurrence: rec, StartDate: start,
                ServiceType: null, WithChoir: false, WarmUpTime: null, UseOrdo: false, OrdoOffset: 0, Feast: null,
                SchoolMassRule: null, DateCode: null, Ordo: null, OrdoArray: null, SkipWeekend: null,
            });
        } else if (modeVal === 'recurring') {
            Object.assign(fields, {
                DayOfWeek: Number($('stpDay').value),
                Season: $('stpSeason').value,
                SchoolMassRule: $('stpSchoolRule').checked,
                SkipChristmasBreak: $('stpSkipXmas').checked,
                Recurrence: $('stpSvcRecurrence').value || 'weekly',
                Standalone: $('stpStandalone').checked ? 1 : 0,
                DateCode: null, Ordo: null, OrdoArray: null, SkipWeekend: null,
            });
        } else {
            const { code, error } = normalizeDateCode($('stpDateCode').value);
            if (error) { notify.error(error); $('stpDateCode').focus(); return false; }
            Object.assign(fields, {
                DateCode: code,
                Ordo: $('stpOrdo').value.trim() || null,
                OrdoArray: Number($('stpOrdoArray').value) || null,
                SkipWeekend: $('stpSkipWeekend').checked,
                DayOfWeek: null, Season: null, SchoolMassRule: null,
            });
        }

        const saved = await proxyWrite(isEdit ? 'PUT' : 'POST', isEdit ? tplId(item) : null, fields);
        const id = isEdit ? tplId(item) : (saved.id ?? saved.data?.id);
        if (modeVal === 'meeting' || (isEdit && modeOf(item) === 'meeting')) {
            // Termine im Year Calendar nachziehen (Modus weg von Meeting → kuenftige Termine entfernen)
            try {
                const r = await syncMeetingTemplate({ ...fields, id }, { rebuild: true });
                notify.success(modeVal === 'meeting'
                    ? `Recurring meeting ${isEdit ? 'updated' : 'created'} · ${r.added ? `${r.added} new` : 'no new'} meetings in Services${r.removed ? `, ${r.removed} removed` : ''}`
                    : `Recurring service updated · ${r.removed} upcoming meetings removed from Services`);
            } catch (err) {
                notify.warning(`Saved, but the meetings could not be updated: ${err.message}`);
            }
        } else {
            notify.success(isEdit ? 'Recurring service updated' : 'Recurring service created');
        }
        await reloadFromCache(root);
    }, { wide: true, saveLabel: isEdit ? 'Save' : 'Create' });

    // showModal hat den Inhalt synchron eingesetzt → Listener direkt binden.
    const form = document.querySelector('.stp-form');
    if (!form) return;
    const $ = (id) => document.getElementById(id);

    timeCtrl = attachUsTimeInput($('stpTime'), { initial: (item?.Time || '').slice(0, 5) });
    endTimeCtrl = $('stpEndTime') ? attachUsTimeInput($('stpEndTime'), { initial: (item?.MeetingEndTime || '').slice(0, 5) }) : null;
    // Organisten (Benutzer mit Rolle Organist, aktiv) fuer den Standard-Organisten der Vorlage
    dataService.load('Benutzer').then(users => {
        const sel = $('stpOrganist');
        if (!sel) return;
        const cur = String(item?.DefaultOrganistID || '');
        const list = (users || []).map(u => u.fields ? { ...u.fields, id: u.id } : u)
            .filter(u => (Number(u.Organist) === 1 || u.Organist === true) && (u.Aktiv == null || Number(u.Aktiv) === 1))
            .map(u => ({ id: String(u.id ?? u.BenutzerID), name: `${u.Vorname || ''} ${u.Nachname || ''}`.trim() }))
            .sort((a, b) => a.name.localeCompare(b.name));
        // eine inzwischen inaktive Vorgabe trotzdem anzeigen
        if (cur && !list.some(o => o.id === cur)) list.push({ id: cur, name: `#${cur} (inactive)` });
        sel.insertAdjacentHTML('beforeend', list.map(o => `<option value="${escapeHtml(o.id)}"${o.id === cur ? ' selected' : ''}>${escapeHtml(o.name)}</option>`).join(''));
    }).catch(() => {});
    // „Shared with" der Meeting-Serie (nachgeladen: Personen + Chorgruppen)
    loadShareOptions().then(opts => {
        const box = $('stpShare');
        if (box) renderSharePicker(box, opts, item?.MeetingSharedWith || '', {
            meId: String(item?.MeetingOwner ?? authService.getUser()?.id ?? ''),
            hint: 'Only the creator and the people and groups selected here see these meetings — in Services and in their calendar feed.',
        });
    }).catch(() => {});
    warmUpCtrl = attachUsTimeInput($('stpWarmUp'), { initial: (item?.WarmUpTime || '').slice(0, 5) });
    startCtrl = attachUsDateInput($('stpStart'), { initial: String(item?.StartDate || '').slice(0, 10) });

    /** Vorschau aus dem aktuellen Formularstand — dieselbe Logik wie in der Tabelle. */
    function updateNext() {
        const out = $('stpNext');
        if (!out) return;
        const modeVal = $('stpMode').value;
        const draft = { Mode: modeVal, ServiceType: Number($('stpType').value) || 1 };
        if (modeVal === 'date') {
            const { code, error } = normalizeDateCode($('stpDateCode').value);
            if (error) {
                out.textContent = error;
                out.classList.add('is-error');
                return;
            }
            Object.assign(draft, { DateCode: code, SkipWeekend: $('stpSkipWeekend').checked });
        } else {
            Object.assign(draft, {
                DayOfWeek: Number($('stpDay').value),
                Season: $('stpSeason').value,
                SkipChristmasBreak: $('stpSkipXmas').checked,
            });
            if (modeVal === 'meeting') {
                Object.assign(draft, { Recurrence: $('stpRecurrence').value, StartDate: startCtrl?.getValue() || null });
            }
        }
        const dates = nextDates(draft, 3);
        out.classList.remove('is-error');
        const prefix = modeVal === 'date' ? `${humanDateCode(draft.DateCode)} · ` : '';
        out.textContent = dates.length
            ? `${prefix}Next dates: ${dates.map(formatNext).join(', ')}`
            : `${prefix}No upcoming dates.`;
    }

    $('stpMode').addEventListener('change', () => {
        const modeVal = $('stpMode').value;
        $('stpRecurring').hidden = modeVal === 'date';
        $('stpDate').hidden = modeVal !== 'date';
        form.classList.toggle('is-meeting', modeVal === 'meeting');
        updateNext();
    });
    $('stpRecurrence').addEventListener('change', updateNext);
    $('stpStart').addEventListener('change', updateNext);
    $('stpStart').addEventListener('input', updateNext);
    $('stpSeason').addEventListener('change', updateNext);
    $('stpUseOrdo').addEventListener('change', () => {
        $('stpOrdoOffsetGroup').hidden = !$('stpUseOrdo').checked;
    });
    $('stpDateCode').addEventListener('input', updateNext);
    ['stpDay', 'stpSkipWeekend', 'stpType', 'stpSkipXmas'].forEach(id => $(id).addEventListener('change', updateNext));

    updateNext();
}
