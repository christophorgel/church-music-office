<?php
/**
 * scripts/lib/score-prepare-lib.php
 *
 * „Aufbereitung" gescannter Noten VOR der KI-Analyse (Prefix `sp` = score prepare).
 * Seit 18.09.2026 nutzt nur noch der Upload das Verkleinern (spCompress über aiShrinkTemp in
 * api/archive-import.php); Drehen/Sortieren stammen aus der entfernten Server-Voranalyse.
 *
 * Drei unabhängige Schritte, jeder für sich abschaltbar und jeder so gebaut,
 * dass er im Zweifel NICHTS tut (Original bleibt bestehen):
 *
 *   1. spDetectPages()  — jede Seite als kleines JPEG an Claude Haiku (Stapel à 8):
 *                         Welche Drehung macht sie aufrecht lesbar? Welche gedruckte
 *                         Seitenzahl steht drauf?
 *   2. spApplyEdits()   — Drehung + (optional) Seitenreihenfolge VERLUSTFREI anwenden
 *                         (node scripts/pdftools/pdf-edit.mjs → pdf-lib setzt nur
 *                         /Rotate bzw. die Reihenfolge im Seitenbaum um; Bildströme
 *                         bleiben Byte für Byte unangetastet).
 *   3. spCompress()     — nur für GROSSE Dateien: Ghostscript /prepress (behält
 *                         mindestens 300 dpi, tastet vorhandene JPEGs nicht an) und
 *                         nur, wenn die Gegenprüfung Seitenzahl + Seiteninhalt
 *                         bestätigt UND spürbar Platz gespart wird.
 *
 * Warum kein Neurastern zum Drehen: das würde jeden Scan neu komprimieren.
 * pdf-lib dreht über den /Rotate-Eintrag der Seite — ohne einen Pixel anzufassen.
 */

require_once __DIR__ . '/../../api/archive-import-helpers.php';
require_once __DIR__ . '/../../api/pdf-pages-lib.php';

const SP_NODE_SCRIPT  = __DIR__ . '/../pdftools/pdf-edit.mjs';
const SP_BATCH        = 6;      // Seiten pro Claude-Aufruf
const SP_WORK_MAXDIM  = 900;    // px — Arbeitsauflösung für die Achsen-Rechnung
const SP_THUMB_MAXDIM = 760;    // px — was an Claude geht (kleiner → 180°-Fehler)
const SP_MAX_PAGES    = 400;    // Notbremse für absurd große Bände

// Schwellen für die Notenlinien-Achse (Verhältnis Zeilen-/Spalten-Streuung).
// Bewusst weit auseinander: alles dazwischen gilt als „unklar" (z. B. reine Textseiten,
// Inhaltsverzeichnisse) und wird NICHT lokal gedreht.
const SP_AXIS_PORTRAIT = 1.35;
const SP_AXIS_LANDSCAPE = 0.74;

/** node-Binary finden (nodenv-Shim, sonst PATH). */
function spNodeBin(): ?string {
    foreach ([
        '/var/www/vhosts/church-management.com/.nodenv/shims/node',
        '/usr/bin/node', '/usr/local/bin/node',
    ] as $c) {
        if (is_executable($c)) return $c;
    }
    $w = trim((string)@shell_exec('command -v node 2>/dev/null'));
    return $w !== '' ? $w : null;
}

/**
 * Seitenanzahl — schnell über den Ghostscript-Interpreter (Millisekunden, pdfPageCount in
 * api/pdf-pages-lib.php) statt über die Seiten-für-Seiten-Probe in aiCountPdfPages().
 */
function spPageCount(string $pdf): int {
    return pdfPageCount($pdf) ?: aiCountPdfPages($pdf);   // Fallback (pdfinfo, dann gs-Probe)
}

