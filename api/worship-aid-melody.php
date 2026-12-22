<?php
/**
 * api/worship-aid-melody.php — Melody-Datei eines Werks als Bilder fürs Worship Aid (25.10.2026).
 *
 * GET ?work=<WorksID>
 *   PDF  → { kind: 'pdf', pages: [{ l, t, w, h }] }   Ausschnitt ohne weißen Rand je Seite (höchstens 4), in pt,
 *          gemessen von der linken oberen Ecke der CropBox. Das Worship Aid bettet die Seite als Vektor ein (pdf-lib).
 *   Bild → { kind: 'img', pages: [{ src: 'data:image/jpeg;base64,…', w, h }] }
 *   (pages leer, wenn das Werk keine Melody-Datei hat)
 *   rows: Notenzeilen der ganzen Seiten (ohne Rand) [{page, l, t, w, h}] in Lesereihenfolge — je Zeile das System
 *   samt Text darunter (Titel/Kopf gehört zur ersten Zeile); fürs Worship Aid Studio (Zeilen an-/abwählen).
 *   heads: {Seite: t} — wo unter Titel/Überschrift die Noten beginnen (pt), z. B. „Holy / Mass of Creation" weglassen.
 *   Dazu: fileId, sizes [{w, h}] (CropBox je Seite in pt), auto (Ausschnitte ohne Rand), cropped (true = eigener
 *   Noten-Ausschnitt aus Works.WorshipAidCrop, dann sind pages die gezogenen Rahmen in ihrer Reihenfolge),
 *   none (true = „No notation": im Heft nur die Titelzeile, WorshipAidCrop = {mode: 'none'}).
 * GET ?work=<WorksID>&file=1     → die Melody-PDF selbst (application/pdf)
 * GET ?work=<WorksID>&preview=N  → Seite N (ab 0) als JPEG fürs Ausschnitt-Werkzeug (modale/WorshipAidCropper.js)
 *
 * Nimmt die erste Datei mit Typ „Melody" (FileTypes 7); der Rand wird an einer 100-dpi-Vorschau gemessen
 * (Ghostscript + Imagick trim). Ergebnis und PDF werden je Datei gecacht.
 * Noten-Ausschnitte (nur die Zeilen) kommen später, bis dahin die ganze Melody-Seite.
 */
declare(strict_types=1);

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (empty($_SESSION['user'])) { http_response_code(401); exit('Not authenticated'); }
session_write_close();   // Rendern dauert, Session nicht blockieren

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';

const WAM_MELODY_TYPE = 7;
const WAM_MAX_PAGES = 4;
const WAM_MAX_W = 1700;

function wamOut(array $d): never { header('Content-Type: application/json; charset=UTF-8'); echo json_encode($d); exit; }

/**
 * Notenzeilen einer (beschnittenen) Seite: Notensysteme an den Notenlinien erkennen (Zeilen, die über
 * die halbe Breite dunkel sind), die Grenze zwischen zwei Systemen in die größte weiße Lücke dazwischen legen.
 * Systeme, die ein Taktstrich verbindet (Klaviersystem), bleiben zusammen. Rückgabe [[von, bis], …] in Pixeln.
 * $head: Pixelzeile, ab der die Noten beginnen (Mitte der größten weißen Lücke über dem ersten System), sonst null.
 */
