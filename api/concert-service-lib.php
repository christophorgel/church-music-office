<?php
/**
 * api/concert-service-lib.php — Der Dienst vom Typ Concert ist die Kalenderwahrheit (seit 18.10.2026).
 *
 * Jedes Konzert — ein Recital der eigenen Reihe (Recitals, api/organ-recitals.php) oder eine Vermietung
 * (Concerts, api/concerts.php) — hängt mit `DiensteID` an genau einem Dienst mit Auswahl = SVC_CONCERT
 * (api/rituals.php). Nur der Dienst steht im Kalender-Feed, im Jahresplan und in Services; die Module
 * tragen Zusatzdaten (Kosten, Vertrag, Dokumente). Hier liegen die gemeinsamen Bausteine:
 *
 *  - concertServiceCreate():   Dienst anlegen (Datum, Uhrzeit, Titel als Feast, Hinweis als Bemerkung)
 *  - concertServiceSync():     Datum/Uhrzeit/Ende/Titel vom Modul auf den Dienst durchschreiben (eine Quelle)
 *  - concertServiceInfo():     Datum, Uhrzeit, Titel und ob der Dienst gelöscht werden dürfte
 *  - concertServiceDeletable(): true, wenn der Dienst weder Musik noch Besetzung trägt
 *  - concertServiceDelete():   Dienst löschen, nur wenn deletable
 *  - concertServicesOnDay():   Concert-Dienste eines Tages zur Verknüpfung (mit Vermerk, woran sie schon hängen)
 *  - concertServiceLinkError(): Prüfung vor dem Verknüpfen eines bestehenden Dienstes
 *  - concertServiceSetTentative(): Dienst als vorläufig markieren (Dienste.Status = 'ghost', in Services „Tentative",
 *    im Kalender-Feed STATUS:TENTATIVE) bzw. die Markierung wieder entfernen — „Music sent" bleibt unberührt
 *
 * Tage sind 'YYYY-MM-DD', Uhrzeiten werden als 'HH:MM:SS' in Dienste.Uhrzeit/EndTime geschrieben und als
 * 'HH:MM' zurückgegeben. Nach jedem Schreiben geht wsNotify() an die offenen Browser (api/ws-notify.php).
 */
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/activity-log.php';   // Verlauf (I-60): jedes Anlegen/Ändern/Löschen des Dienstes

/** Spalten, in denen ein Concert-Dienst Musik tragen kann (layouts/concert.json: ChoirPiece1–20, dazu die üblichen Felder). */
const CONCERT_SERVICE_MUSIC_COLUMNS = [
    'ChoirPiece1', 'ChoirPiece2', 'ChoirPiece3', 'ChoirPiece4', 'ChoirPiece5', 'ChoirPiece6', 'ChoirPiece7', 'ChoirPiece8', 'ChoirPiece9', 'ChoirPiece10',
    'ChoirPiece11', 'ChoirPiece12', 'ChoirPiece13', 'ChoirPiece14', 'ChoirPiece15', 'ChoirPiece16', 'ChoirPiece17', 'ChoirPiece18', 'ChoirPiece19', 'ChoirPiece20',
    'Prelude', 'Opening Hymn', 'Offertory', 'Communion', 'PostCommunionAnthem', 'Closing',   // Dienste.`Choir Anthem` ist seit 18.10.2026 weg
];

/** 'HH:MM[:SS]' → 'HH:MM:SS' für die Datenbank, sonst null. */
function concertServiceTimeDb($t): ?string {
    $t = trim((string)$t);
    if (!preg_match('/^(\d{1,2}):(\d{2})/', $t, $m) || (int)$m[1] > 23 || (int)$m[2] > 59) return null;
    return sprintf('%02d:%02d:00', $m[1], $m[2]);
}

/** Datenbank-Uhrzeit → 'HH:MM' für die Oberfläche, sonst ''. */
function concertServiceTimeOut($t): string {
    $t = trim((string)$t);
    return preg_match('/^(\d{1,2}):(\d{2})/', $t, $m) ? sprintf('%02d:%02d', $m[1], $m[2]) : '';
}

function concertServiceDay($d): ?string {
    $d = trim((string)$d);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) ? $d : null;
}

/**
 * Dienst vom Typ Concert anlegen. $title wird Feast (so heißt der Termin in Services und im Feed),
 * $note die Bemerkung (nur beim Anlegen gesetzt; der Dienst-Dialog darf sie danach ändern).
 */