/** Eine Seite als Graustufen-Imagick in Arbeitsauflösung rendern (Aufrufer muss destroy()en). */
function spRenderWork(string $pdf, int $page, int $dpi = 100): ?Imagick {
    $tmp = tempnam(sys_get_temp_dir(), 'sp_') . '.png';
    exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pnggray -r%d -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>/dev/null',
        $dpi, $page, $page, escapeshellarg($tmp), escapeshellarg($pdf)), $d, $code);
    if ($code !== 0 || !is_file($tmp) || filesize($tmp) < 100) { @unlink($tmp); return null; }
    try {
        $im = new Imagick($tmp);
        @unlink($tmp);
        if (max($im->getImageWidth(), $im->getImageHeight()) > SP_WORK_MAXDIM) {
            $im->resizeImage($im->getImageWidth() >= $im->getImageHeight() ? SP_WORK_MAXDIM : 0,
                             $im->getImageHeight() > $im->getImageWidth() ? SP_WORK_MAXDIM : 0,
                             Imagick::FILTER_LANCZOS, 1);
        }
        return $im;
    } catch (Throwable $e) { @unlink($tmp); return null; }
}

/** Streuung des Zeilen- bzw. Spalten-Helligkeitsprofils (Skalierung auf 1 px = Mittelwert je Zeile/Spalte). */
function spProfileSd(Imagick $src, bool $rows): float {
    try {
        $c = clone $src;
        if ($rows) $c->resizeImage(1, $c->getImageHeight(), Imagick::FILTER_BOX, 1);
        else       $c->resizeImage($c->getImageWidth(), 1, Imagick::FILTER_BOX, 1);
        $n = $rows ? $c->getImageHeight() : $c->getImageWidth();
        $px = $c->exportImagePixels(0, 0, $rows ? 1 : $n, $rows ? $n : 1, 'I', Imagick::PIXEL_CHAR);
        $c->clear(); $c->destroy();
        if (!$px) return 0.0;
        // Äußere 10 % weglassen — Scanränder/Schatten würden das Profil dominieren.
        $cut = (int)floor(count($px) * 0.1);
        $px = array_slice($px, $cut, max(1, count($px) - 2 * $cut));
        $m = array_sum($px) / count($px);
        $v = 0.0; foreach ($px as $p) $v += ($p - $m) ** 2;
        return sqrt($v / count($px));
    } catch (Throwable $e) { return 0.0; }
}

/**
 * Läuft die Notenlinien-Achse waagerecht (= Seite steht hochkant) oder senkrecht (= quer)?
 *
 * Rein rechnerisch, ohne KI: Notenlinien sind lange durchgehende dunkle Linien. Stehen sie
 * waagerecht, schwankt das ZEILEN-Helligkeitsprofil stark (dunkle Linie, helle Lücke, …),
 * während das Spaltenprofil glatt bleibt — und umgekehrt. Auf echten Scans ist der Abstand
 * riesig (Faktor 4-6 gegen 0,2), reine Textseiten landen dazwischen und gelten als „unklar".
 *
 * @return string 'portrait' | 'landscape' | 'unknown'
 */
function spPageAxis(Imagick $im): string {
    $rs = spProfileSd($im, true);
    $cs = spProfileSd($im, false);
    if ($rs < 1.0 && $cs < 1.0) return 'unknown';          // (fast) leere Seite
    $ratio = $cs > 0.01 ? $rs / $cs : 99.0;
    if ($ratio >= SP_AXIS_PORTRAIT)  return 'portrait';
    if ($ratio <= SP_AXIS_LANDSCAPE) return 'landscape';
    return 'unknown';
}

/**
 * Ausrichtung + gedruckte Seitenzahl aller Seiten bestimmen.
 *
 * Zweistufig, weil Bildmodelle „quer nach links" und „quer nach rechts" notorisch verwechseln
 * (in Messungen 2/6 Treffer), „richtig herum vs. auf dem Kopf" dagegen sicher beherrschen:
 *
 *   1. LOKAL (kostenlos): Notenlinien-Achse → liegt die Seite quer, drehen wir das RENDER
 *      (nicht die PDF) probeweise um 90° im Uhrzeigersinn.
 *   2. KI: bekommt nur noch das so vorgedrehte Bild und beantwortet die einfache Frage
 *      „aufrecht oder auf dem Kopf?". Sagt sie „auf dem Kopf", war die Querlage andersherum
 *      → 270° statt 90°.
 *
 * @return array [1-basierte Seite => ['rotate'=>0|90|180|270, 'num'=>int|null, 'axis'=>string]]
 */
