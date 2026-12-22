<?php
/**
 * api/drive-upload-lib.php — Direkt-Upload zu Google Drive über einen Staging-Ordner.
 *
 * Self-contained (KEIN Router, KEINE Ausgabe). Funktionen mit Prefix `du`.
 * Router: api/drive-upload.php · Aufräumen per CLI: scripts/cleanup-drive-incoming.php
 *
 * Ablauf:
 *   1. duStartSession()  → Resumable-Session im Ordner Archiv/_incoming (Browser lädt direkt hoch)
 *   2. duFinish()        → prüft die fertige Datei im Staging (Größe, MD5, Besitzer)
 *   3. duFetchTemp()     → optional: Kopie in uploads/bulk-import-temp (tempFile für archive-import.php)
 *   4. duAttach()        → Datei in den Werkordner verschieben + umbenennen, Files-Row anlegen
 *      duDiscard()       → Staging-Datei in den Papierkorb
 *   duCleanupIncoming()  → Staging-Dateien älter als 48 h in den Papierkorb
 *
 * Sicherheit: Jede Aktion auf einer fileId prüft, dass die Datei (noch) direkt in _incoming liegt
 * und vom selben User gestartet wurde (appProperties.uploadedBy; Admins dürfen fremde).
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/DriveClient.php';
require_once __DIR__ . '/archive-import-helpers.php';

const DU_INCOMING_FOLDER = '_incoming';
const DU_MAX_BYTES       = 500 * 1024 * 1024;
const DU_MAX_AGE_HOURS   = 48;
// Muss identisch zu AI_TEMP_DIR in api/archive-import.php sein (tempFile-Format dort: aiTempPath).
const DU_TEMP_DIR        = __DIR__ . '/../uploads/bulk-import-temp';
// Bis zu dieser Größe läuft fetch_temp synchron, darüber als Hintergrund-Job (60-s-Proxy).
const DU_SYNC_FETCH_BYTES = 30 * 1024 * 1024;

/**
 * Erlaubte Endungen → MIME. Gleiche Liste wie src/server/file_handler.php ($ALLOW_EXT)
 * bzw. FileUploader.js (accept + AUDIO_EXTS).
 */
function duAllowedTypes(): array {
    return [
        'pdf' => 'application/pdf',
        'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'gif' => 'image/gif', 'webp' => 'image/webp',
        'doc' => 'application/msword',
        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'xls' => 'application/vnd.ms-excel',
        'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'dorico' => 'application/octet-stream',
        'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'wav' => 'audio/wav', 'ogg' => 'audio/ogg', 'aac' => 'audio/aac',
        'mp4' => 'video/mp4', 'm4v' => 'video/mp4', 'mov' => 'video/quicktime', 'webm' => 'video/webm',
        'mid' => 'audio/midi', 'midi' => 'audio/midi',
        'musicxml' => 'application/vnd.recordare.musicxml+xml', 'xml' => 'application/xml',
        'mxl' => 'application/vnd.recordare.musicxml',
    ];
}

/** Id des Staging-Ordners Archiv/_incoming (find-or-create, pro Request gecacht). */
function duIncomingFolderId(DriveClient $drive): string {
    static $id = null;
    if ($id !== null) return $id;
    $root = aiArchiveRoot($drive);
    if (!$root) throw new RuntimeException('Drive archive folder not resolvable');
    $f = $drive->findOrCreateFolder(DU_INCOMING_FOLDER, $root);
    if (empty($f['id'])) throw new RuntimeException('Drive staging folder not creatable');
    return $id = (string)$f['id'];
}

/** Originalnamen für Drive entschärfen (Pfadzeichen/Steuerzeichen raus, Länge begrenzen). */
function duSanitizeName(string $name): string {
    $name = basename(str_replace('\\', '/', $name));
    $name = preg_replace('/[\x00-\x1F\x7F]+/u', '', $name);
    $name = preg_replace('/[^\p{L}\p{N}._() -]+/u', '_', (string)$name);
    $name = trim((string)preg_replace('/\s+/u', ' ', (string)$name), ' .');
    if ($name === '') $name = 'upload';
    if (mb_strlen($name) > 120) {
        $ext = pathinfo($name, PATHINFO_EXTENSION);
        $base = mb_substr(pathinfo($name, PATHINFO_FILENAME), 0, 110);
        $name = $ext !== '' ? $base . '.' . $ext : $base;
    }
    return $name;
}

