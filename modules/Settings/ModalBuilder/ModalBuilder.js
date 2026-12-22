/**
 * /modules/Settings/ModalBuilder/ModalBuilder.js
 * Main controller for the fullscreen Drag & Drop Modal Builder.
 *
 * Opens/closes fullscreen overlay, coordinates sub-components:
 * - Canvas (sections + fields)
 * - Palette (field types to drag)
 * - Properties (edit selected item)
 * - Preview (live render)
 *
 * Schutz vor Datenverlust: ungespeicherte Änderungen werden über einen Vergleich mit dem
 * zuletzt gespeicherten Stand erkannt (isDirty). ESC/Close fragen dann nach, beim Verlassen
 * der Seite warnt beforeunload. ESC und Strg/Cmd+Z/Y greifen nicht, solange in einem
 * Textfeld getippt wird (dort bleibt das native Text-Undo).
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
import { modalManager, bindEscapeClose } from '/src/components/modal-manager.js';
import { invalidateLayoutCache, generateDialogHtml, ensureStylesLoaded, migrateLayoutBehaviors, injectArchiveCSS } from '/src/core/ModalLayoutRenderer.js';
import { ModalBuilderCanvas } from './ModalBuilderCanvas.js';
import { ModalBuilderPalette } from './ModalBuilderPalette.js';
import { ModalBuilderProps } from './ModalBuilderProps.js';
import { fetchLayout, saveLayout } from './layoutApi.js';
import { escapeHtml } from '/src/core/utils.js';

// ============================================================
// STATE
// ============================================================
let currentLayout = null;
let layoutName = '';
let onCloseCallback = null;
let canvas = null;
let palette = null;
let props = null;
let undoStack = [];
let redoStack = [];
let overlayEl = null;
let savedSnapshot = '';     // Stand der letzten Speicherung (für isDirty)
let offEsc = null;          // Abmeldung des ESC-Eintrags (bindEscapeClose)
let openRun = 0;            // Laufnummer gegen doppeltes Öffnen während des Ladens
let saving = false;
let closing = false;
let cssPromise = null;

const CSS_ID = 'modal-builder-css';
const CSS_HREF = '/modules/Settings/ModalBuilder/ModalBuilder.css';

// ============================================================
// PUBLIC API
// ============================================================

/**
 * Open the fullscreen Modal Builder for a specific layout
 * @param {string} name - Layout file name (e.g., 'wedding')
 * @param {Function} onClose - Called after builder closes (for list refresh)
 */
export async function openModalBuilder(name, onClose) {
    if (overlayEl) return;   // Builder ist schon offen
    const run = ++openRun;

    let layout;
    try {
        [layout] = await Promise.all([fetchLayout(name), ensureBuilderCss()]);
    } catch (e) {
        logger.error('[ModalBuilder] Load failed', e);
        notify.error(`Could not open layout: ${e.message}`);
        return;
    }
    if (run !== openRun || overlayEl) return;

    layoutName = name;
    onCloseCallback = onClose;
    currentLayout = layout;
    // Migrate old options → behaviors (one-time cleanup)
    migrateLayoutBehaviors(currentLayout);

    undoStack = [];
    redoStack = [];
    savedSnapshot = snapshotOf(currentLayout);
    closing = false;

    pushUndoState();
    createOverlay();
    renderBuilder();
}

// ============================================================
// OVERLAY
// ============================================================

/** ModalBuilder.css genau einmal einbinden (auch bei wiederholtem Öffnen) */
function ensureBuilderCss() {
    if (document.getElementById(CSS_ID)) return cssPromise || Promise.resolve();
    cssPromise = new Promise(resolve => {
        const link = document.createElement('link');
        link.id = CSS_ID;
        link.rel = 'stylesheet';
        link.href = CSS_HREF;
        link.onload = () => resolve();
        link.onerror = () => { logger.warn('[ModalBuilder] CSS could not be loaded'); resolve(); };
        document.head.appendChild(link);
    });
    return cssPromise;
}

function createOverlay() {
    if (overlayEl) overlayEl.remove();

    overlayEl = document.createElement('div');
    overlayEl.id = 'modal-builder-overlay';
    overlayEl.className = 'mb-overlay';
    document.body.appendChild(overlayEl);
    document.body.style.overflow = 'hidden';

    // Listener nur solange der Builder offen ist (gleiche Funktionsreferenz → nie doppelt)
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('beforeunload', handleBeforeUnload);
    bindEsc();
}

