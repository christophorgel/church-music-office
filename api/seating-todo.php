<?php
/**
 * api/seating-todo.php — Sitzpläne je Termin und die wöchentlichen Todos dazu (OLQA, 14.10.2026).
 *
 * Jede Woche (Mo–So) steht für den Music Director in der Liste „Weekly tasks" je Probe und Messe des Chors
 * ein Todo „Seating plan — …". Ein Klick öffnet den Sitzplan (#/Choir/<Chor>?seating=<DienstID>) und
 * legt den Plan für diesen Termin aus einem Standard-Layout an (modules/Choir/SeatingChart.js).
 * Ist der Plan angelegt, ist das Todo erledigt und die Assistenz (license_todo_user, Liste license_todo_list)
 * bekommt „Name cards — …", um die Namensschilder nach dem Plan zu legen.
 *
 *   GET  ?services=1&choir=ID  → { services:[{id,date,time,kind,label,short,absent:[BenutzerID]}] }  heute bis +4 Wochen
 *   GET  ?service=ID           → { service }  ein Termin (auch vergangen)
 *   GET  ?guests=DienstID      → { guests:[{id,first,last,voice,role,notes,source,replaces}] }  Zusatzmusiker/Substitutes des Termins:
 *                                ServiceMusicians (source 'musicians') und seit 11.11.2026 Vertretungen aus der Anwesenheit
 *                                (ServiceAttendance mit ReplacesID, source 'attendance', replaces = Name der vertretenen Person)
 *                                voices = {BenutzerID: Rolle} — Sänger-Rolle des Termins (EnsembleSeats vocal bzw. ServiceMusicians.Role,
 *                                z. B. „Tenor", „Soprano 1"); sie ersetzt im Sitzplan die Profil-Stimme, auch bei Chormitgliedern
 *                                instruments = [{id,first,last,role,status}] — Instrumentalisten des Termins (EnsembleSeats instrumental,
 *                                nicht abgesagt), eigene Gruppe im Sitzplan (19.12.2026)
 *   GET  ?tagGuests=DienstID&choir=ID → { guests:[{id,first,last,voice,date}] }  Gastsänger für die Namensschilder (18.11.2026):
 *                                alle Sänger mit Platz (EnsembleSeats vocal, nicht abgesagt), Zusatzsänger (ServiceMusicians mit Stimmrolle)
 *                                und Vertretungen aus der Anwesenheit — für alle Termine des Chors vom Termin bis zum folgenden
 *                                Sonntag (Mittwochsprobe + Sonntagsmesse = eine Woche). voice immer mit 1/2, wenn bekannt („Tenor 1").
 *   GET  ?pool=1               → { pool:[…] }  aktive Substitutes (IsSubstitute) zum Hinzufügen; eingetragen wird
 *                                über api/timesheets.php musician_save/musician_remove wie im Anwesenheits-Fenster
 *   POST { action:'sync' }                      → Wochen-Todos abgleichen (Todo-Liste beim Öffnen, nur Admins)
 *   POST { action:'created', choir, dienstId }  → Todo des Music Directors erledigt, Namensschild-Todo anlegen
 *   POST { action:'cards_pdf', choir, dienstId, files:[{fileName, pdf:<base64>}] }
 *        → Sitzplan- und Namensschild-PDF ans offene Todo „Name cards — …" (ersetzt die alten); kommen aus dem Sitzplan im Browser
 *   POST { action:'print', choir, layoutId, layoutName, dienstId?, fileName, pdf:<base64> }
 *        → Druckauftrag „Print seating plan — …" mit PDF-Anhang (todo-files) für die Assistenz; ein noch offener
 *          Auftrag desselben Layouts wird aktualisiert (neue PDF) statt doppelt angelegt. Kennung [seating-print:<Chor>:<Layout>]
 * Kennungen im Note-Feld: [seating:<Chor>:<DienstID>] und [seating-cards:<Chor>:<DienstID>].
 * AppConfig: seating_todo_choir (Chor, Standard „Church Choir"), seating_todo_list (wird angelegt).
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
$isAdmin = !empty($_SESSION['user']['permissions']['Admin']);
$email = mb_substr((string)($_SESSION['user']['email'] ?? 'system'), 0, 64);
$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/practice-lib.php';   // ppServiceKind
require_once __DIR__ . '/ws-notify.php';
$pdo = getDB();


/** Sänger-Rollen des Termins als Stimme: {BenutzerID => 'Tenor' | 'Soprano 1' …}. EnsembleSeats (vocal, nicht abgesagt)
 *  hat Vorrang, sonst ServiceMusicians.Role ($roles), sofern sie eine Stimmlage ist. */
