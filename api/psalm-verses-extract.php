<?php
/**
 * api/psalm-verses-extract.php — KI-gestützte Psalm-Vers-Extraktion.
 *
 * POST { worksId: int, source?: 'cantor'|'melody' }   (Auth + CSRF)
 *   → analysiert die angehängte Cantor- (FileTypes=3) bzw. Melodie-PDF (FileTypes=7)
 * POST { text: "<roher Psalmtext>" }                  (Legacy/Fallback)
 *   → { blocks: ["Vers 1 …", "Vers 2 …"], count: N, spelling: […], file: "<FileName>" }
 *
 * Ablauf:
 *   1. Claude (fast model) zerlegt den Rohtext in Vers-Blöcke, getrennt durch
 *      Leerzeilen — bewusst PLAIN TEXT, KEIN JSON (Claude-JSON ist unzuverlässig).
 *   2. Deterministisches Server-Postprocessing (formatPsalmVerseBlock):
 *      Versnummern strippen, Zeilen zu Fließtext joinen, Slashes entfernen,
 *      Whitespace kollabieren. Idempotent.
 *
 * Die Format-Funktionen sind CLI-requirebar (Unit-Test:
 * scripts/tests/test-psalm-verse-format.php) — der Endpoint-Teil läuft nur im Web-SAPI.
 */

/**
 * Den Gottesnamen "LORD"/"GOD" (Kapitälchen-Konvention für das Tetragramm) in echte
 * Unicode-Kapitälchen umsetzen: LORD → Lᴏʀᴅ, GOD → Gᴏᴅ. Nur VOLL groß geschriebene
 * Vorkommen (das Tetragramm), normales "Lord"/"God" bleibt unberührt.
 */
function applyDivineSmallCaps(string $text): string {
    static $map = [
        'LORD' => "L\u{1D0F}\u{0280}\u{1D05}",   // Lᴏʀᴅ
        'GOD'  => "G\u{1D0F}\u{1D05}",            // Gᴏᴅ
    ];
    return preg_replace_callback('/\b(LORD|GOD)\b/u', fn($m) => $map[$m[1]], $text);
}

/**
 * Formatiert EINEN Vers-Block deterministisch (idempotent):
 *  - führende Versnummern strippen (am Zeilenanfang und nach einem Taktstrich-Slash)
 *  - Zeilen zu einem Fließtext joinen
 *  - " / " = Taktwechsel (seit 22.11.2026, Wunsch Christoph: nach jedem Takt ein /):
 *    Slashes werden zu genau " / " normalisiert, doppelte zusammengefasst, keiner am Anfang/Ende
 *  - getrennte Silben ("im - plore", "cheru- bim") wieder zu Wörtern zusammenziehen
 *  - Whitespace kollabieren
 */
function formatPsalmVerseBlock(string $block): string {
    $segs = [];
    foreach (preg_split('/\R/u', $block) as $line) {
        foreach (preg_split('~/+~u', $line) as $si => $seg) {
            // Führende Versnummer ("1.", "12)", "3 ") strippen
            $seg = trim(preg_replace('/^\s*\d+(?:[.)]\s*|\s+)/u', '', $seg));
            // Neuer Taktabschnitt nur bei einem Slash; ein Zeilenumbruch allein joint nur
            if ($si > 0 || !$segs) $segs[] = $seg;
            else $segs[count($segs) - 1] = trim($segs[count($segs) - 1] . ' ' . $seg);
        }
    }
    $segs = array_values(array_filter(array_map(fn($x) => trim(preg_replace('/\s+/u', ' ', $x)), $segs), fn($x) => $x !== ''));
    if (!$segs) return '';
    $text = implode(' / ', $segs);
    // Silbentrennung aus der Noten-Unterlegung: "im - plore", "im -plore", "im- plore" → "implore"
    $text = preg_replace('/(\p{L})(?:[ \t]*-[ \t]+|[ \t]+-[ \t]*)(?=\p{Ll})/u', '$1', $text);
    $text = trim(preg_replace('/\s+/u', ' ', $text));
    return trim(applyDivineSmallCaps($text));
}

/**
 * Zerlegt den (KI- oder Roh-)Text in Blöcke (Leerzeilen-getrennt) und formatiert jeden.
 * @return string[] formatierte Vers-Blöcke (leere entfernt)
 */
function formatPsalmVerses(string $raw): array {
    $blocks = preg_split('/\R{2,}/u', trim($raw));
    $out = [];
    foreach ($blocks as $b) {
        $f = formatPsalmVerseBlock($b);
        if ($f !== '') $out[] = $f;
    }
    return $out;
}

