/**
 * /src/core/help-dialog.js
 * Help inside a dialog: the "?" button in the header of a service or archive dialog.
 *
 * It opens a strip between the dialog's header and its form with the same content as the panel
 * under the top bar (help-view.js). The strip never leaves the dialog and never touches the
 * form: what was typed stays, and "Read the full article" opens the manual next to it.
 *
 * A dialog only has to carry the button. ModalLayoutRenderer.js writes it with helpButtonHtml():
 *   data-help-key       the screen, 'dialog:<layout name>'
 *   data-help-fallback  'dialog:service' or 'dialog:archive', for a layout without a page of its own
 * One listener here does the rest for every dialog, including those opened later.
 */

import { bindEscapeClose } from '/src/components/modal-manager.js';
import { createHelpView } from '/src/core/help-view.js';

export { helpButtonHtml } from '/src/core/help-context.js';

let strips = 0;
/* The strips that are open, each with its button. The service dialog writes its content anew
   when another service opens in it while it is open, without closing: that takes a strip and
   its button out of the page with nothing to tell the strip. sweep() closes those, so that none
   stays registered for Escape and for the dialog's modal-closed. */
const openStrips = new Set();

function sweep() {
    for (const strip of openStrips) {
        if (!strip.isConnected) closeStrip(strip._button, { refocus: false });
    }
}

/* Focus goes back to the "?" when it was in the strip (or nowhere): someone typing in the form
   keeps their place. */
function closeStrip(button, { refocus = true } = {}) {
    const strip = button._helpStrip;
    if (!strip) return;
    const focused = document.activeElement;
    const mine = !focused || focused === document.body || focused === button || strip.contains(focused);
    openStrips.delete(strip);
    strip._offEscape?.();
    strip._host?.removeEventListener('modal-closed', strip._onHostClosed);
    strip._view.clear();
    strip.remove();
    button._helpStrip = null;
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('is-open');
    if (refocus && mine && button.isConnected) button.focus({ preventScroll: true });
}

function openStrip(button) {
    // The header is the row the button sits in; the strip goes right under it, above the form.
    const header = button.closest('.modal-hd, [class$="-detail-header"]') || button.parentElement;
    if (!header) return;
    const titleId = `help-strip-title-${++strips}`;
    const strip = document.createElement('div');
    strip.className = 'help-panel help-strip';
    strip.setAttribute('role', 'region');
    strip.setAttribute('aria-labelledby', titleId);
    header.insertAdjacentElement('afterend', strip);

    strip._view = createHelpView(strip, { titleId, onClose: () => closeStrip(button), onExpired: () => closeStrip(button, { refocus: false }) });
    // Escape closes the strip first and leaves the dialog under it open.
    strip._offEscape = bindEscapeClose(strip, () => closeStrip(button));
    /* The strip goes with its dialog. A closed dialog is only hidden, and the one for services is
       kept and used again: without this the strip would stay registered for Escape, and the app
       would go on believing that something is open. */
    strip._host = button.closest('dialog, .modal');
    strip._onHostClosed = () => closeStrip(button, { refocus: false });
    strip._host?.addEventListener('modal-closed', strip._onHostClosed);
    strip._button = button;
    button._helpStrip = strip;
    openStrips.add(strip);
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('is-open');
    strip._view.show(button.dataset.helpKey, { fallback: button.dataset.helpFallback || '', keepFocus: false });
}

/** One listener for every "?" in every dialog. Called once (help-tab.js). */
export function initDialogHelp() {
    if (document.documentElement.dataset.helpDialogs) return;
    document.documentElement.dataset.helpDialogs = '1';
    document.addEventListener('click', (e) => {
        if (openStrips.size) sweep();   // before anything else: this click may open the next strip
        const button = e.target.closest?.('[data-help-key]');
        if (!button) return;
        e.preventDefault();
        e.stopPropagation();
        if (button._helpStrip?.isConnected) closeStrip(button);
        else openStrip(button);
    });
}
