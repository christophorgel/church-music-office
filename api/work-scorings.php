<?php
/**
 * api/work-scorings.php — Besetzungen (Scorings) je Werk und ihre Wahl im Dienst (13.12.2026), Lib: work-scorings-lib.php.
 *
 * POST JSON, Session + CSRF:
 *   Archiv (Lesen: jeder Angemeldete, Schreiben: Archiv-Schreibrecht):
 *   {action:'list', worksId}                                   → {scorings:[{id,name,notes,isDefault,fileIds}]}
 *   {action:'save', worksId, id?, name, notes?, isDefault?, fileIds?, copyFrom?}
 *        (Werk ohne Fassungen: zuerst wird automatisch „Original" mit allen Stimmen/Partituren angelegt, wsEnsureOriginal)
 *        → Fassung anlegen/ändern; fileIds ersetzt die Dateien, copyFrom übernimmt die Dateien einer anderen Fassung
 *   {action:'delete', id}                                      → Fassung samt Zuordnungen und Dienst-Wahl entfernen
 *   {action:'add_file', id, fileId}                            → eine Datei zuordnen (Upload ins Scores-Fenster)
 *   Dienst (Lesen: jeder Angemeldete, Schreiben: Admin):
 *   {action:'service', serviceId, worksIds:[…]}                → Werke dieses Dienstes mit Fassungen: [{worksId,title,chosen,effective,serviceId,preMusic,scorings:[{id,name,isDefault,instruments}]}]
 *     (Messe direkt nach einem Konzert: dessen Stücke zuerst, preMusic=true, Wahl gilt im Konzert = serviceId)
 *   {action:'service_set', serviceId, worksId, scoringId}      → Wahl speichern (0 = Standard des Werks)
 *   {action:'seats', serviceId, worksIds:[…], existing:[…]}    → Instrumente der gewählten Fassungen, für die noch kein Platz da ist
 *   Arrangements für Hymnen (15.12.2026, ArrangementHymns):
 *   {action:'arr_list', worksId}                               → {candidates:[{id,title,hymnal,number,tune,approved}]} (Hymnal-Ausgaben, die passen könnten)
 *   {action:'arr_set', worksId, hymnId, on}                    → Ausgabe freigeben/entziehen (Archiv-Schreibrecht); im Dienst erscheint das
 *        Arrangement dann als Besetzung der Hymne („Hymnal only" ist Standard)
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/table-acl.php';
require_once __DIR__ . '/work-scorings-lib.php';

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['POST'], 'closeSession' => true]);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$login = mb_substr((string)($user['email'] ?? 'unknown'), 0, 64);
$isAdmin = !empty($_SESSION['user']['permissions']['Admin']);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$action = (string)($in['action'] ?? '');

function wsOut($d, int $c = 200): never { http_response_code($c); header('Content-Type: application/json'); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function wsFail(string $m, int $c = 400): never { wsOut(['error' => $m], $c); }
function wsNeedArchive(): void { if (!aclCanEditArchive()) wsFail('Archive is read-only for you', 403); }
function wsScoring(PDO $pdo, int $id): array {
    $q = $pdo->prepare("SELECT * FROM WorkScorings WHERE id = ?");
    $q->execute([$id]);
    return $q->fetch(PDO::FETCH_ASSOC) ?: wsFail('Scoring not found', 404);
}
/** Datei-IDs auf Dateien dieses Werks eingrenzen. */
function wsWorkFileIds(PDO $pdo, int $wid, array $ids): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), fn($v) => $v > 0)));
    if (!$ids) return [];
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $q = $pdo->prepare("SELECT id FROM Files WHERE WorksID = ? AND id IN ($ph)");
    $q->execute([$wid, ...$ids]);
    return array_map('intval', $q->fetchAll(PDO::FETCH_COLUMN));
}
function wsListOut(PDO $pdo, int $wid): never {
    wsOut(['ok' => true, 'scorings' => array_map(fn($s) => array_diff_key($s, ['worksId' => 1]), wsScoringsForWorks($pdo, [$wid])[$wid] ?? [])]);
}

