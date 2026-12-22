<?php
/**
 * api/app-scores-lib.php — Scope-Logik der iPad-App (IPAD-APP-PLAN.md A3/A4/A5).
 *
 * Die einzige Sicherheitsgrenze ist DIESE serverseitige Logik — der Client wird
 * als „böse" angenommen. Alle Funktionen nehmen das PDO + User-Array
 * (Shape aus app-auth-helper.php) und sind dadurch CLI-testbar
 * (scripts/tests/test-app-api.php, Transaktion + Rollback).
 *
 * Sichtbarkeit:
 *   Admin  → alle Dienste, alle Dateien
 *   Kantor → Dienste mit Dienste.BenutzerID == ich → ServiceScores Role cantor/all
 *   Chor   → Dienste, deren ServiceChoirs.ChoirID in meinen aktiven ChoirMembers
 *            liegt → ServiceScores Role choir/all + Chorsätze der ChoirPiece1–7
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/table-acl.php';   // ToDo-Regeln (aclTodoVisible / aclTodoCanWriteFields) wie im Web

const APP_SERVICE_SCORES_DIR = __DIR__ . '/../uploads/service-scores';

// Datum-Werte sind zeitzonen-frei (DB 1:1) — der "ab heute"-Cutoff muss aber
// im Gemeinde-Kalendertag rechnen, nicht in Server-/UTC-Zeit.
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/opus-lib.php';   // opusDisplayTitle: Opus vor dem Titel in der iPad-App
define('APP_PARISH_TZ', church_identity()['tz']);   // Zeitzone der Pfarrei (Instanz-.env APP_TIMEZONE)

/** Heutiges Datum (Y-m-d) in der Gemeinde-Zeitzone. */
function appParishToday(): string {
    return church_today();
}

/**
 * Start des laufenden akademischen Jahres (Y-m-d), 1. Juli.
 * Monat ≥ 7 → aktuelles Jahr, sonst Vorjahr.
 */
function appAcademicYearStart(): string {
    $now = new DateTime('now', new DateTimeZone(APP_PARISH_TZ));
    $startYear = (int)$now->format('n') >= 7 ? (int)$now->format('Y') : (int)$now->format('Y') - 1;
    return sprintf('%04d-07-01', $startYear);
}

function appIsAdmin(array $user): bool {
    return !empty($user['permissions']['Admin']);
}

// Organist-Flag → darf zusätzlich die Organisten-Version (Role 'organist') sehen.
function appIsOrganist(array $user): bool {
    return !empty($user['permissions']['Organist']);
}

/** Aktive Chor-IDs des Users. */
function appChoirIds(PDO $pdo, int $userId): array {
    $st = $pdo->prepare("SELECT DISTINCT ChoirID FROM ChoirMembers WHERE BenutzerID = ? AND Active = 1 AND ChoirID IS NOT NULL");
    $st->execute([$userId]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

/** FileTypes-IDs für Chorsätze (Type = 'Octavo', früher 'Chorsatz'). */
function appChorsatzTypeIds(PDO $pdo): array {
    $st = $pdo->query("SELECT id FROM FileTypes WHERE Type IN ('Octavo', 'Chorsatz')");
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

/** ServiceTypes-Map id → Service-Name. */
function appServiceTypeMap(PDO $pdo): array {
    $map = [];
    foreach ($pdo->query("SELECT id, Service FROM ServiceTypes") as $r) {
        $map[(int)$r['id']] = (string)$r['Service'];
    }
    return $map;
}

/** "17:00:00"/"13:30" → "5:00 PM" (leere/kaputte Werte unverändert). */
function appFormatTime12(?string $time): string {
    if (!$time || !preg_match('/^(\d{1,2}):(\d{2})/', $time, $m)) return (string)$time;
    $h = (int)$m[1]; $min = $m[2];
    $suffix = $h >= 12 ? 'PM' : 'AM';
    $h12 = $h % 12 ?: 12;
    return "$h12:$min $suffix";
}

/** "HH:MM" aus DB-Uhrzeit (Sekunden abschneiden). */
function appFormatTimeShort(?string $time): string {
    if (!$time || !preg_match('/^(\d{1,2}):(\d{2})/', $time, $m)) return (string)$time;
    return sprintf('%02d:%s', (int)$m[1], $m[2]);
}

/** Anzeige-Label, z. B. "Sunday 9:30 AM" oder "Wedding 1:30 PM". */
function appServiceTypeLabel(array $dienst, array $typeMap): string {
    $typeName = $typeMap[(int)($dienst['Auswahl'] ?? 0)] ?? '';
    $time12 = appFormatTime12($dienst['Uhrzeit'] ?? '');
    if ($typeName === '' || $typeName === 'Service') {
        // Datum ist zeitzonen-frei (DB-Wert 1:1) — UTC-Formatter, keine Konvertierung
        $weekday = '';
        if (!empty($dienst['Datum'])) {
            $dt = DateTime::createFromFormat('Y-m-d', (string)$dienst['Datum'], new DateTimeZone('UTC'));
            if ($dt) $weekday = $dt->format('l');
        }
        $typeName = $weekday ?: 'Service';
    }
    return trim($typeName . ($time12 !== '' ? ' ' . $time12 : ''));
}

/**
 * Gescopte Dienste (heute + zukünftig, aufsteigend) inkl. myRole.
 * Sichtbar: ich bin Kantor (BenutzerID), Organist (OrganistID), zusätzlicher Musiker
 * (ServiceMusicians) ODER einer meiner Chöre singt. Admin: alle.
 * Rückgabe: Liste von Dienste-Zeilen + Key '_myRole' ('cantor'|'organist'|'musician'|'choir').
 */
function appScopedServices(PDO $pdo, array $user, ?string $fromDate = null): array {
    $fromDate = $fromDate ?: appParishToday();
    $uid = (int)$user['id'];
    $choirIds = appChoirIds($pdo, $uid);

    // Kantor-/Organisten-Name via LEFT JOIN — für alle sichtbar, nicht nur Availability-Berechtigte
    $nameExpr = "TRIM(CONCAT(COALESCE(b.Vorname,''),' ',COALESCE(b.Nachname,''))) AS _cantorName,
                 TRIM(CONCAT(COALESCE(o.Vorname,''),' ',COALESCE(o.Nachname,''))) AS _organistName";
    $joins = "LEFT JOIN Benutzer b ON b.id = d.BenutzerID LEFT JOIN Benutzer o ON o.id = d.OrganistID";

    if (appIsAdmin($user)) {
        $st = $pdo->prepare(
            "SELECT d.*, $nameExpr
               FROM Dienste d $joins
              WHERE d.Datum >= ? ORDER BY d.Datum, d.Uhrzeit"
        );
        $st->execute([$fromDate]);
        $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    } else {
        $params = [$fromDate, $uid, $uid, $uid];
        $choirClause = '';
        if ($choirIds) {
            $ph = implode(',', array_fill(0, count($choirIds), '?'));
            $choirClause = " OR d.id IN (SELECT sc.DiensteID FROM ServiceChoirs sc WHERE sc.ChoirID IN ($ph))";
            array_push($params, ...$choirIds);
        }
        $st = $pdo->prepare(
            "SELECT d.*, $nameExpr
               FROM Dienste d $joins
              WHERE d.Datum >= ? AND (d.BenutzerID = ? OR d.OrganistID = ?
                    OR d.id IN (SELECT sm.DiensteID FROM ServiceMusicians sm WHERE sm.BenutzerID = ?)$choirClause)
              ORDER BY d.Datum, d.Uhrzeit"
        );
        $st->execute($params);
        $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    }

    // Chor-Dienste-IDs zur Rollenbestimmung (auch für Admin, falls er selbst im Chor singt)
    $choirServiceIds = [];
    if ($choirIds) {
        $ph = implode(',', array_fill(0, count($choirIds), '?'));
        $st = $pdo->prepare("SELECT DISTINCT DiensteID FROM ServiceChoirs WHERE ChoirID IN ($ph)");
        $st->execute($choirIds);
        $choirServiceIds = array_flip(array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN)));
    }
    $musicianRoles = appMusicianRoles($pdo, $uid);

    foreach ($rows as &$row) {
        $row['_myRole'] = appRoleAt($row, $uid, $choirServiceIds, $musicianRoles);
    }
    return $rows;
}

/** DiensteID → Rolle (Freitext, z. B. „Cantor", „Violin") als zusätzlicher Musiker (ServiceMusicians). */
function appMusicianRoles(PDO $pdo, int $uid): array {
    $st = $pdo->prepare("SELECT DiensteID, Role FROM ServiceMusicians WHERE BenutzerID = ?");
    $st->execute([$uid]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $out[(int)$r['DiensteID']] = (string)$r['Role'];
    return $out;
}

/**
 * Meine Rolle an einem Dienst: Kantor > Organist > zusätzlicher Musiker (Rolle „Cantor"/„Organ…" wie
 * Kantor/Organist) > Chor. Admin ohne Bezug: cantor (sieht ohnehin alle Pakete).
 */
function appRoleAt(array $row, int $uid, array $choirServiceIds, array $musicianRoles): string {
    if ((int)($row['BenutzerID'] ?? 0) === $uid) return 'cantor';
    if ((int)($row['OrganistID'] ?? 0) === $uid) return 'organist';
    $id = (int)$row['id'];
    if (isset($musicianRoles[$id])) {
        $r = strtolower(trim($musicianRoles[$id]));
        if ($r === 'cantor') return 'cantor';
        if (str_starts_with($r, 'organ')) return 'organist';
        return 'musician';
    }
    return isset($choirServiceIds[$id]) ? 'choir' : 'cantor';
}

/** ChoirPiece1–7 Works-IDs eines Dienstes. */
function appChoirPieceWorkIds(array $dienst): array {
    $ids = [];
    for ($i = 1; $i <= 7; $i++) {
        $v = (int)($dienst["ChoirPiece$i"] ?? 0);
        if ($v > 0) $ids[] = $v;
    }
    return array_values(array_unique($ids));
}

/**
 * Datei-Liste eines Dienstes gemäß Rolle (API-Vertrag-Shape).
 *
 * @param array $dienst   Dienste-Zeile (inkl. _myRole)
 * @param bool  $isAdmin  Admin sieht alle ServiceScores-Rollen + Chorsätze
 */
/**
 * Practice tracks (MIDI / MusicXML) attached to Works, for the iPad app.
 * Files are identified by extension: .mid .midi .musicxml .xml
 * Scope: a work is only included if the user may download its files
 * (appUserMayDownloadWorkFile) — Admins see everything.
 *
 * @param int|null $worksId  if given, only that work; else all accessible works
 * @return array{works: array<array{worksId:int,title:string,tracks:array}>}
 */
function appPracticeTracks(PDO $pdo, array $user, ?int $worksId = null): array {
    $isAdmin = appIsAdmin($user);
    $rx = '\\.(mid|midi|musicxml|xml)$';

    if ($worksId !== null) {
        $st = $pdo->prepare(
            "SELECT f.WorksID, f.FileName, f.FilePath, f.storage, w.Title AS WorkTitle
               FROM Files f JOIN Works w ON w.id = f.WorksID
              WHERE f.WorksID = ? AND LOWER(COALESCE(f.FileName, f.FilePath)) REGEXP ?
              ORDER BY f.FileName"
        );
        $st->execute([$worksId, $rx]);
    } else {
        $st = $pdo->prepare(
            "SELECT f.WorksID, f.FileName, f.FilePath, f.storage, w.Title AS WorkTitle
               FROM Files f JOIN Works w ON w.id = f.WorksID
              WHERE LOWER(COALESCE(f.FileName, f.FilePath)) REGEXP ?
              ORDER BY w.Title, f.WorksID, f.FileName"
        );
        $st->execute([$rx]);
    }
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);

    $byWork = [];
    $allowed = $isAdmin ? [] : appUserWorkScope($pdo, $user);   // einmal je Request statt je Werk
    foreach ($rows as $f) {
        $wid = (int)$f['WorksID'];
        if (!$isAdmin && !isset($allowed[$wid])) continue;
        $fileName = (string)($f['FileName'] ?: $f['FilePath']);
        if ($fileName === '') continue;
        $size = null;
        if (($f['storage'] ?? '') !== 'drive') {
            $local = realpath(church_scores_dir() . '/' . $wid . '/' . basename($fileName));
            if ($local && is_file($local)) $size = filesize($local) ?: null;
        }
        if (!isset($byWork[$wid])) {
            $byWork[$wid] = ['worksId' => $wid, 'title' => trim((string)$f['WorkTitle']), 'tracks' => []];
        }
        $byWork[$wid]['tracks'][] = [
            'fileName'  => $fileName,
            'ext'       => strtolower(pathinfo($fileName, PATHINFO_EXTENSION)),
            'sizeBytes' => $size,
            'url'       => '/api/score-download.php?type=work&worksId=' . $wid
                         . '&file=' . rawurlencode($fileName),
        ];
    }
    return ['works' => array_values($byWork)];
}

function appServiceFiles(PDO $pdo, array $dienst, bool $isAdmin, bool $isOrganist = false): array {
    $files = [];
    $role = $dienst['_myRole'] ?? 'cantor';
    $dienstId = (int)$dienst['id'];

    // 0) Chorprobe: Service-Musik (Mappe des kommenden Sonntags o. ä., rehearsal-service-music-lib.php)
    if (in_array((int)($dienst['Auswahl'] ?? 0), [5, 6], true) && ($role === 'choir' || $isAdmin)) {
        require_once __DIR__ . '/rehearsal-service-music-lib.php';
        $st = $pdo->prepare("SELECT id, Datum, ServiceMusicDienstID, ServiceMusicRole FROM Dienste WHERE id = ?");
        $st->execute([$dienstId]);
        $sm = ($r = $st->fetch(PDO::FETCH_ASSOC)) ? rsmEffective($pdo, $r) : null;
        if ($sm && $sm['scoreId']) {
            $st = $pdo->prepare("SELECT * FROM ServiceScores WHERE id = ?");
            $st->execute([$sm['scoreId']]);
            if ($s = $st->fetch(PDO::FETCH_ASSOC)) {
                $hash = (string)($s['ContentHash'] ?? '') ?: appServiceScoreHashBackfill($pdo, $s);
                $files[] = [
                    'fileKey' => $hash !== '' ? 'merged:' . strtolower((string)$s['Role']) . ':' . $hash : 'service:' . (int)$s['id'],
                    'title'   => 'Service music: ' . $sm['label'],
                    'kind'    => 'merged',
                    'size'    => $s['FileSize'] !== null ? (int)$s['FileSize'] : null,
                    'url'     => $hash !== '' ? '/api/score-download.php?type=service&hash=' . $hash : '/api/score-download.php?type=service&id=' . (int)$s['id'],
                ];
            }
        }
    }

    // 1) Persistierte ServiceScores (gemergte Pakete). Admin sieht ALLE Rollen; Kantor/Chor nur
    //    ihre eigene + 'all' (→ Organisten-Version 'organist' bleibt für sie verborgen). Ein
    //    Organist-Flag-User sieht zusätzlich 'organist'.
    if ($isAdmin) {
        $st = $pdo->prepare("SELECT * FROM ServiceScores WHERE DiensteID = ? ORDER BY id");
        $st->execute([$dienstId]);
    } else {
        $roles = $role === 'musician' ? ['all'] : [$role, 'all'];
        if ($isOrganist) $roles[] = 'organist';
        if ($role === 'choir') $roles[] = 'oneanddone';   // One & Done-Mappe liegt nur an Diensten mit diesem Chor
        $ph = implode(',', array_fill(0, count($roles), '?'));
        $st = $pdo->prepare("SELECT * FROM ServiceScores WHERE DiensteID = ? AND Role IN ($ph) ORDER BY id");
        $st->execute([$dienstId, ...$roles]);
    }
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $s) {
        // Inhaltsbasierter, GETEILTER fileKey/url: inhaltsgleiche Merged-PDFs
        // mehrerer Dienste (z. B. Sa-Vorabend + So 7:30 + 9:30) liefern denselben
        // Key → die App lädt sie nur einmal. Hash kommt aus ContentHash (beim
        // Erzeugen gesetzt); Altbestände ohne Hash werden hier lazy nachgezogen.
        $hash = (string)($s['ContentHash'] ?? '');
        if ($hash === '') $hash = appServiceScoreHashBackfill($pdo, $s);
        $roleKey = strtolower((string)$s['Role']);
        if ($hash !== '') {
            $fileKey = 'merged:' . $roleKey . ':' . $hash;
            $url     = '/api/score-download.php?type=service&hash=' . $hash;
        } else {
            // Datei fehlt → kein Hash möglich: pro-Dienst-Fallback (wie bisher).
            $fileKey = 'service:' . (int)$s['id'];
            $url     = '/api/score-download.php?type=service&id=' . (int)$s['id'];
        }
        $files[] = [
            'fileKey' => $fileKey,
            'title'   => (string)$s['Title'],
            'kind'    => 'merged',
            'size'    => $s['FileSize'] !== null ? (int)$s['FileSize'] : null,
            'url'     => $url,
        ];
    }

    // 2) Chorsätze der ChoirPieces (nur Chor-Rolle bzw. Admin)
    if ($role === 'choir' || $isAdmin) {
        $workIds = appChoirPieceWorkIds($dienst);
        $typeIds = $workIds ? appChorsatzTypeIds($pdo) : [];
        if ($workIds && $typeIds) {
            $phW = implode(',', array_fill(0, count($workIds), '?'));
            $phT = implode(',', array_fill(0, count($typeIds), '?'));
            $st = $pdo->prepare(
                "SELECT f.WorksID, f.FileName, f.FilePath, f.storage, w.Title AS WorkTitle
                   FROM Files f JOIN Works w ON w.id = f.WorksID
                  WHERE f.WorksID IN ($phW) AND f.FileTypes IN ($phT)
                  ORDER BY f.WorksID, f.FileName"
            );
            $st->execute([...$workIds, ...$typeIds]);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
                $fileName = (string)($f['FileName'] ?: $f['FilePath']);
                if ($fileName === '') continue;
                $size = null;
                if (($f['storage'] ?? '') !== 'drive') {
                    $local = realpath(church_scores_dir() . '/' . (int)$f['WorksID'] . '/' . basename($fileName));
                    if ($local && is_file($local)) $size = filesize($local) ?: null;
                }
                $files[] = [
                    'fileKey' => 'work:' . (int)$f['WorksID'] . ':' . $fileName,
                    'title'   => trim((string)$f['WorkTitle']) . ' (Octavo)',
                    'kind'    => 'choirpiece',
                    'size'    => $size,
                    'url'     => '/api/score-download.php?type=work&worksId=' . (int)$f['WorksID']
                               . '&file=' . rawurlencode($fileName),
                ];
            }
        }
    }

    return $files;
}

