<?php
/**
 * /modules/Settings/OrgChart/OrgChart.php
 * Org Chart — Organigramm der Kirchenmusik als Baum (Admins bearbeiten, Recht OrgChart sieht; nur OLQA).
 * Struktur: AppConfig `org_chart`, Personen: Benutzer (api/org-chart.php). Logik: OrgChart.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
// Ansehen auch mit dem Recht OrgChart (src/core/tabs.js, api/org-chart.php); nur Admins bearbeiten.
if (empty($_SESSION['user']['permissions']['Admin']) && empty($_SESSION['user']['permissions']['OrgChart'])) { http_response_code(403); die('Not allowed'); }
?>
<div id="orgchart-module" class="module-container">
    <div class="org-canvas" id="orgCanvas">
        <div class="org-empty">Loading…</div>
    </div>
</div>
