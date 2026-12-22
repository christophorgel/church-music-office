<?php
/**
 * /modules/Settings/Instruments/Instruments.php
 * Instruments — Instrumenten-Kartei der Pfarrei (seit 18.10.2026): Orgel, Klaviere, Flügel, E-Piano, Cembalo mit
 * Stammdaten, Wartungs-/Stimmhistorie, nächster Fälligkeit (überfällig rot, ≤ 30 Tage gelb), Dokumenten und
 * Kosten je Haushaltsjahr. Nur der oberste Admin (wie Organ Recitals). Daten: api/instruments-maintenance.php. Logik: Instruments.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="instruments-module" class="module-container">
    <!-- Kennzahlen: Instrumente, überfällig, bald fällig -->
    <div class="ip-summary-grid ins-summary" id="insSummary" hidden></div>
    <div class="toolbar-card" id="insToolbar">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <input type="search" class="field-input" id="insSearch" placeholder="Search name, location, maker…">
                <select class="field-select" id="insType"><option value="">All types</option></select>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="insInactiveToggle">🗄 Inactive</button>
                <button type="button" class="btn btn-primary" id="insAdd">+ Add instrument</button>
            </div>
        </div>
    </div>
    <div class="card" id="insCard"><div class="table-container" id="insTable"><div class="ins-empty">Loading…</div></div></div>
</div>
