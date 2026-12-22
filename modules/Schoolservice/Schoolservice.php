<?php
/**
 * /modules/SchoolService/SchoolService.php
 * School Services Module
 * 
 * Nutzt zentralen moduleLoader für Ladeübergänge
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>
<div id="schoolservice-module" class="module-container">
    <header class="module-header">
        <h1>School Masses</h1>
        <p class="subtitle">Management & Planning</p>
    </header>
    
    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <div class="field-group">
                    <label for="monthSelect">Month</label>
                    <select id="monthSelect" class="field-select"></select>
                </div>
                <div class="field-group">
                    <label for="yearSelect">Year</label>
                    <select id="yearSelect" class="field-select field-select-small"></select>
                </div>
                <button id="btnCurrent" class="btn btn-secondary" type="button">Current</button>
            </div>
            
            <div class="toolbar-group">
                <button id="btnAddSchoolService" class="btn btn-primary">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                    Add School Mass
                </button>
            </div>
        </div>
    </div>
    
    <div class="card">
        <div class="table-container">
            <table id="schoolServicesTable" class="data-table">
                <thead>
                    <tr>
                        <th>Day</th>
                        <th>Date</th>
                        <th>Time</th>
                        <th>Feast</th>
                        <th>Notes</th>
                        <th style="text-align: right;">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td colspan="6" class="loading-state">
                            <div class="spinner"></div>
                            Loading services...
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</div>