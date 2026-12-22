/**
 * /modules/Settings/Insights/InsightsRepertoire.js
 * Repertoire — Musik-Nutzung in Gottesdiensten (portiert aus modules/Settings/SettingsRepertoire.js).
 *
 * Alles folgt dem gewählten Zeitraum; Nutzung zählt nur bis heute (geplante Dienste nicht).
 * Listen: Most used · Not used in period (früher genutzt) · Never used. Titel öffnen das Werk
 * im Archiv-Detailfenster (openWorkDetailById aus ModalLayoutRenderer).
 *
 * Datenquelle: /api/repertoire-stats.php?action=overview&since&until&category
 * Tracking-Einstellungen: AppConfig repertoire_tracked_types, repertoire_tracked_slots
 */

import { escapeHtml } from '/src/core/utils.js';
import { parishToday } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { formatUsDate } from '/src/core/us-datetime.js';
import { kpiCard } from '/modules/Settings/Insights/InsightsShared.js';

// Ansichts-State — überlebt Tab-Wechsel
const ui = {
    listMode: 'top',      // 'top' | 'unused' | 'never'
    category: '',         // Category-ID als String, '' = alle Musik-Kategorien
    showConfig: false,
};

const LIST_MODES = [
    { key: 'top', label: 'Most used' },
    { key: 'unused', label: 'Not used in period' },
    { key: 'never', label: 'Never used' },
];

const fmtInt = n => Number(n || 0).toLocaleString('en-US');

// Eigene Laufnummer für Nachladen innerhalb der Ansicht (Kategorie-Wechsel, Speichern)
let loadSeq = 0;

export async function render(ctx) {
    const seq = ++loadSeq;
    const isCurrent = () => seq === loadSeq && ctx.isCurrent();
    const today = parishToday();
    const until = ctx.period.until && ctx.period.until < today ? ctx.period.until : today;
    const params = new URLSearchParams({ action: 'overview', until });
    if (ctx.period.since) params.set('since', ctx.period.since);
    if (ui.category) params.set('category', ui.category);

    const [res, serviceTypes] = await Promise.all([
        fetch(`/api/repertoire-stats.php?${params}`, { credentials: 'same-origin' }),
        dataService.load('ServiceTypes'),
    ]);
    if (!isCurrent()) return;
    if (!res.ok) throw new Error(httpMessage(res.status));
    const data = await res.json();
    if (!isCurrent()) return;

    // Unbekannte Kategorie (z. B. inzwischen gelöscht) → zurück auf „alle"
    if (ui.category && !(data.categories || []).some(c => String(c.id) === ui.category)) ui.category = '';

    const draw = () => {
        ctx.host.innerHTML = ui.showConfig ? renderConfig(data, serviceTypes || []) : renderOverview(data);
        const root = ctx.host.firstElementChild;
        if (!root) return;
        if (ui.showConfig) bindConfig(root, ctx, draw);
        else bindOverview(root, ctx, data, draw);
    };
    draw();
}

function httpMessage(status) {
    if (status === 403) return 'Not allowed';
    if (status === 429) return 'Too many requests — please try again in a minute';
    return `HTTP ${status}`;
}

// ============================================================
// ÜBERSICHT
// ============================================================

