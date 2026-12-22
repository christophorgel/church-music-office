<?php
/**
 * api/endpoint-bootstrap.php — the common head of a JSON endpoint, in one call.
 *
 *   require_once __DIR__ . '/endpoint-bootstrap.php';
 *   ['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'closeSession' => true]);
 *   apiRun(function () use ($pdo, $user) { … echo json_encode(…); });
 *
 * Until 18.10.2026 about twenty endpoints repeated the same twelve lines: security headers, the
 * Content-Type, appSessionStart(), the 401 for a missing session, CORS, the CSRF check for writes,
 * the right required, session_write_close(). apiBootstrap() does them in the order the endpoints
 * did, with the same answers: `{"error":"AUTH_REQUIRED"}` 401 (src/core/fetch-interceptor.js and
 * api-client.js read `error`), the CSRF 403 of CsrfHelper, `{"error":"Not allowed"}` 403 for a missing
 * right (or the endpoint's own sentence, `deny`).
 *
 * Options (all optional):
 *   auth          bool            a signed-in session is required (default true). false: `user` may be null.
 *   session       bool            start the session at all (default true). false for an endpoint whose login is a
 *                                 Bearer token (api/app-auth-helper.php): then `user` is null and auth/csrf/rights are off.
 *   csrf          'write'|'always'|'none'   check the CSRF token on POST/PUT/DELETE/PATCH (default), on
 *                                 every request, or never (an endpoint that only reads).
 *   methods       string[]|null   allowed HTTP methods; another one gets 405 {"error":"Method not allowed"}.
 *   permission    string|string[] one of these permissions, or Admin, is required (403 otherwise).
 *   admin         bool            the Admin permission is required.
 *   topAdmin      bool            Admin without exceptions (api/user-restrictions.php): the director's areas.
 *   restriction   string|null     a user exception that closes the endpoint, e.g. 'noAi' (restrictionGuard).
 *   deny          string          the 403 text for a missing right (default 'Not allowed').
 *   cors          string|null     the methods for applyCors(), e.g. 'GET, POST, OPTIONS'; also answers the
 *                                 preflight. null: no CORS headers (same-origin endpoints need none).
 *   json          bool            send `Content-Type: application/json; charset=UTF-8` (default true).
 *   closeSession  bool            session_write_close() once the checks are done, so a long request
 *                                 (AI call, upload) does not hold the session lock. $_SESSION stays readable.
 *   db            bool            connect to the database and return it as `pdo` (default true).
 *   guard         bool            install apiGuard() (default true): an exception nobody catches answers
 *                                 `500 {"error":"Server error"}` instead of a blank page.
 *
 * Returns ['user' => array|null, 'pdo' => PDO|null]. On a refused request it answers and ends the script.
 *
 * apiRun(callable $fn) runs the endpoint's body and turns any Throwable into
 * `500 {"error":"Server error"}`, with file, message and line in error_log — nothing of the exception
 * reaches the browser (as api/wedding-portal.php does it). exit inside $fn is not an exception and
 * goes through. An endpoint that answers its errors itself keeps its own try/catch.
 *
 * apiGuard() does the same for the whole script with set_exception_handler(): an endpoint written as a
 * plain script (functions and top-level statements, no closure) gets the 500 JSON answer and the log line
 * without being moved into apiRun(). apiBootstrap() installs it unless told not to.
 *
 * Not for: endpoints with a token login (practice, timesheet link, wedding portal), public pages, file
 * streaming with its own headers, and the iPad API (Bearer tokens, api/app-auth-helper.php).
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
require_once __DIR__ . '/env-loader.php';

/** Answer with JSON and end the script. */
function apiFail(int $code, string $error, array $extra = []): never {
    if (!headers_sent()) {
        http_response_code($code);
        header('Content-Type: application/json; charset=UTF-8');
    }
    echo json_encode(['error' => $error] + $extra, JSON_UNESCAPED_UNICODE);
    exit;
}

