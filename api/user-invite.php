<?php
/**
 * api/user-invite.php — Einladung / Passwort-Link für einen Benutzer, vom Admin ausgelöst.
 *
 * POST {user_id} → {success, email, expires}
 *
 * Anders als der öffentliche Forgot-Password-Flow (app-password-reset.php):
 *  - nur Admin, mit CSRF
 *  - gezielt per Benutzer-ID, Antwort nennt Fehler ehrlich (inaktiv, keine E-Mail)
 *  - Link gilt 7 Tage, Mail ist eine Einladung („Set up your account") statt „Reset"
 * Token/Ablauf im Format, das /api/password-reset.php beim Setzen erwartet
 * (ResetTokenExpires = YYYY-MM-DD, gilt bis Tagesende).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['success' => false, 'error' => 'Not authenticated']));
}
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die(json_encode(['success' => false, 'error' => 'Admin only']));
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['success' => false, 'error' => 'Method not allowed']));
}
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-scores-lib.php';   // appConfigGet
require_once __DIR__ . '/mail-helper.php';      // sendChurchMail, churchMailProvider

require_once __DIR__ . '/user-invite-config.php';   // USER_INVITE_VALIDITY_DAYS
// Adresse der eigenen Instanz (APP_URL); der alte Server the old host ist tot.
require_once __DIR__ . '/env-loader.php';
define('USER_INVITE_DEFAULT_BASE_URL', church_identity()['url']);

$input  = json_decode((string)file_get_contents('php://input'), true);
$userId = (int)($input['user_id'] ?? 0);
if ($userId < 1) {
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'user_id required']));
}

try {
    $pdo = getDB();
    $st = $pdo->prepare("SELECT id, Vorname, Email, Aktiv, AccessRole FROM Benutzer WHERE id = ? LIMIT 1");
    $st->execute([$userId]);
    $user = $st->fetch(PDO::FETCH_ASSOC);
    if (!$user) {
        http_response_code(404);
        die(json_encode(['success' => false, 'error' => 'User not found']));
    }
    if ($user['Aktiv'] === 0 || $user['Aktiv'] === '0') {
        http_response_code(409);
        die(json_encode(['success' => false, 'error' => 'This user is inactive — activate them first']));
    }
    if (($user['AccessRole'] ?? '') === 'contact') {
        http_response_code(409);
        die(json_encode(['success' => false, 'error' => 'This person is a contact only — change the role to give them a login']));
    }
    $email = trim((string)($user['Email'] ?? ''));
    if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        http_response_code(409);
        die(json_encode(['success' => false, 'error' => 'This user has no valid email address']));
    }

    $token     = bin2hex(random_bytes(32));
    $expiresAt = church_today('+' . USER_INVITE_VALIDITY_DAYS . ' days');
    // Nur der Hash in die DB (api/password-reset.php hasht beim Nachschlagen); der Link trägt das Token.
    $pdo->prepare("UPDATE Benutzer SET ResetToken = ?, ResetTokenExpires = ? WHERE id = ?")
        ->execute([hash('sha256', $token), $expiresAt, $userId]);

    $baseUrl  = appConfigGet($pdo, 'password_reset_base_url', USER_INVITE_DEFAULT_BASE_URL);
    $link     = rtrim((string)$baseUrl, '/') . '/reset-password.php?token=' . $token;
    $church   = appConfigGet($pdo, 'church_name', 'St. Ignatius Music');
    $expiryUs = church_format_day($expiresAt, 'm/d/Y');   // ein Tag der Pfarrei

    $esc      = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $vorname  = trim((string)($user['Vorname'] ?? '')) ?: 'there';

    $subject = 'Set up your ' . $church . ' music account';
    $html = "<div style='font-family:Arial,sans-serif;font-size:15px;color:#1f2937'>"
          . "<p>Hi " . $esc($vorname) . ",</p>"
          . "<p>An account has been set up for you in the " . $esc($church) . " music app. Please choose your password to get started.</p>"
          . "<p><a href='" . $esc($link) . "' style='display:inline-block;padding:10px 18px;background:#1E3A5F;color:#fff;text-decoration:none;border-radius:6px'>Choose your password</a></p>"
          . "<p>You sign in with: <strong>" . $esc($email) . "</strong></p>"
          . "<p>Or copy this link into your browser:<br><span style='color:#4b5563'>" . $esc($link) . "</span></p>"
          . "<p style='color:#6b7280;font-size:13px'>This link is valid until " . $esc($expiryUs) . ".</p>"
          . "</div>";
    $text = "Hi {$vorname},\n\nAn account has been set up for you in the {$church} music app. Choose your password here:\n{$link}\n\nYou sign in with: {$email}\nThis link is valid until {$expiryUs}.";

    $res = sendChurchMail([$email], $subject, $html, $text, ['noFamilyCopy' => true]);   // Link nur für die Person selbst
    $logDir = __DIR__ . '/../logs';
    @file_put_contents($logDir . '/password-reset.log',
        church_log_stamp() . ' [invite] ' . (empty($res['ok']) ? 'FAILED ' : 'sent ') . $email
        . ' by ' . ($_SESSION['user']['email'] ?? '?') . (empty($res['ok']) ? ': ' . ($res['error'] ?? '?') : '') . "\n", FILE_APPEND);

    if (empty($res['ok'])) {
        http_response_code(502);
        die(json_encode(['success' => false, 'error' => 'The email could not be sent']));
    }
    echo json_encode(['success' => true, 'email' => $email, 'expires' => $expiresAt]);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['success' => false, 'error' => 'An error occurred']);
}
