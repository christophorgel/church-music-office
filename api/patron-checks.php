<?php
/**
 * api/patron-checks.php — Patrons → Checks (13.11.2026): gescannte Spendenschecks auslesen und als Spende übernehmen.
 *
 * GET  ?action=scans                       → hochgeladene Scans mit Zählern (offen / übernommen / übersprungen)
 * GET  ?action=items&scan=                 → erkannte Checks des Scans, je mit Patron-Vorschlägen
 * GET  ?action=page&scan=&page=            → Seite als JPEG (gecacht)
 * POST multipart action=upload, file       → PDF speichern → { scan }
 * POST JSON {action: analyze, scan, page, force?}   → Seite per KI lesen (Name, Adresse, Datum, Betrag, Memo, Check-Nr.)
 * POST JSON {action: item_save, id, fields}         → Felder/Patron korrigieren
 * POST JSON {action: item_import, id, newPatron?}   → Spende anlegen (Method check, Reference = Check-Nr.), ggf. neuen Patron
 * POST JSON {action: item_skip, id, skip}           → überspringen / zurückholen
 * Nur der oberste Admin (wie Patrons).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/patrons-lib.php';
require_once __DIR__ . '/claude-service.php';
require_once __DIR__ . '/license-credits-lib.php';   // lcPageCount, lcPageImage

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage patrons', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
const PCK_DIR = __DIR__ . '/../uploads/patron-checks';

function pckOut($d, int $code = 200): never { http_response_code($code); header('Content-Type: application/json'); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function pckFail(string $m, int $code = 400): never { pckOut(['error' => $m], $code); }
function pckScan(PDO $pdo, int $id): array { $st = $pdo->prepare("SELECT * FROM PatronCheckScans WHERE id = ?"); $st->execute([$id]); return $st->fetch(PDO::FETCH_ASSOC) ?: pckFail('Scan not found', 404); }
function pckPath(array $scan): string { return PCK_DIR . '/' . basename($scan['FileName']); }
function pckNorm(string $s): string { return strtolower(preg_replace('/[^a-z]/i', '', iconv('UTF-8', 'ASCII//TRANSLIT', $s) ?: $s)); }
function pckSim(string $a, string $b): float {
    $a = pckNorm($a); $b = pckNorm($b);
    if ($a === '' || $b === '') return 0.0;
    if ($a === $b) return 1.0;
    return max(0.0, 1 - levenshtein($a, $b) / max(strlen($a), strlen($b)));
}
/** „DONALD M. TARBELL" → ['Donald M.', 'Tarbell'] */
function pckSplit(string $name): array {
    $name = trim(preg_replace('/\s+/', ' ', preg_replace('/^(mr|mrs|ms|dr|miss)\.?\s+/i', '', $name)));
    $t = explode(' ', $name);
    if (count($t) > 1 && preg_match('/^(jr|sr|ii|iii|iv)\.?$/i', end($t))) array_pop($t);
    $last = array_pop($t) ?? '';
    return [pckTitle(implode(' ', $t)), pckTitle($last)];
}
function pckTitle(string $s): string {
    $s = mb_convert_case(mb_strtolower($s), MB_CASE_TITLE);
    return preg_replace_callback('/\b(Mc|Mac|O\')([a-z])/u', fn($m) => $m[1] . mb_strtoupper($m[2]), $s);
}