/**
 * Lazy-Backfill des ContentHash für eine ServiceScores-Zeile ohne Hash
 * (Altbestand vor Migration 044). Liest die Datei einmal, hasht sie (sha1),
 * persistiert den Hash und gibt ihn zurück. '' wenn die Datei fehlt.
 */
function appServiceScoreHashBackfill(PDO $pdo, array $score): string {
    $base = realpath(APP_SERVICE_SCORES_DIR);
    if ($base === false) return '';
    $abs = realpath($base . '/' . (string)($score['FilePath'] ?? ''));
    if ($abs === false || !is_file($abs) || strncmp($abs, $base . '/', strlen($base) + 1) !== 0) {
        return '';
    }
    $hash = sha1_file($abs);
    if ($hash === false) return '';
    $up = $pdo->prepare("UPDATE ServiceScores SET ContentHash = ? WHERE id = ?");
    $up->execute([$hash, (int)$score['id']]);
    return $hash;
}

/**
 * Download-Scope per ContentHash: liefert die ERSTE inhaltsgleiche
 * ServiceScores-Zeile, die der User laden darf (oder null → 403). Ermöglicht
 * eine geteilte url für identische Merged-PDFs ohne das Rollen-/Dienst-Scoping
 * aufzuweichen — jede Kandidaten-Zeile wird einzeln geprüft.
 */
function appUserMayDownloadServiceScoreByHash(PDO $pdo, array $user, string $hash): ?array {
    if (!preg_match('/^[0-9a-f]{40}$/', $hash)) return null;
    $st = $pdo->prepare("SELECT id FROM ServiceScores WHERE ContentHash = ? ORDER BY id");
    $st->execute([$hash]);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $score = appUserMayDownloadServiceScore($pdo, $user, (int)$id);
        if ($score) return $score;
    }
    return null;
}

/**
 * Download-Scope: ServiceScores-Eintrag. Liefert die Score-Zeile oder null (→403).
 */
function appUserMayDownloadServiceScore(PDO $pdo, array $user, int $scoreId): ?array {
    $st = $pdo->prepare("SELECT * FROM ServiceScores WHERE id = ? LIMIT 1");
    $st->execute([$scoreId]);
    $score = $st->fetch(PDO::FETCH_ASSOC);
    if (!$score) return null;
    if (appIsAdmin($user)) return $score;

    $dienstId = (int)$score['DiensteID'];
    $uid = (int)$user['id'];

    $st = $pdo->prepare("SELECT id, BenutzerID, OrganistID FROM Dienste WHERE id = ? LIMIT 1");
    $st->execute([$dienstId]);
    $dienst = $st->fetch(PDO::FETCH_ASSOC);
    if (!$dienst) return null;

    // Chor singt bei dem Dienst?
    $isChoir = false;
    $choirIds = appChoirIds($pdo, $uid);
    if ($choirIds) {
        $ph = implode(',', array_fill(0, count($choirIds), '?'));
        $st = $pdo->prepare("SELECT 1 FROM ServiceChoirs WHERE DiensteID = ? AND ChoirID IN ($ph) LIMIT 1");
        $st->execute([$dienstId, ...$choirIds]);
        $isChoir = (bool)$st->fetchColumn();
    }
    $musicianRoles = appMusicianRoles($pdo, $uid);
    $involved = $isChoir || isset($musicianRoles[$dienstId])
        || (int)($dienst['BenutzerID'] ?? 0) === $uid || (int)($dienst['OrganistID'] ?? 0) === $uid;
    $myRole = appRoleAt($dienst, $uid, $isChoir ? [$dienstId => true] : [], $musicianRoles);

    $role = (string)$score['Role'];
    $ok = $involved && (
           $role === 'all'
        || ($role === 'cantor'     && $myRole === 'cantor')
        || ($role === 'organist'   && ($myRole === 'organist' || appIsOrganist($user)))
        || ($role === 'choir'      && $isChoir)
        || ($role === 'oneanddone' && $isChoir));
    // Service-Musik einer kommenden Probe meines Chors (auch bei von Hand gewähltem Dienst)
    if (!$ok && $choirIds) {
        require_once __DIR__ . '/rehearsal-service-music-lib.php';
        $ok = rsmScoreLinkedToMyRehearsal($pdo, $choirIds, $score, appParishToday());
    }
    return $ok ? $score : null;
}

/**
 * Download-Scope: Work-Datei. Admin: alles. Sonst: das Werk muss in IRGENDEINEM
 * Musik-Slot (Programm, inkl. ChoirPiece1–7) eines heutigen/zukünftigen Dienstes
 * stehen, bei dem ich Kantor bin ODER einer meiner aktiven Chöre singt.
 * → erlaubt das „Song anklicken → PDF öffnen" auch für Hymnen (nicht nur Chorsätze).
 */
function appUserMayDownloadWorkFile(PDO $pdo, array $user, int $worksId, ?string $fromDate = null): bool {
    if (appIsAdmin($user)) return true;
    if ($worksId <= 0) return false;
    return isset(appUserWorkScope($pdo, $user, $fromDate)[$worksId]);
}

/**
 * Werke, deren Dateien der User laden darf: alle Musik-Slots seiner Dienste (Kantor/Organist/Musiker/Chor)
 * ab heute, plus der Plan der Hauptmesse, von der eine Messe erbt (Wochenende/Weihnachten/Aschermittwoch).
 * Rückgabe: Set WorksID → true.
 */
function appUserWorkScope(PDO $pdo, array $user, ?string $fromDate = null): array {
    $slotCols = appMusicWorkColumns();
    $works = [];
    foreach (appScopedServices($pdo, $user, $fromDate) as $d) {
        foreach ([$d, appLinkedMainMassRow($pdo, $d)] as $row) {
            if ($row) foreach ($slotCols as $c) if ((int)($row[$c] ?? 0) > 0) $works[(int)$row[$c]] = true;
        }
    }
    return $works;
}

// ─────────────── Annotations (A5) ───────────────

/** Alle Annotation-Seiten des Users zu einem FileKey (API-Vertrag-Shape). */
function appAnnotationsGet(PDO $pdo, int $userId, string $fileKey): array {
    $st = $pdo->prepare(
        "SELECT Page, Drawing, modified_at FROM ScoreAnnotations
          WHERE BenutzerID = ? AND FileKey = ? ORDER BY Page"
    );
    $st->execute([$userId, $fileKey]);
    $pages = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $pages[] = [
            'page'     => (int)$r['Page'],
            'drawing'  => base64_encode((string)$r['Drawing']),
            'modified' => $r['modified_at'] ? str_replace(' ', 'T', (string)$r['modified_at']) . 'Z' : null,
        ];
    }
    return ['fileKey' => $fileKey, 'pages' => $pages];
}

/** Eine Seite upserten. Liefert den modified-Zeitstempel (ISO, UTC). */
function appAnnotationUpsert(PDO $pdo, int $userId, string $fileKey, int $page, string $drawingBinary): string {
    $now = church_utc_stamp();
    $st = $pdo->prepare(
        "INSERT INTO ScoreAnnotations (BenutzerID, FileKey, Page, Drawing, modified_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE Drawing = VALUES(Drawing), modified_at = VALUES(modified_at)"
    );
    $st->bindValue(1, $userId, PDO::PARAM_INT);
    $st->bindValue(2, $fileKey, PDO::PARAM_STR);
    $st->bindValue(3, $page, PDO::PARAM_INT);
    $st->bindValue(4, $drawingBinary, PDO::PARAM_LOB);
    $st->bindValue(5, $now, PDO::PARAM_STR);
    $st->execute();
    return str_replace(' ', 'T', $now) . 'Z';
}

// ─────────────── Conductor-Layer (geteilte Annotationen, §3) ───────────────

/** Schreibrecht auf den Conductor-Layer: Admin OR neues Recht MusicEditor. */
function appMayEditConductor(array $user): bool {
    return appIsAdmin($user) || !empty($user['permissions']['MusicEditor']);
}

/**
 * Geteilte Conductor-Annotationen zu einem FileKey — selbe Shape wie der
 * pro-User-GET (appAnnotationsGet), aber OHNE User im Schlüssel: der Blob ist
 * für alle derselbe.
 */
function appConductorAnnotationsGet(PDO $pdo, string $fileKey): array {
    $st = $pdo->prepare(
        "SELECT Page, Drawing, modified_at FROM ScoreAnnotationsShared
          WHERE FileKey = ? ORDER BY Page"
    );
    $st->execute([$fileKey]);
    $pages = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $pages[] = [
            'page'     => (int)$r['Page'],
            'drawing'  => base64_encode((string)$r['Drawing']),
            'modified' => $r['modified_at'] ? str_replace(' ', 'T', (string)$r['modified_at']) . 'Z' : null,
        ];
    }
    return ['fileKey' => $fileKey, 'pages' => $pages];
}

/**
 * Eine geteilte Conductor-Seite upserten (Key = FileKey + Page). Liefert den
 * modified-Zeitstempel (ISO, UTC). $modifiedBy z. B. 'app:foo@bar'.
 */
function appConductorAnnotationUpsert(PDO $pdo, string $fileKey, int $page, string $drawingBinary, string $modifiedBy): string {
    $now = church_utc_stamp();
    $st = $pdo->prepare(
        "INSERT INTO ScoreAnnotationsShared (FileKey, Page, Drawing, modified_at, modified_by)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE Drawing = VALUES(Drawing), modified_at = VALUES(modified_at), modified_by = VALUES(modified_by)"
    );
    $st->bindValue(1, $fileKey, PDO::PARAM_STR);
    $st->bindValue(2, $page, PDO::PARAM_INT);
    $st->bindValue(3, $drawingBinary, PDO::PARAM_LOB);
    $st->bindValue(4, $now, PDO::PARAM_STR);
    $st->bindValue(5, mb_substr($modifiedBy, 0, 128), PDO::PARAM_STR);
    $st->execute();
    return str_replace(' ', 'T', $now) . 'Z';
}

// ─────────────── Service anlegen (App-Admin) ───────────────

/**
 * Metadaten für das „Add Service"-Formular der iPad-App:
 *   serviceTypes: [{id,name,icon,category,features}]  (category steuert die UI)
 *   choirs:       [{id,name,color, + Auto-Erkennungsfelder}]
 * Spiegelt, was AddServiceModal.js (Web) aus ServiceTypes/Choirs zieht.
 */
function appServiceCreateMeta(PDO $pdo): array {
    $types = [];
    foreach ($pdo->query("SELECT id, Service, Icon, Category, Features FROM ServiceTypes ORDER BY sequence, id") as $r) {
        $types[] = [
            'id'       => (int)$r['id'],
            'name'     => (string)($r['Service'] ?? ''),
            'icon'     => (string)($r['Icon'] ?? ''),
            'category' => (string)($r['Category'] ?? ''),
            'features' => (string)($r['Features'] ?? ''),
        ];
    }
    $choirs = [];
    foreach ($pdo->query("SELECT * FROM Choirs ORDER BY sequence, id") as $c) {
        $choirs[] = [
            'id'               => (int)$c['id'],
            'name'             => (string)($c['Name'] ?? ''),
            'color'            => (string)($c['Color'] ?? ''),
            // Auto-Erkennung Messe (autoDetectChoir)
            'serviceType'      => (string)($c['ServiceType'] ?? ''),
            'serviceDay'       => (string)($c['ServiceDay'] ?? ''),
            'serviceTime'      => (string)($c['ServiceTime'] ?? ''),
            'serviceFrequency' => (string)($c['ServiceFrequency'] ?? ''),
            // Auto-Erkennung Probe (autoDetectRehearsalChoir)
            'rehearsalType'    => (string)($c['RehearsalType'] ?? ''),
            'rehearsalDay'     => (string)($c['RehearsalDay'] ?? ''),
            'rehearsalTime'    => (string)($c['RehearsalTime'] ?? ''),
            'warmUpTime'       => (string)($c['WarmUpTime'] ?? ''),
        ];
    }
    return ['serviceTypes' => $types, 'choirs' => $choirs];
}

/**
 * Legt einen Dienst an (schlanke App-Variante: OHNE liturgisches Auto-Fill —
 * Feast = Typ-Name). Validiert serverseitig, schreibt Dienste + ServiceChoirs in
 * einer Transaktion und liefert die fertige Service-Card (my-scores-Shape) zurück.
 *
 * $in: date(YYYY-MM-DD), time(HH:MM), typeId, withChoir, noRehearsal,
 *      warmUp(HH:MM|null), notes, choirIds[]
 * Rückgabe: ['id'=>int, 'service'=>card] oder ['error'=>msg, 'code'=>...].
 */