function closeBuilder() {
    document.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('beforeunload', handleBeforeUnload);
    offEsc?.();
    offEsc = null;

    if (overlayEl) {
        overlayEl.remove();
        overlayEl = null;
    }
    document.body.style.overflow = '';

    canvas?.destroy();
    canvas = null;
    palette = null;
    props = null;

    // Clean up preview dialog and backdrop
    document.getElementById('builderPreviewDialog')?.remove();
    document.getElementById('builderPreviewBackdrop')?.remove();

    const cb = onCloseCallback;
    onCloseCallback = null;
    currentLayout = null;
    if (cb) cb();
}

// ============================================================
// DIRTY-TRACKING
// ============================================================

/** Vergleichsstand eines Layouts — Archiv-Flags vorher synchronisieren wie beim Speichern,
 *  damit Vorschau/Speichern (die syncArchiveFlags aufrufen) keine Scheinänderung erzeugen. */
function snapshotOf(layout) {
    const copy = JSON.parse(JSON.stringify(layout));
    if (copy.mode === 'archive') syncArchiveFlags(copy);
    return JSON.stringify(copy);
}

function isDirty() {
    return !!currentLayout && snapshotOf(currentLayout) !== savedSnapshot;
}

function updateDirtyIndicator() {
    const el = overlayEl?.querySelector('#mbDirty');
    if (el) el.hidden = !isDirty();
}

function handleBeforeUnload(e) {
    if (!overlayEl || !isDirty()) return;
    e.preventDefault();
    e.returnValue = '';
}

// ============================================================
// KEYBOARD
// ============================================================

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'range', 'file', 'image']);

/** true, wenn das Element Texteingabe hat (dort gehören ESC und Strg+Z dem Feld) */
function isEditable(el) {
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    return el.tagName === 'INPUT' && !NON_TEXT_INPUTS.has((el.type || 'text').toLowerCase());
}

function bindEsc() {
    if (overlayEl && !offEsc) offEsc = bindEscapeClose(overlayEl, onEscape);
}

/** ESC über den gemeinsamen Stapel (modal-manager): liegt ein Manager-Modal darüber, bekommt es ESC. */
function onEscape() {
    offEsc = null;   // der Eintrag wurde vom modal-manager bereits abgemeldet
    if (!overlayEl) return;
    if (closePreviewIfOpen() || isEditable(document.activeElement)) {
        bindEsc();
        return;
    }
    requestClose();
}

