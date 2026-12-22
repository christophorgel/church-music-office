<?php
/**
 * api/app-session.php — Session starten, gebunden an DIESE App-Instanz.
 *
 * Mehrere Instanzen (St. Ignatius, OLQA …) laufen als eigene App-Ordner im selben Plesk-Abo,
 * jede mit eigener Datenbank (siehe env-loader.php). Eine Session gilt nur in der Instanz,
 * in der sie entstanden ist:
 *   1. Cookie-Name je Instanz (appSessionName) statt PHPSESSID fuer alle.
 *   2. Instanz-Kennung (App-Ordner + DB-Name) in $_SESSION. Eine Session mit fremder oder
 *      fehlender Kennung wird beim Start geleert → nicht eingeloggt.
 *
 * JEDER Session-Start laeuft ueber appSessionStart(), nie ueber session_start() direkt —
 * scripts/tests/test-app-session.php prueft das fuer das ganze Repo.
 *
 * Nur Funktionen, keine Ausgabe beim Einbinden.
 */

const APP_SESSION_INSTANCE_KEY = '_instance';

/** Wurzel dieser App-Instanz (der Ordner ueber api/). */
function appRootDir(): string {
    return realpath(dirname(__DIR__)) ?: dirname(__DIR__);
}

/** Cookie-Name der Session: je App-Ordner ein eigener, nur Buchstaben und Ziffern. */
function appSessionName(): string {
    return 'CMSID' . substr(sha1(appRootDir()), 0, 12);
}

/** Kennung dieser Instanz: App-Ordner + Datenbank-Name. */
function appInstanceFingerprint(): string {
    require_once __DIR__ . '/env-loader.php';
    return hash('sha256', appRootDir() . "\0" . ($_ENV['DB_NAME'] ?? ''));
}

/**
 * Instanz-Kennung einer Session pruefen (reine Logik, ohne Session-API).
 *   Kennung passt              → true, Session unveraendert.
 *   neue, leere Session        → true, Kennung eingetragen.
 *   fremde Kennung, oder keine
 *   Kennung aber schon Inhalt  → false, Session geleert (nur noch die eigene Kennung).
 */
function appSessionBind(array &$session, string $fingerprint): bool {
    $stamp = $session[APP_SESSION_INSTANCE_KEY] ?? null;
    if ($stamp === $fingerprint) return true;
    $isNew = $session === [];
    $session = [APP_SESSION_INSTANCE_KEY => $fingerprint];
    return $isNew;
}

/**
 * Cookie-Name + Cookie-Hardening (HttpOnly + Secure + SameSite). Wirkt nur vor dem
 * Session-Start; security-headers.php ruft das ebenfalls auf.
 */
function appSessionConfigure(): void {
    if (session_status() !== PHP_SESSION_NONE || headers_sent()) return;

    // SECURE_COOKIE/SAME_SITE_COOKIE kommen aus der .env — die muss hier schon geladen sein,
    // sonst greifen die Overrides je nach Endpunkt mal und mal nicht.
    require_once __DIR__ . '/env-loader.php';

    session_name(appSessionName());

    // HTTPS-Detection: direkt SSL, hinter Proxy (CF), oder SECURE_COOKIE=true in env
    $isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
            || (($_SERVER['HTTP_CF_VISITOR'] ?? '') && strpos($_SERVER['HTTP_CF_VISITOR'], 'https') !== false);

    // SECURE_COOKIE honorieren (Override für lokale Entwicklung)
    if (isset($_ENV['SECURE_COOKIE'])) {
        $val = strtolower(trim((string)$_ENV['SECURE_COOKIE']));
        if ($val === 'true' || $val === '1')  $isHttps = true;
        if ($val === 'false' || $val === '0') $isHttps = false;
    }

    $sameSite = $_ENV['SAME_SITE_COOKIE'] ?? 'Lax';
    if (!in_array($sameSite, ['Lax', 'Strict', 'None'], true)) $sameSite = 'Lax';

    // SameSite=None REQUIRES Secure; erzwinge Lax, wenn nicht HTTPS
    if ($sameSite === 'None' && !$isHttps) $sameSite = 'Lax';

    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'domain'   => '',
        'secure'   => $isHttps,
        'httponly' => true,
        'samesite' => $sameSite,
    ]);
}

