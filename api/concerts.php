<?php
/**
 * api/concerts.php — Reiter „Rentals" im Menü Concerts (seit 09.10.2026, nur oberster Admin): externe Konzerte und Facility Use.
 *
 * Kalender (seit 18.10.2026): ein Konzert hängt mit Concerts.DiensteID (Migration 197) an genau einem Dienst vom Typ
 * Concert (api/concert-service-lib.php) — dem (ersten) Aufführungstermin. Der Dienst ist die Kalenderwahrheit; beim
 * Anlegen mit Aufführungsdatum wird er mit angelegt oder ein Concert-Dienst am selben Tag verknüpft, Datum/Uhrzeit/Titel
 * schreibt das Modul durch. Proben und Aufbau bleiben ConcertDates (nicht im Dienst). Bestand ohne Dienst: „Link to service".
 *
 * Für alle angemeldeten Benutzer:
 * GET  ?action=calendar&from=&to=      → Konzert-Termine (Services-Liste, Kalender-Abo); eine Aufführung, die als Dienst steht, fehlt hier
 *
 * Nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php — Nutzerwunsch 09.10.2026):
 * GET  ?action=list[&archived=1]       → Konzerte mit Organisation, Terminen, Gebühr, Checklisten-Stand
 * GET  ?action=get&id=                 → Konzert + Termine (mit Überschneidungen), Gebührenzeilen, Checkliste, Dokumente, Verlauf
 * GET  ?action=orgs[&archived=1]       → Organisationen mit Konzert-Zahl
 * GET  ?action=income&season=          → Einnahmen je Saison (Juli–Juni)
 * GET  ?action=config                  → Policy-Text, Sätze, Checklisten-Vorlage (+ Kirchen-Variablen für das PDF)
 * GET  ?action=upcoming                → Dashboard-Karte: nächste Konzerte mit offenen Punkten
 * GET  ?action=doc&id=[&download=1]    → Datei eines Konzerts (liegt außerhalb des Web-Ordners)
 * GET  ?action=services&day=[&id=]     → Concert-Dienste dieses Tages zur Verknüpfung (id = eigenes Konzert)
 * POST multipart action=upload, id, kind, file   → Datei ablegen (signed / insurance / other)
 * POST JSON {action: todo_save {todoId?, what?, until?, note?} | todo_done {todoId, done} | todo_delete {todoId}   (06.11.2026: To-dos mit Fälligkeit)
 * POST JSON {action: save|delete|archive|status|checklist|fees|note|email|store_pdf|doc_delete|link|unlink|org_save|org_delete|org_archive|config_save, …}
 *   save:   dazu service: 'new' (Dienst zum Aufführungstermin anlegen) | <DiensteID> (bestehenden verknüpfen); ein neues Konzert mit Aufführungsdatum ohne Angabe = 'new'
 *   delete: deleteService: true löscht den Dienst mit, wenn er keine Musik/Besetzung trägt
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/concerts-lib.php';
require_once __DIR__ . '/concert-service-lib.php';
require_once __DIR__ . '/user-restrictions.php';

// Angemeldet, CSRF bei Schreibzugriff. Das Recht prüft der Endpunkt selbst: ?action=calendar liest jeder,
// alles andere nur der oberste Admin (Admin ohne Ausnahmen). Danach Session-Lock freigeben.
['user' => $user] = apiBootstrap(['db' => false]);
$method = $_SERVER['REQUEST_METHOD'];
$userId = (int)($user['id'] ?? 0);
$isAdmin = !empty($user['permissions']['Admin']) && !hasRestrictions(userRestrictions($userId));
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ''));
if (!$isAdmin && !($method === 'GET' && $action === 'calendar')) apiFail(403, 'Only the top administrator can manage concerts');
session_write_close();
$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

function conOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function conFail(string $msg, int $code = 400): never { conOut(['error' => $msg], $code); }

function conRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT c.*, o.Name AS OrgName, o.Category AS OrgCategory, o.ContactName, o.ContactTitle, o.Email AS OrgEmail, o.Phone AS OrgPhone, o.InsuranceUntil
                           FROM Concerts c JOIN ConcertOrganizations o ON o.id = c.OrganizationID WHERE c.id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: conFail('Concert not found', 404);
}

function conDates(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT id, Kind, Day, StartTime, EndTime, Attendant, Note FROM ConcertDates WHERE ConcertID = ? ORDER BY Day, StartTime, id");
    $st->execute([$id]);
    return array_map(fn($d) => $d + ['Start' => substr((string)$d['StartTime'], 0, 5), 'End' => $d['EndTime'] ? substr((string)$d['EndTime'], 0, 5) : ''], $st->fetchAll(PDO::FETCH_ASSOC));
}

function conOrgRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM ConcertOrganizations WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: conFail('Organization not found', 404);
}

/** Gebühr neu rechnen und FeeTotal + Status (vorwärts) festschreiben; liefert das frische Konzert. */
function conRefresh(PDO $pdo, int $id, array $cfg): array {
    $c = conRow($pdo, $id);
    $fees = conFees(conDates($pdo, $id), $c['RateCategory'] ?: $c['OrgCategory'], json_decode((string)$c['FeeOverrides'], true) ?: [], $cfg['fees']);
    $status = conAutoStatus($c);
    $pdo->prepare("UPDATE Concerts SET FeeTotal = ?, Status = ? WHERE id = ?")->execute([$fees['total'], $status, $id]);
    $c['FeeTotal'] = $fees['total']; $c['Status'] = $status;
    return $c;
}

