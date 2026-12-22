<?php
/**
 * api/archive-import-helpers.php — Pure Helper für den Archiv-Bulk-Import.
 *
 * Self-contained (KEIN Router, KEINE Ausgabe). Funktionen mit Prefix `ai`.
 *
 * Enthält: PDF-Rendering, JSON-Extraktion aus Claude-Antworten, Opus-/Komponist-
 * Parsing, Titel-Normalisierung + Dedup-Heuristik, Tune-Matching.
 */

// Rubrik-/Dateityp-Konstanten (siehe Category/FileTypes-Tabelle)
const AI_CAT_CHOIR    = 1;   // Choir / Chor
const AI_CAT_ORGAN    = 2;   // Organ / Orgel
const AI_CAT_ORGAN_4HF = 12; // Organ (4 Hands & Feet) — Orgel zu vier Händen/Füßen (Anzeige: Unterrubrik von Orgel)
const AI_CAT_HYMNTUNE = 4;   // HymnTune
const AI_FILETYPE_SCORE = 6; // Full Score (Default)
const AI_FILETYPE_RECORDING = 12; // Recording (Audio)
/**
 * Ab dieser Groesse wird beim Upload verkleinert (aiShrinkTemp in archive-import.php).
 * Steht BEWUSST hier: archive-import.php ist ein Router, der den Hintergrund-Job startet und den
 * Durchlauf vorher beendet — ein `const` weiter unten in der Datei wird dann nie ausgefuehrt und
 * ist im Job undefiniert (Fehler „Undefined constant", 18.09.2026). Diese Datei laeuft immer ganz durch.
 */
const AI_SHRINK_MIN_BYTES = 8 * 1024 * 1024;

require_once __DIR__ . '/pdf-pages-lib.php';   // pdfPageCount (reine Funktionen, keine Ausgabe)

// ─────────────── PDF-Rendering ───────────────

/** Seitenanzahl einer PDF (pdfinfo, sonst GS-Probe). */
function aiCountPdfPages(string $path): int {
    $out = [];
    exec('pdfinfo ' . escapeshellarg($path) . ' 2>/dev/null', $out);
    foreach ($out as $line) {
        if (preg_match('/^Pages:\s*(\d+)/i', $line, $m)) return max(1, (int)$m[1]);
    }
    // pdfinfo fehlt auf dem Server → Ghostscript fragt den Seitenbaum direkt ab (Millisekunden,
    // ohne Obergrenze; pdfPageCount in api/pdf-pages-lib.php). Die Render-Probe
    // darunter bleibt nur als letzter Ausweg — sie war bei 80 Seiten gedeckelt, und eine 88-seitige
    // Datei galt dann als 80-seitig: Drehen/Seiten loeschen verweigerten wegen „Seitenzahl passt
    // nicht" (18.09.2026).
    $n = pdfPageCount($path);
    if ($n > 0) return $n;
    for ($i = 1; $i <= 80; $i++) {
        $tmp = tempnam('/tmp', 'pc_') . '.jpg';
        exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -r36 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>/dev/null',
            $i, $i, escapeshellarg($tmp), escapeshellarg($path)), $d, $code);
        $ok = ($code === 0 && file_exists($tmp) && filesize($tmp) > 50);
        @unlink($tmp);
        if (!$ok) return max(1, $i - 1);
    }
    return 80;
}

/**
 * Rendert eine PDF-Seite (1-basiert) als base64-JPEG. Bypasst Imagicks PDF-Delegate
 * (open_basedir) via Ghostscript, skaliert anschließend auf $maxDim (längste Kante).
 */
function aiRenderPage(string $pdfPath, int $page, int $maxDim = 1000, int $quality = 80): ?string {
    $tmp = tempnam('/tmp', 'ai_') . '.jpg';
    exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -dJPEGQ=%d -r150 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>/dev/null',
        $quality, $page, $page, escapeshellarg($tmp), escapeshellarg($pdfPath)), $d, $code);
    if ($code !== 0 || !file_exists($tmp) || filesize($tmp) < 100) { @unlink($tmp); return null; }
    try {
        $im = new Imagick($tmp);
        if (max($im->getImageWidth(), $im->getImageHeight()) > $maxDim) {
            $im->resizeImage($im->getImageWidth() >= $im->getImageHeight() ? $maxDim : 0,
                             $im->getImageHeight() > $im->getImageWidth() ? $maxDim : 0,
                             Imagick::FILTER_LANCZOS, 1);
        }
        $im->setImageCompressionQuality($quality);
        $b64 = base64_encode($im->getImageBlob());
        $im->clear(); $im->destroy();
        @unlink($tmp);
        return $b64;
    } catch (Throwable $e) { @unlink($tmp); return null; }
}

/** base64-Bild auf Thumbnail-Größe verkleinern (für Tabelle/Transfer). */
function aiThumb(string $b64, int $maxW = 450, int $quality = 72): string {
    try {
        $im = new Imagick();
        $im->readImageBlob(base64_decode($b64));
        if ($im->getImageWidth() > $maxW) $im->resizeImage($maxW, 0, Imagick::FILTER_LANCZOS, 1);
        $im->setImageCompressionQuality($quality);
        $r = base64_encode($im->getImageBlob());
        $im->clear(); $im->destroy();
        return $r;
    } catch (Throwable $e) { return $b64; }
}

// ─────────────── JSON-Extraktion (Claude liefert nie sauberes JSON) ───────────────

/**
 * Gerade Anführungszeichen MITTEN in einem JSON-Wert reparieren. Die KI setzt bei Titeln mit Zitat
 * gern ein typografisches öffnendes und ein GERADES schließendes Zeichen: „Toccata on „Christ the
 * Lord Is Risen Today"" — das gerade " beendet den Wert zu früh, die ganze Antwort ist ungültig und
 * Titel/Komponist kamen leer an (18.09.2026, DOC_20260828154139.pdf).
 * Regel: Innerhalb eines Strings zählt " nur als Ende, wenn danach (nach Leerraum) , } ] oder :
 * folgt oder der Text endet. Sonst wird es zum typografischen Schlusszeichen “.
 */
function aiRepairJsonQuotes(string $s): string {
    $out = ''; $inStr = false; $esc = false; $n = strlen($s);
    for ($i = 0; $i < $n; $i++) {
        $c = $s[$i];
        if (!$inStr) { if ($c === '"') $inStr = true; $out .= $c; continue; }
        if ($esc) { $esc = false; $out .= $c; continue; }
        if ($c === '\\') { $esc = true; $out .= $c; continue; }
        if ($c === '"') {
            $j = $i + 1;
            while ($j < $n && ctype_space($s[$j])) $j++;
            if ($j >= $n || strpos(',}]:', $s[$j]) !== false) { $inStr = false; $out .= $c; }
            else { $out .= '“'; }
            continue;
        }
        $out .= $c;
    }
    return $out;
}

/**
 * Anführungszeichen aus einem Titel entfernen — Nutzerwunsch 18.09.2026: Anführungszeichen jeder Art
 * sollen im Titel nie ankommen. Raus: " „ “ ” ‟ « » ‹ › << >> ‚ ‘ sowie ' und ’, wenn sie als
 * Anführungszeichen stehen.
 * Bleiben: echte Apostrophe — zwischen zwei Buchstaben („God’s", „Man's", „O’er") und vor den
 * üblichen Verkürzungen am Wortanfang („’Tis", „’Twas", „’Neath" …).
 */
function aiStripQuotes(string $t): string {
    $t = str_replace(['<<', '>>', '"', '„', '“', '”', '‟', '«', '»', '‹', '›', '‚', '‘'], '', $t);
    $elision = '(?:tis|twas|twere|twill|twould|neath|mid|midst|mongst|round|gainst|tween|twixt|til|till|cause|em|n|er)\b';
    // Apostrophe vorübergehend schützen — gerades ' als \x01, typografisches ’ als \x02, damit die
    // Schreibweise des Titels erhalten bleibt („Man's" bleibt „Man's").
    $protect = fn($m) => $m[0] === "'" ? "\x01" : "\x02";
    // zwischen zwei Buchstaben = Apostroph
    $t = preg_replace_callback("/(?<=\p{L})['’](?=\p{L})/u", $protect, $t);
    // am Wortanfang vor einer Verkürzung = Apostroph
    $t = preg_replace_callback("/(?<![\p{L}\p{N}])['’](?=$elision)/iu", $protect, $t);
    // alles übrige ' ’ ist ein Anführungszeichen
    $t = str_replace(["'", '’'], '', $t);
    $t = str_replace(["\x01", "\x02"], ["'", '’'], $t);
    return trim(preg_replace('/\s+/u', ' ', $t));
}

