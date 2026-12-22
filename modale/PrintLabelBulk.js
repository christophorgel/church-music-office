/**
 * /modale/PrintLabelBulk.js
 * Bulk Label Printing Modal — multiple works on one Avery sheet (30 cells)
 */

import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml, normalizeText } from '/src/core/utils.js';

const TOTAL_CELLS = 30;
const MAX_PICKER_RESULTS = 100;   // mehr zeigt die Trefferliste nicht an

/**
 * Komponisten einmal indizieren: ID → { display, search }.
 *
 * Vorher suchte jeder Aufruf mit composers.find() linear durch alle ~3.100 Komponisten.
 * In der Trefferliste geschah das pro Werk — bei 22.900 Werken sind das ueber 70 Millionen
 * String-Vergleiche, und zwar bei JEDEM Tastendruck im Suchfeld.
 *
 * `display` ist die Etiketten-Schreibweise („Bach, Johann Sebastian"), `search` die Form
 * mit Leerzeichen statt Komma — sonst faende eine Suche nach „bach johann" nichts mehr.
 */
function buildComposerIndex(composers) {
    const byId = new Map();
    for (const c of composers) {
        const last = c.LastName || '';
        const first = c.FirstName || '';
        byId.set(String(c.ComposerID), {
            display: `${last}${first ? ', ' + first : ''}`.trim(),
            search: `${last} ${first}`.trim(),
        });
    }
    return byId;
}

function buildLabelText(work, composerIndex) {
    return {
        composer: composerIndex.get(String(work.ComposerID))?.display || '',
        title: work.Title || 'Untitled'
    };
}

