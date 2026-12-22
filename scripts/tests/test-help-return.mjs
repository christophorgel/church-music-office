/**
 * scripts/tests/test-help-return.mjs
 * Unit tests for /src/core/help-return.js: after sign-in, ?next=… may only lead to a page of
 * the user manual on this site.
 *
 * Run: node scripts/tests/test-help-return.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { helpReturnTarget, helpReturnParam, followHelpReturn } = await import('file://' + resolve(here, '../../src/core/help-return.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

const origin = 'https://music.example.org';
const target = (search) => helpReturnTarget(search, origin);
const next = (value) => target('?next=' + encodeURIComponent(value));

test('a page of the manual', () => {
    assert.equal(next('/help/?p=services/add'), '/help/?p=services/add');
    assert.equal(next('/help/?p=getting-started'), '/help/?p=getting-started');
    assert.equal(next('/help/'), '/help/');
    assert.equal(next('/help/?p=getting-started/sign-in#reset-your-password'), '/help/?p=getting-started/sign-in#reset-your-password');
});

test('a heading named beside next: the browser keeps #… across the redirect to sign-in', () => {
    const search = '?next=' + encodeURIComponent('/help/?p=getting-started/sign-in');
    assert.equal(helpReturnTarget(search, origin, '#reset-your-password'), '/help/?p=getting-started/sign-in#reset-your-password');
    assert.equal(helpReturnTarget(search, origin, '#/services'), '/help/?p=getting-started/sign-in', 'a route of the app is not a heading');
    assert.equal(helpReturnTarget(search, origin, '#"><script>'), '/help/?p=getting-started/sign-in');
    assert.equal(helpReturnTarget('?next=' + encodeURIComponent('/help/?p=a/b#one'), origin, '#two'), '/help/?p=a/b#one', 'the one inside next comes first');
    assert.equal(helpReturnTarget('', origin, '#steps'), null, 'a heading alone leads nowhere');
    assert.equal(helpReturnParam(search, origin, '#steps'), '&next=' + encodeURIComponent('/help/?p=getting-started/sign-in#steps'));
});

test('in the browser: the heading beside next is taken from the address bar', () => {
    let went = null;
    globalThis.location = { search: '?next=%2Fhelp%2F%3Fp%3Da%2Fb', origin, hash: '#steps', replace: (to) => { went = to; } };
    try {
        assert.equal(helpReturnParam(), '&next=' + encodeURIComponent('/help/?p=a/b#steps'));
        assert.equal(followHelpReturn(), true);
        assert.equal(went, '/help/?p=a/b#steps');
        went = null;
        globalThis.location.search = '?desktop=1';
        assert.equal(followHelpReturn(), false);
        assert.equal(went, null);
    } finally {
        delete globalThis.location;
    }
});

test('the address is built again from its parts: nothing else travels along', () => {
    assert.equal(next('/help/?p=services/add&all=1&x=%3Cscript%3E'), '/help/?p=services/add');
    assert.equal(next('/help/?all=1'), '/help/');
    assert.equal(next('/help/?p=services#"><script>'), '/help/?p=services');
});

test('next among other parameters', () => {
    assert.equal(target('?desktop=1&next=%2Fhelp%2F%3Fp%3Dservices'), '/help/?p=services');
});

test('no next, no target', () => {
    assert.equal(target(''), null);
    assert.equal(target('?desktop=1'), null);
    assert.equal(target('?next='), null);
    assert.equal(target(null), null);
});

test('another part of the app is not followed', () => {
    for (const path of ['/', '/index.php', '/api/logout.php', '/helpless', '/help', '/mobile/', '/uploads/x.pdf']) {
        assert.equal(next(path), null, path);
    }
});

test('only the manual\'s own address form is followed, not other paths under /help/', () => {
    for (const path of ['/help/services/add', '/help/content/index.md', '/help/assets/help.js', '/help/index.php?p=services']) {
        assert.equal(next(path), null, path);
    }
});

test('a page name that is not one is not followed', () => {
    for (const page of ['../../api/logout.php', 'Services', 'a b', 'a/b/c', 'a//b', 'services/', '%2e%2e', 'a'.repeat(130)]) {
        assert.equal(next('/help/?p=' + page), null, page);
    }
});

test('another site is not followed', () => {
    for (const value of [
        'https://evil.example/help/', '//evil.example/help/', 'http://music.example.org/help/',
        '/\\evil.example/help/', '\\\\evil.example/help/', 'javascript:alert(1)', 'help/?p=services',
        'https:/help/', '/help/\n//evil.example', ' /help/',
    ]) {
        assert.equal(next(value), null, JSON.stringify(value));
    }
});

test('a path that climbs out of the manual is not followed, encoded or not', () => {
    for (const value of [
        '/help/../api/logout.php', '/help/%2e%2e/api/logout.php', '/help/..',
        '/help/..%2f..%2fapi/logout.php', '/help/..%2F..%2Fmobile/', '/help/..%5capi/x', '/help/%2e%2e%2fapi/x',
    ]) {
        assert.equal(next(value), null, value);
    }
});

test('an absurdly long value is not followed', () => {
    assert.equal(next('/help/?p=' + 'a'.repeat(400)), null);
});

test('a reload before sign-in keeps the manual page, and only that', () => {
    assert.equal(helpReturnParam('?next=%2Fhelp%2F%3Fp%3Dservices%2Fadd', origin, ''), '&next=%2Fhelp%2F%3Fp%3Dservices%2Fadd');
    assert.equal(helpReturnParam('?_v=1&next=%2Fhelp%2F', origin, ''), '&next=%2Fhelp%2F');
    assert.equal(helpReturnParam('?next=%2F%2Fevil.example%2Fhelp%2F', origin, ''), '');
    assert.equal(helpReturnParam('?desktop=1', origin, ''), '');
    assert.equal(helpReturnParam('', origin, ''), '');
});

console.log(`\n${passed} passed`);
