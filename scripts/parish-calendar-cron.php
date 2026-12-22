<?php
/**
 * scripts/parish-calendar-cron.php — Täglicher Pfarrkalender-Sync (CLI only).
 *
 * Lädt den Pfarrkalender (PARISH_CALENDAR_ICS_URL, OLQA-Google-Kalender), scannt die nächsten 2 Jahre auf
 * Hochzeiten (Regeln + PARISH_CALENDAR_KINDS in api/parish-calendar-lib.php) und legt fehlende
 * Einträge SELBSTÄNDIG im Dienstplan an (Dienste: Auswahl 8 = Wedding). Seit 20.10.2026 wieder aktiv.
 * Der Kalender gewinnt: Dienste werden über Dienste.CalendarUID (Migration 203) mit dem Termin verknüpft;
 * ändert sich dort Datum oder Uhrzeit, zieht der Cron nach und meldet es über die Glocke.
 * Jede Anlage wird allen Admins über die Glocke (Reminders) gemeldet.
 *
 * Sonntags-Taufen um 14 Uhr (Auswahl 19 = Baptism, seit 07.12.2026) kommen genauso herein, mit Kantor und
 * Organist aus den Vorgaben des Service Types; die Glocke meldet sie gesammelt in EINER Nachricht.
 *
 * Absagen: Steht eine verknüpfte ZUKÜNFTIGE Hochzeit nicht mehr im Pfarrkalender, wird sie gelöscht
 * (Nutzerentscheid 07.12.2026; Sicherung der Zeile in logs/, Glocke). Verschwinden in einem Lauf mehr als
 * PC_MAX_DELETES auf einmal, sieht das nach einem kaputten Feed aus: dann nur Warnung.
 * Alle anderen Arten (Beerdigung, Taufe, Quinceañera) bleiben stehen: Dienste.CalendarGoneAt wird gesetzt
 * (Migration 247), Services zeigt die Zeile ausgegraut mit Hinweis, die Glocke meldet es einmal. Taucht der
 * Termin wieder auf, wird die Markierung geleert.
 * Beerdigungen (seit 07.12.2026): der Name aus dem Titel kommt nach Dienste.Deceased.
 *
 * Cron: täglich 14:30 Serverzeit (≈ 5:30 Pacific), nur auf Live — php scripts/parish-calendar-cron.php
 * Optionen: --dry-run (nur loggen, nichts schreiben)
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../api/env-loader.php';   // church_today(), church_log_stamp()
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/parish-calendar-lib.php';

ini_set('memory_limit', '512M');
$dryRun = in_array('--dry-run', $argv ?? [], true);
if (PC_ICS_URL === '') { print("Kein PARISH_CALENDAR_ICS_URL in der .env — nichts zu tun.\n"); exit(0); }
$log = fn(string $m) => print('[' . church_log_stamp() . '] ' . $m . "\n");   // parish wall clock, with its offset

// ── 1) Feed laden (synchron; Cache wird auch vom UI-Scan mitgenutzt) ──
if (!pcFetchSync()) {
    // Fallback: alter Cache noch brauchbar (< 2 Tage)?
    if (!pcCacheFresh(172800)) { $log('FEHLER: ICS-Download fehlgeschlagen, kein brauchbarer Cache.'); exit(1); }
    $log('WARNUNG: Download fehlgeschlagen — nutze Cache von ' . church_format_instant(filemtime(PC_CACHE), 'Y-m-d H:i T'));
} else {
    $log('Feed geladen (' . round(filesize(PC_CACHE) / 1048576, 1) . ' MB).');
}

// ── 2) Vorschläge für die nächsten 365 Tage ──
$from = new DateTimeImmutable(church_today(), church_tz());   // midnight of the parish's today
$to   = $from->modify('+730 days 23:59:59');
$proposals = pcBuildProposals(pcParseEvents((string)file_get_contents(PC_CACHE), $from, $to));
$log(count($proposals) . ' Funeral/Wedding-Events im Fenster ' . $from->format('Y-m-d') . ' – ' . $to->format('Y-m-d') . '.');

$pdo = getDB();

// Bestehende Dienste im Fenster + alle schon mit dem Kalender verknüpften (auch wenn sie inzwischen außerhalb liegen)
$st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, CalendarUID, Bemerkung, Deceased, CalendarGoneAt FROM Dienste
                      WHERE Auswahl IN (" . implode(',', PC_AUSWAHL) . ") AND (Datum BETWEEN ? AND ? OR (CalendarUID IS NOT NULL AND Datum >= ?))");
$st->execute([$from->format('Y-m-d'), $to->format('Y-m-d'), $from->format('Y-m-d')]);
$rows = [];          // id => Dienst
$byUid = [];         // CalendarUID => id
foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
    $r['time'] = substr((string)$r['Uhrzeit'], 0, 5);
    $rows[(int)$r['id']] = $r;
    if ($r['CalendarUID']) $byUid[$r['CalendarUID']] = (int)$r['id'];
}

// Glocken-Empfänger: alle Admins
$admins = $pdo->query("SELECT id FROM Benutzer WHERE Admin = 1")->fetchAll(PDO::FETCH_COLUMN);
$insReminder = $pdo->prepare("INSERT INTO Reminders (user_id, title, body, category, created_at) VALUES (?,?,?,?,NOW())");
$notify = function (string $title, string $body) use ($admins, $insReminder, $dryRun, $log) {
    if ($dryRun) { $log("DRY: Glocke → $title | $body"); return; }
    foreach ($admins as $uid) $insReminder->execute([(int)$uid, $title, $body, 'parish-sync']);
};
$nice = fn(string $d, string $t) => church_format_day($d, 'D, m/d/Y') . ($t !== '' ? ' · ' . $t : '');

// ── 3) Abgleich — der Kalender gewinnt (seit 20.10.2026) ──
// Zuordnung je Kalendertermin: 1) gleiche UID, 2) gleicher Tag ±2 h, 3) gleicher Tag, noch frei (andere Uhrzeit),
// 4) Beerdigung an anderem Tag über den Namen des Verstorbenen (nur von Hand eingetragene, 15.12.2026).
// Zugeordnete Dienste übernehmen Datum + Uhrzeit aus dem Kalender (Glocke bei Änderung); ohne Zuordnung → neu anlegen.
$insDienst = $pdo->prepare(
    "INSERT INTO Dienste (Datum, Uhrzeit, Auswahl, Feast, Bemerkung, WithChoir, CalendarUID, BenutzerID, OrganistID, Deceased, created_at, created_by)
     VALUES (?,?,?,?,?,0,?,?,?,?,NOW(),'parish-cron')");
$back    = $pdo->prepare("UPDATE Dienste SET CalendarGoneAt = NULL WHERE id = ?");
$setName = $pdo->prepare("UPDATE Dienste SET Deceased = ? WHERE id = ? AND (Deceased IS NULL OR Deceased = '')");
// Taufen: Kantor + Organist aus den Vorgaben des Service Types (set per service type)
$bapDefaults = $pdo->query("SELECT DefaultCantorID, DefaultOrganistID FROM ServiceTypes WHERE id = " . SVC_BAPTISM)->fetch(PDO::FETCH_ASSOC) ?: [];
$bapCantor   = ((int)($bapDefaults['DefaultCantorID'] ?? 0)) ?: null;
$bapOrganist = ((int)($bapDefaults['DefaultOrganistID'] ?? 0)) ?: null;
$baptismsAdded = [];   // eine Glocke für alle neuen Taufen
$upd = $pdo->prepare("UPDATE Dienste SET Datum = ?, Uhrzeit = ?, CalendarUID = ?, modified_at = NOW(), modified_by = 'parish-cron' WHERE id = ?");
$link = $pdo->prepare("UPDATE Dienste SET CalendarUID = ? WHERE id = ?");
$taken = [];   // Dienst-IDs, die schon einem Kalendertermin gehören
$feedUids = [];
$created = $changed = 0;
$sameDay = function (array $p, ?int $tol) use (&$rows, &$taken) {
    foreach ($rows as $id => $r) {
        if (isset($taken[$id]) || $r['Datum'] !== $p['date'] || (int)$r['Auswahl'] !== $p['auswahl']) continue;
        if ($r['CalendarUID'] && $r['CalendarUID'] !== $p['uid']) continue;   // gehört schon zu einem anderen Termin
        // Beerdigung von Hand eingetragen (15.12.2026): Name des Verstorbenen muss passen (Nachname im Kalendertitel)
        if (!$r['CalendarUID'] && $p['auswahl'] === SVC_FUNERAL && trim((string)$r['Deceased']) !== '') {
            $parts = preg_split('/\s+/', trim((string)$r['Deceased']));
            $last = mb_strtolower((string)end($parts));
            if ($last !== '' && !str_contains(mb_strtolower($p['summary'] . ' ' . $p['name']), $last)) continue;
        }
        if ($tol === null || $p['time'] === '' || $r['time'] === '') return $id;
        [$ph, $pm] = array_map('intval', explode(':', $p['time']));
        [$eh, $em] = array_map('intval', explode(':', $r['time']));
        if (abs(($ph * 60 + $pm) - ($eh * 60 + $em)) <= $tol) return $id;
    }
    return null;
};
// Zwei Durchgänge, damit genaue Treffer (UID, ±2 h) Vorrang vor „gleicher Tag, andere Uhrzeit" haben
$assign = [];
foreach ($proposals as $i => $p) {
    if ($p['uid'] !== '') $feedUids[$p['uid']] = true;
    $id = ($p['uid'] !== '' && isset($byUid[$p['uid']]) && !isset($taken[$byUid[$p['uid']]])) ? $byUid[$p['uid']] : $sameDay($p, 120);
    if ($id !== null) { $assign[$i] = $id; $taken[$id] = true; }
}
foreach ($proposals as $i => $p) {
    if (isset($assign[$i])) continue;
    $id = $sameDay($p, null);
    if ($id !== null) { $assign[$i] = $id; $taken[$id] = true; }
}
// 3. Durchgang (15.12.2026): Beerdigung an einem ANDEREN Tag — von Hand eingetragene Beerdigung (ohne Kalender-UID)
// über den Nachnamen des Verstorbenen finden; genau ein Treffer nötig. Der Dienst wird dann auf das Kalenderdatum verschoben.
$lastOf = function (string $name): string { $w = preg_split('/\s+/', trim($name)); return mb_strtolower((string)end($w)); };
foreach ($proposals as $i => $p) {
    if (isset($assign[$i]) || $p['auswahl'] !== SVC_FUNERAL) continue;
    $text = mb_strtolower($p['summary'] . ' ' . $p['name']);
    $hits = array_keys(array_filter($rows, function ($r) use ($text, &$taken, $lastOf) {
        if (isset($taken[$r['id']]) || $r['CalendarUID'] || (int)$r['Auswahl'] !== SVC_FUNERAL) return false;
        $last = $lastOf((string)$r['Deceased']);
        return mb_strlen($last) >= 3 && preg_match('/\b' . preg_quote($last, '/') . '\b/u', $text);
    }));
    if (count($hits) === 1) { $assign[$i] = $hits[0]; $taken[$hits[0]] = true; $log("NAME: Kalendertermin {$p['date']} „{$p['summary']}“ gehört zu Dienst #{$hits[0]} ({$rows[$hits[0]]['Datum']}, {$rows[$hits[0]]['Deceased']})"); }
    elseif (count($hits) > 1) $log("WARNUNG: Kalendertermin {$p['date']} „{$p['summary']}“ passt zu mehreren Beerdigungen (#" . implode(', #', $hits) . ') — nichts verknüpft.');
}

foreach ($proposals as $i => $p) {
    $meta = pcKindMeta($p['auswahl']);
    if (isset($assign[$i])) {
        $r = $rows[$assign[$i]];
        if ($r['CalendarGoneAt']) {   // war als „nicht mehr im Kalender" markiert und ist wieder da
            $log("WIEDER DA: Dienst #{$r['id']} ({$r['Datum']} {$meta['label']}) steht wieder im Pfarrkalender.");
            if (!$dryRun) $back->execute([$r['id']]);
        }
        if ($p['auswahl'] === SVC_FUNERAL && $p['name'] !== '' && trim((string)$r['Deceased']) === '' && !$dryRun) $setName->execute([$p['name'], $r['id']]);
        $moved = $r['Datum'] !== $p['date'] || ($p['time'] !== '' && $r['time'] !== $p['time']);
        // von Hand eingetragen und jetzt im Kalender gefunden (15.12.2026)
        if (!$r['CalendarUID'] && $p['uid'] !== '') {
            $log("GEFUNDEN: Dienst #{$r['id']} ({$r['Datum']} {$r['time']} {$meta['label']}) steht jetzt im Pfarrkalender: {$p['summary']}");
            if (!$moved) $notify("✅ {$meta['label']} found in the parish calendar", $nice($r['Datum'], $r['time']) . ($p['name'] !== '' ? " — {$p['name']}" : '') . ' — same day and time as entered.');
        }
        if (!$moved) {
            if ($r['CalendarUID'] !== $p['uid'] && $p['uid'] !== '' && !$dryRun) $link->execute([$p['uid'], $r['id']]);
            continue;
        }
        $newTime = $p['time'] !== '' ? $p['time'] : $r['time'];
        $log("GEÄNDERT: Dienst #{$r['id']} {$r['Datum']} {$r['time']} → {$p['date']} $newTime ({$p['summary']})");
        if (!$dryRun) $upd->execute([$p['date'], $newTime ?: null, $p['uid'] ?: $r['CalendarUID'], $r['id']]);
        $changed++;
        $notify("🕑 {$meta['label']} updated from the parish calendar",
            "{$p['name']}: " . $nice($r['Datum'], $r['time']) . ' → ' . $nice($p['date'], $newTime) . ' (the parish calendar is always right)');
        continue;
    }
    if ($dryRun) { $log("DRY: anlegen → {$p['date']} {$p['time']} {$meta['feast']} ({$p['summary']})"); $created++; continue; }
    $isBap = $p['auswahl'] === SVC_BAPTISM;
    $insDienst->execute([$p['date'], $p['time'] ?: null, $p['auswahl'], $meta['feast'], 'Parish calendar: ' . $p['summary'], $p['uid'] ?: null,
        $isBap ? $bapCantor : null, $isBap ? $bapOrganist : null, $p['auswahl'] === SVC_FUNERAL && $p['name'] !== '' ? $p['name'] : null]);
    $created++;
    if ($isBap) $baptismsAdded[] = $nice($p['date'], $p['time']);
    else $notify("{$meta['icon']} {$meta['label']} added automatically",
        $nice($p['date'], $p['time']) . " — {$p['name']} (taken from the parish calendar)");
    $log("angelegt: {$p['date']} {$p['time']} {$meta['feast']} — {$p['summary']}");
}

if ($baptismsAdded) {
    $n = count($baptismsAdded);
    $notify("💧 $n " . ($n === 1 ? 'Baptism' : 'Baptisms') . ' added automatically',
        implode('; ', array_slice($baptismsAdded, 0, 12)) . ($n > 12 ? '; … and ' . ($n - 12) . ' more' : '') . ' (taken from the parish calendar)');
}

// ── 4) Absagen: verknüpfte Dienste, deren Termin nicht mehr im Kalender steht ──
// Hochzeiten werden gelöscht (Nutzer 07.12.2026), alles andere nur gemeldet. Mehr als PC_MAX_DELETES
// verschwundene Hochzeiten in einem Lauf → vermutlich Feed-Fehler: nichts löschen, nur melden.
const PC_MAX_DELETES = 3;
$gone = array_values(array_filter($rows, fn($r) => $r['CalendarUID'] && !isset($feedUids[$r['CalendarUID']]) && !isset($taken[$r['id']])));
$goneWeddings = array_filter($gone, fn($r) => (int)$r['Auswahl'] === SVC_WEDDING);
$mayDelete = count($goneWeddings) <= PC_MAX_DELETES;
if (!$mayDelete) $log('WARNUNG: ' . count($goneWeddings) . ' Hochzeiten fehlen auf einmal im Pfarrkalender — nichts gelöscht.');
$deleted = 0;
require_once __DIR__ . '/../api/activity-log.php';
foreach ($gone as $r) {
    $label = pcKindMeta((int)$r['Auswahl'])['label'];
    if ((int)$r['Auswahl'] === SVC_WEDDING && $mayDelete) {
        $log("GELÖSCHT: Dienst #{$r['id']} ({$r['Datum']} {$r['time']} $label) steht nicht mehr im Pfarrkalender.");
        if ($dryRun) { $deleted++; continue; }
        $full = $pdo->prepare('SELECT * FROM Dienste WHERE id = ?');
        $full->execute([$r['id']]);
        $bak = __DIR__ . '/../logs/parish-deleted-' . (int)$r['id'] . '-' . church_today() . '.json';
        if (file_put_contents($bak, json_encode($full->fetch(PDO::FETCH_ASSOC), JSON_UNESCAPED_UNICODE)) === false) {
            $log("FEHLER: Sicherung von Dienst #{$r['id']} nicht geschrieben — nicht gelöscht.");
            continue;
        }
        $pdo->prepare('DELETE FROM Dienste WHERE id = ?')->execute([$r['id']]);
        churchActivityLog($pdo, 'delete', 'Dienste', (int)$r['id'], null, ['id' => 0, 'email' => 'parish-cron'], 'parish-calendar');
        $deleted++;
        $notify("🗑 $label removed",
            $nice($r['Datum'], $r['time']) . ' — ' . trim(str_replace(['Parish calendar:', '[Calendar cancellation reported]'], '', (string)$r['Bemerkung']))
            . ' is no longer in the parish calendar and was deleted from Services.');
        continue;
    }
    if ($r['CalendarGoneAt']) continue;   // schon gemeldet
    $who = trim((string)$r['Deceased']);
    $log("WARNUNG: Dienst #{$r['id']} ({$r['Datum']} $label) ist nicht mehr im Pfarrkalender.");
    if (!$dryRun) $pdo->prepare("UPDATE Dienste SET CalendarGoneAt = NOW() WHERE id = ?")->execute([$r['id']]);
    $notify("⚠️ $label no longer in the parish calendar",
        $nice($r['Datum'], $r['time']) . ($who !== '' ? " — $who" : '') . '. It stays in Services, grayed out. Delete it there if it was canceled.');
}

$log("Fertig: $created neu angelegt, $changed nach dem Kalender geändert, $deleted gelöscht" . ($dryRun ? ' (dry-run)' : '') . '.');
