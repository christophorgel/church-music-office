<?php
/**
 * api/ensemble-lib.php — Besetzung mit Gage je Einsatz (seit 20.10.2026, Migration 201).
 *
 * Für Dienste mit zusätzlichen Musikern (TS_EXTRA_MUSICIAN_TYPES, z. B. Christ the King mit Brass): Plätze
 * (EnsembleSeats) mit Rolle/Instrument, Person (oder offen), Status (asked/confirmed/declined), Gage und Notiz.
 * Die Gage gilt nur für diesen Einsatz — kommt die Person wieder, schlägt das Fenster die letzte Gage vor.
 *
 * Wahrheit für „wer spielt" bleibt ServiceMusicians (Dashboard, Kalender, App, Sitzplan, Anwesenheit):
 * jeder zugesagte Platz mit Person steht dort, alles andere nicht (ensSave gleicht ab). Bezahlt wird wie bisher
 * über „Confirm" → Timesheet-Zeile bzw. Check Request (Zahlweg 'ap') — mit der Gage des Platzes als Satz
 * (tsAutoLines Teil 2c, ctx['fees']). Wer eine Gage bekommt und noch keinen Zahlungsweg hat, bekommt 'ap'.
 *
 * Vorlagen (z. B. „Brass Christ the King"): AppConfig ensemble_templates = [{name, roles:[…]}].
 * Gagen sind nicht für alle lesbar: EnsembleSeats steht nicht in table-acl (db-proxy: kein Zugriff).
 */
require_once __DIR__ . '/timesheets-lib.php';

const ENS_STATUSES = ['asked', 'confirmed', 'declined'];
// Zwei Bereiche im Fenster (Migration 202): Sänger und Instrumentalisten
const ENS_SECTIONS = ['vocal', 'instrumental'];

/** Bereich aus der Rolle raten: Stimmlage/Kantor → vocal, sonst instrumental ('Bass' allein = Sänger, 'Double Bass' nicht). */
function ensGuessSection(string $role, ?int $voiceId = null, string $instruments = ''): string {
    $r = mb_strtolower(trim($role));
    if ($r !== '') return preg_match('/^(soprano|mezzo|alto|tenor|baritone|bass(\s*\d)?$|cantor|soloist|singer)/', $r) ? 'vocal' : 'instrumental';
    return $voiceId && trim($instruments) === '' ? 'vocal' : 'instrumental';
}
const ENS_MAX_SEATS = 40;

function ensService(PDO $pdo, int $sid): array {
    $q = $pdo->prepare("SELECT id, Datum, Uhrzeit, Feast, Auswahl FROM Dienste WHERE id = ?");
    $q->execute([$sid]);
    $d = $q->fetch(PDO::FETCH_ASSOC) ?: tsFail('Service not found.', 404);
    if (!tsAllowsExtraMusicians((int)$d['Auswahl'])) tsFail('Additional musicians only for Masses, choir rehearsals, weddings and funerals.', 400);
    return $d;
}

/** Eingetragene Zusatzmusiker ohne Platz (alter Weg „Add person") als zugesagte Plätze übernehmen. */
function ensImportExtras(PDO $pdo, int $sid, string $login): void {
    $q = $pdo->prepare("SELECT m.BenutzerID, m.Role, b.VoiceID, b.Instruments FROM ServiceMusicians m LEFT JOIN Benutzer b ON b.id = m.BenutzerID
                        WHERE m.DiensteID = ? AND NOT EXISTS (SELECT 1 FROM EnsembleSeats s WHERE s.DiensteID = m.DiensteID AND s.BenutzerID = m.BenutzerID)
                        ORDER BY m.id");
    $q->execute([$sid]);
    $rows = $q->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) return;
    $max = $pdo->prepare("SELECT COALESCE(MAX(SortOrder), 0) FROM EnsembleSeats WHERE DiensteID = ?");
    $max->execute([$sid]);
    $n = (int)$max->fetchColumn();
    $ins = $pdo->prepare("INSERT INTO EnsembleSeats (DiensteID, SortOrder, Section, Role, BenutzerID, Status, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'confirmed', NOW(), ?)");
    foreach ($rows as $r) $ins->execute([$sid, ++$n, ensGuessSection((string)$r['Role'], $r['VoiceID'] !== null ? (int)$r['VoiceID'] : null, (string)($r['Instruments'] ?? '')),
                                         (string)$r['Role'], (int)$r['BenutzerID'], $login]);
}

