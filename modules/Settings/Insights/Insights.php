<?php
/**
 * /modules/Settings/Insights/Insights.php
 * Insights — Auswertungen (Reports · Repertoire · Licensing · AI Usage), nur für Admins.
 *
 * Layout nach dem Services-Standard (styles/module-layout.css): Unter-Navigation (.subnav),
 * Toolbar-Karte mit dem gemeinsamen Zeitraum, darunter die jeweilige Ansicht.
 * Sichtbarkeit per `hidden`-Attribut. Logik: Insights.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die('Not allowed');
}
?>
<div id="insights-module" class="module-container">
    <header class="module-header">
        <h1>Insights</h1>
    </header>

    <!-- .subnav/.subtab liefern die Optik (styles/module-layout.css),
         .insights-subtab ist der Haken für Insights.js -->
    <div class="subnav insights-subnav" role="tablist" aria-label="Insights views">
        <button type="button" class="subtab insights-subtab" role="tab" data-view="reports">Reports</button>
        <button type="button" class="subtab insights-subtab" role="tab" data-view="repertoire">Repertoire</button>
        <button type="button" class="subtab insights-subtab" role="tab" data-view="licensing">Licensing</button>
        <button type="button" class="subtab insights-subtab" role="tab" data-view="aiusage">AI Usage</button>
    </div>

    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group insights-periods" role="group" aria-label="Period">
                <button type="button" class="filter-btn" data-period="season">This season</button>
                <button type="button" class="filter-btn" data-period="lastseason">Last season</button>
                <button type="button" class="filter-btn" data-period="12m">Last 12 months</button>
                <button type="button" class="filter-btn" data-period="all">All time</button>
                <button type="button" class="filter-btn" data-period="custom">Custom range</button>
            </div>

            <div class="toolbar-group insights-custom" id="insightsCustomRange" hidden>
                <div class="field-group">
                    <label for="insightsFrom">From</label>
                    <input id="insightsFrom" type="text" class="field-input" autocomplete="off" />
                </div>
                <div class="field-group">
                    <label for="insightsTo">To</label>
                    <input id="insightsTo" type="text" class="field-input" autocomplete="off" />
                </div>
                <button type="button" id="insightsApplyRange" class="btn btn-primary">Apply</button>
            </div>

            <div class="toolbar-group">
                <span class="insights-range-label" id="insightsRangeLabel" aria-live="polite"></span>
            </div>
        </div>
    </div>

    <div id="insightsView" class="insights-view">
        <div class="insights-loading">Loading…</div>
    </div>
</div>
