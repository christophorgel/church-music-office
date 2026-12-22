/**
 * scripts/tests/test-password-check.mjs
 * Unit tests for /src/core/password-check.js: when a form may send a new password, and that a
 * form which lost the shortest length refuses instead of letting anything through.
 *
 * Run: node scripts/tests/test-password-check.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { checkNewPassword } = await import('file://' + resolve(here, '../../src/core/password-check.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

const RELOAD = 'Could not check the password. Please reload the page and try again.';

test('one character short is refused, the exact length passes', () => {
    assert.equal(checkNewPassword('Abcdef7', 'Abcdef7', '8'), 'Password must be at least 8 characters.');
    assert.equal(checkNewPassword('Abcdef78', 'Abcdef78', '8'), null);
});

test('the message names the length the form was given', () => {
    assert.equal(checkNewPassword('Abcdef789', 'Abcdef789', '10'), 'Password must be at least 10 characters.');
    assert.equal(checkNewPassword('Abcdef7890', 'Abcdef7890', 10), null);
});

test('two different entries are refused', () => {
    assert.equal(checkNewPassword('Abcdef78', 'Abcdef79', '8'), 'Passwords do not match.');
    assert.equal(checkNewPassword('Abcdef78', '', '8'), 'Passwords do not match.');
});

test('too short is reported before a mismatch', () => {
    assert.equal(checkNewPassword('abc', 'abd', '8'), 'Password must be at least 8 characters.');
});

test('a form without a usable length refuses every password', () => {
    for (const raw of [undefined, null, '', '  ', 'abc', '0', 0, '-1', '8.5', NaN, Infinity, true, [], {}]) {
        assert.equal(checkNewPassword('a long enough password', 'a long enough password', raw), RELOAD, `raw: ${JSON.stringify(raw)}`);
    }
});

console.log(`\n${passed} passed`);
