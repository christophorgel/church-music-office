<?php
/**
 * api/occasion-notes.php — Festtags-gebundene, wiederkehrende Notizen.
 *
 * Anders als Dienste.Bemerkung (datums-/record-spezifisch) hängt eine Notiz hier am
 * liturgischen ANLASS (occasion_key, lesejahr-unabhängig). Dadurch erscheint sie jedes
 * Jahr am selben Festtag / Sonntag wieder.
 *
 *   GET  ?dienste_id=123        → { supported, occasion_key, label, notes }
 *   GET  ?occasion_key=FEAST/…  → dito (Schlüssel direkt)
 *   POST { dienste_id|occasion_key, notes }  → upsert
 *
 * Der occasion_key wird serverseitig aus Dienste.Feast (+Datum) abgeleitet
 * (eine Quelle der Wahrheit: api/occasion-helper.php → resolveOccasionKey()).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/occasion-helper.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'Not authenticated', 'code' => 'AUTH_REQUIRED']));
}

$pdo = getDB();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

/** Löst den occasion_key + Label für die Anfrage auf (dienste_id bevorzugt, sonst occasion_key direkt). */
function ocResolve(PDO $pdo, $dienstId, $explicitKey): array {
    if ($dienstId !== null && $dienstId !== '') {
        $st = $pdo->prepare("SELECT Feast, Datum FROM Dienste WHERE id = ? LIMIT 1");
        $st->execute([$dienstId]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) return [null, ''];
        return resolveOccasionKey((string)($row['Feast'] ?? ''), (string)($row['Datum'] ?? ''));
    }
    if ($explicitKey) return [(string)$explicitKey, occasionKeyLabel((string)$explicitKey)];
    return [null, ''];
}

try {
    if ($method === 'GET') {
        session_write_close();
        [$key, $label] = ocResolve($pdo, $_GET['dienste_id'] ?? null, $_GET['occasion_key'] ?? null);
        if (!$key) { echo json_encode(['supported' => false, 'notes' => '']); exit; }

        $st = $pdo->prepare("SELECT Notes FROM OccasionNotes WHERE occasion_key = ? LIMIT 1");
        $st->execute([$key]);
        $notes = (string)($st->fetchColumn() ?: '');
        echo json_encode(['supported' => true, 'occasion_key' => $key, 'label' => $label, 'notes' => $notes]);
        exit;
    }

    if ($method === 'POST') {
        require_once __DIR__ . '/csrf-helper.php';
        CsrfHelper::validateRequest(true);
        session_write_close();

        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        [$key] = ocResolve($pdo, $in['dienste_id'] ?? null, $in['occasion_key'] ?? null);
        if (!$key) { http_response_code(422); echo json_encode(['error' => 'No liturgical occasion could be determined', 'supported' => false]); exit; }

        $notes = trim((string)($in['notes'] ?? ''));
        $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? null);

        if ($notes === '') {
            $pdo->prepare("DELETE FROM OccasionNotes WHERE occasion_key = ?")->execute([$key]);
            echo json_encode(['ok' => true, 'occasion_key' => $key, 'notes' => '']); exit;
        }

        $pdo->prepare(
            "INSERT INTO OccasionNotes (occasion_key, Notes, updated_by) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE Notes = VALUES(Notes), updated_by = VALUES(updated_by)"
        )->execute([$key, $notes, $by]);
        echo json_encode(['ok' => true, 'occasion_key' => $key, 'notes' => $notes]);
        exit;
    }

    http_response_code(405);
    echo json_encode(['error' => 'Method not allowed']);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
