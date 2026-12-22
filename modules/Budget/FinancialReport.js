/**
 * /modules/Budget/FinancialReport.js
 * Financial Report — aggregated evaluation of budget data.
 *
 * Datenbasis: ALLE BudgetItems (nicht nur das im Budget gewählte akademische Jahr) — der
 * Zeitraum wird hier gefiltert. Genehmigte Beträge kommen je akademischem Jahr aus der
 * approvedMap von Budget.js (siehe approvedMapForYear in budget-shared.js); null = das Jahr
 * ist noch nicht finalisiert → „–" statt Approved/Remaining.
 */

import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { $, $$, escapeHtml, formatMoney } from '/src/core/utils.js';
import { parishToday, parishMonth, addMonthsToMonth, formatDay, formatMonth } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { configService } from '/src/core/config-service.js';
import { LiturgicalCalculator } from '/src/core/LiturgicalCalculator.js';
import { attachUsDateInput } from '/src/core/us-datetime.js';
import { ensureJsPDF, loadScriptOnce, roundMoney, PAYROLL_SUB_NAMES, groupPayrollChecks, payrollCheckLabel } from './budget-shared.js';
import { academicYear, academicYearStarting } from '/src/core/academic-year.js';

let categories = [];
let subCategories = [];
let items = [];
let selectedYear = null;          // akademisches Startjahr (2026 = 2026/27), aus Budget.js
let approvedMap = null;           // Map subId → genehmigter Betrag, null = nicht finalisiert
let volunteerServicesCount = 0;
let chartInstances = [];
let currentRange = 'all';
let customFrom = null;
let customTo = null;

const CHART_JS = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js';

/**
 * @param {Array} cats
 * @param {Array} subCats
 * @param {Array} budgetItems ALLE BudgetItems
 * @param {{academicYear?:number, approvedMap?:Map<string,number>|null, volunteerServicesCount?:number}} [opts]
 */
export function initFinancialReport(cats, subCats, budgetItems, opts) {
    updateFinancialReportData(cats, subCats, budgetItems, opts);
}

export function updateFinancialReportData(cats, subCats, budgetItems, opts) {
    categories = cats || [];
    subCategories = subCats || [];
    items = budgetItems || [];
    if (opts) {
        if (opts.academicYear != null) selectedYear = Number(opts.academicYear);
        if ('approvedMap' in opts) approvedMap = opts.approvedMap || null;
        if (opts.volunteerServicesCount != null) volunteerServicesCount = Number(opts.volunteerServicesCount) || 0;
    } else {
        // Rückwärtskompatibel (alter Aufruf ohne Optionen): Approved direkt aus den Subkategorien
        approvedMap = new Map(subCategories.map(s => [String(s.id), toNum(s.approved_budget)]));
    }
}

export async function openFinancialReportModal() {
    modalManager.open('financialReportModal');
    try {
        await loadScriptOnce(CHART_JS);
    } catch (e) {
        logger.error('[FinancialReport] Chart.js load failed', e);
        notify.error('Charts could not be loaded');
    }
    wireControls();
    render();
}

// ============================================================
// HELPERS
// ============================================================

/** Betrag robust lesen (BudgetItems.Betrag ist varchar). */
function toNum(v) {
    const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : 0;
}

/** Auf Cent runden, -0 vermeiden (sonst „$-0.00"). */
function money(n) {
    return formatMoney(roundMoney(n) || 0);
}

function itemAmount(it) {
    return toNum(it.Betrag ?? it.amount);
}

function itemSubId(it) {
    return String(it.BudgetSubCategoryID ?? it.sub_category_id ?? '');
}

/** „2026-09-06" → „Sep 6, 2026" */
function fmtDate(iso) {
    return formatDay(String(iso || '').slice(0, 10), 'medium') || '—';
}

/** „2026-09" → „Sep 2026" */
function fmtMonth(ym) {
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m || m > 12) return String(ym || '');
    return formatMonth(String(ym).slice(0, 7), 'short');
}

function acadLabel(y) {
    return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}