function appCreateService(PDO $pdo, array $in, string $createdBy = '', ?array $actor = null): array {
    $date   = trim((string)($in['date'] ?? ''));
    $time   = trim((string)($in['time'] ?? ''));
    $typeId = (int)($in['typeId'] ?? 0);

    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !checkdate((int)substr($date,5,2), (int)substr($date,8,2), (int)substr($date,0,4))) {
        return ['error' => 'Invalid date (expected YYYY-MM-DD)', 'code' => 'BAD_DATE'];
    }
    if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time)) {
        return ['error' => 'Invalid time (expected HH:MM, 24h)', 'code' => 'BAD_TIME'];
    }
    // Typ muss existieren → Name liefert das Feast.
    $st = $pdo->prepare("SELECT Service FROM ServiceTypes WHERE id = ? LIMIT 1");
    $st->execute([$typeId]);
    $typeName = $st->fetchColumn();
    if ($typeName === false) return ['error' => 'Unknown service type', 'code' => 'BAD_TYPE'];

    $warmUp = null;
    if (isset($in['warmUp']) && trim((string)$in['warmUp']) !== '') {
        $warmUp = trim((string)$in['warmUp']);
        if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $warmUp)) {
            return ['error' => 'Invalid warmUp time', 'code' => 'BAD_WARMUP'];
        }
    }

    $feast       = ($typeId === 10) ? 'School Mass' : (string)$typeName;
    $withChoir   = !empty($in['withChoir']) ? 1 : 0;
    $noRehearsal = !empty($in['noRehearsal']) ? 1 : 0;
    $notes       = mb_substr(trim((string)($in['notes'] ?? '')), 0, 2000);

    // Chor-IDs gegen die Choirs-Tabelle validieren (nur existierende übernehmen).
    $choirIds = [];
    foreach ((array)($in['choirIds'] ?? []) as $cid) {
        $cid = (int)$cid; if ($cid > 0) $choirIds[$cid] = true;
    }
    $choirIds = array_keys($choirIds);
    if ($choirIds) {
        $ph = implode(',', array_fill(0, count($choirIds), '?'));
        $st = $pdo->prepare("SELECT id FROM Choirs WHERE id IN ($ph)");
        $st->execute($choirIds);
        $valid = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
        $choirIds = array_values(array_intersect($choirIds, $valid));
    }

    $by = mb_substr($createdBy, 0, 64);
    $pdo->beginTransaction();
    try {
        $st = $pdo->prepare(
            "INSERT INTO Dienste (Datum, Uhrzeit, Auswahl, Feast, WarmUp, Bemerkung, WithChoir, NoRehearsal, created_at, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)"
        );
        $st->execute([$date, $time, $typeId, $feast, $warmUp, $notes, $withChoir, $noRehearsal, $by]);
        $dienstId = (int)$pdo->lastInsertId();
        // Standard-Besetzung des Service-Typs (Settings → Service Types), z. B. Taufe → Organist
        $pdo->prepare("UPDATE Dienste d JOIN ServiceTypes t ON t.id = d.Auswahl
                       SET d.BenutzerID = COALESCE(d.BenutzerID, t.DefaultCantorID), d.OrganistID = COALESCE(d.OrganistID, t.DefaultOrganistID)
                       WHERE d.id = ?")->execute([$dienstId]);

        if ($choirIds) {
            $ins = $pdo->prepare(
                "INSERT INTO ServiceChoirs (DiensteID, ChoirID, created_at, created_by) VALUES (?, ?, NOW(), ?)"
            );
            foreach ($choirIds as $cid) $ins->execute([$dienstId, $cid, $by]);
        }
        $pdo->commit();
    } catch (\Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }

    // Frisch angelegten Dienst als Card im my-scores-Shape zurückgeben.
    $st = $pdo->prepare("SELECT * FROM Dienste WHERE id = ? LIMIT 1");
    $st->execute([$dienstId]);
    $row = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    // Verlauf: die beim Anlegen geschriebenen Spalten (samt Standard-Besetzung des Service-Typs)
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'create', 'Dienste', $dienstId,
        array_intersect_key($row, array_flip(['Datum', 'Uhrzeit', 'Auswahl', 'Feast', 'WarmUp', 'Bemerkung', 'WithChoir', 'NoRehearsal', 'BenutzerID', 'OrganistID'])),
        $actor, 'ipad');
    $row['_myRole'] = 'cantor';
    $card = appServiceCard($row, appServiceTypeMetaMap($pdo))
        + ['hasChoir' => !empty($choirIds)]
        + ['plannedSongs' => []]
        + ['files' => []]
        + ['absences' => []];

    return ['id' => $dienstId, 'service' => $card];
}

// ─────────────── Archive-Browser (App-Admin, A15) ───────────────

/**
 * SQL-Ausdruck, der eine Spalte für die tolerante Suche normalisiert: lowercase +
 * Punktuation (. - , / ' ’ ( ) : ; ") → Space + Mehrfach-Spaces kollabiert. Buchstaben
 * (inkl. Akzente) bleiben erhalten — die Collation (utf8mb4_unicode_ci) faltet Akzente beim LIKE.
 */
function appArchiveNormSql(string $col): string {
    $expr = "LOWER($col)";
    foreach (['.', '-', ',', '/', "'", '’', '(', ')', ':', ';', '"'] as $ch) {
        $lit = "'" . str_replace("'", "''", $ch) . "'";   // SQL-Literal des Zeichens
        $expr = "REPLACE($expr, $lit, ' ')";
    }
    return "TRIM(REGEXP_REPLACE($expr, ' +', ' '))";
}

/**
 * Gemeinsame Filter-WHERE-Bausteine für Browse + Komponisten-Index. Enthält auch die
 * parent/top-level-Regel (parent>0 → Kinder, sonst nur Top-Level). Composer-Join = `c`.
 * `composer`: -1 = ignorieren, 0 = ohne Komponist, >0 = bestimmter Komponist.
 * `$fuzzy`: bei true zusätzlich SOUNDEX-Namensabgleich (Tippfehler-Fallback, s. appArchiveWhereAuto).
 * Rückgabe: [conditions[], params[]].
 */
function appArchiveFilterWhere(array $f, bool $fuzzy = false): array {
    $where = []; $params = [];
    $categoryId = (int)($f['category'] ?? 0);
    $q          = trim((string)($f['q'] ?? ''));
    $languageId = (int)($f['language'] ?? 0);
    $composerId = array_key_exists('composer', $f) ? (int)$f['composer'] : -1;
    $parentId   = (int)($f['parent'] ?? 0);

    if ($categoryId > 0) { $where[] = 'w.CategoryID = ?'; $params[] = $categoryId; }
    if ($q !== '') {
        // Tolerante Suche: pro Wort AND, jedes Wort matcht Titel ODER Komponist (Felder dürfen
        // sich unterscheiden → "bach toccata"). Normalisiert (Punktuation→Space, Groß/Klein +
        // Akzente via Collation). Im Fuzzy-Fallback zusätzlich SOUNDEX auf Namen (ab 4 Zeichen).
        $titleNorm = appArchiveNormSql('w.Title');
        $compNorm  = appArchiveNormSql("CONCAT_WS(' ', c.FirstName, c.LastName)");
        $words = preg_split('/[^\p{L}\p{N}]+/u', mb_strtolower($q, 'UTF-8'), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        foreach ($words as $word) {
            $like = '%' . $word . '%';
            $cond = "$titleNorm LIKE ? OR $compNorm LIKE ?";
            $wp   = [$like, $like];
            if ($fuzzy && mb_strlen($word, 'UTF-8') >= 4) {
                $cond .= " OR SOUNDEX(c.LastName) = SOUNDEX(?) OR SOUNDEX(c.FirstName) = SOUNDEX(?)";
                $wp[] = $word; $wp[] = $word;
            }
            $where[] = "($cond)";
            array_push($params, ...$wp);
        }
    }
    if ($languageId > 0)   { $where[] = 'w.LanguageID = ?'; $params[] = $languageId; }
    if (!empty($f['favorites'])) { $where[] = 'w.Preferred = 1'; }
    if (!empty($f['missing']))   { $where[] = 'NOT EXISTS (SELECT 1 FROM Files f WHERE f.WorksID = w.id)'; }
    if ($composerId === 0)       { $where[] = '(w.ComposerID IS NULL OR w.ComposerID = 0)'; }
    elseif ($composerId > 0)     { $where[] = 'w.ComposerID = ?'; $params[] = $composerId; }
    if ($parentId > 0) { $where[] = 'w.ParentWorkID = ?'; $params[] = $parentId; }
    else               { $where[] = '(w.ParentWorkID IS NULL OR w.ParentWorkID = 0)'; }
    return [$where, $params];
}

/**
 * Liefert die WHERE-Bausteine für eine Archiv-Suche und entscheidet zweistufig:
 * erst EXAKT (normalisierte Teilstring-Suche, präzise) — findet das nichts und es gibt ein `q`,
 * wird auf den FUZZY-Fallback (SOUNDEX-Namen) umgeschaltet („did you mean"). So bleibt die
 * normale Suche scharf, Tippfehler liefern trotzdem nahe Treffer. Rückgabe: [conditions[], params[]].
 */
function appArchiveWhereAuto(PDO $pdo, array $f): array {
    [$where, $params] = appArchiveFilterWhere($f, false);
    $q = trim((string)($f['q'] ?? ''));
    if ($q !== '') {
        $sql = "SELECT EXISTS(SELECT 1 FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE "
             . implode(' AND ', $where) . ")";
        $st = $pdo->prepare($sql);
        $st->execute($params);
        if (!(int)$st->fetchColumn()) {
            [$where, $params] = appArchiveFilterWhere($f, true);   // Fuzzy-Fallback
        }
    }
    return [$where, $params];
}

/**
 * A–Z-Bucket eines Namens (accent-gefaltet wie Web `normalizeText`): erster Buchstabe,
 * Ziffern/Sonstiges/leer → '#'.
 */
function appArchiveLetterBucket(string $name): string {
    $name = trim($name);
    if ($name === '') return '#';
    $lower = mb_strtolower($name, 'UTF-8');
    if (class_exists('Normalizer')) {
        $d = \Normalizer::normalize($lower, \Normalizer::FORM_D);
        if ($d !== false) $lower = preg_replace('/\p{Mn}+/u', '', $d);
    } else {
        $t = @iconv('UTF-8', 'ASCII//TRANSLIT', $lower);
        if ($t !== false) $lower = $t;
    }
    $first = mb_strtoupper(mb_substr($lower, 0, 1, 'UTF-8'), 'UTF-8');
    return preg_match('/^[A-Z]$/', $first) ? $first : '#';
}

/**
 * Komponisten-A–Z-Index (leicht, ohne Werke). Counts respektieren die Filter
 * (category/q/language/missing/favorites). Nur Top-Level-Werke (kein ParentWorkID) zählen
 * (Sammelbände einmal). Werke OHNE Komponist → Bucket '#' als Pseudo-Eintrag {id:0, name:'—'}.
 * Rückgabe: ['letters'=>[{letter, composerCount, entryCount, composers:[{id,name,workCount}]}]].
 */
function appArchiveComposerIndex(PDO $pdo, array $p): array {
    [$where, $params] = appArchiveWhereAuto($pdo, [
        'category' => (int)($p['category'] ?? 0), 'q' => (string)($p['q'] ?? ''),
        'language' => (int)($p['language'] ?? 0), 'missing' => !empty($p['missing']),
        'favorites' => !empty($p['favorites']), 'composer' => -1,
    ]);   // kein parent → nur Top-Level (in appArchiveFilterWhere)
    $whereSql = 'WHERE ' . implode(' AND ', $where);

    $st = $pdo->prepare(
        "SELECT w.ComposerID AS cid, c.LastName, c.FirstName, COUNT(*) AS n
           FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
           $whereSql
          GROUP BY w.ComposerID, c.LastName, c.FirstName"
    );
    $st->execute($params);

    $buckets = [];   // letter => ['composers'=>[], 'entryCount'=>int, 'noComposer'=>int]
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $cid = (int)($r['cid'] ?? 0);
        $n   = (int)$r['n'];
        if ($cid <= 0) {
            // Ohne Komponist → '#', als Pseudo aufsummieren.
            $buckets['#'] ??= ['composers' => [], 'entryCount' => 0, 'noComposer' => 0];
            $buckets['#']['entryCount'] += $n;
            $buckets['#']['noComposer'] += $n;
            continue;
        }
        $last  = trim((string)($r['LastName'] ?? ''));
        $first = trim((string)($r['FirstName'] ?? ''));
        $name  = $last !== '' ? ($last . ($first !== '' ? ', ' . $first : '')) : $first;
        $letter = appArchiveLetterBucket($last !== '' ? $last : $first);
        $buckets[$letter] ??= ['composers' => [], 'entryCount' => 0, 'noComposer' => 0];
        $buckets[$letter]['composers'][] = ['id' => $cid, 'name' => $name, 'workCount' => $n, '_sort' => mb_strtolower($name, 'UTF-8')];
        $buckets[$letter]['entryCount']  += $n;
    }

    // Sortierung: Buchstaben A–Z, '#' ans Ende; Komponisten je Bucket nach Name.
    $letters = array_keys($buckets);
    usort($letters, fn($a, $b) => [$a === '#' ? 1 : 0, $a] <=> [$b === '#' ? 1 : 0, $b]);

    $out = [];
    foreach ($letters as $L) {
        $b = $buckets[$L];
        usort($b['composers'], fn($x, $y) => $x['_sort'] <=> $y['_sort']);
        $composers = array_map(fn($c) => ['id' => $c['id'], 'name' => $c['name'], 'workCount' => $c['workCount']], $b['composers']);
        // Pseudo „ohne Komponist" ans Ende von '#'.
        if (($b['noComposer'] ?? 0) > 0) {
            $composers[] = ['id' => 0, 'name' => '—', 'workCount' => (int)$b['noComposer']];
        }
        $out[] = [
            'letter'        => $L,
            'composerCount' => count($b['composers']),   // echte Komponisten (Pseudo zählt nicht)
            'entryCount'    => (int)$b['entryCount'],
            'composers'     => $composers,
        ];
    }
    return ['letters' => $out];
}

/** Sprachen-Liste für den „All Languages"-Filter: [{id, name}]. */
function appArchiveLanguages(PDO $pdo): array {
    $out = [];
    foreach ($pdo->query("SELECT id, Language FROM Language WHERE Language IS NOT NULL AND Language <> '' ORDER BY Language") as $r) {
        $out[] = ['id' => (int)$r['id'], 'name' => (string)$r['Language']];
    }
    return $out;
}

/**
 * Reiche Archiv-Browse-Liste (CLI-testbar). Params (alle optional):
 *   category, q, parent, language (IDs/Text), missing, favorites (bool),
 *   composer (0 = ohne Komponist, >0 = bestimmter), offset, limit (Default 100, max 300).
 * Regeln: ohne `parent` nur Top-Level (kein ParentWorkID); mit `parent` dessen Kinder.
 * Kategorie IMMER aus Works.CategoryID. Rückgabe: ['works'=>[…], 'total'=>int, 'hasMore'=>bool].
 */
