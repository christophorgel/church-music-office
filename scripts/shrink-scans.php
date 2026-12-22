<?php
/**
 * scripts/shrink-scans.php — große Sammelband-Scans verkleinern: 1-Bit Schwarz-Weiß, CCITT Group 4, 300 dpi.
 * Test vom 11.09.2026: −95 %, im Druckbild nicht vom Original zu unterscheiden.
 *
 *   php scripts/shrink-scans.php [--min-mb=5] [--limit=N] [--only=DRIVEID]
 *       Probelauf, ändert nichts.
 *   php scripts/shrink-scans.php --apply [--no-upload] [--limit=N] [--only=DRIVEID]
 *       Umwandeln und auf Drive ersetzen.
 *
 * PROBELAUF: Jede Band-PDF ab --min-mb wird als Kopie geladen und vermessen, dazu eine Stichprobe
 * umgerechnet. Geeignet ist nur ein sicher reiner Noten-Scan:
 *   - Jede Seite ist ein Scan-Bild, Bilder machen ≥ 90 % der Datei aus.
 *   - Keine Text- oder OCR-Ebene, sie ginge verloren.
 *   - Scan-Auflösung ≥ 250 dpi. 150-dpi-Scans würden in S/W beim Druck zu grob.
 *   - Praktisch keine echten Grautöne (≤ 0,5 % der Pixel zwischen 30 und 70 %) und keine Farbe.
 *   - Geschätzte Ersparnis ≥ 50 %.
 * Ergebnis steht in logs/shrink-scans.report.json. Bereits vermessene, unveränderte Dateien werden
 * übersprungen, so ist der Lauf wiederaufnehmbar.
 *
 * --apply nimmt NUR Dateien, die der Probelauf als geeignet markiert hat und die sich seitdem nicht
 * geändert haben (Größe und Änderungszeit auf Drive). Vor dem Hochladen wird geprüft:
 *   - gleiche Seitenzahl und gleiche Seitengrößen,
 *   - keine Seite leer geworden,
 *   - höchstens halb so groß.
 * Drive behält die alte Fassung als Version. Jede ersetzte Datei steht in
 * logs/shrink-scans.applied.jsonl. Mit --no-upload bleibt das Ergebnis nur in shrink-work/ liegen.
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); exit; }

require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/DriveClient.php';
require_once __DIR__ . '/../api/pdf-pages-lib.php';

$o        = getopt('', ['apply', 'no-upload', 'min-mb::', 'limit::', 'only::']);
$apply    = isset($o['apply']);
$noUpload = isset($o['no-upload']);
$minBytes = (float)($o['min-mb'] ?? 5) * 1048576;
$limit    = (int)($o['limit'] ?? 0);
$only     = (string)($o['only'] ?? '');

const MIN_DPI = 250, MAX_GRAY = 0.005, MAX_SAT = 0.04, MIN_SAVING = 0.5, MIN_IMG_SHARE = 0.9;

$root   = dirname(__DIR__, 2);                                   // Vhost-Wurzel (nicht /tmp: das ist RAM)
$work   = "$root/shrink-work";
@mkdir($work, 0770, true);
putenv("MAGICK_TMPDIR=$work");
putenv("TMPDIR=$work");
$logDir      = __DIR__ . '/../logs';
$reportFile  = "$logDir/shrink-scans.report.json";
$appliedFile = "$logDir/shrink-scans.applied.jsonl";
$tools       = __DIR__ . '/pdftools';
$node        = is_executable("$root/.nodenv/shims/node") ? "$root/.nodenv/shims/node" : 'node';

function out(string $m): void { echo '[' . church_log_stamp() . "] $m\n"; }
function sh(string $cmd): string { return (string)shell_exec($cmd . ' 2>/dev/null'); }
function mb(int|float $b): string { return number_format($b / 1048576, 1, ',', '') . ' MB'; }

$lock = fopen("$logDir/shrink-scans.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { out('Läuft bereits (Lock) — Abbruch.'); exit(0); }

$report = is_file($reportFile) ? (json_decode((string)file_get_contents($reportFile), true) ?: []) : [];
$report += ['files' => []];
$save = function () use (&$report, $reportFile) {
    $report['updated'] = church_log_stamp();
    $tmp = "$reportFile.tmp";
    file_put_contents($tmp, json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    rename($tmp, $reportFile);
};

$drive = new DriveClient();
if (!$drive->isConnected()) { out('Google Drive nicht verbunden — Abbruch.'); exit(1); }
$pdo = getDB();

$info = function (string $pdf, bool $boxes = false) use ($node, $tools): array {
    $r = json_decode(sh(escapeshellarg($node) . ' ' . escapeshellarg("$tools/pdf-scan-info.mjs") . ' '
        . escapeshellarg($pdf) . ($boxes ? ' --boxes' : '')), true);
    return is_array($r) ? $r : ['ok' => false, 'error' => 'pdf-scan-info ohne Antwort'];
};
$toG4 = function (string $in, string $out, string $pages = 'all') use ($tools): int {
    return (int)trim(sh(escapeshellarg("$tools/to-g4.sh") . ' ' . escapeshellarg($in) . ' ' . escapeshellarg($out) . ' ' . escapeshellarg($pages)));
};
/** Seite als PNG rendern. */
$render = function (string $pdf, int $page, int $dpi, string $dev, string $png): bool {
    sh(sprintf('gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=%s -r%d -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s',
        $dev, $dpi, $page, $page, escapeshellarg($png), escapeshellarg($pdf)));
    return is_file($png);
};
$mean = fn(string $png, string $ops) => (float)trim(sh('magick ' . escapeshellarg($png) . " $ops -format '%[fx:mean]' info:"));
$download = function (string $id, string $dest) use ($drive): bool {
    for ($try = 1; $try <= 3; $try++) {
        try { if ($drive->downloadToFile($id, $dest) && filesize($dest) > 0) return true; } catch (\Throwable $e) {}
        sleep(5 * $try);
    }
    return false;
};