/** Farbe aus den App-Tokens (Charts zeichnen auf Canvas, dort gibt es keine CSS-Variablen). */
function token(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
}

/** Hex/rgb-Farbe mit Deckkraft (für Füllflächen). */
function withAlpha(color, alpha) {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
    if (hex) {
        let h = hex[1];
        if (h.length === 3) h = h.split('').map(c => c + c).join('');
        const n = parseInt(h, 16);
        return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
    }
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(color);
    if (rgb) {
        const [r, g, b] = rgb[1].split(',').map(s => s.trim());
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return color;
}

function palette() {
    return {
        primary: token('--color-primary', '#1E3A5F'),
        accent: token('--color-accent', '#CC9500'),
        success: token('--color-success', '#059669'),
        error: token('--color-error', '#DC2626'),
        muted: token('--color-text-muted', '#94A3B8'),
    };
}

// ============================================================
// DATA AGGREGATION
// ============================================================

/** Akademisches Startjahr für „This year": das im Budget gewählte, sonst das laufende. */
function reportAcademicYear() {
    return selectedYear ?? academicYear().startYear;
}

function inRange(dateStr) {
    if (!dateStr) return false;
    const d = String(dateStr).slice(0, 10);
    if (currentRange === 'all') return true;
    if (currentRange === 'ytd') {
        // „This year" = akademisches Jahr (1. Juli – 30. Juni), nicht Kalenderjahr
        const { since, until } = academicYearStarting(reportAcademicYear());
        return d >= since && d <= until;
    }
    if (currentRange === 'last12') {
        // 1. des Monats vor 11 Monaten bis heute, im Kalender der Pfarrei
        const startISO = `${addMonthsToMonth(parishMonth(), -11)}-01`;
        return d >= startISO && d <= parishToday();
    }
    if (currentRange === 'custom') {
        if (customFrom && d < customFrom) return false;
        if (customTo && d > customTo) return false;
        return true;
    }
    return true;
}

function getFilteredItems() {
    return items.filter(it => inRange(it.Datum ?? it.date));
}

function approvedFor(subId) {
    return approvedMap ? (approvedMap.get(String(subId)) || 0) : 0;
}

/**
 * Gleiche Regeln wie die Budget-Hauptansicht: Kategorien mit exclude_from_budget zählen
 * weder bei Ausgaben noch bei Einnahmen; negativer Betrag = Einnahme.
 */
function aggregate() {
    const excludedCatIds = new Set(categories.filter(c => c.exclude_from_budget).map(c => String(c.id)));
    const subToCat = new Map(subCategories.map(s => [String(s.id), String(s.main_category_id)]));
    const isExcluded = (it) => excludedCatIds.has(subToCat.get(itemSubId(it)));

    const filtered = getFilteredItems();
    const hasApproved = !!approvedMap;

    let totalApproved = 0;
    let totalDesired = 0;
    categories.filter(c => !c.exclude_from_budget).forEach(cat => {
        subCategories
            .filter(s => String(s.main_category_id) === String(cat.id))
            .forEach(s => {
                totalApproved += approvedFor(s.id);
                totalDesired += toNum(s.desired_budget);
            });
    });

    let totalIncome = 0;
    let totalSpent = 0;
    const incomeItems = [];
    const unpaidItems = [];

    filtered.forEach(it => {
        if (isExcluded(it)) return;
        const amount = itemAmount(it);
        if (amount < 0) {
            totalIncome += Math.abs(amount);
            incomeItems.push(it);
        } else {
            totalSpent += amount;
            if (!(it.Paid === true || it.Paid === 'true' || it.Paid === 1 || it.Paid === '1') && amount > 0) unpaidItems.push(it);
        }
    });

    const byCategory = [];
    categories.filter(c => !c.exclude_from_budget).forEach(cat => {
        const subs = subCategories.filter(s => String(s.main_category_id) === String(cat.id));
        const subIds = new Set(subs.map(s => String(s.id)));
        let approved = 0, spent = 0, income = 0;
        subs.forEach(s => { approved += approvedFor(s.id); });
        filtered.forEach(i => {
            if (!subIds.has(itemSubId(i))) return;
            const a = itemAmount(i);
            if (a < 0) income += Math.abs(a);
            else spent += a;
        });
        byCategory.push({
            id: cat.id,
            name: cat.name || 'Unnamed',
            approved: roundMoney(approved),
            spent: roundMoney(spent),
            income: roundMoney(income),
            remaining: roundMoney(approved - spent),
            utilization: approved > 0 ? (spent / approved) * 100 : 0
        });
    });

    const monthly = new Map();
    filtered.forEach(it => {
        if (isExcluded(it)) return;
        const d = String(it.Datum ?? it.date ?? '').slice(0, 7);
        if (!d) return;
        if (!monthly.has(d)) monthly.set(d, { month: d, income: 0, expense: 0 });
        const entry = monthly.get(d);
        const amount = itemAmount(it);
        if (amount < 0) entry.income += Math.abs(amount);
        else entry.expense += amount;
    });
    const monthlySorted = [...monthly.values()]
        .map(m => ({ ...m, income: roundMoney(m.income), expense: roundMoney(m.expense) }))
        .sort((a, b) => a.month.localeCompare(b.month));

    incomeItems.sort((a, b) => String(b.Datum || '').localeCompare(String(a.Datum || '')));
    unpaidItems.sort((a, b) => String(a.Datum || '').localeCompare(String(b.Datum || '')));

    return {
        hasApproved,
        totalDesired: roundMoney(totalDesired),
        totalApproved: roundMoney(totalApproved),
        totalSpent: roundMoney(totalSpent),
        totalIncome: roundMoney(totalIncome),
        // wie die Hauptansicht: Approved − (Ausgaben − Einnahmen)
        netRemaining: roundMoney(totalApproved - totalSpent + totalIncome),
        utilization: totalApproved > 0 ? (totalSpent / totalApproved) * 100 : 0,
        byCategory,
        monthly: monthlySorted,
        incomeItems,
        unpaidItems
    };
}

// ============================================================
// RENDER
// ============================================================

function destroyCharts() {
    chartInstances.forEach(c => { try { c.destroy(); } catch (_) {} });
    chartInstances = [];
}

// Beim Tab-Wechsel aufrufen: Chart.js-Instanzen freigeben (sonst Memory-Leak).
export function cleanupFinancialReport() {
    destroyCharts();
}

function render() {
    if (!$('#financialReportModal')) return;
    destroyCharts();
    const data = aggregate();

    renderKPIs(data);
    renderIncome(data);
    renderCategories(data);
    renderMonthly(data);
    renderUnpaid(data);
    renderSectionLeaders();
    renderVolunteerSavings();
}

/**
 * Payroll aller Payroll-Subkategorien (Section Leaders, Cantors, Organists, Extra Services) pro
 * Monat aufsummiert (Matrix Person × Monat). Person per BenutzerID, Alt-Zeilen ohne ID per Name
 * aus „Payroll: {Name} — …" (Geviertstrich).
 */
function renderSectionLeaders() {
    const head = document.getElementById('frLeaderHead');
    const body = document.getElementById('frLeaderBody');
    const foot = document.getElementById('frLeaderFoot');
    if (!head || !body) return;

    const slSubIds = new Set(subCategories
        .filter(s => PAYROLL_SUB_NAMES.includes(String(s.name || '').trim().toLowerCase()))
        .map(s => String(s.id)));

    const byLeader = new Map();   // key → { name, months: Map(month → sum) }
    const months = new Set();
    for (const it of getFilteredItems()) {
        if (!slSubIds.has(itemSubId(it))) continue;
        const desc = String(it.Beschreibung ?? it.description ?? '');
        if (!desc.startsWith('Payroll:')) continue;
        const sep = desc.indexOf(' — ');
        const nameFromDesc = sep > 0 ? desc.slice('Payroll:'.length, sep).trim() : '';
        const key = it.BenutzerID != null && it.BenutzerID !== '' ? `id:${it.BenutzerID}` : `name:${nameFromDesc}`;
        if (key === 'name:') continue;
        const month = String(it.Datum ?? it.date ?? '').slice(0, 7);
        if (!month) continue;
        months.add(month);
        if (!byLeader.has(key)) byLeader.set(key, { name: nameFromDesc || 'Unknown', months: new Map() });
        const entry = byLeader.get(key);
        if (!entry.name || entry.name === 'Unknown') entry.name = nameFromDesc || entry.name;
        entry.months.set(month, (entry.months.get(month) || 0) + itemAmount(it));
    }

    if (!byLeader.size) {
        head.innerHTML = '';
        if (foot) foot.innerHTML = '';
        body.innerHTML = '<tr><td class="fr-empty">No payroll in this period.</td></tr>';
        return;
    }

    const monthList = [...months].sort();
    head.innerHTML = `<tr><th>Person</th>${monthList.map(m => `<th class="num">${escapeHtml(fmtMonth(m))}</th>`).join('')}<th class="num">Total</th></tr>`;

    const leaders = [...byLeader.values()].sort((a, b) => a.name.localeCompare(b.name));
    const colTotals = new Map(); let grand = 0;
    body.innerHTML = leaders.map(({ name, months: mm }) => {
        let rowTotal = 0;
        const cells = monthList.map(m => {
            const v = mm.get(m) || 0; rowTotal += v;
            colTotals.set(m, (colTotals.get(m) || 0) + v);
            return `<td class="num">${v ? money(v) : '—'}</td>`;
        }).join('');
        grand += rowTotal;
        return `<tr><td>${escapeHtml(name)}</td>${cells}<td class="num"><strong>${money(rowTotal)}</strong></td></tr>`;
    }).join('');
    if (foot) foot.innerHTML = `<tr><td><strong>Total</strong></td>${monthList.map(m => `<td class="num"><strong>${money(colTotals.get(m) || 0)}</strong></td>`).join('')}<td class="num"><strong>${money(grand)}</strong></td></tr>`;
}

function renderKPIs(d) {
    const unpaidTotal = d.unpaidItems.reduce((sum, it) => sum + itemAmount(it), 0);
    const set = (sel, text) => { const el = $(sel); if (el) el.textContent = text; };
    // Noch nicht finalisiertes Jahr: keine genehmigten Beträge → „–" statt $0
    set('#frKpiApproved', d.hasApproved ? money(d.totalApproved) : '–');
    set('#frKpiSpent', money(d.totalSpent));
    set('#frKpiIncome', money(d.totalIncome));
    set('#frKpiRemaining', d.hasApproved ? money(d.netRemaining) : '–');
    set('#frKpiUnpaid', money(unpaidTotal));
    set('#frKpiUtil', d.hasApproved ? `${d.utilization.toFixed(1)}%` : '–');

    const remEl = $('#frKpiRemaining');
    if (remEl) {
        remEl.classList.toggle('positive', d.hasApproved && d.netRemaining >= 0);
        remEl.classList.toggle('negative', d.hasApproved && d.netRemaining < 0);
    }
}

function subNameMap() {
    return new Map(subCategories.map(s => [String(s.id), s.name || '—']));
}

function renderIncome(d) {
    const tbody = $('#frIncomeBody');
    if (!tbody) return;
    if (!d.incomeItems.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="fr-empty">No income recorded in this period.</td></tr>';
        $('#frIncomeTotal').textContent = money(0);
        return;
    }
    const subNameById = subNameMap();
    tbody.innerHTML = d.incomeItems.map(it => `<tr>
            <td>${escapeHtml(fmtDate(it.Datum))}</td>
            <td>${escapeHtml(it.Beschreibung || '—')}</td>
            <td>${escapeHtml(subNameById.get(itemSubId(it)) || '—')}</td>
            <td class="num fr-amount income">${money(Math.abs(itemAmount(it)))}</td>
        </tr>`).join('');
    $('#frIncomeTotal').textContent = money(d.totalIncome);
}

function renderCategories(d) {
    const tbody = $('#frCategoriesBody');
    if (!tbody) return;
    if (!d.byCategory.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="fr-empty">No categories.</td></tr>';
        toggleChart('frCategoryChart', false);
        return;
    }
    tbody.innerHTML = d.byCategory.map(c => {
        const cls = c.remaining >= 0 ? 'positive' : 'negative';
        const overBudget = c.spent > c.approved && c.approved > 0;
        const barPct = c.approved > 0 ? Math.min((c.spent / c.approved) * 100, 100) : 0;
        return `<tr>
            <td><strong>${escapeHtml(c.name)}</strong></td>
            <td class="num">${d.hasApproved ? money(c.approved) : '–'}</td>
            <td class="num">${money(c.spent)}</td>
            <td>
                ${d.hasApproved ? `<div class="fr-bar-track"><div class="fr-bar ${overBudget ? 'over' : ''}" style="width:${barPct}%"></div></div>
                <span class="fr-bar-label">${c.utilization.toFixed(0)}%</span>` : '–'}
            </td>
            <td class="num ${d.hasApproved ? cls : ''}">${d.hasApproved ? money(c.remaining) : '–'}</td>
        </tr>`;
    }).join('');

    const ctx = toggleChart('frCategoryChart', true);
    if (!ctx || !window.Chart) return;
    const p = palette();
    const datasets = [{ label: 'Spent', data: d.byCategory.map(c => c.spent), backgroundColor: p.primary }];
    if (d.hasApproved) datasets.unshift({ label: 'Approved', data: d.byCategory.map(c => c.approved), backgroundColor: withAlpha(p.muted, 0.55) });
    chartInstances.push(new window.Chart(ctx, {
        type: 'bar',
        data: { labels: d.byCategory.map(c => c.name), datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom' } },
            scales: { y: { beginAtZero: true } }
        }
    }));
}

/**
 * Canvas ein-/ausblenden, statt es per innerHTML zu ersetzen (sonst bleibt das Diagramm
 * bis zum Neuladen verschwunden). Leer-Hinweis liegt als Geschwister-Element daneben.
 */
function toggleChart(canvasId, hasData) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const wrap = canvas.parentElement;
    let empty = wrap?.querySelector('.fr-chart-empty');
    if (!empty && wrap) {
        empty = document.createElement('p');
        empty.className = 'fr-empty fr-chart-empty';
        empty.textContent = 'No data in this period.';
        wrap.appendChild(empty);
    }
    canvas.hidden = !hasData;
    if (empty) empty.hidden = hasData;
    return hasData ? canvas : null;
}

