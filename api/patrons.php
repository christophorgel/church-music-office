<?php
/**
 * api/patrons.php — Menü „Patrons" (seit 09.10.2026): Förderer und Spender der Konzerte.
 * Nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php — wie Concerts).
 *
 * GET  ?action=list[&archived=1][&season=]   → Personen mit Saison-Summe, Stufe, Lebenssumme, offenen Dankesbriefen (+ Stammdaten für die Seite)
 * GET  ?action=get&id=[&season=]             → Person + Spenden + Saison-Übersicht + Verlauf
 * GET  ?action=donations&season=             → alle Spenden einer Saison (Bereich „Donations")
 * GET  ?action=program&season=               → Programmheft-Liste nach Stufen
 * GET  ?action=config                        → Stufen, Mail-Vorlagen, Programmheft-Text (+ Kirchen-Variablen)
 * GET  ?action=export&season=[&ids=]         → CSV (Mailingliste mit Saison-Summe und Stufe)
 * GET  ?action=upcoming                      → Dashboard-Karte: Saison-Stand und offene Dankesbriefe
 * POST multipart action=import_preview, file → Zeilen der Excel/CSV mit Dubletten-Hinweisen
 * POST JSON {action: save|delete|archive|merge|donation_save|donation_delete|thanked|level_override|note|email|import_commit|config_save, …}
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/patrons-lib.php';

// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben ($_SESSION bleibt lesbar, nur die Sperre fällt)
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage patrons', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$userId = (int)($user['id'] ?? 0);
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ''));
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

function patOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function patFail(string $msg, int $code = 400): never { patOut(['error' => $msg], $code); }

function patRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT p.*, CONCAT(u.Vorname, ' ', u.Nachname) AS UserName, h.Name AS HouseholdName FROM Patrons p LEFT JOIN Benutzer u ON u.id = p.UserID LEFT JOIN PatronHouseholds h ON h.id = p.HouseholdID WHERE p.id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: patFail('Patron not found', 404);
}

/** Saison-Summen aller Personen: [id => [season => total]] plus Lebenssumme, Anzahl, letzte Spende, offene Dankesbriefe. */
function patTotals(PDO $pdo, ?int $onlyId = null): array {
    $sql = "SELECT PatronID, GiftDate, Amount, ThankedAt, InKind FROM PatronDonations" . ($onlyId ? " WHERE PatronID = " . (int)$onlyId : "") . " ORDER BY GiftDate, id";
    $out = [];
    foreach ($pdo->query($sql) as $d) {
        $id = (int)$d['PatronID'];
        $o = &$out[$id];
        if (!$o) $o = ['seasons' => [], 'lifetime' => 0.0, 'count' => 0, 'last' => null, 'first' => null, 'unthanked' => 0, 'unthankedAmount' => 0.0];
        $s = patSeasonOf($d['GiftDate']);
        $o['seasons'][$s] = ($o['seasons'][$s] ?? 0) + (float)$d['Amount'];
        $o['lifetime'] += (float)$d['Amount'];
        $o['count']++;
        $o['last'] = $d['GiftDate']; $o['first'] = $o['first'] ?? $d['GiftDate'];
        if (!$d['ThankedAt']) { $o['unthanked']++; $o['unthankedAmount'] += (float)$d['Amount']; }
        unset($o);
    }
    return $out;
}

/** Stufe einer Person in einer Saison (Überschreibung geht vor). */
function patSeasonLevel(array $p, string $season, float $total, array $levels): array {
    $ov = json_decode((string)($p['LevelOverrides'] ?? ''), true) ?: [];
    $forced = isset($ov[$season]) ? patLevelByKey((string)$ov[$season], $levels) : null;
    $auto = patLevelFor($total, $levels);
    $l = $forced ?: $auto;
    return ['level' => $l['key'] ?? '', 'levelLabel' => $l['label'] ?? '', 'levelOverride' => isset($ov[$season]) ? (string)$ov[$season] : '', 'levelAuto' => $auto['key'] ?? ''];
}

function patSeasons(PDO $pdo): array {
    $seasons = [patSeasonOf(patToday()) => true];
    foreach ($pdo->query("SELECT DISTINCT GiftDate FROM PatronDonations") as $r) $seasons[patSeasonOf($r['GiftDate'])] = true;
    unset($seasons['']);
    krsort($seasons);
    return array_keys($seasons);
}

function patPickSeason(PDO $pdo, string $want): array {
    $seasons = patSeasons($pdo);
    if ($want === '' || !patSeasonValid($want)) $want = patSeasonOf(patToday());
    if (!in_array($want, $seasons, true)) { $seasons[] = $want; rsort($seasons); }
    return [$want, $seasons];
}

