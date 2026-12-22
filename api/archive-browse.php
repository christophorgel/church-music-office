<?php
/**
 * api/archive-browse.php — Admin-Archiv-Browser der iPad-App
 * (IPAD-APP-PLAN.md A6/A15, API-Vertrag §3). GET, Bearer, NUR Admin (sonst 403).
 *
 *   ?category=<CategoryID>  → Works der Kategorie
 *   ?q=<Suche>              → Suche in Titel + Komponist
 *   ?parent=<WorkID>        → Kinder eines Sammelbands
 *   ?composer=<id>          → Top-Level-Werke eines Komponisten (0 = ohne Komponist)
 *   ?index=composers        → Komponisten-A–Z-Index (leicht, nur Counts)  [A16]
 *   ?languages=1            → Sprachen-Liste für den Filter                [A16]
 *   ?language=<id> · ?missing=1 · ?favorites=1   → Filter (kombinierbar)
 *   ?offset=<n>&limit=<n>   → Pagination (Default limit 100)
 *   (ohne Filter)           → nur Kategorien-Liste
 *
 * Response: {categories:[…], works:[…enriched…], total:int, hasMore:bool}
 * Listen-/Hierarchie-/Index-Logik in app-scores-lib.php.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Header und 405; keine Browser-Sitzung: die Anmeldung ist das Bearer-Token (appAuthRequire unten)
apiBootstrap(['auth' => false, 'session' => false, 'csrf' => 'none', 'methods' => ['GET'], 'db' => false]);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    if (!appIsAdmin($user)) {
        http_response_code(403);
        die(json_encode(['error' => 'Admin only', 'code' => 'FORBIDDEN']));
    }

    // A16: Komponisten-A–Z-Index (nur Counts, respektiert Filter)
    if (($_GET['index'] ?? '') === 'composers') {
        echo json_encode(appArchiveComposerIndex($pdo, [
            'category'  => $_GET['category'] ?? 0,
            'q'         => $_GET['q'] ?? '',
            'language'  => $_GET['language'] ?? 0,
            'missing'   => ($_GET['missing'] ?? '') === '1',
            'favorites' => ($_GET['favorites'] ?? '') === '1',
        ]), JSON_UNESCAPED_UNICODE);
        exit;
    }

    // A16: Sprachen-Liste für den „All Languages"-Filter
    if (isset($_GET['languages'])) {
        echo json_encode(['languages' => appArchiveLanguages($pdo)], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $categories = [];
    foreach ($pdo->query("SELECT id, Category, Icon FROM Category ORDER BY Category") as $c) {
        $categories[] = ['id' => (int)$c['id'], 'name' => (string)$c['Category'], 'icon' => (string)($c['Icon'] ?? '')];
    }

    $res = appArchiveBrowse($pdo, [
        'category'  => $_GET['category'] ?? 0,
        'q'         => $_GET['q'] ?? '',
        'parent'    => $_GET['parent'] ?? 0,
        'composer'  => $_GET['composer'] ?? '',
        'language'  => $_GET['language'] ?? 0,
        'missing'   => ($_GET['missing'] ?? '') === '1',
        'favorites' => ($_GET['favorites'] ?? '') === '1',
        'offset'    => $_GET['offset'] ?? 0,
        'limit'     => $_GET['limit'] ?? 100,
    ]);

    echo json_encode(['categories' => $categories] + $res, JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[archive-browse] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
