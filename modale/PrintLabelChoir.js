/**
 * /modale/PrintLabelChoir.js
 * Choir member labels — Namen der Chormitglieder auf den Etikettenbogen (30 Zellen).
 *
 * Gleiche Bogen-Geometrie wie /modale/PrintLabelBulk.js (2 Spalten x 15 Reihen, Letter).
 * Pro Label: Name gross + fett, dahinter ein Pfeil nach unten.
 *
 * Namen werden ab der gewaehlten Startposition fortlaufend eingefuegt (angebrochene
 * Boegen); passen nicht alle Namen auf einen Bogen, entstehen weitere Seiten.
 */

import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';

const TOTAL_CELLS = 30;
const ARROW = '↓';   // ↓

/**
 * Verteilt die Namen auf Bogen-Seiten. Seite 1 beginnt bei startPos,
 * jede Folgeseite wieder bei Position 1.
 * @returns {Array<Map<number,string>>}  je Seite: Position (1-30) → Name
 */
function paginate(names, startPos) {
    const pages = [];
    let page = new Map();
    let pos = Math.min(Math.max(1, Number(startPos) || 1), TOTAL_CELLS);
    for (const name of names) {
        page.set(pos, name);
        pos++;
        if (pos > TOTAL_CELLS) { pages.push(page); page = new Map(); pos = 1; }
    }
    if (page.size) pages.push(page);
    return pages.length ? pages : [new Map()];
}

// Lange Namen kleiner setzen, damit sie in die Zelle (3.44in) passen.
function fontSizeFor(name) {
    const len = (name || '').length;
    if (len <= 15) return 22;
    if (len <= 20) return 18;
    if (len <= 26) return 15;
    return 12;
}

/**
 * @param {object}   opts
 * @param {string}   opts.choirName  Anzeigename im Modal-Header
 * @param {string[]} opts.names      Namen in Druckreihenfolge
 */