function renderOverview(data) {
    const s = data.summary || {};
    const pct = s.library_total ? Math.round((s.used_in_period / s.library_total) * 100) : 0;
    const catName = (data.categories || []).find(c => String(c.id) === ui.category)?.name || 'All music categories';

    return `
        <div class="insights-repertoire">
            <div class="insights-view-head">
                <div>
                    <h2>Repertoire</h2>
                    <p class="insights-desc">${fmtInt(s.services_counted)} services counted · ${fmtInt(s.total_selections)} selections in ${fmtInt(s.tracked_slots)} tracked music fields · usage up to ${escapeHtml(formatUsDate(data.until))}</p>
                </div>
                <div class="insights-view-actions">
                    <div class="field-group">
                        <label for="repCategory">Category</label>
                        <select id="repCategory" class="field-select">${categoryOptions(data)}</select>
                    </div>
                    <button type="button" class="btn btn-secondary" data-action="config">Tracking settings</button>
                </div>
            </div>

            ${data.empty_range ? '<p class="insights-hint">This period has not started yet — there is no usage to show.</p>' : ''}

            <div class="ip-summary-grid insights-summary">
                ${kpiCard('Works in library', fmtInt(s.library_total), { tint: 'slate', sub: catName })}
                ${kpiCard('Used in period', fmtInt(s.used_in_period), { tint: 'green', sub: `${pct}% of library` })}
                ${kpiCard('Not used in period', fmtInt(s.not_used_in_period), { tint: 'amber' })}
                ${kpiCard('Never used', fmtInt(s.never_used), { tint: 'red', sub: `up to ${formatUsDate(data.until)}` })}
            </div>

            <section class="insights-card">
                <h3>Field Coverage</h3>
                <div class="insights-table-wrap">
                    <table class="data-table">
                        <thead><tr><th>Music field</th><th class="num">Selections</th><th class="num">Distinct works</th><th>Last used</th></tr></thead>
                        <tbody>${(data.slots || []).map(slotRow).join('')}</tbody>
                    </table>
                </div>
            </section>

            <section class="insights-card">
                <div class="insights-card-head">
                    <h3>Works</h3>
                    <div class="filter-group" role="group" aria-label="List">
                        ${LIST_MODES.map(m => `<button type="button" class="filter-btn${ui.listMode === m.key ? ' active' : ''}" data-mode="${m.key}" aria-pressed="${ui.listMode === m.key}">${m.label}</button>`).join('')}
                    </div>
                </div>
                ${listHint(ui.listMode)}
                <div class="insights-table-wrap">
                    <table class="data-table insights-works">
                        <thead><tr><th class="num">#</th><th>Title</th><th>Composer</th><th>Category</th><th class="num">Uses</th><th>Last used</th></tr></thead>
                        <tbody>${workRows(data)}</tbody>
                    </table>
                </div>
            </section>
        </div>
    `;
}

function categoryOptions(data) {
    const opts = [`<option value="">All music categories</option>`];
    for (const c of data.categories || []) {
        const id = String(c.id);
        opts.push(`<option value="${escapeHtml(id)}"${ui.category === id ? ' selected' : ''}>${escapeHtml(c.name)} (${fmtInt(c.works)})</option>`);
    }
    return opts.join('');
}

function slotRow(s) {
    return `<tr${s.used === 0 ? ' class="is-empty"' : ''}>
        <td>${escapeHtml(s.label)}</td>
        <td class="num">${fmtInt(s.used)}</td>
        <td class="num">${fmtInt(s.distinct)}</td>
        <td>${s.last_used ? escapeHtml(formatUsDate(s.last_used)) : '<span class="insights-muted">—</span>'}</td>
    </tr>`;
}

function listHint(mode) {
    const text = {
        top: 'Most frequently selected works in this period (top 100).',
        unused: 'Works used before, but not in this period — longest unused first (top 100). Uses = all time.',
        never: 'Works never selected in a tracked service up to the end of the period — newest archive entries first (100).',
    }[mode];
    return `<p class="insights-hint">${escapeHtml(text)}</p>`;
}

function workRows(data) {
    const list = data[ui.listMode] || [];
    if (!list.length) return '<tr><td colspan="6" class="insights-empty">No works for this filter.</td></tr>';
    return list.map((w, i) => `
        <tr>
            <td class="num insights-muted">${i + 1}</td>
            <td><button type="button" class="insights-link" data-open-work="${escapeHtml(String(w.id))}" title="Open in Archive">${escapeHtml(w.Title || 'Untitled')}</button></td>
            <td>${escapeHtml(w.Komponist || '—')}</td>
            <td>${w.Category ? `<span class="ip-pill tint-blue">${escapeHtml(w.Category)}</span>` : '—'}</td>
            <td class="num">${ui.listMode === 'never' ? '—' : fmtInt(w.uses)}</td>
            <td>${w.last_used ? escapeHtml(formatUsDate(w.last_used)) : '<span class="insights-muted">never</span>'}</td>
        </tr>`).join('');
}

function bindOverview(root, ctx, data, draw) {
    root.querySelector('#repCategory')?.addEventListener('change', (e) => {
        ui.category = e.target.value;
        rerender(ctx);
    });

    root.addEventListener('click', async (e) => {
        const modeBtn = e.target.closest('[data-mode]');
        if (modeBtn) {
            ui.listMode = modeBtn.dataset.mode;
            draw();
            return;
        }
        if (e.target.closest('[data-action="config"]')) {
            ui.showConfig = true;
            draw();
            return;
        }
        const openBtn = e.target.closest('[data-open-work]');
        if (openBtn) await openWork(openBtn);
    });
}

/** Werk im Archiv-Detailfenster öffnen (braucht Works + Category im Cache). */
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
        logger.error('[InsightsRepertoire] Open work failed:', err);
        notify.error('Could not open this work.');
    } finally {
        btn.disabled = false;
    }
}

