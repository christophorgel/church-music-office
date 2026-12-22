<?php
/**
 * /modules/Services/Services.php
 * Kantoren Module - Service Planning and Management
 * 
 * UPDATED: 
 * - Lokales Loading-Overlay entfernt - wird jetzt zentral von moduleLoader gehandhabt
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>

<div id="kantoren-module" class="module-container">

    <header class="module-header">
        <h1>Services</h1>
    </header> 

    <!-- Toolbar -->
    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group">
                <!-- Monat: ‹ October 2026 › — Klick auf den Monat öffnet die Monatsauswahl aller Jahre mit Terminen.
                     Die Selects bleiben unsichtbar als Zustands-Spiegel (syncSelectorsToState). -->
                <div class="month-nav" id="monthNav">
                    <button type="button" class="month-nav-btn" id="btnPrevMonth" title="Previous month">‹</button>
                    <button type="button" class="month-nav-label" id="btnMonthLabel" title="Choose month" aria-haspopup="true"></button>
                    <button type="button" class="month-nav-btn" id="btnNextMonth" title="Next month">›</button>
                    <div class="month-picker" id="monthPicker" hidden></div>
                    <select id="monthSelect" hidden></select>
                    <select id="yearSelect" hidden></select>
                </div>
                <button id="btnGenerate" class="btn btn-primary">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 12a9 9 0 11-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/>
                        <path d="M21 3v5h-5"/>
                    </svg>
                    Generate Plan
                </button>
            </div>
            
            <div class="toolbar-group">
                <button id="btnExtra" class="btn btn-secondary">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                    Add Service
                </button>

                <!-- Meetings & Tag-Infos (früher Year Calendar): Meeting darf jeder für sich anlegen -->
                <button id="btnAddMeeting" class="btn btn-secondary" title="Add a meeting">🗓 Meeting</button>
                <button id="btnAddEvent" class="btn btn-secondary" title="Add an event staff members attend, e.g. a convention (can span several days)">📍 Event</button>
                <button id="btnAddDayInfo" class="btn btn-secondary" title="Add a day info such as “Office Closed”">📌 Day Info</button>
                
                <button id="btnEmailSchedule" class="btn btn-primary">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
                        <polyline points="22,6 12,13 2,6"/>
                    </svg>
                    Email Schedule
                </button>
                
                <button id="btnOverviewPdf" class="btn btn-secondary" title="All overview sheets (as in “Download All”) for a date range in one PDF to print">🖨 Overview PDF</button>
                <button id="btnDownloadSchedule" class="btn btn-secondary">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                        <polyline points="14 2 14 8 20 8"></polyline>
                        <line x1="16" y1="13" x2="8" y2="13"></line>
                        <line x1="16" y1="17" x2="8" y2="17"></line>
                        <polyline points="10 9 9 9 8 9"></polyline>
                    </svg>
                    Download Schedule
                </button>
                
            </div>
        </div>
    </div>

    <!-- Filter Bar -->
    <div class="filter-bar">
        <div class="filter-group">
            <span class="filter-label">Filter:</span>
            <button class="filter-btn active" data-filter="all">All</button>
            <button class="filter-btn" data-filter="chorproben">Rehearsals</button>
            <button class="filter-btn" data-filter="messen">Masses</button>
            <button class="filter-btn" data-filter="schoolservice">School Mass</button>
            <button class="filter-btn" data-filter="funeral">Funeral</button>
            <button class="filter-btn" data-filter="wedding">Wedding</button>
            <button class="filter-btn" data-filter="concerts">Concerts</button>
            <button class="filter-btn" data-filter="meetings">Meetings</button>
        </div>

        <div class="filter-right">
            <!-- View Toggle (Table / Calendar) -->
            <div class="view-toggle">
                <button class="view-btn active" data-view="table" title="Table View">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7m0-18H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7m0-18v18"/>
                        <path d="M3 9h18M3 15h18"/>
                    </svg>
                </button>
                <button class="view-btn" data-view="calendar" title="Calendar View">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                        <line x1="16" y1="2" x2="16" y2="6"/>
                        <line x1="8" y1="2" x2="8" y2="6"/>
                        <line x1="3" y1="10" x2="21" y2="10"/>
                    </svg>
                </button>
            </div>

            <!-- Mine: nur Termine, an denen man beteiligt ist (Kantor, Organist, eigener/geleiteter Chor, Musiker) -->
            <button type="button" class="filter-btn mine-toggle" id="btnOnlyMine" title="Only services I'm involved in">👤 Mine</button>

            <!-- Admin View Toggle (only visible for admins) -->
            <label class="checkbox-inline admin-view-toggle" id="adminViewToggle" style="display: none;">
                <input type="checkbox" id="simulateUserView" />
                <span>User View</span>
                <select id="simulateUserSelect" class="user-view-select" style="display: none;">
                    <option value="">– All Users –</option>
                </select>
            </label>

            <!-- Ansicht: Meetings, Events, Payroll, Tag-Infos, Festtage ein-/ausblenden (dauerhaft je Benutzer, api/user-prefs.php) -->
            <div class="svc-show-wrap" id="svcShowWrap">
                <button type="button" class="filter-btn" id="btnSvcShow" aria-haspopup="true" aria-expanded="false">👁 Show ▾</button>
                <div class="svc-show-pop" id="svcShowPop" hidden></div>
            </div>

            <label class="checkbox-inline">
                <input type="checkbox" id="showPastEvents" />
                <span>Show Past</span>
            </label>
        </div>
    </div>

    <!-- Services Table -->
    <!-- Aufgaben-Leiste (Admin): offene Bestätigungen, fehlende Kantoren/Organisten, Anträge — Klick filtert -->
    <div class="svc-action-bar" id="svcActionBar" hidden></div>

    <div class="card" id="tableViewContainer">
        <div class="table-container">
            <table id="servicesTable" class="data-table">
                <thead>
                    <tr>
                        <th>Date</th>
                        <th>Time</th>
                        <th>Service</th>
                        <th>Cantor</th>
                        <th>Organist</th>
                        <th>Music</th>
                        <th>Attendance</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td colspan="8" class="loading-state">
                            <div class="spinner"></div>
                            Loading services...
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>

    <!-- Calendar View (hidden by default) -->
    <div class="card" id="calendarViewContainer" style="display: none;">
        <div id="servicesCalendar" class="services-calendar">
            <!-- Calendar will be rendered here by JS -->
        </div>
    </div>

</div>