/**
 * /modules/Settings/Insights/Insights.js
 * Insights — Auswertungen für Admins: Reports · Repertoire · Licensing · AI Usage.
 *
 * Lebenszyklus: app.js setzt bei JEDEM Besuch frisches Markup (Insights.php) ein und ruft init()
 * erneut auf; die Modul-Instanz (und damit `state`) bleibt erhalten. init() rendert deshalb immer
 * aus dem State neu. Ein gemeinsamer Zeitraum (Toolbar) gilt für Reports, Repertoire und AI Usage.
 * Licensing arbeitet wochenweise und hat einen eigenen Wochenwähler.
 *
 * Ansichten: InsightsReports.js, InsightsRepertoire.js, InsightsLicensing.js, InsightsAiUsage.js — jede exportiert
 * render(ctx) mit ctx = { host, period, isCurrent() }.
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { academicYear, academicYearStarting } from '/src/core/academic-year.js';
import { parishToday, addDays, addYears } from '/src/core/parish-time.js';
import { attachUsDateInput, formatUsDate } from '/src/core/us-datetime.js';
import { destroyAllCharts } from '/modules/Settings/Insights/InsightsShared.js';
import { router } from '/src/core/router.js';
import { help } from '/src/core/help-tab.js';

const VIEWS = {
    reports:    () => import('/modules/Settings/Insights/InsightsReports.js'),
    repertoire: () => import('/modules/Settings/Insights/InsightsRepertoire.js'),
    licensing:  () => import('/modules/Settings/Insights/InsightsLicensing.js'),
    aiusage:    () => import('/modules/Settings/Insights/InsightsAiUsage.js'),
};

const WEEKLY_VIEWS = new Set(['licensing']);

// Modulweiter State — überlebt Tab-Wechsel
const state = {
    view: 'reports',
    preset: 'season',
    custom: { since: null, until: null },
};

// Laufnummer: jede neue Darstellung macht ältere (noch ladende) ungültig
let renderSeq = 0;
let fromCtrl = null;
let toCtrl = null;

const PRESET_PARAM = 'period';
const LINKABLE_PRESETS = ['season', 'lastseason', '12m', 'all'];

export default async function init(route) {
    const root = document.getElementById('insights-module');
    if (!root) return;

    readRoute(route);
    bindToolbar(root);
    syncToolbar(root);
    await renderView(root);
}

/** Back/Forward or a pasted link while Insights is open (app.js). */
export function applyRoute(route) {
    const root = document.getElementById('insights-module');
    if (!root) return;
    readRoute(route);
    syncToolbar(root);
    return renderView(root);
}

/* Link: #/Insights/<view>?period=<preset>, a custom range as ?period=custom&from=…&to=… (ISO).
   Parts the link leaves out keep the state from the last visit. */
function readRoute(route) {
    const view = route?.path?.[0];
    if (Object.prototype.hasOwnProperty.call(VIEWS, view)) state.view = view;

    const { [PRESET_PARAM]: preset, from, to } = route?.params || {};
    const isIso = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    if (preset === 'custom') {
        if (isIso(from) || isIso(to)) {
            state.preset = 'custom';
            state.custom = { since: isIso(from) ? from : null, until: isIso(to) ? to : null };
        }
    } else if (LINKABLE_PRESETS.includes(preset)) {
        state.preset = preset;
    }
}

function writeRoute() {
    help.setView('Insights', state.view);
    const custom = state.preset === 'custom';
    router.setPath('Insights', [state.view], {
        [PRESET_PARAM]: state.preset,
        from: custom ? state.custom.since : null,
        to: custom ? state.custom.until : null,
    });
}

// ============================================================
// ZEITRAUM
// ============================================================

/** Saison (1. Juli – 30. Juni, academic-year.js) mit Startjahr y: { since, until, label }. */
function season(y) {
    const { since, until, label } = academicYearStarting(y);
    return { since, until, label: `Season ${label}` };
}

/** Zeitraum aus dem State: { preset, since, until, label } — since/until als ISO oder null. */
function currentPeriod() {
    // Heute und die laufende Saison nach dem Kalender der Pfarrei
    const today = parishToday();
    const seasonYear = academicYear(today).startYear;
    switch (state.preset) {
        case 'season':
            return { preset: 'season', ...season(seasonYear) };
        case 'lastseason':
            return { preset: 'lastseason', ...season(seasonYear - 1) };
        case '12m': {
            const since = addDays(addYears(today, -1), 1);
            return { preset: '12m', since, until: today, label: 'Last 12 months' };
        }
        case 'custom':
            return { preset: 'custom', since: state.custom.since, until: state.custom.until, label: 'Custom range' };
        default:
            return { preset: 'all', since: null, until: null, label: 'All time' };
    }
}