function appArchiveBrowse(PDO $pdo, array $p): array {
    $categoryId = (int)($p['category'] ?? 0);
    $q          = trim((string)($p['q'] ?? ''));
    $parentId   = (int)($p['parent'] ?? 0);
    $languageId = (int)($p['language'] ?? 0);
    $missing    = !empty($p['missing']);
    $favorites  = !empty($p['favorites']);
    $offset     = max(0, (int)($p['offset'] ?? 0));
    $limit      = (int)($p['limit'] ?? 100);
    if ($limit <= 0 || $limit > 300) $limit = 100;
    // composer: nicht gesetzt = -1; 0 = „ohne Komponist"; >0 = bestimmter Komponist.
    $composerSet = isset($p['composer']) && $p['composer'] !== '' && is_numeric((string)$p['composer']);
    $composerId  = $composerSet ? (int)$p['composer'] : -1;

    // Ohne jeglichen Filter: nur Kategorien-Browsing → keine Werke.
    $hasFilter = $categoryId > 0 || $q !== '' || $parentId > 0 || $languageId > 0 || $missing || $favorites || $composerSet;
    if (!$hasFilter) return ['works' => [], 'total' => 0, 'hasMore' => false];

    [$where, $params] = appArchiveWhereAuto($pdo, [
        'category' => $categoryId, 'q' => $q, 'language' => $languageId,
        'missing' => $missing, 'favorites' => $favorites, 'composer' => $composerId,
        'parent' => $parentId,
    ]);
    $whereSql = 'WHERE ' . implode(' AND ', $where);

    $cst = $pdo->prepare("SELECT COUNT(*) FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID $whereSql");
    $cst->execute($params);
    $total = (int)$cst->fetchColumn();

    // $limit/$offset sind als int gecastet → sicher inline.
    $st = $pdo->prepare(
        "SELECT w.id, w.Title, w.Opus, w.Tags, w.ParentWorkID, w.Preferred, w.LanguageID,
                c.FirstName, c.LastName, lg.Language AS LanguageName
           FROM Works w
           LEFT JOIN Composer c  ON c.id  = w.ComposerID
           LEFT JOIN Language lg ON lg.id = w.LanguageID
           $whereSql
          ORDER BY w.Title LIMIT $limit OFFSET $offset"
    );
    $st->execute($params);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);

    $ids = array_map(fn($r) => (int)$r['id'], $rows);
    $filesByWork = []; $childCount = [];
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $fst = $pdo->prepare(
            "SELECT f.WorksID, f.FileName, f.FilePath, ft.Type AS FileType
               FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes
              WHERE f.WorksID IN ($ph) ORDER BY f.WorksID, f.FileName"
        );
        $fst->execute($ids);
        foreach ($fst->fetchAll(PDO::FETCH_ASSOC) as $f) {
            $fileName = (string)($f['FileName'] ?: $f['FilePath']);
            if ($fileName === '') continue;
            $wid = (int)$f['WorksID'];
            $title = $fileName;
            if (!empty($f['FileType'])) $title = preg_replace('/\.pdf$/i', '', $fileName) . ' [' . $f['FileType'] . ']';
            $filesByWork[$wid][] = [
                'fileKey' => 'work:' . $wid . ':' . $fileName,
                'title'   => $title,
                'url'     => '/api/score-download.php?type=work&worksId=' . $wid . '&file=' . rawurlencode($fileName),
                '_name'   => $fileName,
            ];
        }
        $cc = $pdo->prepare("SELECT ParentWorkID, COUNT(*) AS n FROM Works WHERE ParentWorkID IN ($ph) GROUP BY ParentWorkID");
        $cc->execute($ids);
        foreach ($cc->fetchAll(PDO::FETCH_ASSOC) as $r) $childCount[(int)$r['ParentWorkID']] = (int)$r['n'];
    }

    $works = [];
    foreach ($rows as $w) {
        $id   = (int)$w['id'];
        $last = trim((string)($w['LastName'] ?? ''));
        $first= trim((string)($w['FirstName'] ?? ''));
        $composer = $last !== '' ? ($last . ($first !== '' ? ', ' . $first : '')) : $first;

        $files = $filesByWork[$id] ?? [];
        $thumb = $files ? ('/api/score-thumb.php?worksId=' . $id . '&file=' . rawurlencode($files[0]['_name'])) : null;
        $filesOut = array_map(fn($f) => ['fileKey' => $f['fileKey'], 'title' => $f['title'], 'url' => $f['url']], $files);

        $rawTags = trim((string)($w['Tags'] ?? ''));
        $tags = $rawTags === '' ? [] : array_values(array_filter(array_map('trim', explode(',', $rawTags)), fn($t) => $t !== ''));

        $cnt = $childCount[$id] ?? 0;
        $works[] = [
            'id'               => $id,
            'title'            => opusDisplayTitle($w['Opus'] ?? null, $w['Title']),   // „BWV 531, Praeludium in C" wie im Web-Archiv
            'composer'         => $composer,
            'parentId'         => ($w['ParentWorkID'] !== null && (int)$w['ParentWorkID'] > 0) ? (int)$w['ParentWorkID'] : null,
            'isCollection'     => $cnt > 0,
            'childCount'       => $cnt,
            'preferred'        => (int)$w['Preferred'] === 1,
            'language'         => ($w['LanguageName'] !== null && $w['LanguageName'] !== '') ? (string)$w['LanguageName'] : null,
            'missingDocuments' => empty($files),
            'tags'             => $tags,
            'thumbUrl'         => $thumb,
            'files'            => $filesOut,
        ];
    }

    return ['works' => $works, 'total' => $total, 'hasMore' => ($offset + count($rows) < $total)];
}

/** ⭐ Favorit setzen (Works.Preferred 1/0). false wenn Werk unbekannt. Idempotent. */
function appArchiveSetFavorite(PDO $pdo, int $workId, bool $pref): bool {
    $chk = $pdo->prepare("SELECT 1 FROM Works WHERE id = ? LIMIT 1");
    $chk->execute([$workId]);
    if (!$chk->fetchColumn()) return false;
    $pdo->prepare("UPDATE Works SET Preferred = ?, modified_at = NOW() WHERE id = ?")->execute([$pref ? 1 : 0, $workId]);
    return true;
}

/**
 * Werk löschen: Works-Zeile + Files-Zuordnungen (DB). Drive-Dateien bleiben unangetastet
 * (nur die Verknüpfung wird entfernt). Sammelband-Parents mit Kindern → blockiert (HAS_CHILDREN),
 * KEINE Kaskade. Rückgabe: ['success'=>true] | ['error'=>,'code'=>'NOT_FOUND'|'HAS_CHILDREN'].
 */