function wamRows(Imagick $im, int $w, int $h, ?int &$head = null): array {
    $head = null;
    $col = clone $im;
    $col->setImagePage(0, 0, 0, 0);
    $col->resizeImage(1, $h, Imagick::FILTER_BOX, 1);
    $mean = $col->exportImagePixels(0, 0, 1, $h, 'I', Imagick::PIXEL_CHAR);
    $col->clear();
    // Notenlinien → Systeme (Linien mit höchstens 16 px Abstand gehören zusammen, mindestens 4 Linien)
    $lines = [];
    for ($y = 0; $y < $h; $y++) {
        if ($mean[$y] >= 140) continue;
        if ($lines && $y - $lines[count($lines) - 1][1] <= 1) $lines[count($lines) - 1][1] = $y; else $lines[] = [$y, $y];
    }
    $staves = [];
    foreach ($lines as $ln) {
        $n = count($staves);
        if ($n && $ln[0] - $staves[$n - 1]['b'] <= 16) { $staves[$n - 1]['b'] = $ln[1]; $staves[$n - 1]['n']++; }
        else $staves[] = ['t' => $ln[0], 'b' => $ln[1], 'n' => 1];
    }
    $staves = array_values(array_filter($staves, fn($s) => $s['n'] >= 4));
    if ($staves) {
        // Kopf über dem ersten System: größte weiße Lücke, über der noch Text steht
        $best = null; $run = null; $lim = max(0, $staves[0]['t'] - 3);
        for ($y = 0; $y <= $lim; $y++) {
            $white = $y < $lim && $mean[$y] >= 250;
            if ($white) { $run ??= $y; continue; }
            if ($run !== null && $run > 0) { if (!$best || ($y - $run) > ($best[1] - $best[0])) $best = [$run, $y]; }
            $run = null;
        }
        if ($best && $best[1] - $best[0] >= 4) $head = intdiv($best[0] + $best[1], 2);
    }
    if (count($staves) < 2) return [];
    // durch einen Strich verbundene Systeme zusammenfassen
    $merged = [$staves[0]];
    for ($i = 1; $i < count($staves); $i++) {
        $prev = &$merged[count($merged) - 1];
        $gap = $staves[$i]['t'] - $prev['b'] - 1;
        $joined = false;
        if ($gap > 2) {
            $c = clone $im;
            $c->setImagePage(0, 0, 0, 0);
            $c->cropImage($w, $gap, 0, $prev['b'] + 1);
            $c->setImagePage(0, 0, 0, 0);
            $c->resizeImage($w, 1, Imagick::FILTER_BOX, 1);
            $cols = $c->exportImagePixels(0, 0, $w, 1, 'I', Imagick::PIXEL_CHAR);
            $c->clear();
            foreach ($cols as $v) { if ($v < 60) { $joined = true; break; } }
        }
        if ($joined) $prev['b'] = $staves[$i]['b']; else $merged[] = $staves[$i];
        unset($prev);
    }
    if (count($merged) < 2) return [];
    // Grenzen: Mitte der größten weißen Lücke zwischen zwei Systemen
    $cuts = [];
    for ($i = 1; $i < count($merged); $i++) {
        $a = $merged[$i - 1]['b'] + 1; $b = $merged[$i]['t'] - 1;
        $best = null; $run = null;
        for ($y = $a; $y <= $b + 1; $y++) {
            $white = $y <= $b && $mean[$y] >= 250;
            if ($white) { $run ??= $y; continue; }
            if ($run !== null) { if (!$best || ($y - $run) > ($best[1] - $best[0])) $best = [$run, $y]; $run = null; }
        }
        $cuts[] = $best ? intdiv($best[0] + $best[1], 2) : intdiv($a + $b, 2);
    }
    $out = []; $from = 0;
    foreach ($cuts as $c) { $out[] = [$from, $c]; $from = $c; }
    $out[] = [$from, $h];
    return $out;
}

$work = (int)($_GET['work'] ?? 0);
if ($work <= 0) { http_response_code(400); wamOut(['error' => 'work required']); }

$st = getDB()->prepare("SELECT id, FileName, FilePath, storage, drive_file_id FROM Files WHERE WorksID = ? AND FileTypes = ? ORDER BY id");
$st->execute([$work, WAM_MELODY_TYPE]);
$file = null;
foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
    if (preg_match('/\.(pdf|png|jpe?g)$/i', (string)$f['FileName'])) { $file = $f; break; }
}
if (!$file) {
    // ohne Melody-Datei zählt nur „No notation"
    $st = getDB()->prepare("SELECT WorshipAidCrop FROM Works WHERE id = ?");
    $st->execute([$work]);
    $crop = json_decode((string)$st->fetchColumn(), true);
    wamOut(['pages' => [], 'none' => is_array($crop) && ($crop['mode'] ?? '') === 'none']);
}

$cacheDir = __DIR__ . '/../uploads/.worship-aid';
if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
$key = sha1($file['id'] . '|' . $file['FileName'] . '|' . ($file['drive_file_id'] ?? '') . '|v5');
$cacheJson = "$cacheDir/$key.json";
$ext = strtolower(pathinfo((string)$file['FileName'], PATHINFO_EXTENSION));
$isPdf = $ext === 'pdf';
$cacheSrc = "$cacheDir/$key.$ext";
$wantFile = !empty($_GET['file']);
$preview = isset($_GET['preview']) ? max(0, min(WAM_MAX_PAGES - 1, (int)$_GET['preview'])) : null;

