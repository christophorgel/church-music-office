<?php
/**
 * api/organ-recitals.php — Reiter „Our series" im Menü Concerts (seit 12.10.2026 als „Organ Recitals", seit 18.10.2026
 * unter Concerts; nur oberster Admin): eigene Orgelkonzert-Reihe. Recitals je Saison (Juli–Juni) mit Kosten Gage + Flug +
 * Hotel (Nächte × Preis) + Sonstiges, Budget je Saison, und ein Pool interessanter Organisten mit Gagenvorstellung.
 *
 * Kalender: ein Recital mit Datum hängt an genau einem Dienst vom Typ Concert (Recitals.DiensteID, Migration 197,
 * api/concert-service-lib.php). Der Dienst ist die Kalenderwahrheit (Services, Jahresplan, Kalender-Feed); das Modul
 * legt ihn beim Anlegen mit an oder verknüpft einen bestehenden Concert-Dienst am selben Tag und schreibt Datum, Uhrzeit
 * und Titel durch. Recitals von vor der Umstellung haben DiensteID NULL, bis sie im Modul verknüpft werden.
 *
 * GET  ?action=list[&season=|all][&archived=1] → Recitals einer Saison (all = alle Saisons, Standard der Ansicht) + Budget(s) + Organisten-Auswahl
 * GET  ?action=pool[&archived=1]       → Organisten mit Recital-Zahl und letztem/nächstem Recital
 * GET  ?action=churches[&archived=1]   → andere Kirchen mit Orgelkonzert-Reihe (Reiter „Other churches", seit 10.11.2026)
 * GET  ?action=settings                → Standardwerte + Budgets
 * GET  ?action=services&day=[&id=]     → Concert-Dienste dieses Tages zur Verknüpfung (id = eigenes Recital)
 * GET  ?action=service&id=             → der Dienst eines Recitals (Tag, Uhrzeit, Titel, ob er gelöscht werden dürfte)
 * POST JSON {action: save|delete|archive|link|unlink|organist_save|organist_delete|organist_archive|church_save|church_delete|church_archive|settings_save|budget_save, …}
 *   save:   fields{…}, dazu service: 'new' (Dienst anlegen) | <DiensteID> (bestehenden verknüpfen); neues Recital mit Datum ohne Angabe = 'new'
 *           performers: [{id?, OrganistID, Role, Fee, FeePaidAt}] — ersetzt die weiteren Mitwirkenden (fehlt das Feld, bleiben sie)
 *
 * Weitere Mitwirkende (seit 11.11.2026, Tabelle RecitalPerformers, Migration 218): Duo, Orgel + Instrument, Live-Malerei zur
 * Improvisation — je Person aus dem Pool mit Rolle und eigenem Honorar. Flug, Hotel und Sonstiges bleiben gemeinsam am Recital,
 * die Kosten zählen alle Honorare (recCosts), Namen stehen mit „&“ im Dienst-Titel.
 *   delete: deleteService: true löscht den Dienst mit, wenn er keine Musik/Besetzung trägt
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/concert-service-lib.php';

// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben ($_SESSION bleibt lesbar, nur die Sperre fällt)
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage organ recitals', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : '');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

// In planning / Invited = noch nicht bestätigt: der Dienst steht dann als „Tentative" in Services und im Kalender-Feed
const REC_STATUSES = ['planned' => 'In planning', 'invited' => 'Invited', 'confirmed' => 'Confirmed', 'contracted' => 'Contract signed', 'done' => 'Done', 'cancelled' => 'Cancelled'];
const REC_TENTATIVE = ['planned', 'invited'];
const REC_POOL_STATUSES = ['idea' => 'Idea', 'contacted' => 'Contacted', 'interested' => 'Interested', 'booked' => 'Booked', 'declined' => 'Not available'];
// Feld => [Art, Max-Länge]
const REC_FIELDS = [
    'Season' => ['season', 7], 'OrganistID' => ['int', 0], 'Title' => ['text', 200], 'Day' => ['date', 0], 'StartTime' => ['time', 0],
    'Status' => ['status', 0], 'Fee' => ['money', 0], 'FeePaidAt' => ['date', 0], 'Flight' => ['money', 0], 'FlightNote' => ['text', 255],
    'FlightBooked' => ['bool', 0], 'HotelNights' => ['int', 0], 'HotelRate' => ['money', 0], 'HotelName' => ['text', 160], 'HotelBooked' => ['bool', 0],
    'OtherCost' => ['money', 0], 'OtherNote' => ['text', 255], 'Program' => ['text', 20000], 'Notes' => ['text', 20000],
];
const REC_ORGANIST_FIELDS = [
    'FirstName' => 120, 'LastName' => 120, 'City' => 120, 'Country' => 80, 'HomeAirport' => 10, 'Email' => 255, 'Phone' => 60, 'Website' => 255,
    'Agency' => 160, 'AgentName' => 160, 'AgentEmail' => 255, 'FeeExpected' => 0, 'FeeNote' => 255, 'Specialty' => 255, 'Status' => 0, 'Rating' => 0, 'Notes' => 20000,
];
// Andere Kirchen mit Orgelkonzert-Reihe (Reiter „Other churches", Migration 217)
const REC_CHURCH_FIELDS = [
    'Name' => 200, 'City' => 120, 'State' => 80, 'SeriesName' => 200, 'Schedule' => 200, 'Organ' => 255, 'Website' => 255,
    'ContactName' => 160, 'ContactEmail' => 255, 'Phone' => 60, 'Notes' => 20000,
];

function recOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function recFail(string $msg, int $code = 400): never { recOut(['error' => $msg], $code); }
function recNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }

/** Saison Juli–Juni: 2027-03-14 → „2026-27". */
function recSeasonOf(string $day): string {
    $y = (int)substr($day, 0, 4); $m = (int)substr($day, 5, 2);
    $start = $m >= 7 ? $y : $y - 1;
    return sprintf('%d-%02d', $start, ($start + 1) % 100);
}
function recValidSeason($v): ?string { $v = trim((string)$v); return preg_match('/^(\d{4})-(\d{2})$/', $v, $m) && (int)$m[2] === ((int)$m[1] + 1) % 100 ? $v : null; }
function recMoney($v): ?string {
    $v = str_replace([',', '$', ' '], '', trim((string)$v));
    if ($v === '') return null;
    if (!is_numeric($v) || (float)$v < 0) recFail('Amounts must be numbers');
    return number_format((float)$v, 2, '.', '');
}
function recDate($v): ?string { $v = trim((string)$v); return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null; }
function recTime($v): ?string { $v = trim((string)$v); return preg_match('/^(\d{1,2}):(\d{2})/', $v, $m) && (int)$m[1] < 24 && (int)$m[2] < 60 ? sprintf('%02d:%02d:00', $m[1], $m[2]) : null; }