/** Eindeutiger Staging-Name: "20260913-101530_ab12cd34_<Original>" (Uhrzeit der Pfarrei). */
function duStagingName(string $original): string {
    return church_file_stamp() . '_' . bin2hex(random_bytes(4)) . '_' . duSanitizeName($original);
}

/** Staging-Name → Originalname (ohne Zeitstempel/Zufallsteil). */
function duOriginalName(string $stagingName): string {
    return (string)preg_replace('/^\d{8}-\d{6}_[a-f0-9]{8}_/', '', $stagingName);
}

/** Browser-Origin für die Session: Origin-Header (whitelisted) oder die eigene Host-Origin. */
function duResolveOrigin(): ?string {
    require_once __DIR__ . '/cors-helper.php';
    $allowed = churchAllowedOrigins();
    $origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '') return in_array($origin, $allowed, true) ? $origin : null;
    $host = (string)($_SERVER['HTTP_HOST'] ?? '');
    $self = $host !== '' ? 'https://' . $host : '';
    return ($self !== '' && in_array($self, $allowed, true)) ? $self : null;
}

function duUserId(): int { return (int)($_SESSION['user']['id'] ?? 0); }
function duIsAdmin(): bool { return !empty($_SESSION['user']['permissions']['Admin']); }

/** Fehler als Array (Router setzt den HTTP-Status aus 'status'). */
function duErr(string $msg, int $status = 400, string $code = ''): array {
    return ['error' => $msg, 'status' => $status] + ($code !== '' ? ['code' => $code] : []);
}

/**
 * action=start: Resumable-Session anlegen.
 * @param array $in {name, size, mime?, sha1?}
 * @return array {ok, uploadUrl, stagingName, chunkSize, maxBytes} | {error,status}
 */
function duStartSession(DriveClient $drive, array $in, ?string $origin): array {
    $name = trim((string)($in['name'] ?? ''));
    $size = (int)($in['size'] ?? 0);
    if ($name === '') return duErr('name required');
    if ($size <= 0) return duErr('size required');
    if ($size > DU_MAX_BYTES) return duErr('File too large (max ' . (DU_MAX_BYTES / 1048576) . ' MB)', 413, 'TOO_LARGE');
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    $types = duAllowedTypes();
    if (!isset($types[$ext])) return duErr('File type not allowed: ' . ($ext ?: '(none)'), 415, 'TYPE_NOT_ALLOWED');
    // MIME aus der Endung ableiten; Browser-MIME nur übernehmen, wenn es zur selben Familie passt.
    $mime = $types[$ext];
    $clientMime = strtolower(trim((string)($in['mime'] ?? '')));
    if ($clientMime !== '' && preg_match('#^[a-z0-9.+-]+/[a-z0-9.+-]+$#', $clientMime)
        && strtok($clientMime, '/') === strtok($mime, '/') && $mime !== 'application/pdf') {
        $mime = $clientMime;
    }
    if (!$origin) return duErr('Origin not allowed', 403, 'ORIGIN');
    $sha1 = strtolower(trim((string)($in['sha1'] ?? '')));
    if ($sha1 !== '' && !preg_match('/^[a-f0-9]{40}$/', $sha1)) $sha1 = '';

    $stagingName = duStagingName($name);
    $props = ['uploadedBy' => (string)duUserId(), 'stagedAt' => (string)time()];
    if ($sha1 !== '') $props['sha1'] = $sha1;
    $url = $drive->createResumableSession($stagingName, duIncomingFolderId($drive), $mime, $size, $origin, $props);
    return ['ok' => true, 'uploadUrl' => $url, 'stagingName' => $stagingName, 'mime' => $mime,
            'chunkSize' => 8 * 1024 * 1024, 'maxBytes' => DU_MAX_BYTES];
}

/**
 * Staging-Datei laden und prüfen (liegt in _incoming, nicht im Papierkorb, gehört dem User).
 * $in: {fileId} oder {stagingName}. → Drive-Info-Array | {error,status}
 */