/** Antwort mit eigenem Noten-Ausschnitt (Works.WorshipAidCrop), falls er zu dieser Datei gehört. */
function wamFinish(array $out, array $file, int $work): never {
    $out['fileId'] = (int)$file['id'];
    $out['auto'] = $out['pages'];
    $out['cropped'] = false;
    $out['none'] = false;
    $st = getDB()->prepare("SELECT WorshipAidCrop FROM Works WHERE id = ?");
    $st->execute([$work]);
    $crop = json_decode((string)$st->fetchColumn(), true);
    if (is_array($crop) && ($crop['mode'] ?? '') === 'none') { $out['none'] = true; $out['pages'] = []; wamOut($out); }
    if (($out['kind'] ?? '') === 'pdf') {
        if (is_array($crop) && (int)($crop['fileId'] ?? 0) === (int)$file['id'] && !empty($crop['rects']) && is_array($crop['rects'])) {
            $n = count($out['sizes'] ?? []);
            $rects = [];
            foreach ($crop['rects'] as $r) {
                $pg = (int)($r['page'] ?? 0);
                $w = (float)($r['w'] ?? 0); $h = (float)($r['h'] ?? 0);
                if ($pg < 0 || ($n && $pg >= $n) || $w < 5 || $h < 5) continue;
                $rects[] = ['page' => $pg, 'l' => max(0, (float)$r['l']), 't' => max(0, (float)$r['t']), 'w' => $w, 'h' => $h];
            }
            if ($rects) { $out['pages'] = $rects; $out['cropped'] = true; }
        }
    }
    wamOut($out);
}

if (!$wantFile && $preview === null && is_file($cacheJson)) {
    $cached = json_decode((string)file_get_contents($cacheJson), true);
    if (is_array($cached)) wamFinish($cached, $file, $work);
}

// Quelle einmal lokal ablegen: Scores-Ordner, sonst Drive
if (!is_file($cacheSrc) || filesize($cacheSrc) < 100) {
    $base = realpath(church_scores_dir()) ?: '';
    $abs = ($base !== '' && (string)$file['FilePath'] !== '') ? realpath($base . '/' . $file['FilePath']) : false;
    if ($abs && strncmp($abs, $base, strlen($base)) === 0 && is_file($abs)) {
        @copy($abs, $cacheSrc);
    } elseif (!empty($file['drive_file_id'])) {
        require_once __DIR__ . '/DriveClient.php';
        $tmp = $cacheSrc . '.part';
        try {
            if (!(new DriveClient())->downloadToFile((string)$file['drive_file_id'], $tmp)) { @unlink($tmp); wamOut(['pages' => [], 'error' => 'drive fetch failed']); }
        } catch (\Throwable $e) { @unlink($tmp); wamOut(['pages' => [], 'error' => 'drive error']); }
        @rename($tmp, $cacheSrc);
    }
}
if (!is_file($cacheSrc)) wamOut(['pages' => [], 'error' => 'file not found']);

if ($wantFile) {
    if (!$isPdf) { http_response_code(400); exit('not a pdf'); }
    header('Content-Type: application/pdf');
    header('Content-Length: ' . (string)filesize($cacheSrc));
    header('Cache-Control: private, max-age=86400');
    readfile($cacheSrc);
    exit;
}

$tmpFiles = [];
register_shutdown_function(function () use (&$tmpFiles) { foreach ($tmpFiles as $t) @unlink($t); });