function spDetectPages(ClaudeService $claude, string $pdf, int $pageCount, ?callable $log = null): array {
    $res = [];
    $pageCount = min($pageCount, SP_MAX_PAGES);

    for ($start = 1; $start <= $pageCount; $start += SP_BATCH) {
        $end = min($start + SP_BATCH - 1, $pageCount);

        $content = [];
        $pre = [];      // Seite => lokal vorgenommene Vordrehung
        foreach (range($start, $end) as $p) {
            $im = spRenderWork($pdf, $p);
            if (!$im) continue;
            $axis = spPageAxis($im);
            $preRot = ($axis === 'landscape') ? 90 : 0;
            try {
                if ($preRot) $im->rotateImage(new ImagickPixel('white'), $preRot);
                if (max($im->getImageWidth(), $im->getImageHeight()) > SP_THUMB_MAXDIM) {
                    $im->resizeImage($im->getImageWidth() >= $im->getImageHeight() ? SP_THUMB_MAXDIM : 0,
                                     $im->getImageHeight() > $im->getImageWidth() ? SP_THUMB_MAXDIM : 0,
                                     Imagick::FILTER_LANCZOS, 1);
                }
                $im->setImageFormat('jpeg');
                $im->setImageCompressionQuality(70);
                $b64 = base64_encode($im->getImageBlob());
            } catch (Throwable $e) { $im->clear(); $im->destroy(); continue; }
            $im->clear(); $im->destroy();

            $pre[$p] = ['rot' => $preRot, 'axis' => $axis];
            $content[] = ['type' => 'text', 'text' => "--- Seite $p ---"];
            $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b64]];
        }
        if (!$pre) continue;

        $list = implode(', ', array_keys($pre));
        // Bewusst NUR die binäre Frage: Querlage ist oben schon rechnerisch geradegerückt,
        // und „richtig herum oder auf dem Kopf" beantwortet selbst das schnelle Modell sicher
        // (gemessen 6/6), während die offene 90-vs-270-Frage nur 2/6 traf.
        $content[] = ['type' => 'text', 'text' => <<<PROMPT
Oben siehst du gescannte Notenseiten (Seiten: $list). Beantworte je Seite zwei Dinge:

1. kopf: Steht die Seite auf dem KOPF? true/false.
   Prüfe die BUCHSTABEN (Titel, Liedtext, Tempoangabe, Verlagszeile am Seitenfuß) und die
   NOTENSCHLÜSSEL. Richtig herum: Buchstaben normal lesbar, Notenschlüssel LINKS am
   Zeilenanfang. Auf dem Kopf: Buchstaben verkehrt herum, Schlüssel rechts am Zeilenende.
   Eine kopfstehende Notenseite wirkt auf den ersten Blick normal, weil die Notenlinien
   waagerecht bleiben — lies daher wirklich einzelne BUCHSTABEN.
2. num: die GEDRUCKTE Seitenzahl im Kopf-/Fußsteg des Notendrucks, als ganze Zahl. Keine
   erkennbar → null. NICHT raten, keine Takt-, Opus- oder Jahreszahlen.

Antworte AUSSCHLIESSLICH mit einem JSON-Array, ein Objekt je gezeigter Seite, keine Code-Fences:
[{"page":$start,"kopf":false,"num":null}]
PROMPT];

        try {
            $r = $claude->chat([['role' => 'user', 'content' => $content]], [
                'model'      => ClaudeService::MODEL_FAST,
                'max_tokens' => 1200,
                'temperature' => 0,
                'feature'    => 'score-prepare-orientation',
                'rate_limit' => 400,
                'http_timeout' => 180,
            ]);
            // aiSalvageFlatObjects statt aiExtractJson: unsere Antwort ist eine Liste flacher
            // Objekte, und die überlebt so auch eine abgeschnittene Antwort.
            foreach (aiSalvageFlatObjects((string)($r['text'] ?? '')) as $e) {
                if (!is_array($e) || !isset($e['page'])) continue;
                $p = (int)$e['page'];
                if (!isset($pre[$p])) continue;
                // Die KI sah das bereits achsen-normalisierte Bild → Gesamtdrehung ist die Summe.
                $rot = ($pre[$p]['rot'] + (!empty($e['kopf']) ? 180 : 0)) % 360;
                $num = isset($e['num']) && is_numeric($e['num']) ? (int)$e['num'] : null;
                $res[$p] = [
                    'rotate' => $rot,
                    'num'    => ($num !== null && $num > 0 && $num < 5000) ? $num : null,
                    'axis'   => $pre[$p]['axis'],
                ];
            }
            // Seiten, zu denen die KI nichts gesagt hat: wenigstens die lokale Querlage korrigieren
            // wäre geraten (90 vs. 270 unklar) → lieber unangetastet lassen.
            foreach ($pre as $p => $x) if (!isset($res[$p])) $res[$p] = ['rotate' => 0, 'num' => null, 'axis' => $x['axis']];
        } catch (Throwable $e) {
            if ($log) $log(sprintf('    Ausrichtung Seiten %d-%d fehlgeschlagen: %s', $start, $end, $e->getMessage()));
        }
    }
    return $res;
}

