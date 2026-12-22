/**
 * /modules/Settings/Budget/Budget.js — Budget auf dem Kontenplan der Pfarrei (seit 30.09.2026, zuerst als „Budget New").
 * Oberfläche wie das abgelöste modules/Budget/Budget.js (das alte Budget — Tabellen Budget/BudgetSubCategory/
 * BudgetPlan — wurde am 18.10.2026 entfernt), eigene Datenschicht:
 *   Kategorien    = BudgetAreas            (statt Budget)
 *   Unterkategor. = BudgetLines            (statt BudgetSubCategory; jede zeigt auf GENAU ein Konto aus
 *                                            BudgetAccounts — sichtbar nur im Unterkategorie-Dialog)
 *   Planung       = BudgetLinePlan         (statt BudgetPlan; BudgetPlanning.js per setPlanStore umgestellt)
 *   Buchungen     = BudgetItems            (Zuordnung über BudgetLineID; intern heisst die Positions-ID eines
 *                                            Items weiter BudgetSubCategoryID, damit BudgetPlanning/FinancialReport passen)
 * Die Arrays werden in die Form des alten Budgets gebracht (buildState), damit Render, Items-Dialog,
 * Annual Planning und Financial Report unverändert funktionieren. Löschen = deaktivieren (Active = 0).
 * Timesheets buchen auf BudgetLines (Budget-Zuordnung je Rolle), Check Requests beim Genehmigen.
 * Gemeinsame Bausteine liegen weiter in modules/Budget/ (BudgetPlanning, FinancialReport, budget-shared).
 *
 * (Kopf des abgelösten modules/Budget/Budget.js:)
 *
 * Datenfluss: gelesen wird immer frisch aus dem dataService-Cache (refreshState). Nach
 * db-proxy-Writes pflegt der zentrale fetch-interceptor den Cache selbst — hier wird NICHT
 * mehr lokal gepusht oder setLocalTable geschrieben (das erzeugte Dubletten und schrieb
 * veraltete Stände zurück). Positionen werden nicht gelöscht, sondern auf Active = 0 gesetzt.
 *
 * Lebenszyklus: Modul-Instanz und State überleben Tab-Wechsel; app.js setzt frisches Markup ein
 * und ruft init() erneut (manchmal zweimal schnell hintereinander). Nur der jüngste init-Lauf
 * richtet UI und Listener ein; document-/eventBus-Listener werden genau einmal registriert.
 */

import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { $, $$, escapeHtml, formatMoney } from '/src/core/utils.js';
import { formatClock, formatDay, parishToday } from '/src/core/parish-time.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { initFinancialReport, openFinancialReportModal, updateFinancialReportData, cleanupFinancialReport } from '/modules/Budget/FinancialReport.js';
import { initBudgetPlanning, openBudgetPlanningModal, updateBudgetPlanningData, cleanupBudgetPlanning, loadPlanRows as fetchPlanRows } from '/modules/Budget/BudgetPlanning.js';
import { apiJson, insertedId, isAutoPayrollLine, isPayrollSubCategory, approvedMapForYear, roundMoney, groupPayrollChecks, payrollCheckLabel } from '/modules/Budget/budget-shared.js';
import { getTypeName } from '/src/core/service-types.js';
import { isSectionLeader as isSL } from '/src/core/user-roles.js';
import { effectiveFee, dutyFee, stipendApplies } from '/src/core/payroll-rules.js';
import { attachUsDateInput } from '/src/core/us-datetime.js';
import { academicYear } from '/src/core/academic-year.js';

let itemDateCtrl = null;

// State (Referenzen werden in refreshState() aus dem Cache neu gelesen)
let categories = [];
let subCategories = [];
let items = [];
let users = [];
let payees = [];
let planRows = [];                  // BudgetLinePlan (genehmigte Budgets je Jahr)
let currentSubCategoryId = null;
let writing = false;                // Doppel-Submit-Schutz für schreibende Aktionen
const togglingPaid = new Set();     // Item-IDs, deren Paid-Status gerade gespeichert wird

let initRun = 0;
let globalListenersBound = false;
let dataRefreshTimer = null;

// Budget-Jahr = akademisches Jahr (1. Juli – 30. Juni, siehe academic-year.js), umschaltbar + gemerkt
const LS_BUDGET_YEAR = 'budget_year';
let acadStartYear = null;

const BUDGET_TABLES = ['BudgetAreas', 'BudgetLines', 'BudgetItems', 'BudgetAccounts', 'BudgetLinePlan'];
const OUTSTANDING_VIEW = '__outstanding__';   // virtuelle Sub-ID: alle unbezahlten Items
const DATE_OPTS = { month: 'short', day: 'numeric', year: 'numeric' };

