<?php
/**
 * api/youtube-search.php — YouTube-Suche fuer den Archiv-Werk-Dialog
 * (src/core/ModalArchiveCompletion.js, „Recording suggestions").
 *
 * Liefert die Top-Treffer einer YouTube-Suche, damit man zu einem Chorstueck
 * (ohne External Link / ohne Recording) schnell ein Video als External Link
 * hinterlegen kann.
 *
 *   GET ?q=<suchbegriff>[&max=3]
 *     → { items: [ { videoId, title, channel, thumbnail, url } ] }
 *
 * Nutzt die bestehende Google-/YouTube-OAuth-Verbindung (Tabelle YoutubeTokens
 * in der youtube_admin-DB, YT_DB_* in .secrets/.env) mit Auto-Refresh des
 * Access-Tokens — derselbe Mechanismus wie der YoutubeClient der hypnose-App.
 * Der Bearer-Token funktioniert auch fuer search.list (oeffentliche Videos).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
// Session-Lock sofort freigeben — externer API-Call (Projekt-Regel).
session_write_close();

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';

$q   = trim((string)($_GET['q'] ?? ''));
$max = max(1, min(5, (int)($_GET['max'] ?? 3)));

if ($q === '') {
    http_response_code(400);
    die(json_encode(['error' => 'q required']));
}

// --- Persistenter Such-Cache (spart YouTube-Quota; Videos zu einem Lied ändern
//     sich kaum). Gleiche Suche = 0 API-Einheiten. Bei erschöpftem Kontingent
//     werden auch veraltete Treffer noch geliefert (Stale-Fallback). ---
const YT_CACHE_TTL_DAYS = 30;
$cacheKey = sha1($q . '|' . $max);
$cdb = null;
try {
    $cdb = getDB();
    $cdb->exec("CREATE TABLE IF NOT EXISTS _youtube_cache (
        cache_key CHAR(40) NOT NULL PRIMARY KEY,
        q VARCHAR(255) DEFAULT NULL,
        response LONGTEXT NOT NULL,
        created_at DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    $st = $cdb->prepare("SELECT response, created_at FROM _youtube_cache WHERE cache_key = ?");
    $st->execute([$cacheKey]);
    $hit = $st->fetch(PDO::FETCH_ASSOC);
    // created_at = NOW(): OLQA die Uhr der Datenbank (church_db_timezone()), nicht UTC
    if ($hit && (church_parse_instant($hit['created_at'], church_db_timezone())?->getTimestamp() ?? 0) > time() - YT_CACHE_TTL_DAYS * 86400) {
        echo $hit['response'];   // frischer Cache-Treffer → keine API-Nutzung
        exit;
    }
} catch (Throwable $e) { $cdb = null; /* Cache optional — Suche läuft trotzdem */ }

try {
    $params = [
        'part'            => 'snippet',
        'q'               => $q,
        'type'            => 'video',
        'maxResults'      => $max,
        'videoEmbeddable' => 'true',
        'safeSearch'      => 'none',
    ];

    // Bevorzugt einen einfachen API-Key (kein Token-Ablauf, robust); sonst die
    // bestehende OAuth-Verbindung (YoutubeTokens) als Fallback.
    $apiKey = trim((string)($_ENV['YOUTUBE_API_KEY'] ?? getenv('YOUTUBE_API_KEY') ?: ''));
    if ($apiKey !== '') {
        $params['key'] = $apiKey;
        $resp = ytApiCall('https://www.googleapis.com/youtube/v3/search?' . http_build_query($params), null);
    } else {
        $token = ytGetAccessToken();
        $resp = ytApiCall('https://www.googleapis.com/youtube/v3/search?' . http_build_query($params), $token);
    }

    $items = [];
    foreach (($resp['items'] ?? []) as $it) {
        $vid = $it['id']['videoId'] ?? null;
        if (!$vid) continue;
        $sn = $it['snippet'] ?? [];
        $items[] = [
            'videoId'   => $vid,
            'title'     => html_entity_decode((string)($sn['title'] ?? ''), ENT_QUOTES | ENT_HTML5, 'UTF-8'),
            'channel'   => html_entity_decode((string)($sn['channelTitle'] ?? ''), ENT_QUOTES | ENT_HTML5, 'UTF-8'),
            'thumbnail' => $sn['thumbnails']['medium']['url'] ?? ($sn['thumbnails']['default']['url'] ?? ''),
            'url'       => 'https://www.youtube.com/watch?v=' . $vid,
        ];
    }
    $out = json_encode(['items' => $items], JSON_UNESCAPED_SLASHES);
    if ($cdb) {
        try {
            $cdb->prepare("REPLACE INTO _youtube_cache (cache_key, q, response, created_at) VALUES (?, ?, ?, NOW())")
                ->execute([$cacheKey, mb_substr($q, 0, 255), $out]);
        } catch (Throwable $e) { /* Cache-Schreibfehler ignorieren */ }
    }
    echo $out;
} catch (Throwable $e) {
    // API-Fehler (z.B. Tageskontingent erschöpft): wenn ein — evtl. veralteter —
    // Cache-Treffer existiert, diesen liefern statt einer Fehlermeldung.
    if ($cdb) {
        try {
            $st = $cdb->prepare("SELECT response FROM _youtube_cache WHERE cache_key = ?");
            $st->execute([$cacheKey]);
            $stale = $st->fetchColumn();
            if ($stale) { echo $stale; exit; }
        } catch (Throwable $e2) { /* weiter zur Fehlermeldung */ }
    }
    $msg = $e->getMessage();
    if (stripos($msg, 'quota') !== false) {
        $msg = 'YouTube daily quota exhausted – available again tomorrow.';
    }
    http_response_code(502);
    echo json_encode(['error' => $msg]);
}