function aiExtractJson(string $txt): ?array {
    $txt = trim($txt);
    if ($txt === '') return null;
    $t = preg_replace('/^```(json)?\s*|\s*```$/mi', '', $txt);
    $d = json_decode($t, true);
    if (is_array($d)) return $d;
    // Stray-Anführungszeichen im Wert (siehe aiRepairJsonQuotes) — vor der Klammer-Suche, die sich
    // an genau diesen Zeichen sonst ebenfalls verzählt.
    $a = strpos($t, '{'); $b = strrpos($t, '}');
    if ($a !== false && $b !== false && $b > $a) {
        $d = json_decode(aiRepairJsonQuotes(substr($t, $a, $b - $a + 1)), true);
        if (is_array($d)) return $d;
    }
    $start = strpos($t, '{');
    if ($start !== false) {
        $depth = 0; $inStr = false; $esc = false; $cand = '';
        for ($i = $start, $n = strlen($t); $i < $n; $i++) {
            $c = $t[$i];
            if ($inStr) {
                if ($esc) { $esc = false; }
                elseif ($c === '\\') { $esc = true; }
                elseif ($c === '"') { $inStr = false; }
                continue;
            }
            if ($c === '"') { $inStr = true; }
            elseif ($c === '{') { $depth++; }
            elseif ($c === '}') { $depth--; if ($depth === 0) { $cand = substr($t, $start, $i - $start + 1); break; } }
        }
        if ($cand !== '') {
            $d = json_decode($cand, true);
            if (is_array($d)) return $d;
            $norm = strtr($cand, ['“' => '"', '”' => '"', '„' => '"', '‟' => '"', '’' => "'", '‘' => "'"]);
            $d = json_decode($norm, true);
            if (is_array($d)) return $d;
        }
    }
    return null;
}

/** Rettet einzelne flache {…}-Objekte aus (abgeschnittenem) JSON (für Listen/TOC). */
function aiSalvageFlatObjects(string $txt): array {
    if ($txt === '') return [];
    $t = strtr($txt, ['“' => '"', '”' => '"', '„' => '"', '‟' => '"', '’' => "'", '‘' => "'"]);
    if (!preg_match_all('/\{[^{}]*\}/s', $t, $m)) return [];
    $out = [];
    foreach ($m[0] as $chunk) { $d = json_decode($chunk, true); if (is_array($d)) $out[] = $d; }
    return $out;
}

// ─────────────── Opus / Komponist / Titel ───────────────

/**
 * Titel + Opus aus KI-Antwort oder Formular: Opus im Standard und NIE im Titel (api/opus-lib.php —
 * dieselbe Regel wie db-proxy und src/core/opus.js). → [$title, $opus] ($opus '' wenn keins).
 */
function aiTitleOpus(string $title, string $opus): array {
    require_once __DIR__ . '/opus-lib.php';
    if (strtolower(trim($opus)) === 'null') $opus = '';
    $sp = opusSplitTitle($title);
    return [trim($sp['title']), opusMerge($opus, $sp['opus'])];
}

function aiExtractOpus(string $text): string {
    if (preg_match('/\b(BuxWV|BWV|HWV|TWV|WoO|KV|RV|Hob|MWV|SWV|FbWV|Op|Opus)\b\.?\s*([0-9]+[a-z]?(?:[\/.][0-9]+[a-z]?)*)/i', $text, $m)) {
        $low = mb_strtolower($m[1]);
        $canon = ['buxwv'=>'BuxWV','bwv'=>'BWV','hwv'=>'HWV','twv'=>'TWV','woo'=>'WoO','kv'=>'KV','rv'=>'RV','hob'=>'Hob.','mwv'=>'MWV','swv'=>'SWV','fbwv'=>'FbWV'];
        $pfx = ($low === 'op' || $low === 'opus') ? 'Op.' : ($canon[$low] ?? $m[1]);
        return $pfx . ' ' . $m[2];
    }
    return '';
}

/** "Lastname, Firstname (Jahre)" → [first, last]. */
function aiParseComposer(string $s): array {
    $s = trim($s);
    if ($s === '') return ['', ''];
    $s = trim(preg_replace('/\s*\([^)]*\)\s*/u', ' ', $s));
    $parts = preg_split('/\s*[\x{201A},]\s*/u', $s, 2);
    if (count($parts) === 2 && trim($parts[1]) !== '') return [trim($parts[1]), trim($parts[0])];
    return ['', $s];
}

/** "Bach, J.S.; Reger, Max" → [['J.S.','Bach'], ['Max','Reger']]. */
function aiParseComposers(string $s): array {
    $s = trim($s);
    if ($s === '') return [];
    $out = [];
    foreach (preg_split('/\s*;\s*/u', $s) as $part) {
        if (trim($part) === '') continue;
        $out[] = aiParseComposer($part);
    }
    return $out;
}

/** "Unbekannt"/"Unknown"/"n/a" → '' (keinen Fake-Komponisten anlegen). */
function aiCleanComposer(string $c): string {
    $c = trim($c);
    if ($c === '') return '';
    $low = mb_strtolower($c);
    if (in_array($low, ['unbekannt','unknown','n/a','na','none','kein','keiner','anonymous','anonym','-','?'], true)) return '';
    return $c;
}

function aiIsJunkTitle(string $t): bool {
    $t = mb_strtolower(trim($t));
    if ($t === '') return true;
    return (bool)preg_match('/unbenannt|untitled|unnamed|namenlos|no\s*title|^projekt\s*\d/u', $t);
}

/** Dateiname → brauchbarer Titel-Fallback. */
function aiTitleFromFilename(string $name): string {
    $t = preg_replace('/\.[a-z0-9]{2,4}$/i', '', trim($name));
    $t = preg_replace('/\s*[-–]\s*\d{1,3}\s*$/u', '', $t);
    $t = preg_replace('/\s*\(\d{1,3}\)\s*$/u', '', $t);
    $t = preg_replace('/^\s*\d{1,3}[\.\)\s-]+/u', '', $t);
    return trim(preg_replace('/\s+/u', ' ', $t));
}

/** Opus-Angabe auf einen Vergleichsschlüssel reduzieren ("Op. 65 Nr. 1" → "op65nr1", "BWV 565" → "bwv565"). */
function aiOpusKey(string $opus): string {
    $o = mb_strtolower(trim($opus));
    if ($o === '') return '';
    $o = preg_replace('/[^a-z0-9]+/', '', $o);
    // Eine reine Nummer ohne Werkverzeichnis-Kürzel ist zu unspezifisch für Dedup.
    return preg_match('/[a-z]/', (string)$o) ? (string)$o : '';
}

/** Titel für Ähnlichkeitsvergleich normalisieren (klein, ohne Opus/Sonderzeichen). */
function aiNormTitle(string $s): string {
    $s = mb_strtolower(trim($s));
    $s = preg_replace('/\b(bwv|buxwv|op|hwv|kv|wq|no|nr)\.?\s*\d+\w*/u', ' ', $s);
    $s = preg_replace('/[^a-z0-9äöüß]+/u', ' ', $s);
    return trim((string)preg_replace('/\s+/', ' ', $s));
}

/**
 * Band-/Heft-/Teil-/Set-/Nummern-Angaben eines Titels: [Gruppe => „2,5"]. Roemische Zahlen werden
 * umgerechnet („Volume V" = „Vol. 5", „Band I" = „Band 1"). Gruppen: vol (Volume/Vol/Band/Bd/Tome),
 * book (Book/Heft/Livre/Cahier), part (Part/Teil), set (Set/Series), no (No./Nr./Number).
 */
function aiVolumeKeys(string $title): array {
    $groups = [
        'volume' => 'vol', 'vol' => 'vol', 'band' => 'vol', 'bd' => 'vol', 'tome' => 'vol', 'tomo' => 'vol',
        'book' => 'book', 'bk' => 'book', 'heft' => 'book', 'livre' => 'book', 'cahier' => 'book',
        'part' => 'part', 'pt' => 'part', 'teil' => 'part',
        'set' => 'set', 'series' => 'set', 'serie' => 'set',
        'no' => 'no', 'nr' => 'no', 'number' => 'no',
    ];
    $roman = ['i' => 1, 'v' => 5, 'x' => 10];
    $out = [];
    if (!preg_match_all('/\b(volume|vol|band|bd|tome|tomo|book|bk|heft|livre|cahier|part|pt|teil|set|series|serie|number|no|nr)\.?\s*(\d+|[ivx]+)\b/iu', $title, $m, PREG_SET_ORDER)) return [];
    foreach ($m as $hit) {
        $g = $groups[mb_strtolower($hit[1])];
        $tok = mb_strtolower($hit[2]);
        if (ctype_digit($tok)) {
            $n = (int)$tok;
        } else {
            $n = 0;
            for ($i = 0, $len = strlen($tok); $i < $len; $i++) {
                $v = $roman[$tok[$i]];
                $n += ($i + 1 < $len && $roman[$tok[$i + 1]] > $v) ? -$v : $v;
            }
        }
        if ($n > 0) $out[$g][] = $n;
    }
    foreach ($out as $g => $nums) { $nums = array_unique($nums); sort($nums); $out[$g] = implode(',', $nums); }
    return $out;
}

/**
 * Anderer Band derselben Reihe? True, sobald beide Titel dieselbe Angabe tragen (z. B. beide „Volume")
 * und die Nummern verschieden sind — „… Volume V" und „… Volume VI" sind zwei Baende, kein Duplikat,
 * auch wenn der eine Titel im anderen steckt oder die Opus-Nummer (Op. 65, Heft 1 / Heft 2) gleich ist.
 */
function aiVolumeConflict(array $a, array $b): bool {
    foreach ($a as $g => $v) if (isset($b[$g]) && $b[$g] !== $v) return true;
    return false;
}

