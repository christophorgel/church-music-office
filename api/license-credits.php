<?php
/**
 * api/license-credits.php — Copyright-Angabe aus der Noten-PDF eines Werks lesen (OLQA, 10.10.2026).
 *
 * Knopf „Read © from PDF" im Werk-Fenster (src/core/ModalLayoutRenderer.js): nimmt die erste Noten-PDF des
 * Werks (Melody vor Full Score vor übrigen PDFs, Octavo zuletzt — seit 12.11.2026, es geht um die Melodie; lokal oder Google Drive, bei Sammelband-Stücken nur deren
 * Seiten), lässt die KI die ©-Angabe wörtlich abschreiben (api/license-credits-lib.php, wie beim Upload) und
 * gibt sie zurück. Das Formular setzt sie in den Lizenz-Baustein, der sie in die vorgeschriebene Form bringt.
 * Nichts wird gespeichert.
 *
 * POST { work } → { success, credit, file }   credit '' = keine Angabe gefunden
 * POST { work, page } → nur diese Seite der PDF (ganze Seite) lesen — „Read this page" in der Nachtrags-Liste
 * POST { work, peek: true } → { success, file, worksId, from, to } ohne KI: welche PDF gelesen würde (Vorschau,
 *   src/core/license-ready.js); file null = keine Noten-PDF. from/to = Seiten eines Sammelband-Stücks (0 = ganze Datei).
 * Erlaubt wie api/license-parse.php: Admin, Archiv-Pfleger (Complete/MusicEditor), Lizenz-To-do-Person.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED']));
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$userId = (int)($_SESSION['user']['id'] ?? 0);
$perms = $_SESSION['user']['permissions'] ?? [];
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/practice-lib.php';   // ppLocalPathForFile, ppPageRange, ppExtractPages (lokal/Drive, Sammelband-Seiten)
require_once __DIR__ . '/license-credits-lib.php';
set_time_limit(120);

$pdo = getDB();
$todoUser = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'license_todo_user' LIMIT 1")->fetchColumn() ?: 0);
$allowed = !empty($perms['Admin']) || !empty($perms['MusicEditor']) || !empty($perms['Complete']) || ($todoUser > 0 && $userId === $todoUser);
if (!$allowed) {
    http_response_code(403);
    die(json_encode(['error' => 'Not allowed to change license information']));
}

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$workId = (int)($in['work'] ?? 0);
if ($workId <= 0) { http_response_code(400); die(json_encode(['error' => 'work required'])); }

// Noten-PDF wählen: Melody, dann Full Score, Cantor, Piano/Organ, andere PDFs, Octavo zuletzt (ohne Dorico/Text)
$st = $pdo->prepare("SELECT f.id, f.WorksID, f.FileName, f.FilePath, f.storage, f.drive_file_id, ft.Type FROM Files f
    LEFT JOIN FileTypes ft ON ft.id = f.FileTypes WHERE f.WorksID = ? ORDER BY f.id");
$st->execute([$workId]);
$rank = ['Melody' => 0, 'Full Score' => 1, 'Cantor' => 2, 'Piano/Organ' => 3, 'Octavo' => 10, 'Chorsatz' => 10];
$best = null; $bestRank = 99;
foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
    $name = (string)($f['FileName'] ?: $f['FilePath']);
    if (strtolower(pathinfo($name, PATHINFO_EXTENSION)) !== 'pdf') continue;
    $type = (string)($f['Type'] ?? '');
    if (in_array($type, ['Dorico', 'Text', 'Text Sheet'], true)) continue;
    $r = $rank[$type] ?? 9;
    if ($r < $bestRank) { $best = $f; $bestRank = $r; }
}
$page = max(0, (int)($in['page'] ?? 0));
if (!empty($in['peek'])) {
    [$ps, $pe] = ppPageRange($pdo, $workId);
    echo json_encode(['success' => true, 'file' => $best ? basename((string)($best['FileName'] ?: $best['FilePath'])) : null,
        'worksId' => $best ? (int)$best['WorksID'] : null, 'from' => $ps, 'to' => $pe], JSON_UNESCAPED_UNICODE);
    exit;
}
if (!$best) { http_response_code(404); die(json_encode(['error' => 'No score PDF on this work'])); }

try {
    $path = ppLocalPathForFile($best);
    if ($path === null) { http_response_code(404); die(json_encode(['error' => 'Score PDF not available'])); }
    [$ps, $pe] = ppPageRange($pdo, $workId);
    if ($ps > 0) {   // Sammelband-Stück: nur die eigenen Seiten, sonst liest die KI das Copyright des Bandes
        $cache = PP_CACHE_DIR . '/lc-' . $workId . '-' . md5(basename($path)) . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
        if (ppExtractPages($path, $ps, $pe, $cache)) { $path = $cache; if ($page > 0) $page = max(1, $page - $ps + 1); }
    }
    $claude = new ClaudeService();
    if ($page > 0) {   // nur die gezeigte Seite, ganz
        $img = lcPageImage($path, min($page, lcPageCount($path)), true);
        $credit = $img ? trim((string)preg_replace('/^Licensed to\b.*$/im', '', trim((string)(lcAsk($claude, $img)['credit_text'] ?? '')))) : '';
        $credit = mb_substr(preg_replace("/[ \t]+/", ' ', $credit), 0, 2000);
    } else {
        $credit = lcCreditFromPdf($claude, $path);
    }
    echo json_encode(['success' => true, 'credit' => $credit, 'file' => (string)($best['FileName'] ?: $best['FilePath'])], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[license-credits] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Could not read the score: ' . $e->getMessage()]);
}