function appArchiveDeleteWork(PDO $pdo, int $workId): array {
    $chk = $pdo->prepare("SELECT 1 FROM Works WHERE id = ? LIMIT 1");
    $chk->execute([$workId]);
    if (!$chk->fetchColumn()) return ['error' => 'Work not found', 'code' => 'NOT_FOUND'];

    $cc = $pdo->prepare("SELECT COUNT(*) FROM Works WHERE ParentWorkID = ?");
    $cc->execute([$workId]);
    if ((int)$cc->fetchColumn() > 0) return ['error' => 'Collection has children', 'code' => 'HAS_CHILDREN'];

    $pdo->beginTransaction();
    try {
        $pdo->prepare("DELETE FROM Files WHERE WorksID = ?")->execute([$workId]);
        $pdo->prepare("DELETE FROM Works WHERE id = ?")->execute([$workId]);
        $pdo->commit();
    } catch (\Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
    return ['success' => true];
}

// ─────────────── ServiceScores-Persistierung (A1) ───────────────

/**
 * Gemergtes PDF unter uploads/service-scores/<DiensteID>/ ablegen + Upsert
 * (gleicher Titel je Dienst+Rolle überschreibt — neuester Stand gewinnt).
 */
/**
 * Zusatzsaenger eines Dienstes (18.11.2026): EnsembleSeats Section vocal mit Person, nicht abgesagt.
 * → [{id, name, role}] — Grundlage der Mappe „Guest Singer“ (ServiceScores Role guest).
 */
function appServiceGuestSingers(PDO $pdo, int $dienstId): array {
    $st = $pdo->prepare("SELECT b.id, TRIM(CONCAT(COALESCE(b.Vorname, ''), ' ', COALESCE(b.Nachname, ''))) AS name, COALESCE(s.Role, '') AS role
                           FROM EnsembleSeats s JOIN Benutzer b ON b.id = s.BenutzerID
                          WHERE s.DiensteID = ? AND s.Section = 'vocal' AND s.Status <> 'declined'
                          ORDER BY s.SortOrder, s.id");
    $st->execute([$dienstId]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/** ServiceScores einer Rolle an einem Dienst samt Datei entfernen (z. B. Guest Singer ohne Gaeste). */
function appRemoveServiceScores(PDO $pdo, int $dienstId, string $role): int {
    $st = $pdo->prepare("SELECT id, FilePath FROM ServiceScores WHERE DiensteID = ? AND Role = ?");
    $st->execute([$dienstId, $role]);
    $n = 0;
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $abs = realpath(APP_SERVICE_SCORES_DIR . '/' . $r['FilePath']);
        $base = realpath(APP_SERVICE_SCORES_DIR);
        if ($abs && $base && str_starts_with($abs, $base . '/') && is_file($abs)) @unlink($abs);
        $pdo->prepare("DELETE FROM ServiceScores WHERE id = ?")->execute([$r['id']]);
        $n++;
    }
    return $n;
}

function appPersistServiceScore(PDO $pdo, int $dienstId, string $title, string $pdfData, string $role = 'cantor', string $createdBy = ''): int {
    $safeName = preg_replace('/[^\w\-. ]+/u', '_', basename($title));
    if (!str_ends_with(strtolower($safeName), '.pdf')) $safeName .= '.pdf';

    $dir = APP_SERVICE_SCORES_DIR . '/' . $dienstId;
    if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
        throw new RuntimeException("Cannot create $dir");
    }
    $abs = $dir . '/' . $safeName;
    if (file_put_contents($abs, $pdfData) === false) {
        throw new RuntimeException("Cannot write $abs");
    }

    $relPath  = $dienstId . '/' . $safeName;
    $titleClean = preg_replace('/\.pdf$/i', '', $title);
    $size = strlen($pdfData);
    $hash = sha1($pdfData);   // inhaltsbasiert → geteilter fileKey/url für identische Pakete

    $st = $pdo->prepare("SELECT id FROM ServiceScores WHERE DiensteID = ? AND Role = ? AND Title = ? LIMIT 1");
    $st->execute([$dienstId, $role, $titleClean]);
    $existing = (int)($st->fetchColumn() ?: 0);

    if ($existing) {
        $st = $pdo->prepare("UPDATE ServiceScores SET FilePath = ?, FileSize = ?, ContentHash = ?, created_at = NOW(), created_by = ? WHERE id = ?");
        $st->execute([$relPath, $size, $hash, mb_substr($createdBy, 0, 64), $existing]);
        return $existing;
    }
    $st = $pdo->prepare(
        "INSERT INTO ServiceScores (DiensteID, Role, Title, FilePath, FileSize, ContentHash, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)"
    );
    $st->execute([$dienstId, $role, $titleClean, $relPath, $size, $hash, mb_substr($createdBy, 0, 64)]);
    return (int)$pdo->lastInsertId();
}

// ═══════════════════════════════════════════════════════════════
// ERWEITERUNG (A0/A8/A10): Service-Meta, Config, Dashboard,
// Payments. (Availability A9 entfernt 04.10.2026) Logik bewusst hier (statt im Endpoint),
// damit sie in scripts/tests/test-app-api.php abgedeckt werden kann.
// ═══════════════════════════════════════════════════════════════

/** ServiceTypes-Map id → ['name','icon'] (für farbige Karten-Darstellung). */
function appServiceTypeMetaMap(PDO $pdo): array {
    $map = [];
    foreach ($pdo->query("SELECT id, Service, Icon, Features FROM ServiceTypes") as $r) {
        $features = json_decode((string)($r['Features'] ?? ''), true);
        $map[(int)$r['id']] = ['name' => (string)$r['Service'], 'icon' => (string)($r['Icon'] ?? ''),
                               'features' => is_array($features) ? $features : []];
    }
    return $map;
}

/**
 * Gemeinsamer Service-Karten-Shape (ohne Dateien) für my-scores/dashboard/availability.
 * `liturgicalColor` kommt aus `Dienste.Farbe` (Green/White/Violet/Red …).
 */
function appServiceCard(array $dienst, array $typeMetaMap): array {
    $typeId   = (int)($dienst['Auswahl'] ?? 0);
    $meta     = $typeMetaMap[$typeId] ?? ['name' => '', 'icon' => ''];
    $nameMap  = array_map(fn($m) => $m['name'], $typeMetaMap);
    return [
        'id'              => (int)$dienst['id'],
        'date'            => (string)($dienst['Datum'] ?? ''),
        'time'            => appFormatTimeShort($dienst['Uhrzeit'] ?? ''),
        'feast'           => (string)($dienst['Feast'] ?? ''),
        'type'            => $typeId,
        'typeLabel'       => appServiceTypeLabel($dienst, $nameMap),
        'serviceType'     => $meta['name'],
        'icon'            => $meta['icon'],
        'liturgicalColor' => (string)($dienst['Farbe'] ?? ''),
        'myRole'          => $dienst['_myRole'] ?? 'cantor',
        // Kantor-Name; null bei Diensten ohne Kantor (z. B. Proben)
        'cantor'          => (trim((string)($dienst['_cantorName'] ?? '')) !== '')
                                ? trim((string)$dienst['_cantorName'])
                                : null,
        'organist'        => (trim((string)($dienst['_organistName'] ?? '')) !== '')
                                ? trim((string)$dienst['_organistName'])
                                : null,
        // „None" (bewusst niemand) statt „Missing" (noch offen)
        'noCantor'        => appBool($dienst['NoCantor'] ?? false),
        'noOrganist'      => appBool($dienst['NoOrganist'] ?? false),
        'standalone'      => appBool($dienst['Standalone'] ?? false),
        // ServiceTypes.Features (hasCantor/hasColor/hasMusicSent/hasAbsence) — ersetzt Namens-Heuristiken im Client
        'features'        => (object)($meta['features'] ?? []),
    ];
}

/** Einzelner AppConfig-Wert (Key/Value-Tabelle). */
function appConfigGet(PDO $pdo, string $key, ?string $default = null): ?string {
    $st = $pdo->prepare("SELECT Value FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    return ($v === false || $v === null || $v === '') ? $default : (string)$v;
}

/** kleiner bool-Caster (lib-lokal, damit app-scores-lib eigenständig bleibt). */
function appBool($v): bool {
    return $v === true || $v === 1 || $v === '1' || $v === 'true';
}

// ─────────────── Dashboard (A8) ───────────────

/**
 * „Meine Übersicht": eigene Dienste (Kantor + Chor), bis `availability_end`,
 * + Kennzahlen. Admin sieht eigene Dienste (Dashboard = persönliche Sicht).
 */
function appDashboardSummary(PDO $pdo, array $user): array {
    $services = appScopedServices($pdo, $user);
    $end = appConfigGet($pdo, 'availability_end', null);
    if ($end !== null) {
        $services = array_values(array_filter($services, fn($d) => (string)($d['Datum'] ?? '') <= $end));
    }
    $typeMeta = appServiceTypeMetaMap($pdo);
    $counts = ['cantor' => 0, 'organist' => 0, 'musician' => 0, 'choir' => 0];
    $cards = [];
    foreach ($services as $d) {
        $role = $d['_myRole'] ?? 'cantor';
        if (isset($counts[$role])) $counts[$role]++;
        $cards[] = appServiceCard($d, $typeMeta);
    }
    return ['counts' => $counts, 'services' => $cards];
}

/**
 * Aggregierte Admin-Statistik für die iPad-App (app-stats.php) und das
 * Web-Dashboard (dashboard-stats.php) — eine Quelle, CLI-testbar.
 *   services_per_month : letzte 12 Monate          [{month:'YYYY-MM', count}]
 *   top_repertoire     : akadem. Jahr, ohne Funeral/Wedding/School [{title, uses}] Top 10
 *   absences_per_user  : letzte 90 Tage             [{name, count}] Top 10
 */
function appAdminStats(PDO $pdo): array {
    $today = $pdo->quote(church_today());   // parish calendar day, the server clock is UTC
    $out = [];

    // Services pro Monat (letzte 12 Monate)
    $out['services_per_month'] = $pdo->query(
        "SELECT DATE_FORMAT(Datum, '%Y-%m') AS month, COUNT(*) AS count
           FROM Dienste
          WHERE Datum >= $today - INTERVAL 12 MONTH
          GROUP BY month
          ORDER BY month"
    )->fetchAll(PDO::FETCH_ASSOC);

    // Top-10-Repertoire (akadem. Jahr Juli–Juni; OHNE Beerdigung/Hochzeit/
    // Schulgottesdienst — dort ist die Musik immer dieselbe und würde die
    // Statistik verzerren)
    $acadStart = appAcademicYearStart();                       // 'YYYY-07-01'
    $acadEnd   = sprintf('%04d-06-30', (int)substr($acadStart, 0, 4) + 1);
    $repStmt = $pdo->prepare(
        "SELECT w.Title AS title, COUNT(*) AS uses
           FROM Dienste d
           JOIN Works w ON w.id IN (d.`Opening Hymn`, d.Offertory, d.Communion, d.Closing)
          WHERE d.Datum >= ? AND d.Datum <= ?
            AND d.Auswahl NOT IN (
                SELECT id FROM ServiceTypes
                 WHERE LOWER(Service) LIKE '%funeral%' OR LOWER(Service) LIKE '%wedding%'
                    OR LOWER(Service) LIKE '%school%'
            )
          GROUP BY w.id
          ORDER BY uses DESC
          LIMIT 10"
    );
    $repStmt->execute([$acadStart, $acadEnd]);
    $out['top_repertoire'] = $repStmt->fetchAll(PDO::FETCH_ASSOC);

    // Absences pro Person (letzte 90 Tage)
    $out['absences_per_user'] = $pdo->query(
        "SELECT CONCAT(b.Vorname, ' ', b.Nachname) AS name, COUNT(*) AS count
           FROM Absences a
           JOIN Benutzer b ON b.id = a.BenutzerID
          WHERE a.created_at >= $today - INTERVAL 90 DAY OR a.modified_at >= $today - INTERVAL 90 DAY
          GROUP BY a.BenutzerID
          ORDER BY count DESC
          LIMIT 10"
    )->fetchAll(PDO::FETCH_ASSOC);

    return $out;
}

// ─────────────── To-Do (App, A18) ───────────────
// Datenmodell (Tabelle ToDo): What(Text), Until(Datum), Status('open'|'done'|'in progress'),
// Owner(BenutzerID = Ersteller), SharedWith('all' ODER Komma-Liste 'choir:<id>').
// (Die alte Web-„AssignedTo"-Spalte existiert NICHT — bewusst weggelassen.)

const APP_TODO_STATUSES = ['open', 'done', 'in progress'];

/** SharedWith normalisieren/validieren: 'all' oder Komma-Liste 'choir:<int>'; '' → null. */
function appTodoNormalizeShared($raw): ?string {
    $raw = trim((string)$raw);
    if ($raw === '') return null;
    $tokens = [];
    foreach (explode(',', $raw) as $t) {
        $t = trim($t);
        if (strtolower($t) === 'all') return 'all';
        if (preg_match('/^choir:(\d+)$/i', $t, $m)) $tokens['choir:' . (int)$m[1]] = true;
    }
    return $tokens ? implode(',', array_keys($tokens)) : null;
}

/** Shared-Labels für die Anzeige: ['Everyone'] oder Chor-Namen. */
function appTodoSharedLabels(?string $shared, array $choirNames): array {
    if (!$shared) return [];
    if ($shared === 'all') return ['Everyone'];
    $out = [];
    foreach (explode(',', $shared) as $t) {
        if (preg_match('/^choir:(\d+)$/', trim($t), $m)) {
            $cid = (int)$m[1];
            $out[] = $choirNames[$cid] ?? ('Choir ' . $cid);
        }
    }
    return $out;
}

/** Sichtbar/änderbar? Owner | shared 'all' | shared mit eigenem Chor | Admin. */
function appTodoVisibleTo(array $todo, int $uid, array $userChoirIds, bool $isAdmin): bool {
    return aclTodoVisible($todo, $uid, $userChoirIds, $isAdmin);   // eine Regel fuer Web + App (table-acl.php)
}

/** ToDo-Zeile → App-Card. $uid/$isAdmin steuern canEdit (alle Felder) — der Zugewiesene darf nur den Status. */
function appTodoCard(array $r, array $userNames, array $choirNames, int $uid = 0, bool $isAdmin = false): array {
    $owner  = (int)($r['Owner'] ?? 0);
    $assigned = (int)($r['AssignedTo'] ?? 0);
    $shared = ($r['SharedWith'] ?? null) !== null && $r['SharedWith'] !== '' ? (string)$r['SharedWith'] : null;
    $status = strtolower((string)($r['Status'] ?? 'open'));
    if (!in_array($status, APP_TODO_STATUSES, true)) $status = 'open';
    return [
        'id'           => (int)$r['id'],
        'text'         => (string)($r['What'] ?? ''),
        'note'         => (string)($r['Note'] ?? ''),
        'status'       => $status,
        'dueDate'      => !empty($r['Until']) ? substr((string)$r['Until'], 0, 10) : null,
        'ownerId'      => $owner ?: null,
        'ownerName'    => $owner ? ($userNames[$owner] ?? null) : null,
        'assignedTo'   => $assigned ?: null,
        'assignedName' => $assigned ? ($userNames[$assigned] ?? null) : null,
        'listId'       => !empty($r['ListID']) ? (int)$r['ListID'] : null,
        'section'      => (string)($r['Section'] ?? ''),
        'sortOrder'    => (int)($r['SortOrder'] ?? 0),
        'sharedWith'   => $shared,
        'sharedLabels' => appTodoSharedLabels($shared, $choirNames),
        'canEdit'      => aclTodoCanEdit($r, $uid, $isAdmin),
    ];
}

/** TodoLists-Zeile → App-Card (Kind 'meeting' = Meeting-Agenda mit Themenblöcken, 'area' = Aufgabenbereich). */
function appTodoListCard(array $l, int $uid, bool $isAdmin): array {
    $kind = ($l['Kind'] ?? '') === 'meeting' ? 'meeting' : 'area';
    $sections = json_decode((string)($l['Sections'] ?? ''), true);
    return [
        'id'        => (int)$l['id'],
        'title'     => (string)($l['Title'] ?? ''),
        'kind'      => $kind,
        'hint'      => (string)($l['Hint'] ?? ''),
        'accent'    => (string)($l['Accent'] ?? '') ?: ($kind === 'meeting' ? 'gold' : ''),
        'sections'  => is_array($sections) ? array_values(array_filter(array_map('strval', $sections), fn($x) => trim($x) !== '')) : [],
        'held'      => appBool($l['Held'] ?? 0),
        'sortOrder' => (int)($l['SortOrder'] ?? 0),
        'ownerId'   => !empty($l['Owner']) ? (int)$l['Owner'] : null,
        'canEdit'   => $isAdmin || ($uid > 0 && (int)($l['Owner'] ?? 0) === $uid),
    ];
}

/** Namens-Map id→„Vorname Nachname" und Chor-Map id→Name (für Cards/Picker). */
function appTodoLookups(PDO $pdo): array {
    $users = [];
    foreach ($pdo->query("SELECT id, Vorname, Nachname FROM Benutzer") as $u) {
        $users[(int)$u['id']] = trim(((string)$u['Vorname']) . ' ' . ((string)$u['Nachname']));
    }
    $choirs = [];
    foreach ($pdo->query("SELECT id, Name FROM Choirs ORDER BY Name") as $c) {
        $choirs[(int)$c['id']] = (string)($c['Name'] ?: 'Choir');
    }
    return [$users, $choirs];
}

const APP_TODO_COLS = 'id, What, Note, Until, Status, Owner, AssignedTo, SharedWith, ListID, Section, SortOrder';

/**
 * Gescopte ToDo-Liste wie im Web-Modul (Karten): Admin sieht alle, sonst eigene + zugewiesene +
 * 'all' + mit eigenem Chor geteilte (aclTodoVisible). Listen mit derselben Regel.
 * Rückgabe: {todos, lists, users:[{id,name}] (aktive, für „Assign to"), choirs, isAdmin, userId}.
 */
function appTodosList(PDO $pdo, array $user): array {
    $uid     = (int)$user['id'];
    $isAdmin = appIsAdmin($user);
    $choirIds = appChoirIds($pdo, $uid);
    [$userNames, $choirNames] = appTodoLookups($pdo);

    $todos = [];
    foreach ($pdo->query("SELECT " . APP_TODO_COLS . " FROM ToDo ORDER BY (Until IS NULL), Until, id DESC") as $r) {
        if (appTodoVisibleTo($r, $uid, $choirIds, $isAdmin)) $todos[] = appTodoCard($r, $userNames, $choirNames, $uid, $isAdmin);
    }
    $lists = [];
    foreach ($pdo->query("SELECT * FROM TodoLists ORDER BY SortOrder IS NULL, SortOrder, id") as $l) {
        if (appTodoVisibleTo($l + ['AssignedTo' => null], $uid, $choirIds, $isAdmin)) $lists[] = appTodoListCard($l, $uid, $isAdmin);
    }
    $users = [];
    foreach ($pdo->query("SELECT id, Vorname, Nachname FROM Benutzer WHERE COALESCE(Aktiv, 1) = 1 ORDER BY Vorname, Nachname") as $u) {
        $users[] = ['id' => (int)$u['id'], 'name' => trim(((string)$u['Vorname']) . ' ' . ((string)$u['Nachname']))];
    }

    $choirs = [];
    foreach ($choirNames as $id => $name) $choirs[] = ['id' => $id, 'name' => $name];
    return ['todos' => $todos, 'lists' => $lists, 'users' => $users, 'choirs' => $choirs, 'isAdmin' => $isAdmin, 'userId' => $uid];
}

/** Eingabe → validierte ToDo-Felder. Rückgabe: ['fields'=>[…]] | ['error'=>,'code'=>]. */
function appTodoValidate(PDO $pdo, array $in, bool $isCreate): array {
    $fields = [];
    if ($isCreate || array_key_exists('text', $in)) {
        $text = trim((string)($in['text'] ?? ''));
        if ($text === '') return ['error' => 'Text required', 'code' => 'BAD_INPUT'];
        $fields['What'] = mb_substr($text, 0, 255);
    }
    if ($isCreate || array_key_exists('status', $in)) {
        $status = strtolower(trim((string)($in['status'] ?? 'open')));
        if (!in_array($status, APP_TODO_STATUSES, true)) $status = 'open';
        $fields['Status'] = $status;
    }
    if ($isCreate || array_key_exists('dueDate', $in)) {
        $due = trim((string)($in['dueDate'] ?? ''));
        if ($due !== '' && !appValidDate($due)) return ['error' => 'Invalid dueDate (YYYY-MM-DD)', 'code' => 'BAD_DATE'];
        $fields['Until'] = $due !== '' ? $due : null;
    }
    if ($isCreate || array_key_exists('sharedWith', $in)) {
        $fields['SharedWith'] = appTodoNormalizeShared($in['sharedWith'] ?? '');
    }
    if (array_key_exists('note', $in)) {
        $note = trim((string)$in['note']);
        $fields['Note'] = $note !== '' ? mb_substr($note, 0, 5000) : null;
    }
    if (array_key_exists('assignedTo', $in)) {
        $a = (int)($in['assignedTo'] ?? 0);
        if ($a > 0) {
            $st = $pdo->prepare("SELECT 1 FROM Benutzer WHERE id = ?");
            $st->execute([$a]);
            if (!$st->fetchColumn()) return ['error' => 'Unknown user', 'code' => 'BAD_INPUT'];
        }
        $fields['AssignedTo'] = $a > 0 ? $a : null;
    }
    if (array_key_exists('listId', $in)) {
        $lid = (int)($in['listId'] ?? 0);
        if ($lid > 0) {
            $st = $pdo->prepare("SELECT 1 FROM TodoLists WHERE id = ?");
            $st->execute([$lid]);
            if (!$st->fetchColumn()) return ['error' => 'List not found', 'code' => 'NOT_FOUND'];
        }
        $fields['ListID'] = $lid > 0 ? $lid : null;
        $sec = trim((string)($in['section'] ?? ''));
        $fields['Section'] = $lid > 0 && $sec !== '' ? mb_substr($sec, 0, 100) : null;
    } elseif (array_key_exists('section', $in)) {
        $sec = trim((string)$in['section']);
        $fields['Section'] = $sec !== '' ? mb_substr($sec, 0, 100) : null;
    }
    return ['fields' => $fields];
}

/** Eine ToDo-Zeile frisch als Card. */
function appTodoFetchCard(PDO $pdo, int $id, array $user): array {
    $st = $pdo->prepare("SELECT " . APP_TODO_COLS . " FROM ToDo WHERE id = ?");
    $st->execute([$id]);
    [$userNames, $choirNames] = appTodoLookups($pdo);
    return appTodoCard($st->fetch(PDO::FETCH_ASSOC) ?: ['id' => $id], $userNames, $choirNames, (int)$user['id'], appIsAdmin($user));
}

/** ToDo anlegen (Owner = aktueller User, ans Ende seiner Liste/seines Blocks). Rückgabe: ['todo'=>card] | ['error'=>,'code'=>]. */
function appTodoCreate(PDO $pdo, array $user, array $in): array {
    $v = appTodoValidate($pdo, $in, true);
    if (isset($v['error'])) return $v;
    $f = $v['fields'] + ['Note' => null, 'AssignedTo' => null, 'ListID' => null, 'Section' => null];
    $st = $pdo->prepare("SELECT COALESCE(MAX(SortOrder), 0) + 1 FROM ToDo WHERE ListID <=> ? AND (? IS NULL OR Section <=> ?)");
    $st->execute([$f['ListID'], $f['ListID'], $f['Section']]);
    $sort = (int)$st->fetchColumn();
    $st = $pdo->prepare(
        "INSERT INTO ToDo (What, Note, Until, Status, Owner, AssignedTo, SharedWith, ListID, Section, SortOrder, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)"
    );
    $st->execute([$f['What'], $f['Note'], $f['Until'], $f['Status'], (int)$user['id'], $f['AssignedTo'], $f['SharedWith'],
                  $f['ListID'], $f['Section'], $sort, mb_substr((string)($user['email'] ?? ''), 0, 64)]);
    $newId = (int)$pdo->lastInsertId();   // SOFORT lesen — ein folgendes SELECT würde es auf 0 zurücksetzen
    return ['todo' => appTodoFetchCard($pdo, $newId, $user)];
}

/** ToDo laden, wenn sichtbar. Rückgabe Zeile|null. Schreibrechte prüfen Update/Delete selbst. */
function appTodoLoadIfAllowed(PDO $pdo, array $user, int $id): ?array {
    $st = $pdo->prepare("SELECT * FROM ToDo WHERE id = ? LIMIT 1");
    $st->execute([$id]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;
    $choirIds = appChoirIds($pdo, (int)$user['id']);
    return appTodoVisibleTo($row, (int)$user['id'], $choirIds, appIsAdmin($user)) ? $row : null;
}

/** ToDo aktualisieren (Owner bleibt unverändert). Rückgabe: ['todo'=>card] | ['error'..] | null (nicht erlaubt/weg). */
function appTodoUpdate(PDO $pdo, array $user, int $id, array $in) {
    $cur = appTodoLoadIfAllowed($pdo, $user, $id);
    if ($cur === null) return null;
    $v = appTodoValidate($pdo, $in, false);
    if (isset($v['error'])) return $v;
    $f = $v['fields'];
    // Ersteller/Admin: alles; Zugewiesene: nur den Status (gleiche Regel wie db-proxy)
    if ($f && !aclTodoCanWriteFields($cur, $f, (int)$user['id'], appIsAdmin($user))) return null;
    if ($f) {
        $sets = []; $params = [];
        foreach ($f as $col => $val) { $sets[] = "`$col` = ?"; $params[] = $val; }
        $params[] = mb_substr((string)($user['email'] ?? ''), 0, 64);
        $params[] = $id;
        $pdo->prepare("UPDATE ToDo SET " . implode(', ', $sets) . ", modified_at = NOW(), modified_by = ? WHERE id = ?")->execute($params);
    }
    return ['todo' => appTodoFetchCard($pdo, $id, $user)];
}

/** ToDo löschen. true | false (nicht erlaubt / nicht gefunden). */
function appTodoDelete(PDO $pdo, array $user, int $id): bool {
    $cur = appTodoLoadIfAllowed($pdo, $user, $id);
    if ($cur === null || !aclTodoCanEdit($cur, (int)$user['id'], appIsAdmin($user))) return false;
    $pdo->prepare("DELETE FROM ToDo WHERE id = ?")->execute([$id]);
    return true;
}

/** Listen-Eingabe → TodoLists-Felder. */
function appTodoListValidate(array $in, bool $isCreate): array {
    $f = [];
    if ($isCreate || array_key_exists('title', $in)) {
        $t = trim((string)($in['title'] ?? ''));
        if ($t === '') return ['error' => 'Title required', 'code' => 'BAD_INPUT'];
        $f['Title'] = mb_substr($t, 0, 150);
    }
    if ($isCreate) $f['Kind'] = ($in['kind'] ?? '') === 'meeting' ? 'meeting' : 'area';
    if (array_key_exists('hint', $in)) { $h = trim((string)$in['hint']); $f['Hint'] = $h !== '' ? mb_substr($h, 0, 255) : null; }
    if (array_key_exists('accent', $in)) {
        $a = strtolower(trim((string)$in['accent']));
        $f['Accent'] = in_array($a, ['gold', 'blue', 'green', 'purple'], true) ? $a : null;
    }
    if (array_key_exists('sections', $in)) {
        $secs = array_values(array_filter(array_map(fn($x) => mb_substr(trim((string)$x), 0, 100), (array)$in['sections']), fn($x) => $x !== ''));
        $f['Sections'] = json_encode($secs, JSON_UNESCAPED_UNICODE);
    }
    if (array_key_exists('held', $in)) $f['Held'] = appBool($in['held']) ? 1 : 0;
    return ['fields' => $f];
}

/** Liste laden, wenn sichtbar UND änderbar (Besitzer/Admin). */
function appTodoListLoadEditable(PDO $pdo, array $user, int $id): ?array {
    $st = $pdo->prepare("SELECT * FROM TodoLists WHERE id = ? LIMIT 1");
    $st->execute([$id]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;
    return appIsAdmin($user) || (int)($row['Owner'] ?? 0) === (int)$user['id'] ? $row : null;
}

/** Liste/Agenda anlegen (Owner = ich, ans Ende). */
function appTodoListCreate(PDO $pdo, array $user, array $in): array {
    $v = appTodoListValidate($in, true);
    if (isset($v['error'])) return $v;
    $f = $v['fields'] + ['Hint' => null, 'Accent' => null, 'Sections' => null, 'Held' => 0];
    if ($f['Kind'] === 'meeting') {
        if ($f['Sections'] === null || $f['Sections'] === '[]') $f['Sections'] = json_encode(['Topics']);
        $f['Accent'] ??= 'gold';
    }
    $sort = (int)$pdo->query("SELECT COALESCE(MAX(SortOrder), 0) + 1 FROM TodoLists")->fetchColumn();
    $login = mb_substr((string)($user['email'] ?? ''), 0, 64);
    $pdo->prepare("INSERT INTO TodoLists (Title, Kind, Hint, Accent, Sections, Held, SortOrder, Owner, created_at, created_by, modified_at, modified_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, NOW(), ?)")
        ->execute([$f['Title'], $f['Kind'], $f['Hint'], $f['Accent'], $f['Sections'], $f['Held'], $sort, (int)$user['id'], $login, $login]);
    $newId = (int)$pdo->lastInsertId();
    $st = $pdo->prepare("SELECT * FROM TodoLists WHERE id = ?");
    $st->execute([$newId]);
    return ['list' => appTodoListCard($st->fetch(PDO::FETCH_ASSOC), (int)$user['id'], appIsAdmin($user))];
}

/** Liste ändern (u. a. „Meeting held"). null = nicht erlaubt/weg. */
function appTodoListUpdate(PDO $pdo, array $user, int $id, array $in) {
    if (!appTodoListLoadEditable($pdo, $user, $id)) return null;
    $v = appTodoListValidate($in, false);
    if (isset($v['error'])) return $v;
    if ($v['fields']) {
        $sets = []; $params = [];
        foreach ($v['fields'] as $col => $val) { $sets[] = "`$col` = ?"; $params[] = $val; }
        $params[] = mb_substr((string)($user['email'] ?? ''), 0, 64);
        $params[] = $id;
        $pdo->prepare("UPDATE TodoLists SET " . implode(', ', $sets) . ", modified_at = NOW(), modified_by = ? WHERE id = ?")->execute($params);
    }
    $st = $pdo->prepare("SELECT * FROM TodoLists WHERE id = ?");
    $st->execute([$id]);
    return ['list' => appTodoListCard($st->fetch(PDO::FETCH_ASSOC), (int)$user['id'], appIsAdmin($user))];
}

/** Liste samt ihren Aufgaben löschen (wie im Web). */
function appTodoListDelete(PDO $pdo, array $user, int $id): bool {
    if (!appTodoListLoadEditable($pdo, $user, $id)) return false;
    $pdo->prepare("DELETE FROM ToDo WHERE ListID = ?")->execute([$id]);
    $pdo->prepare("DELETE FROM TodoLists WHERE id = ?")->execute([$id]);
    return true;
}

// ─────────────── Payments (A10, read-only) ───────────────

/**
 * Honorar-Übersicht aus den materialisierten BudgetItems (Payroll-Zeilen).
 * Scope: Admin = alle; sonst nur eigene Zeilen (Match über vollen Namen in der
 * Section-Leader-SubCategory bzw. — bei „Cantors"/„Extra Services" — in der Beschreibung).
 * $fromMonth/$toMonth im Format "YYYY-MM".
 */
function appPaymentsData(PDO $pdo, array $user, string $fromMonth, string $toMonth): array {
    $isAdmin  = appIsAdmin($user);
    $fullName = trim(((string)($user['vorname'] ?? '')) . ' ' . ((string)($user['nachname'] ?? '')));
    $start = $fromMonth . '-01';
    $end   = $toMonth . '-31';

    $uid = (int)($user['id'] ?? 0);
    $st = $pdo->prepare(
        "SELECT bi.Datum, bi.Betrag, bi.Beschreibung, bi.Paid, bi.BenutzerID, l.Name AS subName
           FROM BudgetItems bi
           LEFT JOIN BudgetLines l ON l.id = bi.BudgetLineID
          WHERE bi.Datum >= ? AND bi.Datum <= ?
          ORDER BY bi.Datum"
    );
    $st->execute([$start, $end]);

    $kindMap = ['service' => 'service', 'section leader' => 'service',
                'rehearsal' => 'rehearsal', 'cantor' => 'cantor', 'extra service' => 'extra'];
    $items = [];
    $total = 0.0;
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $subName  = trim((string)($r['subName'] ?? ''));
        $desc     = (string)($r['Beschreibung'] ?? '');
        $bid      = $r['BenutzerID'] ?? null;

        // Eigentümerschaft: primär per BenutzerID, Alt-Items ohne ID per Name (Beschreibung/Subkat).
        if (!$isAdmin) {
            if ($bid !== null && $bid !== '') {
                if ($uid <= 0 || (int)$bid !== $uid) continue;
            } else {
                if ($fullName === '') continue;
                if (stripos($desc, $fullName) === false && ($subName === '' || stripos($subName, $fullName) === false)) continue;
            }
        }

        $type = '';
        if (preg_match('/—\s*(.+?)\s*\(\d{4}-\d{2}-\d{2}\)/u', $desc, $m)) $type = trim($m[1]);
        // Person aus der Payroll-Beschreibung; Fallback Subkat-Name.
        $person = '';
        if (preg_match('/^Payroll:\s*(.+?)\s*—/u', $desc, $pm)) $person = trim($pm[1]);
        if ($person === '') $person = $subName;

        $amount = (float)str_replace(',', '.', (string)($r['Betrag'] ?? '0'));
        $total += $amount;
        $items[] = [
            'date'   => (string)$r['Datum'],
            'label'  => $type !== '' ? $type : ($subName !== '' ? $subName : '—'),
            'kind'   => $kindMap[strtolower($type)] ?? 'extra',
            'amount' => round($amount, 2),
            'person' => $person,
            'paid'   => appBool($r['Paid'] ?? false),
        ];
    }

    return ['scope' => $isAdmin ? 'admin' : 'self', 'total' => round($total, 2), 'items' => $items];
}

// ─────────────── Absences (A12) ───────────────

/**
 * Absence-fähige Dienste im Scope des Users: Dienste, bei denen einer der aktiven
 * Chöre des Users via ServiceChoirs mitwirkt (Chor-Messen + Chor-/SL-Proben),
 * im availability-Fenster, NoRehearsal ausgenommen. Admin: alle chor-verknüpften.
 */
function appAbsenceEligibleDienste(PDO $pdo, array $user): array {
    $start = appConfigGet($pdo, 'availability_start', appParishToday());
    $end   = appConfigGet($pdo, 'availability_end', '9999-12-31');

    if (appIsAdmin($user)) {
        $st = $pdo->prepare(
            "SELECT DISTINCT d.* FROM Dienste d
               JOIN ServiceChoirs sc ON sc.DiensteID = d.id
              WHERE d.Datum >= ? AND d.Datum <= ? AND (d.NoRehearsal IS NULL OR d.NoRehearsal = 0)
              ORDER BY d.Datum, d.Uhrzeit"
        );
        $st->execute([$start, $end]);
        return $st->fetchAll(PDO::FETCH_ASSOC);
    }

    $choirIds = appChoirIds($pdo, (int)$user['id']);
    if (!$choirIds) return [];
    $ph = implode(',', array_fill(0, count($choirIds), '?'));
    $st = $pdo->prepare(
        "SELECT DISTINCT d.* FROM Dienste d
           JOIN ServiceChoirs sc ON sc.DiensteID = d.id
          WHERE d.Datum >= ? AND d.Datum <= ? AND (d.NoRehearsal IS NULL OR d.NoRehearsal = 0)
            AND sc.ChoirID IN ($ph)
          ORDER BY d.Datum, d.Uhrzeit"
    );
    $st->execute([$start, $end, ...$choirIds]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

/** DiensteID → eigener Absence-Eintrag ['status'=>…, 'id'=>…] (für Status + Cancel). */
function appAbsenceMyStatus(PDO $pdo, int $userId): array {
    $st = $pdo->prepare("SELECT id, DiensteID, Status FROM Absences WHERE BenutzerID = ?");
    $st->execute([$userId]);
    $map = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $map[(int)$r['DiensteID']] = ['status' => strtolower((string)$r['Status']), 'id' => (int)$r['id']];
    }
    return $map;
}

/**
 * Liste der absence-fähigen Dienste + eigener Status. `absenceId` ist die ID des
 * EIGENEN Antrags (oder null) — der Client braucht sie zum Stornieren via DELETE,
 * ohne die admin-only pending-Liste.
 */
function appAbsenceList(PDO $pdo, array $user): array {
    $typeMeta = appServiceTypeMetaMap($pdo);
    $mine     = appAbsenceMyStatus($pdo, (int)$user['id']);
    $out = [];
    foreach (appAbsenceEligibleDienste($pdo, $user) as $d) {
        $card = appServiceCard($d, $typeMeta);
        unset($card['myRole']);
        $entry = $mine[(int)$d['id']] ?? null;
        $card['absenceStatus'] = $entry['status'] ?? null;
        $card['absenceId']     = $entry['id'] ?? null;
        $out[] = $card;
    }
    return $out;
}

/** Offene (pending) Anträge — für Admin-Approve/Deny. */
function appAbsencePending(PDO $pdo): array {
    $st = $pdo->query(
        "SELECT a.id, a.DiensteID, a.Grund, d.Datum, d.Uhrzeit, d.Feast, b.Vorname, b.Nachname
           FROM Absences a
           JOIN Dienste d ON d.id = a.DiensteID
           JOIN Benutzer b ON b.id = a.BenutzerID
          WHERE LOWER(a.Status) = 'pending'
          ORDER BY d.Datum, d.Uhrzeit"
    );
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = [
            'id'      => (int)$r['id'],
            'dienstId'=> (int)$r['DiensteID'],
            'person'  => trim(((string)$r['Vorname']) . ' ' . ((string)$r['Nachname'])),
            'date'    => (string)$r['Datum'],
            'time'    => appFormatTimeShort($r['Uhrzeit'] ?? ''),
            'feast'   => (string)($r['Feast'] ?? ''),
            'reason'  => (string)($r['Grund'] ?? ''),
        ];
    }
    return $out;
}

/**
 * Batch: DiensteID → Liste abwesender Personen [{name, status}] für die gegebenen
 * Dienste. Nur approved + pending (denied wird weggelassen). Für die Admin-Ansicht
 * in my-scores.php — zeigt WER für einen Dienst abwesend/beantragt ist.
 * $rows: Dienst-Zeilen (aus appScopedServices); brauchen je ['id'].
 */
function appAbsencesForDienste(PDO $pdo, array $rows): array {
    $ids = [];
    foreach ($rows as $d) {
        $id = (int)($d['id'] ?? 0);
        if ($id > 0) $ids[$id] = true;
    }
    if (!$ids) return [];
    $ids = array_keys($ids);
    $ph  = implode(',', array_fill(0, count($ids), '?'));
    $st  = $pdo->prepare(
        "SELECT a.id, a.DiensteID, a.BenutzerID, a.Status, b.Vorname, b.Nachname
           FROM Absences a
           JOIN Benutzer b ON b.id = a.BenutzerID
          WHERE a.DiensteID IN ($ph)
            AND LOWER(a.Status) IN ('approved', 'pending')
          ORDER BY b.Nachname, b.Vorname"
    );
    $st->execute($ids);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[(int)$r['DiensteID']][] = [
            'absenceId'  => (int)$r['id'],
            'benutzerId' => (int)$r['BenutzerID'],
            'name'       => trim(((string)$r['Vorname']) . ' ' . ((string)$r['Nachname'])),
            'status'     => strtolower((string)$r['Status']),
        ];
    }
    return $out;
}

/**
 * Eigenen Absence-Antrag anlegen (Status pending). Prüft, dass der Dienst im
 * Scope des Users absence-fähig ist. Idempotent: existierender Antrag → zurückgeben.
 * Rückgabe: ['id'=>, 'status'=>, 'existing'?=>true] oder ['error'=>,'code'=>].
 */
function appAbsenceCreate(PDO $pdo, array $user, int $dienstId, string $grund): array {
    $userId = (int)$user['id'];
    $eligible = false;
    foreach (appAbsenceEligibleDienste($pdo, $user) as $d) {
        if ((int)$d['id'] === $dienstId) { $eligible = true; break; }
    }
    if (!$eligible) return ['error' => 'Service not eligible for absence', 'code' => 'NOT_ELIGIBLE'];

    $st = $pdo->prepare("SELECT id, Status FROM Absences WHERE BenutzerID = ? AND DiensteID = ? LIMIT 1");
    $st->execute([$userId, $dienstId]);
    if ($ex = $st->fetch(PDO::FETCH_ASSOC)) {
        return ['id' => (int)$ex['id'], 'status' => strtolower((string)$ex['Status']), 'existing' => true];
    }
    $ins = $pdo->prepare(
        "INSERT INTO Absences (BenutzerID, DiensteID, Status, Grund, created_at, created_by)
         VALUES (?, ?, 'pending', ?, NOW(), ?)"
    );
    $ins->execute([$userId, $dienstId, mb_substr($grund, 0, 500), mb_substr((string)($user['email'] ?? ''), 0, 64)]);
    return ['id' => (int)$pdo->lastInsertId(), 'status' => 'pending'];
}

/**
 * Roster der aktiven Section Leaders [{id, name}] — für den Admin-Picker
 * „+ Add Section Leader". Sortiert nach Nachname, Vorname. Admin-only (Aufrufer
 * gated in app-absences.php).
 */
function appSectionLeaderRoster(PDO $pdo): array {
    $st = $pdo->query(
        "SELECT id, Vorname, Nachname FROM Benutzer
          WHERE `Section Leader` = 1 AND Aktiv = 1
          ORDER BY Nachname, Vorname"
    );
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = [
            'id'   => (int)$r['id'],
            'name' => trim(((string)$r['Vorname']) . ' ' . ((string)$r['Nachname'])),
        ];
    }
    return $out;
}

/**
 * Admin: Absence für eine FREMDE Person anlegen — sofort `approved`. $admin ist der
 * eingeloggte Admin (für Eligibility-Scope = alle chor-verknüpften Dienste) und
 * `created_by`. Idempotent: existierender Eintrag wird auf approved gehoben und
 * zurückgegeben. Rückgabe: ['id'=>, 'status'=>'approved', 'existing'?=>true]
 * oder ['error'=>, 'code'=>].
 */
function appAbsenceCreateForUser(PDO $pdo, array $admin, int $dienstId, int $targetUserId): array {
    if ($targetUserId <= 0) return ['error' => 'benutzerId required', 'code' => 'NO_USER'];

    $exists = $pdo->prepare("SELECT 1 FROM Benutzer WHERE id = ? LIMIT 1");
    $exists->execute([$targetUserId]);
    if (!$exists->fetchColumn()) return ['error' => 'User not found', 'code' => 'NO_USER'];

    $eligible = false;
    foreach (appAbsenceEligibleDienste($pdo, $admin) as $d) {
        if ((int)$d['id'] === $dienstId) { $eligible = true; break; }
    }
    if (!$eligible) return ['error' => 'Service not eligible for absence', 'code' => 'NOT_ELIGIBLE'];

    $st = $pdo->prepare("SELECT id FROM Absences WHERE BenutzerID = ? AND DiensteID = ? LIMIT 1");
    $st->execute([$targetUserId, $dienstId]);
    if ($ex = $st->fetch(PDO::FETCH_ASSOC)) {
        $pdo->prepare("UPDATE Absences SET Status = 'approved', modified_at = NOW() WHERE id = ?")
            ->execute([(int)$ex['id']]);
        return ['id' => (int)$ex['id'], 'status' => 'approved', 'existing' => true];
    }
    $ins = $pdo->prepare(
        "INSERT INTO Absences (BenutzerID, DiensteID, Status, Grund, created_at, created_by)
         VALUES (?, ?, 'approved', '', NOW(), ?)"
    );
    $ins->execute([$targetUserId, $dienstId, mb_substr((string)($admin['email'] ?? ''), 0, 64)]);
    return ['id' => (int)$pdo->lastInsertId(), 'status' => 'approved'];
}

/** Admin: Antrag genehmigen/ablehnen. true, wenn die Zeile existiert. */
function appAbsenceDecide(PDO $pdo, int $id, string $status): bool {
    $status = strtolower($status);
    if (!in_array($status, ['approved', 'denied'], true)) return false;
    $chk = $pdo->prepare("SELECT 1 FROM Absences WHERE id = ? LIMIT 1");
    $chk->execute([$id]);
    if (!$chk->fetchColumn()) return false;
    $pdo->prepare("UPDATE Absences SET Status = ?, modified_at = NOW() WHERE id = ?")->execute([$status, $id]);
    return true;
}

/** Antrag stornieren: Admin jeden, User nur EIGENEN PENDING. true wenn gelöscht. */
function appAbsenceCancel(PDO $pdo, array $user, int $id): bool {
    if (appIsAdmin($user)) {
        $st = $pdo->prepare("DELETE FROM Absences WHERE id = ?");
        $st->execute([$id]);
        return $st->rowCount() > 0;
    }
    $st = $pdo->prepare("DELETE FROM Absences WHERE id = ? AND BenutzerID = ? AND LOWER(Status) = 'pending'");
    $st->execute([$id, (int)$user['id']]);
    return $st->rowCount() > 0;
}

/**
 * Batch: Set der DiensteIDs (DiensteID => true), bei denen mindestens eine
 * Chorgruppe via ServiceChoirs zugeordnet ist. Server-autoritative Quelle für
 * das `hasChoir`-Flag der App (steuert die Absence-Buttons). $rows: Dienst-Zeilen
 * (aus appScopedServices); brauchen je ['id'].
 */
function appChoirAssignedForDienste(PDO $pdo, array $rows): array {
    $ids = [];
    foreach ($rows as $d) {
        $id = (int)($d['id'] ?? 0);
        if ($id > 0) $ids[$id] = true;
    }
    if (!$ids) return [];
    $ids = array_keys($ids);
    $ph  = implode(',', array_fill(0, count($ids), '?'));
    $st  = $pdo->prepare(
        "SELECT DISTINCT DiensteID FROM ServiceChoirs WHERE DiensteID IN ($ph)"
    );
    $st->execute($ids);
    return array_flip(array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN)));
}

