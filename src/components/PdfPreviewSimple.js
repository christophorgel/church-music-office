/**
 * /src/components/PdfPreviewSimple.js
 * Lightweight read-only PDF preview — renders the file inline (browser's native
 * PDF viewer) so you can click through the pages. NO annotation tools, no saving.
 *
 * Public API mirrors PdfAnnotator: showForWork(worksId, title) / showForFile(worksId, fileName, title).
 */

import { dataService } from '/src/core/data-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';

function injectStyles() {
    if (document.getElementById('pdfprev-styles')) return;
    const css = document.createElement('style');
    css.id = 'pdfprev-styles';
    css.textContent = `
.pdfprev-overlay { position: fixed; inset: 0; z-index: 2147482000; display: none; align-items: center; justify-content: center; padding: 24px; }
.pdfprev-overlay.modal-active { display: flex; }
.pdfprev-box { display: flex; flex-direction: column; width: 96vw; max-width: 1800px; height: 92vh; max-height: 100%; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,.4); }
.pdfprev-head { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--brand-gold); color: #fff; flex-shrink: 0; }
.pdfprev-title { flex: 1; min-width: 0; font-weight: 700; font-size: 0.92rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pdfprev-open, .pdfprev-close, .pdfprev-tool { flex: 0 0 auto; width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border: none; border-radius: 7px; background: rgba(255,255,255,.16); color: #fff; cursor: pointer; text-decoration: none; font-size: 1rem; }
.pdfprev-open:hover, .pdfprev-close:hover, .pdfprev-tool:hover { background: rgba(255,255,255,.3); }
.pdfprev-tool:disabled { opacity: .5; cursor: default; }
.pdfprev-tool-sep { flex: 0 0 auto; width: 1px; height: 22px; background: rgba(255,255,255,.3); margin: 0 4px; }
.pdfprev-tool.is-wide { width: auto; padding: 0 9px; font-size: .82rem; white-space: nowrap; }
.pdfprev-frame { flex: 1; width: 100%; border: none; background: #525659; }
.pdfprev-empty { flex: 1; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 0.9rem; }
`;
    document.head.appendChild(css);
}

// Bevorzugt die Datei vom Typ „Melodie" (FileTypes=7); sonst die erste PDF; sonst die erste Datei.
const MELODIE_TYPE = '7';
function pickPdf(files, worksId) {
    const wf = files
        .map(f => f.fields || f)
        .filter(f => String(f.WorksID ?? f.worksId ?? '') === String(worksId));
    const isPdf = p => (p || '').toLowerCase().endsWith('.pdf');
    const path  = f => (f.FilePath || f.filePath || f.FileName || '');
    const ftype = f => String(f.FileTypes ?? f.fileTypes ?? '');
    return wf.find(f => ftype(f) === MELODIE_TYPE && isPdf(path(f)))   // Melodie-PDF
        || wf.find(f => ftype(f) === MELODIE_TYPE)                      // Melodie (egal welcher Typ)
        || wf.find(f => isPdf(path(f)))                                 // erste PDF
        || wf[0] || null;
}

export class PdfPreviewSimple {
    constructor() {
        injectStyles();
        this.overlay = null;
    }

    async showForWork(worksId, title = 'Sheet music') {
        if (!worksId) return;
        try {
            const files = await dataService.load('Files');
            const pick = pickPdf(files || [], worksId);
            if (!pick) { notify.info('No PDF found for this work.'); return; }
            const fp = (pick.fields?.FilePath || pick.FilePath || pick.FileName || '');
            await this.showForFile(worksId, fp.split('/').pop(), title);
        } catch (err) {
            logger.error('[PdfPreviewSimple] showForWork failed', err);
            notify.error('Could not open the preview.');
        }
    }

    /**
     * @param {object} [opts]
     * @param {boolean} [opts.tools]  Werkzeug-Leiste (Drehen/Zuschneiden) einblenden + speichern.
     * @param {number}  [opts.pageStart]  Sammelband-Stück: nur dessen Seitenbereich bearbeiten.
     * @param {number}  [opts.pageEnd]
     * @param {Function} [opts.onChanged]  nach Drehen/Zuschneiden/Seiten loeschen (z. B. Vorschau neu laden)
     */
    async showForFile(worksId, fileName, title = 'Sheet music', opts = {}) {
        if (!worksId || !fileName) { notify.info('No PDF found.'); return; }
        const token = authService.getUploadAuthToken?.() || '';
        const url = `/src/server/download.php?worksId=${encodeURIComponent(worksId)}&file=${encodeURIComponent(fileName)}&token=${encodeURIComponent(token)}`;
        this._ctx = { worksId, fileName, url, pageStart: opts.pageStart, pageEnd: opts.pageEnd };
        this._onChanged = typeof opts.onChanged === 'function' ? opts.onChanged : null;
        // Anzeige: leichte Vorschau-Kopie (&preview=1); Drehen/Zuschneiden holen sich das Original selbst
        this._open(`${url}&preview=1`, title, !!opts.tools);
    }