function concertServiceCreate(PDO $pdo, string $day, ?string $time, string $title, string $login, ?string $note = null, ?string $endTime = null): int {
    $day = concertServiceDay($day) ?? throw new InvalidArgumentException('A service needs a date');
    $fields = ['Datum' => $day, 'Uhrzeit' => concertServiceTimeDb($time), 'EndTime' => concertServiceTimeDb($endTime), 'Auswahl' => SVC_CONCERT,
               'Feast' => mb_substr(trim($title), 0, 255) ?: 'Concert', 'Bemerkung' => $note !== null && trim($note) !== '' ? mb_substr(trim($note), 0, 2000) : null,
               'WithChoir' => 0, 'NoRehearsal' => 0];
    $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, EndTime, Auswahl, Feast, Bemerkung, WithChoir, NoRehearsal, created_at, created_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)")
        ->execute([...array_values($fields), mb_substr($login, 0, 64)]);
    $id = (int)$pdo->lastInsertId();
    churchActivityLog($pdo, 'create', 'Dienste', $id, $fields, null, 'concerts');
    wsNotify('create', 'Dienste', $id);
    return $id;
}

/** Datum/Uhrzeit/Ende/Titel auf den Dienst schreiben; nur was sich ändert. Liefert true, wenn geschrieben wurde. */
function concertServiceSync(PDO $pdo, int $diensteId, ?string $day, ?string $time, ?string $title, ?string $endTime = null): bool {
    if ($diensteId <= 0) return false;
    $st = $pdo->prepare("SELECT Datum, Uhrzeit, EndTime, Feast FROM Dienste WHERE id = ?");
    $st->execute([$diensteId]);
    $cur = $st->fetch(PDO::FETCH_ASSOC);
    if (!$cur) return false;
    $set = [];
    $day = concertServiceDay($day);
    if ($day !== null && $day !== substr((string)$cur['Datum'], 0, 10)) $set['Datum'] = $day;
    $t = concertServiceTimeDb($time);
    if ($t !== null && concertServiceTimeOut($cur['Uhrzeit']) !== concertServiceTimeOut($t)) $set['Uhrzeit'] = $t;
    $e = concertServiceTimeDb($endTime);
    if ($endTime !== null && concertServiceTimeOut($cur['EndTime']) !== concertServiceTimeOut($e)) $set['EndTime'] = $e;
    $title = $title === null ? null : mb_substr(trim($title), 0, 255);
    if ($title !== null && $title !== '' && $title !== (string)$cur['Feast']) $set['Feast'] = $title;
    if (!$set) return false;
    $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set)));
    $pdo->prepare("UPDATE Dienste SET $sql, modified_at = NOW() WHERE id = ?")->execute([...array_values($set), $diensteId]);
    churchActivityLog($pdo, 'update', 'Dienste', $diensteId, $set, null, 'concerts');
    wsNotify('update', 'Dienste', $diensteId);
    return true;
}

/** Vorläufig (true) oder fest (false). Schreibt nur, wenn der Status leer oder 'ghost' ist. true = geändert. */
function concertServiceSetTentative(PDO $pdo, int $diensteId, bool $tentative): bool {
    if ($diensteId <= 0) return false;
    $st = $pdo->prepare("SELECT Status FROM Dienste WHERE id = ?");
    $st->execute([$diensteId]);
    $cur = $st->fetchColumn();
    if ($cur === false) return false;
    $cur = strtolower(trim((string)$cur));
    if ($cur !== '' && $cur !== 'ghost') return false;
    if (($cur === 'ghost') === $tentative) return false;
    $pdo->prepare("UPDATE Dienste SET Status = ?, modified_at = NOW() WHERE id = ?")->execute([$tentative ? 'ghost' : null, $diensteId]);
    churchActivityLog($pdo, 'update', 'Dienste', $diensteId, ['Status' => $tentative ? 'ghost' : null], null, 'concerts');
    wsNotify('update', 'Dienste', $diensteId);
    return true;
}