// ─────────────── Geplantes Musikprogramm (plannedSongs) ───────────────

/**
 * ALLE Musik-Slots eines Dienstes (Dienste-Spalte → Anzeige-Label) in LITURGISCHER
 * Reihenfolge. Nur WorksID-Referenz-Spalten (bigint). Werte ≤0 / Sentinels
 * (-1 spoken, -2 omitted) werden übersprungen. Text-Felder (Psalm, Gospel Verse,
 * MassSetting) sind KEINE Work-Refs und hier bewusst nicht enthalten.
 * Reihenfolge = Ablauf der Messe (Einzug → Wortgottesdienst → Eucharistie → Auszug).
 */
function appMusicSlots(): array {
    return [
        'Processional'                => 'Processional',
        'Opening Hymn'                => 'Opening Hymn',
        'ProcessionalHymn1'           => 'Processional Hymn',
        'Procession of the Bride'     => 'Procession of the Bride',
        'Kyrie'                       => 'Kyrie',
        'Gloria'                      => 'Gloria',
        'PsalmNumber'                 => 'Responsorial Psalm',
        'SequenceWorkID'              => 'Sequence',
        // Wedding-/Osternacht-Sonderslot — liturgisch nach der Gospel Acclamation
        'LitanyOfTheSaints'           => 'Litany of the Saints',
        'Offertory'                   => 'Offertory',
        'Holy'                        => 'Holy (Sanctus)',
        'Mystery'                     => 'Mystery of Faith',
        'Amen'                        => 'Great Amen',
        'Agnus'                       => 'Lamb of God',
        'Communion'                   => 'Communion',
        'PostCommunionAnthem'         => 'Choir Anthem (after Communion)',
        'ChoirPiece1'                 => 'Piece 1',
        'ChoirPiece2'                 => 'Piece 2',
        'ChoirPiece3'                 => 'Piece 3',
        'ChoirPiece4'                 => 'Piece 4',
        'ChoirPiece5'                 => 'Piece 5',
        'ChoirPiece6'                 => 'Piece 6',
        'ChoirPiece7'                 => 'Piece 7',
        'Presentation of the Flowers' => 'Presentation of the Flowers',
        'Song of Farewell'            => 'Song of Farewell',
        // Lessons and Carols (typCode 45): das Stück nach jeder Lesung, dann die Vesper Responsory
        'Lesson1Music'               => 'After Lesson 1',
        'Lesson2Music'               => 'After Lesson 2',
        'Lesson3Music'               => 'After Lesson 3',
        'Lesson4Music'               => 'After Lesson 4',
        'Lesson5Music'               => 'After Lesson 5',
        'Lesson6Music'               => 'After Lesson 6',
        'Lesson7Music'               => 'After Lesson 7',
        'Lesson8Music'               => 'After Lesson 8',
        'Lesson9Music'               => 'After Lesson 9',
        'VesperResponsory'            => 'The Vesper Responsory',
        'Closing'                     => 'Closing Hymn',
        'Recessional'                 => 'Recessional',
    ];
}

