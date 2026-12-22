<?php
/**
 * /timesheet/api.php — Daten der eigenen Timesheet-Seite (19.11.2026).
 *
 * Kein Login, keine Session: jede Anfrage trägt den Token (GET ?k=, POST {"k": …}). Der Token gilt nur für den
 * Zettel EINER Person in EINEM Zeitraum (TimesheetLinks, nur SHA-256 gespeichert). Erlaubt sind genau die Schritte
 * des Mitarbeiters: Zeile speichern/streichen/zurückholen und unterschreiben — dieselben Regeln wie in der App
 * (tsLineSave, tsSubmit … mit isAdmin = false). Fehlversuche laufen über den Rate-Limiter.
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/timesheets-lib.php';
require_once __DIR__ . '/../api/rate-limiter.php';

function tpOut(array $d, int $code = 200): never {
    http_response_code($code);
    echo json_encode(['success' => $code < 400] + $d, JSON_UNESCAPED_UNICODE);
    exit;
}

$messages = [
    'invalid'   => 'This link is not valid. Please use the link from your latest email.',
    'expired'   => 'This link has expired. Please ask the music office for a new one.',
    'submitted' => 'Thank you — your timesheet has already been submitted.',
    'inactive'  => 'Your account is not active. Please contact the music office.',
    'nosheet'   => 'There is no timesheet for you in this pay period. Please contact the music office.',
];

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $in = [];
    if ($method === 'POST') {
        if (stripos((string)($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json') === false) tpOut(['error' => 'Invalid request.'], 415);
        $in = json_decode((string)file_get_contents('php://input'), true);
        if (!is_array($in)) tpOut(['error' => 'Invalid request.'], 400);
    } elseif ($method !== 'GET') {
        tpOut(['error' => 'Method not allowed.'], 405);
    }
    $token = (string)($method === 'POST' ? ($in['k'] ?? '') : ($_GET['k'] ?? ''));

    $limiter = new RateLimiter();
    $rid = $limiter->getIdentifier('timesheet-page');
    if (!$limiter->check($rid)['allowed']) tpOut(['error' => 'Too many attempts. Please wait a few minutes.'], 429);

    $pdo = getDB();
    $r = tsPublicResolve($pdo, $token);
    if (!$r['ok']) {
        if ($r['why'] === 'invalid') $limiter->recordFailure($rid);
        tpOut(['error' => $messages[$r['why']] ?? $messages['invalid'], 'why' => $r['why']], $r['why'] === 'invalid' ? 404 : 410);
    }

    $who = $pdo->prepare("SELECT Email, CONCAT_WS(' ', Vorname, Nachname) FROM Benutzer WHERE id = ?");
    $who->execute([$r['uid']]);
    [$email, $name] = $who->fetch(PDO::FETCH_NUM) ?: ['', ''];
    $login = mb_substr('link:' . ($email ?: $name ?: ('#' . $r['uid'])), 0, 64);

    if ($method === 'GET') tpOut(['view' => tsPublicView($pdo, $r)]);

    $sid = $r['sheetId'];
    $lineId = (int)($in['lineId'] ?? 0);
    switch ((string)($in['action'] ?? '')) {
        case 'line_save':
            tsLineSave($pdo, $sid, $lineId ?: null, (array)($in['fields'] ?? []), $r['uid'], false, $login);
            break;
        case 'line_delete':
            tsLineDelete($pdo, $sid, $lineId, $r['uid'], false, $login);
            break;
        case 'line_restore':
            tsLineRestore($pdo, $sid, $lineId, $r['uid'], false, $login);
            break;
        case 'submit':
            tsSubmit($pdo, tsConfig($pdo), $sid, $r['uid'], $in['signature'] ?? null, $login);
            tsLog("public page: sheet #$sid submitted via link #{$r['linkId']}");
            break;
        default:
            tpOut(['error' => 'Unknown action.'], 400);
    }
    $limiter->recordSuccess($rid);
    tpOut(['view' => tsPublicView($pdo, $r)]);
} catch (TimesheetError $e) {
    tpOut(['error' => $e->getMessage()], $e->http);
} catch (Throwable $e) {
    error_log('[timesheet/api.php] ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    tpOut(['error' => 'Something went wrong. Please try again in a moment.'], 500);
}
