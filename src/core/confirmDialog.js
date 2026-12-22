/**
 * /src/core/confirmDialog.js
 * Centralized Confirmation Dialog System
 *
 * Replaces native confirm() with a styled, consistent dialog.
 * Matches the app's dark theme design.
 *
 * Usage:
 *   import { confirm } from '/src/core/confirmDialog.js';
 *
 *   // Simple usage
 *   if (await confirm('Delete this item?')) { ... }
 *
 *   // With options
 *   if (await confirm({
 *     title: 'Delete Item',
 *     message: 'Are you sure you want to delete this?',
 *     confirmText: 'Delete',
 *     danger: true
 *   })) { ... }
 */

let dialogElement = null;
let resolvePromise = null;
let stylesInjected = false;

// ============================================================
// STYLES
// ============================================================

function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;

    const style = document.createElement('style');
    style.id = 'confirm-dialog-styles';
    style.textContent = `
        .confirm-dialog-backdrop:not([open]) {
            display: none;
        }

        .confirm-dialog-backdrop[open] {
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            width: 100%;
            height: 100%;
            max-width: none;
            max-height: none;
            padding: 0;
            margin: 0;
            border: none;
            background: rgba(15, 23, 42, 0.45);
            backdrop-filter: blur(2px);
            z-index: 10000;
            display: flex;
            align-items: center;
            justify-content: center;
            opacity: 0;
            transition: opacity 0.15s ease;
        }

        .confirm-dialog-backdrop::backdrop {
            background: transparent;
        }

        .confirm-dialog-backdrop.show {
            opacity: 1;
        }

        .confirm-dialog {
            background: #ffffff;
            border: 1px solid rgba(0,0,0,0.08);
            border-radius: 12px;
            box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
            max-width: 400px;
            width: calc(100% - 32px);
            transform: scale(0.95);
            transition: transform 0.15s ease;
            /* Langer Meldungstext darf die Box nicht über den Viewport schieben —
               Titel und Buttons bleiben stehen, nur der Text scrollt. */
            max-height: calc(100vh - 32px);
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }

        .confirm-dialog-header,
        .confirm-dialog-footer {
            flex: 0 0 auto;
        }

        .confirm-dialog-backdrop.show .confirm-dialog {
            transform: scale(1);
        }

        .confirm-dialog-header {
            padding: 16px 20px 12px;
            border-bottom: 1px solid rgba(0,0,0,0.06);
        }

        .confirm-dialog-title {
            margin: 0;
            font-size: 1.1rem;
            font-weight: 600;
            color: #1e3a5f;
        }

        .confirm-dialog-body {
            padding: 16px 20px;
            flex: 1 1 auto;
            min-height: 0;
            overflow-y: auto;
        }

        .confirm-dialog-message {
            margin: 0;
            font-size: 0.95rem;
            color: #475569;
            line-height: 1.5;
        }

        .confirm-dialog-details {
            margin-top: 12px;
            padding: 10px 12px;
            background: #f7f7fa;
            border-radius: 6px;
            font-size: 0.85rem;
            color: #64748b;
        }

        .confirm-dialog-footer {
            display: flex;
            justify-content: flex-end;
            gap: 10px;
            padding: 12px 20px 16px;
        }

        .confirm-dialog-btn {
            padding: 8px 18px;
            border-radius: 6px;
            font-size: 0.9rem;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.15s ease;
            border: none;
        }

        .confirm-dialog-btn-cancel {
            background: #f1f5f9;
            color: #475569;
        }

        .confirm-dialog-btn-cancel:hover {
            background: #e5e7eb;
        }

        .confirm-dialog-btn-confirm {
            background: var(--brand-gold);
            color: white;
        }

        .confirm-dialog-btn-confirm:hover {
            background: var(--brand-dark);
        }

        .confirm-dialog-btn-confirm.danger {
            background: #dc2626;
        }

        .confirm-dialog-btn-confirm.danger:hover {
            background: #b91c1c;
        }

        /* Focus styles */
        .confirm-dialog-btn:focus {
            outline: none;
            box-shadow: 0 0 0 3px rgb(var(--brand-rgb) / 0.4);
        }

        .confirm-dialog-btn-confirm.danger:focus {
            box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.5);
        }
    `;
    document.head.appendChild(style);
}

// ============================================================
// DIALOG CREATION
// ============================================================

