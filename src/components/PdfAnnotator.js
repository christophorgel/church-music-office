/**
 * /src/components/PdfAnnotator.js  –  v4
 * PDF Viewer with Annotation Support
 *
 * Uses PDF.js for rendering and pdf-lib for embedding annotations.
 * Drop-in replacement for PdfPreview.js (same public API).
 *
 * Tools:
 *  1  👆  Pointer   – click to select, shift+click multi-select, drag to move, dblclick text to edit
 *  2  🟨  Highlight – select text like in a PDF viewer (text layer from pdf.js); pages without text
 *                      (scans) fall back to a rectangle
 *  3  ✏️  Pen       – freehand drawing
 *  4  T   Text      – click to place editable text (bold / italic)
 *  5  🧹  Eraser    – click annotation to remove
 *  6  ⌒   Slur/Tie  – drag to draw a tapered bow (smaller = flatter)
 *  7  ,   Breath    – stamp breath mark (comma or tick variant)
 *
 * Selection & Alignment:
 *  - Shift+Click to multi-select annotations
 *  - Ctrl+A / ⌘A to select all on page
 *  - Alignment buttons appear when 2+ selected
 *  - Delete/Backspace to remove selected
 *  - Double-click text to edit inline
 *
 * Color: ONE global color for ALL tools.
 * Coordinates stored normalized (0–1) relative to page size.
 */

import { dataService } from '/src/core/data-service.js';
import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { authService } from '/src/core/auth-service.js';
import { fileTypeKey, pathMatchesFileType } from '/src/core/file-type-names.js';

// ============================================================
// CONSTANTS
// ============================================================

const PDFJS_CDN  = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORK = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const PDFLIB_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';

const ANNOTATIONS_ENDPOINT = '/src/server/annotations.php';

const TOOL = {
    POINTER:   'pointer',
    HIGHLIGHT: 'highlight',
    PEN:       'pen',
    TEXT:      'text',
    ERASER:    'eraser',
    SLUR:      'slur',
    BREATH:    'breath'
};

const DEFAULTS = {
    scale: 1.5,
    activeColor: '#FF0000',
    highlightOpacity: 0.3,
    penWidth: 2,
    textFontSize: 14,
    eraserRadius: 15,
    slurThickness: 3,
    slurDefaultBow: 0.035,
    slurFlattenThreshold: 0.12,   // slurs narrower than 12% page width get flatter
    slurMinFlatFactor: 0.3,       // minimum 30% of original bow
    breathSize: 22,
    selectionColor: '#6366f1',
    selectionPad: 6
};

const FONT_MAP = {
    normal:     'Helvetica',
    bold:       'Helvetica-Bold',
    italic:     'Helvetica-Oblique',
    bolditalic: 'Helvetica-BoldOblique'
};

// ============================================================
// CDN LOADING
// ============================================================

let libsLoaded = false;

function loadScript(src) {
    return new Promise((resolve, reject) => {
        if (document.querySelector(`script[src="${src}"]`)) return resolve();
        const s = document.createElement('script');
        s.src = src; s.onload = resolve;
        s.onerror = () => reject(new Error(`Failed: ${src}`));
        document.head.appendChild(s);
    });
}

async function ensureLibraries() {
    if (libsLoaded) return;
    await Promise.all([loadScript(PDFJS_CDN), loadScript(PDFLIB_CDN)]);
    if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORK;
    libsLoaded = true;
    logger.info('PdfAnnotator: Libraries loaded');
}

// ============================================================
// STYLES
// ============================================================

let stylesInjected = false;

function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;
    const css = document.createElement('style');
    css.id = 'pdf-annotator-styles';
    css.textContent = `
#pdfAnnotatorDialog{width:95vw;max-width:1100px;height:92vh;padding:0;border:none;border-radius:12px;background:#1a1b2e;color:#e2e8f0;box-shadow:0 25px 60px rgba(0,0,0,.6);display:none;flex-direction:column;overflow:hidden;position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);margin:0;outline:none}
#pdfAnnotatorDialog.modal-active{display:flex!important}
.pa-header{display:flex;justify-content:space-between;align-items:center;padding:12px 18px;background:#232540;border-bottom:1px solid #2f3349;flex-shrink:0}
.pa-title{font-size:15px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:40%}
.pa-close{background:rgba(255,255,255,.06);border:none;color:#9ca3af;width:30px;height:30px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:18px;transition:all .2s}
.pa-close:hover{background:rgba(239,68,68,.2);color:#fca5a5}
.pa-toolbar{display:flex;align-items:center;gap:6px;padding:8px 14px;background:#1e2040;border-bottom:1px solid #2a2d4a;flex-shrink:0;flex-wrap:wrap}
.pa-toolbar-group{display:flex;align-items:center;gap:4px}
.pa-toolbar-sep{width:1px;height:24px;background:#3a3d5c;margin:0 6px}
.pa-btn{background:rgba(255,255,255,.06);border:1px solid transparent;color:#c8cad8;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:13px;transition:all .15s;display:flex;align-items:center;gap:4px;white-space:nowrap}
.pa-btn:hover{background:rgba(255,255,255,.12);color:#fff}
.pa-btn.active{background:rgba(99,102,241,.25);border-color:#6366f1;color:#a5b4fc}
.pa-btn.primary{background:#6366f1;color:#fff;border-color:#6366f1}
.pa-btn.primary:hover{background:#4f46e5}
.pa-btn.success{background:#059669;color:#fff;border-color:#059669}
.pa-btn.success:hover{background:#047857}
.pa-btn:disabled{opacity:.4;cursor:default}
.pa-btn.sm{padding:4px 7px;font-size:12px}
.pa-btn-bold{font-weight:800;font-style:normal;font-family:serif;font-size:14px;min-width:26px;justify-content:center}
.pa-btn-italic{font-weight:400;font-style:italic;font-family:serif;font-size:14px;min-width:26px;justify-content:center}
.pa-page-info{color:#9ca3af;font-size:13px;min-width:70px;text-align:center}
.pa-color-input{width:28px;height:28px;border:2px solid #444;border-radius:4px;cursor:pointer;background:none;padding:0}
.pa-canvas-wrapper{flex:1;overflow:auto;position:relative;background:#12131f;display:flex;justify-content:center;padding:20px}
.pa-canvas-container{position:relative;box-shadow:0 4px 20px rgba(0,0,0,.4);line-height:0}
.pa-canvas-container canvas{display:block}
#paAnnotCanvas{position:absolute;top:0;left:0;cursor:default}
.pa-text-layer{position:absolute;inset:0;overflow:hidden;line-height:1;text-align:initial;transform-origin:0 0;pointer-events:none;z-index:2;-webkit-text-size-adjust:none;text-size-adjust:none;forced-color-adjust:none}
.pa-text-layer.is-active{pointer-events:auto;cursor:text}
.pa-text-layer span,.pa-text-layer br{color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%}
.pa-text-layer ::selection{background:var(--pa-sel,rgba(255,213,0,.45))}
.pa-text-layer .endOfContent{display:block;position:absolute;inset:100% 0 0;z-index:-1;cursor:default;user-select:none}
.pa-text-layer.is-active .endOfContent{top:0}
#paAnnotCanvas.tool-highlight{cursor:crosshair}
#paAnnotCanvas.tool-pen{cursor:crosshair}
#paAnnotCanvas.tool-text{cursor:text}
#paAnnotCanvas.tool-eraser{cursor:pointer}
#paAnnotCanvas.tool-slur{cursor:crosshair}
#paAnnotCanvas.tool-breath{cursor:crosshair}
.pa-loading{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#9ca3af;font-size:14px;z-index:2}
.pa-status{padding:6px 14px;background:#232540;border-top:1px solid #2f3349;flex-shrink:0;font-size:12px;color:#6b7280;display:flex;justify-content:space-between}
.pa-text-input{position:absolute;z-index:10;background:rgba(255,255,255,.95);color:#000;border:2px solid #6366f1;border-radius:4px;padding:6px 10px;font-size:14px;min-width:150px;outline:none;font-family:sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.2)}
.pa-text-edit-wrapper{position:absolute;z-index:10;display:flex;align-items:center;gap:4px}
.pa-text-edit-wrapper .pa-text-input{position:static}
.pa-text-delete-btn{background:#ef4444;color:#fff;border:none;border-radius:4px;width:28px;height:28px;cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.pa-text-delete-btn:hover{background:#dc2626}
.pa-align-group{display:none!important}
.pa-align-group.has-selection{display:flex!important}
`;
    document.head.appendChild(css);
}

// ============================================================
// HELPERS
// ============================================================

function hexToRgbNorm(hex) {
    return { r: parseInt(hex.slice(1,3),16)/255, g: parseInt(hex.slice(3,5),16)/255, b: parseInt(hex.slice(5,7),16)/255 };
}
function hexToRgba(hex, a=1) {
    return `rgba(${parseInt(hex.slice(1,3),16)},${parseInt(hex.slice(3,5),16)},${parseInt(hex.slice(5,7),16)},${a})`;
}

function qBez(p0, cp, p1, t) {
    const u = 1 - t;
    return { x: u*u*p0.x + 2*u*t*cp.x + t*t*p1.x,
             y: u*u*p0.y + 2*u*t*cp.y + t*t*p1.y };
}

function canvasFont(fontSize, bold, italic) {
    const style = italic ? 'italic ' : '';
    const weight = bold ? 'bold ' : '';
    return `${style}${weight}${fontSize}px sans-serif`;
}

// ============================================================
// CLASS: PdfAnnotator
// ============================================================

