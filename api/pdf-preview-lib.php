<?php
/**
 * api/pdf-preview-lib.php — leichte Vorschau-Kopie einer Noten-PDF (nur zum Anschauen).
 *
 * Die Vorschau im Browser (pdf.js, Complete-iframe, Archiv-Modal) laedt sonst die volle Datei:
 * 300-dpi-Scans, oft mehrere MB — ueber eine langsame Leitung und mit viel Dekodierarbeit im
 * Browser. Die Vorschau-Kopie rechnet Bilder auf 150 dpi (Graustufen/Farbe) herunter, Seiten,
 * Seitengroesse und Drehung bleiben gleich. Bearbeiten (Drehen, Zuschneiden, Seiten loeschen)
 * arbeitet IMMER mit dem Original — diese Kopie wird nie zurueckgespeichert.
 *
 * Erzeugt wird sie nach dem Ausliefern der Originaldatei im Hintergrund (pdfPreviewAfterSend),
 * der erste Aufruf wird also nie langsamer. Lohnt sie sich nicht (< 20 % kleiner) oder weicht ein
 * Stichproben-Seitenbild sichtbar ab, bleibt eine Markierung liegen und es gilt das Original.
 */

const PDF_PREVIEW_DPI = 150;
const PDF_PREVIEW_MIN_GAIN_PCT = 20;

/** Pfad der Vorschau-Kopie zu einer Quelldatei ($src.prev.pdf) — die Markierung „lohnt nicht" ist $src.prev.none. */
function pdfPreviewPath(string $src): string {
    return preg_replace('/\.pdf$/i', '', $src) . '.prev.pdf';
}

/** Fertige Vorschau-Kopie, falls vorhanden und nicht aelter als die Quelle — sonst null. */
function pdfPreviewReady(string $src): ?string {
    $p = pdfPreviewPath($src);
    return (is_file($p) && filesize($p) > 0 && filemtime($p) >= filemtime($src)) ? $p : null;
}

/** Wurde fuer diese Quelle schon festgestellt, dass sich keine Vorschau-Kopie lohnt? */
function pdfPreviewRejected(string $src): bool {
    $m = preg_replace('/\.pdf$/i', '', $src) . '.prev.none';
    return is_file($m) && filemtime($m) >= filemtime($src);
}

/**
 * Vorschau-Kopie bauen. true = fertig (pdfPreviewPath), false = lohnt nicht / fehlgeschlagen.
 * Eine Sperrdatei verhindert, dass parallele Aufrufe dieselbe Datei gleichzeitig rechnen.
 */