function rangeText(p) {
    if (p.since && p.until) return `${formatUsDate(p.since)} – ${formatUsDate(p.until)}`;
    if (p.since) return `Since ${formatUsDate(p.since)}`;
    if (p.until) return `Until ${formatUsDate(p.until)}`;
    return 'All available data';
}

// ============================================================
// TOOLBAR
// ============================================================

function bindToolbar(root) {
    root.querySelector('.insights-subnav')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.insights-subtab');
        if (!btn || btn.dataset.view === state.view || !VIEWS[btn.dataset.view]) return;
        state.view = btn.dataset.view;
        syncToolbar(root);
        renderView(root);
    });

    root.querySelector('.insights-periods')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.filter-btn');
        if (!btn) return;
        const preset = btn.dataset.period;
        if (preset === 'custom') {
            // Eigener Zeitraum: erst mit „Apply" übernehmen; Felder mit dem aktuellen Zeitraum vorbelegen
            const p = currentPeriod();
            state.preset = 'custom';
            if (!state.custom.since && !state.custom.until) state.custom = { since: p.since, until: p.until };
            syncToolbar(root);
            root.querySelector('#insightsFrom')?.focus();
            return;
        }
        if (preset === state.preset) return;
        state.preset = preset;
        syncToolbar(root);
        renderView(root);
    });

    fromCtrl = attachUsDateInput(root.querySelector('#insightsFrom'), { showPreview: false });
    toCtrl = attachUsDateInput(root.querySelector('#insightsTo'), { showPreview: false });

    const apply = () => {
        const rawFrom = root.querySelector('#insightsFrom')?.value.trim();
        const rawTo = root.querySelector('#insightsTo')?.value.trim();
        const since = fromCtrl?.getValue() || null;
        const until = toCtrl?.getValue() || null;
        if ((rawFrom && !since) || (rawTo && !until)) {
            notify.error('Please enter dates as MM/DD/YYYY.');
            return;
        }
        if (since && until && since > until) {
            notify.error('The start date must be before the end date.');
            return;
        }
        state.preset = 'custom';
        state.custom = { since, until };
        syncToolbar(root);
        renderView(root);
    };
    root.querySelector('#insightsApplyRange')?.addEventListener('click', apply);
    root.querySelector('#insightsCustomRange')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); apply(); }
    });
}

function syncToolbar(root) {
    root.querySelectorAll('.insights-subtab').forEach(btn => {
        const active = btn.dataset.view === state.view;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    root.querySelectorAll('.insights-periods .filter-btn').forEach(btn => {
        const active = btn.dataset.period === state.preset;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Licensing has its own week picker: the shared period does not apply there.
    const periodCard = root.querySelector('.toolbar-card');
    if (periodCard) periodCard.hidden = WEEKLY_VIEWS.has(state.view);

    const custom = root.querySelector('#insightsCustomRange');
    if (custom) custom.hidden = state.preset !== 'custom';
    if (state.preset === 'custom') {
        fromCtrl?.setValue(state.custom.since);
        toCtrl?.setValue(state.custom.until);
    }

    const label = root.querySelector('#insightsRangeLabel');
    if (label) label.textContent = rangeText(currentPeriod());
}

// ============================================================
// ANSICHT
// ============================================================

async function renderView(root) {
    const seq = ++renderSeq;
    const host = root.querySelector('#insightsView');
    if (!host) return;

    writeRoute();
    destroyAllCharts();
    host.innerHTML = '<div class="insights-loading">Loading…</div>';

    const ctx = {
        host,
        period: currentPeriod(),
        // Veraltet, sobald eine neuere Darstellung startet oder das Markup ersetzt wurde
        isCurrent: () => seq === renderSeq && host.isConnected,
    };

    try {
        const mod = await VIEWS[state.view]();
        if (!ctx.isCurrent()) return;
        await mod.render(ctx);
    } catch (err) {
        logger.error('[Insights] Render failed:', err);
        if (!ctx.isCurrent()) return;
        host.innerHTML = `<div class="insights-error">Could not load this view: ${escapeHtml(err.message || 'Unknown error')}</div>`;
    }
}
