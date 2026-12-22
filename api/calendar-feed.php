<?php
/**
 * api/calendar-feed.php - iCal Calendar Feed
 *
 * Generates a personal .ics calendar feed for each user.
 * Authentication via unique CalendarToken (no session required).
 *
 * Usage: GET /api/calendar-feed.php?token=abc123def456...
 *
 * Für ALLE Nutzer gleich (seit 29.09.2026 kein Admin-Feed mehr): nur Termine, an denen man beteiligt ist —
 *  - als Kantor oder Organist eingetragen, als Zusatzmusiker (ServiceMusicians),
 *  - ein Chor singt, in dem man Mitglied ist oder den man leitet (ChoirStaff) — samt dessen Proben,
 *  - Meetings: eigene, mit einem geteilt, mit Staff oder einem eigenen/geleiteten Chor geteilt,
 *  - To-dos: eigene, zugewiesene oder geteilte.
 *  - Auditions (Vorsingen/Einsingen): nur Admins und der Music Director.
 *  - Konzerte ohne eigene Beteiligung (auch Vermietungen, Orgelkonzerte): nur Admins und Staff.
 * Warm-up-Einträge: die Chor-Einsingzeit für Chormitglieder/-leiter, 30 Min. vorher für den Kantor.
 */

// No session needed - token-based auth
header('Content-Type: text/calendar; charset=utf-8');
header('Cache-Control: no-cache, no-store, must-revalidate');
header('X-Content-Type-Options: nosniff');

