<?php
/**
 * api/practice-lib.php — Übungsseite für den Chor (10.10.2026, Migration 188).
 *
 * Jedes Chormitglied bekommt einen persönlichen Link (/practice/?k=…) auf eine Seite mit den Stücken der
 * nächsten Probe, der nächsten Messe und einem vom Musikdirektor gepflegten Archiv (PracticeArchive):
 * Noten-PDFs, Aufnahmen (MP3), Übedateien (MIDI/MusicXML) und YouTube-Videos aus dem Werkarchiv.
 *
 *  - Token: 32 Zufallsbytes, in PracticeLinks steht nur der SHA-256-Hash. Gültig bis zum Ende der nächsten
 *    Probe (Beginn + 2 h), sonst 7 Tage (ppDefaultExpiry). Zeiten in der DB in UTC.
 *  - Ein neuer Link (Mail/Automation) macht alle älteren Links derselben Person sofort ungültig (Zugangskontrolle,
 *    10.10.2026); ppVerifyToken meldet dann 'replaced'. Vorschau-Links des Admins sind davon ausgenommen. Innerhalb
 *    EINES Versands bekommt eine Person nur einen Link (Familien-Kopie, Bcc → Einzelmails: ppFillMail-Cache).
 *  - Jeder Aufruf und jeder Download wird in PracticeHits protokolliert (wer, wann, was).
 *  - Platzhalter {PracticeTracks} (auch {{PracticeTracks}}, {PracticePage}, {PracticeLink}) in Mails:
 *    ppFillMail() ersetzt ihn je Empfänger durch dessen frischen Link (mail-send.php, automation.php).
 *  - Welche Chöre eine Übungsseite haben, steht in AppConfig practice_settings (JSON, je Chor enabled).
 *  - Archiv = von Hand gepflegte Zeilen (PracticeArchive) + automatisch alle Stücke DIESES Chors aus Messen,
 *    Konzerten und Proben der nächsten zwei Monate (ppUpcomingChoirPieces: Proben-Stücke ChoirPiece1–10 immer,
 *    sonst Werke der Kategorie Choir im Programm). Was im Fenster nicht mehr vorkommt, fällt von selbst heraus.
 *    Von Hand angelegte Zeilen zu Stücken einer vorbeigegangenen Messe/eines Konzerts löscht ppArchiveCleanup,
 *    sofern sie vor dem Termin angelegt wurden (danach Angelegtes bleibt). Nutzerwunsch 10.10.2026.
 *
 * Öffentliche Seite: /practice/index.php, Dateien: /practice/file.php. Admin: api/practice.php,
 * modules/Choir/PracticePage.js.
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/opus-lib.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/rehearsal-service-music-lib.php';

const PP_REHEARSAL_TYPES = [5, 6];
const PP_PLACEHOLDER_RX = '/\{\{?\s*(?:PracticeTracks|PracticePage|PracticeLink)\s*\}\}?/i';
const PP_PREVIEW_MINUTES = 120;
const PP_MAX_DAYS = 14;
const PP_CHOIR_CATEGORY = 1;        // Category „Choir“: diese Werke einer Messe sind die Chorstücke
const PP_CLEANUP_DAYS = 14;         // so weit zurück räumt ppArchiveCleanup vergangene Messen/Konzerte auf
const PP_ARCHIVE_MONTHS = 2;        // Archiv-Automatik: Termine des Chors in diesem Zeitraum
const PP_CACHE_DIR = __DIR__ . '/../uploads/.cache';
/** Ausnahme Dezember 2026 (Nutzer 29.11.2026): die Proben sind fertig geplant, deshalb zeigt die Seite unter
 *  „Next rehearsals“ alle Proben bis zu diesem Tag (eingeklappt, immer nur eine offen). Danach — oder mit '' —
 *  wieder nur die nächste Probe. Zum Ablösen einfach das Datum ändern oder leeren. */
const PP_ALL_REHEARSALS_UNTIL = '2026-12-31';
/** Noch nicht fertig geplant (Nutzer 29.11.2026): diese Proben fehlen in der Vorschau oben (#3072 Dress Rehearsal 19.12.,
 *  #3060 Probe 23.12.). Sind sie selbst die nächste Probe, erscheinen sie wie gewohnt. */
const PP_PREVIEW_HIDE_IDS = [3072, 3060];
/** Proben-Slots nur für die Section Leaders (Migration 242) */
const PP_SL_PIECES = 3;

// ─────────────── Einstellungen ───────────────

/** @return array{choirs: array<string, array{enabled: bool, intro?: string}>} */
function ppSettings(PDO $pdo): array {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'practice_settings' LIMIT 1");
    $st->execute();
    $raw = json_decode((string)$st->fetchColumn(), true);
    $choirs = is_array($raw['choirs'] ?? null) ? $raw['choirs'] : [];
    return ['choirs' => $choirs];
}

