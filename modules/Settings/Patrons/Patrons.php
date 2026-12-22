<?php
/**
 * /modules/Settings/Patrons/Patrons.php
 * Patrons — Förderer und Spender der Konzerte (seit 09.10.2026): Personen aus der Mailingliste, Spenden je Saison
 * mit Stufen (Friend … Angel), Dankesbriefe, Programmheft-Liste, Serienmail vom eigenen Google-Konto,
 * Adressetiketten (Avery 5160) und CSV, Import der Excel-Liste. Nur der oberste Admin (Admin ohne Ausnahmen).
 * Daten: api/patrons.php. Logik: Patrons.js (+ PatronSettings.js). Optik wie Concerts (Patrons.css).
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="patrons-module" class="module-container">
    <!-- Bereiche: Patrons · Donations · Program listing · Settings -->
    <div class="pat-tabs" id="patViews" role="tablist"></div>
    <!-- Kennzahlen der Saison (Patrons-Liste): Kacheln filtern per Klick -->
    <div class="ip-summary-grid pat-summary" id="patSummary" hidden></div>
    <div class="toolbar-card" id="patToolbar">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <div class="filter-group" id="patFilters"></div>
                <input type="search" class="field-input" id="patSearch" placeholder="Search name, email, phone, city…">
                <select class="field-select" id="patLevel"><option value="">All levels</option></select>
                <select class="field-select" id="patSeason" title="Season (July – June)"></select>
            </div>
            <div class="toolbar-group">
                <span class="pat-selinfo" id="patSelInfo" hidden></span>
                <button type="button" class="btn btn-secondary" id="patEmail" title="Email the selected patrons (or all shown) from your Google account">✉ Email</button>
                <button type="button" class="btn btn-secondary" id="patLabels" title="Address labels (Avery 5160) as PDF">🏷 Labels</button>
                <button type="button" class="btn btn-secondary" id="patCsv" title="Download as CSV (Excel)">⬇ CSV</button>
                <button type="button" class="btn btn-secondary" id="patImport">⬆ Import</button>
                <button type="button" class="btn btn-secondary" id="patArchiveToggle">🗄 Archive</button>
                <button type="button" class="btn btn-secondary" id="patAddGift">+ Gift</button>
                <button type="button" class="btn btn-primary" id="patAdd">+ New patron</button>
            </div>
        </div>
    </div>
    <div class="card" id="patCard"><div class="table-container" id="patTable"><div class="pat-empty">Loading…</div></div></div>
    <div id="patSettings" hidden></div>
    <div id="patChecks" hidden></div>
</div>
