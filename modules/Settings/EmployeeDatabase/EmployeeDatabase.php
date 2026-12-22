<?php
/**
 * /modules/Settings/EmployeeDatabase/EmployeeDatabase.php
 * Employee Database (seit 25.10.2026) — Nachbau der Excel-Vorlage „Music Employee Database" der Verwaltung:
 * alle Mitarbeiter mit ihren Sätzen, Spalten frei erweiterbar, Download als Excel.
 * Nur der oberste Admin. Daten: api/employee-database.php. Logik: EmployeeDatabase.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="employee-db-module" class="module-container">
    <div class="toolbar-card" id="edbToolbar">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <input type="search" class="field-input" id="edbSearch" placeholder="Search employees…">
                <label class="edb-toggle" title="Rows marked done (double-click a name) are hidden"><input type="checkbox" id="edbHideDone"> Hide done <span id="edbDoneCount"></span></label>
                <span class="edb-status" id="edbStatus"></span>
            </div>
            <div class="toolbar-group">
                <select class="field-select" id="edbAddPerson"><option value="">+ Add person…</option></select>
                <button type="button" class="btn btn-secondary" id="edbAddRow">+ Empty row</button>
                <button type="button" class="btn btn-secondary" id="edbAddCol">+ Column</button>
                <button type="button" class="btn btn-secondary" id="edbReset" title="Rebuild the table from the payroll data (overwrites your changes)">↺ Rebuild</button>
                <button type="button" class="btn btn-primary" id="edbDownload">⬇ Download Excel</button>
            </div>
        </div>
    </div>
    <div class="edb-hint">Click a cell to edit. Double-click a name to mark the row done (green). Click a column title to rename it, mark it “hourly paid”, include it in the established hourly rate, move or delete it. Changes save automatically.</div>
    <div class="edb-wrap" id="edbWrap"><div class="edb-empty">Loading…</div></div>
</div>
