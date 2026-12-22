<?php
/**
 * api/schola-pdf.php — „Schola-PDF": eine saubere Mappe aus genau den gregorianischen
 * Proprium-Gesängen, die in dieser Messe für die Schola ausgewählt wurden.
 *
 * Quelle sind die Slots des Service-Modals (Dienste-Spalten):
 *   Introit · PsalmNumber → Gradual · Gospel → Alleluia · Offertory · Communion
 * Nur Werte, die auf ein gregorianisches Kind-Werk (Kategorie 17, mit PageStart/PageEnd +
 * Drive-Datei) zeigen, kommen rein. Je Werk wird der Seitenbereich aus der (geteilten) Quell-PDF
 * per Ghostscript ausgeschnitten; danach werden die Teile in liturgischer Reihenfolge gemerged.
 *
 * GET ?service=<DiensteID>  → inline application/pdf
 */

declare(strict_types=1);
require_once __DIR__ . '/security-headers.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); header('Content-Type: application/json'); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

require_once __DIR__ . '/db.php';
session_write_close();                 // langer Call (Drive + gs) → Session-Lock sofort frei
require_once __DIR__ . '/DriveClient.php';

// Gregorianik: Bände (17) + Proprien unter Liturgy (24 Introit, 25 Gradual, 26 Alleluia (Gregorian), 27 Offertory, 28 Communion)
const GREG_CATS = '17,24,25,26,27,28';
const CACHE_DIR = __DIR__ . '/../uploads/.cache';

function spFail(int $code, string $msg): never {
    http_response_code($code); header('Content-Type: application/json; charset=UTF-8');
    die(json_encode(['error' => $msg], JSON_UNESCAPED_UNICODE));
}

$pdo = getDB();
$serviceId = (int)($_GET['service'] ?? 0);
if ($serviceId < 1) spFail(400, 'service id required');

// Slots in liturgischer Reihenfolge → Dienste-Spalte
// Introit → PsalmNumber (Gradual, Antwortgesang) → Gospel (Alleluia) → Offertory → Communion
$SLOT_COLUMNS = ['Introit', 'PsalmNumber', 'Gospel', 'Offertory', 'Communion'];
$cols = implode(',', array_map(fn($c) => '`' . $c . '`', $SLOT_COLUMNS));
$svc = $pdo->prepare("SELECT $cols, `Datum` FROM Dienste WHERE id = ? LIMIT 1");
$svc->execute([$serviceId]);
$row = $svc->fetch(PDO::FETCH_ASSOC);
if (!$row) spFail(404, 'service not found');

// Ausgewählte Werk-IDs in Slot-Reihenfolge → nur gregorianische Kinder mit Bereich + Drive-Datei
$wq = $pdo->prepare(
    "SELECT w.id, w.Title, w.PageStart, w.PageEnd,
            (SELECT f.drive_file_id FROM Files f WHERE f.WorksID = w.id AND f.drive_file_id <> '' ORDER BY f.id LIMIT 1) drive_id
     FROM Works w WHERE w.id = ? AND w.CategoryID IN (" . GREG_CATS . ") LIMIT 1"
);
$pieces = [];
foreach ($SLOT_COLUMNS as $c) {
    $wid = (int)($row[$c] ?? 0);
    if ($wid < 1) continue;
    $wq->execute([$wid]);
    $w = $wq->fetch(PDO::FETCH_ASSOC);
    if ($w && $w['drive_id'] && (int)$w['PageStart'] >= 1) $pieces[] = $w;
}
if (!$pieces) spFail(422, 'No Gregorian schola chants selected for this Mass.');

if (!is_dir(CACHE_DIR)) @mkdir(CACHE_DIR, 0775, true);
$drive = new DriveClient();

// Quell-PDFs je Drive-Datei nur EINMAL laden (alle Gesänge eines Sonntags teilen sich eine Datei).
$fullByDrive = [];
$parts = [];
try {
    foreach ($pieces as $w) {
        $did = (string)$w['drive_id'];
        if (!isset($fullByDrive[$did])) {
            $full = CACHE_DIR . '/greg_' . preg_replace('/[^A-Za-z0-9_-]/', '', $did) . '.pdf';
            if (!is_file($full) || filesize($full) < 1000) {
                if (!$drive->downloadToFile($did, $full)) { @unlink($full); continue; }
            }
            $fullByDrive[$did] = $full;
        }
        $full  = $fullByDrive[$did];
        $start = max(1, (int)$w['PageStart']);
        $end   = (int)$w['PageEnd']; if ($end < $start) $end = $start;
        $part  = CACHE_DIR . '/spart_' . bin2hex(random_bytes(6)) . '.pdf';
        exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1',
            $start, $end, escapeshellarg($part), escapeshellarg($full)), $o, $rc);
        if ($rc === 0 && is_file($part) && filesize($part) > 200) $parts[] = $part;
    }
    if (!$parts) spFail(500, 'Pages could not be extracted.');

    // Merge in liturgischer Reihenfolge
    $out = CACHE_DIR . '/schola_' . bin2hex(random_bytes(6)) . '.pdf';
    exec('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 -sOutputFile=' . escapeshellarg($out) . ' '
        . implode(' ', array_map('escapeshellarg', $parts)) . ' 2>&1', $mo, $mrc);
    if ($mrc !== 0 || !is_file($out) || filesize($out) < 200) spFail(500, 'PDF merge failed.');

    $date = preg_replace('/[^0-9-]/', '', substr((string)($row['Datum'] ?? ''), 0, 10));
    $name = 'Schola' . ($date ? " - $date" : '') . '.pdf';
    while (ob_get_level() > 0) { ob_end_clean(); }
    @ini_set('zlib.output_compression', 'Off');
    header('Content-Type: application/pdf');
    header('Content-Length: ' . filesize($out));
    header('Content-Disposition: inline; filename="' . $name . '"');
    header('X-Content-Type-Options: nosniff');
    readfile($out);
    @unlink($out);
} finally {
    foreach ($parts as $p) @unlink($p);
}
exit;