function duLoadStaged(DriveClient $drive, array $in): array {
    $incoming = duIncomingFolderId($drive);
    $fileId = trim((string)($in['fileId'] ?? ''));
    if ($fileId === '' && ($in['stagingName'] ?? '') !== '') {
        $list = $drive->listFolderDetailed($incoming, null, (string)$in['stagingName']);
        $fileId = (string)($list['files'][0]['id'] ?? '');
        if ($fileId === '') return duErr('Staged file not found', 404, 'NOT_FOUND');
    }
    if ($fileId === '' || !preg_match('/^[A-Za-z0-9_-]{10,128}$/', $fileId)) return duErr('fileId required');
    try { $info = $drive->getFileInfo($fileId); }
    catch (\Throwable $e) { return duErr('Staged file not found', 404, 'NOT_FOUND'); }
    if (!empty($info['trashed']) || !in_array($incoming, (array)($info['parents'] ?? []), true)) {
        return duErr('File is not in the staging folder', 409, 'NOT_STAGED');
    }
    $owner = (int)($info['appProperties']['uploadedBy'] ?? 0);
    if ($owner !== duUserId() && !duIsAdmin()) return duErr('Staged file belongs to another user', 403, 'FOREIGN');
    return $info;
}

/** Öffentliche Sicht auf eine Staging-Datei. */
function duPublicInfo(array $info): array {
    return [
        'fileId'      => (string)$info['id'],
        'name'        => duOriginalName((string)$info['name']),
        'stagingName' => (string)$info['name'],
        'size'        => (int)($info['size'] ?? 0),
        'md5'         => (string)($info['md5Checksum'] ?? ''),
        'sha1'        => (string)($info['appProperties']['sha1'] ?? ''),
        'sha1Verified'=> ($info['appProperties']['sha1Verified'] ?? '') === '1',
        'mime'        => (string)($info['mimeType'] ?? ''),
    ];
}

/**
 * action=finish: fertige Datei prüfen.
 * $in: {fileId|stagingName, size?, sha1?} — size wird gegen Drive geprüft, sha1 (vom Browser)
 * wird an der Datei vermerkt, falls beim start noch keiner mitkam.
 */
function duFinish(DriveClient $drive, array $in): array {
    $info = duLoadStaged($drive, $in);
    if (isset($info['error'])) return $info;
    $expected = (int)($in['size'] ?? 0);
    if ($expected > 0 && (int)($info['size'] ?? -1) !== $expected) {
        return duErr('Size mismatch (Drive ' . (int)($info['size'] ?? 0) . ' vs. ' . $expected . ')', 409, 'SIZE_MISMATCH');
    }
    $sha1 = strtolower(trim((string)($in['sha1'] ?? '')));
    if (preg_match('/^[a-f0-9]{40}$/', $sha1) && ($info['appProperties']['sha1'] ?? '') !== $sha1) {
        $drive->setAppProperties((string)$info['id'], ['sha1' => $sha1, 'sha1Verified' => null]);
        $info['appProperties']['sha1'] = $sha1;
        unset($info['appProperties']['sha1Verified']);
    }
    return ['ok' => true] + duPublicInfo($info);
}

/**
 * action=fetch_temp: Staging-PDF in uploads/bulk-import-temp laden → tempFile im Format von
 * archive-import.php (aiTempPath: "<16hex>_<name>.pdf"), nutzbar für analyze_toc / temp_thumb /
 * reanalyze / detect_sections. SHA-1 wird dabei serverseitig berechnet und an der Datei vermerkt.
 * @return array {ok, tempFile, sha1, size, pageCount}
 */
function duFetchTemp(DriveClient $drive, array $info): array {
    $orig = duOriginalName((string)$info['name']);
    if (strtolower(pathinfo($orig, PATHINFO_EXTENSION)) !== 'pdf') return duErr('Only PDFs can be analyzed', 415, 'NOT_PDF');
    if (!is_dir(DU_TEMP_DIR)) @mkdir(DU_TEMP_DIR, 0775, true);
    $safe = preg_replace('/[^a-zA-Z0-9._-]/', '_', $orig);
    $tempName = bin2hex(random_bytes(8)) . '_' . $safe;
    $path = DU_TEMP_DIR . '/' . $tempName;
    $size = (int)($info['size'] ?? 0);
    $timeout = max(120, (int)ceil($size / 1048576) * 3);   // großzügig: ~3 s je MB
    if (!$drive->downloadToFile((string)$info['id'], $path, $timeout)) return duErr('Download from Drive failed', 502);
    if ($size > 0 && filesize($path) !== $size) { @unlink($path); return duErr('Download incomplete', 502); }
    $sha1 = sha1_file($path) ?: '';
    if ($sha1 !== '' && (($info['appProperties']['sha1'] ?? '') !== $sha1 || ($info['appProperties']['sha1Verified'] ?? '') !== '1')) {
        try { $drive->setAppProperties((string)$info['id'], ['sha1' => $sha1, 'sha1Verified' => '1']); }
        catch (\Throwable $e) { error_log('[drive-upload] sha1 props: ' . $e->getMessage()); }
    }
    return ['ok' => true, 'tempFile' => $tempName, 'sha1' => $sha1, 'size' => filesize($path),
            'pageCount' => aiCountPdfPages($path), 'fileId' => (string)$info['id']];
}