try {
    switch ($action) {
        case 'list': {
            $wid = (int)($in['worksId'] ?? 0);
            if ($wid <= 0) wsFail('worksId required');
            wsListOut($pdo, $wid);
        }
        case 'save': {
            wsNeedArchive();
            $wid = (int)($in['worksId'] ?? 0);
            $id = (int)($in['id'] ?? 0);
            $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 120);
            if ($name === '') wsFail('Give the scoring a name');
            $notes = mb_substr(trim((string)($in['notes'] ?? '')), 0, 500);
            $pdo->beginTransaction();
            if ($id > 0) {
                $s = wsScoring($pdo, $id);
                $wid = (int)$s['WorksID'];
                $pdo->prepare("UPDATE WorkScorings SET Name = ?, Notes = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$name, $notes ?: null, $login, $id]);
            } else {
                if ($wid <= 0) wsFail('worksId required');
                // Erste eigene Fassung: der bisherige Stand wird automatisch „Original"
                if (mb_strtolower($name) !== 'original') {
                    $origId = wsEnsureOriginal($pdo, $wid, $login);
                    if ($origId && ($in['copyFrom'] ?? null) === 'original') $in['copyFrom'] = $origId;
                }
                $q = $pdo->prepare("SELECT COUNT(*), COALESCE(MAX(SortOrder), 0) FROM WorkScorings WHERE WorksID = ?");
                $q->execute([$wid]);
                [$n, $max] = $q->fetch(PDO::FETCH_NUM);
                $pdo->prepare("INSERT INTO WorkScorings (WorksID, Name, Notes, IsDefault, SortOrder, created_at, created_by) VALUES (?,?,?,?,?,NOW(),?)")
                    ->execute([$wid, $name, $notes ?: null, (int)$n === 0 ? 1 : 0, (int)$max + 1, $login]);
                $id = (int)$pdo->lastInsertId();
                if (($from = (int)($in['copyFrom'] ?? 0)) > 0) {
                    $pdo->prepare("INSERT IGNORE INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) SELECT ?, sf.FilesID, NOW(), ? FROM ScoringFiles sf JOIN WorkScorings s ON s.id = sf.ScoringID WHERE sf.ScoringID = ? AND s.WorksID = ?")
                        ->execute([$id, $login, $from, $wid]);
                }
            }
            if (!empty($in['isDefault'])) {
                $pdo->prepare("UPDATE WorkScorings SET IsDefault = (id = ?) WHERE WorksID = ?")->execute([$id, $wid]);
            }
            if (array_key_exists('fileIds', $in) && is_array($in['fileIds'])) {
                $ids = wsWorkFileIds($pdo, $wid, $in['fileIds']);
                $pdo->prepare("DELETE FROM ScoringFiles WHERE ScoringID = ?")->execute([$id]);
                $ins = $pdo->prepare("INSERT IGNORE INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) VALUES (?,?,NOW(),?)");
                foreach ($ids as $fid) $ins->execute([$id, $fid, $login]);
            }
            $pdo->commit();
            wsListOut($pdo, $wid);
        }
        case 'delete': {
            wsNeedArchive();
            $s = wsScoring($pdo, (int)($in['id'] ?? 0));
            $id = (int)$s['id']; $wid = (int)$s['WorksID'];
            $pdo->beginTransaction();
            $pdo->prepare("DELETE FROM ScoringFiles WHERE ScoringID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM ServiceWorkScorings WHERE ScoringID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM WorkScorings WHERE id = ?")->execute([$id]);
            if ((int)$s['IsDefault'] === 1) {
                // Nächste Fassung wird Standard
                $pdo->prepare("UPDATE WorkScorings SET IsDefault = 1 WHERE WorksID = ? ORDER BY SortOrder, id LIMIT 1")->execute([$wid]);
            }
            $pdo->commit();
            wsListOut($pdo, $wid);
        }
        case 'add_file': {
            wsNeedArchive();
            $s = wsScoring($pdo, (int)($in['id'] ?? 0));
            $ids = wsWorkFileIds($pdo, (int)$s['WorksID'], [(int)($in['fileId'] ?? 0)]);
            if (!$ids) wsFail('File does not belong to this work');
            // Standard-Fassung ist vorgewählt: Chorpartitur, Aufnahmen usw. bleiben dort für alle Fassungen (ohne Zuordnung)
            if (!empty($s['IsDefault'])) {
                $t = $pdo->prepare("SELECT ft.Type, f.FileName FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes WHERE f.id = ?");
                $t->execute([$ids[0]]); $fr = $t->fetch(PDO::FETCH_ASSOC) ?: [];
                if (!wsIsScoringFile((string)($fr['Type'] ?? ''), (string)($fr['FileName'] ?? ''))) wsListOut($pdo, (int)$s['WorksID']);
            }
            $pdo->prepare("INSERT IGNORE INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) VALUES (?,?,NOW(),?)")->execute([(int)$s['id'], $ids[0], $login]);
            wsListOut($pdo, (int)$s['WorksID']);
        }
        case 'service': {
            $sid = (int)($in['serviceId'] ?? 0);
            if ($sid <= 0) wsFail('serviceId required');
            $from = wsWorksWithPreMusic($pdo, $sid, (array)($in['worksIds'] ?? []));
            $all = wsOptionsForWorks($pdo, array_keys($from));
            $choices = [];
            $chosenOf = function (int $wid) use ($pdo, $from, &$choices) { $d = $from[$wid]; $choices[$d] ??= wsServiceChoices($pdo, $d); return $choices[$d][$wid] ?? 0; };
            $titles = [];
            if ($all) {
                $ph = implode(',', array_fill(0, count($all), '?'));
                $q = $pdo->prepare("SELECT id, Title FROM Works WHERE id IN ($ph)");
                $q->execute(array_keys($all));
                $titles = $q->fetchAll(PDO::FETCH_KEY_PAIR);
            }
            $out = [];
            // Reihenfolge wie übergeben (Reihenfolge der Messe)
            foreach (array_keys($from) as $wid) {
                if (empty($all[$wid])) continue;
                $ch = $chosenOf($wid);
                $eff = wsEffectiveOption($all[$wid], $ch ?: null);
                $out[] = ['worksId' => $wid, 'title' => (string)($titles[$wid] ?? "Work $wid"), 'chosen' => $ch, 'effective' => $eff['id'] ?? 0,
                    'serviceId' => $from[$wid], 'preMusic' => $from[$wid] !== $sid,
                    'scorings' => array_map(fn($s) => ['id' => $s['id'], 'name' => $s['name'], 'isDefault' => $s['isDefault'],
                        'arrangement' => $s['arrangement'], 'short' => $s['short'] ?? $s['name'], 'instruments' => wsOptionInstruments($pdo, $s)], $all[$wid])];
            }
            wsOut(['ok' => true, 'works' => $out, 'canEdit' => $isAdmin]);
        }
        case 'service_set': {
            if (!$isAdmin) wsFail('Only admins can choose the scoring', 403);
            $sid = (int)($in['serviceId'] ?? 0); $wid = (int)($in['worksId'] ?? 0); $scid = (int)($in['scoringId'] ?? 0);
            if ($sid <= 0 || $wid <= 0) wsFail('serviceId and worksId required');
            if ($scid > 0) {
                $s = wsScoring($pdo, $scid);
                $ok = (int)$s['WorksID'] === $wid
                    || in_array((int)$s['WorksID'], wsArrangementsForHymns($pdo, [$wid])[$wid] ?? [], true);
                if (!$ok) wsFail('Scoring belongs to another work');
                $pdo->prepare("INSERT INTO ServiceWorkScorings (DiensteID, WorksID, ScoringID, modified_at, modified_by) VALUES (?,?,?,NOW(),?)
                               ON DUPLICATE KEY UPDATE ScoringID = VALUES(ScoringID), modified_at = NOW(), modified_by = VALUES(modified_by)")
                    ->execute([$sid, $wid, $scid, $login]);
            } else {
                $pdo->prepare("DELETE FROM ServiceWorkScorings WHERE DiensteID = ? AND WorksID = ?")->execute([$sid, $wid]);
            }
            wsOut(['ok' => true]);
        }
        case 'seats': {
            $sid = (int)($in['serviceId'] ?? 0);
            if ($sid <= 0) wsFail('serviceId required');
            $from = wsWorksWithPreMusic($pdo, $sid, (array)($in['worksIds'] ?? []));
            $all = wsOptionsForWorks($pdo, array_keys($from));
            $choices = [];
            $have = [];
            foreach ((array)($in['existing'] ?? []) as $r) { $k = partInstrKey((string)$r); if ($k !== '') $have[$k] = true; }
            $add = [];
            foreach ($all as $wid => $list) {
                $d = $from[$wid] ?? $sid; $choices[$d] ??= wsServiceChoices($pdo, $d);
                $eff = wsEffectiveOption($list, $choices[$d][$wid] ?? null);
                foreach ($eff ? wsOptionInstruments($pdo, $eff) : [] as $instr) {
                    $k = partInstrKey($instr);
                    if ($k === '' || isset($have[$k])) continue;
                    $have[$k] = true;
                    $add[] = $instr;
                }
            }
            $order = $pdo->query("SELECT Name, SortOrder FROM PartInstruments")->fetchAll(PDO::FETCH_KEY_PAIR);
            usort($add, fn($a, $b) => (($order[$a] ?? 999) <=> ($order[$b] ?? 999)) ?: strnatcasecmp($a, $b));
            wsOut(['ok' => true, 'add' => $add]);
        }
        case 'arr_list': {
            $wid = (int)($in['worksId'] ?? 0);
            if ($wid <= 0) wsFail('worksId required');
            wsOut(['ok' => true, 'candidates' => wsArrangementCandidates($pdo, $wid)]);
        }
        case 'arr_set': {
            wsNeedArchive();
            $wid = (int)($in['worksId'] ?? 0); $hid = (int)($in['hymnId'] ?? 0);
            if ($wid <= 0 || $hid <= 0 || $wid === $hid) wsFail('worksId and hymnId required');
            if (!empty($in['on'])) {
                $pdo->beginTransaction();
                wsEnsureOriginal($pdo, $wid, $login);      // das Arrangement braucht eine Fassung, auf die der Dienst zeigen kann
                $pdo->prepare("INSERT IGNORE INTO ArrangementHymns (ArrangementWorksID, HymnWorksID, created_at, created_by) VALUES (?,?,NOW(),?)")
                    ->execute([$wid, $hid, $login]);
                $pdo->commit();
            } else {
                $pdo->beginTransaction();
                $pdo->prepare("DELETE FROM ArrangementHymns WHERE ArrangementWorksID = ? AND HymnWorksID = ?")->execute([$wid, $hid]);
                // Dienste, die das Arrangement für diese Hymne gewählt hatten, fallen auf „Hymnal only" zurück
                $pdo->prepare("DELETE sws FROM ServiceWorkScorings sws JOIN WorkScorings s ON s.id = sws.ScoringID
                               WHERE sws.WorksID = ? AND s.WorksID = ?")->execute([$hid, $wid]);
                $pdo->commit();
            }
            wsOut(['ok' => true, 'candidates' => wsArrangementCandidates($pdo, $wid)]);
        }
    }
    wsFail('Unknown action');
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('[work-scorings] ' . $e->getMessage());
    wsFail('Error: ' . $e->getMessage(), 500);
}
