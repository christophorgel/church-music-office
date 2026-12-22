<?php
/**
 * api/change-password.php — Passwort der angemeldeten Person ändern (Dashboard → Edit Profile).
 *
 * POST {currentPassword, newPassword}  (JSON, Session + CSRF)
 *   → {success:true}  oder 400/401/403 mit {error}
 *
 * Seit 18.10.2026 (Sicherheitsaudit H-3). Vorher schrieb das Dashboard einen im Browser gebildeten,
 * ungesalzenen SHA-256 über den db-proxy in Benutzer.Passwort — ohne das alte Passwort zu kennen.
 * Hier: altes Passwort per password_verify() (wer noch keines hat — Google-/Link-Anmeldung —, setzt sein
 * erstes ohne), Hash serverseitig mit Argon2id, Mitteilung per Mail an die Person, damit eine fremde
 * Änderung auffällt.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/app-session.php';
appSessionStart();

function cpFail(int $code, string $msg): never {
    http_response_code($code);
    echo json_encode(['success' => false, 'error' => $msg]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') cpFail(405, 'Method not allowed');
if (empty($_SESSION['user']['id'])) cpFail(401, 'AUTH_REQUIRED');
if (!empty($_SESSION['scope'])) cpFail(403, 'Not available in this session');   // Timesheet-Link-Sitzung

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

require_once __DIR__ . '/db.php';   // PASSWORD_MIN_LENGTH kommt aus env-loader.php

$input   = json_decode((string)file_get_contents('php://input'), true) ?: [];
$current = (string)($input['currentPassword'] ?? '');
$new     = (string)($input['newPassword'] ?? '');
$userId  = (int)$_SESSION['user']['id'];

if ($new === '' || mb_strlen($new) < PASSWORD_MIN_LENGTH) cpFail(400, 'Password must be at least ' . PASSWORD_MIN_LENGTH . ' characters');
if (mb_strlen($new) > 200) cpFail(400, 'Password is too long');

$pdo = getDB();
$st = $pdo->prepare("SELECT id, Vorname, Email, Passwort FROM Benutzer WHERE id = ? LIMIT 1");
$st->execute([$userId]);
$row = $st->fetch(PDO::FETCH_ASSOC);
if (!$row) cpFail(404, 'User not found');

$stored = trim((string)($row['Passwort'] ?? ''));
if ($stored !== '') {
    // Argon2id (oder ein anderes password_hash-Format); alte SHA-256-Werte gibt es nicht mehr (login.php)
    if ($current === '' || !password_verify($current, $stored)) {
        require_once __DIR__ . '/rate-limiter.php';
        $rl = new RateLimiter();
        $rl->recordFailure($rl->getIdentifier('change-password:' . $userId));
        cpFail(403, 'The current password is not correct');
    }
}
if ($current !== '' && hash_equals($current, $new)) cpFail(400, 'Please choose a different password');

$hash = password_hash($new, PASSWORD_ARGON2ID);
$pdo->prepare("UPDATE Benutzer SET Passwort = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?")
    ->execute([$hash, (string)($_SESSION['user']['email'] ?? 'self'), $userId]);

// Mitteilung an die Person — eine Änderung, die sie nicht selbst gemacht hat, fällt so auf.
try {
    $email = trim((string)($row['Email'] ?? ''));
    if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
        require_once __DIR__ . '/mail-helper.php';
        $church = church_identity()['short'];
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $vorname = trim((string)($row['Vorname'] ?? '')) ?: 'there';
        $when = church_format_instant(church_utc_stamp(church_now()), 'l, F j, Y g:i A', 'UTC');
        $html = "<div style='font-family:Arial,sans-serif;font-size:15px;color:#1f2937'>"
              . "<p>Hi " . $esc($vorname) . ",</p>"
              . "<p>The password of your " . $esc($church) . " Music account was " . ($stored === '' ? 'set' : 'changed') . " on " . $esc($when) . ".</p>"
              . "<p style='color:#6b7280;font-size:13px'>If that was you, there is nothing to do. If not, please reset your password right away and tell the music office.</p>"
              . "</div>";
        sendChurchMail([$email], "Your {$church} Music password was " . ($stored === '' ? 'set' : 'changed'), $html, strip_tags($html), ['noFamilyCopy' => true]);
    }
} catch (Throwable $e) { error_log('[change-password] notice mail: ' . $e->getMessage()); }

echo json_encode(['success' => true]);
