/**
 * /modale/PrintLabel.js
 * Label Printing Modal with modalManager
 */

import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';

// escapeHtml imported from utils.js

export function openPrintLabelModal(composerName, workTitle) {
    // Build label cells (30 positions: odd left, even right)
    let labelCellsHTML = '';
    for (let row = 0; row < 15; row++) {
        const leftPos = (row * 2) + 1;
        const rightPos = (row * 2) + 2;
        labelCellsHTML += `<div class="label-cell" data-position="${leftPos}"><span class="cell-number">${leftPos}</span></div>`;
        labelCellsHTML += `<div class="label-cell" data-position="${rightPos}"><span class="cell-number">${rightPos}</span></div>`;
    }

    const modal = document.createElement('div');
    modal.className = 'modal print-label-modal';
    modal.innerHTML = `
        <div class="print-modal-content">
            <div class="print-modal-header">
                <h2>Print label for "${escapeHtml(workTitle)}"</h2>
                <button class="modal-close-btn">&times;</button>
            </div>
            <div class="print-modal-body">
                <p>Please select the position on the label sheet:</p>
                <div class="label-sheet">${labelCellsHTML}</div>
            </div>
            <div class="print-modal-footer">
                <button class="btn btn-secondary btn-cancel">Cancel</button>
                <button class="btn btn-primary btn-print" disabled>Print</button>
            </div>
        </div>
        <style>
            .print-label-modal .print-modal-content {
                background: white;
                border-radius: 12px;
                max-width: 400px;
                width: 90vw;
                max-height: 90vh;
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }
            .print-label-modal .print-modal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 20px;
                border-bottom: 1px solid #e2e8f0;
            }
            .print-label-modal .print-modal-header h2 {
                margin: 0;
                font-size: 1.1rem;
                color: #1e3a5f;
            }
            .print-label-modal .print-modal-body {
                padding: 20px;
                overflow-y: auto;
            }
            .print-label-modal .print-modal-body p {
                margin: 0 0 12px;
                color: #64748b;
                font-size: 0.9rem;
            }
            .print-label-modal .print-modal-footer {
                display: flex;
                justify-content: flex-end;
                gap: 10px;
                padding: 16px 20px;
                border-top: 1px solid #e2e8f0;
            }
            .print-label-modal .label-sheet {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 4px;
                background: #f1f5f9;
                padding: 8px;
                border-radius: 8px;
                max-height: 400px;
                overflow-y: auto;
            }
            .print-label-modal .label-cell {
                background: white;
                border: 1px solid #e2e8f0;
                border-radius: 4px;
                padding: 8px;
                min-height: 36px;
                cursor: pointer;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                transition: all 0.15s;
            }
            .print-label-modal .label-cell:hover {
                border-color: #3b82f6;
                background: #eff6ff;
            }
            .print-label-modal .label-cell.selected {
                border-color: #3b82f6;
                background: #dbeafe;
            }
            .print-label-modal .cell-number {
                font-size: 12px;
                color: #94a3b8;
                font-weight: 500;
            }
            .print-label-modal .composer-preview {
                font-size: 9px;
                color: #64748b;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 100%;
            }
            .print-label-modal .title-preview {
                font-size: 10px;
                font-weight: 600;
                color: #1e293b;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 100%;
            }
            .print-label-modal .btn {
                padding: 8px 16px;
                border-radius: 6px;
                font-size: 0.9rem;
                cursor: pointer;
                border: none;
            }
            .print-label-modal .btn-secondary {
                background: #f1f5f9;
                color: #475569;
            }
            .print-label-modal .btn-primary {
                background: #3b82f6;
                color: white;
            }
            .print-label-modal .btn-primary:disabled {
                background: #94a3b8;
                cursor: not-allowed;
            }
            .print-label-modal .modal-close-btn {
                background: none;
                border: none;
                font-size: 24px;
                color: #64748b;
                cursor: pointer;
                padding: 0;
                line-height: 1;
            }
        </style>
    `;
    
    document.body.appendChild(modal);
    
    // Use modalManager
    modalManager.open(modal, {
        closeOnBackdrop: true,
        closeOnEsc: true,
        onClose: (el) => el.remove()
    });
    
    const close = () => modalManager.close(modal);
    
    modal.querySelector('.modal-close-btn').onclick = close;
    modal.querySelector('.btn-cancel').onclick = close;
    
    const sheet = modal.querySelector('.label-sheet');
    const printButton = modal.querySelector('.btn-print');
    let selectedPosition = null;

    // Cell selection
    sheet.addEventListener('click', (e) => {
        const cell = e.target.closest('.label-cell');
        if (!cell) return;
        
        // Deselect previous
        const prev = sheet.querySelector('.label-cell.selected');
        if (prev) {
            prev.classList.remove('selected');
            prev.innerHTML = `<span class="cell-number">${prev.dataset.position}</span>`;
        }
        
        // Select new
        cell.classList.add('selected');
        selectedPosition = cell.dataset.position;
        cell.innerHTML = `<span class="composer-preview">${escapeHtml(composerName)}</span><span class="title-preview">${escapeHtml(workTitle)}</span>`;
        printButton.disabled = false;
    });

    // Print handler
    printButton.addEventListener('click', () => {
        if (!selectedPosition) return;

        const safeComposer = escapeHtml(composerName || 'Unknown');
        const safeTitle = escapeHtml(workTitle || 'Untitled');

        const printCSS = `
            @page { size: letter; margin: 0; }
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; font-family: Arial, sans-serif; }
            #print-area { width: 8.5in; height: 11in; position: relative; background: white; }
            .label-on-sheet { position: absolute; }
            .label-content {
                width: 3.44in; height: 0.67in; padding: 0.04in;
                display: flex; flex-direction: column; justify-content: center;
                line-height: 1.1;
            }
            .label-content .composer { font-size: 9pt; color: #666; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .label-content .title { font-size: 11pt; font-weight: bold; color: #000; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            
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

        const printHTML = `
            <div id="print-area">
                <div class="label-on-sheet position-${selectedPosition}">
                    <div class="label-content">
                        <div class="composer">${safeComposer}</div>
                        <div class="title">${safeTitle}</div>
                    </div>
                </div>
            </div>
        `;

        // Print via iframe
        const printFrame = document.createElement('iframe');
        printFrame.style.cssText = 'position:absolute;left:-9999px;width:0;height:0;border:none';
        document.body.appendChild(printFrame);

        const frameDoc = printFrame.contentWindow.document;
        frameDoc.open();
        frameDoc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${printCSS}</style></head><body>${printHTML}</body></html>`);
        frameDoc.close();

        setTimeout(() => {
            printFrame.contentWindow.focus();
            printFrame.contentWindow.print();
            setTimeout(() => document.body.removeChild(printFrame), 1000);
        }, 250);

        close();
    });
}

export default openPrintLabelModal;