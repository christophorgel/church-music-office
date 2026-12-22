/**
 * scripts/tests/test-help-dialog.mjs
 * The "?" in the header of a service or archive dialog: helpButtonHtml() in
 * /src/core/help-context.js. The key it asks the manual for has to be the key the coverage test
 * counts as a screen (dialog:<layout file>), with the right page to fall back to.
 *
 * Run: node scripts/tests/test-help-dialog.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { helpButtonHtml } = await import('file://' + resolve(root, 'src/core/help-context.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}
const attr = (html, name) => html.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? null;

test('a service dialog asks for its layout and falls back to the page for service dialogs', () => {
    const html = helpButtonHtml('mass', 'service');
    assert.equal(attr(html, 'data-help-key'), 'dialog:mass');
    assert.equal(attr(html, 'data-help-fallback'), 'dialog:service');
    assert.match(html, /^<button type="button" /, 'never a submit button: it sits inside a form');
    assert.equal(attr(html, 'title'), 'Help');
    assert.equal(attr(html, 'aria-expanded'), 'false');
});

test('an archive dialog falls back to the page for archive dialogs, and looks like its neighbors', () => {
    const html = helpButtonHtml('archive-hymn', 'archive', 'hdr-btn');
    assert.equal(attr(html, 'data-help-key'), 'dialog:archive-hymn');
    assert.equal(attr(html, 'data-help-fallback'), 'dialog:archive');
    assert.equal(attr(html, 'class'), 'help-dialog-btn hdr-btn');
});

test('anything but "archive" is a service dialog', () => {
    assert.equal(attr(helpButtonHtml('mass', 'nonsense'), 'data-help-fallback'), 'dialog:service');
    assert.equal(attr(helpButtonHtml('mass'), 'data-help-fallback'), 'dialog:service');
});

test('a name a church gave its own layout cannot bring markup in', () => {
    assert.equal(attr(helpButtonHtml('a"><script>', 'service'), 'data-help-key'), 'dialog:ascript');
    assert.equal(attr(helpButtonHtml('my_own-Layout 2', 'service'), 'data-help-key'), 'dialog:my_own-Layout2');
    assert.equal(attr(helpButtonHtml('mass', 'service', '"><b>'), 'class'), 'help-dialog-btn &quot;&gt;&lt;b&gt;');
});

test('no name, no button', () => {
    for (const name of ['', null, undefined, '../..', '"<>']) assert.equal(helpButtonHtml(name, 'service'), '');
});

test('every layout of the repo: the button asks for the key the coverage test counts', () => {
    const files = readdirSync(resolve(root, 'layouts')).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
    assert.ok(files.length > 10, `only ${files.length} layouts found`);
    for (const file of files) {
        const stem = file.slice(0, -5);
        const layout = JSON.parse(readFileSync(resolve(root, 'layouts', file), 'utf8'));
        // ModalLayoutRenderer.js passes layout.name: it has to be the name of the file.
        assert.equal(layout.name, stem, `layouts/${file}: "name" is "${layout.name}", the dialog would ask for help under another key`);
        const kind = layout.mode === 'archive' ? 'archive' : 'service';
        const html = helpButtonHtml(layout.name, kind);
        assert.equal(attr(html, 'data-help-key'), `dialog:${stem}`);
        assert.equal(attr(html, 'data-help-fallback'), `dialog:${kind}`);
    }
});

test('the dialogs are given their button with the name of the layout and the right kind', () => {
    const renderer = readFileSync(resolve(root, 'src/core/ModalLayoutRenderer.js'), 'utf8');
    const calls = [...renderer.matchAll(/helpButtonHtml\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' '));
    assert.deepEqual(calls.sort(), ["layout.name, 'archive', 'hdr-btn'", "layout.name, 'service'"]);
    // Each in the function that writes that kind of dialog.
    const service = renderer.indexOf('export function generateDialogHtml(');
    const archive = renderer.indexOf('function generateArchiveDialogHtml(');
    assert.ok(service > 0 && archive > service, 'the two functions that write a dialog are no longer found');
    assert.ok(renderer.indexOf("helpButtonHtml(layout.name, 'service')") > service && renderer.indexOf("helpButtonHtml(layout.name, 'service')") < archive);
    assert.ok(renderer.indexOf("helpButtonHtml(layout.name, 'archive'") > archive);
});

console.log(`\n${passed} passed`);
