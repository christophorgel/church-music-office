<?php
/**
 * /modules/AbsencesChoir/AbsencesChoir.php
 * Choir Absence Planner Module
 * 
 * Nutzt zentralen moduleLoader f�r Lade�berg�nge
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>
<div id="absences-choir-module" class="module-container">
    <div class="module-header" style="margin-bottom: 2rem;">
        <h1 style="font-size: 1.8rem; color: #1e3a5f; margin-bottom: 0.5rem;">Choir Absence Planner</h1>
        <p style="color: #64748b;">Mark the dates you will be absent from rehearsals and services</p>
    </div>
    
    <!-- Admin: Pending Requests Overview -->
    <div id="pendingRequestsPanel" class="pending-requests-panel" style="display:none;">
        <div class="pending-requests-header">
            <h2>Pending Absence Requests</h2>
            <span id="pendingCount" class="pending-count-badge">0</span>
        </div>
        <div id="pendingRequestsList" class="pending-requests-list">
            <p class="empty-pending">No pending requests.</p>
        </div>
    </div>

    <div class="toolbar-card">
        <div class="member-selection">
            <label>SELECT YOUR NAME</label>
            <div id="memberGrid" class="member-grid">
                <p class="member-grid-loading">Loading names…</p>
            </div>
        </div>
    </div>
    
    <!-- Back-Leiste: erscheint nach Namensauswahl, führt zurück zu den Kacheln -->
    <div id="absBackBar" class="abs-back-bar" style="display:none;">
        <button type="button" id="absBackBtn" class="abs-back-btn">&#8592; Back to names</button>
        <span id="absSelectedName" class="abs-selected-name"></span>
    </div>

    <div id="selectionPrompt" class="empty-state">
        <div class="empty-icon">&#8593;</div>
        <p>Please select a member to view and edit absences.</p>
    </div>
    
    <div id="eventCardsContainer"></div>
</div>