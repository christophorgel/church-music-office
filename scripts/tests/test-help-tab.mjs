/**
 * scripts/tests/test-help-tab.mjs
 * Unit tests for /src/core/help-tab.js: which screen the help panel asks about while tabs load,
 * answers that arrive too late, an expired session, and when Escape closes the panel.
 *
 * The panel runs against a small stand-in for the page (the button, the panel, the window's key
 * listeners), the app's real event bus and help-view.js (which draws the panel), and a fetch whose
 * answers the test hands out. Every test loads help-tab.js, help-view.js and help-dialog.js
 * afresh, so no state (help-view.js keeps the last answers) is carried from one test to the next.
 *
 * Run: node scripts/tests/test-help-tab.mjs
 */

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const modUrl = (p) => pathToFileURL(resolve(root, p)).href;

/* Browser paths (/src/…) lead to the files. Whether a dialog is open is up to the test. The help of
   the dialogs (help-dialog.js, started by help-tab.js) registers its Escape with the dialogs, which
   is tested in test-help-strip.mjs, not here. help-view.js and help-dialog.js are loaded anew with
   each help-tab.js (?instance=…). */
const modalStub = 'data:text/javascript,' + encodeURIComponent('export const isAnyModalOpen = () => globalThis.__modalOpen === true; export const bindEscapeClose = () => () => {};');
register('data:text/javascript,' + encodeURIComponent(`
    const ROOT = ${JSON.stringify(pathToFileURL(root).href)};
    const FRESH = ['/src/core/help-view.js', '/src/core/help-dialog.js'];
    export async function resolve(spec, ctx, next) {
        if (spec === '/src/components/modal-manager.js') return { url: ${JSON.stringify(modalStub)}, shortCircuit: true };
        if (/^\\/src\\//.test(spec)) {
            const instance = FRESH.includes(spec) ? (ctx.parentURL || '').match(/\\?instance=\\d+$/)?.[0] ?? '' : '';
            return next(ROOT + spec.split('?')[0] + instance, ctx);
        }
        return next(spec, ctx);
    }
`));

const { eventBus, EVENTS } = await import(modUrl('src/core/event-bus.js'));
(await import(modUrl('src/core/logger.js'))).logger.enabled = false;   // the bus reports every event

// ── a page, as far as the panel uses one ──
class El {
    constructor(name, matches = []) {
        this.name = name;
        this.parent = null;
        this.children = [];
        this.matchList = new Set(matches);
        this.dataset = {};
        this.attrs = {};
        this.classes = new Set();
        this.listeners = {};
        this.hidden = true;
        this.html = '';
    }
    get classList() {
        const c = this.classes;
        return { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x) };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    click(target = this) { for (const fn of this.listeners.click || []) fn({ target }); }
    focus() { globalThis.document.activeElement = this; }
    append(child) { child.parent = this; this.children.push(child); return child; }
    contains(el) { for (let n = el; n; n = n.parent) if (n === this) return true; return false; }
    closest(sel) {
        const parts = sel.split(',').map((s) => s.trim());
        for (let n = this; n; n = n.parent) if (parts.some((p) => n.matchList.has(p))) return n;
        return null;
    }
    querySelector(sel) { return this.children.find((c) => c.matchList.has(sel)) ?? null; }
    querySelectorAll() { return []; }
    get innerHTML() { return this.html; }
    set innerHTML(html) {
        this.html = html;
        for (const c of this.children) c.parent = null;
        this.children = [];
        if (html.includes('id="help-panel-title"')) this.append(new El('title', ['#help-panel-title']));
        if (html.includes('class="help-panel-body"')) this.append(new El('text', ['.help-panel-body']));
        if (html.includes('data-help-close')) this.append(new El('close', ['[data-help-close]']));
    }
}
globalThis.Element = El;

function makeWindow() {
    const listeners = [];
    return {
        listeners,
        navigator: {},
        matchMedia: () => ({ matches: false }),
        addEventListener(type, fn, capture) { listeners.push({ type, fn, capture: !!capture }); },
        removeEventListener(type, fn, capture) {
            const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === !!capture);
            if (i >= 0) listeners.splice(i, 1);
        },
    };
}

/* A key press as the window sees it: its capturing listeners first, then whatever the page does
   with the key (`page`, e.g. a dialog that closes), then its listeners in the bubbling phase. */