/**
 * Ersatz fuer session_start(): startet die Session (falls noch nicht aktiv) und bindet sie
 * an diese Instanz. Mehrfach aufrufbar. false = keine Session.
 */
/**
 * Zentraler Leerlauf-Ablauf (SESSION_TIMEOUT, Standard 1 h): bisher prüften nur db-proxy und die
 * Lizenz-Endpunkte last_activity, alle anderen nahmen eine Sitzung beliebig lange an. Der Heartbeat
 * eines offenen Tabs hält die Sitzung am Leben; ein geschlossener Browser verfällt nach dem Timeout.
 */
function appSessionExpireIdle(): void {
    if (empty($_SESSION['user'])) return;
    $timeout = (int)($_ENV['SESSION_TIMEOUT'] ?? 3600);
    if ($timeout <= 0) return;
    $last = (int)($_SESSION['last_activity'] ?? 0);
    if ($last > 0 && time() - $last > $timeout) {
        $_SESSION = [];
        if (!headers_sent()) session_regenerate_id(true);
        return;
    }
    $_SESSION['last_activity'] = time();
}

function appSessionStart(): bool {
    if (session_status() === PHP_SESSION_NONE) {
        appSessionConfigure();
        if (!session_start()) return false;
    }
    if (session_status() !== PHP_SESSION_ACTIVE) return false;

    $session = $_SESSION;
    if (appSessionBind($session, appInstanceFingerprint())) {
        $_SESSION = $session;
        appSessionExpireIdle();
        return true;
    }

    /*
     * Fremde Session. Die Daten unter der AKTUELLEN ID gehoeren einer anderen Instanz und
     * duerfen nicht ueberschrieben werden — sonst loggt ein Request hier den Benutzer dort aus.
     *
     * Normalfall: neue ID vergeben, BEVOR geleert wird. Die alte Datei bleibt unberuehrt
     * (session_regenerate_id(false) loescht sie nicht), geschrieben wird nur unter der neuen ID.
     *
     * Laeuft die Ausgabe schon (headers_sent), geht keine neue ID mehr — dann Session ohne
     * Schreiben schliessen. $_SESSION ist danach eine gewoehnliche Variable: dieser Request
     * ist nicht eingeloggt, die fremden Daten bleiben stehen.
     */
    if (!headers_sent()) {
        session_regenerate_id(false);
    } else {
        session_abort();
    }
    $_SESSION = $session;
    return true;
}

/**
 * OAuth-Ruecksprung (Google/Microsoft) mit SameSite=Strict-Cookie: Der Rueckweg kommt von einer
 * fremden Seite, der Browser schickt das Login-Cookie dann NICHT mit — die App meldet „Not signed
 * in" und wuerde mit einer neuen, leeren Session sogar das Login-Cookie ueberschreiben (Logout).
 * Deshalb: vor appSessionStart() einmal ohne Session auf sich selbst weiterleiten. Diese zweite
 * Navigation startet auf der eigenen Seite → same-site → das Cookie kommt mit.
 */
function appOAuthSameSiteBounce(): void {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') return;
    if (!isset($_GET['code']) && !isset($_GET['error'])) return;
    if (isset($_GET['_samesite'])) return;
    $uri = (string)($_SERVER['REQUEST_URI'] ?? '');
    $url = $uri . (str_contains($uri, '?') ? '&' : '?') . '_samesite=1';
    $u = htmlspecialchars($url, ENT_QUOTES);
    header('Content-Type: text/html; charset=UTF-8');
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer');
    echo '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=' . $u . '">'
       . '<title>Connecting…</title><p style="font-family:sans-serif;padding:40px">Connecting… '
       . '<a href="' . $u . '">Continue</a></p>';
    exit;
}

