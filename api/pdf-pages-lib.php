<?php
require_once __DIR__ . '/file-type-names.php';
/**
 * api/pdf-pages-lib.php — Sammelband-Seitenbereich aus einer (Album-)PDF schneiden.
 *
 * Werke aus einem Sammelband teilen sich EINE Album-PDF; `Works.PageStart/PageEnd`
 * markieren das jeweilige Stück. Beim Erzeugen von Noten-PDFs (Mail, ServiceScores)
 * darf nur dieser Bereich rein — nicht das ganze Album.
 */

/** Files-Zeile eines Werks zu einem Dateinamen (FileName ODER FilePath). */
function pdfFileRowFor(PDO $pdo, int $worksId, string $file): ?array {
    if ($worksId <= 0 || $file === '') return null;
    try {
        $st = $pdo->prepare("SELECT id, WorksID, FileName, FilePath, storage, drive_file_id
                             FROM Files WHERE WorksID=? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
        $st->execute([$worksId, ...fileNameVariantParams($file)]);
        return $st->fetch(PDO::FETCH_ASSOC) ?: null;
    } catch (\Throwable $e) { return null; }
}

/**
 * Ist diese Datei die GETEILTE Sammelband-PDF (haengt auch an anderen Werken) oder eine
 * EIGENE Datei des Stuecks (z.B. eine nachtraeglich hochgeladene Melodie)?
 *
 * PageStart/PageEnd beschreiben die Lage des Stuecks IM ALBUM. Auf eine eigene Datei
 * angewandt schneidet der Bereich ins Leere: Ghostscript meldet "FirstPage > pages",
 * liefert Exit-Code 0 und eine leere PDF — der Nutzer sieht eine weisse Seite.
 * Deshalb darf der Bereich nur auf die geteilte Album-Datei angewendet werden.
 *
 * Ohne Datei-Kontext (null) bleibt es beim bisherigen Verhalten: Bereich anwenden.
 */
function pdfFileIsSharedAlbum(PDO $pdo, int $worksId, ?array $fileRow): bool {
    if ($fileRow === null) return true;
    try {
        $driveId = trim((string)($fileRow['drive_file_id'] ?? ''));
        if ($driveId !== '') {
            $st = $pdo->prepare("SELECT COUNT(*) FROM Files WHERE drive_file_id = ? AND WorksID <> ?");
            $st->execute([$driveId, $worksId]);
            return (int)$st->fetchColumn() > 0;
        }
        $path = (string)($fileRow['FilePath'] ?? '') ?: (string)($fileRow['FileName'] ?? '');
        if ($path === '') return true;
        $st = $pdo->prepare("SELECT COUNT(*) FROM Files WHERE (FilePath = ? OR FileName = ?) AND WorksID <> ?");
        $st->execute([$path, $path, $worksId]);
        return (int)$st->fetchColumn() > 0;
    } catch (\Throwable $e) { return true; }   // im Zweifel wie bisher
}

/**
 * Seitenzahl einer PDF-Datei via Ghostscript. 0 = unbekannt.
 *
 * Einzige Stelle, die Ghostscript nach der Seitenzahl fragt (score-thumb.php,
 * aiCountPdfPages, spPageCount rufen hierher). -dSAFER bleibt an; --permit-file-read
 * gibt genau diese eine Datei zum Lesen frei.
 *
 * Der Pfad geht als PostScript-Hex-String <…> an gs, nicht als (…)-Literal: so ist jeder
 * Dateiname ein gueltiger String — auch mit Klammern, Backslash, % oder Umlauten.
 * Pfade mit ':' (Trenner der Freigabeliste) oder einem Namen, der mit %pipe beginnt,
 * lehnt gs unter -dSAFER ab → 0.
 */
function pdfPageCount(string $path): int {
    if (!is_file($path)) return 0;
    $cmd = sprintf(
        'gs -q -dNODISPLAY -dBATCH -dSAFER --permit-file-read=%s -c %s 2>/dev/null',
        escapeshellarg($path),
        escapeshellarg('<' . bin2hex($path) . '> (r) file runpdfbegin pdfpagecount = quit')
    );
    exec($cmd, $o, $rc);
    // gs schreibt Reparatur-Hinweise zu defekten PDFs auf stdout — die Zahl ist die letzte reine Ziffernzeile.
    foreach (array_reverse($o) as $line) {
        if (preg_match('/^\s*(\d+)\s*$/', $line, $m)) return (int)$m[1];
    }
    return 0;
}

/**
 * [start,end] (1-basiert) fuer ein Werk aus Works.PageStart/PageEnd. [0,0] = kein Bereich.
 * $fileRow (optional) = die konkret auszuliefernde Files-Zeile; eigene Dateien des Stuecks
 * werden NICHT beschnitten (siehe pdfFileIsSharedAlbum).
 */
function pdfPageRangeFor(PDO $pdo, int $worksId, ?array $fileRow = null): array {
    if ($worksId <= 0) return [0, 0];
    try {
        $st = $pdo->prepare("SELECT PageStart, PageEnd FROM Works WHERE id=? LIMIT 1");
        $st->execute([$worksId]);
        $r = $st->fetch(PDO::FETCH_ASSOC) ?: [];
        $s = ($r['PageStart'] ?? null) !== null ? (int)$r['PageStart'] : 0;
        $e = ($r['PageEnd']   ?? null) !== null ? (int)$r['PageEnd']   : 0;
        if ($s <= 0) return [0, 0];
        if (!pdfFileIsSharedAlbum($pdo, $worksId, $fileRow)) return [0, 0];
        return [$s, $e];
    } catch (\Throwable $e) { return [0, 0]; }
}

/**
 * Schneidet die Seiten [start..end] (end<=0 = bis Ende) aus PDF-Bytes via Ghostscript.
 * start<=0 → Bytes unverändert. Bei Fehler → Original-Bytes (lieber ganzes Album als nichts).
 */
function pdfExtractPagesFromBytes(string $bytes, int $start, int $end): string {
    if ($start <= 0 || $bytes === '') return $bytes;
    $src = tempnam(sys_get_temp_dir(), 'pgsrc_') . '.pdf';
    $out = tempnam(sys_get_temp_dir(), 'pgout_') . '.pdf';
    file_put_contents($src, $bytes);
    // Bereich liegt komplett hinter dem Dateiende → gs liefert Exit 0 + LEERE PDF.
    // Lieber die ganze Datei als eine weisse Seite.
    $pages = pdfPageCount($src);
    if ($pages > 0 && $start > $pages) {
        error_log('[pdf-pages] range start=' . $start . ' > pages=' . $pages . ' — full file used');
        @unlink($src); @unlink($out);
        return $bytes;
    }
    $cmd = sprintf(
        'gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 -dFirstPage=%d %s -sOutputFile=%s %s 2>&1',
        max(1, $start),
        $end > 0 ? '-dLastPage=' . $end : '',
        escapeshellarg($out),
        escapeshellarg($src)
    );
    exec($cmd, $o, $rc);
    $result = ($rc === 0 && is_file($out) && filesize($out) > 0) ? (string)file_get_contents($out) : '';
    @unlink($src);
    @unlink($out);
    if ($result === '') { error_log('[pdf-pages] gs extract failed (start=' . $start . ', end=' . $end . ')'); return $bytes; }
    return $result;
}

/** Bequemlichkeit: Bytes eines Werks ggf. auf seinen Sammelband-Bereich beschneiden. */
function pdfApplyWorkPageRange(PDO $pdo, int $worksId, string $bytes, ?array $fileRow = null): string {
    [$ps, $pe] = pdfPageRangeFor($pdo, $worksId, $fileRow);
    return $ps > 0 ? pdfExtractPagesFromBytes($bytes, $ps, $pe) : $bytes;
}

// ============================================================
// LEERSEITEN GEGEN UNNOETIGE BLATTWENDEN (doppelseitig, links gelocht)
// ============================================================
//
// Aufschlaege der Mappe (doppelseitig gedruckt, links gelocht):
//     [   1 ]   [ 2 | 3 ]   [ 4 | 5 ]   [ 6 | 7 ]  …
// Beim Aufschlagen liegt Blatt 1 (der Gottesdienstablauf) allein RECHTS. Danach bildet
// je die Rueckseite des vorigen Blattes mit der Vorderseite des naechsten einen Aufschlag:
// GERADE Seiten liegen links, UNGERADE rechts. Gewendet wird nach jeder ungeraden Seite.
//
// Daraus folgen zwei Regeln — Ziel ist, so selten wie moeglich zu blaettern:
//
//   * Ein Stueck mit MEHR ALS EINER Seite beginnt LINKS (gerade Seite). Dann liegt der
//     Anfang als ganzer Aufschlag vor einem und die erste Wende kommt erst nach zwei
//     Seiten. Begaenne es rechts, muesste man schon nach der ersten Seite blaettern.
//
//   * Ein EINSEITIGES Stueck rueckt nach RECHTS (ungerade Seite) — aber nur, wenn das
//     FOLGENDE Stueck mehrseitig ist. Zum Spielen selbst ist die Seite egal; der Zweck
//     ist, die linke Seite fuer das naechste Stueck freizuhalten, damit das dort ohne
//     eigene Leerseite beginnen kann.
//
//     Folgen mehrere einseitige Stuecke aufeinander, duerfen sie nebeneinander liegen.
//     Dann gaebe es nichts freizuhalten — eine Leerseite dazwischen wuerde nur Papier
//     und eine zusaetzliche Wende kosten.
//
// Beispiel: endet das Vorgaengerstueck rechts, ist die naechste freie Seite eine linke.
// Ein mehrseitiges Stueck faengt dann sofort dort an (keine Leerseite); ein einseitiges
// nur dann rechts daneben, wenn danach ein mehrseitiges kommt.

/** Liegt diese Seitennummer beim Aufschlagen links? Siehe Schema oben: gerade = links. */
function pdfIsLeftPage(int $page): bool {
    return $page % 2 === 0;
}

/**
 * Braucht dieses Stueck eine Leerseite davor?
 * $nextPage            = Nummer der naechsten freien Seite.
 * $followingPageCount  = Seitenzahl des NAECHSTEN Stuecks; 0 = keins mehr oder unbekannt.
 */
function pdfNeedsSpacerPage(int $pageCount, int $nextPage, int $followingPageCount = 0): bool {
    if ($pageCount <= 0) return false;                  // Seitenzahl unbekannt → nichts einschieben
    if ($pageCount >= 2) return !pdfIsLeftPage($nextPage);   // mehrseitig: muss links beginnen

    // Einseitig: nur ausweichen, wenn danach ein mehrseitiges Stueck die linke Seite braucht.
    return $followingPageCount >= 2 && pdfIsLeftPage($nextPage);
}

/** Seitenzahl aus PDF-Bytes. 0 = unbekannt. */
function pdfPageCountFromBytes(string $bytes): int {
    if ($bytes === '' || strncmp($bytes, '%PDF', 4) !== 0) return 0;
    $tmp = tempnam(sys_get_temp_dir(), 'pgcnt_') . '.pdf';
    file_put_contents($tmp, $bytes);
    $n = pdfPageCount($tmp);
    @unlink($tmp);
    return $n;
}

/**
 * Titel fuer die PostScript-Ausgabe auf reines ASCII eindampfen und escapen.
 * Umlaute/Sonderzeichen werden ausgeschrieben statt auf die Font-Kodierung zu setzen —
 * so sieht die Hinweisseite in jedem Viewer und auf jedem Drucker gleich aus.
 */
function pdfPsString(string $t): string {
    $map = [
        'ä'=>'ae','ö'=>'oe','ü'=>'ue','Ä'=>'Ae','Ö'=>'Oe','Ü'=>'Ue','ß'=>'ss',
        'å'=>'a','æ'=>'ae','ø'=>'oe','Å'=>'A','Æ'=>'Ae','Ø'=>'Oe',
        '—'=>'-','–'=>'-','‑'=>'-','’'=>"'",'‘'=>"'",'“'=>'"','”'=>'"','„'=>'"','…'=>'...','·'=>'-',
    ];
    $t = strtr($t, $map);
    $ascii = @iconv('UTF-8', 'ASCII//TRANSLIT', $t);
    if ($ascii !== false) $t = $ascii;
    $t = preg_replace('/[^\x20-\x7E]/', '', $t) ?? '';
    return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $t);
}