function press(key, { target = globalThis.document.body, page } = {}) {
    const e = { key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    const ls = globalThis.window.listeners.filter((l) => l.type === 'keydown');
    for (const l of ls.filter((l) => l.capture)) l.fn(e);
    page?.(e);
    for (const l of ls.filter((l) => !l.capture)) l.fn(e);
}

// ── fetch: every request waits until the test answers it ──
const fetches = [];
globalThis.fetch = (url) => new Promise((done) => {
    fetches.push({ key: new URL(url, 'http://app.test').searchParams.get('key'), done });
});
const answerFor = (title) => ({ title, slug: title, stamp: 1, exact: true, matched: title, overviewHtml: `<p>${title}</p>`, url: '/help/', related: [] });
const ok = (body) => ({ status: 200, ok: true, json: async () => body });
const settle = () => new Promise((r) => setImmediate(r));
const asked = () => fetches.at(-1)?.key;

let instance = 0;
let button;
let panel;
async function setup() {
    eventBus.clear();
    fetches.length = 0;
    globalThis.__modalOpen = false;
    button = new El('button');
    panel = new El('panel');
    const els = { 'help-tab-btn': button, 'help-panel': panel, 'reminders-bell': new El('bell') };
    globalThis.window = makeWindow();
    globalThis.document = {
        body: new El('body'), documentElement: new El('html'), activeElement: null,
        getElementById: (id) => els[id] ?? null,
        addEventListener: () => {},   // the one click listener of help-dialog.js
    };
    globalThis.document.activeElement = globalThis.document.body;
    const mod = await import(modUrl('src/core/help-tab.js') + '?instance=' + (++instance));
    mod.initHelpTab();
    return mod.help;
}
const isOpen = () => !panel.hidden && button.getAttribute('aria-expanded') === 'true';

/* What app.js does: loadTab() announces the load, the module starts up (and may declare a view),
   then TAB_CHANGED. */
function load(help, tab, declare) {
    help.beginLoad(tab);
    declare?.();
    eventBus.emit(EVENTS.TAB_CHANGED, { tab });
}

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ok - ${name}`); }
    catch (err) { console.log(`  FAIL - ${name}\n${err.stack || err.message}`); process.exitCode = 1; }
}

// ── which screen ──
await test('a view of the tab on screen is asked for at once', async () => {
    const help = await setup();
    load(help, 'Settings');
    button.click();
    assert.equal(asked(), 'Settings');
    help.setView('Settings', 'users');
    assert.equal(asked(), 'Settings/users');
    help.setView('Settings', '');
    assert.equal(asked(), 'Settings');
});

await test('the view of a tab being loaded waits for its tab switch', async () => {
    const help = await setup();
    load(help, 'Services');
    button.click();
    assert.equal(fetches.length, 1);
    help.beginLoad('Settings');
    help.setView('Settings', 'users');
    assert.equal(fetches.length, 1, 'nothing is asked while the tab loads');
    eventBus.emit(EVENTS.TAB_CHANGED, { tab: 'Settings' });
    assert.equal(asked(), 'Settings/users');
});

await test('a reload that declares no view shows its tab, not the view before it', async () => {
    const help = await setup();
    load(help, 'Archive', () => help.setView('Archive', 'wishlist-choir'));
    button.click();
    assert.equal(asked(), 'Archive/wishlist-choir');
    load(help, 'Archive');
    assert.equal(asked(), 'Archive');
});

await test('a reload takes up the view its module declares', async () => {
    const help = await setup();
    load(help, 'Archive', () => help.setView('Archive', 'wishlist-choir'));
    button.click();
    load(help, 'Archive', () => help.setView('Archive', ''));
    assert.equal(asked(), 'Archive');
    load(help, 'Archive', () => help.setView('Archive', 'wishlist-organ'));
    assert.equal(asked(), 'Archive/wishlist-organ');
});

await test('Archive, then Settings overtaken by Archive again: the tab, not the old view', async () => {
    const help = await setup();
    load(help, 'Archive', () => help.setView('Archive', 'wishlist-choir'));
    button.click();
    help.beginLoad('Settings');
    load(help, 'Archive');
    assert.equal(asked(), 'Archive');
});

await test('a view left by an overtaken load is not taken up by a later load of its tab', async () => {
    const help = await setup();
    load(help, 'Services');
    button.click();
    help.beginLoad('Settings');
    help.setView('Settings', 'users');
    load(help, 'Archive');
    assert.equal(asked(), 'Archive');
    load(help, 'Settings');
    assert.equal(asked(), 'Settings');

    help.beginLoad('Settings');                   // overtaken by a load of the same tab
    help.setView('Settings', 'users');
    load(help, 'Settings');
    assert.equal(asked(), 'Settings');
});

await test('an overtaken load that declares late does not displace the newer load', async () => {
    const help = await setup();
    load(help, 'Services');
    button.click();
    help.beginLoad('Archive');                    // overtaken while its module starts up
    help.beginLoad('Settings');
    help.setView('Settings', 'users');
    help.setView('Archive', 'wishlist-choir');    // the Archive module, after its data arrived
    assert.equal(fetches.length, 1);
    eventBus.emit(EVENTS.TAB_CHANGED, { tab: 'Settings' });
    assert.equal(asked(), 'Settings/users');
});

await test('while the next tab loads, the tab on screen can still change its view', async () => {
    const help = await setup();
    load(help, 'Archive');
    button.click();
    help.beginLoad('Settings');
    help.setView('Archive', 'wishlist-choir');
    assert.equal(asked(), 'Archive/wishlist-choir');
    eventBus.emit(EVENTS.TAB_CHANGED, { tab: 'Settings' });
    assert.equal(asked(), 'Settings');
});

// ── answers ──
await test('an answer for a screen already left is dropped', async () => {
    const help = await setup();
    load(help, 'Services');
    button.click();
    const first = fetches[0];
    load(help, 'Archive');
    const second = fetches[1];
    assert.equal(second.key, 'Archive');
    first.done(ok(answerFor('Plan your services')));
    await settle();
    assert.ok(!panel.innerHTML.includes('Plan your services'), 'the answer for Services is not shown on Archive');
    second.done(ok(answerFor('Find music in the archive')));
    await settle();
    assert.ok(panel.innerHTML.includes('Find music in the archive'));
});

await test('an expired session closes the panel and says so', async () => {
    await setup();
    let expired = 0;
    eventBus.on(EVENTS.AUTH_SESSION_EXPIRED, () => expired++);
    eventBus.emit(EVENTS.TAB_CHANGED, { tab: 'Services' });
    button.click();
    assert.ok(isOpen());
    fetches[0].done({ status: 401, ok: false, json: async () => ({}) });
    await settle();
    assert.equal(isOpen(), false);
    assert.equal(panel.innerHTML, '');
    assert.equal(expired, 1);
});

// ── Escape ──
async function openPanel() {
    const help = await setup();
    load(help, 'Services');
    button.click();
    assert.ok(isOpen());
    return help;
}

await test('Escape closes the panel and stops listening for keys', async () => {
    await openPanel();
    press('Escape');
    assert.equal(isOpen(), false);
    assert.equal(window.listeners.length, 0);
});

await test('Escape with focus in the panel closes it, also from a field inside it', async () => {
    await openPanel();
    assert.equal(panel.contains(document.activeElement), true, 'opening moves focus into the panel');
    press('Escape', { target: document.activeElement });
    assert.equal(isOpen(), false);

    await openPanel();
    const field = panel.append(new El('input', ['input']));
    press('Escape', { target: field });
    assert.equal(isOpen(), false);
});

await test('Escape that closes a dialog leaves the panel open', async () => {
    await openPanel();
    globalThis.__modalOpen = true;
    press('Escape', { page: () => { globalThis.__modalOpen = false; } });   // the dialog closes on the key
    assert.equal(isOpen(), true);
    press('Escape');
    assert.equal(isOpen(), false, 'the next Escape is the panel\'s');
});

await test('Escape a handler of the page already used leaves the panel open', async () => {
    await openPanel();
    press('Escape', { page: (e) => e.preventDefault() });
    assert.equal(isOpen(), true);
});

await test('Escape in a field of the page leaves the panel open', async () => {
    await openPanel();
    const form = document.body.append(new El('form'));
    for (const field of [new El('input', ['input']), new El('textarea', ['textarea']), new El('div', ['[contenteditable]:not([contenteditable="false"])'])]) {
        form.append(field);
        press('Escape', { target: field });
        assert.equal(isOpen(), true, field.name);
    }
});

await test('other keys leave the panel alone', async () => {
    await openPanel();
    press('Enter');
    press('a');
    assert.equal(isOpen(), true);
});

console.log(`\n${passed} passed`);
