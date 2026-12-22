<?php
require_once __DIR__ . '/file-type-names.php';
/**
 * api/pdf-rotate-save.php — speichert eine (clientseitig mit pdf-lib) gedrehte
 * PDF-Version zurück in die Originaldatei (Google Drive oder lokal).
 *
 *   POST multipart: worksId=<int>, file=<dateiname>, pdf=<rotierte PDF-Datei>
 *     → { success: true }
 *
 * Sicherheit: nur Voll-Dateien. Werke mit Seitenbereich (Works.PageStart > 0,
 * d.h. Sammelband-Stücke) werden abgelehnt — sonst würde das Überschreiben der
 * geteilten Quelldatei die übrigen Stücke zerstören.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

// Ueberschreibt eine Noten-PDF des Archivs (Drehen, Zuschneiden, Seiten loeschen) → nur
// Archiv-Pfleger, wie Upload/Loeschen (drive-upload.php, file_handler.php). Bis 21.09.2026
// genuegte hier jede Anmeldung — damit haette jeder Nutzer Noten veraendern koennen.
require_once __DIR__ . '/table-acl.php';
if (!aclCanEditArchive()) {
    http_response_code(403);
    die(json_encode(['error' => 'Archive is read-only for you', 'code' => 'ARCHIVE_READ_ONLY']));
}

require_once __DIR__ . '/db.php';
$pdo = getDB();

$worksId = (int)($_POST['worksId'] ?? 0);
$file    = trim((string)($_POST['file'] ?? ''));

if (!$worksId || $file === '' || empty($_FILES['pdf'])) {
    http_response_code(400);
    die(json_encode(['error' => 'worksId, file and pdf required']));
}

$up = $_FILES['pdf'];
if (($up['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
    http_response_code(400);
    die(json_encode(['error' => 'Upload failed']));
}
if (($up['size'] ?? 0) > 80 * 1024 * 1024) {
    http_response_code(400);
    die(json_encode(['error' => 'File too large']));
}
$tmp = $up['tmp_name'];
$head = '';
$fh = @fopen($tmp, 'rb');
if ($fh) { $head = (string)fread($fh, 5); fclose($fh); }
if (strncmp($head, '%PDF-', 5) !== 0) {
    http_response_code(400);
    die(json_encode(['error' => 'Not a valid PDF']));
}

// Hinweis: Bei Sammelband-Seitenbereichen sendet der Client die KOMPLETTE Datei
// (nur die betroffenen Seiten verändert) — Geschwister-Stücke bleiben erhalten.

// Datei-Datensatz finden
$st = $pdo->prepare("SELECT id, storage, drive_file_id, FilePath, FileName FROM Files
                     WHERE WorksID = ? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
$st->execute([$worksId, ...fileNameVariantParams($file)]);
$row = $st->fetch(PDO::FETCH_ASSOC);
if (!$row) {
    http_response_code(404);
    die(json_encode(['error' => 'File not found']));
}

// Langläufer (Drive-Upload) → Session-Lock früh freigeben.
session_write_close();

try {
    if (($row['storage'] ?? '') === 'drive' && !empty($row['drive_file_id'])) {
        require_once __DIR__ . '/DriveClient.php';
        $drive = new DriveClient();
        if (!$drive->updateFileContent((string)$row['drive_file_id'], $tmp, 'application/pdf')) {
            throw new Exception('Drive upload failed');
        }
    } else {
        // Lokale Datei: /uploads/{worksId}/{file} — Pfad gegen Base absichern.
        $base = realpath(church_scores_dir());
        $targetDir = $base ? realpath($base . '/' . $worksId) : false;
        if (!$base || !$targetDir || strncmp($targetDir, $base, strlen($base)) !== 0) {
            throw new Exception('Invalid path');
        }
        $target = $targetDir . '/' . basename($file);
        if (!is_file($target)) throw new Exception('Local file not found');
        if (!move_uploaded_file($tmp, $target) && !copy($tmp, $target)) {
            throw new Exception('Write failed');
        }
    }

    // Seiten- und Vorschaubild-Caches dieser Datei verwerfen (gemeinsame Funktion).
    require_once __DIR__ . '/pdf-pages-lib.php';
    pdfPurgeFileCaches((string)($row['drive_file_id'] ?? ''));

    echo json_encode(['success' => true]);
} catch (Throwable $e) {
    http_response_code(502);
    echo json_encode(['error' => $e->getMessage()]);
}