/**
 * 0 in einem Musik-Slot einer Wochenend-Nebenmesse = „hier bewusst leer" (Kreuz im Plan-Fenster, obwohl der
 * Master etwas hat): die Messe erbt dann nicht vom Master. NULL/'' = kein eigener Eintrag → erbt.
 * Gegenstück: wkSplitFields/wkShowMass in src/core/ModalLayoutRenderer.js.
 */
function appSlotClearedHere($v): bool {
    return $v !== null && $v !== '' && is_numeric($v) && (int)$v === 0;
}

/** Die Dienste-Spalten, die WorksID-Referenzen tragen (für Download-Scope). */
function appMusicWorkColumns(): array {
    return array_keys(appMusicSlots());
}

/**
 * Gekoppelte Messen — spiegelt modules/Services/linked-mass.js. Liefert die volle Dienste-Zeile
 * der plan-tragenden Hauptmesse oder null (nicht gekoppelt, oder die Messe IST die Hauptmesse):
 *   Wochenende:     Master = erste Messe (Sa-Vigil ab 15:00, sonst frueheste Sonntagsmesse); eigenständige
 *                   Messen (Standalone, z. B. French Mass Sa 18:30) zählen nicht als Vigil.
 *   Ash Wednesday:  alle Messen des Tages ← 19:30.
 *   8.12. (Immaculate Conception, Werktag): wie ein Wochenende — Master = Vorabendmesse 7.12. (Mo–Fr ab 15:00),
 *                   sonst früheste Messe des 8.12. ← alle Messen des 8.12. (seit 11.11.2026, vorher 09:00).
 *   Christmas:      24.12. und 25.12. nie gekoppelt, eigenes Programm je Messe (seit 11.11.2026); ein Sa 25.12.
 *                   ab 15:00 ist die Vigil des folgenden Sonntags.
 */
