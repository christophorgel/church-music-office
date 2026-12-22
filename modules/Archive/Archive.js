/**
 * /modules/Archive/Archive.js
 * Music Archive Module - Main Controller with Virtual Scrolling
 */

import { dataService } from '/src/core/data-service.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { $, $$, escapeHtml, normalizeText } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { logger } from '/src/core/logger.js';
import { showArchiveDetail, loadLayout } from '/src/core/ModalLayoutRenderer.js';
import { openArchiveImporter, ensureImporterCss } from '/modules/Archive/ArchiveImporter.js';
import { openBulkPrintLabelModal } from '/modale/PrintLabelBulk.js';
import { categoryId, sortCategories, isSubCategory, categoryParentName, isContainerOnly, categoryDisplayLabel } from '/src/core/archive-helpers.js';
import { fileTypeKey } from '/src/core/file-type-names.js';
import { octavoChoirWorkIds } from '/src/core/choir-octavo.js';
import { router } from '/src/core/router.js';
import { help } from '/src/core/help-tab.js';

// $, $$ imported from utils.js

// ============================================================
// STATE
// ============================================================
let works = [];
let categories = [];
let languages = [];
let composers = [];
let hymnals = [];
let tunes = [];
let files = [];
let externalLinks = [];
let fileTypes = [];

let filteredWorks = [];
let displayRows = [];   // flache Render-Liste: Sammelband-Parents + eingerückte Stücke + Standalone
// Sammelband-Zustand, drei Mengen (Vorrang: collapsed > expanded > auto):
let expandedParents = new Set();       // manuell voll aufgeklappt → ALLE Stücke
let autoExpandedParents = new Set();   // durch Filter/Suche aufgeklappt → NUR die Treffer;
                                       // wird bei jeder Filteränderung frisch aufgebaut
let collapsedParents = new Set();      // manuell zugeklappt, obwohl die Suche darin traf
let ownMatchIds = new Set();           // Stücke, die die Textsuche mit eigenen Feldern treffen (applyFilters)
let childCountById = new Map();    // WorkID → Anzahl Kinder (von buildDisplayRows gepflegt)
let prevFilterSig = '';   // Filter-Signatur des letzten applyFilters (erkennt echte Filterwechsel)
// Schreibrechte im Archiv. Die `Archive`-Permission gibt nur den Tab frei = NUR LESEN;
// anlegen/ändern/löschen darf Admin bzw. der Archiv-Pfleger (Complete/MusicEditor).
// Serverseitig gespiegelt in api/table-acl.php (aclCanEditArchive).
let canEdit = false;

// Filter State
const filters = {
    search: '',
    category: '',      // Hauptrubrik (nie eine Unterrubrik)
    subCategory: '',   // '' = ganze Rubrik; sonst genau diese Kategorie-ID
    language: '',
    favorites: '',   // '' | '1' — nur Favoriten (Preferred)
    noScores: ''     // '' | '1' — nur Werke ohne Noten (kein Dokument hinterlegt)
};

// Sort State
let sortField = 'Title';
let sortDir = 'asc';

// Ansicht: Komponisten-Gruppierung (Standard) oder flache Liste; Dichte kompakt/komfort.
// Wird zusammen mit der Sortierung in localStorage gemerkt (UI-State).
const UI_STATE_KEY = 'archive_ui';
let viewMode = 'composer';            // 'composer' | 'flat'
let density = 'compact';              // 'compact' | 'comfort'
let expandedLetters = new Set();      // aufgeklappte A-Z-Buchstaben (Level 1, Modul-State)
let expandedComposers = new Set();    // aufgeklappte Komponisten-Gruppen (Level 2)
let activeIndex = -1;                 // Keyboard-Navigation (↑↓ + Enter)

// Virtual Scroll State
let ROW_HEIGHT = 44;                  // kompakt 44px / komfort 72px (applyDensity)
const BUFFER_ROWS = 5;
let scrollTop = 0;
let containerHeight = 0;

function applyDensity() {
    ROW_HEIGHT = density === 'compact' ? 44 : 72;
    $('#archive-module')?.classList.toggle('density-compact', density === 'compact');
}

function saveUiState() {
    try {
        localStorage.setItem(UI_STATE_KEY, JSON.stringify({ viewMode, density, sortField, sortDir }));
    } catch { /* quota */ }
}

function loadUiState() {
    try {
        const ui = JSON.parse(localStorage.getItem(UI_STATE_KEY) || '{}');
        if (ui.viewMode === 'flat' || ui.viewMode === 'composer') viewMode = ui.viewMode;
        if (ui.density === 'compact' || ui.density === 'comfort') density = ui.density;
        if (ui.sortField) sortField = ui.sortField;
        if (ui.sortDir === 'asc' || ui.sortDir === 'desc') sortDir = ui.sortDir;
    } catch { /* korrupter State → Defaults */ }
}

// Saved Filters

// Lifecycle: document-/window-Listener werden über abortCtrl bei cleanup() abgebaut
let abortCtrl = null;

// ============================================================
// HELPERS
// ============================================================

// escapeHtml imported from utils.js

function showLoading(show = true) {
    const overlay = $('#archiveLoading');
    if (overlay) {
        if (show) {
            overlay.hidden = false;
            overlay.style.display = 'flex';
        } else {
            overlay.hidden = true;
            overlay.style.display = 'none';
        }
    }
}

// normalizeText imported from utils.js (enhanced version with accent removal)

function hasDocuments(worksId) {
    return files.some(f => String(f.WorksID) === String(worksId));
}

// Typ-Name ('cantor'/'melodie') → FileTypes.id (DB speichert die numerische ID in Files.FileTypes)
function getFileTypeId(typeName) {
    const ft = fileTypes.find(t => fileTypeKey(t.Type) === fileTypeKey(typeName));
    return ft ? String(ft.id ?? ft.TypeID ?? ft.FileTypesID) : null;
}

function hasDocumentByType(worksId, fileType) {
    const typeId = getFileTypeId(fileType);
    if (!typeId) return false;
    return files.some(f =>
        String(f.WorksID) === String(worksId) &&
        String(f.FileTypes ?? '') === typeId
    );
}

function getComposerName(composerId) {
    const c = composers.find(x => String(x.ComposerID) === String(composerId));
    return c ? `${c.LastName || ''}, ${c.FirstName || ''}`.replace(/^, |, $/g, '') : '';
}

// AdditionalComposers (Migration 029) kommt als JSON-Array, JSON-String oder Komma-Liste
// vom Backend — robust zu einer ID-Liste normalisieren (vgl. LiturgicalUse-Handling).
function parseIdList(v) {
    if (Array.isArray(v)) return v.map(String).filter(Boolean);
    if (typeof v === 'string' && v.trim()) {
        const s = v.trim();
        if (s.startsWith('[')) { try { return JSON.parse(s).map(String).filter(Boolean); } catch { return []; } }
        return s.split(',').map(x => x.trim()).filter(Boolean);
    }
    return [];
}

// Alle Komponisten eines Werks (Haupt + zusätzliche), dedupliziert, Haupt zuerst.
function getComposerIds(work) {
    const ids = [];
    if (work.ComposerID != null && String(work.ComposerID) !== '') ids.push(String(work.ComposerID));
    for (const id of parseIdList(work.AdditionalComposers)) if (!ids.includes(id)) ids.push(id);
    return ids;
}

// Anzeige-String aller Komponisten, gleichwertig mit „ · " verkettet.
function getComposerNames(work) {
    return getComposerIds(work).map(getComposerName).filter(Boolean).join(' · ');
}

function getCategoryName(categoryId) {
    const c = categories.find(x => String(x.CategoryID) === String(categoryId));
    return c ? c.Category || '' : '';
}

function getLanguageName(languageId) {
    const l = languages.find(x => String(x.LanguageID) === String(languageId));
    return l ? l.Language || '' : '';
}

function getHymnalName(hymnalId) {
    const h = hymnals.find(x => String(x.HymnalsID) === String(hymnalId));
    return h ? h.Name || '' : '';
}

function getTuneName(tuneId) {
    const t = tunes.find(x => String(x.TunesID) === String(tuneId));
    return t ? t.Tune || '' : '';
}

function getDifficultyLabel(diff) {
    const labels = { '1': 'Easy', '2': 'Medium', '3': 'Hard' };
    return labels[String(diff)] || '';
}

// ============================================================
// INIT
// ============================================================

export default async function init(route) {
    showLoading(true);
    abortCtrl = new AbortController();

    try {
        // Get permissions
        canEdit = authService.canEditArchive();
        if (canEdit) ensureImporterCss();   // Stile fuer „Add to archive" schon jetzt im Hintergrund laden

        // Load data
        await loadData();

        // Setup UI
        applyReadOnlyUi();
        loadUiState();
        applyDensity();
        populateFilters();
        setupEventListeners();
        setupVirtualScroll();
        syncViewControls();

        // Initial render
        applyFilters();
        updateStats();

        // Hub sub-navigation (Library / Wishlist), opened on the view the link names
        setupArchiveSubnav();
        const linkedView = route?.path?.[0];
        help.setView('Archive', '');   // the Library, unless the link names another view
        if (ARCHIVE_VIEWS.includes(linkedView) && linkedView !== 'library') await showArchiveView(linkedView);

    } catch (error) {
        logger.error('[Archive] Init failed:', error);
        notify.error('Failed to load archive');
    } finally {
        // Always hide loading, even on error
        showLoading(false);
    }
}

