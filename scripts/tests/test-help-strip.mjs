/**
 * scripts/tests/test-help-strip.mjs
 * The help strip of a dialog (/src/core/help-dialog.js) from open to close: the "?" opens and
 * closes it, Escape closes the strip and leaves the dialog open, the strip goes with its dialog,
 * and a strip whose dialog was written anew while open is cleaned up.
 *
 * Runs the real help-dialog.js and the real modal-manager.js (which owns Escape) on a small
 * stand-in for the document. The help text itself is not fetched: help-view.js is replaced by a
 * stub that records what it was asked. A real browser is still the test for how it looks.
 *
 * Run: node scripts/tests/test-help-strip.mjs
 */

import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/* Browser paths (/src/…) to the files, and help-view.js to a stub that records its calls. */
const viewStub = 'data:text/javascript,' + encodeURIComponent(`
    export const views = [];
    export function createHelpView(el, options) {
        const view = { el, options, shown: [], cleared: 0,
            show(key, o) { this.shown.push([key, o]); }, clear() { this.cleared++; } };
        views.push(view);
        return view;
    }`);
register('data:text/javascript,' + encodeURIComponent(`
    const ROOT = ${JSON.stringify(pathToFileURL(root).href)};
    const STUB = ${JSON.stringify(viewStub)};
    export async function resolve(spec, ctx, next) {
        if (spec === '/src/core/help-view.js') return { url: STUB, shortCircuit: true };
        if (/^\\/src\\//.test(spec)) return next(ROOT + spec, ctx);
        return next(spec, ctx);
    }
`));

// ── A small document: elements in a tree, selectors of the kinds the code uses, events ──
class FakeEvent {
    constructor(type, init = {}) {
        Object.assign(this, { type, bubbles: !!init.bubbles, key: init.key, defaultPrevented: false, stopped: false, stoppedNow: false });
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; this.stoppedNow = true; }
}

function matchesOne(el, sel) {
    if (sel.trim() === '*') return !!el.tagName;
    const m = sel.trim().match(/^([a-z]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/);
    if (!m || !el.tagName) return false;
    if (m[1] && el.tagName !== m[1]) return false;
    for (const part of m[2].match(/\.[\w-]+|\[[^\]]+\]/g) || []) {
        if (part[0] === '.') { if (!el.classList.contains(part.slice(1))) return false; continue; }
        const a = part.slice(1, -1).match(/^([\w-]+)(?:(\$?=)"([^"]*)")?$/);
        if (!a) return false;
        const value = el.getAttribute(a[1]);
        if (value === null) return false;
        if (a[2] === '=' && value !== a[3]) return false;
        if (a[2] === '$=' && !value.endsWith(a[3])) return false;
    }
    return true;
}

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.parentNode = null;
        this.attrs = new Map();
        this.dataset = {};
        this.listeners = [];
        this.hidden = false;
        const style = { setProperty: (k, v) => { style[k] = v; }, removeProperty: (k) => { delete style[k]; } };
        this.style = style;
        const el = this;
        this.classList = {
            contains: (c) => el.className.split(/\s+/).includes(c),
            add: (...cs) => { for (const c of cs) if (!el.classList.contains(c)) el.className = `${el.className} ${c}`.trim(); },
            remove: (...cs) => { el.className = el.className.split(/\s+/).filter((x) => x && !cs.includes(x)).join(' '); },
            toggle: (c, on = !el.classList.contains(c)) => { on ? el.classList.add(c) : el.classList.remove(c); return on; },
        };
    }
    get className() { return this.attrs.get('class') ?? ''; }
    set className(v) { this.attrs.set('class', String(v)); }
    setAttribute(name, value) {
        this.attrs.set(name, String(value));
        if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value);
    }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    removeAttribute(name) { this.attrs.delete(name); }
    appendChild(child) { child.remove(); child.parentNode = this; this.children.push(child); return child; }
    insertAdjacentElement(where, el) {
        assert.equal(where, 'afterend');
        el.remove();
        const siblings = this.parentNode.children;
        siblings.splice(siblings.indexOf(this) + 1, 0, el);
        el.parentNode = this.parentNode;
        return el;
    }
    remove() {
        if (!this.parentNode) return;
        const siblings = this.parentNode.children;
        siblings.splice(siblings.indexOf(this), 1);
        this.parentNode = null;
    }
    /* Writing the content anew takes the old children out of the page, as a browser does. */
    set innerHTML(html) { for (const c of [...this.children]) c.remove(); this.html = html; }
    get innerHTML() { return this.html ?? ''; }
    get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === document; }
    get nextElementSibling() { const s = this.parentNode?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; }
    contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
    matches(selector) { return selector.split(',').some((s) => matchesOne(this, s)); }
    closest(selector) { for (let n = this; n && n.tagName; n = n.parentNode) if (n.matches(selector)) return n; return null; }
    querySelectorAll(selector) {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); } };
        walk(this);
        return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    focus() { document.activeElement = this; }
    addEventListener(type, fn, options) {
        const capture = options === true || !!options?.capture;
        if (!this.listeners.some((l) => l.type === type && l.fn === fn && l.capture === capture)) {
            this.listeners.push({ type, fn, capture, once: !!options?.once });
        }
    }
    removeEventListener(type, fn, options) {
        const capture = options === true || !!options?.capture;
        this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
    }
    listenerCount(type) { return this.listeners.filter((l) => l.type === type).length; }
    /* Capture from the document down, the target, then bubbling up when the event bubbles. */
    dispatchEvent(ev) {
        ev.target = this;
        const path = [];
        for (let n = this; n; n = n.parentNode) path.unshift(n);
        const run = (node, phase) => {
            for (const l of [...node.listeners]) {
                if (l.type !== ev.type || ev.stoppedNow) continue;
                if (phase === 'capture' && !l.capture) continue;
                if (phase === 'bubble' && l.capture) continue;
                if (!node.listeners.includes(l)) continue;
                if (l.once) node.removeEventListener(l.type, l.fn, l.capture);
                ev.currentTarget = node;
                l.fn.call(node, ev);
            }
        };
        for (const node of path.slice(0, -1)) { if (ev.stopped) break; run(node, 'capture'); }
        if (!ev.stopped) { run(this, 'capture'); run(this, 'bubble'); }
        if (ev.bubbles) for (const node of path.slice(0, -1).reverse()) { if (ev.stopped) break; run(node, 'bubble'); }
        return !ev.defaultPrevented;
    }
}

