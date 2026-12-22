<?php
/**
 * api/app-practice-tracks.php — Practice tracks (MIDI / MusicXML) for the iPad app.
 * GET, Bearer. Returns Works that have a practice file the user may access.
 * Scope is enforced server-side (client is assumed hostile).
 *
 *   GET /api/app-practice-tracks.php              → all accessible works with tracks
 *   GET /api/app-practice-tracks.php?worksId=114  → just that work (403 if not allowed)
 *
 * Download the raw bytes via the existing scoped endpoint:
 *   GET /api/score-download.php?type=work&worksId=<id>&file=<rawurlencoded name>
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    $worksId = (isset($_GET['worksId']) && ctype_digit((string)$_GET['worksId']))
        ? (int)$_GET['worksId'] : null;

    if ($worksId !== null && !appIsAdmin($user) && !appUserMayDownloadWorkFile($pdo, $user, $worksId)) {
        http_response_code(403);
        die(json_encode(['error' => 'Forbidden', 'code' => 'FORBIDDEN']));
    }

    $result = appPracticeTracks($pdo, $user, $worksId);
    echo json_encode($result + ['isAdmin' => appIsAdmin($user)], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-practice-tracks] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