/** Termine anderer Einträge am selben Tag (Dienste, andere Konzerte), die sich mit dem Zeitfenster überschneiden. */
function conConflicts(PDO $pdo, array $date, int $concertId): array {
    $s = conMinutes($date['StartTime']); if ($s === null) return [];
    $e = conMinutes($date['EndTime']); if ($e === null || $e <= $s) $e = $s + 180;
    $out = [];
    $st = $pdo->prepare("SELECT d.id, d.Uhrzeit, d.Feast, t.Service FROM Dienste d LEFT JOIN ServiceTypes t ON t.id = d.Auswahl
                          WHERE d.Datum = ? AND d.id <> COALESCE((SELECT DiensteID FROM Concerts WHERE id = ?), 0)");   // der eigene Dienst des Konzerts ist kein Konflikt
    $st->execute([$date['Day'], $concertId]);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $d) {
        $m = conMinutes((string)$d['Uhrzeit']);
        if ($m === null) continue;
        // Ein Dienst dauert grob 90 Minuten; Überschneidung mit dem Fenster
        if ($m + 90 > $s && $m < $e) $out[] = ['kind' => 'service', 'time' => substr((string)$d['Uhrzeit'], 0, 5), 'title' => trim(($d['Service'] ?: 'Service') . ($d['Feast'] ? ' — ' . $d['Feast'] : ''))];
    }
    $st = $pdo->prepare("SELECT x.id, x.StartTime, x.EndTime, x.Kind, c.Title, o.Name FROM ConcertDates x JOIN Concerts c ON c.id = x.ConcertID JOIN ConcertOrganizations o ON o.id = c.OrganizationID
                          WHERE x.Day = ? AND x.ConcertID <> ? AND c.Archived = 0 AND c.Status <> 'cancelled'");
    $st->execute([$date['Day'], $concertId]);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $x) {
        $xs = conMinutes($x['StartTime']); $xe = conMinutes($x['EndTime']);
        if ($xs === null) continue;
        if ($xe === null || $xe <= $xs) $xe = $xs + 180;
        if ($xe > $s && $xs < $e) $out[] = ['kind' => 'concert', 'time' => substr((string)$x['StartTime'], 0, 5), 'title' => $x['Name'] . ': ' . CON_DATE_KINDS[$x['Kind']] . ' (' . $x['Title'] . ')'];
    }
    return $out;
}

/** Der (erste) Aufführungstermin eines Konzerts — er ist der Dienst. */
function conPerformance(array $dates): ?array {
    foreach ($dates as $d) if ($d['Kind'] === 'performance') return $d;
    return null;
}
/** Titel des Dienstes (Dienste.Feast): „Carols by Candlelight (Pacific Chorale)". */
function conServiceTitle(array $c): string { return $c['Title'] . ' (' . $c['OrgName'] . ')'; }
function conServiceNote(array $c): string { return 'Rental: ' . $c['OrgName'] . ' · ' . $c['Facility'] . ' — agreement, insurance and fees under Concerts → Rentals in the app.'; }

/**
 * Nach dem Speichern: Dienst nachziehen. Mit Dienst → Datum/Uhrzeit/Ende/Titel vom Aufführungstermin durchschreiben.
 * Ohne Dienst, mit Aufführungstermin und $service = 'new' → anlegen, numerisch → bestehenden Concert-Dienst verknüpfen.
 */
function conSyncService(PDO $pdo, int $id, $service, string $login): void {
    $c = conRow($pdo, $id);
    $perf = conPerformance(conDates($pdo, $id));
    if (!empty($c['DiensteID'])) {
        if (!concertServiceInfo($pdo, (int)$c['DiensteID'])) { $pdo->prepare("UPDATE Concerts SET DiensteID = NULL WHERE id = ?")->execute([$id]); return; }   // Dienst in Services gelöscht
        concertServiceSync($pdo, (int)$c['DiensteID'], $perf['Day'] ?? null, $perf['Start'] ?? null, conServiceTitle($c), $perf ? ($perf['End'] ?: '') : null);
        return;
    }
    if (!$perf || $service === null || $service === '' || $service === 'none') return;
    if (is_numeric($service)) { conLinkService($pdo, $id, (int)$service, $login); return; }
    $did = concertServiceCreate($pdo, $perf['Day'], $perf['Start'], conServiceTitle($c), $login, conServiceNote($c), $perf['End'] ?: null);
    $pdo->prepare("UPDATE Concerts SET DiensteID = ? WHERE id = ?")->execute([$did, $id]);
    conLog($pdo, $id, 'status', 'Added to Services: ' . conDayText($perf['Day']) . ($perf['Start'] ? ', ' . conTimeText($perf['Start'], $perf['End']) : ''), null, $login);
}