const document = new FakeElement('#document');
document.tagName = null;   // not an element: closest() stops here
document.documentElement = document.appendChild(new FakeElement('html'));
document.body = document.documentElement.appendChild(new FakeElement('body'));
document.activeElement = document.body;
document.createElement = (tag) => new FakeElement(tag);
document.getElementById = (id) => document.querySelectorAll('*').find((el) => el.getAttribute('id') === id) ?? null;

Object.assign(globalThis, {
    document, window: globalThis, Event: FakeEvent, CustomEvent: FakeEvent,
    getComputedStyle: (el) => ({ display: el.style.display || 'block', alignItems: '', justifyContent: '', top: '0' }),
    requestAnimationFrame: () => 0,
    addEventListener: () => {}, scrollTo: () => {}, innerWidth: 1280, innerHeight: 800, scrollY: 0,
});

const { modalManager, isAnyModalOpen } = await import('/src/components/modal-manager.js');
const { initDialogHelp } = await import('/src/core/help-dialog.js');
const { views } = await import('/src/core/help-view.js');
initDialogHelp();

// ── A service dialog as ModalLayoutRenderer.js writes it: a header with the "?" ──
const dialog = document.body.appendChild(document.createElement('dialog'));
dialog.className = 'service-modal-dialog dynamic-layout-dialog';
function writeDialog() {
    dialog.innerHTML = '(the dialog, written anew)';
    const header = dialog.appendChild(document.createElement('div'));
    header.className = 'modal-hd';
    const button = header.appendChild(document.createElement('button'));
    button.className = 'help-dialog-btn';
    button.setAttribute('data-help-key', 'dialog:mass');
    button.setAttribute('data-help-fallback', 'dialog:service');
    button.setAttribute('aria-expanded', 'false');
    const form = dialog.appendChild(document.createElement('form'));
    const field = form.appendChild(document.createElement('input'));
    return { header, button, field };
}
let { header, button, field } = writeDialog();
modalManager.open(dialog, { closeOnBackdrop: false });