function renderMonthly(d) {
    const ctx = toggleChart('frMonthlyChart', d.monthly.length > 0);
    if (!ctx || !window.Chart) return;

    const months = d.monthly.map(m => m.month);
    const markers = buildFeastMarkers(months);
    const p = palette();

    chartInstances.push(new window.Chart(ctx, {
        type: 'line',
        data: {
            labels: months.map(fmtMonth),
            datasets: [
                {
                    label: 'Expense', data: d.monthly.map(m => m.expense),
                    borderColor: p.error, backgroundColor: withAlpha(p.error, 0.12),
                    fill: true, tension: 0.3
                },
                {
                    label: 'Income', data: d.monthly.map(m => m.income),
                    borderColor: p.success, backgroundColor: withAlpha(p.success, 0.12),
                    fill: true, tension: 0.3
                }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom' },
                tooltip: {
                    callbacks: {
                        afterTitle: (items) => {
                            if (!items.length) return '';
                            const m = markers.find(mk => mk.index === items[0].dataIndex);
                            return m ? `${m.icon} ${m.title}` : '';
                        }
                    }
                }
            },
            scales: { y: { beginAtZero: true } }
        },
        plugins: [feastMarkerPlugin(markers)]
    }));
}

/** Oster- und Weihnachtsmonat markieren; index = Position im Monats-Array. */
function buildFeastMarkers(months) {
    const markers = [];
    const p = palette();
    const years = [...new Set(months.map(m => parseInt(m.slice(0, 4), 10)).filter(Boolean))];
    years.forEach(year => {
        const easter = LiturgicalCalculator.computeEaster(year);
        const easterIdx = months.indexOf(easter.slice(0, 7));
        if (easterIdx >= 0) markers.push({ index: easterIdx, title: `Easter ${year}`, icon: '✝', color: p.accent });
        const xmasIdx = months.indexOf(`${year}-12`);
        if (xmasIdx >= 0) markers.push({ index: xmasIdx, title: `Christmas ${year}`, icon: '★', color: p.primary });
    });
    return markers;
}

