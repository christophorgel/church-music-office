/**
 * /modules/Settings/Insights/InsightsAiUsage.js
 * AI Usage — jede KI-Einsatzstelle der App mit Nutzung + geschätzten Kosten im Zeitraum,
 * Monatstrend je Feature und optionales Monatsbudget (portiert aus modules/Settings/SettingsAiUsage.js).
 *
 * Daten: GET /api/ai-usage.php?since&until&months=12 (nur Admins)
 * Budget: AppConfig `ai_monthly_budget_usd` (leer/0 = kein Limit), Schreiben über configService.
 * Formate: en-US (Zahlen, US$), Datum MM/DD/YYYY.
 */

import { escapeHtml } from '/src/core/utils.js';
import { formatMonth, formatInstantUs } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { configService } from '/src/core/config-service.js';
import { notify } from '/src/core/notifications.js';
import { kpiCard, drawStackedBars, token } from '/modules/Settings/Insights/InsightsShared.js';

const AREAS = {
    ui:         { label: 'UI features', hint: 'Triggered by users in the app' },
    background: { label: 'Background and automation', hint: 'Automations and cron jobs' },
    cli:        { label: 'CLI and batch scripts', hint: 'Command-line scripts' },
    retired:    { label: 'Retired', hint: 'Endpoint removed — log data only' },
    other:      { label: 'Other (from log)', hint: 'Feature tags without a catalog entry' },
};

const TREND_SERIES = 6;           // Top-Features im Diagramm, Rest = „Other"
const BUDGET_WARN_RATIO = 0.8;    // ab 80 % Warnung

const fmtNum = n => Number(n || 0).toLocaleString('en-US');

function fmtTokens(n) {
    n = Number(n || 0);
    if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`;
    if (n >= 1_000) return `${Math.round(n / 1_000).toLocaleString('en-US')}k`;
    return String(n);
}

function fmtUsd(n) {
    n = Number(n || 0);
    if (n > 0 && n < 0.01) return '<$0.01';
    return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** DB-Zeitstempel 'YYYY-MM-DD HH:MM:SS' (_ai_log.ts, Uhr der DB) → '09/12/2026 2:15 PM' in der Zeitzone der Pfarrei. */
function fmtStamp(ts) {
    if (!ts) return '—';
    return formatInstantUs(ts) || String(ts);
}

const monthLabel = ym => formatMonth(ym.slice(0, 7), 'short');

let loadSeq = 0;

export async function render(ctx) {
    const seq = ++loadSeq;
    const isCurrent = () => seq === loadSeq && ctx.isCurrent();

    const params = new URLSearchParams({ months: '12' });
    if (ctx.period.since) params.set('since', ctx.period.since);
    if (ctx.period.until) params.set('until', ctx.period.until);

    const res = await fetch(`/api/ai-usage.php?${params}`, { credentials: 'same-origin' });
    if (!isCurrent()) return;
    if (!res.ok) {
        throw new Error(res.status === 403 ? 'Not allowed' : res.status === 429 ? 'Too many requests — please try again in a minute' : `HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!isCurrent()) return;

    ctx.host.innerHTML = renderPage(data);
    const root = ctx.host.firstElementChild;
    if (!root) return;
    bindBudget(root, ctx);

    const trend = buildTrend(data.monthly || {});
    if (trend.labels.length) {
        await drawStackedBars('ai-monthly', root.querySelector('#aiTrendChart'), trend.labels, trend.series, { valueFormat: fmtUsd });
    }
}

// ============================================================
// DARSTELLUNG
// ============================================================