function apiBootstrap(array $opts = []): array {
    $opts += [
        'auth' => true, 'session' => true, 'csrf' => 'write', 'methods' => null, 'permission' => null, 'admin' => false,
        'topAdmin' => false, 'restriction' => null, 'deny' => 'Not allowed', 'cors' => null, 'json' => true,
        'closeSession' => false, 'db' => true, 'guard' => true,
    ];
    if (!in_array($opts['csrf'], ['write', 'always', 'none'], true)) {
        throw new InvalidArgumentException('apiBootstrap: csrf must be write, always or none');
    }
    $method = (string)($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if ($opts['guard']) apiGuard();

    if ($opts['json'] && !headers_sent()) header('Content-Type: application/json; charset=UTF-8');

    if ($opts['cors'] !== null) {
        require_once __DIR__ . '/cors-helper.php';
        if (!applyCors((string)$opts['cors'], 'Content-Type, X-CSRF-Token')) apiFail(403, 'Origin not allowed');
        handlePreflight();
    }

    if (is_array($opts['methods']) && !in_array($method, $opts['methods'], true)) apiFail(405, 'Method not allowed');

    if (!$opts['session']) {
        $opts['auth'] = false; $opts['csrf'] = 'none'; $opts['restriction'] = null;
        $opts['permission'] = null; $opts['admin'] = $opts['topAdmin'] = false; $opts['closeSession'] = false;
    } else {
        appSessionStart();
    }
    $user = $opts['session'] ? ($_SESSION['user'] ?? null) : null;
    if ($opts['auth'] && !is_array($user)) apiFail(401, 'AUTH_REQUIRED');

    if ($opts['restriction'] !== null && is_array($user)) {
        require_once __DIR__ . '/user-restrictions.php';
        restrictionGuard((string)$opts['restriction']);
    }

    $isWrite = in_array($method, ['POST', 'PUT', 'DELETE', 'PATCH'], true);
    if ($opts['csrf'] === 'always' || ($opts['csrf'] === 'write' && $isWrite)) {
        require_once __DIR__ . '/csrf-helper.php';
        CsrfHelper::validateRequest(true);
    }

    if ($opts['admin'] || $opts['topAdmin'] || $opts['permission'] !== null) {
        $perms = is_array($user) ? ($user['permissions'] ?? []) : [];
        $isAdmin = !empty($perms['Admin']);
        if ($opts['topAdmin']) {
            require_once __DIR__ . '/user-restrictions.php';
            $isAdmin = $isAdmin && !hasRestrictions(userRestrictions((int)($user['id'] ?? 0)));
        }
        $allowed = $isAdmin;
        if (!$allowed && !$opts['admin'] && !$opts['topAdmin'] && $opts['permission'] !== null) {
            foreach ((array)$opts['permission'] as $p) {
                if (!empty($perms[$p])) { $allowed = true; break; }
            }
        }
        if (!$allowed) apiFail(403, (string)$opts['deny']);
    }

    if ($opts['closeSession'] && session_status() === PHP_SESSION_ACTIVE) session_write_close();

    $pdo = null;
    if ($opts['db']) {
        require_once __DIR__ . '/db.php';
        $pdo = getDB();
    }
    return ['user' => $user, 'pdo' => $pdo];
}

/** Log an exception with the endpoint's name and answer 500 without details. */
function apiServerError(Throwable $e): never {
    $script = basename((string)($_SERVER['SCRIPT_FILENAME'] ?? 'api'));
    error_log('[' . $script . '] ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    apiFail(500, 'Server error');
}

/** From here on an uncaught Throwable answers 500 {"error":"Server error"} and goes to error_log. */
function apiGuard(): void {
    static $installed = false;
    if ($installed) return;
    $installed = true;
    set_exception_handler(function (Throwable $e): void { apiServerError($e); });
}

function apiRun(callable $fn): void {
    try {
        $fn();
    } catch (Throwable $e) {
        apiServerError($e);
    }
}
