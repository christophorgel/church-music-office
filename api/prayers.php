<?php
/**
 * api/prayers.php — Menü „Prayers" (seit 10.10.2026): Sammlung von Gebeten, Segen, Litaneien, Lesungen und
 * Besinnungen zur Probeneröffnung. Seit 15.10.2026 nur für den obersten Admin (Superuser = Admin ohne Ausnahmen,
 * wie Concerts/Scholars) — lesen und pflegen; alle anderen bekommen 403.
 *
 * GET  ?action=list                   → { prayers[ …, files[] ], kinds, canWrite }
 * GET  ?action=file&id=[&download=1]  → Anhang ausliefern (PDF/Bild inline, sonst Download)
 * POST multipart action=upload, id, file        → { ok, id }   (PDF, Word, Text, Bild; max. 20 MB)
 * POST JSON {action: save, id?, fields}         → { ok, id }
 * POST JSON {action: delete, id}                → { ok }      (löscht auch die Anhänge)
 * POST JSON {action: file_delete, id}           → { ok }
 * Dateien: olqa-data/prayers/<id>/ (außerhalb des Web-Ordners, Test und Live teilen ihn).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, CSRF bei Schreibzugriff, nur der oberste Admin (Admin ohne Ausnahmen, api/user-restrictions.php);
// danach Session-Lock freigeben
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Prayers are only available to the top administrator', 'closeSession' => true]);

const PR_KINDS = ['prayer' => 'Prayer', 'blessing' => 'Blessing', 'litany' => 'Litany', 'reflection' => 'Reflection', 'reading' => 'Reading', 'poem' => 'Poem', 'grace' => 'Grace'];
const PR_UPLOAD_EXT = ['pdf' => 'application/pdf', 'doc' => 'application/msword', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'txt' => 'text/plain', 'rtf' => 'application/rtf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
const PR_FIELDS = ['Title' => 255, 'Kind' => 20, 'Occasion' => 255, 'Author' => 160, 'Source' => 500, 'Body' => 0, 'Tags' => 255];

$method = $_SERVER['REQUEST_METHOD'];
$perm = $user['permissions'] ?? [];
$canWrite = !empty($perm['Admin']) || !empty($perm['Warmups']);
$login = mb_substr((string)($user['email'] ?? 'user'), 0, 64);
$in = [];
if ($method === 'POST' && empty($_FILES)) $in = json_decode((string)file_get_contents('php://input'), true) ?: [];
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ($in['action'] ?? '')));
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

function prOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function prFail(string $msg, int $code = 400): never { prOut(['error' => $msg], $code); }
function prNow(): string { return church_utc_stamp(); }
/** Ablage der Anhänge: olqa-data/prayers/<id>/ (wie Scholars/Concerts). */
function prDir(int $id, bool $create = true): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/prayers/' . $id;
    if ($create && !is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new RuntimeException('Storage folder missing');
    return $dir;
}
function prRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM Prayers WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: prFail('Prayer not found', 404);
}
function prNeedWrite(bool $canWrite): void { if (!$canWrite) prFail('Only administrators and rehearsal planners can edit prayers', 403); }

