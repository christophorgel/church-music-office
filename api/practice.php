<?php
/**
 * api/practice.php — Verwaltung der Übungsseite (modules/Choir/PracticePage.js), api/practice-lib.php.
 *
 *   GET  ?choir=ID            → { enabled, intro, archive[], members[], rehearsal, service, stats }
 *                               archive: von Hand + automatisch die Stücke der nächsten zwei Monate (auto, nextDate, nextKind, id null)
 *   GET  ?search=term[&choir=ID] → { works, label } Werke fürs Archiv, wortweise UND über Titel/Komponist/Opus/Tags;
 *                              leer = zuletzt geprobte Stücke des Chors (Vorschläge)
 *   GET  ?hits=LinkID         → { hits: [...] }    Einzelne Aufrufe eines Links
 *   POST { action:'settings', choir, enabled, intro }
 *   POST { action:'add', choir, work, note } | { action:'note', id, note } | { action:'remove', id }
 *   POST { action:'reorder', choir, ids:[...] }
 *   POST { action:'preview', choir }   → { url }   Vorschau-Link (2 h) auf genau diesen Chor für mich
 * Zugriff: Admin oder Recht „Choir“.
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
$me = $_SESSION['user'];
session_write_close();
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/practice-lib.php';
require_once __DIR__ . '/archive-search-lib.php';
$pdo = getDB();
$uid = (int)($me['id'] ?? 0);
$by = (string)($me['email'] ?? $me['benutzername'] ?? $uid);

function pOut(array $d): never { echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function pFail(string $msg, int $code = 400): never { http_response_code($code); pOut(['error' => $msg]); }

$perm = $me['permissions'] ?? [];
if (empty($perm['Admin']) && empty($perm['Choir'])) pFail('No access to the practice page settings', 403);

function pChoir(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM Choirs WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: pFail('Choir not found', 404);
}

/** Archiv-Einträge (von Hand + Stücke der Termine der nächsten zwei Monate, ppArchiveEntries) mit Werk-Karten (Datei-Zähler) */
function pArchiveOut(PDO $pdo, int $choirId): array {
    $rows = ppArchiveEntries($pdo, $choirId);
    $cards = ppWorkCards($pdo, array_map(fn($r) => $r['workId'], $rows));
    $out = [];
    foreach ($rows as $r) {
        $w = $cards[$r['workId']] ?? null;
        $out[] = ['id' => $r['id'], 'workId' => $r['workId'], 'note' => $r['note'], 'auto' => $r['auto'], 'nextDate' => $r['nextDate'], 'nextKind' => $r['nextKind'], 'tagDate' => $r['tagDate'], 'tagKind' => $r['tagKind'],
            'title' => $w ? $w['title'] : '(deleted work)', 'composer' => $w ? $w['composer'] : '',
            'scores' => $w ? count($w['scores']) : 0, 'audio' => $w ? count($w['audio']) + count($w['video']) : 0,
            'videos' => $w ? count($w['links']) : 0, 'files' => $w ? count($w['files']) : 0];
    }
    return $out;
}

/** Werke aus Proben und Diensten des Chors (letzte 120 Tage bis in 45 Tagen), neueste zuerst, ohne Dubletten */
function pRecentWorkIds(PDO $pdo, int $choirId, int $limit = 30): array {
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Datum BETWEEN ? AND ? ORDER BY d.Datum DESC, d.Uhrzeit DESC LIMIT 60");
    $st->execute([$choirId, church_today('-120 days'), church_today('+45 days')]);
    $ids = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        for ($i = 1; $i <= 20; $i++) { $w = (int)($d["ChoirPiece$i"] ?? 0); if ($w > 0) $ids[$w] = true; }
        foreach (array_keys(appMusicSlots()) as $col) { $w = (int)($d[$col] ?? 0); if ($w > 0) $ids[$w] = true; }
        if (count($ids) >= $limit) break;
    }
    return array_slice(array_keys($ids), 0, $limit);
}