/**
 * Ausreißer glätten: ein Scan hat fast immer EINE durchgehende Ausrichtung.
 *
 * Sagt die KI für 62 von 64 Seiten „auf dem Kopf" und für 2 „richtig herum", sind diese 2
 * fast sicher Fehlurteile — und eine einzeln kopfstehend gelassene Seite fällt beim Blättern
 * doppelt auf. Also: je Achsen-Gruppe die Mehrheitsdrehung bestimmen und Nachzügler angleichen.
 *
 * Bewusst ASYMMETRISCH: angeglichen werden nur Seiten, für die „nichts tun" (0°) erkannt wurde,
 * und nur an eine klare Mehrheit ungleich 0°. Eine erkannte Drehung wird NIE wegoptimiert.
 * Sonst würde ein zweiter Lauf über eine bereits korrigierte Datei genau die eine noch schiefe
 * Seite wieder an die (jetzt) 0°-Mehrheit angleichen — und den Fehler festschreiben.
 */
function spSmoothRotations(array $pages, ?callable $log = null): array {
    $groups = [];
    foreach ($pages as $p => $d) $groups[$d['axis'] ?? 'unknown'][$p] = (int)$d['rotate'];

    foreach ($groups as $axis => $rots) {
        if (count($rots) < 6) continue;
        $counts = array_count_values($rots);
        arsort($counts);
        $top = (int)array_key_first($counts);
        if ($top === 0) continue;                                   // Mehrheit „nichts tun" → nichts anzugleichen
        if ($counts[$top] / count($rots) < 0.8) continue;            // keine klare Mehrheit
        if (($counts[0] ?? 0) === 0) continue;                       // keine 0°-Nachzügler vorhanden

        $fixed = 0;
        foreach ($rots as $p => $r) {
            if ($r !== 0) continue;                                  // nur „nichts tun" darf überstimmt werden
            $pages[$p]['rotate'] = $top;
            $pages[$p]['smoothed'] = true;
            $fixed++;
        }
        if ($fixed && $log) $log(sprintf('    %d Seite(n) ohne Befund an die Mehrheit (%d°, %s) angeglichen', $fixed, $top, $axis));
    }
    return $pages;
}

/**
 * Reihenfolge-Vorschlag aus den gedruckten Seitenzahlen — bewusst STRENG.
 *
 * Umsortiert wird nur, wenn wirklich jede Seite eine eigene, eindeutige gedruckte Zahl
 * trägt und die Sortierung danach von der aktuellen Reihenfolge abweicht. Alles andere
 * (Titelblatt ohne Zahl, doppelte Zahlen, Lücken) heißt: Finger weg — ein falsch
 * umsortierter Notensatz ist schlimmer als ein unsortierter.
 *
 * @return array|null 1-basierte Quell-Seiten in neuer Reihenfolge, oder null
 */
function spPlanReorder(array $pages, int $pageCount): ?array {
    if ($pageCount < 3) return null;

    // Titelblatt/Inhaltsverzeichnis ohne gedruckte Zahl darf VORNE stehen und bleibt dort.
    $prefix = [];
    $p = 1;
    while ($p <= $pageCount && ($pages[$p]['num'] ?? null) === null) { $prefix[] = $p; $p++; }
    if (count($prefix) > 4) return null;                  // so viel Vorspann → wir verstehen die Datei nicht
    if ($p > $pageCount) return null;                     // gar keine Zahlen gefunden

    $nums = [];
    for (; $p <= $pageCount; $p++) {
        $n = $pages[$p]['num'] ?? null;
        if ($n === null) return null;                     // Lücke MITTEN im nummerierten Teil → Finger weg
        if (isset($nums[$n])) return null;                // doppelte Zahl → unsicher
        $nums[$n] = $p;
    }
    ksort($nums, SORT_NUMERIC);
    // Die gedruckten Zahlen müssen lückenlos aufsteigend sein — sonst fehlen Seiten
    // und die „Reihenfolge" wäre geraten.
    $keys = array_keys($nums);
    for ($i = 1; $i < count($keys); $i++) if ($keys[$i] !== $keys[$i - 1] + 1) return null;

    $order = array_merge($prefix, array_values($nums));
    if (count($order) !== $pageCount) return null;
    foreach ($order as $i => $src) if ($src !== $i + 1) return $order;   // weicht ab → umsortieren
    return null;                                                        // schon richtig
}

