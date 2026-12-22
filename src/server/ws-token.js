/**
 * src/server/ws-token.js — checks the token a browser shows the WebSocket server.
 *
 * Counterpart of api/ws-token.php, which hands the tokens out:
 * "<expires>.<HMAC-SHA256 of '<userId>.<expires>' with CHURCH_WS_SECRET>".
 */

const crypto = require('crypto');

/**
 * Unix time (seconds) until which `token` proves that the browser is user `userId`, 0 if it
 * does not: not a token, made for someone else or with another secret, or run out.
 */
function tokenValidUntil(secret, userId, token, now = Date.now()) {
  if (!secret || typeof token !== 'string') return 0;
  const [expires, mac] = token.split('.');
  if (!/^\d{9,11}$/.test(expires || '') || !mac) return 0;
  const expected = crypto.createHmac('sha256', secret).update(`${userId}.${expires}`).digest('hex');
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, Buffer.from(expected))) return 0;
  return Number(expires) * 1000 > now ? Number(expires) : 0;
}

module.exports = { tokenValidUntil };