/**
 * Anderer Sonntag / anderes Fest / andere Nummer → nie ein Duplikat. Psalmen, Akklamationen und
 * Proprien heissen oft gleich bis auf den Sonntag („24th Sunday in Ordinary Time — A" vs. „28th …").
 * Erst die Anlass-Erkennung aus dem Titel (occasionFromTitle: Anlass + Lesejahr, falls vorhanden),
 * sonst die Zahlen im Titel: tragen beide Zahlen und sind sie verschieden, sind es zwei Werke.
 */
function aiOccasionConflict(string $a, string $b): bool {
    if (!function_exists('occasionFromTitle') && is_file(__DIR__ . '/occasion-helper.php')) require_once __DIR__ . '/occasion-helper.php';
    if (function_exists('occasionFromTitle')) {
        $oa = occasionFromTitle($a);
        $ob = occasionFromTitle($b);
        if ($oa && $ob) {
            if ($oa[0] !== $ob[0]) return true;
            if (!empty($oa[1]) && !empty($ob[1]) && strtoupper((string)$oa[1]) !== strtoupper((string)$ob[1])) return true;
        }
    }
    $nums = function (string $t): array {
        preg_match_all('/\d+/', $t, $m);
        $n = array_values(array_unique(array_map('intval', $m[0])));
        sort($n);
        return $n;
    };
    $na = $nums($a);
    $nb = $nums($b);
    return $na && $nb && $na !== $nb;
}

// ─────────────── Tune-Matching ───────────────

function aiLoadTunes(PDO $pdo): array {
    static $cache = null;
    if ($cache !== null) return $cache;
    $cache = [];
    foreach ($pdo->query("SELECT id, Tune FROM Tunes WHERE Tune IS NOT NULL AND Tune <> ''") as $r) {
        $cache[] = ['id' => (int)$r['id'], 'name' => $r['Tune']];
    }
    return $cache;
}

function aiTextTokens(string $s): string {
    return ' ' . trim(preg_replace('/\s+/', ' ', mb_strtolower(preg_replace('/[^\p{L}\p{N}]+/u', ' ', $s)))) . ' ';
}

/** Bekannten Hymn-Tune im Titel/Dateinamen suchen (längster Treffer, min 4 Zeichen). */
function aiMatchTune(string $title, string $filename, array $tunes): ?array {
    $hay = aiTextTokens($title . ' ' . $filename);
    $best = null; $bestLen = 0;
    foreach ($tunes as $t) {
        $n = trim(aiTextTokens($t['name']));
        if (mb_strlen(str_replace(' ', '', $n)) < 4) continue;
        if (str_contains($hay, ' ' . $n . ' ')) {
            $len = mb_strlen($n);
            if ($len > $bestLen) { $best = $t; $bestLen = $len; }
        }
    }
    return $best;
}

// ─────────────── Dedup ───────────────

/**
 * Sucht vorhandene Werke mit ähnlichem Titel (+ optional Komponist-Nachname) für die
 * Doppeleintrag-Warnung. Liefert bis zu $limit Treffer inkl. vorhandener Dateien
 * (Name, Typ, Vorschau-URL über score-thumb.php).
 */
function aiFindDuplicates(PDO $pdo, string $title, string $composer, int $limit = 6, string $opus = '', int $categoryId = 0): array {
    $title = trim($title);
    if ($title === '') return [];
    [, $last] = aiParseComposer($composer);

    $sql = "SELECT w.id, w.Title, w.Opus,
                   TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer,
                   w.CategoryID
            FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
            WHERE w.ParentWorkID IS NULL";
    $params = [];
    // Duplikat-Verdacht NUR innerhalb derselben Kategorie: gleicher Titel in anderer
    // Rubrik (z.B. Orgel vs. Chor) ist kein Duplikat. categoryId 0/unbekannt → kein Filter.
    if ($categoryId > 0) { $sql .= " AND w.CategoryID = ?"; $params[] = $categoryId; }
    if ($last !== '') { $sql .= " AND c.LastName = ? LIMIT 1500"; $params[] = $last; }
    else              { $sql .= " LIMIT 8000"; }
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);

    // Opus-Dedup (v.a. Orgelwerke): existiert beim selben Komponisten dieselbe Opus-/Werkverzeichnis-
    // Nummer, ist es mit hoher Sicherheit dasselbe Werk — auch bei abweichender Titel-Schreibweise.
    $opusKey = ($last !== '') ? aiOpusKey($opus !== '' ? $opus : aiExtractOpus($title)) : '';

    $normTitle = aiNormTitle($title);
    if ($normTitle === '' && $opusKey === '') return [];
    $matches = [];
    foreach ($stmt as $r) {
        if (aiOccasionConflict($title, (string)$r['Title'])) continue;   // anderer Sonntag / andere Nummer
        $opusHit = $opusKey !== '' && aiOpusKey((string)$r['Opus']) === $opusKey;
        $nt = aiNormTitle((string)$r['Title']);
        $titleHit = false;
        if ($nt !== '' && $normTitle !== '') {
            $titleHit = $nt === $normTitle
                || (mb_strlen($normTitle) >= 4 && (str_contains($nt, $normTitle) || str_contains($normTitle, $nt)));
            if (!$titleHit) { similar_text($nt, $normTitle, $pct); $titleHit = $pct >= 88; }
        }
        if ($opusHit || $titleHit) {
            $matches[] = ['id' => (int)$r['id'], 'title' => $r['Title'], 'opus' => $r['Opus'],
                          'composer' => $r['composer'], 'categoryId' => (int)$r['CategoryID'],
                          'opusMatch' => $opusHit && !$titleHit];
            if (count($matches) >= $limit) break;
        }
    }
    if ($matches) {
        // Opus-Treffer zuerst (stärkstes Signal).
        usort($matches, fn($a, $b) => ($b['opusMatch'] ? 1 : 0) <=> ($a['opusMatch'] ? 1 : 0));
        aiAttachFiles($pdo, $matches);
    }
    return $matches;
}