/** Bestehenden Concert-Dienst verknüpfen: der Dienst gibt Tag und Uhrzeit der Aufführung vor (vorhandene Aufführung an dem Tag wird angepasst, sonst eine angelegt). */
function conLinkService(PDO $pdo, int $id, int $diensteId, string $login): void {
    $err = concertServiceLinkError($pdo, $diensteId, ['concert' => $id]);
    if ($err) conFail($err);
    $info = concertServiceInfo($pdo, $diensteId);
    $time = $info['time'] !== '' ? $info['time'] . ':00' : null;
    $end = $info['end'] !== '' ? $info['end'] . ':00' : null;
    $perf = null;
    foreach (conDates($pdo, $id) as $d) if ($d['Kind'] === 'performance' && ($d['Day'] === $info['day'] || $perf === null)) { $perf = $d; if ($d['Day'] === $info['day']) break; }
    if ($perf) $pdo->prepare("UPDATE ConcertDates SET Day = ?, StartTime = COALESCE(?, StartTime), EndTime = COALESCE(?, EndTime) WHERE id = ?")->execute([$info['day'], $time, $end, (int)$perf['id']]);
    else $pdo->prepare("INSERT INTO ConcertDates (ConcertID, Kind, Day, StartTime, EndTime, Attendant, Note) VALUES (?, 'performance', ?, ?, ?, 1, NULL)")->execute([$id, $info['day'], $time ?? '20:00:00', $end]);
    $pdo->prepare("UPDATE Concerts SET DiensteID = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([$diensteId, conNow(), $login, $id]);
    concertServiceSync($pdo, $diensteId, null, null, conServiceTitle(conRow($pdo, $id)));
    conLog($pdo, $id, 'status', 'Linked to the service on ' . conDayText($info['day']), null, $login);
}

function conDateIso($v): ?string { $v = trim((string)$v); return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null; }
function conTime($v): ?string { $v = trim((string)$v); return preg_match('/^(\d{1,2}):(\d{2})/', $v, $m) && (int)$m[1] < 24 && (int)$m[2] < 60 ? sprintf('%02d:%02d:00', $m[1], $m[2]) : null; }

/** Konzert-Liste (Vollansicht) mit Terminen und Kennzahlen. */
function conListRows(PDO $pdo, array $cfg, string $where, array $params): array {
    $st = $pdo->prepare("SELECT c.*, o.Name AS OrgName, o.Category AS OrgCategory, o.ContactName, o.Email AS OrgEmail, o.InsuranceUntil,
                                (SELECT COUNT(*) FROM ConcertDocuments d WHERE d.ConcertID = c.id AND d.Kind = 'signed') AS SignedDocs,
                                (SELECT COUNT(*) FROM ConcertDocuments d WHERE d.ConcertID = c.id AND d.Kind = 'insurance') AS InsuranceDocs
                           FROM Concerts c JOIN ConcertOrganizations o ON o.id = c.OrganizationID WHERE $where");
    $st->execute($params);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) return [];
    $ids = array_column($rows, 'id');
    $ds = $pdo->query("SELECT id, ConcertID, Kind, Day, StartTime, EndTime, Attendant, Note FROM ConcertDates WHERE ConcertID IN (" . implode(',', array_map('intval', $ids)) . ") ORDER BY Day, StartTime");
    $byC = [];
    foreach ($ds->fetchAll(PDO::FETCH_ASSOC) as $d) $byC[$d['ConcertID']][] = $d + ['Start' => substr((string)$d['StartTime'], 0, 5), 'End' => $d['EndTime'] ? substr((string)$d['EndTime'], 0, 5) : ''];
    foreach ($rows as &$c) {
        $dates = $byC[$c['id']] ?? [];
        $perf = array_values(array_filter($dates, fn($d) => $d['Kind'] === 'performance'));
        $c['Dates'] = $dates;
        $c['FirstDay'] = $dates[0]['Day'] ?? null;
        $c['LastDay'] = $dates ? $dates[count($dates) - 1]['Day'] : null;
        $c['PerformanceDay'] = $perf[0]['Day'] ?? ($dates[0]['Day'] ?? null);
        $c['Performances'] = count($perf);
        $c['Checklist'] = conChecklist($c, $cfg['checklist']);
        unset($c['Checklist']['items']);
        $c['FeeTotal'] = (float)$c['FeeTotal'];
        unset($c['Notes'], $c['Equipment'], $c['Personnel'], $c['Publicity']);
    }
    unset($c);
    usort($rows, fn($a, $b) => strcmp((string)($b['PerformanceDay'] ?? '9999'), (string)($a['PerformanceDay'] ?? '9999')));
    return $rows;
}

try {
    $cfg = conConfig($pdo);
    if ($method === 'GET') {
        $id = (int)($_GET['id'] ?? 0);
        if ($action === 'calendar') {
            $from = conDateIso($_GET['from'] ?? '') ?? church_today('-60 days');
            $to = conDateIso($_GET['to'] ?? '') ?? church_today('+400 days');
            // Die Aufführung, die als Dienst in Services steht, nicht noch einmal (Dienst = Kalenderwahrheit)
            $st = $pdo->prepare("SELECT x.id, x.ConcertID, x.Kind, x.Day, x.StartTime, x.EndTime, x.Note, c.Title, c.Facility, c.Status, o.Name AS OrgName
                                   FROM ConcertDates x JOIN Concerts c ON c.id = x.ConcertID JOIN ConcertOrganizations o ON o.id = c.OrganizationID
                                   LEFT JOIN Dienste d ON d.id = c.DiensteID
                                  WHERE c.Archived = 0 AND c.Status <> 'cancelled' AND x.Day BETWEEN ? AND ?
                                    AND NOT (x.Kind = 'performance' AND d.id IS NOT NULL AND x.Day = d.Datum) ORDER BY x.Day, x.StartTime");
            $st->execute([$from, $to]);
            $todos = [];
            if ($isAdmin) {
                $tq = $pdo->prepare("SELECT t.id, t.What, t.Until, t.Note FROM ToDo t WHERE t.Note LIKE '%[concert:%' AND LOWER(t.Status) <> 'done'
                                        AND t.Until BETWEEN ? AND ? ORDER BY t.Until, t.id");
                $tq->execute([$from, $to]);
                $titles = $pdo->query("SELECT id, Title FROM Concerts")->fetchAll(PDO::FETCH_KEY_PAIR);
                foreach ($tq->fetchAll(PDO::FETCH_ASSOC) as $t) {
                    if (!preg_match('/\[concert:(\d+)\]/', (string)$t['Note'], $m)) continue;
                    $todos[] = ['id' => (int)$t['id'], 'concertId' => (int)$m[1], 'day' => $t['Until'], 'what' => $t['What'],
                                'title' => (string)($titles[$m[1]] ?? ''), 'note' => conTodoCleanNote($t['Note'])];
                }
            }
            conOut(['todos' => $todos, 'dates' => array_map(fn($d) => ['id' => (int)$d['id'], 'concertId' => (int)$d['ConcertID'], 'kind' => $d['Kind'], 'day' => $d['Day'],
                        'start' => substr((string)$d['StartTime'], 0, 5), 'end' => $d['EndTime'] ? substr((string)$d['EndTime'], 0, 5) : '',
                        'title' => $d['Title'], 'org' => $d['OrgName'], 'facility' => $d['Facility'], 'status' => $d['Status'], 'note' => (string)$d['Note']], $st->fetchAll(PDO::FETCH_ASSOC))]);
        }
        if ($action === 'list') {
            $arch = !empty($_GET['archived']) ? 1 : 0;
            $rows = conListRows($pdo, $cfg, 'c.Archived = ?', [$arch]);
            $counts = $pdo->query("SELECT Archived, COUNT(*) n FROM Concerts GROUP BY Archived")->fetchAll(PDO::FETCH_KEY_PAIR);
            $orgs = $pdo->query("SELECT id, Name, Category, ContactName, Email, InsuranceUntil FROM ConcertOrganizations WHERE Archived = 0 ORDER BY Name")->fetchAll(PDO::FETCH_ASSOC);
            conOut(['concerts' => $rows, 'counts' => ['active' => (int)($counts[0] ?? 0), 'archived' => (int)($counts[1] ?? 0)], 'orgs' => $orgs,
                    'statuses' => CON_STATUSES, 'categories' => CON_CATEGORIES, 'facilities' => CON_FACILITIES, 'dateKinds' => CON_DATE_KINDS, 'docKinds' => CON_DOC_KINDS,
                    'today' => church_today(), 'church' => conChurchVars()]);
        }
        if ($action === 'get') {
            $c = conRow($pdo, $id);
            $dates = conDates($pdo, $id);
            foreach ($dates as &$d) $d['conflicts'] = conConflicts($pdo, $d, $id);
            unset($d);
            $fees = conFees($dates, $c['RateCategory'] ?: $c['OrgCategory'], json_decode((string)$c['FeeOverrides'], true) ?: [], $cfg['fees']);
            $docs = $pdo->prepare("SELECT id, Kind, OrigName, Mime, Size, Note, created_at, created_by FROM ConcertDocuments WHERE ConcertID = ? ORDER BY created_at DESC, id DESC");
            $docs->execute([$id]);
            $act = $pdo->prepare("SELECT id, Kind, Subject, Body, created_at, created_by FROM ConcertActivity WHERE ConcertID = ? ORDER BY created_at DESC, id DESC LIMIT 200");
            $act->execute([$id]);
            conOut(['concert' => $c, 'dates' => $dates, 'fees' => $fees, 'checklist' => conChecklist($c, $cfg['checklist']),
                    'service' => $c['DiensteID'] ? concertServiceInfo($pdo, (int)$c['DiensteID']) : null, 'todos' => conTodos($pdo, $id),
                    'documents' => $docs->fetchAll(PDO::FETCH_ASSOC), 'activity' => $act->fetchAll(PDO::FETCH_ASSOC), 'policy' => $cfg['policy'], 'church' => conChurchVars()]);
        }
        if ($action === 'orgs') {
            $arch = !empty($_GET['archived']) ? 1 : 0;
            $st = $pdo->prepare("SELECT o.*, (SELECT COUNT(*) FROM Concerts c WHERE c.OrganizationID = o.id) AS ConcertCount,
                                        (SELECT MIN(x.Day) FROM ConcertDates x JOIN Concerts c ON c.id = x.ConcertID WHERE c.OrganizationID = o.id AND x.Day >= ? AND c.Status <> 'cancelled' AND c.Archived = 0) AS NextDay
                                   FROM ConcertOrganizations o WHERE o.Archived = ? ORDER BY o.Name");
            $st->execute([church_today(), $arch]);
            conOut(['orgs' => $st->fetchAll(PDO::FETCH_ASSOC), 'categories' => CON_CATEGORIES]);
        }
        if ($action === 'income') {
            // Saison = Juli bis Juni (wie „Concert Income 26-27"); Zuordnung über den (ersten) Aufführungstag
            $rows = conListRows($pdo, $cfg, "c.Status <> 'cancelled'", []);
            $seasonOf = function (?string $day): string { if (!$day) return ''; $y = (int)substr($day, 0, 4); $m = (int)substr($day, 5, 2); $s = $m >= 7 ? $y : $y - 1; return $s . '-' . substr((string)($s + 1), 2); };
            $seasons = [];
            foreach ($rows as &$r) { $r['Season'] = $seasonOf($r['PerformanceDay']); if ($r['Season'] !== '') $seasons[$r['Season']] = true; }
            unset($r);
            krsort($seasons);
            $want = (string)($_GET['season'] ?? '');
            if ($want === '' || !isset($seasons[$want])) $want = array_key_first($seasons) ?? '';
            $list = array_values(array_filter($rows, fn($r) => $r['Season'] === $want));
            usort($list, fn($a, $b) => strcmp((string)$a['PerformanceDay'], (string)$b['PerformanceDay']));
            $out = array_map(fn($r) => ['id' => (int)$r['id'], 'Day' => $r['PerformanceDay'], 'Title' => $r['Title'], 'OrgName' => $r['OrgName'], 'Status' => $r['Status'],
                                        'FeeTotal' => (float)$r['FeeTotal'], 'PaidAmount' => $r['PaidAmount'] !== null ? (float)$r['PaidAmount'] : null, 'PaidAt' => $r['PaidAt'], 'PaidRef' => $r['PaidRef'],
                                        'InvoicedAt' => $r['InvoicedAt'], 'Expenses' => $r['Expenses'] !== null ? (float)$r['Expenses'] : null, 'ExpensesNote' => $r['ExpensesNote']], $list);
            conOut(['season' => $want, 'seasons' => array_keys($seasons), 'rows' => $out]);
        }
        if ($action === 'services') conOut(['services' => concertServicesOnDay($pdo, (string)($_GET['day'] ?? ''), ['concert' => $id])]);
        if ($action === 'config') conOut($cfg + ['attendantRate' => CON_ATTENDANT_RATE, 'church' => conChurchVars(), 'defaults' => ['policy' => conDefaultPolicy(), 'fees' => conDefaultFees(), 'checklist' => conDefaultChecklist()]]);
        if ($action === 'upcoming') {
            $today = church_today();
            $rows = conListRows($pdo, $cfg, "c.Archived = 0 AND c.Status NOT IN ('cancelled', 'done')", []);
            $out = [];
            foreach ($rows as $r) {
                if (!$r['LastDay'] || $r['LastDay'] < $today) continue;
                $open = [];
                if (!$r['DocumentSentAt']) $open[] = 'document not sent';
                elseif (!$r['DocumentReceivedAt']) $open[] = 'not signed yet';
                if (!$r['InsuranceReceivedAt']) $open[] = 'insurance missing';
                if ($r['Checklist']['done'] < $r['Checklist']['total']) $open[] = ($r['Checklist']['total'] - $r['Checklist']['done']) . ' checklist items';
                $out[] = ['id' => (int)$r['id'], 'Title' => $r['Title'], 'OrgName' => $r['OrgName'], 'Day' => $r['PerformanceDay'], 'FirstDay' => $r['FirstDay'], 'Status' => $r['Status'], 'open' => $open];
            }
            usort($out, fn($a, $b) => strcmp((string)$a['Day'], (string)$b['Day']));
            conOut(['concerts' => array_slice($out, 0, 6)]);
        }
        if ($action === 'doc') {
            $st = $pdo->prepare("SELECT * FROM ConcertDocuments WHERE id = ?");
            $st->execute([$id]);
            $doc = $st->fetch(PDO::FETCH_ASSOC) ?: conFail('Document not found', 404);
            $path = conDir((int)$doc['ConcertID']) . '/' . basename((string)$doc['StoredName']);
            if (!is_file($path)) conFail('File missing', 404);
            header_remove('Content-Type');
            $mime = $doc['Mime'] ?: 'application/octet-stream';
            header('Content-Type: ' . $mime);
            header('X-Content-Type-Options: nosniff');
            header('X-Frame-Options: SAMEORIGIN');   // Vorschau im Fenster (iframe); kein CSP, sonst blockiert Chromes PDF-Viewer
            $name = preg_replace('/[^\w.\- ()]+/u', '_', (string)$doc['OrigName']) ?: 'document';
            $inline = empty($_GET['download']) && in_array($mime, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain'], true);
            header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . $name . '"');
            header('Content-Length: ' . filesize($path));
            readfile($path);
            exit;
        }
        conFail('Unknown action');
    }

    // ---------------------------------------------------------------- POST
    if ($action === 'upload') {
        $id = (int)($_POST['id'] ?? 0);
        $c = conRow($pdo, $id);
        $kind = isset(CON_DOC_KINDS[$_POST['kind'] ?? '']) ? $_POST['kind'] : 'other';
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) conFail('No file received' . (isset($f['error']) && $f['error'] === UPLOAD_ERR_INI_SIZE ? ' (larger than the server limit)' : ''));
        if ($f['size'] > 20 * 1024 * 1024) conFail('File larger than 20 MB');
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        if (!isset(CON_UPLOAD_EXT[$ext])) conFail('Please upload PDF, Word, text or an image');
        if (!church_upload_content_matches($f['tmp_name'], $ext)) conFail('The file content does not match its type');
        $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], conDir($id) . '/' . $stored)) conFail('File could not be stored', 500);
        $pdo->prepare("INSERT INTO ConcertDocuments (ConcertID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            ->execute([$id, $kind, $stored, mb_substr((string)$f['name'], 0, 255), CON_UPLOAD_EXT[$ext], (int)$f['size'], mb_substr(trim((string)($_POST['note'] ?? '')), 0, 255) ?: null, conNow(), $login]);
        $docId = (int)$pdo->lastInsertId();
        // Unterschriebene Fassung / Versicherung: Zeitstempel setzen (→ Checkliste, Status)
        if ($kind === 'signed' && !$c['DocumentReceivedAt']) $pdo->prepare("UPDATE Concerts SET DocumentReceivedAt = ? WHERE id = ?")->execute([conNow(), $id]);
        if ($kind === 'insurance') {
            if (!$c['InsuranceReceivedAt']) $pdo->prepare("UPDATE Concerts SET InsuranceReceivedAt = ? WHERE id = ?")->execute([conNow(), $id]);
            $until = conDateIso($_POST['insuranceUntil'] ?? '');
            if ($until) $pdo->prepare("UPDATE ConcertOrganizations SET InsuranceUntil = ? WHERE id = ?")->execute([$until, (int)$c['OrganizationID']]);
        }
        conLog($pdo, $id, 'document', CON_DOC_KINDS[$kind] . ' uploaded: ' . $f['name'], null, $login);
        conRefresh($pdo, $id, $cfg);
        conOut(['ok' => true, 'id' => $docId]);
    }

    $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);

    // -------- Organisationen
    if ($action === 'org_save') {
        $o = (array)($in['org'] ?? []);
        $vals = [];
        foreach (CON_ORG_FIELDS as $k => $max) {
            if (!array_key_exists($k, $o)) continue;
            $v = mb_substr(trim((string)$o[$k]), 0, $max);
            if ($k === 'Category' && !isset(CON_CATEGORIES[$v])) $v = 'professional';
            if ($k === 'InsuranceUntil') $v = conDateIso($v);
            if ($k === 'Email' && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) conFail('Invalid email address');
            $vals[$k] = $v === '' ? null : $v;
        }
        if ($id > 0) {
            conOrgRow($pdo, $id);
            if (isset($vals['Name']) && $vals['Name'] === null) conFail('Name is required');
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE ConcertOrganizations SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), conNow(), $login, $id]);
            }
        } else {
            if (empty($vals['Name'])) conFail('Name is required');
            $vals += ['Category' => 'professional'];
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO ConcertOrganizations (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), conNow(), $login]);
            $id = (int)$pdo->lastInsertId();
        }
        conOut(['ok' => true, 'id' => $id, 'org' => conOrgRow($pdo, $id)]);
    }
    if ($action === 'org_archive') {
        conOrgRow($pdo, $id);
        $pdo->prepare("UPDATE ConcertOrganizations SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, conNow(), $login, $id]);
        conOut(['ok' => true]);
    }
    if ($action === 'org_delete') {
        conOrgRow($pdo, $id);
        $n = $pdo->prepare("SELECT COUNT(*) FROM Concerts WHERE OrganizationID = ?");
        $n->execute([$id]);
        if ((int)$n->fetchColumn() > 0) conFail('This organization still has concerts — delete or move them first');
        $pdo->prepare("DELETE FROM ConcertOrganizations WHERE id = ?")->execute([$id]);
        conOut(['ok' => true]);
    }
    if ($action === 'config_save') conOut(['ok' => true] + conSaveConfig($pdo, $in, $login));

    // -------- Konzerte
    if ($action === 'save') {
        $f = (array)($in['fields'] ?? []);
        $vals = [];
        foreach (CON_FIELDS as $k => $max) {
            if (!array_key_exists($k, $f)) continue;
            $v = $f[$k];
            if ($k === 'AdmissionFee') { $vals[$k] = !empty($v) && $v !== '0' ? 1 : 0; continue; }
            $v = mb_substr(trim((string)$v), 0, $max);
            if ($k === 'Facility' && $v === '') $v = CON_FACILITIES[0];
            if ($k === 'RateCategory' && $v !== '' && !isset(CON_CATEGORIES[$v])) $v = '';
            if (in_array($k, ['InvoicedAt', 'PaidAt'], true)) $v = conDateIso($v) ?? '';
            if (in_array($k, ['PaidAmount', 'Expenses'], true)) $v = $v === '' ? '' : (string)round((float)str_replace([',', '$'], '', $v), 2);
            $vals[$k] = $v === '' ? null : $v;
        }
        if (array_key_exists('OrganizationID', $in)) {
            $oid = (int)$in['OrganizationID'];
            conOrgRow($pdo, $oid);
            $vals['OrganizationID'] = $oid;
        }
        $service = $in['service'] ?? null;
        if ($id > 0) {
            $c = conRow($pdo, $id);
            if (array_key_exists('Title', $vals) && $vals['Title'] === null) conFail('Title is required');
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE Concerts SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), conNow(), $login, $id]);
            }
            if (array_key_exists('PaidAt', $vals) && $vals['PaidAt'] && !$c['PaidAt']) conLog($pdo, $id, 'payment', 'Marked as paid' . (!empty($vals['PaidRef']) ? ' (' . $vals['PaidRef'] . ')' : ''), null, $login);
        } else {
            if (empty($vals['Title'])) conFail('Title is required');
            if (empty($vals['OrganizationID'])) conFail('Please choose an organization');
            $vals += ['Facility' => CON_FACILITIES[0], 'Status' => 'inquiry'];
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO Concerts (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), conNow(), $login]);
            $id = (int)$pdo->lastInsertId();
            conLog($pdo, $id, 'status', 'Concert created', null, $login);
            if ($service === null || $service === '') $service = 'new';   // ein neues Konzert mit Aufführungstermin kommt in den Kalender
        }
        // Termine: vollständige Liste ersetzt die alte (fehlende werden gelöscht)
        if (isset($in['dates']) && is_array($in['dates'])) {
            $keep = [];
            $ins = $pdo->prepare("INSERT INTO ConcertDates (ConcertID, Kind, Day, StartTime, EndTime, Attendant, Note) VALUES (?, ?, ?, ?, ?, ?, ?)");
            $upd = $pdo->prepare("UPDATE ConcertDates SET Kind = ?, Day = ?, StartTime = ?, EndTime = ?, Attendant = ?, Note = ? WHERE id = ? AND ConcertID = ?");
            foreach (array_slice($in['dates'], 0, 60) as $d) {
                if (!is_array($d)) continue;
                $day = conDateIso($d['Day'] ?? ''); $start = conTime($d['Start'] ?? ($d['StartTime'] ?? ''));
                if (!$day || !$start) continue;   // unvollständige Zeile fällt weg
                $end = conTime($d['End'] ?? ($d['EndTime'] ?? ''));
                $kind = isset(CON_DATE_KINDS[$d['Kind'] ?? '']) ? $d['Kind'] : 'rehearsal';
                $att = array_key_exists('Attendant', $d) ? (!empty($d['Attendant']) && $d['Attendant'] !== '0' ? 1 : 0) : 1;
                $note = mb_substr(trim((string)($d['Note'] ?? '')), 0, 255) ?: null;
                $did = (int)($d['id'] ?? 0);
                if ($did > 0) { $upd->execute([$kind, $day, $start, $end, $att, $note, $did, $id]); if ($upd->rowCount() >= 0) $keep[] = $did; }
                else { $ins->execute([$id, $kind, $day, $start, $end, $att, $note]); $keep[] = (int)$pdo->lastInsertId(); }
            }
            $pdo->prepare("DELETE FROM ConcertDates WHERE ConcertID = ?" . ($keep ? " AND id NOT IN (" . implode(',', $keep) . ")" : ''))->execute([$id]);
        }
        if (array_key_exists('feeOverrides', $in)) {
            $ov = conCleanOverrides((array)$in['feeOverrides']);
            $pdo->prepare("UPDATE Concerts SET FeeOverrides = ? WHERE id = ?")->execute([$ov ? json_encode($ov, JSON_UNESCAPED_UNICODE) : null, $id]);
        }
        conSyncService($pdo, $id, $service, $login);
        $c = conRefresh($pdo, $id, $cfg);
        conOut(['ok' => true, 'id' => $id, 'status' => $c['Status'], 'feeTotal' => $c['FeeTotal'], 'diensteId' => $c['DiensteID'] ? (int)$c['DiensteID'] : null]);
    }
    $c = conRow($pdo, $id);
    switch ($action) {
        case 'status': {
            $s = (string)($in['status'] ?? '');
            if (!isset(CON_STATUSES[$s])) conFail('Unknown status');
            $pdo->prepare("UPDATE Concerts SET Status = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([$s, conNow(), $login, $id]);
            if ($s !== $c['Status']) conLog($pdo, $id, 'status', 'Status: ' . CON_STATUSES[$s], null, $login);
            conOut(['ok' => true, 'status' => $s]);
        }
        case 'archive': {
            $pdo->prepare("UPDATE Concerts SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, conNow(), $login, $id]);
            conOut(['ok' => true]);
        }
        case 'delete': {
            foreach (glob(conDir($id) . '/*') ?: [] as $f) @unlink($f);
            @rmdir(conDir($id));
            foreach (['ConcertDates', 'ConcertDocuments', 'ConcertActivity'] as $t) $pdo->prepare("DELETE FROM $t WHERE ConcertID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM Concerts WHERE id = ?")->execute([$id]);
            // Den Dienst nur auf Wunsch und nur, wenn er weder Musik noch Besetzung trägt
            $serviceDeleted = !empty($c['DiensteID']) && !empty($in['deleteService']) && concertServiceDelete($pdo, (int)$c['DiensteID']);
            conOut(['ok' => true, 'serviceDeleted' => $serviceDeleted]);
        }
        case 'link': {
            conLinkService($pdo, $id, (int)($in['diensteId'] ?? 0), $login);
            $c = conRefresh($pdo, $id, $cfg);
            conOut(['ok' => true, 'diensteId' => (int)$c['DiensteID']]);
        }
        case 'unlink': {
            $pdo->prepare("UPDATE Concerts SET DiensteID = NULL, modified_at = ?, modified_by = ? WHERE id = ?")->execute([conNow(), $login, $id]);
            conLog($pdo, $id, 'status', 'Removed from Services (the service itself stays)', null, $login);
            conOut(['ok' => true]);
        }
        case 'checklist': {
            // Ein Punkt: done und/oder comment; Auto-Punkte setzen den Zeitstempel
            $key = (string)($in['key'] ?? '');
            $tpl = null;
            foreach ($cfg['checklist'] as $t) if ($t['key'] === $key) $tpl = $t;
            if (!$tpl) conFail('Unknown checklist item');
            $saved = json_decode((string)$c['Checklist'], true) ?: [];
            $row = (array)($saved[$key] ?? []);
            if (array_key_exists('comment', $in)) $row['comment'] = mb_substr(trim((string)$in['comment']), 0, 500);
            if (array_key_exists('done', $in)) {
                $done = !empty($in['done']);
                if ($tpl['auto']) {
                    $col = CON_AUTO_ITEMS[$key];
                    $val = $done ? ($col === 'PaidAt' ? church_today() : conNow()) : null;
                    $pdo->prepare("UPDATE Concerts SET `$col` = ? WHERE id = ?")->execute([$val, $id]);
                } else {
                    $row['done'] = $done; $row['by'] = $login; $row['at'] = conNow();
                }
                conLog($pdo, $id, 'checklist', ($done ? '✓ ' : '○ ') . $tpl['label'], null, $login);
            }
            $saved[$key] = $row;
            $pdo->prepare("UPDATE Concerts SET Checklist = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([json_encode($saved, JSON_UNESCAPED_UNICODE), conNow(), $login, $id]);
            $c = conRefresh($pdo, $id, $cfg);
            conOut(['ok' => true, 'checklist' => conChecklist($c, $cfg['checklist']), 'status' => $c['Status']]);
        }
        case 'todo_save': {
            $tid = conTodoSave($pdo, $id, (int)($in['todoId'] ?? 0), $in, $userId, $login);
            if (empty($in['todoId'])) conLog($pdo, $id, 'checklist', '＋ To-do: ' . mb_substr(trim((string)($in['what'] ?? '')), 0, 200), null, $login);
            conOut(['ok' => true, 'todoId' => $tid, 'todos' => conTodos($pdo, $id)]);
        }
        case 'todo_done': {
            $tid = (int)($in['todoId'] ?? 0);
            $st = $pdo->prepare("SELECT What FROM ToDo WHERE id = ? AND Note LIKE ?");
            $st->execute([$tid, '%' . conTodoMark($id) . '%']);
            $what = $st->fetchColumn();
            if ($what === false) conFail('To-do not found');
            $done = !empty($in['done']);
            $pdo->prepare("UPDATE ToDo SET Status = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$done ? 'done' : 'open', $login, $tid]);
            conLog($pdo, $id, 'checklist', ($done ? '✓ To-do: ' : '○ To-do: ') . $what, null, $login);
            conOut(['ok' => true, 'todos' => conTodos($pdo, $id)]);
        }
        case 'todo_delete': {
            $tid = (int)($in['todoId'] ?? 0);
            $pdo->prepare("DELETE FROM ToDo WHERE id = ? AND Note LIKE ?")->execute([$tid, '%' . conTodoMark($id) . '%']);
            conOut(['ok' => true, 'todos' => conTodos($pdo, $id)]);
        }
        case 'note': {
            $body = trim((string)($in['body'] ?? ''));
            if ($body === '') conFail('Empty note');
            conLog($pdo, $id, 'note', null, mb_substr($body, 0, 5000), $login);
            conOut(['ok' => true]);
        }
        case 'store_pdf': {
            // Erzeugtes Facilities Use Document ablegen (Base64 aus dem Browser), ohne Versand
            $bytes = base64_decode((string)($in['pdf'] ?? ''), true);
            if (!$bytes || strncmp($bytes, '%PDF', 4) !== 0) conFail('No PDF received');
            if (strlen($bytes) > 15 * 1024 * 1024) conFail('PDF too large');
            $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.pdf';
            file_put_contents(conDir($id) . '/' . $stored, $bytes);
            $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 255) ?: 'Facilities Use Document.pdf';
            $pdo->prepare("INSERT INTO ConcertDocuments (ConcertID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, 'agreement', ?, ?, 'application/pdf', ?, ?, ?, ?)")
                ->execute([$id, $stored, $name, strlen($bytes), 'Generated in the app', conNow(), $login]);
            conLog($pdo, $id, 'document', 'Facilities Use Document generated', null, $login);
            conOut(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
        }
        case 'doc_delete': {
            $st = $pdo->prepare("SELECT * FROM ConcertDocuments WHERE id = ? AND ConcertID = ?");
            $st->execute([(int)($in['docId'] ?? 0), $id]);
            $doc = $st->fetch(PDO::FETCH_ASSOC) ?: conFail('Document not found', 404);
            @unlink(conDir($id) . '/' . basename((string)$doc['StoredName']));
            $pdo->prepare("DELETE FROM ConcertDocuments WHERE id = ?")->execute([(int)$doc['id']]);
            conLog($pdo, $id, 'document', 'Removed: ' . $doc['OrigName'], null, $login);
            conOut(['ok' => true]);
        }
        case 'email': {
            // Mail an die Organisation, vom eigenen Google-Konto; optional das erzeugte PDF als Anhang (wird zugleich abgelegt)
            $to = trim((string)($in['to'] ?? $c['OrgEmail'] ?? ''));
            if (!filter_var($to, FILTER_VALIDATE_EMAIL)) conFail('Please enter a valid email address for the organization');
            $subject = trim((string)($in['subject'] ?? ''));
            $body = trim((string)($in['body'] ?? ''));
            if ($subject === '' || $body === '') conFail('Subject and message are required');
            $cc = array_values(array_filter(array_map('trim', preg_split('/[,;\s]+/', (string)($in['cc'] ?? ''))), fn($e) => filter_var($e, FILTER_VALIDATE_EMAIL)));
            require_once __DIR__ . '/mail-helper.php';
            $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br(htmlspecialchars($body, ENT_QUOTES, 'UTF-8')) . '</div>';
            $text = $body;
            if (!empty($in['signature'])) {
                require_once __DIR__ . '/email-signature-lib.php';
                if ($sig = esForUser($pdo, $userId)) { $html .= $sig['html']; $text .= "\n\n" . $sig['text']; }
            }
            $extra = ['asUser' => $userId, 'noFamilyCopy' => true];
            if ($cc) $extra['cc'] = $cc;
            $pdfBytes = null; $pdfName = '';
            if (!empty($in['pdf'])) {
                $pdfBytes = base64_decode((string)$in['pdf'], true);
                if (!$pdfBytes || strncmp($pdfBytes, '%PDF', 4) !== 0) conFail('The PDF attachment could not be read');
                $pdfName = mb_substr(trim((string)($in['pdfName'] ?? '')), 0, 200) ?: 'Facilities Use Document.pdf';
                $extra['attachments'] = [['data' => $pdfBytes, 'name' => $pdfName, 'mime' => 'application/pdf']];
            }
            $res = sendChurchMail([$to], mb_substr($subject, 0, 200), $html, $text, $extra);
            if (empty($res['ok'])) conFail(($res['http'] ?? 0) === 403 ? $res['error'] : 'Email could not be sent: ' . ($res['error'] ?? 'unknown error'), ($res['http'] ?? 0) === 403 ? 403 : 502);
            conLog($pdo, $id, 'email', $subject . ' → ' . $to . ($pdfName ? ' (+ ' . $pdfName . ')' : ''), $body, $login);
            if ($pdfBytes) {
                $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.pdf';
                file_put_contents(conDir($id) . '/' . $stored, $pdfBytes);
                $pdo->prepare("INSERT INTO ConcertDocuments (ConcertID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, 'agreement', ?, ?, 'application/pdf', ?, ?, ?, ?)")
                    ->execute([$id, $stored, $pdfName, strlen($pdfBytes), 'Sent to ' . $to, conNow(), $login]);
                $pdo->prepare("UPDATE Concerts SET DocumentSentAt = ? WHERE id = ?")->execute([conNow(), $id]);
            }
            $c = conRefresh($pdo, $id, $cfg);
            conOut(['ok' => true, 'status' => $c['Status']]);
        }
    }
    conFail('Unknown action');
} catch (Throwable $e) {
    error_log('[concerts] ' . $e->getMessage());
    conFail('Server error: ' . $e->getMessage(), 500);
}