// ---- Hub sub-navigation: Library + lazy-loaded Wishlist ----
let wishlistModule = null;

/**
 * Nur-Lese-Archiv: alle schreibenden Bedienelemente aus der Toolbar nehmen.
 * Lesende Aktionen (Suche, Filter, Sortierung, Label-Druck) bleiben erhalten.
 * Die eigentliche Absicherung passiert serverseitig (api/table-acl.php).
 */
function applyReadOnlyUi() {
    const module = document.getElementById('archive-module');
    if (module) module.classList.toggle('archive-readonly', !canEdit);
    if (canEdit) return;

    // „Print Labels" ist lesend und bleibt auch ohne Schreibrecht.
    $('#btnNewRecord')?.remove();
}

async function refreshLibrary() {
    try { await loadData(); applyFilters(); updateStats(); }
    catch (e) { logger.error('[Archive] refresh after import failed', e); }
}

// Stammdaten-Ansichten (Composers/Hymnals/Tunes) sind aus der Unterleiste genommen; ihre Module
// (ArchiveComposers/ArchiveHymnals/ArchiveTunes) wurden am 18.10.2026 geloescht.
function archiveViewContainerId(view) {
    if (view === 'wishlist-choir' || view === 'wishlist-organ') return 'archiveWishlistView';
    return 'archiveLibraryView';
}

const ARCHIVE_VIEWS = ['library', 'wishlist-choir', 'wishlist-organ'];

function setupArchiveSubnav() {
    const subnav = document.querySelector('#archive-module .archive-subnav');
    if (!subnav || subnav._wired) return;
    subnav._wired = true;
    subnav.addEventListener('click', (e) => {
        const btn = e.target.closest('.archive-subtab');
        if (btn) showArchiveView(btn.dataset.arcview);
    });
}

/** Link: #/Archive (library) or #/Archive/<wishlist view>. */
async function showArchiveView(view) {
    const subnav = document.querySelector('#archive-module .archive-subnav');
    if (!subnav || !ARCHIVE_VIEWS.includes(view)) return;
    subnav.querySelectorAll('.archive-subtab').forEach(b => b.classList.toggle('is-active', b.dataset.arcview === view));
    router.setPath('Archive', view === 'library' ? [] : [view]);
    help.setView('Archive', view === 'library' ? '' : view);
    const targetId = archiveViewContainerId(view);
    ['archiveLibraryView', 'archiveWishlistView']
        .forEach(id => { const el = document.getElementById(id); if (el) el.hidden = id !== targetId; });
    const target = document.getElementById(targetId);

    if (view === 'wishlist-choir' || view === 'wishlist-organ') {
        const wishKind = view === 'wishlist-organ' ? 'organ' : 'choir';
        // Modul-Instanz überlebt Tab-Wechsel, das Markup nicht: frischer Container → neu initialisieren
        if (!wishlistModule || !target?.querySelector('.wl-wrap')) {
            try {
                wishlistModule = wishlistModule || await import('./ArchiveWishlist.js');
                await wishlistModule.initWishlist(target, { categories, refreshLibrary, kind: wishKind });
            } catch (err) {
                logger.error('[Archive] wishlist load failed', err);
                if (target) target.innerHTML = '<div class="wl-loading">Failed to load wishlist.</div>';
            }
        } else {
            wishlistModule.setWishlistKind?.(wishKind);
        }
    }
}

/** Back/Forward or a pasted link while the Archive is open (app.js). */
export function applyRoute(route) {
    const view = route?.path?.[0];
    return showArchiveView(ARCHIVE_VIEWS.includes(view) ? view : 'library');
}

async function loadData() {

    const tables = [
        { name: 'Works', setter: (d) => works = d || [] },
        { name: 'Category', setter: (d) => categories = d || [] },
        { name: 'Language', setter: (d) => languages = d || [] },
        { name: 'Composer', setter: (d) => composers = d || [] },
        { name: 'Hymnals', setter: (d) => hymnals = d || [] },
        { name: 'Tunes', setter: (d) => tunes = d || [] },
        { name: 'Files', setter: (d) => files = d || [] },
        { name: 'ExternalLinks', setter: (d) => externalLinks = d || [] },
        { name: 'FileTypes', setter: (d) => fileTypes = d || [] }
    ];
    
    await Promise.all(tables.map(async ({ name, setter }) => {
        try {
            const data = await dataService.load(name, false);
            setter(data);
        } catch (e) {
            logger.warn(`[Archive] Failed to load ${name}:`, e);
            setter([]);
        }
    }));
}

// ============================================================
// FILTERS
// ============================================================

function populateFilters() {
    // Category filter
    // Category filter: nur Hauptrubriken; die Unterrubriken bekommen ein eigenes Select daneben
    const catSelect = $('#filterCategory');
    if (catSelect) {
        catSelect.innerHTML = '<option value="">All Categories</option>' +
            sortCategories(categories).filter(c => !isSubCategory(c))
                .map(c => `<option value="${escapeHtml(String(categoryId(c)))}">${escapeHtml(c.Category || '')}</option>`)
                .join('');
    }
    populateSubCategoryFilter();
    
    // Language filter
    const langSelect = $('#filterLanguage');
    if (langSelect) {
        langSelect.innerHTML = '<option value="">All Languages</option>' +
            [...languages].sort((a, b) => (a.Language || '').localeCompare(b.Language || ''))
                .map(l => `<option value="${l.LanguageID}">${escapeHtml(l.Language)}</option>`)
                .join('');
    }
}

