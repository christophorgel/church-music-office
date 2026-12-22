<?php
/**
 * api/csrf-helper.php
 * CSRF Token Management
 *
 * Generiert und validiert CSRF-Tokens für POST/PUT/DELETE Requests
 */

require_once __DIR__ . '/app-session.php';

class CsrfHelper {
    private const TOKEN_NAME = 'csrf_token';
    private const TOKEN_LENGTH = 32;

    /**
     * Stellt sicher dass ein CSRF-Token existiert
     */
    public static function ensureToken(): string {
        appSessionStart();

        if (empty($_SESSION[self::TOKEN_NAME])) {
            $_SESSION[self::TOKEN_NAME] = bin2hex(random_bytes(self::TOKEN_LENGTH));
        }

        return $_SESSION[self::TOKEN_NAME];
    }

    /**
     * Gibt das aktuelle Token zurück
     */
    public static function getToken(): ?string {
        appSessionStart();

        return $_SESSION[self::TOKEN_NAME] ?? null;
    }

    /**
     * Validiert ein CSRF-Token
     *
     * @param string|null $token Token aus Request
     * @return bool True wenn gültig
     */
    public static function validate(?string $token): bool {
        if (empty($token)) {
            return false;
        }

        $sessionToken = self::getToken();
        if (empty($sessionToken)) {
            return false;
        }

        // Timing-safe comparison
        return hash_equals($sessionToken, $token);
    }

    /**
     * Prüft Request und gibt Fehler zurück wenn ungültig
     * Sucht Token in: Header (X-CSRF-Token), Body (csrf_token), Query (csrf_token)
     *
     * @param bool $dieOnFail Wenn true, beendet mit 403
     * @return bool
     */
    public static function validateRequest(bool $dieOnFail = true): bool {
        // Token aus verschiedenen Quellen holen
        $token = null;

        // 1. Header (bevorzugt)
        if (isset($_SERVER['HTTP_X_CSRF_TOKEN'])) {
            $token = $_SERVER['HTTP_X_CSRF_TOKEN'];
        }
        // 2. POST Body
        elseif (isset($_POST['csrf_token'])) {
            $token = $_POST['csrf_token'];
        }
        // 3. JSON Body
        elseif (empty($token)) {
            $input = json_decode(file_get_contents('php://input'), true);
            if (isset($input['csrf_token'])) {
                $token = $input['csrf_token'];
            }
        }
        // 4. Query Parameter (least preferred)
        elseif (isset($_GET['csrf_token'])) {
            $token = $_GET['csrf_token'];
        }

        $valid = self::validate($token);

        if (!$valid && $dieOnFail) {
            http_response_code(403);
            header('Content-Type: application/json');
            die(json_encode([
                'success' => false,
                'error' => 'Invalid or missing CSRF token',
                'code' => 'CSRF_INVALID'
            ]));
        }

        return $valid;
    }

    /**
     * Regeneriert das Token (nach sensiblen Aktionen)
     */
    public static function regenerate(): string {
        appSessionStart();

        $_SESSION[self::TOKEN_NAME] = bin2hex(random_bytes(self::TOKEN_LENGTH));
        return $_SESSION[self::TOKEN_NAME];
    }
}