function feastMarkerPlugin(markers) {
    return {
        id: 'feastMarkers',
        afterDatasetsDraw(chart) {
            if (!markers.length) return;
            const { ctx, chartArea: { top, bottom }, scales: { x } } = chart;
            ctx.save();
            markers.forEach(m => {
                const xPos = x.getPixelForValue(m.index);
                if (xPos == null || isNaN(xPos)) return;

                ctx.strokeStyle = m.color;
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                ctx.moveTo(xPos, top);
                ctx.lineTo(xPos, bottom);
                ctx.stroke();
                ctx.setLineDash([]);

                const labelText = `${m.icon} ${m.title}`;
                ctx.font = '600 11px system-ui, sans-serif';
                const textWidth = ctx.measureText(labelText).width;
                const padX = 6;
                const bxW = textWidth + padX * 2;
                const bxH = 18;
                const bxX = Math.min(Math.max(xPos - bxW / 2, 4), chart.width - bxW - 4);
                const bxY = top + 4;

                ctx.fillStyle = m.color;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(bxX, bxY, bxW, bxH, 4);
                else ctx.rect(bxX, bxY, bxW, bxH);
                ctx.fill();

                ctx.fillStyle = '#fff';
                ctx.textBaseline = 'middle';
                ctx.fillText(labelText, bxX + padX, bxY + bxH / 2);
            });
            ctx.restore();
        }
    };
}