function ensureDialogExists() {
    if (dialogElement) return dialogElement;

    injectStyles();

    dialogElement = document.createElement('dialog');
    dialogElement.className = 'confirm-dialog-backdrop';
    dialogElement.innerHTML = `
        <div class="confirm-dialog" role="alertdialog">
            <div class="confirm-dialog-header">
                <h3 class="confirm-dialog-title"></h3>
            </div>
            <div class="confirm-dialog-body">
                <p class="confirm-dialog-message"></p>
                <div class="confirm-dialog-details" style="display: none;"></div>
            </div>
            <div class="confirm-dialog-footer">
                <button type="button" class="confirm-dialog-btn confirm-dialog-btn-cancel">Cancel</button>
                <button type="button" class="confirm-dialog-btn confirm-dialog-btn-confirm">Confirm</button>
            </div>
        </div>
    `;

    // Event handlers
    const cancelBtn = dialogElement.querySelector('.confirm-dialog-btn-cancel');
    const confirmBtn = dialogElement.querySelector('.confirm-dialog-btn-confirm');

    cancelBtn.onclick = () => closeDialog(false);
    confirmBtn.onclick = () => closeDialog(true);

    // Backdrop click closes
    dialogElement.onclick = (e) => {
        if (e.target === dialogElement) closeDialog(false);
    };

    // Prevent default ESC (we handle it ourselves)
    dialogElement.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeDialog(false);
    });

    // ESC key closes
    document.addEventListener('keydown', handleKeydown);

    document.body.appendChild(dialogElement);
    return dialogElement;
}

function handleKeydown(e) {
    if (!dialogElement?.open) return;

    if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog(false);
    } else if (e.key === 'Enter') {
        e.preventDefault();
        closeDialog(true);
    }
}

// ============================================================
// OPEN / CLOSE
// ============================================================

function openDialog(options) {
    const dialog = ensureDialogExists();

    const titleEl = dialog.querySelector('.confirm-dialog-title');
    const messageEl = dialog.querySelector('.confirm-dialog-message');
    const detailsEl = dialog.querySelector('.confirm-dialog-details');
    const cancelBtn = dialog.querySelector('.confirm-dialog-btn-cancel');
    const confirmBtn = dialog.querySelector('.confirm-dialog-btn-confirm');

    // Set content
    titleEl.textContent = options.title || 'Confirm';
    if (options.html) {
        messageEl.innerHTML = options.message || 'Are you sure?';
    } else {
        messageEl.textContent = options.message || 'Are you sure?';
    }

    if (options.details) {
        detailsEl.textContent = options.details;
        detailsEl.style.display = 'block';
    } else {
        detailsEl.style.display = 'none';
    }

    // Set button text
    cancelBtn.textContent = options.cancelText || 'Cancel';
    confirmBtn.textContent = options.confirmText || 'Confirm';

    // Danger mode (red button)
    if (options.danger) {
        confirmBtn.classList.add('danger');
    } else {
        confirmBtn.classList.remove('danger');
    }

    // Show dialog via showModal() so it stacks above other <dialog> elements
    // Alte Ausrichtung (frühere Versionen des modal-managers) vom wiederverwendeten Element entfernen
    for (const k of ['position', 'top', 'left', 'right', 'bottom', 'width', 'height', 'transform']) dialog.style.removeProperty(k);
    delete dialog.dataset.mmStacked;
    if (!dialog.open) dialog.showModal();
    // Rueckfragen liegen IMMER ganz oben. showModal() laeuft ueber den modal-manager, und
    // der setzt einen Inline-z-index (1000 + Stapeltiefe) — damit landete die Frage hinter
    // Modul-Overlays mit hohem z-index (Stueck-Editor: 9000, Delete pages: 10000)
    // und der aufrufende Code wartete auf eine unsichtbare Antwort.
    dialog.style.zIndex = '2147483646';

    // Trigger animation
    requestAnimationFrame(() => {
        dialog.classList.add('show');
        confirmBtn.focus();
    });
}

function closeDialog(result) {
    if (!dialogElement) return;

    dialogElement.classList.remove('show');

    setTimeout(() => {
        if (dialogElement.open) dialogElement.close();
        if (resolvePromise) {
            resolvePromise(result);
            resolvePromise = null;
        }
    }, 150);
}

// ============================================================
// PUBLIC API
// ============================================================

/**
 * Show a confirmation dialog
 *
 * @param {string|Object} optionsOrMessage - Message string or options object
 * @param {string} optionsOrMessage.title - Dialog title
 * @param {string} optionsOrMessage.message - Main message text
 * @param {string} optionsOrMessage.details - Optional details text (shown in a box)
 * @param {string} optionsOrMessage.confirmText - Confirm button text (default: 'Confirm')
 * @param {string} optionsOrMessage.cancelText - Cancel button text (default: 'Cancel')
 * @param {boolean} optionsOrMessage.danger - Show red confirm button (for delete actions)
 * @returns {Promise<boolean>} - Resolves to true if confirmed, false if cancelled
 */
export function confirm(optionsOrMessage) {
    // Normalize options
    const options = typeof optionsOrMessage === 'string'
        ? { message: optionsOrMessage }
        : optionsOrMessage || {};

    // Default title for danger mode
    if (options.danger && !options.title) {
        options.title = 'Confirm Delete';
    }
    if (options.danger && !options.confirmText) {
        options.confirmText = 'Delete';
    }

    return new Promise((resolve) => {
        resolvePromise = resolve;
        openDialog(options);
    });
}

export default { confirm };
