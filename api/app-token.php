<?php
/**
 * api/app-token.php — Login der iPad-App (IPAD-APP-PLAN.md A2, API-Vertrag §3).
 *
 * POST   {username, password[, legacyHash, deviceName]}
 *        → 200 {token, user:{id, Vorname, Nachname, Email, Kantor, SectionLeader, Admin}}
 *        → 401 {"error": "Invalid credentials"}
 * DELETE (Authorization: Bearer <token>) → {success:true}  (Logout/Revoke)
 *
 * Passwort-Prüfung wie login.php (Argon2id; Legacy-SHA256 mit Auto-Migration).
 * Rate-Limiting wie login.php. Kein CSRF (kein Cookie — reine Bearer-Auth).
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-scores-lib.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';

function appTokenFail(int $code, string $error): never {
    http_response_code($code);
    die(json_encode(['error' => $error]));
}

function appTokenLog(string $line): void {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0755, true);
    @file_put_contents($logDir . '/app-token.log', church_log_stamp() . ' ' . $line . "\n", FILE_APPEND);
}

$method = $_SERVER['REQUEST_METHOD'];

// ── DELETE: Token widerrufen (Logout) ──
if ($method === 'DELETE') {
    $token = appAuthBearerToken();
    if ($token === null) appTokenFail(401, 'Bearer token required');
    $pdo = getDB();
    appTokenRevoke($pdo, $token);
    echo json_encode(['success' => true]);
    exit;
}

if ($method !== 'POST') appTokenFail(405, 'Method not allowed');

// ── POST: Login → Token ──

$input = json_decode((string)file_get_contents('php://input'), true);
$username   = trim(strtolower((string)($input['username'] ?? '')));
$password   = (string)($input['password'] ?? '');
$legacyHash = (string)($input['legacyHash'] ?? '');
$deviceName = (string)($input['deviceName'] ?? '');

if ($username === '' || $password === '') {
    appTokenFail(400, 'Username and password required');
}

// Rate-Limiting (gleicher Mechanismus wie login.php)
require_once __DIR__ . '/rate-limiter.php';
$rateLimiter = new RateLimiter();
$rateLimitId = $rateLimiter->getIdentifier($username);
$rateCheck = $rateLimiter->check($rateLimitId);
if (!$rateCheck['allowed']) {
    http_response_code(429);
    die(json_encode(['error' => $rateCheck['message'], 'retry_after' => $rateCheck['retry_after']]));
}

try {
    $pdo = getDB();

    $st = $pdo->prepare("SELECT * FROM Benutzer WHERE LOWER(TRIM(Email)) = ? LIMIT 1");
    $st->execute([$username]);
    $row = $st->fetch(PDO::FETCH_ASSOC);

    $matched = false;
    if ($row) {
        $dbPassword = trim((string)($row['Passwort'] ?? ''));
        // Nur password_hash-Formate (Argon2id); der SHA-256-Pfad ist seit 18.10.2026 entfernt (login.php ebenso).
        $matched = $dbPassword !== '' && str_starts_with($dbPassword, '$') && password_verify($password, $dbPassword);
    }

    if (!$matched) {
        $rateLimiter->recordFailure($rateLimitId);
        appTokenLog("Login failed for $username");
        appTokenFail(401, 'Invalid credentials');
    }
    $rateLimiter->recordSuccess($rateLimitId);

    $user = appAuthUserArray($row);

    $token = appTokenCreate($pdo, $user['id'], $deviceName);
    try {
        require_once __DIR__ . '/presence.php';
        presenceSeen($pdo, (int)$user['id']);
    } catch (Throwable $e) { /* best effort */ }
    appTokenLog("Token issued for user {$user['id']} ($username)" . ($deviceName ? " device=$deviceName" : ''));

    echo json_encode([
        'token' => $token,
        'user'  => [
            'id'            => $user['id'],
            'Vorname'       => $user['vorname'],
            'Nachname'      => $user['nachname'],
            'Email'         => $user['email'],
            'Kantor'        => $user['Kantor'],
            'SectionLeader' => $user['SectionLeader'],
            'Admin'         => $user['permissions']['Admin'],
            // Modul-Flags → Client steuert seine Tabs (echte Prüfung macht jeder Endpoint)
            'permissions'   => [
                'Dashboard'    => $user['permissions']['Dashboard'],
                'Services'     => $user['permissions']['Services'],
                'Payments'     => false,   // Payments gibt es nicht mehr (Timesheets im Web)
                'Archive'      => $user['permissions']['Archive'],
                'Organist'     => $user['permissions']['Organist'],
                'MusicEditor'  => $user['permissions']['MusicEditor'],
                'Budget'       => $user['permissions']['Budget'] ?? false,
            ],
            // Persönliches Kalender-Abo (webcal) — erzeugt bei Bedarf einen CalendarToken
            'calendarUrl'  => appCalendarUrl($pdo, (int)$user['id'], (string)($_SERVER['HTTP_HOST'] ?? '')),
        ],
    ], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    appTokenLog('ERROR: ' . $e->getMessage());
    appTokenFail(500, 'Server error during authentication');
}
