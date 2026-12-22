/**
 * scripts/tests/test-save-conflict.mjs
 * Unit tests for saveChangedFields in /src/core/save-conflict.js: what is sent as the base, and
 * what happens after the server reports a conflict. The server side of the check is tested in
 * test-save-conflict.php.
 *
 * Run: node scripts/tests/test-save-conflict.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

globalThis.document = { getElementById: () => ({}), querySelector: () => null };
const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '../../src/core');
const { saveChangedFields, nameForEmail } = await import('file://' + core + '/save-conflict.js');
(await import('file://' + core + '/logger.js')).logger.enabled = false;

/* The server: answers are queued, requests storeded. */
const requests = [];
let answers = [];
globalThis.fetch = async (url, init) => {
    requests.push({ url, ...JSON.parse(init.body) });
    const [status, body] = answers.shift();
    return { ok: status < 300, status, json: async () => body };
};
const ok = fields => [200, { success: true, data: { id: 1, fields } }];
const conflict = (conflicts, modifiedBy = 'anna@example.test') => [409, { code: 'CONFLICT', error: 'x', conflicts, modifiedBy }];

let passed = 0;
async function test(name, fn) {
    requests.length = 0; answers = [];
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}
const describe = key => ({ label: key.toUpperCase(), show: v => (v === null || v === undefined ? '' : `<${v}>`) });
const save = (o) => saveChangedFields({ table: 'Dienste', id: 1, describe, ...o });

await test('the base is what was stored for the fields being written, nothing else', async () => {
    answers = [ok({ A: 'new', B: 'b', C: 5 })];
    const stored = { A: 'old', B: 'b', C: 5 };
    const out = await save({ changed: { A: 'new', D: 'x' }, stored });
    assert.deepEqual(requests, [{ url: '/api/db-proxy.php?table=Dienste&id=1', fields: { A: 'new', D: 'x' }, base: { A: 'old', D: null } }]);
    assert.deepEqual(out, { saved: { A: 'new', D: 'x' }, taken: {} });
    assert.equal(stored.A, 'new');
});

await test('a field that went out follows what the server stored, not what was sent', async () => {
    answers = [ok({ Title: 'Sonata', Opus: 'Op. 2 No. 1' })];
    const stored = { Title: 'Sonata op 2/1', Opus: null };
    await save({ changed: { Title: 'Sonata op. 2 no 1' }, stored });
    assert.equal(stored.Title, 'Sonata');
});

await test('a field that was not sent keeps its base, whatever the server has by now', async () => {
    // Bob changed the psalm to 22 while this dialog shows 11. Saving the hymn must not move the
    // base of the psalm: changing it afterwards has to be checked against 11, what was shown.
    answers = [ok({ Hymn: 5, Psalm: 22 }), conflict({ Psalm: { theirs: 22 } })];
    const stored = { Hymn: 4, Psalm: 11 };
    await save({ changed: { Hymn: 5 }, stored });
    assert.deepEqual(stored, { Hymn: 5, Psalm: 11 });
    const asked = [];
    await save({ changed: { Psalm: 33 }, stored, ask: async q => { asked.push(q.fields[0]); return null; } });
    assert.deepEqual(requests[1].base, { Psalm: 11 });
    assert.equal(asked.length, 1);
});

await test('a server that returns no record: the base is what was sent', async () => {
    answers = [[200, { success: true }]];
    const stored = { A: 'old', B: 'b' };
    await save({ changed: { A: 'new' }, stored });
    assert.deepEqual(stored, { A: 'new', B: 'b' });
});

await test('nothing to send: no request', async () => {
    assert.deepEqual(await save({ changed: {}, stored: {} }), { saved: {}, taken: {} });
    assert.equal(requests.length, 0);
});

