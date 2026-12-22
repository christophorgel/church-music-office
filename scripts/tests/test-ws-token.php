<?php
/**
 * scripts/tests/test-ws-token.php
 * Unit tests for api/ws-token.php: the token a signed-in browser shows the WebSocket server.
 * Its counterpart is tokenValidUntil() in src/server/ws-server.js.
 *
 * Run: php scripts/tests/test-ws-token.php
 */

define('CHURCH_ENV_LOADED', true);   // no instance .env needed: the secret is set here
require_once __DIR__ . '/../../api/ws-token.php';

$failures = 0;
$passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$_ENV['CHURCH_WS_SECRET'] = 'test-secret';
$before = time();
$token = wsTokenFor(7);
[$expires, $mac] = explode('.', $token) + [null, null];

check('"<expires>.<64 hex characters>"', 1, preg_match('/^\d{10}\.[0-9a-f]{64}$/', $token));
check('valid for WS_TOKEN_TTL from now', true, (int)$expires >= $before + WS_TOKEN_TTL && (int)$expires <= time() + WS_TOKEN_TTL);
check('the MAC covers user id and expiry', hash_hmac('sha256', '7.' . $expires, 'test-secret'), $mac);
check('another user gets another MAC for the same expiry', false, hash_hmac('sha256', '8.' . $expires, 'test-secret') === $mac);
check('no user, no token', '', wsTokenFor(0));

$_ENV['CHURCH_WS_SECRET'] = '';
check('no secret configured, no token', '', wsTokenFor(7));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