function stServiceVoices(PDO $pdo, int $sid, array $roles): array {
    $isVoice = fn($r) => (bool)preg_match('/^(soprano|alto|tenor|baritone|bass)(\s*\d+)?$/i', trim((string)$r));
    $out = [];
    foreach ($roles as $uid => $role) if ($isVoice($role)) $out[(int)$uid] = trim($role);
    $q = $pdo->prepare("SELECT BenutzerID, Role FROM EnsembleSeats WHERE DiensteID = ? AND Section = 'vocal' AND BenutzerID IS NOT NULL
                        AND Status <> 'declined' ORDER BY SortOrder, id");
    $q->execute([$sid]);
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) if ($isVoice($r['Role'])) $out[(int)$r['BenutzerID']] = trim($r['Role']);
    return $out;
}

/** „Tenor" + Profil „T2 (low)" → „Tenor 2"; „Soprano 1" bleibt; „S1 (high)" → „Soprano 1". '' = unbekannt. */
function stVoiceLabel(string $role, string $profile): string {
    $main = fn($v) => match (strtoupper(substr(ltrim($v), 0, 1))) { 'S' => 'Soprano', 'A' => 'Alto', 'T' => 'Tenor', 'B' => 'Bass', default => '' };
    $num = fn($v) => preg_match('/(\d)/', $v, $m) ? $m[1] : '';
    $role = trim($role); $profile = trim($profile);
    if (preg_match('/^baritone/i', $role)) return 'Baritone';
    $m = $role !== '' ? $main($role) : $main($profile);
    if ($m === '') return $role;
    $n = $role !== '' ? $num($role) : '';
    if ($n === '' && $profile !== '' && $main($profile) === $m) $n = $num($profile);
    return trim("$m $n");
}