/** Unterrubriken einer Hauptrubrik („Organ" → „Organ (Literature)", „Organ +" …), nach Kurzname sortiert. */
function subCategoriesOf(parentId) {
    const parent = categories.find(c => String(categoryId(c)) === String(parentId));
    if (!parent) return [];
    const name = (parent.Category || '').trim().toLowerCase();
    return categories
        .filter(c => isSubCategory(c) && categoryParentName(c).trim().toLowerCase() === name)
        .map(c => ({ id: String(categoryId(c)), label: categoryDisplayLabel(c).replace(/^↳\s*/, '') }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Zweites Select neben „All Categories": immer sichtbar; hat die gewaehlte Hauptrubrik keine
 * Unterrubriken (oder ist keine gewaehlt), steht dort nur „–" und das Feld ist gesperrt. Traegt die Rubrik selbst Werke (Piano), gibt es dafuer eine eigene
 * Option „Piano only" — reine Klammern (Liturgy, Organ) haben keine.
 */
function populateSubCategoryFilter() {
    const sel = $('#filterSubCategory');
    if (!sel) return;
    const subs = filters.category ? subCategoriesOf(filters.category) : [];
    if (!subs.length) {
        sel.innerHTML = '<option value="">–</option>';
        sel.disabled = true;
        filters.subCategory = '';
        return;
    }
    const parent = categories.find(c => String(categoryId(c)) === String(filters.category));
    const own = parent && !isContainerOnly(parent)
        ? [{ id: String(categoryId(parent)), label: `${parent.Category} only` }]
        : [];
    const opts = [...own, ...subs];
    if (!opts.some(o => o.id === String(filters.subCategory))) filters.subCategory = '';
    sel.innerHTML = '<option value="">All Subcategories</option>' +
        opts.map(o => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.label)}</option>`).join('');
    sel.value = filters.subCategory;
    sel.disabled = false;
}

/** Kategorie-IDs, die der Filter abdeckt: gewaehlte Unterrubrik, sonst Rubrik + alle Unterrubriken. */
function filterCategoryIds() {
    if (!filters.category) return null;
    if (filters.subCategory) return [String(filters.subCategory)];
    return [String(filters.category), ...subCategoriesOf(filters.category).map(s => s.id)];
}

function applyFilters() {
    const searchLower = normalizeText(filters.search);
    // Hauptrubrik ohne Unterauswahl nimmt alle ihre Unterrubriken mit. Einmal vorab, nicht je Werk.
    const categoryIds = filterCategoryIds();
    // Filter „Choir": Stücke anderer Rubriken mit Octavo-Datei zählen mit (src/core/choir-octavo.js) —
    // derselbe Eintrag, keine Kopie. Hymn Tunes und Liturgy bleiben draussen.
    const choirCat = categories.find(c => String(c.Category || '').trim().toLowerCase() === 'choir');
    const octavoChoir = categoryIds && choirCat && categoryIds.includes(String(categoryId(choirCat)))
        ? octavoChoirWorkIds({ works, files, fileTypes, categories })
        : null;
    // Stücke, die die Suche mit EIGENEN Feldern treffen (Titel, Opus, Tags, Tune …) — nicht nur über
    // Komponist/Rubrik, die sie vom Band erben. Nur solche Treffer klappen den Band auf: „Bach" zeigt
    // die zehn Bände zu, „bach toccata" klappt die Toccaten auf (Nutzerwunsch 09.10.2026).
    ownMatchIds = new Set();
    
    filteredWorks = works.filter(work => {
        // Quick search
        if (searchLower) {
            // Alle durchsuchbaren Felder zu einem Heuhaufen vereinen (alle bereits normalisiert:
            // Groß/Klein + Akzente + Punktuation gefaltet).
            const own = [
                normalizeText(work.Title),
                normalizeText(work.Opus),          // Opus steht nie im Titel (src/core/opus.js)
                normalizeText(work.Tags),
                normalizeText(getTuneName(work.TunesID)),
                normalizeText(work.Jahreskreis),
                normalizeText(work['Hymnal Number']),
            ].filter(Boolean).join(' ');
            const inherited = [
                normalizeText(getComposerNames(work)),
                normalizeText(getCategoryName(work.CategoryID)),
            ].filter(Boolean).join(' ');
            const haystack = `${own} ${inherited}`;

            // Wortweise UND: jedes Suchwort muss in IRGENDEINEM Feld vorkommen — Wörter dürfen auf
            // verschiedene Felder fallen ("bach toccata" → Komponist Bach + Titel Toccata).
            const words = searchLower.split(' ').filter(Boolean);
            if (!words.every(w => haystack.includes(w))) return false;
            // Eigener Treffer = mindestens ein Suchwort steckt im Stück selbst und NICHT schon im geerbten
            // Komponisten-/Rubriktext („johann" in einem Titel zählt bei der Suche „Johann Sebastian Bach" nicht).
            if (work.ParentWorkID && words.some(w => own.includes(w) && !inherited.includes(w))) ownMatchIds.add(String(work.WorksID));
        }
        
        // Favorites filter
        if (filters.favorites && Number(work.Preferred) !== 1) {
            return false;
        }

        // „Ohne Noten": Werke, zu denen keine eigene Datei hinterlegt ist — dieselbe Prüfung
        // wie das ⚠️ in der Zeile (z. B. die aus den OLQA-Musikplänen angelegten Werke).
        if (filters.noScores && hasDocuments(work.id ?? work.WorksID)) {
            return false;
        }

        // Category filter
        if (categoryIds && !categoryIds.includes(String(work.CategoryID))
            && !octavoChoir?.has(String(work.id ?? work.WorksID))) {
            return false;
        }
        
        // Language filter
        if (filters.language && String(work.LanguageID) !== filters.language) {
            return false;
        }

        return true;
    });
    
    // Sort
    filteredWorks.sort((a, b) => {
        let valA, valB;
        
        switch (sortField) {
            case 'Composer':
                valA = getComposerName(a.ComposerID);
                valB = getComposerName(b.ComposerID);
                break;
            case 'Category':
                valA = getCategoryName(a.CategoryID);
                valB = getCategoryName(b.CategoryID);
                break;
            case 'DateAdded':
                valA = a.DateAdded || '';
                valB = b.DateAdded || '';
                break;
            default:
                valA = a.Title || '';
                valB = b.Title || '';
        }
        
        const cmp = String(valA).localeCompare(String(valB), undefined, { sensitivity: 'base' });
        return sortDir === 'asc' ? cmp : -cmp;
    });
    
    // Auto-Expand: Suchtreffer klappt Buchstaben, Sammelbände und Komponisten-Gruppen auf;
    // wird die Suche geleert, klappt alles wieder zu.
    //
    // WICHTIG: Die Auto-Expansion wird bei JEDER Filteränderung von Null aufgebaut. Würde sie
    // (wie früher) nur ergänzt, blieben die Dutzende Bände offen, die ein früherer Tastendruck
    // ("B", "Ba", …) getroffen hat — die Liste wirkte dann dauerhaft „alles ausgeklappt".
    // Ein Sammelband wird bei JEDEM aktiven Filter gefiltert aufgeklappt, sonst stünde der
    // Band ohne sichtbaren Grund in der Trefferliste. Buchstaben-/Komponisten-Gruppen klappen
    // dagegen nur bei einer Textsuche auf; ein breiter Kategorie-Filter soll nicht das halbe
    // Alphabet aufreißen.
    const filterActive = Object.values(filters).some(Boolean);
    const narrowSearch = Boolean(searchLower);

    // Manuelle Auf-/Zuklapp-Entscheidungen gelten für EINE Filterlage. Ändert sich die Suche,
    // starten Bände, Buchstaben und Komponisten wieder neutral — sonst bliebe ein bei „Bach"
    // aufgeklappter Band auch bei „Mozart" komplett offen. Andere applyFilters()-Auslöser
    // (z.B. ⭐ umschalten) lassen die Signatur unverändert und damit alles Aufgeklappte stehen.
    const filterSig = JSON.stringify(filters);
    if (filterSig !== prevFilterSig) {
        expandedParents.clear();
        collapsedParents.clear();
        expandedComposers.clear();
        expandedLetters.clear();
    }
    prevFilterSig = filterSig;

    autoExpandedParents = new Set();
    if (filterActive) {
        const byId = new Map(works.map(w => [String(w.WorksID), w]));
        for (const w of filteredWorks) {
            // Sammelband aufklappen, sobald ein STÜCK darin trifft — angezeigt werden dann
            // ausschließlich die Treffer (Filterung siehe appendTopLevelEntries), nicht der
            // ganze Band. Trifft nur der Band selbst (Titel/Komponist des Bandes), bleibt er zu.
            if (w.ParentWorkID && (!narrowSearch || ownMatchIds.has(String(w.WorksID)))) {
                autoExpandedParents.add(String(w.ParentWorkID));
            }
            if (!narrowSearch) continue;
            // Komponist des Top-Level-Eintrags (bei Stücken: der des Sammelbands)
            const topWork = w.ParentWorkID ? (byId.get(String(w.ParentWorkID)) || w) : w;
            const gKey = composerGroupKey(topWork);
            expandedComposers.add(gKey);
            expandedLetters.add(composerLetter(gKey));
        }
    }

    // Keyboard-Auswahl zurücksetzen — die Liste hat sich geändert
    activeIndex = -1;

    // Gruppieren: Komponisten-Ansicht bzw. Sammelband-Folding (flache Ansicht)
    displayRows = buildDisplayRows();

    // Update UI
    updateResultsCount();
    updateActiveFilters();
    renderVirtualList(true);
}

/** Gruppen-Schlüssel eines Werks für die Komponisten-Ansicht. */
function composerGroupKey(work) {
    const cid = work.ComposerID != null && String(work.ComposerID) !== '' ? String(work.ComposerID) : '';
    return cid ? `c${cid}` : 'none';
}

/** A-Z-Buchstabe (Level 1) eines Komponisten-Gruppen-Keys; '#' für nicht-alpha/ohne Komponist.
 *  Memoized — wird bei der Suche pro Treffer aufgerufen (O(1) statt composers.find). */
let _letterCacheSource = null;
let _letterCache = new Map();
function composerLetter(groupKey) {
    if (groupKey === 'none') return '#';
    if (_letterCacheSource !== composers) { _letterCacheSource = composers; _letterCache = new Map(); }
    if (_letterCache.has(groupKey)) return _letterCache.get(groupKey);
    const c = composers.find(x => String(x.ComposerID) === groupKey.slice(1));
    const name = ((c?.LastName || '').trim() || (c?.FirstName || '').trim());
    const first = normalizeText(name).charAt(0).toUpperCase();
    const letter = /^[A-Z]$/.test(first) ? first : '#';
    _letterCache.set(groupKey, letter);
    return letter;
}

/**
 * Baut die Render-Liste aus den gefilterten Werken.
 * - Komponisten-Ansicht (Standard): alphabetisch nach Nachname gruppiert; Gruppen sind
 *   klappbar, Suchtreffer klappen automatisch auf.
 * - Sammelbände (Werke mit Kindern via ParentWorkID) erscheinen als klappbare Kopfzeile,
 *   Stücke eingerückt darunter (sortiert nach Seite).
 * - isMatch markiert echte Suchtreffer (Kontext-Zeilen nicht).
 */
function buildDisplayRows() {
    const childrenByParent = new Map();
    childCountById = new Map();   // Stücke je Sammelband
    for (const w of works) {
        if (!w.ParentWorkID) continue;
        const pid = String(w.ParentWorkID);
        childCountById.set(pid, (childCountById.get(pid) || 0) + 1);
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(w);
    }
    const byId = new Map(works.map(w => [String(w.WorksID), w]));
    const matchedIds = new Set(filteredWorks.map(w => String(w.WorksID)));

    // Top-Level-Reihenfolge: Sortierung der Treffer beibehalten, Sammelband nur einmal
    const topLevel = [];
    const seen = new Set();
    for (const w of filteredWorks) {
        const wid = String(w.WorksID);
        const pid = w.ParentWorkID ? String(w.ParentWorkID) : null;
        if (pid && byId.has(pid)) {
            if (!seen.has(pid)) { seen.add(pid); topLevel.push(byId.get(pid)); }
        } else {
            if (!seen.has(wid)) { seen.add(wid); topLevel.push(w); }
        }
    }

    if (viewMode !== 'composer') {
        const rows = [];
        appendTopLevelEntries(rows, topLevel, childrenByParent, matchedIds);
        return rows;
    }

    // ── 3-Ebenen-Hierarchie: A-Z-Buchstabe (Level 1, default zugeklappt) →
    //    Komponisten (Level 2) → Werke (Level 3). "Without composer" + nicht-alpha → '#' (am Ende).
    const compById = new Map(composers.map(c => [String(c.ComposerID), c]));
    const groups = new Map();
    for (const top of topLevel) {
        const key = composerGroupKey(top);
        if (!groups.has(key)) {
            const comp = key === 'none' ? null : compById.get(key.slice(1));
            // Nur Nachname ODER nur Vorname vorhanden → kein führendes/hängendes Komma
            const last = (comp?.LastName || '').trim();
            const first = (comp?.FirstName || '').trim();
            const name = comp
                ? (last && first ? `${last}, ${first}` : (last || first || 'Unknown'))
                : 'Without composer';
            const sortKey = comp ? normalizeText(`${last || first} ${first}`) : '￿';
            groups.set(key, { name, sortKey, entries: [], letter: composerLetter(key) });
        }
        groups.get(key).entries.push(top);
    }

    // Komponisten alphabetisch, dann nach Anfangsbuchstaben bucketn ('#' ans Ende)
    const sortedGroups = [...groups.entries()].sort((a, b) => a[1].sortKey.localeCompare(b[1].sortKey));
    const letterBuckets = new Map();   // letter → [{key, g}]
    for (const [key, g] of sortedGroups) {
        if (!letterBuckets.has(g.letter)) letterBuckets.set(g.letter, []);
        letterBuckets.get(g.letter).push({ key, g });
    }
    const letters = [...letterBuckets.keys()].sort((a, b) => {
        if (a === '#') return 1;
        if (b === '#') return -1;
        return a.localeCompare(b);
    });

    const rows = [];
    for (const letter of letters) {
        const bucket = letterBuckets.get(letter);
        const workCount = bucket.reduce((n, { g }) => n + g.entries.length, 0);
        const letterExpanded = expandedLetters.has(letter);
        rows.push({ isLetter: true, letter, composerCount: bucket.length, workCount, expanded: letterExpanded });
        if (!letterExpanded) continue;
        for (const { key, g } of bucket) {
            const expanded = expandedComposers.has(key);
            rows.push({ isComposer: true, key, name: g.name, count: g.entries.length, expanded, letter: '' });
            if (expanded) appendTopLevelEntries(rows, g.entries, childrenByParent, matchedIds, true);
        }
    }
    return rows;
}

/** A-Z-Buchstaben-Gruppe (Level 1) auf-/zuklappen. */
function toggleLetter(letter) {
    if (expandedLetters.has(letter)) expandedLetters.delete(letter);
    else expandedLetters.add(letter);
    displayRows = buildDisplayRows();
    renderVirtualList(true);
}

/** Top-Level-Einträge (Standalone + Sammelbände mit Stücken) in die Render-Liste schieben. */
function appendTopLevelEntries(rows, entries, childrenByParent, matchedIds, inGroup = false) {
    // Einzelwerke zuerst (in der gewählten Sortierung), Sammelbände als Block darunter, unter sich
    // nach Titel mit Zahlenlogik („Volume 2" vor „Volume 10") — Nutzerwunsch 09.10.2026.
    const singles = [], albums = [];
    for (const top of entries) (childrenByParent.get(String(top.WorksID))?.length ? albums : singles).push(top);
    albums.sort((a, b) => {
        const c = String(a.Title || '').localeCompare(String(b.Title || ''), undefined, { numeric: true, sensitivity: 'base' });
        return sortField === 'Title' && sortDir === 'desc' ? -c : c;
    });
    for (const top of [...singles, ...albums]) {
        const tid = String(top.WorksID);
        const kids = childrenByParent.get(tid);
        if (kids?.length) {
            // Drei Zustände, Vorrang: manuell zugeklappt > manuell voll > Suchtreffer-gefiltert.
            // „Voll" zeigt alle Stücke, „gefiltert" nur die Treffer der aktuellen Suche.
            const autoHit = autoExpandedParents.has(tid);
            const collapsed = collapsedParents.has(tid);
            const manual = !collapsed && expandedParents.has(tid);
            const filtered = !collapsed && !manual && autoHit;
            const expanded = manual || filtered;
            let sorted = [...kids].sort((a, b) => {
                const pa = parseInt(a.PageStart) || 99999;
                const pb = parseInt(b.PageStart) || 99999;
                if (pa !== pb) return pa - pb;
                return (a.Title || '').localeCompare(b.Title || '');
            });
            if (filtered) sorted = sorted.filter(k => matchedIds.has(String(k.WorksID)));
            rows.push({
                work: top, isParent: true, expanded, inGroup,
                isMatch: matchedIds.has(tid),
                childCount: kids.length,
                // Anzahl sichtbarer Stücke, wenn der Band von der Suche gefiltert wird
                shownCount: filtered ? sorted.length : null,
                // Band hat Suchtreffer → Badge schaltet zwischen „nur Treffer" und „alle Stücke"
                canFilter: autoHit,
            });
            if (!expanded) continue;   // zugeklappt: nur die Kopfzeile
            for (let i = 0; i < sorted.length; i++) {
                rows.push({
                    work: sorted[i],
                    isChild: true,
                    inGroup,
                    isLastChild: i === sorted.length - 1,
                    isMatch: matchedIds.has(String(sorted[i].WorksID)),
                });
            }
        } else {
            rows.push({ work: top, inGroup, isMatch: true });
        }
    }
}

/** Komponisten-Gruppe auf-/zuklappen. */
function toggleComposer(key) {
    if (expandedComposers.has(key)) expandedComposers.delete(key);
    else expandedComposers.add(key);
    displayRows = buildDisplayRows();
    renderVirtualList(true);
}

/** Sammelband auf-/zuklappen (Klick auf das Chevron) — reiner Auf/Zu-Schalter.
 *  Zuklappen geht IMMER, auch wenn die Suche den Band aufgeklappt hat. Beim erneuten Aufklappen
 *  landet ein Suchtreffer-Band wieder in der gefilterten Ansicht (nur Treffer); ein Band ohne
 *  Treffer klappt voll auf. „Alle Stücke trotz Suche" macht das Badge (toggleCollectionFull). */
function toggleCollection(workId) {
    const id = String(workId);
    const isOpen = !collapsedParents.has(id) && (expandedParents.has(id) || autoExpandedParents.has(id));
    if (isOpen) {
        expandedParents.delete(id);
        collapsedParents.add(id);
    } else {
        collapsedParents.delete(id);
        if (!autoExpandedParents.has(id)) expandedParents.add(id);
    }
    displayRows = buildDisplayRows();
    renderVirtualList(true);
}

/** Badge-Klick am Sammelband: zwischen „nur die Treffer" und „alle Stücke" umschalten. */
function toggleCollectionFull(workId) {
    const id = String(workId);
    collapsedParents.delete(id);
    if (expandedParents.has(id)) expandedParents.delete(id);   // zurück zur Treffer-Ansicht
    else expandedParents.add(id);
    displayRows = buildDisplayRows();
    renderVirtualList(true);
}

function updateResultsCount() {
    const countEl = $('#resultsCount');
    if (countEl) {
        countEl.textContent = `Showing ${filteredWorks.length} of ${works.length} entries`;
    }
}

function updateStats() {
    const statsEl = $('#archiveStats');
    if (statsEl) {
        statsEl.textContent = `${works.length} entries`;
    }
}

// „Clear all" steht direkt neben dem Favoriten-Stern und zeigt sich nur, solange ein
// Filter gesetzt ist — die frühere Zeile „Active filters:" mit den Chips ist weg.
function updateActiveFilters() {
    const btn = $('#btnClearAllFilters');
    if (!btn) return;
    const active = !!(filters.search || filters.favorites || filters.noScores || filters.category || filters.language);
    btn.hidden = !active;
}

function syncFiltersToUI() {
    $('#archiveSearch').value = filters.search;
    $('#filterCategory').value = filters.category;
    populateSubCategoryFilter();
    $('#filterLanguage').value = filters.language;
    const favBtn = $('#btnFavFilter');
    if (favBtn) {
        favBtn.classList.toggle('active', !!filters.favorites);
        favBtn.textContent = filters.favorites ? '★' : '☆';
    }
    const noScoreBtn = $('#btnNoScoreFilter');
    if (noScoreBtn) noScoreBtn.classList.toggle('active', !!filters.noScores);
}

function clearAllFilters() {
    Object.keys(filters).forEach(k => filters[k] = '');
    syncFiltersToUI();
    applyFilters();
}

// ============================================================
// VIRTUAL SCROLLING
// ============================================================

// Window-getriebenes Virtual-Scrolling: die Seite selbst scrollt (Browser-Scrollbar am Rand),
// es gibt keinen eigenen Scroll-Container mehr.
//   scrollTop       = wie weit die Liste über den oberen Viewport-Rand hinausgeschoben ist
//   containerHeight = sichtbare Viewport-Höhe (leicht überschätzt → ein paar Puffer-Zeilen)
function measureScroll() {
    const list = $('#archiveList');
    if (!list) return;
    // UI-Zoom (html { zoom: 0.85 }, styles/ui-zoom.css): getBoundingClientRect/innerHeight liefern
    // sichtbare Pixel, ROW_HEIGHT und die translateY-Positionen sind Layout-Pixel. Ohne Umrechnung
    // laeuft der gerenderte Bereich bei langen Listen (aufgeklappte Psalter) um 15 % hinterher → weiss.
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const rect = list.getBoundingClientRect();
    scrollTop = Math.max(0, -rect.top / zoom);
    containerHeight = window.innerHeight / zoom;
}

// App-Header-Höhe als Sticky-Offset für die Toolbar bereitstellen.
function updateStickyOffset() {
    const mod = $('#archive-module');
    const header = document.querySelector('.app-header');
    if (mod && header) mod.style.setProperty('--archive-sticky-top', header.offsetHeight + 'px');
}

function setupVirtualScroll() {
    const list = $('#archiveList');
    if (!list) return;

    // tab-content hat overflow-x:hidden → overflow-y wird implizit zum Scroll-Container.
    // Für Archive aufheben, damit die SEITE scrollt (ein Browser-Scrollbar) und die
    // sticky Toolbar am Viewport pinnt. In cleanup() wieder entfernt.
    document.getElementById('tab-content')?.classList.add('archive-fullpage');

    updateStickyOffset();
    measureScroll();

    // Scroll-/Resize-Render per rAF drosseln; window statt Container.
    let scrollRaf = 0;
    const onScroll = () => {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = requestAnimationFrame(() => renderVirtualList());
    };
    window.addEventListener('scroll', onScroll, { passive: true, signal: abortCtrl.signal });
    window.addEventListener('resize', () => {
        updateStickyOffset();
        onScroll();
    }, { passive: true, signal: abortCtrl.signal });
}

let lastRenderRange = { start: -1, end: -1, count: -1 };
const renderedRows = new Map();   // row-key → DOM-Element (Wiederverwendung beim Scrollen)

function rowKey(entry) {
    if (entry.isLetter) return 'ltr:' + entry.letter;
    if (entry.isComposer) return 'comp:' + entry.key;
    return (entry.isChild ? 'ch:' : 'w:') + entry.work.WorksID;
}

function renderVirtualList(force = false) {
    const list = $('#archiveList');
    if (!list) return;

    // Aktuelle Scroll-Position/Viewport frisch messen (window-getrieben)
    measureScroll();

    const totalHeight = displayRows.length * ROW_HEIGHT;
    list.style.height = `${totalHeight}px`;

    // Scroll-Position clampen — nach Filter/Zuklappen kann die Liste kürzer sein.
    // (Die Browser-Scrollbar klemmt window.scrollY beim Schrumpfen selbst nach.)
    const maxScroll = Math.max(0, totalHeight - containerHeight);
    if (scrollTop > maxScroll) scrollTop = maxScroll;

    // Calculate visible range
    const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
    const visibleCount = Math.ceil(containerHeight / ROW_HEIGHT) + (BUFFER_ROWS * 2);
    const endIndex = Math.min(displayRows.length, startIndex + visibleCount);

    // Beim Scrollen nur neu rendern, wenn sich der sichtbare Bereich geändert hat
    if (!force
        && startIndex === lastRenderRange.start
        && endIndex === lastRenderRange.end
        && displayRows.length === lastRenderRange.count) return;
    lastRenderRange = { start: startIndex, end: endIndex, count: displayRows.length };

    // Datenänderung → alles frisch aufbauen; beim Scrollen werden bestehende
    // Zeilen-Elemente WIEDERVERWENDET (kein innerHTML-Rebuild → kein Flackern).
    if (force) {
        list.innerHTML = '';
        renderedRows.clear();
    }

    const needed = new Set();
    const tmp = document.createElement('div');
    for (let i = startIndex; i < endIndex; i++) {
        const entry = displayRows[i];
        const key = rowKey(entry);
        needed.add(key);
        let el = renderedRows.get(key);
        if (!el) {
            tmp.innerHTML = renderRow(entry, i);
            el = tmp.firstElementChild;
            if (!el) continue;
            list.appendChild(el);
            renderedRows.set(key, el);
        } else {
            el.style.transform = `translateY(${i * ROW_HEIGHT}px)`;
            el.classList.toggle('is-active', i === activeIndex);
        }
    }
    for (const [key, el] of renderedRows) {
        if (!needed.has(key)) { el.remove(); renderedRows.delete(key); }
    }
    
    // Delegation: attach once per list element
    if (!list._archiveDelegated) {
        list._archiveDelegated = true;
        list.addEventListener('click', (e) => {
            const row = e.target.closest('.archive-row');
            if (!row) return;

            if (e.target.closest('.btn-row-delete')) {
                e.stopPropagation();
                handleRowDelete(row.dataset.id, row.dataset.title);
                return;
            }
            if (e.target.classList.contains('quick-upload-btn')) {
                e.stopPropagation();
                handleQuickUpload(e.target.dataset);
                return;
            }
            const favBtn = e.target.closest('.btn-row-fav');
            if (favBtn) {
                e.stopPropagation();
                toggleFavorite(favBtn.dataset.id);
                return;
            }
            const disBtn = e.target.closest('.btn-row-dis');
            if (disBtn) {
                e.stopPropagation();
                toggleDisliked(disBtn.dataset.id);
                return;
            }
            const openBtn = e.target.closest('.btn-row-open');
            if (openBtn) {
                e.stopPropagation();
                openDetailModal(openBtn.dataset.id);
                return;
            }
            // A-Z-Buchstabe (Level 1): Klick klappt auf/zu
            if (row.classList.contains('letter-row')) {
                toggleLetter(row.dataset.letter);
                return;
            }
            // Komponisten-Gruppe: Klick klappt auf/zu
            if (row.classList.contains('composer-row')) {
                toggleComposer(row.dataset.composer);
                return;
            }
            // Sammelband-Kopf: TITEL-Klick öffnet das Detail-Modal; Auf-/Zuklappen
            // NUR über das Chevron-Icon vor dem Titel (getrennte Klick-Zonen).
            if (row.classList.contains('is-parent')) {
                const badgeToggle = e.target.closest('.badge-collection.is-toggle');
                if (badgeToggle) {
                    e.stopPropagation();
                    toggleCollectionFull(badgeToggle.dataset.id);
                } else if (e.target.closest('.collection-chevron')) {
                    toggleCollection(row.dataset.id);
                } else {
                    openDetailModal(row.dataset.id);
                }
                return;
            }
            if (row.dataset.id) openDetailModal(row.dataset.id);
        });
    }
}

// Suchbegriff im Text hervorheben (<mark>) — case-insensitiv auf dem Originaltext
function highlightMatch(text, term) {
    const safe = escapeHtml(text);
    if (!term) return safe;
    // Mehrwort: jedes Suchwort einzeln markieren (passt zur wortweisen Suche).
    const words = String(term).trim().split(/\s+/).filter(Boolean)
        .map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!words.length) return safe;
    try {
        return safe.replace(new RegExp(`(${words.join('|')})`, 'ig'), '<mark>$1</mark>');
    } catch { return safe; }
}

/** Stück-Zähler am Sammelband-Kopf. Hat der Band Suchtreffer, ist das Badge ein Schalter
 *  zwischen „nur die Treffer" (orange, „3 of 42 pieces") und „alle Stücke". */
function collectionBadge(entry) {
    const id = entry.work.WorksID;
    const all = `${entry.childCount} ${entry.childCount !== 1 ? 'pieces' : 'piece'}`;
    // Zugeklappt ist der Zähler nur Information — geschaltet wird erst im offenen Band.
    if (!entry.canFilter || !entry.expanded) return `<span class="badge-collection">${all}</span>`;
    const filtered = entry.shownCount != null;
    return `<button class="badge-collection is-toggle${filtered ? ' is-filtered' : ''}" data-id="${id}"
        title="${filtered ? `Show all ${entry.childCount} pieces` : 'Show only search matches'}"
        >${filtered ? `${entry.shownCount} of ${entry.childCount} pieces` : all}</button>`;
}

function renderRow(entry, index) {
    const top = index * ROW_HEIGHT;
    const activeClass = index === activeIndex ? ' is-active' : '';

    // ── A-Z-Buchstaben-Kopfzeile (Level 1) ──
    if (entry.isLetter) {
        return `
            <div class="archive-row letter-row${entry.expanded ? ' is-expanded' : ''}${activeClass}" data-letter="${escapeHtml(entry.letter)}" style="transform: translateY(${top}px)">
                <div class="composer-avatar letter-avatar">${escapeHtml(entry.letter)}</div>
                <div class="composer-name letter-name"><span class="collection-chevron" title="${entry.expanded ? 'Collapse' : 'Expand'}">▸</span><span class="title-text">${escapeHtml(entry.letter)}</span></div>
                <div class="composer-count letter-count">${entry.composerCount} composer${entry.composerCount === 1 ? '' : 's'} · ${entry.workCount} ${entry.workCount === 1 ? 'entry' : 'entries'}</div>
            </div>
        `;
    }

    // ── Komponisten-Kopfzeile (Level 2, gruppierte Ansicht) ──
    if (entry.isComposer) {
        return `
            <div class="archive-row composer-row${entry.expanded ? ' is-expanded' : ''}${activeClass}" data-composer="${escapeHtml(entry.key)}" style="transform: translateY(${top}px)">
                <div class="composer-avatar-spacer"></div>
                <div class="composer-name"><span class="collection-chevron" title="${entry.expanded ? 'Collapse' : 'Expand'}">▸</span><span class="title-text">${highlightMatch(entry.name, filters.search)}</span></div>
                <div class="composer-count">${entry.count} ${entry.count === 1 ? 'entry' : 'entries'}</div>
            </div>
        `;
    }

    const work = entry.work;
    const id = work.WorksID;
    // Opus/Werkverzeichnis (z.B. "BWV 552") wird dem Titel vorangestellt: "Opus, Titel".
    // Im Titel selbst steht es nie (api/opus-lib.php); die Prüfung fängt nur Altbestände ab.
    const opus = (work.Opus || '').trim();
    const rawTitle = work.Title || 'Untitled';
    const title = (opus && !rawTitle.toLowerCase().includes(opus.toLowerCase())) ? `${opus}, ${rawTitle}` : rawTitle;
    const composerName = getComposerNames(work);
    const categoryName = getCategoryName(work.CategoryID);
    const languageName = getLanguageName(work.LanguageID);
    const hymnalName = getHymnalName(work.HymnalsID);
    const hymnNr = work['Hymnal Number'];   // DB-Spalte heißt "Hymnal Number", nicht HymnNr
    const difficulty = getDifficultyLabel(work.Difficulty);
    const jahreskreis = work.Jahreskreis || '';

    const hasDocs = hasDocuments(id);
    const isFav = Number(work.Preferred) === 1;
    const isBad = Number(work.Disliked) === 1;   // „schlecht" markiert (einheitliches Werk-Flag)
    const catId = String(work.CategoryID);

    // Zeilen-Aktionen. Ohne Schreibrechte (Nur-Lese-Archiv) entfallen 👎, ⭐ und 🗑️ —
    // sie schreiben alle auf Works und würden serverseitig 403 liefern.
    const disBtn = canEdit
        ? `<button class="btn-row-dis${isBad ? ' is-bad' : ''}" data-id="${id}" title="${isBad ? 'Remove “bad” mark' : 'Mark as bad'}">👎</button>`
        : '';
    const favBtn = canEdit
        ? `<button class="btn-row-fav${isFav ? ' is-fav' : ''}" data-id="${id}" title="${isFav ? 'Remove favorite' : 'Mark as favorite'}">${isFav ? '★' : '☆'}</button>`
        : (isFav ? `<span class="btn-row-fav is-fav is-static" title="Favorite">★</span>` : '');
    const delBtn = canEdit && authService.canDeleteWork(work)   // Assistent: keine Orgelstücke löschen
        ? `<button class="btn-row-delete" title="Delete">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>`
        : '';

    // For Psalm (5) and Alleluia (9), show Jahreskreis with composer in parentheses
    let subtitle;
    if (catId === '5' || catId === '9') {
        const parts = [jahreskreis, composerName].filter(Boolean);
        subtitle = parts.length === 2 ? `${jahreskreis} (${composerName})` : (parts[0] || '');
    } else {
        subtitle = composerName;
    }

    const pageBadge = work.PageStart
        ? `<span class="badge-page">p. ${work.PageStart}${work.PageEnd ? '–' + work.PageEnd : '+'}</span>`
        : '';

    const groupClass = entry.inGroup ? ' in-group' : '';

    // ── Stück eines Sammelbands: eingerückt, Konnektor, kompakt ──
    if (entry.isChild) {
        const hitClass = filters.search && entry.isMatch ? ' is-hit' : '';
        return `
            <div class="archive-row is-child${entry.isLastChild ? ' is-last-child' : ''}${hitClass}${groupClass}${activeClass}" data-id="${id}" data-title="${escapeHtml(title)}" style="transform: translateY(${top}px)">
                <div class="child-connector"><span></span></div>
                <div class="row-main">
                    <div class="row-title">${highlightMatch(title, filters.search)}</div>
                    <div class="row-subtitle">${highlightMatch(subtitle, filters.search)}</div>
                </div>
                <div class="row-badges"></div>
                <div class="row-hymnal">${pageBadge}</div>
                <div class="row-actions">
                    ${favBtn}
                    ${delBtn}
                </div>
            </div>
        `;
    }

    // ── Sammelband-Kopf: Inhaltsverzeichnis-Optik, klappbar ──
    if (entry.isParent) {
        return `
            <div class="archive-row is-parent${entry.expanded ? ' is-expanded' : ''}${groupClass}${activeClass}${isBad ? ' is-bad' : ''}" data-id="${id}" data-title="${escapeHtml(title)}" style="transform: translateY(${top}px)">
                <div class="file-indicator collection-indicator">📚</div>
                <div class="row-main">
                    <div class="row-title"><span class="collection-chevron" title="${entry.expanded ? 'Collapse' : 'Expand'}">▸</span><span class="title-text">${highlightMatch(title, filters.search)}</span></div>
                    <div class="row-subtitle">${highlightMatch(subtitle, filters.search)}</div>
                </div>
                <div class="row-badges">
                    ${categoryName ? `<span class="badge badge-category">${escapeHtml(categoryName)}</span>` : ''}
                    ${languageName ? `<span class="badge badge-language">${escapeHtml(languageName)}</span>` : ''}
                </div>
                <div class="row-hymnal">${collectionBadge(entry)}</div>
                <div class="row-actions">
                    <button class="btn-row-open" data-id="${id}" title="Open details">✎</button>
                    ${favBtn}
                    ${disBtn}
                    ${delBtn}
                </div>
            </div>
        `;
    }

    // ── Standard-Zeile (Einzelwerke) ──

    // Check for missing documents
    let needsUpload = !hasDocs;
    let uploadButtons = '';

    // Special logic for Psalms (category 5)
    if (!canEdit) {
        // Nur-Lese-Archiv: fehlende Dokumente bleiben als ⚠️ sichtbar, aber ohne Upload-Buttons.
        needsUpload = catId === '5'
            ? !(hasDocumentByType(id, 'cantor') && hasDocumentByType(id, 'melodie'))
            : !hasDocs;
    } else if (catId === '5') {
        const hasCantor = hasDocumentByType(id, 'cantor');
        const hasMelodie = hasDocumentByType(id, 'melodie');
        needsUpload = !hasCantor || !hasMelodie;

        if (!hasCantor) {
            uploadButtons += `<button class="quick-upload-btn" data-type="cantor" data-id="${id}" data-title="${escapeHtml(title)}">📤 Cantor</button>`;
        }
        if (!hasMelodie) {
            uploadButtons += `<button class="quick-upload-btn" data-type="melodie" data-id="${id}" data-title="${escapeHtml(title)}">🎵 Melody</button>`;
        }
    } else if (!hasDocs) {
        // Alleluia (6), Hymn Tune (4)
        const fileType = catId === '4' ? 'melodie' : 'cantor';
        const icon = catId === '4' ? '🎵' : '📤';
        uploadButtons = `<button class="quick-upload-btn" data-type="${fileType}" data-id="${id}" data-title="${escapeHtml(title)}">${icon} Upload</button>`;
    }

    const rowClass = needsUpload ? 'archive-row no-documents' : 'archive-row';

    return `
        <div class="${rowClass}${groupClass}${activeClass}${isBad ? ' is-bad' : ''}" data-id="${id}" data-title="${escapeHtml(title)}" style="transform: translateY(${top}px)">
            <div class="file-indicator ${hasDocs ? 'has-files' : 'no-files'}">
                ${hasDocs ? '📄' : '⚠️'}
            </div>
            <div class="row-main">
                <div class="row-title">${highlightMatch(title, filters.search)}</div>
                <div class="row-subtitle">${highlightMatch(subtitle, filters.search)}</div>
            </div>
            <div class="row-badges">
                ${categoryName ? `<span class="badge badge-category">${escapeHtml(categoryName)}</span>` : ''}
                ${languageName ? `<span class="badge badge-language">${escapeHtml(languageName)}</span>` : ''}
                ${difficulty ? `<span class="badge badge-difficulty">${escapeHtml(difficulty)}</span>` : ''}
            </div>
            <div class="row-hymnal">
                ${hymnalName ? `${escapeHtml(hymnalName)}${hymnNr ? ` #${hymnNr}` : ''}` : ''}
            </div>
            <div class="row-actions">
                ${uploadButtons}
                ${favBtn}
                ${disBtn}
                ${delBtn}
            </div>
        </div>
    `;
}

// ============================================================
// FAVORIT (Works.Preferred) UMSCHALTEN
// ============================================================

async function toggleFavorite(workId) {
    if (!canEdit) return;
    const worksData = dataService.get('Works') || [];
    const work = worksData.find(w => String(w.WorksID) === String(workId) || String(w.id) === String(workId));
    if (!work) return;
    const newVal = Number(work.Preferred) === 1 ? 0 : 1;
    try {
        const res = await fetch(`/api/db-proxy.php?table=Works&id=${workId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Preferred: newVal } }),
        });
        if (!res.ok) throw new Error('update failed');

        // Cache + In-Memory-State synchron halten, dann nur die sichtbaren Zeilen neu rendern.
        work.Preferred = newVal;
        dataService.setLocalData('Works', worksData);
        const local = works.find(w => String(w.WorksID) === String(workId));
        if (local) local.Preferred = newVal;
        const filtered = filteredWorks.find(w => String(w.WorksID) === String(workId));
        if (filtered) filtered.Preferred = newVal;

        // Kein lokaler Re-Render nötig — der eigene worksData-updated-Listener rendert via applyFilters
        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        notify.success(newVal ? '⭐ Marked as favorite' : 'Favorite removed');
    } catch (error) {
        logger.error('[Archive] Favorit-Umschalten fehlgeschlagen:', error);
        notify.error('Could not change favorite');
    }
}