/** Letzte Gage je Person (jüngster Einsatz mit Gage) → [uid => ['fee', 'date', 'role']]. */
function ensLastFees(PDO $pdo, ?int $exceptService = null): array {
    $q = $pdo->prepare("SELECT s.BenutzerID, s.Fee, s.Role, d.Datum FROM EnsembleSeats s JOIN Dienste d ON d.id = s.DiensteID
                        WHERE s.BenutzerID IS NOT NULL AND s.Fee IS NOT NULL AND s.Status <> 'declined' AND s.DiensteID <> ?
                        ORDER BY d.Datum DESC, s.id DESC");
    $q->execute([(int)$exceptService]);
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[(int)$r['BenutzerID']] ??= ['fee' => (float)$r['Fee'], 'date' => substr((string)$r['Datum'], 0, 10), 'role' => (string)$r['Role']];
    }
    return $out;
}

function ensTemplates(PDO $pdo): array {
    $q = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'ensemble_templates' ORDER BY id DESC LIMIT 1");
    $q->execute();
    $t = json_decode((string)$q->fetchColumn(), true);
    // roles: [{role, section}] — ältere Vorlagen nur mit Namen → Bereich raten
    $out = [];
    foreach (is_array($t) ? $t : [] as $x) {
        if (!is_array($x) || empty($x['name'])) continue;
        $roles = [];
        foreach ((array)($x['roles'] ?? []) as $r) {
            $role = mb_substr(trim((string)(is_array($r) ? ($r['role'] ?? '') : $r)), 0, 60);
            if ($role === '') continue;
            $sec = is_array($r) && in_array($r['section'] ?? '', ENS_SECTIONS, true) ? $r['section'] : ensGuessSection($role);
            $roles[] = ['role' => $role, 'section' => $sec];
        }
        if ($roles) $out[] = ['name' => (string)$x['name'], 'roles' => $roles];
    }
    return $out;
}

