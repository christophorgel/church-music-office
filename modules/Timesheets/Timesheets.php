<?php
/**
 * /modules/Timesheets/Timesheets.php
 * Stundenzettel und Check Requests je Abrechnungszeitraum (api/timesheets.php).
 *
 * Layout nach dem Services-Standard (styles/module-layout.css): Toolbar-Karte mit Zeitraum-Navigation,
 * darunter die Ansicht. Admin: Übersicht aller Zettel, eigener Zettel, Personen (Zahlungswege).
 * Mitarbeiter: nur der eigene Zettel. Inhalt rendert Timesheets.js.
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>
<div id="timesheets-module" class="module-container">
    <header class="module-header">
        <h1>Timesheets</h1>
    </header>

    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <button id="tsPrev" class="btn btn-secondary ts-nav" type="button" title="Previous pay period" aria-label="Previous pay period">&#8249;</button>
                <div class="ts-period">
                    <div class="ts-period-dates" id="tsPeriodDates">…</div>
                    <div class="ts-period-meta" id="tsPeriodMeta"></div>
                </div>
                <button id="tsNext" class="btn btn-secondary ts-nav" type="button" title="Next pay period" aria-label="Next pay period">&#8250;</button>
                <button id="tsCurrent" class="btn btn-secondary" type="button">Current period</button>
            </div>
            <div class="toolbar-group">
                <button id="tsSignatureBtn" class="btn btn-secondary" type="button">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 17c3-3 5-9 7-9s-1 9 2 9 3-5 5-5 1 4 4 4"/><line x1="3" y1="21" x2="21" y2="21"/></svg>
                    My signature
                </button>
            </div>
        </div>
    </div>

    <nav class="subnav" id="tsViewNav" aria-label="Timesheet views" hidden>
        <button type="button" class="subtab" data-view="overview">All timesheets</button>
        <button type="button" class="subtab" data-view="mine">My timesheet</button>
        <button type="button" class="subtab" data-view="people">People &amp; payment</button>
    </nav>

    <div id="tsNotice" class="ts-notice" role="status" hidden></div>
    <div id="tsContent"><div class="ts-empty">Loading…</div></div>
</div>