function patConcerts(PDO $pdo): array {
    try {
        return $pdo->query("SELECT c.id, c.Title, o.Name AS OrgName, (SELECT MIN(Day) FROM ConcertDates x WHERE x.ConcertID = c.id AND x.Kind = 'performance') AS Day
                              FROM Concerts c JOIN ConcertOrganizations o ON o.id = c.OrganizationID WHERE c.Archived = 0 ORDER BY Day DESC, c.id DESC")->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable) { return []; }
}

function patStatics(PDO $pdo, array $cfg): array {
    return ['levels' => $cfg['levels'], 'statuses' => PAT_STATUSES, 'sources' => PAT_SOURCES, 'lists' => PAT_LISTS, 'purposes' => PAT_PURPOSES, 'methods' => PAT_METHODS,
            'today' => patToday(), 'church' => patChurchVars(), 'concerts' => patConcerts($pdo)];
}

function patDonationsOf(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT d.*, c.Title AS ConcertTitle FROM PatronDonations d LEFT JOIN Concerts c ON c.id = d.ConcertID WHERE d.PatronID = ? ORDER BY d.GiftDate DESC, d.id DESC");
    $st->execute([$id]);
    return array_map(fn($d) => $d + ['Season' => patSeasonOf($d['GiftDate'])], $st->fetchAll(PDO::FETCH_ASSOC));
}

function patSummary(PDO $pdo, string $season): array {
    $tot = patTotals($pdo);
    $patrons = 0; $gifts = 0; $sum = 0.0; $unthanked = 0; $new = 0;
    [$from, $to] = patSeasonBounds($season);
    foreach ($tot as $t) {
        $s = $t['seasons'][$season] ?? 0;
        if ($s > 0) { $patrons++; $sum += $s; if ($t['first'] >= $from && $t['first'] <= $to) $new++; }
        $unthanked += $t['unthanked'];
    }
    $st = $pdo->prepare("SELECT COUNT(*) FROM PatronDonations WHERE GiftDate BETWEEN ? AND ?");
    $st->execute([$from, $to]);
    $gifts = (int)$st->fetchColumn();
    return ['season' => $season, 'patrons' => $patrons, 'gifts' => $gifts, 'total' => round($sum, 2), 'unthanked' => $unthanked, 'new' => $new];
}

function patCleanPatron(array $in, array $cfg): array {
    $p = [];
    foreach (PAT_FIELDS as $k => $max) {
        if (!array_key_exists($k, $in)) continue;
        $v = $in[$k];
        if ($k === 'UserID') { $p[$k] = (int)$v ?: null; continue; }
        if ($k === 'Anonymous') { $p[$k] = !empty($v) && $v !== '0' ? 1 : 0; continue; }
        $v = trim((string)$v);
        if ($k === 'Email' && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) patFail('Invalid email address');
        if ($k === 'Source' && !isset(PAT_SOURCES[$v])) $v = 'concert';
        if ($k === 'Lists') $v = implode(',', array_values(array_unique(array_filter(array_map('trim', explode(',', $v)), fn($x) => isset(PAT_LISTS[$x])))));
        if ($k === 'Status' && !isset(PAT_STATUSES[$v])) $v = 'active';
        if ($k === 'State') $v = strtoupper($v);
        $p[$k] = mb_substr($v, 0, $max);
        if ($p[$k] === '' && !in_array($k, ['FirstName', 'LastName', 'Source', 'Status'], true)) $p[$k] = null;
    }
    return $p;
}

/** Haushalt einer Person (oder null) — Name für Programmheft und Briefe. */
function patHouseholdName(array $a, array $b): string {
    foreach ([$a, $b] as $x) if (trim((string)($x['DisplayName'] ?? '')) !== '') return trim($x['DisplayName']);
    $last = trim((string)($a['LastName'] ?? '')) ?: trim((string)($b['LastName'] ?? ''));
    return $last !== '' ? "The $last Family" : 'Household';
}

function patCleanDonation(array $in): array {
    $d = [];
    foreach (PAT_DON_FIELDS as $k => $max) {
        if (!array_key_exists($k, $in)) continue;
        $v = $in[$k];
        if ($k === 'ConcertID') { $d[$k] = (int)$v ?: null; continue; }
        if ($k === 'InKind') { $d[$k] = !empty($v) && $v !== '0' ? 1 : 0; continue; }
        if ($k === 'Amount') { $n = (float)str_replace(['$', ','], '', (string)$v); if ($n < 0) patFail('Amount must not be negative'); $d[$k] = round($n, 2); continue; }
        $v = trim((string)$v);
        if ($k === 'GiftDate' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) patFail('Please enter the gift date');
        if ($k === 'Purpose' && !isset(PAT_PURPOSES[$v])) $v = 'other';
        if ($k === 'Method' && !isset(PAT_METHODS[$v])) $v = 'other';
        $d[$k] = mb_substr($v, 0, $max);
        if ($d[$k] === '' && in_array($k, ['Reference', 'Note'], true)) $d[$k] = null;
    }
    return $d;
}

$cfg = patConfig($pdo);
$in = [];
if ($method === 'POST' && !$action) {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
}

try {
    // ------------------------------------------------------------ GET
    if ($method === 'GET') {
        switch ($action) {
            case 'list': {
                [$season, $seasons] = patPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $archived = !empty($_GET['archived']) ? 1 : 0;
                $tot = patTotals($pdo);
                $st = $pdo->prepare("SELECT p.*, CONCAT(u.Vorname, ' ', u.Nachname) AS UserName, h.Name AS HouseholdName FROM Patrons p LEFT JOIN Benutzer u ON u.id = p.UserID LEFT JOIN PatronHouseholds h ON h.id = p.HouseholdID WHERE p.Archived = ? ORDER BY p.LastName, p.FirstName");
                $st->execute([$archived]);
                $rows = [];
                foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $p) {
                    $t = $tot[(int)$p['id']] ?? null;
                    $s = $t['seasons'][$season] ?? 0.0;
                    $rows[] = array_diff_key($p, ['Notes' => 1]) + ['SeasonTotal' => round($s, 2), 'Lifetime' => round($t['lifetime'] ?? 0, 2), 'GiftCount' => $t['count'] ?? 0,
                        'LastGift' => $t['last'] ?? null, 'FirstGift' => $t['first'] ?? null, 'Unthanked' => $t['unthanked'] ?? 0, 'Name' => patName($p), 'ListName' => patListName($p)] + patSeasonLevel($p, $season, $s, $cfg['levels']);
                }
                $counts = $pdo->query("SELECT SUM(Archived = 0) AS active, SUM(Archived = 1) AS archived FROM Patrons")->fetch(PDO::FETCH_ASSOC);
                patOut(['patrons' => $rows, 'counts' => ['active' => (int)$counts['active'], 'archived' => (int)$counts['archived']], 'season' => $season, 'seasons' => $seasons,
                        'summary' => patSummary($pdo, $season)] + patStatics($pdo, $cfg));
            }
            case 'get': {
                $id = (int)($_GET['id'] ?? 0);
                $p = patRow($pdo, $id);
                [$season] = patPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $t = patTotals($pdo, $id)[$id] ?? ['seasons' => [], 'lifetime' => 0, 'count' => 0, 'last' => null, 'first' => null, 'unthanked' => 0];
                $seasons = [];
                foreach (array_unique(array_merge([$season], array_keys($t['seasons']))) as $s) {
                    $sum = $t['seasons'][$s] ?? 0.0;
                    $seasons[] = ['season' => $s, 'label' => patSeasonLabel($s), 'total' => round($sum, 2)] + patSeasonLevel($p, $s, $sum, $cfg['levels']);
                }
                usort($seasons, fn($a, $b) => strcmp($b['season'], $a['season']));
                $st = $pdo->prepare("SELECT id, Kind, Subject, Body, created_at, created_by FROM PatronActivity WHERE PatronID = ? ORDER BY id DESC LIMIT 200");
                $st->execute([$id]);
                $household = null;
                if (!empty($p['HouseholdID'])) {
                    $hid = (int)$p['HouseholdID'];
                    $all = patTotals($pdo);
                    $mem = $pdo->prepare("SELECT * FROM Patrons WHERE HouseholdID = ? ORDER BY LastName, FirstName");
                    $mem->execute([$hid]);
                    $members = []; $hs = 0.0; $hl = 0.0;
                    foreach ($mem->fetchAll(PDO::FETCH_ASSOC) as $m) {
                        $mt = $all[(int)$m['id']] ?? null;
                        $hs += $mt['seasons'][$season] ?? 0; $hl += $mt['lifetime'] ?? 0;
                        $members[] = ['id' => (int)$m['id'], 'Name' => patName($m), 'Email' => $m['Email'], 'Lifetime' => round($mt['lifetime'] ?? 0, 2)];
                    }
                    $household = ['id' => $hid, 'Name' => (string)$p['HouseholdName'], 'members' => $members, 'seasonTotal' => round($hs, 2), 'lifetime' => round($hl, 2)];
                }
                patOut(['patron' => $p + ['Name' => patName($p), 'ListName' => patListName($p)], 'household' => $household, 'donations' => patDonationsOf($pdo, $id), 'seasons' => $seasons,
                        'lifetime' => round($t['lifetime'], 2), 'activity' => $st->fetchAll(PDO::FETCH_ASSOC), 'season' => $season] + patStatics($pdo, $cfg));
            }
            case 'donations': {
                [$season, $seasons] = patPickSeason($pdo, (string)($_GET['season'] ?? ''));
                [$from, $to] = patSeasonBounds($season);
                $st = $pdo->prepare("SELECT d.*, p.FirstName, p.LastName, p.DisplayName, p.Email, c.Title AS ConcertTitle FROM PatronDonations d JOIN Patrons p ON p.id = d.PatronID
                                       LEFT JOIN Concerts c ON c.id = d.ConcertID WHERE d.GiftDate BETWEEN ? AND ? ORDER BY d.GiftDate DESC, d.id DESC");
                $st->execute([$from, $to]);
                $rows = array_map(fn($d) => $d + ['Name' => patName($d)], $st->fetchAll(PDO::FETCH_ASSOC));
                patOut(['donations' => $rows, 'season' => $season, 'seasons' => $seasons, 'summary' => patSummary($pdo, $season)] + patStatics($pdo, $cfg));
            }
            case 'program': {
                [$season, $seasons] = patPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $tot = patTotals($pdo);
                $groups = []; $anon = 0; $anonSum = 0.0; $below = [];
                // Haushalte (seit 13.11.2026): Mitglieder zusammen eine Zeile unter dem Haushaltsnamen, Summe aller Mitglieder
                $rowsP = $pdo->query("SELECT p.*, h.Name AS HouseholdName FROM Patrons p LEFT JOIN PatronHouseholds h ON h.id = p.HouseholdID WHERE p.Archived = 0 ORDER BY p.LastName, p.FirstName")->fetchAll(PDO::FETCH_ASSOC);
                $bucket = [];
                foreach ($rowsP as $p) {
                    $s = $tot[(int)$p['id']]['seasons'][$season] ?? 0.0;
                    $key = !empty($p['HouseholdID']) ? 'h' . $p['HouseholdID'] : 'p' . $p['id'];
                    if (!isset($bucket[$key])) $bucket[$key] = $p + ['__sum' => 0.0, '__anon' => true];
                    $bucket[$key]['__sum'] += $s;
                    if ($s > 0 && !$p['Anonymous']) $bucket[$key]['__anon'] = false;
                    if (!empty($p['HouseholdID'])) $bucket[$key]['DisplayName'] = $p['HouseholdName'];
                }
                foreach ($bucket as $p) {
                    $s = $p['__sum'];
                    if ($s <= 0) continue;
                    $p['Anonymous'] = $p['__anon'] ? 1 : 0;
                    $lv = patSeasonLevel($p, $season, $s, $cfg['levels']);
                    if ($p['Anonymous']) { $anon++; $anonSum += $s; continue; }
                    if ($lv['level'] === '') { $below[] = patListName($p); continue; }
                    $groups[$lv['level']][] = ['name' => patListName($p), 'total' => round($s, 2), 'id' => (int)$p['id']];
                }
                $levels = $cfg['levels'];
                if ($cfg['program']['descending']) $levels = array_reverse($levels);
                $out = [];
                foreach ($levels as $l) if (!empty($groups[$l['key']])) $out[] = ['key' => $l['key'], 'label' => $l['label'], 'min' => $l['min'], 'names' => $groups[$l['key']]];
                $vars = patChurchVars();
                $prog = $cfg['program'];
                $prog['headingText'] = patFill($prog['heading'], [], $vars, ['season' => patSeasonLabel($season)]);
                $prog['introText'] = patFill($prog['intro'], [], $vars, ['season' => patSeasonLabel($season)]);
                patOut(['season' => $season, 'seasons' => $seasons, 'groups' => $out, 'anonymous' => $anon, 'anonymousTotal' => round($anonSum, 2), 'below' => $below, 'program' => $prog, 'levels' => $cfg['levels'], 'church' => $vars]);
            }
            case 'config': patOut($cfg + ['church' => patChurchVars(), 'templateKeys' => PAT_TEMPLATE_KEYS]);
            case 'upcoming': {
                $season = patSeasonOf(patToday());
                $sum = patSummary($pdo, $season);
                $st = $pdo->prepare("SELECT d.id, d.Amount, d.GiftDate, p.FirstName, p.LastName, p.DisplayName FROM PatronDonations d JOIN Patrons p ON p.id = d.PatronID WHERE d.ThankedAt IS NULL ORDER BY d.GiftDate DESC LIMIT 6");
                $st->execute();
                patOut(['summary' => $sum + ['label' => patSeasonLabel($season)], 'unthanked' => array_map(fn($d) => ['id' => (int)$d['id'], 'name' => patName($d), 'amount' => (float)$d['Amount'], 'day' => $d['GiftDate']], $st->fetchAll(PDO::FETCH_ASSOC))]);
            }
            case 'export': {
                [$season] = patPickSeason($pdo, (string)($_GET['season'] ?? ''));
                $ids = array_values(array_filter(array_map('intval', explode(',', (string)($_GET['ids'] ?? ''))), fn($i) => $i > 0));
                $tot = patTotals($pdo);
                $sql = "SELECT * FROM Patrons WHERE Archived = 0" . ($ids ? " AND id IN (" . implode(',', $ids) . ")" : "") . " ORDER BY LastName, FirstName";
                header('Content-Type: text/csv; charset=UTF-8');
                header('Content-Disposition: attachment; filename="patrons-' . $season . '.csv"');
                $o = fopen('php://output', 'w');
                fwrite($o, "\xEF\xBB\xBF");
                fputcsv($o, ['First Name', 'Last Name', 'Listing Name', 'Email', 'Phone', 'Address', 'City', 'State', 'Zip', 'Status', 'Source', 'Relationship', 'Season ' . patSeasonLabel($season), 'Level', 'Lifetime', 'Gifts', 'Last gift'], ',', '"', '\\');
                foreach ($pdo->query($sql) as $p) {
                    $t = $tot[(int)$p['id']] ?? null; $s = $t['seasons'][$season] ?? 0.0;
                    $lv = patSeasonLevel($p, $season, $s, $cfg['levels']);
                    fputcsv($o, [$p['FirstName'], $p['LastName'], patListName($p), $p['Email'], $p['Phone'], $p['Address'], $p['City'], $p['State'], $p['Zip'], PAT_STATUSES[$p['Status']] ?? $p['Status'],
                                 PAT_SOURCES[$p['Source']] ?? $p['Source'], $p['Relationship'], number_format($s, 2, '.', ''), $lv['levelLabel'], number_format($t['lifetime'] ?? 0, 2, '.', ''), $t['count'] ?? 0, $t['last'] ?? ''], ',', '"', '\\');
                }
                fclose($o);
                exit;
            }
            default: patFail('Unknown action', 404);
        }
    }

    // ------------------------------------------------------------ POST multipart (Import-Vorschau)
    if ($action === 'import_preview') {
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) patFail('Please choose an .xlsx or .csv file');
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        if (!in_array($ext, ['xlsx', 'csv', 'txt'], true)) patFail('Only .xlsx and .csv files can be imported');
        if ($f['size'] > 5 * 1024 * 1024) patFail('The file is larger than 5 MB');
        patOut(patImportPreview($pdo, $f['tmp_name'], $ext) + ['file' => (string)$f['name']]);
    }

    // ------------------------------------------------------------ POST JSON
    switch ($action) {
        case 'save': {
            $id = (int)($in['id'] ?? 0);
            $p = patCleanPatron(is_array($in['patron'] ?? null) ? $in['patron'] : [], $cfg);
            if ($id) {
                $cur = patRow($pdo, $id);
                $merged = array_merge($cur, $p);
                if (trim($merged['FirstName'] . $merged['LastName']) === '' && empty($merged['Email'])) patFail('Please enter a name');
                if ($p) {
                    $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($p)));
                    $pdo->prepare("UPDATE Patrons SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($p), patNow(), $login, $id]);
                }
            } else {
                if (trim(($p['FirstName'] ?? '') . ($p['LastName'] ?? '')) === '' && empty($p['Email'])) patFail('Please enter a name');
                $p += ['Source' => 'concert', 'Status' => 'active'];
                if (empty($p['UserID'])) $p['UserID'] = patMatchUser($p, patUserIndex($pdo));
                $cols = array_keys($p);
                $pdo->prepare("INSERT INTO Patrons (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . rtrim(str_repeat('?, ', count($cols)), ', ') . ", ?, ?)")
                    ->execute([...array_values($p), patNow(), $login]);
                $id = (int)$pdo->lastInsertId();
            }
            $row = patRow($pdo, $id);
            patOut(['ok' => true, 'id' => $id, 'patron' => $row + ['Name' => patName($row), 'ListName' => patListName($row)]]);
        }
        case 'delete': {
            $id = (int)($in['id'] ?? 0); patRow($pdo, $id);
            $pdo->prepare("DELETE FROM PatronDonations WHERE PatronID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM PatronActivity WHERE PatronID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM Patrons WHERE id = ?")->execute([$id]);
            patOut(['ok' => true]);
        }
        case 'archive': {
            $id = (int)($in['id'] ?? 0); patRow($pdo, $id);
            $pdo->prepare("UPDATE Patrons SET Archived = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([!empty($in['archived']) ? 1 : 0, patNow(), $login, $id]);
            patOut(['ok' => true]);
        }
        case 'merge': {
            // Dublette (id) in eine andere Person (intoId) aufgehen lassen: Spenden und Verlauf umhängen, leere Felder auffüllen
            $id = (int)($in['id'] ?? 0); $into = (int)($in['intoId'] ?? 0);
            if ($id === $into || !$id || !$into) patFail('Choose a different patron to merge into');
            $src = patRow($pdo, $id); $dst = patRow($pdo, $into);
            $fill = [];
            foreach (['DisplayName', 'Email', 'Phone', 'Address', 'City', 'State', 'Zip', 'Relationship', 'UserID'] as $k) if (empty($dst[$k]) && !empty($src[$k])) $fill[$k] = $src[$k];
            if (!empty($src['Notes'])) $fill['Notes'] = trim(($dst['Notes'] ?? '') . "\n" . $src['Notes']);
            if ($fill) { $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($fill))); $pdo->prepare("UPDATE Patrons SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($fill), patNow(), $login, $into]); }
            $pdo->prepare("UPDATE PatronDonations SET PatronID = ? WHERE PatronID = ?")->execute([$into, $id]);
            $pdo->prepare("UPDATE PatronActivity SET PatronID = ? WHERE PatronID = ?")->execute([$into, $id]);
            $pdo->prepare("DELETE FROM Patrons WHERE id = ?")->execute([$id]);
            patLog($pdo, $into, 'note', 'Merged', 'Merged duplicate record "' . patName($src) . '" into this patron.', $login);
            patOut(['ok' => true, 'id' => $into]);
        }
        case 'donation_save': {
            $did = (int)($in['id'] ?? 0);
            $pid = (int)($in['patronId'] ?? 0);
            $d = patCleanDonation(is_array($in['donation'] ?? null) ? $in['donation'] : []);
            if ($did) {
                $st = $pdo->prepare("SELECT * FROM PatronDonations WHERE id = ?"); $st->execute([$did]);
                $cur = $st->fetch(PDO::FETCH_ASSOC) ?: patFail('Gift not found', 404);
                $pid = (int)$cur['PatronID'];
                if ($d) { $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($d))); $pdo->prepare("UPDATE PatronDonations SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($d), patNow(), $login, $did]); }
            } else {
                patRow($pdo, $pid);
                if (empty($d['GiftDate'])) patFail('Please enter the gift date');
                if (!isset($d['Amount'])) patFail('Please enter the amount');
                $d += ['Purpose' => 'concert', 'Method' => 'check'];
                $cols = array_keys($d);
                $pdo->prepare("INSERT INTO PatronDonations (PatronID, " . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (?, " . rtrim(str_repeat('?, ', count($cols)), ', ') . ", ?, ?)")
                    ->execute([$pid, ...array_values($d), patNow(), $login]);
                $did = (int)$pdo->lastInsertId();
            }
            if (array_key_exists('thanked', $in)) $pdo->prepare("UPDATE PatronDonations SET ThankedAt = ? WHERE id = ?")->execute([!empty($in['thanked']) ? patNow() : null, $did]);
            $pp = $pdo->prepare("SELECT Purpose FROM PatronDonations WHERE id = ?"); $pp->execute([$did]);
            patListForPurpose($pdo, $pid, $pp->fetchColumn() ?: null);
            patOut(['ok' => true, 'id' => $did, 'patronId' => $pid, 'donations' => patDonationsOf($pdo, $pid)]);
        }
        case 'donation_delete': {
            $did = (int)($in['id'] ?? 0);
            $st = $pdo->prepare("SELECT PatronID FROM PatronDonations WHERE id = ?"); $st->execute([$did]);
            $pid = (int)$st->fetchColumn() ?: patFail('Gift not found', 404);
            $pdo->prepare("DELETE FROM PatronDonations WHERE id = ?")->execute([$did]);
            patOut(['ok' => true, 'donations' => patDonationsOf($pdo, $pid)]);
        }
        case 'thanked': {
            $ids = array_values(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($i) => $i > 0));
            if (!$ids) patFail('No gifts selected');
            $pdo->prepare("UPDATE PatronDonations SET ThankedAt = ?, modified_at = ?, modified_by = ? WHERE id IN (" . implode(',', $ids) . ")")->execute([!empty($in['thanked']) ? patNow() : null, patNow(), $login]);
            patOut(['ok' => true]);
        }
        case 'level_override': {
            $id = (int)($in['id'] ?? 0); $p = patRow($pdo, $id);
            $season = (string)($in['season'] ?? '');
            if (!patSeasonValid($season)) patFail('Invalid season');
            $ov = json_decode((string)$p['LevelOverrides'], true) ?: [];
            $lvl = (string)($in['level'] ?? '');
            if ($lvl === '') unset($ov[$season]);
            elseif (patLevelByKey($lvl, $cfg['levels'])) $ov[$season] = $lvl;
            else patFail('Unknown level');
            $pdo->prepare("UPDATE Patrons SET LevelOverrides = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([$ov ? json_encode($ov) : null, patNow(), $login, $id]);
            patOut(['ok' => true]);
        }
        // Haushalte (13.11.2026): Person einem Haushalt zuordnen / mit einer anderen Person zusammenlegen, verlassen, umbenennen
        case 'household_join': {
            $id = (int)($in['id'] ?? 0); $other = (int)($in['otherId'] ?? 0);
            $a = patRow($pdo, $id); $b = patRow($pdo, $other);
            if ($id === $other) patFail('Choose another person');
            $hid = (int)($b['HouseholdID'] ?: $a['HouseholdID']);
            if (!$hid) {
                $pdo->prepare("INSERT INTO PatronHouseholds (Name, created_at, created_by) VALUES (?, ?, ?)")->execute([mb_substr(patHouseholdName($a, $b), 0, 255), patNow(), $login]);
                $hid = (int)$pdo->lastInsertId();
            }
            $old = [(int)$a['HouseholdID'], (int)$b['HouseholdID']];
            $pdo->prepare("UPDATE Patrons SET HouseholdID = ?, modified_at = ?, modified_by = ? WHERE id IN (?, ?)")->execute([$hid, patNow(), $login, $id, $other]);
            foreach ($old as $o) if ($o && $o !== $hid && !$pdo->query("SELECT COUNT(*) FROM Patrons WHERE HouseholdID = $o")->fetchColumn()) $pdo->exec("DELETE FROM PatronHouseholds WHERE id = $o");
            patLog($pdo, $id, 'note', 'Household', 'Joined household with ' . patName($b), $login);
            patOut(['ok' => true, 'householdId' => $hid]);
        }
        case 'household_leave': {
            $id = (int)($in['id'] ?? 0); $p = patRow($pdo, $id); $hid = (int)$p['HouseholdID'];
            $pdo->prepare("UPDATE Patrons SET HouseholdID = NULL, modified_at = ?, modified_by = ? WHERE id = ?")->execute([patNow(), $login, $id]);
            if ($hid && (int)$pdo->query("SELECT COUNT(*) FROM Patrons WHERE HouseholdID = $hid")->fetchColumn() < 2) {
                $pdo->exec("UPDATE Patrons SET HouseholdID = NULL WHERE HouseholdID = $hid");   // ein Haushalt mit nur einer Person ist keiner
                $pdo->exec("DELETE FROM PatronHouseholds WHERE id = $hid");
            }
            patOut(['ok' => true]);
        }
        case 'household_rename': {
            $hid = (int)($in['householdId'] ?? 0); $name = trim((string)($in['name'] ?? ''));
            if (!$hid || $name === '') patFail('Name required');
            $pdo->prepare("UPDATE PatronHouseholds SET Name = ?, modified_at = ?, modified_by = ? WHERE id = ?")->execute([mb_substr($name, 0, 255), patNow(), $login, $hid]);
            patOut(['ok' => true]);
        }
        case 'note': {
            $id = (int)($in['id'] ?? 0); patRow($pdo, $id);
            $text = trim((string)($in['text'] ?? ''));
            if ($text === '') patFail('Nothing to add');
            patLog($pdo, $id, 'note', null, $text, $login);
            patOut(['ok' => true]);
        }
        case 'email': {
            // Serienmail vom eigenen Google-Konto: Platzhalter je Person; optional die offenen Spenden der Saison als bedankt markieren
            $ids = array_values(array_unique(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($i) => $i > 0)));
            if (!$ids) patFail('No patrons selected');
            if (count($ids) > 300) patFail('Please send to at most 300 patrons at once');
            $subjectT = trim((string)($in['subject'] ?? ''));
            $bodyT = trim((string)($in['body'] ?? ''));
            if ($subjectT === '' || $bodyT === '') patFail('Subject and message are required');
            $cc = array_values(array_filter(array_map('trim', preg_split('/[,;\s]+/', (string)($in['cc'] ?? ''))), fn($e) => filter_var($e, FILTER_VALIDATE_EMAIL)));
            [$season] = patPickSeason($pdo, (string)($in['season'] ?? ''));
            $markThanked = !empty($in['markThanked']);
            require_once __DIR__ . '/mail-helper.php';
            $sig = null;
            if (!empty($in['signature'])) { require_once __DIR__ . '/email-signature-lib.php'; $sig = esForUser($pdo, $userId); }
            $vars = patChurchVars();
            $tot = patTotals($pdo);
            $st = $pdo->prepare("SELECT * FROM Patrons WHERE id IN (" . implode(',', $ids) . ") ORDER BY LastName, FirstName");
            $st->execute();
            $sent = []; $skipped = []; $failed = [];
            set_time_limit(600);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $p) {
                $to = trim((string)$p['Email']);
                if (!filter_var($to, FILTER_VALIDATE_EMAIL)) { $skipped[] = ['name' => patName($p), 'reason' => 'no email address']; continue; }
                if ($p['Status'] !== 'active' && empty($in['includeInactive'])) { $skipped[] = ['name' => patName($p), 'reason' => PAT_STATUSES[$p['Status']] ?? $p['Status']]; continue; }
                $id = (int)$p['id'];
                $t = $tot[$id] ?? null; $sTotal = $t['seasons'][$season] ?? 0.0;
                // Letzte offene Spende (sonst letzte Spende) für {amount}/{giftDate}
                $g = $pdo->prepare("SELECT GiftDate, Amount FROM PatronDonations WHERE PatronID = ? ORDER BY (ThankedAt IS NULL) DESC, GiftDate DESC, id DESC LIMIT 1");
                $g->execute([$id]);
                $last = $g->fetch(PDO::FETCH_ASSOC) ?: [];
                $lv = patSeasonLevel($p, $season, $sTotal, $cfg['levels']);
                $gift = ['amount' => $last['Amount'] ?? null, 'date' => $last['GiftDate'] ?? null, 'total' => $sTotal, 'season' => patSeasonLabel($season), 'level' => $lv['levelLabel'] ?: null];
                if ($gift['level'] === null) unset($gift['level']);
                if ($gift['amount'] === null) unset($gift['amount']);
                $subject = patFill($subjectT, $p, $vars, $gift);
                $body = patFill($bodyT, $p, $vars, $gift);
                $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br(htmlspecialchars($body, ENT_QUOTES, 'UTF-8')) . '</div>';
                $text = $body;
                if ($sig) { $html .= $sig['html']; $text .= "\n\n" . $sig['text']; }
                $extra = ['asUser' => $userId, 'noFamilyCopy' => true];
                if ($cc) $extra['cc'] = $cc;
                $res = sendChurchMail([$to], mb_substr($subject, 0, 200), $html, $text, $extra);
                if (empty($res['ok'])) {
                    $failed[] = ['name' => patName($p), 'reason' => (string)($res['error'] ?? 'unknown error')];
                    if (($res['http'] ?? 0) === 403) break;    // Google-Verbindung weg → nicht 100-mal versuchen
                    continue;
                }
                patLog($pdo, $id, 'email', $subject . ' → ' . $to, $body, $login);
                if ($markThanked) {
                    [$from, $until] = patSeasonBounds($season);
                    $pdo->prepare("UPDATE PatronDonations SET ThankedAt = ? WHERE PatronID = ? AND ThankedAt IS NULL AND GiftDate BETWEEN ? AND ?")->execute([patNow(), $id, $from, $until]);
                }
                $sent[] = patName($p);
            }
            if (!$sent && $failed && count($failed) === 1 && !$skipped && count($ids) === 1) patFail('Email could not be sent: ' . $failed[0]['reason'], 502);
            patOut(['ok' => true, 'sent' => $sent, 'skipped' => $skipped, 'failed' => $failed]);
        }
        case 'import_commit': {
            $rows = is_array($in['rows'] ?? null) ? $in['rows'] : [];
            if (!$rows) patFail('Nothing to import');
            $added = 0; $merged = 0; $skipped = 0;
            $ins = $pdo->prepare("INSERT INTO Patrons (FirstName, LastName, Email, Phone, Address, City, State, Zip, Source, Status, Relationship, UserID, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)");
            $newIds = [];   // Zeilen-Nr. der Datei → neue id (für „gleich wie Zeile n")
            $source = isset(PAT_SOURCES[(string)($in['source'] ?? '')]) ? (string)$in['source'] : 'concert';
            foreach ($rows as $r) {
                if (!is_array($r)) continue;
                $act = (string)($r['action'] ?? 'add');
                if ($act === 'skip') { $skipped++; continue; }
                $p = patCleanPatron(array_intersect_key($r, array_flip(['FirstName', 'LastName', 'Email', 'Phone', 'Address', 'City', 'State', 'Zip', 'Relationship', 'UserID'])), $cfg);
                if ($act === 'merge') {
                    $into = (int)($r['mergeId'] ?? 0);
                    if ($into < 0) $into = $newIds[-$into] ?? 0;           // auf eine frühere Zeile dieser Datei bezogen (row = 1-basiert)
                    if ($into > 0) {
                        $dst = $pdo->prepare("SELECT * FROM Patrons WHERE id = ?"); $dst->execute([$into]); $dst = $dst->fetch(PDO::FETCH_ASSOC);
                        if ($dst) {
                            $fill = [];
                            foreach (['Email', 'Phone', 'Address', 'City', 'State', 'Zip', 'Relationship', 'UserID'] as $k) if (empty($dst[$k]) && !empty($p[$k])) $fill[$k] = $p[$k];
                            if ($fill) { $set = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($fill))); $pdo->prepare("UPDATE Patrons SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($fill), patNow(), $login, $into]); }
                            $merged++;
                            if (isset($r['row'])) $newIds[(int)$r['row']] = $into;
                            continue;
                        }
                    }
                    // Ziel fehlt → anlegen
                }
                if (trim(($p['FirstName'] ?? '') . ($p['LastName'] ?? '')) === '' && empty($p['Email'])) { $skipped++; continue; }
                $ins->execute([$p['FirstName'] ?? '', $p['LastName'] ?? '', $p['Email'] ?? null, $p['Phone'] ?? null, $p['Address'] ?? null, $p['City'] ?? null, $p['State'] ?? null, $p['Zip'] ?? null, $source, $p['Relationship'] ?? null, $p['UserID'] ?? null, patNow(), $login]);
                $added++;
                if (isset($r['row'])) $newIds[(int)$r['row']] = (int)$pdo->lastInsertId();
            }
            patOut(['ok' => true, 'added' => $added, 'merged' => $merged, 'skipped' => $skipped]);
        }
        case 'config_save': {
            // reset=levels|templates|program → Standardwerte zurückschreiben
            $reset = (string)($in['reset'] ?? '');
            if ($reset === 'levels') $in['levels'] = patDefaultLevels();
            if ($reset === 'templates') $in['templates'] = patDefaultTemplates();
            if ($reset === 'program') $in['program'] = patDefaultProgram();
            patOut(['ok' => true] + patSaveConfig($pdo, $in, $login));
        }
        default: patFail('Unknown action', 404);
    }
} catch (RuntimeException $e) {
    patFail($e->getMessage());
} catch (Throwable $e) {
    error_log('[patrons] ' . $e->getMessage());
    patFail('Server error: ' . $e->getMessage(), 500);
}
