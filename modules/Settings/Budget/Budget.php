<?php
/**
 * /modules/Settings/Budget/Budget.php
 * Budget (seit 30.09.2026 auf dem Kontenplan, zuerst als „Budget New"; löst modules/Budget/Budget.php ab):
 * Kategorien = BudgetAreas, Unterkategorien = BudgetLines (jede mit genau einem Konto, das nur im
 * Unterkategorie-Dialog zu sehen ist), Planung = BudgetLinePlan. Logik: Budget.js.
 * Modal-IDs wie früher, damit BudgetPlanning/FinancialReport (modules/Budget/) passen.
 *
 * Layout nach dem Services-Standard (styles/module-layout.css): Toolbar-Karte, darunter
 * Summen-Karten (ip-summary aus components.css) und die Kategorien als Akkordeon (ip-acc).
 * Modale: .budget-modal über den modal-manager (Position/Abdunklung aus components.css).
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
$perms = $_SESSION['user']['permissions'] ?? [];
if (empty($perms['Admin']) && empty($perms['Budget'])) { http_response_code(403); die('Not allowed'); }
?>
<div id="budgetnew-module" class="module-container">
    <header class="module-header">
        <h1>Budget</h1>
    </header>

    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary budget-year-btn" id="budgetPrevYear" title="Previous season" aria-label="Previous season">&#8249;</button>
                <div class="field-group">
                    <label>Season (Jul–Jun)</label>
                    <span class="budget-year-label" id="budgetYearLabel"></span>
                </div>
                <button type="button" class="btn btn-secondary budget-year-btn" id="budgetNextYear" title="Next season" aria-label="Next season">&#8250;</button>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="btnOutstanding" title="All unpaid items">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                    Outstanding <span class="budget-count" id="outstandingCount">0</span>
                </button>
                <button type="button" class="btn btn-secondary" id="btnBudgetPlanning" title="Plan the budget for a season">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                    Annual Planning
                </button>
                <button type="button" class="btn btn-secondary" id="btnFinancialReport">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 14l4-4 4 4 5-5"/></svg>
                    Financial Report
                </button>
                <button type="button" class="btn btn-secondary" id="btnAddMainCategory">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    Category
                </button>
                <button type="button" class="btn btn-secondary" id="btnAddSubCategory">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    Subcategory
                </button>
                <button type="button" class="btn btn-primary" id="btnAddItem">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    Add Item
                </button>
            </div>
        </div>
    </div>

    <div class="ip-summary-grid budget-summary">
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Requested</span><span class="ip-summary-value" id="totalDesired">–</span></div>
        </div>
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Approved</span><span class="ip-summary-value" id="totalApproved">–</span></div>
        </div>
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Spent</span><span class="ip-summary-value" id="totalSpent">–</span></div>
        </div>
        <div class="ip-summary-card" id="totalRemainingCard">
            <div class="ip-summary-text"><span class="ip-summary-label">Remaining</span><span class="ip-summary-value" id="totalRemaining">–</span></div>
        </div>
    </div>

    <div id="budgetContainer">
        <div class="budget-empty">Loading budget data…</div>
    </div>
</div>

<!-- Add/Edit Item Dialog -->
<div id="addItemModal" class="budget-modal">
    <div class="modal-container">
        <div class="modal-header">
            <h2 id="addItemTitle">Add Budget Item</h2>
            <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body budget-form">
            <div class="field-group">
                <label for="itemSubCategory">Subcategory</label>
                <select id="itemSubCategory" class="field-select" required></select>
            </div>
            <div class="field-group">
                <label for="itemDescription">Description</label>
                <input type="text" id="itemDescription" class="field-input" placeholder="e.g. sheet music, guest singer…" required>
            </div>
            <div class="budget-form-row">
                <div class="field-group">
                    <label for="itemAmount">Amount ($)</label>
                    <input type="number" id="itemAmount" class="field-input" step="0.01" min="0" placeholder="150.00" required>
                </div>
                <div class="field-group">
                    <label for="itemDate">Date</label>
                    <input type="text" id="itemDate" class="field-input" required>
                </div>
            </div>
            <label class="checkbox-inline">
                <input type="checkbox" id="itemIsIncome">
                <span>This is income (e.g. a donation)</span>
            </label>
            <div class="field-group">
                <label>Payment status</label>
                <div><button type="button" id="paidToggle" class="ip-pill tint-amber budget-paid-switch" aria-pressed="false">Not paid</button></div>
                <input type="hidden" id="itemPaid" value="false">
            </div>
            <div class="field-group">
                <label for="itemNotes">Notes (optional)</label>
                <textarea id="itemNotes" class="field-input" rows="2"></textarea>
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="itemCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="itemSave">Save Item</button>
        </div>
    </div>
</div>

<!-- Add Subcategory Dialog -->
<div id="addSubCategoryModal" class="budget-modal">
    <div class="modal-container">
        <div class="modal-header">
            <h2 id="subCategoryTitle">Add Subcategory</h2>
            <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body budget-form">
            <div class="field-group">
                <label for="subCategoryParent">Main category</label>
                <select id="subCategoryParent" class="field-select" required></select>
            </div>
            <div class="field-group">
                <label for="subCategoryName">Subcategory name</label>
                <input type="text" id="subCategoryName" class="field-input" placeholder="e.g. Christmas Concert…" required>
            </div>
            <div class="field-group">
                <label for="subCategoryAccount">Account (parish chart of accounts)</label>
                <select id="subCategoryAccount" class="field-select"></select>
            </div>
            <div class="field-group">
                <label for="subCategoryDesired">Requested budget ($)</label>
                <input type="number" id="subCategoryDesired" class="field-input" step="0.01" min="0" placeholder="2200.00">
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="subCategoryCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="subCategorySave">Save</button>
        </div>
    </div>
</div>

<!-- Add Main Category Dialog -->
<div id="addMainCategoryModal" class="budget-modal">
    <div class="modal-container budget-modal-small">
        <div class="modal-header">
            <h2>Add Main Category</h2>
            <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body budget-form">
            <div class="field-group">
                <label for="mainCategoryName">Category name</label>
                <input type="text" id="mainCategoryName" class="field-input" placeholder="e.g. Orchestra, Scores…" required>
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="mainCategoryCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="mainCategorySave">Save</button>
        </div>
    </div>
</div>

<!-- View Items Dialog -->
<div id="viewItemsModal" class="budget-modal">
    <div class="modal-container budget-modal-large">
        <div class="modal-header">
            <h2 id="viewItemsTitle">Items</h2>
            <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body" id="viewItemsContent"></div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="btnAddItemFromModal">Add Item</button>
            <button type="button" class="btn btn-primary" id="viewItemsClose">Close</button>
        </div>
    </div>
</div>

<!-- Financial Report Modal -->
<div id="financialReportModal" class="budget-modal">
    <div class="modal-container modal-xl">
        <div class="modal-header">
            <h2>Financial Report</h2>
            <button type="button" class="modal-close fr-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
            <div class="fr-controls">
                <div class="filter-group fr-range-group">
                    <button type="button" class="filter-btn active" data-range="all">All time</button>
                    <button type="button" class="filter-btn" data-range="ytd">This season</button>
                    <button type="button" class="filter-btn" data-range="last12">Last 12 months</button>
                    <button type="button" class="filter-btn" data-range="custom">Custom</button>
                </div>
                <div class="fr-export-group">
                    <button type="button" id="frExportCsv" class="btn btn-secondary">Export CSV</button>
                    <button type="button" id="frExportPdf" class="btn btn-primary">Export PDF</button>
                </div>
            </div>
            <div class="fr-custom-row" id="frCustomRow" hidden>
                <div class="field-group"><label for="frCustomFrom">From</label><input type="text" id="frCustomFrom" class="field-input"></div>
                <div class="field-group"><label for="frCustomTo">To</label><input type="text" id="frCustomTo" class="field-input"></div>
            </div>

            <section class="fr-section">
                <h3>Overview</h3>
                <div class="fr-kpi-grid">
                    <div class="fr-kpi"><div class="fr-kpi-label">Approved</div><div class="fr-kpi-value" id="frKpiApproved">—</div></div>
                    <div class="fr-kpi"><div class="fr-kpi-label">Spent</div><div class="fr-kpi-value" id="frKpiSpent">—</div></div>
                    <div class="fr-kpi"><div class="fr-kpi-label">Income</div><div class="fr-kpi-value" id="frKpiIncome">—</div></div>
                    <div class="fr-kpi highlight"><div class="fr-kpi-label">Net Remaining</div><div class="fr-kpi-value" id="frKpiRemaining">—</div></div>
                    <div class="fr-kpi"><div class="fr-kpi-label">Unpaid</div><div class="fr-kpi-value" id="frKpiUnpaid">—</div></div>
                    <div class="fr-kpi"><div class="fr-kpi-label">Utilization</div><div class="fr-kpi-value" id="frKpiUtil">—</div></div>
                </div>
            </section>

            <section class="fr-section">
                <h3>Income — Collections &amp; Donations</h3>
                <table class="data-table fr-table">
                    <thead><tr><th>Date</th><th>Description</th><th>Source</th><th class="num">Amount</th></tr></thead>
                    <tbody id="frIncomeBody"></tbody>
                    <tfoot><tr><td colspan="3" class="right"><strong>Total</strong></td><td class="num"><strong id="frIncomeTotal">—</strong></td></tr></tfoot>
                </table>
            </section>

            <section class="fr-section">
                <h3>By Category</h3>
                <div class="fr-chart-wrap"><canvas id="frCategoryChart"></canvas></div>
                <table class="data-table fr-table">
                    <thead><tr><th>Category</th><th class="num">Approved</th><th class="num">Spent</th><th>Utilization</th><th class="num">Remaining</th></tr></thead>
                    <tbody id="frCategoriesBody"></tbody>
                </table>
            </section>

            <section class="fr-section">
                <h3>Monthly Trend</h3>
                <div class="fr-chart-wrap tall"><canvas id="frMonthlyChart"></canvas></div>
            </section>

            <section class="fr-section">
                <h3>Outstanding / Unpaid</h3>
                <table class="data-table fr-table">
                    <thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="num">Amount</th></tr></thead>
                    <tbody id="frUnpaidBody"></tbody>
                    <tfoot><tr><td colspan="3" class="right"><strong>Total outstanding</strong></td><td class="num"><strong id="frUnpaidTotal">—</strong></td></tr></tfoot>
                </table>
            </section>

            <section class="fr-section">
                <h3>Payroll — monthly (total per person)</h3>
                <p class="fr-sub">Payroll items for section leaders, cantors and organists summed per person and month — no individual line items.</p>
                <div class="fr-scroll-x"><table class="data-table fr-table fr-leader-table" id="frLeaderTable">
                    <thead id="frLeaderHead"></thead>
                    <tbody id="frLeaderBody"></tbody>
                    <tfoot id="frLeaderFoot"></tfoot>
                </table></div>
            </section>

            <section class="fr-section">
                <h3>Volunteer Coverage</h3>
                <div id="frVolunteerBox"></div>
            </section>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="frClose">Close</button>
        </div>
    </div>
</div>

<!-- Jahresplanung-Modal: Folgejahr planen basierend auf Ist-Verbrauch -->
<div id="budgetPlanningModal" class="budget-modal">
    <div class="modal-container modal-xl bp-modal">
        <div class="modal-header">
            <h2>Annual Planning</h2>
            <button type="button" class="modal-close bp-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
            <div class="bp-controls">
                <div class="field-group">
                    <label for="bpPlanYear">Budget period (academic year)</label>
                    <select id="bpPlanYear" class="field-select"></select>
                </div>
                <span class="bp-hint">Based on the prior year's approved budget &amp; actuals (Jul–Jun).</span>
                <span class="bp-hint bp-readonly-hint" id="bpReadOnlyHint" hidden>View only — only admins can edit and finalize the annual plan.</span>
                <button type="button" class="btn btn-secondary" id="bpPrefill">Prefill from actuals</button>
            </div>
            <div class="bp-layout">
                <div class="bp-main">
                    <div class="fr-scroll-x"><table class="data-table fr-table bp-table">
                        <thead><tr>
                            <th>Category / Subcategory</th>
                            <th class="num" id="bpColPrevApproved">Prev-year approved</th>
                            <th class="num" id="bpColPrevSpent">Prev-year actual</th>
                            <th class="num" id="bpColPlan">Plan</th>
                            <th>Note</th>
                        </tr></thead>
                        <tbody id="bpBody"></tbody>
                        <tfoot id="bpFoot"></tfoot>
                    </table></div>
                </div>
                <aside class="bp-calc" id="bpCalc">
                    <!-- Calculator is rendered by BudgetPlanning.js -->
                </aside>
            </div>
        </div>
        <div class="modal-footer">
            <span class="bp-status-badge draft" id="bpStatusBadge">Draft</span>
            <span class="bp-total" id="bpTotalLabel"></span>
            <button type="button" class="btn btn-secondary bp-close">Close</button>
            <button type="button" class="btn btn-secondary" id="bpReopen" hidden>Reopen</button>
            <button type="button" class="btn btn-secondary" id="bpSave" hidden>Save draft</button>
            <button type="button" class="btn btn-primary" id="bpFinalize" hidden>Finalize plan</button>
        </div>
    </div>
</div>
