<?php
/**
 * api/score-import-lib.php — Score Import (seit 15.11.2026): PDF mit Noten → MusicXML + .dorico (Hymn-Vorlage).
 * Pipeline je Auftrag (Ordner olqa-data/score-import/jobs/<id>/):
 *   1. Seitenbilder (gs, page-N.png) für Vorschau und KI
 *   2. Notenerkennung mit Audiveris (~/tools/audiveris, Java mitgeliefert) → omr/*.mxl
 *   3. scripts/score-import/cli.cjs parse → model.json (Melodie = oberste Stimme, alle Strophen)
 *   4. Claude prüft Texte/Silbenzuordnung/Metadaten am Seitenbild → corr.json → apply → final.json (Noten bleiben unverändert)
 *   5. cli.cjs build → <name>.musicxml + <name>.dorico (Dorico-Datei = Vorlage template.dorico mit neuem Inhalt)
 * meta.json hält Status/Schritt/Fehler; die Oberfläche fragt per Polling ab (Proxy kappt nach 60 s).
 */

function siBaseDir(): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/score-import';
    if (!is_dir($dir . '/jobs')) @mkdir($dir . '/jobs', 0750, true);
    return $dir;
}
/** Vorlagen: 'melody' = Hymn-Vorlage der Kirche (einstimmig), 'satb' = leeres Standard-Dorico-Projekt mit Chorsystem (Choir reduction). */
function siTemplatePath(string $kind = 'melody'): string { return siBaseDir() . ($kind === 'satb' ? '/template-satb.dorico' : '/template.dorico'); }
function siJobDir(string $id): string {
    if (!preg_match('/^[a-f0-9]{16}$/', $id)) throw new RuntimeException('Invalid job id');
    return siBaseDir() . '/jobs/' . $id;
}
/** TIFF (auch mehrseitig) → PDF für die Pipeline (seit 22.11.2026). Fehlt die Auflösung, gelten 300 dpi. */
function siTiffToPdf(string $src, string $dst): void {
    if (!class_exists('Imagick')) throw new RuntimeException('TIFF support is not available on the server');
    $im = new Imagick();
    $im->readImage($src);
    $out = new Imagick();
    foreach ($im as $page) {
        $p = clone $page;
        [$rx, $ry] = array_values($p->getImageResolution());
        if ($rx < 50 || $ry < 50) $p->setImageResolution(300, 300);
        $p->setImageUnits(Imagick::RESOLUTION_PIXELSPERINCH);
        if ($p->getImageAlphaChannel()) { $p->setImageBackgroundColor('white'); $p = $p->mergeImageLayers(Imagick::LAYERMETHOD_FLATTEN); }
        $p->setImageFormat('pdf');
        $p->setImageCompression($p->getImageType() === Imagick::IMGTYPE_BILEVEL ? Imagick::COMPRESSION_GROUP4 : Imagick::COMPRESSION_ZIP);
        $out->addImage($p);
    }
    if ($out->getNumberImages() < 1) throw new RuntimeException('The TIFF has no pages');
    $out->setFormat('pdf');
    if (!$out->writeImages($dst, true) || (string)@file_get_contents($dst, false, null, 0, 5) !== '%PDF-') throw new RuntimeException('Could not convert the TIFF');
    $im->clear(); $out->clear();
}
function siMeta(string $dir): array { $j = @file_get_contents($dir . '/meta.json'); return $j ? (json_decode($j, true) ?: []) : []; }
function siMetaSet(string $dir, array $patch): array {
    $m = array_merge(siMeta($dir), $patch, ['updated' => time()]);
    file_put_contents($dir . '/meta.json.tmp', json_encode($m, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
    rename($dir . '/meta.json.tmp', $dir . '/meta.json');
    return $m;
}
function siHome(): string { return dirname(__DIR__, 2); }
function siNodeBin(): ?string {
    foreach ([siHome() . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) if (@is_executable($c)) return $c;
    return null;
}
function siCliPath(): string { return dirname(__DIR__) . '/scripts/score-import/cli.cjs'; }

/** Befehl ausführen (Array-Form, kein Shell-Parsing) → [exitCode, stdout, stderr]. */
function siExec(array $cmd, array $env = [], int $timeout = 240, ?string $cwd = null): array {
    $env += ['PATH' => '/usr/local/bin:/usr/bin:/bin', 'HOME' => siHome(), 'LANG' => 'C.UTF-8'];
    $p = proc_open(array_merge(['timeout', (string)$timeout], $cmd), [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $cwd, $env);
    if (!is_resource($p)) return [127, '', 'proc_open failed'];
    $out = stream_get_contents($pipes[1]); $err = stream_get_contents($pipes[2]);
    fclose($pipes[1]); fclose($pipes[2]);
    return [proc_close($p), (string)$out, (string)$err];
}
function siNode(array $args): array {
    $node = siNodeBin();
    if (!$node) throw new RuntimeException('node is not available on the server');
    [$code, $out, $err] = siExec(array_merge([$node, siCliPath()], $args), [], 120);
    $j = json_decode(trim($out), true);
    if ($code !== 0 || empty($j['ok'])) throw new RuntimeException('Converter: ' . ($j['error'] ?? trim($err) ?: "exit $code"));
    return $j;
}
function siSafeName(string $s): string {
    $s = trim(preg_replace('/[\\\\\/:*?"<>|\x00-\x1f]+/u', ' ', $s));
    $s = preg_replace('/\s+/u', ' ', $s);
    return mb_substr($s !== '' ? $s : 'Score', 0, 80);
}

/** Ganze Pipeline für einen Auftrag (läuft im Hintergrund nach fastcgi_finish_request oder per CLI). */
function siRunPipeline(string $id, ?int $userId = null): void {
    $dir = siJobDir($id);
    try {
        $pdf = $dir . '/input.pdf';
        if (!is_file($pdf)) throw new RuntimeException('Input PDF missing');

        // 1. Seitenbilder
        siMetaSet($dir, ['status' => 'running', 'step' => 'Rendering pages', 'error' => null]);
        foreach (glob($dir . '/page-*.png') ?: [] as $f) @unlink($f);
        [$c, , $e] = siExec(['gs', '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=pnggray', '-r150', '-dFirstPage=1', '-dLastPage=6',
            '-sOutputFile=' . $dir . '/page-%d.png', $pdf], [], 120);
        $pages = count(glob($dir . '/page-*.png') ?: []);
        if ($pages === 0) throw new RuntimeException('Could not read the PDF (' . trim($e) . ')');
        siMetaSet($dir, ['pages' => $pages]);

        // 2. Notenerkennung (Audiveris)
        siMetaSet($dir, ['step' => 'Recognizing notes (OMR)']);
        $omrDir = $dir . '/omr';
        if (is_dir($omrDir)) array_map('unlink', glob($omrDir . '/*') ?: []);
        @mkdir($omrDir, 0750, true);
        $aud = siHome() . '/tools/audiveris/opt/audiveris/bin/Audiveris';
        if (!is_executable($aud)) throw new RuntimeException('Audiveris is not installed on the server');
        [$c, $o, $e] = siExec([$aud, '-batch', '-export', '-output', $omrDir, '--', $pdf],
            ['GDK_SCALE' => '1', 'TESSDATA_PREFIX' => siHome() . '/tools/tessdata'], 300, $dir);
        file_put_contents($dir . '/omr.log', $o . "\n" . $e);
        $mxl = glob($omrDir . '/*.mxl') ?: [];
        if (!$mxl) throw new RuntimeException($c === 124 ? 'Note recognition timed out' : 'Note recognition found no music on these pages');
        sort($mxl);

        // 3. Melodie-Modell
        siMetaSet($dir, ['step' => 'Reading melody and lyrics']);
        $p = siNode(['parse', $mxl[0], $dir . '/model.json']);
        if (($p['notes'] ?? 0) < 1) throw new RuntimeException('No notes recognized');

        // 4. KI-Korrektur der Texte
        siMetaSet($dir, ['step' => 'Checking lyrics with AI']);
        $final = $dir . '/model.json';
        $warnings = [];
        try {
            $corr = siAiCorrect($dir, $userId);
            file_put_contents($dir . '/corr.json', json_encode($corr, JSON_UNESCAPED_UNICODE));
            $a = siNode(['apply', $dir . '/model.json', $dir . '/corr.json', $dir . '/final.json']);
            $warnings = $a['warnings'] ?? [];
            $final = $dir . '/final.json';
        } catch (\Throwable $ex) {
            $warnings[] = 'AI check skipped: ' . $ex->getMessage();
            copy($dir . '/model.json', $dir . '/final.json');
            $final = $dir . '/final.json';
        }

        // 5. Ausgabe
        siBuild($id, $warnings);
    } catch (\Throwable $ex) {
        error_log('[score-import] ' . $id . ': ' . $ex->getMessage());
        siMetaSet($dir, ['status' => 'error', 'step' => null, 'error' => $ex->getMessage()]);
    }
}

/** MusicXML + Dorico aus final.json (+ evtl. Titeländerungen in meta['overrides']) erzeugen. */
function siBuild(string $id, ?array $warnings = null): array {
    $dir = siJobDir($id);
    siMetaSet($dir, ['status' => 'running', 'step' => 'Writing MusicXML and Dorico files']);
    $model = json_decode((string)file_get_contents($dir . '/final.json'), true) ?: [];
    $meta = siMeta($dir);
    foreach (($meta['overrides'] ?? []) as $k => $v) if (in_array($k, ['title', 'subtitle', 'composer', 'lyricist', 'copyright', 'heading'], true)) $model[$k] = (string)$v;
    file_put_contents($dir . '/build.json', json_encode($model, JSON_UNESCAPED_UNICODE));
    foreach (glob($dir . '/out.*') ?: [] as $f) @unlink($f);
    $satb = !empty($model['satb']);
    $tpl = siTemplatePath($satb ? 'satb' : 'melody');
    if (!is_file($tpl)) throw new RuntimeException($satb ? 'No choir (SATB) template uploaded yet' : 'No Dorico template uploaded yet');
    // Chor-Vorlage ist ein leeres Projekt: Knoten-Muster (Noten, Silben, Takt, Tonart) kommen aus der Melodie-Vorlage
    $b = siNode(array_merge(['build', $dir . '/build.json', $tpl, $dir . '/out'], $satb ? [siTemplatePath('melody')] : []));
    $verses = [];
    foreach ($model['notes'] ?? [] as $n) foreach ($n['lyrics'] ?? [] as $l) $verses[(int)$l['line']] = true;
    $patch = [
        'status' => 'done', 'step' => null, 'error' => null,
        'title' => (string)($model['title'] ?? ''), 'composer' => (string)($model['composer'] ?? ''), 'lyricist' => (string)($model['lyricist'] ?? ''),
        'subtitle' => (string)($model['subtitle'] ?? ''), 'copyright' => (string)($model['copyright'] ?? ''), 'heading' => (string)($model['heading'] ?? $model['title'] ?? ''),
        'tuneName' => (string)($model['tuneName'] ?? ''), 'meter' => (string)($model['meter'] ?? ''),
        'notes' => count($model['notes'] ?? []), 'measures' => (int)($model['measureCount'] ?? 0), 'verses' => count($verses),
        'fifths' => (int)($model['fifths'] ?? 0), 'time' => isset($model['timeSigs'][0]) ? $model['timeSigs'][0]['num'] . '/' . $model['timeSigs'][0]['den'] : '',
        'noteIssues' => $model['noteIssues'] ?? [], 'built' => time(), 'layout' => $b['layout'] ?? null, 'satb' => $satb, 'repeats' => siRepeatSummary($model),
    ];
    if ($warnings !== null) $patch['warnings'] = $warnings;
    return siMetaSet($dir, $patch);
}

/** Kurzbeschreibung der Wiederholungen für die Oberfläche, z. B. "1 repeat, 1st/2nd ending" */
function siRepeatSummary(array $model): string {
    $rep = count(array_filter($model['barlines'] ?? [], fn($b) => in_array($b['type'] ?? '', ['end', 'endstart'], true)));
    $end = array_map(fn($e) => implode('/', array_map(fn($n) => $n . ([1 => 'st', 2 => 'nd', 3 => 'rd'][$n] ?? 'th'), $e['nums'] ?? [])), $model['endings'] ?? []);
    $parts = [];
    if ($rep) $parts[] = $rep . ($rep > 1 ? ' repeats' : ' repeat');
    if ($end) $parts[] = implode(' + ', $end) . (count($end) > 1 ? ' endings' : ' ending');
    return implode(', ', $parts);
}

/** Claude: Liedtexte (je Strophe als Silbenfolge) + Metadaten vom Seitenbild lesen. Zuordnung zu Noten macht cli.cjs apply. */
function siAiCorrect(string $dir, ?int $userId): array {
    require_once __DIR__ . '/claude-service.php';
    $m = json_decode((string)file_get_contents($dir . '/model.json'), true) ?: [];
    $notes = $m['notes'] ?? [];
    $N = count($notes);
    $lines = [];
    foreach ($notes as $n) foreach ($n['lyrics'] ?? [] as $l) $lines[(int)$l['line']][] = $l['text'] . (in_array($l['syllabic'], ['begin', 'middle'], true) ? '-' : '');
    ksort($lines);
    $omr = '';
    foreach (array_values($lines) as $k => $syl) $omr .= 'OMR line ' . ($k + 1) . ': ' . implode(' ', $syl) . "\n";
    $first = $notes[0] ?? null;

    $prompt = "The image(s) show a printed hymn or song. An optical music recognition (OMR) program already found the melody: $N notes"
        . (!empty($m['pickup']) ? ' starting with a pickup' : '') . ", time signature " . ($m['timeSigs'][0]['num'] ?? '?') . '/' . ($m['timeSigs'][0]['den'] ?? '?') . ".\n"
        . "Its text recognition is unreliable. This is what it read under the staff (may contain wrong letters, missing syllables and non-lyric text):\n$omr\n"
        . "Read the page yourself and submit, with the tool:\n"
        . "1. verses: every sung lyric line printed under the melody staff, from the top line to the bottom line. For each, the complete list of syllables in reading order, exactly as printed — one array entry per printed syllable (the syllable under one note), "
        . "a trailing \"-\" on a syllable that is followed by a hyphen, punctuation and apostrophes as printed, no verse numbers. The images are consecutive pages of one piece: a verse continues from system to system and from page to page — give each verse once, complete from its first to its last syllable. "
        . "Repeat signs and 1st/2nd endings: do not unfold the repeat. Give the lyric lines as printed rows (row 1 = top row under the staff, row 2 = the row below, …); each row continues from system to system, even where the rows above or below it stop, and may have no text in some bars (for example only under the 1st or only under the 2nd ending). "
        . "If a refrain or other text is printed only once in its own line, it is its own entry. Text that is not sung under the staff (titles, credits, copyright, instructions such as \"Verse\" or \"Refrain\") is not a verse.\n"
        . "2. the metadata: title = heading printed at the top; lyricist = who wrote the words (after \"Text:\" or \"Words:\"), names and dates only; composer = who wrote the tune or where it comes from (after \"Tune:\" or \"Music:\": a person with dates, or a source such as a folk melody or a hymnal), without tune name and meter; "
        . "tuneName and meter if printed (often in capitals and digits after \"Tune:\"); copyright = the copyright notice only. Use \"\" for anything not printed.\n"
        . "3. noteIssues: only notes where the page plainly differs from what the OMR found (it found " . ($first ? 'the first note at MIDI pitch ' . $first['pitch'] : 'no notes') . "); usually an empty list.";

    $tool = ['name' => 'submit_transcription', 'description' => 'Submit the lyrics and metadata read from the page.',
        'input_schema' => ['type' => 'object', 'required' => ['title', 'lyricist', 'composer', 'verses'], 'properties' => [
            'title' => ['type' => 'string'], 'subtitle' => ['type' => 'string'], 'lyricist' => ['type' => 'string'], 'composer' => ['type' => 'string'],
            'tuneName' => ['type' => 'string'], 'meter' => ['type' => 'string'], 'copyright' => ['type' => 'string'],
            'verses' => ['type' => 'array', 'items' => ['type' => 'array', 'items' => ['type' => 'string']]],
            'noteIssues' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => ['measure' => ['type' => 'integer'], 'issue' => ['type' => 'string']]]],
        ]]];
    $content = [];
    foreach (array_slice(glob($dir . '/page-*.png') ?: [], 0, 4) as $img) {
        $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/png', 'data' => base64_encode((string)file_get_contents($img))]];
    }
    $content[] = ['type' => 'text', 'text' => $prompt];
    $svc = new ClaudeService(['http_timeout' => 240]);
    $r = $svc->chat([['role' => 'user', 'content' => $content]], [
        'model' => ClaudeService::MODEL_VISION, 'max_tokens' => 16000, 'temperature' => 0,
        'tools' => [$tool], 'tool_choice' => ['type' => 'tool', 'name' => 'submit_transcription'],
        'feature' => 'score-import', 'user_id' => (int)$userId,
    ]);
    $j = $r['tool_uses'][0]['input'] ?? null;
    file_put_contents($dir . '/ai-answer.txt', json_encode($j, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) ?: (string)($r['text'] ?? ''));
    if (!is_array($j)) throw new RuntimeException('AI gave no transcription');
    return $j;
}