/** Kosten eines Recitals: Gage (Organist + weitere Mitwirkende aus $r['Performers']) + Flug + Hotel (Nächte × Preis) + Sonstiges. */
function recCosts(array $r): array {
    $hotel = (float)($r['HotelNights'] ?? 0) * (float)($r['HotelRate'] ?? 0);
    $fee = (float)($r['Fee'] ?? 0);
    foreach ((array)($r['Performers'] ?? []) as $p) $fee += (float)($p['Fee'] ?? 0);
    $c = ['fee' => round($fee, 2), 'flight' => (float)($r['Flight'] ?? 0), 'hotel' => round($hotel, 2), 'other' => (float)($r['OtherCost'] ?? 0)];
    $c['total'] = round(array_sum($c), 2);
    return $c;
}

// ---------- Einstellungen (AppConfig organ_recitals_settings)
function recDefaultSettings(): array {
    return ['nights' => 2, 'hotelRate' => 160, 'flightDomestic' => 450, 'flightInternational' => 1400, 'budgets' => (object)[]];
}
function recSettings(PDO $pdo): array {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'organ_recitals_settings' ORDER BY id DESC LIMIT 1");
    $st->execute();
    $d = json_decode((string)$st->fetchColumn(), true);
    return recCleanSettings(is_array($d) ? $d : []);
}
function recCleanSettings(array $in): array {
    $d = recDefaultSettings();
    $num = fn($k) => isset($in[$k]) && is_numeric($in[$k]) && (float)$in[$k] >= 0 ? (float)$in[$k] : $d[$k];
    $budgets = [];
    foreach ((array)($in['budgets'] ?? []) as $s => $v) {
        if (recValidSeason($s) && is_numeric($v) && (float)$v >= 0) $budgets[$s] = (float)$v;
    }
    ksort($budgets);
    return ['nights' => (int)$num('nights'), 'hotelRate' => $num('hotelRate'), 'flightDomestic' => $num('flightDomestic'),
            'flightInternational' => $num('flightInternational'), 'budgets' => $budgets ?: (object)[]];
}
function recSaveSettings(PDO $pdo, array $s, string $login): array {
    $s = recCleanSettings($s);
    $v = json_encode($s, JSON_UNESCAPED_UNICODE);
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = 'organ_recitals_settings'");
    $upd->execute([$v, $login]);
    if ($upd->rowCount() === 0) {
        $chk = $pdo->query("SELECT 1 FROM AppConfig WHERE `Key` = 'organ_recitals_settings'")->fetchColumn();
        if (!$chk) $pdo->prepare("INSERT INTO AppConfig (created_at, created_by, `Key`, `Value`, `Type`, Category, Label) VALUES (NOW(), ?, 'organ_recitals_settings', ?, 'json', 'organ_recitals', 'Organ recital defaults and budgets')")
                       ->execute([$login, $v]);
    }
    return $s;
}