const ICON_TRASH = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
const ICON_EDIT = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;
const ICON_CHEVRON = `<svg class="ip-acc-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;

function acadRange() {
    return { from: `${acadStartYear}-07-01`, to: `${acadStartYear + 1}-06-30` };
}

const itemId = (i) => String(i.BudgetItemsID ?? i.id);
const itemSubId = (i) => String(i.BudgetSubCategoryID ?? '');
const amountOf = (i) => roundMoney(parseFloat(i.Betrag ?? i.amount ?? 0) || 0);
const isPaid = (i) => i.Paid === true || i.Paid === 1 || i.Paid === '1' || i.Paid === 'true';
const isUnpaid = (i) => !isPaid(i);

/**
 * Sichtbare Budget-Items: nur das gewählte akademische Jahr.
 * Payroll-Zeilen (automatisch aus Payments) erscheinen erst, wenn ihr Monat
 * abgeschlossen ist — May-Einträge also erst ab dem 1.6.
 */
function visibleItems() {
    const { from, to } = acadRange();
    const monthCutoff = parishToday().slice(0, 8) + '01';   // 1. des laufenden Monats
    return items.filter(i => {
        const d = String(i.Datum || i.date || '').slice(0, 10);
        if (!d || d < from || d > to) return false;
        const desc = String(i.Beschreibung || i.description || '');
        if (desc.startsWith('Payroll:') && d >= monthCutoff) return false;
        return true;
    });
}

// ============================================================
// INIT
// ============================================================

export default async function init() {
    const run = ++initRun;
    ['BudgetAreas', 'BudgetLines', 'BudgetAccounts', 'BudgetLinePlan', 'BudgetItems'].forEach(t => {
        if (dataService.shareLinks && !dataService.shareLinks[t]) dataService.shareLinks[t] = `/api/db-proxy.php?table=${encodeURIComponent(t)}`;
    });

    const currentAcad = academicYear().startYear;
    if (acadStartYear === null) {
        const saved = parseInt(localStorage.getItem(LS_BUDGET_YEAR), 10);
        acadStartYear = (saved && Math.abs(saved - currentAcad) <= 10) ? saved : currentAcad;
    }

    await loadData();
    if (run !== initRun || !$('#budgetnew-module')) return;   // neuerer init-Lauf oder Tab gewechselt

    render();
    setupEventListeners();

    // Teilmodule
    initFinancialReport(categories, subCategories, items, reportOptions());
    initBudgetPlanning(categories, subCategories, items);

    bindGlobalListenersOnce();
}

/** document-/eventBus-Listener nur einmal pro Modul-Instanz (überleben Tab-Wechsel). */
function bindGlobalListenersOnce() {
    if (globalListenersBound) return;
    globalListenersBound = true;

    // Nach Finalisieren/Wiederöffnen einer Jahresplanung: genehmigte Budgets haben sich geändert.
    document.addEventListener('budget-plan-finalized', (e) => {
        const y = parseInt(e?.detail?.year, 10);
        if (y && !e?.detail?.reopened) setBudgetYear(y);   // nach Reopen im gewählten Jahr bleiben
        if ($('#budgetnew-module')) reloadAndRender(['BudgetLines']);
    });

    // Live: Änderungen an Budget-Tabellen (eigene Writes via interceptor, andere Clients via WS)
    eventBus.on(EVENTS.DATA_UPDATED, ({ table } = {}) => {
        if (!BUDGET_TABLES.includes(table) && table !== 'Benutzer' && table !== 'CheckPayees') return;
        clearTimeout(dataRefreshTimer);
        dataRefreshTimer = setTimeout(() => {
            if (!$('#budgetnew-module')) return;
            refreshState();
            render();
            if (currentSubCategoryId && modalManager.isOpen('viewItemsModal')) openViewItemsModal(currentSubCategoryId);
        }, 150);
    });
}

/**
 * Daten in die Form bringen, die BudgetPlanning/FinancialReport erwarten (Kategorie {id,name,exclude_from_budget},
 * Unterkategorie {id,name,main_category_id,desired_budget,sequence}, Item.BudgetSubCategoryID = Positions-ID =
 * BudgetItems.BudgetLineID). Items ohne Position werden nicht gezeigt.
 */
let accounts = [];
function buildState() {
    const flat = (r) => (r?.fields ? { id: r.id, ...r.fields } : r);
    const active = (r) => Number(r.Active ?? 1) !== 0;
    accounts = (dataService.get('BudgetAccounts') || []).map(flat);
    categories = (dataService.get('BudgetAreas') || []).map(flat).filter(active)
        .sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0) || String(a.name).localeCompare(String(b.name)))
        .map(a => ({ ...a, exclude_from_budget: Number(a.exclude_from_budget) === 1 }));
    const lines = (dataService.get('BudgetLines') || []).map(flat);
    subCategories = lines.filter(active).map(l => ({
        ...l, name: l.Name, main_category_id: l.AreaID, desired_budget: l.Requested ?? 0, sequence: l.Sort ?? 0,
    }));
    items = (dataService.get('BudgetItems') || []).map(flat)
        .filter(i => i.BudgetLineID)
        .map(i => ({ ...i, BudgetSubCategoryID: String(i.BudgetLineID) }));
}

/** Referenzen frisch aus dem Cache lesen (der fetch-interceptor ersetzt/ändert die Arrays). */
function refreshState() {
    buildState();
    users = dataService.get('Benutzer') || [];
    payees = dataService.get('CheckPayees') || [];
    // Teilmodule auf dieselben Referenzen setzen
    updateBudgetPlanningData(categories, subCategories, items);
    updateFinancialReportData(categories, subCategories, items, reportOptions());
}

async function loadData(force = false) {
    try {
        // Dienste für den Volunteer-Zähler; ServiceChoirs/Choirs/ChoirMembers für den Planungs-Kalkulator.
        const tables = ['BudgetAreas', 'BudgetLines', 'BudgetItems', 'BudgetAccounts', 'Benutzer', 'CheckPayees', 'Dienste', 'ServiceChoirs', 'Choirs', 'ChoirMembers'];
        if (force) await Promise.all(tables.slice(0, 4).map(t => dataService.load(t, true)));
        await dataService.loadMultiple(tables);
        planRows = await loadPlanRows();
    } catch (error) {
        logger.error('[Budget] Failed to load data:', error);
        notify.error('Error loading budget data');
    }
    buildState();
    users = dataService.get('Benutzer') || [];
    payees = dataService.get('CheckPayees') || [];
}

/** Alle BudgetLinePlan-Zeilen (genehmigte Budgets je Jahr). Fehler → leer (dann „planning"-Modus). */
async function loadPlanRows() {
    try {
        return await fetchPlanRows();
    } catch (e) {
        logger.warn('[Budget] BudgetLinePlan load failed', e);
        return [];
    }
}

async function reloadAndRender(forceTables = []) {
    try {
        await Promise.all(forceTables.map(t => dataService.load(t, true)));
        planRows = await loadPlanRows();
    } catch (e) { logger.warn('[Budget] reload failed', e); }
    if (!$('#budgetnew-module')) return;
    refreshState();
    render();
}

function reportOptions() {
    let volunteerServicesCount = 0;
    try { volunteerServicesCount = getVolunteerServices().length; } catch { /* Dienste noch nicht geladen */ }
    return { academicYear: acadStartYear, approvedMap: currentApprovedMap(), volunteerServicesCount };
}

// ============================================================
// GENEHMIGTES BUDGET (je Jahr)
// ============================================================

/** Map Positions-ID → genehmigter Betrag (aus der finalisierten Planung), sonst null. */
function currentApprovedMap() {
    return approvedMapForYear(acadStartYear, subCategories, planRows);
}

// ============================================================
// RENDER
// ============================================================

function render() {
    if (!$('#budgetnew-module')) return;
    const yearLabel = $('#budgetYearLabel');
    if (yearLabel) yearLabel.textContent = `${acadStartYear}/${String((acadStartYear + 1) % 100).padStart(2, '0')}`;
    const outCount = $('#outstandingCount');
    if (outCount) outCount.textContent = String(groupPayrollChecks(visibleItems().filter(isUnpaid)).length);

    const approved = currentApprovedMap();
    renderSummary(approved);
    renderAccordion(approved);
}

function renderSummary(approved) {
    const planning = approved === null;
    let totalDesired = 0, totalApproved = 0, totalSpent = 0;
    const vis = visibleItems();

    categories.filter(c => !c.exclude_from_budget).forEach(cat => {
        subCategories.filter(s => String(s.main_category_id) === String(cat.id)).forEach(sub => {
            totalDesired += parseFloat(sub.desired_budget || 0) || 0;
            totalApproved += approved?.get(String(sub.id)) || 0;
            vis.filter(i => itemSubId(i) === String(sub.id)).forEach(i => { totalSpent += amountOf(i); });
        });
    });
    totalSpent = roundMoney(totalSpent);
    const remaining = roundMoney(totalApproved - totalSpent);

    const set = (sel, text) => { const el = $(sel); if (el) el.textContent = text; };
    set('#totalDesired', planning ? '–' : formatMoney(totalDesired));
    set('#totalApproved', planning ? '–' : formatMoney(totalApproved));
    set('#totalSpent', formatMoney(totalSpent));
    set('#totalRemaining', planning ? '–' : formatMoney(remaining));

    // Rest-Karte: grün im Plus, rot im Minus, neutral im Planungsmodus
    const card = $('#totalRemainingCard');
    if (card) {
        card.classList.toggle('tint-green', !planning && remaining >= 0);
        card.classList.toggle('tint-red', !planning && remaining < 0);
        card.classList.toggle('filled', !planning);
    }
}

function renderAccordion(approved) {
    const container = $('#budgetContainer');
    if (!container) return;
    const planning = approved === null;

    if (!categories.length) {
        container.innerHTML = '<div class="budget-empty">No budget categories found. Add one to get started.</div>';
        return;
    }

    // Offene Kategorien über Re-Renders hinweg erhalten
    const openCatIds = new Set([...container.querySelectorAll('.ip-acc.open')].map(el => String(el.dataset.catId)));
    const vis = visibleItems();
    let html = '';

    if (planning) {
        html += `
            <div class="budget-planning-banner">
                The budget for ${acadStartYear}/${acadStartYear + 1} is not finalized — showing recorded spending only.
                Set the approved amounts in <strong>Annual Planning</strong> and finalize the plan.
            </div>`;
    }

    categories.forEach(cat => {
        const subs = subCategories
            .filter(s => String(s.main_category_id) === String(cat.id))
            .sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0));
        const isExcluded = !!cat.exclude_from_budget;
        const holdsPayroll = subs.some(isPayrollSubCategory);

        let catApproved = 0, catSpent = 0;
        subs.forEach(sub => {
            catApproved += approved?.get(String(sub.id)) || 0;
            vis.filter(i => itemSubId(i) === String(sub.id)).forEach(i => { catSpent += amountOf(i); });
        });
        catSpent = roundMoney(catSpent);
        const catRemaining = roundMoney(catApproved - catSpent);
        const pct = catApproved > 0 ? Math.min((catSpent / catApproved) * 100, 100) : 0;
        const over = catApproved > 0 && catSpent > catApproved;

        html += `
            <div class="ip-acc budget-cat${isExcluded ? ' excluded' : ''}${openCatIds.has(String(cat.id)) ? ' open' : ''}" data-cat-id="${escapeHtml(String(cat.id))}">
                <div class="ip-acc-header" role="button" tabindex="0">
                    ${ICON_CHEVRON}
                    <span class="ip-acc-title">${escapeHtml(cat.name || 'Unnamed')}</span>
                    ${isExcluded ? '<span class="ip-pill tint-slate">Excluded</span>' : ''}
                    <div class="ip-acc-summary budget-cat-summary">
                        ${planning ? `
                            <span class="budget-cat-amount">${formatMoney(catSpent)} spent</span>
                        ` : `
                            <span class="budget-cat-amount">${formatMoney(catSpent)} / ${formatMoney(catApproved)}</span>
                            <div class="ip-progress budget-cat-progress${over ? ' over' : ''}"><div class="ip-progress-fill" style="width:${pct}%"></div></div>
                            <span class="budget-cat-remaining ${catRemaining >= 0 ? 'pos' : 'neg'}">${formatMoney(catRemaining)}</span>
                        `}
                        ${holdsPayroll ? '' : `<button type="button" class="budget-icon-btn is-delete btn-delete-cat" data-cat-id="${escapeHtml(String(cat.id))}" title="Delete category" aria-label="Delete category">${ICON_TRASH}</button>`}
                    </div>
                </div>
                <div class="ip-acc-body">
                    ${renderSubCategoryTable(subs, vis, cat, approved)}
                </div>
            </div>`;
    });

    container.innerHTML = `<div class="ip-accordion">${html}</div>`;

    // Delegation: einmal pro Container (Container ist pro init frisch)
    if (!container._budgetDelegated) {
        container._budgetDelegated = true;
        container.addEventListener('click', onAccordionClick);
        container.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.ip-acc-header') && !e.target.closest('button')) {
                e.preventDefault();
                e.target.closest('.ip-acc')?.classList.toggle('open');
            }
        });
    }
}

function onAccordionClick(e) {
    const editSubBtn = e.target.closest('.btn-edit-sub');
    if (editSubBtn) { e.stopPropagation(); openAddSubCategoryModal(editSubBtn.dataset.subId); return; }
    const delSubBtn = e.target.closest('.btn-delete-sub');
    if (delSubBtn) { e.stopPropagation(); confirmDeleteSubCategory(delSubBtn.dataset.subId); return; }
    const delCatBtn = e.target.closest('.btn-delete-cat');
    if (delCatBtn) { e.stopPropagation(); confirmDeleteCategory(delCatBtn.dataset.catId); return; }
    const volunteer = e.target.closest('.volunteer-counter');
    if (volunteer) { e.stopPropagation(); showVolunteerDetails(); return; }

    // Subkategorie-Zeile → Items (Volunteer-Subkategorie hat keine Items → Volunteer-Liste)
    const subRow = e.target.closest('.sub-category-row');
    if (subRow) {
        const sub = subCategories.find(s => String(s.id) === String(subRow.dataset.subId));
        if ((sub?.name || '').toLowerCase().includes('volunteer')) showVolunteerDetails();
        else openViewItemsModal(subRow.dataset.subId);
        return;
    }
    const header = e.target.closest('.ip-acc-header');
    if (header) header.closest('.ip-acc')?.classList.toggle('open');
}

function renderSubCategoryTable(subs, vis, cat, approved) {
    if (!subs.length) return '<p class="budget-empty">No subcategories yet</p>';
    const planning = approved === null;

    // Kategorien, deren Einzelbuchungen direkt unter der Unterkategorie eingeblendet werden
    const expandItems = /collection/i.test(cat?.name || '');
    let rows = '';

    subs.forEach(sub => {
        const subItems = vis.filter(i => itemSubId(i) === String(sub.id));
        const spent = roundMoney(subItems.reduce((a, i) => a + amountOf(i), 0));
        const subApproved = approved?.get(String(sub.id)) || 0;
        const remaining = roundMoney(subApproved - spent);
        const pct = subApproved > 0 ? Math.min((spent / subApproved) * 100, 100) : 0;
        const volunteerCounter = (sub.name || '').toLowerCase().includes('volunteer') ? getVolunteerCounter() : '';

        rows += `
            <tr class="sub-category-row clickable" data-sub-id="${escapeHtml(String(sub.id))}">
                <td>
                    <strong>${escapeHtml(sub.name || 'Unnamed')}</strong>${sectionLeaderMeta(sub, subApproved)}
                    ${volunteerCounter}
                </td>
                <td class="num">${planning ? formatMoney(spent) : `${formatMoney(spent)} / ${formatMoney(subApproved)}`}</td>
                <td class="budget-col-progress">
                    ${planning ? '' : `<div class="ip-progress${spent > subApproved && subApproved > 0 ? ' over' : ''}"><div class="ip-progress-fill" style="width:${pct}%"></div></div>`}
                </td>
                <td class="num ${planning ? '' : (remaining >= 0 ? 'pos' : 'neg')}">${planning ? '–' : formatMoney(remaining)}</td>
                <td class="budget-col-action">
                    <button type="button" class="budget-icon-btn btn-edit-sub" data-sub-id="${escapeHtml(String(sub.id))}" title="Edit subcategory" aria-label="Edit subcategory">${ICON_EDIT}</button>
                    ${isPayrollSubCategory(sub) ? '' : `<button type="button" class="budget-icon-btn is-delete btn-delete-sub" data-sub-id="${escapeHtml(String(sub.id))}" title="Delete subcategory" aria-label="Delete subcategory">${ICON_TRASH}</button>`}
                </td>
            </tr>`;

        if (expandItems) {
            [...subItems]
                .sort((a, b) => String(a.Datum || '').localeCompare(String(b.Datum || '')))
                .forEach(item => {
                    const d = String(item.Datum || '').slice(0, 10);
                    rows += `
                        <tr class="budget-item-row">
                            <td class="budget-item-cell">↳ ${escapeHtml(item.Beschreibung || 'Entry')}${d ? ` <span class="budget-item-date">${formatDay(d, DATE_OPTS)}</span>` : ''}</td>
                            <td class="num">${formatMoney(amountOf(item))}</td>
                            <td></td><td></td><td></td>
                        </tr>`;
                });
        }
    });

    return `
        <table class="ip-table budget-sub-table">
            <thead>
                <tr>
                    <th>Subcategory</th>
                    <th class="num">Spent / Budget</th>
                    <th class="budget-col-progress">Progress</th>
                    <th class="num">Remaining</th>
                    <th class="budget-col-action"></th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>`;
}

const feeCfg = (key) => configService.get(key, '');

// Echte, bezahlte Section Leaders — Flag gesetzt, aktiv UND ein Service-Honorar (persönlich oder Standard).
function sectionLeaderCount() {
    const isActive = u => { const a = u.Aktiv; return a === undefined || a === null || a === '' || (a != 0 && a !== '0' && a !== false); };
    return users.filter(u => isSL(u) && isActive(u) && effectiveFee(u, 'sectionLeader', 'service', feeCfg) > 0).length;
}

// Label „(N Section Leaders · $X per person)" — Budget der Subkategorie geteilt durch die Anzahl.
function sectionLeaderMeta(sub, subApproved) {
    if ((sub.name || '').trim().toLowerCase() !== 'section leaders') return '';
    const n = sectionLeaderCount();
    if (n <= 0 || !subApproved) return '';
    return ` <span class="budget-sl-meta">(${n} Section Leaders · ${formatMoney(subApproved / n)} per person)</span>`;
}

// ============================================================
// VOLUNTEER-DIENSTE (eingeteilter Kantor, der dafür nichts bekommt)
// ============================================================

function getVolunteerCounter() {
    return `<button type="button" class="ip-pill tint-green volunteer-counter" title="Show volunteer services">${getVolunteerServices().length} services</button>`;
}

function getVolunteerServices() {
    const dienste = dataService.get('Dienste') || [];
    const allUsers = dataService.get('Benutzer') || [];

    const choirStart = configService.get('choir_season_start') || null;
    const choirEnd = configService.get('choir_season_end') || null;

    // Gezählt wird nur Dienst-Typ 1 (Samstag 17:00) — dort singen Freiwillige statt bezahlter Kantoren.
    const relevantServiceTypes = [1];

    // Freiwillig = eingeteilt, weder Section Leader (über die Payroll bezahlt) noch Staff, und ohne
    // Honorar für diesen Dienst (Stipend-Häkchen aus oder weder persönlicher Satz noch Kantor-Standard)
    // — gleiche Regeln wie Payments.
    const byId = new Map(allUsers.map(u => [String(u.BenutzerID || u.id), u]));
    const isStaff = u => u.Staff === true || u.Staff === 1 || u.Staff === '1';
    const isVolunteer = (u, d) => !isSL(u) && !isStaff(u)
        && !(stipendApplies(d, 'cantor', u) && dutyFee(u, 'cantor', d, feeCfg) > 0);

    const { from, to } = acadRange();
    const today = parishToday();
    const out = [];
    dienste.forEach(d => {
        const kantorId = String(d.BenutzerID || '');
        const cantor = kantorId ? byId.get(kantorId) : null;
        if (!cantor || !isVolunteer(cantor, d)) return;
        const date = d.Datum;
        // Nur gewähltes akademisches Jahr, keine zukünftigen Dienste
        if (!date || date < from || date > to || date > today) return;
        const auswahl = Number(d.Auswahl);
        if (!relevantServiceTypes.includes(auswahl)) return;
        const withChoir = d.WithChoir === true || d.WithChoir === 'true' || d.WithChoir === 1;
        if (withChoir && choirStart && choirEnd && date >= choirStart && date <= choirEnd) return;   // Chor übernimmt
        out.push({ date, time: d.Uhrzeit, type: auswahl, kantorName: `${cantor.Vorname || ''} ${cantor.Nachname || ''}`.trim() || 'Unknown' });
    });
    return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

function showVolunteerDetails() {
    const services = getVolunteerServices();
    const byKantor = new Map();
    services.forEach(s => byKantor.set(s.kantorName, (byKantor.get(s.kantorName) || 0) + 1));

    const rows = services.map(s => `
        <tr>
            <td>${s.date ? formatDay(s.date, DATE_OPTS) : '–'}</td>
            <td>${s.time ? formatClock(s.time) : '–'}</td>
            <td>${escapeHtml(getTypeName(Number(s.type)) || '')}</td>
            <td><strong>${escapeHtml(s.kantorName)}</strong></td>
        </tr>`).join('');
    const summary = [...byKantor].map(([name, n]) => `<span class="ip-pill tint-slate">${escapeHtml(name)}: ${n}</span>`).join('');

    currentSubCategoryId = null;
    $('#viewItemsTitle').textContent = `Volunteer Services (${services.length})`;
    $('#viewItemsContent').innerHTML = `
        <div class="budget-pill-row">${summary}</div>
        <table class="data-table budget-items-table">
            <thead><tr><th>Date</th><th>Time</th><th>Service</th><th>Volunteer</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="4" class="budget-empty">No volunteer services yet.</td></tr>'}</tbody>
        </table>`;
    const addBtn = $('#btnAddItemFromModal');
    if (addBtn) addBtn.hidden = true;
    modalManager.open('viewItemsModal');
}

// ============================================================
// VIEW ITEMS MODAL
// ============================================================

function subCategoryName(item) {
    return subCategories.find(s => String(s.id) === itemSubId(item))?.name || '–';
}

function openViewItemsModal(subId) {
    currentSubCategoryId = subId;
    const isOutstanding = subId === OUTSTANDING_VIEW;
    const sub = subCategories.find(s => String(s.id) === String(subId));
    const subItems = isOutstanding
        ? visibleItems().filter(isUnpaid)
        : visibleItems().filter(i => itemSubId(i) === String(subId));

    $('#viewItemsTitle').textContent = isOutstanding
        ? `Outstanding / Unpaid (${groupPayrollChecks(subItems).length})`
        : (sub?.name || 'Items');
    const addBtn = $('#btnAddItemFromModal');
    if (addBtn) addBtn.hidden = isOutstanding;

    const content = $('#viewItemsContent');
    if (!subItems.length) {
        content.innerHTML = isOutstanding
            ? '<p class="budget-empty">Nothing outstanding — everything is paid.</p>'
            : '<p class="budget-empty">No items yet. Click “Add Item” to add one.</p>';
    } else {
        const sorted = [...subItems].sort((a, b) => (a.Datum || '').localeCompare(b.Datum || ''));
        // Outstanding: ein Timesheet / Check Request = ein Scheck = eine Zeile
        const checkRow = (g) => {
            const dates = g.items.map(i => i.Datum).filter(Boolean).sort();
            const from = dates[0], to = dates[dates.length - 1];
            const total = roundMoney(g.items.reduce((s, i) => s + amountOf(i), 0));
            const subs = [...new Set(g.items.map(subCategoryName))].join(', ');
            const ids = escapeHtml(g.items.map(itemId).join(','));
            return `
                    <tr>
                        <td>${from ? formatDay(from, DATE_OPTS) + (to && to !== from ? ` – ${formatDay(to, DATE_OPTS)}` : '') : '–'}</td>
                        <td>${escapeHtml(subs)}</td>
                        <td>${escapeHtml(payrollCheckLabel(g))}<div class="budget-item-note">${escapeHtml(g.key)}</div></td>
                        <td class="num">${formatMoney(total)}</td>
                        <td>
                            <button type="button" class="ip-pill tint-amber budget-paid-toggle" data-item-ids="${ids}" title="Mark the whole check as paid">Unpaid</button>
                        </td>
                        <td class="budget-col-actions"><span class="budget-auto-hint" title="One check — all entries of this timesheet">Payroll</span></td>
                    </tr>`;
        };
        const rows = (isOutstanding ? groupPayrollChecks(sorted) : sorted.map(i => ({ key: null, items: [i] })))
            .map(g => g.key ? checkRow(g) : g.items[0])
            .map(item => {
                if (typeof item === 'string') return item;
                const id = escapeHtml(itemId(item));
                const amount = amountOf(item);
                const paid = isPaid(item);
                const auto = isAutoPayrollLine(item);
                return `
                    <tr>
                        <td>${item.Datum ? formatDay(item.Datum, DATE_OPTS) : '–'}</td>
                        ${isOutstanding ? `<td>${escapeHtml(subCategoryName(item))}</td>` : ''}
                        <td>${escapeHtml(item.Beschreibung || '–')}${item.Notiz ? `<div class="budget-item-note">${escapeHtml(item.Notiz)}</div>` : ''}</td>
                        <td class="num ${amount < 0 ? 'pos' : ''}">${amount < 0 ? '+' : ''}${formatMoney(Math.abs(amount))}</td>
                        <td>
                            <button type="button" class="ip-pill ${paid ? 'tint-green' : 'tint-amber'} budget-paid-toggle" data-item-id="${id}" title="Click to toggle">
                                ${paid ? 'Paid' : 'Unpaid'}
                            </button>
                        </td>
                        <td class="budget-col-actions">
                            ${auto ? `<span class="budget-auto-hint" title="Automatic payroll line — follows the service assignments in Payments">Payroll</span>` : `
                            <button type="button" class="budget-icon-btn btn-edit-item" data-item-id="${id}" title="Edit" aria-label="Edit">${ICON_EDIT}</button>
                            <button type="button" class="budget-icon-btn is-delete btn-delete-item" data-item-id="${id}" title="Delete" aria-label="Delete">${ICON_TRASH}</button>`}
                        </td>
                    </tr>`;
            }).join('');

        content.innerHTML = `
            <table class="data-table budget-items-table">
                <thead>
                    <tr>
                        <th>Date</th>
                        ${isOutstanding ? '<th>Subcategory</th>' : ''}
                        <th>Description</th>
                        <th class="num">Amount</th>
                        <th>Status</th>
                        <th class="budget-col-actions"></th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>`;
    }

    if (!content._itemsDelegated) {
        content._itemsDelegated = true;
        content.addEventListener('click', (e) => {
            const editBtn = e.target.closest('.btn-edit-item');
            if (editBtn) { e.stopPropagation(); openEditItemModal(editBtn.dataset.itemId); return; }
            const delBtn = e.target.closest('.btn-delete-item');
            if (delBtn) { e.stopPropagation(); confirmDeleteItem(delBtn.dataset.itemId); return; }
            const paidBadge = e.target.closest('.budget-paid-toggle');
            if (paidBadge) { e.stopPropagation(); paidBadge.dataset.itemIds ? markCheckPaid(paidBadge.dataset.itemIds.split(',')) : toggleItemPaidStatus(paidBadge.dataset.itemId); }
        });
    }

    if (!modalManager.isOpen('viewItemsModal')) modalManager.open('viewItemsModal');
}

// ============================================================
// ADD/EDIT ITEM
// ============================================================

function openAddItemModal(preselectedSubId = null) {
    const select = $('#itemSubCategory');
    select.innerHTML = '<option value="">Select subcategory…</option>' + categories.map(cat => {
        const subs = subCategories.filter(s => String(s.main_category_id) === String(cat.id));
        if (!subs.length) return '';
        return `<optgroup label="${escapeHtml(cat.name || 'Unnamed')}">${subs.map(sub =>
            `<option value="${escapeHtml(String(sub.id))}">${escapeHtml(sub.name || 'Unnamed')}</option>`).join('')}</optgroup>`;
    }).join('');

    select.value = preselectedSubId && preselectedSubId !== OUTSTANDING_VIEW ? String(preselectedSubId) : '';
    $('#itemDescription').value = '';
    $('#itemAmount').value = '';
    itemDateCtrl?.setValue(parishToday());
    $('#itemIsIncome').checked = false;
    setPaidToggle(false);
    $('#itemNotes').value = '';

    $('#addItemTitle').textContent = 'Add Budget Item';
    $('#itemSave').onclick = saveNewItem;
    modalManager.open('addItemModal');
}

function openEditItemModal(id) {
    const item = items.find(i => itemId(i) === String(id));
    if (!item) return;
    if (isAutoPayrollLine(item)) {
        notify.warning('Automatic payroll lines follow the service assignments in Payments and cannot be edited here.');
        return;
    }
    openAddItemModal(itemSubId(item));
    $('#itemDescription').value = item.Beschreibung || '';
    $('#itemAmount').value = Math.abs(amountOf(item)) || '';
    itemDateCtrl?.setValue(String(item.Datum || '').slice(0, 10));
    $('#itemIsIncome').checked = amountOf(item) < 0;
    setPaidToggle(isPaid(item));
    $('#itemNotes').value = item.Notiz || '';
    $('#addItemTitle').textContent = 'Edit Item';
    $('#itemSave').onclick = () => saveEditItem(id);
}

async function saveNewItem() {
    const fields = getItemFormData();
    if (!fields || writing) return;
    await withWriting($('#itemSave'), async () => {
        const result = await apiJson('/api/db-proxy.php?table=BudgetItems', { method: 'POST', body: { fields } });
        if (!insertedId(result)) throw new Error('No ID returned');
        notify.success('Item added');
        modalManager.close('addItemModal');
        afterWrite();
    }, 'Error saving item');
}

async function saveEditItem(id) {
    const fields = getItemFormData();
    if (!fields || writing) return;
    await withWriting($('#itemSave'), async () => {
        await apiJson(`/api/db-proxy.php?table=BudgetItems&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields } });
        notify.success('Item updated');
        modalManager.close('addItemModal');
        afterWrite();
    }, 'Error updating item');
}