// ============================================================
// „SCHLECHT" (Works.Disliked) UMSCHALTEN — einheitliches Werk-Flag, gilt überall
// (Service-Modal-Rot, Vorschlags-Engines, Complete-Deck, iPad).
// ============================================================

async function toggleDisliked(workId) {
    if (!canEdit) return;
    const worksData = dataService.get('Works') || [];
    const work = worksData.find(w => String(w.WorksID) === String(workId) || String(w.id) === String(workId));
    if (!work) return;
    const newVal = Number(work.Disliked) === 1 ? 0 : 1;
    try {
        const res = await fetch('/api/work-disliked.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ workId: Number(workId), disliked: !!newVal }),
        });
        if (!res.ok) throw new Error('update failed');

        // Cache + In-Memory-State synchron halten, dann nur die sichtbaren Zeilen neu rendern.
        work.Disliked = newVal;
        dataService.setLocalData('Works', worksData);
        const local = works.find(w => String(w.WorksID) === String(workId));
        if (local) local.Disliked = newVal;
        const filtered = filteredWorks.find(w => String(w.WorksID) === String(workId));
        if (filtered) filtered.Disliked = newVal;

        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        notify.success(newVal ? '👎 Marked as bad' : 'Mark removed');
    } catch (error) {
        logger.error('[Archive] Dislike-Umschalten fehlgeschlagen:', error);
        notify.error('Could not change mark');
    }
}