/** Trägt der Dienst Musik oder Besetzung? Dann bleibt er beim Löschen des Konzerts stehen. */
function concertServiceHasContent(PDO $pdo, int $diensteId): bool {
    $cols = implode(', ', array_map(fn($c) => "`$c`", CONCERT_SERVICE_MUSIC_COLUMNS));
    $st = $pdo->prepare("SELECT BenutzerID, OrganistID, $cols FROM Dienste WHERE id = ?");
    $st->execute([$diensteId]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return false;
    foreach ($row as $v) if ($v !== null && $v !== '' && (string)$v !== '0') return true;
    foreach (['ServiceChoirs', 'ServiceMusicians'] as $t) {
        $n = $pdo->prepare("SELECT COUNT(*) FROM $t WHERE DiensteID = ?");
        $n->execute([$diensteId]);
        if ((int)$n->fetchColumn() > 0) return true;
    }
    return false;
}

function concertServiceDeletable(PDO $pdo, int $diensteId): bool {
    return $diensteId > 0 && !concertServiceHasContent($pdo, $diensteId);
}

/** Dienst für die Oberfläche: Tag, Uhrzeit, Titel, ob er noch ein Concert ist und ob er gelöscht werden dürfte. null, wenn er fehlt. */
function concertServiceInfo(PDO $pdo, int $diensteId): ?array {
    if ($diensteId <= 0) return null;
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, EndTime, Auswahl, Feast FROM Dienste WHERE id = ?");
    $st->execute([$diensteId]);
    $d = $st->fetch(PDO::FETCH_ASSOC);
    if (!$d) return null;
    $hasContent = concertServiceHasContent($pdo, $diensteId);
    return ['id' => (int)$d['id'], 'day' => substr((string)$d['Datum'], 0, 10), 'time' => concertServiceTimeOut($d['Uhrzeit']), 'end' => concertServiceTimeOut($d['EndTime']),
            'title' => (string)$d['Feast'], 'isConcert' => (int)$d['Auswahl'] === SVC_CONCERT, 'hasContent' => $hasContent, 'deletable' => !$hasContent];
}

/** Dienst löschen, wenn er keine Musik/Besetzung trägt. true = gelöscht. */
function concertServiceDelete(PDO $pdo, int $diensteId): bool {
    if (!concertServiceDeletable($pdo, $diensteId)) return false;
    $pdo->prepare("DELETE FROM Dienste WHERE id = ?")->execute([$diensteId]);
    churchActivityLog($pdo, 'delete', 'Dienste', $diensteId, null, null, 'concerts');
    wsNotify('delete', 'Dienste', $diensteId);
    return true;
}

/**
 * Concert-Dienste eines Tages zur Verknüpfung: id, time, title, dazu `linked` ('recital' | 'concert' | null),
 * wenn schon ein Recital oder eine Vermietung daran hängt. $exclude: ['recital' => id, 'concert' => id] — das
 * eigene Konzert zählt nicht als fremde Verknüpfung.
 */
function concertServicesOnDay(PDO $pdo, string $day, array $exclude = []): array {
    $day = concertServiceDay($day);
    if (!$day) return [];
    $st = $pdo->prepare("SELECT d.id, d.Uhrzeit, d.Feast,
                                (SELECT r.id FROM Recitals r WHERE r.DiensteID = d.id LIMIT 1) AS RecitalID,
                                (SELECT c.id FROM Concerts c WHERE c.DiensteID = d.id LIMIT 1) AS ConcertID
                           FROM Dienste d WHERE d.Auswahl = ? AND d.Datum = ? ORDER BY d.Uhrzeit, d.id");
    $st->execute([SVC_CONCERT, $day]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        $linked = null;
        if ($d['RecitalID'] && (int)$d['RecitalID'] !== (int)($exclude['recital'] ?? 0)) $linked = 'recital';
        elseif ($d['ConcertID'] && (int)$d['ConcertID'] !== (int)($exclude['concert'] ?? 0)) $linked = 'concert';
        $out[] = ['id' => (int)$d['id'], 'time' => concertServiceTimeOut($d['Uhrzeit']), 'title' => (string)$d['Feast'], 'linked' => $linked];
    }
    return $out;
}

/** Darf dieser Dienst mit dem Konzert verknüpft werden? Fehlertext oder null. */
function concertServiceLinkError(PDO $pdo, int $diensteId, array $exclude = []): ?string {
    $info = concertServiceInfo($pdo, $diensteId);
    if (!$info) return 'Service not found';
    if (!$info['isConcert']) return 'Only a service of the type Concert can be linked';
    foreach (concertServicesOnDay($pdo, $info['day'], $exclude) as $s) {
        if ($s['id'] === $diensteId && $s['linked']) return 'This service already belongs to another ' . ($s['linked'] === 'recital' ? 'recital' : 'concert');
    }
    return null;
}