/** Dateiname im Werkordner — gleiche Konvention wie aiUploadToArchive: "<Typ> - <Titel> (<id>).<ext>". */
/** Stimm-Label aus einem Dateinamen („03. Soprano.mp3" → „Soprano", „Bass 2" bleibt „Bass 2"); sonst ''. */
function duRecordingPartLabel(string $origName): string {
    $base = pathinfo($origName, PATHINFO_FILENAME);
    if (!preg_match('/\b(sopran[oi]?|alt[oi]?|tenor[ei]?|bar[iy]tone?|bass[oi]?|piano only|balanced voices?|full performance|full)\b(\s*(?:\d|I{1,3}\b))?/i', $base, $m)) return '';
    return ucwords(strtolower(trim($m[1]))) . (isset($m[2]) ? ' ' . strtoupper(trim($m[2])) : '');
}

function duArchiveFileName(int $workId, string $title, string $prefix, string $ext): string {
    $safeTitle  = trim(preg_replace('#[/\\\\]+#', '-', $title)) ?: ('Work ' . $workId);
    $safePrefix = trim(preg_replace('#[/\\\\]+#', '-', $prefix)) ?: 'Full Score';
    return $safePrefix . ' - ' . $safeTitle . ' (' . $workId . ').' . $ext;
}

/**
 * Dateiname je Werk eindeutig machen (16.11.2026): download.php findet Dateien über WorksID + Name —
 * zwei Stimmen mit gleichem Instrument hießen sonst gleich, und beide öffneten dieselbe PDF.
 * „X - Percussion (1821).pdf" → „X - Percussion (2) (1821).pdf", „… (3) …" usw.
 */
function duUniqueFileName(PDO $pdo, int $workId, string $name, int $excludeId = 0): string {
    $st = $pdo->prepare("SELECT 1 FROM Files WHERE WorksID = ? AND id <> ? AND (FileName = ? OR FilePath = ?) LIMIT 1");
    $taken = function (string $n) use ($st, $workId, $excludeId): bool { $st->execute([$workId, $excludeId, $n, $n]); return (bool)$st->fetchColumn(); };
    if (!$taken($name)) return $name;
    $suffix = " ($workId)";
    $ext = pathinfo($name, PATHINFO_EXTENSION);
    $stem = $ext !== '' ? substr($name, 0, -strlen($ext) - 1) : $name;
    $hasId = str_ends_with($stem, $suffix);
    $core = $hasId ? substr($stem, 0, -strlen($suffix)) : $stem;
    $tail = ($hasId ? $suffix : '') . ($ext !== '' ? ".$ext" : '');
    for ($i = 2; $i < 100; $i++) {
        $n = $core . " ($i)" . $tail;
        if (!$taken($n)) return $n;
    }
    return $core . ' (' . bin2hex(random_bytes(3)) . ')' . $tail;
}

/**
 * action=attach: Staging-Datei ans Werk hängen (verschieben + umbenennen, KEIN erneuter Upload)
 * und die Files-Row wie file_handler.php upload_file anlegen (storage='drive', drive_file_id, Sha1).
 * Idempotent: gibt es für die fileId schon eine Files-Row, wird diese zurückgegeben.
 * $in: {fileId, workId, fileTypeId?, title?}
 * @return array {ok, file:{Files-Row}, fileName, alreadyAttached?}
 */
