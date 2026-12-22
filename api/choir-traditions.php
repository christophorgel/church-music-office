<?php
/**
 * api/choir-traditions.php — Menü „Choir Traditions" (seit 15.10.2026, nur oberster Admin wie Organ Recitals):
 * Erinnerungsliste, was es beim Chor jedes Jahr gibt — mit Zeitpunkt (Monat oder „das ganze Jahr"), Kategorie,
 * Notizen und „zuletzt gemacht".
 *
 * GET  ?action=list[&archived=1]   → { items[], categories{}, counts{active, archived}, today }
 * POST JSON {action: save|delete|archive|done, …}
 */
require_once __DIR__ . '/endpoint-bootstrap.php';

// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben ($_SESSION bleibt lesbar, nur die Sperre fällt)
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage choir traditions', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

const CT_CATEGORIES = ['spiritual' => 'Spiritual', 'social' => 'Social', 'music' => 'Music', 'admin' => 'Organization'];

function ctOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function ctFail(string $msg, int $code = 400): never { ctOut(['error' => $msg], $code); }
function ctNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }
function ctRow(PDO $pdo, int $id): ?array {
    $st = $pdo->prepare("SELECT * FROM ChoirTraditions WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

try {
    if ($method === 'GET') {
        $archived = !empty($_GET['archived']) ? 1 : 0;
        $st = $pdo->prepare("SELECT * FROM ChoirTraditions WHERE Archived = ? ORDER BY SortOrder, id");
        $st->execute([$archived]);
        $counts = $pdo->query("SELECT SUM(Archived = 0) AS active, SUM(Archived = 1) AS archived FROM ChoirTraditions")->fetch(PDO::FETCH_ASSOC);
        ctOut(['items' => $st->fetchAll(PDO::FETCH_ASSOC), 'categories' => CT_CATEGORIES, 'today' => church_today(),
               'counts' => ['active' => (int)($counts['active'] ?? 0), 'archived' => (int)($counts['archived'] ?? 0)]]);
    }
    if ($method !== 'POST') ctFail('Method not allowed', 405);

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);

    if ($action === 'save') {
        $t = is_array($in['item'] ?? null) ? $in['item'] : [];
        $title = mb_substr(trim((string)($t['Title'] ?? '')), 0, 200);
        if ($title === '') ctFail('Please enter a title.');
        $timing = mb_substr(trim((string)($t['Timing'] ?? '')), 0, 120);
        $month = (int)($t['Month'] ?? 0);
        $month = ($month >= 1 && $month <= 12) ? $month : null;
        $cat = array_key_exists((string)($t['Category'] ?? ''), CT_CATEGORIES) ? (string)$t['Category'] : 'social';
        $notes = mb_substr(trim((string)($t['Notes'] ?? '')), 0, 20000);
        $last = trim((string)($t['LastDone'] ?? ''));
        $last = preg_match('/^\d{4}-\d{2}-\d{2}$/', $last) ? $last : null;
        $vals = [$title, $timing !== '' ? $timing : null, $month, $cat, $notes !== '' ? $notes : null, $last];
        if ($id) {
            if (!ctRow($pdo, $id)) ctFail('Not found', 404);
            $pdo->prepare("UPDATE ChoirTraditions SET Title = ?, Timing = ?, Month = ?, Category = ?, Notes = ?, LastDone = ?, modified_at = ?, modified_by = ? WHERE id = ?")
                ->execute([...$vals, ctNow(), $login, $id]);
        } else {
            $sort = (int)$pdo->query("SELECT COALESCE(MAX(SortOrder), 0) + 1 FROM ChoirTraditions")->fetchColumn();
            $pdo->prepare("INSERT INTO ChoirTraditions (Title, Timing, Month, Category, Notes, LastDone, SortOrder, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
                ->execute([...$vals, $sort, ctNow(), $login]);
            $id = (int)$pdo->lastInsertId();
        }
        ctOut(['success' => true, 'item' => ctRow($pdo, $id)]);
    }
    if (!$id || !ctRow($pdo, $id)) ctFail('Not found', 404);
    if ($action === 'done') {
        // „Done" = heute gemacht; ein zweiter Klick am selben Tag nimmt es zurück
        $row = ctRow($pdo, $id);
        $today = church_today();
        $pdo->prepare("UPDATE ChoirTraditions SET LastDone = ?, modified_at = ?, modified_by = ? WHERE id = ?")
            ->execute([($row['LastDone'] ?? '') === $today ? null : $today, ctNow(), $login, $id]);
        ctOut(['success' => true, 'item' => ctRow($pdo, $id)]);
    }
    if ($action === 'archive') {
        $pdo->prepare("UPDATE ChoirTraditions SET Archived = 1 - Archived, modified_at = ?, modified_by = ? WHERE id = ?")->execute([ctNow(), $login, $id]);
        ctOut(['success' => true, 'item' => ctRow($pdo, $id)]);
    }
    if ($action === 'delete') {
        $pdo->prepare("DELETE FROM ChoirTraditions WHERE id = ?")->execute([$id]);
        ctOut(['success' => true]);
    }
    ctFail('Unknown action');
} catch (\Throwable $e) {
    error_log('[choir-traditions] ' . $e->getMessage());
    ctFail('Server error', 500);
}
