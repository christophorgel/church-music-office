<?php
/**
 * api/reminders.php — REST-Endpoint für persönliche Reminder/Notifications.
 *
 * GET    ?unread=1     → unread reminders for current user
 * GET                  → all reminders (limit 50)
 * Angezeigt wird nur, was juenger als 14 Tage ist; Aelteres raeumt housekeeping-cron.php weg.
 * POST   {title, body, link, category, expires_at, user_id?}  → create (admin can create für andere)
 * PUT    ?id=X         → mark as read (oder fields update)
 * DELETE ?id=X
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/csrf-helper.php';
require_once __DIR__ . '/db.php';

$method = $_SERVER['REQUEST_METHOD'];
if (in_array($method, ['POST', 'PUT', 'DELETE'])) {
    CsrfHelper::validateRequest(true);
}

$pdo = getDB();
$userId = (int)$_SESSION['user']['id'];
$isAdmin = !empty($_SESSION['user']['permissions']['Admin']);

try {
    switch ($method) {
        case 'GET':
            if (!empty($_GET['unread'])) {
                $stmt = $pdo->prepare(
                    "SELECT * FROM Reminders
                     WHERE user_id = ? AND is_read = 0
                       AND (expires_at IS NULL OR expires_at > NOW())
                       AND created_at >= NOW() - INTERVAL 14 DAY
                     ORDER BY created_at DESC LIMIT 50"
                );
                $stmt->execute([$userId]);
            } else {
                $stmt = $pdo->prepare(
                    "SELECT * FROM Reminders WHERE user_id = ?
                       AND created_at >= NOW() - INTERVAL 14 DAY
                     ORDER BY created_at DESC LIMIT 50"
                );
                $stmt->execute([$userId]);
            }
            $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
            echo json_encode(['rows' => $rows, 'count' => count($rows)]);
            break;

        case 'POST':
            $input = json_decode(file_get_contents('php://input'), true);
            $targetUser = (int)($input['user_id'] ?? $userId);
            if ($targetUser !== $userId && !$isAdmin) {
                http_response_code(403);
                die(json_encode(['error' => 'Only admins may create reminders for other users']));
            }
            $stmt = $pdo->prepare(
                "INSERT INTO Reminders (user_id, title, body, link, category, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?)"
            );
            $stmt->execute([
                $targetUser,
                $input['title'] ?? '',
                $input['body'] ?? null,
                $input['link'] ?? null,
                $input['category'] ?? null,
                $input['expires_at'] ?? null,
            ]);
            echo json_encode(['success' => true, 'id' => $pdo->lastInsertId()]);
            break;

        case 'PUT':
            // ?all=1 → alle ungelesenen Reminders des Users als gelesen markieren
            // (Bell-Klick: einmal klicken markiert alle neuen Nachrichten als gelesen).
            if (!empty($_GET['all'])) {
                $stmt = $pdo->prepare(
                    "UPDATE Reminders SET is_read = 1, read_at = NOW()
                     WHERE user_id = ? AND is_read = 0"
                );
                $stmt->execute([$userId]);
                echo json_encode(['success' => true, 'updated' => $stmt->rowCount()]);
                break;
            }
            $id = (int)($_GET['id'] ?? 0);
            if (!$id) { http_response_code(400); die(json_encode(['error' => 'id required'])); }
            $stmt = $pdo->prepare(
                "UPDATE Reminders SET is_read = 1, read_at = NOW() WHERE id = ? AND user_id = ?"
            );
            $stmt->execute([$id, $userId]);
            echo json_encode(['success' => true]);
            break;

        case 'DELETE':
            $id = (int)($_GET['id'] ?? 0);
            if (!$id) { http_response_code(400); die(json_encode(['error' => 'id required'])); }
            $stmt = $pdo->prepare("DELETE FROM Reminders WHERE id = ? AND user_id = ?");
            $stmt->execute([$id, $userId]);
            echo json_encode(['success' => true]);
            break;
    }
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