export class PdfAnnotator {

constructor(options = {}) {
    injectStyles();
    this.options = { filesTable:'Files', worksIdField:'WorksID', filePathField:'FilePath',
                     ...options };

    // PDF state
    this.pdfDoc = null; this.pdfBytes = null;
    this.currentPage = 1; this.totalPages = 0;
    this.scale = DEFAULTS.scale;
    this.pageWidth = 0; this.pageHeight = 0;

    // Tools
    this.currentTool = TOOL.POINTER;

    // ONE global color for everything
    this.activeColor = DEFAULTS.activeColor;

    // Text style toggles
    this.textBold = false;
    this.textItalic = false;

    // Breath variant
    this.breathVariant = 'comma';

    // Annotations  { pageNum: [ ann, … ] }
    this.annotations = {};

    // Drawing / Drag state
    this.isDrawing = false;
    this.drawStart = null;
    this.currentDraw = null;
    this.dragTarget = null;
    this.dragStartNorm = null;

    // Selection (multi-select)
    this.selectedAnnotations = new Set();

    // File meta
    this.currentWorksId = null;
    this.currentFileName = null;
    this.currentPdfUrl = null;
    this.hasUnsavedChanges = false;
    this.readOnly = false;
    // Eigene Ablage statt Werk-Annotationen (showForUrl, z. B. Lebensläufe in Auditions):
    // { load: async () => annotations|null, save: async (annotations) => void, music: false }
    this.store = null;

    // DOM
    this.dialog = null;
    this.pdfCanvas = null; this.annotCanvas = null;
    this.pdfCtx = null; this.annotCtx = null;
    this._keyHandler = null;
    this._ensureDialog();
}

// ─────────────────────────────────────────────
// DIALOG
// ─────────────────────────────────────────────

_ensureDialog() {
    if (document.getElementById('pdfAnnotatorDialog')) {
        this.dialog = document.getElementById('pdfAnnotatorDialog');
        this._cacheElements();
        this._bindToolbar(); // Re-bind to this instance
        return;
    }
    const dlg = document.createElement('dialog');
    dlg.id = 'pdfAnnotatorDialog'; dlg.tabIndex = -1;
    dlg.innerHTML = `
<div class="pa-header">
    <span class="pa-title" id="paTitle">PDF Annotator</span>
    <button class="pa-close" id="paClose">&times;</button>
</div>
<div class="pa-toolbar">
    <!-- Nav -->
    <div class="pa-toolbar-group">
        <button class="pa-btn" id="paPrevPage">◀</button>
        <span class="pa-page-info" id="paPageInfo">1 / 1</span>
        <button class="pa-btn" id="paNextPage">▶</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Zoom -->
    <div class="pa-toolbar-group">
        <button class="pa-btn" id="paZoomOut">🔍−</button>
        <span class="pa-page-info" id="paZoomInfo">150%</span>
        <button class="pa-btn" id="paZoomIn">🔍+</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- General tools -->
    <div class="pa-toolbar-group">
        <button class="pa-btn active" data-tool="pointer"   title="Pointer / Select (1)">👆</button>
        <button class="pa-btn" data-tool="highlight" title="Highlight (2)">🟨</button>
        <button class="pa-btn" data-tool="pen"       title="Pen (3)">✏️</button>
        <button class="pa-btn" data-tool="text"      title="Text (4)">T</button>
        <button class="pa-btn" data-tool="eraser"    title="Eraser (5)">🧹</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Text style (B / I) -->
    <div class="pa-toolbar-group" id="paTextStyleGroup">
        <button class="pa-btn pa-btn-bold"   id="paBoldBtn"   title="Bold (Ctrl+B)">B</button>
        <button class="pa-btn pa-btn-italic" id="paItalicBtn" title="Italic (Ctrl+I)">I</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Music tools -->
    <div class="pa-toolbar-group">
        <button class="pa-btn" data-tool="slur"   title="Slur / Tie (6)">⌒</button>
        <button class="pa-btn" data-tool="breath" title="Breath Mark (7)" id="paBreathBtn">,</button>
        <button class="pa-btn sm" id="paBreathToggle" title="Toggle comma / tick">⇄</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Color -->
    <div class="pa-toolbar-group">
        <input type="color" class="pa-color-input" id="paColor" value="${DEFAULTS.activeColor}" title="Color (all tools)">
    </div><div class="pa-toolbar-sep"></div>
    <!-- Undo / Clear -->
    <div class="pa-toolbar-group">
        <button class="pa-btn" id="paUndo" title="Undo (Ctrl+Z)">↩️ Undo</button>
        <button class="pa-btn" id="paClearPage" title="Clear Page">🗑️ Clear</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Alignment (hidden until 2+ selected) -->
    <div class="pa-toolbar-group pa-align-group" id="paAlignGroup">
        <button class="pa-btn sm" id="paAlignLeft"    title="Align Left (same X)">⫿ X</button>
        <button class="pa-btn sm" id="paAlignTop"     title="Align Top (same Y)">⫿ Y</button>
        <button class="pa-btn sm" id="paAlignCenterX" title="Align Center X">⫿ CX</button>
        <button class="pa-btn sm" id="paAlignCenterY" title="Align Center Y">⫿ CY</button>
        <button class="pa-btn sm" id="paSelectAll"    title="Select All (Ctrl+A)">☐ All</button>
    </div><div class="pa-toolbar-sep pa-align-group" id="paAlignSep"></div>
    <!-- Save / Export -->
    <div class="pa-toolbar-group">
        <button class="pa-btn success" id="paSave"     title="Save annotations (Alt+S)">💾 Save</button>
        <button class="pa-btn primary" id="paExport"   title="Export PDF with burned-in annotations">📤 Export</button>
    </div><div class="pa-toolbar-sep"></div>
    <!-- Download (always visible, even in readOnly) -->
    <div class="pa-toolbar-group" id="paDownloadGroup">
        <button class="pa-btn" id="paDownload"          title="Download original PDF">⬇️ Download</button>
    </div>
</div>
<div class="pa-canvas-wrapper" id="paCanvasWrapper">
    <div class="pa-loading" id="paLoading">Loading PDF...</div>
    <div class="pa-canvas-container" id="paCanvasContainer">
        <canvas id="paPdfCanvas"></canvas>
        <canvas id="paAnnotCanvas"></canvas>
        <div class="pa-text-layer" id="paTextLayer"></div>
    </div>
</div>
<div class="pa-status">
    <span id="paStatusLeft">Tool: Pointer</span>
    <span id="paStatusRight"></span>
</div>`;
    document.body.appendChild(dlg);
    this.dialog = dlg;
    this._cacheElements();
    this._bindToolbar();
}

_cacheElements() {
    this.pdfCanvas  = document.getElementById('paPdfCanvas');
    this.annotCanvas= document.getElementById('paAnnotCanvas');
    this.pdfCtx     = this.pdfCanvas.getContext('2d');
    this.annotCtx   = this.annotCanvas.getContext('2d');
    this.textLayer  = document.getElementById('paTextLayer');
}

_bindToolbar() {
    const d = this.dialog;
    d.querySelector('#paClose').onclick     = () => this.close();
    d.querySelector('#paPrevPage').onclick   = () => this._goToPage(this.currentPage - 1);
    d.querySelector('#paNextPage').onclick   = () => this._goToPage(this.currentPage + 1);
    d.querySelector('#paZoomOut').onclick     = () => this._setZoom(this.scale - 0.25);
    d.querySelector('#paZoomIn').onclick      = () => this._setZoom(this.scale + 0.25);

    // Tool buttons
    d.querySelectorAll('[data-tool]').forEach(b => { b.onclick = () => this._setTool(b.dataset.tool); });

    // Global color picker
    d.querySelector('#paColor').oninput = e => { this.activeColor = e.target.value; this._applyTextMode(); };

    // Bold / Italic toggles
    d.querySelector('#paBoldBtn').onclick = () => {
        this.textBold = !this.textBold;
        d.querySelector('#paBoldBtn').classList.toggle('active', this.textBold);
    };
    d.querySelector('#paItalicBtn').onclick = () => {
        this.textItalic = !this.textItalic;
        d.querySelector('#paItalicBtn').classList.toggle('active', this.textItalic);
    };

    // Breath toggle
    d.querySelector('#paBreathToggle').onclick = () => {
        this.breathVariant = this.breathVariant === 'comma' ? 'tick' : 'comma';
        d.querySelector('#paBreathBtn').textContent = this.breathVariant === 'comma' ? ',' : '|';
        this._updateStatus();
    };

    // Alignment buttons
    d.querySelector('#paAlignLeft').onclick    = () => this._alignSelected('left');
    d.querySelector('#paAlignTop').onclick     = () => this._alignSelected('top');
    d.querySelector('#paAlignCenterX').onclick = () => this._alignSelected('centerX');
    d.querySelector('#paAlignCenterY').onclick = () => this._alignSelected('centerY');
    d.querySelector('#paSelectAll').onclick    = () => this._selectAllOnPage();

    d.querySelector('#paUndo').onclick      = () => this._undo();
    d.querySelector('#paClearPage').onclick  = () => this._clearPage();
    d.querySelector('#paSave').onclick       = () => this.save();
    d.querySelector('#paExport').onclick     = () => this.exportPdf();
    d.querySelector('#paDownload').onclick   = () => this.download();

    // Canvas events (use property assignment to avoid duplicate listeners on rebind)
    this.annotCanvas.onmousedown  = e => this._onMouseDown(e);
    this.annotCanvas.onmousemove  = e => this._onMouseMove(e);
    this.annotCanvas.onmouseup    = e => this._onMouseUp(e);
    this.annotCanvas.onmouseleave = e => this._onMouseUp(e);
    this.annotCanvas.ondblclick   = e => this._onDblClick(e);
    // Text markieren (Highlight auf Seiten mit Text): Auswahl beim Loslassen in Markierungen umwandeln
    this.textLayer.onmouseup = () => setTimeout(() => this._highlightSelection(), 0);
}

// ─────────────────────────────────────────────
// PDF LOADING / RENDERING
// ─────────────────────────────────────────────

async _loadPdf(url) {
    const ld = document.getElementById('paLoading');
    if (ld) ld.style.display = 'block';
    try {
        await ensureLibraries();
        // Vorherigen Render-Task abbrechen + altes PDF-Doc schließen
        await this._cancelRender();
        if (this.pdfDoc) { try { await this.pdfDoc.destroy(); } catch {} this.pdfDoc = null; }

        const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`);
        this.pdfBytes = new Uint8Array(await r.arrayBuffer());
        this.pdfDoc = await window.pdfjsLib.getDocument({ data: this.pdfBytes.slice() }).promise;
        this.totalPages = this.pdfDoc.numPages;
        this.currentPage = 1; this.annotations = {}; this.hasUnsavedChanges = false;
        this.selectedAnnotations.clear();
        await this._renderPage(this.currentPage);
        if (ld) ld.style.display = 'none';
        this._updateUI();
    } catch (err) {
        logger.error('PdfAnnotator: Load failed', err);
        if (ld) ld.textContent = 'Error loading PDF';
        throw err;
    }
}

async _cancelRender() {
    if (this._currentRenderTask) {
        try { this._currentRenderTask.cancel(); } catch {}
        try { await this._currentRenderTask.promise; } catch {} // RenderingCancelledException — OK
        this._currentRenderTask = null;
    }
}

async _renderPage(num) {
    if (!this.pdfDoc || num < 1 || num > this.totalPages) return;
    // Vorherigen Render auf demselben Canvas abbrechen — pdf.js erlaubt sonst keinen 2. Render
    await this._cancelRender();

    const page = await this.pdfDoc.getPage(num);
    const vp = page.getViewport({ scale: this.scale });
    const uv = page.getViewport({ scale: 1 });
    this.pageWidth = uv.width; this.pageHeight = uv.height;
    const w = Math.floor(vp.width), h = Math.floor(vp.height);
    this.pdfCanvas.width = w; this.pdfCanvas.height = h;
    this.annotCanvas.width = w; this.annotCanvas.height = h;

    this._currentRenderTask = page.render({ canvasContext: this.pdfCtx, viewport: vp });
    try {
        await this._currentRenderTask.promise;
    } catch (e) {
        if (e?.name === 'RenderingCancelledException') return; // benign
        throw e;
    } finally {
        this._currentRenderTask = null;
    }
    this._redrawAnnotations();
    await this._renderTextLayer(page, vp);
}

/** Unsichtbare Textebene (pdf.js) — damit „Highlight" echten Text markieren kann wie in einem PDF-Viewer. */
async _renderTextLayer(page, vp) {
    const tl = this.textLayer;
    if (!tl) return;
    tl.innerHTML = '';
    this._hasText = false;
    tl.style.width = `${Math.floor(vp.width)}px`; tl.style.height = `${Math.floor(vp.height)}px`;
    tl.style.setProperty('--scale-factor', vp.scale);
    try {
        const content = await page.getTextContent();
        if (!content.items.some(it => String(it.str || '').trim())) { this._applyTextMode(); return; }
        const task = window.pdfjsLib.renderTextLayer({ textContentSource: content, container: tl, viewport: vp, textDivs: [] });
        await task.promise;
        const end = document.createElement('div'); end.className = 'endOfContent'; tl.appendChild(end);
        this._hasText = true;
    } catch (e) { logger.warn('PdfAnnotator: text layer failed', e); }
    this._applyTextMode();
}

/** Highlight + Seite mit Text → Textebene bekommt die Maus; sonst zeichnet der Canvas (Rechteck). */
_applyTextMode() {
    const on = this.currentTool === TOOL.HIGHLIGHT && this._hasText && !this.readOnly;
    this.textLayer?.classList.toggle('is-active', on);
    this.textLayer?.style.setProperty('--pa-sel', hexToRgba(this.activeColor || '#ffd500', 0.45));
}

/** Markierten Text → je Zeile eine Highlight-Markierung (normierte Koordinaten wie alle Markierungen). */
_highlightSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (!this.textLayer.contains(range.commonAncestorContainer)) return;
    const cr = this.annotCanvas.getBoundingClientRect();
    if (!cr.width || !cr.height) return;
    // Bildschirm-Pixel → Anteil der Seite (gilt auch mit UI-Zoom, weil beides sichtbare Pixel sind)
    const boxes = [...range.getClientRects()]
        .filter(r => r.width > 1 && r.height > 1)
        .map(r => ({ x: (r.left - cr.left) / cr.width, y: (r.top - cr.top) / cr.height, w: r.width / cr.width, h: r.height / cr.height }))
        .filter(b => b.x < 1 && b.y < 1 && b.x + b.w > 0 && b.y + b.h > 0)
        .sort((a, b) => a.y - b.y || a.x - b.x);
    // Teilstücke derselben Zeile zusammenfassen
    const lines = [];
    for (const b of boxes) {
        const l = lines.find(x => Math.abs((x.y + x.h / 2) - (b.y + b.h / 2)) < Math.min(x.h, b.h) * 0.5 && b.x <= x.x + x.w + 0.02);
        if (l) { const x2 = Math.max(l.x + l.w, b.x + b.w), y2 = Math.max(l.y + l.h, b.y + b.h); l.x = Math.min(l.x, b.x); l.y = Math.min(l.y, b.y); l.w = x2 - l.x; l.h = y2 - l.y; }
        else lines.push({ ...b });
    }
    sel.removeAllRanges();
    if (!lines.length) return;
    for (const r of lines) this._getPageAnnotations().push({ type: 'highlight', text: true, rect: r, color: this.activeColor, opacity: DEFAULTS.highlightOpacity + 0.1 });
    this.hasUnsavedChanges = true;
    this._redrawAnnotations(); this._updateUI();
}

async _goToPage(n) {
    if (n<1||n>this.totalPages) return;
    this.currentPage=n;
    this.selectedAnnotations.clear();
    await this._renderPage(n);
    this._updateUI();
}

async _setZoom(s) {
    s=Math.max(.5,Math.min(4,s)); if(s===this.scale)return;
    this.scale=s; await this._renderPage(this.currentPage); this._updateUI();
}

// ─────────────────────────────────────────────
// TOOL / UI
// ─────────────────────────────────────────────

_setTool(t) {
    this.currentTool = t;
    this.dialog.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool===t));
    this.annotCanvas.className = '';
    if (t !== TOOL.POINTER) this.annotCanvas.classList.add(`tool-${t}`);
    // Switching away from pointer clears selection
    if (t !== TOOL.POINTER) { this.selectedAnnotations.clear(); this._redrawAnnotations(); this._updateAlignUI(); }
    this._applyTextMode();
    this._updateStatus();
}

_updateStatus() {
    const names = {pointer:'Pointer',highlight:'Highlight',pen:'Pen',text:'Text',eraser:'Eraser',
                   slur:'Slur / Tie',breath:`Breath (${this.breathVariant})`};
    let label = `Tool: ${names[this.currentTool]||this.currentTool}`;
    if (this.currentTool === TOOL.TEXT) {
        const styles = [];
        if (this.textBold) styles.push('Bold');
        if (this.textItalic) styles.push('Italic');
        if (styles.length) label += ` [${styles.join(' + ')}]`;
    }
    if (this.currentTool === TOOL.POINTER && this.selectedAnnotations.size > 0) {
        label += ` — ${this.selectedAnnotations.size} selected`;
    }
    document.getElementById('paStatusLeft').textContent = label;
}

_updateUI() {
    document.getElementById('paPageInfo').textContent = `${this.currentPage} / ${this.totalPages}`;
    document.getElementById('paZoomInfo').textContent = `${Math.round(this.scale*100)}%`;
    const pc = this._getPageAnnotations().length;
    const tc = Object.values(this.annotations).reduce((s,a)=>s+a.length,0);
    document.getElementById('paStatusRight').textContent = `Page: ${pc} | Total: ${tc}${this.hasUnsavedChanges?' ●':''}`;
    this._updateAlignUI();
    this._updateStatus();
}

_updateAlignUI() {
    const show = this.selectedAnnotations.size >= 2;
    const grp = document.getElementById('paAlignGroup');
    const sep = document.getElementById('paAlignSep');
    if (grp) grp.classList.toggle('has-selection', show);
    if (sep) sep.classList.toggle('has-selection', show);
}

// ─────────────────────────────────────────────
// COORDINATES
// ─────────────────────────────────────────────

// Maus → Canvas-Pixel. getBoundingClientRect/clientX sind sichtbare Pixel, der Canvas rechnet in Layout-Pixeln —
// mit UI-Zoom (html { zoom: 0.85 }) lag die Markierung sonst versetzt neben/über der Maus. Darum über das Größenverhältnis.
_canvasPos(e)  { const r=this.annotCanvas.getBoundingClientRect(); const sx=r.width?this.annotCanvas.width/r.width:1, sy=r.height?this.annotCanvas.height/r.height:1; return {x:(e.clientX-r.left)*sx,y:(e.clientY-r.top)*sy}; }
_toNorm(cx,cy) { return {x:cx/this.annotCanvas.width, y:cy/this.annotCanvas.height}; }
_toCanvas(nx,ny){ return {x:nx*this.annotCanvas.width, y:ny*this.annotCanvas.height}; }
_toPdf(nx,ny)  { return {x:nx*this.pageWidth, y:(1-ny)*this.pageHeight}; }

// ─────────────────────────────────────────────
// ANNOTATION STORAGE
// ─────────────────────────────────────────────

_getPageAnnotations(p) { p=p||this.currentPage; if(!this.annotations[p]) this.annotations[p]=[]; return this.annotations[p]; }
_addAnnotation(a) { this._getPageAnnotations().push(a); this.hasUnsavedChanges=true; this._redrawAnnotations(); this._updateUI(); }

async _loadAnnotations() {
    if (this.store) {
        try {
            const anns = await this.store.load();
            if (anns && typeof anns === 'object') { this.annotations = anns; this.hasUnsavedChanges = false; this._redrawAnnotations(); this._updateUI(); }
        } catch (err) { logger.warn('PdfAnnotator: store load failed', err); }
        return;
    }
    if (!this.currentWorksId || !this.currentFileName) return;
    try {
        const token = this._getAuthToken();
        const url = `${ANNOTATIONS_ENDPOINT}?worksId=${encodeURIComponent(this.currentWorksId)}&filename=${encodeURIComponent(this.currentFileName)}&token=${encodeURIComponent(token)}`;
        const res = await fetch(url, { credentials: 'include' });
        if (res.status === 404) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.annotations) {
            this.annotations = data.annotations;
            this.hasUnsavedChanges = false;
            this._redrawAnnotations();
            this._updateUI();
            const total = Object.values(this.annotations).reduce((s, a) => s + a.length, 0);
            logger.info(`PdfAnnotator: Loaded ${total} annotations from server`);
        }
    } catch (err) {
        logger.warn('PdfAnnotator: Could not load annotations', err);
    }
}

// ─────────────────────────────────────────────
// SELECTION
// ─────────────────────────────────────────────

_isSelected(ann) { return this.selectedAnnotations.has(ann); }

_selectOnly(ann) {
    this.selectedAnnotations.clear();
    if (ann) this.selectedAnnotations.add(ann);
    this._redrawAnnotations(); this._updateAlignUI(); this._updateStatus();
}

_toggleSelect(ann) {
    if (this.selectedAnnotations.has(ann)) this.selectedAnnotations.delete(ann);
    else this.selectedAnnotations.add(ann);
    this._redrawAnnotations(); this._updateAlignUI(); this._updateStatus();
}

_deselectAll() {
    if (this.selectedAnnotations.size === 0) return;
    this.selectedAnnotations.clear();
    this._redrawAnnotations(); this._updateAlignUI(); this._updateStatus();
}

_selectAllOnPage() {
    const anns = this._getPageAnnotations();
    this.selectedAnnotations.clear();
    anns.forEach(a => this.selectedAnnotations.add(a));
    this._redrawAnnotations(); this._updateAlignUI(); this._updateStatus();
}

_deleteSelected() {
    if (this.selectedAnnotations.size === 0) return;
    const anns = this._getPageAnnotations();
    for (let i = anns.length - 1; i >= 0; i--) {
        if (this.selectedAnnotations.has(anns[i])) anns.splice(i, 1);
    }
    this.selectedAnnotations.clear();
    this.hasUnsavedChanges = true;
    this._redrawAnnotations(); this._updateUI();
}

// ─────────────────────────────────────────────
// ANNOTATION GEOMETRY HELPERS
// ─────────────────────────────────────────────

/** Get the primary anchor point (normalized) for an annotation */
_getAnnotAnchor(ann) {
    switch (ann.type) {
        case 'text': case 'breath': return { x: ann.position.x, y: ann.position.y };
        case 'highlight': return { x: ann.rect.x, y: ann.rect.y };
        case 'pen': {
            const xs = ann.points.map(p => p.x), ys = ann.points.map(p => p.y);
            return { x: (Math.min(...xs)+Math.max(...xs))/2, y: (Math.min(...ys)+Math.max(...ys))/2 };
        }
        case 'slur': return { x: (ann.start.x+ann.end.x)/2, y: (ann.start.y+ann.end.y)/2 };
        default: return { x: 0, y: 0 };
    }
}

/** Get bounding box in normalized coords: { x, y, w, h } */
_getAnnotBounds(ann) {
    const pad = 0.005; // small padding
    switch (ann.type) {
        case 'text': {
            const estW = (ann.text.length * ann.fontSize * 0.55) / (this.pageWidth * this.scale);
            const estH = (ann.fontSize * 1.3) / (this.pageHeight * this.scale);
            return { x: ann.position.x - pad, y: ann.position.y - pad, w: estW + pad*2, h: estH + pad*2 };
        }
        case 'breath': {
            const sz = (ann.size * 0.8) / (this.pageWidth * this.scale);
            return { x: ann.position.x - sz, y: ann.position.y - sz, w: sz*2, h: sz*2 };
        }
        case 'highlight':
            return { x: ann.rect.x - pad, y: ann.rect.y - pad, w: ann.rect.w + pad*2, h: ann.rect.h + pad*2 };
        case 'pen': {
            const xs = ann.points.map(p=>p.x), ys = ann.points.map(p=>p.y);
            const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys);
            return { x: minX-pad, y: minY-pad, w: maxX-minX+pad*2, h: maxY-minY+pad*2 };
        }
        case 'slur': {
            const minX = Math.min(ann.start.x, ann.end.x);
            const maxX = Math.max(ann.start.x, ann.end.x);
            const midY = (ann.start.y + ann.end.y)/2 - Math.abs(ann.bowHeight);
            const minY = Math.min(ann.start.y, ann.end.y, midY);
            const maxY = Math.max(ann.start.y, ann.end.y);
            return { x: minX-pad, y: minY-pad, w: maxX-minX+pad*2, h: maxY-minY+pad*2 };
        }
        default: return null;
    }
}

/** Move an annotation by (dx, dy) in normalized coords */
_moveAnnotation(ann, dx, dy) {
    switch (ann.type) {
        case 'text': case 'breath':
            ann.position.x += dx; ann.position.y += dy; break;
        case 'highlight':
            ann.rect.x += dx; ann.rect.y += dy; break;
        case 'pen':
            ann.points.forEach(p => { p.x += dx; p.y += dy; }); break;
        case 'slur':
            ann.start.x += dx; ann.start.y += dy;
            ann.end.x += dx; ann.end.y += dy; break;
    }
}

// ─────────────────────────────────────────────
// ALIGNMENT
// ─────────────────────────────────────────────

_alignSelected(mode) {
    if (this.selectedAnnotations.size < 2) return;
    const anns = [...this.selectedAnnotations];
    const anchors = anns.map(a => this._getAnnotAnchor(a));

    switch (mode) {
        case 'left': {
            const targetX = Math.min(...anchors.map(a => a.x));
            anns.forEach((ann, i) => this._moveAnnotation(ann, targetX - anchors[i].x, 0));
            break;
        }
        case 'top': {
            const targetY = Math.min(...anchors.map(a => a.y));
            anns.forEach((ann, i) => this._moveAnnotation(ann, 0, targetY - anchors[i].y));
            break;
        }
        case 'centerX': {
            const avgX = anchors.reduce((s,a) => s+a.x, 0) / anchors.length;
            anns.forEach((ann, i) => this._moveAnnotation(ann, avgX - anchors[i].x, 0));
            break;
        }
        case 'centerY': {
            const avgY = anchors.reduce((s,a) => s+a.y, 0) / anchors.length;
            anns.forEach((ann, i) => this._moveAnnotation(ann, 0, avgY - anchors[i].y));
            break;
        }
    }

    this.hasUnsavedChanges = true;
    this._redrawAnnotations(); this._updateUI();
}

// ─────────────────────────────────────────────
// MOUSE
// ─────────────────────────────────────────────

_onMouseDown(e) {
    if (this.readOnly) return;
    const pos  = this._canvasPos(e);
    const norm = this._toNorm(pos.x, pos.y);

    // === POINTER ===
    if (this.currentTool === TOOL.POINTER) {
        const hit = this._findHit(norm);

        if (hit) {
            // Shift+click: toggle multi-select
            if (e.shiftKey) {
                this._toggleSelect(hit);
                return;
            }

            // Click on already selected annotation → start group drag
            if (this._isSelected(hit)) {
                this._startGroupDrag(norm);
                return;
            }

            // Click on unselected annotation → select only this one, start drag
            this._selectOnly(hit);
            this._startGroupDrag(norm);
        } else {
            // Click on empty space → deselect all
            if (!e.shiftKey) this._deselectAll();
        }
        return;
    }

    // === TEXT ===
    if (this.currentTool === TOOL.TEXT) {
        e.preventDefault(); e.stopPropagation();
        this._showTextInput(pos.x, pos.y);
        return;
    }

    // === ERASER ===
    if (this.currentTool === TOOL.ERASER) { this._eraseAt(pos.x, pos.y); return; }

    // === BREATH ===
    if (this.currentTool === TOOL.BREATH) {
        this._addAnnotation({
            type: 'breath', position: { ...norm },
            variant: this.breathVariant,
            color: this.activeColor,
            size: DEFAULTS.breathSize,
            opacity: 1.0
        });
        return;
    }

    // === DRAWING tools ===
    this.isDrawing = true;
    this.drawStart = norm;

    if (this.currentTool === TOOL.HIGHLIGHT) {
        this.currentDraw = { type:'highlight', rect:{x:norm.x,y:norm.y,w:0,h:0},
                             color: this.activeColor, opacity: DEFAULTS.highlightOpacity };
    } else if (this.currentTool === TOOL.PEN) {
        this.currentDraw = { type:'pen', points:[norm], color: this.activeColor, width: DEFAULTS.penWidth, opacity:1 };
    } else if (this.currentTool === TOOL.SLUR) {
        this.currentDraw = { type:'slur', start:{...norm}, end:{...norm},
                             bowHeight: DEFAULTS.slurDefaultBow,
                             thickness: DEFAULTS.slurThickness,
                             color: this.activeColor, opacity:1 };
    }
}

_onMouseMove(e) {
    if (this.readOnly) return;
    const pos  = this._canvasPos(e);
    const norm = this._toNorm(pos.x, pos.y);

    // --- GROUP DRAGGING ---
    if (this.dragTarget && this.dragTarget.isGroup) {
        const dx = norm.x - this.dragStartNorm.x;
        const dy = norm.y - this.dragStartNorm.y;
        for (const item of this.dragTarget.items) {
            this._applyDrag(item.ann, item.origPositions, dx, dy);
        }
        this.hasUnsavedChanges = true;
        this._redrawAnnotations();
        return;
    }

    // --- DRAWING ---
    if (!this.isDrawing || !this.currentDraw) return;

    if (this.currentDraw.type === 'highlight') {
        this.currentDraw.rect.w = norm.x - this.drawStart.x;
        this.currentDraw.rect.h = norm.y - this.drawStart.y;
    } else if (this.currentDraw.type === 'pen') {
        this.currentDraw.points.push(norm);
    } else if (this.currentDraw.type === 'slur') {
        this.currentDraw.end = { ...norm };
        const vertDelta = this.drawStart.y - norm.y;
        const span = Math.abs(norm.x - this.drawStart.x);
        const baseBow = DEFAULTS.slurDefaultBow + vertDelta * 0.3;
        // Flatten small slurs proportionally
        const flatFactor = Math.max(DEFAULTS.slurMinFlatFactor,
            Math.min(1, span / DEFAULTS.slurFlattenThreshold));
        this.currentDraw.bowHeight = baseBow * flatFactor;
    }

    this._redrawAnnotations(this.currentDraw);
}

_onMouseUp(e) {
    // --- GROUP DRAG end ---
    if (this.dragTarget && this.dragTarget.isGroup) {
        this.dragTarget = null; this.dragStartNorm = null;
        this.annotCanvas.style.cursor = ''; this._updateUI();
        return;
    }

    if (!this.isDrawing || !this.currentDraw) { this.isDrawing = false; return; }

    // Normalise highlight
    if (this.currentDraw.type === 'highlight') {
        const r = this.currentDraw.rect;
        if (r.w<0){ r.x+=r.w; r.w=Math.abs(r.w); } if (r.h<0){ r.y+=r.h; r.h=Math.abs(r.h); }
        if (r.w<.005 && r.h<.005) { this.isDrawing=false; this.currentDraw=null; this._redrawAnnotations(); return; }
    }
    if (this.currentDraw.type === 'pen' && this.currentDraw.points.length < 2) {
        this.isDrawing=false; this.currentDraw=null; this._redrawAnnotations(); return;
    }
    if (this.currentDraw.type === 'slur' && Math.abs(this.currentDraw.end.x - this.currentDraw.start.x) < 0.01) {
        this.isDrawing=false; this.currentDraw=null; this._redrawAnnotations(); return;
    }

    this._addAnnotation(this.currentDraw);
    this.isDrawing = false; this.currentDraw = null;
}

// ─────────────────────────────────────────────
// DOUBLE-CLICK (Text editing)
// ─────────────────────────────────────────────

_onDblClick(e) {
    if (this.readOnly) return;
    if (this.currentTool !== TOOL.POINTER) return;

    const pos  = this._canvasPos(e);
    const norm = this._toNorm(pos.x, pos.y);
    const hit  = this._findHit(norm);

    if (hit && hit.type === 'text') {
        e.preventDefault(); e.stopPropagation();
        const canvasPos = this._toCanvas(hit.position.x, hit.position.y);
        this._showTextInput(canvasPos.x, canvasPos.y, hit);
    }
}

// ─────────────────────────────────────────────
// GROUP DRAG
// ─────────────────────────────────────────────

_startGroupDrag(norm) {
    const items = [...this.selectedAnnotations].map(ann => ({
        ann,
        origPositions: this._clonePositions(ann)
    }));
    this.dragTarget = { isGroup: true, items };
    this.dragStartNorm = { ...norm };
    this.annotCanvas.style.cursor = 'grabbing';
}

// ─────────────────────────────────────────────
// DRAG HELPERS
// ─────────────────────────────────────────────

_clonePositions(ann) {
    switch (ann.type) {
        case 'text': case 'breath': return { position: { ...ann.position } };
        case 'highlight':  return { rect: { ...ann.rect } };
        case 'pen':        return { points: ann.points.map(p => ({ ...p })) };
        case 'slur':       return { start: { ...ann.start }, end: { ...ann.end } };
        default:           return {};
    }
}

_applyDrag(ann, orig, dx, dy) {
    switch (ann.type) {
        case 'text': case 'breath':
            ann.position.x = orig.position.x + dx; ann.position.y = orig.position.y + dy; break;
        case 'highlight':
            ann.rect.x = orig.rect.x + dx; ann.rect.y = orig.rect.y + dy; break;
        case 'pen':
            ann.points = orig.points.map(p => ({ x: p.x+dx, y: p.y+dy })); break;
        case 'slur':
            ann.start.x=orig.start.x+dx; ann.start.y=orig.start.y+dy;
            ann.end.x=orig.end.x+dx; ann.end.y=orig.end.y+dy; break;
    }
}

// ─────────────────────────────────────────────
// HIT TESTING
// ─────────────────────────────────────────────

_findHit(norm) {
    const anns = this._getPageAnnotations();
    const r = DEFAULTS.eraserRadius / this.annotCanvas.width;
    for (let i = anns.length - 1; i >= 0; i--) {
        if (this._hitTest(anns[i], norm, r)) return anns[i];
    }
    return null;
}

_hitTest(ann, pt, r) {
    if (ann.type === 'highlight') {
        const a = ann.rect;
        return pt.x >= a.x-r && pt.x <= a.x+a.w+r && pt.y >= a.y-r && pt.y <= a.y+a.h+r;
    }
    if (ann.type === 'pen') return ann.points.some(p => Math.hypot(p.x-pt.x, p.y-pt.y) < r*2);
    if (ann.type === 'text' || ann.type === 'breath') return Math.hypot(ann.position.x-pt.x, ann.position.y-pt.y) < r*3;
    if (ann.type === 'slur') {
        const s = ann.start, e = ann.end;
        const cp = { x: (s.x+e.x)/2, y: (s.y+e.y)/2 - ann.bowHeight };
        for (let t = 0; t <= 1; t += 0.05) {
            const p = qBez(s, cp, e, t);
            if (Math.hypot(p.x-pt.x, p.y-pt.y) < r*2) return true;
        }
    }
    return false;
}

// ─────────────────────────────────────────────
// ERASER
// ─────────────────────────────────────────────

_eraseAt(cx, cy) {
    const anns = this._getPageAnnotations();
    const norm = this._toNorm(cx, cy);
    const r = DEFAULTS.eraserRadius / this.annotCanvas.width;
    for (let i = anns.length-1; i >= 0; i--) {
        if (this._hitTest(anns[i], norm, r)) {
            this.selectedAnnotations.delete(anns[i]);
            anns.splice(i, 1); this.hasUnsavedChanges = true;
            this._redrawAnnotations(); this._updateUI(); return;
        }
    }
}

// ─────────────────────────────────────────────
// TEXT INPUT  (new + edit existing)
// ─────────────────────────────────────────────

_showTextInput(cx, cy, existingAnn = null) {
    // Close any existing input
    const existing = this.dialog.querySelector('.pa-text-edit-wrapper, .pa-text-input');
    if (existing) { existing._committed=true; if(existing._commitFn) existing._commitFn(); if(existing.parentNode) existing.remove(); }

    const container = document.getElementById('paCanvasContainer');

    // Create wrapper (input + optional delete button)
    const wrapper = document.createElement('div');
    wrapper.className = 'pa-text-edit-wrapper';
    wrapper.style.left = cx + 'px';
    wrapper.style.top = (cy - 16) + 'px';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pa-text-input';

    // Use existing annotation values or current tool state
    const col    = existingAnn ? existingAnn.color : this.activeColor;
    const fs     = existingAnn ? existingAnn.fontSize : DEFAULTS.textFontSize;
    const bold   = existingAnn ? existingAnn.bold : this.textBold;
    const italic = existingAnn ? existingAnn.italic : this.textItalic;

    input.style.color = col;
    if (bold) input.style.fontWeight = 'bold';
    if (italic) input.style.fontStyle = 'italic';

    if (existingAnn) {
        input.value = existingAnn.text;
        input.placeholder = 'Edit text (empty to delete)...';
    } else {
        input.placeholder = 'Type, then Enter...';
    }

    input._committed = false;
    wrapper._committed = false;

    const commit = () => {
        if (wrapper._committed) return;
        wrapper._committed = true;
        input._committed = true;
        const txt = input.value.trim();

        if (existingAnn) {
            // EDIT MODE
            if (txt) {
                existingAnn.text = txt;
                existingAnn.color = col;
                existingAnn.bold = bold;
                existingAnn.italic = italic;
            } else {
                // Empty → delete the annotation
                const anns = this._getPageAnnotations();
                const idx = anns.indexOf(existingAnn);
                if (idx !== -1) anns.splice(idx, 1);
                this.selectedAnnotations.delete(existingAnn);
            }
            this.hasUnsavedChanges = true;
            this._redrawAnnotations();
            this._updateUI();
        } else {
            // NEW TEXT
            if (txt) {
                this._addAnnotation({
                    type: 'text', position: this._toNorm(cx, cy),
                    text: txt, color: col, fontSize: fs,
                    bold, italic, opacity: 1
                });
            }
        }
        if (wrapper.parentNode) wrapper.remove();
    };

    wrapper._commitFn = commit;

    wrapper.appendChild(input);

    // Delete button (only for existing annotations)
    if (existingAnn) {
        const delBtn = document.createElement('button');
        delBtn.className = 'pa-text-delete-btn';
        delBtn.textContent = '🗑️';
        delBtn.title = 'Delete this text';
        delBtn.addEventListener('mousedown', e => { e.stopPropagation(); e.preventDefault(); });
        delBtn.addEventListener('click', e => {
            e.stopPropagation();
            wrapper._committed = true;
            const anns = this._getPageAnnotations();
            const idx = anns.indexOf(existingAnn);
            if (idx !== -1) anns.splice(idx, 1);
            this.selectedAnnotations.delete(existingAnn);
            this.hasUnsavedChanges = true;
            this._redrawAnnotations(); this._updateUI();
            if (wrapper.parentNode) wrapper.remove();
        });
        wrapper.appendChild(delBtn);
    }

    container.appendChild(wrapper);

    input.addEventListener('mousedown', e => e.stopPropagation());
    input.addEventListener('click', e => e.stopPropagation());
    input.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key==='Enter') { e.preventDefault(); commit(); }
        if (e.key==='Escape') { e.preventDefault(); wrapper._committed=true; wrapper.remove(); }
    });
    input.addEventListener('blur', () => { setTimeout(()=>commit(), 200); });
    requestAnimationFrame(() => { if(input.parentNode) { input.focus(); input.select(); } });
}

// ─────────────────────────────────────────────
// UNDO / CLEAR
// ─────────────────────────────────────────────

_undo() {
    const a = this._getPageAnnotations(); if (!a.length) return;
    const removed = a.pop();
    this.selectedAnnotations.delete(removed);
    this.hasUnsavedChanges=true; this._redrawAnnotations(); this._updateUI();
}

async _clearPage() {
    const a = this._getPageAnnotations(); if (!a.length) return;
    if (!await confirm({ message: `Clear all ${a.length} annotations on this page?`, danger: true })) return;
    this.annotations[this.currentPage]=[];
    this.selectedAnnotations.clear();
    this.hasUnsavedChanges=true; this._redrawAnnotations(); this._updateUI();
}

// ─────────────────────────────────────────────
// CANVAS RENDERING
// ─────────────────────────────────────────────

_redrawAnnotations(preview = null) {
    const ctx = this.annotCtx;
    ctx.clearRect(0, 0, this.annotCanvas.width, this.annotCanvas.height);
    for (const ann of this._getPageAnnotations()) {
        this._drawAnnotation(ctx, ann);
        if (this._isSelected(ann)) this._drawSelectionIndicator(ctx, ann);
    }
    if (preview) this._drawAnnotation(ctx, preview);
}

_drawAnnotation(ctx, ann) {
    switch (ann.type) {
    case 'highlight': this._drawHighlight(ctx, ann); break;
    case 'pen':       this._drawPen(ctx, ann);       break;
    case 'text':      this._drawText(ctx, ann);      break;
    case 'slur':      this._drawSlur(ctx, ann);      break;
    case 'breath':    this._drawBreath(ctx, ann);    break;
    }
}

_drawSelectionIndicator(ctx, ann) {
    const bounds = this._getAnnotBounds(ann);
    if (!bounds) return;
    const {x, y} = this._toCanvas(bounds.x, bounds.y);
    const w = bounds.w * this.annotCanvas.width;
    const h = bounds.h * this.annotCanvas.height;
    const pad = DEFAULTS.selectionPad;

    ctx.save();
    ctx.strokeStyle = DEFAULTS.selectionColor;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(x - pad, y - pad, w + pad*2, h + pad*2);

    // Corner handles
    ctx.setLineDash([]);
    ctx.fillStyle = DEFAULTS.selectionColor;
    const hs = 4;
    const corners = [
        [x - pad, y - pad],
        [x - pad + w + pad*2 - hs, y - pad],
        [x - pad, y - pad + h + pad*2 - hs],
        [x - pad + w + pad*2 - hs, y - pad + h + pad*2 - hs]
    ];
    for (const [cx, cy] of corners) ctx.fillRect(cx, cy, hs, hs);
    ctx.restore();
}

_drawHighlight(ctx, ann) {
    const {x,y} = this._toCanvas(ann.rect.x, ann.rect.y);
    const cw = ann.rect.w * this.annotCanvas.width, ch = ann.rect.h * this.annotCanvas.height;
    ctx.fillStyle = hexToRgba(ann.color, ann.opacity); ctx.fillRect(x,y,cw,ch);
    if (ann.text) return;   // Text-Markierung: wie ein Leuchtstift, ohne Rahmen
    ctx.strokeStyle = hexToRgba(ann.color, Math.min(ann.opacity+.3,.8)); ctx.lineWidth=1; ctx.strokeRect(x,y,cw,ch);
}

_drawPen(ctx, ann) {
    if (ann.points.length<2) return;
    ctx.beginPath(); ctx.strokeStyle = hexToRgba(ann.color, ann.opacity);
    ctx.lineWidth = ann.width * this.scale; ctx.lineCap='round'; ctx.lineJoin='round';
    const f = this._toCanvas(ann.points[0].x, ann.points[0].y); ctx.moveTo(f.x, f.y);
    for (let i=1; i<ann.points.length; i++) { const p=this._toCanvas(ann.points[i].x, ann.points[i].y); ctx.lineTo(p.x,p.y); }
    ctx.stroke();
}

_drawText(ctx, ann) {
    const {x,y} = this._toCanvas(ann.position.x, ann.position.y);
    ctx.font = canvasFont(ann.fontSize * this.scale, ann.bold, ann.italic);
    ctx.fillStyle = hexToRgba(ann.color, ann.opacity);
    ctx.textBaseline = 'top';
    ctx.fillText(ann.text, x, y);
}

_drawSlur(ctx, ann) {
    const s = this._toCanvas(ann.start.x, ann.start.y);
    const e = this._toCanvas(ann.end.x, ann.end.y);
    const mx = (s.x + e.x) / 2, my = (s.y + e.y) / 2;
    const bowPx = ann.bowHeight * this.annotCanvas.height;
    const halfT = (ann.thickness * this.scale) / 2;
    const outerCp = { x: mx, y: my - bowPx - halfT };
    const innerCp = { x: mx, y: my - bowPx + halfT };
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.quadraticCurveTo(outerCp.x, outerCp.y, e.x, e.y);
    ctx.quadraticCurveTo(innerCp.x, innerCp.y, s.x, s.y);
    ctx.closePath();
    ctx.fillStyle = hexToRgba(ann.color, ann.opacity);
    ctx.fill();
}

_drawBreath(ctx, ann) {
    const {x, y} = this._toCanvas(ann.position.x, ann.position.y);
    const sz = ann.size * this.scale;
    ctx.strokeStyle = hexToRgba(ann.color, ann.opacity);
    ctx.fillStyle   = hexToRgba(ann.color, ann.opacity);
    ctx.lineCap = 'round';
    if (ann.variant === 'comma') {
        ctx.lineWidth = sz * 0.15;
        ctx.beginPath();
        ctx.moveTo(x, y - sz * 0.5);
        ctx.quadraticCurveTo(x + sz * 0.12, y - sz * 0.15, x + sz * 0.04, y + sz * 0.15);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y - sz * 0.5, sz * 0.08, 0, Math.PI * 2);
        ctx.fill();
    } else {
        ctx.lineWidth = sz * 0.12;
        ctx.beginPath();
        ctx.moveTo(x - sz * 0.08, y + sz * 0.1);
        ctx.lineTo(x + sz * 0.08, y - sz * 0.55);
        ctx.stroke();
    }
}

// ─────────────────────────────────────────────
// PDF-LIB EMBEDDING
// ─────────────────────────────────────────────

async _embedAnnotations() {
    if (!this.pdfBytes) throw new Error('No PDF loaded');
    const { PDFDocument, rgb } = window.PDFLib;
    const doc = await PDFDocument.load(this.pdfBytes);

    const fonts = {
        normal:     await doc.embedFont('Helvetica'),
        bold:       await doc.embedFont('Helvetica-Bold'),
        italic:     await doc.embedFont('Helvetica-Oblique'),
        bolditalic: await doc.embedFont('Helvetica-BoldOblique')
    };

    const pages = doc.getPages();

    for (const [pStr, anns] of Object.entries(this.annotations)) {
        const idx = parseInt(pStr) - 1;
        if (idx<0 || idx>=pages.length || !anns.length) continue;
        const page = pages[idx];
        const { width: pw, height: ph } = page.getSize();

        for (const ann of anns) {
            const col = hexToRgbNorm(ann.color);

            if (ann.type === 'highlight') {
                page.drawRectangle({
                    x: ann.rect.x*pw, y: (1-ann.rect.y-ann.rect.h)*ph,
                    width: ann.rect.w*pw, height: ann.rect.h*ph,
                    color: rgb(col.r,col.g,col.b), opacity: ann.opacity, borderWidth:0
                });
            }

            if (ann.type === 'pen') {
                for (let i=1; i<ann.points.length; i++) {
                    const s=this._toPdf(ann.points[i-1].x, ann.points[i-1].y);
                    const e=this._toPdf(ann.points[i].x,   ann.points[i].y);
                    page.drawLine({ start:{x:s.x,y:s.y}, end:{x:e.x,y:e.y},
                                    thickness:ann.width, color:rgb(col.r,col.g,col.b), opacity:ann.opacity });
                }
            }

            if (ann.type === 'text') {
                const p = this._toPdf(ann.position.x, ann.position.y);
                let fontKey = 'normal';
                if (ann.bold && ann.italic) fontKey = 'bolditalic';
                else if (ann.bold) fontKey = 'bold';
                else if (ann.italic) fontKey = 'italic';

                page.drawText(ann.text, {
                    x: p.x, y: p.y - ann.fontSize,
                    size: ann.fontSize,
                    font: fonts[fontKey],
                    color: rgb(col.r,col.g,col.b),
                    opacity: ann.opacity
                });
            }

            if (ann.type === 'slur') {
                this._embedSlur(page, ann, pw, ph, rgb, col);
            }

            if (ann.type === 'breath') {
                this._embedBreath(page, ann, pw, ph, rgb, col);
            }
        }
    }
    return await doc.save();
}

_embedSlur(page, ann, pw, ph, rgbFn, col) {
    // SVG path with drawSvgPath(…, {y: ph}) uses screen-like coords:
    //   Y=0 at top of page, Y increases downward.
    // This matches our canvas coordinate system exactly.
    const s  = { x: ann.start.x * pw, y: ann.start.y * ph };
    const e  = { x: ann.end.x   * pw, y: ann.end.y   * ph };
    const mx = (s.x+e.x)/2, my = (s.y+e.y)/2;
    const bowPx = ann.bowHeight * ph;
    const halfT = ann.thickness / 2;
    // Screen coords: subtract Y to go UP (same as canvas _drawSlur)
    const outerCp = { x: mx, y: my - bowPx - halfT };
    const innerCp = { x: mx, y: my - bowPx + halfT };

    const STEPS = 24;
    const outerPts = [], innerPts = [];
    for (let i = 0; i <= STEPS; i++) { outerPts.push(qBez(s, outerCp, e, i/STEPS)); }
    for (let i = STEPS; i >= 0; i--) { innerPts.push(qBez(s, innerCp, e, i/STEPS)); }

    const pts = [...outerPts, ...innerPts];
    if (pts.length < 3) return;

    let svgD = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) svgD += ` L ${pts[i].x} ${pts[i].y}`;
    svgD += ' Z';

    try {
        page.drawSvgPath(svgD, {
            x: 0, y: ph,
            color: rgbFn(col.r, col.g, col.b),
            opacity: ann.opacity, borderWidth: 0
        });
    } catch (err) {
        // Fallback: drawLine uses PDF coords (Y from bottom up)
        logger.warn('PdfAnnotator: SVG fallback', err);
        const toPdfY = (pt) => ({ x: pt.x, y: ph - pt.y });
        for (let i = 1; i < outerPts.length; i++) {
            page.drawLine({ start: toPdfY(outerPts[i-1]), end: toPdfY(outerPts[i]),
                            thickness: ann.thickness,
                            color: rgbFn(col.r, col.g, col.b), opacity: ann.opacity });
        }
    }
}

_embedBreath(page, ann, pw, ph, rgbFn, col) {
    // Compute in SCREEN coordinates first (matching canvas exactly),
    // then convert to PDF coords with: pdfY = ph - screenY
    const cx = ann.position.x * pw;
    const cy = ann.position.y * ph;   // screen Y (top = 0)
    const sz = ann.size;
    const color = rgbFn(col.r, col.g, col.b);

    if (ann.variant === 'comma') {
        // Same control points as canvas _drawBreath:
        // P0: (cx, cy - sz*0.5)   CP: (cx + sz*0.12, cy - sz*0.15)   P1: (cx + sz*0.04, cy + sz*0.15)
        const p0 = { x: cx, y: cy - sz * 0.5 };
        const cp = { x: cx + sz * 0.12, y: cy - sz * 0.15 };
        const p1 = { x: cx + sz * 0.04, y: cy + sz * 0.15 };
        const steps = 10;
        for (let i = 0; i < steps; i++) {
            const s = qBez(p0, cp, p1, i / steps);
            const e = qBez(p0, cp, p1, (i + 1) / steps);
            page.drawLine({
                start: { x: s.x, y: ph - s.y },
                end:   { x: e.x, y: ph - e.y },
                thickness: sz * 0.15, color, opacity: ann.opacity
            });
        }
        // Dot at top of comma
        page.drawCircle({ x: cx, y: ph - (cy - sz * 0.5), size: sz * 0.08, color, opacity: ann.opacity });
    } else {
        // Tick: canvas draws from (x - sz*0.08, y + sz*0.1) to (x + sz*0.08, y - sz*0.55)
        page.drawLine({
            start: { x: cx - sz * 0.08, y: ph - (cy + sz * 0.1) },
            end:   { x: cx + sz * 0.08, y: ph - (cy - sz * 0.55) },
            thickness: sz * 0.12, color, opacity: ann.opacity
        });
    }
}

// ─────────────────────────────────────────────
// SAVE / DOWNLOAD
// ─────────────────────────────────────────────

async save() {
    if (!this.hasUnsavedChanges) { notify.info('No changes to save'); return; }
    const btn = document.getElementById('paSave'); const orig = btn.textContent;
    try {
        btn.textContent = '⏳ Saving...'; btn.disabled = true;
        if (this.store) {
            await this.store.save(this.annotations);
            this.hasUnsavedChanges = false; this._updateUI();
            notify.success('Annotations saved');
            return;
        }
        const payload = {
            version: 1,
            worksId: this.currentWorksId,
            sourceFile: this.currentFileName,
            lastModified: new Date().toISOString(),   // parish-time-ok: a UTC moment with its Z, stored as is in the annotation file
            annotations: this.annotations,
            token: this._getAuthToken()
        };
        const res = await fetch(ANNOTATIONS_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(payload)
        });
        const result = await res.json();
        if (!res.ok || !result.success) throw new Error(result.error || 'Save failed');
        this.hasUnsavedChanges = false; this._updateUI();
        notify.success('Annotations saved');
    } catch (err) { logger.error('PdfAnnotator: Save failed', err); notify.error(`Save failed: ${err.message}`);
    } finally { btn.textContent = orig; btn.disabled = false; }
}

async download() {
    try {
        const url = URL.createObjectURL(new Blob([this.pdfBytes],{type:'application/pdf'}));
        const a = document.createElement('a');
        a.href = url; a.download = this.currentFileName || 'document.pdf';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(()=>URL.revokeObjectURL(url), 5000);
    } catch (err) { logger.error('PdfAnnotator: Download failed',err); notify.error('Download failed: '+err.message); }
}

async exportPdf() {
    try {
        const tc = Object.values(this.annotations).reduce((s,a)=>s+a.length,0);
        if (tc === 0) { notify.info('No annotations to export – use Download for the original'); return; }
        const bytes = await this._embedAnnotations();
        const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
        const base = (this.currentFileName||'document.pdf').replace(/\.pdf$/i,'');
        const a = document.createElement('a');
        a.href = url; a.download = `${base}_annotated.pdf`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(()=>URL.revokeObjectURL(url), 5000);
    } catch (err) { logger.error('PdfAnnotator: Export failed',err); notify.error('Export failed: '+err.message); }
}

// ─────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────

_getAuthToken() {
    // Token vom authService holen (wird vom Server generiert)
    return authService.getUploadAuthToken() || '';
}
async _getDownloadUrl(wId, fp) {
    const fn = fp.split('/').pop();
    return `/src/server/download.php?worksId=${encodeURIComponent(wId)}&file=${encodeURIComponent(fn)}&token=${this._getAuthToken()}`;
}

// ─────────────────────────────────────────────
// KEYBOARD
// ─────────────────────────────────────────────

_handleKeyboard(e) {
    const inInput = document.activeElement && (document.activeElement.tagName==='INPUT'||document.activeElement.tagName==='TEXTAREA');

    // Save: Alt+S / Cmd+S
    if ((e.altKey||e.metaKey)&&(e.key==='s'||e.key==='S')) { e.preventDefault(); e.stopPropagation(); this.save(); return; }

    // Bold: Ctrl+B / Cmd+B
    if ((e.ctrlKey||e.metaKey)&&(e.key==='b'||e.key==='B')) {
        e.preventDefault(); e.stopPropagation();
        this.textBold = !this.textBold;
        this.dialog.querySelector('#paBoldBtn').classList.toggle('active', this.textBold);
        this._updateStatus();
        return;
    }

    // Italic: Ctrl+I / Cmd+I
    if ((e.ctrlKey||e.metaKey)&&(e.key==='i'||e.key==='I')) {
        e.preventDefault(); e.stopPropagation();
        this.textItalic = !this.textItalic;
        this.dialog.querySelector('#paItalicBtn').classList.toggle('active', this.textItalic);
        this._updateStatus();
        return;
    }

    if (inInput) return;

    // Select All: Ctrl+A / Cmd+A
    if ((e.ctrlKey||e.metaKey)&&(e.key==='a'||e.key==='A')) {
        e.preventDefault(); e.stopPropagation();
        this._selectAllOnPage();
        return;
    }

    // Delete selected: Delete / Backspace
    if ((e.key==='Delete'||e.key==='Backspace') && this.selectedAnnotations.size > 0) {
        e.preventDefault();
        this._deleteSelected();
        return;
    }

    // Escape: deselect all
    if (e.key === 'Escape') {
        if (this.selectedAnnotations.size > 0) {
            e.preventDefault();
            this._deselectAll();
            return;
        }
    }

    // Undo: Ctrl+Z / Cmd+Z
    if ((e.ctrlKey||e.metaKey)&&(e.key==='z'||e.key==='Z')&&!e.shiftKey) { e.preventDefault(); this._undo(); return; }

    // Tool shortcuts 1–7
    const tm = {'1':'pointer','2':'highlight','3':'pen','4':'text','5':'eraser',
                ...(this.store?.music === false ? {} : {'6':'slur','7':'breath'})};
    if (tm[e.key]&&!e.ctrlKey&&!e.metaKey&&!e.altKey) this._setTool(tm[e.key]);
}

// ─────────────────────────────────────────────
// PUBLIC API
// ─────────────────────────────────────────────

async showForWork(worksId, title='PDF Annotator', readOnly = false) {
    if (!worksId) return;
    this.readOnly = readOnly;
    try {
        const files = await dataService.load(this.options.filesTable);
        const wf = files.filter(f=>String(f.fields?.[this.options.worksIdField]||f[this.options.worksIdField])===String(worksId));
        if (!wf.length) { notify.info('No PDF found.'); return; }

        // Only PDFs
        const pdfs = wf.filter(f=>(f.fields?.FilePath||f.FilePath||'').toLowerCase().endsWith('.pdf'));
        if (!pdfs.length) { notify.info('No PDF found.'); return; }

        // Determine if this is a choir work → prefer Chorsatz
        let isChoirWork = false;
        try {
            const works = dataService.get('Works') || [];
            const categories = dataService.get('Category') || [];
            const work = works.find(w=>String(w.fields?.WorksID||w.WorksID||w.id)===String(worksId));
            if (work) {
                const workCatId = String(work.fields?.CategoryID||work.CategoryID||'');
                const choirCat = categories.find(c=>(c.fields?.Category||c.Category||'').toLowerCase()==='choir');
                if (choirCat && workCatId===String(choirCat.fields?.CategoryID||choirCat.CategoryID)) isChoirWork = true;
            }
        } catch(e) { /* fallback: not choir */ }

        // Helper: check FileTypes field or filename
        let fileTypes = [];
        try { fileTypes = dataService.get('FileTypes') || []; } catch(e) {}
        const getTypeName = f => {
            const tid = f.fields?.FileTypes||f.FileTypes;
            if (!tid) return '';
            const ft = fileTypes.find(t=>String(t.fields?.TypeID||t.TypeID)===String(tid));
            return fileTypeKey(ft?.fields?.Type||ft?.Type);
        };
        const pl = f => (f.fields?.FilePath||f.FilePath||'').toLowerCase();
        const isMelodie  = f => getTypeName(f)==='melodie'  || pathMatchesFileType(pl(f), 'melodie') || pl(f).includes('cantor');
        const isChorsatz = f => getTypeName(f)==='chorsatz' || pathMatchesFileType(pl(f), 'chorsatz');

        let pick;
        if (isChoirWork) {
            // Choir works: Chorsatz first, then Melodie
            pick = pdfs.find(isChorsatz)
                || pdfs.find(isMelodie)
                || pdfs.find(f=>!pl(f).includes('_annotated'))
                || pdfs[0];
        } else {
            // Everything else: Melodie first, skip Chorsatz
            pick = pdfs.find(isMelodie)
                || pdfs.find(f=>!isChorsatz(f) && !pl(f).includes('_annotated'))
                || pdfs.find(f=>!pl(f).includes('_annotated'))
                || pdfs[0];
        }

        await this.showForFile(worksId, (pick.fields?.FilePath||pick.FilePath).split('/').pop(), title, readOnly);
    } catch (err) { logger.error('PdfAnnotator: showForWork failed',err); notify.error('Could not open PDF'); }
}

async showForFile(worksId, fileName, title='PDF Annotator', readOnly = false) {
    if (!worksId||!fileName) return;
    this.readOnly = readOnly;
    this.store = null;
    try {
        this.currentWorksId = String(worksId);
        this.currentFileName = fileName;
        this.currentPdfUrl = await this._getDownloadUrl(worksId, fileName);
        this.open(title);
        await this._loadPdf(this.currentPdfUrl);
        await this._loadAnnotations();
    } catch (err) { logger.error('PdfAnnotator: showForFile failed',err); notify.error('Could not open PDF'); }
}

/**
 * Beliebiges PDF mit eigener Ablage öffnen (seit 30.09.2026, Auditions → Lebenslauf markieren).
 * store = { load, save, music? } — music:false blendet Bogen/Atemzeichen aus.
 */
async showForUrl(url, fileName, title = 'PDF Annotator', store = null) {
    if (!url) return;
    this.readOnly = false;
    this.store = store;
    this.currentWorksId = null;
    this.currentFileName = fileName || 'document.pdf';
    this.currentPdfUrl = url;
    try {
        this.open(title);
        this._showMusicTools(store?.music !== false);   // nach open(): _applyReadOnly blendet sonst alle Gruppen wieder ein
        if (store?.music === false) {
            // Dokumente (Lebenslauf): gelber Leuchtstift, Text markieren ist das Standard-Werkzeug
            this.activeColor = '#FFD500';
            const ci = this.dialog?.querySelector('#paColor'); if (ci) ci.value = '#ffd500';
            this._setTool(TOOL.HIGHLIGHT);
        }
        await this._loadPdf(url);
        await this._loadAnnotations();
    } catch (err) { logger.error('PdfAnnotator: showForUrl failed', err); notify.error('Could not open PDF'); }
}

_showMusicTools(show) {
    const grp = this.dialog?.querySelector('[data-tool="slur"]')?.closest('.pa-toolbar-group');
    if (!grp) return;
    grp.style.display = show ? '' : 'none';
    const sep = grp.nextElementSibling;
    if (sep?.classList.contains('pa-toolbar-sep')) sep.style.display = show ? '' : 'none';
    if (!show && (this.currentTool === TOOL.SLUR || this.currentTool === TOOL.BREATH)) this._setTool(TOOL.POINTER);
}

open(title='PDF Annotator') {
    document.getElementById('paTitle').textContent = title;
    this._keyHandler = e => this._handleKeyboard(e);
    window.addEventListener('keydown', this._keyHandler, true);
    this._applyReadOnly();
    // Grosser eigenstaendiger Viewer: per CSS mittig im Browserfenster (reagiert auf Groessenaenderung),
    // NICHT auf das Kategorie-Modal darunter setzen — das schob ihn nach links und fror die Lage ein.
    for (const k of ['position', 'top', 'left', 'transform', 'width', 'height', 'right', 'bottom']) this.dialog.style.removeProperty(k);
    delete this.dialog.dataset.mmStacked;
    modalManager.open(this.dialog, { closeOnBackdrop: false, anchorToPrevious: false });
    setTimeout(() => this.dialog.focus(), 150);
}

_applyReadOnly() {
    const d = this.dialog;
    const seps = d.querySelectorAll('.pa-toolbar-sep');
    const groups = d.querySelectorAll('.pa-toolbar-group');
    const hideFromIndex = 2;
    groups.forEach((g, i) => {
        if (i >= hideFromIndex) g.style.display = this.readOnly ? 'none' : '';
    });
    seps.forEach((s, i) => {
        if (i >= 2) s.style.display = this.readOnly ? 'none' : '';
    });
    // Always keep Download button visible
    const dlGroup = d.querySelector('#paDownloadGroup');
    if (dlGroup) {
        dlGroup.style.display = '';
        // Show the separator before it too
        const prevSep = dlGroup.previousElementSibling;
        if (prevSep?.classList.contains('pa-toolbar-sep')) prevSep.style.display = '';
    }
    const statusLeft = document.getElementById('paStatusLeft');
    if (statusLeft && this.readOnly) statusLeft.textContent = 'View Only';
    if (this.readOnly) {
        this.annotCanvas.className = '';
        this.currentTool = TOOL.POINTER;
    }
}

async close() {
    // confirm ist hier der eigene Dialog (Promise) — ohne await war die Bedingung nie wahr und ungespeicherte Notizen gingen verloren
    if (!this.readOnly && this.hasUnsavedChanges && !await confirm({ title: 'Unsaved annotations', message: 'Close anyway? Your unsaved annotations will be lost.', confirmText: 'Close', danger: true })) return;
    if (this._keyHandler) { window.removeEventListener('keydown', this._keyHandler, true); this._keyHandler=null; }
    const ti = this.dialog.querySelector('.pa-text-edit-wrapper');
    if(ti){ti._committed=true;ti.remove();}
    const ti2 = this.dialog.querySelector('.pa-text-input');
    if(ti2){ti2._committed=true;ti2.remove();}
    this.selectedAnnotations.clear();
    modalManager.close(this.dialog);
    setTimeout(()=>{
        if(!this.dialog.classList.contains('modal-active')){
            this.pdfCtx.clearRect(0,0,this.pdfCanvas.width,this.pdfCanvas.height);
            this.annotCtx.clearRect(0,0,this.annotCanvas.width,this.annotCanvas.height);
            this.pdfDoc=null;this.pdfBytes=null;this.annotations={};this.hasUnsavedChanges=false;
        }
    }, 300);
}

} // end class