/**
 * Drehung/Reihenfolge verlustfrei anwenden (pdf-lib via node). Schreibt nach $out.
 * @return array ['ok'=>bool, 'error'=>?string, 'rotated'=>int, 'reordered'=>bool, 'unchanged'=>bool]
 */
function spApplyEdits(string $in, string $out, array $rotate, ?array $order): array {
    $rotate = array_filter($rotate, fn($v) => (int)$v !== 0);
    if (!$rotate && !$order) return ['ok' => true, 'unchanged' => true, 'rotated' => 0, 'reordered' => false];

    $node = spNodeBin();
    if ($node === null) return ['ok' => false, 'error' => 'node nicht gefunden'];
    if (!is_file(SP_NODE_SCRIPT)) return ['ok' => false, 'error' => 'pdf-edit.mjs fehlt'];

    $spec = ['in' => $in, 'out' => $out, 'rotate' => (object)array_map('intval', $rotate)];
    if ($order) $spec['order'] = array_values($order);

    $descr = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg(SP_NODE_SCRIPT) . ' --stdin', $descr, $pipes, dirname(SP_NODE_SCRIPT));
    if (!is_resource($proc)) return ['ok' => false, 'error' => 'node nicht startbar'];
    fwrite($pipes[0], json_encode($spec, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    fclose($pipes[0]);
    $stdout = stream_get_contents($pipes[1]); fclose($pipes[1]);
    $stderr = stream_get_contents($pipes[2]); fclose($pipes[2]);
    proc_close($proc);

    $d = json_decode(trim((string)$stdout), true);
    if (!is_array($d)) return ['ok' => false, 'error' => 'pdf-edit lieferte keine Antwort: ' . trim(substr((string)$stderr, 0, 200))];
    if (empty($d['ok'])) return ['ok' => false, 'error' => (string)($d['error'] ?? 'unbekannt')];

    return [
        'ok' => true,
        'unchanged' => !empty($d['unchanged']),
        'rotated'   => (int)($d['rotated'] ?? 0),
        'reordered' => !empty($d['reordered']),
    ];
}

/**
 * Vergleicht EINE Seite zweier PDFs pixelweise (beide gleich gerendert).
 *
 * Das ist die eigentliche Qualitätssicherung des Verkleinerns: nicht „ist die Datei noch
 * lesbar", sondern „sieht die Seite gerendert noch genauso aus". Fängt damit auch das
 * bekannte JPEG-2000-Problem ab (Seite plötzlich leer) — die mittlere Abweichung
 * explodiert dann.
 *
 * @return array|null ['mae'=>float 0..1, 'peak'=>float 0..1] oder null (nicht vergleichbar)
 */
function spPageDiff(string $a, string $b, int $page, int $dpi = 45, float $blur = 1.2): ?array {
    $fa = tempnam(sys_get_temp_dir(), 'spa_') . '.png';
    $fb = tempnam(sys_get_temp_dir(), 'spb_') . '.png';
    $render = fn(string $pdf, string $out) => exec(sprintf(
        'gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pnggray -r%d -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>/dev/null',
        $dpi, $page, $page, escapeshellarg($out), escapeshellarg($pdf)));
    $render($a, $fa); $render($b, $fb);
    if (!is_file($fa) || !is_file($fb) || filesize($fa) < 50 || filesize($fb) < 50) { @unlink($fa); @unlink($fb); return null; }
    try {
        $ia = new Imagick($fa); $ib = new Imagick($fb);
        if ($ia->getImageWidth() !== $ib->getImageWidth() || $ia->getImageHeight() !== $ib->getImageHeight()) {
            $ia->destroy(); $ib->destroy(); @unlink($fa); @unlink($fb);
            return ['mae' => 1.0, 'peak' => 1.0];   // andere Seitengröße = Ausschluss
        }
        // Leicht weichzeichnen und klein rendern: Ghostscript setzt die Seite beim Neuschreiben
        // gern um ein, zwei Pixel versetzt. Auf Strichzeichnung (Notenlinien!) erzeugt schon das
        // riesige Pixel-Differenzen, obwohl inhaltlich nichts passiert ist. Was wir wirklich
        // ausschließen wollen — leere, abgeschnittene oder verfälschte Seiten — überlebt das
        // Weichzeichnen dagegen mühelos.
        if ($blur > 0) { $ia->blurImage($blur, $blur); $ib->blurImage($blur, $blur); }
        $mae  = $ia->compareImages($ib, Imagick::METRIC_MEANABSOLUTEERROR)[1];
        $peak = $ia->compareImages($ib, Imagick::METRIC_PEAKABSOLUTEERROR)[1];
        $ia->destroy(); $ib->destroy(); @unlink($fa); @unlink($fb);
        return ['mae' => (float)$mae, 'peak' => (float)$peak];
    } catch (Throwable $e) { @unlink($fa); @unlink($fb); return null; }
}

// Abnahmegrenzen der Gegenprüfung, an echten Scans eingemessen (r45 + Weichzeichnung):
//   korrekt verkleinert  → mae 0,002 … 0,015 · peak bis 0,43
//   falsche Seite        → mae 0,144        · peak 1,0
//   leere Seite          → mae 0,170        · peak 1,0
// Die Grenzen liegen dazwischen, mit ~3× Abstand nach beiden Seiten.
const SP_MAX_MAE  = 0.05;   // mittlere Abweichung je Pixel (0..1)
const SP_MAX_PEAK = 0.85;   // größte Einzelabweichung (0..1)

/**
 * Große Scans verkleinern — ohne sichtbaren Qualitätsverlust.
 *
 * Ghostscript /prepress ist die hochwertigste Distiller-Vorgabe: Bilder werden erst ab
 * 450 dpi auf 300 dpi heruntergerechnet (bei 300-dpi-Scans also gar nicht) und mit
 * QFactor 0.15 kodiert. Bei den Scans hier bringt das ~60 % Ersparnis, weil die Scanner-
 * App mit absurd hoher JPEG-Qualität speichert; das gerenderte Bild ist danach messbar
 * identisch.
 *
 * -dPassThroughJPXImages=false ist Absicht: JPEG-2000 durchzureichen erzeugt in Apple
 * PDFKit/mobilen Viewern LEERE Seiten. Die Umkodierung nach JPEG ist hier eine Korrektur.
 *
 * Übernommen wird das Ergebnis nur, wenn (a) die Seitenzahl stimmt, (b) mindestens
 * $minGainPct Prozent gespart werden und (c) Stichprobenseiten gerendert praktisch
 * deckungsgleich sind. Sonst bleibt das Original.
 *
 * @return array ['ok'=>bool,'changed'=>bool,'before'=>int,'after'=>int,'reason'=>string]
 */
function spCompress(string $path, string $outPath, int $pageCount, int $minGainPct = 15): array {
    $before = (int)@filesize($path);
    $r = ['ok' => true, 'changed' => false, 'before' => $before, 'after' => $before, 'reason' => ''];

    $cmd = sprintf(
        'gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.7 -dPDFSETTINGS=/prepress '
        . '-dNOPAUSE -dBATCH -dQUIET -dSAFER '
        . '-dDetectDuplicateImages=true -dCompressFonts=true '
        . '-dAutoRotatePages=/None '                     // Drehung haben wir selbst gesetzt — gs darf sie nicht überstimmen
        . '-dPassThroughJPEGImages=false '               // neu kodieren — genau daher kommt die Ersparnis
        . '-dPassThroughJPXImages=false '                // JPEG-2000 → JPEG (sonst leere Seiten in Apple-Viewern)
        . '-sOutputFile=%s %s 2>&1',
        escapeshellarg($outPath), escapeshellarg($path));
    exec($cmd, $out, $code);

    if ($code !== 0 || !is_file($outPath) || filesize($outPath) < 1000) {
        @unlink($outPath);
        return ['ok' => false, 'changed' => false, 'before' => $before, 'after' => $before,
                'reason' => 'Ghostscript fehlgeschlagen: ' . trim(implode(' ', array_slice($out, -2)))];
    }

    $after = (int)filesize($outPath);
    $r['after'] = $after;

    // (a) Seitenzahl
    if (spPageCount($outPath) !== $pageCount) {
        @unlink($outPath);
        return ['ok' => false, 'changed' => false, 'before' => $before, 'after' => $before, 'reason' => 'Seitenzahl weicht ab'];
    }

    // (b) Lohnt sich das überhaupt? (vor der teuren Bildprüfung)
    if ($after > $before * (1 - $minGainPct / 100)) {
        @unlink($outPath);
        $pct = (int)round(100 - $after / max(1, $before) * 100);
        $r['reason'] = $pct <= 0 ? 'würde nicht kleiner — Original behalten' : "nur $pct% kleiner — Original behalten";
        return $r;
    }

    // (c) Bild-Gegenprüfung an Stichprobenseiten (erste/letzte/Mitte + zwei verteilte)
    $probe = array_values(array_unique(array_filter([
        1, (int)ceil($pageCount * 0.25), (int)ceil($pageCount / 2), (int)ceil($pageCount * 0.75), $pageCount,
    ], fn($p) => $p >= 1 && $p <= $pageCount)));
    $worst = 0.0;
    foreach ($probe as $p) {
        $d = spPageDiff($path, $outPath, $p);
        if ($d === null) continue;                       // nicht vergleichbar → kein Ausschlusskriterium
        $worst = max($worst, $d['mae']);
        if ($d['mae'] > SP_MAX_MAE || $d['peak'] > SP_MAX_PEAK) {
            @unlink($outPath);
            return ['ok' => false, 'changed' => false, 'before' => $before, 'after' => $before,
                    'reason' => sprintf('Seite %d weicht sichtbar ab (Abweichung %.4f) — verworfen', $p, $d['mae'])];
        }
    }

    $r['changed'] = true;
    $r['reason']  = sprintf('%d%% kleiner, Seitenbild unverändert (max. Abweichung %.4f)',
        (int)round(100 - $after / max(1, $before) * 100), $worst);
    return $r;
}

/**
 * Komplette Aufbereitung EINER Datei — drehen, (optional) sortieren, verkleinern.
 * Ersetzt $path nur, wenn ein Schritt wirklich etwas verbessert hat.
 *
 * @param array $o ['rotate','reorder','compress','minSize','keepOriginals','origDir']
 * @return array Protokoll dessen, was getan wurde (landet in _prepared.json)
 */
function spPrepareFile(string $path, ClaudeService $claude, array $o, ?callable $log = null): array {
    require_once __DIR__ . '/../../api/env-loader.php';   // church_log_stamp(); here, so the pure helpers load without a .env
    $name = basename($path);
    $dir  = dirname($path);
    $info = [
        'file' => $name, 'at' => church_log_stamp(),   // parish wall clock, with its offset
        'pages' => 0, 'rotatedPages' => 0, 'reordered' => false,
        'compressed' => false, 'sizeBefore' => (int)@filesize($path), 'sizeAfter' => 0,
        'savedBytes' => 0, 'notes' => [],
    ];
    $say = function (string $m) use ($log, &$info) { $info['notes'][] = $m; if ($log) $log($m); };

    $pageCount = spPageCount($path);
    $info['pages'] = $pageCount;
    if ($pageCount < 1) { $info['sizeAfter'] = $info['sizeBefore']; $say("· $name → Aufbereitung: keine Seiten erkennbar"); return $info; }

    $origSaved = false;
    // Original genau einmal sichern, bevor die erste Änderung greift.
    $saveOriginal = function () use (&$origSaved, $o, $path, $name, $say) {
        if ($origSaved || empty($o['keepOriginals']) || empty($o['origDir'])) return;
        $origSaved = true;
        $dest = rtrim($o['origDir'], '/') . '/' . $name;
        if (!is_file($dest) && !@copy($path, $dest)) $say("    Original konnte nicht gesichert werden ($dest)");
    };

    // ── 1. Ausrichtung ──────────────────────────────────────────────────────
    $pages = [];
    if (!empty($o['rotate'])) {
        $t = microtime(true);
        $pages = spSmoothRotations(spDetectPages($claude, $path, $pageCount, $log), $log);
        $rot = [];
        foreach ($pages as $p => $d) if ((int)$d['rotate'] !== 0) $rot[$p] = (int)$d['rotate'];

        // Reihenfolge nur mitziehen, wenn schon aus diesem Durchgang eine vollständige,
        // eindeutige Nummerierung vorliegt (bei kopfstehenden Seiten liest die KI die
        // Zahlen oft nicht — dann greift der zweite Durchgang weiter unten).
        $order = !empty($o['reorder']) ? spPlanReorder($pages, $pageCount) : null;

        if ($rot || $order) {
            $saveOriginal();
            $tmp = $path . '.rot.tmp';
            $r = spApplyEdits($path, $tmp, $rot, $order);
            if (!empty($r['ok']) && empty($r['unchanged']) && is_file($tmp) && filesize($tmp) > 1000
                && spPageCount($tmp) === $pageCount && @rename($tmp, $path)) {
                $info['rotatedPages'] = (int)$r['rotated'];
                $info['reordered']    = !empty($r['reordered']);
                $say(sprintf('· %s → %d Seite(n) gerade gerückt%s (%ss)', $name, (int)$r['rotated'],
                    !empty($r['reordered']) ? ', Reihenfolge korrigiert' : '', round(microtime(true) - $t, 1)));
            } else {
                @unlink($tmp);
                if (!empty($r['error'])) $say("    Drehen fehlgeschlagen: {$r['error']}");
            }
        }
    }

    // ── 2. Reihenfolge (zweiter Anlauf auf der bereits gedrehten Datei) ─────
    // Erst jetzt sind die gedruckten Seitenzahlen zuverlässig lesbar. Nur für
    // überschaubare Hefte — bei 300-Seiten-Bänden wäre der zweite Durchgang teuer
    // und Umsortieren praktisch nie nötig.
    if (!empty($o['reorder']) && !$info['reordered'] && $info['rotatedPages'] > 0 && $pageCount <= 60) {
        $pages2 = spDetectPages($claude, $path, $pageCount, $log);
        $order  = spPlanReorder($pages2, $pageCount);
        if ($order) {
            $saveOriginal();
            $tmp = $path . '.ord.tmp';
            $r = spApplyEdits($path, $tmp, [], $order);
            if (!empty($r['ok']) && empty($r['unchanged']) && is_file($tmp) && filesize($tmp) > 1000
                && spPageCount($tmp) === $pageCount && @rename($tmp, $path)) {
                $info['reordered'] = true;
                $say("· $name → Seitenreihenfolge nach gedruckten Seitenzahlen korrigiert");
            } else { @unlink($tmp); }
        }
    }

    // ── 3. Verkleinern ──────────────────────────────────────────────────────
    if (!empty($o['compress'])) {
        $cur = (int)@filesize($path);
        if ($cur >= (int)($o['minSize'] ?? 0)) {
            $t = microtime(true);
            $tmp = $path . '.cmp.tmp';
            $c = spCompress($path, $tmp, $pageCount);
            if (!empty($c['changed']) && is_file($tmp)) {
                $saveOriginal();
                if (@rename($tmp, $path)) {
                    $info['compressed'] = true;
                    $info['savedBytes'] = max(0, $c['before'] - $c['after']);
                    $say(sprintf('· %s → verkleinert %s → %s (%s, %ss)', $name,
                        spBytes($c['before']), spBytes($c['after']), $c['reason'], round(microtime(true) - $t, 1)));
                } else { @unlink($tmp); $say('    Verkleinern: Ersetzen fehlgeschlagen'); }
            } else {
                @unlink($tmp);
                if (!empty($c['reason'])) $say("    Verkleinern: {$c['reason']}");
            }
        }
    }

    $info['sizeAfter'] = (int)@filesize($path);
    return $info;
}

/** Bytes hübsch. */
function spBytes(int $n): string {
    if ($n >= 1073741824) return round($n / 1073741824, 1) . ' GB';
    if ($n >= 1048576)    return round($n / 1048576, 1) . ' MB';
    if ($n >= 1024)       return round($n / 1024) . ' KB';
    return $n . ' B';
}