// ============================================================
// DELETE FROM ROW
// ============================================================

async function handleRowDelete(workId, title) {
    if (!canEdit) return;

    // Sammelband: Untereinträge gehen mit. Die Zahl MUSS im Dialog stehen — ein Band wie
    // "Gotteslob (Farbe)" nimmt 550 Stücke mit, und rückgängig geht das nicht.
    const childCount = childCountById.get(String(workId))
        || works.filter(w => String(w.ParentWorkID) === String(workId)).length;
    const details = childCount > 0
        ? `This collection has ${childCount} sub-entr${childCount === 1 ? 'y' : 'ies'}. They will be deleted too, together with the linked PDFs. This cannot be undone.`
        : 'The linked PDFs are deleted too. This cannot be undone.';
    if (!await confirm({ message: `Delete "${title}"?`, details, danger: true })) return;

    try {
        // Delete from API — der Server löscht den ganzen Teilbaum und meldet alle IDs zurück
        const response = await fetch(`/api/db-proxy.php?table=Works&id=${workId}`, {
            method: 'DELETE'
        });

        if (!response.ok) throw new Error('Delete failed');
        const result = await response.json().catch(() => ({}));

        // Update cache — ALLE gelöschten IDs raus, nicht nur der angeklickte Band.
        // Fallback auf die eine ID, falls eine ältere Server-Version antwortet.
        const gone = new Set((result.deletedIds || [workId]).map(String));
        const worksData = dataService.get('Works') || [];
        const updatedWorks = worksData.filter(w =>
            !gone.has(String(w.WorksID)) && !gone.has(String(w.Id))
        );
        dataService.setLocalData('Works', updatedWorks);

        // Update local state
        works = updatedWorks;

        // Notify other modules — der eigene Listener übernimmt das Re-Render
        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        updateStats();
        const removed = gone.size;
        notify.success(removed > 1 ? `${removed} entries deleted` : 'Entry deleted');
        // Ein PDF, das ein Werk AUSSERHALB des Bands weiternutzt, bleibt auf Drive liegen.
        if (result.keptFiles?.length) {
            logger.info('[Archive] Drive-Dateien behalten (noch anderweitig verlinkt):', result.keptFiles);
        }

    } catch (error) {
        logger.error('[Archive] Delete error:', error);
        notify.error('Failed to delete entry');
    }
}