try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        if (isset($_GET['search'])) {
            // Stücke fürs Archiv: wortweise UND wie die Archiv-Suche (jedes Wort in Titel, Opus, Stimmen,
            // Hymnal-Nummer, Tags oder Komponist – Vor-/Nachname in beliebiger Reihenfolge, Teilwörter
            // und Mischungen wie „forrest child" erlaubt). Ohne Suchwort: zuletzt/als Nächstes geprobte
            // Stücke dieses Chors als Vorschlag.
            $q = trim((string)$_GET['search']);
            $choirId = (int)($_GET['choir'] ?? 0);
            $words = archiveSearchWords($q);
            $label = 'Search results';
            if ($words) {
                $rows = archiveSearchRows($pdo, $words);
            } else {
                $ids = $choirId ? pRecentWorkIds($pdo, $choirId) : [];
                if (!$ids) pOut(['works' => [], 'label' => '']);
                $ph = implode(',', array_fill(0, count($ids), '?'));
                $st = $pdo->prepare(ARCHIVE_SEARCH_SELECT . " WHERE w.id IN ($ph) AND COALESCE(w.IsCollection, 0) = 0 ORDER BY FIELD(w.id, $ph)");
                $st->execute([...$ids, ...$ids]);
                $rows = $st->fetchAll(PDO::FETCH_ASSOC);
                $label = 'Recently rehearsed or scheduled';
            }
            $cards = ppWorkCards($pdo, array_map(fn($r) => (int)$r['id'], $rows));
            $works = [];
            foreach ($rows as $r) {
                $w = $cards[(int)$r['id']] ?? null;
                $works[] = ['id' => (int)$r['id'], 'title' => opusDisplayTitle($r['Opus'] ?? null, $r['Title']), 'composer' => trim((string)$r['Composer']),
                    'voicing' => (string)($r['Voicing'] ?? ''), 'hymnNumber' => (string)($r['HymnNumber'] ?? ''),
                    'scores' => $w ? count($w['scores']) : 0, 'audio' => $w ? count($w['audio']) + count($w['video']) : 0, 'videos' => $w ? count($w['links']) : 0];
            }
            pOut(['works' => $works, 'label' => $label, 'words' => $words]);
        }
        if (isset($_GET['hits'])) {
            pOut(['hits' => ppLinkHits($pdo, (int)$_GET['hits'])]);
        }
        $choirId = (int)($_GET['choir'] ?? 0);
        if ($choirId <= 0) pFail('choir required');
        $choir = pChoir($pdo, $choirId);
        $settings = ppSettings($pdo)['choirs'][(string)$choirId] ?? [];
        $content = ppChoirContent($pdo, $choir);
        $sum = function (?array $sec, string $key) use ($content) {
            if (!$sec) return null;
            $pieces = [];
            foreach ($sec[$key] ?? [] as $p) {
                $w = $content['works'][$p['workId']] ?? null;
                if ($w) $pieces[] = ['title' => $w['title'], 'composer' => $w['composer'], 'slot' => $p['slot'] ?? '', 'media' => count($w['scores']) + count($w['audio']) + count($w['links']) + count($w['files'])];
            }
            return ['date' => $sec['date'], 'time' => $sec['time'], 'title' => $sec['title'], 'folder' => (bool)$sec['folder'], 'pieces' => $pieces];
        };
        $members = array_map(fn($m) => ['id' => (int)$m['id'], 'name' => trim($m['Vorname'] . ' ' . $m['Nachname']), 'email' => (string)($m['Email'] ?? '')], ppChoirMembers($pdo, $choirId));
        $stats = ppStats($pdo, $choirId);
        pOut([
            'choir' => ['id' => $choirId, 'name' => (string)$choir['Name']],
            'enabled' => !empty($settings['enabled']), 'intro' => (string)($settings['intro'] ?? ''),
            'archive' => pArchiveOut($pdo, $choirId),
            'members' => $members,
            'rehearsal' => $sum($content['rehearsal'], 'pieces'),
            'service' => $sum($content['service'], 'program'),
            'stats' => $stats,
            // Gäste mit Link auf diesen Chor (nur für „Who opened", nicht als Empfänger)
            'guests' => array_map(fn($g) => ['id' => (int)$g['id'], 'name' => trim($g['Vorname'] . ' ' . $g['Nachname'])], $stats['guests'] ?? []),
            'expiryPreview' => ppDefaultExpiry($pdo, $uid, $choirId)->format('Y-m-d H:i:s'),
        ]);
    }

    $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');

    if ($action === 'settings') {
        $choirId = (int)($in['choir'] ?? 0);
        pChoir($pdo, $choirId);
        $s = ppSettings($pdo);
        $s['choirs'][(string)$choirId] = ['enabled' => !empty($in['enabled']), 'intro' => mb_substr(trim((string)($in['intro'] ?? '')), 0, 2000)];
        ppSaveSettings($pdo, $s, $by);
        pOut(['ok' => true]);
    }
    if ($action === 'add') {
        $choirId = (int)($in['choir'] ?? 0); $work = (int)($in['work'] ?? 0);
        pChoir($pdo, $choirId);
        if ($work <= 0 || !$pdo->query("SELECT 1 FROM Works WHERE id = " . $work)->fetchColumn()) pFail('Work not found', 404);
        $max = (int)$pdo->query("SELECT COALESCE(MAX(Sort), 0) FROM PracticeArchive WHERE ChoirID = " . $choirId)->fetchColumn();
        $pdo->prepare("INSERT INTO PracticeArchive (ChoirID, WorksID, Note, Sort, created_at, created_by) VALUES (?, ?, ?, ?, NOW(), ?)
            ON DUPLICATE KEY UPDATE Note = IF(VALUES(Note) <> '', VALUES(Note), Note)")
            ->execute([$choirId, $work, mb_substr(trim((string)($in['note'] ?? '')), 0, 2000), $max + 1, $by]);
        pOut(['ok' => true, 'archive' => pArchiveOut($pdo, $choirId)]);
    }
    if ($action === 'note') {
        $id = (int)($in['id'] ?? 0);
        $pdo->prepare("UPDATE PracticeArchive SET Note = ? WHERE id = ?")->execute([mb_substr(trim((string)($in['note'] ?? '')), 0, 2000), $id]);
        pOut(['ok' => true]);
    }
    if ($action === 'remove') {
        $id = (int)($in['id'] ?? 0);
        $st = $pdo->prepare("SELECT ChoirID FROM PracticeArchive WHERE id = ?");
        $st->execute([$id]);
        $choirId = (int)$st->fetchColumn();
        $pdo->prepare("DELETE FROM PracticeArchive WHERE id = ?")->execute([$id]);
        pOut(['ok' => true, 'archive' => $choirId ? pArchiveOut($pdo, $choirId) : []]);
    }
    if ($action === 'reorder') {
        $choirId = (int)($in['choir'] ?? 0);
        $ids = array_map('intval', (array)($in['ids'] ?? []));
        $st = $pdo->prepare("UPDATE PracticeArchive SET Sort = ? WHERE id = ? AND ChoirID = ?");
        foreach ($ids as $i => $id) $st->execute([$i + 1, $id, $choirId]);
        pOut(['ok' => true]);
    }
    if ($action === 'preview') {
        $choirId = (int)($in['choir'] ?? 0);
        pChoir($pdo, $choirId);
        $exp = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->add(new DateInterval('PT' . PP_PREVIEW_MINUTES . 'M'));
        $l = ppIssueLink($pdo, $uid, 'preview', $choirId, $exp);
        pOut(['ok' => true, 'url' => $l['url']]);
    }
    pFail('unknown action');
} catch (Throwable $e) {
    error_log('[practice] ' . $e->getMessage());
    pFail('Server error: ' . $e->getMessage(), 500);
}
