<?php
/**
 * /modules/Settings/Scholars/Scholars.php
 * Scholars — Choral Scholars der Gemeinde (seit 10.10.2026): Bewerbungen (Formular „Application for Choral Scholars
 * Program"), Vorsingen, Aufnahme in den Chor (Benutzer + ChoirMembers), Stipendium, wöchentlicher Unterricht,
 * Programmbeschreibung und Bewerbungsformular als PDF (+ Versand an Scholar und Eltern), Checkliste, Dokumente, Verlauf.
 * Nur der oberste Admin (Admin ohne Ausnahmen). Daten: api/scholars.php. Logik: Scholars.js (+ ScholarDocument.js, ScholarSettings.js).
 * Aufbau wie Patrons/Concerts: Reiter → Kennzahlen-Kacheln → eine Werkzeugzeile → Tabelle.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
require_once __DIR__ . '/../../../api/user-restrictions.php';
if (empty($_SESSION['user']['permissions']['Admin']) || hasRestrictions(userRestrictions((int)($_SESSION['user']['id'] ?? 0)))) { http_response_code(403); die('Not allowed'); }
?>
<div id="scholars-module" class="module-container">
    <!-- Bereiche: Scholars · Lessons · Settings -->
    <div class="sch-tabs" id="schViews" role="tablist"></div>
    <!-- Kennzahlen der Saison: Kacheln filtern per Klick -->
    <div class="ip-summary-grid sch-summary" id="schSummary" hidden></div>
    <div class="toolbar-card" id="schToolbar">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <div class="filter-group" id="schFilters"></div>
                <input type="search" class="field-input" id="schSearch" placeholder="Search name, school, email…">
                <select class="field-select" id="schProgram"><option value="">All programs</option></select>
                <select class="field-select" id="schSeason" title="Season (July – June)"></select>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="schDescription" title="Program description as PDF (blank, for prospective applicants and choral teachers)">📄 Program description</button>
                <button type="button" class="btn btn-secondary" id="schBlankForm" title="Blank application form as PDF">📝 Application form</button>
                <button type="button" class="btn btn-secondary" id="schAddLesson">+ Lesson</button>
                <button type="button" class="btn btn-secondary" id="schArchiveToggle">🗄 Archive</button>
                <button type="button" class="btn btn-primary" id="schAdd">+ New applicant</button>
            </div>
        </div>
    </div>
    <div class="card" id="schCard"><div class="table-container" id="schTable"><div class="sch-empty">Loading…</div></div></div>
    <div id="schSettings" hidden></div>
</div>
