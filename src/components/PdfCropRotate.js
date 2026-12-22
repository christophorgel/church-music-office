/**
 * /src/components/PdfCropRotate.js
 * Wiederverwendbare PDF-Werkzeuge: Seiten drehen (⟲/⟳) und auf Format zuschneiden (✂️ Crop).
 *
 * Ursprünglich inline im (inzwischen abgelösten) Complete-Modul; hier extrahiert, damit auch die Archiv-Detail-Modale
 * (archive-*.json über die `archive-documents`-Behavior) dieselbe Funktion nutzen können.
 *
 * Bearbeitet clientseitig mit pdf-lib (+ pdf.js für die Crop-Inhaltserkennung) und speichert
 * die geänderten Bytes per POST an `api/pdf-rotate-save.php` zurück (überschreibt die Datei,
 * Drive oder lokal). Werke mit Seitenbereich (PageStart > 0, Sammelband-Stücke) lehnt der
 * Endpoint ab — der Aufrufer sollte die Buttons dafür gar nicht erst anbieten.
 *
 * API:
 *   rotatePdfAndSave({ worksId, fileName, pageStart, pageEnd, delta })  → Promise<boolean>
 *   openPdfPageRotateModal({ worksId, fileName, pageStart, pageEnd, onSaved })  — einzelne Seiten drehen
 *   openPdfCropModal({ worksId, fileName, pageStart, pageEnd, onSaved })
 *   openPdfCropModal({ pdfUrl, onApplySpec })   — Datei noch NICHT im Archiv (Review in „Add to
 *       archive"): lädt pdfUrl und speichert nicht selbst, sondern übergibt nur die Rahmen
 *       { crop: { "1": [x, y, w, h], … }, delete: [n, …] } (1-basierte Seiten, PDF-Punkte) an
 *       onApplySpec — der Server wendet sie an (edit_temp → scripts/pdftools/pdf-edit.mjs).
 *       So müssen keine PDF-Bytes hochgeladen werden (8-MB-Grenze des Servers).
 */

import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { confirm } from '/src/core/confirmDialog.js';
// CDN-Loader (pdf.js/pdf-lib) gemeinsam mit dem Stueck-Editor — ein Ladevorgang je Seite.
import { loadPdfJs, loadPdfLib } from '/src/core/archive-completion/pdf-tools.js';

// ---- Datei-URL + Speichern ----
function buildUrl(worksId, fileName, full) {
    const u = `/src/server/download.php?worksId=${encodeURIComponent(worksId)}&file=${encodeURIComponent(fileName)}`;
    return full ? u + '&full=1' : u;
}

// 0-basierte Seitenindizes dieses Werks (bei Sammelband: nur PageStart..PageEnd).
function editPageIndices(pageStart, pageEnd, total) {
    const ps = Number(pageStart) || 0;
    if (ps <= 0) return Array.from({ length: total }, (_, i) => i);
    const pe = Number(pageEnd) || 0;
    const start = Math.max(0, ps - 1);
    const end = pe > 0 ? Math.min(total - 1, pe - 1) : total - 1;
    const out = [];
    for (let i = start; i <= end; i++) out.push(i);
    return out;
}

// Geänderte Bytes hochladen → Endpoint überschreibt die Datei (Drive oder lokal).
async function savePdfBytes(worksId, fileName, bytes) {
    const fd = new FormData();
    fd.append('worksId', String(worksId));
    fd.append('file', fileName);
    fd.append('pdf', new Blob([bytes], { type: 'application/pdf' }), 'edited.pdf');
    const up = await fetch('/api/pdf-rotate-save.php', { method: 'POST', credentials: 'same-origin', body: fd });
    const d = await up.json().catch(() => ({ error: `HTTP ${up.status}` }));
    if (!up.ok || d.error) throw new Error(d.error || `HTTP ${up.status}`);
}

/** PDF (oder nur den Werk-Seitenbereich) um delta Grad drehen und speichern. */
export async function rotatePdfAndSave({ worksId, fileName, pageStart = 0, pageEnd = 0, delta }) {
    if (!worksId || !fileName) return false;
    try {
        await loadPdfLib();
        const res = await fetch(buildUrl(worksId, fileName, true), { credentials: 'same-origin' });
        if (!res.ok) throw new Error('Could not load PDF');
        const buf = await res.arrayBuffer();
        const { PDFDocument, degrees } = window.PDFLib;
        const pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
        const pages = pdf.getPages();
        editPageIndices(pageStart, pageEnd, pages.length).forEach(i => {
            const p = pages[i];
            if (!p) return;
            const cur = (p.getRotation && p.getRotation().angle) || 0;
            p.setRotation(degrees(((cur + delta) % 360 + 360) % 360));
        });
        const bytes = await pdf.save();
        await savePdfBytes(worksId, fileName, bytes);
        notify.success('PDF rotated & saved');
        return true;
    } catch (err) {
        logger.error('[PdfCropRotate] rotate failed:', err);
        notify.error('Could not rotate PDF');
        return false;
    }
}

/**
 * Einzelne Seiten drehen: Raster aller Seiten (bei Sammelband-Stücken nur deren Bereich), je Seite
 * ⟲/⟳; die Drehung wird erst beim Speichern als /Rotate gesetzt (Bilddaten bleiben unangetastet).
 */