/** Hängt an jedes Match die vorhandenen Dateien (Name/Typ/Vorschau-Thumb). */
function aiAttachFiles(PDO $pdo, array &$matches): void {
    $fstmt = $pdo->prepare("SELECT f.id, f.FileName, f.FilePath, f.storage, f.drive_file_id, ft.Type AS type_name
                            FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes
                            WHERE f.WorksID = ? ORDER BY f.id");
    foreach ($matches as &$m) {
        $fstmt->execute([$m['id']]);
        $wid = $m['id'];
        $m['files'] = array_map(function ($f) use ($wid) {
            $thumb = '';
            if (($f['storage'] ?? '') === 'drive' && !empty($f['drive_file_id'])) {
                $thumb = '/api/score-thumb.php?drive=' . rawurlencode((string)$f['drive_file_id']);
            } elseif (!empty($f['FilePath'])) {
                $thumb = '/api/score-thumb.php?worksId=' . $wid . '&file=' . rawurlencode(basename((string)$f['FilePath']));
            }
            return ['id' => (int)$f['id'], 'name' => $f['FileName'], 'type' => $f['type_name'] ?? '', 'thumb' => $thumb];
        }, $fstmt->fetchAll(PDO::FETCH_ASSOC));
    }
    unset($m);
}

/**
 * Exakter Duplikat-Treffer über SHA-1 (für re-importierte identische Dateien).
 * Greift nur, wenn das Werk eine Datei mit passendem Hash hat (neu importierte Files
 * tragen Sha1; Altbestand evtl. nicht → fällt auf aiFindDuplicates zurück).
 * @return ?array Match-Werk inkl. files, oder null
 */
function aiFindBySha1(PDO $pdo, string $sha1): ?array {
    if ($sha1 === '') return null;
    $stmt = $pdo->prepare(
        "SELECT w.id, w.Title, w.Opus, w.CategoryID,
                TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer
         FROM Files f
         JOIN Works w ON w.id = f.WorksID
         LEFT JOIN Composer c ON c.id = w.ComposerID
         WHERE f.Sha1 = ? LIMIT 1");
    $stmt->execute([$sha1]);
    $r = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$r) return null;
    $m = [['id' => (int)$r['id'], 'title' => $r['Title'], 'opus' => $r['Opus'],
           'composer' => $r['composer'], 'categoryId' => (int)$r['CategoryID']]];
    aiAttachFiles($pdo, $m);
    return $m[0];
}

// ─────────────── Lookups ───────────────

function aiLookups(PDO $pdo): array {
    require_once __DIR__ . '/ai-credentials.php';
    $tunes = [];
    foreach ($pdo->query("SELECT id, Tune FROM Tunes WHERE Tune <> '' ORDER BY Tune") as $r) {
        $tunes[] = ['id' => (int)$r['id'], 'name' => $r['Tune']];
    }
    $hymns = [];
    foreach ($pdo->query("SELECT DISTINCT w.Title AS title, t.Tune AS tune
                          FROM Works w JOIN Tunes t ON t.id = w.TunesID
                          WHERE w.CategoryID = " . AI_CAT_HYMNTUNE . " AND w.TunesID IS NOT NULL AND w.Title <> ''
                          ORDER BY w.Title") as $r) {
        $hymns[] = ['title' => $r['title'], 'tune' => $r['tune']];
    }
    $composers = [];
    foreach ($pdo->query("SELECT LastName, FirstName FROM Composer WHERE LastName IS NOT NULL AND LastName <> '' ORDER BY LastName, FirstName") as $r) {
        $last = trim((string)$r['LastName']); $first = trim((string)($r['FirstName'] ?? ''));
        $composers[] = $first !== '' ? "$last, $first" : $last;
    }
    $categories = [];
    foreach ($pdo->query("SELECT id, Category, Icon FROM Category WHERE Category IS NOT NULL AND Category <> '' ORDER BY id") as $r) {
        $categories[] = ['id' => (int)$r['id'], 'name' => trim((($r['Icon'] ?? '') ? $r['Icon'] . ' ' : '') . $r['Category'])];
    }
    $fileTypes = [];
    foreach ($pdo->query("SELECT id, Type FROM FileTypes WHERE Type IS NOT NULL AND Type <> '' ORDER BY Type") as $r) {
        $fileTypes[] = ['id' => (int)$r['id'], 'name' => $r['Type']];
    }
    // Besetzungen: vorhandene Distinct-Werte (kontrolliertes Vokabular, häufigste zuerst) für ein Dropdown
    $voicings = [];
    foreach ($pdo->query("SELECT Voicing, COUNT(*) n FROM Works WHERE Voicing IS NOT NULL AND Voicing <> '' GROUP BY Voicing ORDER BY n DESC LIMIT 60") as $r) {
        $voicings[] = $r['Voicing'];
    }
    return ['tunes' => $tunes, 'hymns' => $hymns, 'composers' => $composers,
            'categories' => $categories, 'file_types' => $fileTypes, 'voicings' => $voicings,
            'cat_choir' => AI_CAT_CHOIR, 'cat_hymntune' => AI_CAT_HYMNTUNE,
            'cat_organ' => AI_CAT_ORGAN, 'cat_organ_4hf' => AI_CAT_ORGAN_4HF,
            'default_filetype' => AI_FILETYPE_SCORE,
            'ai_available' => ai_provider() !== 'none'];   // ohne KI: Upload ohne Analyse, Felder von Hand
}

/** Validiert eine CategoryID gegen die Tabelle (0/ungültig → null). */
function aiResolveCategory(PDO $pdo, $raw): ?int {
    $id = (int)$raw;
    if ($id <= 0) return null;
    static $valid = null;
    if ($valid === null) { $valid = []; foreach ($pdo->query("SELECT id FROM Category") as $r) $valid[(int)$r['id']] = true; }
    return isset($valid[$id]) ? $id : null;
}

/** Validiert einen FileTypes-Wert (Fallback = Full Score). */
function aiResolveFileType(PDO $pdo, $raw, int $categoryId = 0): int {
    $fallback = aiDefaultFileType($pdo, $categoryId);
    $id = (int)$raw;
    if ($id <= 0) return $fallback;
    static $valid = null;
    if ($valid === null) { $valid = []; foreach ($pdo->query("SELECT id FROM FileTypes") as $r) $valid[(int)$r['id']] = true; }
    return isset($valid[$id]) ? $id : $fallback;
}

/**
 * Standard-Dateityp nach Rubrik: Chor → „Octavo", HymnTune → „Melody", sonst Full Score.
 * Per Typ-Name gesucht (die IDs koennen je Instanz abweichen); fehlt der Typ → Full Score.
 */
function aiDefaultFileType(PDO $pdo, int $categoryId): int {
    if ($categoryId <= 0) return AI_FILETYPE_SCORE;
    static $byCat = [];
    if (isset($byCat[$categoryId])) return $byCat[$categoryId];
    $st = $pdo->prepare("SELECT LOWER(TRIM(Category)) FROM Category WHERE id = ? LIMIT 1");
    $st->execute([$categoryId]);
    $want = ['choir' => ['octavo', 'chorsatz'], 'hymntune' => ['melody', 'melodie']][(string)$st->fetchColumn()] ?? [];
    $id = AI_FILETYPE_SCORE;
    if ($want) {
        $ft = $pdo->prepare("SELECT id FROM FileTypes WHERE LOWER(TRIM(Type)) IN (?, ?) LIMIT 1");
        $ft->execute($want);
        $id = (int)($ft->fetchColumn() ?: AI_FILETYPE_SCORE);
    }
    return $byCat[$categoryId] = $id;
}

// ─────────────── Werk-/Komponist-/Tune-Anlage (für Import) ───────────────

function aiFindOrCreateComposer(PDO $pdo, string $first, string $last): ?int {
    $full = trim($first . ' ' . $last);
    if ($full === '') return null;
    // Race-Schutz: parallele Bulk-Imports mit demselben NEUEN Komponisten würden sonst
    // beide den SELECT leer sehen und doppelt INSERTen (session_write_close hebt den
    // Session-Lock auf → Requests laufen wirklich gleichzeitig). Advisory-Lock je Name.
    return aiWithLock($pdo, 'composer_' . md5(mb_strtolower($full)), function () use ($pdo, $full, $first, $last) {
        $find = $pdo->prepare("SELECT id FROM Composer WHERE LOWER(TRIM(CONCAT(IFNULL(FirstName,''),' ',IFNULL(LastName,'')))) = LOWER(?) LIMIT 1");
        $find->execute([$full]);
        $id = $find->fetchColumn();
        if ($id) return (int)$id;
        $by = $_SESSION['user']['email'] ?? null;
        $pdo->prepare("INSERT INTO Composer (FirstName, LastName, created_at, created_by) VALUES (?, ?, NOW(), ?)")
            ->execute([$first, $last, $by]);
        return (int)$pdo->lastInsertId();
    });
}

/**
 * Sentinel-Komponist „Various Composers" für Sammelbände ohne einheitlichen Komponisten:
 * der Band selbst hat keinen einzelnen Komponisten — die echten Komponisten stehen pro
 * Stück an den Kind-Werken. Find-or-create (Advisory-Lock gegen parallele Doppel-Inserts).
 */
function aiVariousComposerId(PDO $pdo): int {
    return aiWithLock($pdo, 'composer_various', function () use ($pdo) {
        $find = $pdo->query("SELECT id FROM Composer WHERE LastName = 'Various Composers' AND (FirstName IS NULL OR FirstName = '') LIMIT 1");
        $id = $find->fetchColumn();
        if ($id) return (int)$id;
        $by = $_SESSION['user']['email'] ?? null;
        $pdo->prepare("INSERT INTO Composer (FirstName, LastName, created_at, created_by) VALUES ('', 'Various Composers', NOW(), ?)")
            ->execute([$by]);
        return (int)$pdo->lastInsertId();
    });
}

/**
 * Ist der Sammelband ein „Various Composers"-Band? Ja, sobald die angelegten Kind-Stücke
 * mehr als EINEN Komponisten haben. Grundlage sind die bereits aufgelösten ComposerIDs
 * (nicht die Namensstrings) — „Bach, J. S." und „Bach, Johann Sebastian" zeigen dann auf
 * dieselbe ID und gelten korrekt als ein Komponist. Stücke ohne Komponist (null) zählen nicht.
 */
function aiIsMixedComposerCollection(array $childComposerIds): bool {
    $ids = [];
    foreach ($childComposerIds as $id) {
        $id = (int)$id;
        if ($id > 0 && !in_array($id, $ids, true)) $ids[] = $id;
    }
    return count($ids) > 1;
}

/**
 * Führt $fn unter einem benannten MySQL-Advisory-Lock (GET_LOCK) aus — serialisiert
 * Find-or-Create über parallele Requests hinweg (per-Connection-Lock, in finally freigegeben).
 * Bei Lock-Timeout läuft $fn trotzdem (best effort statt Hängen).
 */
function aiWithLock(PDO $pdo, string $name, callable $fn) {
    $key = substr($name, 0, 64);
    try { $pdo->prepare("SELECT GET_LOCK(?, 10)")->execute([$key]); } catch (\Throwable $e) { /* best effort */ }
    try { return $fn(); }
    finally { try { $pdo->prepare("SELECT RELEASE_LOCK(?)")->execute([$key]); } catch (\Throwable $e) {} }
}

/** "Bach, J.S.; Reger, Max" → [primaryId, json([weitere ids]) | null]. */
function aiResolveComposers(PDO $pdo, string $s): array {
    $ids = [];
    foreach (aiParseComposers($s) as [$f, $l]) {
        $id = aiFindOrCreateComposer($pdo, $f, $l);
        if ($id && !in_array($id, $ids, true)) $ids[] = $id;
    }
    if (!$ids) return [null, null];
    $primary = array_shift($ids);
    return [$primary, $ids ? json_encode(array_values($ids)) : null];
}

function aiFindOrCreateTune(PDO $pdo, string $name): ?int {
    $name = trim($name);
    if ($name === '') return null;
    // Race-Schutz analog zum Komponisten (parallele Importe, gleicher neuer Tune).
    return aiWithLock($pdo, 'tune_' . md5(mb_strtolower($name)), function () use ($pdo, $name) {
        $find = $pdo->prepare("SELECT id FROM Tunes WHERE LOWER(TRIM(Tune)) = LOWER(?) LIMIT 1");
        $find->execute([$name]);
        $id = $find->fetchColumn();
        if ($id) return (int)$id;
        $by = $_SESSION['user']['email'] ?? null;
        $pdo->prepare("INSERT INTO Tunes (Tune, created_at, created_by) VALUES (?, NOW(), ?)")
            ->execute([mb_strtoupper($name), $by]);
        return (int)$pdo->lastInsertId();
    });
}

// ─────────────── Google Drive Archiv-Ordner ───────────────

/**
 * Wurzel des Drive-Archivs. GDRIVE_ARCHIVE_FOLDER_ID, sonst „Archiv"-Ordner
 * (find-or-create) — neben dem Import-Ordner bzw. im Drive-Root.
 */
function aiArchiveRoot(DriveClient $drive): ?string {
    static $root = null;
    if ($root !== null) return $root ?: null;
    $env = trim((string)($_ENV['GDRIVE_ARCHIVE_FOLDER_ID'] ?? ''));
    if ($env !== '') { $root = $env; return $root; }
    $importId = trim((string)($_ENV['GDRIVE_FOLDER_ID'] ?? ''));
    $parent = null;
    if ($importId !== '') {
        try { $meta = $drive->getMeta($importId); $parent = $meta['parents'][0] ?? null; }
        catch (\Throwable $e) { /* Root-Ebene */ }
    }
    $folder = $drive->findOrCreateFolder('Archiv', $parent);
    $root = $folder['id'] ?? '';
    return $root ?: null;
}

/**
 * Lädt eine lokale Datei in Archiv/{workId}/ auf Drive hoch (Dateiname „{Prefix} - {Titel}
 * ({workId}).pdf"). Liefert ['drive_id'=>…, 'name'=>…] oder wirft. Verwendet vom Import.
 */
function aiUploadToArchive(DriveClient $drive, string $localPath, int $workId, string $title, string $prefix = 'Full Score', string $ext = 'pdf', string $mime = 'application/pdf'): array {
    $rootId = aiArchiveRoot($drive);
    if (!$rootId) throw new RuntimeException('Drive archive folder not resolvable');
    $folder = $drive->findOrCreateFolder((string)$workId, $rootId);
    $folderId = $folder['id'] ?? null;
    if (!$folderId) throw new RuntimeException('Drive work folder not creatable');
    $safeTitle  = trim(preg_replace('#[/\\\\]+#', '-', $title)) ?: ('Work ' . $workId);
    $safePrefix = trim(preg_replace('#[/\\\\]+#', '-', $prefix)) ?: 'Full Score';
    $name = $safePrefix . ' - ' . $safeTitle . ' (' . $workId . ').' . $ext;
    $r = $drive->createFile($localPath, $name, $folderId, $mime);
    return ['drive_id' => $r['id'], 'name' => $name];
}

/** Legt eine Benachrichtigung (Glocke) für den aktuellen User an. Fehler nicht kritisch. */
function aiAddReminder(PDO $pdo, string $title, ?string $body = null, string $category = 'recording', ?string $link = null): void {
    $uid = (int)($_SESSION['user']['id'] ?? 0);
    if ($uid <= 0) return;
    try {
        $pdo->prepare("INSERT INTO Reminders (user_id, title, body, link, category, created_at) VALUES (?,?,?,?,?,NOW())")
            ->execute([$uid, $title, $body, $link, $category]);
    } catch (\Throwable $e) { error_log('[archive-import] reminder: ' . $e->getMessage()); }
}

/** Einfacher HTTP-GET (Text/HTML) mit Browser-UA. Leerer String bei Fehler. */
function aiHttpGet(string $url, int $timeout = 15): string {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 4,
        CURLOPT_TIMEOUT => $timeout, CURLOPT_CONNECTTIMEOUT => 6,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; ChurchArchive/1.0)',
    ]);
    $body = curl_exec($ch);
    $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ($http >= 200 && $http < 300 && is_string($body)) ? $body : '';
}