/** Patron-Vorschläge für einen Check: Namen (Tippfehler erlaubt) und Adresse. */
function pckCandidates(array $item, array $patrons): array {
    $names = array_values(array_filter(array_map('trim', explode("\n", (string)$item['PayerNames']))));
    $addr = strtolower((string)$item['Address']);
    preg_match('/^\s*(\d+)\s+(\w+)/', $addr, $am);
    $out = [];
    foreach ($patrons as $p) {
        $best = 0.0; $why = '';
        foreach ($names as $n) {
            [$f, $l] = pckSplit($n);
            $ls = pckSim($l, (string)$p['LastName']);
            if ($ls < 0.7) continue;
            $fs = 0.0;
            foreach (preg_split('/\s*(?:&|and)\s*/i', (string)$p['FirstName']) as $pf) {
                $pf1 = explode(' ', trim($pf))[0] ?? '';
                $fs = max($fs, pckSim(explode(' ', $f)[0] ?? '', $pf1));
            }
            $sc = 0.65 * $ls + 0.35 * $fs;
            if ($sc > $best) { $best = $sc; $why = ($ls === 1.0 && $fs === 1.0) ? 'same name' : (($ls === 1.0) ? ($fs > 0.75 ? 'same last name, similar first name' : 'same last name') : 'similar name (spelling?)'); }
        }
        if ($am && $p['Address'] && preg_match('/^\s*' . preg_quote($am[1], '/') . '\s+' . preg_quote($am[2], '/') . '/i', strtolower($p['Address']))) {
            $best = max($best, 0.6) + 0.25; $why = trim($why . ($why ? ' · ' : '') . 'same address');
        }
        if ($best >= 0.6) $out[] = ['id' => (int)$p['id'], 'name' => patName($p), 'household' => $p['HouseholdName'] ?? null, 'city' => $p['City'], 'score' => round(min($best, 1.2), 2), 'why' => $why];
    }
    usort($out, fn($a, $b) => $b['score'] <=> $a['score']);
    return array_slice($out, 0, 4);
}

function pckPatrons(PDO $pdo): array {
    return $pdo->query("SELECT p.id, p.FirstName, p.LastName, p.DisplayName, p.Address, p.City, h.Name AS HouseholdName FROM Patrons p LEFT JOIN PatronHouseholds h ON h.id = p.HouseholdID WHERE p.Archived = 0")->fetchAll(PDO::FETCH_ASSOC);
}

function pckItemsOut(PDO $pdo, int $scanId): array {
    $st = $pdo->prepare("SELECT i.*, p.FirstName AS PFirst, p.LastName AS PLast, p.DisplayName AS PDisplay FROM PatronCheckItems i LEFT JOIN Patrons p ON p.id = i.PatronID WHERE i.ScanID = ? ORDER BY i.Page, i.Idx");
    $st->execute([$scanId]);
    $patrons = pckPatrons($pdo);
    // Schon erfasst? (13.11.2026) a) Spende mit derselben Check-Nummer und demselben Betrag — bei wem auch immer;
    // b) ohne Nummer: dieselbe Person (gewählt oder bester Vorschlag) mit Datum + Betrag; c) derselbe Check in einem anderen Scan
    $dupRef = $pdo->prepare("SELECT d.id, d.GiftDate, p.FirstName, p.LastName, p.DisplayName FROM PatronDonations d JOIN Patrons p ON p.id = d.PatronID WHERE d.Reference = ? AND d.Amount = ? LIMIT 1");
    $dup = $pdo->prepare("SELECT id FROM PatronDonations WHERE PatronID = ? AND Amount = ? AND (CASE WHEN ? <> '' THEN Reference = ? ELSE GiftDate = ? END) LIMIT 1");
    $dupItem = $pdo->prepare("SELECT i.id, i.ScanID, i.Page, i.Status, s.OrigName FROM PatronCheckItems i JOIN PatronCheckScans s ON s.id = i.ScanID
                              WHERE i.id <> ? AND i.ScanID <> ? AND i.Amount = ? AND COALESCE(i.CheckNo, '') = ? AND COALESCE(i.CheckDate, '0000-00-00') = COALESCE(?, '0000-00-00')
                              AND SUBSTRING_INDEX(i.PayerNames, '\n', 1) = SUBSTRING_INDEX(?, '\n', 1) LIMIT 1");
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $i) {
        $i['candidates'] = pckCandidates($i, $patrons);
        $i['PatronName'] = $i['PatronID'] ? patName(['FirstName' => $i['PFirst'], 'LastName' => $i['PLast'], 'DisplayName' => $i['PDisplay']]) : null;
        $i['duplicateOf'] = null; $i['duplicateText'] = null;
        if ($i['Status'] !== 'imported' && $i['Amount'] !== null) {
            if ((string)$i['CheckNo'] !== '') {
                $dupRef->execute([$i['CheckNo'], $i['Amount']]);
                if ($r = $dupRef->fetch(PDO::FETCH_ASSOC)) { $i['duplicateOf'] = (int)$r['id']; $i['duplicateText'] = 'A gift of ' . patMoney((float)$i['Amount']) . ' with check #' . $i['CheckNo'] . ' is already recorded for ' . patName($r) . ' (' . $r['GiftDate'] . ').'; }
            }
            $who = $i['PatronID'] ?: (($i['candidates'][0]['score'] ?? 0) >= 0.85 ? $i['candidates'][0]['id'] : null);
            if (!$i['duplicateOf'] && $who) {
                $dup->execute([$who, $i['Amount'], (string)$i['CheckNo'], (string)$i['CheckNo'], $i['CheckDate']]);
                if ($x = $dup->fetchColumn()) { $i['duplicateOf'] = (int)$x; $i['duplicateText'] = 'This patron already has a gift of ' . patMoney((float)$i['Amount']) . ($i['CheckNo'] ? ' with check #' . $i['CheckNo'] : ' on ' . $i['CheckDate']) . '.'; }
            }
            if (!$i['duplicateOf']) {
                $dupItem->execute([$i['id'], $i['ScanID'], $i['Amount'], (string)$i['CheckNo'], $i['CheckDate'], (string)$i['PayerNames']]);
                if ($r = $dupItem->fetch(PDO::FETCH_ASSOC)) $i['duplicateText'] = 'The same check is also in ' . ($r['OrigName'] ?: 'another scan') . ', page ' . $r['Page'] . ' (' . $r['Status'] . ').';
            }
        }
        unset($i['PFirst'], $i['PLast'], $i['PDisplay']);
        $out[] = $i;
    }
    return $out;
}