function duAttach(PDO $pdo, DriveClient $drive, array $in): array {
    $fileId = trim((string)($in['fileId'] ?? ''));
    $workId = (int)($in['workId'] ?? $in['work_id'] ?? 0);
    if ($fileId === '' || $workId <= 0) return duErr('fileId and workId required');

    $existing = $pdo->prepare("SELECT * FROM Files WHERE drive_file_id = ? LIMIT 1");
    $existing->execute([$fileId]);
    if ($row = $existing->fetch(PDO::FETCH_ASSOC)) {
        if ((int)$row['WorksID'] !== $workId) return duErr('File is already attached to work ' . (int)$row['WorksID'], 409, 'ATTACHED_ELSEWHERE');
        return ['ok' => true, 'alreadyAttached' => true, 'file' => $row, 'fileName' => $row['FileName']];
    }

    $w = $pdo->prepare("SELECT Title, CategoryID FROM Works WHERE id = ? LIMIT 1");
    $w->execute([$workId]);
    $wrow = $w->fetch(PDO::FETCH_ASSOC);
    if (!$wrow) return duErr('Work not found', 404, 'WORK_NOT_FOUND');
    $dbTitle = (string)$wrow['Title'];
    $title = trim((string)($in['title'] ?? '')) ?: (string)$dbTitle;

    $info = duLoadStaged($drive, ['fileId' => $fileId]);
    if (isset($info['error'])) return $info;

    // Ohne Angabe: Standard nach Rubrik (Chor → Chorsatz, HymnTune → Melodie, sonst Partitur)
    $fileType = aiResolveFileType($pdo, $in['fileTypeId'] ?? $in['file_type'] ?? null, (int)($wrow['CategoryID'] ?? 0));
    $tn = $pdo->prepare("SELECT Type FROM FileTypes WHERE id = ? LIMIT 1");
    $tn->execute([$fileType]);
    $typeName = (string)($tn->fetchColumn() ?: 'Full Score');

    $ext = strtolower(pathinfo(duOriginalName((string)$info['name']), PATHINFO_EXTENSION)) ?: 'pdf';
    // Aufnahmen/Übetracks: die Stimme aus dem Originalnamen („03. Soprano.mp3") bleibt als Label
    // erhalten, sonst hießen alle Stimmen eines Werks gleich.
    $part = in_array($typeName, ['Recording', 'Rehearsal Track'], true) ? duRecordingPartLabel(duOriginalName((string)$info['name'])) : '';
    $finalName = duUniqueFileName($pdo, $workId, duArchiveFileName($workId, $title . ($part !== '' ? ' - ' . $part : ''), $typeName, $ext));

    $root = aiArchiveRoot($drive);
    if (!$root) return duErr('Drive archive folder not resolvable', 500);
    $folder = $drive->findOrCreateFolder((string)$workId, $root);
    if (empty($folder['id'])) return duErr('Drive work folder not creatable', 500);

    $drive->moveFile($fileId, (string)$folder['id'], duIncomingFolderId($drive), $finalName);
    try { $drive->setAppProperties($fileId, ['stagedAt' => null]); } catch (\Throwable $e) { /* nur Markierung */ }

    $sha1 = strtolower((string)($info['appProperties']['sha1'] ?? ''));
    if (!preg_match('/^[a-f0-9]{40}$/', $sha1)) $sha1 = '';
    $by = $_SESSION['user']['email'] ?? 'unknown';
    try {
        $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,'drive',?,?,NOW(),?)")
            ->execute([$workId, $finalName, $finalName, $fileType, $fileId, $sha1 !== '' ? $sha1 : null, $by]);
    } catch (\Throwable $e) {
        // Ohne Files-Row wäre die Datei im Werkordner verwaist → zurück ins Staging.
        try { $drive->moveFile($fileId, duIncomingFolderId($drive), (string)$folder['id'], (string)$info['name']); } catch (\Throwable $e2) {}
        error_log('[drive-upload] attach insert: ' . $e->getMessage());
        return duErr('Could not save file record', 500);
    }
    $newId = (int)$pdo->lastInsertId();
    if (function_exists('wsNotify')) wsNotify('create', 'Files', $newId);

    $row = $pdo->prepare("SELECT * FROM Files WHERE id = ?");
    $row->execute([$newId]);
    return ['ok' => true, 'file' => $row->fetch(PDO::FETCH_ASSOC), 'fileName' => $finalName];
}

