<?php
/**
 * /modules/Settings/Auditions/Auditions.php
 * Auditions — Bewerbungen (v. a. Section Leader) mit Lebenslauf, KI-Auslesen, Status, Kontakt und Archiv.
 * Nur Admins. Daten: api/auditions.php. Logik: Auditions.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
if (empty($_SESSION['user']['permissions']['Admin'])) { http_response_code(403); die('Not allowed'); }
?>
<div id="auditions-module" class="module-container">
    <!-- Zwei Bereiche: Section Leader (bezahlt, Lebenslauf) und Choir (Chormitglieder) -->
    <div class="aud-tracks" id="audTracks" role="tablist"></div>
    <!-- Audition-Termine mit Buchungslink (AuditionRounds.js) -->
    <div class="aud-rounds" id="audRounds"></div>
    <div id="audRoundView" hidden></div>
    <div class="toolbar-card" data-list-part>
        <div class="toolbar-row">
            <div class="toolbar-group">
                <input type="search" class="field-input aud-search" id="audSearch" placeholder="Search name, email, city…">
                <select class="field-select" id="audVoice"><option value="">All voice parts</option></select>
            </div>
            <div class="toolbar-group">
                <input type="file" id="audFile" multiple accept=".pdf,.docx,.doc,.txt,.jpg,.jpeg,.png" hidden>
                <button type="button" class="btn btn-secondary" id="audReport" style="display:none" title="Print the audition report for everyone in the list (filters apply)">🖨 Report</button>
                <button type="button" class="btn btn-secondary" id="audAdd">+ Add person</button>
                <button type="button" class="btn btn-primary" id="audUpload">⬆ Upload CVs</button>
            </div>
        </div>
    </div>
    <div class="filter-bar" data-list-part>
        <div class="filter-group" id="audFilters"></div>
        <button type="button" class="filter-btn" id="audArchiveToggle">🗄 Archive</button>
    </div>
    <div class="aud-drop" id="audDrop"><span>Drop CVs here (PDF, Word, text or photo) — the AI reads name, contact details and experience.</span></div>
    <div class="card" data-list-part><div class="table-container" id="audTable"><div class="aud-empty">Loading…</div></div></div>
</div>