function ppSaveSettings(PDO $pdo, array $settings, string $by): void {
    $json = json_encode(['choirs' => $settings['choirs'] ?? []], JSON_UNESCAPED_UNICODE);
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = 'practice_settings'");
    $upd->execute([$json, $by]);
    if ($upd->rowCount() === 0 && !$pdo->query("SELECT 1 FROM AppConfig WHERE `Key` = 'practice_settings'")->fetchColumn()) {
        $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`, Type, Category, Label, created_at, created_by) VALUES ('practice_settings', ?, 'json', 'practice', 'Practice page settings', NOW(), ?)")
            ->execute([$json, $by]);
    }
}

function ppChoirEnabled(PDO $pdo, int $choirId): bool {
    return !empty(ppSettings($pdo)['choirs'][(string)$choirId]['enabled']);
}

/** IDs der Chöre mit Übungsseite */
function ppEnabledChoirIds(PDO $pdo): array {
    $out = [];
    foreach (ppSettings($pdo)['choirs'] as $id => $c) if (!empty($c['enabled'])) $out[] = (int)$id;
    return $out;
}

/** Aktive Chöre einer Person, die eine Übungsseite haben (Choirs-Zeilen). */
function ppChoirsForUser(PDO $pdo, int $uid): array {
    $enabled = ppEnabledChoirIds($pdo);
    if (!$enabled) return [];
    $ph = implode(',', array_fill(0, count($enabled), '?'));
    $st = $pdo->prepare("SELECT DISTINCT c.* FROM Choirs c JOIN ChoirMembers cm ON cm.ChoirID = c.id
        WHERE cm.BenutzerID = ? AND cm.Active = 1 AND c.id IN ($ph) ORDER BY c.Name");
    $st->execute([$uid, ...$enabled]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/** Chöre mit Übungsseite, die die Person leitet (ChoirStaff) — für den Reiter „Practice" der App (05.11.2026). */
function ppStaffChoirsForUser(PDO $pdo, int $uid): array {
    $enabled = ppEnabledChoirIds($pdo);
    if (!$enabled) return [];
    $ph = implode(',', array_fill(0, count($enabled), '?'));
    $st = $pdo->prepare("SELECT DISTINCT c.* FROM Choirs c JOIN ChoirStaff s ON s.ChoirID = c.id
        WHERE s.BenutzerID = ? AND c.id IN ($ph) ORDER BY c.Name");
    $st->execute([$uid, ...$enabled]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/**
 * Mitglieder eines Chors für Mails und Statistik — auch inaktive (pausiert, z. B. Auslandssemester, 15.10.2026),
 * nur aktive Konten. Ihre Übungsseite zeigt den Chor über den Versand (ppMailChoir), nicht über die Mitgliedschaft.
 */
function ppChoirMembers(PDO $pdo, int $choirId): array {
    $st = $pdo->prepare("SELECT DISTINCT b.id, b.Vorname, b.Nachname, b.Email FROM ChoirMembers cm JOIN Benutzer b ON b.id = cm.BenutzerID
        WHERE cm.ChoirID = ? AND b.Aktiv = 1 ORDER BY b.Nachname, b.Vorname");
    $st->execute([$choirId]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

// ─────────────── Zeit ───────────────

function ppTz(): DateTimeZone { return church_tz(); }
function ppNowLocal(): DateTimeImmutable { return church_now(); }

/** Dienste-Zeile → lokaler Beginn (Datum + Uhrzeit, ohne Uhrzeit 23:59) */
function ppStart(array $d): DateTimeImmutable {
    $time = substr((string)($d['Uhrzeit'] ?? ''), 0, 5);
    if (!preg_match('/^\d{2}:\d{2}$/', $time)) $time = '23:59';
    return new DateTimeImmutable(substr((string)$d['Datum'], 0, 10) . ' ' . $time, church_tz());
}

function ppFmtDay(string $date): string { return church_format_day($date, 'D, M j'); }
function ppFmtDayLong(string $date): string { return church_format_day($date, 'l, F j'); }
function ppFmtWhen(DateTimeInterface $dt): string {
    $l = $dt instanceof DateTimeImmutable ? $dt->setTimezone(ppTz()) : DateTimeImmutable::createFromInterface($dt)->setTimezone(ppTz());
    return $l->format('D, M j, g:i A');
}

// ─────────────── Nächste Probe / nächste Messe eines Chors ───────────────

/**
 * Nächste Probe eines Chors (Auswahl 5/6 mit ServiceChoirs), abgesagte (NoRehearsal) übersprungen: noch nicht zu Ende (Beginn + 2 h). $after:
 * frühester zulässiger Beginn (für die Link-Gültigkeit), sonst jetzt.
 */
function ppNextRehearsal(PDO $pdo, int $choirId, ?DateTimeImmutable $after = null): ?array {
    $from = ($after ?: ppNowLocal()->sub(new DateInterval('PT2H')))->format('Y-m-d');
    $ph = implode(',', array_fill(0, count(PP_REHEARSAL_TYPES), '?'));
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Auswahl IN ($ph) AND d.Datum >= ? AND COALESCE(d.NoRehearsal, 0) = 0 ORDER BY d.Datum, d.Uhrzeit LIMIT 6");
    $st->execute([$choirId, ...PP_REHEARSAL_TYPES, $from]);
    $limit = $after ?: ppNowLocal()->sub(new DateInterval('PT2H'));
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        if (ppStart($d) >= $limit) return $d;
    }
    return null;
}

/**
 * Proben für „Next rehearsals“: die nächste, und solange sie bis PP_ALL_REHEARSALS_UNTIL liegt, alle weiteren
 * (nicht abgesagten) Proben des Chors bis zu diesem Tag (Ausnahme Dezember 2026).
 */
function ppNextRehearsals(PDO $pdo, int $choirId): array {
    $first = ppNextRehearsal($pdo, $choirId);
    if (!$first) return [];
    $until = PP_ALL_REHEARSALS_UNTIL;
    if ($until === '' || substr((string)$first['Datum'], 0, 10) > $until) return [$first];
    $ph = implode(',', array_fill(0, count(PP_REHEARSAL_TYPES), '?'));
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Auswahl IN ($ph) AND d.Datum BETWEEN ? AND ? AND COALESCE(d.NoRehearsal, 0) = 0 AND d.id <> ? ORDER BY d.Datum, d.Uhrzeit");
    $st->execute([$choirId, ...PP_REHEARSAL_TYPES, substr((string)$first['Datum'], 0, 10), $until, (int)$first['id']]);
    $list = [$first];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) if (ppStart($d) > ppStart($first) && !in_array((int)$d['id'], PP_PREVIEW_HIDE_IDS, true)) $list[] = $d;
    return $list;
}

/** Nächste Messe/Dienst (keine Probe) eines Chors, noch nicht vorbei (Beginn + 2 h). */
function ppNextService(PDO $pdo, int $choirId): ?array {
    $now = ppNowLocal()->sub(new DateInterval('PT2H'));
    $ph = implode(',', array_fill(0, count(PP_REHEARSAL_TYPES), '?'));
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Auswahl NOT IN ($ph) AND d.Datum >= ? ORDER BY d.Datum, d.Uhrzeit LIMIT 6");
    $st->execute([$choirId, ...PP_REHEARSAL_TYPES, $now->format('Y-m-d')]);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        if (ppStart($d) >= $now) return $d;
    }
    return null;
}

// ─────────────── Werk-Karten (Noten, Aufnahmen, Videos) ───────────────

/** Dateityp-Namen, die Sänger nicht brauchen, solange ein Chorsatz da ist */
const PP_SECONDARY_SCORE_TYPES = ['Full Score', 'Piano/Organ', 'Orchestra', 'Instrumental Part'];
const PP_SKIP_SCORE_TYPES = ['Dorico'];
/** Welche Noten-PDF die Übungsseite anbietet: die mit dem kleinsten Rang, sonst keine */
const PP_SCORE_PRIORITY = ['Octavo' => 0, 'Chorsatz' => 0, 'Piano/Organ' => 1, 'Full Score' => 2];

function ppMediaKind(string $fileName): string {
    $ext = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
    if ($ext === 'pdf') return 'score';
    if (in_array($ext, ['mp3', 'm4a', 'wav', 'ogg', 'aac'], true)) return 'audio';
    if (in_array($ext, ['mp4', 'm4v', 'webm', 'mov'], true)) return 'video';
    if (in_array($ext, ['mid', 'midi', 'musicxml', 'mxl', 'xml'], true)) return 'file';
    return '';
}

/** „Recording - Soprano (123).mp3" → „Soprano" */
function ppMediaLabel(string $fileName, string $type): string {
    $n = preg_replace('/\.[a-z0-9]{2,5}$/i', '', $fileName);
    $n = preg_replace('/^(Recording|Rehearsal Track|Aufnahme|Übetrack|Uebetrack)\s*-\s*/iu', '', $n);
    $n = preg_replace('/\s*\(\d+\)\s*$/', '', $n);
    $n = trim($n);
    return $n !== '' ? $n : ($type ?: 'Recording');
}

function ppYoutubeId(string $url): ?string {
    if (preg_match('~(?:youtu\.be/|youtube\.com/(?:watch\?(?:.*&)?v=|embed/|shorts/|live/))([A-Za-z0-9_-]{11})~', $url, $m)) return $m[1];
    return null;
}

/**
 * Karten je Werk: Titel, Komponist, Dateien nach Art, Videos.
 * @return array<int, array> WorksID → Karte
 */
function ppWorkCards(PDO $pdo, array $workIds): array {
    $workIds = array_values(array_unique(array_filter(array_map('intval', $workIds), fn($i) => $i > 0)));
    if (!$workIds) return [];
    $ph = implode(',', array_fill(0, count($workIds), '?'));
    $st = $pdo->prepare("SELECT w.id, w.Title, w.Opus, w.Voicing, w.`Hymnal Number` AS HymnNumber, w.Duration,
            TRIM(CONCAT(COALESCE(c.FirstName,''), ' ', COALESCE(c.LastName,''))) AS Composer
        FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id IN ($ph)");
    $st->execute($workIds);
    $cards = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $w) {
        $cards[(int)$w['id']] = [
            'id' => (int)$w['id'],
            'title' => opusDisplayTitle($w['Opus'] ?? null, $w['Title']),
            'composer' => trim((string)$w['Composer']),
            'voicing' => trim((string)($w['Voicing'] ?? '')),
            'hymnNumber' => trim((string)($w['HymnNumber'] ?? '')),
            'scores' => [], 'audio' => [], 'video' => [], 'files' => [], 'links' => [],
        ];
    }
    if (!$cards) return [];

    $fst = $pdo->prepare("SELECT f.id, f.WorksID, f.FileName, f.FilePath, ft.Type FROM Files f
        LEFT JOIN FileTypes ft ON ft.id = f.FileTypes WHERE f.WorksID IN ($ph) ORDER BY f.WorksID, f.id");
    $fst->execute($workIds);
    $secondary = [];
    foreach ($fst->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $wid = (int)$f['WorksID'];
        if (!isset($cards[$wid])) continue;
        $name = (string)($f['FileName'] ?: $f['FilePath']);
        if ($name === '') continue;
        $type = trim((string)($f['Type'] ?? ''));
        $kind = ppMediaKind($name);
        if ($kind === '') continue;
        $label = ppMediaLabel($name, $type);
        // „Titel - Soprano" → „Soprano" (der Titel steht schon über der Karte)
        // Archiv-Namen ersetzen „/" im Titel durch „-" („Lo, How a Rose/The Rose" → „Lo, How a Rose-The Rose")
        $title = str_replace('/', '-', $cards[$wid]['title']);
        if ($title !== '' && mb_stripos(str_replace('/', '-', $label), $title) === 0) {
            $rest = trim(preg_replace('/^[\s\-–·:,]+/u', '', mb_substr($label, mb_strlen($title))));
            if ($rest !== '') $label = $rest;
        }
        $item = ['fileId' => (int)$f['id'], 'name' => $name, 'type' => $type, 'label' => $label];
        if ($kind === 'score') {
            // Nur EINE Noten-PDF je Werk (Nutzerwunsch 10.10.2026): Octavo, sonst Piano/Organ, sonst Full Score,
            // sonst keine. Andere PDFs (Other, Melody, Cantor …) erscheinen nicht.
            $rank = PP_SCORE_PRIORITY[$type] ?? null;
            if ($rank === null) continue;
            $item['label'] = 'Score';
            if (!isset($secondary[$wid]) || $rank < $secondary[$wid][0]) $secondary[$wid] = [$rank, $item];
        } elseif ($kind === 'audio') {
            $cards[$wid]['audio'][] = $item;
        } elseif ($kind === 'video') {
            $cards[$wid]['video'][] = $item;
        } else {
            $item['label'] = strtoupper(pathinfo($name, PATHINFO_EXTENSION)) . ' · ' . $item['label'];
            $cards[$wid]['files'][] = $item;
        }
    }
    foreach ($secondary as $wid => [$rank, $item]) $cards[$wid]['scores'] = [$item];

    $lst = $pdo->prepare("SELECT id, WorksID, Url FROM ExternalLinks WHERE WorksID IN ($ph) ORDER BY id");
    $lst->execute($workIds);
    foreach ($lst->fetchAll(PDO::FETCH_ASSOC) as $l) {
        $wid = (int)$l['WorksID'];
        $url = trim((string)$l['Url']);
        if (!isset($cards[$wid]) || $url === '' || !preg_match('~^https?://~i', $url)) continue;
        $yt = ppYoutubeId($url);
        $cards[$wid]['links'][] = ['linkId' => (int)$l['id'], 'url' => $url, 'youtube' => $yt,
            'host' => preg_replace('/^www\./', '', (string)parse_url($url, PHP_URL_HOST))];
    }
    return $cards;
}

// ─────────────── Seiteninhalt je Chor ───────────────

/** Werke, die in diesem Dienst nur die Section Leaders singen (Dienste.SLOnlyWorks, Kommaliste; 29.11.2026). */
function ppSlOnlyIds(array $d): array {
    $ids = array_filter(array_map('intval', preg_split('/[\s,;]+/', (string)($d['SLOnlyWorks'] ?? ''), -1, PREG_SPLIT_NO_EMPTY)), fn($i) => $i > 0);
    return array_values(array_unique($ids));
}

/** Stücke der Probe: ChoirPiece1–10 mit Zeiten ChoirVon1–5, danach SLPiece1–3 (nur Section Leaders, slOnly) */
function ppRehearsalPieces(array $reh): array {
    $out = [];
    $sl = array_flip(ppSlOnlyIds($reh));
    for ($i = 1; $i <= 10; $i++) {
        $w = (int)($reh["ChoirPiece$i"] ?? 0);
        if ($w <= 0) continue;
        $out[] = ['workId' => $w, 'from' => substr((string)($reh["ChoirVon$i"] ?? ''), 0, 5), 'to' => substr((string)($reh["ChoirBis$i"] ?? ''), 0, 5), 'slOnly' => isset($sl[$w])];
    }
    for ($i = 1; $i <= PP_SL_PIECES; $i++) {
        $w = (int)($reh["SLPiece$i"] ?? 0);
        if ($w <= 0) continue;
        $out[] = ['workId' => $w, 'from' => substr((string)($reh["SLVon$i"] ?? ''), 0, 5), 'to' => substr((string)($reh["SLBis$i"] ?? ''), 0, 5), 'slOnly' => true];
    }
    return $out;
}

/** Programm einer Messe: [slotLabel, workId], Hymnen inklusive (wie das Plan-Fenster) */
function ppServiceProgram(PDO $pdo, array $svc): array {
    $row = $svc;
    $main = appLinkedMainMassRow($pdo, $svc);
    $ownOnly = ['PostCommunionAnthem' => true];
    foreach (appMusicSlots() as $col => $_) {
        if (appSlotClearedHere($row[$col] ?? null)) { $row[$col] = null; continue; }   // hier bewusst leer, nicht erben
        if ($main && !isset($ownOnly[$col]) && (int)($row[$col] ?? 0) <= 0 && (int)($main[$col] ?? 0) > 0) $row[$col] = $main[$col];
    }
    $out = [];
    foreach (appMusicSlots() as $col => $label) {
        $w = (int)($row[$col] ?? 0);
        if ($w > 0) $out[] = ['slot' => $label, 'workId' => $w];
    }
    return $out;
}

/** Chor-Mappe (ServiceScores Role choir) eines Dienstes */
function ppChoirFolder(PDO $pdo, int $dienstId, string $role = 'choir'): ?array {
    $st = $pdo->prepare("SELECT id, Title, FileSize FROM ServiceScores WHERE DiensteID = ? AND Role = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$dienstId, $role]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    return $r ? ['scoreId' => (int)$r['id'], 'title' => (string)$r['Title'], 'size' => (int)$r['FileSize']] : null;
}

function ppArchive(PDO $pdo, int $choirId): array {
    $st = $pdo->prepare("SELECT a.id, a.WorksID, a.Note, a.Sort, a.created_at FROM PracticeArchive a WHERE a.ChoirID = ? ORDER BY a.id");
    $st->execute([$choirId]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/**
 * SQL-Bedingung „ist ein Chorstück“ für Works mit Alias $a: Kategorie Choir (ein „?“ für PP_CHOIR_CATEGORY)
 * oder — seit 01.12.2026 — ein Stück einer anderen Rubrik mit Octavo-Datei (Hymnus-Satz mit Orchester,
 * Anthem mit Bläsern). Hymn Tunes und Liturgy zählen nicht: fast jedes Lied hat ein Octavo.
 * Dieselbe Regel wie src/core/choir-octavo.js.
 */
function ppChoirWorkSql(string $a = 'w'): string {
    return "($a.CategoryID = ? OR (EXISTS (SELECT 1 FROM Files pf JOIN FileTypes pt ON pt.id = pf.FileTypes"
         . " WHERE pf.WorksID = $a.id AND pt.Type IN ('Octavo', 'Chorsatz'))"
         . " AND EXISTS (SELECT 1 FROM Category pc WHERE pc.id = $a.CategoryID"
         . " AND pc.Category NOT IN ('HymnTune', 'Liturgy', 'Gregorian Chant') AND pc.Category NOT LIKE 'Liturgy (%')))";
}

/**
 * Stücke des Chors an einem Termin: bei Proben ChoirPiece1–10 (alles, was geprobt wird); sonst aus dem
 * ganzen Programm nur Chorstücke (Kategorie Choir oder Octavo-Datei, ppChoirWorkSql) — auch in den ChoirPiece-Slots, denn dort stehen bei
 * Konzerten und Lessons & Carols auch Orgelwerke und Gemeindelieder (30.11.2026). Ohne Dubletten.
 */
function ppServiceChoirPieces(PDO $pdo, array $d): array {
    $always = []; $check = [];
    if (in_array((int)($d['Auswahl'] ?? 0), PP_REHEARSAL_TYPES, true)) {
        foreach (ppRehearsalPieces($d) as $p) $always[$p['workId']] = true;
    } else {
        foreach (ppServiceProgram($pdo, $d) as $p) $check[$p['workId']] = true;
        for ($i = 8; $i <= 20; $i++) { $w = (int)($d["ChoirPiece$i"] ?? 0); if ($w > 0) $check[$w] = true; }
    }
    $check = array_diff_key($check, $always);
    if ($check) {
        $ph = implode(',', array_fill(0, count($check), '?'));
        $st = $pdo->prepare("SELECT w.id FROM Works w WHERE w.id IN ($ph) AND " . ppChoirWorkSql('w'));
        $st->execute([...array_keys($check), PP_CHOIR_CATEGORY]);
        foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) $always[(int)$id] = true;
    }
    return array_map('intval', array_keys($always));
}

/** Ist an diesem Dienst ein One & Done Choir eingetragen (Chorname enthält „One“ und „Done“)? */
function ppHasOneAndDoneChoir(PDO $pdo, int $dienstId): bool {
    static $ids = null;
    if ($ids === null) $ids = array_map('intval', $pdo->query("SELECT id FROM Choirs WHERE Name LIKE '%One%Done%'")->fetchAll(PDO::FETCH_COLUMN));
    if (!$ids) return false;
    $st = $pdo->prepare("SELECT 1 FROM ServiceChoirs WHERE DiensteID = ? AND ChoirID IN (" . implode(',', $ids) . ") LIMIT 1");
    $st->execute([$dienstId]);
    return (bool)$st->fetchColumn();
}

/** Anzeige-Art eines Termins: Mass, Rehearsal, Concert, Funeral … */
function ppServiceKind(PDO $pdo, array $d): string {
    static $types = null;
    $a = (int)($d['Auswahl'] ?? 0);
    if (in_array($a, PP_REHEARSAL_TYPES, true)) return 'Rehearsal';
    if ($a === 1) return 'Mass';
    if ($types === null) { $types = []; foreach ($pdo->query("SELECT id, Service FROM ServiceTypes") as $t) $types[(int)$t['id']] = (string)$t['Service']; }
    return $types[$a] ?? 'Service';
}

/**
 * Alle Stücke des Chors aus seinen Terminen (Messen, Konzerte, Proben …) von heute bis in PP_ARCHIVE_MONTHS
 * Monaten, je Werk der erste Termin. Zusätzlich tagDate/tagKind = erster Termin, der KEINE Probe ist (Messe,
 * Konzert …) — nur der erscheint als Schildchen (Nutzerwunsch 10.10.2026: Proben interessieren dort nicht).
 * @return array<int, array{date: string, kind: string, tagDate: ?string, tagKind: ?string}> WorksID → nächster Termin
 */
function ppUpcomingChoirPieces(PDO $pdo, int $choirId): array {
    $now = ppNowLocal();
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Datum BETWEEN ? AND ? ORDER BY d.Datum, d.Uhrzeit, d.id");
    $st->execute([$choirId, $now->format('Y-m-d'), $now->add(new DateInterval('P' . PP_ARCHIVE_MONTHS . 'M'))->format('Y-m-d')]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        if (ppStart($d)->add(new DateInterval('PT2H')) < $now) continue;   // heute, aber schon vorbei
        $kind = ppServiceKind($pdo, $d);
        $date = substr((string)$d['Datum'], 0, 10);
        $isReh = in_array((int)($d['Auswahl'] ?? 0), PP_REHEARSAL_TYPES, true);
        $pieces = ppServiceChoirPieces($pdo, $d);
        // Singt der One & Done Choir mit, fallen dessen Stücke (Works.OneAndDone) weg — die übt er vor Ort (10.10.2026)
        if ($pieces && ppHasOneAndDoneChoir($pdo, (int)$d['id'])) {
            $ph = implode(',', array_fill(0, count($pieces), '?'));
            $od = $pdo->prepare("SELECT id FROM Works WHERE id IN ($ph) AND COALESCE(OneAndDone, 0) = 1");
            $od->execute($pieces);
            $pieces = array_values(array_diff($pieces, array_map('intval', $od->fetchAll(PDO::FETCH_COLUMN))));
        }
        // Nur Section Leaders: SLOnlyWorks des Dienstes, bei Proben dazu die SL-Slots
        $sl = array_flip(ppSlOnlyIds($d));
        if ($isReh) foreach (ppRehearsalPieces($d) as $p) if ($p['slOnly']) $sl[$p['workId']] = true;
        foreach ($pieces as $w) {
            if (!isset($out[$w])) $out[$w] = ['date' => $date, 'kind' => $kind, 'tagDate' => null, 'tagKind' => null, '_slPerf' => null, '_slReh' => null];
            if (!$isReh && $out[$w]['tagDate'] === null) { $out[$w]['tagDate'] = $date; $out[$w]['tagKind'] = $kind; }
            $k = $isReh ? '_slReh' : '_slPerf';
            $out[$w][$k] = ($out[$w][$k] ?? true) && isset($sl[$w]);
        }
    }
    // Schild „Section Leaders only“: wer das Stück AUFFÜHRT, entscheidet (Messe/Konzert, alle Termine nur SL);
    // kommt es nur in Proben vor, zählen die Proben (nur SL-Slots).
    foreach ($out as &$o) {
        $o['slOnly'] = $o['_slPerf'] !== null ? $o['_slPerf'] : (bool)$o['_slReh'];
        unset($o['_slPerf'], $o['_slReh']);
    }
    unset($o);
    return $out;
}

/**
 * Vergangene Messen/Konzerte des Chors (keine Proben; letzte PP_CLEANUP_DAYS Tage, Ende = Beginn + 2 h): von Hand
 * angelegte Archivzeilen ihrer Stücke löschen, wenn sie vor dem Termin angelegt wurden. Was danach angelegt
 * wurde, soll bewusst bleiben („weiter daran arbeiten“). Stücke, die noch in den nächsten zwei Monaten
 * vorkommen, bleiben ohnehin automatisch sichtbar.
 */
function ppArchiveCleanup(PDO $pdo, int $choirId): void {
    $rows = ppArchive($pdo, $choirId);
    if (!$rows) return;
    $now = ppNowLocal();
    $ph = implode(',', array_fill(0, count(PP_REHEARSAL_TYPES), '?'));
    $st = $pdo->prepare("SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Auswahl NOT IN ($ph) AND d.Datum BETWEEN ? AND ? ORDER BY d.Datum, d.Uhrzeit");
    $st->execute([$choirId, ...PP_REHEARSAL_TYPES, $now->sub(new DateInterval('P' . PP_CLEANUP_DAYS . 'D'))->format('Y-m-d'), $now->format('Y-m-d')]);
    $dbTz = new DateTimeZone(church_db_timezone());
    $del = $pdo->prepare("DELETE FROM PracticeArchive WHERE id = ?");
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        $start = ppStart($d);
        if ($start->add(new DateInterval('PT2H')) > $now) continue;   // noch nicht vorbei
        $pieces = array_flip(ppServiceChoirPieces($pdo, $d));
        if (!$pieces) continue;
        foreach ($rows as $i => $r) {
            if (!isset($pieces[(int)$r['WorksID']])) continue;
            $created = $r['created_at'] ? new DateTimeImmutable((string)$r['created_at'], $dbTz) : null;   // parish-time-ok: NOW() column, read on the database clock
            if ($created && $created >= $start) continue;   // nach der Messe angelegt → bleibt
            $del->execute([(int)$r['id']]);
            unset($rows[$i]);
            error_log('[practice] archive cleanup: choir ' . $choirId . ' work ' . $r['WorksID'] . ' (Mass ' . $d['Datum'] . ' over)');
        }
    }
}

/**
 * Archiv eines Chors, wie Seite und Admin es zeigen: von Hand gepflegte Zeilen plus alle Stücke der Termine
 * des Chors in den nächsten zwei Monaten (auto, mit nächstem Termin), alphabetisch nach Titel.
 * @return array<int, array{id: ?int, workId: int, note: string, auto: bool, nextDate: ?string, nextKind: ?string, tagDate: ?string, tagKind: ?string}>
 */
function ppArchiveEntries(PDO $pdo, int $choirId, ?array $svc = null, bool $cleanup = true): array {
    if ($cleanup) { try { ppArchiveCleanup($pdo, $choirId); } catch (\Throwable $e) { error_log('[practice] cleanup: ' . $e->getMessage()); } }
    $auto = ppUpcomingChoirPieces($pdo, $choirId);
    $entries = [];
    foreach (ppArchive($pdo, $choirId) as $r) {
        $w = (int)$r['WorksID'];
        $entries[$w] = ['id' => (int)$r['id'], 'workId' => $w, 'note' => trim((string)($r['Note'] ?? '')), 'auto' => isset($auto[$w]), 'slOnly' => (bool)($auto[$w]['slOnly'] ?? false),
            'nextDate' => $auto[$w]['date'] ?? null, 'nextKind' => $auto[$w]['kind'] ?? null,
            'tagDate' => $auto[$w]['tagDate'] ?? null, 'tagKind' => $auto[$w]['tagKind'] ?? null];
    }
    foreach ($auto as $w => $n) {
        if (!isset($entries[$w])) $entries[$w] = ['id' => null, 'workId' => $w, 'note' => '', 'auto' => true, 'slOnly' => (bool)$n['slOnly'], 'nextDate' => $n['date'], 'nextKind' => $n['kind'],
            'tagDate' => $n['tagDate'], 'tagKind' => $n['tagKind']];
    }
    if (!$entries) return [];
    $ph = implode(',', array_fill(0, count($entries), '?'));
    $st = $pdo->prepare("SELECT id, Title FROM Works WHERE id IN ($ph)");
    $st->execute(array_keys($entries));
    $titles = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $t) $titles[(int)$t['id']] = (string)$t['Title'];
    $list = array_values(array_filter($entries, fn($e) => isset($titles[$e['workId']])));   // gelöschte Werke fallen weg
    usort($list, fn($a, $b) => strcasecmp($titles[$a['workId']], $titles[$b['workId']]) ?: $a['workId'] <=> $b['workId']);
    return $list;
}

/**
 * Alles, was die Seite für einen Chor zeigt. Werk-Karten gesammelt unter 'works' (WorksID → Karte),
 * damit die Datei-Freigabe (file.php) dieselbe Menge prüft.
 */
function ppChoirContent(PDO $pdo, array $choir): array {
    $choirId = (int)$choir['id'];
    $rehs = ppNextRehearsals($pdo, $choirId);
    $svc = ppNextService($pdo, $choirId);
    $archive = ppArchiveEntries($pdo, $choirId, $svc);
    // Stück, das in den Aufführungen nur die Section Leaders singen, trägt das Schild auch in der Probe
    $slWork = [];
    foreach ($archive as $a) if (!empty($a['slOnly'])) $slWork[$a['workId']] = true;

    $ids = [];
    $rehPieceSets = [];
    foreach ($rehs as $r) {
        $rehPieceSets[(int)$r['id']] = array_map(fn($p) => ['slOnly' => $p['slOnly'] || isset($slWork[$p['workId']])] + $p, ppRehearsalPieces($r));
        foreach ($rehPieceSets[(int)$r['id']] as $p) $ids[] = $p['workId'];
    }
    // Messe: nur die Chor-Mappe (kein Einzelprogramm auf der Seite, Wunsch vom 10.10.2026)
    foreach ($archive as $a) $ids[] = $a['workId'];
    $works = ppWorkCards($pdo, $ids);

    $out = [
        'choir' => ['id' => $choirId, 'name' => (string)$choir['Name'], 'color' => (string)($choir['Color'] ?? '')],
        'intro' => (string)(ppSettings($pdo)['choirs'][(string)$choirId]['intro'] ?? ''),
        'rehearsal' => null, 'rehearsals' => [], 'service' => null, 'archive' => [], 'works' => $works, 'folders' => [],
    ];
    foreach ($rehs as $reh) {
        $music = rsmEffective($pdo, $reh);   // Mappe des Dienstes, der in der Probe gesungen wird
        $folder = ($music && $music['scoreId']) ? ['scoreId' => (int)$music['scoreId'], 'title' => $music['label']] : null;
        if ($folder) $out['folders'][$folder['scoreId']] = true;
        $out['rehearsals'][] = [
            'id' => (int)$reh['id'], 'date' => substr((string)$reh['Datum'], 0, 10), 'time' => appFormatTime12($reh['Uhrzeit'] ?? ''),
            'title' => (string)($reh['Feast'] ?: 'Rehearsal'), 'note' => trim((string)($reh['Bemerkung'] ?? '')),
            'pieces' => array_values(array_filter($rehPieceSets[(int)$reh['id']], fn($p) => isset($works[$p['workId']]))),
            'folder' => $folder,
        ];
    }
    $out['rehearsal'] = $out['rehearsals'][0] ?? null;   // nächste Probe (Admin-Übersicht, ältere Aufrufer)
    if ($svc) {
        $folder = ppChoirFolder($pdo, (int)$svc['id']);
        if ($folder) $out['folders'][$folder['scoreId']] = true;
        $out['service'] = [
            'id' => (int)$svc['id'], 'date' => substr((string)$svc['Datum'], 0, 10), 'time' => appFormatTime12($svc['Uhrzeit'] ?? ''),
            'warmUp' => appFormatTime12($svc['WarmUp'] ?? ''), 'title' => (string)($svc['Feast'] ?: 'Mass'),
            'folder' => $folder,
        ];
    }
    foreach ($archive as $a) {
        if (isset($works[$a['workId']])) $out['archive'][] = $a;
    }
    return $out;
}

/** Seiteninhalt für eine Person (alle ihre Chöre mit Übungsseite) oder einen festen Chor (Vorschau). */
function ppPageContent(PDO $pdo, array $link): array {
    if (!empty($link['ChoirID'])) {
        $st = $pdo->prepare("SELECT * FROM Choirs WHERE id = ?");
        $st->execute([(int)$link['ChoirID']]);
        $choirs = array_filter([$st->fetch(PDO::FETCH_ASSOC)]);
    } else {
        $choirs = ppChoirsForUser($pdo, (int)$link['BenutzerID']);
    }
    return array_map(fn($c) => ppChoirContent($pdo, $c), array_values($choirs));
}

// ─────────────── Links ───────────────

/**
 * Ablauf eines neuen Links: Ende der nächsten Probe (Beginn + 2 h) der Chöre der Person, die mindestens
 * 6 Stunden entfernt liegt, sonst in 7 Tagen, höchstens 14 Tage. Rückgabe in UTC.
 */
function ppDefaultExpiry(PDO $pdo, int $uid, ?int $choirId = null): DateTimeImmutable {
    $now = ppNowLocal();
    $choirIds = $choirId ? [$choirId] : array_map(fn($c) => (int)$c['id'], ppChoirsForUser($pdo, $uid));
    $best = null;
    foreach ($choirIds as $cid) {
        $reh = ppNextRehearsal($pdo, $cid, $now->add(new DateInterval('PT6H')));
        if (!$reh) continue;
        $end = ppStart($reh)->add(new DateInterval('PT2H'));
        if ($best === null || $end < $best) $best = $end;
    }
    if ($best === null) $best = $now->add(new DateInterval('P7D'));
    $cap = $now->add(new DateInterval('P' . PP_MAX_DAYS . 'D'));
    if ($best > $cap) $best = $cap;
    return $best->setTimezone(new DateTimeZone('UTC'));
}

/**
 * Neuen Link ausstellen. $choirId nur für Vorschau-Links (zeigt genau diesen Chor).
 * @return array{url: string, expires: DateTimeImmutable, id: int}
 */
function ppIssueLink(PDO $pdo, int $uid, string $source = 'mail', ?int $choirId = null, ?DateTimeImmutable $expires = null, string $email = ''): array {
    $token = bin2hex(random_bytes(32));
    $exp = ($expires ?: ppDefaultExpiry($pdo, $uid, $choirId))->setTimezone(new DateTimeZone('UTC'));
    $pdo->prepare("INSERT INTO PracticeLinks (TokenHash, BenutzerID, ChoirID, Email, Source, IssuedAt, ExpiresAt) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)")
        ->execute([hash('sha256', $token), $uid, $choirId ?: null, $email !== '' ? $email : null, $source, $exp->format('Y-m-d H:i:s')]);
    $id = (int)$pdo->lastInsertId();
    // Neuer Link → ältere, noch gültige Links dieser Person sofort beenden (Vorschau-Links bleiben außen vor).
    // App-Links (api/practice-open.php, seit 05.11.2026) beenden nichts: der Link aus der letzten Mail gilt weiter.
    if ($source !== 'preview' && $source !== 'app') {
        $pdo->prepare("UPDATE PracticeLinks SET ExpiresAt = UTC_TIMESTAMP() WHERE BenutzerID = ? AND id <> ? AND Source <> 'preview' AND ExpiresAt > UTC_TIMESTAMP()")
            ->execute([$uid, $id]);
    }
    $base = rtrim(church_identity()['url'], '/');
    return ['url' => "$base/practice/?k=$token", 'expires' => $exp, 'id' => $id];
}

/**
 * Token prüfen. Rückgabe ['ok'=>true, 'link'=>Zeile mit Benutzerfeldern] oder ['ok'=>false, 'why'=>invalid|expired|replaced|inactive].
 * replaced = abgelaufen, und es gibt einen neueren Link für dieselbe Person (aus einer späteren Mail).
 */
function ppVerifyToken(PDO $pdo, string $token): array {
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) return ['ok' => false, 'why' => 'invalid'];
    $st = $pdo->prepare("SELECT l.*, b.Vorname, b.Nachname, b.Aktiv, b.Email AS UserEmail FROM PracticeLinks l JOIN Benutzer b ON b.id = l.BenutzerID WHERE l.TokenHash = ?");
    $st->execute([hash('sha256', $token)]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return ['ok' => false, 'why' => 'invalid'];
    if (new DateTimeImmutable($row['ExpiresAt'], new DateTimeZone('UTC')) < new DateTimeImmutable('now', new DateTimeZone('UTC'))) {
        $newer = !in_array($row['Source'], ['preview', 'app'], true) ? $pdo->prepare("SELECT 1 FROM PracticeLinks WHERE BenutzerID = ? AND id > ? AND Source NOT IN ('preview', 'app') LIMIT 1") : null;
        if ($newer) { $newer->execute([(int)$row['BenutzerID'], (int)$row['id']]); }
        return ['ok' => false, 'why' => ($newer && $newer->fetchColumn()) ? 'replaced' : 'expired', 'link' => $row];
    }
    if ((string)$row['Aktiv'] === '0') return ['ok' => false, 'why' => 'inactive'];
    return ['ok' => true, 'link' => $row];
}

function ppLogHit(PDO $pdo, array $link, string $action, ?int $worksId = null, string $detail = ''): void {
    try {
        // Nur REMOTE_ADDR (X-Forwarded-For ist vom Client setzbar); gekürzt gespeichert (IPv4 /24, IPv6 /48):
        // für die Geräte-Übersicht reicht das, und es sind keine vollen Standortdaten der Mitglieder.
        $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '');
        if (str_contains($ip, ':')) { $h = explode(':', $ip); $ip = implode(':', array_slice($h, 0, 3)) . '::'; }
        elseif ($ip !== '') { $o = explode('.', $ip); $ip = count($o) === 4 ? "$o[0].$o[1].$o[2].0" : $ip; }
        $ua = mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255);
        $pdo->prepare("INSERT INTO PracticeHits (LinkID, BenutzerID, At, Action, WorksID, Detail, IP, UserAgent) VALUES (?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?)")
            ->execute([(int)$link['id'], (int)$link['BenutzerID'], $action, $worksId ?: null, mb_substr($detail, 0, 255), mb_substr($ip, 0, 45), $ua]);
        if ($action === 'open') {
            $pdo->prepare("UPDATE PracticeLinks SET UseCount = UseCount + 1, LastUsedAt = UTC_TIMESTAMP() WHERE id = ?")->execute([(int)$link['id']]);
        }
    } catch (\Throwable $e) { error_log('[practice] hit log: ' . $e->getMessage()); }
}

// ─────────────── Platzhalter in Mails ───────────────

function ppHasPlaceholder(string $text): bool { return (bool)preg_match(PP_PLACEHOLDER_RX, $text); }

/** Benutzer zu einer Mailadresse (aktiv, Email oder FamilyEmail) */
function ppUserByEmail(PDO $pdo, string $email): ?array {
    $e = strtolower(trim($email));
    if ($e === '') return null;
    $st = $pdo->prepare("SELECT id, Vorname, Nachname, Email FROM Benutzer WHERE Aktiv = 1 AND LOWER(TRIM(Email)) = ? LIMIT 1");
    $st->execute([$e]);
    $u = $st->fetch(PDO::FETCH_ASSOC);
    if ($u) return $u;
    $st = $pdo->prepare("SELECT id, Vorname, Nachname, Email FROM Benutzer WHERE Aktiv = 1 AND FamilyEmail IS NOT NULL AND LOWER(FamilyEmail) LIKE ? LIMIT 1");
    $st->execute(['%' . $e . '%']);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

function ppLinkBlockHtml(string $url, DateTimeImmutable $expires): string {
    $e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    return '<div style="margin:18px 0;padding:14px 16px;border:1px solid #e5e7eb;border-radius:10px;background:#faf8f4;font-family:system-ui,-apple-system,Segoe UI,sans-serif">'
        . '<a href="' . $e($url) . '" style="display:inline-block;background:#1e3a5f;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">&#127925; Open your practice page</a>'
        . '<div style="font-size:13px;color:#6b7280;margin-top:10px;line-height:1.5">Music, recordings and videos for our next rehearsal and Mass. '
        . 'Valid until <b>' . $e(ppFmtWhen($expires)) . '</b>. This link is personal &ndash; please don&rsquo;t forward it.</div></div>';
}

function ppLinkBlockText(string $url, DateTimeImmutable $expires): string {
    return "Your practice page (valid until " . ppFmtWhen($expires) . ", personal link, please don't forward):\n$url";
}

/**
 * Chor eines Versands: der Chor mit Übungsseite, in dem die meisten Empfänger aktives Mitglied sind (null = keiner).
 * Aushilfen, die nur über den Versand dabei sind, bekommen einen Link auf diesen Chor (ppFillMail).
 */
function ppMailChoir(PDO $pdo, array $emails): ?int {
    $count = [];
    foreach ($emails as $em) {
        $u = ppUserByEmail($pdo, (string)$em);
        if (!$u) continue;
        foreach (ppChoirsForUser($pdo, (int)$u['id']) as $c) $count[(int)$c['id']] = ($count[(int)$c['id']] ?? 0) + 1;
    }
    if (!$count) return null;
    arsort($count);
    return (int)array_key_first($count);
}

/**
 * Platzhalter für EINEN Empfänger ersetzen. Unbekannte Adresse → Platzhalter entfällt, issued=false.
 * @return array{html: string, text: string, issued: bool, user: ?array}
 */
function ppFillMail(PDO $pdo, string $html, string $text, string $email, string $source = 'mail', ?int $guestChoirId = null): array {
    if (!ppHasPlaceholder($html . "\n" . $text)) return ['html' => $html, 'text' => $text, 'issued' => false, 'user' => null];
    $user = ppUserByEmail($pdo, $email);
    if (!$user) {
        return ['html' => preg_replace(PP_PLACEHOLDER_RX, '', $html), 'text' => preg_replace(PP_PLACEHOLDER_RX, '', $text), 'issued' => false, 'user' => null];
    }
    // Eine Person bekommt je Versand (Request) nur EINEN Link — sonst machte die Familien-Kopie oder eine zweite
    // Adresse derselben Person den eben verschickten Link gleich wieder ungültig
    static $issued = [];
    // Aushilfe ohne eigenen Chor (z. B. Hannah Briggs): Link fest auf den Chor dieses Versands, sonst bliebe die Seite leer
    $choirId = ($guestChoirId && !ppChoirsForUser($pdo, (int)$user['id'])) ? $guestChoirId : null;
    $link = $issued[(int)$user['id']] ??= ppIssueLink($pdo, (int)$user['id'], $source, $choirId, null, $email);
    $block = ppLinkBlockHtml($link['url'], $link['expires']);
    // Steht der Platzhalter allein in einem <p>/<div>, den ganzen Absatz ersetzen (kein <div> im <p>)
    $alone = '/<(p|div)(?:\s[^>]*)?>\s*(?:<br\s*\/?>|&nbsp;|\s)*' . substr(PP_PLACEHOLDER_RX, 1, -2) . '(?:<br\s*\/?>|&nbsp;|\s)*<\/\1>/i';
    $html = preg_replace($alone, $block, $html);
    $html = preg_replace(PP_PLACEHOLDER_RX, $block, $html);
    $text = preg_replace(PP_PLACEHOLDER_RX, ppLinkBlockText($link['url'], $link['expires']), $text);
    return ['html' => $html, 'text' => $text, 'issued' => true, 'user' => $user];
}

// ─────────────── Datei-Auslieferung ───────────────

/** Seitenbereich eines Sammelband-Stücks: [start, end], [0,0] = ganze Datei */
function ppPageRange(PDO $pdo, int $worksId): array {
    $st = $pdo->prepare("SELECT PageStart, PageEnd FROM Works WHERE id = ?");
    $st->execute([$worksId]);
    $r = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    return [(int)($r['PageStart'] ?? 0), (int)($r['PageEnd'] ?? 0)];
}

function ppExtractPages(string $src, int $start, int $end, string $cacheFile): bool {
    if (is_file($cacheFile) && filesize($cacheFile) > 0) return true;
    if (!is_dir(PP_CACHE_DIR)) @mkdir(PP_CACHE_DIR, 0775, true);
    $cmd = sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 -dFirstPage=%d %s -sOutputFile=%s %s 2>&1',
        max(1, $start), $end > 0 ? '-dLastPage=' . $end : '', escapeshellarg($cacheFile), escapeshellarg($src));
    exec($cmd, $o, $rc);
    return $rc === 0 && is_file($cacheFile) && filesize($cacheFile) > 0;
}

/**
 * Lokale Datei streamen (mit Range-Unterstützung für Audio-Spulen) und beenden.
 * @param bool $download  attachment statt inline
 */
function ppStreamLocal(string $path, string $mime, string $dispName, bool $download = false): never {
    while (ob_get_level() > 0) ob_end_clean();
    @ini_set('zlib.output_compression', 'Off');
    $size = filesize($path);
    $start = 0; $end = $size - 1;
    $range = (string)($_SERVER['HTTP_RANGE'] ?? '');
    if ($range !== '' && preg_match('/bytes=(\d*)-(\d*)/', $range, $m)) {
        if ($m[1] !== '') $start = (int)$m[1];
        if ($m[2] !== '') $end = min((int)$m[2], $size - 1);
        if ($m[1] === '' && $m[2] !== '') { $start = max(0, $size - (int)$m[2]); $end = $size - 1; }
        if ($start > $end || $start >= $size) { http_response_code(416); header("Content-Range: bytes */$size"); exit; }
        http_response_code(206);
        header("Content-Range: bytes $start-$end/$size");
    }
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . ($end - $start + 1));
    header('Accept-Ranges: bytes');
    header('Content-Disposition: ' . ($download ? 'attachment' : 'inline') . '; filename="' . str_replace('"', '', $dispName) . '"');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: private, no-store');
    $fp = fopen($path, 'rb');
    if (!$fp) { http_response_code(500); exit; }
    set_time_limit(0);
    fseek($fp, $start);
    $left = $end - $start + 1;
    while ($left > 0 && !feof($fp)) {
        $buf = fread($fp, min(65536, $left));
        if ($buf === false) break;
        echo $buf; flush();
        $left -= strlen($buf);
    }
    fclose($fp);
    exit;
}

/** Werk-Datei (Files.id) ausliefern: lokal oder Google Drive, Sammelband-Seitenbereich bei PDFs. */
function ppStreamWorkFile(PDO $pdo, array $file, bool $download = false): never {
    $worksId = (int)$file['WorksID'];
    $name = (string)($file['FileName'] ?: $file['FilePath']);
    $isPdf = strtolower(pathinfo($name, PATHINFO_EXTENSION)) === 'pdf';
    [$ps, $pe] = $isPdf ? ppPageRange($pdo, $worksId) : [0, 0];

    if (($file['storage'] ?? '') === 'drive' && !empty($file['drive_file_id'])) {
        require_once __DIR__ . '/DriveClient.php';
        $drive = new DriveClient();
        if ($ps > 0) {
            $cache = PP_CACHE_DIR . '/' . $file['drive_file_id'] . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
            if (!is_file($cache) || filesize($cache) === 0) {
                $tmp = tempnam(sys_get_temp_dir(), 'ppsrc_') . '.pdf';
                if (!$drive->downloadToFile($file['drive_file_id'], $tmp)) { @unlink($tmp); http_response_code(502); exit('Drive download failed'); }
                $ok = ppExtractPages($tmp, $ps, $pe, $cache);
                @unlink($tmp);
                if (!$ok) { http_response_code(500); exit('Page extraction failed'); }
            }
            ppStreamLocal($cache, 'application/pdf', $name, $download);
        }
        // Audio von Drive: einmal lokal zwischenspeichern, damit Spulen (Range) geht
        $cache = PP_CACHE_DIR . '/' . $file['drive_file_id'] . '_' . md5($name) . '.' . strtolower(pathinfo($name, PATHINFO_EXTENSION) ?: 'bin');
        if (!is_file($cache) || filesize($cache) === 0) {
            if (!is_dir(PP_CACHE_DIR)) @mkdir(PP_CACHE_DIR, 0775, true);
            if (!$drive->downloadToFile($file['drive_file_id'], $cache)) { @unlink($cache); http_response_code(502); exit('Drive download failed'); }
        }
        ppStreamLocal($cache, mime_content_type($cache) ?: 'application/octet-stream', $name, $download);
    }

    $base = realpath(church_scores_dir()) ?: '';
    $abs = $base !== '' ? realpath($base . '/' . $worksId . '/' . basename($name)) : false;
    if ($abs === false || strncmp($abs, $base . '/', strlen($base) + 1) !== 0 || !is_file($abs)) {
        // Alte/neue Typ-Präfixe (file-type-names.php)
        require_once __DIR__ . '/file-type-names.php';
        foreach (fileNameVariants(basename($name)) as $v) {
            $try = realpath($base . '/' . $worksId . '/' . $v);
            if ($try !== false && is_file($try)) { $abs = $try; break; }
        }
        if ($abs === false || !is_file($abs)) { http_response_code(404); exit('File not found'); }
    }
    if ($ps > 0) {
        $cache = PP_CACHE_DIR . '/local-' . $worksId . '-' . md5(basename($abs)) . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
        if ((!is_file($cache) || filesize($cache) === 0) && !ppExtractPages($abs, $ps, $pe, $cache)) { http_response_code(500); exit('Page extraction failed'); }
        ppStreamLocal($cache, 'application/pdf', basename($abs), $download);
    }
    ppStreamLocal($abs, mime_content_type($abs) ?: 'application/octet-stream', basename($abs), $download);
}

/** Lokaler Pfad einer Werk-Datei (Drive-Dateien werden einmal in den Cache geladen), null wenn nicht da */
function ppLocalPathForFile(array $file): ?string {
    $worksId = (int)$file['WorksID'];
    $name = (string)($file['FileName'] ?: $file['FilePath']);
    if (($file['storage'] ?? '') === 'drive' && !empty($file['drive_file_id'])) {
        $cache = PP_CACHE_DIR . '/' . $file['drive_file_id'] . '_' . md5($name) . '.' . strtolower(pathinfo($name, PATHINFO_EXTENSION) ?: 'bin');
        if (is_file($cache) && filesize($cache) > 0) return $cache;
        if (!is_dir(PP_CACHE_DIR)) @mkdir(PP_CACHE_DIR, 0775, true);
        require_once __DIR__ . '/DriveClient.php';
        if (!(new DriveClient())->downloadToFile($file['drive_file_id'], $cache)) { @unlink($cache); return null; }
        return $cache;
    }
    $base = realpath(church_scores_dir()) ?: '';
    if ($base === '') return null;
    require_once __DIR__ . '/file-type-names.php';
    foreach (array_unique([basename($name), ...fileNameVariants(basename($name))]) as $v) {
        $abs = realpath($base . '/' . $worksId . '/' . $v);
        if ($abs !== false && is_file($abs) && strncmp($abs, $base . '/', strlen($base) + 1) === 0) return $abs;
    }
    return null;
}

/** Alle Aufnahmen (Audio/Video) eines Werks als ZIP ausliefern */
function ppStreamRecordingsZip(PDO $pdo, int $worksId, string $title): never {
    $st = $pdo->prepare("SELECT id, WorksID, FileName, FilePath, storage, drive_file_id FROM Files WHERE WorksID = ? ORDER BY id");
    $st->execute([$worksId]);
    $tmp = tempnam(sys_get_temp_dir(), 'pprec_') . '.zip';
    $zip = new ZipArchive();
    if ($zip->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) { http_response_code(500); exit('Could not build zip'); }
    $n = 0;
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $name = (string)($f['FileName'] ?: $f['FilePath']);
        if (!in_array(ppMediaKind($name), ['audio', 'video'], true)) continue;
        $path = ppLocalPathForFile($f);
        if ($path === null) continue;
        $zip->addFile($path, basename($name));
        $n++;
    }
    $zip->close();
    if ($n === 0) { @unlink($tmp); http_response_code(404); exit('No recordings for this piece'); }
    $safe = trim(preg_replace('/[^A-Za-z0-9 _\-]+/', ' ', $title)) ?: 'Recordings';
    header('Content-Type: application/zip');
    header('Content-Length: ' . filesize($tmp));
    header('Content-Disposition: attachment; filename="' . $safe . ' - Recordings.zip"');
    header('Cache-Control: private, no-store');
    while (ob_get_level() > 0) ob_end_clean();
    readfile($tmp);
    @unlink($tmp);
    exit;
}

/** Chor-Mappe (ServiceScores) ausliefern */
function ppStreamServiceScore(PDO $pdo, int $scoreId, bool $download = false): never {
    $st = $pdo->prepare("SELECT FilePath, Title FROM ServiceScores WHERE id = ?");
    $st->execute([$scoreId]);
    $s = $st->fetch(PDO::FETCH_ASSOC);
    $base = $s ? realpath(APP_SERVICE_SCORES_DIR) : false;
    $abs = $base ? realpath($base . '/' . (string)$s['FilePath']) : false;
    if ($abs === false || !is_file($abs) || strncmp($abs, $base . '/', strlen($base) + 1) !== 0) { http_response_code(404); exit('File not found'); }
    $disp = preg_match('/\.pdf$/i', (string)$s['Title']) ? (string)$s['Title'] : basename($abs);
    ppStreamLocal($abs, 'application/pdf', $disp, $download);
}

// ─────────────── Statistik für den Admin ───────────────

/**
 * Links und Aufrufe der Mitglieder eines Chors der letzten $days Tage (ohne Vorschau-Links).
 * @return array{links: array, members: array}
 */
function ppStats(PDO $pdo, int $choirId, int $days = 56): array {
    $members = ppChoirMembers($pdo, $choirId);
    $ids = array_map(fn($m) => (int)$m['id'], $members);
    // Gäste (z. B. Aushilfen, die per Versand dabei waren): Links fest auf diesen Chor, Person kein Mitglied (16.10.2026)
    $st = $pdo->prepare("SELECT DISTINCT b.id, b.Vorname, b.Nachname, b.Email FROM PracticeLinks l JOIN Benutzer b ON b.id = l.BenutzerID
        WHERE l.ChoirID = ? AND l.Source <> 'preview' AND l.IssuedAt >= UTC_TIMESTAMP() - INTERVAL ? DAY ORDER BY b.Nachname, b.Vorname");
    $st->execute([$choirId, $days]);
    $guests = array_values(array_filter($st->fetchAll(PDO::FETCH_ASSOC), fn($g) => !in_array((int)$g['id'], $ids, true)));
    $ids = array_merge($ids, array_map(fn($g) => (int)$g['id'], $guests));
    if (!$ids) return ['links' => [], 'members' => [], 'guests' => []];
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $st = $pdo->prepare("SELECT l.id, l.BenutzerID, l.Email, l.Source, l.IssuedAt, l.ExpiresAt, l.UseCount, l.LastUsedAt,
            (SELECT COUNT(*) FROM PracticeHits h WHERE h.LinkID = l.id AND h.Action <> 'open') AS Downloads,
            (SELECT COUNT(DISTINCT h.IP) FROM PracticeHits h WHERE h.LinkID = l.id) AS Devices
        FROM PracticeLinks l WHERE l.BenutzerID IN ($ph) AND l.Source <> 'preview' AND l.IssuedAt >= UTC_TIMESTAMP() - INTERVAL ? DAY
        ORDER BY l.IssuedAt DESC, l.id DESC");
    $st->execute([...$ids, $days]);
    return ['links' => $st->fetchAll(PDO::FETCH_ASSOC), 'members' => $members, 'guests' => $guests];
}

/** Einzelne Aufrufe eines Links */
function ppLinkHits(PDO $pdo, int $linkId): array {
    $st = $pdo->prepare("SELECT h.At, h.Action, h.WorksID, h.Detail, h.IP, h.UserAgent, w.Title FROM PracticeHits h LEFT JOIN Works w ON w.id = h.WorksID
        WHERE h.LinkID = ? ORDER BY h.At DESC LIMIT 300");
    $st->execute([$linkId]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}
