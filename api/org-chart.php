<?php
/**
 * api/org-chart.php — Daten für das Modul „Org Chart" (Admins und Permission `OrgChart`; nur lesen).
 *
 *  GET → { chart, people{id: {...}}, groups{source: [...]}, voiceColors{} }
 *
 * Die Struktur (Positionen, Titel, „reports to") steht als JSON in AppConfig `org_chart`.
 * Personen kommen immer frisch aus Benutzer: Name, Mail, Telefon, Foto. Gruppen (chart.groups) mit
 * `source` (Section Leaders, Cantors) sind NICHT in der Struktur gepflegt, sondern alle aktiven
 * Benutzer mit dem jeweiligen Haken — wer ihn bekommt oder verliert, erscheint bzw. verschwindet
 * ohne weitere Pflege. Gruppen ohne Haken (Music Librarians) nennen ihre Leute per `userIds`;
 * sie stehen in groups unter der Gruppen-id.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
require_once __DIR__ . '/app-session.php';
appSessionStart();

function orgOut($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=UTF-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
if (!isset($_SESSION['user'])) orgOut(['error' => 'AUTH_REQUIRED'], 401);
$perms = $_SESSION['user']['permissions'] ?? [];
if (empty($perms['Admin']) && empty($perms['OrgChart'])) orgOut(['error' => 'Org Chart permission required'], 403);   // nur lesen

require_once __DIR__ . '/db.php';
$pdo = getDB();

$raw = $pdo->query("SELECT Value FROM AppConfig WHERE `Key` = 'org_chart' ORDER BY id DESC LIMIT 1")->fetchColumn();
$chart = $raw ? json_decode($raw, true) : null;
if (!is_array($chart)) $chart = ['nodes' => [], 'groups' => []];

$ids = [];
foreach ($chart['nodes'] ?? [] as $n) if (!empty($n['userId'])) $ids[] = (int)$n['userId'];

$cols = "b.id, b.Vorname, b.Nachname, b.Email, b.Phone, b.ProfilePhoto, b.Aktiv, b.`Section Leader` AS SectionLeader, b.Kantor AS Cantor, v.Label AS Voice, v.SortOrder AS VoiceSort";
$people = [];
if ($ids) {
    $in = implode(',', array_fill(0, count($ids), '?'));
    $st = $pdo->prepare("SELECT $cols FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID WHERE b.id IN ($in)");
    $st->execute($ids);
    foreach ($st as $r) $people[$r['id']] = $r;
}

// Quelle einer Gruppe → Haken in Benutzer (feste Liste, kein Spaltenname aus dem JSON in die SQL)
$GROUP_SOURCES = ['sectionLeader' => '`Section Leader`', 'cantor' => 'Kantor'];
$groups = [];
foreach ($chart['groups'] ?? [] as $g) {
    if (!empty($g['userIds']) && is_array($g['userIds']) && !empty($g['id'])) {
        $uids = array_values(array_filter(array_map('intval', $g['userIds'])));
        if (!$uids) continue;
        $in = implode(',', array_fill(0, count($uids), '?'));
        $st = $pdo->prepare("SELECT $cols FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID
                             WHERE b.id IN ($in) AND b.Aktiv = 1 ORDER BY b.Nachname, b.Vorname");
        $st->execute($uids);
        $groups[(string)$g['id']] = $st->fetchAll();
        continue;
    }
    $src = $g['source'] ?? '';
    if (!isset($GROUP_SOURCES[$src]) || isset($groups[$src])) continue;
    $rows = $pdo->query("SELECT $cols FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID
                       WHERE b.{$GROUP_SOURCES[$src]} = 1 AND b.Aktiv = 1
                       ORDER BY v.SortOrder IS NULL, v.SortOrder, b.Nachname, b.Vorname")->fetchAll();
    // excludeUserIds: Personen mit Haken, die trotzdem nicht im Organigramm stehen sollen (seit 30.09.2026)
    $skip = array_map('intval', (array)($g['excludeUserIds'] ?? []));
    $groups[$src] = array_values(array_filter($rows, fn($r) => !in_array((int)$r['id'], $skip, true)));
}

$voiceColors = [];
foreach ($pdo->query("SELECT `Key`, Value FROM AppConfig WHERE `Key` LIKE 'voice\\_color\\_%'") as $r) {
    $voiceColors[substr($r['Key'], strlen('voice_color_'))] = $r['Value'];
}

orgOut(['chart' => $chart, 'people' => (object)$people, 'groups' => (object)$groups, 'voiceColors' => $voiceColors]);
