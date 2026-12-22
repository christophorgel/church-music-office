<?php
/**
 * /modules/Settings/Practice/Practice.php — Menü „Practice" (05.11.2026): die Übungsseite der eigenen Chöre
 * direkt in der App (iframe auf api/practice-open.php → /practice/?k=…). Wie der Reiter der Handy-App.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="practice-module" class="module-container">
    <iframe id="practiceFrame" class="practice-frame" title="Choir practice" allow="autoplay; fullscreen"></iframe>
</div>