// ============================================================
// EVENT LISTENERS
// ============================================================

function setupEventListeners() {
    // Search input (debounced)
    let searchTimeout;
    $('#archiveSearch')?.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
            filters.search = e.target.value;
            applyFilters();
        }, 300);
    });
    
    // Quick filters
    $('#filterCategory')?.addEventListener('change', (e) => {
        filters.category = e.target.value;
        filters.subCategory = '';
        populateSubCategoryFilter();
        applyFilters();
    });

    $('#filterSubCategory')?.addEventListener('change', (e) => {
        filters.subCategory = e.target.value;
        applyFilters();
    });
    
    $('#filterLanguage')?.addEventListener('change', (e) => {
        filters.language = e.target.value;
        applyFilters();
    });
    

    // Favoriten-Filter (Stern-Toggle)
    $('#btnFavFilter')?.addEventListener('click', () => {
        filters.favorites = filters.favorites ? '' : '1';
        syncFiltersToUI();
        applyFilters();
    });

    // „Ohne Noten" — zeigt genau die Werke, die noch keine Datei haben (⚠️ in der Liste)
    $('#btnNoScoreFilter')?.addEventListener('click', () => {
        filters.noScores = filters.noScores ? '' : '1';
        syncFiltersToUI();
        applyFilters();
    });

    // Clear all filters
    $('#btnClearAllFilters')?.addEventListener('click', clearAllFilters);
    
    // Sort
    $('#sortField')?.addEventListener('change', (e) => {
        sortField = e.target.value;
        saveUiState();
        applyFilters();
    });

    $('#btnSortDir')?.addEventListener('click', () => {
        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        $('#btnSortDir').classList.toggle('asc', sortDir === 'asc');
        saveUiState();
        applyFilters();
    });

    // Ansicht: Komponisten-Gruppen / flache Liste
    $('#btnViewComposer')?.addEventListener('click', () => setViewMode('composer'));
    $('#btnViewFlat')?.addEventListener('click', () => setViewMode('flat'));

    // Dichte: Kompakt (44px) / Komfort (72px)
    $('#btnDensity')?.addEventListener('click', () => {
        density = density === 'compact' ? 'comfort' : 'compact';
        applyDensity();
        saveUiState();
        syncViewControls();
        displayRows = buildDisplayRows();
        renderVirtualList(true);
    });

    // Keyboard-Navigation: / fokussiert Suche, ↑↓ wählt, Enter öffnet/klappt, Esc leert Suche
    setupKeyboardNav();
    
    // New Record button
    $('#btnNewRecord')?.addEventListener('click', openNewRecordModal);

    // Bulk Print Labels button
    $('#btnBulkPrintLabels')?.addEventListener('click', () => {
        openBulkPrintLabelModal({ works, composers, categories });
    });

    // Modal close buttons
    $$('[data-close]').forEach(btn => {
        btn.addEventListener('click', () => {
            btn.closest('.archive-modal').hidden = true;
        });
    });
    
    // Close modals on backdrop click
    $$('.archive-modal').forEach(modal => {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.hidden = true;
        });
    });
    
    // ESC to close modals (signal: wird bei cleanup() abgebaut)
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const openModal = document.querySelector('.archive-modal:not([hidden])');
            if (openModal) openModal.hidden = true;
        }
    }, { signal: abortCtrl.signal });

    // Listen for data updates from detail modal — window.scrollY bleibt beim Re-Render erhalten
    window.addEventListener('worksData-updated', (e) => {
        works = dataService.get('Works') || [];
        applyFilters();
    }, { signal: abortCtrl.signal });

    // Nur still aktualisieren: wer loescht (Detail-Dialog, Import-Review …), meldet es selbst —
    // sonst kamen bei einem Klick zwei bis drei „deleted"-Meldungen.
    window.addEventListener('worksData-deleted', () => {
        works = dataService.get('Works') || [];
        applyFilters();
        updateStats();
    }, { signal: abortCtrl.signal });

    window.addEventListener('filesData-updated', () => {
        files = dataService.get('Files') || [];
        applyFilters();
    }, { signal: abortCtrl.signal });
}