// ── Ab hier: Web-Endpoint (im CLI-Require für Tests überspringen) ──
if (PHP_SAPI === 'cli' && !isset($_SERVER['REQUEST_METHOD'])) {
    return;
}

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$userId = (int)($_SESSION['user']['id'] ?? 0);

// Session-Lock VOR dem (langen) Bedrock-Call freigeben — sonst hängen parallele
// Requests am Lock und der Heartbeat loggt den User aus.
session_write_close();

$input = json_decode(file_get_contents('php://input'), true);
$worksId = (int)($input['worksId'] ?? 0);
$text = trim((string)($input['text'] ?? ''));
// Quelle wählbar: Cantor-PDF (Default) oder Melodie-PDF (hat manchmal den saubereren Text)
$source = (($input['source'] ?? 'cantor') === 'melody') ? 'melody' : 'cantor';

// Zwei Modi: (1) worksId → angehängte Cantor-/Melodie-PDF analysieren;
//            (2) text → roher Psalmtext (Legacy/Fallback).
if ($worksId <= 0 && $text === '') {
    http_response_code(400);
    die(json_encode(['error' => 'worksId or text required']));
}
if ($text !== '' && mb_strlen($text) > 20000) {
    http_response_code(400);
    die(json_encode(['error' => 'text too long (max 20000 chars)']));
}

require_once __DIR__ . '/claude-service.php';

// Gemeinsame Regeln für die Vers-Extraktion (Text- wie PDF-Modus).
$rules = <<<SYS
Rules:
- Output PLAIN TEXT ONLY. No JSON, no markdown, no code fences, no separators (no "---"), no commentary, no headings.
- Output each verse stanza on ONE line, with exactly ONE BLANK LINE between stanzas. Do not output verse numbers.
- Measures: the verse text is sung to a staff (often a psalm tone with whole notes or chords). Write " / " every time the text of a stanza passes a barline of that staff, so that every measure of the stanza is separated by " / ". No slash at the very beginning or end of a stanza.
- Only real barlines (vertical lines through the staff) count. Chord symbols, a change of note, or a wide gap in the text are NOT measure changes: in a psalm tone one measure usually holds a long phrase recited on one note and then a few more syllables on the following notes, all in the same measure.
- All stanzas are sung to the same measures, so every stanza normally has the same number of " / " (only lines stacked in braces add more). Count the barlines first, then check each stanza against that count.
- A stanza continues from one system (staff line) to the next: in the next system, the row with the same verse number (or in the same row position) belongs to the same stanza. Moving on to the next system is also a measure change (" / ").
- Several lines stacked inside a brace { } within one stanza are sung one after another to the same measure: output them in order (upper line first), separated by " / ".
- Join syllables that are split for the music into whole words ("im - plore" → "implore", "cheru - bim" → "cherubim", "a - gain" → "again", "your - self" → "yourself"). A hyphen between syllables never leaves a space inside the word.
- Keep the original wording, spelling and punctuation exactly. Do not paraphrase, translate, omit, or add words.
- Drop refrain/antiphon lines and labels like "R." or "Response" (only the verses themselves).
- Output only ONE version of the verses, in order. Never include alternate versions (other translations or optional psalm texts).
SYS;