function getItemFormData() {
    const subCategoryId = $('#itemSubCategory').value;
    const description = $('#itemDescription').value.trim();
    let amount = parseFloat($('#itemAmount').value);
    const date = itemDateCtrl?.getValue();

    if (!subCategoryId || !description || isNaN(amount) || !date) {
        notify.error('Please fill all required fields');
        return null;
    }
    // Betrag immer positiv eingeben; Gutschriften über den Income-Haken (→ negativ gespeichert).
    if (amount <= 0) {
        notify.error('Amount must be greater than 0 — use “This is income” for credits.');
        return null;
    }
    amount = roundMoney(amount);
    if ($('#itemIsIncome').checked) amount = -amount;

    return {
        BudgetLineID: parseInt(subCategoryId, 10),
        Beschreibung: description,
        Betrag: amount,
        Datum: date,
        Paid: $('#itemPaid').value === 'true',
        Notiz: $('#itemNotes').value.trim()
    };
}

// ============================================================
// PAID STATUS
// ============================================================

async function toggleItemPaidStatus(id) {
    const key = String(id);
    if (togglingPaid.has(key)) return;
    const item = items.find(i => itemId(i) === key);
    if (!item) return;
    togglingPaid.add(key);
    try {
        await apiJson(`/api/db-proxy.php?table=BudgetItems&id=${encodeURIComponent(key)}`, { method: 'PUT', body: { fields: { Paid: !isPaid(item) } } });
        notify.success(!isPaid(item) ? 'Marked as paid' : 'Marked as unpaid');
        afterWrite();
    } catch (error) {
        logger.error('[Budget] Failed to update paid status:', error);
        notify.error('Could not update the status: ' + error.message);
    } finally {
        togglingPaid.delete(key);
    }
}