const click = (el) => el.dispatchEvent(new FakeEvent('click', { bubbles: true }));
const escape = () => {
    const ev = new FakeEvent('keydown', { bubbles: true, key: 'Escape' });
    // A key goes to the focused element, or to the body when that has left the page.
    (document.activeElement?.isConnected ? document.activeElement : document.body).dispatchEvent(ev);
    return ev;
};
const stripOf = (h) => (h.nextElementSibling?.classList.contains('help-strip') ? h.nextElementSibling : null);
const dialogOpen = () => dialog.classList.contains('modal-active') && modalManager.stack.some((c) => c.element === dialog);

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('the "?" opens the strip under the header and asks for the help of its dialog', () => {
    click(button);
    const strip = stripOf(header);
    assert.ok(strip, 'no strip right under the header');
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(strip.getAttribute('role'), 'region');
    assert.deepEqual(views.at(-1).shown, [['dialog:mass', { fallback: 'dialog:service', keepFocus: false }]]);
    assert.equal(isAnyModalOpen(), true);
});

test('Escape closes the strip and leaves the dialog open', () => {
    const view = views.at(-1);
    /* Another Escape handler on the document, added later (as the hymn tunes panel is): it has
       to be able to tell that this Escape was used, so that one Escape closes one thing. */
    const seen = [];
    const later = (e) => seen.push(e.defaultPrevented);
    document.addEventListener('keydown', later, true);
    const ev = escape();
    document.removeEventListener('keydown', later, true);
    assert.deepEqual(seen, [true]);
    assert.equal(stripOf(header), null, 'the strip is still there');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(view.cleared, 1);
    assert.equal(dialogOpen(), true, 'Escape closed the dialog too');
    assert.equal(ev.defaultPrevented, true);
    assert.equal(document.activeElement, button, 'focus goes back to the "?"');
    assert.equal(dialog.listenerCount('modal-closed'), 0, 'the strip still listens for its dialog closing');
});

test('with the strip closed, Escape is left to the next layer', () => {
    click(button);
    escape();
    const seen = [];
    const later = (ev) => seen.push(ev.defaultPrevented);
    document.addEventListener('keydown', later, true);
    field.focus();
    const ev = escape();
    document.removeEventListener('keydown', later, true);
    assert.deepEqual(seen, [false]);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(dialogOpen(), false, 'the second Escape is the dialog\'s');
    modalManager.open(dialog, { closeOnBackdrop: false });
});

test('a second click on the "?" closes the strip', () => {
    click(button);
    assert.ok(stripOf(header));
    click(button);
    assert.equal(stripOf(header), null);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(isAnyModalOpen(), true, 'the dialog is still open');
    assert.equal(dialogOpen(), true);
});

test('closing the dialog takes the strip with it', () => {
    click(button);
    modalManager.close(dialog);
    assert.equal(stripOf(header), null);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(dialog.listenerCount('modal-closed'), 0);
    assert.equal(isAnyModalOpen(), false, 'something still counts as open');
    modalManager.open(dialog, { closeOnBackdrop: false });
});

test('a dialog written anew while its strip is open: the old strip is closed with the next click', () => {
    click(button);
    const old = views.at(-1);
    ({ header, button, field } = writeDialog());   // another service opened in the same dialog
    assert.equal(dialog.listenerCount('modal-closed'), 1, 'the old strip should still be waiting here');
    click(button);
    assert.equal(old.cleared, 1, 'the old strip was not closed');
    assert.equal(dialog.listenerCount('modal-closed'), 1, 'only the new strip listens for the dialog closing');
    assert.ok(stripOf(header), 'the new "?" opened its strip');
    // One Escape closes the new strip, and the dialog stays.
    escape();
    assert.equal(stripOf(header), null);
    assert.equal(dialogOpen(), true);
    assert.equal(dialog.listenerCount('modal-closed'), 0);
});

test('a click anywhere cleans up a strip its dialog lost', () => {
    click(button);
    const old = views.at(-1);
    ({ header, button, field } = writeDialog());
    click(field);
    assert.equal(old.cleared, 1);
    assert.equal(dialog.listenerCount('modal-closed'), 0);
    modalManager.close(dialog);
    assert.equal(isAnyModalOpen(), false);
});

console.log(`\n${passed} passed`);