/**
 * Eine Letter-Leerseite mit englischem Hinweis, warum sie frei bleibt.
 * $nextTitle (optional) = Titel des folgenden Stuecks.
 * $nextIsSinglePage = true, wenn das folgende Stueck einseitig ist — dann steht die
 * Leerseite aus dem anderen Grund da und der Hinweis muss das auch sagen.
 * null bei Fehler.
 */
function pdfSpacerPage(?string $nextTitle = null, bool $nextIsSinglePage = false): ?string {
    $line1 = 'This page is intentionally left blank.';
    $piece = $nextTitle !== null && trim($nextTitle) !== '' ? '"' . trim($nextTitle) . '"' : 'the next piece';
    $line2 = $nextIsSinglePage
        ? 'It keeps ' . $piece . ' on a right-hand page, so the piece after it can begin on a left-hand page.'
        : 'It lets ' . $piece . ' start on a left-hand page, so two pages are in view before the first page turn.';

    $ps = '<</PageSize [612 792]>> setpagedevice '
        . '/Helvetica findfont dup length dict begin '
        . '{ 1 index /FID ne { def } { pop pop } ifelse } forall '
        . '/Encoding ISOLatin1Encoding def currentdict end /HelvISO exch definefont pop '
        . '/HelvISO findfont 11 scalefont setfont 0.40 setgray '
        . '(' . pdfPsString($line1) . ') dup stringwidth pop 2 div 306 exch sub 420 moveto show '
        . '/HelvISO findfont 9 scalefont setfont 0.55 setgray '
        . '(' . pdfPsString($line2) . ') dup stringwidth pop 2 div 306 exch sub 402 moveto show '
        . 'showpage';

    $out = tempnam(sys_get_temp_dir(), 'spacer_') . '.pdf';
    $cmd = 'gs -q -dBATCH -dNOPAUSE -dSAFER -sDEVICE=pdfwrite -dAutoRotatePages=/None -dCompatibilityLevel=1.5 '
         . '-sOutputFile=' . escapeshellarg($out) . ' -c ' . escapeshellarg($ps) . ' 2>&1';
    exec($cmd, $o, $rc);
    $bytes = ($rc === 0 && is_file($out) && filesize($out) > 0) ? (string)file_get_contents($out) : '';
    @unlink($out);
    if ($bytes === '') { error_log('[pdf-pages] spacer page failed: ' . implode(' ', $o)); return null; }
    return $bytes;
}

/**
 * Caches einer Drive-Datei verwerfen, nachdem ihr Inhalt ersetzt wurde (Drehen, Zuschneiden,
 * Seiten loeschen): die Seitenbereichs-Auszuege von download.php (.cache/<id>_p*.pdf) und den
 * Vorschaubild-Cache von score-thumb.php (Kopie der GANZEN PDF + Seitenbilder — gilt bei
 * Drive-Dateien sonst als nie veraltet).
 */
function pdfPurgeFileCaches(string $driveId): void {
    if ($driveId === '' || !preg_match('/^[A-Za-z0-9_-]+$/', $driveId)) return;
    $up = __DIR__ . '/../uploads';
    foreach (glob($up . '/.cache/' . $driveId . '_p*.pdf') ?: [] as $f) @unlink($f);
    foreach (glob($up . '/.score-thumbs/drive_' . sha1($driveId) . '*') ?: [] as $f) @unlink($f);
}