// ============================================================
// YouTube-OAuth (wiederverwendete Verbindung aus YoutubeTokens / YT_DB)
// ============================================================

function ytDb(): PDO {
    $h = $_ENV['YT_DB_HOST'] ?? getenv('YT_DB_HOST');
    $n = $_ENV['YT_DB_NAME'] ?? getenv('YT_DB_NAME');
    $u = $_ENV['YT_DB_USER'] ?? getenv('YT_DB_USER');
    $p = $_ENV['YT_DB_PASS'] ?? getenv('YT_DB_PASS');
    return new PDO("mysql:host=$h;dbname=$n;charset=utf8mb4", $u, $p, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
}

/** Liefert ein frisches Access-Token (refresht bei Bedarf und schreibt es zurueck). */
function ytGetAccessToken(): string {
    $pdo = ytDb();
    $row = $pdo->query("SELECT * FROM YoutubeTokens ORDER BY YoutubeTokensID DESC LIMIT 1")->fetch(PDO::FETCH_ASSOC);
    if (!$row) throw new Exception('No YouTube connection (no token). Please connect via OAuth in the YouTube app.');

    /* ExpiresAt liegt in YT_DB, die auch die YouTube-App schreibt. Diese Datei liest und schreibt es
       als UTC-Zeitpunkt ('Y-m-d H:i:s'), wie bisher mit PHPs Zone UTC; die Session-Zone von ytDb()
       bleibt unberuehrt. */
    $expiresAt = church_parse_instant($row['ExpiresAt'] ?? '')?->getTimestamp() ?? 0;
    if ($expiresAt - time() > 60) {
        return (string)$row['AccessToken'];
    }

    if (empty($row['RefreshToken'])) {
        throw new Exception('YouTube token expired, no refresh token. Please restart OAuth.');
    }

    $ch = curl_init('https://oauth2.googleapis.com/token');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => http_build_query([
            'client_id'     => $_ENV['YT_GOOGLE_CLIENT_ID'] ?? '',
            'client_secret' => $_ENV['YT_GOOGLE_CLIENT_SECRET'] ?? '',
            'refresh_token' => $row['RefreshToken'],
            'grant_type'    => 'refresh_token',
        ]),
        CURLOPT_HTTPHEADER     => ['Content-Type: application/x-www-form-urlencoded'],
        CURLOPT_TIMEOUT        => 30,
    ]);
    $resp = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $data = json_decode((string)$resp, true);
    if ($code !== 200 || empty($data['access_token'])) {
        throw new Exception('YouTube token refresh failed.');
    }

    $newExpires = church_utc_stamp(church_parse_instant(time() + (int)($data['expires_in'] ?? 3600)));
    $pdo->prepare("UPDATE YoutubeTokens SET AccessToken = ?, ExpiresAt = ? WHERE YoutubeTokensID = ?")
        ->execute([$data['access_token'], $newExpires, $row['YoutubeTokensID']]);

    return (string)$data['access_token'];
}

function ytApiCall(string $url, ?string $token): array {
    $headers = ['Accept: application/json'];
    if ($token !== null && $token !== '') $headers[] = 'Authorization: Bearer ' . $token;
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_TIMEOUT        => 30,
    ]);
    $resp = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);

    if ($resp === false) throw new Exception("YouTube-API cURL: $err");
    $data = json_decode($resp, true);
    if ($code >= 400) {
        throw new Exception('YouTube-API: ' . ($data['error']['message'] ?? "HTTP $code"));
    }
    return $data ?: [];
}