/** Ganzen Scheck (alle Buchungen eines Timesheets) auf Paid setzen. */
async function markCheckPaid(ids) {
    const key = 'check:' + ids.join(',');
    if (togglingPaid.has(key)) return;
    togglingPaid.add(key);
    try {
        for (const id of ids) {
            await apiJson(`/api/db-proxy.php?table=BudgetItems&id=${encodeURIComponent(id)}`, { method: 'PUT', body: { fields: { Paid: true } } });
        }
        notify.success(`Marked as paid (${ids.length} ${ids.length === 1 ? 'entry' : 'entries'})`);
        afterWrite();
    } catch (error) {
        logger.error('[Budget] Failed to mark check as paid:', error);
        notify.error('Could not update the status: ' + error.message);
        afterWrite();
    } finally {
        togglingPaid.delete(key);
    }
}

// ============================================================
// DELETE
// ============================================================

async function confirmDeleteItem(id) {
    const item = items.find(i => itemId(i) === String(id));
    if (!item || writing) return;
    if (isAutoPayrollLine(item)) {
        notify.warning('Automatic payroll lines follow the service assignments in Payments — change the service there.');
        return;
    }
    const ok = await confirm({ message: `Delete “${item.Beschreibung || 'this item'}” (${formatMoney(Math.abs(amountOf(item)))})?`, danger: true, confirmText: 'Delete' });
    if (!ok) return;
    await withWriting(null, async () => {
        await apiJson(`/api/db-proxy.php?table=BudgetItems&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        notify.success('Item deleted');
        afterWrite();
    }, 'Error deleting item');
}

async function confirmDeleteSubCategory(subId) {
    const sub = subCategories.find(s => String(s.id) === String(subId));
    if (!sub || writing) return;
    if (isPayrollSubCategory(sub)) {
        notify.warning(`“${sub.name}” holds the payroll from Payments and cannot be deleted.`);
        return;
    }
    const n = items.filter(i => itemSubId(i) === String(subId)).length;
    const ok = await confirm({
        title: 'Delete subcategory',
        message: `Delete “${sub.name || 'this subcategory'}”?`,
        details: n ? `Its ${n} item(s) are kept but no longer shown in Budget New.` : undefined,
        danger: true, confirmText: 'Delete'
    });
    if (!ok) return;
    await withWriting(null, async () => {
        await apiJson(`/api/db-proxy.php?table=BudgetLines&id=${encodeURIComponent(subId)}`, { method: 'PUT', body: { fields: { Active: 0 } } });
        notify.success('Subcategory deleted');
        afterWrite();
    }, 'Delete failed');
}

async function confirmDeleteCategory(catId) {
    const cat = categories.find(c => String(c.id) === String(catId));
    if (!cat || writing) return;
    const subs = subCategories.filter(s => String(s.main_category_id) === String(catId));
    if (subs.some(isPayrollSubCategory)) {
        notify.warning(`“${cat.name}” contains payroll subcategories and cannot be deleted.`);
        return;
    }
    const ok = await confirm({
        title: 'Delete category',
        message: `Delete “${cat.name || 'this category'}”${subs.length ? ` and its ${subs.length} subcategorie(s)` : ''}?`,
        danger: true, confirmText: 'Delete'
    });
    if (!ok) return;
    await withWriting(null, async () => {
        for (const sub of subs) {
            await apiJson(`/api/db-proxy.php?table=BudgetLines&id=${encodeURIComponent(sub.id)}`, { method: 'PUT', body: { fields: { Active: 0 } } });
        }
        await apiJson(`/api/db-proxy.php?table=BudgetAreas&id=${encodeURIComponent(catId)}`, { method: 'PUT', body: { fields: { Active: 0 } } });
        notify.success('Category deleted');
        afterWrite();
    }, 'Delete failed');
}

// ============================================================
// ADD CATEGORY / SUBCATEGORY
// ============================================================

function openAddMainCategoryModal() {
    $('#mainCategoryName').value = '';
    modalManager.open('addMainCategoryModal');
}

async function saveMainCategory() {
    const name = $('#mainCategoryName').value.trim();
    if (!name) { notify.error('Please enter a category name'); return; }
    if (writing) return;
    await withWriting($('#mainCategorySave'), async () => {
        const seq = Math.max(0, ...categories.map(c => Number(c.sequence) || 0)) + 1;
        const result = await apiJson('/api/db-proxy.php?table=BudgetAreas', { method: 'POST', body: { fields: { name, sequence: seq, Active: 1 } } });
        if (!insertedId(result)) throw new Error('No ID returned');
        notify.success('Category added');
        modalManager.close('addMainCategoryModal');
        afterWrite();
    }, 'Error saving category');
}

let editingSubId = null;

/** Konten für den Dialog: „6437 · Music Supplies" (nur hier sind Kontonummern zu sehen). */
function accountOptions(selected) {
    const list = accounts.filter(a => !Number(a.IsGroup) && (Number(a.Active ?? 1) !== 0 || String(a.id) === String(selected)))
        .sort((a, b) => String(a.Code).localeCompare(String(b.Code), undefined, { numeric: true }));
    return '<option value="">— no account yet —</option>' + list.map(a =>
        `<option value="${escapeHtml(String(a.id))}"${String(a.id) === String(selected ?? '') ? ' selected' : ''}>${escapeHtml(a.Code)} · ${escapeHtml(a.Name || '')}</option>`).join('');
}

/** Neue Unterkategorie (ohne subId) bzw. bestehende bearbeiten: Kategorie, Name, Konto, gewünschtes Budget. */
function openAddSubCategoryModal(subId = null) {
    const sub = subId ? subCategories.find(s => String(s.id) === String(subId)) : null;
    editingSubId = sub ? String(sub.id) : null;
    $('#subCategoryParent').innerHTML = '<option value="">Select main category…</option>'
        + categories.map(cat => `<option value="${escapeHtml(String(cat.id))}">${escapeHtml(cat.name || 'Unnamed')}</option>`).join('');
    $('#subCategoryParent').value = sub ? String(sub.main_category_id ?? '') : '';
    $('#subCategoryName').value = sub?.name || '';
    $('#subCategoryAccount').innerHTML = accountOptions(sub?.AccountID);
    $('#subCategoryDesired').value = sub && Number(sub.Requested) ? sub.Requested : '';
    $('#subCategoryTitle').textContent = sub ? 'Edit Subcategory' : 'Add Subcategory';
    modalManager.open('addSubCategoryModal');
}

async function saveSubCategory() {
    const parentId = $('#subCategoryParent').value;
    const name = $('#subCategoryName').value.trim();
    if (!parentId || !name) { notify.error('Please fill the required fields'); return; }
    if (writing) return;
    const area = categories.find(c => String(c.id) === String(parentId));
    const fields = {
        AreaID: parseInt(parentId, 10),
        Area: area?.name || null,
        Name: name,
        AccountID: parseInt($('#subCategoryAccount').value, 10) || null,
        Requested: roundMoney(parseFloat($('#subCategoryDesired').value) || 0) || null,
    };
    await withWriting($('#subCategorySave'), async () => {
        if (editingSubId) {
            await apiJson(`/api/db-proxy.php?table=BudgetLines&id=${encodeURIComponent(editingSubId)}`, { method: 'PUT', body: { fields } });
            notify.success('Subcategory updated');
        } else {
            const result = await apiJson('/api/db-proxy.php?table=BudgetLines', { method: 'POST', body: { fields: { ...fields, Active: 1 } } });
            if (!insertedId(result)) throw new Error('No ID returned');
            notify.success('Subcategory added');
        }
        modalManager.close('addSubCategoryModal');
        afterWrite();
    }, 'Error saving subcategory');
}

// ============================================================
// EVENT LISTENERS (frisches Markup pro init → hängen am neuen DOM)
// ============================================================

function setupEventListeners() {
    const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };

    itemDateCtrl = attachUsDateInput($('#itemDate'));
    on('#btnAddItem', 'click', () => openAddItemModal());
    on('#btnAddMainCategory', 'click', openAddMainCategoryModal);
    on('#btnAddSubCategory', 'click', () => openAddSubCategoryModal());
    on('#budgetPrevYear', 'click', () => changeBudgetYear(-1));
    on('#budgetNextYear', 'click', () => changeBudgetYear(1));
    on('#btnOutstanding', 'click', () => openViewItemsModal(OUTSTANDING_VIEW));
    on('#btnBudgetPlanning', 'click', () => {
        setPlanStore(PLAN_STORE);
        updateBudgetPlanningData(categories, subCategories, items);
        openBudgetPlanningModal();
    });
    on('#btnFinancialReport', 'click', () => {
        updateFinancialReportData(categories, subCategories, items, reportOptions());
        openFinancialReportModal();
    });

    // Check Request

    // Add Item
    on('#itemCancel', 'click', () => modalManager.close('addItemModal'));
    on('#paidToggle', 'click', () => setPaidToggle($('#itemPaid').value !== 'true'));

    // Kategorie / Subkategorie
    on('#mainCategoryCancel', 'click', () => modalManager.close('addMainCategoryModal'));
    on('#mainCategorySave', 'click', saveMainCategory);
    on('#subCategoryCancel', 'click', () => modalManager.close('addSubCategoryModal'));
    on('#subCategorySave', 'click', saveSubCategory);

    // View Items
    on('#viewItemsClose', 'click', () => modalManager.close('viewItemsModal'));
    on('#btnAddItemFromModal', 'click', () => openAddItemModal(currentSubCategoryId));   // öffnet über dem Items-Modal

    // Schließen-X aller Budget-Modale
    $$('.budget-modal .modal-close').forEach(btn => {
        btn.addEventListener('click', () => {
            const modal = btn.closest('.budget-modal');
            if (modal) modalManager.close(modal);
        });
    });
}

function setPaidToggle(paid) {
    $('#itemPaid').value = paid ? 'true' : 'false';
    const toggle = $('#paidToggle');
    if (!toggle) return;
    toggle.classList.toggle('tint-green', paid);
    toggle.classList.toggle('tint-amber', !paid);
    toggle.textContent = paid ? 'Paid' : 'Not paid';
    toggle.setAttribute('aria-pressed', paid ? 'true' : 'false');
}

function setBudgetYear(y) {
    acadStartYear = y;
    try { localStorage.setItem(LS_BUDGET_YEAR, String(y)); } catch { /* quota */ }
}

function changeBudgetYear(delta) {
    const currentAcad = academicYear().startYear;
    const next = acadStartYear + delta;
    if (Math.abs(next - currentAcad) > 10) return;   // sinnvolle Grenzen
    setBudgetYear(next);
    refreshState();
    render();
}

// ============================================================
// HELPERS
// ============================================================

/** Nach bestätigtem Write: Cache ist per interceptor aktuell → State neu lesen und rendern. */
function afterWrite() {
    refreshState();
    render();
    if (currentSubCategoryId && modalManager.isOpen('viewItemsModal')) openViewItemsModal(currentSubCategoryId);
}

/** Schreibende Aktion mit Doppel-Submit-Schutz, Button-Sperre und Fehlermeldung. */
async function withWriting(btn, fn, errorMsg) {
    if (writing) return;
    writing = true;
    if (btn) btn.disabled = true;
    try {
        await fn();
    } catch (error) {
        logger.error(`[Budget] ${errorMsg}:`, error);
        notify.error(`${errorMsg}: ${error.message}`);
    } finally {
        writing = false;
        if (btn) btn.disabled = false;
    }
}

// ============================================================
// CLEANUP — Teilmodul-Ressourcen freigeben (falls app.js es aufruft)
// ============================================================
export function cleanup() {
    try { cleanupFinancialReport?.(); } catch { /* noop */ }
    try { cleanupBudgetPlanning?.(); } catch { /* noop */ }
}
