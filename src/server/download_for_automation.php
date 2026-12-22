<?php
// /src/server/download_for_automation.php

declare(strict_types=1);

// ========================
// 1) Konfiguration
// ========================

// Token kommt aus /.secrets/.env (AUTOMATION_DOWNLOAD_TOKEN) — nicht mehr hardcoded.
// Make.com setzt denselben Wert für %%TOKEN%% ein; bei Rotation dort nachziehen.
require_once __DIR__ . '/../../api/env-loader.php';
define('SECRET_TOKEN', $_ENV['AUTOMATION_DOWNLOAD_TOKEN'] ?? '');
if (SECRET_TOKEN === '') { http_response_code(500); exit('Automation Error: token not configured'); }

// Der Basispfad zu deinen geschützten Uploads (wie in download.php)
$BASE_DIR = realpath(church_scores_dir()) ?: '';  // leer = kein lokaler Ordner → Drive/404

// Helper-Funktion für Fehler
function send_automation_error(int $code, string $message): never {
    http_response_code($code);
    // Wir senden einfachen Text, da dies kein Browser-Aufruf ist.
    exit("Automation Error: " . $message);
}


// ========================
// 2) Sicherheits-Check
// ========================

// Prüfen, ob der Token gesendet wurde und korrekt ist.
$providedToken = $_GET['token'] ?? '';
if (!hash_equals(SECRET_TOKEN, $providedToken)) {
    // hash_equals ist wichtig, um Timing-Attacken zu verhindern.
    send_automation_error(403, 'Forbidden: Invalid or missing token.');
}

// ========================
// 2b) Festtags-Anhang-Modus (occFile) — anlass-gebundene PDFs (church/uploads/occasion-files)
// ========================
$occFile = $_GET['occFile'] ?? '';
if ($occFile !== '') {
    require_once __DIR__ . '/../../api/db.php';
    $pdo = getDB();
    $st = $pdo->prepare("SELECT occasion_key, FileName, OrigName FROM OccasionFiles WHERE id = ? LIMIT 1");
    $st->execute([(int)$occFile]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) send_automation_error(404, 'Occasion file not found.');

    $occBase = realpath(__DIR__ . '/../../uploads/occasion-files') ?: (__DIR__ . '/../../uploads/occasion-files');
    $folder  = preg_replace('/[^A-Za-z0-9_]+/', '_', (string)$row['occasion_key']) ?: 'misc';
    $absPath = realpath($occBase . '/' . $folder . '/' . basename((string)$row['FileName']));
    if ($absPath === false || !is_file($absPath) || strpos($absPath, $occBase) !== 0) {
        send_automation_error(404, 'File Not Found.');
    }
    $dlName = $row['OrigName'] ?: basename($absPath);
    while (ob_get_level() > 0) { ob_end_clean(); }
    header('Content-Type: application/pdf');
    header('Content-Length: ' . (string)filesize($absPath));
    header('Content-Disposition: attachment; filename="' . str_replace('"', '', (string)$dlName) . '"');
    header('Accept-Ranges: none');
    readfile($absPath);
    exit;
}



// ========================
// 3) Parameter prüfen (wie in download.php)
// ========================

$worksId = $_GET['worksId'] ?? '';
$file    = $_GET['file'] ?? '';

if ($worksId === '' || $file === '') {
    send_automation_error(400, 'Bad Request: Missing parameters.');
}

// Bereinigen (keine Ordner-Wechsel etc.)
$worksId = preg_replace('/[^a-zA-Z0-9_-]/', '', $worksId);
$file    = basename($file); // Wichtigster Schutz gegen Pfad-Manipulation

if ($worksId === '' || $file === '') {
    send_automation_error(400, 'Bad Request: Invalid parameters after sanitization.');
}

// ========================
// 3b) Google-Drive-Auslagerung: liegt die Datei auf Drive, von dort streamen (wie download.php).
// ========================
try {
    require_once __DIR__ . '/../../api/db.php';
    $pdoAuto = getDB();
    $stAuto = $pdoAuto->prepare("SELECT storage, drive_file_id FROM Files WHERE WorksID=? AND (FileName=? OR FilePath=?) LIMIT 1");
    $stAuto->execute([(int)$worksId, $file, $file]);
    $rowAuto = $stAuto->fetch(PDO::FETCH_ASSOC);
    if ($rowAuto && ($rowAuto['storage'] ?? '') === 'drive' && !empty($rowAuto['drive_file_id'])) {
        require_once __DIR__ . '/../../api/DriveClient.php';
        while (ob_get_level() > 0) { ob_end_clean(); }
        header('Content-Type: application/pdf');
        header('Content-Disposition: attachment; filename="' . str_replace('"', '', $file) . '"');
        header('Accept-Ranges: none');
        (new DriveClient())->streamFile((string)$rowAuto['drive_file_id']);
        exit;
    }
} catch (\Throwable $e) {
    error_log('[download_for_automation] Drive lookup failed: ' . $e->getMessage());
}

// Vollständigen Pfad zur Datei bilden
$requestedPath = $BASE_DIR . '/' . $worksId . '/' . $file;

// Prüfen, ob die Datei existiert und im erlaubten Verzeichnis liegt
$absPath = realpath($requestedPath);
$baseReal = realpath($BASE_DIR);
if ($absPath === false || $baseReal === false || !is_file($absPath) || strncmp($absPath, $baseReal . '/', strlen($baseReal) + 1) !== 0) {
    send_automation_error(404, 'File Not Found.');
}


// ========================
// 4) Datei ausliefern (wie in download.php)
// ========================

$mimeType = mime_content_type($absPath) ?: 'application/octet-stream';
$fileSize = filesize($absPath);

// Alle Puffer leeren, um korrupte Downloads zu verhindern
while (ob_get_level() > 0) { ob_end_clean(); }

header('Content-Type: ' . $mimeType);
header('Content-Length: ' . (string)$fileSize);
header('Content-Disposition: attachment; filename="' . basename($absPath) . '"'); // 'attachment' ist für einen Dienst besser
header('Accept-Ranges: none');

readfile($absPath);
exit;