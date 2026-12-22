/**
 * scripts/tests/test-form-changes.mjs
 * Unit tests for /src/core/form-changes.js: which fields of a form count as changed, and what a
 * dialog gets when it asks the server for its record before opening.
 *
 * Run: node scripts/tests/test-form-changes.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { sameFormValue, changedFields, refreshRecord, unsetDefaults } = await import(
    'file://' + resolve(here, '../../src/core/form-changes.js')
);

let passed = 0;
async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}

await test('empty input and no value are the same', () => {
    for (const [a, b] of [[null, ''], [undefined, null], ['', undefined], [null, null]]) {
        assert.equal(sameFormValue(a, b), true, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
});

await test('a value is not the same as no value, also 0 and false', () => {
    for (const v of ['x', 0, false, '0', 5]) assert.equal(sameFormValue(v, null), false, String(v));
});

await test('numbers and their text compare equal', () => {
    assert.equal(sameFormValue(5, '5'), true);
    assert.equal(sameFormValue(-4, '-4'), true);
    assert.equal(sameFormValue(5, 6), false);
    assert.equal(sameFormValue('10:00', '10:30'), false);
});

await test('lists compare by content and order', () => {
    assert.equal(sameFormValue([1, 2], [1, 2]), true);
    assert.equal(sameFormValue([1, 2], [2, 1]), false);
    assert.equal(sameFormValue([], null), false);
});

await test('changedFields returns only what reads differently', () => {
    const base = { Title: 'A', Opus: null, Offertory: 12, WithChoir: false, Tags: [1, 2] };
    const now  = { Title: 'A', Opus: '',   Offertory: 14, WithChoir: false, Tags: [1, 2] };
    assert.deepEqual(changedFields(now, base), { Offertory: 14 });
    assert.deepEqual(changedFields(base, base), {});
});

await test('clearing a field is a change', () => {
    assert.deepEqual(changedFields({ Opus: null }, { Opus: 'Op. 3' }), { Opus: null });
    assert.deepEqual(changedFields({ WithChoir: false }, { WithChoir: true }), { WithChoir: false });
});

await test('a field the base does not know counts when it has a value', () => {
    assert.deepEqual(changedFields({ Verses: '<p>x</p>', Key: null }, { Title: 'A' }), { Verses: '<p>x</p>' });
});

await test('without a base every field with a value is sent', () => {
    assert.deepEqual(changedFields({ Title: 'A', Opus: null }, null), { Title: 'A' });
});

await test('a piece the layout suggests is sent by the first save, a stored one is not', () => {
    // Funeral: the psalm slot is empty and shows the default 809, the hymn 12 is stored
    const form = { Psalm: 809, Hymn: 12, ChildrenDismissalWorkID: 44, ChildrenDismissal: true };
    const base = unsetDefaults({ ...form }, new Set(['Psalm', 'ChildrenDismissalWorkID', 'ChildrenDismissal']));
    assert.deepEqual(changedFields(form, base), { Psalm: 809, ChildrenDismissalWorkID: 44, ChildrenDismissal: true });
    // Once saved, the base has them and the next save is empty
    Object.assign(base, changedFields(form, base));
    assert.deepEqual(changedFields(form, base), {});
});

await test('a default for a field the form does not have adds nothing to the base', () => {
    assert.deepEqual(unsetDefaults({ Hymn: 12 }, new Set(['Psalm'])), { Hymn: 12 });
});

// ── refreshRecord ──
const calls = [];
const cache = { removeLocalRecord: (t, id) => calls.push(['remove', t, id]), upsertServerRecord: (t, rec) => calls.push(['upsert', t, rec.id]) };
const answer = (status, body) => { globalThis.fetch = async (url) => { calls.push(['GET', url]); return { ok: status < 300, status, json: async () => body }; }; };

await test('refreshRecord takes the stored record into the cache', async () => {
    calls.length = 0; answer(200, { id: 7, fields: { Title: 'A' } });
    assert.equal(await refreshRecord(cache, 'Works', 7), 'ok');
    assert.deepEqual(calls, [['GET', '/api/db-proxy.php?table=Works&id=7'], ['upsert', 'Works', 7]]);
});

await test('a record that is gone is removed from the cache', async () => {
    calls.length = 0; answer(404, { error: 'Record not found' });
    assert.equal(await refreshRecord(cache, 'Dienste', 3), 'gone');
    assert.deepEqual(calls[1], ['remove', 'Dienste', 3]);
});

await test('a server error or no answer leaves the cache as it is', async () => {
    calls.length = 0; answer(500, {});
    assert.equal(await refreshRecord(cache, 'Works', 7), 'offline');
    globalThis.fetch = async () => { throw new Error('network down'); };
    assert.equal(await refreshRecord(cache, 'Works', 7), 'offline');
    assert.equal(calls.filter(c => c[0] !== 'GET').length, 0);
});

await test('an answer that takes too long counts as none', async () => {
    globalThis.fetch = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    assert.equal(await refreshRecord(cache, 'Works', 7, 20), 'offline');
});

console.log(`\n${passed} passed`);
