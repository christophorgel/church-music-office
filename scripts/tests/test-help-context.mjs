/**
 * scripts/tests/test-help-context.mjs
 * Unit tests for /src/core/help-context.js: which screen the help panel asks the manual about.
 *
 * Run: node scripts/tests/test-help-context.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { helpContextKey, viewContext, belongsToTab, isContextKey } = await import('file://' + resolve(here, '../../src/core/help-context.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('just a tab', () => {
    assert.equal(helpContextKey({ tab: 'Services' }), 'Services');
    assert.equal(helpContextKey({ tab: 'Services', declared: null }), 'Services');
});

test('a view the module declared', () => {
    assert.equal(helpContextKey({ tab: 'Settings', declared: 'Settings/users' }), 'Settings/users');
    assert.equal(helpContextKey({ tab: 'Archive', declared: 'Archive/wishlist-choir' }), 'Archive/wishlist-choir');
    assert.equal(helpContextKey({ tab: 'Settings', declared: 'Settings' }), 'Settings');
});

test('a view declared by the tab that was left does not count', () => {
    assert.equal(helpContextKey({ tab: 'Archive', declared: 'Settings/users' }), 'Archive');
    assert.equal(helpContextKey({ tab: 'Set', declared: 'Settings/users' }), 'Set');
    assert.equal(helpContextKey({ tab: 'Settings', declared: 'SettingsX/users' }), 'Settings');
});

test('no tab on screen yet: nothing in particular', () => {
    assert.equal(helpContextKey({}), '');
    assert.equal(helpContextKey(), '');
    assert.equal(helpContextKey({ declared: 'Settings/users' }), '');
});

test('something that is not a key is not passed on', () => {
    for (const declared of ['Settings/users/../x', 'Settings/', 'Settings/a b', 'Settings/<x>', 12, {}, 'Settings/users?x=1']) {
        assert.equal(helpContextKey({ tab: 'Settings', declared }), 'Settings', JSON.stringify(declared));
    }
});

test('a tab and one of its views', () => {
    assert.equal(viewContext('Settings', 'users'), 'Settings/users');
    assert.equal(viewContext('Settings', ''), 'Settings');
    assert.equal(viewContext('Settings', null), 'Settings');
    assert.equal(viewContext('Archive', 'wishlist-choir'), 'Archive/wishlist-choir');
    assert.equal(viewContext('Budget', 2026), 'Budget/2026');
});

test('a view name that is not one falls back to the tab', () => {
    assert.equal(viewContext('Settings', 'a/b'), 'Settings');
    assert.equal(viewContext('Settings', '../x'), 'Settings');
});

test('belonging to a tab', () => {
    assert.equal(belongsToTab('Settings/users', 'Settings'), true);
    assert.equal(belongsToTab('Settings', 'Settings'), true);
    assert.equal(belongsToTab('Settingsx', 'Settings'), false);
    assert.equal(belongsToTab('', 'Settings'), false);
    assert.equal(belongsToTab('Settings', ''), false);
});

test('what a key looks like', () => {
    assert.equal(isContextKey('YearCalendar'), true);
    assert.equal(isContextKey('Insights/aiusage'), true);
    assert.equal(isContextKey('dialog:mass'), false);   // dialogs are asked for by the dialog, not declared by a tab
    assert.equal(isContextKey('*'), false);
});

console.log(`\n${passed} passed`);
