<?php
/**
 * api/binder-todos-lib.php — „Prepare liturgical binder" für die Assistenz (OLQA, 25.10.2026).
 *
 * Jeden Mittwoch (ab 6 Uhr, Gemeindezeit) bekommt die Assistenz (AppConfig license_todo_user, Liste license_todo_list —
 * Assistenz) zwei Todos für die Sonntagsmesse um binder_todo_time (Standard 10:15):
 *   „Prepare liturgical binder — Cantor (Green) · Sun, Nov 1"    Kennung [binder:cantor:<DienstID>]
 *   „Prepare liturgical binder — Organist (Green) · Sun, Nov 1"  Kennung [binder:organist:<DienstID>]
 * Farbe = Dienste.Farbe. Angehängt ist die Mappe des Dienstes (TodoAttachments Kind 'package', Rolle cantor/organist):
 * sie zeigt immer auf die neueste ServiceScores-Fassung — wer im Service-Fenster neu erzeugt, aktualisiert damit
 * auch die Aufgabe. Gibt es noch keine Fassung, erzeugt der Browser sie beim Öffnen des Anhangs
 * (modules/Todo/TodoAttachments.js, wie „Generate PDFs" im Fenster). Ein gelöschtes Todo legt die Automatik nicht neu an
 * (nur am Mittwoch, Kennung schon vergeben → nichts).
 * Hochzeiten (weißer Ordner) und Beerdigungen (schwarzer Ordner), seit 25.10.2026: je Woche Mittwoch–Dienstag EIN Todo
 * je Art und Rolle, z. B. „Prepare funeral binders (Black) — Cantor · Thu, Oct 29 + Sat, Oct 31“, mit einer Mappe je
 * Termin — die Assistenz packt alle in den Ordner. Kennung [binder-<wedding|funeral>:<role>:<Mittwoch>]. Angelegt ab
 * Mittwoch 6 Uhr; kommt später in der Woche ein Termin dazu, hängt der Cron ihn an das offene Todo (oder legt es an,
 * falls es noch keins gibt); ein abgesagter Termin fällt aus dem offenen Todo heraus. Erledigte Todos bleiben unberührt.
 * Aufrufer: scripts/rehearsal-folders-cron.php (stündlich).
 */
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/rituals.php';   // SVC_WEDDING / SVC_FUNERAL

const TB_BY = 'binder-todos';
const TB_ROLES = ['cantor' => 'Cantor', 'organist' => 'Organist'];

function tbCfg(PDO $pdo, string $key, string $default = ''): string {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    return $v === false || $v === null || $v === '' ? $default : (string)$v;
}

/** Sonntagsmesse um binder_todo_time an diesem Tag (oder null) */
function tbMass(PDO $pdo, string $sunday): ?array {
    $time = tbCfg($pdo, 'binder_todo_time', '10:15');
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Feast, Farbe FROM Dienste
                         WHERE Datum = ? AND Auswahl = 1 AND LEFT(Uhrzeit, 5) = ? AND COALESCE(NotResponsible, 0) = 0 LIMIT 1");
    $st->execute([$sunday, substr($time, 0, 5)]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

/** Beide Todos für diesen Sonntag anlegen (fehlende). Rückgabe: Anzahl neu angelegter Todos. */
function tbSyncSunday(PDO $pdo, string $sunday): int {
    $assignee = (int)tbCfg($pdo, 'license_todo_user');
    $d = $assignee ? tbMass($pdo, $sunday) : null;
    if (!$d) return 0;
    $owner = (int)tbCfg($pdo, 'contact_music_director', '1') ?: 1;
    $list = (int)tbCfg($pdo, 'license_todo_list') ?: null;
    $sid = (int)$d['id'];
    $color = trim((string)$d['Farbe']);
    $day = church_format_day((string)$d['Datum'], 'D, M j');
    $find = $pdo->prepare("SELECT id FROM ToDo WHERE Note LIKE ? LIMIT 1");
    $n = 0;
    foreach (TB_ROLES as $role => $label) {
        $marker = "[binder:$role:$sid]";
        $find->execute(['%' . $marker . '%']);
        if ($find->fetchColumn()) continue;
        $what = "Prepare liturgical binder — $label" . ($color !== '' ? " ($color)" : '') . " · $day";
        $note = "Binder for the $label of the " . church_format_clock((string)$d['Uhrzeit']) . ' Mass'
              . (trim((string)$d['Feast']) !== '' ? ' (' . trim((string)$d['Feast']) . ')' : '')
              . ($color !== '' ? ", liturgical color $color" : '') . '. The attached PDF is always the latest version. ' . $marker;
        $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                       VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), ?)")
            ->execute([mb_substr($what, 0, 255), $note, $owner, $assignee, $list, $sunday, TB_BY]);
        $todoId = (int)$pdo->lastInsertId();
        $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, DienstID, Role, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
                       VALUES (?, 'package', ?, ?, NULL, 0, 0, 0, 0, NOW(), ?)")->execute([$todoId, $sid, $role, $owner]);
        try { wsNotify('create', 'ToDo', $todoId); } catch (\Throwable $e) {}
        $n++;
    }
    return $n;
}

