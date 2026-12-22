/**
 * /src/core/router.js
 * Address-bar routing: every view of the app has a link that can be copied and sent.
 *
 *   #/<Tab>[/<part>…][?key=value&…]
 *
 *   #/Settings/modalbuilder        Settings → Advanced → Modal Builder
 *   #/Choir/12                     one choir            #/Choir/birthdays   a choir report
 *   #/Services/2026-10?view=calendar                    month + view
 *   #/Services/2026-10?service=345                      an open service
 *   #/Archive?work=77                                   an open archive entry
 *
 * app.js owns the <Tab> part (loadTab writes it, and reads it on start and on Back/Forward).
 * A module owns everything after it: its init(route) gets { path, params } and restores the
 * view from them, and it calls router.setPath() whenever its view changes. A module that also
 * exports applyRoute(route) is updated in place on Back/Forward, others are simply reloaded.
 *
 * Switching tabs adds a history entry (Back returns to the previous tab). Everything inside a
 * tab replaces the current entry, so Back never has to step through every month looked at.
 */

const LEGACY_SETTINGS_PREFIX = '#settings/';   // links from before the router: #settings/<page>

function decodePart(part) {
    try { return decodeURIComponent(part); } catch { return part; }
}

function isBlank(value) {
    return value === null || value === undefined || value === '';
}

/** '#/Choir/12?x=1' → { tab: 'Choir', path: ['12'], params: { x: '1' } }. No route: tab is null. */
export function parseRoute(hash) {
    const raw = String(hash || '');
    if (raw.toLowerCase().startsWith(LEGACY_SETTINGS_PREFIX)) {
        const page = decodePart(raw.slice(LEGACY_SETTINGS_PREFIX.length)).trim().toLowerCase();
        return { tab: 'Settings', path: page ? [page] : [], params: {} };
    }
    if (!raw.startsWith('#/')) return { tab: null, path: [], params: {} };

    const queryAt = raw.indexOf('?');
    const pathPart = queryAt === -1 ? raw.slice(2) : raw.slice(2, queryAt);
    const parts = pathPart.split('/').filter(Boolean).map(decodePart);
    const params = {};
    if (queryAt !== -1) {
        for (const [key, value] of new URLSearchParams(raw.slice(queryAt + 1))) params[key] = value;
    }
    return { tab: parts[0] || null, path: parts.slice(1), params };
}

/** Inverse of parseRoute. Blank path parts and blank params are left out. */
export function buildRoute({ tab, path = [], params = {} } = {}) {
    if (!tab) return '';
    const parts = [tab, ...path].filter(p => !isBlank(p)).map(p => encodeURIComponent(String(p)));
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (!isBlank(value)) query.set(key, String(value));
    }
    const qs = query.toString();
    return `#/${parts.join('/')}${qs ? `?${qs}` : ''}`;
}

/** 'YYYY-MM' → { year, month }, else null. */
export function parseYearMonth(part) {
    const m = /^(\d{4})-(\d{1,2})$/.exec(String(part || ''));
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    return month >= 1 && month <= 12 ? { year, month } : null;
}

export function formatYearMonth(year, month) {
    return `${year}-${String(month).padStart(2, '0')}`;
}

function sameTab(a, b) {
    return !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
}

let shownHash = null;   // the route of the view on screen, for router.stay()

function write(route, push = false) {
    const hash = buildRoute(route);
    shownHash = hash;
    if (hash === location.hash) return;
    try {
        history[push ? 'pushState' : 'replaceState'](null, '', location.pathname + location.search + hash);
    } catch { /* e.g. too many history calls in a short time: the link is then just not updated */ }
}

export const router = {
    current() {
        return parseRoute(location.hash);
    },

    /** What the address bar holds for `tab`: { path, params }. Empty when it is on another tab. */
    routeFor(tab) {
        const cur = this.current();
        return sameTab(cur.tab, tab) ? { path: cur.path, params: cur.params } : { path: [], params: {} };
    },

    /**
     * app.js: the address bar now shows `tab`. Path and params stay when it is already on that
     * tab (opened from a link, reload), otherwise they belong to the tab just left and go.
     */
    openTab(tab, { push = false } = {}) {
        const cur = this.current();
        if (sameTab(cur.tab, tab)) write({ ...cur, tab });
        else write({ tab }, push);
    },

    /**
     * Module: the view inside `tab` changed. `params` are merged into the existing ones, a blank
     * value removes one. Does nothing while the address bar is on another tab, e.g. a module that
     * finishes loading after the user moved on.
     */
    setPath(tab, path = [], params = {}) {
        const cur = this.current();
        if (!sameTab(cur.tab, tab)) return;
        write({ tab: cur.tab, path, params: { ...cur.params, ...params } });
    },

    /** One parameter on whatever tab is open, e.g. the record shown in a dialog. Blank removes it. */
    setParam(key, value) {
        const cur = this.current();
        if (!cur.tab) return;
        write({ ...cur, params: { ...cur.params, [key]: value } });
    },

    /** app.js: the route now in the address bar (Back/Forward, pasted link) is being shown. */
    accept() {
        shownHash = location.hash;
    },

    /**
     * app.js: the address bar moved (Back/Forward, pasted link) but the view must stay, e.g. while
     * a dialog is open. Puts the route of the view on screen back as the newest history entry.
     */
    stay() {
        if (shownHash === null || shownHash === location.hash) return;
        try {
            history.pushState(null, '', location.pathname + location.search + shownHash);
        } catch { /* see write() */ }
    },

    /**
     * app.js: the address bar names a view that can't be shown (a link to a tab the person can't
     * see). Puts the route of the view on screen back in place of it, without a new history entry.
     */
    restore() {
        if (shownHash === null || shownHash === location.hash) return;
        try {
            history.replaceState(null, '', location.pathname + location.search + shownHash);
        } catch { /* see write() */ }
    },

    /** Removes `key`, but only while it still holds `value` (a dialog closing after another one opened). */
    clearParam(key, value) {
        if (String(this.current().params[key] ?? '') === String(value)) this.setParam(key, null);
    },
};