function ensSaveTemplates(PDO $pdo, array $list): array {
    $json = json_encode(array_values($list), JSON_UNESCAPED_UNICODE);
    $q = $pdo->prepare("SELECT id FROM AppConfig WHERE `Key` = 'ensemble_templates' LIMIT 1");
    $q->execute();
    if ($id = $q->fetchColumn()) $pdo->prepare("UPDATE AppConfig SET `Value` = ? WHERE id = ?")->execute([$json, $id]);
    else $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`) VALUES ('ensemble_templates', ?)")->execute([$json]);
    return ensTemplates($pdo);
}

/**
 * Fester Satz je Person mit Timesheet für diesen Dienst, wie tsAutoLines Teil 2c ihn nimmt:
 * Messe/Probe → Rolle „ensemble", Hochzeit/Beerdigung → wedding/funeral; Code aus dem Profil, sonst Standard.
 * → [uid => '$90' | '$40/h' | 'not paid' (Exempt bei Messen)]. Nur Anzeige im Gage-Feld (25.10.2026).
 */
function ensProfileRates(PDO $pdo, array $d, array $uids): array {
    $uids = array_values(array_unique(array_filter(array_map('intval', $uids))));
    if (!$uids) return [];
    $q = $pdo->prepare("SELECT * FROM PayrollProfiles WHERE BenutzerID IN (" . implode(',', array_fill(0, count($uids), '?')) . ")");
    $q->execute($uids);
    $codes = tsCodes($pdo);
    $cfg = tsConfig($pdo);
    $mass = tsIsMassType((int)$d['Auswahl']);
    $role = $mass ? 'ensemble' : tsDutyRole($d + ['NotResponsible' => 0, 'WithChoir' => 0], 'cantor');
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $p) {
        $m = TS_METHODS[$p['PayMethod']] ?? null;
        if (!$m || $m['kind'] !== 'timesheet' || !$role) continue;
        $uid = (int)$p['BenutzerID'];
        if ($mass && $m['extrasOnly']) { $out[$uid] = 'not paid'; continue; }
        $code = tsRoleCode($role);
        if (!isset($codes[$code]) || !tsCodeOwnedBy($codes[$code], $uid)) $code = 'Default';
        [$rate, $type] = tsResolveRate($codes, $p, $code);
        if ($rate === null) continue;
        $out[$uid] = '$' . rtrim(rtrim(number_format($rate, 2, '.', ','), '0'), '.') . ($type === 'hour' ? '/h' : '');
    }
    return $out;
}

/** Alles fürs Fenster „Ensemble & fees". */
/** $leader = Gruppenleiter (seit 25.10.2026): ohne Gagen, letzte Gagen und Vorlagen. */
function ensData(PDO $pdo, int $sid, string $login, bool $leader = false): array {
    $d = ensService($pdo, $sid);
    ensImportExtras($pdo, $sid, $login);
    $q = $pdo->prepare("SELECT s.id, s.Section, s.Role, s.BenutzerID, s.Status, s.Fee, s.Note, b.Vorname, b.Nachname, pp.PayMethod
                        FROM EnsembleSeats s LEFT JOIN Benutzer b ON b.id = s.BenutzerID LEFT JOIN PayrollProfiles pp ON pp.BenutzerID = s.BenutzerID
                        WHERE s.DiensteID = ? ORDER BY s.SortOrder, s.id");
    $q->execute([$sid]);
    $seats = array_map(fn($r) => [
        'id' => (int)$r['id'], 'section' => (string)$r['Section'], 'role' => (string)$r['Role'], 'userId' => $r['BenutzerID'] !== null ? (int)$r['BenutzerID'] : null,
        'name' => trim(($r['Vorname'] ?? '') . ' ' . ($r['Nachname'] ?? '')), 'status' => (string)$r['Status'],
        'fee' => $r['Fee'] !== null ? (float)$r['Fee'] : null, 'note' => (string)($r['Note'] ?? ''), 'payMethod' => (string)($r['PayMethod'] ?? ''),
    ], $q->fetchAll(PDO::FETCH_ASSOC));
    // Auswahl wie im Anwesenheitsfenster (Instrument-Vorschlag), dazu Zahlungsweg und letzte Gage
    $att = tsAttendanceFor($pdo, $sid);
    $last = ensLastFees($pdo, $sid);
    $methods = $pdo->query("SELECT BenutzerID, PayMethod FROM PayrollProfiles")->fetchAll(PDO::FETCH_KEY_PAIR);
    $cands = array_map(fn($c) => $c + ['payMethod' => (string)($methods[$c['id']] ?? ''), 'last' => $last[$c['id']] ?? null], $att['musicianCandidates'] ?? []);
    // Instrumente auch aus früheren Ensemble-Plätzen (wer schon „Trumpet 1“ gespielt hat, spielt Trompete)
    require_once __DIR__ . '/instruments-lib.php';
    $played = [];
    foreach ($pdo->query("SELECT DISTINCT BenutzerID, Role FROM EnsembleSeats WHERE BenutzerID IS NOT NULL AND Status <> 'declined' AND COALESCE(Role, '') <> ''") as $r)
        foreach (instrumentsFromText((string)$r['Role']) as $i) $played[(int)$r['BenutzerID']][] = $i;
    foreach ($cands as &$c) $c['plays'] = array_values(array_unique(array_merge($c['plays'] ?? [], $played[$c['id']] ?? [])));
    unset($c);
    if ($leader) {
        $seats = array_map(fn($s) => ['fee' => null] + $s, $seats);
        foreach ($seats as &$s) $s['fee'] = null;
        unset($s);
        $cands = array_map(fn($c) => ['last' => null] + $c, $cands);
        foreach ($cands as &$c) $c['last'] = null;
        unset($c);
    }
    return ['service' => ['id' => (int)$d['id'], 'date' => substr((string)$d['Datum'], 0, 10), 'time' => substr((string)$d['Uhrzeit'], 0, 5), 'title' => (string)($d['Feast'] ?? '')],
            'seats' => $seats, 'candidates' => $cands, 'templates' => $leader ? [] : ensTemplates($pdo), 'leader' => $leader, 'methods' => array_map(fn($m) => $m['label'], TS_METHODS),
            // Zahlungswege mit festem Satz (Timesheet): dort keine Gage je Einsatz (25.10.2026)
            'rateMethods' => array_keys(array_filter(TS_METHODS, fn($m) => ($m['kind'] ?? '') === 'timesheet')),
            'profileRates' => (object)ensProfileRates($pdo, $d, [...array_column($seats, 'userId'), ...array_column($cands, 'id')]),
            'confirmedAt' => $att['confirmedAt'] ?? null];
}

/**
 * Besetzung speichern (ersetzt alle Plätze des Dienstes). seats: [{role, userId|null, status, fee|null, note}].
 * Gleicht ServiceMusicians ab, legt für neue bezahlte Personen ohne Zahlungsweg 'ap' an und füllt den
 * offenen Abrechnungszeitraum neu (Gage auf dem Zettel/Check Request, sobald „Confirm" sie abhakt).
 */
function ensSave(PDO $pdo, int $sid, array $seats, string $login, bool $leader = false): array {
    $d = ensService($pdo, $sid);
    // Gruppenleiter sieht keine Gagen: bisherige Gage je Person behalten, neue Plätze ohne Gage (= Standardsatz)
    $keepFee = [];
    if ($leader) {
        $q = $pdo->prepare("SELECT BenutzerID, Fee FROM EnsembleSeats WHERE DiensteID = ? AND BenutzerID IS NOT NULL");
        $q->execute([$sid]);
        $keepFee = $q->fetchAll(PDO::FETCH_KEY_PAIR);
        foreach ($seats as &$s) if (is_array($s)) $s['fee'] = $keepFee[(int)($s['userId'] ?? 0)] ?? null;
        unset($s);
    }
    if (count($seats) > ENS_MAX_SEATS) tsFail('Too many seats.');
    $chk = $pdo->prepare("SELECT 1 FROM Benutzer WHERE id = ? AND Aktiv = 1");
    $clean = []; $seen = [];
    foreach ($seats as $s) {
        if (!is_array($s)) continue;
        $role = mb_substr(trim((string)($s['role'] ?? '')), 0, 60);
        $uid = (int)($s['userId'] ?? 0) ?: null;
        if ($role === '' && !$uid) continue;
        if ($uid) {
            $chk->execute([$uid]);
            if (!$chk->fetchColumn()) tsFail('Person not found.', 404);
            if (isset($seen[$uid])) tsFail('The same person is in two seats.');
            $seen[$uid] = true;
        }
        $status = in_array($s['status'] ?? '', ENS_STATUSES, true) ? $s['status'] : 'asked';
        $fee = isset($s['fee']) && $s['fee'] !== '' && $s['fee'] !== null ? round((float)$s['fee'], 2) : null;
        if ($fee !== null && ($fee < 0 || $fee > 100000)) tsFail('Invalid fee.');
        $sec = in_array($s['section'] ?? '', ENS_SECTIONS, true) ? $s['section'] : ensGuessSection($role);
        $clean[] = [$role, $uid, $uid ? $status : 'asked', $fee, mb_substr(trim((string)($s['note'] ?? '')), 0, 255) ?: null, $sec];
    }
    $before = $pdo->prepare("SELECT BenutzerID FROM ServiceMusicians WHERE DiensteID = ?");
    $before->execute([$sid]);
    $affected = array_map('intval', $before->fetchAll(PDO::FETCH_COLUMN));

    $pdo->beginTransaction();
    try {
        $pdo->prepare("DELETE FROM EnsembleSeats WHERE DiensteID = ?")->execute([$sid]);
        $ins = $pdo->prepare("INSERT INTO EnsembleSeats (DiensteID, SortOrder, Role, BenutzerID, Status, Fee, Note, Section, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)");
        // Sänger zuerst, dann Instrumentalisten (Reihenfolge innerhalb bleibt)
        usort($clean, fn($a, $b) => array_search($a[5], ENS_SECTIONS, true) <=> array_search($b[5], ENS_SECTIONS, true));
        foreach ($clean as $i => $c) $ins->execute([$sid, $i + 1, ...$c, $login]);
        // ServiceMusicians = zugesagte Plätze mit Person
        $playing = [];
        foreach ($clean as [$role, $uid, $status]) if ($uid && $status === 'confirmed') $playing[$uid] = $role;
        foreach ($affected as $uid) if (!isset($playing[$uid])) {
            $pdo->prepare("DELETE FROM ServiceMusicians WHERE DiensteID = ? AND BenutzerID = ?")->execute([$sid, $uid]);
            $pdo->prepare("DELETE FROM ServiceAttendance WHERE DiensteID = ? AND BenutzerID = ? AND PayRole IS NULL")->execute([$sid, $uid]);
        }
        $up = $pdo->prepare("INSERT INTO ServiceMusicians (DiensteID, BenutzerID, Role, created_at, created_by) VALUES (?, ?, ?, NOW(), ?)
                             ON DUPLICATE KEY UPDATE Role = VALUES(Role)");
        foreach ($playing as $uid => $role) $up->execute([$sid, $uid, $role, $login]);
        // Gage, aber kein Zahlungsweg → Check Request (AP), wie die anderen freien Musiker
        $prof = $pdo->prepare("INSERT IGNORE INTO PayrollProfiles (BenutzerID, PayMethod, Notes, created_at, modified_at, modified_by) VALUES (?, 'ap', ?, NOW(), NOW(), ?)");
        foreach ($clean as [$role, $uid, $status, $fee]) if ($uid && $fee > 0) $prof->execute([$uid, 'Added from Ensemble & fees', mb_substr($login, 0, 64)]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("ensemble $sid saved by $login: " . count($clean) . ' seats');
    // Offenen Zeitraum neu füllen (vorher und jetzt Beteiligte)
    try {
        $cfg = tsConfig($pdo);
        $period = tsPeriodFor($pdo, $cfg, substr((string)$d['Datum'], 0, 10));
        foreach (array_unique(array_merge($affected, array_keys($seen))) as $uid) tsEnsurePeriod($pdo, $cfg, $period, (int)$uid);
    } catch (Throwable $e) { tsLog("ensemble $sid ensure: " . $e->getMessage()); }
    return ensData($pdo, $sid, $login, $leader);
}

/** Neue Person (freier Musiker) aus dem Fenster anlegen: aktiv, ohne Rechte, mit Instrument. */
function ensNewPerson(PDO $pdo, array $in, string $login): array {
    $first = mb_substr(trim((string)($in['first'] ?? '')), 0, 100);
    $last = mb_substr(trim((string)($in['last'] ?? '')), 0, 100);
    if ($first === '' || $last === '') tsFail('First and last name are required.');
    $email = trim((string)($in['email'] ?? ''));
    if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) tsFail('Invalid email address.');
    if ($email !== '') {
        $q = $pdo->prepare("SELECT id, Vorname, Nachname FROM Benutzer WHERE LOWER(Email) = LOWER(?) LIMIT 1");
        $q->execute([$email]);
        if ($r = $q->fetch(PDO::FETCH_ASSOC)) tsFail('This email already belongs to ' . trim($r['Vorname'] . ' ' . $r['Nachname']) . ' — search for them instead.', 409);
    }
    $instr = mb_substr(trim((string)($in['instrument'] ?? '')), 0, 255);
    $pdo->prepare("INSERT INTO Benutzer (Vorname, Nachname, Email, Phone, Address, Instruments, Aktiv, created_at, created_by, modified_by) VALUES (?, ?, ?, ?, ?, ?, 1, NOW(), ?, ?)")
        ->execute([$first, $last, $email ?: null, mb_substr(trim((string)($in['phone'] ?? '')), 0, 60) ?: null,
                   mb_substr(trim((string)($in['address'] ?? '')), 0, 500) ?: null, $instr ?: null, mb_substr($login, 0, 64), mb_substr($login, 0, 64)]);
    $id = (int)$pdo->lastInsertId();
    tsLog("ensemble: new musician #$id $first $last by $login");
    return ['id' => $id, 'name' => "$first $last", 'instrument' => $instr, 'musician' => true, 'notes' => $instr, 'payMethod' => '', 'last' => null];
}

/** Kurzfassung fürs Anwesenheitsfenster: Plätze, Zusagen, Summe, Gage je Person (nur für den obersten Admin). */
function ensSummary(PDO $pdo, int $sid): array {
    $q = $pdo->prepare("SELECT BenutzerID, Status, Fee, Section FROM EnsembleSeats WHERE DiensteID = ?");
    $q->execute([$sid]);
    $out = ['seats' => 0, 'confirmed' => 0, 'asked' => 0, 'declined' => 0, 'open' => 0, 'total' => 0.0, 'fees' => [], 'vocal' => 0, 'instrumental' => 0];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out['seats']++;
        $out[$r['Section']]++;
        if ($r['BenutzerID'] === null) { $out['open']++; continue; }
        $out[$r['Status']] = ($out[$r['Status']] ?? 0) + 1;
        if ($r['Fee'] !== null && $r['Status'] !== 'declined') $out['total'] += (float)$r['Fee'];
        if ($r['Fee'] !== null) $out['fees'][(int)$r['BenutzerID']] = (float)$r['Fee'];
    }
    $out['fees'] = (object)$out['fees'];
    return $out;
}

/**
 * Druckliste „Guest singers & musicians" (18.11.2026): alle Zusatzsänger, Musiker (EnsembleSeats) und
 * Aushilfen (ServiceAttendance mit PayRole) eines Dienstes, mit Zahlweg und W-9-Stand.
 * Abgesagte Plätze fehlen, offene Plätze stehen als „open seat" drin.
 */
function ensPrintRows(PDO $pdo, int $sid): array {
    $rows = [];
    $q = $pdo->prepare("SELECT s.Section, s.Role, s.Status, s.Fee, s.BenutzerID, b.Vorname, b.Nachname, b.Phone, b.W9OnFile, pp.PayMethod,
                               (SELECT COUNT(*) FROM W9Documents w WHERE w.BenutzerID = s.BenutzerID) AS W9Stored
                        FROM EnsembleSeats s LEFT JOIN Benutzer b ON b.id = s.BenutzerID LEFT JOIN PayrollProfiles pp ON pp.BenutzerID = s.BenutzerID
                        WHERE s.DiensteID = ? AND COALESCE(s.Status, '') <> 'declined' ORDER BY s.Section DESC, s.SortOrder, s.id");
    $q->execute([$sid]);
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $rows[] = ensPrintRow($r, $r['Section'] === 'vocal' ? 'Guest singer' : 'Musician', (string)$r['Role'], (string)$r['Status']);
    }
    $a = $pdo->prepare("SELECT a.BenutzerID, a.PayRole, r.Vorname AS RVor, r.Nachname AS RNach, b.Vorname, b.Nachname, b.Phone, b.W9OnFile, pp.PayMethod,
                               (SELECT COUNT(*) FROM W9Documents w WHERE w.BenutzerID = a.BenutzerID) AS W9Stored
                        FROM ServiceAttendance a JOIN Benutzer b ON b.id = a.BenutzerID LEFT JOIN Benutzer r ON r.id = a.ReplacesID
                        LEFT JOIN PayrollProfiles pp ON pp.BenutzerID = a.BenutzerID
                        WHERE a.DiensteID = ? AND COALESCE(a.PayRole, '') <> '' ORDER BY b.Nachname, b.Vorname");
    $a->execute([$sid]);
    foreach ($a->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $for = trim(($r['RVor'] ?? '') . ' ' . ($r['RNach'] ?? ''));
        $rows[] = ensPrintRow($r, 'Substitute', $for !== '' ? "for $for" : '', 'confirmed');
    }
    return $rows;
}

function ensPrintRow(array $r, string $group, string $role, string $status): array {
    $uid = $r['BenutzerID'] !== null ? (int)$r['BenutzerID'] : null;
    $method = (string)($r['PayMethod'] ?? '');
    $fee = isset($r['Fee']) && $r['Fee'] !== null ? (float)$r['Fee'] : null;
    if ($method === 'ap' || ($method === '' && $fee > 0)) $basis = 'check';
    elseif ($method !== '') $basis = 'employee';
    else $basis = 'none';
    return [
        'group' => $group, 'role' => $role, 'status' => $status ?: 'confirmed',
        'name' => $uid ? trim(($r['Vorname'] ?? '') . ' ' . ($r['Nachname'] ?? '')) : '',
        'phone' => (string)($r['Phone'] ?? ''),
        'basis' => $basis,
        'methodLabel' => $method !== '' ? (TS_METHODS[$method]['label'] ?? $method) : ($basis === 'check' ? 'Check request (no pay profile yet)' : 'No pay profile'),
        'w9' => $uid ? (bool)$r['W9OnFile'] : false,
        'w9Stored' => $uid ? ((int)($r['W9Stored'] ?? 0) > 0) : false,
    ];
}
