<?php
/**
 * scripts/attach-recording.php — Hörbeispiele (Audio/Video) aus lokalen Dateien an Werke hängen.
 *
 * Macht dasselbe wie ein Upload über das Werk-Modal: die Datei landet im Drive-Werkordner
 * (Archiv/<WorkId>/) unter dem Archiv-Namen „Recording - <Titel>[ - <Label>] (<WorkId>).<ext>"
 * und bekommt eine Files-Zeile mit FileTypes „Recording" (storage='drive'). Im Modal erscheint sie
 * dann unter „Recordings" bzw. — bei Stimm-Labels wie „Alto", „Soprano 1" — unter „Rehearsal tracks".
 *
 *   php scripts/attach-recording.php [--dry-run] <workId> <datei> [<workId> <datei> ...]
 *   php scripts/attach-recording.php [--dry-run] --manifest <liste.tsv>
 *
 * Manifest: eine Zeile je Datei, Tab-getrennt:  <workId> <TAB> <pfad> <TAB> [<label>]
 * Leerzeilen und Zeilen mit # am Anfang werden übersprungen.
 *
 * Bereits angehängte Dateien (gleicher SHA-1 am selben Werk) werden übersprungen.
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('cli only'); }

require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/DriveClient.php';
require_once __DIR__ . '/../api/drive-upload-lib.php';     // duArchiveFileName, duAllowedTypes
require_once __DIR__ . '/../api/archive-import-helpers.php'; // aiArchiveRoot

$args = array_slice($argv, 1);
$dry = false;
if (($args[0] ?? '') === '--dry-run') { $dry = true; array_shift($args); }

/** @var array<int, array{int,string,string}> [workId, path, label] */
$jobs = [];
if (($args[0] ?? '') === '--manifest') {
    $mf = (string)($args[1] ?? '');
    if (!is_file($mf)) { fwrite(STDERR, "manifest not found: $mf\n"); exit(1); }
    foreach (file($mf, FILE_IGNORE_NEW_LINES) as $ln => $line) {
        if (trim($line) === '' || str_starts_with(ltrim($line), '#')) continue;
        $cols = array_map('trim', explode("\t", $line));
        if (count($cols) < 2) { fwrite(STDERR, "manifest line " . ($ln + 1) . ": need <workId>\\t<path>[\\t<label>]\n"); exit(1); }
        $jobs[] = [(int)$cols[0], $cols[1], (string)($cols[2] ?? '')];
    }
} else {
    if (count($args) < 2 || count($args) % 2 !== 0) {
        fwrite(STDERR, "usage: php scripts/attach-recording.php [--dry-run] <workId> <file> [...]  |  --manifest <list.tsv>\n");
        exit(1);
    }
    for ($i = 0; $i < count($args); $i += 2) $jobs[] = [(int)$args[$i], (string)$args[$i + 1], ''];
}

$pdo   = getDB();
$drive = new DriveClient();
if (!$drive->isConnected()) { fwrite(STDERR, "Google Drive is not connected\n"); exit(1); }

$typeId = (int)$pdo->query("SELECT id FROM FileTypes WHERE Type = 'Recording' LIMIT 1")->fetchColumn();
if ($typeId <= 0) { fwrite(STDERR, "FileTypes 'Recording' not found\n"); exit(1); }
// Stimm-Übetracks (Label „Soprano", „Bass 2" …) bekommen den eigenen Typ „Rehearsal Track".
$trackTypeId = (int)$pdo->query("SELECT id FROM FileTypes WHERE Type = 'Rehearsal Track' LIMIT 1")->fetchColumn();

$root = aiArchiveRoot($drive);
if (!$root) { fwrite(STDERR, "Drive archive folder not resolvable\n"); exit(1); }

$ok = 0; $skip = 0; $fail = 0;
$folderCache = [];
foreach ($jobs as [$workId, $local, $label]) {
    $tag = "[$workId] ";
    try {
        if ($workId <= 0 || !is_file($local)) throw new RuntimeException("bad args: workId=$workId file=$local");
        $ext  = strtolower(pathinfo($local, PATHINFO_EXTENSION));
        $mime = duAllowedTypes()[$ext] ?? '';
        if ($mime === '' || !preg_match('#^(audio|video)/#', $mime)) throw new RuntimeException("not an audio/video type: .$ext");

        $w = $pdo->prepare("SELECT Title FROM Works WHERE id = ? LIMIT 1");
        $w->execute([$workId]);
        $title = (string)($w->fetchColumn() ?: '');
        if ($title === '') throw new RuntimeException('work not found');

        $sha1 = sha1_file($local) ?: '';
        $dup = $pdo->prepare("SELECT id, FileName FROM Files WHERE WorksID = ? AND Sha1 = ? LIMIT 1");
        $dup->execute([$workId, $sha1]);
        if ($d = $dup->fetch(PDO::FETCH_ASSOC)) { echo $tag . "skip — already attached as {$d['FileName']} (Files #{$d['id']})\n"; $skip++; continue; }

        $isTrack   = $trackTypeId > 0 && $label !== '' && duRecordingPartLabel($label) !== '' && !preg_match('/\b(full|complete|performance|entire)\b/i', $label);
        $fileType  = $isTrack ? $trackTypeId : $typeId;
        $finalName = duArchiveFileName($workId, $title . ($label !== '' ? ' - ' . $label : ''), $isTrack ? 'Rehearsal Track' : 'Recording', $ext);
        echo $tag . "„{$title}“ ← " . basename($local) . ' (' . round(filesize($local) / 1048576, 1) . " MB) → $finalName\n";
        if ($dry) { $ok++; continue; }

        if (!isset($folderCache[$workId])) {
            $folder = $drive->findOrCreateFolder((string)$workId, $root);
            if (empty($folder['id'])) throw new RuntimeException('Drive work folder not creatable');
            $folderCache[$workId] = (string)$folder['id'];
        }

        $created = $drive->createFile($local, $finalName, $folderCache[$workId], $mime);
        $fileId  = (string)($created['id'] ?? '');
        if ($fileId === '') throw new RuntimeException('Drive upload returned no id');

        try {
            $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,'drive',?,?,NOW(),?)")
                ->execute([$workId, $finalName, $finalName, $fileType, $fileId, $sha1 ?: null, 'attach-recording']);
        } catch (Throwable $e) {
            try { $drive->trashFile($fileId); } catch (Throwable $e2) { /* best effort */ }
            throw $e;
        }
        echo $tag . "ok — Drive $fileId, Files #" . $pdo->lastInsertId() . "\n";
        $ok++;
    } catch (Throwable $e) {
        fwrite(STDERR, $tag . 'FAILED: ' . $e->getMessage() . "\n");
        $fail++;
    }
}
echo "done: $ok ok, $skip skipped, $fail failed" . ($dry ? ' (dry run)' : '') . "\n";
exit($fail ? 1 : 0);
