<?php
/**
 * api/instruments-maintenance.php — Menü „Instruments" (seit 18.10.2026, nur oberster Admin wie Organ Recitals):
 * Instrumenten-Kartei der Pfarrei (Orgel, Klaviere, Flügel, E-Piano, Cembalo) mit Wartungs-/Stimmhistorie,
 * nächster Fälligkeit, Dokumenten (Verträge, Rechnungen, Gutachten) und Kosten je Haushaltsjahr (Juli–Juni).
 * Nicht zu verwechseln mit api/instruments-lib.php (Instrumente, die Personen spielen).
 *
 * GET  ?action=list[&inactive=1]        → Instrumente mit letztem Service, nächster Fälligkeit und Status (overdue / due-soon ≤ 30 Tage / ok / none)
 * GET  ?action=get&id=                  → Instrument + Service-Historie + Dokumente + Protokoll + Kosten je Haushaltsjahr
 * GET  ?action=doc&id=[&download=1]     → Datei eines Instruments (church_uploads_dir()/instruments/<id>/; nur PDF und Bilder inline)
 * POST multipart action=upload, id, kind, note, file → Datei ablegen
 * POST JSON {action: save|delete|service_save|service_delete|doc_delete, …}
 *   delete löscht nur ein Instrument ohne Services und Dokumente; sonst wird es inaktiv gesetzt.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';

// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben ($_SESSION bleibt lesbar, nur die Sperre fällt)
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can manage instruments', 'closeSession' => true]);
$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ''));
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

const INS_TYPES = ['organ' => 'Organ', 'piano' => 'Piano', 'grand' => 'Grand piano', 'digital' => 'Digital piano', 'harpsichord' => 'Harpsichord', 'other' => 'Other'];
const INS_SERVICE_KINDS = ['tuning' => 'Tuning', 'maintenance' => 'Maintenance', 'repair' => 'Repair', 'inspection' => 'Inspection', 'cleaning' => 'Cleaning', 'other' => 'Other'];
const INS_DOC_KINDS = ['contract' => 'Contract', 'invoice' => 'Invoice', 'report' => 'Report', 'manual' => 'Manual', 'photo' => 'Photo', 'other' => 'Other'];
// Endung → gespeicherter MIME-Typ; der Inhalt wird mit church_upload_content_matches() gegen die Endung geprüft
const INS_UPLOAD_EXT = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp',
                        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'doc' => 'application/msword',
                        'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'txt' => 'text/plain'];
const INS_DUE_SOON_DAYS = 30;
// Feld => [Art, Max-Länge]
const INS_FIELDS = [
    'Name' => ['text', 160], 'Type' => ['type', 0], 'Location' => ['text', 160], 'Maker' => ['text', 160], 'Model' => ['text', 160], 'Year' => ['year', 0],
    'SerialNo' => ['text', 120], 'Description' => ['text', 20000], 'ServiceIntervalMonths' => ['months', 0], 'Active' => ['bool', 0], 'Notes' => ['text', 20000],
];
const INS_SERVICE_FIELDS = [
    'Date' => ['date', 0], 'Kind' => ['kind', 0], 'Vendor' => ['text', 160], 'Contact' => ['text', 255], 'Cost' => ['money', 0], 'Description' => ['text', 20000], 'NextDue' => ['date', 0],
];

function insOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function insFail(string $msg, int $code = 400): never { insOut(['error' => $msg], $code); }

function insDate($v): ?string { $v = trim((string)$v); return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) && church_parse_day($v) ? $v : null; }
function insMoney($v): ?string {
    $v = str_replace([',', '$', ' '], '', trim((string)$v));
    if ($v === '') return null;
    if (!is_numeric($v) || (float)$v < 0) insFail('Amounts must be numbers');
    return number_format((float)$v, 2, '.', '');
}
/** Haushaltsjahr Juli–Juni wie die Recital-Saison: 2027-03-14 → „2026-27". */
function insFiscalYear(string $day): string {
    $y = (int)substr($day, 0, 4); $m = (int)substr($day, 5, 2);
    $start = $m >= 7 ? $y : $y - 1;
    return sprintf('%d-%02d', $start, ($start + 1) % 100);
}
/** Ordner der Dateien eines Instruments unter den App-Uploads; Dateien kommen nur über ?action=doc heraus (Apache: .htaccess sperrt den Ordner). */
function insDir(int $id): string {
    $base = church_uploads_dir() . '/instruments';
    $dir = $base . '/' . $id;
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new RuntimeException('Storage folder missing');
    if (!is_file($base . '/.htaccess')) @file_put_contents($base . '/.htaccess', "Require all denied\n");
    return $dir;
}
function insLog(PDO $pdo, int $id, string $kind, ?string $subject, ?string $body, string $by): void {
    $pdo->prepare("INSERT INTO InstrumentActivity (InstrumentID, Kind, Subject, Body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
        ->execute([$id, $kind, $subject !== null ? mb_substr($subject, 0, 255) : null, $body, church_utc_stamp(), mb_substr($by, 0, 64)]);
}
function insRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM Instruments WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: insFail('Instrument not found', 404);
}
function insServiceRow(PDO $pdo, int $id, int $instrumentId): array {
    $st = $pdo->prepare("SELECT * FROM InstrumentService WHERE id = ? AND InstrumentID = ?");
    $st->execute([$id, $instrumentId]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: insFail('Service entry not found', 404);
}

/**
 * Letzter Service und nächste Fälligkeit eines Instruments. Die Fälligkeit ist das NextDue des jüngsten
 * Service-Eintrags, sonst dessen Datum + ServiceIntervalMonths; ohne Service oder Intervall gibt es keine.
 * Status: overdue (vor heute), due-soon (in ≤ 30 Tagen), ok, none.
 */
function insDue(PDO $pdo, array $i, string $today): array {
    $st = $pdo->prepare("SELECT Date, Kind, NextDue FROM InstrumentService WHERE InstrumentID = ? ORDER BY Date DESC, id DESC LIMIT 1");
    $st->execute([(int)$i['id']]);
    $last = $st->fetch(PDO::FETCH_ASSOC) ?: null;
    $due = null;
    if ($last) {
        $due = $last['NextDue'] ?: null;
        if (!$due && !empty($i['ServiceIntervalMonths'])) $due = church_day_modify($last['Date'], '+' . (int)$i['ServiceIntervalMonths'] . ' months') ?: null;
    }
    $soon = church_today('+' . INS_DUE_SOON_DAYS . ' days');
    $status = $due === null ? 'none' : ($due < $today ? 'overdue' : ($due <= $soon ? 'due-soon' : 'ok'));
    return ['LastService' => $last ? $last['Date'] : null, 'LastKind' => $last ? $last['Kind'] : null, 'NextDue' => $due, 'DueStatus' => $status];
}

try {
    if ($method === 'GET') {
        $today = church_today();
        if ($action === 'list') {
            $active = !empty($_GET['inactive']) ? 0 : 1;
            $st = $pdo->prepare("SELECT i.*, (SELECT COUNT(*) FROM InstrumentService s WHERE s.InstrumentID = i.id) AS ServiceCount,
                                        (SELECT COUNT(*) FROM InstrumentDocuments d WHERE d.InstrumentID = i.id) AS DocumentCount
                                   FROM Instruments i WHERE i.Active = ? ORDER BY i.Name");
            $st->execute([$active]);
            $rows = array_map(fn($i) => $i + insDue($pdo, $i, $today), $st->fetchAll(PDO::FETCH_ASSOC));
            // Fällige zuerst: überfällig, bald fällig, in Ordnung, ohne Fälligkeit; innerhalb nach Datum, dann Name
            $rank = ['overdue' => 0, 'due-soon' => 1, 'ok' => 2, 'none' => 3];
            usort($rows, fn($a, $b) => [$rank[$a['DueStatus']], $a['NextDue'] ?? '9999', $a['Name']] <=> [$rank[$b['DueStatus']], $b['NextDue'] ?? '9999', $b['Name']]);
            $counts = $pdo->query("SELECT Active, COUNT(*) n FROM Instruments GROUP BY Active")->fetchAll(PDO::FETCH_KEY_PAIR);
            insOut(['instruments' => $rows, 'counts' => ['active' => (int)($counts[1] ?? 0), 'inactive' => (int)($counts[0] ?? 0)],
                    'types' => INS_TYPES, 'serviceKinds' => INS_SERVICE_KINDS, 'docKinds' => INS_DOC_KINDS, 'dueSoonDays' => INS_DUE_SOON_DAYS, 'today' => $today]);
        }
        $id = (int)($_GET['id'] ?? 0);
        if ($action === 'get') {
            $i = insRow($pdo, $id);
            $sv = $pdo->prepare("SELECT * FROM InstrumentService WHERE InstrumentID = ? ORDER BY Date DESC, id DESC");
            $sv->execute([$id]);
            $services = $sv->fetchAll(PDO::FETCH_ASSOC);
            // Kosten je Haushaltsjahr (Juli–Juni), neuestes zuerst
            $costs = [];
            foreach ($services as $s) {
                if ($s['Cost'] === null) continue;
                $fy = insFiscalYear($s['Date']);
                $costs[$fy] = round(($costs[$fy] ?? 0) + (float)$s['Cost'], 2);
            }
            krsort($costs);
            $docs = $pdo->prepare("SELECT id, Kind, OrigName, Mime, Size, Note, created_at, created_by FROM InstrumentDocuments WHERE InstrumentID = ? ORDER BY created_at DESC, id DESC");
            $docs->execute([$id]);
            $act = $pdo->prepare("SELECT id, Kind, Subject, Body, created_at, created_by FROM InstrumentActivity WHERE InstrumentID = ? ORDER BY created_at DESC, id DESC LIMIT 200");
            $act->execute([$id]);
            insOut(['instrument' => $i + insDue($pdo, $i, $today), 'services' => $services, 'documents' => $docs->fetchAll(PDO::FETCH_ASSOC), 'activity' => $act->fetchAll(PDO::FETCH_ASSOC),
                    'costs' => array_map(fn($fy, $sum) => ['year' => $fy, 'total' => $sum], array_keys($costs), $costs), 'costTotal' => round(array_sum($costs), 2),
                    'currentYear' => insFiscalYear($today), 'types' => INS_TYPES, 'serviceKinds' => INS_SERVICE_KINDS, 'docKinds' => INS_DOC_KINDS, 'today' => $today]);
        }
        if ($action === 'doc') {
            $st = $pdo->prepare("SELECT * FROM InstrumentDocuments WHERE id = ?");
            $st->execute([$id]);
            $doc = $st->fetch(PDO::FETCH_ASSOC) ?: insFail('Document not found', 404);
            $path = insDir((int)$doc['InstrumentID']) . '/' . basename((string)$doc['StoredName']);
            if (!is_file($path)) insFail('File missing', 404);
            header_remove('Content-Type');
            $mime = $doc['Mime'] ?: 'application/octet-stream';
            header('Content-Type: ' . $mime);
            header('X-Content-Type-Options: nosniff');
            header('X-Frame-Options: SAMEORIGIN');   // Vorschau im Fenster (iframe); kein CSP, sonst blockiert Chromes PDF-Viewer
            $name = preg_replace('/[^\w.\- ()]+/u', '_', (string)$doc['OrigName']) ?: 'document';
            $inline = empty($_GET['download']) && in_array($mime, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], true);
            header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . $name . '"');
            header('Content-Length: ' . filesize($path));
            readfile($path);
            exit;
        }
        insFail('Unknown action');
    }

    // ---------------------------------------------------------------- POST
    if ($action === 'upload') {
        $id = (int)($_POST['id'] ?? 0);
        insRow($pdo, $id);
        $kind = isset(INS_DOC_KINDS[$_POST['kind'] ?? '']) ? $_POST['kind'] : 'other';
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) insFail('No file received' . (isset($f['error']) && $f['error'] === UPLOAD_ERR_INI_SIZE ? ' (larger than the server limit)' : ''));
        if ($f['size'] > 20 * 1024 * 1024) insFail('File larger than 20 MB');
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        if (!isset(INS_UPLOAD_EXT[$ext])) insFail('Please upload PDF, Word, Excel, text or an image');
        if (!church_upload_content_matches($f['tmp_name'], $ext)) insFail('The file content does not match its type');
        $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], insDir($id) . '/' . $stored)) insFail('File could not be stored', 500);
        $pdo->prepare("INSERT INTO InstrumentDocuments (InstrumentID, Kind, StoredName, OrigName, Mime, Size, Note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            ->execute([$id, $kind, $stored, mb_substr((string)$f['name'], 0, 255), INS_UPLOAD_EXT[$ext], (int)$f['size'], mb_substr(trim((string)($_POST['note'] ?? '')), 0, 255) ?: null, church_utc_stamp(), $login]);
        $docId = (int)$pdo->lastInsertId();
        insLog($pdo, $id, 'document', INS_DOC_KINDS[$kind] . ' uploaded: ' . $f['name'], null, $login);
        insOut(['ok' => true, 'id' => $docId]);
    }

    $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);

    // -------- Instrument
    if ($action === 'save') {
        $f = (array)($in['fields'] ?? []);
        $vals = [];
        foreach (INS_FIELDS as $k => [$kind, $max]) {
            if (!array_key_exists($k, $f)) continue;
            $v = $f[$k];
            $vals[$k] = match ($kind) {
                'type' => isset(INS_TYPES[$v]) ? $v : 'other',
                'year' => ($n = (int)$v) >= 1000 && $n <= 2200 ? $n : null,
                'months' => ($n = (int)$v) >= 1 && $n <= 240 ? $n : null,
                'bool' => !empty($v) ? 1 : 0,
                default => ($t = mb_substr(trim((string)$v), 0, $max)) === '' ? null : $t,
            };
        }
        if (array_key_exists('Name', $vals) && $vals['Name'] === null) insFail('Name is required');
        if ($id) {
            insRow($pdo, $id);
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE Instruments SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), church_utc_stamp(), $login, $id]);
            }
        } else {
            if (empty($vals['Name'])) insFail('Name is required');
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO Instruments (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), church_utc_stamp(), $login]);
            $id = (int)$pdo->lastInsertId();
            insLog($pdo, $id, 'status', 'Instrument added', null, $login);
        }
        $i = insRow($pdo, $id);
        insOut(['ok' => true, 'id' => $id, 'instrument' => $i + insDue($pdo, $i, church_today())]);
    }
    if ($action === 'delete') {
        insRow($pdo, $id);
        $n = $pdo->prepare("SELECT (SELECT COUNT(*) FROM InstrumentService WHERE InstrumentID = ?) + (SELECT COUNT(*) FROM InstrumentDocuments WHERE InstrumentID = ?)");
        $n->execute([$id, $id]);
        if ((int)$n->fetchColumn() > 0) {
            // Mit Historie oder Dokumenten bleibt das Instrument erhalten und wird nur inaktiv
            $pdo->prepare("UPDATE Instruments SET Active = 0, modified_at = ?, modified_by = ? WHERE id = ?")->execute([church_utc_stamp(), $login, $id]);
            insLog($pdo, $id, 'status', 'Set inactive (has service history or documents)', null, $login);
            insOut(['ok' => true, 'deactivated' => true]);
        }
        foreach (glob(insDir($id) . '/*') ?: [] as $file) @unlink($file);
        @rmdir(insDir($id));
        $pdo->prepare("DELETE FROM InstrumentActivity WHERE InstrumentID = ?")->execute([$id]);
        $pdo->prepare("DELETE FROM Instruments WHERE id = ?")->execute([$id]);
        insOut(['ok' => true, 'deleted' => true]);
    }

    // -------- Service-Historie
    if ($action === 'service_save') {
        insRow($pdo, $id);
        $sid = (int)($in['serviceId'] ?? 0);
        $f = (array)($in['service'] ?? []);
        $vals = [];
        foreach (INS_SERVICE_FIELDS as $k => [$kind, $max]) {
            if (!array_key_exists($k, $f)) continue;
            $v = $f[$k];
            $vals[$k] = match ($kind) {
                'date' => insDate($v),
                'kind' => isset(INS_SERVICE_KINDS[$v]) ? $v : 'other',
                'money' => insMoney($v),
                default => ($t = mb_substr(trim((string)$v), 0, $max)) === '' ? null : $t,
            };
        }
        if (array_key_exists('Date', $vals) && $vals['Date'] === null) insFail('Please enter the date of the service');
        if ($sid) {
            insServiceRow($pdo, $sid, $id);
            if ($vals) {
                $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($vals)));
                $pdo->prepare("UPDATE InstrumentService SET $sql, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($vals), church_utc_stamp(), $login, $sid]);
            }
        } else {
            if (empty($vals['Date'])) insFail('Please enter the date of the service');
            $vals['InstrumentID'] = $id;
            $cols = array_keys($vals);
            $pdo->prepare("INSERT INTO InstrumentService (" . implode(', ', array_map(fn($k) => "`$k`", $cols)) . ", created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                ->execute([...array_values($vals), church_utc_stamp(), $login]);
            $sid = (int)$pdo->lastInsertId();
            $s = insServiceRow($pdo, $sid, $id);
            insLog($pdo, $id, 'service', INS_SERVICE_KINDS[$s['Kind']] . ' on ' . church_format_day($s['Date'], 'n/j/Y') . ($s['Vendor'] ? ' by ' . $s['Vendor'] : ''), null, $login);
        }
        insOut(['ok' => true, 'id' => $sid, 'service' => insServiceRow($pdo, $sid, $id)]);
    }
    if ($action === 'service_delete') {
        insRow($pdo, $id);
        $s = insServiceRow($pdo, (int)($in['serviceId'] ?? 0), $id);
        $pdo->prepare("DELETE FROM InstrumentService WHERE id = ?")->execute([(int)$s['id']]);
        insLog($pdo, $id, 'service', 'Removed: ' . INS_SERVICE_KINDS[$s['Kind']] . ' on ' . church_format_day($s['Date'], 'n/j/Y'), null, $login);
        insOut(['ok' => true]);
    }

    // -------- Dokumente
    if ($action === 'doc_delete') {
        insRow($pdo, $id);
        $st = $pdo->prepare("SELECT * FROM InstrumentDocuments WHERE id = ? AND InstrumentID = ?");
        $st->execute([(int)($in['docId'] ?? 0), $id]);
        $doc = $st->fetch(PDO::FETCH_ASSOC) ?: insFail('Document not found', 404);
        @unlink(insDir($id) . '/' . basename((string)$doc['StoredName']));
        $pdo->prepare("DELETE FROM InstrumentDocuments WHERE id = ?")->execute([(int)$doc['id']]);
        insLog($pdo, $id, 'document', 'Removed: ' . $doc['OrigName'], null, $login);
        insOut(['ok' => true]);
    }
    insFail('Unknown action');
} catch (Throwable $e) {
    error_log('[instruments-maintenance] ' . $e->getMessage());
    insFail('Server error: ' . $e->getMessage(), 500);
}