// ============================================================
// ANSICHT / KEYBOARD-NAVIGATION
// ============================================================

function setViewMode(mode) {
    if (viewMode === mode) return;
    viewMode = mode;
    saveUiState();
    syncViewControls();
    displayRows = buildDisplayRows();
    resetScrollTop();
    renderVirtualList(true);
}

// Zum Listenanfang scrollen (Modul-Oberkante unter den App-Header).
function resetScrollTop() {
    const mod = $('#archive-module');
    if (mod) {
        const top = window.scrollY + mod.getBoundingClientRect().top;
        window.scrollTo({ top: Math.max(0, top) });
    }
    scrollTop = 0;
}

function syncViewControls() {
    $('#btnViewComposer')?.classList.toggle('active', viewMode === 'composer');
    $('#btnViewFlat')?.classList.toggle('active', viewMode === 'flat');
    const densityBtn = $('#btnDensity');
    if (densityBtn) {
        densityBtn.classList.toggle('active', density === 'compact');
        densityBtn.title = density === 'compact' ? 'Comfortable view (taller rows)' : 'Compact view (more entries)';
    }
    const sf = $('#sortField');
    if (sf) sf.value = sortField;
    $('#btnSortDir')?.classList.toggle('asc', sortDir === 'asc');
}

function setupKeyboardNav() {
    document.addEventListener('keydown', (e) => {
        // Nicht reinfunken, wenn ein Modal offen ist
        if (document.querySelector('.modal') || document.querySelector('.archive-modal:not([hidden])')) return;
        if (document.querySelector('.aim-backdrop')) return;   // New-work-Assistent / Bulk-Import offen

        const target = e.target;
        const inInput = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable;
        const searchEl = $('#archiveSearch');

        // "/" oder Ctrl+K → Suchfeld fokussieren
        if ((e.key === '/' && !inInput) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
            e.preventDefault();
            searchEl?.focus();
            searchEl?.select();
            return;
        }

        // Im Suchfeld: Esc leert, ↓ springt in die Liste
        if (target === searchEl) {
            if (e.key === 'Escape') {
                searchEl.value = '';
                filters.search = '';
                applyFilters();
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                searchEl.blur();
                activeIndex = 0;
                ensureActiveVisible();
                renderVirtualList(true);
            }
            return;
        }
        if (inInput) return;

        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            moveActive(e.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (e.key === 'Enter' && activeIndex >= 0) {
            e.preventDefault();
            activateRow();
        }
    }, { signal: abortCtrl.signal });
}

function moveActive(delta) {
    if (!displayRows.length) return;
    activeIndex = activeIndex < 0 ? 0 : Math.max(0, Math.min(displayRows.length - 1, activeIndex + delta));
    ensureActiveVisible();
    renderVirtualList(true);
}

function ensureActiveVisible() {
    const list = $('#archiveList');
    if (!list || activeIndex < 0) return;
    const listDocTop = window.scrollY + list.getBoundingClientRect().top;
    const rowTop = listDocTop + activeIndex * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    // Oberer Bereich wird von App-Header + sticky Toolbar verdeckt
    const header = document.querySelector('.app-header');
    const toolbar = $('.archive-toolbar');
    const obscured = (header?.offsetHeight || 0) + (toolbar?.offsetHeight || 0);
    const viewTop = window.scrollY + obscured;
    const viewBottom = window.scrollY + window.innerHeight;
    if (rowTop < viewTop) {
        window.scrollTo({ top: Math.max(0, rowTop - obscured) });
    } else if (rowBottom > viewBottom) {
        window.scrollTo({ top: rowBottom - window.innerHeight });
    }
}

function activateRow() {
    const entry = displayRows[activeIndex];
    if (!entry) return;
    if (entry.isLetter) toggleLetter(entry.letter);
    else if (entry.isComposer) toggleComposer(entry.key);
    else if (entry.isParent) toggleCollection(entry.work.WorksID);
    else openDetailModal(entry.work.WorksID);
}

// ============================================================
// QUICK UPLOAD (Cantor / Melodie / Upload-Knopf in der Zeile)
// Läuft über den gemeinsamen Upload-Dialog (FileUploader.js): direkt zu Google Drive (kein
// 8-MB-Limit), SHA-1-Duplikat-Warnung mit Link aufs vorhandene Werk, Fortschritt.
// ============================================================

async function handleQuickUpload(data) {
    if (!canEdit) return;
    const { type, id, title } = data;
    const typeId = getFileTypeId(type);
    const typeRow = fileTypes.find(t => String(t.id ?? t.TypeID ?? t.FileTypesID) === String(typeId));
    try {
        const { showUploadModal } = await import('/src/components/FileUploader.js');
        showUploadModal({
            workId: id,
            title: title || '',
            fileTypes,
            allowedTypes: typeRow ? [typeRow.Type] : [],
            defaultTypeId: typeId ? parseInt(typeId, 10) : undefined,
            onUploadComplete: () => {
                // Cache hat uploadFileToWork schon ergänzt → lokale Referenz neu holen
                files = dataService.get('Files') || files;
                applyFilters();
            },
        });
    } catch (error) {
        logger.error('[Archive] Upload dialog failed:', error);
        notify.error('Could not open the upload dialog');
    }
}

// ============================================================
// DETAIL MODAL - Use imported module
// ============================================================

// Fallback map used until Category table has Modal field populated
const ARCHIVE_LAYOUT_FALLBACK = {
    '1': 'archive-choir',
    '2': 'archive-organ',
    '3': 'archive-orchestra',
    '4': 'archive-hymn',
    '5': 'archive-psalm',
    '6': 'archive-liturgy',
    '8': 'archive-instruments',
    '9': 'archive-alleluia',
        '12': 'archive-organ',
    '13': 'archive-organ-plus'
};

function getArchiveLayoutName(categoryId) {
    const id = String(categoryId);
    const cats = dataService.get('Category') || [];
    const cat = cats.find(c => String(c.CategoryID) === id);
    if (cat?.Modal) return cat.Modal;
    return ARCHIVE_LAYOUT_FALLBACK[id] || 'archive-hymn';
}

async function openDetailModal(worksId) {
    const work = works.find(w => String(w.WorksID) === String(worksId));
    if (!work) {
        logger.error('[Archive] Work not found:', worksId);
        return;
    }

    const layoutName = getArchiveLayoutName(work.CategoryID);
    const layout = await loadLayout(layoutName);
    if (!layout) {
        notify.error('Layout not found');
        return;
    }

    const data = {
        works,
        category: categories,
        language: languages,
        composer: composers,
        hymnals,
        tunes,
        files,
        externallinks: externalLinks,
        filetypes: fileTypes
    };

    await showArchiveDetail(layout, worksId, { data });
}

// ============================================================
// ADD TO ARCHIVE (eine Datei, viele Dateien, Server-Ordner oder ohne Datei — modules/Archive/ArchiveImporter.js)
// ============================================================
function openNewRecordModal() {
    if (!canEdit) return;
    // Kategorien aus dem Cache (neu angelegte Rubriken sofort dabei)
    categories = dataService.get('Category') || categories;
    openArchiveImporter({
        categories,
        composers,
        works,
        files,
        fileTypes,
        onComplete: () => {
            works = dataService.get('Works') || works;
            composers = dataService.get('Composer') || composers;
            files = dataService.get('Files') || files;
            tunes = dataService.get('Tunes') || tunes;
            applyFilters();
            updateStats();
        },
    });
}

// ============================================================
// TAB ACTIVATION
// ============================================================

window.activateArchive = function() {
    renderVirtualList(true);
};

export function cleanup() {
    // document-/window-Listener aus init() abbauen (sonst stapeln sie sich pro Tab-Wechsel)
    abortCtrl?.abort();
    abortCtrl = null;
    try { wishlistModule?.cleanupWishlist?.(); } catch (_) { /* noop */ }
    wishlistModule = null;
    document.getElementById('tab-content')?.classList.remove('archive-fullpage');
}