    _open(url, title, tools = false) {
        this._close();
        const toolsHtml = tools ? `
                    <button type="button" class="pdfprev-tool" data-act="rotl" title="Rotate all pages left & save">⟲</button>
                    <button type="button" class="pdfprev-tool" data-act="rotr" title="Rotate all pages right & save">⟳</button>
                    <button type="button" class="pdfprev-tool is-wide" data-act="rotpages" title="Rotate single pages">⟳ Pages</button>
                    <button type="button" class="pdfprev-tool" data-act="crop" title="Crop / trim — with preview">✂️</button>
                    ${Number(this._ctx?.pageStart) > 0 ? '' : '<button type="button" class="pdfprev-tool" data-act="pages" title="Delete pages">🗑</button>'}
                    <span class="pdfprev-tool-sep"></span>` : '';
        const ov = document.createElement('div');
        ov.className = 'pdfprev-overlay';
        ov.innerHTML = `
            <div class="pdfprev-box" role="dialog" aria-modal="true">
                <div class="pdfprev-head">
                    <span class="pdfprev-title">${escapeAttr(title)}</span>
                    ${toolsHtml}
                    <a class="pdfprev-open" href="${escapeAttr(url)}" target="_blank" rel="noopener" title="Open in new tab">↗</a>
                    <button type="button" class="pdfprev-close" title="Close">&times;</button>
                </div>
                <iframe class="pdfprev-frame" src="${escapeAttr(url)}#view=FitH" title="${escapeAttr(title)}"></iframe>
            </div>`;
        document.body.appendChild(ov);
        this.overlay = ov;
        ov.querySelector('.pdfprev-close').onclick = () => this._close();
        if (tools) ov.querySelectorAll('.pdfprev-tool').forEach(b => { b.onclick = () => this._tool(b.dataset.act, ov); });
        // Eigenstaendige Vorschau ueber das ganze Browserfenster — nicht in den Rahmen des Modals darunter
        // zwaengen (anchorToPrevious), sonst lag sie klein und versetzt und folgte keinem Fenster-Resize.
        modalManager.open(ov, { closeOnBackdrop: true, closeOnEsc: true, anchorToPrevious: false, onClose: () => { ov.remove(); if (this.overlay === ov) this.overlay = null; } });
        // modalManager überschreibt die inline-z-index mit einem niedrigen Wert; über das
        // schwebende Tunes-Panel (z 2147483000) heben, damit die Vorschau wirklich oben liegt.
        ov.style.zIndex = '2147483600';
    }

    // Drehen / Zuschneiden — gemeinsame Engine (PdfCropRotate.js) mit den Archiv-Modalen. Bei Sammelband-Stücken
    // (pageStart/pageEnd) werden nur deren Seiten verändert; die ganze Datei wird neu gespeichert.
    async _tool(act, ov) {
        if (!this._ctx) return;
        const { worksId, fileName, pageStart, pageEnd } = this._ctx;
        const { rotatePdfAndSave, openPdfCropModal, openPdfPageRotateModal } = await import('/src/components/PdfCropRotate.js');
        if (act === 'rotpages') {
            openPdfPageRotateModal({ worksId, fileName, pageStart, pageEnd, onSaved: () => { this._reload(); this._onChanged?.(); } });
            return;
        }
        if (act === 'crop' || act === 'pages') {
            openPdfCropModal({ worksId, fileName, pageStart, pageEnd, mode: act === 'pages' ? 'pages' : 'crop',
                onSaved: () => { this._reload(); this._onChanged?.(); } });
            return;
        }
        const btns = ov.querySelectorAll('.pdfprev-tool');
        btns.forEach(b => b.disabled = true);
        const ok = await rotatePdfAndSave({ worksId, fileName, pageStart, pageEnd, delta: act === 'rotl' ? -90 : 90 });
        btns.forEach(b => b.disabled = false);
        if (ok) { this._reload(); this._onChanged?.(); }
    }

    // Vorschau-Iframe neu laden (Cache-Bust), damit die gespeicherte Änderung sichtbar wird.
    _reload() {
        const frame = this.overlay?.querySelector('.pdfprev-frame');
        if (frame && this._ctx) frame.src = `${this._ctx.url}&_ts=${Date.now()}#view=FitH`;
    }

    _close() {
        if (this.overlay) { try { modalManager.close(this.overlay); } catch (_) { /* noop */ } this.overlay.remove(); this.overlay = null; }
    }
}

function escapeAttr(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
