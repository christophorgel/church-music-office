/**
 * scripts/tests/test-ws-token.mjs
 * The WebSocket server's side of the token (src/server/ws-token.js), checked against tokens the
 * PHP side really hands out (api/ws-token.php), so that the two cannot drift apart unnoticed.
 *
 * Run: node scripts/tests/test-ws-token.mjs
 */

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const { tokenValidUntil } = createRequire(import.meta.url)(resolve(root, 'src/server/ws-token.js'));

const SECRET = 'test-secret';
let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

/** A token from api/ws-token.php for `userId`, made by PHP itself. */
function phpToken(userId) {
    const code = `define('CHURCH_ENV_LOADED', true); $_ENV['CHURCH_WS_SECRET'] = '${SECRET}'; require '${resolve(root, 'api/ws-token.php')}'; echo wsTokenFor(${userId});`;
    const run = spawnSync('php', ['-r', code], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
}
/** A token with any expiry, built the way the PHP side builds it. */
const tokenUntil = (userId, expires, secret = SECRET) => `${expires}.${createHmac('sha256', secret).update(`${userId}.${expires}`).digest('hex')}`;
const now = Date.now();
const inAnHour = Math.floor(now / 1000) + 3600;

const token = phpToken(7);

test('a token from PHP is accepted for its user, until its expiry', () => {
    const until = tokenValidUntil(SECRET, 7, token);
    assert.equal(until, Number(token.split('.')[0]));
    assert.ok(until * 1000 > now + 3500 * 1000 && until * 1000 <= Date.now() + 3600 * 1000);
});

test('the user id may arrive as a number or as its text', () => {
    assert.ok(tokenValidUntil(SECRET, '7', token) > 0);
});

test('not for another user', () => {
    assert.equal(tokenValidUntil(SECRET, 8, token), 0);
    assert.equal(tokenValidUntil(SECRET, 70, token), 0);
});

test('not with another secret, and not without one', () => {
    assert.equal(tokenValidUntil('other-secret', 7, token), 0);
    assert.equal(tokenValidUntil('', 7, tokenUntil(7, inAnHour, '')), 0);
});

test('a changed expiry or MAC is refused', () => {
    const [expires, mac] = token.split('.');
    assert.equal(tokenValidUntil(SECRET, 7, `${Number(expires) + 60}.${mac}`), 0);
    assert.equal(tokenValidUntil(SECRET, 7, `${expires}.${mac.slice(0, -1)}${mac.endsWith('0') ? '1' : '0'}`), 0);
    assert.equal(tokenValidUntil(SECRET, 7, `${expires}.${mac.slice(0, 40)}`), 0);
});

test('a token that has run out is refused, one second before the end it is not', () => {
    const t = tokenUntil(7, inAnHour);
    assert.equal(tokenValidUntil(SECRET, 7, t, (inAnHour - 1) * 1000), inAnHour);
    assert.equal(tokenValidUntil(SECRET, 7, t, inAnHour * 1000), 0);
    assert.equal(tokenValidUntil(SECRET, 7, tokenUntil(7, Math.floor(now / 1000) - 5)), 0);
});

test('the earlier token without an end (the MAC of the user id alone) is refused', () => {
    assert.equal(tokenValidUntil(SECRET, 7, createHmac('sha256', SECRET).update('7').digest('hex')), 0);
});

test('anything that is not a token is refused without an error', () => {
    for (const bad of [undefined, null, '', '.', 'abc', '123.', '.abc', 12345, {}, [], `${inAnHour}`, `1e9.${'a'.repeat(64)}`, `-${inAnHour}.x`]) {
        assert.equal(tokenValidUntil(SECRET, 7, bad), 0, String(bad));
    }
});

console.log(`\n${passed} passed`);
