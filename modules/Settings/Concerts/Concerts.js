/**
 * /modules/Settings/Concerts/Concerts.js — Menü „Concerts" (seit 18.10.2026 ein Menüpunkt, nur oberster Admin).
 * Schlanke Reiter-Shell über zwei Modulen, die ihre Fachlogik behalten:
 *   series  → „Our series": die eigene Orgelkonzert-Reihe (ConcertSeries.js, bis 18.10.2026 Menü „Organ Recitals")
 *   rentals → „Rentals": externe Konzerte / Facility Use (ConcertRentals.js, bis 18.10.2026 allein unter „Concerts")
 * Beide Panes stehen in Concerts.php; die Shell zeigt eines, ruft dessen init() beim ersten Zeigen und reload() danach
 * (init hängt Handler an das frische Markup, ein zweites init würde sie verdoppeln).
 * Link: #/Concerts/series | #/Concerts/rentals (router.js); Hilfe: help.setView('Concerts', <pane>).
 * Ein Konzert-Merker aus Services/Dashboard (sessionStorage 'concerts.open') öffnet den Reiter Rentals.
 */
import { help } from '/src/core/help-tab.js';
import { router } from '/src/core/router.js';
import initSeries, { reload as reloadSeries } from './ConcertSeries.js';
import initRentals, { reload as reloadRentals } from './ConcertRentals.js';

const PANES = {
    series: { icon: '🎹', label: 'Our series', init: initSeries, reload: reloadSeries },
    rentals: { icon: '🏛', label: 'Rentals', init: initRentals, reload: reloadRentals },
};

const state = { view: 'series', root: null, inited: new Set() };

export default async function init(route) {
    const root = document.getElementById('concerts-shell');
    if (!root) return;
    state.root = root;
    state.inited = new Set();   // frisches Markup: jedes Pane braucht sein init() wieder
    readRoute(route);
    try { if (sessionStorage.getItem('concerts.open')) state.view = 'rentals'; } catch { /* egal */ }
    root.querySelector('#conShellTabs').addEventListener('click', (e) => {
        const v = e.target.closest('[data-pane-tab]')?.dataset.paneTab;
        if (!v || v === state.view) return;
        state.view = v;
        show();
    });
    await show();
}

/** Back/Forward or a pasted link while Concerts is open (app.js). */
export function applyRoute(route) {
    if (!state.root) return;
    readRoute(route);
    return show();
}

function readRoute(route) {
    const v = route?.path?.[0];
    if (Object.prototype.hasOwnProperty.call(PANES, v)) state.view = v;
}

async function show() {
    const root = state.root;
    root.querySelector('#conShellTabs').innerHTML = Object.entries(PANES).map(([k, p]) =>
        `<button type="button" role="tab" class="subtab${k === state.view ? ' is-active' : ''}" data-pane-tab="${k}" aria-selected="${k === state.view}">${p.icon} ${p.label}</button>`).join('');
    root.querySelectorAll('[data-pane]').forEach(el => { el.hidden = el.dataset.pane !== state.view; });
    help.setView('Concerts', state.view);
    router.setPath('Concerts', [state.view]);
    const pane = PANES[state.view];
    if (state.inited.has(state.view)) { await pane.reload(); return; }
    state.inited.add(state.view);
    await pane.init();
}