function renderPage(data) {
    const features = data.features || [];
    const totals = data.totals || {};
    const activeCount = features.filter(f => (f.area === 'ui' || f.area === 'background' || f.area === 'cli')).length;
    const since = data.logged_since ? `Logging started ${fmtStamp(data.logged_since).split(' ')[0]}.` : 'No usage logged yet.';

    const groups = {};
    for (const f of features) {
        const area = AREAS[f.area] ? f.area : 'other';
        (groups[area] ||= []).push(f);
    }

    return `
        <div class="insights-ai">
            <div class="insights-view-head">
                <div>
                    <h2>AI Usage &amp; Costs</h2>
                    <p class="insights-desc">Every place the app uses Claude / AWS Bedrock, with usage and estimated cost for the selected period. ${escapeHtml(since)}</p>
                </div>
            </div>

            ${renderBudget(data.budget || {})}

            <div class="ip-summary-grid insights-summary">
                ${kpiCard('Active areas', fmtNum(activeCount), { tint: 'slate' })}
                ${kpiCard('Calls', fmtNum(totals.calls), { tint: 'blue' })}
                ${kpiCard('Tokens in / out', `${fmtTokens(totals.input_tokens)} / ${fmtTokens(totals.output_tokens)}`, { tint: 'purple' })}
                ${kpiCard('Estimated cost', fmtUsd(totals.cost_usd), { tint: 'green' })}
            </div>

            ${renderTrend(data.monthly || {})}

            <section class="insights-card">
                <h3>Models</h3>
                <div class="insights-model-grid">${(data.models || []).map(renderModel).join('')}</div>
            </section>

            ${Object.keys(AREAS).filter(a => groups[a]?.length).map(a => renderGroup(a, groups[a])).join('')}

            <p class="insights-hint">${escapeHtml(data.pricing_note || '')}</p>
        </div>
    `;
}

function renderBudget(b) {
    const monthText = b.month ? formatMonth(b.month.slice(0, 7), 'long') : 'This month';
    const limit = Number(b.limit_usd || 0);
    const cost = Number(b.month_cost_usd || 0);
    const ratio = limit > 0 ? cost / limit : 0;

    let status = '<span class="ip-pill tint-slate">No limit set</span>';
    if (limit > 0) {
        if (ratio >= 1) status = '<span class="ip-pill tint-red">Over budget</span>';
        else if (ratio >= BUDGET_WARN_RATIO) status = `<span class="ip-pill tint-amber">${Math.round(ratio * 100)}% of budget used</span>`;
        else status = `<span class="ip-pill tint-green">${Math.round(ratio * 100)}% of budget used</span>`;
    }

    return `
        <section class="insights-card insights-budget${limit > 0 && ratio >= 1 ? ' is-over' : limit > 0 && ratio >= BUDGET_WARN_RATIO ? ' is-warning' : ''}">
            <div class="insights-card-head">
                <h3>Monthly budget · ${escapeHtml(monthText)}</h3>
                ${status}
            </div>
            <div class="insights-budget-row">
                <div class="insights-budget-figures">
                    <span class="insights-budget-cost">${fmtUsd(cost)}</span>
                    <span class="insights-muted">${limit > 0 ? `of ${fmtUsd(limit)}` : 'spent this month'}</span>
                </div>
                <div class="insights-budget-edit">
                    <div class="field-group">
                        <label for="aiBudgetInput">Monthly limit (US$)</label>
                        <input id="aiBudgetInput" type="number" min="0" step="1" inputmode="decimal" class="field-input" value="${limit > 0 ? escapeHtml(String(limit)) : ''}" placeholder="No limit" />
                    </div>
                    <button type="button" class="btn btn-secondary" data-action="save-budget">Save</button>
                </div>
            </div>
            ${limit > 0 ? `<div class="ip-progress${ratio >= 1 ? ' over' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(ratio * 100))}"><div class="ip-progress-fill" style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></div></div>` : ''}
            <p class="insights-hint">Always the current calendar month, independent of the selected period. Leave empty to remove the limit.</p>
        </section>`;
}

function buildTrend(monthly) {
    const months = monthly.months || [];
    const feats = monthly.features || [];
    if (!months.length || !feats.length) return { labels: [], series: [], totals: [] };

    const top = feats.slice(0, TREND_SERIES);
    const rest = feats.slice(TREND_SERIES);
    const series = top.map(f => ({ label: f.name, data: f.cost.map(v => Math.round(v * 100) / 100) }));
    if (rest.length) {
        series.push({
            label: 'Other',
            data: months.map((_, i) => Math.round(rest.reduce((s, f) => s + (f.cost[i] || 0), 0) * 100) / 100),
            color: token('--slate') || undefined,
        });
    }
    const totals = months.map((ym, i) => ({
        ym,
        cost: feats.reduce((s, f) => s + (f.cost[i] || 0), 0),
        calls: feats.reduce((s, f) => s + (f.calls[i] || 0), 0),
    }));
    return { labels: months.map(monthLabel), series, totals };
}