/** action=discard: Staging-Datei in den Papierkorb (nur innerhalb _incoming). */
function duDiscard(DriveClient $drive, array $in): array {
    $info = duLoadStaged($drive, $in);
    if (isset($info['error'])) return $info;
    $drive->trashFile((string)$info['id']);
    return ['ok' => true, 'fileId' => (string)$info['id']];
}

/**
 * Staging-Dateien älter als $maxAgeHours in den Papierkorb (nur direkt in _incoming).
 * @return array {checked, trashed:[{id,name,modifiedTime}], dryRun}
 */
function duCleanupIncoming(DriveClient $drive, int $maxAgeHours = DU_MAX_AGE_HOURS, bool $dryRun = false): array {
    $incoming = duIncomingFolderId($drive);
    $cutoff = time() - $maxAgeHours * 3600;
    $checked = 0; $trashed = []; $token = null;
    do {
        $page = $drive->listFolderDetailed($incoming, $token);
        foreach ($page['files'] ?? [] as $f) {
            $checked++;
            $ts = church_parse_instant((string)($f['createdTime'] ?? $f['modifiedTime'] ?? ''))?->getTimestamp() ?: time();   // RFC 3339 mit Offset
            if ($ts >= $cutoff) continue;
            if (!$dryRun) {
                try { $drive->trashFile((string)$f['id']); }
                catch (\Throwable $e) { error_log('[drive-upload] cleanup ' . $f['id'] . ': ' . $e->getMessage()); continue; }
            }
            $trashed[] = ['id' => $f['id'], 'name' => $f['name'], 'createdTime' => $f['createdTime'] ?? null];
        }
        $token = $page['nextPageToken'] ?? null;
    } while ($token);
    return ['checked' => $checked, 'trashed' => $trashed, 'dryRun' => $dryRun];
}

// ─────────────── Hintergrund-Job (gleiches Dateiformat wie archive-import toc_job_*) ───────────────

function duJobPath(string $job): ?string {
    if (!preg_match('/^[a-f0-9]{32}$/', $job)) return null;
    return DU_TEMP_DIR . '/toc_job_' . $job . '.json';
}

function duJobWrite(string $path, array $data): void {
    $tmp = $path . '.tmp';
    @file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_UNICODE));
    @rename($tmp, $path);
}

/** Job-Stand nur für den startenden User. */
function duJobStatus(string $job, int $userId): array {
    $path = duJobPath($job);
    if (!$path || !is_file($path)) return duErr('Job not found', 404);
    $d = json_decode((string)@file_get_contents($path), true);
    if (!is_array($d) || (int)($d['user'] ?? -1) !== $userId) return duErr('Job not found', 404);
    if (($d['status'] ?? '') === 'running' && time() - (int)($d['updated'] ?? 0) > 1800) {
        return ['status' => 'error', 'error' => 'The download stopped unexpectedly — please try again.'];
    }
    unset($d['user']);
    return $d;
}

/**
 * Startet $work() als Hintergrund-Job (Antwort {ok, job} sofort, dann weiterrechnen). Beendet den Request.
 * Nur unter PHP-FPM (fastcgi_finish_request) — sonst läuft $work synchron und das Ergebnis wird ausgegeben.
 */
function duStartJob(callable $work): void {
    if (!function_exists('fastcgi_finish_request')) {
        echo json_encode($work(), JSON_UNESCAPED_UNICODE);
        exit;
    }
    $uid = duUserId();
    $job = bin2hex(random_bytes(16));
    if (!is_dir(DU_TEMP_DIR)) @mkdir(DU_TEMP_DIR, 0775, true);
    $path = duJobPath($job);
    duJobWrite($path, ['status' => 'running', 'user' => $uid, 'started' => time(), 'updated' => time()]);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    echo json_encode(['ok' => true, 'job' => $job]);
    fastcgi_finish_request();
    ignore_user_abort(true);
    @set_time_limit(0);
    try {
        $res = $work();
        duJobWrite($path, ['status' => empty($res['error']) ? 'done' : 'error', 'user' => $uid,
            'result' => $res, 'error' => $res['error'] ?? null, 'updated' => time()]);
    } catch (\Throwable $e) {
        error_log('[drive-upload] job: ' . $e->getMessage());
        duJobWrite($path, ['status' => 'error', 'user' => $uid, 'error' => 'Job failed: ' . $e->getMessage(), 'updated' => time()]);
    }
    exit;
}
