<?php
/**
 * api/app-password-reset.php — Forgot-Password-Request der iPad-App.
 *
 * Schritt 1 des Resets aus der App (Schritt 2 = bestehende Web-Seite
 * /reset-password.php, die der Mail-Link öffnet → POST /api/password-reset.php).
 *
 * POST  {identifier}   identifier = E-Mail
 *       → 200 {success:true, message:"…"}  (IMMER generisch — Anti-Enumeration)
 *
 * Kein Auth, kein CSRF (öffentlicher Flow). Rate-Limiting wie login.php/app-token.php.
 * Token + Ablauf (ResetTokenExpires: der Moment in UTC, 'Y-m-d H:i:s'; Einladung und Web-Link
 * speichern einen Tag, church_link_expired() liest beides) werden in Benutzer gespeichert —
 * exakt im Format, das /api/password-reset.php zum Setzen erwartet (Datum YYYY-MM-DD,
 * Token gilt bis Tagesende). Mail-Versand via sendChurchMail (Gmail/Make).
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type')) {
    http_response_code(403);
    die(json_encode(['success' => false, 'error' => 'Origin not allowed']));
}
handlePreflight();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['success' => false, 'error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-scores-lib.php';   // appConfigGet
require_once __DIR__ . '/mail-helper.php';      // sendChurchMail, churchMailProvider

const APP_RESET_VALIDITY_HOURS = 2;
// Adresse der eigenen Instanz (APP_URL); der alte Server the old host ist tot.
require_once __DIR__ . '/env-loader.php';
define('APP_RESET_DEFAULT_BASE_URL', church_identity()['url']);

// Generische Antwort — verrät NIE, ob ein Account existiert (Anti-Enumeration).
function appResetGenericOk(): never {
    echo json_encode([
        'success' => true,
        'message' => 'If an account exists, you will receive an email shortly.',
    ]);
    exit;
}

function appResetLog(string $line): void {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0755, true);
    @file_put_contents($logDir . '/password-reset.log',
        church_log_stamp() . ' [app] ' . $line . "\n", FILE_APPEND);
}

$input      = json_decode((string)file_get_contents('php://input'), true);
$identifier = trim((string)($input['identifier'] ?? ''));
$fromMobile = (($input['source'] ?? '') === 'mobile');   // Handy-App: Reset-Seite verlinkt zurück zu /mobile/

if ($identifier === '') {
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'Please enter your email']));
}

// Rate-Limiting (gleicher Mechanismus wie login.php / app-token.php)
require_once __DIR__ . '/rate-limiter.php';
$rateLimiter = new RateLimiter();
$rateLimitId = $rateLimiter->getIdentifier('pwreset:' . strtolower($identifier));
$rateCheck   = $rateLimiter->check($rateLimitId);
if (!$rateCheck['allowed']) {
    http_response_code(429);
    die(json_encode(['success' => false, 'error' => $rateCheck['message'], 'retry_after' => $rateCheck['retry_after']]));
}

try {
    $pdo = getDB();

    // User per E-Mail (case-insensitiv, getrimmt) — wie beim Login.
    $st = $pdo->prepare(
        "SELECT id, Vorname, Email, Aktiv, AccessRole
           FROM Benutzer
          WHERE LOWER(TRIM(Email)) = ?
          LIMIT 1"
    );
    $st->execute([strtolower($identifier)]);
    $user = $st->fetch(PDO::FETCH_ASSOC);

    // Jeder Misserfolg zählt fürs Rate-Limit; die Antwort bleibt generisch.
    // Kontakt (AccessRole 'contact') bekommt nie einen Passwort-Link — wie inaktiv
    $isActive = $user ? !($user['Aktiv'] === 0 || $user['Aktiv'] === '0' || $user['Aktiv'] === false
                          || ($user['AccessRole'] ?? '') === 'contact') : false;
    $email    = $user ? trim((string)($user['Email'] ?? '')) : '';

    // JEDE Anfrage zählt — auch die erfolgreiche. Vorher löschte recordSuccess() den Zähler für bekannte
    // Adressen: unbegrenzte Reset-Mails an ein Mitglied und ein Orakel, welche Adressen existieren
    // (Sicherheitsaudit H-2/H-5, 18.10.2026). Der Konto-Zähler im RateLimiter begrenzt zusätzlich je Adresse.
    $rateLimiter->recordFailure($rateLimitId);
    if (!$user || !$isActive || $email === '') {
        appResetLog('request for unknown/inactive/no-email identifier: ' . preg_replace('/\s+/', ' ', $identifier));
        appResetGenericOk();
    }

    // Token + Ablauf: der Moment in UTC ('Y-m-d H:i:s'), so lange wie die Mail sagt.
    // /api/password-reset.php liest beides, diesen Moment und den Tag der anderen Links.
    $token     = bin2hex(random_bytes(32)); // 64 hex
    $expires   = church_now()->modify('+' . APP_RESET_VALIDITY_HOURS . ' hours');
    $expiresAt = church_utc_stamp($expires);
    $expiryTxt = $expires->format('m/d/Y g:i A');

    // Nur der Hash in die DB; der Link trägt das Token (api/password-reset.php hasht beim Nachschlagen).
    $upd = $pdo->prepare("UPDATE Benutzer SET ResetToken = ?, ResetTokenExpires = ? WHERE id = ?");
    $upd->execute([hash('sha256', $token), $expiresAt, (int)$user['id']]);

    $baseUrl   = appConfigGet($pdo, 'password_reset_base_url', APP_RESET_DEFAULT_BASE_URL);
    $resetLink = rtrim((string)$baseUrl, '/') . '/reset-password.php?token=' . $token . ($fromMobile ? '&m=1' : '');

    $esc     = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $vorname = trim((string)($user['Vorname'] ?? '')) ?: 'there';
    $hours   = (int)APP_RESET_VALIDITY_HOURS;
    $church  = church_identity()['short'];
    $subject = "Reset your {$church} Music password";
    $html = "<div style='font-family:Arial,sans-serif;font-size:15px;color:#1f2937'>"
          . "<p>Hi " . $esc($vorname) . ",</p>"
          . "<p>We received a request to reset your password for the " . $esc($church) . " Music app.</p>"
          . "<p><a href='" . $esc($resetLink) . "' style='display:inline-block;padding:10px 18px;background:#4f46e5;color:#fff;text-decoration:none;border-radius:6px'>Reset password</a></p>"
          . "<p>Or copy this link into your browser:<br><span style='color:#4b5563'>" . $esc($resetLink) . "</span></p>"
          . "<p style='color:#6b7280;font-size:13px'>This link expires in {$hours} hours (" . $esc($expiryTxt) . "). If you didn't request this, you can safely ignore this email.</p>"
          . "</div>";
    $text = "Hi {$vorname},\n\nReset your {$church} Music password:\n{$resetLink}\n\nThis link expires in {$hours} hours ({$expiryTxt}). If you didn't request this, ignore this email.";

    $res = sendChurchMail([$email], $subject, $html, $text, ['noFamilyCopy' => true]);   // Link nur für die Person selbst
    if (empty($res['ok'])) {
        appResetLog('mail send FAILED for ' . $email . ': ' . ($res['error'] ?? '?'));
    } else {
        appResetLog('reset mail sent to ' . $email . ' (provider=' . churchMailProvider() . ')');
    }

    appResetGenericOk();

} catch (\Throwable $e) {
    appResetLog('ERROR: ' . $e->getMessage());
    http_response_code(500);
    die(json_encode(['success' => false, 'error' => 'An error occurred. Please try again later.']));
}