export async function openPdfPageRotateModal({ worksId, fileName, pageStart = 0, pageEnd = 0, onSaved }) {
    if (!worksId || !fileName) return;
    injectCropCss();
    document.getElementById('cropModalOverlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'cropModalOverlay';
    overlay.className = 'crop-modal-overlay';
    overlay.innerHTML = `
        <div class="crop-modal crop-modal-wide">
            <div class="crop-modal-head">
                <h3>⟳ Rotate pages</h3>
                <button class="crop-modal-close" title="Close">&times;</button>
            </div>
            <div class="crop-modal-toolbar">
                <span class="crop-hint">Turn single pages with ⟲ / ⟳ — or all at once:</span>
                <span class="crop-foot-btns">
                    <button type="button" class="crop-reset-btn" data-all="-90" title="Rotate every page left">⟲ All</button>
                    <button type="button" class="crop-reset-btn" data-all="90" title="Rotate every page right">⟳ All</button>
                </span>
            </div>
            <div class="rot-grid"><div class="crop-loading">Loading…</div></div>
            <div class="crop-modal-foot">
                <span id="rotInfo" class="crop-del-info"></span>
                <div class="crop-foot-btns">
                    <button class="crop-btn-cancel" id="rotCancel">Cancel</button>
                    <button class="crop-btn-apply" id="rotApply" disabled>Save</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const turn = {};   // 0-basierter Seitenindex → zusätzliche Drehung in Grad
    const cells = [];
    const close = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    overlay.querySelector('.crop-modal-close').onclick = close;
    overlay.querySelector('#rotCancel').onclick = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const norm = (d) => ((d % 360) + 360) % 360;
    const refresh = () => {
        for (const c of cells) {
            const d = norm(turn[c.actual] || 0);
            c.canvas.style.transform = d ? `rotate(${d}deg)` : '';
            c.wrap.classList.toggle('is-turned', !!d);
        }
        const n = cells.filter(c => norm(turn[c.actual] || 0)).length;
        overlay.querySelector('#rotInfo').textContent = n ? `${n} page${n > 1 ? 's' : ''} will be rotated` : '';
        overlay.querySelector('#rotApply').disabled = !n;
    };

    let libDoc;
    try {
        await Promise.all([loadPdfJs(), loadPdfLib()]);
        const res = await fetch(buildUrl(worksId, fileName, true), { credentials: 'same-origin' });
        if (!res.ok) throw new Error('load failed');
        const orig = await res.arrayBuffer();
        const jsDoc = await window.pdfjsLib.getDocument({ data: new Uint8Array(orig.slice(0)) }).promise;
        libDoc = await window.PDFLib.PDFDocument.load(orig.slice(0), { ignoreEncryption: true });
        const grid = overlay.querySelector('.rot-grid');
        grid.innerHTML = '';
        for (const actual of editPageIndices(pageStart, pageEnd, jsDoc.numPages)) {
            const page = await jsDoc.getPage(actual + 1);
            const base = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: Math.min(150 / base.width, 150 / base.height, 1) });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            const wrap = document.createElement('div');
            wrap.className = 'rot-cell';
            wrap.innerHTML = `<div class="rot-img"></div>
                <div class="rot-bar">
                    <button type="button" data-d="-90" title="Rotate this page left">⟲</button>
                    <span>p. ${actual + 1}</span>
                    <button type="button" data-d="90" title="Rotate this page right">⟳</button>
                </div>`;
            wrap.querySelector('.rot-img').appendChild(canvas);
            wrap.querySelectorAll('[data-d]').forEach(b => {
                b.onclick = () => { turn[actual] = (turn[actual] || 0) + Number(b.dataset.d); refresh(); };
            });
            grid.appendChild(wrap);
            cells.push({ actual, canvas, wrap });
        }
    } catch (err) {
        logger.error('[PdfCropRotate] rotate-pages load failed:', err);
        notify.error('Could not open the pages');
        close();
        return;
    }
    overlay.querySelectorAll('[data-all]').forEach(b => {
        b.onclick = () => { cells.forEach(c => { turn[c.actual] = (turn[c.actual] || 0) + Number(b.dataset.all); }); refresh(); };
    });

    overlay.querySelector('#rotApply').onclick = async () => {
        const btn = overlay.querySelector('#rotApply');
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
            const { degrees } = window.PDFLib;
            const pages = libDoc.getPages();
            for (const c of cells) {
                const d = norm(turn[c.actual] || 0);
                const p = pages[c.actual];
                if (!d || !p) continue;
                const cur = (p.getRotation && p.getRotation().angle) || 0;
                p.setRotation(degrees(norm(cur + d)));
            }
            await savePdfBytes(worksId, fileName, await libDoc.save());
            notify.success('Pages rotated & saved');
            close();
            onSaved?.();
        } catch (err) {
            logger.error('[PdfCropRotate] rotate-pages save failed:', err);
            notify.error('Could not save the rotation');
            btn.disabled = false; btn.textContent = 'Save';
        }
    };
}

// ---- Crop: Inhaltserkennung (pdf.js) → CropBox (pdf-lib) ----
const MM_TO_PT = 72 / 25.4;
const CROP_FORMATS = {
    A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148], B4: [250, 353], B5: [176, 250],
    Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8], HalfLetter: [139.7, 215.9],
    Octavo: [174.6, 266.7], '9x12': [228.6, 304.8], '10x13': [254, 330.2], Quarto: [241.3, 304.8]
};

function computeCropRect(bbox, ps, fmt) {
    if (!ps) return null;
    const pw = ps.w, ph = ps.h;
    let cx, cy, cw, ch;
    if (bbox && bbox.w > 0 && bbox.h > 0) { cx = bbox.x + bbox.w / 2; cy = bbox.y + bbox.h / 2; cw = bbox.w; ch = bbox.h; }
    else { cx = pw / 2; cy = ph / 2; cw = pw; ch = ph; }

    let boxW, boxH;
    const isFixed = !(fmt === 'auto' || !CROP_FORMATS[fmt]);
    if (!isFixed) {
        const pad = 0.04;
        boxW = cw * (1 + 2 * pad);
        boxH = ch * (1 + 2 * pad);
    } else {
        const [mmW, mmH] = CROP_FORMATS[fmt];
        let w = mmW * MM_TO_PT, h = mmH * MM_TO_PT;
        if (pw > ph) { const t = w; w = h; h = t; }       // Querformat-Seite → Format mitdrehen
        boxW = w; boxH = h;
    }

    const fits = boxW <= pw + 0.5 && boxH <= ph + 0.5;
    const w2 = Math.min(boxW, pw), h2 = Math.min(boxH, ph);
    let x = Math.max(0, Math.min(cx - w2 / 2, pw - w2));

    // Festes Format: Rahmen-OBERKANTE an der Oberkante der Noten ausrichten (nicht vertikal
    // zentrieren) — so bleibt das erste System immer drin; ist das Format kleiner als die Noten,
    // wird unten abgeschnitten statt oben. Auto/kein bbox → wie gehabt zentriert.
    let y;
    if (isFixed && bbox && bbox.h > 0) {
        const topPad = Math.min(0.03 * h2, ch * 0.04);    // kleiner Rand über dem ersten System
        y = (cy + ch / 2) + topPad - h2;                  // cy+ch/2 = Oberkante der Noten (PDF-Y nach oben)
    } else {
        y = cy - h2 / 2;
    }
    y = Math.max(0, Math.min(y, ph - h2));
    return { x, y, w: w2, h: h2, fits };
}

// Bounding-Box des nicht-weißen Inhalts einer Seite (in PDF-Punkten).
async function detectContentBox(page) {
    const viewport = page.getViewport({ scale: 1 });
    const w = Math.max(1, Math.ceil(viewport.width));
    const h = Math.max(1, Math.ceil(viewport.height));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport }).promise;

    const { data } = ctx.getImageData(0, 0, w, h);
    const TH = 235;
    const minColHits = Math.max(2, Math.round(h * 0.012));
    const minRowHits = Math.max(2, Math.round(w * 0.012));
    const cols = new Int32Array(w), rows = new Int32Array(h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            if (data[idx + 3] < 10) continue;
            const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            if (lum < TH) { cols[x]++; rows[y]++; }
        }
    }
    let minX = -1, maxX = -1, minY = -1, maxY = -1;
    for (let x = 0; x < w; x++) if (cols[x] >= minColHits) { if (minX < 0) minX = x; maxX = x; }
    for (let y = 0; y < h; y++) if (rows[y] >= minRowHits) { if (minY < 0) minY = y; maxY = y; }
    if (minX < 0 || minY < 0) return null;

    const p1 = viewport.convertToPdfPoint(minX, minY);
    const p2 = viewport.convertToPdfPoint(maxX + 1, maxY + 1);
    const x0 = Math.min(p1[0], p2[0]), x1 = Math.max(p1[0], p2[0]);
    const y0 = Math.min(p1[1], p2[1]), y1 = Math.max(p1[1], p2[1]);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Crop-Vorschau-Modal: Format wählen, sehen was wegfällt (ausgegraut), erst auf „Apply" speichern. */
export async function openPdfCropModal({ worksId, fileName, pageStart = 0, pageEnd = 0, onSaved, pdfUrl = '', onApplySpec = null, mode = 'crop' }) {
    if (!pdfUrl && (!worksId || !fileName)) return;
    injectCropCss();
    const fullUrl = pdfUrl || buildUrl(worksId, fileName, true);
    document.getElementById('cropModalOverlay')?.remove();

    // Seiten löschen nur bei Voll-Dateien: bei Sammelband-Stücken (PageStart > 0) würden sich die
    // Seitenzahlen aller anderen Werke in derselben Datei verschieben.
    const canDeletePages = !(Number(pageStart) > 0);
    // mode 'pages': NUR Seiten löschen — kein Rahmen, nichts wird zugeschnitten.
    const pagesOnly = mode === 'pages';
    if (pagesOnly && !canDeletePages) { notify.warning('Pages cannot be deleted from a piece inside a collection.'); return; }

    const FMT_OPTIONS = `
        <option value="auto" selected>Auto — fit to notes</option>
        <optgroup label="European">
            <option value="A3">A3 — 11.7 × 16.5&quot; (297 × 420 mm)</option>
            <option value="A4">A4 — 8.3 × 11.7&quot; (210 × 297 mm)</option>
            <option value="A5">A5 — 5.8 × 8.3&quot; (148 × 210 mm)</option>
            <option value="A6">A6 — 4.1 × 5.8&quot; (105 × 148 mm)</option>
            <option value="B4">B4 — 9.8 × 13.9&quot; (250 × 353 mm)</option>
            <option value="B5">B5 — 6.9 × 9.8&quot; (176 × 250 mm)</option>
        </optgroup>
        <optgroup label="US">
            <option value="Letter">Letter — 8.5 × 11&quot; (216 × 279 mm)</option>
            <option value="Legal">Legal — 8.5 × 14&quot; (216 × 356 mm)</option>
            <option value="Tabloid">Tabloid — 11 × 17&quot; (279 × 432 mm)</option>
            <option value="HalfLetter">Half Letter — 5.5 × 8.5&quot; (140 × 216 mm)</option>
        </optgroup>
        <optgroup label="Sheet music">
            <option value="Octavo">Octavo — 6.875 × 10.5&quot; (175 × 267 mm)</option>
            <option value="9x12">9 × 12&quot; (229 × 305 mm)</option>
            <option value="10x13">10 × 13&quot; (254 × 330 mm)</option>
            <option value="Quarto">Quarto — 9.5 × 12&quot; (241 × 305 mm)</option>
        </optgroup>`;

    const overlay = document.createElement('div');
    overlay.id = 'cropModalOverlay';
    overlay.className = 'crop-modal-overlay';
    overlay.innerHTML = `
        <div class="crop-modal crop-modal-wide">
            <div class="crop-modal-head">
                <h3>${pagesOnly ? '🗑 Delete pages' : '✂️ Crop PDF'}</h3>
                <button class="crop-modal-close" title="Close">&times;</button>
            </div>
            <div class="crop-modal-toolbar">
                <label class="crop-fmt-label"${pagesOnly ? ' hidden' : ''}>Format
                    <select id="cropFmtSel">${FMT_OPTIONS}</select>
                </label>
                <button id="cropReset" class="crop-reset-btn" title="Reset frame position on this page"${pagesOnly ? ' hidden' : ''}>↺ Reset this page</button>
                ${canDeletePages ? '<button id="cropDelete" class="crop-del-btn" title="Mark this page for deletion (Del)">🗑 Delete page</button>' : ''}
                <div class="crop-nav">
                    <button id="cropPrev" title="Previous page">‹</button>
                    <span id="cropPageLabel">–</span>
                    <button id="cropNext" title="Next page">›</button>
                    <span id="cropDims" class="crop-dims">–</span>
                </div>
                <span id="cropWarn" class="crop-warn"></span>
            </div>
            <div class="crop-body">
                <div class="crop-thumbs" id="cropThumbs"></div>
                <div class="crop-canvas-wrap">
                    <div class="crop-loading">Detecting…</div>
                    <canvas id="cropCanvas"></canvas>
                </div>
            </div>
            <div class="crop-modal-foot">
                <span class="crop-hint">${pagesOnly
                    ? 'Double-click a page to mark it red (again to keep it) — marked pages are removed on save. Nothing is cropped.'
                    : `Greyed-out area gets removed. Each page is cropped individually around its own notes — drag the gold frame to adjust only the current page.${canDeletePages ? ' Click 🗑 on a page to delete it.' : ''}`}</span>
                <span id="cropDelInfo" class="crop-del-info"></span>
                <div class="crop-foot-btns">
                    <button class="crop-btn-cancel" id="cropCancel">Cancel</button>
                    <button class="crop-btn-apply" id="cropApply">${pagesOnly ? 'Delete &amp; Save' : 'Apply &amp; Save'}</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    let jsDoc = null, libDoc = null, libPages = [], contentBoxes = [], pageSizes = [], idxs = [], cur = 0, fmt = 'auto';
    let unionBox = null;
    const offsets = {};
    const thumbInfo = [];
    let bigBase = null, bigViewport = null, bigActual = -1;
    const deleted = new Set();   // zum Löschen markierte Seiten (0-basierte Indizes im Original)

    const offsetFor = (actual) => offsets[actual] || (offsets[actual] = { dx: 0, dy: 0 });
    const pageBase = (actual) => computeCropRect(contentBoxes[actual] || unionBox, pageSizes[actual], fmt);
    const dimStr = (r) => r ? `${(r.w / 72).toFixed(2)} × ${(r.h / 72).toFixed(2)} in` : '–';

    const close = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') {
            if (e.target.closest?.('input, select, textarea')) return;
            e.preventDefault();
            toggleDelete(bigActual);
            return;
        }
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
            if (e.target.closest?.('input, select, textarea')) return;
            e.preventDefault();
            const next = cur + ((e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1);
            if (next >= 0 && next < idxs.length) { cur = next; renderBigPage(); }
        }
    };
    // Capture-Phase: das Crop-Fenster liegt ganz oben und bekommt die Taste zuerst — sonst schlösse
    // ESC über den modal-manager auch das Fenster darunter (z. B. das Review in „Add to archive").
    document.addEventListener('keydown', onKey, true);
    overlay.querySelector('.crop-modal-close').onclick = close;
    overlay.querySelector('#cropCancel').onclick = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const effectiveRect = (actual) => {
        if (pagesOnly) return null;
        const base = pageBase(actual);
        if (!base) return null;
        const ps = pageSizes[actual];
        const off = offsetFor(actual);
        let x = base.x + off.dx, y = base.y + off.dy;
        if (ps) { x = Math.max(0, Math.min(x, ps.w - base.w)); y = Math.max(0, Math.min(y, ps.h - base.h)); }
        return { x, y, w: base.w, h: base.h };
    };

    // ---- Seiten löschen (nur markieren; entfernt wird erst beim Speichern) ----
    const updateDeleteUi = () => {
        const btn = overlay.querySelector('#cropDelete');
        if (btn) {
            const on = deleted.has(bigActual);
            btn.classList.toggle('is-on', on);
            btn.textContent = on ? '↩ Keep page' : '🗑 Delete page';
            btn.title = on ? 'Undo deletion of this page (Del)' : 'Mark this page for deletion (Del)';
        }
        const info = overlay.querySelector('#cropDelInfo');
        if (info) info.textContent = deleted.size ? `🗑 ${deleted.size} page${deleted.size > 1 ? 's' : ''} will be deleted` : '';
        const apply = overlay.querySelector('#cropApply');
        // Alles löschen ergibt ein leeres PDF — verhindern.
        if (apply && !apply.dataset.saving) apply.disabled = deleted.size > 0 && deleted.size >= idxs.length;
    };

    const toggleDelete = (actual) => {
        if (!canDeletePages || actual < 0) return;
        if (deleted.has(actual)) deleted.delete(actual); else deleted.add(actual);
        const ti = thumbInfo.find(t => t.actual === actual);
        if (ti) paintThumb(ti);
        if (actual === bigActual) paintBig();
        updateDeleteUi();
    };

    const drawFrame = (ctx, viewport, r, cw, ch) => {
        const a = viewport.convertToViewportPoint(r.x, r.y);
        const b = viewport.convertToViewportPoint(r.x + r.w, r.y + r.h);
        const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
        const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
        ctx.fillStyle = 'rgba(20,20,20,0.5)';
        ctx.fillRect(0, 0, cw, y0);
        ctx.fillRect(0, y1, cw, ch - y1);
        ctx.fillRect(0, y0, x0, y1 - y0);
        ctx.fillRect(x1, y0, cw - x1, y1 - y0);
        // Canvas kennt keine CSS-Variablen → Markenfarbe der Instanz aufgeloest lesen
        ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--brand-gold').trim() || '#CC9500';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 1, y0 + 1, (x1 - x0) - 2, (y1 - y0) - 2);
        return { x0, y0, x1, y1 };
    };

    // Rote Markierung „wird gelöscht" über Vorschau/Thumbnail legen.
    const drawDeletedMark = (ctx, cw, ch, big) => {
        ctx.save();
        ctx.fillStyle = 'rgba(220,38,38,.28)';
        ctx.fillRect(0, 0, cw, ch);
        const bh = big ? 34 : 18;
        ctx.fillStyle = 'rgba(185,28,28,.92)';
        ctx.fillRect(0, ch / 2 - bh / 2, cw, bh);
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${big ? 16 : 9}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(big ? '🗑 Page will be deleted' : 'deleted', cw / 2, ch / 2);
        ctx.restore();
    };

    const paintBig = () => {
        if (!bigBase) return;
        const canvas = overlay.querySelector('#cropCanvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bigBase, 0, 0);
        const r = effectiveRect(bigActual);
        if (r) drawFrame(ctx, bigViewport, r, canvas.width, canvas.height);
        if (deleted.has(bigActual)) drawDeletedMark(ctx, canvas.width, canvas.height, true);
        const dimsEl = overlay.querySelector('#cropDims');
        if (dimsEl) dimsEl.textContent = dimStr(r);
        const warnEl = overlay.querySelector('#cropWarn');
        if (warnEl) {
            const base = pageBase(bigActual);
            warnEl.textContent = (fmt !== 'auto' && base && base.fits === false)
                ? `⚠ ${fmt} is larger than the page — it will be clipped`
                : '';
        }
    };

    const paintThumb = (info) => {
        const ctx = info.canvas.getContext('2d');
        ctx.drawImage(info.base, 0, 0);
        const r = effectiveRect(info.actual);
        if (r) drawFrame(ctx, info.viewport, r, info.canvas.width, info.canvas.height);
        const isDel = deleted.has(info.actual);
        if (isDel) drawDeletedMark(ctx, info.canvas.width, info.canvas.height, false);
        info.wrap.classList.toggle('is-deleted', isDel);
        if (info.del) info.del.textContent = isDel ? '↩' : '🗑';
        if (info.lbl) info.lbl.textContent = isDel ? `p. ${info.actual + 1} · deleted` : `p. ${info.actual + 1} · ${dimStr(r)}`;
    };
    const paintAllThumbs = () => thumbInfo.forEach(paintThumb);

    const renderBigPage = async () => {
        const actual = idxs[cur] ?? 0;
        if (bigActual !== actual || !bigBase) {
            const page = await jsDoc.getPage(actual + 1);
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(620 / base.width, 560 / base.height, 2);
            bigViewport = page.getViewport({ scale });
            const off = document.createElement('canvas');
            off.width = Math.ceil(bigViewport.width); off.height = Math.ceil(bigViewport.height);
            const octx = off.getContext('2d');
            octx.fillStyle = '#fff'; octx.fillRect(0, 0, off.width, off.height);
            await page.render({ canvasContext: octx, viewport: bigViewport }).promise;
            bigBase = off; bigActual = actual;
            const canvas = overlay.querySelector('#cropCanvas');
            canvas.width = off.width; canvas.height = off.height;
        }
        paintBig();
        thumbInfo.forEach(t => t.wrap.classList.toggle('is-active', t.actual === actual));
        thumbInfo.find(t => t.actual === actual)?.wrap.scrollIntoView({ block: 'nearest' });
        overlay.querySelector('#cropPageLabel').textContent = `${cur + 1} / ${idxs.length}`;
        updateDeleteUi();
    };

    const buildThumbs = async () => {
        const cont = overlay.querySelector('#cropThumbs');
        cont.innerHTML = '';
        const show = idxs;
        for (let k = 0; k < show.length; k++) {
            const actual = show[k];
            const page = await jsDoc.getPage(actual + 1);
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(132 / base.width, 168 / base.height, 1);
            const vp = page.getViewport({ scale });
            const wrap = document.createElement('div');
            wrap.className = 'crop-thumb';
            const c = document.createElement('canvas');
            c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
            const cctx = c.getContext('2d');
            cctx.fillStyle = '#fff'; cctx.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: cctx, viewport: vp }).promise;
            const baseImg = document.createElement('canvas');
            baseImg.width = c.width; baseImg.height = c.height;
            baseImg.getContext('2d').drawImage(c, 0, 0);
            const lbl = document.createElement('span');
            lbl.className = 'crop-thumb-lbl'; lbl.textContent = `p. ${actual + 1}`;
            wrap.appendChild(c); wrap.appendChild(lbl);
            let del = null;
            // Seiten-Modus: markiert wird per Doppelklick auf das Vorschaubild (rot) — ohne eigenen
            // 🗑-Knopf je Seite. Im Zuschneide-Modus bleibt der Knopf zusaetzlich zum Doppelklick.
            if (canDeletePages) wrap.ondblclick = (e) => { e.preventDefault(); toggleDelete(actual); };
            if (canDeletePages && !pagesOnly) {
                del = document.createElement('button');
                del.type = 'button';
                del.className = 'crop-thumb-del';
                del.textContent = '🗑';
                del.title = 'Delete / keep this page';
                del.onclick = (e) => { e.stopPropagation(); toggleDelete(actual); };
                wrap.appendChild(del);
            }
            wrap.onclick = () => { cur = k; renderBigPage(); };
            cont.appendChild(wrap);
            const info = { actual, canvas: c, base: baseImg, viewport: vp, wrap, lbl, del };
            thumbInfo.push(info);
            paintThumb(info);
        }
    };

    try {
        await Promise.all([loadPdfJs(), loadPdfLib()]);
        const res = await fetch(fullUrl, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('load failed');
        const orig = await res.arrayBuffer();
        jsDoc = await window.pdfjsLib.getDocument({ data: new Uint8Array(orig.slice(0)) }).promise;
        libDoc = await window.PDFLib.PDFDocument.load(orig.slice(0), { ignoreEncryption: true });
        libPages = libDoc.getPages();
        idxs = editPageIndices(pageStart, pageEnd, jsDoc.numPages);
        for (const i of idxs) {
            const page = await jsDoc.getPage(i + 1);
            contentBoxes[i] = await detectContentBox(page);
            const sz = libPages[i] ? libPages[i].getSize() : null;
            pageSizes[i] = sz ? { w: sz.width, h: sz.height } : null;
        }
        for (const i of idxs) {
            const b = contentBoxes[i];
            if (!b) continue;
            if (!unionBox) { unionBox = { ...b }; continue; }
            const x0 = Math.min(unionBox.x, b.x), y0 = Math.min(unionBox.y, b.y);
            const x1 = Math.max(unionBox.x + unionBox.w, b.x + b.w), y1 = Math.max(unionBox.y + unionBox.h, b.y + b.h);
            unionBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        }
        overlay.querySelector('.crop-loading')?.remove();
        await buildThumbs();
        await renderBigPage();
    } catch (err) {
        logger.error('[PdfCropRotate] crop modal load failed:', err);
        notify.error('Could not open crop preview');
        close();
        return;
    }

    const canvas = overlay.querySelector('#cropCanvas');
    let dragging = false, dragStart = null, startOff = null;
    const toCanvasPoint = (e) => {
        const rect = canvas.getBoundingClientRect();
        return {
            px: (e.clientX - rect.left) * (canvas.width / rect.width),
            py: (e.clientY - rect.top) * (canvas.height / rect.height)
        };
    };
    const insideFrame = (px, py) => {
        const r = effectiveRect(bigActual); if (!r) return false;
        const a = bigViewport.convertToViewportPoint(r.x, r.y);
        const b = bigViewport.convertToViewportPoint(r.x + r.w, r.y + r.h);
        return px >= Math.min(a[0], b[0]) && px <= Math.max(a[0], b[0])
            && py >= Math.min(a[1], b[1]) && py <= Math.max(a[1], b[1]);
    };
    canvas.addEventListener('pointermove', (e) => {
        if (!dragging) { canvas.classList.toggle('over-frame', insideFrame(...Object.values(toCanvasPoint(e)))); return; }
        const { px, py } = toCanvasPoint(e);
        const base = pageBase(bigActual);
        const ps = pageSizes[bigActual];
        if (!base || !ps) return;
        // Über den Viewport in PDF-Punkte umrechnen (19.12.2026): der kennt die Seitendrehung (/Rotate). Vorher
        // galt die Rechnung nur für ungedrehte Seiten — bei 180° lief der Rahmen gegen die Maus, bei 90° quer.
        const a0 = bigViewport.convertToPdfPoint(dragStart.px, dragStart.py), a1 = bigViewport.convertToPdfPoint(px, py);
        let dx = startOff.dx + (a1[0] - a0[0]);
        let dy = startOff.dy + (a1[1] - a0[1]);
        dx = Math.max(-base.x, Math.min(dx, ps.w - base.w - base.x));
        dy = Math.max(-base.y, Math.min(dy, ps.h - base.h - base.y));
        offsets[bigActual] = { dx, dy };
        paintBig();
        const ti = thumbInfo.find(t => t.actual === bigActual);
        if (ti) paintThumb(ti);
    });
    canvas.addEventListener('pointerdown', (e) => {
        const { px, py } = toCanvasPoint(e);
        if (!insideFrame(px, py)) return;
        dragging = true; dragStart = { px, py };
        startOff = { ...offsetFor(bigActual) };
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add('dragging');
    });
    const endDrag = () => {
        if (!dragging) return;
        dragging = false; canvas.classList.remove('dragging');
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    overlay.querySelector('#cropFmtSel').onchange = (e) => { fmt = e.target.value; paintBig(); paintAllThumbs(); };
    overlay.querySelector('#cropReset').onclick = () => {
        offsets[bigActual] = { dx: 0, dy: 0 };
        paintBig();
        const ti = thumbInfo.find(t => t.actual === bigActual);
        if (ti) paintThumb(ti);
    };
    const delBtn = overlay.querySelector('#cropDelete');
    if (delBtn) delBtn.onclick = () => toggleDelete(bigActual);
    if (pagesOnly) overlay.querySelector('#cropCanvas').ondblclick = (e) => { e.preventDefault(); toggleDelete(bigActual); };
    overlay.querySelector('#cropPrev').onclick = () => { if (cur > 0) { cur--; renderBigPage(); } };
    overlay.querySelector('#cropNext').onclick = () => { if (cur < idxs.length - 1) { cur++; renderBigPage(); } };

    overlay.querySelector('#cropApply').onclick = async () => {
        const btn = overlay.querySelector('#cropApply');
        if (pagesOnly && !deleted.size) { notify.info('Mark at least one page with 🗑 first.'); return; }
        if (deleted.size >= idxs.length) { notify.error('You cannot delete every page'); return; }
        if (deleted.size && !await confirm({ message: `Delete ${deleted.size} page${deleted.size > 1 ? 's' : ''} permanently from this PDF?`, danger: true })) return;
        btn.dataset.saving = '1';
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
            if (onApplySpec) {
                // Nur Rahmen + Löschliste weitergeben — der Server schneidet zu (siehe Kopfkommentar).
                const crop = {};
                for (const i of idxs) {
                    if (deleted.has(i)) continue;
                    const r = effectiveRect(i);
                    if (r) crop[String(i + 1)] = [r.x, r.y, r.w, r.h];
                }
                const ok = await onApplySpec({ crop, delete: [...deleted].map(i => i + 1).sort((a, b) => a - b) });
                if (ok === false) throw new Error('not applied');
                close();
                return;
            }
            for (const i of idxs) {
                if (deleted.has(i)) continue;                 // Seite fliegt raus — Crop erübrigt sich
                const r = effectiveRect(i);
                if (r && libPages[i]) libPages[i].setCropBox(r.x, r.y, r.w, r.h);
            }
            // Absteigend entfernen, sonst verschieben sich die noch offenen Indizes.
            [...deleted].sort((a, b) => b - a).forEach(i => libDoc.removePage(i));
            const bytes = await libDoc.save();
            await savePdfBytes(worksId, fileName, bytes);
            notify.success(pagesOnly
                ? `${deleted.size} page${deleted.size === 1 ? '' : 's'} deleted & saved`
                : deleted.size
                    ? `Cropped, ${deleted.size} page${deleted.size > 1 ? 's' : ''} deleted & saved`
                    : 'Cropped & saved');
            close();
            onSaved?.();
        } catch (err) {
            logger.error('[PdfCropRotate] crop apply failed:', err);
            notify.error('Could not save crop');
            delete btn.dataset.saving;
            btn.disabled = false; btn.textContent = 'Apply & Save';
        }
    };
}