/** Lädt eine URL in eine lokale Datei. true bei Erfolg. */
function aiDownloadUrl(string $url, string $destPath, int $timeout = 60): bool {
    $fp = fopen($destPath, 'wb'); if (!$fp) return false;
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 4, CURLOPT_FILE => $fp,
        CURLOPT_TIMEOUT => $timeout, CURLOPT_CONNECTTIMEOUT => 6,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; ChurchArchive/1.0)',
    ]);
    $ok = curl_exec($ch);
    $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch); fclose($fp);
    if (!$ok || $http < 200 || $http >= 300 || filesize($destPath) < 10000) { @unlink($destPath); return false; }
    return true;
}

/**
 * Sucht für ein GIA-Chorstück die Demo-Aufnahme: Web-Suche → GIA-Produktseite → data-sample-audio.
 * STRENG verifiziert (nur „wenn wir sicher sind"): Produktseite auf giamusic.com/resource/,
 * Titel-Tokens UND Komponist-Nachname müssen auf der Seite vorkommen, Audio-URL muss existieren.
 * @return ?array ['audio'=>mp3-url, 'page'=>product-url]
 */
function aiFindGiaRecording(string $title, string $composer, string $lastName = ''): ?array {
    $title = trim($title);
    if ($title === '') return null;
    require_once __DIR__ . '/ai-tools.php';

    // Anonyme/traditionelle Stücke sind über den Komponisten nicht verifizierbar (GIA nennt
    // dort den Bearbeiter, nicht „Anonymous"). Dann nur über einen STRENGEN, langen Titel-Match.
    $lastName = trim($lastName);
    if ($lastName === '') { [, $lastName] = aiParseComposer($composer); $lastName = trim($lastName); }
    // „Vorname Nachname" ohne Komma → letztes Wort als Nachname für die Verifikation.
    if ($lastName !== '' && preg_match('/\s/', $lastName)) { $pp = preg_split('/\s+/', $lastName); $lastName = (string)end($pp); }
    $anon = $lastName === '' || in_array(mb_strtolower($lastName),
        ['anonymous', 'anonym', 'traditional', 'tradition', 'unknown', 'unbekannt', 'anon', 'trad'], true);

    $flatTitle = preg_replace('/[^a-z0-9]+/', '', mb_strtolower($title));
    // Ohne Komponist-Verifikation muss der Titel ausreichend distinktiv (lang) sein.
    if (mb_strlen($flatTitle) < ($anon ? 12 : 4)) return null;

    // Eindeutige Query: Publisher GIA + Titel + Autor. Die Suche dient NUR dem Auffinden der
    // richtigen GIA-Produktseite — verarbeitet/heruntergeladen wird AUSSCHLIESSLICH von GIA
    // (Filter unten). Domain-Restriktion der Suche bewusst NICHT, da sie die Produktseite verdrängt.
    $query = '"' . $title . '"' . ($composer !== '' ? ' ' . $composer : '') . ' GIA Publications';
    $res = AiTools::execute('web_search', ['query' => $query, 'limit' => 8]);
    foreach (($res['results'] ?? []) as $rr) {
        $url = (string)($rr['url'] ?? '');
        // NUR GIA-Produktseiten — externe Treffer (Sheetmusicplus, YouTube …) werden übersprungen.
        if (stripos($url, 'giamusic.com/resource/') === false) continue;
        $html = aiHttpGet($url);
        if ($html === '') continue;
        // Titel muss zum HAUPTPRODUKT der Seite gehören: im URL-Slug ODER im <title>.
        // (NICHT irgendwo im Body — sonst matchen „Ähnliche Produkte" die falsche Aufnahme.)
        $slug = preg_replace('/[^a-z0-9]+/', '', mb_strtolower($url));
        preg_match('/<title[^>]*>(.*?)<\/title>/is', $html, $tm);
        $flatPageTitle = preg_replace('/[^a-z0-9]+/', '', mb_strtolower(html_entity_decode($tm[1] ?? '')));
        if (!str_contains($slug, $flatTitle) && !str_contains($flatPageTitle, $flatTitle)) continue;
        if (!preg_match('/data-sample-audio="([^"]+\.mp3[^"]*)"/i', $html, $m)) continue;
        $audio = html_entity_decode($m[1]);
        // Audio MUSS von GIA stammen (eigene CDN cdn.v2.giamusic.com) — nie eine fremde Quelle laden.
        if (stripos($audio, 'giamusic.com') === false) continue;
        // Komponist (außer anonym) muss auf der Seite vorkommen → richtige Bearbeitung.
        if (!$anon && stripos($html, $lastName) === false) continue;
        return ['audio' => $audio, 'page' => $url];
    }
    return null;
}

// ─────────────── Werk-Datensätze beim Import (Felder, Completed, Stücke) ───────────────
// Seit 13.09.2026 (Phase 2 „Complete → Upload"): der Import legt Werke mit ALLEN Feldern an.
// Works.Completed ist der manuelle Haken „fertig" (seit 14.09.2026 wieder): wer ein Werk im
// Upload-Formular anlegt, hat es angeschaut → Completed = 1, auch mit bewusst leeren
// Pflichtfeldern. Die fehlenden Felder gehen nur als Hinweis (`missing`) an den Client. Reine DB-Funktionen (kein Drive),
// damit sie in einer Transaktion testbar sind (scripts/tests/test-archive-import-completed.php).

require_once __DIR__ . '/completion-rules-lib.php';