function recOrganistName(array $o): string { return trim(($o['FirstName'] ?? '') . ' ' . ($o['LastName'] ?? '')); }

/** Weitere Mitwirkende je Recital (RecitalID => Liste mit Namen aus dem Pool), in ihrer Reihenfolge. */
function recPerformers(PDO $pdo, array $recitalIds): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', $recitalIds))));
    if (!$ids) return [];
    $st = $pdo->prepare("SELECT p.id, p.RecitalID, p.OrganistID, p.Role, p.Fee, p.FeePaidAt, p.SortOrder, o.FirstName, o.LastName, o.City, o.Country
                           FROM RecitalPerformers p LEFT JOIN RecitalOrganists o ON o.id = p.OrganistID
                          WHERE p.RecitalID IN (" . implode(',', array_fill(0, count($ids), '?')) . ") ORDER BY p.RecitalID, p.SortOrder, p.id");
    $st->execute($ids);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $p) $out[(int)$p['RecitalID']][] = $p + ['Name' => recOrganistName($p)];
    return $out;
}
/** Recital für die Antwort: mit Mitwirkenden und Kosten. */
function recFull(PDO $pdo, array $r): array {
    $r['Performers'] = recPerformers($pdo, [(int)$r['id']])[(int)$r['id']] ?? [];
    return $r + ['Costs' => recCosts($r)];
}

/** Titel des Dienstes (Dienste.Feast): „Organ Recital: Olivier Latry" bzw. der eigene Titel mit Organist und Mitwirkenden („A & B"). */
function recServiceTitle(PDO $pdo, array $r): string {
    $names = [];
    if (!empty($r['OrganistID'])) {
        $o = $pdo->prepare("SELECT FirstName, LastName FROM RecitalOrganists WHERE id = ?");
        $o->execute([(int)$r['OrganistID']]);
        $names[] = recOrganistName($o->fetch(PDO::FETCH_ASSOC) ?: []);
    }
    if (!empty($r['id'])) foreach (recPerformers($pdo, [(int)$r['id']])[(int)$r['id']] ?? [] as $p) $names[] = $p['Name'];
    $who = implode(' & ', array_values(array_unique(array_filter($names, fn($n) => $n !== ''))));
    return ($r['Title'] ?: 'Organ Recital') . ($who !== '' ? ': ' . $who : '');
}

/**
 * Weitere Mitwirkende prüfen, bevor irgendetwas geschrieben wird: jede Zeile braucht eine Person aus dem Pool, dieselbe
 * Person nur einmal und nicht zugleich als Organist ($organistId) des Recitals. Liefert [id, OrganistID, Role, Fee, FeePaidAt].
 */
function recCleanPerformers(PDO $pdo, array $list, int $organistId): array {
    if (count($list) > 12) recFail('At most 12 additional performers');
    $seen = []; $out = [];
    foreach ($list as $p) {
        $p = (array)$p;
        $oid = (int)($p['OrganistID'] ?? 0);
        if ($oid <= 0) continue;   // leere Zeile
        recOrganistRow($pdo, $oid);
        if ($oid === $organistId) recFail('The organist of the recital is already listed — choose another person for the additional performers');
        if (isset($seen[$oid])) recFail('Each performer only once, please');
        $seen[$oid] = true;
        $role = mb_substr(trim((string)($p['Role'] ?? '')), 0, 120);
        $out[] = [(int)($p['id'] ?? 0), $oid, $role === '' ? null : $role, recMoney($p['Fee'] ?? ''), recDate($p['FeePaidAt'] ?? '')];
    }
    return $out;
}

