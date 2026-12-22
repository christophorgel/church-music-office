/**
 * scripts/tests/test-data-sync.mjs
 * Unit tests for /src/core/data-sync.js (what a set of change notices leads to) and for the
 * counter bookkeeping in /src/core/data-service.js that it relies on.
 *
 * Run: node scripts/tests/test-data-sync.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

globalThis.indexedDB = { deleteDatabase: () => { const req = {}; queueMicrotask(() => req.onsuccess?.()); return req; } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { getElementById: () => ({}), querySelector: () => null };

const revisionHeader = { value: null };
globalThis.fetch = async () => ({
    ok: true, status: 200,
    headers: { get: name => name === 'X-Table-Revision' ? revisionHeader.value : null },
    json: async () => [{ id: 1, fields: { Title: 'A' } }],
});

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '../../src/core');
const { planSync, sourceOf } = await import('file://' + core + '/data-sync.js');
const { dataService } = await import('file://' + core + '/data-service.js');
(await import('file://' + core + '/logger.js')).logger.enabled = false;

let passed = 0;
async function test(name, fn) {
    dataService.clear();
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}
const n = (revision, id = 7) => ({ id, revision });

// ── planSync ──
await test('a notice at or below the loaded value is already in the cache', () => {
    assert.deepEqual(planSync(10, [n(10)]), { ignore: true });
    assert.deepEqual(planSync(10, [n(9), n(10)]), { ignore: true });
});

await test('one above, for one record: fetch that record', () => {
    assert.deepEqual(planSync(10, [n(11, 7)]), { records: ['7'], from: 10, to: 11 });
});

await test('a gapless run for a few records: fetch those, each once, older notices dropped', () => {
    assert.deepEqual(planSync(10, [n(12, 8), n(10, 3), n(11, 7), n(13, 7)]), { records: ['7', '8'], from: 10, to: 13 });
});

await test('notices arrive in any order', () => {
    assert.deepEqual(planSync(4, [n(6, 2), n(5, 1)]), { records: ['1', '2'], from: 4, to: 6 });
});

await test('a gap means a change without a notice: reload', () => {
    assert.deepEqual(planSync(10, [n(12)]), { reload: true });
    assert.deepEqual(planSync(10, [n(11), n(13)]), { reload: true });
});

await test('a notice without a counter value (other endpoints, deletes): reload', () => {
    assert.deepEqual(planSync(10, [{ id: 7, revision: null }]), { reload: true });
    assert.deepEqual(planSync(10, [n(11), { id: 7 }]), { reload: true });
});

await test('a notice for the table as a whole (bulk): reload', () => {
    assert.deepEqual(planSync(10, [{ id: null, revision: 11 }]), { reload: true });
});

await test('more records than a table download is worth: reload', () => {
    assert.deepEqual(planSync(0, [1, 2, 3, 4, 5, 6].map(r => n(r, r))), { reload: true });
    assert.equal(planSync(0, [1, 2, 3, 4, 5].map(r => n(r, r))).to, 5);
});

await test('one counter value for several records (a delete of several rows): reload', () => {
    assert.deepEqual(planSync(4, [n(5, 7), n(5, 8), n(5, 9)]), { reload: true });
    // The same record announced twice is still one record
    assert.deepEqual(planSync(4, [n(5, 7), n(5, 7)]), { records: ['7'], from: 4, to: 5 });
});

await test('the browser that saved has the value already: its own bulk or delete notice is dropped', () => {
    assert.deepEqual(planSync(5, [{ id: null, revision: 5 }]), { ignore: true });
    assert.deepEqual(planSync(5, [n(5, 7), n(5, 8)]), { ignore: true });
});

await test('sourceOf: own only when every notice names the signed-in user', () => {
    assert.equal(sourceOf([{ userId: 3 }, { userId: '3' }], 3), 'own');
    assert.equal(sourceOf([{ userId: 3 }, { userId: 4 }], 3), 'ws');
    assert.equal(sourceOf([{ userId: null }], 3), 'ws');     // a cron script
    assert.equal(sourceOf([{ userId: 3 }], null), 'ws');
    assert.equal(sourceOf([], 3), 'ws');
});

await test('nothing known about the loaded state: reload', () => {
    assert.deepEqual(planSync(null, [n(3)]), { reload: true });
});

// ── counters in DataService ──
dataService.setShareLinks({ Works: 1, Files: 1, Dienste: 1 });

await test('primeTables takes the counters of the batch, 0 for a table never written', () => {
    dataService.primeTables({ Works: [], Files: [] }, { works: 12 });
    assert.equal(dataService.revisionOf('Works'), 12);
    assert.equal(dataService.revisionOf('Files'), 0);
    assert.equal(dataService.revisionOf('Dienste'), null);
});

await test('a server that sends no counters leaves them unknown', () => {
    dataService.primeTables({ Works: [] });
    assert.equal(dataService.revisionOf('Works'), null);
    assert.deepEqual(dataService.outdatedTables({ works: 99 }), []);
});

await test('a table download takes the counter from X-Table-Revision', async () => {
    revisionHeader.value = '31';
    await dataService.load('Works', true);
    assert.equal(dataService.revisionOf('Works'), 31);
    revisionHeader.value = null;
    await dataService.load('Works', true);
    assert.equal(dataService.revisionOf('Works'), null);
});

await test('advanceRevision only steps from the value directly below', () => {
    dataService.primeTables({ Works: [] }, { works: 5 });
    assert.equal(dataService.advanceRevision('Works', 7), false);
    assert.equal(dataService.revisionOf('Works'), 5);
    assert.equal(dataService.advanceRevision('Works', 6), true);
    assert.equal(dataService.revisionOf('Works'), 6);
    assert.equal(dataService.advanceRevision('Works', 6), false);
    assert.equal(dataService.advanceRevision('Works', 9, 6), true);
    assert.equal(dataService.revisionOf('Works'), 9);
    assert.equal(dataService.advanceRevision('Files', 1), false);   // not loaded
});

await test('outdatedTables: every loaded table whose server counter differs, also a lower one', () => {
    dataService.primeTables({ Works: [], Files: [], Dienste: [] }, { works: 5, files: 2 });
    assert.deepEqual(dataService.outdatedTables({ works: 5, files: 2 }), []);
    assert.deepEqual(dataService.outdatedTables({ works: 6, files: 2 }), [{ table: 'Works', revision: 6 }]);
    assert.deepEqual(dataService.outdatedTables({ works: 5, files: 1, dienste: 1 }),
        [{ table: 'Files', revision: 1 }, { table: 'Dienste', revision: 1 }]);
    assert.deepEqual(dataService.outdatedTables({}), [{ table: 'Works', revision: 0 }, { table: 'Files', revision: 0 }]);
});

await test('the read log: what the open view has read, without refreshes from the sync', async () => {
    dataService.primeTables({ Works: [], Files: [] }, {});
    dataService.resetReadLog();
    assert.equal(dataService.wasRead('Works'), false);
    await dataService.refresh('Works');
    assert.equal(dataService.wasRead('Works'), false);
    dataService.get('Works');
    await dataService.load('Files');
    assert.equal(dataService.wasRead('Works'), true);
    assert.equal(dataService.wasRead('Files'), true);
    dataService.resetReadLog();
    assert.equal(dataService.wasRead('Works'), false);
});

await test('taking over a fetched or saved record is not a read by the view', () => {
    dataService.primeTables({ Works: [{ id: 1, fields: { Title: 'A' } }] }, { works: 1 });
    dataService.resetReadLog();
    dataService.upsertServerRecord('Works', { id: 1, fields: { Title: 'B' } });
    dataService.upsertServerRecord('Works', { id: 2, fields: { Title: 'C' } });
    dataService.updateLocalRecord('Works', 1, { Title: 'D' });
    dataService.removeLocalRecord('Works', 2);
    assert.equal(dataService.wasRead('Works'), false);
    assert.deepEqual(dataService.get('Works').map(w => w.fields?.Title ?? w.Title), ['D']);
    dataService.resetReadLog();
    dataService.get('Works');
    assert.equal(dataService.wasRead('Works'), true);
});

await test('clear() forgets the counters', () => {
    dataService.primeTables({ Works: [] }, { works: 5 });
    dataService.clear();
    assert.equal(dataService.revisionOf('Works'), null);
});

console.log(`\n${passed} passed`);
