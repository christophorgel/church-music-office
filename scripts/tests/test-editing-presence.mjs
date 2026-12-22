/**
 * scripts/tests/test-editing-presence.mjs
 * Unit tests for "… also has this open": the registry the WebSocket server keeps
 * (src/server/editing-registry.js) and the sentence the dialog shows
 * (src/core/editing-presence.js).
 *
 * Run: node scripts/tests/test-editing-presence.mjs
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { EditingRegistry } = createRequire(import.meta.url)(resolve(here, '../../src/server/editing-registry.js'));

globalThis.indexedDB = { deleteDatabase: () => ({}) };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { getElementById: () => ({}), querySelector: () => null };
globalThis.window = { addEventListener() {}, location: { origin: 'http://x' } };
const { listNames, presenceText } = await import('file://' + resolve(here, '../../src/core/editing-presence.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

// ── registry ──
test('opening a record is news once per connection', () => {
    const r = new EditingRegistry();
    assert.equal(r.start('c1', 5, 'Dienste', 12), 'Dienste:12');
    assert.equal(r.start('c1', 5, 'Dienste', 12), null);
    assert.deepEqual(r.usersOf('Dienste:12'), [5]);
});

test('several people on one record, in the order they arrived', () => {
    const r = new EditingRegistry();
    r.start('c1', 5, 'Works', 3); r.start('c2', 9, 'Works', 3); r.start('c3', 2, 'Works', 3);
    assert.deepEqual(r.usersOf('Works:3'), [5, 9, 2]);
    assert.deepEqual(r.usersOf('Works:4'), []);
});

test('one person in two tabs is listed once and stays until both are closed', () => {
    const r = new EditingRegistry();
    r.start('tab1', 5, 'Works', 3); r.start('tab2', 5, 'Works', 3);
    assert.deepEqual(r.usersOf('Works:3'), [5]);
    assert.equal(r.stop('tab1', 'Works', 3), 'Works:3');
    assert.deepEqual(r.usersOf('Works:3'), [5]);
    r.stop('tab2', 'Works', 3);
    assert.deepEqual(r.usersOf('Works:3'), []);
    assert.equal(r.records.size, 0);
});

test('closing a dialog that was never announced is no news', () => {
    const r = new EditingRegistry();
    assert.equal(r.stop('c1', 'Works', 3), null);
    r.start('c1', 5, 'Works', 3);
    assert.equal(r.stop('c2', 'Works', 3), null);
    assert.deepEqual(r.usersOf('Works:3'), [5]);
});

test('a connection that goes away takes all its records with it', () => {
    const r = new EditingRegistry();
    r.start('c1', 5, 'Works', 3); r.start('c1', 5, 'Dienste', 7); r.start('c2', 9, 'Works', 3);
    assert.deepEqual(r.drop('c1').sort(), ['Dienste:7', 'Works:3']);
    assert.deepEqual(r.usersOf('Works:3'), [9]);
    assert.deepEqual(r.usersOf('Dienste:7'), []);
    assert.deepEqual(r.drop('c1'), []);
    assert.deepEqual(r.drop('unknown'), []);
});

test('only a table name and a positive whole id make a record', () => {
    const r = new EditingRegistry();
    for (const [table, id] of [['Works; DROP', 1], ['', 1], [null, 1], ['Works', 0], ['Works', -1], ['Works', 1.5], ['Works', 'abc'], ['Works', null], [{}, 1], ['x'.repeat(65), 1]]) {
        assert.equal(r.start('c1', 5, table, id), null, `${JSON.stringify(table)} / ${JSON.stringify(id)}`);
    }
    // What JSON can carry besides numbers and text: none of it is an id, and none of it throws
    for (const id of [{ toString: null, valueOf: null }, { valueOf: null }, [1], true, {}]) {
        assert.equal(r.start('c1', 5, 'Works', id), null, JSON.stringify(id));
        assert.equal(r.stop('c1', 'Works', id), null, JSON.stringify(id));
    }
    assert.equal(r.start('c1', 5, 'Works', '12'), 'Works:12');
    assert.equal(r.records.size, 1);
});

test('with a list of tables, records of other tables cannot be announced', () => {
    const r = new EditingRegistry({ tables: ['Dienste', 'Works'] });
    assert.equal(r.start('c1', 5, 'Dienste', 1), 'Dienste:1');
    assert.equal(r.start('c1', 5, 'Benutzer', 1), null);
    assert.equal(r.start('c1', 5, 'BudgetItems', 1), null);
    assert.equal(r.stop('c1', 'Benutzer', 1), null);
    assert.equal(r.records.size, 1);
});

test('a connection cannot announce without end', () => {
    const r = new EditingRegistry();
    for (let i = 1; i <= 20; i++) assert.equal(r.start('c1', 5, 'Works', i), `Works:${i}`);
    assert.equal(r.start('c1', 5, 'Works', 21), null);
    assert.equal(r.records.size, 20);
    r.stop('c1', 'Works', 1);
    assert.equal(r.start('c1', 5, 'Works', 21), 'Works:21');
});

// ── the sentence ──
test('listNames', () => {
    assert.equal(listNames([]), '');
    assert.equal(listNames(['Anna']), 'Anna');
    assert.equal(listNames(['Anna', 'Ben']), 'Anna and Ben');
    assert.equal(listNames(['Anna', 'Ben', 'Cara']), 'Anna, Ben and Cara');
    assert.equal(listNames(['Anna', 'Ben', 'Cara', 'Dana']), 'Anna, Ben and 2 others');
});

test('presenceText', () => {
    assert.equal(presenceText([]), '');
    assert.equal(presenceText(['Anna Tester']), 'Anna Tester also has this open');
    assert.equal(presenceText(['Anna', 'Ben']), 'Anna and Ben also have this open');
});

console.log(`\n${passed} passed`);