// Vorschau einer Seite fürs Ausschnitt-Werkzeug (110 dpi, gecacht)
if ($preview !== null) {
    if (!$isPdf) { http_response_code(400); exit('not a pdf'); }
    $jpg = "$cacheDir/{$key}_p{$preview}.jpg";
    if (!is_file($jpg)) {
        $cmd = sprintf('gs -dSAFER -dBATCH -dNOPAUSE -dUseCropBox -sDEVICE=jpeg -dJPEGQ=85 -r110 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1',
            $preview + 1, $preview + 1, escapeshellarg($jpg . '.part'), escapeshellarg($cacheSrc));
        exec($cmd, $output, $code);
        if (!is_file($jpg . '.part')) { http_response_code(404); exit('render failed'); }
        @rename($jpg . '.part', $jpg);
    }
    header('Content-Type: image/jpeg');
    header('Content-Length: ' . (string)filesize($jpg));
    header('Cache-Control: private, max-age=86400');
    readfile($jpg);
    exit;
}
$pages = [];
$sizes = [];
$rows = [];
$heads = [];
if ($isPdf) {
    // Rand an einer 100-dpi-Vorschau messen → Ausschnitt in pt (1 px = 72/100 pt)
    $dpi = 100;
    $outBase = tempnam('/tmp', 'wamp_');
    $tmpFiles[] = $outBase;
    $cmd = sprintf('gs -dSAFER -dBATCH -dNOPAUSE -dUseCropBox -sDEVICE=pnggray -r%d -dFirstPage=1 -dLastPage=%d -sOutputFile=%s %s 2>&1',
        $dpi, WAM_MAX_PAGES, escapeshellarg($outBase . '_%d.png'), escapeshellarg($cacheSrc));
    exec($cmd, $output, $code);
    $k = 72 / $dpi;
    for ($i = 1; $i <= WAM_MAX_PAGES; $i++) {
        $p = $outBase . "_$i.png";
        if (!is_file($p)) break;
        $tmpFiles[] = $p;
        try {
            $im = new Imagick($p);
            $sizes[] = ['w' => round($im->getImageWidth() * $k, 1), 'h' => round($im->getImageHeight() * $k, 1)];
            $im->trimImage(0.08 * Imagick::getQuantum());
            $pg = $im->getImagePage();
            $w = $im->getImageWidth(); $h = $im->getImageHeight();
            if ($w < 20 || $h < 10) { $im->clear(); continue; }   // leere Seite
            $pad = 3;   // pt Luft um die Noten
            $box = ['page' => $i - 1, 'l' => max(0, round($pg['x'] * $k - $pad, 1)), 't' => max(0, round($pg['y'] * $k - $pad, 1)),
                    'w' => round($w * $k + 2 * $pad, 1), 'h' => round($h * $k + 2 * $pad, 1)];
            $pages[] = $box;
            try {
                $headPx = null;
                $found = wamRows($im, $w, $h, $headPx);
                if ($headPx !== null) $heads[(string)($i - 1)] = round(($pg['y'] + $headPx) * $k, 1);
                foreach ($found as [$r0, $r1]) {
                    $t = $r0 === 0 ? $box['t'] : round(($pg['y'] + $r0) * $k, 1);
                    $b = $r1 === $h ? $box['t'] + $box['h'] : round(($pg['y'] + $r1) * $k, 1);
                    $rows[] = ['page' => $i - 1, 'l' => $box['l'], 't' => $t, 'w' => $box['w'], 'h' => round($b - $t, 1)];
                }
            } catch (\Throwable $e) { error_log('[worship-aid-melody] rows failed for work ' . $work . ': ' . $e->getMessage()); }
            $im->clear();
        } catch (\Throwable $e) {
            error_log('[worship-aid-melody] trim failed for work ' . $work . ': ' . $e->getMessage());
        }
    }
    if (!$pages) error_log('[worship-aid-melody] no pages for work ' . $work . ': ' . implode("\n", $output ?? []));
    // nur sinnvoll ab zwei Zeilen
    $out = ['kind' => 'pdf', 'pages' => $pages, 'sizes' => $sizes, 'rows' => count($rows) > 1 ? $rows : [], 'heads' => (object)$heads];
} else {
    try {
        $im = new Imagick($cacheSrc);
        $im->setImageBackgroundColor('white');
        $im = $im->mergeImageLayers(Imagick::LAYERMETHOD_FLATTEN);
        $im->trimImage(0.08 * Imagick::getQuantum());
        $im->setImagePage(0, 0, 0, 0);
        if ($im->getImageWidth() > WAM_MAX_W) $im->resizeImage(WAM_MAX_W, 0, Imagick::FILTER_LANCZOS, 1);
        $im->borderImage('white', 6, 6);
        $im->setImageFormat('jpeg');
        $im->setImageCompressionQuality(92);
        $pages[] = ['src' => 'data:image/jpeg;base64,' . base64_encode($im->getImageBlob()), 'w' => $im->getImageWidth(), 'h' => $im->getImageHeight()];
        $im->clear();
    } catch (\Throwable $e) {
        error_log('[worship-aid-melody] image failed for work ' . $work . ': ' . $e->getMessage());
    }
    $out = ['kind' => 'img', 'pages' => $pages];
}
if ($pages) @file_put_contents($cacheJson, json_encode($out));
wamFinish($out, $file, $work);
