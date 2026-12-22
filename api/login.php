<?php
/**
 * api/login.php - Login Endpoint
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
/**
 * 
 * POST Request mit:
 *   { "username": "...", "password": "..." }
 * 
 * Password wird als SHA-256 Hash erwartet (Frontend hasht)
 * 
 * Prüft gegen Ninox Benutzer-Tabelle:
 *   - Email muss matchen (Login erfolgt über Email!)
 *   - Passwort (gehasht) muss matchen
 *   - Benutzer muss aktiv sein
 */

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type')) {
    http_response_code(403);
    die(json_encode(['success' => false, 'error' => 'Origin not allowed']));
}
handlePreflight();

// Nur POST erlaubt
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['success' => false, 'error' => 'Method not allowed']));
}

// ============================================================
// INPUT PARSEN
// ============================================================

$input = json_decode(file_get_contents('php://input'), true);

$username    = trim(strtolower($input['username'] ?? ''));
$password    = $input['password'] ?? '';      // Klartext (HTTPS) für Argon2id
// ($input['legacyHash'], ein SHA-256 aus dem Browser, wird seit 18.10.2026 ignoriert: alle Konten sind Argon2id,
//  und ein ungesalzener Hash, der als Passwort gilt, war ein Pass-the-Hash-Risiko — Sicherheitsaudit H-3.)

if (empty($username) || empty($password)) {
    http_response_code(400);
    die(json_encode(['success' => false, 'error' => 'Email and password required']));
}

// ============================================================
// RATE LIMITING
// ============================================================

require_once __DIR__ . '/rate-limiter.php';
$rateLimiter = new RateLimiter();
$rateLimitId = $rateLimiter->getIdentifier($username);

$rateCheck = $rateLimiter->check($rateLimitId);
if (!$rateCheck['allowed']) {
    http_response_code(429); // Too Many Requests
    die(json_encode([
        'success' => false,
        'error' => $rateCheck['message'],
        'retry_after' => $rateCheck['retry_after']
    ]));
}

// ============================================================
// DB-VERBINDUNG
// ============================================================

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/permissions.php';
require_once __DIR__ . '/tenant-context.php';

try {
    $pdo = getDB();
} catch (Exception $e) {
    logError("DB Connection Error: " . $e->getMessage());
    http_response_code(500);
    die(json_encode(['success' => false, 'error' => 'Database connection error']));
}

// ============================================================
// BENUTZER LADEN UND PRÜFEN
// ============================================================

try {
    // Login erfolgt über Email (case-insensitive) — indizierte Single-Row-Query
    // statt Load-all-Users (Muster wie app-token.php)
    $stmt = $pdo->prepare("SELECT * FROM Benutzer WHERE LOWER(TRIM(Email)) = ? LIMIT 1");
    $stmt->execute([$username]);
    $fields = $stmt->fetch(PDO::FETCH_ASSOC);

    $foundUser = null;

    if ($fields) {
        $userId = (int)$fields['id'];
        $dbEmail = strtolower(trim($fields['Email'] ?? ''));
        // Passwort aus DB holen
        $dbPassword = trim($fields['Passwort'] ?? '');

        // Passwort prüfen: nur password_hash-Formate (Argon2id). Ein leeres Feld = kein Passwort-Login
        // (Google- oder Link-Anmeldung); der frühere SHA-256-Pfad ist entfernt (0 solche Konten, 18.10.2026).
        $matched = $dbPassword !== '' && str_starts_with($dbPassword, '$') && password_verify($password, $dbPassword);

        if ($matched) {
            // Aktiv prüfen
            $isActive = $fields['Aktiv'] ?? true;
            // Kontakt (AccessRole 'contact', 21.10.2026): nur Adressbuch, nie ein Login
            if ($isActive === false || $isActive === 'false' || $isActive === 0 || $isActive === '0'
                || ($fields['AccessRole'] ?? '') === 'contact') {
                http_response_code(401);
                die(json_encode(['success' => false, 'error' => 'Account is deactivated']));
            }

            $foundUser = [
                'id' => $userId,
                'fields' => $fields
            ];
        }
    }
    
    if (!$foundUser) {
        // Login fehlgeschlagen - Rate Limit erhöhen
        $rateLimiter->recordFailure($rateLimitId);
        logError("Login failed for user: $username");
        http_response_code(401);
        die(json_encode(['success' => false, 'error' => 'Invalid email or password']));
    }

    // Login erfolgreich - Rate Limit zurücksetzen
    $rateLimiter->recordSuccess($rateLimitId);

    $fields = $foundUser['fields'];

    // Migrations not run yet: only an admin gets in, to see that they have to run (migration-status.php).
    require_once __DIR__ . '/migration-status.php';
    $migrationStatus = migrationStatus($pdo);
    $pendingMigrations = $migrationStatus['pending'];
    if (migrationGate($pendingMigrations, !empty(buildPermissions($fields)['Admin'])) === 'blocked') {
        logError("Login refused for user {$foundUser['id']}: " . count($pendingMigrations) . ' migration(s) pending');
        http_response_code(503);
        die(json_encode(['success' => false, 'error' => MIGRATIONS_PENDING_MESSAGE, 'code' => 'MIGRATIONS_PENDING']));
    }

    // ============================================================
    // LOGIN ERFOLGREICH - SESSION SETZEN
    // ============================================================

    require_once __DIR__ . '/login-session-lib.php';
    echo json_encode(appStartUserSession($pdo, $fields) + [
        'pendingMigrations' => $pendingMigrations,
        'migrationsUntracked' => $migrationStatus['untracked']
    ]);

} catch (Exception $e) {
    logError("Login Error: " . $e->getMessage());
    http_response_code(500);
    die(json_encode(['success' => false, 'error' => 'Server error during authentication']));
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function toBool($value) {
    if ($value === true || $value === 'true' || $value === 1 || $value === '1') {
        return true;
    }
    return false;
}

function logError($message) {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) {
        mkdir($logDir, 0755, true);
    }
    file_put_contents(
        "$logDir/login.log",
        church_log_stamp() . " $message\n",
        FILE_APPEND
    );
}