// Band-PDFs auf Drive: Werke mit Stücken oder als Sammelband markiert. HymnTune-Editionen zählen nicht.
$rows = $pdo->query(
    "SELECT f.drive_file_id AS id, MIN(w.id) AS work_id,
            SUBSTRING_INDEX(GROUP_CONCAT(w.Title ORDER BY w.id SEPARATOR '\x1f'), '\x1f', 1) AS title,
            SUBSTRING_INDEX(GROUP_CONCAT(COALESCE(c.Category, '') ORDER BY w.id SEPARATOR '\x1f'), '\x1f', 1) AS category
     FROM Works w JOIN Files f ON f.WorksID = w.id LEFT JOIN Category c ON c.id = w.CategoryID
     WHERE w.ParentWorkID IS NULL AND f.drive_file_id <> '' AND LOWER(f.FileName) LIKE '%.pdf'
       AND (w.IsCollection = 1 OR EXISTS (SELECT 1 FROM Works k WHERE k.ParentWorkID = w.id))
     GROUP BY f.drive_file_id ORDER BY MIN(w.id)")->fetchAll(PDO::FETCH_ASSOC);
if ($only !== '') $rows = array_values(array_filter($rows, fn($r) => $r['id'] === $only));

// ============================================================ PROBELAUF
if (!$apply) {
    out('PROBELAUF — ' . count($rows) . ' Band-PDFs, Mindestgröße ' . mb($minBytes) . '. Auf Drive wird nichts geändert.');
    $done = 0;
    foreach ($rows as $i => $row) {
        if ($limit && $done >= $limit) break;
        $id = $row['id'];
        try { $meta = $drive->getMeta($id); }
        catch (\Throwable $e) {
            $report['files'][$id] = ['title' => $row['title'], 'category' => $row['category'], 'work_id' => (int)$row['work_id'],
                'eligible' => false, 'reason' => 'Drive-Metadaten: ' . $e->getMessage()];
            $save(); continue;
        }
        $size = (int)($meta['size'] ?? 0);
        $mt   = (string)($meta['modifiedTime'] ?? '');
        $prev = $report['files'][$id] ?? null;
        if ($prev && isset($prev['eligible']) && ($prev['size'] ?? -1) === $size && ($prev['modifiedTime'] ?? '') === $mt) continue;

        $e = ['title' => $row['title'], 'category' => $row['category'], 'work_id' => (int)$row['work_id'],
              'name' => (string)($meta['name'] ?? ''), 'size' => $size, 'modifiedTime' => $mt];
        if ($size < $minBytes) { $report['files'][$id] = $e + ['eligible' => false, 'reason' => 'kleiner als ' . mb($minBytes)]; $save(); continue; }

        $done++;
        $t0 = microtime(true);
        $src = "$work/$id.pdf";
        $sample = "$work/$id.sample.pdf";
        try {
            if (!$download($id, $src)) throw new RuntimeException('Drive-Download fehlgeschlagen');
            $s = $info($src);
            if (empty($s['ok'])) throw new RuntimeException($s['error'] ?? 'nicht lesbar');
            $n = (int)$s['pages'];
            $share = $s['fileBytes'] ? $s['imgBytes'] / $s['fileBytes'] : 0;
            $e += ['pages' => $n, 'dpi' => (int)$s['dpiMedian'], 'dpiMin' => (int)$s['dpiMin'], 'imgShare' => round($share, 3),
                   'filters' => $s['filters'], 'colorSpaces' => $s['colorSpaces'], 'textPages' => (int)$s['textPages'], 'noImagePages' => (int)$s['noImagePages']];

            $reason = null;
            if ($n < 1)                        $reason = 'keine Seiten';
            elseif ($s['noImagePages'] > 0)    $reason = "{$s['noImagePages']} Seite(n) ohne Scan-Bild — Aufbau unklar";
            elseif ($s['textPages'] > 0)       $reason = "Text-/OCR-Ebene auf {$s['textPages']} Seite(n) — ginge verloren";
            elseif ($share < MIN_IMG_SHARE)    $reason = 'kein reiner Scan (Bilder nur ' . round($share * 100) . ' % der Datei)';
            elseif ($s['dpiMedian'] < MIN_DPI) $reason = "nur {$s['dpiMedian']} dpi — in S/W beim Druck zu grob";

            if (!$reason) {
                // Grautöne und Farbe an 5 gleichmäßig verteilten Seiten messen (75 dpi reicht dafür).
                $picks = array_values(array_unique(array_map(fn($k) => max(1, (int)round($n * $k / 6)), [1, 2, 3, 4, 5])));
                $gray = []; $sat = [];
                $colored = (bool)array_diff(array_keys($s['colorSpaces']), ['DeviceGray', 'CalGray', 'Mask']);
                foreach ($picks as $pg) {
                    $png = "$work/$id.m$pg.png";
                    if (!$render($src, $pg, 75, 'png16m', $png)) continue;
                    $gray[] = $mean($png, '-colorspace gray -fx "(u>0.3&&u<0.7)?1:0"');
                    if ($colored) $sat[] = $mean($png, '-colorspace HSL -channel G -separate +channel');
                    @unlink($png);
                }
                $g = $gray ? array_sum($gray) / count($gray) : 1;
                $sa = $sat ? array_sum($sat) / count($sat) : 0;
                $e['grayShare'] = round($g, 5);
                if ($colored) $e['saturation'] = round($sa, 4);
                if (!$gray)                $reason = 'Stichprobe ließ sich nicht rendern';
                elseif ($g > MAX_GRAY)     $reason = 'echte Grautöne (' . round($g * 100, 2) . ' %) — S/W würde Details verlieren';
                elseif ($sa > MAX_SAT)     $reason = 'farbiger Inhalt';
            }
            if (!$reason) {
                // Ersparnis schätzen: 3 Seiten wirklich umwandeln, hochrechnen.
                $sp = array_values(array_unique([max(1, (int)round($n * .25)), max(1, (int)round($n * .5)), max(1, (int)round($n * .75))]));
                $got = $toG4($src, $sample, implode(',', $sp));
                if ($got !== count($sp) || !is_file($sample)) $reason = 'Stichproben-Umwandlung fehlgeschlagen';
                else {
                    $est = (int)(filesize($sample) / count($sp) * $n);
                    $e['estimate'] = $est;
                    $e['saving'] = round(1 - $est / max(1, $size), 3);
                    if ($e['saving'] < MIN_SAVING) $reason = 'Ersparnis nur ' . round($e['saving'] * 100) . ' %';
                }
            }
            $e['eligible'] = $reason === null;
            if ($reason) $e['reason'] = $reason;
        } catch (\Throwable $ex) {
            $e['eligible'] = false;
            $e['reason'] = 'Fehler: ' . $ex->getMessage();
        } finally {
            @unlink($src); @unlink($sample);
        }
        $e['analyzed'] = church_log_stamp();
        $e['seconds'] = round(microtime(true) - $t0, 1);
        $report['files'][$id] = $e;
        $save();
        out(sprintf('%d/%d %s — %s, %s S., %s dpi → %s', $i + 1, count($rows), mb_substr($row['title'], 0, 45), mb($size),
            $e['pages'] ?? '?', $e['dpi'] ?? '?',
            $e['eligible'] ? 'GEEIGNET, ~' . mb($e['estimate']) . ' (−' . round($e['saving'] * 100) . ' %)' : 'ausgelassen: ' . $e['reason']));
    }

    $all = $report['files'];
    $el  = array_filter($all, fn($e) => !empty($e['eligible']));
    $big = array_filter($all, fn($e) => ($e['size'] ?? 0) >= $minBytes);
    $sz  = array_sum(array_column($el, 'size'));
    $est = array_sum(array_column($el, 'estimate'));
    out(sprintf('FERTIG: %d große Band-PDFs vermessen, %d geeignet: %s → ~%s (−%s). Bericht: %s',
        count($big), count($el), mb($sz), mb($est), mb($sz - $est), $reportFile));
    exit(0);
}

// ============================================================ UMWANDELN
$todo = array_filter($report['files'], fn($e) => !empty($e['eligible']) && empty($e['applied']));
if ($only !== '') $todo = array_intersect_key($todo, [$only => 1]);
out(($noUpload ? 'UMWANDELN OHNE HOCHLADEN — ' : 'UMWANDELN — ') . count($todo) . ' geeignete Dateien.');
$k = 0; $saved = 0;
foreach ($todo as $id => $e) {
    if ($limit && $k >= $limit) break;
    $k++;
    $t0 = microtime(true);
    $src = "$work/$id.pdf";
    $dst = "$work/$id.g4.pdf";
    $fail = function (string $why) use (&$report, $id, $save, $e) {
        $report['files'][$id]['applyError'] = $why;
        $report['files'][$id]['applyTried'] = church_log_stamp();
        $save();
        out("  ✗ {$e['title']}: $why — nichts geändert");
    };
    try {
        $meta = $drive->getMeta($id);
        if ((int)($meta['size'] ?? 0) !== (int)$e['size'] || (string)($meta['modifiedTime'] ?? '') !== (string)$e['modifiedTime']) {
            $report['files'][$id]['eligible'] = false;
            $report['files'][$id]['reason'] = 'seit dem Probelauf geändert — bitte neu vermessen';
            $save(); out("  – {$e['title']}: seit dem Probelauf geändert, übersprungen"); continue;
        }
        if (!$download($id, $src)) { $fail('Drive-Download fehlgeschlagen'); continue; }
        $a = $info($src, true);
        $got = $toG4($src, $dst);
        $b = is_file($dst) ? $info($dst, true) : ['ok' => false];
        if (empty($a['ok']) || empty($b['ok'])) { $fail('PDF nicht lesbar'); continue; }
        if ($got !== (int)$a['pages'] || (int)$b['pages'] !== (int)$a['pages']) { $fail("Seitenzahl {$a['pages']} → {$b['pages']}"); continue; }
        $bad = [];
        foreach ($a['boxes'] as $p => $box) {
            $nb = $b['boxes'][$p] ?? [0, 0];
            if (abs($box[0] - $nb[0]) > 1.5 || abs($box[1] - $nb[1]) > 1.5) $bad[] = $p + 1;
        }
        if ($bad) { $fail('Seitengröße weicht ab auf Seite ' . implode(', ', array_slice($bad, 0, 5))); continue; }
        // Keine Seite darf leer werden: jede Seite in beiden Fassungen grob rendern und vergleichen.
        $blank = [];
        for ($p = 1; $p <= (int)$a['pages']; $p++) {
            $po = "$work/$id.bo.png"; $pn = "$work/$id.bn.png";
            $render($src, $p, 20, 'pnggray', $po);
            $render($dst, $p, 20, 'pnggray', $pn);
            $mo = $mean($po, ''); $mn = $mean($pn, '');
            @unlink($po); @unlink($pn);
            if ($mn > 0.995 && $mo <= 0.995) $blank[] = $p;
        }
        if ($blank) { $fail('Seite(n) ' . implode(', ', array_slice($blank, 0, 5)) . ' würden leer'); continue; }
        $newSize = filesize($dst);
        if ($newSize > $e['size'] * MIN_SAVING) { $fail('Ergebnis nicht klein genug (' . mb($newSize) . ')'); continue; }

        if ($noUpload) {
            out(sprintf('  ✓ %s: %s → %s (nur lokal: %s)', $e['title'], mb($e['size']), mb($newSize), $dst));
            $dst = null;                                 // liegen lassen zum Ansehen
            continue;
        }
        if (!$drive->updateFileContent($id, "$work/$id.g4.pdf", 'application/pdf')) { $fail('Drive-Upload fehlgeschlagen'); continue; }
        pdfPurgeFileCaches($id);
        $pdo->prepare("UPDATE Files SET Sha1 = ? WHERE drive_file_id = ?")->execute([sha1_file("$work/$id.g4.pdf"), $id]);
        $new = $drive->getMeta($id);
        file_put_contents($appliedFile, json_encode([
            'at' => church_log_stamp(), 'drive_id' => $id, 'title' => $e['title'], 'work_id' => $e['work_id'],
            'pages' => (int)$a['pages'], 'old_size' => (int)$e['size'], 'new_size' => $newSize,
            'old_modifiedTime' => $e['modifiedTime'], 'new_modifiedTime' => $new['modifiedTime'] ?? null,
        ], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
        $report['files'][$id]['applied'] = church_log_stamp();
        $report['files'][$id]['newSize'] = $newSize;
        unset($report['files'][$id]['applyError']);
        $save();
        $saved += $e['size'] - $newSize;
        out(sprintf('  ✓ %s: %s → %s (%d S., %ds)', $e['title'], mb($e['size']), mb($newSize), $a['pages'], microtime(true) - $t0));
    } catch (\Throwable $ex) {
        $fail('Fehler: ' . $ex->getMessage());
    } finally {
        @unlink($src);
        if ($dst) @unlink($dst);
    }
}
out('FERTIG — auf Drive eingespart: ' . mb($saved));