function appLinkedMainMassRow(PDO $pdo, array $dienst): ?array {
    if ((int)($dienst['Auswahl'] ?? 0) !== 1) return null;
    $date = substr((string)($dienst['Datum'] ?? ''), 0, 10);
    $time = substr((string)($dienst['Uhrzeit'] ?? ''), 0, 5);
    $dt = $date ? DateTime::createFromFormat('!Y-m-d', $date, new DateTimeZone('UTC')) : null;
    if (!$dt) return null;
    $self = (int)($dienst['id'] ?? 0);
    $mainAt = function (string $day, string $hm) use ($pdo, $self): ?array {
        $st = $pdo->prepare("SELECT * FROM Dienste WHERE Auswahl = 1 AND Datum = ? AND LEFT(Uhrzeit, 5) = ? ORDER BY id LIMIT 1");
        $st->execute([$day, $hm]);
        $m = $st->fetch(PDO::FETCH_ASSOC) ?: null;
        return ($m && (int)$m['id'] !== $self) ? $m : null;
    };

    $year = (int)$dt->format('Y');
    if ($date === appAshWednesdayISO($year)) return $time === '19:30' ? null : $mainAt($date, '19:30');
    $md = substr($date, 5);

    $dow = (int)$dt->format('w');
    $standalone = !empty($dienst['Standalone']) && (string)$dienst['Standalone'] !== '0';
    if ($md === '12-24' || ($md === '12-25' && !($dow === 6 && $time >= '15:00' && !$standalone))) return null;   // Weihnachten: nie gekoppelt
    // 8.12. an einem Werktag: Gruppe = Vorabendmesse 7.12. + alle Messen des 8.12. (linked-mass.js holyDayGroup)
    $holy = null;
    if ($md === '12-08' && $dow !== 0 && !($dow === 6 && $time >= '15:00' && !$standalone)) $holy = $date;
    elseif ($md === '12-07' && $dow >= 1 && $dow <= 5 && $time >= '15:00' && !$standalone) $holy = (clone $dt)->modify('+1 day')->format('Y-m-d');
    if ($holy) {
        $eve = (new DateTime($holy, new DateTimeZone('UTC')))->modify('-1 day');
        $eveDay = in_array((int)$eve->format('w'), [0, 6], true) ? '0000-00-00' : $eve->format('Y-m-d');   // Vorabend Sa/So gehört zum Wochenende
        $st = $pdo->prepare("SELECT * FROM Dienste WHERE Auswahl = 1
                              AND ((Datum = ? AND LEFT(Uhrzeit, 5) >= '15:00' AND COALESCE(Standalone, 0) = 0) OR Datum = ?)
                              ORDER BY Datum, Uhrzeit LIMIT 1");
        $st->execute([$eveDay, $holy]);
        $master = $st->fetch(PDO::FETCH_ASSOC) ?: null;
        return ($master && (int)$master['id'] !== $self) ? $master : null;
    }
    if ($dow === 6 && $time >= '15:00' && !$standalone) $sunday = (clone $dt)->modify('+1 day')->format('Y-m-d');
    elseif ($dow === 0) $sunday = $date;
    else return null;
    $saturday = (new DateTime($sunday, new DateTimeZone('UTC')))->modify('-1 day')->format('Y-m-d');
    $st = $pdo->prepare("SELECT * FROM Dienste WHERE Auswahl = 1
                          AND ((Datum = ? AND LEFT(Uhrzeit, 5) >= '15:00' AND COALESCE(Standalone, 0) = 0) OR Datum = ?)
                          ORDER BY Datum, Uhrzeit LIMIT 1");
    $st->execute([$saturday, $sunday]);
    $master = $st->fetch(PDO::FETCH_ASSOC) ?: null;
    return ($master && (int)$master['id'] !== $self) ? $master : null;
}

/** Aschermittwoch (Y-m-d) = Ostersonntag − 46 Tage. */
function appAshWednesdayISO(int $year): string {
    $e = new DateTime(sprintf('%04d-03-21', $year), new DateTimeZone('UTC'));
    $e->modify('+' . (int)easter_days($year) . ' days');
    $e->modify('-46 days');
    return $e->format('Y-m-d');
}

/**
 * Geplantes Programm je Dienst (auch ohne PDF), in liturgischer Reihenfolge:
 * DienstID → Liste von {slot, title, composer, hymnNumber, worksId, fileKey?, url?}.
 * Wenn zum Werk eine Datei existiert, ist sie via fileKey/url anklick-/öffenbar
 * (Download-Scope: appUserMayDownloadWorkFile lässt Werke im Programm eigener Dienste zu).
 * Batch-aufgelöst (je eine Works- und Files-Query für alle Dienste).
 */
function appPlannedSongsForDienste(PDO $pdo, array $dienste): array {
    $slots = appMusicSlots();

    // Effektive Programm-Quelle je Dienst (wie das Plan-Fenster): eigener Eintrag der Messe, sonst
    // der des Wochenend-Masters (erste Messe). Chorstuecke gelten nur an der eigenen Messe.
    $ownOnly = ['PostCommunionAnthem' => true];
    $effective = [];
    foreach ($dienste as $d) {
        $row = $d;
        $main = appLinkedMainMassRow($pdo, $d);
        if ($main) {
            foreach ($slots as $col => $_) {
                if (isset($ownOnly[$col]) || (int)($row[$col] ?? 0) > 0) continue;
                if (appSlotClearedHere($row[$col] ?? null)) { $row[$col] = null; continue; }   // hier bewusst leer
                if ((int)($main[$col] ?? 0) > 0) $row[$col] = $main[$col];
            }
        }
        $effective[(int)$d['id']] = $row;
    }

    $ids = [];
    foreach ($effective as $row) {
        foreach ($slots as $col => $_) {
            $v = (int)($row[$col] ?? 0);
            if ($v > 0) $ids[$v] = true;
        }
    }
    if (!$ids) return [];

    $ph = implode(',', array_fill(0, count($ids), '?'));
    $st = $pdo->prepare(
        "SELECT w.id, w.Title, w.Opus, w.`Hymnal Number` AS HymnNumber, c.FirstName, c.LastName
           FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
          WHERE w.id IN ($ph)"
    );
    $st->execute(array_keys($ids));
    $works = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $w) {
        $works[(int)$w['id']] = [
            'title'      => opusDisplayTitle($w['Opus'] ?? null, $w['Title']),
            'composer'   => trim(((string)($w['FirstName'] ?? '')) . ' ' . ((string)($w['LastName'] ?? ''))),
            'hymnNumber' => (string)($w['HymnNumber'] ?? ''),
        ];
    }

    // ALLE Dateien je Werk (mit FileType-Label) → Song anklicken öffnet PDF;
    // bei mehreren Dateien (z.B. Chorsatz + Orgelauszug) später Auswahl-Dialog.
    $fst = $pdo->prepare(
        "SELECT f.WorksID, f.FileName, f.FilePath, ft.Type AS FileType
           FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes
          WHERE f.WorksID IN ($ph) ORDER BY f.WorksID, f.id"
    );
    $fst->execute(array_keys($ids));
    $filesByWork = [];
    foreach ($fst->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $wid = (int)$f['WorksID'];
        $fn  = (string)($f['FileName'] ?: $f['FilePath']);
        if ($fn === '') continue;
        $type = trim((string)($f['FileType'] ?? ''));
        $filesByWork[$wid][] = [
            'fileKey'  => 'work:' . $wid . ':' . $fn,
            'fileType' => $type,
            'title'    => $type !== '' ? preg_replace('/\.pdf$/i', '', $fn) . ' [' . $type . ']' : $fn,
            'url'      => '/api/score-download.php?type=work&worksId=' . $wid . '&file=' . rawurlencode($fn),
        ];
    }

    $out = [];
    foreach ($dienste as $d) {
        $row = $effective[(int)$d['id']] ?? $d;
        $songs = [];
        foreach ($slots as $col => $label) {
            $v = (int)($row[$col] ?? 0);
            if ($v <= 0 || !isset($works[$v])) continue;
            $song = ['slot' => $label] + $works[$v] + ['worksId' => $v];
            if (!empty($filesByWork[$v])) {
                $song['files']   = $filesByWork[$v];                 // alle Dateien (für späteren Picker)
                $song['fileKey'] = $filesByWork[$v][0]['fileKey'];   // Bequemlichkeit: erste Datei
                $song['url']     = $filesByWork[$v][0]['url'];       // → 1-Klick öffnet sofort
            }
            $songs[] = $song;
        }
        if ($songs) $out[(int)$d['id']] = $songs;
    }
    return $out;
}

// ─────────────── Profil (A13) ───────────────

/** Eigenes Profil lesen. */
function appProfileGet(PDO $pdo, int $userId): array {
    $st = $pdo->prepare("SELECT id, Vorname, Nachname, Email, Phone, Address, Geburtstag FROM Benutzer WHERE id = ? LIMIT 1");
    $st->execute([$userId]);
    $r = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    return [
        'id'         => (int)($r['id'] ?? 0),
        'vorname'    => (string)($r['Vorname'] ?? ''),
        'nachname'   => (string)($r['Nachname'] ?? ''),
        'email'      => (string)($r['Email'] ?? ''),     // read-only (Login-Identität)
        'phone'      => (string)($r['Phone'] ?? ''),
        'address'    => (string)($r['Address'] ?? ''),
        'geburtstag' => (string)($r['Geburtstag'] ?? ''),
    ];
}

/** Eigenes Profil aktualisieren (nur erlaubte Felder). Gibt das frische Profil zurück. */
function appProfileUpdate(PDO $pdo, int $userId, array $in): array {
    $map = ['vorname' => 'Vorname', 'nachname' => 'Nachname', 'phone' => 'Phone',
            'address' => 'Address', 'geburtstag' => 'Geburtstag'];
    $sets = [];
    $vals = [];
    foreach ($map as $k => $col) {
        if (!array_key_exists($k, $in)) continue;
        $v = trim((string)$in[$k]);
        if ($k === 'geburtstag' && $v !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) continue;
        $sets[] = "`$col` = ?";
        $vals[] = ($v === '' ? null : mb_substr($v, 0, 255));
    }
    if ($sets) {
        $vals[] = $userId;
        $pdo->prepare("UPDATE Benutzer SET " . implode(', ', $sets) . ", modified_at = NOW() WHERE id = ?")
            ->execute($vals);
    }
    return appProfileGet($pdo, $userId);
}

/**
 * Persönliche Kalender-Abo-URL (webcal). Erzeugt bei Bedarf einen CalendarToken.
 * $host z.B. aus $_SERVER['HTTP_HOST']. Liefert '' wenn kein Host bekannt.
 */
function appCalendarUrl(PDO $pdo, int $userId, string $host): string {
    if ($host === '') return '';
    $st = $pdo->prepare("SELECT CalendarToken FROM Benutzer WHERE id = ? LIMIT 1");
    $st->execute([$userId]);
    $token = (string)($st->fetchColumn() ?: '');
    if (!preg_match('/^[a-f0-9]{32}$/', $token)) {
        $token = bin2hex(random_bytes(16));
        $pdo->prepare("UPDATE Benutzer SET CalendarToken = ? WHERE id = ?")->execute([$token, $userId]);
    }
    return 'webcal://' . $host . '/api/calendar-feed.php?token=' . $token;
}

/** Validiert ein Datum (YYYY-MM-DD) — z. B. Fälligkeit von To-dos. */
function appValidDate(string $d): bool {
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)
        && checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4));
}

// ─────────────── Budget (Stand + Eintrag anlegen) ───────────────
// Spiegelt modules/Settings/Budget/Budget.js (renderSummary/renderAccordion) auf dem Kontenplan-Budget:
// Kategorien = BudgetAreas, Positionen („subCategories" der App) = BudgetLines, Buchungen =
// BudgetItems.BudgetLineID, genehmigt = finalisierte BudgetLinePlan. BEWUSST nur Stand + Eintrag —
// kein Check Request / Jahresplanung / Financial Report. (Bis 18.10.2026 las die App das alte Budget.)

/**
 * Laufendes akademisches Budget-Jahr (1. Juli – 30. Juni) der Pfarrei.
 * Rückgabe: [startYear:int, from:'Y-m-d', to:'Y-m-d'].
 */
function appBudgetYear(PDO $pdo): array {
    $today = appParishToday();
    $startYear = (int)substr($today, 0, 4) - ((int)substr($today, 5, 2) < 7 ? 1 : 0);
    return [$startYear, sprintf('%04d-07-01', $startYear), sprintf('%04d-06-30', $startYear + 1)];
}

/**
 * Genehmigte Beträge je Position für ein akademisches Jahr (Spiegel von budget-shared.js):
 * finalisierte BudgetLinePlan-Zeilen (alle Status=final) → Planwerte; sonst null (noch nicht finalisiert).
 */
function appBudgetApprovedMap(PDO $pdo, int $year): ?array {
    $st = $pdo->prepare("SELECT SubCategoryID, PlannedAmount, Status FROM BudgetLinePlan WHERE Year = ?");
    $st->execute([$year]);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows || count(array_filter($rows, fn($r) => strtolower((string)$r['Status']) !== 'final')) > 0) return null;
    $map = [];
    foreach ($rows as $r) $map[(int)$r['SubCategoryID']] = (float)$r['PlannedAmount'];
    return $map;
}

/**
 * Aktueller Budget-Stand. Nur das laufende akad. Jahr; Payroll-Zeilen des laufenden
 * Monats ausgeblendet; Kategorien mit exclude_from_budget zählen nicht in die Summen
 * (werden aber mit excluded=true mitgeliefert). Negative Beträge = Einnahmen (nettoen mit).
 */
function appBudgetStatus(PDO $pdo, array $user): array {
    [$startYear, $from, $to] = appBudgetYear($pdo);
    $approvedMap = appBudgetApprovedMap($pdo, $startYear) ?? [];
    $monthCutoff = substr(appParishToday(), 0, 8) . '01';   // 1. des laufenden Monats

    $cats = $pdo->query("SELECT id, name, exclude_from_budget FROM BudgetAreas WHERE Active = 1 ORDER BY sequence, id")->fetchAll(PDO::FETCH_ASSOC);
    $subs = $pdo->query("SELECT id, Name AS name, AreaID AS main_category_id, Requested AS desired_budget FROM BudgetLines WHERE Active = 1 ORDER BY Sort, id")->fetchAll(PDO::FETCH_ASSOC);

    $st = $pdo->prepare("SELECT id, Beschreibung, Datum, Betrag, BudgetLineID, Paid, Notiz
                         FROM BudgetItems WHERE Datum >= ? AND Datum <= ? ORDER BY Datum DESC, id DESC");
    $st->execute([$from, $to]);
    $itemsBySub = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $it) {
        $desc = (string)$it['Beschreibung'];
        if (str_starts_with($desc, 'Payroll:') && (string)$it['Datum'] >= $monthCutoff) continue;  // erst nach Monatsende sichtbar
        $itemsBySub[(int)$it['BudgetLineID']][] = [
            'id'          => (int)$it['id'],
            'description' => $desc,
            'amount'      => (float)$it['Betrag'],
            'date'        => (string)$it['Datum'],
            'paid'        => appBool($it['Paid']),
            'notes'       => (string)($it['Notiz'] ?? ''),
        ];
    }

    $totDesired = 0.0; $totApproved = 0.0; $totSpent = 0.0; $outstanding = 0;
    $catCards = [];
    foreach ($cats as $c) {
        $excluded = appBool($c['exclude_from_budget']);
        $catSubs = []; $catApproved = 0.0; $catSpent = 0.0;
        foreach ($subs as $s) {
            if ((string)$s['main_category_id'] !== (string)$c['id']) continue;
            $sid = (int)$s['id'];
            $approved = (float)($approvedMap[$sid] ?? 0);
            $subItems = $itemsBySub[$sid] ?? [];
            $spent = 0.0;
            foreach ($subItems as $si) { $spent += $si['amount']; if (!$si['paid']) $outstanding++; }
            if (!$excluded) { $totDesired += (float)$s['desired_budget']; $totApproved += $approved; $totSpent += $spent; }
            $catApproved += $approved; $catSpent += $spent;
            $catSubs[] = [
                'id' => $sid, 'name' => (string)$s['name'],
                'desired' => (float)$s['desired_budget'], 'approved' => $approved,
                'spent' => round($spent, 2), 'remaining' => round($approved - $spent, 2),
                'items' => $subItems,
            ];
        }
        $catCards[] = [
            'id' => (int)$c['id'], 'name' => (string)$c['name'], 'excluded' => $excluded,
            'approved' => round($catApproved, 2), 'spent' => round($catSpent, 2),
            'remaining' => round($catApproved - $catSpent, 2),
            'subCategories' => $catSubs,
        ];
    }

    return [
        'budgetYear' => ['startYear' => $startYear, 'endYear' => $startYear + 1,
                         'label' => $startYear . '/' . substr((string)($startYear + 1), 2)],
        'summary' => [
            'requested'   => round($totDesired, 2),
            'approved'    => round($totApproved, 2),
            'spent'       => round($totSpent, 2),
            'remaining'   => round($totApproved - $totSpent, 2),
            'outstanding' => $outstanding,
        ],
        'categories' => $catCards,
        'canEdit'    => !empty($user['permissions']['Budget']) || appIsAdmin($user),
    ];
}

/** Eine BudgetItems-Karte (Antwort nach dem Anlegen). */
function appBudgetItemCard(array $row): array {
    return [
        'id'            => (int)$row['id'],
        'subCategoryId' => (int)$row['BudgetLineID'],
        'description'   => (string)$row['Beschreibung'],
        'amount'        => (float)$row['Betrag'],
        'date'          => (string)$row['Datum'],
        'paid'          => appBool($row['Paid']),
        'notes'         => (string)($row['Notiz'] ?? ''),
    ];
}

/**
 * Neuen Budget-Eintrag (Ausgabe/Einnahme) anlegen.
 * Pflicht: subCategoryId (muss existieren) + description. amount = Zahl (negativ = Einnahme),
 * date default = Gemeinde-heute. Rückgabe: ['item'=>card] | ['error'=>…,'code'=>…].
 */
function appBudgetItemCreate(PDO $pdo, array $user, array $in): array {
    $subId = (int)($in['subCategoryId'] ?? 0);
    $desc  = trim((string)($in['description'] ?? ''));
    if ($subId <= 0)  return ['error' => 'subCategoryId required', 'code' => 'BAD_INPUT'];
    if ($desc === '') return ['error' => 'description required', 'code' => 'BAD_INPUT'];

    $chk = $pdo->prepare("SELECT id FROM BudgetLines WHERE id = ? AND Active = 1 LIMIT 1");
    $chk->execute([$subId]);
    if (!$chk->fetchColumn()) return ['error' => 'Subcategory not found', 'code' => 'NOT_FOUND'];

    $amount = (isset($in['amount']) && $in['amount'] !== '') ? (float)$in['amount'] : 0.0;
    $date   = (string)($in['date'] ?? '');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) $date = appParishToday();
    $paid   = appBool($in['paid'] ?? false) ? 1 : 0;
    $notes  = mb_substr(trim((string)($in['notes'] ?? '')), 0, 255);
    $desc   = mb_substr($desc, 0, 255);

    $st = $pdo->prepare(
        "INSERT INTO BudgetItems (Beschreibung, Datum, Betrag, BudgetLineID, BenutzerID, Paid, Notiz, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?)"
    );
    $st->execute([$desc, $date, (string)$amount, $subId, (int)$user['id'], $paid, $notes,
                  mb_substr((string)($user['email'] ?? ''), 0, 64)]);
    $newId = (int)$pdo->lastInsertId();   // sofort lesen
    return ['item' => appBudgetItemCard([
        'id' => $newId, 'BudgetLineID' => $subId, 'Beschreibung' => $desc,
        'Betrag' => $amount, 'Datum' => $date, 'Paid' => $paid, 'Notiz' => $notes,
    ])];
}