/** Spalten, die der Import an Works schreiben darf (Whitelist für aiInsertWork). */
const AI_WORK_COLUMNS = ['Title', 'Opus', 'Key', 'Voicing', 'Publisher', 'DigitalOnly', 'Archived', 'Preferred', 'Disliked',
    'OneAndDone', 'CategoryID', 'ComposerID', 'AdditionalComposers', 'TunesID', 'LanguageID', 'Difficulty', 'Duration',
    'RehearsalsNeeded', 'Instruments', 'AlleluiaRefrain', 'IsCollection', 'ParentWorkID', 'PageStart', 'PageEnd',
    'LicenseSource', 'LicenseNumber', 'CopyrightText', 'HymnalsID', 'Hymnal Number'];

/** Regel-Felder, die eine Kategorie ausblenden kann — ausgeblendete werden beim Import geleert. */
const AI_RULE_FIELDS = ['LanguageID', 'Voicing', 'Key', 'Difficulty', 'Duration', 'RehearsalsNeeded', 'Instruments', 'AlleluiaRefrain'];

/** Feld-Werte einer Stück-Zeile, die import_collection / promote_collection übernehmen. */
const AI_PIECE_EXTRA_FIELDS = ['Difficulty', 'Duration', 'Instruments', 'RehearsalsNeeded', 'LanguageID', 'Voicing', 'AlleluiaRefrain'];

/** Kategorien (id, Category) einmal je Request. */
function aiCategoryRows(PDO $pdo): array {
    static $cats = null;
    if ($cats === null) $cats = $pdo->query('SELECT id, Category FROM Category')->fetchAll(PDO::FETCH_ASSOC);
    return $cats;
}

/** Kategorie-ID per exaktem Namen (z. B. „Organ (Literature)") oder null. */
function aiCategoryIdByName(PDO $pdo, string $name): ?int {
    foreach (aiCategoryRows($pdo) as $c) {
        if (mb_strtolower(trim((string)$c['Category'])) === mb_strtolower(trim($name))) return (int)$c['id'];
    }
    return null;
}

/** Leer → null, sonst getrimmter String (max. 255 Zeichen). */
function aiStrOrNull($v): ?string {
    if ($v === null || is_array($v)) return null;
    $s = trim((string)$v);
    return $s === '' ? null : mb_substr($s, 0, 255);
}

/** Leer/ungültig → null, sonst Ganzzahl (>= $min). */
function aiIntOrNull($v, int $min = 1): ?int {
    if ($v === null || $v === '' || is_array($v) || is_bool($v)) return null;
    if (!is_numeric($v)) return null;
    $n = (int)$v;
    return $n >= $min ? $n : null;
}

/** 0/1 aus Checkbox-Werten (true, 1, '1', 'true', 'on'). */
function aiFlag($v): int {
    if (is_bool($v)) return $v ? 1 : 0;
    return in_array(strtolower(trim((string)$v)), ['1', 'true', 'on', 'yes'], true) ? 1 : 0;
}

/** Duration: Millisekunden (Zahl) oder Anzeige „m:ss" → Millisekunden; leer/0 → null. */
function aiDurationMs($v): ?int {
    if ($v === null || $v === '' || is_array($v)) return null;
    $s = trim((string)$v);
    if (str_contains($s, ':')) {
        [$m, $sec] = array_pad(explode(':', $s, 2), 2, '0');
        $ms = ((int)$m * 60 + (int)$sec) * 1000;
    } else {
        $ms = (int)$s;
    }
    return $ms > 0 ? $ms : null;
}

/** AdditionalComposers aus Array / JSON / Komma-Liste → JSON-Array ohne Hauptkomponist, oder null. */
function aiAdditionalComposersJson($raw, ?int $mainId): ?string {
    if (is_string($raw)) {
        $s = trim($raw);
        $list = str_starts_with($s, '[') ? (json_decode($s, true) ?: []) : ($s === '' ? [] : explode(',', $s));
    } else {
        $list = is_array($raw) ? $raw : [];
    }
    $ids = [];
    foreach ($list as $id) {
        $n = (int)$id;
        if ($n > 0 && $n !== (int)$mainId && !in_array($n, $ids, true)) $ids[] = $n;
    }
    return $ids ? json_encode($ids) : null;
}

/**
 * Werk-Felder aus der Import-Eingabe. Neues Format: $in['fields'] mit DB-Spaltennamen (so liefert
 * sie work-form.js getFields()), dazu Hinweise composerName / tuneName (KI-Name → beim Import
 * anlegen bzw. zuordnen). Das alte Format (title, composer, opus, key, voicing, publisher, tune,
 * digital, archived, favorite, categoryId) bleibt als Fallback lesbar.
 *
 * Ausgeblendete Regel-Felder der Kategorie werden geleert (sie wären im Formular unsichtbar).
 * @return array Spalte → Wert (nur AI_WORK_COLUMNS)
 */
function aiWorkFieldsFromInput(PDO $pdo, array $in): array {
    $f = is_array($in['fields'] ?? null) ? $in['fields'] : [];
    $get = function (string $col, array $legacy = []) use ($f, $in) {
        if (array_key_exists($col, $f)) return $f[$col];
        foreach ($legacy as $k) if (array_key_exists($k, $in)) return $in[$k];
        return null;
    };

    $title = trim((string)($get('Title', ['title']) ?? ''));
    [$title, $opus] = aiTitleOpus($title, trim((string)($get('Opus', ['opus']) ?? '')));

    // Komponist: ID aus dem Formular hat Vorrang; sonst KI-/Eingabe-Name (legt ggf. an).
    $composerId = aiIntOrNull($get('ComposerID', ['composer_id']));
    $addJson = null;
    if ($composerId === null) {
        $name = trim((string)($in['composerName'] ?? $in['composer'] ?? ''));
        if ($name !== '') [$composerId, $addJson] = aiResolveComposers($pdo, $name);
    }
    $addRaw = $get('AdditionalComposers');
    if ($addRaw !== null) {
        $extra = json_decode((string)(aiAdditionalComposersJson($addRaw, $composerId) ?? '[]'), true) ?: [];
        $fromName = json_decode((string)($addJson ?? '[]'), true) ?: [];
        $addJson = aiAdditionalComposersJson(array_merge($fromName, $extra), $composerId);
    }

    // Tune: ID hat Vorrang; sonst Name (find-or-create).
    $tuneId = aiIntOrNull($get('TunesID', ['tune_id']));
    if ($tuneId === null) {
        $tuneName = trim((string)($in['tuneName'] ?? $in['tune'] ?? ''));
        if ($tuneName !== '') $tuneId = aiFindOrCreateTune($pdo, $tuneName);
    }

    $row = [
        'Title'               => $title,
        'Opus'                => $opus !== '' ? mb_substr($opus, 0, 64) : null,
        'Key'                 => aiStrOrNull($get('Key', ['key'])),
        'Voicing'             => aiStrOrNull($get('Voicing', ['voicing'])),
        'Publisher'           => aiStrOrNull($get('Publisher', ['publisher'])),
        'DigitalOnly'         => aiFlag($get('DigitalOnly', ['digital'])),
        'Archived'            => aiFlag($get('Archived', ['archived'])),
        'Preferred'           => aiFlag($get('Preferred', ['favorite'])),
        'Disliked'            => aiFlag($get('Disliked', ['disliked'])),
        'OneAndDone'          => aiFlag($get('OneAndDone')),
        // Lizenz statt des früheren Häkchens „Report to OneLicense" (ältere Aufrufer senden es noch)
        'LicenseSource'       => aiStrOrNull($get('LicenseSource')) ?? (aiFlag($get('ReportOneLicense')) ? 'onelicense' : null),
        'LicenseNumber'       => aiStrOrNull($get('LicenseNumber')),
        'CopyrightText'       => ($c = trim((string)($get('CopyrightText') ?? ''))) === '' ? null : mb_substr($c, 0, 2000),
        'CategoryID'          => aiResolveCategory($pdo, $get('CategoryID', ['categoryId', 'category'])),
        'ComposerID'          => $composerId,
        'AdditionalComposers' => $addJson,
        'TunesID'             => $tuneId,
        'LanguageID'          => aiIntOrNull($get('LanguageID', ['languageId'])),
        'Difficulty'          => aiStrOrNull($get('Difficulty', ['difficulty'])),
        'Duration'            => aiDurationMs($get('Duration', ['duration'])),
        'RehearsalsNeeded'    => aiIntOrNull($get('RehearsalsNeeded', ['rehearsals']), 0),
        'Instruments'         => aiStrOrNull($get('Instruments', ['instruments'])),
        'AlleluiaRefrain'     => aiIntOrNull($get('AlleluiaRefrain')),
        // Gesangbuch + Nummer (HymnTune, Upload-Formular seit 08.10.2026)
        'HymnalsID'           => aiIntOrNull($get('HymnalsID')),
        'Hymnal Number'       => aiIntOrNull($get('Hymnal Number', ['HymnalNumber'])),
    ];
    // Favorit und „schlecht" schließen sich aus (wie in Complete): „schlecht" gewinnt.
    if ($row['Disliked']) $row['Preferred'] = 0;
    if (aiFlag($get('IsCollection', ['isCollection']))) $row['IsCollection'] = 1;
    return aiDropHiddenFields($pdo, $row);
}