/** Neu laden (Kategorie/Einstellungen geändert) — gleiche Ansicht, gleicher Zeitraum. */
async function rerender(ctx) {
    if (!ctx.isCurrent()) return;
    ctx.host.innerHTML = '<div class="insights-loading">Loading…</div>';
    try {
        await render(ctx);
    } catch (err) {
        logger.error('[InsightsRepertoire] Reload failed:', err);
        if (ctx.isCurrent()) ctx.host.innerHTML = `<div class="insights-error">Could not load this view: ${escapeHtml(err.message)}</div>`;
    }
}

// ============================================================
// TRACKING-EINSTELLUNGEN
// ============================================================

function renderConfig(data, serviceTypes) {
    const trackedTypes = new Set((data.config?.tracked_types || []).map(String));
    const trackedSlots = new Set(data.config?.tracked_slots || []);

    const typeBoxes = serviceTypes
        .slice()
        .sort((a, b) => Number(a.id) - Number(b.id))
        .map(t => {
            const id = String(t.id);
            return `
                <label class="checkbox-inline insights-check">
                    <input type="checkbox" class="rep-type-cb" value="${escapeHtml(id)}"${trackedTypes.has(id) ? ' checked' : ''}>
                    <span>${escapeHtml(t.Service || `Type ${id}`)} <span class="insights-muted">${escapeHtml(t.Category || '')}</span></span>
                </label>`;
        }).join('');

    const slotBoxes = (data.available_slots || []).map(s => `
        <label class="checkbox-inline insights-check">
            <input type="checkbox" class="rep-slot-cb" value="${escapeHtml(s.col)}"${trackedSlots.has(s.col) ? ' checked' : ''}>
            <span>${escapeHtml(s.label)}</span>
        </label>`).join('');

    return `
        <div class="insights-repertoire">
            <div class="insights-view-head">
                <div>
                    <h2>Tracking settings</h2>
                    <p class="insights-desc">Choose which service types and music fields count as repertoire use. Funerals and weddings are always excluded.</p>
                </div>
            </div>

            <section class="insights-card">
                <div class="insights-card-head">
                    <h3>Service types</h3>
                    <div class="filter-group">
                        <button type="button" class="filter-btn" data-bulk="type" data-on="1">All</button>
                        <button type="button" class="filter-btn" data-bulk="type" data-on="0">None</button>
                    </div>
                </div>
                <div class="insights-check-grid">${typeBoxes}</div>
            </section>

            <section class="insights-card">
                <div class="insights-card-head">
                    <h3>Music fields</h3>
                    <div class="filter-group">
                        <button type="button" class="filter-btn" data-bulk="slot" data-on="1">All</button>
                        <button type="button" class="filter-btn" data-bulk="slot" data-on="0">None</button>
                    </div>
                </div>
                <div class="insights-check-grid">${slotBoxes}</div>
            </section>

            <div class="insights-actions">
                <button type="button" class="btn btn-secondary" data-action="cancel">Cancel</button>
                <button type="button" class="btn btn-primary" data-action="save">Save</button>
            </div>
        </div>
    `;
}

function bindConfig(root, ctx, draw) {
    root.addEventListener('click', async (e) => {
        const bulk = e.target.closest('[data-bulk]');
        if (bulk) {
            const sel = bulk.dataset.bulk === 'type' ? '.rep-type-cb' : '.rep-slot-cb';
            root.querySelectorAll(sel).forEach(cb => { cb.checked = bulk.dataset.on === '1'; });
            return;
        }
        if (e.target.closest('[data-action="cancel"]')) {
            ui.showConfig = false;
            draw();
            return;
        }
        const saveBtn = e.target.closest('[data-action="save"]');
        if (!saveBtn || saveBtn.disabled) return;

        const types = [...root.querySelectorAll('.rep-type-cb:checked')].map(cb => cb.value);
        const slots = [...root.querySelectorAll('.rep-slot-cb:checked')].map(cb => cb.value);
        if (!types.length) { notify.error('Select at least one service type.'); return; }
        if (!slots.length) { notify.error('Select at least one music field.'); return; }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        try {
            const okTypes = await configService.set('repertoire_tracked_types', types.join(','));
            const okSlots = okTypes && await configService.set('repertoire_tracked_slots', slots.join(','));
            if (!okTypes || !okSlots) throw new Error('save failed');
            notify.success('Tracking settings saved.');
            ui.showConfig = false;
            await rerender(ctx);
        } catch (err) {
            logger.error('[InsightsRepertoire] Save failed:', err);
            notify.error('Could not save the tracking settings.');
            if (saveBtn.isConnected) {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Save';
            }
        }
    });
}