/** Geprüfte Mitwirkende (recCleanPerformers) schreiben: vorhandene (id) aktualisieren, neue anlegen, fehlende löschen. */
function recSavePerformers(PDO $pdo, int $recitalId, array $clean, string $login): void {
    $have = [];
    $st = $pdo->prepare("SELECT id FROM RecitalPerformers WHERE RecitalID = ?");
    $st->execute([$recitalId]);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $pid) $have[(int)$pid] = true;
    $keep = []; $order = 0;
    foreach ($clean as [$pid, $oid, $role, $fee, $paid]) {
        $vals = [$oid, $role, $fee, $paid, $order++];
        if ($pid && isset($have[$pid])) {
            $pdo->prepare("UPDATE RecitalPerformers SET OrganistID = ?, Role = ?, Fee = ?, FeePaidAt = ?, SortOrder = ?, modified_at = ?, modified_by = ? WHERE id = ? AND RecitalID = ?")
                ->execute([...$vals, recNow(), $login, $pid, $recitalId]);
            $keep[$pid] = true;
        } else {
            $pdo->prepare("INSERT INTO RecitalPerformers (RecitalID, OrganistID, Role, Fee, FeePaidAt, SortOrder, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                ->execute([$recitalId, ...$vals, recNow(), $login]);
        }
    }
    foreach (array_keys($have) as $pid) {
        if (!isset($keep[$pid])) $pdo->prepare("DELETE FROM RecitalPerformers WHERE id = ? AND RecitalID = ?")->execute([$pid, $recitalId]);
    }
}
const REC_SERVICE_NOTE = 'Organ recital series — costs, program and organist under Concerts → Our series in the app.';

/**
 * Nach dem Speichern: Dienst nachziehen. Mit Dienst → Datum/Uhrzeit/Titel durchschreiben. Ohne Dienst, mit Datum und
 * $service = 'new' → anlegen, numerisch → bestehenden Concert-Dienst verknüpfen (der Dienst gibt dann Datum und Uhrzeit vor).
 */
function recSyncService(PDO $pdo, int $id, $service, string $login): void {
    $r = recRow($pdo, $id);
    if (!empty($r['DiensteID'])) {
        if (!concertServiceInfo($pdo, (int)$r['DiensteID'])) { $pdo->prepare("UPDATE Recitals SET DiensteID = NULL WHERE id = ?")->execute([$id]); return; }   // Dienst in Services gelöscht
        concertServiceSync($pdo, (int)$r['DiensteID'], $r['Day'], $r['StartTime'], recServiceTitle($pdo, $r));
        concertServiceSetTentative($pdo, (int)$r['DiensteID'], in_array($r['Status'], REC_TENTATIVE, true));
        return;
    }
    if (empty($r['Day']) || $service === null || $service === '' || $service === 'none') return;
    if (is_numeric($service)) { recLinkService($pdo, $id, (int)$service, $login); return; }
    $did = concertServiceCreate($pdo, $r['Day'], $r['StartTime'], recServiceTitle($pdo, $r), $login, REC_SERVICE_NOTE);
    $pdo->prepare("UPDATE Recitals SET DiensteID = ? WHERE id = ?")->execute([$did, $id]);
    concertServiceSetTentative($pdo, $did, in_array($r['Status'], REC_TENTATIVE, true));
}

/** Bestehenden Concert-Dienst verknüpfen: der Dienst gibt Datum und Uhrzeit vor, ein fehlender Recital-Titel kommt vom Dienst, danach Titel durchschreiben. */
function recLinkService(PDO $pdo, int $id, int $diensteId, string $login): void {
    $err = concertServiceLinkError($pdo, $diensteId, ['recital' => $id]);
    if ($err) recFail($err);
    $info = concertServiceInfo($pdo, $diensteId);
    $r = recRow($pdo, $id);
    // Ein Dienst-Titel wie „Organ Recital" oder „Organ Recital: Name" ist keiner, den das Recital übernehmen müsste
    $title = $r['Title'] ?: (preg_match('/^Organ Recital(:.*)?$/i', $info['title']) || $info['title'] === '' ? null : $info['title']);
    $pdo->prepare("UPDATE Recitals SET DiensteID = ?, Day = ?, StartTime = ?, Season = ?, Title = ?, modified_at = ?, modified_by = ? WHERE id = ?")
        ->execute([$diensteId, $info['day'], $info['time'] !== '' ? $info['time'] . ':00' : $r['StartTime'], recSeasonOf($info['day']), $title, recNow(), $login, $id]);
    $r = recRow($pdo, $id);
    concertServiceSync($pdo, $diensteId, null, null, recServiceTitle($pdo, $r));
    concertServiceSetTentative($pdo, $diensteId, in_array($r['Status'], REC_TENTATIVE, true));
}

function recRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM Recitals WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: recFail('Recital not found', 404);
}
function recOrganistRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM RecitalOrganists WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: recFail('Organist not found', 404);
}
function recChurchRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM RecitalChurches WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: recFail('Church not found', 404);
}

/** Saisons zur Auswahl: alle mit Recitals oder Budget, dazu die laufende und die zwei folgenden. */
function recSeasons(PDO $pdo, array $settings): array {
    $cur = recSeasonOf(church_today());
    $y = (int)substr($cur, 0, 4);
    $list = [$cur, sprintf('%d-%02d', $y + 1, ($y + 2) % 100), sprintf('%d-%02d', $y + 2, ($y + 3) % 100)];
    foreach ($pdo->query("SELECT DISTINCT Season FROM Recitals")->fetchAll(PDO::FETCH_COLUMN) as $s) $list[] = $s;
    foreach (array_keys((array)$settings['budgets']) as $s) $list[] = $s;
    $list = array_values(array_unique(array_filter($list, 'recValidSeason')));
    sort($list);
    return $list;
}

try {
    if ($method === 'GET') {
        $settings = recSettings($pdo);
        if ($action === 'list') {
            $seasons = recSeasons($pdo, $settings);
            // Ohne Wahl: Saison des nächsten Recitals, sonst die laufende
            $next = $pdo->prepare("SELECT Season FROM Recitals WHERE Archived = 0 AND Status <> 'cancelled' AND Day >= ? ORDER BY Day LIMIT 1");
            $next->execute([church_today()]);
            $all = ($_GET['season'] ?? '') === 'all';
            $season = $all ? 'all' : (recValidSeason($_GET['season'] ?? '') ?? (recValidSeason($next->fetchColumn()) ?? recSeasonOf(church_today())));
            $arch = !empty($_GET['archived']) ? 1 : 0;
            $st = $pdo->prepare("SELECT r.*, o.FirstName, o.LastName, o.City, o.Country, o.HomeAirport, o.Agency
                                   FROM Recitals r LEFT JOIN RecitalOrganists o ON o.id = r.OrganistID
                                  WHERE (? = 'all' OR r.Season = ?) AND r.Archived = ? ORDER BY r.Season, r.Day IS NULL, r.Day, r.StartTime, r.id");
            $st->execute([$season, $season, $arch]);
            $rows = $st->fetchAll(PDO::FETCH_ASSOC);
            $perf = recPerformers($pdo, array_column($rows, 'id'));
            $rows = array_map(function ($r) use ($perf) {
                $r['Performers'] = $perf[(int)$r['id']] ?? [];
                return $r + ['OrganistName' => recOrganistName($r), 'Costs' => recCosts($r)];
            }, $rows);
            $cnt = $pdo->prepare("SELECT Archived, COUNT(*) n FROM Recitals WHERE (? = 'all' OR Season = ?) GROUP BY Archived");
            $cnt->execute([$season, $season]);
            $counts = $cnt->fetchAll(PDO::FETCH_KEY_PAIR);
            $organists = $pdo->query("SELECT id, FirstName, LastName, City, Country, HomeAirport, FeeExpected, Status FROM RecitalOrganists WHERE Archived = 0 ORDER BY LastName, FirstName")->fetchAll(PDO::FETCH_ASSOC);
            recOut(['season' => $season, 'currentSeason' => recSeasonOf(church_today()), 'seasons' => $seasons, 'recitals' => $rows,
                    'budget' => $all ? null : (((array)$settings['budgets'])[$season] ?? null), 'budgets' => $settings['budgets'],
                    'counts' => ['active' => (int)($counts[0] ?? 0), 'archived' => (int)($counts[1] ?? 0)], 'organists' => $organists,
                    'statuses' => REC_STATUSES, 'poolStatuses' => REC_POOL_STATUSES, 'settings' => $settings, 'today' => church_today()]);
        }
        if ($action === 'pool') {
            $arch = !empty($_GET['archived']) ? 1 : 0;
            $today = church_today();
            // Auftritte zählen als Organist oder als weitere Mitwirkende
            $mine = "(r.OrganistID = o.id OR EXISTS (SELECT 1 FROM RecitalPerformers p WHERE p.RecitalID = r.id AND p.OrganistID = o.id))";
            $st = $pdo->prepare("SELECT o.*,
                    (SELECT COUNT(*) FROM Recitals r WHERE $mine AND r.Status <> 'cancelled') AS RecitalCount,
                    (SELECT MAX(r.Day) FROM Recitals r WHERE $mine AND r.Status <> 'cancelled' AND r.Day < ?) AS LastDay,
                    (SELECT MIN(r.Day) FROM Recitals r WHERE $mine AND r.Status <> 'cancelled' AND r.Day >= ?) AS NextDay
                  FROM RecitalOrganists o WHERE o.Archived = ? ORDER BY o.LastName, o.FirstName");
            $st->execute([$today, $today, $arch]);
            $counts = $pdo->query("SELECT Archived, COUNT(*) n FROM RecitalOrganists GROUP BY Archived")->fetchAll(PDO::FETCH_KEY_PAIR);
            recOut(['organists' => $st->fetchAll(PDO::FETCH_ASSOC), 'counts' => ['active' => (int)($counts[0] ?? 0), 'archived' => (int)($counts[1] ?? 0)],
                    'poolStatuses' => REC_POOL_STATUSES, 'statuses' => REC_STATUSES, 'settings' => $settings, 'seasons' => recSeasons($pdo, $settings), 'today' => $today]);
        }
        if ($action === 'churches') {
            $st = $pdo->prepare("SELECT * FROM RecitalChurches WHERE Archived = ? ORDER BY Name");
            $st->execute([!empty($_GET['archived']) ? 1 : 0]);
            $counts = $pdo->query("SELECT Archived, COUNT(*) n FROM RecitalChurches GROUP BY Archived")->fetchAll(PDO::FETCH_KEY_PAIR);
            recOut(['churches' => $st->fetchAll(PDO::FETCH_ASSOC), 'counts' => ['active' => (int)($counts[0] ?? 0), 'archived' => (int)($counts[1] ?? 0)], 'today' => church_today()]);
        }
        if ($action === 'settings') recOut(['settings' => $settings, 'seasons' => recSeasons($pdo, $settings)]);
        if ($action === 'services') recOut(['services' => concertServicesOnDay($pdo, (string)($_GET['day'] ?? ''), ['recital' => (int)($_GET['id'] ?? 0)])]);
        if ($action === 'service') {
            $r = recRow($pdo, (int)($_GET['id'] ?? 0));
            recOut(['service' => $r['DiensteID'] ? concertServiceInfo($pdo, (int)$r['DiensteID']) : null]);
        }
        recFail('Unknown action');
    }

    $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);

    // -------- Recitals
    if ($action === 'save') {
        $f = (array)($in['fields'] ?? []);
        $vals = [];
        foreach (REC_FIELDS as $k => [$kind, $max]) {
            if (!array_key_exists($k, $f)) continue;
            $v = $f[$k];
            $vals[$k] = match ($kind) {
                'season' => recValidSeason($v) ?? recFail('Invalid season'),
                'int' => ($n = (int)$v) > 0 ? $n : null,
                'date' => recDate($v),
                'time' => recTime($v),
                'money' => recMoney($v),
                'bool' => !empty($v) ? 1 : 0,
                'status' => isset(REC_STATUSES[$v]) ? $v : 'planned',
                default => ($t = mb_substr(trim((string)$v), 0, $max)) === '' ? null : $t,
            };
        }
        if (!empty($vals['OrganistID'])) recOrganistRow($pdo, (int)$vals['OrganistID']);
        // Ein Datum legt die Saison fest
        if (!empty($vals['Day'])) $vals['Season'] = recSeasonOf($vals['Day']);
        $service = $in['service'] ?? null;
        // Mitwirkende vor dem ersten Schreiben prüfen (Organist = neuer Wert, sonst der bisherige)
        $perfClean = null;
        if (array_key_exists('performers', $in)) {
            $orgAfter = array_key_exists('OrganistID', $vals) ? (int)$vals['OrganistID'] : ($id ? (int)(recRow($pdo, $id)['OrganistID'] ?? 0) : 0);
            $perfClean = recCleanPerformers($pdo, (array)$in['performers'], $orgAfter);
        } elseif ($id && array_key_exists('OrganistID', $vals) && $vals['OrganistID']) {
            $dup = $pdo->prepare("SELECT 1 FROM RecitalPerformers WHERE RecitalID = ? AND OrganistID = ?");
            $dup->execute([$id, (int)$vals['OrganistID']]);
            if ($dup->fetchColumn()) recFail('This person is already listed as an additional performer');
        }
        if ($id) {
            $before = recRow($pdo, $id);
            // Der Dienst braucht einen Tag: ein Recital in Services verliert sein Datum nicht
            if (!empty($before['DiensteID']) && array_key_exists('Day', $vals) && $vals['Day'] === null) recFail('A recital that is in Services needs a date. Remove it from Services first.');
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE Recitals SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), recNow(), $login, $id]);
            }
        } else {
            if (empty($vals['Season'])) $vals['Season'] = recSeasonOf(church_today());
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO Recitals (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), recNow(), $login]);
            $id = (int)$pdo->lastInsertId();
            if ($service === null || $service === '') $service = 'new';   // ein neues Recital mit Datum kommt in den Kalender
        }
        if ($perfClean !== null) recSavePerformers($pdo, $id, $perfClean, $login);
        recSyncService($pdo, $id, $service, $login);
        // Gebuchte Personen (Organist und Mitwirkende): Pool-Status nachziehen
        $r = recFull($pdo, recRow($pdo, $id));
        if (in_array($r['Status'], ['confirmed', 'contracted', 'done'], true)) {
            foreach (array_filter([(int)$r['OrganistID'], ...array_map(fn($p) => (int)$p['OrganistID'], $r['Performers'])]) as $oid) {
                $pdo->prepare("UPDATE RecitalOrganists SET Status = 'booked' WHERE id = ? AND Status <> 'booked'")->execute([$oid]);
            }
        }
        recOut(['ok' => true, 'id' => $id, 'recital' => $r]);
    }
    if ($action === 'link') {
        recRow($pdo, $id);
        recLinkService($pdo, $id, (int)($in['diensteId'] ?? 0), $login);
        recOut(['ok' => true, 'recital' => recFull($pdo, recRow($pdo, $id))]);
    }
    if ($action === 'unlink') {
        recRow($pdo, $id);
        $pdo->prepare("UPDATE Recitals SET DiensteID = NULL, modified_at = ?, modified_by = ? WHERE id = ?")->execute([recNow(), $login, $id]);
        recOut(['ok' => true]);
    }
    if ($action === 'archive') {
        recRow($pdo, $id);
        $pdo->prepare("UPDATE Recitals SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, recNow(), $login, $id]);
        recOut(['ok' => true]);
    }
    if ($action === 'delete') {
        $r = recRow($pdo, $id);
        $pdo->prepare("DELETE FROM RecitalPerformers WHERE RecitalID = ?")->execute([$id]);
        $pdo->prepare("DELETE FROM Recitals WHERE id = ?")->execute([$id]);
        // Den Dienst nur auf Wunsch und nur, wenn er weder Musik noch Besetzung trägt
        $serviceDeleted = !empty($r['DiensteID']) && !empty($in['deleteService']) && concertServiceDelete($pdo, (int)$r['DiensteID']);
        recOut(['ok' => true, 'serviceDeleted' => $serviceDeleted]);
    }

    // -------- Organisten-Pool
    if ($action === 'organist_save') {
        $o = (array)($in['organist'] ?? []);
        $vals = [];
        foreach (REC_ORGANIST_FIELDS as $k => $max) {
            if (!array_key_exists($k, $o)) continue;
            $v = $o[$k];
            if ($k === 'FeeExpected') { $vals[$k] = recMoney($v); continue; }
            if ($k === 'Status') { $vals[$k] = isset(REC_POOL_STATUSES[$v]) ? $v : 'idea'; continue; }
            if ($k === 'Rating') { $n = (int)$v; $vals[$k] = $n >= 1 && $n <= 5 ? $n : null; continue; }
            $v = mb_substr(trim((string)$v), 0, $max);
            if ($k === 'HomeAirport') $v = strtoupper($v);
            if (($k === 'Email' || $k === 'AgentEmail') && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) recFail('Invalid email address');
            $vals[$k] = $v === '' ? null : $v;
        }
        foreach (['FirstName', 'LastName'] as $k) if (array_key_exists($k, $vals)) $vals[$k] = (string)($vals[$k] ?? '');
        if ($id) {
            recOrganistRow($pdo, $id);
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE RecitalOrganists SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), recNow(), $login, $id]);
            }
        } else {
            if (trim(($vals['FirstName'] ?? '') . ($vals['LastName'] ?? '')) === '') recFail('Name is required');
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO RecitalOrganists (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), recNow(), $login]);
            $id = (int)$pdo->lastInsertId();
        }
        recOut(['ok' => true, 'id' => $id, 'organist' => recOrganistRow($pdo, $id)]);
    }
    if ($action === 'organist_archive') {
        recOrganistRow($pdo, $id);
        $pdo->prepare("UPDATE RecitalOrganists SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, recNow(), $login, $id]);
        recOut(['ok' => true]);
    }
    if ($action === 'organist_delete') {
        recOrganistRow($pdo, $id);
        $n = $pdo->prepare("SELECT (SELECT COUNT(*) FROM Recitals WHERE OrganistID = ?) + (SELECT COUNT(*) FROM RecitalPerformers WHERE OrganistID = ?)");
        $n->execute([$id, $id]);
        if ((int)$n->fetchColumn() > 0) recFail('This organist has recitals — archive instead, or delete the recitals first');
        $pdo->prepare("DELETE FROM RecitalOrganists WHERE id = ?")->execute([$id]);
        recOut(['ok' => true]);
    }

    // -------- Andere Kirchen mit Orgelkonzert-Reihe
    if ($action === 'church_save') {
        $c = (array)($in['church'] ?? []);
        $vals = [];
        foreach (REC_CHURCH_FIELDS as $k => $max) {
            if (!array_key_exists($k, $c)) continue;
            $v = mb_substr(trim((string)$c[$k]), 0, $max);
            if ($k === 'ContactEmail' && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) recFail('Invalid email address');
            $vals[$k] = $v === '' ? null : $v;
        }
        if (array_key_exists('Name', $vals)) $vals['Name'] = (string)($vals['Name'] ?? '');
        if ($id) {
            recChurchRow($pdo, $id);
            if (array_key_exists('Name', $vals) && $vals['Name'] === '') recFail('Name is required');
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE RecitalChurches SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), recNow(), $login, $id]);
            }
        } else {
            if (($vals['Name'] ?? '') === '') recFail('Name is required');
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO RecitalChurches (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), recNow(), $login]);
            $id = (int)$pdo->lastInsertId();
        }
        recOut(['ok' => true, 'id' => $id, 'church' => recChurchRow($pdo, $id)]);
    }
    if ($action === 'church_archive') {
        recChurchRow($pdo, $id);
        $pdo->prepare("UPDATE RecitalChurches SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, recNow(), $login, $id]);
        recOut(['ok' => true]);
    }
    if ($action === 'church_delete') {
        recChurchRow($pdo, $id);
        $pdo->prepare("DELETE FROM RecitalChurches WHERE id = ?")->execute([$id]);
        recOut(['ok' => true]);
    }

    // -------- Einstellungen / Budget
    if ($action === 'settings_save') recOut(['ok' => true, 'settings' => recSaveSettings($pdo, (array)($in['settings'] ?? []) + ['budgets' => recSettings($pdo)['budgets']], $login)]);
    if ($action === 'budget_save') {
        $season = recValidSeason($in['season'] ?? '') ?? recFail('Invalid season');
        $s = recSettings($pdo);
        $b = (array)$s['budgets'];
        $amt = recMoney($in['amount'] ?? '');
        if ($amt === null) unset($b[$season]); else $b[$season] = (float)$amt;
        $s['budgets'] = $b;
        recOut(['ok' => true, 'settings' => recSaveSettings($pdo, $s, $login)]);
    }
    recFail('Unknown action');
} catch (Throwable $e) {
    error_log('[organ-recitals] ' . $e->getMessage());
    recFail('Server error: ' . $e->getMessage(), 500);
}