try {
    $claude = new ClaudeService();

    if ($worksId > 0) {
        // ── Quell-PDF des Werks finden (Cantor=3 / Melodie=7), laden, analysieren ──
        require_once __DIR__ . '/db.php';
        $pdo = getDB();
        $fileTypeId = $source === 'melody' ? 7 : 3;
        $stmt = $pdo->prepare("SELECT id, WorksID, FileName, FilePath, storage, drive_file_id FROM Files WHERE WorksID = ? AND FileTypes = ? ORDER BY id LIMIT 1");
        $stmt->execute([$worksId, $fileTypeId]);
        $file = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$file) {
            http_response_code(404);
            die(json_encode(['error' => 'NO_SOURCE_FILE', 'source' => $source]));
        }

        // PDF-Bytes beschaffen (Drive oder lokal)
        $tmpPdf = null;
        $pdfData = null;
        if (($file['storage'] ?? '') === 'drive' && !empty($file['drive_file_id'])) {
            require_once __DIR__ . '/DriveClient.php';
            $tmpBase = tempnam('/tmp', 'cantor_');
            $tmpPdf = $tmpBase . '.pdf';
            @unlink($tmpBase);
            $drive = new DriveClient();
            if (!$drive->downloadToFile($file['drive_file_id'], $tmpPdf)) {
                @unlink($tmpPdf);
                throw new Exception('drive download failed');
            }
            $pdfData = file_get_contents($tmpPdf);
            @unlink($tmpPdf);
        } else {
            // Lokale Datei im Scores-Baum (portabel via church_scores_dir)
            require_once __DIR__ . '/env-loader.php';
            $baseDir = realpath(church_scores_dir());
            $path = $baseDir !== false ? realpath($baseDir . '/' . ltrim((string)$file['FilePath'], '/')) : false;
            if ($path === false || strpos($path, $baseDir) !== 0 || !is_file($path)) {
                throw new Exception('local source file not found');
            }
            $pdfData = file_get_contents($path);
        }
        if ($pdfData === false || $pdfData === '') throw new Exception('empty source pdf');

        // Sammelband (z. B. das ganze Lectionary-Psalms-Buch, 217 Seiten): nur die Seiten dieses
        // Werks (Works.PageStart/PageEnd) an die KI geben, sonst liest sie einen anderen Psalm.
        require_once __DIR__ . '/pdf-pages-lib.php';
        $pdfData = pdfApplyWorkPageRange($pdo, $worksId, $pdfData, $file);
        $titleSt = $pdo->prepare("SELECT Title FROM Works WHERE id = ?");
        $titleSt->execute([$worksId]);
        $workTitle = trim((string)$titleSt->fetchColumn());

        $prompt = ($source === 'melody'
            ? "This is a melody sheet PDF (vocal line with lyrics) for a responsorial psalm. Extract ONLY the psalm verse stanzas (the text underlaid to the notes)."
            : "This is a cantor sheet PDF for a responsorial psalm. Extract ONLY the cantor's verse stanzas.")
            . ($workTitle !== '' ? "\nThe psalm you need is the one headed \"$workTitle\". If the PDF contains several psalms, use only that one." : '')
            . "\n\n" . $rules;
        $resp = $claude->document(base64_encode($pdfData), $prompt, [
            'max_tokens' => 4000,
            'feature'    => 'psalm-verses-extract',
            'user_id'    => $userId,
        ]);
    } else {
        // ── Legacy: roher Text ──
        $resp = $claude->chat(
            [['role' => 'user', 'content' => $text]],
            [
                'system'     => "You split raw responsorial psalm text into its individual verse stanzas for a church music archive.\n\n" . $rules,
                'model'      => ClaudeService::MODEL_FAST,
                'max_tokens' => 4000,
                'feature'    => 'psalm-verses-extract',
                'user_id'    => $userId,
            ]
        );
    }

    $aiText = trim((string)($resp['text'] ?? ''));
    if ($aiText === '') throw new Exception('empty AI response');

    // Deterministisches Postprocessing (wiederverwendbar + getestet)
    $blocks = formatPsalmVerses($aiText);
    if (empty($blocks)) throw new Exception('no verse blocks detected');

    // ── Rechtschreibprüfung (nur Tippfehler) — best-effort, blockiert die Extraktion nie ──
    $spelling = [];
    try {
        $spellSystem = <<<SP
You are a strict proofreader for English liturgical/biblical psalm text.
Find ONLY genuine spelling errors (misspelled words, wrong/missing/swapped letters).
Do NOT flag: grammar, punctuation, capitalization, line breaks, archaic or poetic words
(e.g. "thy", "dwell", "anointed"), proper nouns, or stylistic choices.
Output format: one error per line as  misspelledWord|correction
If there are NO spelling errors, output exactly: NONE
No commentary, no JSON, no markdown, no quotes.
SP;
        $spResp = $claude->chat(
            [['role' => 'user', 'content' => $aiText]],
            ['system' => $spellSystem, 'model' => ClaudeService::MODEL_FAST, 'max_tokens' => 1000, 'feature' => 'psalm-spellcheck', 'user_id' => $userId]
        );
        $spText = trim((string)($spResp['text'] ?? ''));
        if ($spText !== '' && strtoupper($spText) !== 'NONE') {
            foreach (preg_split('/\R/u', $spText) as $line) {
                $line = trim($line);
                if ($line === '' || strtoupper($line) === 'NONE' || strpos($line, '|') === false) continue;
                [$wrong, $sugg] = array_map('trim', explode('|', $line, 2));
                if ($wrong !== '' && $sugg !== '' && $wrong !== $sugg) {
                    $spelling[] = ['wrong' => $wrong, 'suggestion' => $sugg];
                }
            }
        }
    } catch (Throwable $e) {
        error_log('[psalm-spellcheck] ' . $e->getMessage());
    }

    echo json_encode([
        'blocks'   => $blocks,
        'count'    => count($blocks),
        'spelling' => $spelling,
        'source'   => $worksId > 0 ? $source : null,
        'file'     => $worksId > 0 ? (string)($file['FileName'] ?? '') : null,   // → 👁-Vergleichs-Vorschau
    ], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    error_log('[psalm-verses-extract] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Extraction failed: ' . $e->getMessage()]);
}