/** Eine Seite per KI lesen → Liste der Checks. */
function pckRead(string $pdf, int $page): array {
    $img = lcPageImage($pdf, $page, true);
    if (!$img) throw new RuntimeException('Could not render the page');
    $keys = implode(', ', array_keys(PAT_PURPOSES));
    $prompt = <<<TXT
The image is a scanned page with one or more bank checks (cheques) written to a Catholic parish / its music ministry.
For EVERY check on the page return one entry. Reply with ONLY this JSON, no other text:
{"checks":[{"payer_names":["",""],"address":"","date":"YYYY-MM-DD","amount":0,"memo":"","check_number":"","bank":"","payee":"","purpose":""}]}

- payer_names: the account holder name(s) printed top left, one per line as printed (e.g. "DONALD M. TARBELL", "JIN A. LEE").
- address: the printed address under the names in one line (street, city, state zip).
- date: the handwritten date as YYYY-MM-DD (if the year is written with two digits, use 19xx/20xx sensibly).
- amount: the dollar amount as a number (prefer the numeric box, check against the written words).
- memo: the "For"/"Memo" line exactly as written (handwriting), "" if empty.
- check_number: the printed check number (top right).
- bank, payee: as printed/written.
- purpose: one of: {$keys} — "choir" for donations to the choir (also a plain "Donation" to the choir or music ministry), "organ" if the organ is named, "concert" if a concert is named, "memorial" for "in memory of", else "other".
- If a value cannot be read, use "" (or 0 for amount). If the page has no check, return {"checks":[]}.
TXT;
    $claude = new ClaudeService();
    $resp = $claude->vision($img, 'image/jpeg', $prompt, ['model' => ClaudeService::MODEL_VISION, 'max_tokens' => 1500, 'temperature' => 0, 'feature' => 'patron-checks', 'rate_limit' => 2000]);
    $txt = (string)($resp['text'] ?? '');
    if (preg_match('/\{.*\}/s', $txt, $m)) $txt = $m[0];
    $d = json_decode($txt, true);
    return is_array($d['checks'] ?? null) ? $d['checks'] : [];
}