export function openBulkPrintLabelModal({ works = [], composers = [], categories = [] } = {}) {
    // selections: Map<position(1-30), worksId>
    const selections = new Map();
    let activeCellPosition = null;

    // EINMAL beim Oeffnen vorbereiten — der Werkbestand aendert sich waehrend des Modals nicht.
    // Sortieren und Suchtext-Aufbau liefen frueher bei jedem Tastendruck neu; der
    // localeCompare-Sort ueber 22.900 Werke allein sind rund 340.000 Collator-Vergleiche.
    // Gemessen: 2,8 s pro Anschlag vorher, ~1 ms danach.
    const composerIndex = buildComposerIndex(composers);
    const pickerIndex = [...works]
        .sort((a, b) => String(a.Title || '').localeCompare(String(b.Title || ''), undefined, { sensitivity: 'base' }))
        .map(work => ({
            work,
            id: String(work.WorksID),
            haystack: normalizeText(`${work.Title || ''} ${composerIndex.get(String(work.ComposerID))?.search || ''}`),
        }));

    let labelCellsHTML = '';
    for (let row = 0; row < 15; row++) {
        const leftPos = (row * 2) + 1;
        const rightPos = (row * 2) + 2;
        labelCellsHTML += `<div class="label-cell" data-position="${leftPos}"><span class="cell-number">${leftPos}</span></div>`;
        labelCellsHTML += `<div class="label-cell" data-position="${rightPos}"><span class="cell-number">${rightPos}</span></div>`;
    }

    const modal = document.createElement('div');
    modal.className = 'modal print-label-bulk-modal';
    modal.innerHTML = `
        <div class="bulk-modal-content">
            <div class="bulk-modal-header">
                <h2>Print Labels (Bulk)</h2>
                <button class="modal-close-btn" aria-label="Close">&times;</button>
            </div>
            <div class="bulk-modal-body">
                <p class="bulk-hint">Click an empty cell to select a work. Click a filled cell to clear it again.</p>
                <div class="bulk-status">
                    <span class="bulk-counter"><strong id="bulkCount">0</strong> of ${TOTAL_CELLS} filled</span>
                    <button class="btn-link btn-clear-all" type="button">Clear all</button>
                </div>
                <div class="label-sheet">${labelCellsHTML}</div>
            </div>
            <div class="bulk-modal-footer">
                <button class="btn btn-secondary btn-cancel">Cancel</button>
                <button class="btn btn-primary btn-print" disabled>Print</button>
            </div>
        </div>

        <div class="work-picker" hidden>
            <div class="work-picker-header">
                <span class="work-picker-title">Select work for position <strong id="pickerPos"></strong></span>
                <button class="work-picker-close" aria-label="Cancel">&times;</button>
            </div>
            <input type="text" class="work-picker-search" placeholder="Search by title or composer…" />
            <div class="work-picker-list"></div>
        </div>

        <style>
            .print-label-bulk-modal .bulk-modal-content {
                background: white;
                border-radius: 12px;
                max-width: 520px;
                width: 92vw;
                max-height: 92vh;
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }
            .print-label-bulk-modal .bulk-modal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 20px;
                border-bottom: 1px solid #e2e8f0;
            }
            .print-label-bulk-modal .bulk-modal-header h2 {
                margin: 0;
                font-size: 1.1rem;
                color: #1e3a5f;
            }
            .print-label-bulk-modal .bulk-modal-body {
                padding: 16px 20px;
                overflow-y: auto;
            }
            .print-label-bulk-modal .bulk-hint {
                margin: 0 0 10px;
                color: #64748b;
                font-size: 0.85rem;
                line-height: 1.4;
            }
            .print-label-bulk-modal .bulk-status {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin: 0 0 10px;
                font-size: 0.85rem;
                color: #475569;
            }
            .print-label-bulk-modal .btn-clear-all {
                background: none;
                border: none;
                color: #3b82f6;
                cursor: pointer;
                font-size: 0.85rem;
                padding: 0;
            }
            .print-label-bulk-modal .btn-clear-all:hover {
                text-decoration: underline;
            }
            .print-label-bulk-modal .label-sheet {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 4px;
                background: #f1f5f9;
                padding: 8px;
                border-radius: 8px;
            }
            .print-label-bulk-modal .label-cell {
                background: white;
                border: 1px solid #e2e8f0;
                border-radius: 4px;
                padding: 6px 8px;
                min-height: 42px;
                cursor: pointer;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                transition: all 0.15s;
                position: relative;
            }
            .print-label-bulk-modal .label-cell:hover {
                border-color: #3b82f6;
                background: #eff6ff;
            }
            .print-label-bulk-modal .label-cell.filled {
                border-color: #3b82f6;
                background: #dbeafe;
            }
            .print-label-bulk-modal .label-cell.filled:hover {
                background: #fee2e2;
                border-color: #f87171;
            }
            .print-label-bulk-modal .label-cell.filled:hover::after {
                content: '× entfernen';
                position: absolute;
                top: 2px;
                right: 4px;
                font-size: 9px;
                color: #dc2626;
                font-weight: 600;
            }
            .print-label-bulk-modal .cell-number {
                font-size: 11px;
                color: #94a3b8;
                font-weight: 500;
            }
            .print-label-bulk-modal .label-cell.filled .cell-number {
                position: absolute;
                top: 2px;
                left: 4px;
                font-size: 9px;
                color: #1e3a8a;
            }
            .print-label-bulk-modal .composer-preview {
                font-size: 9px;
                color: #475569;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 100%;
                text-align: center;
            }
            .print-label-bulk-modal .title-preview {
                font-size: 10px;
                font-weight: 600;
                color: #1e293b;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 100%;
                text-align: center;
            }
            .print-label-bulk-modal .bulk-modal-footer {
                display: flex;
                justify-content: flex-end;
                gap: 10px;
                padding: 14px 20px;
                border-top: 1px solid #e2e8f0;
            }
            .print-label-bulk-modal .btn {
                padding: 8px 16px;
                border-radius: 6px;
                font-size: 0.9rem;
                cursor: pointer;
                border: none;
            }
            .print-label-bulk-modal .btn-secondary {
                background: #f1f5f9;
                color: #475569;
            }
            .print-label-bulk-modal .btn-primary {
                background: #3b82f6;
                color: white;
            }
            .print-label-bulk-modal .btn-primary:disabled {
                background: #94a3b8;
                cursor: not-allowed;
            }
            .print-label-bulk-modal .modal-close-btn {
                background: none;
                border: none;
                font-size: 24px;
                color: #64748b;
                cursor: pointer;
                padding: 0;
                line-height: 1;
            }

            .print-label-bulk-modal .work-picker {
                position: fixed;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                background: white;
                border-radius: 10px;
                box-shadow: 0 20px 60px rgba(0,0,0,0.35);
                width: min(420px, 92vw);
                max-height: 70vh;
                display: flex;
                flex-direction: column;
                overflow: hidden;
                z-index: 10001;
            }
            .print-label-bulk-modal .work-picker[hidden] {
                display: none;
            }
            .print-label-bulk-modal .work-picker-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 12px 16px;
                border-bottom: 1px solid #e2e8f0;
                font-size: 0.95rem;
                color: #1e3a5f;
            }
            .print-label-bulk-modal .work-picker-close {
                background: none;
                border: none;
                font-size: 22px;
                color: #64748b;
                cursor: pointer;
                line-height: 1;
            }
            .print-label-bulk-modal .work-picker-search {
                margin: 12px 16px;
                padding: 8px 12px;
                border: 1px solid #cbd5e1;
                border-radius: 6px;
                font-size: 0.9rem;
                outline: none;
            }
            .print-label-bulk-modal .work-picker-search:focus {
                border-color: #3b82f6;
            }
            .print-label-bulk-modal .work-picker-list {
                overflow-y: auto;
                padding: 0 8px 8px;
            }
            .print-label-bulk-modal .picker-item {
                padding: 8px 10px;
                border-radius: 6px;
                cursor: pointer;
                font-size: 0.85rem;
            }
            .print-label-bulk-modal .picker-item:hover {
                background: #eff6ff;
            }
            .print-label-bulk-modal .picker-item .picker-title {
                font-weight: 600;
                color: #1e293b;
            }
            .print-label-bulk-modal .picker-item .picker-composer {
                color: #64748b;
                font-size: 0.78rem;
                margin-top: 1px;
            }
            .print-label-bulk-modal .picker-empty {
                padding: 16px;
                text-align: center;
                color: #94a3b8;
                font-size: 0.85rem;
            }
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
    const printButton = modal.querySelector('.btn-print');
    const counter = modal.querySelector('#bulkCount');
    const picker = modal.querySelector('.work-picker');
    const pickerPos = modal.querySelector('#pickerPos');
    const pickerSearch = modal.querySelector('.work-picker-search');
    const pickerList = modal.querySelector('.work-picker-list');

    modal.querySelector('.modal-close-btn').onclick = close;
    modal.querySelector('.btn-cancel').onclick = close;

    function renderCell(position) {
        const cell = sheet.querySelector(`.label-cell[data-position="${position}"]`);
        if (!cell) return;
        const worksId = selections.get(position);
        if (worksId) {
            const work = works.find(w => String(w.WorksID) === String(worksId));
            if (work) {
                const { composer, title } = buildLabelText(work, composerIndex);
                cell.classList.add('filled');
                cell.innerHTML = `
                    <span class="cell-number">${position}</span>
                    <span class="composer-preview">${escapeHtml(composer)}</span>
                    <span class="title-preview">${escapeHtml(title)}</span>
                `;
                return;
            }
        }
        cell.classList.remove('filled');
        cell.innerHTML = `<span class="cell-number">${position}</span>`;
    }

    function updateCounter() {
        counter.textContent = String(selections.size);
        printButton.disabled = selections.size === 0;
    }

    function closePicker() {
        picker.hidden = true;
        activeCellPosition = null;
        pickerSearch.value = '';
    }

    function renderPickerList(query = '') {
        const usedIds = new Set([...selections.values()].map(String));
        const q = normalizeText(query);

        // Der Index ist schon sortiert und traegt den Suchtext fertig bei sich — hier bleibt
        // ein Durchlauf, der beim 100. Treffer abbricht (mehr zeigt die Liste ohnehin nicht).
        const matches = [];
        for (const entry of pickerIndex) {
            if (usedIds.has(entry.id)) continue;
            if (q && !entry.haystack.includes(q)) continue;
            matches.push(entry.work);
            if (matches.length === MAX_PICKER_RESULTS) break;
        }

        if (matches.length === 0) {
            pickerList.innerHTML = `<div class="picker-empty">${q ? 'No matches' : 'All works already used'}</div>`;
            return;
        }

        pickerList.innerHTML = matches.map(work => {
            const { composer, title } = buildLabelText(work, composerIndex);
            return `
                <div class="picker-item" data-id="${escapeHtml(String(work.WorksID))}">
                    <div class="picker-title">${escapeHtml(title)}</div>
                    ${composer ? `<div class="picker-composer">${escapeHtml(composer)}</div>` : ''}
                </div>
            `;
        }).join('');
    }

    function openPicker(position) {
        activeCellPosition = position;
        pickerPos.textContent = position;
        renderPickerList('');
        picker.hidden = false;
        setTimeout(() => pickerSearch.focus(), 50);
    }

    sheet.addEventListener('click', (e) => {
        const cell = e.target.closest('.label-cell');
        if (!cell) return;
        const pos = parseInt(cell.dataset.position, 10);
        if (selections.has(pos)) {
            selections.delete(pos);
            renderCell(pos);
            updateCounter();
        } else {
            openPicker(pos);
        }
    });

    pickerSearch.addEventListener('input', () => {
        renderPickerList(pickerSearch.value);
    });

    pickerSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            const first = pickerList.querySelector('.picker-item');
            if (first) first.click();
        }
    });

    // Capture-phase ESC handler: if picker is open, swallow ESC before
    // modalManager (closeOnEsc) sees it — only close the picker.
    const escCapture = (e) => {
        if (e.key !== 'Escape') return;
        if (picker.hidden) return;
        e.stopPropagation();
        e.stopImmediatePropagation();
        e.preventDefault();
        closePicker();
    };
    document.addEventListener('keydown', escCapture, true);

    // Cleanup the document-level listener when the modal closes
    const origRemove = modal.remove.bind(modal);
    modal.remove = () => {
        document.removeEventListener('keydown', escCapture, true);
        origRemove();
    };

    pickerList.addEventListener('click', (e) => {
        const item = e.target.closest('.picker-item');
        if (!item) return;
        const id = item.dataset.id;
        if (!id || activeCellPosition == null) return;
        selections.set(activeCellPosition, id);
        renderCell(activeCellPosition);
        updateCounter();
        closePicker();
    });

    modal.querySelector('.work-picker-close').onclick = closePicker;

    modal.querySelector('.btn-clear-all').addEventListener('click', () => {
        if (selections.size === 0) return;
        const positions = [...selections.keys()];
        selections.clear();
        positions.forEach(renderCell);
        updateCounter();
    });

    printButton.addEventListener('click', () => {
        if (selections.size === 0) return;

        const printCSS = `
            @page { size: letter; margin: 0; }
            @media print {
                html, body {
                    width: 8.5in;
                    height: 11in;
                    margin: 0 !important;
                    padding: 0 !important;
                    overflow: hidden;
                }
            }
            * { box-sizing: border-box; }
            html, body { margin: 0; padding: 0; font-family: Arial, sans-serif; }
            #print-area { width: 8.5in; height: 11in; position: relative; background: white; overflow: hidden; }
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

        const labelsHTML = [...selections.entries()].map(([pos, worksId]) => {
            const work = works.find(w => String(w.WorksID) === String(worksId));
            if (!work) return '';
            const { composer, title } = buildLabelText(work, composerIndex);
            return `<div class="label-on-sheet position-${pos}"><div class="label-content"><div class="composer">${escapeHtml(composer || 'Unknown')}</div><div class="title">${escapeHtml(title || 'Untitled')}</div></div></div>`;
        }).join('');

        const printHTML = `<div id="print-area">${labelsHTML}</div>`;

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

export default openBulkPrintLabelModal;