// Rate limiting: max 60 requests per hour per IP
$rateLimitDir = __DIR__ . '/../logs/ratelimit';
if (!is_dir($rateLimitDir)) mkdir($rateLimitDir, 0755, true);
$ipHash = md5($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$rateLimitFile = "$rateLimitDir/$ipHash.json";
$now = time();
$rateData = file_exists($rateLimitFile) ? json_decode(file_get_contents($rateLimitFile), true) : [];
$rateData = array_filter($rateData ?? [], fn($ts) => $ts > $now - 3600);
if (count($rateData) >= 60) {
    http_response_code(429);
    die('Too many requests');
}
$rateData[] = $now;
file_put_contents($rateLimitFile, json_encode(array_values($rateData)));

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sql-client.php';
require_once __DIR__ . '/rituals.php';   // SVC_CONCERT

// Host part of event UIDs: the parish's own address (was a foreign domain of the developer until 2026-10-18).
// Changing it makes calendar clients treat the events as new once.
define('CAL_UID_HOST', (string)(parse_url((string)(church_identity()['url'] ?? ''), PHP_URL_HOST) ?: ($_SERVER['HTTP_HOST'] ?? 'church-management.com')));


// Validate token parameter
$token = $_GET['token'] ?? '';
if (!$token || !preg_match('/^[a-f0-9]{32}$/', $token)) {
    http_response_code(401);
    die('Invalid or missing token');
}

try {
    $pdo = getDB();
    $sql = new SqlClient($pdo);

    // Find user by CalendarToken — indizierte Single-Row-Query
    $stmt = $pdo->prepare("SELECT * FROM Benutzer WHERE CalendarToken = ? LIMIT 1");
    $stmt->execute([$token]);
    $currentUser = $stmt->fetch(PDO::FETCH_ASSOC);
    $userId = $currentUser ? (int)$currentUser['id'] : null;
    $recordId = $userId;

    if (!$currentUser || !$userId) {
        http_response_code(401);
        die('Token not found');
    }

    $userName = trim(($currentUser['Vorname'] ?? '') . ' ' . ($currentUser['Nachname'] ?? ''));

    // Update CalendarLastAccess
    if ($recordId) {
        try {
            $upd = $pdo->prepare('UPDATE ' . RevisionPDO::NO_BUMP . ' Benutzer SET CalendarLastAccess = ? WHERE id = ?');
            $upd->execute([church_now()->setTimezone(new DateTimeZone('UTC'))->format('c'), $recordId]);
        } catch (Exception $e) {
            // Non-critical, don't fail the feed
        }
    }

    // ShareLinks werden nicht mehr benötigt — Daten kommen direkt aus MariaDB.
    $shareLinks = [];

    // Load services via share link (returns ALL records) or API fallback
    $services = fetchViaShareLink($shareLinks, 'Dienste', $sql);

    // Beteiligung: Chöre (Mitglied / Leitung), Zusatzmusiker, Chöre je Termin
    $memberChoirs = [];   // ChoirID => true
    $st = $pdo->prepare("SELECT DISTINCT ChoirID FROM ChoirMembers WHERE BenutzerID = ? AND Active = 1 AND ChoirID IS NOT NULL");
    $st->execute([$userId]);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $cid) $memberChoirs[(string)$cid] = true;
    $staffChoirs = [];    // ChoirID => Funktion (director/assistant/accompanist)
    try {
        $st = $pdo->prepare("SELECT ChoirID, Function FROM ChoirStaff WHERE BenutzerID = ?");
        $st->execute([$userId]);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $staffChoirs[(string)$r['ChoirID']] = (string)$r['Function'];
    } catch (Exception $e) { /* ohne Chorleitung weiter */ }
    $userChoirIds = array_keys($memberChoirs + $staffChoirs);   // für Warm-up-Zeit und geteilte To-dos
    $musicianRoles = [];  // DiensteID => Rolle („Violin")
    try {
        $st = $pdo->prepare("SELECT DiensteID, Role FROM ServiceMusicians WHERE BenutzerID = ?");
        $st->execute([$userId]);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $musicianRoles[(string)$r['DiensteID']] = (string)$r['Role'];
    } catch (Exception $e) { /* ohne Zusatzmusiker weiter */ }
    $serviceChoirs = [];
    foreach ($pdo->query("SELECT DiensteID, ChoirID FROM ServiceChoirs")->fetchAll(PDO::FETCH_ASSOC) as $sc) {
        $serviceChoirs[(string)$sc['DiensteID']][] = (string)$sc['ChoirID'];
    }

    // Load choir names for display
    $choirNames = [];
    foreach ($pdo->query("SELECT id, Name FROM Choirs")->fetchAll(PDO::FETCH_ASSOC) as $c) {
        $choirNames[(string)$c['id']] = (string)($c['Name'] ?: 'Choir');
    }

    // Service type durations (hours)
    $typeDurations = [
        1  => 1,     // Sunday Mass
        2  => 1,     // Saturday Mass
        3  => 1,     // Weekday Mass
        4  => 1,     // Extra Service
        5  => 1.5,   // Choir Rehearsal
        6  => 1,     // Section Leader Rehearsal
        7  => 1,     // Funeral
        8  => 1,     // Wedding
        9  => 2,     // Concert
        10 => 1,     // School Service
    ];

    // Namen für die Beschreibung (Kantor/Organist)
    $userNames = [];
    foreach ($pdo->query("SELECT id, Vorname, Nachname FROM Benutzer")->fetchAll(PDO::FETCH_ASSOC) as $u) {
        $name = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? ''));
        if ($name) $userNames[(string)$u['id']] = $name;
    }

    // Build calendar events — für alle: 30 Tage zurück + Zukunft
    $events = [];
    $cutoff = church_today('-30 days');

    foreach ($services as $svc) {
        $s = $svc['fields'] ?? $svc;
        $svcId = (string)($s['DiensteID'] ?? $s['DienstID'] ?? $svc['id'] ?? '');
        $datum = substr($s['Datum'] ?? '', 0, 10);
        if (!$datum || $datum < $cutoff) continue;

        // "Nicht zuständig" (kein Musikdienst) und ausgefallene Proben gehören nicht ins Abo
        if (!empty($s['NotResponsible']) || !empty($s['NoRehearsal'])) continue;

        $typCode = intval($s['Auswahl'] ?? $s['typ_code'] ?? 4);
        $uhrzeit = substr($s['Uhrzeit'] ?? '09:00', 0, 5);
        $feast = $s['Feast'] ?? '';
        $bemerkung = $s['Bemerkung'] ?? '';
        $ort = trim((string)($s['Location'] ?? '')) ?: ($s['Ort'] ?? church_label());   // abweichender Ort (Dienste.Location)
        $kantorId = (string)($s['BenutzerID'] ?? $s['KantorID'] ?? '');
        $organistId = (string)($s['OrganistID'] ?? '');
        $svcChoirIds = $serviceChoirs[$svcId] ?? [];

        // Beteiligung
        $isCantor = $kantorId !== '' && $kantorId === (string)$userId;
        $isOrganist = $organistId !== '' && $organistId === (string)$userId;
        $asMember = array_values(array_filter($svcChoirIds, fn($c) => isset($memberChoirs[$c])));
        $asStaff = array_values(array_filter($svcChoirIds, fn($c) => isset($staffChoirs[$c])));
        $musicianRole = $musicianRoles[$svcId] ?? null;
        if (!$isCantor && !$isOrganist && !$asMember && !$asStaff && $musicianRole === null) continue;

        // Titel mit Rolle(n): „27th Sunday … (Organist + Church Choir – Director)"
        $title = buildEventTitle($typCode, $feast, $s);
        $roles = [];
        if ($isCantor) $roles[] = 'Cantor';
        if ($isOrganist) $roles[] = 'Organist';
        if ($musicianRole !== null) $roles[] = $musicianRole !== '' ? $musicianRole : 'Musician';
        foreach ($asStaff as $cid) $roles[] = ($choirNames[$cid] ?? 'Choir') . ' – ' . ucfirst($staffChoirs[$cid] ?: 'Director');
        foreach ($asMember as $cid) if (!in_array($cid, $asStaff, true)) $roles[] = $choirNames[$cid] ?? 'Choir';
        $title .= ' (' . implode(' + ', array_unique($roles)) . ')';

        // Beschreibung: wer noch dabei ist
        $isNoCantorType = in_array($typCode, [5, 6]);
        $descParts = [];
        if (!$isNoCantorType) {
            if ($kantorId !== '') $descParts[] = 'Cantor: ' . ($userNames[$kantorId] ?? '?');
            elseif (!empty($s['NoCantor'])) $descParts[] = 'Cantor: none';
            else $descParts[] = '⚠ No cantor assigned';
        }
        if ($organistId !== '') $descParts[] = 'Organist: ' . ($userNames[$organistId] ?? '?');
        if ($svcChoirIds) $descParts[] = 'Choir: ' . implode(', ', array_map(fn($c) => $choirNames[$c] ?? 'Choir', $svcChoirIds));
        if ($bemerkung) $descParts[] = $bemerkung;
        $description = implode("\n", $descParts);

        // Calculate duration
        $durationHours = $typeDurations[$typCode] ?? 1;
        // Eigene Endzeit (Proben: Dienste.EndTime) geht vor der Pauschale
        if (!empty($s['EndTime']) && preg_match('/^\d{1,2}:\d{2}/', (string)$s['EndTime'])) {
            $durationHours = calculateDurationBetween($uhrzeit, substr((string)$s['EndTime'], 0, 5));
        }

        $ev = buildEvent("service-{$svcId}@" . CAL_UID_HOST, $datum, $uhrzeit, $durationHours, $title, $description, $ort);
        $events[] = feedTentative($ev, $s);

        // Warm-up: Einsingzeit des eigenen Chors (Mitglied/Leitung) bzw. 30 Min. vorher als Kantor
        $warmUp = (string)($s['WarmUp'] ?? '');
        if (str_starts_with($warmUp, '{')) {
            $wu = json_decode($warmUp, true) ?: [];
            $mine = array_values(array_intersect_key($wu, array_flip(array_merge($asMember, $asStaff))));
            sort($mine);
            $warmUp = (string)($mine[0] ?? '');
        } elseif (!$asMember && !$asStaff) {
            $warmUp = '';   // allgemeine Einsingzeit (z. B. Konzert) nur für den Chor
        }
        if ($warmUp && strlen($warmUp) >= 5) {
            $warmUpTime = substr($warmUp, 0, 5);
            // Ort des Einsingens je Chor (z. B. Choir Room), Messe bleibt in der Kirche (warmup-location-lib.php)
            require_once __DIR__ . '/warmup-location-lib.php';
            $wuLoc = warmupLocation($pdo, array_merge($asMember, $asStaff), $datum);
            // Einsingen nach der Messzeit (23:30 vor einer 00:00-Messe) = am Abend davor
            $wuDay = $warmUpTime > substr($uhrzeit, 0, 5) ? church_day_modify($datum, '-1 day') : $datum;
            $events[] = buildEvent("warmup-{$svcId}@" . CAL_UID_HOST, $wuDay, $warmUpTime,
                calculateDurationBetween($warmUpTime, $uhrzeit), $wuLoc ? "Warm Up · $wuLoc" : "Warm Up",
                "Warm-up for: $title" . ($wuLoc ? "\nWhere: $wuLoc" : ''), $wuLoc ?: $ort);
        } elseif ($isCantor && !$isNoCantorType) {
            // 30 Min. vorher — vor einer Mitternachtsmesse am Abend davor
            [$wuDay, $warmUpTime] = wallShift($datum, $uhrzeit, -30);
            $events[] = buildEvent("warmup-{$svcId}@" . CAL_UID_HOST, $wuDay, $warmUpTime, 0.5,
                "Warm Up (Cantor)", "Warm-up for: $title", $ort);
        }
    }

    // Konzerte ohne eigene Beteiligung (Dienste vom Typ Concert, Rental-Termine, Orgelkonzerte) nur für Admins und
    // Staff: die Kirche ist dann belegt. Alle anderen (z. B. Section Leader) sehen nur Konzerte, an denen sie
    // beteiligt sind — die stehen schon oben bei den eigenen Diensten (23.11.2026).
    $allConcerts = (int)($currentUser['Admin'] ?? 0) === 1 || (int)($currentUser['Staff'] ?? 0) === 1;
    // Konzerte (Dienste vom Typ Concert) für Admins/Staff, auch ohne eigene Beteiligung.
    // Seit 18.10.2026 ist dieser Dienst der eine Kalender-Eintrag eines Recitals (Concerts → Our series) oder einer
    // Vermietung (Concerts → Rentals); die Einträge aus Recitals/ConcertDates weiter unten lassen ihn deshalb aus.
    $haveUid = array_flip(array_column($events, 'uid'));
    foreach ($services as $svc) {
        $s = $svc['fields'] ?? $svc;
        if (!$allConcerts || intval($s['Auswahl'] ?? 0) !== SVC_CONCERT) continue;
        $svcId = (string)($s['DiensteID'] ?? $s['DienstID'] ?? $svc['id'] ?? '');
        $datum = substr($s['Datum'] ?? '', 0, 10);
        if (!$datum || $datum < $cutoff || isset($haveUid["service-{$svcId}@" . CAL_UID_HOST])) continue;
        $uhrzeit = substr($s['Uhrzeit'] ?? '19:00', 0, 5);
        $durationHours = $typeDurations[SVC_CONCERT];
        if (!empty($s['EndTime']) && preg_match('/^\d{1,2}:\d{2}/', (string)$s['EndTime'])) $durationHours = calculateDurationBetween($uhrzeit, substr((string)$s['EndTime'], 0, 5));
        $events[] = feedTentative(buildEvent("service-{$svcId}@" . CAL_UID_HOST, $datum, $uhrzeit, $durationHours,
            '🎼 ' . buildEventTitle(SVC_CONCERT, $s['Feast'] ?? '', $s), (string)($s['Bemerkung'] ?? ''), $s['Ort'] ?? church_label()), $s);
    }

    // ============================================================
    // TODO EVENTS (all-day)
    // ============================================================
    try {
        $todos = fetchViaShareLink($shareLinks, 'ToDo', $sql);
        foreach ($todos as $todoRaw) {
            $t = $todoRaw['fields'] ?? $todoRaw;
            $todoId = $t['ToDoID'] ?? $todoRaw['id'] ?? '';
            $status = strtolower($t['Status'] ?? 'open');

            // Skip completed tasks
            if ($status === 'done' || $status === '2') continue;

            $until = substr($t['Until'] ?? '', 0, 10);
            if (!$until) continue; // No due date = no calendar event

            // Visibility check (mirrors JS logic)
            $owner = String($t['Owner'] ?? '');
            $assignedTo = String($t['AssignedTo'] ?? '');
            $sharedWith = $t['SharedWith'] ?? '';

            {   // für alle gleich (kein Admin-Feed mehr)
                $visible = false;
                // Owner or no owner set (legacy)
                if ($owner === '' || $owner === String($userId)) $visible = true;
                // Assigned to this user
                if ($assignedTo === String($userId)) $visible = true;
                // Shared with all
                if ($sharedWith === 'all') $visible = true;
                // Shared with a choir the user belongs to
                if (!$visible && $sharedWith) {
                    foreach (explode(',', $sharedWith) as $share) {
                        $share = trim($share);
                        if (preg_match('/^choir:(\d+)$/', $share, $m) && in_array($m[1], $userChoirIds)) {
                            $visible = true;
                            break;
                        }
                    }
                }
                if (!$visible) continue;
            }

            $events[] = [
                'uid' => "todo-{$todoId}@" . CAL_UID_HOST,
                'dtstart' => str_replace('-', '', $until),
                'dtend' => str_replace('-', '', $until),
                'summary' => 'TODO: ' . ($t['What'] ?? 'Task'),
                'description' => '',
                'location' => '',
                'allday' => true
            ];
        }
    } catch (Exception $e) {
        // Continue without todo events
    }

    // Meetings aus dem Year Calendar (einzeln + wiederkehrende Serien) — nur die, die dieser Person
    // gehoeren oder mit ihr geteilt sind (aclMeetingVisible). Einzeln geloeschte Serientermine fehlen.
    if ($userId) {
        try {
            require_once __DIR__ . '/table-acl.php';
            $feedChoirs = array_map('intval', $userChoirIds);   // Mitglied oder Leitung
            $feedStaff  = (int)($currentUser['Staff'] ?? 0) === 1;
            $feedMaint  = false;   // nur Beteiligung, keine Sonderrechte im Abo
            $ms = $pdo->prepare("SELECT id, Day, EndDay, Time, EndTime, Title, Kind, Note, Owner, SharedWith, TemplateID, Pending FROM Meetings
                                  WHERE COALESCE(EndDay, Day) >= ? AND COALESCE(Skipped, 0) = 0 ORDER BY Day");
            $ms->execute([church_today('-60 days')]);
            foreach ($ms->fetchAll(PDO::FETCH_ASSOC) as $m) {
                if (!aclMeetingVisible($m, (int)$userId, $feedChoirs, $feedStaff, $feedMaint)) continue;
                $day = substr((string)$m['Day'], 0, 10);
                // Events (seit 30.09.2026) auch mehrtägig: EndDay; Endzeit statt fester Stunde
                $endDay = substr((string)($m['EndDay'] ?? ''), 0, 10);
                if ($endDay <= $day) $endDay = $day;
                $time = substr((string)($m['Time'] ?? ''), 0, 5);
                $endTime = substr((string)($m['EndTime'] ?? ''), 0, 5);
                $uid = "meeting-{$m['id']}@" . ($_SERVER['HTTP_HOST'] ?? 'church-management.com');
                $hasTime = preg_match('/^\d{2}:\d{2}$/', $time);
                $hasEnd = preg_match('/^\d{2}:\d{2}$/', $endTime);
                if ($hasTime && ($endDay === $day || $hasEnd)) {
                    $ev = buildEvent($uid, $day, $time . ':00', 1, (string)$m['Title'], (string)($m['Note'] ?? ''), '');
                    if ($hasEnd) $ev['dtend'] = formatICalDateTime($endDay, $endTime . ':00');
                } else {
                    $ev = ['uid' => $uid,
                           'dtstart' => str_replace('-', '', $day), 'dtend' => str_replace('-', '', $endDay),
                           'summary' => (string)$m['Title'], 'description' => (string)($m['Note'] ?? ''), 'location' => '', 'allday' => true];
                }
                // Pending (21.10.2026): wie ein vorläufiger Dienst — „Tentative:", STATUS:TENTATIVE
                if (!empty($m['Pending'])) $ev = feedTentative($ev, ['Status' => 'ghost']);
                $events[] = $ev;
            }
        } catch (Exception $e) {
            // Ohne Meetings weiter
        }
    }

    // Vorsinge-/Einsing-Termine aus Auditions (seit 30.09.2026) — Bewerberdaten, daher nur für Admins
    // und den Music Director (AppConfig contact_music_director). 30 Minuten je Termin.
    if ($userId) {
        try {
            $mdId = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: 0);
            if ((int)($currentUser['Admin'] ?? 0) === 1 || $mdId === (int)$userId) {
                $au = $pdo->prepare("SELECT a.id, a.FirstName, a.LastName, a.Email, a.Phone, a.VoicePart, a.Track, a.AuditionAt, c.Name AS ChoirName
                                       FROM Applicants a LEFT JOIN Choirs c ON c.id = a.ChoirID
                                      WHERE a.Archived = 0 AND a.IsTest = 0 AND a.AuditionAt IS NOT NULL AND a.AuditionAt >= ? ORDER BY a.AuditionAt");
                $au->execute([church_today('-60 days')]);
                foreach ($au->fetchAll(PDO::FETCH_ASSOC) as $a) {
                    $choir = $a['Track'] === 'choir';
                    $name = trim($a['FirstName'] . ' ' . $a['LastName']) ?: 'Applicant';
                    $what = $choir ? ($a['ChoirName'] ?: 'Choir') : 'Section Leader';
                    // Keine Kontaktdaten der Bewerber im Abo-Feed: die URL liegt bei Google/Apple/Outlook
                    // und das Token läuft nicht ab (Sicherheitsaudit M-7, 18.10.2026).
                    $desc = implode("\n", array_filter([
                        $what . ($a['VoicePart'] ? ' · ' . $a['VoicePart'] : ''),
                        'Contact details: Auditions in the app',
                    ]));
                    $events[] = buildEvent("audition-{$a['id']}@" . ($_SERVER['HTTP_HOST'] ?? 'church-management.com'),
                        substr($a['AuditionAt'], 0, 10), substr($a['AuditionAt'], 11, 5) . ':00', 0.5,
                        ($choir ? '🎤 Voice check: ' : '🎤 Audition: ') . $name . " ($what)", $desc, '');
                }
            }
        } catch (Exception $e) {
            // Ohne Auditions weiter
        }
    }

    // Termine externer Konzerte (Concerts → Rentals, seit 09.10.2026) — nur Admins/Staff: die Kirche ist dann belegt.
    // Die Aufführung, die als Dienst in Services steht (Concerts.DiensteID), ist oben schon drin.
    if ($allConcerts) try {
        $cd = $pdo->prepare("SELECT x.id, x.Kind, x.Day, x.StartTime, x.EndTime, x.Note, c.Title, c.Facility, o.Name AS OrgName
                               FROM ConcertDates x JOIN Concerts c ON c.id = x.ConcertID JOIN ConcertOrganizations o ON o.id = c.OrganizationID
                               LEFT JOIN Dienste d ON d.id = c.DiensteID
                              WHERE c.Archived = 0 AND c.Status <> 'cancelled' AND x.Day >= ?
                                AND NOT (x.Kind = 'performance' AND d.id IS NOT NULL AND x.Day = d.Datum) ORDER BY x.Day, x.StartTime");
        $cd->execute([church_today('-60 days')]);
        foreach ($cd->fetchAll(PDO::FETCH_ASSOC) as $x) {
            $hours = 2;
            if ($x['EndTime']) { $diff = wallMinutesBetween((string)$x['StartTime'], (string)$x['EndTime']) / 60; if ($diff > 0) $hours = $diff; }
            $what = $x['Kind'] === 'performance' ? '🎼 Concert: ' . $x['Title'] . ' (' . $x['OrgName'] . ')'
                  : '🎼 ' . $x['OrgName'] . ': ' . ($x['Kind'] === 'setup' ? 'set-up' : 'rehearsal') . ' — ' . $x['Title'];
            $desc = implode("\n", array_filter([(string)$x['Facility'], (string)$x['Note'], 'Details: Concerts → Rentals in the app']));
            $events[] = buildEvent("concert-{$x['id']}@" . ($_SERVER['HTTP_HOST'] ?? 'church-management.com'),
                $x['Day'], substr((string)$x['StartTime'], 0, 5) . ':00', $hours, $what, $desc, (string)$x['Facility']);
        }
    } catch (Exception $e) {
        // Ohne Konzerte weiter
    }

    // Eigene Orgelkonzerte (Concerts → Our series, seit 12.10.2026) — bestätigte Termine, nur Admins/Staff.
    // Nur Recitals ohne Dienst (Bestand von vor dem 18.10.2026): mit Dienst steht der Dienst oben.
    if ($allConcerts) try {
        $rc = $pdo->prepare("SELECT r.id, r.Day, r.StartTime, r.Title, o.FirstName, o.LastName,
                                    (SELECT GROUP_CONCAT(TRIM(CONCAT(po.FirstName, ' ', po.LastName)) ORDER BY p.SortOrder, p.id SEPARATOR ' & ')
                                       FROM RecitalPerformers p JOIN RecitalOrganists po ON po.id = p.OrganistID WHERE p.RecitalID = r.id) AS PerformerNames
                               FROM Recitals r LEFT JOIN RecitalOrganists o ON o.id = r.OrganistID
                              WHERE r.Archived = 0 AND r.DiensteID IS NULL AND r.Status IN ('confirmed', 'contracted', 'done') AND r.Day >= ? ORDER BY r.Day, r.StartTime");
        $rc->execute([church_today('-60 days')]);
        foreach ($rc->fetchAll(PDO::FETCH_ASSOC) as $x) {
            $who = implode(' & ', array_filter([trim($x['FirstName'] . ' ' . $x['LastName']), (string)$x['PerformerNames']]));
            $events[] = buildEvent("recital-{$x['id']}@" . ($_SERVER['HTTP_HOST'] ?? 'church-management.com'),
                $x['Day'], $x['StartTime'] ? substr((string)$x['StartTime'], 0, 5) . ':00' : '19:00:00', 1.5,
                '🎹 ' . ($x['Title'] ?: 'Organ Recital') . ($who ? ': ' . $who : ''), 'Details: Concerts → Our series in the app', '');
        }
    } catch (Exception $e) {
        // Ohne Recitals weiter
    }

    // Geburtstage der Mitglieder der Chöre, die man leitet (ChoirStaff): jaehrlich wiederkehrender
    // Tagestermin. Regel und Abfrage in api/birthdays-lib.php (auch Services zeigt sie, api/birthdays.php).
    if ($staffChoirs) {
        try {
            require_once __DIR__ . '/birthdays-lib.php';
            $host = preg_replace('/[^a-z0-9.-]/i', '', $_SERVER['HTTP_HOST'] ?? 'church-management.com');
            $lastYear = (int)substr(church_today(), 0, 4) - 1;
            foreach (churchChoirBirthdays($pdo, array_keys($staffChoirs)) as $b) {
                $start = str_replace('-', '', birthdayDayInYear($b['md'], $lastYear));
                $rrule = $b['md'] === '02-29' ? 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1' : 'FREQ=YEARLY';
                $events[] = [
                    'uid' => "birthday-{$b['id']}@{$host}",
                    'dtstart' => $start,
                    'dtend' => $start,
                    'summary' => '🎂 ' . $b['name'],
                    'description' => 'Birthday' . ($b['choirs'] ? ' · ' . $b['choirs'] : ''),
                    'location' => '',
                    'allday' => true,
                    'rrule' => $rrule,
                ];
            }
        } catch (Exception $e) {
            // Ohne Geburtstage weiter
        }
    }

    // Output iCal
    echo generateICal($events, $userName);

} catch (Exception $e) {
    http_response_code(500);
    die('Internal server error');
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function String($val) {
    return strval($val ?? '');
}

/**
 * Holt Tabellen-Daten direkt aus MariaDB (via SqlClient).
 * `$shareLinks` wird ignoriert (Legacy-Parameter), bleibt für Signatur-Kompat.
 */
function fetchViaShareLink($shareLinks, $table, SqlClient $sql) {
    return $sql->getAllRecords($table);
}

/** Vorläufiger Dienst (Status 'ghost', z. B. ein Recital „In planning"): „Tentative:" vor den Titel, STATUS:TENTATIVE. */
function feedTentative(array $ev, array $s): array {
    if (strtolower(trim((string)($s['Status'] ?? ''))) !== 'ghost') return $ev;
    $ev['summary'] = 'Tentative: ' . $ev['summary'];
    $ev['tentative'] = true;
    return $ev;
}

function buildEventTitle($typCode, $feast, $s) {
    if ($feast) {
        $typePrefix = getTypePrefix($typCode);
        // „Wedding - Wedding" vermeiden: Präfix nur, wenn der Anlass ihn nicht schon enthält
        if ($typePrefix && stripos($feast, $typePrefix) !== false) return $feast;
        return $typePrefix ? "$typePrefix - $feast" : $feast;
    }

    switch ($typCode) {
        case 1: return 'Sunday Mass';
        case 2: return 'Saturday Mass';
        case 3: return 'Weekday Mass';
        case 4: return 'Extra Service';
        case 5: return 'Choir Rehearsal';
        case 6: return 'Section Leader Rehearsal';
        case 7: return 'Funeral';
        case 8: return 'Wedding';
        case 9: return 'Concert';
        case 10: return 'School Mass';
        default: return 'Service';
    }
}

function getTypePrefix($typCode) {
    switch ($typCode) {
        case 1: return 'Sunday Mass';
        case 2: return 'Saturday Mass';
        case 3: return 'Weekday Mass';
        case 7: return 'Funeral';
        case 8: return 'Wedding';
        case 9: return 'Concert';
        default: return '';
    }
}

function buildEvent($uid, $date, $time, $durationHours, $summary, $description, $location) {
    // Wanduhrzeit der Pfarrei (DTSTART;TZID=…): Ende im UTC-Rahmen rechnen, damit eine späte Messe
    // nach Mitternacht am nächsten Tag endet statt vor ihrem Beginn. Ohne brauchbare Zeit: ganztägig.
    $durationMinutes = intval($durationHours * 60);
    $start = wallAt((string)$date, (string)$time);
    if (!$start) {
        $d = str_replace('-', '', substr((string)$date, 0, 10));
        return ['uid' => $uid, 'dtstart' => $d, 'dtend' => $d, 'summary' => $summary, 'description' => $description,
                'location' => $location, 'allday' => true];
    }
    $dtStart = $start->format('Ymd\THis');
    $dtEnd = $start->modify("+$durationMinutes minutes")->format('Ymd\THis');

    return [
        'uid' => $uid,
        'dtstart' => $dtStart,
        'dtend' => $dtEnd,
        'summary' => $summary,
        'description' => $description,
        'location' => $location,
    ];
}

function formatICalDateTime($date, $time) {
    // Format: YYYYMMDDTHHMMSS
    $d = str_replace('-', '', $date);
    $t = str_replace(':', '', $time);
    if (strlen($t) === 4) $t .= '00';
    return $d . 'T' . $t;
}

/** Tag + Uhrzeit als Wanduhrzeit im UTC-Rahmen (keine Zeitumstellung), null ohne gültigen Tag/Zeit. */
function wallAt(string $date, string $time): ?DateTimeImmutable {
    if (!church_parse_day($date) || !preg_match('/^(\d{1,2}):(\d{2})/', $time, $m) || (int)$m[1] > 23 || (int)$m[2] > 59) return null;
    return new DateTimeImmutable(sprintf('%s %02d:%02d:00', substr($date, 0, 10), (int)$m[1], (int)$m[2]), new DateTimeZone('UTC'));
}

/** Tag + Uhrzeit um $minutes verschoben → [Tag, 'HH:MM'] (über Mitternacht in den Nachbartag). */
function wallShift(string $date, string $time, int $minutes): array {
    $at = wallAt($date, $time);
    if (!$at) return [$date, subtractMinutes($time, -$minutes)];
    $at = $at->modify(($minutes >= 0 ? '+' : '') . $minutes . ' minutes');
    return [$at->format('Y-m-d'), $at->format('H:i')];
}

/** Minuten von $from bis $to ('HH:MM'); über Mitternacht weitergezählt. */
function wallMinutesBetween(string $from, string $to): int {
    $a = wallAt('2000-01-01', $from); $b = wallAt('2000-01-01', $to);
    if (!$a || !$b) return 0;
    $diff = (int)(($b->getTimestamp() - $a->getTimestamp()) / 60);
    return $diff < 0 ? $diff + 1440 : $diff;
}

function addMinutesToTime($time, $minutes) {
    $parts = explode(':', $time);
    $h = intval($parts[0] ?? 0);
    $m = intval($parts[1] ?? 0);
    $totalMinutes = $h * 60 + $m + $minutes;
    $newH = intval($totalMinutes / 60) % 24;
    $newM = $totalMinutes % 60;
    return sprintf('%02d:%02d', $newH, $newM);
}

function subtractMinutes($time, $minutes) {
    $parts = explode(':', $time);
    $h = intval($parts[0] ?? 0);
    $m = intval($parts[1] ?? 0);
    $totalMinutes = $h * 60 + $m - $minutes;
    if ($totalMinutes < 0) $totalMinutes += 1440;
    $newH = intval($totalMinutes / 60) % 24;
    $newM = $totalMinutes % 60;
    return sprintf('%02d:%02d', $newH, $newM);
}

function calculateDurationBetween($startTime, $endTime) {
    $s = explode(':', $startTime);
    $e = explode(':', $endTime);
    $startMin = intval($s[0]) * 60 + intval($s[1] ?? 0);
    $endMin = intval($e[0]) * 60 + intval($e[1] ?? 0);
    $diff = $endMin - $startMin;
    if ($diff <= 0) $diff = 30; // fallback 30 min
    return $diff / 60;
}

function escapeICalText($text) {
    $text = str_replace('\\', '\\\\', $text);
    $text = str_replace("\n", '\\n', $text);
    $text = str_replace("\r", '', $text);
    $text = str_replace(';', '\\;', $text);
    $text = str_replace(',', '\\,', $text);
    return $text;
}

function foldICalLine($line) {
    // RFC 5545: Lines should not exceed 75 octets
    $result = '';
    $len = strlen($line);
    $pos = 0;
    while ($pos < $len) {
        if ($pos === 0) {
            $chunk = substr($line, $pos, 75);
            $pos += 75;
        } else {
            $chunk = ' ' . substr($line, $pos, 74);
            $pos += 74;
        }
        $result .= $chunk;
        if ($pos < $len) $result .= "\r\n";
    }
    return $result;
}

function generateICal($events, $calendarName) {
    $now = church_now()->setTimezone(new DateTimeZone('UTC'))->format('Ymd\THis\Z');
    $lines = [];
    $lines[] = 'BEGIN:VCALENDAR';
    $lines[] = 'VERSION:2.0';
    $lines[] = 'PRODID:-//' . church_identity()['short'] . '//Calendar Feed//EN';
    $lines[] = 'CALSCALE:GREGORIAN';
    $lines[] = 'METHOD:PUBLISH';
    $lines[] = 'X-WR-CALNAME:' . escapeICalText($calendarName ? church_identity()['short'] . " - $calendarName" : church_identity()['short'] . ' Services');
    // Zeitzone der Pfarrei (APP_TIMEZONE der Instanz; St. Ignatius America/Chicago, OLQA America/Los_Angeles).
    // Offsets/Kuerzel aus PHP berechnet; Umstellungsregeln = US (2. So. Maerz / 1. So. November).
    $tzId  = church_identity()['tz'];
    $yr    = (int)substr(church_today(), 0, 4);
    $win   = new DateTime("$yr-01-15 12:00", church_tz());
    $sum   = new DateTime("$yr-07-15 12:00", church_tz());
    $off   = fn(DateTime $d) => $d->format('O');
    $lines[] = 'X-WR-TIMEZONE:' . $tzId;
    $lines[] = 'REFRESH-INTERVAL;VALUE=DURATION:PT1H';

    $lines[] = 'BEGIN:VTIMEZONE';
    $lines[] = 'TZID:' . $tzId;
    $lines[] = 'BEGIN:STANDARD';
    $lines[] = 'DTSTART:19701101T020000';
    $lines[] = 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU';
    $lines[] = 'TZOFFSETFROM:' . $off($sum);
    $lines[] = 'TZOFFSETTO:' . $off($win);
    $lines[] = 'TZNAME:' . $win->format('T');
    $lines[] = 'END:STANDARD';
    $lines[] = 'BEGIN:DAYLIGHT';
    $lines[] = 'DTSTART:19700308T020000';
    $lines[] = 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU';
    $lines[] = 'TZOFFSETFROM:' . $off($win);
    $lines[] = 'TZOFFSETTO:' . $off($sum);
    $lines[] = 'TZNAME:' . $sum->format('T');
    $lines[] = 'END:DAYLIGHT';
    $lines[] = 'END:VTIMEZONE';

    foreach ($events as $event) {
        $lines[] = 'BEGIN:VEVENT';
        $lines[] = foldICalLine('UID:' . $event['uid']);
        $lines[] = 'DTSTAMP:' . $now;

        if (!empty($event['allday'])) {
            // All-day event: VALUE=DATE format, end date = next day (exclusive)
            $lines[] = 'DTSTART;VALUE=DATE:' . $event['dtstart'];
            $end = preg_replace('/^(\d{4})(\d{2})(\d{2}).*$/', '$1-$2-$3', (string)$event['dtend']);
            $nextDay = church_format_day(church_day_modify($end, '+1 day'), 'Ymd') ?: (string)$event['dtend'];
            $lines[] = 'DTEND;VALUE=DATE:' . $nextDay;
        } else {
            $lines[] = 'DTSTART;TZID=' . $tzId . ':' . $event['dtstart'];
            $lines[] = 'DTEND;TZID=' . $tzId . ':' . $event['dtend'];
        }

        if (!empty($event['rrule'])) $lines[] = 'RRULE:' . $event['rrule'];
        $lines[] = foldICalLine('SUMMARY:' . escapeICalText($event['summary']));
        if (!empty($event['description'])) {
            $lines[] = foldICalLine('DESCRIPTION:' . escapeICalText($event['description']));
        }
        if (!empty($event['location'])) {
            $lines[] = foldICalLine('LOCATION:' . escapeICalText($event['location']));
        }
        $lines[] = !empty($event['tentative']) ? 'STATUS:TENTATIVE' : 'STATUS:CONFIRMED';
        $lines[] = !empty($event['allday']) ? 'TRANSP:TRANSPARENT' : 'TRANSP:OPAQUE';
        $lines[] = 'END:VEVENT';
    }

    $lines[] = 'END:VCALENDAR';

    return implode("\r\n", $lines) . "\r\n";
}
