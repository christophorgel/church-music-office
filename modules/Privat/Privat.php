<?php
/**
 * /modules/Privat/Privat.php
 * Private Income — zusätzliche Einkünfte (Hochzeiten, Beerdigungen, Recitals …)
 *
 * Layout nach dem Services-Standard (styles/module-layout.css): Toolbar-Karte, Summen-Karten
 * (ip-summary aus components.css), Aufschlüsselung, Tabelle. Modal über den modal-manager.
 * Daten: Tabelle PrivatEinkommen, serverseitig nur mit Permission `Privat` (api/table-acl.php).
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
if (empty($_SESSION['user']['permissions']['Privat'])) {
    http_response_code(403);
    die('Not allowed');
}
?>
<div id="privat-module" class="module-container">
    <header class="module-header">
        <h1>Private Income</h1>
    </header>

    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary privat-year-btn" id="privatPrevYear" title="Previous year" aria-label="Previous year">&#8249;</button>
                <div class="field-group">
                    <label for="privatYear">Year</label>
                    <select id="privatYear" class="field-select field-select-small"></select>
                </div>
                <button type="button" class="btn btn-secondary privat-year-btn" id="privatNextYear" title="Next year" aria-label="Next year">&#8250;</button>
                <div class="field-group">
                    <label for="privatSearch">Search</label>
                    <input type="search" id="privatSearch" class="field-input" placeholder="Type, source or note" autocomplete="off">
                </div>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="privatExportBtn" title="Download the selected year as CSV">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    Export CSV
                </button>
                <button type="button" class="btn btn-primary" id="privatAddBtn">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    Add Entry
                </button>
            </div>
        </div>
    </div>

    <div class="ip-summary-grid privat-summary">
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Total</span><span class="ip-summary-value" id="privatTotal">–</span></div>
        </div>
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Entries</span><span class="ip-summary-value" id="privatCount">–</span></div>
        </div>
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label">Average per entry</span><span class="ip-summary-value" id="privatAverage">–</span></div>
        </div>
        <div class="ip-summary-card">
            <div class="ip-summary-text"><span class="ip-summary-label" id="privatCompareLabel">Previous year</span><span class="ip-summary-value" id="privatCompare">–</span></div>
        </div>
    </div>

    <div class="privat-breakdown" id="privatBreakdown" hidden></div>

    <div class="privat-table-wrap">
        <table class="data-table privat-table">
            <thead>
                <tr>
                    <th class="privat-col-date">Date</th>
                    <th class="privat-col-type">Type</th>
                    <th class="privat-col-source">Source</th>
                    <th class="privat-col-note">Note</th>
                    <th class="privat-col-amount num">Amount</th>
                    <th class="privat-col-action"></th>
                </tr>
            </thead>
            <tbody id="privatTbody">
                <tr><td colspan="6" class="privat-empty">Loading…</td></tr>
            </tbody>
            <tfoot hidden id="privatTfoot">
                <tr>
                    <td colspan="4" class="privat-total-label">Total <span id="privatTotalHint"></span></td>
                    <td class="num privat-total-amount" id="privatTotalFoot">$0.00</td>
                    <td></td>
                </tr>
            </tfoot>
        </table>
    </div>
</div>

<!-- Eintrag anlegen / bearbeiten -->
<div id="privatModal" class="privat-modal" hidden>
    <div class="modal-container">
        <div class="modal-header">
            <h2 id="privatModalTitle">Add Entry</h2>
            <button type="button" class="modal-close" id="privatModalClose" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body privat-form">
            <div class="privat-form-row">
                <div class="field-group">
                    <label for="privatDatum">Date</label>
                    <input id="privatDatum" type="text" class="field-input" required>
                </div>
                <div class="field-group">
                    <label for="privatBetrag">Amount (USD)</label>
                    <input id="privatBetrag" type="number" step="0.01" min="0" class="field-input" placeholder="0.00" required>
                </div>
            </div>
            <div class="privat-form-row">
                <div class="field-group">
                    <label for="privatArt">Type</label>
                    <select id="privatArt" class="field-select" required></select>
                </div>
                <div class="field-group">
                    <label for="privatQuelle">Source</label>
                    <select id="privatQuelle" class="field-select" required></select>
                </div>
            </div>
            <div class="field-group">
                <label for="privatNotiz">Note (optional)</label>
                <input id="privatNotiz" type="text" class="field-input" maxlength="255" placeholder="e.g. family name, venue">
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" id="privatDeleteBtn" class="btn btn-danger privat-delete" hidden>Delete</button>
            <button type="button" id="privatCancel" class="btn btn-secondary">Cancel</button>
            <button type="button" id="privatSubmit" class="btn btn-primary">Save</button>
        </div>
    </div>
</div>