try {
    // ------------------------------------------------------------ GET
    if ($method === 'GET') {
        switch ($action) {
            case 'list': {
                $rows = $pdo->query("SELECT * FROM Prayers ORDER BY Title")->fetchAll(PDO::FETCH_ASSOC);
                $files = [];
                foreach ($pdo->query("SELECT id, PrayerID, FileName, Mime, Size FROM PrayerFiles ORDER BY id") as $f) {
                    $files[(int)$f['PrayerID']][] = ['id' => (int)$f['id'], 'name' => $f['FileName'], 'mime' => $f['Mime'], 'size' => (int)$f['Size'],
                        'url' => '/api/prayers.php?action=file&id=' . (int)$f['id']];
                }
                $out = array_map(function ($r) use ($files) {
                    $r['id'] = (int)$r['id']; $r['DurationMin'] = (int)$r['DurationMin']; $r['Active'] = (int)$r['Active'];
                    $r['files'] = $files[$r['id']] ?? [];
                    return $r;
                }, $rows);
                prOut(['prayers' => $out, 'kinds' => PR_KINDS, 'canWrite' => $canWrite]);
            }
            case 'file': {
                $st = $pdo->prepare("SELECT * FROM PrayerFiles WHERE id = ?");
                $st->execute([(int)($_GET['id'] ?? 0)]);
                $doc = $st->fetch(PDO::FETCH_ASSOC) ?: prFail('File not found', 404);
                $path = prDir((int)$doc['PrayerID'], false) . '/' . basename((string)$doc['StoredName']);
                if (!is_file($path)) prFail('File missing', 404);
                $mime = $doc['Mime'] ?: 'application/octet-stream';
                $inline = empty($_GET['download']) && in_array($mime, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain'], true);
                header_remove('Content-Type');
                header('Content-Type: ' . $mime);
                header('X-Content-Type-Options: nosniff');
                header('X-Frame-Options: SAMEORIGIN');
                $name = preg_replace('/[^\w.\- ()]+/u', '_', (string)$doc['FileName']) ?: 'file';
                header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . '; filename="' . $name . '"');
                header('Content-Length: ' . filesize($path));
                readfile($path);
                exit;
            }
            default: prFail('Unknown action', 404);
        }
    }

    // ------------------------------------------------------------ POST multipart (Upload)
    if ($action === 'upload') {
        prNeedWrite($canWrite);
        $id = (int)($_POST['id'] ?? 0);
        prRow($pdo, $id);
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) prFail('No file received' . (isset($f['error']) && $f['error'] === UPLOAD_ERR_INI_SIZE ? ' (larger than the server limit)' : ''));
        if ($f['size'] > 20 * 1024 * 1024) prFail('File larger than 20 MB');
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        if (!isset(PR_UPLOAD_EXT[$ext])) prFail('Please upload PDF, Word, text or an image');
        if (!church_upload_content_matches($f['tmp_name'], $ext)) prFail('The file content does not match its type');
        $stored = church_file_stamp() . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], prDir($id) . '/' . $stored)) prFail('File could not be stored', 500);
        $pdo->prepare("INSERT INTO PrayerFiles (PrayerID, FileName, StoredName, Mime, Size, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
            ->execute([$id, mb_substr((string)$f['name'], 0, 255), $stored, PR_UPLOAD_EXT[$ext], (int)$f['size'], prNow(), $login]);
        prOut(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
    }

    // ------------------------------------------------------------ POST JSON
    prNeedWrite($canWrite);
    $id = (int)($in['id'] ?? 0);
    switch ($action) {
        case 'save': {
            $fields = is_array($in['fields'] ?? null) ? $in['fields'] : [];
            $clean = [];
            foreach (PR_FIELDS as $col => $max) {
                if (!array_key_exists($col, $fields)) continue;
                $v = trim((string)$fields[$col]);
                if ($max && mb_strlen($v) > $max) $v = mb_substr($v, 0, $max);
                $clean[$col] = $v === '' ? null : $v;
            }
            if (isset($clean['Kind']) && !isset(PR_KINDS[$clean['Kind']])) $clean['Kind'] = 'prayer';
            if (array_key_exists('DurationMin', $fields)) $clean['DurationMin'] = max(0, min(60, (int)$fields['DurationMin']));
            if (array_key_exists('Active', $fields)) $clean['Active'] = !empty($fields['Active']) ? 1 : 0;
            if ($id) {
                prRow($pdo, $id);
                if (array_key_exists('Title', $clean) && $clean['Title'] === null) prFail('Title is required');
                if ($clean) {
                    $set = implode(', ', array_map(fn($c) => "`$c` = ?", array_keys($clean)));
                    $pdo->prepare("UPDATE Prayers SET $set, modified_at = ?, modified_by = ? WHERE id = ?")->execute([...array_values($clean), prNow(), $login, $id]);
                }
            } else {
                if (empty($clean['Title'])) prFail('Title is required');
                $clean += ['Kind' => 'prayer', 'DurationMin' => 3, 'Active' => 1];
                $cols = array_keys($clean);
                $pdo->prepare("INSERT INTO Prayers (`" . implode('`, `', $cols) . "`, created_at, created_by) VALUES (" . implode(', ', array_fill(0, count($cols), '?')) . ", ?, ?)")
                    ->execute([...array_values($clean), prNow(), $login]);
                $id = (int)$pdo->lastInsertId();
            }
            prOut(['ok' => true, 'id' => $id]);
        }
        case 'delete': {
            prRow($pdo, $id);
            $dir = prDir($id, false);
            if (is_dir($dir)) { foreach (glob($dir . '/*') ?: [] as $f) @unlink($f); @rmdir($dir); }
            $pdo->prepare("DELETE FROM PrayerFiles WHERE PrayerID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM Prayers WHERE id = ?")->execute([$id]);
            prOut(['ok' => true]);
        }
        case 'file_delete': {
            $st = $pdo->prepare("SELECT * FROM PrayerFiles WHERE id = ?");
            $st->execute([$id]);
            $doc = $st->fetch(PDO::FETCH_ASSOC) ?: prFail('File not found', 404);
            @unlink(prDir((int)$doc['PrayerID'], false) . '/' . basename((string)$doc['StoredName']));
            $pdo->prepare("DELETE FROM PrayerFiles WHERE id = ?")->execute([$id]);
            prOut(['ok' => true]);
        }
        default: prFail('Unknown action', 404);
    }
} catch (Throwable $e) {
    error_log('[prayers] ' . $e->getMessage());
    prFail('Server error: ' . $e->getMessage(), 500);
}