$in = [];
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'scans') : ($_POST['action'] ?? ''));
if ($method === 'POST' && $action === '') { $in = json_decode(file_get_contents('php://input'), true) ?: []; $action = (string)($in['action'] ?? ''); }

try {
    if ($method === 'GET') {
        switch ($action) {
            case 'scans': {
                $rows = $pdo->query("SELECT s.*, SUM(i.Status = 'open') AS open_n, SUM(i.Status = 'imported') AS imported_n, SUM(i.Status = 'skipped') AS skipped_n, COUNT(i.id) AS items_n,
                                            COUNT(DISTINCT i.Page) AS pages_read FROM PatronCheckScans s LEFT JOIN PatronCheckItems i ON i.ScanID = s.id GROUP BY s.id ORDER BY s.id DESC")->fetchAll(PDO::FETCH_ASSOC);
                pckOut(['scans' => $rows, 'purposes' => PAT_PURPOSES]);
            }
            case 'items': {
                $scan = pckScan($pdo, (int)($_GET['scan'] ?? 0));
                $read = $pdo->prepare("SELECT DISTINCT Page FROM PatronCheckItems WHERE ScanID = ?"); $read->execute([$scan['id']]);
                pckOut(['scan' => $scan, 'items' => pckItemsOut($pdo, (int)$scan['id']), 'purposes' => PAT_PURPOSES,
                        'patrons' => array_map(fn($p) => ['id' => (int)$p['id'], 'name' => patName($p), 'city' => $p['City']], pckPatrons($pdo))]);
            }
            case 'page': {
                $scan = pckScan($pdo, (int)($_GET['scan'] ?? 0));
                $page = max(1, (int)($_GET['page'] ?? 1));
                $cache = PCK_DIR . '/cache/' . $scan['id'] . '-' . $page . '.jpg';
                if (!is_file($cache)) {
                    @mkdir(dirname($cache), 0775, true);
                    $b = lcPageImage(pckPath($scan), $page, true);
                    if (!$b) pckFail('Could not render the page', 500);
                    file_put_contents($cache, base64_decode($b));
                }
                header('Content-Type: image/jpeg'); header('Cache-Control: private, max-age=86400');
                readfile($cache); exit;
            }
        }
        pckFail('Unknown action');
    }

    if ($action === 'upload') {
        $f = $_FILES['file'] ?? null;
        if (!$f || $f['error'] !== UPLOAD_ERR_OK) pckFail('No file');
        if (!preg_match('/\.pdf$/i', $f['name'])) pckFail('Please upload a PDF');
        @mkdir(PCK_DIR, 0775, true);
        $name = bin2hex(random_bytes(6)) . '_' . preg_replace('/[^A-Za-z0-9._-]+/', '_', basename($f['name']));
        if (!move_uploaded_file($f['tmp_name'], PCK_DIR . '/' . $name)) pckFail('Could not store the file', 500);
        $md5 = md5_file(PCK_DIR . '/' . $name);
        $same = $pdo->prepare("SELECT id FROM PatronCheckScans WHERE FileMd5 = ? LIMIT 1"); $same->execute([$md5]);
        if ($sid = (int)$same->fetchColumn()) {   // dieselbe Datei gab es schon: nicht noch einmal einlesen
            @unlink(PCK_DIR . '/' . $name);
            pckOut(['scan' => pckScan($pdo, $sid), 'duplicateFile' => true]);
        }
        $pages = lcPageCount(PCK_DIR . '/' . $name);
        $pdo->prepare("INSERT INTO PatronCheckScans (FileName, OrigName, FileMd5, Pages, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")->execute([$name, mb_substr($f['name'], 0, 255), $md5, $pages, patNow(), $login]);
        pckOut(['scan' => pckScan($pdo, (int)$pdo->lastInsertId())]);
    }

    switch ($action) {
        case 'analyze': {
            $scan = pckScan($pdo, (int)($in['scan'] ?? 0));
            $page = max(1, (int)($in['page'] ?? 1));
            $has = $pdo->prepare("SELECT COUNT(*) FROM PatronCheckItems WHERE ScanID = ? AND Page = ?"); $has->execute([$scan['id'], $page]);
            if ((int)$has->fetchColumn() && empty($in['force'])) pckOut(['ok' => true, 'skipped' => true]);
            $checks = pckRead(pckPath($scan), $page);
            // Neu lesen: nur noch offene Einträge dieser Seite ersetzen, übernommene bleiben
            $pdo->prepare("DELETE FROM PatronCheckItems WHERE ScanID = ? AND Page = ? AND Status <> 'imported'")->execute([$scan['id'], $page]);
            $ins = $pdo->prepare("INSERT INTO PatronCheckItems (ScanID, Page, Idx, PayerNames, Address, CheckDate, Amount, Memo, CheckNo, Bank, Payee, Purpose, PatronID, Status, created_at, created_by)
                                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)");
            $patrons = pckPatrons($pdo);
            $i = 0;
            foreach ($checks as $c) {
                $names = implode("\n", array_filter(array_map(fn($n) => trim((string)$n), (array)($c['payer_names'] ?? []))));
                $date = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($c['date'] ?? '')) ? $c['date'] : null;
                $purpose = isset(PAT_PURPOSES[$c['purpose'] ?? '']) ? $c['purpose'] : 'choir';
                $item = ['PayerNames' => $names, 'Address' => trim((string)($c['address'] ?? ''))];
                $cand = pckCandidates($item, $patrons);
                $auto = ($cand && $cand[0]['score'] >= 0.95) ? $cand[0]['id'] : null;   // eindeutig gleicher Name → gleich zuordnen
                $ins->execute([$scan['id'], $page, $i++, mb_substr($names, 0, 500), mb_substr($item['Address'], 0, 500), $date, is_numeric($c['amount'] ?? null) && $c['amount'] > 0 ? round((float)$c['amount'], 2) : null,
                               mb_substr(trim((string)($c['memo'] ?? '')), 0, 500), mb_substr(trim((string)($c['check_number'] ?? '')), 0, 40), mb_substr(trim((string)($c['bank'] ?? '')), 0, 120),
                               mb_substr(trim((string)($c['payee'] ?? '')), 0, 255), $purpose, $auto, patNow(), $login]);
            }
            pckOut(['ok' => true, 'found' => count($checks)]);
        }
        case 'item_save': {
            $id = (int)($in['id'] ?? 0);
            $allowed = ['PayerNames' => 500, 'Address' => 500, 'CheckDate' => 10, 'Amount' => 12, 'Memo' => 500, 'CheckNo' => 40, 'Purpose' => 30, 'PatronID' => 0];
            $set = [];
            foreach ((array)($in['fields'] ?? []) as $k => $v) {
                if (!isset($allowed[$k])) continue;
                if ($k === 'PatronID') { $set[$k] = (int)$v ?: null; continue; }
                if ($k === 'Amount') { $set[$k] = is_numeric($v) ? round((float)$v, 2) : null; continue; }
                if ($k === 'CheckDate') { $set[$k] = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$v) ? $v : null; continue; }
                if ($k === 'Purpose') { $set[$k] = isset(PAT_PURPOSES[$v]) ? $v : 'general'; continue; }
                $set[$k] = mb_substr(trim((string)$v), 0, $allowed[$k]);
            }
            if ($set) $pdo->prepare("UPDATE PatronCheckItems SET " . implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($set))) . ", modified_at = ?, modified_by = ? WHERE id = ? AND Status <> 'imported'")
                         ->execute([...array_values($set), patNow(), $login, $id]);
            pckOut(['ok' => true]);
        }
        case 'item_skip': {
            $pdo->prepare("UPDATE PatronCheckItems SET Status = ?, modified_at = ?, modified_by = ? WHERE id = ? AND Status <> 'imported'")->execute([!empty($in['skip']) ? 'skipped' : 'open', patNow(), $login, (int)($in['id'] ?? 0)]);
            pckOut(['ok' => true]);
        }
        case 'item_import': {
            $id = (int)($in['id'] ?? 0);
            $st = $pdo->prepare("SELECT * FROM PatronCheckItems WHERE id = ?"); $st->execute([$id]);
            $it = $st->fetch(PDO::FETCH_ASSOC) ?: pckFail('Not found', 404);
            if ($it['Status'] === 'imported') pckFail('Already imported');
            if (!$it['CheckDate'] || !$it['Amount']) pckFail('Date and amount are needed');
            $pid = (int)$it['PatronID'];
            $pdo->beginTransaction();
            if (!$pid) {
                if (empty($in['newPatron'])) { $pdo->rollBack(); pckFail('Choose a patron or create a new one'); }
                $names = array_values(array_filter(array_map('trim', explode("\n", (string)$it['PayerNames']))));
                if (!$names) { $pdo->rollBack(); pckFail('No name on the check'); }
                [$f, $l] = pckSplit($names[0]);
                $display = implode(' & ', array_map(fn($n) => implode(' ', array_filter(pckSplit($n))), $names));
                $addr = trim((string)$it['Address']); $street = $addr; $city = $state = $zip = null;
                if (preg_match('/^(.*?),\s*([^,]+?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/i', $addr, $m)) { $street = $m[1]; $city = pckTitle($m[2]); $state = strtoupper($m[3]); $zip = $m[4]; }
                $pdo->prepare("INSERT INTO Patrons (FirstName, LastName, DisplayName, Address, City, State, Zip, Source, Status, Notes, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'parish', 'active', ?, ?, ?)")
                    ->execute([$f, $l, count($names) > 1 ? $display : null, $street !== '' ? pckTitle($street) : null, $city, $state, $zip, 'Created from a scanned check (' . patNow() . ')', patNow(), $login]);
                $pid = (int)$pdo->lastInsertId();
            }
            $note = trim(($it['Memo'] ? 'Memo: ' . $it['Memo'] : '') . ($it['Bank'] ? ($it['Memo'] ? ' · ' : '') . $it['Bank'] : ''));
            $pdo->prepare("INSERT INTO PatronDonations (PatronID, GiftDate, Amount, Purpose, Method, Reference, InKind, ThankedAt, Note, created_at, created_by) VALUES (?, ?, ?, ?, 'check', ?, 0, ?, ?, ?, ?)")
                ->execute([$pid, $it['CheckDate'], $it['Amount'], $it['Purpose'] ?: 'general', $it['CheckNo'] ?: null,
                           ($it['CheckDate'] < patSeasonBounds(patSeasonOf(patToday()))[0] || !empty($in['markThanked'])) ? patNow() : null   /* frühere Saisons: als bedankt */, mb_substr($note, 0, 255) ?: null, patNow(), $login]);
            $did = (int)$pdo->lastInsertId();
            patListForPurpose($pdo, $pid, $it['Purpose'] ?: null);
            $pdo->prepare("UPDATE PatronCheckItems SET PatronID = ?, DonationID = ?, Status = 'imported', modified_at = ?, modified_by = ? WHERE id = ?")->execute([$pid, $did, patNow(), $login, $id]);
            patLog($pdo, $pid, 'note', 'Gift from scanned check', patMoney((float)$it['Amount']) . ' on ' . $it['CheckDate'] . ($it['CheckNo'] ? ' (check #' . $it['CheckNo'] . ')' : ''), $login);
            $pdo->commit();
            pckOut(['ok' => true, 'patronId' => $pid, 'donationId' => $did]);
        }
    }
    pckFail('Unknown action');
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('[patron-checks] ' . $e->getMessage());
    pckFail('Error: ' . $e->getMessage(), 500);
}
