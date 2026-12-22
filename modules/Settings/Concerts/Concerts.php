<?php
/**
 * /modules/Settings/Concerts/Concerts.php
 * Concerts — ein Menüpunkt mit zwei Reitern (seit 18.10.2026; vorher die Menüs „Concerts" und „Organ Recitals"):
 *   Our series  → die eigene Orgelkonzert-Reihe (#recitals-module, ConcertSeries.js, api/organ-recitals.php)
 *   Rentals     → externe Konzerte / Facility Use (#concerts-module, ConcertRentals.js, api/concerts.php)
 * Jedes Konzert hat genau einen Dienst vom Typ Concert als Kalender-Eintrag (api/concert-service-lib.php).
 * Nur der oberste Admin (Admin ohne Ausnahmen). Reiter-Shell: Concerts.js; Stylesheet für beide: Concerts.css.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="concerts-shell" class="module-container">
    <!-- Reiter: Our series · Rentals (Concerts.js) -->
    <div class="subnav" id="conShellTabs" role="tablist"></div>

    <!-- Our series: Recitals · Organist Pool · Settings (ConcertSeries.js) -->
    <div id="recitals-module" data-pane="series" hidden>
        <div class="rec-tabs" id="recViews" role="tablist"></div>
        <!-- Kennzahlen der Saison: Recitals, Kosten, Budget, Rest -->
        <div class="ip-summary-grid rec-summary" id="recSummary" hidden></div>
        <div class="toolbar-card" id="recToolbar">
            <div class="toolbar-row">
                <div class="toolbar-group">
                    <select class="field-select" id="recSeason"></select>
                    <input type="search" class="field-input" id="recSearch" placeholder="Search organist, title, city…">
                    <select class="field-select" id="recStatus"><option value="">All statuses</option></select>
                </div>
                <div class="toolbar-group">
                    <button type="button" class="btn btn-secondary" id="recArchiveToggle">🗄 Archive</button>
                    <button type="button" class="btn btn-primary" id="recAdd">+ New recital</button>
                </div>
            </div>
        </div>
        <div class="card" id="recCard"><div class="table-container" id="recTable"><div class="rec-empty">Loading…</div></div></div>
        <div id="recSettings" hidden></div>
    </div>

    <!-- Rentals: Konzerte · Organisationen · Einnahmen · Einstellungen (ConcertRentals.js) -->
    <div id="concerts-module" data-pane="rentals" hidden>
        <div class="con-tabs" id="conViews" role="tablist"></div>
        <!-- Kennzahlen (nur Konzerte, nicht im Archiv): Kacheln filtern die Liste per Klick -->
        <div class="ip-summary-grid con-summary" id="conSummary" hidden></div>
        <div class="toolbar-card" id="conToolbar">
            <div class="toolbar-row">
                <div class="toolbar-group">
                    <div class="filter-group" id="conFilters"></div>
                    <input type="search" class="field-input" id="conSearch" placeholder="Search concert, organization, contact…">
                    <select class="field-select" id="conStatus"><option value="">All statuses</option></select>
                    <select class="field-select" id="conSeason" hidden></select>
                </div>
                <div class="toolbar-group">
                    <button type="button" class="btn btn-secondary" id="conArchiveToggle">🗄 Archive</button>
                    <button type="button" class="btn btn-secondary" id="conAddOrg">+ Organization</button>
                    <button type="button" class="btn btn-primary" id="conAdd">+ New concert</button>
                </div>
            </div>
        </div>
        <div class="card" id="conCard"><div class="table-container" id="conTable"><div class="con-empty">Loading…</div></div></div>
        <div id="conSettings" hidden></div>
    </div>
</div>
