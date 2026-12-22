<?php
/**
 * api/ws-token.php — the token a signed-in browser shows the WebSocket server.
 *
 * "<expires>.<HMAC-SHA256 of '<userId>.<expires>' with CHURCH_WS_SECRET>", valid for
 * WS_TOKEN_TTL seconds. The WebSocket server (src/server/ws-server.js) has no access to the
 * sessions, so the token says who the browser is and until when. login.php and session.php hand
 * one out, and every heartbeat brings a fresh one: someone whose session has ended, or whose
 * account was switched off, is out when the last token they were given runs out.
 */

const WS_TOKEN_TTL = 3600;

function wsTokenFor(int $userId): string {
    require_once __DIR__ . '/env-loader.php';
    $secret = $_ENV['CHURCH_WS_SECRET'] ?? '';
    if ($secret === '' || $userId < 1) return '';
    $expires = time() + WS_TOKEN_TTL;
    return $expires . '.' . hash_hmac('sha256', $userId . '.' . $expires, $secret);
}