/** Outstanding-Zeilen: Buchungen eines Timesheets / Check Requests zusammen als ein Scheck (26.10.2026). */
function unpaidRows(list, subNameById) {
    return groupPayrollChecks(list).map(g => {
        if (!g.key) {
            const it = g.items[0];
            return { date: fmtDate(it.Datum), desc: it.Beschreibung || '—', sub: subNameById.get(itemSubId(it)) || '—', amount: itemAmount(it) };
        }
        const dates = g.items.map(i => i.Datum).filter(Boolean).sort();
        const from = dates[0], to = dates[dates.length - 1];
        return {
            date: from ? fmtDate(from) + (to && to !== from ? ` – ${fmtDate(to)}` : '') : '—',
            desc: payrollCheckLabel(g),
            sub: [...new Set(g.items.map(i => subNameById.get(itemSubId(i)) || '—'))].join(', '),
            amount: g.items.reduce((s, i) => s + itemAmount(i), 0),
        };
    });
}

function renderUnpaid(d) {
    const tbody = $('#frUnpaidBody');
    if (!tbody) return;
    if (!d.unpaidItems.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="fr-empty">No outstanding items — all paid.</td></tr>';
        $('#frUnpaidTotal').textContent = money(0);
        return;
    }
    const subNameById = subNameMap();
    let total = 0;
    tbody.innerHTML = unpaidRows(d.unpaidItems, subNameById).map(r => {
        total += r.amount;
        return `<tr>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.desc)}</td>
            <td>${escapeHtml(r.sub)}</td>
            <td class="num fr-amount">${money(r.amount)}</td>
        </tr>`;
    }).join('');
    $('#frUnpaidTotal').textContent = money(total);
}

