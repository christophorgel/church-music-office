<?php
/**
 * /modules/Settings/ChoirTraditions/ChoirTraditions.php
 * Choir Traditions — Erinnerungsliste, was es beim Chor jedes Jahr gibt (seit 15.10.2026): Gebet, Geburtstage,
 * Essen zum Saisonstart, Grillen im Mai, Weihnachtskarten … nach Monat sortiert, mit Notizen und „zuletzt gemacht".
 * Nur der oberste Admin (wie Organ Recitals). Daten: api/choir-traditions.php. Logik: ChoirTraditions.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="traditions-module" class="module-container">
    <div class="toolbar-card" id="ctToolbar">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <input type="search" class="field-input" id="ctSearch" placeholder="Search traditions, notes…">
                <select class="field-select" id="ctCategory"><option value="">All categories</option></select>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="ctArchiveToggle">🗄 Archive</button>
                <button type="button" class="btn btn-primary" id="ctAdd">+ New tradition</button>
            </div>
        </div>
    </div>
    <div id="ctList"><div class="ct-empty">Loading…</div></div>
</div>