/** Gastsänger der Woche für die Namensschilder (siehe ?tagGuests). */
function stTagGuests(PDO $pdo, int $sid, int $choir): array {
    $st = $pdo->prepare("SELECT Datum FROM Dienste WHERE id = ?");
    $st->execute([$sid]);
    $day = (string)$st->fetchColumn();
    if ($day === '') return [];
    // reines Kalenderrechnen auf dem Datum (keine Uhrzeit) — UTC, damit keine Zeitzone hineinspielt
    $d0 = new DateTimeImmutable(substr($day, 0, 10), new DateTimeZone('UTC'));
    $dow = (int)$d0->format('w');                   // 0 = Sonntag
    $until = $d0->modify('+' . ((7 - $dow) % 7) . ' days')->format('Y-m-d');
    $q = $pdo->prepare("SELECT DISTINCT d.id FROM Dienste d WHERE d.Datum BETWEEN ? AND ?
                        AND (d.id = ? OR EXISTS (SELECT 1 FROM ServiceChoirs sc WHERE sc.DiensteID = d.id AND sc.ChoirID = ?))
                        ORDER BY d.Datum, d.Uhrzeit");
    $q->execute([substr($day, 0, 10), $until, $sid, $choir]);
    $ids = array_map('intval', $q->fetchAll(PDO::FETCH_COLUMN));
    if (!$ids) return [];
    $members = $pdo->prepare("SELECT BenutzerID FROM ChoirMembers WHERE ChoirID = ? AND (Active = 1 OR ActiveUntil >= ?)");
    $members->execute([$choir, $day]);
    $isMember = array_flip(array_map('intval', $members->fetchAll(PDO::FETCH_COLUMN)));
    $in = implode(',', $ids);
    $isVoice = fn($r) => (bool)preg_match('/^(soprano|alto|tenor|baritone|bass)(\s*\d+)?$/i', trim((string)$r));
    $rows = $pdo->query("SELECT x.BenutzerID, x.Role, d.Datum FROM (
            SELECT DiensteID, BenutzerID, Role, 0 AS prio FROM EnsembleSeats WHERE DiensteID IN ($in) AND Section = 'vocal' AND BenutzerID IS NOT NULL AND Status <> 'declined'
            UNION ALL SELECT DiensteID, BenutzerID, Role, 1 FROM ServiceMusicians WHERE DiensteID IN ($in)
            UNION ALL SELECT DiensteID, BenutzerID, '', 2 FROM ServiceAttendance WHERE DiensteID IN ($in) AND ReplacesID IS NOT NULL
        ) x JOIN Dienste d ON d.id = x.DiensteID ORDER BY x.prio, d.Datum")->fetchAll(PDO::FETCH_ASSOC);
    $out = [];
    $p = $pdo->prepare("SELECT TRIM(b.Vorname) AS first, TRIM(b.Nachname) AS last, COALESCE(v.Voice, '') AS voice
                        FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID WHERE b.id = ?");
    $instr = $pdo->query("SELECT DISTINCT BenutzerID FROM EnsembleSeats WHERE DiensteID IN ($in) AND Section = 'instrumental' AND BenutzerID IS NOT NULL")->fetchAll(PDO::FETCH_COLUMN);
    $instr = array_flip(array_map('intval', $instr));
    foreach ($rows as $r) {
        $uid = (int)$r['BenutzerID'];
        if (isset($out[$uid]) || isset($isMember[$uid])) continue;
        $role = (string)$r['Role'];
        // ServiceMusicians ohne Stimmrolle: nur, wer nicht bloß ein Instrument spielt
        if ($role !== '' && !$isVoice($role)) continue;
        if ($role === '' && isset($instr[$uid])) continue;
        $p->execute([$uid]);
        $b = $p->fetch(PDO::FETCH_ASSOC);
        if (!$b) continue;
        $out[$uid] = ['id' => $uid, 'first' => $b['first'], 'last' => $b['last'], 'voice' => stVoiceLabel($role, (string)$b['voice']), 'date' => $r['Datum']];
    }
    return array_values($out);
}

function stOut(array $d): never { echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function stFail(string $msg, int $code = 400): never { http_response_code($code); stOut(['error' => $msg]); }

function stCfg(PDO $pdo, string $key): int {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    return (int)($st->fetchColumn() ?: 0);
}

/** Chor der Wochen-Todos: AppConfig seating_todo_choir, sonst „Church Choir" */
function stChoir(PDO $pdo): int {
    return stCfg($pdo, 'seating_todo_choir')
        ?: (int)$pdo->query("SELECT id FROM Choirs WHERE Name = 'Church Choir' LIMIT 1")->fetchColumn();
}

/** Termin als Zeile für den Dialog: „Wed, Oct 14 · Rehearsal · 7:30 PM" */
function stService(PDO $pdo, array $d): array {
    $kind = ppServiceKind($pdo, $d);
    $date = substr((string)$d['Datum'], 0, 10);
    $time = $d['Uhrzeit'] ? church_format_clock((string)$d['Uhrzeit']) : '';
    $st = $pdo->prepare("SELECT BenutzerID FROM Absences WHERE DiensteID = ? AND LOWER(Status) IN ('approved', 'pending')");
    $st->execute([(int)$d['id']]);
    return ['id' => (int)$d['id'], 'date' => $date, 'time' => $time, 'kind' => $kind,
        'label' => church_format_day($date, 'D, M j') . " · $kind" . ($time ? " · $time" : ''),
        'short' => church_format_day($date, 'D M j') . " · $kind" . ($kind === 'Mass' && $time ? " $time" : ''),
        'absent' => array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN))];
}

/** Termine des Chors zwischen zwei Daten (Proben und Gottesdienste) */
function stServices(PDO $pdo, int $choir, string $from, string $to): array {
    $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Auswahl FROM Dienste d
        JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        WHERE d.Datum BETWEEN ? AND ? ORDER BY d.Datum, d.Uhrzeit");
    $st->execute([$choir, $from, $to]);
    return array_map(fn($d) => stService($pdo, $d), $st->fetchAll(PDO::FETCH_ASSOC));
}

/** Gibt es im Sitzplan des Chors schon einen Plan für diesen Termin? (uploads/seating/<Chor>.json, src/server/seating.php) */
function stPlanExists(int $choir, int $dienstId): bool {
    static $cache = [];
    if (!isset($cache[$choir])) {
        $f = __DIR__ . '/../../uploads/seating/' . $choir . '.json';
        $j = is_file($f) ? json_decode((string)file_get_contents($f), true) : null;
        $cache[$choir] = array_values(array_filter(array_map(fn($l) => (int)($l['dienstId'] ?? 0), $j['data']['layouts'] ?? [])));
    }
    return in_array($dienstId, $cache[$choir], true);
}

function stTodo(PDO $pdo, string $marker): ?array {
    $st = $pdo->prepare("SELECT id, Status FROM ToDo WHERE Note LIKE ? ORDER BY id DESC LIMIT 1");
    $st->execute(['%' . $marker . '%']);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

/** Liste „Weekly tasks" des Music Directors (einmal angelegt, Id in AppConfig seating_todo_list) */
function stWeeklyList(PDO $pdo, int $owner): int {
    $id = stCfg($pdo, 'seating_todo_list');
    if ($id && $pdo->query("SELECT 1 FROM TodoLists WHERE id = $id")->fetchColumn()) return $id;
    $pdo->prepare("INSERT INTO TodoLists (Title, Kind, Sections, Held, SortOrder, Owner, created_at, created_by)
                   VALUES ('Weekly tasks', 'area', '[]', 0, 0, ?, NOW(), 'seating-todo')")->execute([$owner]);
    $id = (int)$pdo->lastInsertId();
    $pdo->prepare("DELETE FROM AppConfig WHERE `Key` = 'seating_todo_list'")->execute();
    $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`, `Type`, Category, Label, created_at, created_by)
                   VALUES ('seating_todo_list', ?, 'string', 'todo', 'Seating plan to-do: list id', NOW(), 'seating-todo')")->execute([(string)$id]);
    try { wsNotify('create', 'TodoLists', $id); } catch (\Throwable $e) {}
    return $id;
}

try {
    if ($method === 'GET') {
        if (isset($_GET['services'])) {
            $choir = (int)($_GET['choir'] ?? 0) ?: stChoir($pdo);
            stOut(['services' => stServices($pdo, $choir, church_today(), church_today('+28 days'))]);
        }
        if (isset($_GET['service'])) {
            $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl FROM Dienste WHERE id = ?");
            $st->execute([(int)$_GET['service']]);
            $d = $st->fetch(PDO::FETCH_ASSOC) ?: stFail('Service not found', 404);
            stOut(['service' => stService($pdo, $d)]);
        }
        $person = "b.id, TRIM(b.Vorname) AS first, TRIM(b.Nachname) AS last, COALESCE(v.Voice, '') AS voice, COALESCE(b.SubstituteNotes, '') AS notes
            FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID";
        if (isset($_GET['guests'])) {
            // Nur Sänger (18.11.2026): wer im Ensemble nur ein Instrument spielt (EnsembleSeats instrumental, kein vocal-Platz),
            // gehört nicht in den Sitzplan
            $st = $pdo->prepare("SELECT $person JOIN ServiceMusicians sm ON sm.BenutzerID = b.id AND sm.DiensteID = ?
                WHERE NOT (EXISTS (SELECT 1 FROM EnsembleSeats es WHERE es.DiensteID = sm.DiensteID AND es.BenutzerID = b.id AND es.Section = 'instrumental')
                       AND NOT EXISTS (SELECT 1 FROM EnsembleSeats es WHERE es.DiensteID = sm.DiensteID AND es.BenutzerID = b.id AND es.Section = 'vocal'))
                ORDER BY b.Nachname, b.Vorname");
            $st->execute([(int)$_GET['guests']]);
            $rows = $st->fetchAll(PDO::FETCH_ASSOC);
            $rl = $pdo->prepare("SELECT BenutzerID, Role FROM ServiceMusicians WHERE DiensteID = ?");
            $rl->execute([(int)$_GET['guests']]);
            $roles = $rl->fetchAll(PDO::FETCH_KEY_PAIR);
            // Stimme für diesen Termin (18.11.2026): eine Sänger-Rolle (EnsembleSeats Section 'vocal', sonst die Rolle in
            // ServiceMusicians) wie „Tenor" oder „Soprano 1" schlägt die Stimme aus dem Profil (Benutzer.VoiceID).
            $voices = stServiceVoices($pdo, (int)$_GET['guests'], $roles);
            // Rolle ohne Nummer („Tenor") bekommt die 1/2 aus dem Profil (18.11.2026)
            if ($voices) {
                $pv = $pdo->query("SELECT b.id, COALESCE(v.Voice, '') FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID WHERE b.id IN ("
                    . implode(',', array_map('intval', array_keys($voices))) . ")")->fetchAll(PDO::FETCH_KEY_PAIR);
                foreach ($voices as $vid => $vr) $voices[$vid] = stVoiceLabel((string)$vr, (string)($pv[$vid] ?? ''));
            }
            $guests = array_map(fn($r) => ['id' => (int)$r['id'], 'first' => $r['first'], 'last' => $r['last'], 'voice' => $voices[$r['id']] ?? $r['voice'],
                'role' => (string)($roles[$r['id']] ?? ''), 'notes' => $r['notes'], 'source' => 'musicians', 'replaces' => ''], $rows);
            // Vertretungen aus Services → Anwesenheit (z. B. Section Leader „für“ eine abwesende Person)
            $seen = array_column($guests, 'id');
            $at = $pdo->prepare("SELECT $person JOIN ServiceAttendance sa ON sa.BenutzerID = b.id AND sa.DiensteID = ? AND sa.ReplacesID IS NOT NULL ORDER BY b.Nachname, b.Vorname");
            $at->execute([(int)$_GET['guests']]);
            $rep = $pdo->prepare("SELECT sa.BenutzerID, TRIM(CONCAT(COALESCE(rb.Vorname, ''), ' ', COALESCE(rb.Nachname, ''))) FROM ServiceAttendance sa
                                   LEFT JOIN Benutzer rb ON rb.id = sa.ReplacesID WHERE sa.DiensteID = ? AND sa.ReplacesID IS NOT NULL");
            $rep->execute([(int)$_GET['guests']]);
            $repl = $rep->fetchAll(PDO::FETCH_KEY_PAIR);
            foreach ($at->fetchAll(PDO::FETCH_ASSOC) as $r) {
                if (in_array((int)$r['id'], $seen, true)) continue;
                $guests[] = ['id' => (int)$r['id'], 'first' => $r['first'], 'last' => $r['last'], 'voice' => $voices[$r['id']] ?? $r['voice'], 'role' => '',
                    'notes' => $r['notes'], 'source' => 'attendance', 'replaces' => (string)($repl[$r['id']] ?? '')];
            }
            // Instrumentalisten des Termins (19.12.2026, Christoph): eigene Gruppe im Sitzplan, auf Plätze ziehbar
            $in = $pdo->prepare("SELECT b.id, TRIM(b.Vorname) AS first, TRIM(b.Nachname) AS last, TRIM(es.Role) AS role, es.Status AS status
                FROM EnsembleSeats es JOIN Benutzer b ON b.id = es.BenutzerID
                WHERE es.DiensteID = ? AND es.Section = 'instrumental' AND es.Status <> 'declined' AND TRIM(COALESCE(es.Role, '')) <> ''
                ORDER BY es.SortOrder, es.id");
            $in->execute([(int)$_GET['guests']]);
            $instruments = array_map(fn($r) => ['id' => (int)$r['id'], 'first' => $r['first'], 'last' => $r['last'], 'role' => $r['role'], 'status' => (string)$r['status']],
                $in->fetchAll(PDO::FETCH_ASSOC));
            stOut(['guests' => $guests, 'voices' => (object)$voices, 'instruments' => $instruments]);
        }
        if (isset($_GET['tagGuests'])) {
            stOut(['guests' => stTagGuests($pdo, (int)$_GET['tagGuests'], (int)($_GET['choir'] ?? 0) ?: stChoir($pdo))]);
        }
        if (isset($_GET['pool'])) {
            $rows = $pdo->query("SELECT $person WHERE b.Aktiv = 1 AND b.IsSubstitute = 1 ORDER BY (b.VoiceID IS NULL), b.Nachname, b.Vorname")->fetchAll(PDO::FETCH_ASSOC);
            stOut(['pool' => array_map(fn($r) => ['id' => (int)$r['id'], 'first' => $r['first'], 'last' => $r['last'], 'voice' => $r['voice'], 'notes' => $r['notes']], $rows)]);
        }
        stOut(['choir' => stChoir($pdo)]);
    }
    if ($method !== 'POST') stFail('Method not allowed', 405);
    if (!$isAdmin) stFail('Not allowed', 403);
    $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
    $owner = stCfg($pdo, 'contact_music_director') ?: 1;
    $changed = 0;

    if (($in['action'] ?? '') === 'sync') {
        // Diese Woche (Mo–So), ab heute: je Termin des Chors ein Todo — außer der Plan steht schon
        $choir = stChoir($pdo);
        if (!$choir) stOut(['success' => true, 'changed' => 0]);
        $today = church_today();
        $sunday = church_today('sunday this week');
        $list = 0;
        foreach (stServices($pdo, $choir, $today, $sunday) as $sv) {
            $marker = "[seating:$choir:{$sv['id']}]";
            $todo = stTodo($pdo, $marker);
            $has = stPlanExists($choir, $sv['id']);
            if (!$todo && !$has) {
                $list = $list ?: stWeeklyList($pdo, $owner);
                $what = 'Seating plan — ' . ($sv['kind'] === 'Rehearsal' ? 'rehearsal' : $sv['kind']) . ' ' . church_format_day($sv['date'], 'D, M j');
                $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, ListID, Until, SortOrder, created_at, created_by)
                               VALUES (?, ?, 'open', ?, ?, ?, 0, NOW(), 'seating-todo')")
                    ->execute([$what, "Click to make the seating plan for this {$sv['label']}, from the standard layout. $marker", $owner, $list, $sv['date']]);
                try { wsNotify('create', 'ToDo', (int)$pdo->lastInsertId()); } catch (\Throwable $e) {}
                $changed++;
            } elseif ($todo && $has && strtolower((string)$todo['Status']) !== 'done') {
                $pdo->prepare("UPDATE ToDo SET Status = 'done', modified_at = NOW(), modified_by = 'seating-todo' WHERE id = ?")->execute([$todo['id']]);
                try { wsNotify('update', 'ToDo', (int)$todo['id']); } catch (\Throwable $e) {}
                $changed++;
            }
        }
        stOut(['success' => true, 'changed' => $changed]);
    }

    if (($in['action'] ?? '') === 'created') {
        $choir = (int)($in['choir'] ?? 0);
        $dienstId = (int)($in['dienstId'] ?? 0);
        $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl FROM Dienste WHERE id = ?");
        $st->execute([$dienstId]);
        $d = $st->fetch(PDO::FETCH_ASSOC) ?: stFail('Service not found', 404);
        $sv = stService($pdo, $d);
        // Todo des Music Directors erledigt
        $todo = stTodo($pdo, "[seating:$choir:$dienstId]");
        if ($todo && strtolower((string)$todo['Status']) !== 'done') {
            $pdo->prepare("UPDATE ToDo SET Status = 'done', modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$email, $todo['id']]);
            try { wsNotify('update', 'ToDo', (int)$todo['id']); } catch (\Throwable $e) {}
        }
        // Namensschilder legen — nur für kommende Termine, nur einmal je Termin
        $cardsUser = stCfg($pdo, 'license_todo_user');
        $cardsFor = '';
        $created = false;
        $marker = "[seating-cards:$choir:$dienstId]";
        if ($cardsUser && $sv['date'] >= church_today() && !stTodo($pdo, $marker)) {
            $what = 'Name cards — ' . ($sv['kind'] === 'Rehearsal' ? 'rehearsal' : $sv['kind']) . ' ' . church_format_day($sv['date'], 'D, M j');
            $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                           VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), 'seating-todo')")
                ->execute([$what, "Click to open the seating plan and put the name cards on the seats as shown. $marker",
                    $owner, $cardsUser, stCfg($pdo, 'license_todo_list') ?: null, $sv['date']]);
            try { wsNotify('create', 'ToDo', (int)$pdo->lastInsertId()); } catch (\Throwable $e) {}
            $created = true;
        }
        if ($cardsUser) {
            $st = $pdo->prepare("SELECT Vorname FROM Benutzer WHERE id = ?");
            $st->execute([$cardsUser]);
            $cardsFor = (string)$st->fetchColumn();
        }
        stOut(['success' => true, 'cardsTodo' => $created, 'cardsFor' => $cardsFor]);
    }
    if (($in['action'] ?? '') === 'cards_pdf') {
        // PDF des Wochenplans ans offene Todo „Name cards — …" haengen (alte ersetzen); ohne offenes Todo nichts
        $choir = (int)($in['choir'] ?? 0);
        $dienstId = (int)($in['dienstId'] ?? 0);
        // files: [{fileName, pdf}] — Sitzplan, Namensschilder (einzeln fileName/pdf geht weiter)
        $files = [];
        foreach (is_array($in['files'] ?? null) ? $in['files'] : [['fileName' => $in['fileName'] ?? '', 'pdf' => $in['pdf'] ?? '']] as $f) {
            $pdf = base64_decode((string)($f['pdf'] ?? ''), true);
            if ($pdf === false || strncmp($pdf, '%PDF', 4) !== 0) stFail('PDF missing');
            if (strlen($pdf) > 8 * 1024 * 1024) stFail('PDF too large');
            $files[] = [preg_replace('/[^\w\-. ()]+/u', '_', basename((string)($f['fileName'] ?? 'Seating plan.pdf'))) ?: 'Seating plan.pdf', $pdf];
        }
        if (!$choir || !$dienstId || !$files || count($files) > 4) stFail('PDF missing');
        $marker = "[seating-cards:$choir:$dienstId]";
        $st = $pdo->prepare("SELECT id, Note FROM ToDo WHERE Note LIKE ? AND LOWER(Status) <> 'done' ORDER BY id DESC LIMIT 1");
        $st->execute(['%' . $marker . '%']);
        $todo = $st->fetch(PDO::FETCH_ASSOC);
        if (!$todo) stOut(['success' => true, 'attached' => false]);
        $todoId = (int)$todo['id'];
        $dir = church_uploads_dir() . '/todo-files';
        if (!is_dir($dir)) @mkdir($dir, 0775, true);
        $stored = [];
        foreach ($files as [$fileName, $pdf]) {
            $name = bin2hex(random_bytes(8)) . '-' . $fileName;
            if (file_put_contents("$dir/$name", $pdf) === false) stFail('Could not store the PDF', 500);
            $stored[] = [$fileName, $name];
        }
        $old = $pdo->prepare("SELECT id, StoredName FROM TodoAttachments WHERE TodoID = ? AND Kind = 'upload'");
        $old->execute([$todoId]);
        foreach ($old->fetchAll(PDO::FETCH_ASSOC) as $a) {
            if ($a['StoredName']) @unlink("$dir/" . basename((string)$a['StoredName']));
            $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([$a['id']]);
        }
        $ins = $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, FileName, StoredName, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
                              VALUES (?, 'upload', ?, ?, NULL, 0, 0, 0, 0, NOW(), ?)");
        foreach ($stored as [$fileName, $name]) $ins->execute([$todoId, $fileName, $name, (int)($_SESSION['user']['id'] ?? 0) ?: $owner]);
        $note = count($stored) > 1
            ? "Click to download the seating plan (PDF). Print the attached name tags, cut them and put them on the seats as shown. $marker"
            : "Click to download the seating plan (PDF) and put the name cards on the seats as shown. $marker";
        if ((string)$todo['Note'] !== $note) {
            $pdo->prepare("UPDATE ToDo SET Note = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$note, $email, $todoId]);
        }
        try { wsNotify('update', 'ToDo', $todoId); } catch (\Throwable $e) {}
        stOut(['success' => true, 'attached' => true, 'todoId' => $todoId]);
    }
    if (($in['action'] ?? '') === 'print') {
        $choir = (int)($in['choir'] ?? 0);
        $layoutId = preg_replace('/[^\w\-]/', '', (string)($in['layoutId'] ?? ''));
        $layoutName = mb_substr(trim((string)($in['layoutName'] ?? 'Seating plan')), 0, 80);
        $pdf = base64_decode((string)($in['pdf'] ?? ''), true);
        if (!$choir || $layoutId === '' || $pdf === false || strncmp($pdf, '%PDF', 4) !== 0) stFail('PDF missing');
        if (strlen($pdf) > 8 * 1024 * 1024) stFail('PDF too large');
        $cardsUser = stCfg($pdo, 'license_todo_user');
        if (!$cardsUser) stFail('No assistant configured (license_todo_user)');
        $fileName = preg_replace('/[^\w\-. ()]+/u', '_', basename((string)($in['fileName'] ?? 'Seating plan.pdf'))) ?: 'Seating plan.pdf';
        $dir = church_uploads_dir() . '/todo-files';
        if (!is_dir($dir)) @mkdir($dir, 0775, true);
        $stored = bin2hex(random_bytes(8)) . '-' . $fileName;
        if (file_put_contents("$dir/$stored", $pdf) === false) stFail('Could not store the PDF', 500);
        $until = null;
        if (!empty($in['dienstId'])) {
            $st = $pdo->prepare("SELECT Datum FROM Dienste WHERE id = ?");
            $st->execute([(int)$in['dienstId']]);
            $until = substr((string)$st->fetchColumn(), 0, 10) ?: null;
        }
        $marker = "[seating-print:$choir:$layoutId]";
        $st = $pdo->prepare("SELECT id FROM ToDo WHERE Note LIKE ? AND LOWER(Status) <> 'done' ORDER BY id DESC LIMIT 1");
        $st->execute(['%' . $marker . '%']);
        $todoId = (int)$st->fetchColumn();
        $updated = $todoId > 0;
        if ($updated) {
            // offener Auftrag: alte PDF raus, neue rein
            $old = $pdo->prepare("SELECT id, StoredName FROM TodoAttachments WHERE TodoID = ? AND Kind = 'upload'");
            $old->execute([$todoId]);
            foreach ($old->fetchAll(PDO::FETCH_ASSOC) as $a) {
                if ($a['StoredName']) @unlink("$dir/" . basename((string)$a['StoredName']));
                $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([$a['id']]);
            }
            $pdo->prepare("UPDATE ToDo SET What = ?, Until = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute(["Print seating plan — $layoutName", $until, $email, $todoId]);
        } else {
            $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                           VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), 'seating-todo')")
                ->execute(["Print seating plan — $layoutName", "Please print the attached seating plan (Letter, landscape, color). $marker",
                    $owner, $cardsUser, stCfg($pdo, 'license_todo_list') ?: null, $until]);
            $todoId = (int)$pdo->lastInsertId();
        }
        $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, FileName, StoredName, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
                       VALUES (?, 'upload', ?, ?, 1, 0, 0, 1, 0, NOW(), ?)")
            ->execute([$todoId, $fileName, $stored, (int)($_SESSION['user']['id'] ?? 0) ?: $owner]);
        try { wsNotify($updated ? 'update' : 'create', 'ToDo', $todoId); } catch (\Throwable $e) {}
        $st = $pdo->prepare("SELECT Vorname FROM Benutzer WHERE id = ?");
        $st->execute([$cardsUser]);
        stOut(['success' => true, 'todoId' => $todoId, 'updated' => $updated, 'assignee' => (string)$st->fetchColumn()]);
    }
    stFail('Unknown action');
} catch (\Throwable $e) {
    error_log('[seating-todo] ' . $e->getMessage());
    stFail('Server error', 500);
}