function handleKeyDown(e) {
    if (!overlayEl || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = (e.key || '').toLowerCase();

    if (key === 's') {
        e.preventDefault();
        // Props übernehmen Texteingaben erst beim blur → vor dem Speichern auslösen
        const active = document.activeElement;
        if (isEditable(active) && overlayEl.contains(active)) active.blur();
        handleSave();
        return;
    }

    if (key !== 'z' && key !== 'y') return;
    // Rückfrage/Archiv-Vorschau o. ä. liegt darüber, oder Fokus in einem Textfeld → natives Verhalten
    if (modalManager.stack.length > 0 || isEditable(e.target)) return;

    e.preventDefault();
    if (key === 'z' && !e.shiftKey) handleUndo();
    else handleRedo();
}

// ============================================================
// RENDER
// ============================================================

function renderBuilder() {
    const mode = currentLayout.mode || 'service';

    overlayEl.innerHTML = `
        <div class="mb-toolbar">
            <div class="mb-toolbar-left">
                <h2 class="mb-toolbar-title">${escapeHtml(currentLayout.modalTitle || layoutName)}</h2>
                <span class="mb-toolbar-name">(${escapeHtml(layoutName)})</span>
                <span class="mb-toolbar-mode-badge ${mode === 'archive' ? 'mb-mode-archive' : 'mb-mode-service'}">${mode === 'archive' ? 'Archive' : 'Service'}</span>
                <span class="mb-toolbar-dirty" id="mbDirty" hidden>Unsaved changes</span>
            </div>
            <div class="mb-toolbar-center">
                <button class="mb-btn" id="mbUndo" title="Undo (Ctrl/Cmd+Z)" disabled>Undo</button>
                <button class="mb-btn" id="mbRedo" title="Redo (Ctrl/Cmd+Y)" disabled>Redo</button>
                <button class="mb-btn mb-btn-secondary" id="mbPreview">Preview</button>
            </div>
            <div class="mb-toolbar-right">
                <button class="mb-btn mb-btn-primary" id="mbSave" title="Save (Ctrl/Cmd+S)">Save</button>
                <button class="mb-btn" id="mbClose" title="Close (Esc)">Close</button>
            </div>
        </div>

        <div class="mb-workspace">
            <div class="mb-palette" id="mbPalette"></div>
            <div class="mb-canvas" id="mbCanvas"></div>
            <div class="mb-props" id="mbProps"></div>
        </div>
    `;

    // Initialize sub-components
    palette = new ModalBuilderPalette(
        overlayEl.querySelector('#mbPalette'),
        currentLayout,
        { mode }
    );

    canvas = new ModalBuilderCanvas(
        overlayEl.querySelector('#mbCanvas'),
        currentLayout,
        {
            mode,
            onFieldSelect: (fieldId) => props?.showFieldProps(fieldId),
            onSectionSelect: (sectionId) => props?.showSectionProps(sectionId),
            onBehaviorSelect: (name) => props?.showBehaviorProps(name),
            onDocumentsSelect: () => props?.showDocumentsProps(),
            onDeselect: () => props?.showModalProps(),
            onChange: () => handleLayoutChange()
        }
    );

    props = new ModalBuilderProps(
        overlayEl.querySelector('#mbProps'),
        currentLayout,
        {
            mode,
            onChange: () => {
                canvas?.rerender();
                handleLayoutChange();
            }
        }
    );

    // Show modal-level properties initially
    props.showModalProps();

    // Toolbar events
    overlayEl.querySelector('#mbSave').onclick = handleSave;
    overlayEl.querySelector('#mbClose').onclick = requestClose;
    overlayEl.querySelector('#mbUndo').onclick = handleUndo;
    overlayEl.querySelector('#mbRedo').onclick = handleRedo;
    overlayEl.querySelector('#mbPreview').onclick = handlePreview;

    updateUndoRedoButtons();
}

// ============================================================
// ACTIONS
// ============================================================

async function handleSave() {
    if (saving || !currentLayout) return;
    saving = true;
    const saveBtn = overlayEl?.querySelector('#mbSave');
    if (saveBtn) saveBtn.disabled = true;
    try {
        // Sync hasXxx flags from behaviors (for runtime compatibility)
        if (currentLayout.mode === 'archive') {
            syncArchiveFlags(currentLayout);
        }

        const payload = JSON.parse(JSON.stringify(currentLayout));
        await saveLayout(layoutName, payload);
        savedSnapshot = snapshotOf(payload);
        invalidateLayoutCache(layoutName);
        updateDirtyIndicator();

        // Run validation and show warnings
        const warnings = validateLayout(currentLayout);
        if (warnings.length > 0) {
            notify.warning(`Saved with ${warnings.length} warning(s): ${warnings[0]}. Previous version kept on the server.`);
        } else {
            notify.success('Layout saved. Previous version kept on the server.');
        }
    } catch (e) {
        logger.error('[ModalBuilder] Save failed', e);
        notify.error(`Save failed: ${e.message}`);
    } finally {
        saving = false;
        const btn = overlayEl?.querySelector('#mbSave');
        if (btn) btn.disabled = false;
    }
}

/** Schließen mit Rückfrage bei ungespeicherten Änderungen (Close-Button und ESC) */
async function requestClose() {
    if (!overlayEl || closing) return;
    closing = true;
    try {
        if (isDirty()) {
            const discard = await confirm({
                title: 'Unsaved changes',
                message: 'This layout has unsaved changes. Close the builder and discard them?',
                confirmText: 'Discard changes',
                cancelText: 'Keep editing',
                danger: true
            });
            if (!discard) {
                bindEsc();
                return;
            }
        }
        closeBuilder();
    } finally {
        closing = false;
    }
}

/** Offene Service-Vorschau schließen; true, wenn eine offen war */
function closePreviewIfOpen() {
    const previewDlg = document.getElementById('builderPreviewDialog');
    const backdrop = document.getElementById('builderPreviewBackdrop');
    const open = (previewDlg && previewDlg.classList.contains('modal-active')) || backdrop?.style.display === 'block';
    if (!open) return false;
    if (previewDlg) {
        previewDlg.classList.remove('modal-active');
        previewDlg.style.display = 'none';
    }
    if (backdrop) backdrop.style.display = 'none';
    return true;
}

async function handlePreview() {
    const mode = currentLayout.mode || 'service';
    const isArchive = mode === 'archive';

    // Sync flags from behaviors for preview rendering
    if (isArchive) syncArchiveFlags(currentLayout);

    // Ensure CSS is loaded
    if (isArchive) {
        injectArchiveCSS(currentLayout);
    } else {
        ensureStylesLoaded();
    }

    // Backdrop
    let backdrop = document.getElementById('builderPreviewBackdrop');
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = 'builderPreviewBackdrop';
        backdrop.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);backdrop-filter:blur(4px);z-index:10001;display:none;';
        document.body.appendChild(backdrop);
    }

    // Clean up previous dialog
    const prevDlg = document.getElementById('builderPreviewDialog');
    if (prevDlg) prevDlg.remove();

    const dlg = document.createElement('div');
    dlg.id = 'builderPreviewDialog';

    if (isArchive) {
        // Archive preview: echtes showArchiveDetail() mit realem Record
        backdrop.style.display = 'block';

        try {
            const { showArchiveDetail } = await import('/src/core/ModalLayoutRenderer.js');
            const { dataService } = await import('/src/core/data-service.js');
            const catId  = currentLayout.categoryId;
            const works  = dataService.get('Works') || [];
            const sample = works.find(w => String(w.CategoryID) === String(catId) && !w.ParentWorkID)
                        || works.find(w => String(w.CategoryID) === String(catId));
            if (!sample) {
                notify.info('No records found for this category to preview.');
                backdrop.style.display = 'none';
                return;
            }
            backdrop.onclick = () => { backdrop.style.display = 'none'; };
            await showArchiveDetail(currentLayout, sample.id ?? sample.WorksID, {});
        } catch (err) {
            logger.error('[ModalBuilder] Archive preview failed:', err);
            notify.error('Preview failed: ' + err.message);
        }
        backdrop.style.display = 'none';
        return;
    } else {
        // Service preview
        dlg.className = 'service-modal-dialog dynamic-layout-dialog';
        dlg.innerHTML = generateDialogHtml(currentLayout);

        // Populate header with sample data
        const prefix = currentLayout.prefix || 'preview';
        const datumEl = dlg.querySelector(`#${prefix}DetailsDatum`);
        if (datumEl) datumEl.textContent = 'Sunday, January 12, 2025';
        const timeEl = dlg.querySelector(`#${prefix}DetailsTime`);
        if (timeEl) timeEl.textContent = '9:30 AM';
    }

    document.body.appendChild(dlg);

    // Disable all inputs (preview only)
    dlg.querySelectorAll('input, select, textarea, button').forEach(el => {
        if (el.classList.contains('close-btn') || el.dataset.action === 'close' ||
            el.classList.contains('btn-cancel')) return;
        el.disabled = true;
        el.style.pointerEvents = 'none';
    });

    // Close handlers
    const closePreview = () => {
        if (isArchive) {
            dlg.style.display = 'none';
        } else {
            dlg.classList.remove('modal-active');
        }
        backdrop.style.display = 'none';
    };

    // Close button
    dlg.querySelectorAll('[data-action="close"], .close-btn, .btn-cancel').forEach(btn => {
        btn.disabled = false;
        btn.style.pointerEvents = '';
        btn.onclick = (e) => { e.preventDefault(); closePreview(); };
    });
    backdrop.onclick = closePreview;

    // Show above builder overlay (z-index 10000)
    backdrop.style.display = 'block';
    if (!isArchive) {
        dlg.style.zIndex = '10002';
        dlg.classList.add('modal-active');
    }
}