function pdfPreviewBuild(string $src): bool {
    if (!is_file($src) || pdfPreviewReady($src)) return (bool)pdfPreviewReady($src);
    if (pdfPreviewRejected($src)) return false;
    $base = preg_replace('/\.pdf$/i', '', $src);
    $lock = @fopen($base . '.prev.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) return false;   // rechnet schon jemand
    $tmp = $base . '.prev.tmp';
    $ok = false;
    try {
        set_time_limit(180);
        $dpi = PDF_PREVIEW_DPI;
        $cmd = sprintf(
            'gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dCompatibilityLevel=1.5 '
            . '-dAutoRotatePages=/None -dDetectDuplicateImages=true '
            . '-dPassThroughJPEGImages=false -dPassThroughJPXImages=false '   // JPEG-2000 → JPEG (sonst leere Seiten)
            . '-dDownsampleColorImages=true -dColorImageDownsampleType=/Bicubic -dColorImageResolution=%1$d -dColorImageDownsampleThreshold=1.2 '
            . '-dDownsampleGrayImages=true -dGrayImageDownsampleType=/Bicubic -dGrayImageResolution=%1$d -dGrayImageDownsampleThreshold=1.2 '
            . '-dDownsampleMonoImages=true -dMonoImageDownsampleType=/Subsample -dMonoImageResolution=%2$d '
            . '-sOutputFile=%3$s %4$s 2>&1',
            $dpi, $dpi * 2, escapeshellarg($tmp), escapeshellarg($src));
        exec($cmd, $out, $rc);
        $before = (int)filesize($src);
        $after = is_file($tmp) ? (int)filesize($tmp) : 0;
        if ($rc === 0 && $after > 1000 && $after <= $before * (1 - PDF_PREVIEW_MIN_GAIN_PCT / 100)) {
            require_once __DIR__ . '/pdf-pages-lib.php';
            $pages = pdfPageCount($src);
            $ok = $pages > 0 && pdfPageCount($tmp) === $pages && pdfPreviewLooksSame($src, $tmp, $pages);
        }
        if ($ok) {
            $ok = @rename($tmp, pdfPreviewPath($src));
        } else {
            @touch($base . '.prev.none');
            if ($rc !== 0) error_log('[pdf-preview] gs failed for ' . basename($src) . ': ' . trim(implode(' ', array_slice($out, -2))));
        }
    } catch (\Throwable $e) {
        error_log('[pdf-preview] ' . basename($src) . ': ' . $e->getMessage());
        $ok = false;
    } finally {
        @unlink($tmp);
        flock($lock, LOCK_UN);
        fclose($lock);
        @unlink($base . '.prev.lock');
    }
    return $ok;
}

/**
 * Stichprobe (erste + mittlere Seite) vergleichen: faengt leere oder zerschossene Seiten ab
 * (z. B. JPEG-2000-Scans, die Ghostscript verliert). Gezaehlt wird die „Tinte" (dunkle Pixel)
 * einer grob gerenderten Seite — ohne Imagick, nur mit Ghostscript. Weicht sie um mehr als
 * ±40 % ab, gilt die Kopie als unbrauchbar.
 */
function pdfPreviewLooksSame(string $a, string $b, int $pages): bool {
    foreach (array_unique([1, max(1, (int)ceil($pages / 2))]) as $p) {
        $ia = pdfPreviewInk($a, $p);
        $ib = pdfPreviewInk($b, $p);
        if ($ia === null || $ib === null) return false;          // nicht renderbar → Original behalten
        if ($ia < 30) continue;                                   // (fast) leere Seite im Original
        $ratio = $ib / $ia;
        if ($ratio < 0.6 || $ratio > 1.4) {
            error_log(sprintf('[pdf-preview] %s page %d ink %d vs %d — original kept', basename($a), $p, $ia, $ib));
            return false;
        }
    }
    return true;
}

/** Dunkle Pixel einer Seite, gerendert mit 30 dpi in Graustufen (null = Fehler). */
function pdfPreviewInk(string $pdf, int $page): ?int {
    $cmd = sprintf('gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pgmraw -r30 -dFirstPage=%1$d -dLastPage=%1$d -sOutputFile=- %2$s 2>/dev/null',
        $page, escapeshellarg($pdf));
    $raw = shell_exec($cmd);
    if (!is_string($raw) || !preg_match('/^P5\s+(?:#[^\n]*\s+)*(\d+)\s+(\d+)\s+(\d+)\s/', $raw, $m)) return null;
    $data = substr($raw, strlen($m[0]), (int)$m[1] * (int)$m[2]);
    return (int)preg_match_all('/[\x00-\x9f]/', $data);   // Grauwert < 160 = dunkel
}

/**
 * Nach dem Ausliefern: Verbindung zum Browser schliessen und die Vorschau-Kopie fuer den naechsten
 * Aufruf bauen (PHP-FPM: fastcgi_finish_request). Ohne FPM passiert nichts.
 */
function pdfPreviewAfterSend(string $src): void {
    if (!function_exists('fastcgi_finish_request') || pdfPreviewReady($src) || pdfPreviewRejected($src)) return;
    ignore_user_abort(true);
    fastcgi_finish_request();
    pdfPreviewBuild($src);
}
