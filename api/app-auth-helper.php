<?php
/**
 * api/app-auth-helper.php — Bearer-Token-Auth für die iPad-App (IPAD-APP-PLAN.md A2).
 *
 * Tokens (64 hex) werden von api/app-token.php ausgestellt; gespeichert wird nur
 * der SHA-256-Hash (Tabelle AppTokens). Endpoints rufen appAuthRequire() auf und
 * erhalten ein User-Array im selben Shape wie $_SESSION['user'] aus login.php
 * (+ Kantor/SectionLeader/Chor Top-Level-Flags).
 *
 * Fallback: gültige Browser-Session wird ebenfalls akzeptiert (Web-Nutzung/Tests).
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/permissions.php';

/** Bearer-Token aus dem Authorization-Header (mit Apache/FPM-Fallbacks). */
function appAuthBearerToken(): ?string {
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if ($hdr === '' && function_exists('apache_request_headers')) {
        foreach (apache_request_headers() as $k => $v) {
            if (strcasecmp($k, 'Authorization') === 0) { $hdr = $v; break; }
        }
    }
    if (preg_match('/^Bearer\s+([a-f0-9]{64})$/i', trim((string)$hdr), $m)) {
        return strtolower($m[1]);
    }
    return null;
}

function appAuthToBool($v): bool {
    return $v === true || $v === 'true' || $v === 1 || $v === '1';
}

/** Benutzer-DB-Zeile → User-Array (Shape wie $_SESSION['user'] in login.php). */
function appAuthUserArray(array $row): array {
    return [
        'id'            => (int)$row['id'],
        'benutzername'  => $row['Benutzername'] ?? $row['Email'] ?? '',
        'vorname'       => $row['Vorname'] ?? '',
        'nachname'      => $row['Nachname'] ?? '',
        'email'         => $row['Email'] ?? '',
        'Kantor'        => appAuthToBool($row['Kantor'] ?? false),
        'SectionLeader' => appAuthToBool($row['Section Leader'] ?? false),
        'Chor'          => appAuthToBool($row['Chor'] ?? false),
        'permissions'   => buildPermissions($row),  // zentrale Quelle: api/permissions.php
    ];
}

/** iPad-Token ohne Nutzung so viele Tage → ungültig (Sicherheitsaudit N-7, 18.10.2026). */
const APP_TOKEN_IDLE_DAYS = 90;

/**
 * Token validieren → User-Array oder null. Aktualisiert LastUsed (gedrosselt).
 */
function appAuthValidateToken(PDO $pdo, string $token): ?array {
    $hash = hash('sha256', $token);
    $st = $pdo->prepare(
        "SELECT b.*, t.id AS _token_id, t.LastUsed AS _last_used
           FROM AppTokens t JOIN Benutzer b ON b.id = t.BenutzerID
          WHERE t.TokenHash = ? LIMIT 1"
    );
    $st->execute([$hash]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;

    // Ein Token, das APP_TOKEN_IDLE_DAYS lang nicht benutzt wurde, verfällt (die App meldet sich neu an).
    $lastUsedTs = $row['_last_used'] ? (church_parse_instant((string)$row['_last_used'], church_db_timezone())?->getTimestamp() ?? 0) : 0;
    if ($lastUsedTs > 0 && time() - $lastUsedTs > APP_TOKEN_IDLE_DAYS * 86400) {
        $pdo->prepare("DELETE FROM AppTokens WHERE id = ?")->execute([(int)$row['_token_id']]);
        return null;
    }

    // LastUsed höchstens 1×/Minute schreiben (spart Writes bei vielen Requests)
    // LastUsed = NOW(): Uhr der Datenbank (church_db_timezone())
    $last = $row['_last_used'] ? (church_parse_instant((string)$row['_last_used'], church_db_timezone())?->getTimestamp() ?? false) : 0;
    if ($last === false || time() - $last > 60) {
        $upd = $pdo->prepare("UPDATE AppTokens SET LastUsed = NOW() WHERE id = ?");
        $upd->execute([(int)$row['_token_id']]);
        // iPad-App: kein Heartbeat, daher zählt die Nutzung als „Last seen“ (api/presence.php)
        try {
            require_once __DIR__ . '/presence.php';
            presenceSeen($pdo, (int)$row['id']);
        } catch (Throwable $e) { /* best effort */ }
    }

    $user = appAuthUserArray($row);
    $user['_token_id'] = (int)$row['_token_id'];
    return $user;
}

/** Neues Token für einen User erzeugen. Gibt das KLARTEXT-Token zurück. */
function appTokenCreate(PDO $pdo, int $benutzerId, string $deviceName = ''): string {
    $token = bin2hex(random_bytes(32));
    $st = $pdo->prepare(
        "INSERT INTO AppTokens (BenutzerID, TokenHash, DeviceName, LastUsed, created_at)
         VALUES (?, ?, ?, NOW(), NOW())"
    );
    $st->execute([$benutzerId, hash('sha256', $token), mb_substr(trim($deviceName), 0, 128) ?: null]);
    return $token;
}

/** Token widerrufen (Logout). true wenn eine Zeile gelöscht wurde. */
function appTokenRevoke(PDO $pdo, string $token): bool {
    $st = $pdo->prepare("DELETE FROM AppTokens WHERE TokenHash = ?");
    $st->execute([hash('sha256', $token)]);
    return $st->rowCount() > 0;
}

/**
 * Auth erzwingen: Bearer-Token, sonst Browser-Session. Bei Fehlschlag 401 + exit.
 */
function appAuthRequire(PDO $pdo): array {
    $token = appAuthBearerToken();
    if ($token !== null) {
        $user = appAuthValidateToken($pdo, $token);
        if ($user) return $user;
        http_response_code(401);
        die(json_encode(['error' => 'Invalid token', 'code' => 'AUTH_REQUIRED']));
    }

    // Fallback: Web-Session (security-headers.php ist in den Endpoints bereits geladen)
    require_once __DIR__ . '/app-session.php';
    if (session_status() === PHP_SESSION_NONE) appSessionStart();
    $sessionId = (int)($_SESSION['user']['id'] ?? 0);
    if ($sessionId > 0) {
        session_write_close();
        $st = $pdo->prepare("SELECT * FROM Benutzer WHERE id = ? LIMIT 1");
        $st->execute([$sessionId]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if ($row) return appAuthUserArray($row);
    }

    http_response_code(401);
    die(json_encode(['error' => 'Authentication required', 'code' => 'AUTH_REQUIRED']));
}