function renderVolunteerSavings() {
    const box = $('#frVolunteerBox');
    if (!box) return;
    const volSub = subCategories.find(s => (s.name || '').toLowerCase().includes('volunteer'));
    if (!volSub) {
        box.innerHTML = '<p class="fr-empty">No volunteer subcategory configured.</p>';
        return;
    }
    const count = volunteerServicesCount;
    const hasApproved = !!approvedMap;
    const approved = approvedFor(volSub.id);
    const perServiceEstimate = count > 0 && approved > 0 ? approved / count : 0;

    box.innerHTML = `
        <div class="fr-vol-grid">
            <div><div class="fr-vol-num">${count}</div><div class="fr-vol-label">Volunteer services</div></div>
            <div><div class="fr-vol-num">${hasApproved ? money(approved) : '–'}</div><div class="fr-vol-label">Approved budget (avoided)</div></div>
            <div><div class="fr-vol-num">${hasApproved ? money(perServiceEstimate) : '–'}</div><div class="fr-vol-label">Est. value per service</div></div>
        </div>
        <p class="fr-vol-note">Figures reflect the approved budget that volunteer coverage absorbs; set in the volunteer subcategory.</p>
    `;
}

// ============================================================
// CONTROLS
// ============================================================

function wireControls() {
    const modal = document.getElementById('financialReportModal');
    if (!modal || modal._frWired) return;
    modal._frWired = true;

    attachUsDateInput($('#frCustomFrom'), {
        showPreview: false,
        onChange: (iso) => { customFrom = iso || null; render(); }
    });
    attachUsDateInput($('#frCustomTo'), {
        showPreview: false,
        onChange: (iso) => { customTo = iso || null; render(); }
    });

    modal.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-range]');
        if (btn) {
            currentRange = btn.dataset.range;
            $$('#financialReportModal [data-range]').forEach(b => b.classList.toggle('active', b.dataset.range === currentRange));
            const customRow = $('#frCustomRow');
            if (customRow) customRow.hidden = currentRange !== 'custom';
            render();
            return;
        }
        if (e.target.closest('#frExportPdf')) { e.preventDefault(); exportPDF(); return; }
        if (e.target.closest('#frExportCsv')) { e.preventDefault(); exportCSV(); return; }
        if (e.target.closest('#frClose, .fr-close')) { modalManager.close('financialReportModal'); return; }
    });
}

