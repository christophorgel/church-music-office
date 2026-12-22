<?php
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="warmups-module" class="module-container">

    <!-- .subnav/.subtab liefern die Optik (styles/module-layout.css),
         .wu-subnav/.wu-subtab sind die Haken fuer Warmups.js -->
    <div class="subnav wu-subnav">
        <button class="subtab wu-subtab is-active" data-wuview="library">🎵 Library</button>
        <button class="subtab wu-subtab" data-wuview="planner">🗒️ Planner</button>
        <button class="subtab wu-subtab" data-wuview="review">✅ Review</button>
    </div>

    <!-- ============ LIBRARY ============ -->
    <div id="wuLibraryView">
        <div class="wu-toolbar toolbar-card">
            <input type="search" id="wuSearch" class="wu-search" placeholder="Search exercises…" autocomplete="off">
            <div id="wuPhaseFilter" class="wu-phase-filter"></div>
            <button id="wuNewBtn" class="wu-btn wu-btn-primary">+ New exercise</button>
        </div>
        <div id="wuList" class="wu-list"><div class="wu-loading">Loading…</div></div>
    </div>

    <!-- ============ PLANNER (lazy) ============ -->
    <div id="wuPlannerView" hidden>
        <div class="wu-loading">Loading…</div>
    </div>

    <!-- ============ REVIEW-DECK (lazy) ============ -->
    <div id="wuReviewView" hidden>
        <div class="wu-loading">Loading…</div>
    </div>

    <!-- ============ EDIT MODAL ============ -->
    <div id="wuModal" class="wu-modal-overlay" hidden>
        <div class="wu-modal" role="dialog" aria-modal="true">
            <div class="wu-modal-hd">
                <span id="wuModalTitle">New exercise</span>
                <button type="button" class="wu-modal-close" title="Close">&times;</button>
            </div>
            <div class="wu-modal-bd">
                <input type="hidden" id="wufId">
                <label class="wu-field">
                    <span>Title *</span>
                    <input type="text" id="wufTitle" maxlength="255">
                </label>
                <label class="wu-field">
                    <span>Purpose</span>
                    <input type="text" id="wufPurpose" maxlength="255" placeholder="What this exercise trains">
                </label>
                <label class="wu-field">
                    <span>Instructions</span>
                    <textarea id="wufInstructions" rows="3" placeholder="How to do it"></textarea>
                </label>
                <div class="wu-field-row">
                    <label class="wu-field"><span>Range low</span><input type="text" id="wufRangeLow" maxlength="16" placeholder="C4"></label>
                    <label class="wu-field"><span>Range high</span><input type="text" id="wufRangeHigh" maxlength="16" placeholder="G5"></label>
                    <label class="wu-field"><span>Difficulty</span>
                        <select id="wufDifficulty"><option value="1">Easy</option><option value="2">Medium</option><option value="3">Hard</option></select>
                    </label>
                    <label class="wu-field"><span>Duration (min)</span><input type="number" id="wufDuration" min="0" max="30" value="2"></label>
                </div>
                <label class="wu-field">
                    <span>Phases / categories</span>
                    <div id="wufCategories" class="wu-cat-checks"></div>
                </label>
                <div class="wu-field-row">
                    <label class="wu-field"><span>Tags</span><input type="text" id="wufTags" maxlength="255" placeholder="comma,separated"></label>
                    <label class="wu-field"><span>Key pattern</span><input type="text" id="wufKeyPattern" maxlength="255" placeholder="chromatic, semitone up"></label>
                </div>
                <label class="wu-field">
                    <span>Audio URL (optional)</span>
                    <input type="url" id="wufAudioUrl" maxlength="512" placeholder="https://…">
                </label>
                <label class="wu-check-inline"><input type="checkbox" id="wufActive" checked> Active</label>

                <!-- Mini notation editor (alternative to uploading an image) -->
                <div class="wu-field">
                    <span>Melody — enter notes</span>
                    <div id="wufNotation"></div>
                </div>

                <!-- Files (only after the exercise exists) -->
                <div id="wufFilesSection" class="wu-files-section" hidden>
                    <div class="wu-files-hd">Notation files</div>
                    <div id="wufFiles" class="wu-files-list"></div>
                    <div class="wu-upload-row">
                        <select id="wufFileType">
                            <option value="musicxml">MusicXML</option>
                            <option value="pdf">PDF</option>
                            <option value="image">Image</option>
                        </select>
                        <input type="file" id="wufFileInput">
                        <button type="button" id="wufUploadBtn" class="wu-btn">Upload</button>
                    </div>
                </div>
            </div>
            <div class="wu-modal-ft">
                <button type="button" id="wufDeleteBtn" class="wu-btn wu-btn-danger" hidden>Delete</button>
                <span class="wu-spacer"></span>
                <button type="button" id="wufCancelBtn" class="wu-btn">Cancel</button>
                <button type="button" id="wufSaveBtn" class="wu-btn wu-btn-primary">Save</button>
            </div>
        </div>
    </div>
</div>