function renderTrend(monthly) {
    const trend = buildTrend(monthly);
    if (!trend.labels.length) {
        return '<section class="insights-card"><h3>Monthly trend</h3><p class="insights-empty">No AI calls in this period.</p></section>';
    }
    return `
        <section class="insights-card">
            <h3>Monthly trend</h3>
            <div class="insights-chart"><canvas id="aiTrendChart" role="img" aria-label="Estimated AI cost per month by feature"></canvas></div>
            <div class="insights-table-wrap">
                <table class="data-table">
                    <thead><tr><th>Month</th><th class="num">Calls</th><th class="num">Estimated cost</th></tr></thead>
                    <tbody>${trend.totals.slice().reverse().map(t => `
                        <tr><td>${escapeHtml(monthLabel(t.ym))}</td><td class="num">${fmtNum(t.calls)}</td><td class="num">${fmtUsd(t.cost)}</td></tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </section>`;
}

function renderModel(m) {
    return `
        <div class="insights-model">
            <div class="insights-model-name">${escapeHtml(m.name)} <code>${escapeHtml(m.key)}</code></div>
            <p class="insights-muted">${escapeHtml(m.suited_for)}</p>
            <div class="insights-model-price">
                <span><strong>${fmtUsd(m.price_in)}</strong> / 1M input</span>
                <span><strong>${fmtUsd(m.price_out)}</strong> / 1M output</span>
            </div>
        </div>`;
}

function renderGroup(area, items) {
    const meta = AREAS[area];
    items = items.slice().sort((a, b) => (b.cost_usd || 0) - (a.cost_usd || 0) || (b.calls || 0) - (a.calls || 0));
    const groupCost = items.reduce((s, f) => s + (f.cost_usd || 0), 0);

    return `
        <section class="insights-card${area === 'retired' ? ' is-muted' : ''}">
            <div class="insights-card-head">
                <h3>${escapeHtml(meta.label)} <span class="insights-muted">· ${escapeHtml(meta.hint)}</span></h3>
                <span class="ip-pill tint-green">${fmtUsd(groupCost)}</span>
            </div>
            <div class="insights-table-wrap">
                <table class="data-table insights-ai-table">
                    <thead><tr><th>Feature</th><th>Model</th><th>Used by</th><th class="num">Calls</th><th class="num">Tokens in / out</th><th class="num">Cost</th><th>Last used</th></tr></thead>
                    <tbody>${items.map(f => `
                        <tr${f.calls ? '' : ' class="is-unused"'}>
                            <td>
                                <div class="insights-feature-name">${escapeHtml(f.name)} <code>${escapeHtml(f.key)}</code></div>
                                <div class="insights-muted">${escapeHtml(f.purpose || '')}</div>
                            </td>
                            <td>${escapeHtml(f.model || '—')}</td>
                            <td>
                                <div>${escapeHtml(f.surface || '—')}</div>
                                <code class="insights-muted">${escapeHtml(f.endpoint || '—')}</code>
                            </td>
                            <td class="num">${fmtNum(f.calls)}</td>
                            <td class="num nowrap">${fmtTokens(f.input_tokens)} / ${fmtTokens(f.output_tokens)}</td>
                            <td class="num">${fmtUsd(f.cost_usd)}</td>
                            <td class="nowrap">${escapeHtml(fmtStamp(f.last_used))}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </section>`;
}

// ============================================================
// BUDGET SPEICHERN
// ============================================================

function bindBudget(root, ctx) {
    const btn = root.querySelector('[data-action="save-budget"]');
    const input = root.querySelector('#aiBudgetInput');
    if (!btn || !input) return;

    const save = async () => {
        if (btn.disabled) return;
        const raw = input.value.trim();
        const value = raw === '' ? 0 : Number(raw);
        if (!Number.isFinite(value) || value < 0) {
            notify.error('Please enter a positive amount or leave the field empty.');
            return;
        }
        btn.disabled = true;
        try {
            const ok = await configService.set('ai_monthly_budget_usd', value > 0 ? String(Math.round(value * 100) / 100) : '');
            if (!ok) throw new Error('save failed');
            notify.success(value > 0 ? 'Monthly budget saved.' : 'Monthly budget removed.');
            if (ctx.isCurrent()) {
                ctx.host.innerHTML = '<div class="insights-loading">Loading…</div>';
                await render(ctx);
            }
        } catch (err) {
            logger.error('[InsightsAiUsage] Budget save failed:', err);
            notify.error('Could not save the monthly budget.');
            if (btn.isConnected) btn.disabled = false;
        }
    };
    btn.addEventListener('click', save);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); }
    });
}
