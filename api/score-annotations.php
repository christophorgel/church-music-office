<?php
/**
 * api/score-annotations.php — Apple-Pencil-Annotation-Sync der iPad-App
 * (IPAD-APP-PLAN.md A5, API-Vertrag §3). Bearer.
 *
 *   GET ?fileKey=…   → {"fileKey": "...", "pages": [{page, drawing(base64), modified}]}
 *   PUT {fileKey, page, drawing(base64)} → {"success": true, "modified": "..."}
 *
 * Drawing = serialisiertes PKDrawing. Strikt pro User — niemand sieht/schreibt
 * fremde Markierungen (Key = BenutzerID + FileKey + Page).
 *
 * Query-Parameter scope (IPAD-APP-PLAN.md §3):
 *   fehlt | =user → pro-User-Store (Default, oben beschrieben).
 *   =conductor     → GETEILTER Conductor-Layer (Key = FileKey + Page, kein User).
 *                    Lesen: jeder eingeloggte Nutzer. Schreiben: nur Admin OR
 *                    MusicEditor (sonst 403 FORBIDDEN). Eigene Tabelle
 *                    ScoreAnnotationsShared — NIE mit dem pro-User-Store mischen.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/ws-notify.php';

const ANNOT_MAX_DRAWING_BYTES = 12 * 1024 * 1024;  // MEDIUMBLOB-Limit 16 MB, Puffer lassen

function annotFail(int $code, string $error): never {
    http_response_code($code);
    die(json_encode(['error' => $error]));
}

$pdo  = getDB();
$user = appAuthRequire($pdo);
$uid  = (int)$user['id'];
$method = $_SERVER['REQUEST_METHOD'];
$scope  = (($_GET['scope'] ?? '') === 'conductor') ? 'conductor' : 'user';

try {
    if ($method === 'GET') {
        $fileKey = trim((string)($_GET['fileKey'] ?? ''));
        if ($fileKey === '' || mb_strlen($fileKey) > 191) annotFail(400, 'Invalid fileKey');
        // Lesen ist in beiden Scopes offen für jeden eingeloggten Nutzer.
        $result = $scope === 'conductor'
            ? appConductorAnnotationsGet($pdo, $fileKey)
            : appAnnotationsGet($pdo, $uid, $fileKey);
        echo json_encode($result, JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($method === 'PUT') {
        $input = json_decode((string)file_get_contents('php://input'), true);
        if (!is_array($input)) annotFail(400, 'Invalid JSON payload');

        $fileKey = trim((string)($input['fileKey'] ?? ''));
        $page    = (int)($input['page'] ?? 0);
        $drawing = (string)($input['drawing'] ?? '');

        if ($fileKey === '' || mb_strlen($fileKey) > 191) annotFail(400, 'Invalid fileKey');
        // Conductor erlaubt 0-basierte Seiten (API-Vertrag-Beispiel), pro-User ab 1.
        $minPage = $scope === 'conductor' ? 0 : 1;
        if ($page < $minPage || $page > 5000) annotFail(400, 'Invalid page');

        $binary = base64_decode($drawing, true);
        if ($binary === false) annotFail(400, 'drawing is not valid base64');
        if (strlen($binary) > ANNOT_MAX_DRAWING_BYTES) annotFail(413, 'Drawing too large');

        if ($scope === 'conductor') {
            // Schreiben ist die echte Grenze des Features: nur Admin OR MusicEditor.
            if (!appMayEditConductor($user)) {
                http_response_code(403);
                die(json_encode(['error' => 'Forbidden', 'code' => 'FORBIDDEN']));
            }
            $modified = appConductorAnnotationUpsert($pdo, $fileKey, $page, $binary, 'app:' . (string)$user['email']);
            // Offene Web-Tabs laden den Conductor-Layer live nach (analog Dislike-Feature).
            wsNotify('update', 'ScoreAnnotationsShared', 0);
            echo json_encode(['success' => true, 'modified' => $modified]);
            exit;
        }

        $modified = appAnnotationUpsert($pdo, $uid, $fileKey, $page, $binary);
        echo json_encode(['success' => true, 'modified' => $modified]);
        exit;
    }

    annotFail(405, 'Method not allowed');
} catch (\Throwable $e) {
    error_log('[score-annotations] ' . $e->getMessage());
    annotFail(500, 'Server error');
}