// ============================================================
// EXPORT
// ============================================================

function rangeLabel() {
    if (currentRange === 'all') return 'All time';
    if (currentRange === 'ytd') return `Season ${acadLabel(reportAcademicYear())} (Jul–Jun)`;
    if (currentRange === 'last12') return 'Last 12 months';
    if (currentRange === 'custom') return `${customFrom ? fmtDate(customFrom) : '…'} – ${customTo ? fmtDate(customTo) : '…'}`;
    return '';
}

async function exportPDF() {
    const btn = $('#frExportPdf');
    if (btn) btn.disabled = true;
    try {
        const JsPDF = await ensureJsPDF({ autotable: true });
        const d = aggregate();
        const pdf = new JsPDF('p', 'pt', 'letter');
        const pageWidth = pdf.internal.pageSize.getWidth();
        const margin = 40;
        const navy = [30, 58, 95];
        let y = margin;

        pdf.setFontSize(16); pdf.setFont(undefined, 'bold');
        pdf.text(configService.get('church_full_name', 'St. Ignatius Martyr — Music Ministry'), pageWidth / 2, y, { align: 'center' });
        y += 22;
        pdf.setFontSize(13);
        pdf.text('Financial Report', pageWidth / 2, y, { align: 'center' });
        y += 16;
        pdf.setFontSize(10); pdf.setFont(undefined, 'normal');
        pdf.text(`Period: ${rangeLabel()}   ·   Generated: ${fmtDate(parishToday())}`, pageWidth / 2, y, { align: 'center' });
        y += 22;

        const unpaidTotal = d.unpaidItems.reduce((s, it) => s + itemAmount(it), 0);

        pdf.autoTable({
            startY: y,
            head: [['Metric', 'Value']],
            body: [
                ['Approved budget', d.hasApproved ? money(d.totalApproved) : '–'],
                ['Spent', money(d.totalSpent)],
                ['Income', money(d.totalIncome)],
                ['Net remaining', d.hasApproved ? money(d.netRemaining) : '–'],
                ['Unpaid (outstanding)', money(unpaidTotal)],
                ['Utilization', d.hasApproved ? `${d.utilization.toFixed(1)}%` : '–']
            ],
            theme: 'grid',
            headStyles: { fillColor: navy },
            margin: { left: margin, right: margin }
        });
        y = pdf.lastAutoTable.finalY + 20;

        pdf.setFont(undefined, 'bold'); pdf.setFontSize(12);
        pdf.text('By Category', margin, y); y += 6;
        pdf.autoTable({
            startY: y,
            head: [['Category', 'Approved', 'Spent', 'Remaining', 'Util %']],
            body: d.byCategory.map(c => [
                c.name,
                d.hasApproved ? money(c.approved) : '–',
                money(c.spent),
                d.hasApproved ? money(c.remaining) : '–',
                d.hasApproved ? `${c.utilization.toFixed(0)}%` : '–'
            ]),
            theme: 'striped',
            headStyles: { fillColor: navy },
            margin: { left: margin, right: margin }
        });
        y = pdf.lastAutoTable.finalY + 20;

        const subNameById = subNameMap();

        if (d.incomeItems.length) {
            if (y > 700) { pdf.addPage(); y = margin; }
            pdf.setFont(undefined, 'bold'); pdf.setFontSize(12);
            pdf.text('Income', margin, y); y += 6;
            pdf.autoTable({
                startY: y,
                head: [['Date', 'Description', 'Source', 'Amount']],
                body: d.incomeItems.map(it => [
                    fmtDate(it.Datum),
                    it.Beschreibung || '—',
                    subNameById.get(itemSubId(it)) || '—',
                    money(Math.abs(itemAmount(it)))
                ]),
                theme: 'striped',
                headStyles: { fillColor: [5, 150, 105] },
                margin: { left: margin, right: margin }
            });
            y = pdf.lastAutoTable.finalY + 20;
        }

        if (d.unpaidItems.length) {
            if (y > 700) { pdf.addPage(); y = margin; }
            pdf.setFont(undefined, 'bold'); pdf.setFontSize(12);
            pdf.text('Outstanding / Unpaid', margin, y); y += 6;
            pdf.autoTable({
                startY: y,
                head: [['Date', 'Description', 'Category', 'Amount']],
                body: unpaidRows(d.unpaidItems, subNameById).map(r => [r.date, r.desc, r.sub, money(r.amount)]),
                theme: 'striped',
                headStyles: { fillColor: [220, 38, 38] },
                margin: { left: margin, right: margin }
            });
        }

        pdf.save(`financial-report-${parishToday()}.pdf`);
        notify.success('PDF exported');
    } catch (e) {
        logger.error('[FinancialReport] PDF export failed', e);
        notify.error('PDF export failed: ' + (e?.message || 'unknown error'));
    } finally {
        if (btn) btn.disabled = false;
    }
}

