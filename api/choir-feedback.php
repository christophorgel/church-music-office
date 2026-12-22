<?php
/**
 * api/choir-feedback.php — 👍/👎 für Chorvorschläge (global pro Werk).
 *
 * POST { workId: int, rating: 'good'|'bad'|null }
 *   - 'bad'  → Werk wird künftig NICHT mehr als Chorvorschlag angezeigt
 *              (choir-suggestions.php filtert es global, anlassübergreifend).
 *   - 'good' → positiv markiert.
 *   - null   → Bewertung entfernen (neutral).
 * GET → { blocked: [WorkID,…], good: [WorkID,…] }   (UI-Initialzustand, optional)
 *
 * Identität = Works.id → ein Urteil je Werk.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
$pdo = getDB();

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    session_write_close();
    $blocked = $pdo->query("SELECT WorkID FROM ChoirSuggestionFeedback WHERE Rating='bad'")->fetchAll(PDO::FETCH_COLUMN);
    $good    = $pdo->query("SELECT WorkID FROM ChoirSuggestionFeedback WHERE Rating='good'")->fetchAll(PDO::FETCH_COLUMN);
    echo json_encode([
        'blocked' => array_map('intval', $blocked),
        'good'    => array_map('intval', $good),
    ]);
    exit;
}

if ($method !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
session_write_close();

$in     = json_decode(file_get_contents('php://input'), true) ?: [];
$workId = (int)($in['workId'] ?? 0);
$rating = $in['rating'] ?? null;

if ($workId <= 0) {
    http_response_code(400);
    die(json_encode(['error' => 'workId required']));
}

$userId = (int)($_SESSION['user']['id'] ?? 0) ?: null;

if ($rating === null || $rating === '') {
    // Bewertung entfernen → neutral
    $pdo->prepare("DELETE FROM ChoirSuggestionFeedback WHERE WorkID = ?")->execute([$workId]);
    echo json_encode(['success' => true, 'rating' => null]);
    exit;
}

$rating = strtolower((string)$rating);
if (!in_array($rating, ['good', 'bad'], true)) {
    http_response_code(400);
    die(json_encode(['error' => "rating must be 'good' | 'bad' | null"]));
}

$pdo->prepare(
    "INSERT INTO ChoirSuggestionFeedback (WorkID, Rating, BenutzerID, created_at)
     VALUES (?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE Rating = VALUES(Rating), BenutzerID = VALUES(BenutzerID), created_at = NOW()"
)->execute([$workId, $rating, $userId]);

echo json_encode(['success' => true, 'rating' => $rating]);