/** Ausgeblendete Regel-Felder der Kategorie leeren (siehe CR_HIDDEN_BY_CATEGORY). */
function aiDropHiddenFields(PDO $pdo, array $row): array {
    $ctx = ['categories' => aiCategoryRows($pdo)];
    foreach (AI_RULE_FIELDS as $col) {
        if (array_key_exists($col, $row) && crIsHidden($row, $col, $ctx)) $row[$col] = null;
    }
    if (array_key_exists('OneAndDone', $row) && crIsHidden($row, 'OneAndDone', $ctx)) $row['OneAndDone'] = 0;
    return $row;
}

/**
 * Works-Zeile anlegen (Completed = 1: angelegt = angeschaut). `missing` = leere Pflichtfelder als Hinweis.
 * @return array {id, completed, missing[]}
 */
/**
 * Besetzung auf die englischen Begriffe der App bringen: die KI (und alte Daten) liefern oft
 * deutsch — „Einstimmig" → „Unison", „2-stimmig" → „SB" (Hausbrauch), „3 Stimmig" → „3-part", „unisono" → „Unison".
 * Alles andere (SATB, SSA, „SATB + organ" …) bleibt unverändert.
 */
/**
 * Liefert die KI eine Reihen-Ueberschrift als Titel („Communion Antiphons for Advent", „Psalms for
 * Lent"), den eigentlichen Stuecktitel aus dem Dateinamen holen — dort steht er bei den Proprien der
 * Pfarrei als 2. Abschnitt: „Advent 4 - Behold, A Virgin Shall Conceive - choral". null = nichts zu tun.
 */
function aiTitleFromSeriesHeader(string $title, string $fileName, bool $isCollection = false): ?string {
    if ($isCollection) return null;
    if (!preg_match('/^\s*(communion|entrance|offertory|introit)?\s*(antiphons?|psalms?|chants?|propers?)\s+(for|of)\b/i', $title)) return null;
    $base = trim(preg_replace('/\.pdf$/i', '', basename($fileName)));
    $parts = array_values(array_filter(array_map('trim', preg_split('/\s+[-–—]\s*|\s*[-–—]\s+/u', $base)), 'strlen'));
    if (count($parts) < 2) return null;
    $cand = $parts[1];
    // „Lent 3 A RCIA - …": ein reiner Lesejahr-/Zusatzabschnitt ist kein Titel
    if (preg_match('/^([ABC]|\d+|RCIA|choral|score|upward|melody|organ|piano)$/i', $cand)) $cand = $parts[2] ?? '';
    $clean = static function (string $c): string {
        $c = trim(preg_replace('/\s*\(\d+\)$/', '', $c));
        // angehaengte Fassungs-/Quellen-Kennungen: „Tender Mercy-OLQA-Choral" → „Tender Mercy"
        do {
            $prev = $c;
            $c = trim(preg_replace('/[\s-]+(olqa|kerry|choral( only)?|score|upward|melody|organ|piano|assembly|lead|flute|oboe|complete|refrain\b.*|\d{4}|\d)$/i', '', $c));
        } while ($c !== $prev && $c !== '');
        return $c;
    };
    // „Ash Wed - Psalm 51 - Be Merciful" → „Psalm 51: Be Merciful"
    if (preg_match('/^psalm\s*\d+$/i', $cand)) {
        $rest = isset($parts[2]) ? $clean($parts[2]) : '';
        return $rest !== '' ? $cand . ': ' . $rest : $cand;
    }
    $cand = $clean($cand);
    return mb_strlen($cand) >= 3 ? $cand : null;
}

/**
 * Tonart → Speicherformat der Works.Key-Auswahl (src/core/archive-helpers.js): „Eb-Major", „d-minor".
 * Versteht KI-/Freitext wie „E flat major", „G minor", „F#m", „D-Dur", „es-Moll". Sonst null.
 */
function aiNormalizeKey(?string $k): ?string {
    $t = trim((string)$k);
    if ($t === '' || strtolower($t) === 'null') return null;
    $t = str_replace(['♭', '♯'], ['b', '#'], $t);
    $t = preg_replace('/\s*-?\s*flat\b/i', 'b', $t);
    $t = preg_replace('/\s*-?\s*sharp\b/i', '#', $t);
    if (!preg_match('/^([A-Ha-h])\s*([#b]|is|es|s)?[\s-]*(major|minor|maj|min|dur|moll|m)?\b/iu', $t, $m)) return null;   // H = deutsches B
    $letter = strtoupper($m[1]);
    $acc = strtolower($m[2] ?? '');
    $acc = ['is' => '#', 'es' => 'b', 's' => 'b'][$acc] ?? $acc;          // deutsch: fis, es, as, b
    $mode = strtolower($m[3] ?? '');
    $minor = in_array($mode, ['minor', 'min', 'moll', 'm'], true) || ($mode === '' && ctype_lower($m[1]));
    if ($letter === 'H') $letter = 'B';
    // Deutsche Schreibweise: „B-dur"/„b-moll" meinen Bb — nur H ist das englische B
    elseif ($letter === 'B' && $acc === '' && in_array($mode, ['dur', 'moll'], true)) $acc = 'b';
    $root = $letter . $acc;
    // Enharmonik auf die Werte der Auswahl
    $root = $minor
        ? (['Db' => 'C#', 'Gb' => 'F#', 'Ab' => 'G#', 'D#' => 'D#', 'A#' => 'Bb'][$root] ?? $root)   // eb-Moll (6♭) bleibt
        : (['C#' => 'Db', 'G#' => 'Ab', 'D#' => 'Eb', 'A#' => 'Bb'][$root] ?? $root);                  // Gb-Dur (6♭) bleibt
    $key = $minor ? strtolower($root) . '-minor' : $root . '-Major';
    $allowed = ['C-Major', 'G-Major', 'D-Major', 'A-Major', 'E-Major', 'B-Major', 'F#-Major', 'Gb-Major', 'Db-Major', 'Ab-Major', 'Eb-Major', 'Bb-Major', 'F-Major',
                'a-minor', 'e-minor', 'b-minor', 'f#-minor', 'c#-minor', 'g#-minor', 'd#-minor', 'eb-minor', 'bb-minor', 'f-minor', 'c-minor', 'g-minor', 'd-minor'];
    return in_array($key, $allowed, true) ? $key : null;
}

/** Satz-Rolle eines Messvertonungs-Stuecks aus dem Titel (Spiegel von src/core/mass-parts.js). */
function aiGuessMassPart(string $title): ?string {
    $pat = [
        ['Lamb of God', '/lamb of god|agnus dei|lamm gottes/i'],
        ['Lenten Gospel Acclamation', '/lenten|lent\b|praise to you,? lord jesus|glory (and praise )?to you,? (o |lord )?(word of god|jesus christ)/i'],
        ['Gospel Acclamation', '/gospel acclamation|alleluia|halleluja/i'],
        ['General Intercessions', '/intercession|prayer of the faithful|f(ü|u)rbitte|kyrie.*litany/iu'],
        ['Memorial Acclamation A', '/memorial acclamation a\b|we proclaim your death/i'],
        ['Memorial Acclamation B', '/memorial acclamation b\b|when we eat this bread/i'],
        ['Memorial Acclamation C', '/memorial acclamation c\b|save us,? savio(u)?r/i'],
        ['Amen', '/doxology|great amen|\bamen\b/i'],
        ['Glory to God', '/gloria|glory to god|ehre sei gott/i'],
        ['Kyrie', '/kyrie|k(ý|y)rie|lord,? have mercy|penitential act|herr,? erbarme/iu'],
        ['Holy', '/sanctus|holy,? holy|^holy\b|heilig/i'],
    ];
    foreach ($pat as [$part, $re]) if (preg_match($re, $title)) return $part;
    return null;
}

/** Stuecke eines Bands in „Liturgy (Mass Settings)" ohne Rolle → Works.MassPart aus dem Titel. */
function aiAssignMassParts(PDO $pdo, int $albumId): void {
    try {
        $st = $pdo->prepare("SELECT LOWER(TRIM(c.Category)) FROM Works w JOIN Category c ON c.id = w.CategoryID WHERE w.id = ?");
        $st->execute([$albumId]);
        if ($st->fetchColumn() !== 'liturgy (mass settings)') return;
        $u = $pdo->prepare("UPDATE Works SET MassPart = ? WHERE id = ?");
        $kids = $pdo->prepare("SELECT id, Title FROM Works WHERE ParentWorkID = ? AND (MassPart IS NULL OR MassPart = '')");
        $kids->execute([$albumId]);
        foreach ($kids->fetchAll(PDO::FETCH_ASSOC) as $k) {
            if ($part = aiGuessMassPart((string)$k['Title'])) {
                $u->execute([$part, $k['id']]);
                require_once __DIR__ . '/activity-log.php';
                churchActivityLog($pdo, 'update', 'Works', (int)$k['id'], ['MassPart' => $part], null, 'archive-import');
            }
        }
    } catch (\Throwable $e) { error_log('[archive-import] MassPart: ' . $e->getMessage()); }
}