await test('conflict, "theirs": the field is dropped, the rest is sent again', async () => {
    answers = [conflict({ A: { theirs: 'anna' } }), ok({ A: 'anna', B: 'mine-b' })];
    const stored = { A: 'old', B: 'old-b' };
    const asked = [];
    const out = await save({ changed: { A: 'mine', B: 'mine-b' }, stored, whoIs: e => 'Anna T.', ask: async q => { asked.push(q); return { A: 'theirs' }; } });
    assert.deepEqual(asked, [{ who: 'Anna T.', fields: [{ key: 'A', label: 'A', mine: '<mine>', theirs: '<anna>' }] }]);
    assert.deepEqual(requests[1], { url: requests[0].url, fields: { B: 'mine-b' }, base: { B: 'old-b' } });
    assert.deepEqual(out, { saved: { B: 'mine-b' }, taken: { A: 'anna' } });
    assert.equal(stored.A, 'anna');
});

await test('conflict, "mine": sent again, starting from the value that was shown', async () => {
    answers = [conflict({ A: { theirs: 'anna' } }), ok({ A: 'mine' })];
    const stored = { A: 'old' };
    const out = await save({ changed: { A: 'mine' }, stored, ask: async () => ({ A: 'mine' }) });
    assert.deepEqual(requests[1].base, { A: 'anna' });
    assert.deepEqual(out, { saved: { A: 'mine' }, taken: {} });
    assert.equal(stored.A, 'mine');
});

await test('everything given up: no second request', async () => {
    answers = [conflict({ A: { theirs: 'anna' } })];
    const out = await save({ changed: { A: 'mine' }, stored: { A: 'old' }, ask: async () => ({ A: 'theirs' }) });
    assert.equal(requests.length, 1);
    assert.deepEqual(out, { saved: {}, taken: { A: 'anna' } });
});

await test('changed again while the question was open: asked again', async () => {
    answers = [conflict({ A: { theirs: 'anna' } }), conflict({ A: { theirs: 'carl' } }, 'carl@example.test'), ok({ A: 'mine' })];
    const who = [];
    const out = await save({ changed: { A: 'mine' }, stored: { A: 'old' }, ask: async q => { who.push(q.who); return { A: 'mine' }; } });
    assert.deepEqual(who, ['anna@example.test', 'carl@example.test']);
    assert.deepEqual(requests.map(r => r.base.A), ['old', 'anna', 'carl']);
    assert.deepEqual(out.saved, { A: 'mine' });
});

await test('cancelled: nothing more is sent, the base is left as it was', async () => {
    answers = [conflict({ A: { theirs: 'anna' } })];
    const stored = { A: 'old' };
    assert.deepEqual(await save({ changed: { A: 'mine' }, stored, ask: async () => null }), { cancelled: true });
    assert.equal(requests.length, 1);
    assert.equal(stored.A, 'old');
});

await test('the record is gone', async () => {
    answers = [[404, { code: 'NOT_FOUND', error: 'Record not found' }]];
    assert.deepEqual(await save({ changed: { A: 'mine' }, stored: {} }), { gone: true });
});

await test('any other failure is an error, with the server message', async () => {
    answers = [[403, { error: 'Forbidden' }]];
    await assert.rejects(save({ changed: { A: 'mine' }, stored: {} }), /Forbidden/);
    answers = [[409, { code: 'EMAIL_TAKEN', error: 'This e-mail address is already in use' }]];
    await assert.rejects(save({ changed: { A: 'mine' }, stored: {} }), /already in use/);
});

await test('nameForEmail: the name of a loaded user, otherwise the address', () => {
    const ds = { get: () => [{ Email: 'Anna@Example.test', Vorname: 'Anna', Nachname: 'Tester' }, { Email: 'x@example.test' }] };
    assert.equal(nameForEmail(ds, 'anna@example.test'), 'Anna Tester');
    assert.equal(nameForEmail(ds, 'x@example.test'), 'x@example.test');
    assert.equal(nameForEmail(ds, 'nobody@example.test'), 'nobody@example.test');
    assert.equal(nameForEmail(ds, null), null);
});

console.log(`\n${passed} passed`);
