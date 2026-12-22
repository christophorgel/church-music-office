<?php
/**
 * /modules/Settings/Prayers/Prayers.php
 * Prayers (seit 10.10.2026) — eine Sammlung von Gebeten, Segen, Litaneien, Lesungen und Besinnungen zur
 * Probeneröffnung: Liste mit Suche und Art-Filter, Lesemodus (großer Text, Kopieren, Drucken), Bearbeiten
 * mit Anhängen (Scans/PDFs). Lesen dürfen alle angemeldeten Benutzer, pflegen Admins und das Recht „Warmups".
 * Daten: api/prayers.php. Logik: Prayers.js. Optik: Prayers.css.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="prayers-module" class="module-container">
    <div class="toolbar-card pry-toolbar">
        <input type="search" id="prySearch" class="pry-search" placeholder="Search title, text, occasion, author, tags…" autocomplete="off">
        <div id="pryKinds" class="pry-kinds"></div>
        <div class="pry-toolbar-actions">
            <span id="pryCount" class="pry-count"></span>
            <button type="button" id="pryNewBtn" class="btn btn-primary" hidden>+ New prayer</button>
        </div>
    </div>
    <div id="pryList" class="pry-list"><div class="pry-empty">Loading…</div></div>

    <!-- Lesemodus -->
    <div id="pryReader" class="pry-overlay" hidden>
        <div class="pry-modal pry-reader" role="dialog" aria-modal="true">
            <div class="pry-modal-hd">
                <span id="pryReaderTitle">Prayer</span>
                <button type="button" class="pry-modal-close" data-close="reader" title="Close">&times;</button>
            </div>
            <div class="pry-modal-bd">
                <div id="pryReaderMeta" class="pry-reader-meta"></div>
                <div id="pryReaderText" class="pry-reader-text"></div>
                <div id="pryReaderFiles" class="pry-files"></div>
                <div id="pryReaderSource" class="pry-reader-source"></div>
            </div>
            <div class="pry-modal-ft">
                <button type="button" id="pryReaderEdit" class="btn btn-secondary" hidden>✏️ Edit</button>
                <span class="pry-spacer"></span>
                <button type="button" id="pryReaderPrint" class="btn btn-secondary">🖨 Print</button>
                <button type="button" id="pryReaderCopy" class="btn btn-secondary">Copy text</button>
                <button type="button" class="btn btn-primary" data-close="reader">Close</button>
            </div>
        </div>
    </div>

    <!-- Bearbeiten -->
    <div id="pryModal" class="pry-overlay" hidden>
        <div class="pry-modal pry-form" role="dialog" aria-modal="true">
            <div class="pry-modal-hd">
                <span id="pryModalTitle">New prayer</span>
                <button type="button" class="pry-modal-close" data-close="modal" title="Close">&times;</button>
            </div>
            <div class="pry-modal-bd">
                <label class="pry-field"><span>Title *</span><input type="text" id="pryfTitle" maxlength="255"></label>
                <div class="pry-field-row">
                    <label class="pry-field"><span>Kind</span><select id="pryfKind"></select></label>
                    <label class="pry-field"><span>Duration (min)</span><input type="number" id="pryfDuration" min="0" max="60" value="3"></label>
                    <label class="pry-field pry-field-wide"><span>Occasion</span><input type="text" id="pryfOccasion" maxlength="255" placeholder="First rehearsal, Lent, St. Cecilia, memorial…"></label>
                </div>
                <div class="pry-field-row pry-row-2">
                    <label class="pry-field"><span>Author</span><input type="text" id="pryfAuthor" maxlength="160"></label>
                    <label class="pry-field pry-field-wide"><span>Source</span><input type="text" id="pryfSource" maxlength="500" placeholder="Book, website, document…"></label>
                </div>
                <label class="pry-field"><span>Text</span><textarea id="pryfBody" rows="14" placeholder="The prayer or reflection, as it is read aloud"></textarea></label>
                <label class="pry-field"><span>Tags</span><input type="text" id="pryfTags" maxlength="255" placeholder="comma, separated"></label>
                <label class="pry-check"><input type="checkbox" id="pryfActive" checked> Active (inactive entries stay in the collection but are greyed out)</label>
                <div id="pryfFilesSection" class="pry-files-section" hidden>
                    <div class="pry-files-hd">Attachments (scan or PDF of the original)</div>
                    <div id="pryfFiles" class="pry-files"></div>
                    <div class="pry-upload-row">
                        <input type="file" id="pryfFileInput" accept=".pdf,.doc,.docx,.txt,.rtf,.jpg,.jpeg,.png,.webp">
                        <button type="button" id="pryfUploadBtn" class="btn btn-secondary">Upload</button>
                    </div>
                </div>
            </div>
            <div class="pry-modal-ft">
                <button type="button" id="pryfDeleteBtn" class="btn btn-danger" hidden>Delete</button>
                <span class="pry-spacer"></span>
                <button type="button" class="btn btn-secondary" data-close="modal">Cancel</button>
                <button type="button" id="pryfSaveBtn" class="btn btn-primary">Save</button>
            </div>
        </div>
    </div>
</div>