function aiNormalizeVoicing(?string $v): ?string {
    if ($v === null) return null;
    $t = trim($v);
    if ($t === '') return $t;
    if (preg_match('/^(einstimmig|1[\s-]*stimmig|unisono|unisons?)$/iu', $t)) return 'Unison';
    $words = ['zwei' => 2, 'drei' => 3, 'vier' => 4, 'fünf' => 5, 'sechs' => 6, 'acht' => 8];
    $n = 0;
    if (preg_match('/^([2-9])[\s-]*stimmig$/iu', $t, $m)) $n = (int)$m[1];
    elseif (preg_match('/^(zwei|drei|vier|fünf|sechs|acht)stimmig$/iu', $t, $m)) $n = $words[mb_strtolower($m[1])];
    if ($n === 2) return 'SB';          // zweistimmig heisst hier immer SB (Nutzerwunsch 24.09.2026)
    if ($n > 2) return $n . '-part';
    return $t;
}

function aiInsertWork(PDO $pdo, array $row, string $by): array {
    $row = array_intersect_key($row, array_flip(AI_WORK_COLUMNS));
    if (array_key_exists('Voicing', $row)) $row['Voicing'] = aiNormalizeVoicing($row['Voicing']);
    require_once __DIR__ . '/opus-lib.php';
    opusApplyToWorkFields($row);                                    // Opus im Standard, nie im Titel
    if (in_array('LanguageID', AI_WORK_COLUMNS, true)) $row = crApplyLanguageDefault($pdo, $row);   // Gregorianik → Latin
    $completed = 1;
    $cols = array_keys($row);
    $sql = 'INSERT INTO Works (' . implode(', ', array_map(fn($c) => "`$c`", $cols)) . ', Completed, created_at, created_by) VALUES ('
         . implode(', ', array_fill(0, count($cols), '?')) . ', ?, NOW(), ?)';
    $pdo->prepare($sql)->execute(array_merge(array_values($row), [$completed, $by]));
    $id = (int)$pdo->lastInsertId();
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'create', 'Works', $id, $row + ['Completed' => $completed], null, 'archive-import');
    return ['id' => $id, 'completed' => $completed, 'missing' => aiMissingForWork($pdo, $row + ['id' => $id])];
}

/** Fehlende Pflichtfelder eines Werks (Hinweis; Kontext: Band bzw. ob Stücke dranhängen). */
function aiMissingForWork(PDO $pdo, array $work): array {
    $ctx = ['categories' => aiCategoryRows($pdo)];
    if (!empty($work['ParentWorkID'])) {
        $st = $pdo->prepare('SELECT * FROM Works WHERE id = ?');
        $st->execute([(int)$work['ParentWorkID']]);
        $ctx['parent'] = $st->fetch(PDO::FETCH_ASSOC) ?: null;
    } elseif (!empty($work['id'])) {
        $st = $pdo->prepare('SELECT 1 FROM Works WHERE ParentWorkID = ? LIMIT 1');
        $st->execute([(int)$work['id']]);
        $ctx['isCollection'] = (bool)$st->fetchColumn();
    }
    return crMissingRequired($work, $ctx);
}

/**
 * Stücke eines Sammelbands anlegen (import_collection + promote_collection).
 *
 * $pieces: [{title, page|page_start, page_end?, composer_id?|composer?, tune_id?|tune?, opus?, key?,
 *            fields:{Difficulty, Duration, Instruments, RehearsalsNeeded, LanguageID, Voicing, AlleluiaRefrain}}]
 *   — die Form, die pieces-editor.js (draft) liefert. Ein mitgeschicktes `completed` wird IGNORIERT.
 * $album:  Works-Zeile des Bandes (CategoryID, ComposerID, LanguageID, Voicing, Instruments …).
 * $file:   {drive_id, name, file_type, sha1?} → je Stück eine Files-Zeile auf dieselbe Drive-Datei; null = keine.
 * $opts:   inherit (bool) — leere Sprache/Besetzung/band-weite Felder vom Band in das Stück SCHREIBEN.
 *
 * Kind-Stücke tragen immer die Kategorie des Bandes (siehe Memory sammelband-kategorie-regel).
 * Kein eigener Komponist → der des Bandes, außer der Band ist „Various Composers".
 * @return array {created, childIds[], composerIds[], children:[{work_id,title,composer,completed,missing}]}
 */
function aiInsertPieces(PDO $pdo, int $albumId, array $album, array $pieces, ?array $file, string $by, array $opts = []): array {
    $inherit = !empty($opts['inherit']);
    $pieces = array_values(array_filter($pieces, 'is_array'));
    usort($pieces, fn($a, $b) => ((int)($a['page'] ?? $a['page_start'] ?? 0)) <=> ((int)($b['page'] ?? $b['page_start'] ?? 0)));
    $n = count($pieces);
    $tunes = null;
    $categoryId = !empty($album['CategoryID']) ? (int)$album['CategoryID'] : null;
    $variousId = null;
    try {
        $st = $pdo->query("SELECT id FROM Composer WHERE LastName = 'Various Composers' AND (FirstName IS NULL OR FirstName = '') LIMIT 1");
        $variousId = (int)($st->fetchColumn() ?: 0) ?: null;
    } catch (\Throwable $e) { /* ohne Sentinel */ }
    $albumComposer = (!empty($album['ComposerID']) && (int)$album['ComposerID'] !== $variousId) ? (int)$album['ComposerID'] : null;
    $ctx = ['categories' => aiCategoryRows($pdo)];
    $albumWide = crAlbumWideFields(['CategoryID' => $categoryId], $ctx);

    $insFile = $file ? $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, Sha1, created_at, created_by)
                                      VALUES (?, ?, ?, ?, 'drive', ?, ?, NOW(), ?)") : null;
    $out = ['created' => 0, 'childIds' => [], 'composerIds' => [], 'children' => []];

    foreach ($pieces as $i => $p) {
        $title = trim((string)($p['title'] ?? $p['Title'] ?? ''));
        $start = (int)($p['page'] ?? $p['page_start'] ?? $p['PageStart'] ?? 0);
        if ($title === '' || $start < 1) continue;
        $endRaw = $p['page_end'] ?? $p['PageEnd'] ?? null;
        $end = ($endRaw !== null && $endRaw !== '') ? (int)$endRaw : null;
        if ($end === null && $i + 1 < $n) {
            $next = (int)($pieces[$i + 1]['page'] ?? $pieces[$i + 1]['page_start'] ?? 0);
            if ($next > $start) $end = $next - 1;
        }
        if ($end !== null && $end < $start) $end = $start;

        $composerName = trim((string)($p['composer'] ?? ''));
        if (!empty($p['composer_id'])) { $cid = (int)$p['composer_id']; $add = null; }
        else { [$cid, $add] = aiResolveComposers($pdo, $composerName); }
        if (!$cid && $albumComposer) $cid = $albumComposer;

        if (array_key_exists('tune_id', $p)) {
            $tuneId = !empty($p['tune_id']) ? (int)$p['tune_id'] : null;      // bewusst gewählt (auch „keiner")
        } else {
            $tuneName = trim((string)($p['tune'] ?? ''));
            if ($tuneName === '') { $tunes ??= aiLoadTunes($pdo); $m = aiMatchTune($title, '', $tunes); $tuneName = $m['name'] ?? ''; }
            $tuneId = $tuneName !== '' ? aiFindOrCreateTune($pdo, $tuneName) : null;
        }

        [$title, $opus] = aiTitleOpus($title, trim((string)($p['opus'] ?? '')));

        $pf = is_array($p['fields'] ?? null) ? $p['fields'] : [];
        $row = [
            'Title' => $title, 'Opus' => $opus !== '' ? mb_substr($opus, 0, 64) : null,
            'Key' => aiNormalizeKey((string)($p['key'] ?? ($pf['Key'] ?? ''))),
            'CategoryID' => $categoryId, 'ParentWorkID' => $albumId,
            'ComposerID' => $cid ?: null, 'AdditionalComposers' => $add, 'TunesID' => $tuneId,
            'PageStart' => $start, 'PageEnd' => $end,
            'Difficulty' => aiStrOrNull($pf['Difficulty'] ?? null),
            'Duration' => aiDurationMs($pf['Duration'] ?? null),
            'Instruments' => aiStrOrNull($pf['Instruments'] ?? null),
            'RehearsalsNeeded' => aiIntOrNull($pf['RehearsalsNeeded'] ?? null, 0),
            'LanguageID' => aiIntOrNull($pf['LanguageID'] ?? null),
            'Voicing' => aiStrOrNull($pf['Voicing'] ?? null),
            'AlleluiaRefrain' => aiIntOrNull($pf['AlleluiaRefrain'] ?? null),
        ];
        if ($inherit) {
            foreach (array_merge(CR_INHERIT_FROM_PARENT, $albumWide) as $col) {
                if (($row[$col] ?? null) === null && isset($album[$col]) && $album[$col] !== null && $album[$col] !== '') $row[$col] = $album[$col];
            }
        }
        $row = aiDropHiddenFields($pdo, $row);
        $ins = aiInsertWork($pdo, $row, $by);
        if ($insFile) $insFile->execute([$ins['id'], $file['name'], $file['name'], (int)($file['file_type'] ?? AI_FILETYPE_SCORE), $file['drive_id'], $file['sha1'] ?? null, $by]);
        $out['created']++;
        $out['childIds'][] = $ins['id'];
        $out['composerIds'][] = $cid ?: null;
        $out['children'][] = ['work_id' => $ins['id'], 'title' => $title, 'composer' => $composerName,
                              'completed' => $ins['completed'], 'missing' => $ins['missing']];
    }
    return $out;
}
