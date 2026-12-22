<?php
/**
 * /modules/Settings/ScoreImport/ScoreImport.php
 * Score Import (seit 15.11.2026, nur oberster Admin): PDF mit Noten → Notenerkennung + KI-Textprüfung →
 * MusicXML und fertige Dorico-Datei (Hymn-Vorlage). Daten: api/score-import.php. Logik: ScoreImport.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="score-import-module" class="module-container">
    <div class="toolbar-card si-toolbar">
        <div class="si-drop" id="siDrop">
            <input type="file" id="siFile" accept="application/pdf,.pdf,image/tiff,.tif,.tiff" hidden>
            <button type="button" id="siUploadBtn" class="btn btn-primary">⬆ Upload PDF / TIFF</button>
            <span class="si-drop-hint">or drop a PDF or TIFF here — melody (or the four choir voices of an SATB setting) and all verses are read, then you download MusicXML or a ready Dorico file.</span>
        </div>
        <div class="si-template" id="siTemplate"></div>
        <input type="file" id="siTemplateFile" accept=".dorico" hidden>
    </div>
    <div id="siList" class="si-list"><div class="si-empty">Loading…</div></div>

    <div id="siDetail" class="si-overlay" hidden>
        <div class="si-modal" role="dialog" aria-modal="true">
            <div class="si-modal-hd">
                <span id="siDetailTitle">Score</span>
                <button type="button" class="si-modal-close" data-close title="Close">&times;</button>
            </div>
            <div class="si-modal-bd">
                <div id="siDetailStatus" class="si-status-line"></div>
                <div class="si-fields" id="siFields">
                    <label class="si-field si-wide"><span>Title</span><input type="text" data-f="title" maxlength="300"></label>
                    <label class="si-field si-wide"><span>Page heading <small>(big text at the top of the template, e.g. “Psalm 95”)</small></span><input type="text" data-f="heading" maxlength="300"></label>
                    <label class="si-field"><span>Lyricist (text)</span><input type="text" data-f="lyricist" maxlength="300"></label>
                    <label class="si-field"><span>Composer (music)</span><input type="text" data-f="composer" maxlength="300"></label>
                    <label class="si-field"><span>Subtitle</span><input type="text" data-f="subtitle" maxlength="300"></label>
                    <label class="si-field"><span>Copyright</span><input type="text" data-f="copyright" maxlength="300"></label>
                </div>
                <div id="siNotes" class="si-notes"></div>
                <div class="si-compare">
                    <div class="si-pane"><div class="si-pane-hd">Original PDF</div><div id="siOriginal" class="si-pane-bd"></div></div>
                    <div class="si-pane"><div class="si-pane-hd">Recognized <small>(melody + lyrics as they go into Dorico)</small></div><div id="siPreview" class="si-pane-bd"><div class="si-empty">…</div></div></div>
                </div>
            </div>
            <div class="si-modal-ft">
                <button type="button" id="siDeleteBtn" class="btn btn-danger">Delete</button>
                <button type="button" id="siRerunBtn" class="btn btn-secondary" title="Run note recognition and the AI check again">↻ Run again</button>
                <span class="si-spacer"></span>
                <button type="button" id="siSaveBtn" class="btn btn-secondary">Save titles</button>
                <a id="siDlXml" class="btn btn-secondary" href="#">⬇ MusicXML</a>
                <a id="siDlDorico" class="btn btn-primary" href="#">⬇ Dorico</a>
            </div>
        </div>
    </div>
</div>
