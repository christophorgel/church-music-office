<?php
/**
 * /modules/Archive/Archive.php
 * Music Archive Module - Sheet Music & Hymn Management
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

<div id="archive-module" class="module-container">
    <!-- .subnav/.subtab liefern die Optik (styles/module-layout.css),
         .archive-subnav/.archive-subtab sind die Haken fuer Archive.js -->
    <!-- Eine Klick-Leiste (.archive-subnav, JS-Haken): Bestand + Wunschlisten -->
    <div class="archive-subnav archive-subnav-row">
        <div class="subnav">
            <button class="subtab archive-subtab is-active" data-arcview="library">📚 Library</button>
            <button class="subtab archive-subtab" data-arcview="wishlist-choir">💡 Wishlist Choir</button>
            <button class="subtab archive-subtab" data-arcview="wishlist-organ">🎹 Wishlist Organ</button>
        </div>
    </div>

    <div id="archiveLibraryView">
    <!-- Toolbar (Header entfernt: maximale Listenhöhe) -->
    <!-- .toolbar-card liefert Karte + kompakte Knopfgroesse (styles/module-layout.css) -->
    <div class="archive-toolbar toolbar-card">
      <!-- Filter-Reihe: Suche + Kategorie/Unterrubrik/Sprache in EINER Zeile -->
      <div class="archive-filters">
        <!-- Search -->
        <div class="search-container">
            <svg class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="11" cy="11" r="8"></circle>
                <path d="m21 21-4.35-4.35"></path>
            </svg>
            <input type="text" id="archiveSearch" class="search-input" placeholder="Search title, composer, tags, tune...">
        </div>

        <!-- Quick Filters -->
        <div class="filter-group">
            <select id="filterCategory" class="filter-select">
                <option value="">All Categories</option>
            </select>
            <!-- Unterrubrik: immer sichtbar, „–" ohne Unterrubriken (Archive.js populateSubCategoryFilter) -->
            <select id="filterSubCategory" class="filter-select" disabled><option value="">–</option></select>
            <select id="filterLanguage" class="filter-select">
                <option value="">All Languages</option>
            </select>
            <button id="btnFavFilter" class="btn-fav-filter" title="Show favorites only">☆</button>
            <button id="btnNoScoreFilter" class="btn-noscore-filter" title="Show only works without scores">⚠️ No scores</button>
            <!-- Nur sichtbar, solange ein Filter gesetzt ist (Archive.js updateActiveFilters) -->
            <button id="btnClearAllFilters" class="btn-clear-filters" title="Clear all filters" hidden>✕ Clear all</button>
        </div>
      </div>

        <!-- Actions -->
        <div class="toolbar-actions">
            <button id="btnBulkPrintLabels" class="btn btn-secondary" title="Print multiple labels on one sheet">🏷️ Print Labels</button>
            <button id="btnNewRecord" class="btn btn-primary" title="Add one or many scores — AI analysis, duplicate check, review">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
                Add to archive
            </button>
        </div>
    </div>

    <!-- Results Info + Ansichts-Steuerung -->
    <div class="results-info">
        <span id="resultsCount">Loading...</span>
        <span id="archiveStats" class="stats-badge">…</span>
        <div class="view-controls">
            <div class="view-toggle" role="group" title="View">
                <button id="btnViewComposer" class="view-toggle-btn" title="Grouped by composer">👤 Composers</button>
                <button id="btnViewFlat" class="view-toggle-btn" title="Flat list">☰ List</button>
            </div>
            <button id="btnDensity" class="btn-icon density-toggle" title="Toggle compact / comfortable">▤</button>
        </div>
        <div class="sort-control">
            <label>Sort by</label>
            <select id="sortField" class="sort-select">
                <option value="Title">Title</option>
                <option value="Composer">Composer</option>
                <option value="Category">Category</option>
                <option value="DateAdded">Date Added</option>
            </select>
            <button id="btnSortDir" class="btn-icon sort-dir" title="Toggle sort direction">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 5v14M5 12l7 7 7-7"></path>
                </svg>
            </button>
        </div>
    </div>

    <!-- Virtual Scroll Container -->
    <div id="archiveListContainer" class="archive-list-container">
        <div id="archiveList" class="archive-list">
            <!-- Virtual scroll content rendered by JS -->
        </div>
    </div>

    <!-- Loading Overlay -->
    <div id="archiveLoading" class="loading-overlay" hidden>
        <div class="loading-spinner"></div>
        <span>Loading archive...</span>
    </div>
    </div><!-- /#archiveLibraryView -->

    <div id="archiveWishlistView" hidden>
        <div class="wl-loading">Loading…</div>
    </div>

</div>

<!-- Das frühere #detailModal ist am 12.09.2026 entfallen: geöffnet wurde es nie,
     die Detailansicht baut showArchiveDetail() in src/core/ModalLayoutRenderer.js. -->

<!-- Toast removed - using central notification system -->