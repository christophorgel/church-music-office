<?php
/**
 * api/rehearsal-autofill.php — Probenplaner: Rückwärts-Eintragung von Chorwerken.
 *
 * Wird ein Chorwerk in einem Dienst gesetzt (z.B. im Offertory), trägt dieser Endpoint
 * das Werk automatisch in die ChoirPiece-Slots der davor liegenden Chorproben ein —
 * rückwärts vom Dienst aus, bis Works.RehearsalsNeeded erfüllt ist.
 *
 *   POST { dienst_id, work_id }  →  { ok, needed, satisfied, filled:[{id,date}], already:[…] }
 *   POST { dienst_id, work_id, choir_ids:[…] }  →  wie oben, aber NUR Proben dieser Chöre
 *   POST { action:'targets', dienst_id }  →  { choirs:[{id,name}] } — Chöre des Dienstes, die
 *        vor ihm noch proben. Sind es mehrere, fragt die App, für welchen Chor das Stück ist
 *        (Section-Leader-Probe ≠ Chorprobe ≠ Schola …).
 *   POST { action:'remove', dienst_id, work_id }  →  Werk aus den Proben aller Chöre des Dienstes nehmen
 *
 * Regeln:
 *   - Works.RehearsalsNeeded leer/0  → nichts tun (Feature pro Werk opt-in).
 *   - Nur ZUKÜNFTIGE Proben (Auswahl=5) zwischen heute und dem Dienst-Datum.
 *   - Chor-Übereinstimmung via ServiceChoirs (tolerant: fehlen Zuordnungen auf einer
 *     Seite, zählt die Probe trotzdem). Mit choir_ids strikt nur diese Chöre.
 *   - Steht das Werk schon in einem Slot der Probe → zählt, wird nicht doppelt gesetzt.
 *   - Volle Probe (alle 7 Slots belegt) → wird übersprungen.
 *   - Idempotent: mehrfacher Aufruf ändert nichts mehr.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/db.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/csrf-helper.php';
require_once __DIR__ . '/ws-notify.php';
CsrfHelper::validateRequest(true);
session_write_close();

const RA_SLOTS = ['ChoirPiece1','ChoirPiece2','ChoirPiece3','ChoirPiece4','ChoirPiece5','ChoirPiece6','ChoirPiece7','ChoirPiece8'];

try {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $dienstId = (int)($in['dienst_id'] ?? 0);
    $workId   = (int)($in['work_id'] ?? 0);
    $action   = in_array($in['action'] ?? 'fill', ['remove', 'targets'], true) ? $in['action'] : 'fill';
    $chosenChoirs = array_values(array_filter(array_map('intval', (array)($in['choir_ids'] ?? [])), fn($n) => $n > 0));
    if ($dienstId <= 0) { http_response_code(400); echo json_encode(['error' => 'dienst_id required']); exit; }

    $pdo = getDB();

    // ----------------------------------------------------------------
    // TARGETS: Chöre des Dienstes, für die es vor dem Dienst noch (nicht abgesagte) Proben gibt.
    // ----------------------------------------------------------------
    if ($action === 'targets') {
        $st = $pdo->prepare(
            "SELECT DISTINCT c.id, c.Name
               FROM ServiceChoirs sc
               JOIN Choirs c ON c.id = sc.ChoirID
               JOIN Dienste d ON d.id = sc.DiensteID
              WHERE sc.DiensteID = ?
                AND EXISTS (
                    SELECT 1 FROM Dienste r JOIN ServiceChoirs rc ON rc.DiensteID = r.id
                     WHERE rc.ChoirID = c.id AND r.Auswahl IN (5,6)
                       AND (r.NoRehearsal IS NULL OR r.NoRehearsal = 0)
                       AND r.Datum >= ? AND r.Datum < d.Datum)
              ORDER BY c.Name"
        );
        $st->execute([$dienstId, church_today()]);
        $choirs = array_map(fn($c) => ['id' => (int)$c['id'], 'name' => (string)$c['Name']], $st->fetchAll(PDO::FETCH_ASSOC));
        echo json_encode(['ok' => true, 'choirs' => $choirs], JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($workId <= 0) { http_response_code(400); echo json_encode(['error' => 'dienst_id and work_id required']); exit; }

    // Werk: Proben-Bedarf
    $st = $pdo->prepare("SELECT Title, RehearsalsNeeded, OneAndDone FROM Works WHERE id = ? LIMIT 1");
    $st->execute([$workId]);
    $work = $st->fetch(PDO::FETCH_ASSOC);
    if (!$work) { http_response_code(404); echo json_encode(['error' => 'Work not found']); exit; }
    $needed = (int)($work['RehearsalsNeeded'] ?? 0);
    // One-and-Done-Werke gehören dem One-and-Done-Choir, der NICHT probt → niemals Proben
    // eintragen (Entfernen bleibt erlaubt, um Altlasten wegräumen zu können).
    if ($action === 'fill' && (int)($work['OneAndDone'] ?? 0) === 1) { echo json_encode(['ok' => true, 'needed' => 0, 'satisfied' => 0, 'filled' => [], 'already' => [], 'skipped' => 'One-and-Done work — this choir does not rehearse']); exit; }
    // Beim Entfernen ist RehearsalsNeeded egal — wir räumen vorhandene Einträge so oder so weg.
    if ($action === 'fill' && $needed <= 0) { echo json_encode(['ok' => true, 'needed' => 0, 'satisfied' => 0, 'filled' => [], 'already' => [], 'skipped' => 'no RehearsalsNeeded on the work']); exit; }

    // Ziel-Dienst: Datum + Chöre
    $st = $pdo->prepare("SELECT Datum, Auswahl FROM Dienste WHERE id = ? LIMIT 1");
    $st->execute([$dienstId]);
    $dienst = $st->fetch(PDO::FETCH_ASSOC);
    if (!$dienst || !$dienst['Datum']) { http_response_code(404); echo json_encode(['error' => 'Service not found']); exit; }
    if (in_array((int)$dienst['Auswahl'], [5, 6], true)) { echo json_encode(['ok' => true, 'needed' => $needed, 'satisfied' => 0, 'filled' => [], 'already' => [], 'skipped' => 'Target is itself a rehearsal']); exit; }

    // Ziel-Chöre. Hat der User in der App gewählt (choir_ids), zählen genau diese — strikt.
    // Ohne Wahl (nur ein probender Chor, ältere Clients): Singen Section Leaders mit, gehört das
    // Werk in die SECTION-LEADER-Proben; sonst zählen alle dem Dienst zugewiesenen Chöre.
    $st = $pdo->prepare("SELECT c.id, c.Name FROM ServiceChoirs sc JOIN Choirs c ON c.id = sc.ChoirID WHERE sc.DiensteID = ?");
    $st->execute([$dienstId]);
    $allChoirs = []; $slChoirs = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $c) {
        $id = (int)$c['id']; if ($id <= 0) continue;
        $allChoirs[] = $id;
        if (stripos((string)$c['Name'], 'section leader') !== false) $slChoirs[] = $id;
    }
    if ($chosenChoirs) {
        $serviceChoirs = $chosenChoirs;
        $strictChoir   = true;
    } else {
        $serviceChoirs = $slChoirs ?: $allChoirs;
        $strictChoir   = !empty($slChoirs);   // Section-Leader-Fall: NUR echte SL-Proben, keine Toleranz
    }
    // Entfernen räumt die Proben ALLER Chöre des Dienstes — das Stück kann per Auswahl in der
    // Chor- statt der Section-Leader-Probe gelandet sein.
    if ($action === 'remove') {
        $serviceChoirs = $allChoirs;
        $strictChoir   = false;
    }

    // Kandidaten-Proben: zukünftig, vor dem Dienst, rückwärts sortiert (nächste zuerst).
    // Auswahl 5 = volle Chorprobe, 6 = Section-Leader-Probe. Abgesagte Proben (NoRehearsal = 1)
    // zählen NICHT → werden übersprungen, der Autofill weicht auf die Woche davor aus.
    $slotCols = '`' . implode('`,`', RA_SLOTS) . '`';
    $st = $pdo->prepare("SELECT id, Datum, Auswahl, $slotCols FROM Dienste WHERE Auswahl IN (5,6) AND (NoRehearsal IS NULL OR NoRehearsal = 0) AND Datum >= ? AND Datum < ? ORDER BY Datum DESC");
    $st->execute([church_today(), $dienst['Datum']]);
    $rehearsals = $st->fetchAll(PDO::FETCH_ASSOC);

    // Chor-Zuordnungen der Proben in einem Rutsch
    $choirsByRehearsal = [];
    if ($rehearsals) {
        $ids = array_column($rehearsals, 'id');
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $cs = $pdo->prepare("SELECT DiensteID, ChoirID FROM ServiceChoirs WHERE DiensteID IN ($ph)");
        $cs->execute($ids);
        foreach ($cs as $r) $choirsByRehearsal[(int)$r['DiensteID']][] = (int)$r['ChoirID'];
    }

    // Passt eine Probe zu den Ziel-Chören?
    //  - gewählte Chöre (choir_ids): strikt; eine Probe OHNE Chor-Zuordnung zählt nur, wenn ihr
    //    Typ passt (Auswahl 6 = Section-Leader-Probe ↔ SL-Chor gewählt, 5 = Chorprobe ↔ anderer Chor)
    //  - Section-Leader-Automatik: strikt
    //  - sonst tolerant (fehlt einer Seite die Zuordnung, zählt die Probe trotzdem)
    $slChosen    = (bool)array_intersect($chosenChoirs, $slChoirs);
    $otherChosen = (bool)array_diff($chosenChoirs, $slChoirs);
    $rehearsalMatches = function (array $reh) use ($choirsByRehearsal, $serviceChoirs, $strictChoir, $chosenChoirs, $slChosen, $otherChosen, $action): bool {
        $rehChoirs = $choirsByRehearsal[(int)$reh['id']] ?? [];
        if ($chosenChoirs && $action !== 'remove') {
            if (!$rehChoirs) return (int)$reh['Auswahl'] === 6 ? $slChosen : $otherChosen;
            return (bool)array_intersect($serviceChoirs, $rehChoirs);
        }
        if ($strictChoir) return (bool)array_intersect($serviceChoirs, $rehChoirs);
        return !($serviceChoirs && $rehChoirs && !array_intersect($serviceChoirs, $rehChoirs));
    };

    // ----------------------------------------------------------------
    // ENTFERNEN: Werk aus den Proben-Slots im Fenster wieder rausnehmen.
    // Kollisions-Schutz: dient eine Probe noch einer ANDEREN zukünftigen Messe,
    // die dasselbe Werk als Chorstueck hat (Datum ≥ Probe, überlappender Chor),
    // bleibt das Werk in dieser Probe stehen.
    // ----------------------------------------------------------------
    if ($action === 'remove') {
        // Andere zukünftige Messen mit demselben Werk als Chorstueck + alle ihre Chöre.
        // Offertory: OLQA traegt das Chorstueck seit 29.09.2026 dort ein (ein Chorwerk ist nie ein Hymn Tune)
        $st = $pdo->prepare("SELECT id, Datum FROM Dienste WHERE id <> ? AND (PostCommunionAnthem = ? OR Offertory = ?) AND Auswahl NOT IN (5,6) AND Datum >= ?");
        $st->execute([$dienstId, $workId, $workId, church_today()]);
        $otherMasses = $st->fetchAll(PDO::FETCH_ASSOC);
        $otherEff = [];   // [{date, choirs:[id,…]}]
        if ($otherMasses) {
            $oIds = array_column($otherMasses, 'id');
            $ph = implode(',', array_fill(0, count($oIds), '?'));
            $cs = $pdo->prepare("SELECT sc.DiensteID, c.id AS cid, c.Name FROM ServiceChoirs sc JOIN Choirs c ON c.id = sc.ChoirID WHERE sc.DiensteID IN ($ph)");
            $cs->execute($oIds);
            $allByMass = [];
            foreach ($cs as $r) {
                $mid = (int)$r['DiensteID']; $cid = (int)$r['cid'];
                $allByMass[$mid][] = $cid;
            }
            foreach ($otherMasses as $m) {
                $mid = (int)$m['id'];
                // Alle Chöre der anderen Messe schützen (dort kann der Chor frei gewählt worden sein)
                $otherEff[] = ['date' => $m['Datum'], 'choirs' => ($allByMass[$mid] ?? [])];
            }
        }

        $removed = [];
        foreach ($rehearsals as $reh) {
            $rehChoirs = $choirsByRehearsal[(int)$reh['id']] ?? [];
            if (!$rehearsalMatches($reh)) continue;

            // Schützt eine spätere Messe diese Probe noch? (tolerant: fehlt eine Chor-Zuordnung, zählt sie)
            $protected = false;
            foreach ($otherEff as $m2) {
                if ($m2['date'] < $reh['Datum']) continue;
                $match = empty($rehChoirs) || empty($m2['choirs']) || array_intersect($m2['choirs'], $rehChoirs);
                if ($match) { $protected = true; break; }
            }
            if ($protected) continue;

            $clear = [];
            foreach (RA_SLOTS as $col) {
                if ((int)($reh[$col] ?? 0) === $workId) $clear[] = $col;
            }
            if (!$clear) continue;
            $set = implode(', ', array_map(function ($c) { return "`$c` = NULL"; }, $clear));
            $pdo->prepare("UPDATE Dienste SET $set, modified_at = NOW(), modified_by = 'rehearsal-autofill' WHERE id = ?")
                ->execute([(int)$reh['id']]);
            require_once __DIR__ . '/activity-log.php';
            churchActivityLog($pdo, 'update', 'Dienste', (int)$reh['id'], array_fill_keys($clear, null), null, 'rehearsal-autofill');
            foreach ($clear as $col) $removed[] = ['id' => (int)$reh['id'], 'date' => $reh['Datum'], 'slot' => $col];
        }

        // Proben-Slots geaendert → offene Clients (Services/YearCalendar) nachziehen lassen
        if ($removed) wsNotify('update', 'Dienste', null);
        echo json_encode([
            'ok' => true, 'work' => $work['Title'], 'removed' => $removed,
        ], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $satisfied = 0; $filled = []; $already = [];
    foreach ($rehearsals as $reh) {
        if ($satisfied >= $needed) break;

        // Chor-Match. Normal tolerant (fehlt einer Seite die Zuordnung, zählt die Probe trotzdem);
        // im Section-Leader-Fall strikt → nur Proben, die den SL-Chor wirklich tragen.
        if (!$rehearsalMatches($reh)) continue;

        // Werk schon eingetragen? → zählt
        $free = null;
        $found = false;
        foreach (RA_SLOTS as $col) {
            $v = (int)($reh[$col] ?? 0);
            if ($v === $workId) { $found = true; break; }
            if ($v === 0 && $free === null) $free = $col;
        }
        if ($found) { $satisfied++; $already[] = ['id' => (int)$reh['id'], 'date' => $reh['Datum']]; continue; }
        if ($free === null) continue;   // Probe voll

        $pdo->prepare("UPDATE Dienste SET `$free` = ?, modified_at = NOW(), modified_by = 'rehearsal-autofill' WHERE id = ?")
            ->execute([$workId, (int)$reh['id']]);
        require_once __DIR__ . '/activity-log.php';
        churchActivityLog($pdo, 'update', 'Dienste', (int)$reh['id'], [$free => $workId], null, 'rehearsal-autofill');
        $satisfied++;
        $filled[] = ['id' => (int)$reh['id'], 'date' => $reh['Datum'], 'slot' => $free];
    }

    if ($filled) wsNotify('update', 'Dienste', null);
    echo json_encode([
        'ok' => true, 'work' => $work['Title'], 'needed' => $needed, 'satisfied' => $satisfied,
        'filled' => $filled, 'already' => $already,
        'short' => max(0, $needed - $satisfied),   // so viele Proben fehlen (zu wenig Termine/voll)
    ], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
