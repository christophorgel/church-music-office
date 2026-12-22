/**
 * /src/core/help-tab.js
 * Help for the screen you are on: the "Help" button in the top bar and the panel it opens.
 *
 * The panel hangs from the top bar and lies over the page; nothing under it moves. What it shows
 * is drawn by help-view.js.
 *
 * Which screen: the tab from the tab switch, or the view a module declared with
 * help.setView('Settings', 'users'), see help-context.js.
 *
 * The panel is not a dialog: the page under it stays in use. It therefore keeps out of the
 * app's stack of open dialogs (Back and Forward, reload and the keyboard shortcuts go on
 * working), and it takes Escape only when nothing else has a claim to it.
 */

import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { isAnyModalOpen } from '/src/components/modal-manager.js';
import { belongsToTab, helpContextKey, viewContext } from '/src/core/help-context.js';
import { createHelpView } from '/src/core/help-view.js';
import { initDialogHelp } from '/src/core/help-dialog.js';

const state = {
    tab: null,          // the tab on screen
    loading: null,      // the tab being loaded, from help.beginLoad() to the tab switch
    declared: null,     // the view the module of the tab on screen declared
    pending: null,      // the view the tab being loaded declared: see help.setView()
    open: false,
};
let button = null;
let panel = null;
let view = null;

const currentKey = () => helpContextKey({ tab: state.tab, declared: state.declared });

function open() {
    if (state.open || !panel || !button) return;
    state.open = true;
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('is-open');
    document.getElementById('reminders-bell')?.classList.remove('open');
    window.addEventListener('keydown', beforeEscape, true);
    window.addEventListener('keydown', onEscape);
    view.show(currentKey(), { keepFocus: false });
}

/* Focus goes back to the button when it was in the panel (or nowhere): someone typing in the
   page keeps their place. */
function close({ refocus = true } = {}) {
    if (!state.open) return;
    const focused = document.activeElement;
    const mine = !focused || focused === document.body || focused === button || panel.contains(focused);
    state.open = false;
    window.removeEventListener('keydown', beforeEscape, true);
    window.removeEventListener('keydown', onEscape);
    view.clear();
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('is-open');
    if (refocus && mine) button.focus({ preventScroll: true });
}

/*
 * Escape closes the panel, unless it belongs to something else: a dialog that is open, a handler
 * that already used it, or a field of the page someone is typing in (there Escape discards the
 * entry, and must reach the field). Whether a dialog is open is noted before anything handles
 * the key: by the time it arrives here, the dialog it closed is gone. It arrives here last (the
 * window, after every listener on the document), so "already used" is known by then.
 */
let escapeIsForDialog = false;
function beforeEscape(e) {
    if (e.key === 'Escape') escapeIsForDialog = isAnyModalOpen();
}
function onEscape(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || escapeIsForDialog) return;
    const at = e.target instanceof Element ? e.target : null;
    if (at && !panel.contains(at) && at.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    close();
}

function contextChanged() {
    if (state.open && !view.shows(currentKey())) view.show(currentKey());
}

export const help = {
    /**
     * A module names the view on screen: help.setView('Settings', 'users'). No view = just the tab.
     * A module starts up before its tab counts as shown, so the view of the tab being loaded is
     * only noted: the tab switch at the end of the load takes it up. A view of a tab that is
     * neither on screen nor being loaded comes from a load that was overtaken, and is dropped.
     */
    setView(tab, view) {
        const key = viewContext(tab, view) || null;
        if (belongsToTab(key, state.loading)) { state.pending = key; return; }
        if (!belongsToTab(key, state.tab)) return;
        state.declared = key;
        contextChanged();
    },

    /**
     * app.js: a tab starts loading (also the tab on screen, when it is reloaded). What its module
     * declares from now on is for this load; a load that declares nothing shows its tab.
     */
    beginLoad(tab) {
        state.loading = tab || null;
        state.pending = null;
    },
};

/** Wire the button and the panel in the top bar (index.php). Called once the app has started. */
export function initHelpTab() {
    button = document.getElementById('help-tab-btn');
    panel = document.getElementById('help-panel');
    if (!button || !panel || button.dataset.ready) return;
    button.dataset.ready = '1';
    button.hidden = false;
    view = createHelpView(panel, { titleId: 'help-panel-title', onClose: () => close(), onExpired: () => close({ refocus: false }) });

    button.addEventListener('click', () => (state.open ? close() : open()));
    // Notifications and help share the space under the top bar: one at a time.
    document.getElementById('reminders-bell')?.addEventListener('click', () => close({ refocus: false }));

    // The end of a load: the view it declared, if any, is now on screen.
    eventBus.on(EVENTS.TAB_CHANGED, ({ tab } = {}) => {
        state.tab = tab || null;
        state.declared = belongsToTab(state.pending, state.tab) ? state.pending : null;
        state.pending = null;
        state.loading = null;
        contextChanged();
    });
    eventBus.on(EVENTS.AUTH_SESSION_EXPIRED, () => close({ refocus: false }));
    eventBus.on(EVENTS.AUTH_LOGOUT, () => close({ refocus: false }));

    initDialogHelp();
}
