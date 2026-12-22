/**
 * scripts/tests/test-help-coverage.mjs
 * Every screen of the app has a page in the user manual, or is on the list of screens still to
 * be written (help/coverage-todo.json).
 *
 * Screens are: the tabs (src/core/tabs.js), the pages of Settings
 * (modules/Settings/settings-pages.js), the dialog layouts (layouts/*.json) with the two general
 * dialog pages a layout without a page of its own falls back to, and the tabs and the Absences
 * sheet of the phone app (mobile/tabs.js). A page covers a screen by naming it in `contexts`.
 *
 * The to-do list may only shrink. A new screen needs a page, not a new entry: the test names the
 * screen and says what to do. An entry whose screen has a page by now has to go, so the list
 * never claims more work than there is.
 *
 * Run: node scripts/tests/test-help-coverage.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { TABS } = await import('file://' + resolve(root, 'src/core/tabs.js'));
const { SETTINGS_GROUPS } = await import('file://' + resolve(root, 'modules/Settings/settings-pages.js'));
const { MODULES, SHEETS } = await import('file://' + resolve(root, 'mobile/tabs.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

/*
 * The most screens the to-do list may hold. It only goes down: lower it when a page is written.
 * A new screen needs a page, so nothing raises it.
 */
const MAX_TODO = 0;

// ── The screens of the app ──
const screens = new Map();   // key → where it comes from
for (const tab of TABS) screens.set(tab.key, `tab "${tab.label}" (src/core/tabs.js)`);
for (const group of SETTINGS_GROUPS) {
    for (const page of group.pages) screens.set(`Settings/${page.key}`, `Settings page "${page.title}" (modules/Settings/settings-pages.js)`);
}
const layouts = readdirSync(resolve(root, 'layouts')).filter((f) => f.endsWith('.json')).sort();
for (const file of layouts) screens.set(`dialog:${file.slice(0, -5)}`, `dialog layout layouts/${file}`);
screens.set('dialog:service', 'the general page for service dialogs (a layout a church made itself falls back to it)');
screens.set('dialog:archive', 'the general page for archive dialogs (a layout a church made itself falls back to it)');
for (const tab of MODULES) screens.set(`mobile:${tab.key}`, `phone app tab "${tab.label}" (mobile/tabs.js)`);
for (const sheet of SHEETS) screens.set(`mobile:${sheet.key}`, `phone app sheet "${sheet.label}" (mobile/tabs.js)`);

// ── What the manual covers, read through the code that serves it ──
const covered = JSON.parse(execFileSync('php', [resolve(root, 'scripts/help/contexts.php')], { encoding: 'utf8' }));
const todoFile = JSON.parse(readFileSync(resolve(root, 'help/coverage-todo.json'), 'utf8'));
const todo = todoFile.screens;

test('the lists are what they should be', () => {
    assert.ok(TABS.length > 0, 'no tabs found in src/core/tabs.js');
    assert.ok(SETTINGS_GROUPS.some((g) => g.pages.length > 0), 'no Settings pages found in modules/Settings/settings-pages.js');
    assert.ok(layouts.length > 0, 'no dialog layouts found in layouts/');
    assert.ok(MODULES.length > 0 && SHEETS.length > 0, 'no tabs or sheets of the phone app found in mobile/tabs.js');
    // A sheet only gets its "?" when it is on the list: one opened without being listed has no help.
    const opened = [...readFileSync(resolve(root, 'mobile/modules/dashboard.js'), 'utf8').matchAll(/data-sheet="([a-z0-9_-]+)"/g)].map((m) => m[1]);
    assert.ok(opened.length > 0, 'no sheet found in mobile/modules/dashboard.js: is it still opened with data-sheet?');
    assert.deepEqual(opened.filter((key) => !SHEETS.some((s) => s.key === key)), [], 'These sheets of the phone app are not in SHEETS (mobile/tabs.js), so they have no "?" and no manual page.');
    assert.ok(Array.isArray(todo), 'help/coverage-todo.json has no "screens" list');
    assert.deepEqual(todo, [...new Set(todo)].sort(), 'help/coverage-todo.json: "screens" must be sorted and without repeats');
    assert.ok(todo.length <= MAX_TODO, `help/coverage-todo.json has ${todo.length} screens, more than the ${MAX_TODO} it had: `
        + 'the list only shrinks. Write the page for the new screen instead (see AGENTS.md).');
    assert.equal(todo.length, MAX_TODO, `help/coverage-todo.json is down to ${todo.length} screens: lower MAX_TODO in this test to match.`);
});

test('every screen has a manual page or is still on the to-do list', () => {
    const missing = [...screens].filter(([key]) => !(key in covered) && !todo.includes(key));
    assert.deepEqual(missing.map(([key, from]) => `${key}: ${from}`), [],
        'These screens have no page in the user manual. Write one in help/content/ that names the screen in "contexts" '
        + '(see AGENTS.md). Do not add the screen to help/coverage-todo.json: that list only shrinks.');
});

test('a screen that has a page is no longer on the to-do list', () => {
    const done = todo.filter((key) => key in covered);
    assert.deepEqual(done, [], 'These screens have a page now. Remove them from help/coverage-todo.json.');
});

test('the manual has a page of last resort', () => {
    assert.ok('*' in covered, 'no page names "*" in contexts');
});

/*
 * A page may name a screen this branch does not have (the other parish has tabs this one
 * dropped): that is not an error, the page is simply never asked for. The same goes for
 * to-do entries, so the list can be the same file on both branches.
 */

console.log(`\n${passed} passed`);
console.log(`  ${screens.size} screens: ${[...screens.keys()].filter((k) => k in covered).length} with a page, ${[...screens.keys()].filter((k) => todo.includes(k)).length} to do`);
