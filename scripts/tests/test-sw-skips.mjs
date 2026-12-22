/**
 * scripts/tests/test-sw-skips.mjs
 * The service worker (/sw.js) must leave some addresses alone: /api/ and the socket as before,
 * and the user manual under /help/, whose pages depend on who reads them and whose files change
 * without a new app version. Everything else keeps being answered from the worker. Loads the
 * real sw.js with a stand-in for the worker globals.
 *
 * Run: node scripts/tests/test-sw-skips.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../../sw.js'), 'utf8');

const origin = 'https://music.example.org';
const listeners = {};
const never = new Promise(() => {});
const sandbox = {
    URL,
    Promise,
    location: new URL(origin + '/sw.js?v=test'),
    caches: { open: () => never, match: () => never, keys: () => never },
    fetch: () => never,
};
sandbox.self = {
    location: sandbox.location,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting() {},
    clients: { claim() {} },
};
vm.runInNewContext(source, sandbox);
assert.equal(typeof listeners.fetch, 'function', 'sw.js registers a fetch handler');

/** Does the worker answer this request itself? */
function handled(path, { method = 'GET', accept = 'text/html', from = origin } = {}) {
    let answered = false;
    listeners.fetch({
        request: { method, url: from + path, headers: { get: (h) => (h.toLowerCase() === 'accept' ? accept : null) } },
        respondWith() { answered = true; },
    });
    return answered;
}

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('the manual is left to the network: pages', () => {
    for (const path of ['/help', '/help/', '/help/?p=services/add', '/help/?all=1']) assert.equal(handled(path), false, path);
});

test('the manual is left to the network: its files', () => {
    assert.equal(handled('/help/assets/help.css?v=1', { accept: 'text/css' }), false);
    assert.equal(handled('/help/assets/help.js', { accept: '*/*' }), false);
    assert.equal(handled('/help/assets/shots/services.png', { accept: 'image/png' }), false);
});

test('the API and the socket are left to the network', () => {
    // Requests the worker would answer if it did not skip these paths: a page, a script, an image.
    assert.equal(handled('/api/help.php?action=search-index', { accept: 'text/html' }), false);
    assert.equal(handled('/api/export.png', { accept: 'image/png' }), false);
    assert.equal(handled('/church-ws/socket.io/socket.io.js', { accept: '*/*' }), false);
    assert.equal(handled('/church-ws/', { accept: 'text/html' }), false);
});

test('the app itself is still answered by the worker', () => {
    assert.equal(handled('/'), true);
    assert.equal(handled('/index.php'), true);
    assert.equal(handled('/styles/main.css?v=1', { accept: 'text/css' }), true);
    assert.equal(handled('/src/app.js?v=1', { accept: '*/*' }), true);
});

test('a path that only starts like the manual is not the manual', () => {
    assert.equal(handled('/helpers.js', { accept: '*/*' }), true);
});

test('other methods and other sites are left alone', () => {
    assert.equal(handled('/', { method: 'POST' }), false);
    assert.equal(handled('/x.js', { from: 'https://cdn.example.net', accept: '*/*' }), false);
});

console.log(`\n${passed} passed`);