const TB_OCCASIONS = [
    'wedding' => ['type' => SVC_WEDDING, 'title' => 'wedding', 'folder' => 'White'],
    'funeral' => ['type' => SVC_FUNERAL, 'title' => 'funeral', 'folder' => 'Black'],
];

/** Mittwoch der laufenden Binder-Woche (Mi 6 Uhr – Di) oder null vor dem ersten Mittwoch 6 Uhr */
function tbWeekStart(): string {
    $now = church_now();
    $back = ((int)$now->format('N') - 3 + 7) % 7;   // Tage seit dem letzten Mittwoch
    if ($back === 0 && (int)$now->format('G') < 6) $back = 7;
    return church_today("-$back days");
}

/** Hochzeiten bzw. Beerdigungen von $from bis $to (inkl.), die noch bevorstehen (heute: Uhrzeit noch nicht vorbei) */
function tbOccasionServices(PDO $pdo, int $type, string $from, string $to): array {
    $today = church_today();
    $now = church_now()->format('H:i');
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit FROM Dienste WHERE Auswahl = ? AND Datum BETWEEN ? AND ?
                           AND COALESCE(NotResponsible, 0) = 0 ORDER BY Datum, Uhrzeit");
    $st->execute([$type, max($from, $today), $to]);
    return array_values(array_filter($st->fetchAll(PDO::FETCH_ASSOC),
        fn($r) => $r['Datum'] > $today || substr((string)$r['Uhrzeit'], 0, 5) > $now));
}

