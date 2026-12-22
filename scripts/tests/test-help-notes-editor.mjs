/**
 * scripts/tests/test-help-notes-editor.mjs
 * The editor of this church's note on a manual page (help/assets/help.js, administrators only):
 * a text that was not saved is never lost without asking. Signed out or overtaken by someone
 * else, the form stays with the text in it; Cancel and Delete ask first.
 *
 * help.js is a plain script for the page. It runs here as it is, on a small stand-in for the
 * page (just what the editor touches) and with fetch answered by the test.
 *
 * Run: node scripts/tests/test-help-notes-editor.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../help/assets/help.js');
const source = readFileSync(file, 'utf8');

// ── A stand-in for the page ──
class Node {
    constructor(tag) {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.parent = null;
        this.className = '';
        this.id = '';
        this.hidden = false;
        this.disabled = false;
        this.value = '';
        this.listeners = {};
        this.html = null;   // what innerHTML was set to, drawn by the server or the preview
    }
    get classList() {
        const names = () => this.className.split(/\s+/).filter(Boolean);
        return {
            contains: (c) => names().includes(c),
            add: (c) => { if (!names().includes(c)) this.className = [...names(), c].join(' '); },
            remove: (c) => { this.className = names().filter((n) => n !== c).join(' '); },
            toggle: (c, on = !names().includes(c)) => { on ? this.classList.add(c) : this.classList.remove(c); return on; },
        };
    }
    append(...nodes) {
        for (const n of nodes) {
            const node = typeof n === 'string' ? Object.assign(new Node('#text'), { text: n }) : n;
            node.remove();
            node.parent = this;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const c of this.children) c.parent = null;
        this.children = [];
        this.html = null;
        this.append(...nodes);
    }
    remove() {
        if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
        this.parent = null;
    }
    get textContent() { return this.tagName === '#TEXT' ? this.text : (this.html ?? '') + this.children.map((c) => c.textContent).join(''); }
    set textContent(text) { this.replaceChildren(String(text)); }
    get innerHTML() { return this.html ?? ''; }
    set innerHTML(html) { this.replaceChildren(); this.html = html; }
    *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
    matches(selector) {
        if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
        if (selector.startsWith('#')) return this.id === selector.slice(1);
        return this.tagName === selector.toUpperCase();
    }
    querySelectorAll(selector) { return [...this.walk()].filter((n) => n.matches(selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    dispatch(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
    click() { if (!this.disabled) this.dispatch('click'); }
    focus() { page.focused = this; }
    contains(node) { return node === this || [...this.walk()].includes(node); }
}
const el = (tag, props = {}, ...children) => { const n = Object.assign(new Node(tag), props); n.append(...children); return n; };

let page;
/** The manual page as help/index.php draws it for an administrator, with help.js run on it. */
function open({ body = 'Bring your own folder.', html = '<p>Bring your own folder.</p>', answers = [] } = {}) {
    const box = el('section', { id: 'help-church-note', className: 'help-church-note' });
    if (body) {
        box.append(el('h2', { className: 'help-church-note-title' }, 'Notes for St. Example'));
        const shown = el('div', { className: 'help-church-note-body' });
        shown.innerHTML = html;
        box.append(shown, el('p', { className: 'help-church-note-edited' }, 'Last edited by dana@example.test on 10/5/2026'));
    }
    box.append(el('p', { className: 'help-church-note-actions' }, el('button', { type: 'button', className: 'help-note-edit' }, body ? 'Edit note' : 'Add a note for St. Example')));
    const data = el('script', { id: 'help-note-data' }, JSON.stringify({ slug: 'getting-started/sign-in', body, version: body ? 'v1' : '', church: 'St. Example', max: 4000 }));
    const root = el('body', {}, box, data);

    page = { box, root, focused: null, requests: [], answers: [...answers], unload: [], went: [] };
    const location = { origin: 'https://music.example.org', pathname: '/help/', search: '?p=getting-started/sign-in', hash: '' };
    Object.defineProperty(location, 'href', { get: () => 'https://music.example.org/help/?p=getting-started/sign-in', set: (to) => page.went.push(to) });
    location.assign = location.replace = (to) => page.went.push(to);
    const context = {
        document: {
            referrer: '',
            createElement: (tag) => new Node(tag),
            getElementById: (id) => root.querySelector('#' + id),
            querySelector: (selector) => (selector === 'meta[name="csrf-token"]' ? { content: 'token' } : root.querySelector(selector)),
            querySelectorAll: (selector) => root.querySelectorAll(selector),
            addEventListener: () => {},
        },
        window: { addEventListener: (type, fn) => { if (type === 'beforeunload') page.unload.push(fn); }, matchMedia: () => ({ matches: false }) },
        location,
        sessionStorage: { getItem: () => null, setItem: () => {} },
        fetch: async (url, options = {}) => {
            page.requests.push({ url, body: options.body ? JSON.parse(options.body) : null });
            const [status, json] = page.answers.shift() ?? [500, {}];
            return { status, ok: status >= 200 && status < 300, json: async () => json };
        },
        URL, JSON, Error, Promise, console,
    };
    vm.runInNewContext(source, context, { filename: file });
    return page;
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const button = (label) => page.box.querySelectorAll('button').find((b) => b.textContent === label && !b.hidden && !hiddenAbove(b));
const hiddenAbove = (node) => { for (let n = node.parent; n; n = n.parent) if (n.hidden) return true; return false; };
const area = () => page.box.querySelector('textarea');
const status = () => page.box.querySelectorAll('.help-note-status').map((s) => s.textContent).join(' ');
const confirmRow = () => page.box.querySelector('.help-note-confirm');
function type(text) { area().value = text; area().dispatch('input'); }
/** Would the browser ask before the page is left? */
function asksBeforeLeaving() {
    let asked = false;
    for (const fn of page.unload) fn({ preventDefault: () => { asked = true; }, set returnValue(v) { asked = true; } });
    return asked;
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}

await test('Edit note opens the form with the saved text', async () => {
    open();
    button('Edit note').click();
    assert.equal(area().value, 'Bring your own folder.');
    assert.equal(page.focused, area());
    assert.ok(button('Save') && button('Preview') && button('Cancel') && button('Delete note'));
    assert.equal(asksBeforeLeaving(), false, 'nothing changed yet');
});

await test('signed out while writing: says so, stays on the page, keeps the text', async () => {
    open({ answers: [[401, { error: 'UNAUTHENTICATED' }]] });
    button('Edit note').click();
    type('Bring your own folder, and a pencil.');
    button('Save').click();
    await settle();
    assert.deepEqual(page.went, [], 'not sent to the sign-in page');
    assert.equal(area().value, 'Bring your own folder, and a pencil.');
    assert.equal(status(), 'You are signed out. Copy your text, sign in again, then reload this page and paste it. Your text is still here.');
    assert.equal(button('Save').disabled, false, 'Save can be tried again');
    assert.equal(asksBeforeLeaving(), true, 'the text is not saved: leaving still asks');
    assert.deepEqual(page.requests.map((r) => r.body), [{ slug: 'getting-started/sign-in', body: 'Bring your own folder, and a pencil.', version: 'v1' }]);
});

await test('someone else saved in between: the text stays, with what happened', async () => {
    const changed = 'Someone else changed this note while you were writing. Copy your text, reload the page, and add it again.';
    open({ answers: [[409, { error: 'CHANGED', message: changed }]] });
    button('Edit note').click();
    type('My version.');
    button('Save').click();
    await settle();
    assert.equal(area().value, 'My version.');
    assert.equal(status(), changed + ' Your text is still here.');
    assert.equal(button('Save').textContent, 'Save');
    assert.equal(asksBeforeLeaving(), true);
});

await test('Cancel with changed text asks first; Keep editing keeps it', async () => {
    open();
    button('Edit note').click();
    type('Half a thought');
    button('Cancel').click();
    assert.equal(confirmRow().hidden, false);
    assert.equal(confirmRow().textContent, 'Discard what you changed? DiscardKeep editing');
    assert.ok(area(), 'the form is still there');
    button('Keep editing').click();
    assert.equal(confirmRow().hidden, true);
    assert.equal(area().value, 'Half a thought');
    assert.equal(page.focused, area());
});

await test('Discard puts the note back as it was shown', async () => {
    open();
    button('Edit note').click();
    type('Half a thought');
    button('Cancel').click();
    button('Discard').click();
    assert.equal(area(), null);
    assert.equal(page.box.querySelector('.help-church-note-body').innerHTML, '<p>Bring your own folder.</p>');
    assert.equal(page.box.querySelector('.help-church-note-edited').textContent, 'Last edited by dana@example.test on 10/5/2026');
    assert.ok(button('Edit note'));
    assert.equal(asksBeforeLeaving(), false);
    assert.deepEqual(page.requests, []);
});

await test('Cancel without a change leaves at once', async () => {
    open();
    button('Edit note').click();
    type('Bring your own folder.');   // typed back to what it was
    button('Cancel').click();
    assert.equal(area(), null);
    assert.ok(button('Edit note'));
});

await test('Delete note asks first, and deletes only on Yes', async () => {
    open({ answers: [[200, { ok: true, deleted: true, version: '', note: null }]] });
    button('Edit note').click();
    button('Delete note').click();
    assert.equal(confirmRow().hidden, false);
    assert.equal(confirmRow().textContent, 'Delete this note for everyone at St. Example? Yes, deleteKeep editing');
    assert.deepEqual(page.requests, [], 'nothing sent yet');
    button('Keep editing').click();
    assert.ok(area());
    button('Delete note').click();
    button('Yes, delete').click();
    await settle();
    assert.deepEqual(page.requests.map((r) => r.body), [{ slug: 'getting-started/sign-in', body: '', version: 'v1' }]);
    assert.equal(area(), null);
    assert.equal(page.box.querySelector('.help-church-note-body'), null, 'no box for a note that is gone');
    assert.equal(page.box.classList.contains('is-empty'), true);
    assert.equal(status(), 'Note deleted.');
    assert.ok(button('Add a note for St. Example'));
});

await test('a delete that uncovers the note kept under a former address says so and shows it', async () => {
    open({ answers: [[200, { ok: true, deleted: true, version: 'v2', note: { html: '<p>From the merged page.</p>', body: 'From the merged page.', edited: 'by eli@example.test on 10/1/2026' } }]] });
    button('Edit note').click();
    button('Delete note').click();
    button('Yes, delete').click();
    await settle();
    assert.equal(status(), 'Note deleted. This page now shows the note it had under its former address.');
    assert.equal(page.box.querySelector('.help-church-note-body').innerHTML, '<p>From the merged page.</p>');
    button('Edit note').click();
    assert.equal(area().value, 'From the merged page.', 'the form starts from the note now shown');
});

await test('Save: the note as the server drew it, and the next save starts from its version', async () => {
    open({ answers: [
        [200, { ok: true, deleted: false, version: 'v2', note: { html: '<p>New <strong>text</strong>.</p>', body: 'New **text**.', edited: 'by dana@example.test on 10/15/2026' } }],
        [200, { ok: true, deleted: false, version: 'v3', note: { html: '<p>Again.</p>', body: 'Again.', edited: '' } }],
    ] });
    button('Edit note').click();
    type('New **text**.');
    button('Save').click();
    assert.equal(button('Saving…').disabled, true, 'busy while saving');
    await settle();
    assert.equal(status(), 'Saved.');
    assert.equal(page.box.querySelector('.help-church-note-body').innerHTML, '<p>New <strong>text</strong>.</p>');
    assert.equal(page.box.querySelector('.help-church-note-edited').textContent, 'Last edited by dana@example.test on 10/15/2026');
    assert.equal(asksBeforeLeaving(), false);
    button('Edit note').click();
    type('Again.');
    button('Save').click();
    await settle();
    assert.equal(page.requests[1].body.version, 'v2');
});

await test('Preview shows the note as the server renders it, and hides it again', async () => {
    open({ answers: [[200, { html: '<p><strong>Bold</strong></p>' }], [200, { html: '' }]] });
    button('Edit note').click();
    type('**Bold**');
    button('Preview').click();
    await settle();
    const preview = page.box.querySelector('.help-note-preview');
    assert.deepEqual(page.requests[0], { url: '/api/help.php?action=note-preview', body: { body: '**Bold**' } });
    assert.equal(preview.hidden, false);
    assert.equal(preview.innerHTML, '<p><strong>Bold</strong></p>');
    button('Hide preview').click();
    assert.equal(preview.hidden, true);
    type('[x]: http://example.org');
    button('Preview').click();
    await settle();
    assert.equal(preview.innerHTML, '<p><em>Nothing to show yet.</em></p>');
    assert.equal(area().value, '[x]: http://example.org', 'the text stays in the form');
});

await test('a page without a note: the form starts empty, with no Delete', async () => {
    open({ body: '' });
    button('Add a note for St. Example').click();
    assert.equal(area().value, '');
    assert.equal(button('Delete note'), undefined);
});

console.log(`\n${passed} passed`);
