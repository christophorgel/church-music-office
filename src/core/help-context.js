/**
 * /src/core/help-context.js
 * Which screen the help panel is asked about.
 *
 * A key names a screen for the user manual: a tab ('Services'), a view inside a tab
 * ('Settings/users'), or a dialog ('dialog:mass'). The tab is known from the tab switch. A module
 * that has views of its own declares the one on screen (help.setView in help-tab.js); the
 * address bar is not used for this, because its first part is a year in Budget, a choir in Choirs
 * and a month in Services. The server walks 'Settings/users' → 'Settings' → the general page, so
 * a view without a page of its own still gets the help of its tab.
 *
 * No imports: the functions are tested in scripts/tests/test-help-context.mjs.
 */

/** Does a declared key belong to this tab? 'Settings' and 'Settings/users' do, 'Archive/x' does not. */
export function belongsToTab(key, tab) {
    if (!key || !tab) return false;
    return key === tab || key.startsWith(tab + '/');
}

/** A key as a module may declare it: a tab key, optionally '/view', made of letters, digits, '-' and '_'. */
export function isContextKey(key) {
    return typeof key === 'string' && /^[A-Za-z][A-Za-z0-9]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)?$/.test(key);
}

/**
 * The key to ask the manual for.
 * @param {{tab?: string|null, declared?: string|null}} state  the tab on screen, and what a module declared
 * @returns {string} '' when no tab is on screen yet (the server answers with the general page)
 */
export function helpContextKey({ tab = null, declared = null } = {}) {
    if (!tab) return '';
    return isContextKey(declared) && belongsToTab(declared, tab) ? declared : tab;
}

/** A view of a tab as a key: ('Settings', 'users') → 'Settings/users'; no view → the tab itself. */
export function viewContext(tab, view) {
    const v = view == null ? '' : String(view);
    const key = v === '' ? tab : `${tab}/${v}`;
    return isContextKey(key) ? key : tab;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * The "?" button for the header of a dialog (help-dialog.js opens the help when it is used).
 * Its key is 'dialog:<layout name>', and a layout without a manual page of its own falls back
 * to the page for its kind of dialog.
 * @param {string} layoutName  the layout the dialog is built from, e.g. 'mass' or 'archive-hymn'
 * @param {'service'|'archive'} kind
 * @param {string} [className] classes of the neighboring header buttons, to look like them
 */
export function helpButtonHtml(layoutName, kind, className = '') {
    const name = String(layoutName || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!name) return '';
    return `<button type="button" class="help-dialog-btn ${esc(className)}" title="Help" aria-label="Help for this form" aria-expanded="false"`
         + ` data-help-key="dialog:${esc(name)}" data-help-fallback="dialog:${kind === 'archive' ? 'archive' : 'service'}">?</button>`;
}