function applyLayoutState(json) {
    currentLayout = JSON.parse(json);
    canvas.setLayout(currentLayout);
    canvas.rerender();
    props.setLayout(currentLayout);
    props.showModalProps();
    palette?.setLayout(currentLayout);
    palette?.render();
    updateUndoRedoButtons();
    updateDirtyIndicator();
}

function handleUndo() {
    if (!canvas || undoStack.length <= 1) return;
    redoStack.push(undoStack.pop());
    applyLayoutState(undoStack[undoStack.length - 1]);
}

function handleRedo() {
    if (!canvas || redoStack.length === 0) return;
    const next = redoStack.pop();
    undoStack.push(next);
    applyLayoutState(next);
}

function handleLayoutChange() {
    pushUndoState();
    palette?.render();
    updateDirtyIndicator();
}

function pushUndoState() {
    const json = JSON.stringify(currentLayout);
    // Gleicher Stand (z. B. blur ohne Änderung) erzeugt keinen Undo-Schritt
    if (undoStack[undoStack.length - 1] === json) return;
    undoStack.push(json);
    redoStack = [];
    updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
    const undoBtn = overlayEl?.querySelector('#mbUndo');
    const redoBtn = overlayEl?.querySelector('#mbRedo');
    if (undoBtn) undoBtn.disabled = undoStack.length <= 1;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

// ============================================================
// ARCHIVE FLAG SYNC (behaviors → hasXxx for runtime compat)
// ============================================================

function syncArchiveFlags(layout) {
    const hasBehavior = (name) => (layout.behaviors || []).some(b => (typeof b === 'string' ? b : b.name) === name);

    layout.hasTags = false;  // LiturgicalUse-Tags abgeschafft (archive-tags entfernt)
    layout.hasLinks = hasBehavior('archive-links');
    layout.hasPreferred = hasBehavior('archive-preferred');
    layout.hasArchive = hasBehavior('archive-archived');

    // Auto-derive flags and behaviors from placed field types
    const allFields = (layout.sections || []).flatMap(s => s.fields || []);
    const fieldTypes = new Set(allFields.map(f => f.type));

    layout.hasDuration = fieldTypes.has('archive-duration');

    // Auto-enable runtime behaviors when their field type is placed
    const AUTO_BEHAVIORS = {
        'archive-verses': 'archive-verses',
        'archive-alleluia-refrain': 'archive-alleluia-refrain'
    };
    const behaviors = layout.behaviors || [];
    const bNames = new Set(behaviors.map(b => typeof b === 'string' ? b : b.name));
    for (const [fieldType, behaviorName] of Object.entries(AUTO_BEHAVIORS)) {
        if (fieldTypes.has(fieldType) && !bNames.has(behaviorName)) {
            behaviors.push({ name: behaviorName });
        } else if (!fieldTypes.has(fieldType) && bNames.has(behaviorName)) {
            const idx = behaviors.findIndex(b => (typeof b === 'string' ? b : b.name) === behaviorName);
            if (idx !== -1) behaviors.splice(idx, 1);
        }
    }
    layout.behaviors = behaviors;

    // Sync allowedFileTypes + defaultFileTypeId into archive-documents behavior params
    const docBehavior = behaviors.find(b => (typeof b === 'string' ? b : b.name) === 'archive-documents');
    if (docBehavior && typeof docBehavior === 'object') {
        if (!docBehavior.params) docBehavior.params = {};
        docBehavior.params.allowedFileTypes = layout.allowedFileTypes || [];
        docBehavior.params.defaultFileTypeId = layout.defaultFileTypeId || null;
    }
}

// ============================================================
// VALIDATION
// ============================================================

function validateLayout(layout) {
    const warnings = [];

    if (!layout.modalTitle) {
        warnings.push('Modal title is empty');
    }

    if (!layout.prefix && layout.mode !== 'archive') {
        warnings.push('ID prefix is missing');
    }

    if (!layout.sections || layout.sections.length === 0) {
        warnings.push('No sections defined');
    }

    // Check for Notes/Bemerkung field
    let hasNotes = false;
    let hasFields = false;
    const fieldIds = new Set();
    const duplicateIds = [];

    for (const section of (layout.sections || [])) {
        for (const field of (section.fields || [])) {
            hasFields = true;

            if (field.type === 'textarea' && (field.dbKey === 'Bemerkung' || field.id === 'Bemerkung')) {
                hasNotes = true;
            }

            // Check for missing dbKey (skip types that don't need one)
            if (field.type !== 'spacer' && field.type !== 'time-pair' && field.type !== 'archive-divider'
                && !field.dbKey && !field.registryKey) {
                warnings.push(`Field "${field.label || field.id}" has no DB key`);
            }

            // Check for duplicate IDs
            if (fieldIds.has(field.id)) {
                duplicateIds.push(field.id);
            }
            fieldIds.add(field.id);
        }
    }

    if (!hasNotes && layout.mode !== 'archive') {
        warnings.push('No Notes (Bemerkung) field found');
    }

    if (!hasFields) {
        warnings.push('Layout has no fields');
    }

    if (duplicateIds.length > 0) {
        warnings.push(`Duplicate field IDs: ${duplicateIds.join(', ')}`);
    }

    return warnings;
}
