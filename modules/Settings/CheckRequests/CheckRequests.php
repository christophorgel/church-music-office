<?php
/**
 * /modules/Settings/CheckRequests/CheckRequests.php
 * Check Requests (seit 30.09.2026 eigener Menüpunkt, für alle Benutzer): eigene Entwürfe mit
 * Positionen und Belegen, einreichen, Genehmigung durch den Music Director mit Unterschrift.
 * Logik: CheckRequests.js · Ablauf: api/check-requests.php · Rechte: api/check-request-lib.php.
 * (Ordner unter Settings, weil modules/ selbst nicht beschreibbar ist — TABS-Option dir.)
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="check-requests-module" class="module-container">
    <div class="crq-layout">
        <aside class="reimb-sidebar">
            <button type="button" class="btn btn-primary reimb-sidebar-new" id="reimbHubNew">+ New Check Request</button>
            <div class="reimb-sidebar-label">My drafts</div>
            <div id="reimbHubSidebarList" class="reimb-sidebar-list"></div>
            <div id="crqApproveBlock" hidden>
                <div class="reimb-sidebar-label reimb-sidebar-label--archive">To approve</div>
                <div id="crqApproveList" class="reimb-sidebar-list"></div>
            </div>
            <div id="crqGroupBlock" hidden>
                <div class="reimb-sidebar-label reimb-sidebar-label--archive">Ensemble players</div>
                <div id="crqGroupList" class="reimb-sidebar-list"></div>
            </div>
            <div class="reimb-sidebar-label reimb-sidebar-label--archive">History</div>
            <input type="search" id="crqHistSearch" class="crq-hist-search" placeholder="Search history…" autocomplete="off">
            <div id="reimbHubArchiveList" class="reimb-sidebar-list reimb-sidebar-list--archive"></div>
        </aside>

        <section class="crq-main">
            <div class="crq-head">
                <h2 id="reimbHubHeader">Check Request</h2>
                <span id="crqStatus"></span>
            </div>
            <div id="crqNotice"></div>

            <div class="reimb-main" id="crqEditor">
                <div class="draft-meta-row">
                    <div class="field-group draft-meta-title">
                        <label for="draftEditTitle">Title</label>
                        <input type="text" id="draftEditTitle" class="field-input" placeholder="e.g., September music purchases">
                    </div>
                    <div class="field-group draft-meta-notes">
                        <label for="draftEditNotes">Notes (optional, not on the form)</label>
                        <input type="text" id="draftEditNotes" class="field-input" placeholder="Internal note…">
                    </div>
                </div>
                <div id="draftCheckBox" hidden></div>
                <div id="draftEditItemsContainer"></div>
            </div>
            <section class="reimb-main reimb-archive" id="reimbArchiveView" hidden></section>

            <div class="crq-footer">
                <div class="check-total">Total: <span id="draftEditTotal">$0.00</span></div>
                <div id="crqActions" class="crq-actions"></div>
            </div>
        </section>
    </div>
</div>
