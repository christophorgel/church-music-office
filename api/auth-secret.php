<?php
/**
 * api/auth-secret.php — AUTH_SECRET für Datei-Tokens (Downloads im iframe, Annotationen, Seating,
 * Noten-Links in Mails).
 *
 * Fehlt das Secret, gibt es KEINEN statischen Fallback (der war erratbar): pro Request ein
 * Zufallswert → Token-Auth schlägt fehl, Session-Auth bleibt nutzbar.
 * env-loader.php wird erst beim ersten Aufruf geladen — Endpunkte, die nur per Session
 * authentifizieren, brauchen die .env dafür nicht.
 *
 * Datei-Token (seit 18.10.2026, Sicherheitsaudit M-5): "<userId>.<expires>.<HMAC-SHA256>" — an die
 * Person gebunden und CHURCH_FILE_TOKEN_TTL Sekunden gültig. Vorher war es sha256(secret . Tag):
 * für alle Nutzer gleich, 24 h gültig, in URLs und Browser-History sichtbar.
 */

const CHURCH_FILE_TOKEN_TTL = 12 * 3600;

function churchAuthSecret(): string {
    static $secret = null;
    if ($secret !== null) return $secret;

    require_once __DIR__ . '/env-loader.php';
    $secret = trim((string)($_ENV['AUTH_SECRET'] ?? ''));
    if ($secret === '') {
        error_log('ERROR: AUTH_SECRET not configured — token links and token auth will not work');
        $secret = bin2hex(random_bytes(32));
    }
    return $secret;
}

/** Datei-Token für eine angemeldete Person. */
function churchFileToken(int $userId): string {
    if ($userId < 1) return '';
    $expires = time() + CHURCH_FILE_TOKEN_TTL;
    return $userId . '.' . $expires . '.' . hash_hmac('sha256', 'file:' . $userId . '.' . $expires, churchAuthSecret());
}

/** Prüft ein Datei-Token; liefert die Benutzer-ID oder 0. */
function churchFileTokenUser(?string $token): int {
    if (!is_string($token) || !preg_match('/^(\d{1,10})\.(\d{10})\.([a-f0-9]{64})$/', $token, $m)) return 0;
    if ((int)$m[2] < time()) return 0;
    $expected = hash_hmac('sha256', 'file:' . $m[1] . '.' . $m[2], churchAuthSecret());
    return hash_equals($expected, $m[3]) ? (int)$m[1] : 0;
}