/** CSV-Zelle: Formel-Injection verhindern (Excel führt =, +, -, @ als Formel aus) und quoten. */
function csvCell(value) {
    let v = String(value ?? '');
    if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(v)) v = `'${v}`;
    v = v.replace(/"/g, '""');
    return /[",\n\r]/.test(v) ? `"${v}"` : v;
}

function exportCSV() {
    try {
        const d = aggregate();
        const rows = [['Section', 'Date', 'Description', 'Category', 'Amount']];
        const subNameById = subNameMap();
        const excludedCatIds = new Set(categories.filter(c => c.exclude_from_budget).map(c => String(c.id)));
        const subToCat = new Map(subCategories.map(s => [String(s.id), String(s.main_category_id)]));
        d.incomeItems.forEach(it => rows.push([
            'Income', String(it.Datum || '').slice(0, 10), it.Beschreibung || '',
            subNameById.get(itemSubId(it)) || '',
            roundMoney(-Math.abs(itemAmount(it)))
        ]));
        getFilteredItems()
            .filter(it => itemAmount(it) > 0 && !excludedCatIds.has(subToCat.get(itemSubId(it))))
            .forEach(it => rows.push([
                'Expense', String(it.Datum || '').slice(0, 10), it.Beschreibung || '',
                subNameById.get(itemSubId(it)) || '',
                roundMoney(itemAmount(it))
            ]));
        const csv = rows.map(r => r.map(csvCell).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `financial-report-${parishToday()}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        notify.success('CSV exported');
    } catch (e) {
        logger.error('[FinancialReport] CSV export failed', e);
        notify.error('CSV export failed');
    }
}