export function openChoirLabelModal({ choirName = '', names = [] } = {}) {
    const list = (names || []).map(n => String(n || '').trim()).filter(Boolean);
    if (!list.length) return;

    let startPos = 1;
    let pageIndex = 0;
    let pages = paginate(list, startPos);

    let labelCellsHTML = '';
    for (let row = 0; row < 15; row++) {
        const leftPos = (row * 2) + 1;
        const rightPos = (row * 2) + 2;
        labelCellsHTML += `<div class="label-cell" data-position="${leftPos}"><span class="cell-number">${leftPos}</span></div>`;
        labelCellsHTML += `<div class="label-cell" data-position="${rightPos}"><span class="cell-number">${rightPos}</span></div>`;
    }

    const startOptions = Array.from({ length: TOTAL_CELLS }, (_, i) =>
        `<option value="${i + 1}">${i + 1}</option>`).join('');

    const modal = document.createElement('div');
    modal.className = 'modal print-label-choir-modal';
    modal.innerHTML = `
        <div class="clm-content">
            <div class="clm-header">
                <h2>Print Labels${choirName ? ': ' + escapeHtml(choirName) : ''}</h2>
                <button class="modal-close-btn" aria-label="Close">&times;</button>
            </div>
            <div class="clm-body">
                <p class="clm-hint">The names are already filled in. For a partially used sheet, choose the starting position.</p>
                <div class="clm-status">
                    <span><strong id="clmCount">${list.length}</strong> names · <strong id="clmSheets">1</strong> sheet(s)</span>
                    <label class="clm-start">Start at position
                        <select id="clmStart">${startOptions}</select>
                    </label>
                </div>
                <div class="clm-pager" hidden>
                    <button type="button" class="btn-link" id="clmPrev">&lsaquo; back</button>
                    <span>Sheet <strong id="clmPageNo">1</strong> of <strong id="clmPageTotal">1</strong></span>
                    <button type="button" class="btn-link" id="clmNext">next &rsaquo;</button>
                </div>
                <div class="label-sheet">${labelCellsHTML}</div>
            </div>
            <div class="clm-footer">
                <button class="btn btn-secondary btn-cancel">Cancel</button>
                <button class="btn btn-primary btn-print">Print</button>
            </div>
        </div>

        <style>
            .print-label-choir-modal .clm-content {
                background: white;
                border-radius: 12px;
                max-width: 520px;
                width: 92vw;
                max-height: 92vh;
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }
            .print-label-choir-modal .clm-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 20px;
                border-bottom: 1px solid #e2e8f0;
            }
            .print-label-choir-modal .clm-header h2 {
                margin: 0;
                font-size: 1.1rem;
                color: #1e3a5f;
            }
            .print-label-choir-modal .modal-close-btn {
                background: none; border: none; font-size: 24px;
                color: #64748b; cursor: pointer; padding: 0; line-height: 1;
            }
            .print-label-choir-modal .clm-body { padding: 16px 20px; overflow-y: auto; }
            .print-label-choir-modal .clm-hint {
                margin: 0 0 10px; color: #64748b; font-size: 0.85rem; line-height: 1.4;
            }
            .print-label-choir-modal .clm-status {
                display: flex; align-items: center; justify-content: space-between;
                gap: 12px; margin: 0 0 10px; font-size: 0.85rem; color: #475569;
            }
            .print-label-choir-modal .clm-start {
                display: flex; align-items: center; gap: 6px;
            }
            .print-label-choir-modal .clm-start select {
                padding: 3px 6px; border: 1px solid #cbd5e1; border-radius: 5px;
                font-size: 0.85rem; background: white; color: #1e293b;
            }
            .print-label-choir-modal .clm-pager {
                display: flex; align-items: center; justify-content: center;
                gap: 14px; margin: 0 0 10px; font-size: 0.85rem; color: #475569;
            }
            .print-label-choir-modal .btn-link {
                background: none; border: none; color: #3b82f6;
                cursor: pointer; font-size: 0.85rem; padding: 0;
            }
            .print-label-choir-modal .btn-link:disabled { color: #cbd5e1; cursor: default; }
            .print-label-choir-modal .btn-link:not(:disabled):hover { text-decoration: underline; }
            .print-label-choir-modal .label-sheet {
                display: grid; grid-template-columns: 1fr 1fr; gap: 4px;
                background: #f1f5f9; padding: 8px; border-radius: 8px;
            }
            .print-label-choir-modal .label-cell {
                background: white; border: 1px solid #e2e8f0; border-radius: 4px;
                padding: 6px 8px; min-height: 42px;
                display: flex; align-items: center; justify-content: center;
                position: relative;
            }
            .print-label-choir-modal .label-cell.filled {
                border-color: #3b82f6; background: #dbeafe;
            }
            .print-label-choir-modal .cell-number {
                font-size: 11px; color: #94a3b8; font-weight: 500;
            }
            .print-label-choir-modal .label-cell.filled .cell-number {
                position: absolute; top: 2px; left: 4px; font-size: 9px; color: #1e3a8a;
            }
            .print-label-choir-modal .name-preview {
                font-size: 11px; font-weight: 700; color: #0f172a;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                max-width: 100%; text-align: center;
            }
            .print-label-choir-modal .name-preview .arrow { margin-left: 6px; }
            .print-label-choir-modal .clm-footer {
                display: flex; justify-content: flex-end; gap: 10px;
                padding: 14px 20px; border-top: 1px solid #e2e8f0;
            }
            .print-label-choir-modal .btn {
                padding: 8px 16px; border-radius: 6px; font-size: 0.9rem;
                cursor: pointer; border: none;
            }
            .print-label-choir-modal .btn-secondary { background: #f1f5f9; color: #475569; }
            .print-label-choir-modal .btn-primary { background: #3b82f6; color: white; }
        </style>
    `;

    document.body.appendChild(modal);

    modalManager.open(modal, {
        closeOnBackdrop: true,
        closeOnEsc: true,
        onClose: (el) => el.remove()
    });

    const close = () => modalManager.close(modal);
    const sheet = modal.querySelector('.label-sheet');
    const startSel = modal.querySelector('#clmStart');
    const sheetsEl = modal.querySelector('#clmSheets');
    const pager = modal.querySelector('.clm-pager');
    const pageNoEl = modal.querySelector('#clmPageNo');
    const pageTotalEl = modal.querySelector('#clmPageTotal');
    const prevBtn = modal.querySelector('#clmPrev');
    const nextBtn = modal.querySelector('#clmNext');

    modal.querySelector('.modal-close-btn').onclick = close;
    modal.querySelector('.btn-cancel').onclick = close;

    function renderSheet() {
        const page = pages[pageIndex] || new Map();
        for (let pos = 1; pos <= TOTAL_CELLS; pos++) {
            const cell = sheet.querySelector(`.label-cell[data-position="${pos}"]`);
            if (!cell) continue;
            const name = page.get(pos);
            if (name) {
                cell.classList.add('filled');
                cell.innerHTML = `<span class="cell-number">${pos}</span>` +
                    `<span class="name-preview">${escapeHtml(name)}<span class="arrow">${ARROW}</span></span>`;
            } else {
                cell.classList.remove('filled');
                cell.innerHTML = `<span class="cell-number">${pos}</span>`;
            }
        }
        sheetsEl.textContent = String(pages.length);
        pageNoEl.textContent = String(pageIndex + 1);
        pageTotalEl.textContent = String(pages.length);
        pager.hidden = pages.length < 2;
        prevBtn.disabled = pageIndex === 0;
        nextBtn.disabled = pageIndex >= pages.length - 1;
    }

    startSel.addEventListener('change', () => {
        startPos = Number(startSel.value) || 1;
        pages = paginate(list, startPos);
        pageIndex = 0;
        renderSheet();
    });

    prevBtn.addEventListener('click', () => {
        if (pageIndex > 0) { pageIndex--; renderSheet(); }
    });
    nextBtn.addEventListener('click', () => {
        if (pageIndex < pages.length - 1) { pageIndex++; renderSheet(); }
    });

    modal.querySelector('.btn-print').addEventListener('click', () => {
        // Bogen-Geometrie identisch zu PrintLabelBulk.js (Letter, 2 x 15).
        const printCSS = `
            @page { size: letter; margin: 0; }
            @media print {
                html, body { width: 8.5in; margin: 0 !important; padding: 0 !important; }
            }
            * { box-sizing: border-box; }
            html, body { margin: 0; padding: 0; font-family: Arial, sans-serif; }
            .print-sheet { width: 8.5in; height: 11in; position: relative; background: white; overflow: hidden; }
            .print-sheet + .print-sheet { page-break-before: always; break-before: page; }
            .label-on-sheet { position: absolute; }
            .label-content {
                width: 3.44in; height: 0.67in; padding: 0.04in;
                display: flex; align-items: center; justify-content: center;
                line-height: 1.05;
            }
            .label-content .name {
                font-weight: bold; color: #000; white-space: nowrap;
                overflow: hidden; text-overflow: ellipsis;
            }
            .label-content .arrow { margin-left: 0.12in; font-weight: bold; }

            /* Left column positions */
            .position-1  { top: 0.50in; left: 0.53in; }
            .position-3  { top: 1.17in; left: 0.53in; }
            .position-5  { top: 1.84in; left: 0.53in; }
            .position-7  { top: 2.51in; left: 0.53in; }
            .position-9  { top: 3.18in; left: 0.53in; }
            .position-11 { top: 3.85in; left: 0.53in; }
            .position-13 { top: 4.52in; left: 0.53in; }
            .position-15 { top: 5.19in; left: 0.53in; }
            .position-17 { top: 5.86in; left: 0.53in; }
            .position-19 { top: 6.53in; left: 0.53in; }
            .position-21 { top: 7.20in; left: 0.53in; }
            .position-23 { top: 7.87in; left: 0.53in; }
            .position-25 { top: 8.54in; left: 0.53in; }
            .position-27 { top: 9.21in; left: 0.53in; }
            .position-29 { top: 9.88in; left: 0.53in; }

            /* Right column positions */
            .position-2  { top: 0.50in; left: 4.53in; }
            .position-4  { top: 1.17in; left: 4.53in; }
            .position-6  { top: 1.84in; left: 4.53in; }
            .position-8  { top: 2.51in; left: 4.53in; }
            .position-10 { top: 3.18in; left: 4.53in; }
            .position-12 { top: 3.85in; left: 4.53in; }
            .position-14 { top: 4.52in; left: 4.53in; }
            .position-16 { top: 5.19in; left: 4.53in; }
            .position-18 { top: 5.86in; left: 4.53in; }
            .position-20 { top: 6.53in; left: 4.53in; }
            .position-22 { top: 7.20in; left: 4.53in; }
            .position-24 { top: 7.87in; left: 4.53in; }
            .position-26 { top: 8.54in; left: 4.53in; }
            .position-28 { top: 9.21in; left: 4.53in; }
            .position-30 { top: 9.88in; left: 4.53in; }
        `;

        const sheetsHTML = pages.map(page => {
            const labels = [...page.entries()].map(([pos, name]) => {
                const fs = fontSizeFor(name);
                return `<div class="label-on-sheet position-${pos}"><div class="label-content" style="font-size:${fs}pt">` +
                       `<span class="name">${escapeHtml(name)}</span><span class="arrow">${ARROW}</span>` +
                       `</div></div>`;
            }).join('');
            return `<div class="print-sheet">${labels}</div>`;
        }).join('');

        const printFrame = document.createElement('iframe');
        printFrame.style.cssText = 'position:absolute;left:-9999px;width:0;height:0;border:none';
        document.body.appendChild(printFrame);

        const frameDoc = printFrame.contentWindow.document;
        frameDoc.open();
        frameDoc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${printCSS}</style></head><body>${sheetsHTML}</body></html>`);
        frameDoc.close();

        setTimeout(() => {
            printFrame.contentWindow.focus();
            printFrame.contentWindow.print();
            setTimeout(() => document.body.removeChild(printFrame), 1000);
        }, 250);

        close();
    });

    renderSheet();
}

export default openChoirLabelModal;
