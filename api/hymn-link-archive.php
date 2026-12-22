<?php
/**
 * api/hymn-link-archive.php — Ordnet einen KI-/Repertoire-Tune-Vorschlag einem
 * vorhandenen Archiv-Werk zu: der Anlass DIESES Dienstes wird als
 * WorkLiturgicalOccasion aufs gewählte Werk geschrieben.
 *
 *   GET  ?action=search&q=<text>        → [{id,title,composer,category,categoryId,tune}]
 *   POST { action:'link', work_id:int, service_id:int }
 *        → { ok, transferred:int, occasions:[…] }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/occasion-helper.php';

try {
    $pdo  = getDB();
    $user = (string)($_SESSION['user']['Email'] ?? $_SESSION['user']['email'] ?? 'system');

    // ── Archiv-Suche (HymnTunes zuerst, dann Rest) ───────────────────────────
    if ($_SERVER['REQUEST_METHOD'] === 'GET' && ($_GET['action'] ?? '') === 'search') {
        session_write_close();
        $q = trim((string)($_GET['q'] ?? ''));
        if (mb_strlen($q) < 2) { echo json_encode(['results' => []]); exit; }
        $like = '%' . $q . '%';
        $st = $pdo->prepare(
            "SELECT w.id, w.Title, w.CategoryID,
                    c.Category AS category,
                    TRIM(CONCAT(COALESCE(cm.FirstName,''),' ',COALESCE(cm.LastName,''))) AS composer,
                    t.Tune AS tune
               FROM Works w
               LEFT JOIN Category c  ON c.id = w.CategoryID
               LEFT JOIN Composer cm ON cm.id = w.ComposerID
               LEFT JOIN Tunes t     ON t.id = w.TunesID
              WHERE w.CategoryID = 4 AND (w.Title LIKE ? OR t.Tune LIKE ?)
              ORDER BY (w.Title LIKE ?) DESC, w.Title
              LIMIT 40"
        );
        $st->execute([$like, $like, $q . '%']);
        $results = [];
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $results[] = [
                'id'         => (int)$r['id'],
                'title'      => (string)$r['Title'],
                'composer'   => trim((string)$r['composer']),
                'category'   => (string)($r['category'] ?? ''),
                'categoryId' => (int)$r['CategoryID'],
                'tune'       => (string)($r['tune'] ?? ''),
            ];
        }
        echo json_encode(['results' => $results], JSON_UNESCAPED_UNICODE);
        exit;
    }

    // ── Verknüpfen ───────────────────────────────────────────────────────────
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        require_once __DIR__ . '/csrf-helper.php';
        CsrfHelper::validateRequest(true);
        session_write_close();

        $in        = json_decode(file_get_contents('php://input'), true) ?: [];
        $workId    = (int)($in['work_id'] ?? 0);
        $serviceId = (int)($in['service_id'] ?? 0);
        if (!$workId || !$serviceId) {
            http_response_code(400);
            die(json_encode(['error' => 'work_id and service_id required']));
        }

        // Werk muss existieren
        $wc = $pdo->prepare("SELECT id FROM Works WHERE id = ?");
        $wc->execute([$workId]);
        if (!$wc->fetchColumn()) {
            http_response_code(404);
            die(json_encode(['error' => 'Work not found']));
        }

        // Anlass DIESES Dienstes aufs gewählte Werk schreiben
        $sv = $pdo->prepare("SELECT Feast, Jahreskreis FROM Dienste WHERE id = ?");
        $sv->execute([$serviceId]);
        $svc = $sv->fetch(PDO::FETCH_ASSOC);
        if (!$svc) {
            http_response_code(404);
            die(json_encode(['error' => 'Service not found']));
        }
        $rows = [['Feast' => (string)($svc['Feast'] ?? ''), 'Cycle' => (string)($svc['Jahreskreis'] ?? ''), 'Slot' => '']];

        // Feast → occasion_key auflösen, (key, cycle, slot) deduplizieren
        $toInsert = [];
        $occasions = [];
        foreach ($rows as $r) {
            [$key] = resolveOccasionKey((string)($r['Feast'] ?? ''));
            if (!$key) continue;
            // Cycle 'ALL'/leer → NULL (gilt für alle Lesejahre); 'A'/'B'/'C' bleiben
            $cyc  = in_array($r['Cycle'], ['A', 'B', 'C'], true) ? $r['Cycle'] : null;
            $slot = (string)($r['Slot'] ?? '');
            $dk   = $key . '|' . ($cyc ?? '') . '|' . $slot;
            if (isset($toInsert[$dk])) continue;
            $toInsert[$dk] = [$key, $cyc, $slot];
            $occasions[] = occasionKeyLabel($key, $cyc);
        }

        // In WorkLiturgicalOccasion schreiben (idempotent)
        $ins = $pdo->prepare(
            "INSERT IGNORE INTO WorkLiturgicalOccasion
                 (work_id, occasion_key, cycle, slot, source, confidence, reason, created_by)
             VALUES (?, ?, ?, ?, 'manual', 'high', 'Linked from hymn suggestion', ?)"
        );
        $transferred = 0;
        foreach ($toInsert as [$key, $cyc, $slot]) {
            $ins->execute([$workId, $key, $cyc, $slot, $user]);
            $transferred += $ins->rowCount();
        }

        echo json_encode([
            'ok'          => true,
            'transferred' => $transferred,
            'occasions'   => array_values(array_unique($occasions)),
        ], JSON_UNESCAPED_UNICODE);
        exit;
    }

    http_response_code(405);
    echo json_encode(['error' => 'Method not allowed']);
} catch (\Throwable $e) {
    error_log('[hymn-link-archive] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
