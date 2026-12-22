/**
 * scripts/tests/test-router.mjs
 * Unit tests for /src/core/router.js (parseRoute / buildRoute and the address-bar writes).
 *
 * Run: node scripts/tests/test-router.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { parseRoute, buildRoute, parseYearMonth, formatYearMonth, router } = await import(
    'file://' + resolve(here, '../../src/core/router.js')
);

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

/* Minimal address bar: pushState/replaceState only move the hash, as in the browser. */
const calls = [];
function browser(hash = '') {
    calls.length = 0;
    globalThis.location = { pathname: '/', search: '', hash };
    const set = kind => (_state, _title, url) => {
        calls.push(kind);
        const at = url.indexOf('#');
        globalThis.location.hash = at === -1 ? '' : url.slice(at);
    };
    globalThis.history = { pushState: set('push'), replaceState: set('replace') };
}

// ── parseRoute ──
test('no route', () => {
    for (const hash of ['', '#', '#top', undefined, null]) {
        assert.deepEqual(parseRoute(hash), { tab: null, path: [], params: {} });
    }
});

test('tab only', () => {
    assert.deepEqual(parseRoute('#/Dashboard'), { tab: 'Dashboard', path: [], params: {} });
    assert.deepEqual(parseRoute('#/Dashboard/'), { tab: 'Dashboard', path: [], params: {} });
});

test('path and params', () => {
    assert.deepEqual(parseRoute('#/Services/2026-10?view=calendar&service=345'), {
        tab: 'Services', path: ['2026-10'], params: { view: 'calendar', service: '345' },
    });
    assert.deepEqual(parseRoute('#/Settings/modalbuilder'), { tab: 'Settings', path: ['modalbuilder'], params: {} });
});

test('encoded parts are decoded, broken encoding is kept as is', () => {
    assert.deepEqual(parseRoute('#/Archive/a%20b?q=x%26y').path, ['a b']);
    assert.equal(parseRoute('#/Archive?q=x%26y').params.q, 'x&y');
    assert.deepEqual(parseRoute('#/Archive/%E0%A4%A').path, ['%E0%A4%A']);
});

test('links from before the router: #settings/<page>', () => {
    assert.deepEqual(parseRoute('#settings/Users'), { tab: 'Settings', path: ['users'], params: {} });
    assert.deepEqual(parseRoute('#settings/'), { tab: 'Settings', path: [], params: {} });
});

// ── buildRoute ──
test('buildRoute leaves out blank parts and params', () => {
    assert.equal(buildRoute({ tab: 'Choir', path: [12] }), '#/Choir/12');
    assert.equal(buildRoute({ tab: 'Choir', path: [null, ''] }), '#/Choir');
    assert.equal(buildRoute({ tab: 'Services', path: ['2026-10'], params: { view: null, service: 7 } }),
        '#/Services/2026-10?service=7');
    assert.equal(buildRoute({}), '');
});

test('buildRoute and parseRoute round-trip', () => {
    const route = { tab: 'Insights', path: ['repertoire'], params: { period: 'custom', from: '2026-01-01', to: '2026-06-30' } };
    assert.deepEqual(parseRoute(buildRoute(route)), route);
    const odd = { tab: 'Archive', path: ['a/b c'], params: { q: 'x&y=z' } };
    assert.deepEqual(parseRoute(buildRoute(odd)), odd);
});

// ── year-month ──
test('parseYearMonth / formatYearMonth', () => {
    assert.deepEqual(parseYearMonth('2026-10'), { year: 2026, month: 10 });
    assert.deepEqual(parseYearMonth('2026-3'), { year: 2026, month: 3 });
    for (const bad of ['2026-13', '2026-00', '2026', 'users', '', undefined]) assert.equal(parseYearMonth(bad), null);
    assert.equal(formatYearMonth(2026, 3), '2026-03');
});

// ── address bar ──
test('openTab: a new tab drops the old path and params', () => {
    browser('#/Services/2026-10?service=3');
    router.openTab('Choir', { push: true });
    assert.equal(location.hash, '#/Choir');
    assert.deepEqual(calls, ['push']);
});

test('openTab: the tab already in the address bar keeps its path and params', () => {
    browser('#/settings/users?x=1');
    router.openTab('Settings', { push: true });
    assert.equal(location.hash, '#/Settings/users?x=1');   // spelling of the tab is corrected
    assert.deepEqual(calls, ['replace']);
});

test('openTab: an old #settings/ link becomes a route', () => {
    browser('#settings/mail');
    router.openTab('Settings');
    assert.equal(location.hash, '#/Settings/mail');
});

test('routeFor: only for the tab in the address bar', () => {
    browser('#/Choir/12?x=1');
    assert.deepEqual(router.routeFor('Choir'), { path: ['12'], params: { x: '1' } });
    assert.deepEqual(router.routeFor('Archive'), { path: [], params: {} });
});

test('setPath: replaces, merges params, and never pushes', () => {
    browser('#/Services/2026-09?service=3');
    router.setPath('Services', ['2026-10'], { view: 'calendar' });
    assert.equal(location.hash, '#/Services/2026-10?service=3&view=calendar');
    router.setPath('Services', ['2026-10'], { view: null });
    assert.equal(location.hash, '#/Services/2026-10?service=3');
    assert.deepEqual(calls, ['replace', 'replace']);
});

test('setPath: ignored while another tab is open, and no write when nothing changed', () => {
    browser('#/Choir/12');
    router.setPath('Services', ['2026-10']);
    router.setPath('Choir', ['12']);
    assert.equal(location.hash, '#/Choir/12');
    assert.deepEqual(calls, []);
});

test('setParam / clearParam', () => {
    browser('#/Archive');
    router.setParam('work', 77);
    assert.equal(location.hash, '#/Archive?work=77');
    router.clearParam('work', 5);            // another entry was opened since: stays
    assert.equal(location.hash, '#/Archive?work=77');
    router.clearParam('work', 77);
    assert.equal(location.hash, '#/Archive');
});

test('setParam: nothing to attach to without a route', () => {
    browser('');
    router.setParam('work', 77);
    assert.equal(location.hash, '');
    assert.deepEqual(calls, []);
});

test('stay: puts the route of the view on screen back after the address bar moved', () => {
    browser('#/Dashboard');
    router.openTab('Services', { push: true });
    router.setPath('Services', ['2026-10']);
    router.setParam('service', 3);
    calls.length = 0;
    location.hash = '#/Dashboard';           // Back while the dialog is open
    router.stay();
    assert.equal(location.hash, '#/Services/2026-10?service=3');
    assert.deepEqual(calls, ['push']);
    router.stay();                           // already there: nothing to do
    assert.deepEqual(calls, ['push']);
});

test('accept: the route in the address bar becomes the one to stay on', () => {
    browser('#/Dashboard');
    router.openTab('Dashboard');
    location.hash = '#/Choir/12';            // Back/Forward, taken over by app.js
    router.accept();
    location.hash = '#/Archive';
    router.stay();
    assert.equal(location.hash, '#/Choir/12');
});

test('restore: a route that can\'t be shown is replaced by the one on screen, without a new entry', () => {
    browser('#/Dashboard');
    router.openTab('Services');
    router.setPath('Services', ['2026-10']);
    calls.length = 0;
    location.hash = '#/CheckRequests';       // typed link to a tab this person can't see
    router.restore();
    assert.equal(location.hash, '#/Services/2026-10');
    assert.deepEqual(calls, ['replace']);
    router.restore();                        // already there: nothing to do
    assert.deepEqual(calls, ['replace']);
});

console.log(`\n${passed} tests passed`);
