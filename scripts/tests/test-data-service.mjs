/**
 * scripts/tests/test-data-service.mjs
 * Unit tests for the loading side of /src/core/data-service.js: what a failed download leaves
 * behind, the second attempt, reloads that arrive while one is under way, and clear().
 *
 * Run: node scripts/tests/test-data-service.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/* The browser pieces the module touches. */
const deleted = [];
globalThis.indexedDB = { deleteDatabase: (name) => { deleted.push(name); const req = {}; queueMicrotask(() => req.onsuccess?.()); return req; } };
/* Object.keys(localStorage) lists the stored keys, as in the browser. */
const storage = { church_data_Works: '[{"id":1,"Title":"old"}]', lastTab: 'services' };
Object.defineProperties(storage, {
    getItem: { value: k => storage[k] ?? null },
    setItem: { value: (k, v) => { storage[k] = String(v); } },
    removeItem: { value: k => { delete storage[k]; } },
});
globalThis.localStorage = storage;
globalThis.document = { getElementById: () => ({}), querySelector: () => null };

/* fetch answers from a queue per table; every call is recorded. */
const calls = [];
const answers = new Map();
const json = (rows, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => rows });
function answer(table, ...list) { answers.set(table, list); }
globalThis.fetch = async (url) => {
    const table = new URL(url, 'http://x').searchParams.get('table');
    calls.push(table);
    const next = (answers.get(table) || []).shift();
    if (!next) throw new Error('network down');
    return typeof next === 'function' ? next() : next;
};

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '../../src/core');
const { dataService } = await import('file://' + core + '/data-service.js');
const { eventBus, EVENTS } = await import('file://' + core + '/event-bus.js');
(await import('file://' + core + '/logger.js')).logger.enabled = false;

const stale = [];
eventBus.on(EVENTS.DATA_STALE, ({ table }) => stale.push(table));

let passed = 0;
async function test(name, fn) {
    calls.length = 0; stale.length = 0; answers.clear();
    dataService.clear();
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}
const row = (id, Title) => ({ id, fields: { Title } });

dataService.setShareLinks({ Works: 1, Files: 1, PaymentRequests: 1 });

await test('init() removes the saved copies and reads none of them', async () => {
    deleted.length = 0;
    await dataService.init();
    assert.deepEqual(deleted, ['church_cache']);
    assert.equal('church_data_Works' in storage, false);
    assert.equal(storage.lastTab, 'services');
    assert.equal(dataService.get('Works'), null);
});

await test('a loaded table is served from memory', async () => {
    answer('Works', json([row(1, 'A')]));
    assert.equal((await dataService.load('Works'))[0].Title, 'A');
    assert.equal((await dataService.load('Works'))[0].Title, 'A');
    assert.deepEqual(calls, ['Works']);
    assert.equal(dataService.isLoaded('Works'), true);
});

await test('a failed download is tried once more', async () => {
    answer('Works', json(null, 502), json([row(1, 'A')]));
    assert.equal((await dataService.load('Works')).length, 1);
    assert.deepEqual(calls, ['Works', 'Works']);
    assert.deepEqual(stale, []);
});

await test('two failures at startup: no rows, not loaded, reported', async () => {
    assert.deepEqual(await dataService.load('Works'), []);
    assert.equal(dataService.isLoaded('Works'), false);
    assert.deepEqual(dataService.failedTables(), ['Works']);
    assert.deepEqual(stale, ['Works']);
});

await test('a failed reload keeps the rows of this session and reports them as old', async () => {
    answer('Works', json([row(1, 'A')]));
    await dataService.load('Works');
    assert.equal((await dataService.load('Works', true))[0].Title, 'A');
    assert.equal(dataService.isLoaded('Works'), false);
    assert.deepEqual(stale, ['Works']);
    answer('Works', json([row(1, 'B')]));
    assert.equal((await dataService.load('Works', true))[0].Title, 'B');
    assert.equal(dataService.isLoaded('Works'), true);
    assert.deepEqual(dataService.failedTables(), []);
});

await test('403 and 404 mean "not for this user": empty, no second attempt, no report', async () => {
    answer('PaymentRequests', json({ error: 'x' }, 403));
    assert.deepEqual(await dataService.load('PaymentRequests'), []);
    assert.deepEqual(await dataService.load('PaymentRequests'), []);
    assert.deepEqual(calls, ['PaymentRequests']);
    assert.equal(dataService.isLoaded('PaymentRequests'), true);
    assert.deepEqual(stale, []);
});

await test('401 is not tried again', async () => {
    answer('Works', json({ code: 'AUTH_REQUIRED' }, 401), json([row(1, 'A')]));
    assert.deepEqual(await dataService.load('Works'), []);
    assert.deepEqual(calls, ['Works']);
});

await test('markUnavailable keeps skipped tables away from the network', async () => {
    dataService.markUnavailable(['PaymentRequests']);
    assert.deepEqual(await dataService.load('PaymentRequests'), []);
    assert.deepEqual(calls, []);
});

await test('a forced reload during a download loads once more, shared by everyone who asks', async () => {
    let release;
    answer('Works',
        () => new Promise(r => { release = () => r(json([row(1, 'before the change')])); }),
        json([row(1, 'after the change')]));
    const first = dataService.load('Works', true);
    const second = dataService.load('Works', true);
    const third = dataService.load('Works', true);
    const plain = dataService.load('Works');
    await Promise.resolve();
    release();
    assert.equal((await plain)[0].Title, 'before the change');
    assert.equal((await first)[0].Title, 'before the change');
    assert.equal((await second)[0].Title, 'after the change');
    assert.equal((await third)[0].Title, 'after the change');
    assert.deepEqual(calls, ['Works', 'Works']);
    assert.equal(dataService.get('Works')[0].Title, 'after the change');
});

await test('clear() drops a download that is answered afterwards', async () => {
    let release;
    answer('Works', () => new Promise(r => { release = () => r(json([row(1, 'previous user')])); }));
    const pending = dataService.load('Works');
    await Promise.resolve();
    dataService.clear();
    release();
    assert.deepEqual(await pending, []);
    assert.equal(dataService.get('Works'), null);
    answer('Works', json([row(2, 'next user')]));
    assert.equal((await dataService.load('Works'))[0].Title, 'next user');
});

await test('clear() removes saved copies again (sign-out, expired session)', async () => {
    storage.church_data_Files = '[]';
    deleted.length = 0;
    dataService.clear();
    assert.deepEqual(deleted, ['church_cache']);
    assert.equal('church_data_Files' in storage, false);
    deleted.length = 0;
    dataService.clear('Works');
    assert.deepEqual(deleted, []);
});

await test('primeTables marks its tables as loaded', async () => {
    assert.equal(dataService.primeTables({ Works: [row(1, 'A')], Files: [] }), 2);
    assert.equal(dataService.isLoaded('Works'), true);
    assert.equal(dataService.isLoaded('Files'), true);
    assert.equal(dataService.isLoaded('PaymentRequests'), false);
});

console.log(`\n${passed} passed`);