// CSS für das Crop-Modal (per JS injiziert, damit es überall verfügbar ist — unabhängig davon,
// welche Tab-/Modul-CSS geladen ist; gleiches Muster wie die übrigen dynamischen Modal-Komponenten).
function injectCropCss() {
    if (document.getElementById('pdf-crop-rotate-css')) return;
    const s = document.createElement('style');
    s.id = 'pdf-crop-rotate-css';
    s.textContent = `
        /* Muss über der PDF-Vorschau (.pdfprev-overlay, z 2147483600) liegen — von dort wird
           das Crop-Modal geöffnet, sonst verschwindet es hinter der Partitur-Ansicht. */
        .crop-modal-overlay { position: fixed; inset: 0; z-index: 2147483620; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; padding: 20px; }
        .crop-modal { background: #fff; border-radius: 14px; width: 660px; max-width: 96vw; max-height: 92vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
        .crop-modal-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; background: #4a1e5f; color: #fff; }
        .crop-modal-head h3 { margin: 0; font-size: 1rem; }
        .crop-modal-close { background: rgba(255,255,255,.15); border: none; color: #fff; width: 30px; height: 30px; border-radius: 6px; font-size: 20px; cursor: pointer; }
        .crop-modal-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-bottom: 1px solid #eee; flex-wrap: wrap; }
        .crop-fmt-label { font-size: .82rem; color: #374151; display: inline-flex; align-items: center; gap: 6px; }
        .crop-fmt-label select { padding: 5px 8px; border: 1px solid #d1d5db; border-radius: 7px; font-size: .85rem; }
        .crop-nav { display: inline-flex; align-items: center; gap: 8px; }
        .crop-nav button { width: 30px; height: 28px; border: 1px solid #d1d5db; background: #fff; border-radius: 6px; cursor: pointer; font-size: 1rem; }
        .crop-nav button:hover { background: #f3f4f6; }
        .crop-modal-wide { width: 900px; }
        .crop-reset-btn { padding: 6px 12px; border: 1px solid #d1d5db; background: #fff; border-radius: 7px; cursor: pointer; font-size: .8rem; color: #374151; }
        .crop-reset-btn:hover { background: #f3f4f6; }
        .crop-del-btn { padding: 6px 12px; border: 1px solid #fca5a5; background: #fff; border-radius: 7px; cursor: pointer; font-size: .8rem; color: #b91c1c; white-space: nowrap; }
        .crop-del-btn:hover { background: #fef2f2; }
        .crop-del-btn.is-on { background: #b91c1c; border-color: #b91c1c; color: #fff; }
        .crop-del-info { font-size: .78rem; font-weight: 600; color: #b91c1c; }
        .crop-del-info:empty { display: none; }
        .crop-body { flex: 1; min-height: 0; display: flex; }
        .crop-thumbs { width: 168px; flex-shrink: 0; overflow-y: auto; padding: 12px; background: #f3f4f6; border-right: 1px solid #e5e7eb; display: flex; flex-direction: column; gap: 10px; }
        .crop-thumb { position: relative; cursor: pointer; border: 2px solid transparent; border-radius: 6px; background: #fff; padding: 4px; line-height: 0; transition: border-color .12s; }
        .crop-thumb:hover { border-color: #c4b5d4; }
        .crop-thumb.is-active { border-color: #4a1e5f; }
        .crop-thumb.is-deleted { border-color: #dc2626; background: #fee2e2; }
        .crop-thumb.is-deleted .crop-thumb-lbl { background: rgba(185,28,28,.9); }
        .crop-thumb-del { position: absolute; top: 6px; right: 6px; width: 24px; height: 24px; padding: 0; display: flex; align-items: center; justify-content: center; border: 1px solid #e5e7eb; border-radius: 6px; background: rgba(255,255,255,.92); cursor: pointer; font-size: .75rem; line-height: 1; opacity: 0; transition: opacity .12s; }
        .crop-thumb:hover .crop-thumb-del, .crop-thumb.is-deleted .crop-thumb-del { opacity: 1; }
        .crop-thumb-del:hover { background: #fee2e2; border-color: #fca5a5; }
        .crop-thumb.is-deleted .crop-thumb-del { background: #b91c1c; border-color: #b91c1c; color: #fff; }
        .crop-thumb canvas { width: 100%; height: auto; box-shadow: 0 1px 4px rgba(0,0,0,.15); }
        .crop-thumb-lbl { position: absolute; bottom: 6px; left: 6px; right: 6px; text-align: center; background: rgba(74,30,95,.85); color: #fff; font-size: .62rem; padding: 1px 4px; border-radius: 4px; line-height: 1.4; }
        .crop-dims { font-size: .78rem; font-weight: 600; color: #4a1e5f; margin-left: 6px; white-space: nowrap; }
        .crop-warn { width: 100%; font-size: .8rem; font-weight: 600; color: #b45309; }
        .crop-warn:empty { display: none; }
        .crop-canvas-wrap { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; background: #e9eaee; padding: 14px; overflow: auto; }
        .crop-canvas-wrap canvas { max-width: 100%; max-height: 100%; box-shadow: 0 2px 12px rgba(0,0,0,.25); }
        .crop-canvas-wrap canvas.over-frame { cursor: grab; }
        .crop-canvas-wrap canvas.dragging { cursor: grabbing; }
        .crop-loading { color: #6b7280; font-size: .9rem; }
        .crop-modal-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-top: 1px solid #eee; }
        .crop-hint { font-size: .78rem; color: #6b7280; }
        .crop-foot-btns { display: inline-flex; gap: 10px; }
        .crop-btn-cancel { padding: 8px 16px; border: 1px solid #d1d5db; background: #fff; border-radius: 8px; cursor: pointer; font-weight: 600; color: #374151; }
        .crop-btn-cancel:hover { background: #f3f4f6; }
        .crop-btn-apply { padding: 8px 18px; border: none; background: #16a34a; color: #fff; border-radius: 8px; cursor: pointer; font-weight: 600; }
        .crop-btn-apply:hover { box-shadow: 0 4px 14px rgba(22,163,74,.35); }
        .crop-btn-apply:disabled { opacity: .6; cursor: not-allowed; }
        .rot-grid { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 16px; background: #f3f4f6; display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
        .rot-cell { background: #fff; border: 2px solid transparent; border-radius: 8px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
        .rot-cell.is-turned { border-color: #4a1e5f; }
        .rot-img { height: 160px; display: flex; align-items: center; justify-content: center; overflow: hidden; }
        .rot-img canvas { max-width: 150px; max-height: 150px; box-shadow: 0 1px 4px rgba(0,0,0,.15); transition: transform .15s; }
        .rot-bar { display: flex; align-items: center; justify-content: space-between; font-size: .75rem; color: #374151; }
        .rot-bar button { width: 32px; height: 28px; border: 1px solid #d1d5db; background: #fff; border-radius: 6px; cursor: pointer; font-size: 1rem; }
        .rot-bar button:hover { background: #f3f4f6; }
    `;
    document.head.appendChild(s);
}
