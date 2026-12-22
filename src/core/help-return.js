/**
 * /src/core/help-return.js
 * Where to go after sign-in when the reader was on the way to the user manual.
 *
 * help/index.php sends someone without a session to /?next=/help/?p=<page>. The desktop app and
 * the phone app call followHelpReturn() once the person is signed in and go there. `next` comes
 * from the address bar, so it is not followed as written: only the manual's own address form is
 * recognized (/help/ with a page in ?p=…), and the address is built again from its checked
 * parts. Anything else (another site, another part of the app, a path that only starts like
 * the manual) is ignored.
 */

/** A page of the manual: lowercase words with hyphens, at most one folder (as in api/help-lib.php). */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/;

/** A heading of a page, as helpAnchor() in api/help-lib.php writes its id. */
const ANCHOR = /^#[a-z0-9-]+$/;

/**
 * The manual page named by ?next=…, or null.
 * @param {string} search  location.search
 * @param {string} origin  location.origin
 * @param {string} [hash]  location.hash: a browser keeps the #heading of the manual address
 *                         across the redirect to sign-in, beside ?next=… rather than inside it
 * @returns {string|null}  e.g. '/help/?p=services/add'
 */
export function helpReturnTarget(search, origin, hash = '') {
    let next;
    try {
        next = new URLSearchParams(search || '').get('next');
    } catch {
        return null;
    }
    if (!next || next.length > 300) return null;
    // A path on this site, nothing a browser could read as another host or a scheme.
    if (next[0] !== '/' || next.startsWith('//') || /[\\\u0000-\u001f]/.test(next)) return null;
    let url;
    try {
        url = new URL(next, origin);
    } catch {
        return null;
    }
    if (url.origin !== origin || url.pathname !== '/help/') return null;
    const page = url.searchParams.get('p') || '';
    if (page !== '' && (page.length > 120 || !SLUG.test(page))) return null;
    // A route of the app starts with '#/', so it is never taken for a heading.
    const anchor = [url.hash, hash].find((h) => ANCHOR.test(h || '')) || '';
    return (page === '' ? '/help/' : '/help/?p=' + page) + anchor;
}

/** Go to the manual page from ?next=… if there is one. true = the browser is leaving. */
export function followHelpReturn() {
    const target = helpReturnTarget(location.search, location.origin, location.hash);
    if (!target) return false;
    location.replace(target);
    return true;
}

/**
 * For a reload of the app before sign-in is done (a new version was found): '&next=…' to append
 * to the reload address so the manual page is not forgotten, or ''.
 */
export function helpReturnParam(search = location.search, origin = location.origin, hash = location.hash) {
    const target = helpReturnTarget(search, origin, hash);
    return target ? '&next=' + encodeURIComponent(target) : '';
}
