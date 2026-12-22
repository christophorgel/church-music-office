<?php
/**
 * api/service-piece-notes.php — Musiker-Anweisungen je Dienst und Stück (13.12.2026), Lib: service-piece-notes-lib.php.
 * POST JSON, Session + CSRF, nur Admins:
 *   {action:'list', serviceId, worksIds?:[…]}          → {rows:[{id,worksId,target,fileId,fileName,note}], targets:{special,seats,instruments},
 *                                                         works:{wid:{title,composer,files:[{id,name,type,instrument}]}}} (works nur mit worksIds)
 *   {action:'pre_music', serviceId}                    → {preMusic:{id,time,pieces:[{worksId,section}]}|null}  Konzert direkt vor der Messe (17.12.2026)
 *   list mit seatServiceId: Plätze dieser Messe statt des Konzerts (Pre-Music-Reiter; nur wenn es wirklich ihr Konzert davor ist)
 *   {action:'files', worksId}                          → {files:[{id,name,type,instrument}]}  (PDFs des Werks, für die Blatt-Auswahl)
 *   {action:'save', serviceId, worksId, rows:[{target,fileId?,note?}]} → Zeilen dieses Stücks (0 = allgemein) ersetzen
 *   {action:'save_all', serviceId, pieces:[{worksId, rows}]}           → mehrere Stücke auf einmal (Tabelle im Instrumente-Reiter)
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/service-piece-notes-lib.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['POST'], 'admin' => true, 'closeSession' => true]);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$by = mb_substr((string)($user['email'] ?? 'unknown'), 0, 64);
$out = function ($d, int $c = 200) { http_response_code($c); header('Content-Type: application/json'); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; };
try {
    switch ((string)($in['action'] ?? '')) {
        case 'list': {
            $sid = (int)($in['serviceId'] ?? 0);
            if ($sid <= 0) $out(['error' => 'serviceId required'], 400);
            $rows = array_map(fn($r) => ['id' => (int)$r['id'], 'worksId' => (int)$r['WorksID'], 'target' => (string)$r['Target'],
                'fileId' => (int)$r['FilesID'], 'fileName' => (string)($r['FileName'] ?? ''), 'note' => (string)($r['Note'] ?? ''), 'fullScore' => !empty($r['FullScore']), 'tacet' => (int)($r['Tacet'] ?? 0)], spnRows($pdo, [$sid]));
            $q = $pdo->prepare("SELECT DISTINCT Role FROM EnsembleSeats WHERE DiensteID = ? AND Section = 'instrumental' AND Status <> 'declined' AND TRIM(COALESCE(Role,'')) <> '' ORDER BY SortOrder, id");
            // Pre-Music-Reiter (17.12.2026): Konzert ohne eigene Plätze → Plätze der Messe danach (seatServiceId)
            $seatSid = (int)($in['seatServiceId'] ?? 0);
            if ($seatSid > 0) {
                require_once __DIR__ . '/work-scorings-lib.php';
                if ((wsPreMusicConcert($pdo, $seatSid)['id'] ?? 0) !== $sid) $seatSid = 0;   // nur das echte Konzert davor
            }
            $q->execute([$seatSid > 0 ? $seatSid : $sid]);
            $seats = $q->fetchAll(PDO::FETCH_COLUMN);
            $instr = $pdo->query("SELECT Name FROM PartInstruments ORDER BY SortOrder, Name")->fetchAll(PDO::FETCH_COLUMN);
            $works = [];
            $wids = array_values(array_unique(array_filter(array_map('intval', (array)($in['worksIds'] ?? [])), fn($v) => $v > 0)));
            if ($wids) {
                $ph = implode(',', array_fill(0, count($wids), '?'));
                $q = $pdo->prepare("SELECT w.id, w.Title, TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) AS Composer FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id IN ($ph)");
                $q->execute($wids);
                foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $w) $works[(int)$w['id']] = ['title' => (string)$w['Title'], 'composer' => (string)$w['Composer'], 'files' => []];
                // Nur Blätter der im Dienst gewählten Fassung (15.12.2026): bei gewähltem Arrangement dessen Dateien,
                // sonst die der Fassung (Dateien ohne Fassung gelten für alle). Schon zugeteilte Blätter bleiben wählbar.
                require_once __DIR__ . '/work-scorings-lib.php';
                $opts = wsOptionsForWorks($pdo, $wids);
                $chosen = wsServiceChoices($pdo, $sid);
                $q = $pdo->prepare("SELECT f.id, f.WorksID, f.FileName, f.Instrument, t.Type FROM Files f LEFT JOIN FileTypes t ON t.id = f.FileTypes
                                     WHERE f.WorksID = ? AND LOWER(COALESCE(f.FileName, '')) LIKE '%.pdf' ORDER BY t.Type, f.Instrument, f.FileName");
                $used = [];
                foreach ($rows as $r) if ($r['fileId'] > 0) $used[$r['worksId']][$r['fileId']] = true;
                foreach ($works as $wid => &$w) {
                    $eff = isset($opts[$wid]) ? wsEffectiveOption($opts[$wid], $chosen[$wid] ?? null) : null;
                    $real = $eff && empty($eff['virtual']);
                    $w['scoring'] = $eff ? (string)$eff['name'] : '';
                    $q->execute([$real ? (int)$eff['worksId'] : $wid]);
                    $list = $q->fetchAll(PDO::FETCH_ASSOC);
                    if ($real) $list = array_values(array_filter($list, fn($r) => wsFileInScoring((int)$r['id'], $eff, $eff['ofWork']) || isset($used[$wid][(int)$r['id']])));
                    $w['files'] = array_map(fn($r) => ['id' => (int)$r['id'], 'name' => (string)$r['FileName'], 'type' => (string)($r['Type'] ?? ''), 'instrument' => (string)($r['Instrument'] ?? '')], $list);
                    // Arrangement gewählt: die Blätter der Hymne selbst (Octavo/Melodie aus dem Gesangbuch) bleiben wählbar (15.12.2026)
                    if ($real && (int)$eff['worksId'] !== $wid) {
                        $q->execute([$wid]);
                        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) if (trim((string)($r['Instrument'] ?? '')) === '')
                            $w['files'][] = ['id' => (int)$r['id'], 'name' => (string)$r['FileName'], 'type' => 'Hymnal ' . (string)($r['Type'] ?? ''), 'instrument' => ''];
                    }
                    // zugeteilt, aber nicht (mehr) in der gewählten Fassung → trotzdem anzeigen, sonst ginge es beim Speichern verloren
                    $have = array_column($w['files'], 'id');
                    foreach ($rows as $r) if ($r['worksId'] === $wid && $r['fileId'] > 0 && !in_array($r['fileId'], $have, true)) {
                        $w['files'][] = ['id' => $r['fileId'], 'name' => $r['fileName'], 'type' => 'other scoring', 'instrument' => pathinfo($r['fileName'], PATHINFO_FILENAME)];
                        $have[] = $r['fileId'];
                    }
                }
                unset($w);
            }
            $out(['ok' => true, 'rows' => $rows, 'targets' => ['special' => SPN_SPECIAL, 'seats' => array_values($seats), 'instruments' => $instr], 'works' => (object)$works]);
        }
        case 'pre_music': {
            // Konzert direkt vor dieser Messe (gleicher Tag, ≤ 3 h, gemeinsamer Chor) → eigener Reiter im Dialog (17.12.2026)
            $sid = (int)($in['serviceId'] ?? 0);
            if ($sid <= 0) $out(['error' => 'serviceId required'], 400);
            require_once __DIR__ . '/work-scorings-lib.php';
            $pre = wsPreMusicConcert($pdo, $sid);
            if (!$pre) $out(['ok' => true, 'preMusic' => null]);
            $st = $pdo->prepare("SELECT Uhrzeit FROM Dienste WHERE id = ?");
            $st->execute([$pre['id']]);
            $t = (string)($st->fetchColumn() ?: '');
            [$h, $m] = array_map('intval', explode(':', $t . ':0'));
            $time = $t !== '' ? (($h % 12) ?: 12) . ':' . sprintf('%02d', $m) . ($h < 12 ? ' AM' : ' PM') : '';   // reine Uhrzeit, kein Datum/Zeitzone
            $pieces = array_map(fn($p) => ['worksId' => (int)$p['worksId'], 'section' => preg_replace('/^Pre-Music /', 'Piece ', (string)$p['section'])], $pre['pieces']);
            $out(['ok' => true, 'preMusic' => ['id' => $pre['id'], 'time' => $time, 'pieces' => $pieces]]);
        }
        case 'files': {
            $wid = (int)($in['worksId'] ?? 0);
            if ($wid <= 0) $out(['error' => 'worksId required'], 400);
            $q = $pdo->prepare("SELECT f.id, f.FileName, f.Instrument, t.Type FROM Files f LEFT JOIN FileTypes t ON t.id = f.FileTypes
                                 WHERE f.WorksID = ? AND LOWER(COALESCE(f.FileName, '')) LIKE '%.pdf' ORDER BY t.Type, f.Instrument, f.FileName");
            $q->execute([$wid]);
            $out(['ok' => true, 'files' => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => (string)$r['FileName'], 'type' => (string)($r['Type'] ?? ''), 'instrument' => (string)($r['Instrument'] ?? '')], $q->fetchAll(PDO::FETCH_ASSOC))]);
        }
        case 'save': {
            $sid = (int)($in['serviceId'] ?? 0); $wid = max(0, (int)($in['worksId'] ?? 0));
            if ($sid <= 0) $out(['error' => 'serviceId required'], 400);
            $n = spnSave($pdo, $sid, $wid, (array)($in['rows'] ?? []), $by);
            $out(['ok' => true, 'saved' => $n]);
        }
        case 'save_all': {
            $sid = (int)($in['serviceId'] ?? 0);
            if ($sid <= 0) $out(['error' => 'serviceId required'], 400);
            $n = 0;
            $pdo->beginTransaction();
            try {
                foreach (array_slice((array)($in['pieces'] ?? []), 0, 80) as $pc) $n += spnSave($pdo, $sid, max(0, (int)($pc['worksId'] ?? 0)), (array)($pc['rows'] ?? []), $by);
                $pdo->commit();
            } catch (Throwable $e) { $pdo->rollBack(); throw $e; }
            $out(['ok' => true, 'saved' => $n]);
        }
        default: $out(['error' => 'unknown action'], 400);
    }
} catch (Throwable $e) {
    error_log('[piece-notes] ' . $e->getMessage());
    $out(['error' => 'Server error'], 500);
}