/** Ein Wochen-Todo je Art und Rolle abgleichen. Rückgabe: Anzahl Änderungen. */
function tbSyncOccasionWeek(PDO $pdo, string $weekStart): int {
    $assignee = (int)tbCfg($pdo, 'license_todo_user');
    if (!$assignee) return 0;
    $owner = (int)tbCfg($pdo, 'contact_music_director', '1') ?: 1;
    $list = (int)tbCfg($pdo, 'license_todo_list') ?: null;
    $weekEnd = church_day_modify($weekStart, '+6 days');
    $n = 0;
    foreach (TB_OCCASIONS as $kind => $occ) {
        $services = tbOccasionServices($pdo, $occ['type'], $weekStart, $weekEnd);
        foreach (TB_ROLES as $role => $label) {
            $marker = "[binder-$kind:$role:$weekStart]";
            $st = $pdo->prepare("SELECT id, Status FROM ToDo WHERE Note LIKE ? ORDER BY id DESC LIMIT 1");
            $st->execute(['%' . $marker . '%']);
            $todo = $st->fetch(PDO::FETCH_ASSOC) ?: null;
            if ($todo && strtolower((string)$todo['Status']) === 'done') continue;
            if (!$todo && !$services) continue;
            $todoId = $todo ? (int)$todo['id'] : 0;
            // Mappen des Todos: fehlende Termine dazu, abgesagte/verschobene (nicht mehr in der Woche) heraus
            $have = [];
            if ($todoId) {
                $a = $pdo->prepare("SELECT id, DienstID FROM TodoAttachments WHERE TodoID = ? AND Kind = 'package' AND Role = ?");
                $a->execute([$todoId, $role]);
                foreach ($a->fetchAll(PDO::FETCH_ASSOC) as $r) $have[(int)$r['DienstID']] = (int)$r['id'];
            }
            $want = array_column($services, null, 'id');
            $changed = false;
            foreach ($have as $dId => $attId) {
                if (isset($want[$dId])) continue;
                // schon vorbei (heute vor dem Termin-Tag nicht mehr gelistet) → stehen lassen; nur wirklich weg/verschoben heraus
                $d = $pdo->prepare("SELECT Datum, Auswahl FROM Dienste WHERE id = ?");
                $d->execute([$dId]);
                $row = $d->fetch(PDO::FETCH_ASSOC);
                if ($row && (int)$row['Auswahl'] === $occ['type'] && $row['Datum'] >= $weekStart && $row['Datum'] <= church_today()) continue;   // schon gelaufen: bleibt
                $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([$attId]);
                unset($have[$dId]);
                $changed = true;
            }
            if (!$todoId) {
                $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                               VALUES ('', ?, 'open', ?, ?, ?, NULL, 0, NOW(), ?)")
                    ->execute([$marker, $owner, $assignee, $list, TB_BY]);
                $todoId = (int)$pdo->lastInsertId();
                $changed = true;
                $isNew = true;
            }
            foreach ($want as $dId => $d) {
                if (isset($have[$dId])) continue;
                $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, DienstID, Role, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
                               VALUES (?, 'package', ?, ?, NULL, 0, 0, 0, 0, NOW(), ?)")->execute([$todoId, $dId, $role, $owner]);
                $have[$dId] = 1;
                $changed = true;
            }
            if (!$changed) continue;
            // Titel, Notiz und Fälligkeit nach den Terminen des Todos
            $a = $pdo->prepare("SELECT d.Datum, d.Uhrzeit FROM TodoAttachments t JOIN Dienste d ON d.id = t.DienstID
                                WHERE t.TodoID = ? AND t.Kind = 'package' ORDER BY d.Datum, d.Uhrzeit");
            $a->execute([$todoId]);
            $rows = $a->fetchAll(PDO::FETCH_ASSOC);
            if (!$rows) {   // alle abgesagt → Todo weg
                $pdo->prepare("DELETE FROM TodoAttachments WHERE TodoID = ?")->execute([$todoId]);
                $pdo->prepare("DELETE FROM ToDo WHERE id = ?")->execute([$todoId]);
                try { wsNotify('delete', 'ToDo', $todoId); } catch (\Throwable $e) {}
                $n++;
                continue;
            }
            $when = array_map(fn($r) => church_format_day((string)$r['Datum'], 'D, M j') . ' ' . church_format_clock((string)$r['Uhrzeit']), $rows);
            $count = count($rows);
            $what = "Prepare {$occ['title']} binder" . ($count > 1 ? "s ($count)" : '') . " ({$occ['folder']}) — $label · " . implode(' + ', $when);
            $note = ($count > 1 ? "$count {$occ['title']}s this week — put all of them into the {$occ['folder']} $label binder. " : "{$occ['folder']} $label binder. ")
                  . 'Each attached PDF is always the latest version. ' . $marker;
            $pdo->prepare("UPDATE ToDo SET What = ?, Note = ?, Until = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([mb_substr($what, 0, 255), $note, $rows[0]['Datum'], TB_BY, $todoId]);
            try { wsNotify(!empty($isNew) ? 'create' : 'update', 'ToDo', $todoId); } catch (\Throwable $e) {}
            unset($isNew);
            $n++;
        }
    }
    return $n;
}

/** Cron: mittwochs ab 6 Uhr der Sonntag; Hochzeiten/Beerdigungen der Binder-Woche bei jedem Lauf */
function tbSync(PDO $pdo): int {
    $now = church_now();
    $n = 0;
    if ((int)$now->format('N') === 3 && (int)$now->format('G') >= 6) $n += tbSyncSunday($pdo, church_today('+4 days'));
    return $n + tbSyncOccasionWeek($pdo, tbWeekStart());
}
