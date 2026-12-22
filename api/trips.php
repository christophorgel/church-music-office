<?php
/**
 * api/trips.php — Menü „Trips" (seit 10.11.2026): Fortbildungsreisen und Konferenzen mit Kosten,
 * Belegen und Erstattung. Aus den offenen eigenen Auslagen einer Reise entsteht per Knopf ein
 * Check Request (ReimbursementDrafts, Status draft) samt Positionen und kopierten Belegen; dort wird
 * er wie jeder andere ergänzt, eingereicht und vom Music Director genehmigt (check-request-lib.php).
 *
 * Sichtbar/änderbar: nur die eigenen Reisen (OwnerID). Menü derzeit nur für den obersten Admin
 * (tabs.js permission 'Superuser'); die API prüft nur Anmeldung + Besitz, damit es später für alle
 * geöffnet werden kann.
 *
 * GET  ?action=list                        → { trips[], categories, budgetLines[] }
 * GET  ?action=get&id=                     → { trip, expenses[ …, receipts[], claim ] }
 * GET  ?action=receipt&id=                 → Beleg ausliefern (inline)
 * POST JSON {action: save_trip, id?, fields}          → { ok, id }
 * POST JSON {action: delete_trip, id}                 → { ok }   (löscht Ausgaben + Belege der Reise, nicht die Check Requests)
 * POST JSON {action: save_expense, id?, tripId, fields} → { ok, id }
 * POST JSON {action: delete_expense, id}              → { ok }   (nur solange sie in keinem Check Request steckt)
 * POST multipart action=upload, expenseId, file       → { ok, receipt }  (PDF/JPG/PNG/WEBP/GIF, max. 8 MB)
 * POST JSON {action: delete_receipt, id}              → { ok }
 * POST JSON {action: create_check_request, tripId, expenseIds?} → { ok, draftId, items, receipts }
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['closeSession' => true]);
require_once __DIR__ . '/check-request-lib.php';

const TR_CATEGORIES = [
    'registration' => 'Registration / tuition',
    'airfare'      => 'Airfare',
    'lodging'      => 'Lodging',
    'meals'        => 'Meals',
    'transport'    => 'Ground transportation',
    'mileage'      => 'Mileage / parking',
    'materials'    => 'Books / music / materials',
    'other'        => 'Other',
];
const TR_PAID_BY = ['me' => 'Paid by me (reimburse)', 'parish' => 'Paid by the parish'];
const TR_EXT = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif'];
const TR_MAX_BYTES = 8 * 1024 * 1024;   // effektives PHP-Upload-Limit des Servers
const TR_MAX_ITEMS = 8;                 // Zeilen auf dem Check-Request-Formular (CR_MAX_ITEMS)

$method = $_SERVER['REQUEST_METHOD'];
$uid    = (int)($user['id'] ?? 0);
$login  = mb_substr((string)($user['email'] ?? 'user'), 0, 64);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$in = [];
if ($method === 'POST' && empty($_FILES)) $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ($in['action'] ?? '')));

function trOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function trFail(string $msg, int $code = 400): never { trOut(['error' => $msg], $code); }

/** Ablage der Belege: olqa-data/trips/<tripId>/ (außerhalb des Web-Ordners, Test und Live teilen ihn). */
function trDir(int $tripId, bool $create = true): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/trips/' . $tripId;
    if ($create && !is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new RuntimeException('Storage folder missing');
    return $dir;
}
function trDate($v): ?string {
    $v = trim((string)$v);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null;
}
function trMoney($v): ?string {
    $v = str_replace([',', '$', ' '], '', trim((string)$v));
    if ($v === '') return null;
    if (!is_numeric($v)) trFail('Amounts must be numbers.');
    return number_format(round((float)$v, 2), 2, '.', '');
}
function trText($v, int $max): ?string {
    $v = trim((string)$v);
    return $v === '' ? null : mb_substr($v, 0, $max);
}
/** Eigene Reise oder 404 (fremde Reisen gibt es für den Aufrufer nicht). */
function trTrip(PDO $pdo, int $id, int $uid): array {
    $st = $pdo->prepare("SELECT * FROM Trips WHERE id = ? AND OwnerID = ?");
    $st->execute([$id, $uid]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: trFail('Trip not found', 404);
}
function trExpense(PDO $pdo, int $id, int $uid): array {
    $st = $pdo->prepare("SELECT e.* FROM TripExpenses e JOIN Trips t ON t.id = e.TripID WHERE e.id = ? AND t.OwnerID = ?");
    $st->execute([$id, $uid]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: trFail('Expense not found', 404);
}

/**
 * Stand der Erstattung je Ausgabe: steckt sie in einem Check Request, dessen Position es noch gibt?
 * Gelöschter Entwurf oder gelöschte Position → wieder offen (Verweis wird geleert).
 * @return array<int, array{status:string, draftId:?int, title:?string}>
 */
function trClaims(PDO $pdo, array $expenses): array {
    $out = [];
    $ids = array_values(array_unique(array_filter(array_map(fn($e) => (int)$e['DraftItemID'], $expenses))));
    $alive = [];
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $st = $pdo->prepare("SELECT i.id, d.id AS DraftID, d.Status, d.Title FROM ReimbursementDraftItems i
                               JOIN ReimbursementDrafts d ON d.id = i.DraftID WHERE i.id IN ($ph)");
        $st->execute($ids);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $alive[(int)$r['id']] = $r;
    }
    $clear = $pdo->prepare("UPDATE TripExpenses SET DraftID = NULL, DraftItemID = NULL WHERE id = ?");
    foreach ($expenses as $e) {
        $eid = (int)$e['id'];
        if ($e['PaidBy'] === 'parish') { $out[$eid] = ['status' => 'parish', 'draftId' => null, 'title' => null]; continue; }
        $item = (int)$e['DraftItemID'];
        if ($item && isset($alive[$item])) {
            $a = $alive[$item];
            $out[$eid] = ['status' => (string)$a['Status'], 'draftId' => (int)$a['DraftID'], 'title' => $a['Title']];
            continue;
        }
        if ($item || (int)$e['DraftID']) $clear->execute([$eid]);
        $out[$eid] = ['status' => 'open', 'draftId' => null, 'title' => null];
    }
    return $out;
}

/** Summen einer Reise für Liste und Kopf. */
function trTotals(array $expenses, array $claims): array {
    $t = ['total' => 0.0, 'parish' => 0.0, 'mine' => 0.0, 'open' => 0.0, 'pending' => 0.0, 'approved' => 0.0, 'count' => count($expenses), 'missingReceipts' => 0];
    foreach ($expenses as $e) {
        $a = (float)$e['Betrag'];
        $t['total'] += $a;
        $c = $claims[(int)$e['id']]['status'] ?? 'open';
        if ($c === 'parish') { $t['parish'] += $a; continue; }
        $t['mine'] += $a;
        if ($c === 'open') $t['open'] += $a;
        elseif (in_array($c, ['approved', 'finalized'], true)) $t['approved'] += $a;
        else $t['pending'] += $a;
        if (array_key_exists('receiptCount', $e) && (int)$e['receiptCount'] === 0) $t['missingReceipts']++;
    }
    foreach (['total', 'parish', 'mine', 'open', 'pending', 'approved'] as $k) $t[$k] = round($t[$k], 2);
    return $t;
}

function trLoadExpenses(PDO $pdo, array $tripIds): array {
    if (!$tripIds) return [];
    $ph = implode(',', array_fill(0, count($tripIds), '?'));
    $st = $pdo->prepare("SELECT e.*, (SELECT COUNT(*) FROM TripReceipts r WHERE r.ExpenseID = e.id) AS receiptCount
                           FROM TripExpenses e WHERE e.TripID IN ($ph) ORDER BY e.Datum IS NULL, e.Datum, e.id");
    $st->execute($tripIds);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function trBudgetLines(PDO $pdo): array {
    try {
        return $pdo->query("SELECT l.id, l.Name AS name, COALESCE(a.name, l.Area) AS area, c.Code AS account
                              FROM BudgetLines l LEFT JOIN BudgetAreas a ON a.id = l.AreaID
                              LEFT JOIN BudgetAccounts c ON c.id = l.AccountID
                             WHERE l.Active = 1 ORDER BY a.sequence, area, l.Sort, l.Name")->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) {
        error_log('[trips] budget lines: ' . $e->getMessage());
        return [];
    }
}

apiRun(function () use ($pdo, $user, $uid, $login, $method, $in, $action) {
    if ($uid <= 0) trFail('Not allowed', 403);

    // ------------------------------------------------------------ GET
    if ($method === 'GET') {
        if ($action === 'list') {
            $st = $pdo->prepare("SELECT * FROM Trips WHERE OwnerID = ? ORDER BY StartDate IS NULL, StartDate DESC, id DESC");
            $st->execute([$uid]);
            $trips = $st->fetchAll(PDO::FETCH_ASSOC);
            $exp = trLoadExpenses($pdo, array_map(fn($t) => (int)$t['id'], $trips));
            $claims = trClaims($pdo, $exp);
            $by = [];
            foreach ($exp as $e) $by[(int)$e['TripID']][] = $e;
            foreach ($trips as &$t) $t['totals'] = trTotals($by[(int)$t['id']] ?? [], $claims);
            unset($t);
            trOut(['trips' => $trips, 'categories' => TR_CATEGORIES, 'paidBy' => TR_PAID_BY, 'budgetLines' => trBudgetLines($pdo)]);
        }
        if ($action === 'get') {
            $trip = trTrip($pdo, (int)($_GET['id'] ?? 0), $uid);
            $exp = trLoadExpenses($pdo, [(int)$trip['id']]);
            $claims = trClaims($pdo, $exp);
            $rec = [];
            if ($exp) {
                $ph = implode(',', array_fill(0, count($exp), '?'));
                $st = $pdo->prepare("SELECT id, ExpenseID, FileName, MimeType, FileSize FROM TripReceipts WHERE ExpenseID IN ($ph) ORDER BY id");
                $st->execute(array_map(fn($e) => (int)$e['id'], $exp));
                foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $rec[(int)$r['ExpenseID']][] = $r;
            }
            foreach ($exp as &$e) {
                $e['receipts'] = $rec[(int)$e['id']] ?? [];
                $e['claim'] = $claims[(int)$e['id']];
            }
            unset($e);
            $trip['totals'] = trTotals($exp, $claims);
            trOut(['trip' => $trip, 'expenses' => $exp]);
        }
        if ($action === 'receipt') {
            $st = $pdo->prepare("SELECT r.*, e.TripID FROM TripReceipts r JOIN TripExpenses e ON e.id = r.ExpenseID
                                   JOIN Trips t ON t.id = e.TripID WHERE r.id = ? AND t.OwnerID = ?");
            $st->execute([(int)($_GET['id'] ?? 0), $uid]);
            $r = $st->fetch(PDO::FETCH_ASSOC) ?: trFail('Receipt not found', 404);
            $path = trDir((int)$r['TripID'], false) . '/' . basename($r['StoredName']);
            if (!is_file($path)) trFail('File missing', 404);
            header_remove('Content-Type');
            header('Content-Type: ' . ($r['MimeType'] ?: 'application/octet-stream'));
            header('Content-Length: ' . filesize($path));
            header('Content-Disposition: inline; filename="' . str_replace('"', '', $r['FileName']) . '"');
            header('X-Content-Type-Options: nosniff');
            readfile($path);
            exit;
        }
        trFail('Unknown action');
    }

    if ($method !== 'POST') trFail('Method not allowed', 405);

    // ------------------------------------------------------------ Upload (multipart)
    if ($action === 'upload') {
        $e = trExpense($pdo, (int)($_POST['expenseId'] ?? 0), $uid);
        $f = $_FILES['file'] ?? null;
        if (!$f || !is_uploaded_file($f['tmp_name'])) trFail('No file received (max. 8 MB).');
        if ($f['error'] !== UPLOAD_ERR_OK) trFail('Upload error ' . $f['error']);
        if ($f['size'] > TR_MAX_BYTES) trFail('File too large (max. 8 MB).');
        $name = trim(preg_replace('~[\x00-\x1F\x7F/\\\\:*?"<>|]+~', '-', (string)$f['name'])) ?: 'receipt';
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!isset(TR_EXT[$ext])) trFail('Receipts can be PDF, JPG, PNG, WEBP or GIF.');
        $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: '';
        if (!in_array($mime, array_values(TR_EXT), true)) trFail('This file type is not allowed: ' . $mime);
        $stored = bin2hex(random_bytes(8)) . '.' . $ext;
        $dir = trDir((int)$e['TripID']);
        if (!move_uploaded_file($f['tmp_name'], $dir . '/' . $stored)) throw new RuntimeException('Could not store the file');
        $pdo->prepare("INSERT INTO TripReceipts (created_at, created_by, ExpenseID, FileName, StoredName, MimeType, FileSize) VALUES (UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?)")
            ->execute([$login, (int)$e['id'], mb_substr($name, 0, 255), $stored, $mime, (int)$f['size']]);
        trOut(['ok' => true, 'receipt' => ['id' => (int)$pdo->lastInsertId(), 'ExpenseID' => (int)$e['id'], 'FileName' => $name, 'MimeType' => $mime, 'FileSize' => (int)$f['size']]]);
    }

    switch ($action) {
        case 'save_trip': {
            $f = $in['fields'] ?? [];
            $title = trText($f['Title'] ?? '', 255) ?? trFail('Please give the trip a title.');
            $start = trDate($f['StartDate'] ?? '');
            $end = trDate($f['EndDate'] ?? '');
            if ($start && $end && $end < $start) trFail('The trip cannot end before it starts.');
            $line = (int)($f['BudgetLineID'] ?? 0) ?: null;
            $vals = [$title, trText($f['Location'] ?? '', 255), $start, $end, trText($f['Purpose'] ?? '', 5000),
                     trMoney($f['Budget'] ?? ''), $line, trText($f['Notes'] ?? '', 5000)];
            $id = (int)($in['id'] ?? 0);
            if ($id) {
                trTrip($pdo, $id, $uid);
                $pdo->prepare("UPDATE Trips SET Title = ?, Location = ?, StartDate = ?, EndDate = ?, Purpose = ?, Budget = ?, BudgetLineID = ?, Notes = ?,
                                      modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?")
                    ->execute([...$vals, $login, $id]);
            } else {
                $pdo->prepare("INSERT INTO Trips (created_at, created_by, modified_at, modified_by, OwnerID, Title, Location, StartDate, EndDate, Purpose, Budget, BudgetLineID, Notes)
                               VALUES (UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                    ->execute([$login, $login, $uid, ...$vals]);
                $id = (int)$pdo->lastInsertId();
            }
            trOut(['ok' => true, 'id' => $id]);
        }
        case 'delete_trip': {
            $trip = trTrip($pdo, (int)($in['id'] ?? 0), $uid);
            $dir = trDir((int)$trip['id'], false);
            $pdo->prepare("DELETE FROM Trips WHERE id = ?")->execute([(int)$trip['id']]);   // Kaskade: Ausgaben + Belege
            if (is_dir($dir)) { foreach (glob($dir . '/*') ?: [] as $file) @unlink($file); @rmdir($dir); }
            trOut(['ok' => true]);
        }
        case 'save_expense': {
            $f = $in['fields'] ?? [];
            $id = (int)($in['id'] ?? 0);
            $cat = (string)($f['Category'] ?? 'other');
            if (!isset(TR_CATEGORIES[$cat])) $cat = 'other';
            $paid = ($f['PaidBy'] ?? 'me') === 'parish' ? 'parish' : 'me';
            $vals = [trDate($f['Datum'] ?? ''), $cat, trText($f['Vendor'] ?? '', 255), trText($f['Description'] ?? '', 500), trMoney($f['Betrag'] ?? ''), $paid];
            if ($id) {
                $e = trExpense($pdo, $id, $uid);
                $claim = trClaims($pdo, [$e])[$id]['status'];
                if (!in_array($claim, ['open', 'parish', 'draft', 'returned'], true)) {
                    trFail('This expense is already in a submitted check request and can no longer be changed here.', 409);
                }
                $pdo->prepare("UPDATE TripExpenses SET Datum = ?, Category = ?, Vendor = ?, Description = ?, Betrag = ?, PaidBy = ?,
                                      modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?")
                    ->execute([...$vals, $login, $id]);
            } else {
                $trip = trTrip($pdo, (int)($in['tripId'] ?? 0), $uid);
                $pdo->prepare("INSERT INTO TripExpenses (created_at, created_by, modified_at, modified_by, TripID, Datum, Category, Vendor, Description, Betrag, PaidBy)
                               VALUES (UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?, ?, ?)")
                    ->execute([$login, $login, (int)$trip['id'], ...$vals]);
                $id = (int)$pdo->lastInsertId();
            }
            trOut(['ok' => true, 'id' => $id]);
        }
        case 'delete_expense': {
            $e = trExpense($pdo, (int)($in['id'] ?? 0), $uid);
            $claim = trClaims($pdo, [$e])[(int)$e['id']]['status'];
            if (!in_array($claim, ['open', 'parish'], true)) trFail('This expense is in a check request. Remove it there first.', 409);
            $st = $pdo->prepare("SELECT StoredName FROM TripReceipts WHERE ExpenseID = ?");
            $st->execute([(int)$e['id']]);
            $dir = trDir((int)$e['TripID'], false);
            foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $s) @unlink($dir . '/' . basename($s));
            $pdo->prepare("DELETE FROM TripExpenses WHERE id = ?")->execute([(int)$e['id']]);
            trOut(['ok' => true]);
        }
        case 'delete_receipt': {
            $st = $pdo->prepare("SELECT r.*, e.TripID FROM TripReceipts r JOIN TripExpenses e ON e.id = r.ExpenseID
                                   JOIN Trips t ON t.id = e.TripID WHERE r.id = ? AND t.OwnerID = ?");
            $st->execute([(int)($in['id'] ?? 0), $uid]);
            $r = $st->fetch(PDO::FETCH_ASSOC) ?: trFail('Receipt not found', 404);
            @unlink(trDir((int)$r['TripID'], false) . '/' . basename($r['StoredName']));
            $pdo->prepare("DELETE FROM TripReceipts WHERE id = ?")->execute([(int)$r['id']]);
            trOut(['ok' => true]);
        }
        case 'create_check_request':
            trOut(trCreateCheckRequest($pdo, $user, $uid, $login, (int)($in['tripId'] ?? 0), $in['expenseIds'] ?? null));
    }
    trFail('Unknown action');
});

/**
 * Check Request aus den offenen eigenen Auslagen einer Reise (oder einer Auswahl daraus):
 * neuer Entwurf mit vorbelegtem Kopf (Empfänger = man selbst, Grund = Reise), je Ausgabe eine Position
 * (bei mehr als 8 je Kategorie zusammengefasst) und Kopien der Belege an den Positionen.
 */
function trCreateCheckRequest(PDO $pdo, array $user, int $uid, string $login, int $tripId, $only): array {
    $trip = trTrip($pdo, $tripId, $uid);
    $exp = trLoadExpenses($pdo, [$tripId]);
    $claims = trClaims($pdo, $exp);
    $want = is_array($only) && $only ? array_map('intval', $only) : null;
    $open = array_values(array_filter($exp, fn($e) => ($claims[(int)$e['id']]['status'] ?? '') === 'open'
        && ($want === null || in_array((int)$e['id'], $want, true))));
    if (!$open) trFail('There are no open expenses paid by you on this trip.');
    foreach ($open as $e) {
        if (!$e['Datum'] || !((float)$e['Betrag'] > 0) || trim((string)$e['Vendor']) === '') {
            trFail('Every expense needs a date, a vendor and an amount before it can go on a check request.');
        }
    }

    // Positionen: je Ausgabe eine; passen sie nicht aufs Formular, je Kategorie zusammenfassen
    $groups = [];
    if (count($open) <= TR_MAX_ITEMS) {
        foreach ($open as $e) $groups[] = [$e];
    } else {
        $byCat = [];
        foreach ($open as $e) $byCat[$e['Category']][] = $e;
        $groups = array_values($byCat);
        if (count($groups) > TR_MAX_ITEMS) trFail('Too many expense categories for one check request. Select fewer expenses.');
    }

    $dates = array_filter([$trip['StartDate'], $trip['EndDate']]);
    $span = $dates ? ' (' . implode(' – ', array_map(fn($d) => (int)substr($d, 5, 2) . '/' . (int)substr($d, 8, 2) . '/' . substr($d, 0, 4), array_unique($dates))) . ')' : '';
    $name = crPersonName($pdo, $uid);
    $addr = '';
    try {
        $st = $pdo->prepare("SELECT Address FROM Benutzer WHERE id = ?");
        $st->execute([$uid]);
        $addr = trim((string)$st->fetchColumn());
    } catch (Throwable $e) { /* Spalte fehlt → Adresse bleibt leer */ }
    $a = ['street' => $addr, 'city' => '', 'state' => '', 'zip' => ''];
    if (preg_match('/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?)\s*$/', $addr, $m)) {
        $a = ['street' => trim($m[1]), 'city' => trim($m[2]), 'state' => strtoupper($m[3]), 'zip' => $m[4]];
    }
    $check = [
        'payeeRef' => 'u:' . $uid, 'name' => $name, 'requester' => $name,
        'street' => $a['street'], 'city' => $a['city'], 'state' => $a['state'], 'zip' => $a['zip'],
        'needed' => church_today('+7 days'),
        'reason' => mb_substr('Reimbursement of travel expenses – ' . $trip['Title'] . ($trip['Location'] ? ', ' . $trip['Location'] : '') . $span, 0, 250),
        'delivery' => 'mail',
    ];

    $receiptsBase = (realpath(__DIR__ . '/../uploads') ?: (__DIR__ . '/../uploads')) . '/reimbursement-receipts';
    $tripDir = trDir($tripId, false);
    $copied = 0;
    $pdo->beginTransaction();
    try {
        $pdo->prepare("INSERT INTO ReimbursementDrafts (created_at, created_by, modified_at, modified_by, Title, Status, OwnerID, Notes, CheckData)
                       VALUES (UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?, ?, 'draft', ?, ?, ?)")
            ->execute([$login, $login, mb_substr($trip['Title'] . ' – travel expenses', 0, 255), $uid,
                       'Created from Trips (trip #' . $tripId . ')', json_encode($check, JSON_UNESCAPED_UNICODE)]);
        $draftId = (int)$pdo->lastInsertId();
        $insItem = $pdo->prepare("INSERT INTO ReimbursementDraftItems (sequence, created_at, created_by, modified_at, modified_by, DraftID, BudgetLineID, Datum, Vendor, Betrag, Notiz)
                                  VALUES (?, UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?, ?)");
        $link = $pdo->prepare("UPDATE TripExpenses SET DraftID = ?, DraftItemID = ? WHERE id = ?");
        $recSel = $pdo->prepare("SELECT * FROM TripReceipts WHERE ExpenseID = ? ORDER BY id");
        $insRec = $pdo->prepare("INSERT INTO ReimbursementReceipts (created_at, created_by, modified_at, modified_by, DraftItemID, FileName, FilePath, MimeType, FileSize)
                                 VALUES (UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?)");
        $targetDir = $receiptsBase . '/' . $draftId;
        foreach ($groups as $i => $g) {
            $cat = TR_CATEGORIES[$g[0]['Category']] ?? 'Other';
            $sum = round(array_sum(array_map(fn($e) => (float)$e['Betrag'], $g)), 2);
            $date = min(array_map(fn($e) => $e['Datum'], $g));
            if (count($g) === 1) {
                $vendor = $g[0]['Vendor'];
                $note = $cat . ($g[0]['Description'] ? ' – ' . $g[0]['Description'] : '');
            } else {
                $vendor = implode(', ', array_unique(array_map(fn($e) => trim((string)$e['Vendor']), $g)));
                $note = $cat . ' (' . count($g) . ' receipts)';
            }
            $insItem->execute([$i + 1, $login, $login, $draftId, $trip['BudgetLineID'] ?: null, $date,
                               mb_substr($vendor, 0, 255), number_format($sum, 2, '.', ''), mb_substr($note, 0, 1000)]);
            $itemId = (int)$pdo->lastInsertId();
            foreach ($g as $e) {
                $link->execute([$draftId, $itemId, (int)$e['id']]);
                $recSel->execute([(int)$e['id']]);
                foreach ($recSel->fetchAll(PDO::FETCH_ASSOC) as $r) {
                    $src = $tripDir . '/' . basename($r['StoredName']);
                    if (!is_file($src)) continue;
                    if (!is_dir($targetDir) && !@mkdir($targetDir, 0775, true) && !is_dir($targetDir)) throw new RuntimeException('Receipts folder missing');
                    $fname = preg_replace('~[\x00-\x1F\x7F/\\\\:*?"<>|]+~', '-', $r['FileName']) ?: 'receipt';
                    $ext = strtolower(pathinfo($fname, PATHINFO_EXTENSION));
                    $base = $ext ? substr($fname, 0, -(strlen($ext) + 1)) : $fname;
                    $final = $fname;
                    for ($n = 1; file_exists($targetDir . '/' . $final); $n++) $final = $ext ? "$base ($n).$ext" : "$base ($n)";
                    if (!@copy($src, $targetDir . '/' . $final)) throw new RuntimeException('Could not copy a receipt');
                    $insRec->execute([$login, $login, $itemId, $final, "reimbursement-receipts/$draftId/$final", $r['MimeType'], (int)$r['FileSize']]);
                    $copied++;
                }
            }
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        if (isset($targetDir) && is_dir($targetDir)) { foreach (glob($targetDir . '/*') ?: [] as $file) @unlink($file); @rmdir($targetDir); }
        throw $e;
    }
    try {
        require_once __DIR__ . '/ws-notify.php';
        wsNotify('update', 'ReimbursementDrafts', $draftId);
    } catch (Throwable $e) { /* Live-Hinweis darf den Ablauf nicht kippen */ }
    return ['ok' => true, 'draftId' => $draftId, 'items' => count($groups), 'expenses' => count($open), 'receipts' => $copied];
}
