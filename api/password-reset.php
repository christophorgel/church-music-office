<?php
/**
 * api/password-reset.php
 * 
 * Schritt 2 des Password-Reset-Flows:
 * - Empfängt Token und neues Passwort
 * - Prüft ob Token gültig und nicht abgelaufen
 * - Setzt neues Passwort (SHA-256 gehashed)
 * - Löscht Token
 * 
 * POST Request: { "token": "...", "password": "neues_passwort_sha256_hash" }
 * 
 * GET Request mit nur token: Prüft ob Token gültig ist (für Frontend-Validierung)
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type')) {
    http_response_code(403);
    die(json_encode(['success' => false, 'error' => 'Origin not allowed']));
}
handlePreflight();

// ============================================================
// DB-VERBINDUNG
// ============================================================

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';

try {
    $pdo = getDB();
} catch (Exception $e) {
    logMessage("DB Connection Error: " . $e->getMessage());
    http_response_code(500);
    die(json_encode(['success' => false, 'error' => 'Database connection error']));
}

// ============================================================
// GET REQUEST: Token validieren
// ============================================================

// Rate-Limit (api/rate-limiter.php): das Token hat 256 Bit, aber ohne Limit wäre der Endpunkt ein
// Orakel für Vornamen und ein Hebel für Lastspitzen (Sicherheitsaudit N-2, 18.10.2026).
require_once __DIR__ . '/rate-limiter.php';
$prLimiter = new RateLimiter();
$prLimitId = $prLimiter->getIdentifier('password-reset');
$prCheck = $prLimiter->check($prLimitId);
if (!$prCheck['allowed']) {
    http_response_code(429);
    die(json_encode(['success' => false, 'valid' => false, 'error' => $prCheck['message'], 'retry_after' => $prCheck['retry_after']]));
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $token = trim($_GET['token'] ?? '');

    if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
        $prLimiter->recordFailure($prLimitId);
        http_response_code(400);
        die(json_encode(['valid' => false, 'error' => 'Invalid token format']));
    }

    $user = findUserByToken($pdo, $token);

    if (!$user) {
        $prLimiter->recordFailure($prLimitId);
        die(json_encode(['valid' => false, 'error' => 'Invalid or expired token']));
    }
    
    echo json_encode([
        'valid' => true,
        'vorname' => $user['vorname']
    ]);
    exit;
}

// ============================================================
// POST REQUEST: Passwort ändern
// ============================================================

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['success' => false, 'error' => 'Method not allowed']));
}

$input = json_decode(file_get_contents('php://input'), true);
$token = trim($input['token'] ?? '');
$newPassword = (string)($input['password'] ?? ''); // Klartext (HTTPS); wird hier mit Argon2id gehasht

// Validierung
if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
    $prLimiter->recordFailure($prLimitId);
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'Invalid token']));
}

if (empty($newPassword) || strlen($newPassword) < PASSWORD_MIN_LENGTH) {
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'Password must be at least ' . PASSWORD_MIN_LENGTH . ' characters']));
}

// Immer Argon2id. (Bis 18.10.2026 wurde ein 64-stelliger Hex-Wert als fertiger SHA-256 ungesalzen
// gespeichert — Sicherheitsaudit N-6.)
$newPassword = password_hash($newPassword, PASSWORD_ARGON2ID);

// ============================================================
// USER MIT TOKEN FINDEN
// ============================================================

$user = findUserByToken($pdo, $token);

if (!$user) {
    $prLimiter->recordFailure($prLimitId);
    logMessage("Password reset attempted with invalid/expired token");
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'Invalid or expired token. Please request a new password reset.']));
}

// ============================================================
// PASSWORT AKTUALISIEREN
// ============================================================

try {
    $upd = $pdo->prepare("UPDATE Benutzer SET Passwort = ?, ResetToken = '', ResetTokenExpires = NULL WHERE id = ?");
    $upd->execute([$newPassword, (int)$user['id']]);

    if ($upd->rowCount() < 1) {
        throw new Exception('Update failed');
    }

    logMessage("Password successfully reset for user: " . $user['email']);
    
    echo json_encode([
        'success' => true,
        'message' => 'Password has been reset successfully. You can now log in.'
    ]);
    
} catch (Exception $e) {
    logMessage("Failed to reset password for user: " . $user['email'] . " - " . $e->getMessage());
    http_response_code(500);
    die(json_encode(['success' => false, 'error' => 'Failed to reset password. Please try again.']));
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

/**
 * User anhand des Reset-Tokens finden
 * Prüft auch ob Token nicht abgelaufen ist
 */
function findUserByToken(PDO $pdo, $token) {
    try {
        // Indizierte Single-Row-Query statt Load-all-Users. In der Spalte steht seit 18.10.2026 nur der
        // SHA-256 des Tokens (api/app-password-reset.php, api/user-invite.php); ein DB-Dump liefert so keine
        // nutzbaren Links mehr (Sicherheitsaudit M-8).
        $stmt = $pdo->prepare("SELECT * FROM Benutzer WHERE ResetToken = ? LIMIT 1");
        $stmt->execute([hash('sha256', $token)]);
        $fields = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$fields) return null;

        // Token gefunden - prüfe Ablaufzeit
        $expiresAt = $fields['ResetTokenExpires'] ?? '';

        if (empty($expiresAt)) {
            return null; // Kein Ablaufdatum = ungültig
        }

        // Ein Moment (UTC, die Mail der App) gilt bis zu diesem Moment, ein Tag (Einladung,
        // Web-Link) bis zu seinem Ende in der Pfarrei: church_link_expired()
        if (church_link_expired((string)$expiresAt)) {
            logMessage("Token expired for user: " . ($fields['Email'] ?? 'unknown'));
            return null; // Token abgelaufen
        }

        // Prüfe ob User aktiv
        $isActive = $fields['Aktiv'] ?? true;
        if ($isActive === false || $isActive === 'false' || $isActive === 0 || $isActive === '0'
            || ($fields['AccessRole'] ?? '') === 'contact') {   // Kontakt: kein Passwort
            return null;
        }

        return [
            'id' => (int)$fields['id'],
            'vorname' => $fields['Vorname'] ?? '',
            'email' => $fields['Email'] ?? ''
        ];

    } catch (Exception $e) {
        logMessage("Error finding user by token: " . $e->getMessage());
        return null;
    }
}

/**
 * Logging
 */
function logMessage($message) {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) {
        mkdir($logDir, 0755, true);
    }
    file_put_contents(
        "$logDir/password-reset.log",
        church_log_stamp() . " $message\n",
        FILE_APPEND
    );
}