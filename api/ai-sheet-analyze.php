<?php
/**
 * api/ai-sheet-analyze.php — A2: Sheet-Music-Analyzer.
 *
 * Empfängt eine PDF (multipart) und schickt sie an Claude (Vision/PDF support),
 * extrahiert: Title, Composer, Key, Voicing, Difficulty, Liturgical Use, Saison.
 *
 * POST multipart/form-data: file=<pdf>
 * → { extracted: {...}, raw: string }
 *
 * Optional: ?max_pages=N (default 4) — Anthropic ignoriert Seiten > N um Token zu sparen.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
// Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle)
require_once __DIR__ . '/user-restrictions.php';
restrictionGuard('noAi');
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

require_once __DIR__ . '/claude-service.php';

if (!isset($_FILES['file']) || $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
    http_response_code(400);
    die(json_encode(['error' => 'No file uploaded or upload error']));
}

$file = $_FILES['file'];
$mime = mime_content_type($file['tmp_name']) ?: 'application/octet-stream';
$ok = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
if (!in_array($mime, $ok, true)) {
    http_response_code(400);
    die(json_encode(['error' => "Mime '$mime' not supported. Allowed: pdf, png, jpeg, webp"]));
}
if ($file['size'] > 20 * 1024 * 1024) {  // 20 MB Limit
    http_response_code(413);
    die(json_encode(['error' => 'File too large (max 20 MB)']));
}

/**
 * Render the first page of a PDF to a base64 JPEG via Ghostscript.
 * Bedrock/Claude akzeptiert KEINE application/pdf im image-Block — daher rastern.
 * Gleicher Weg wie api/pdf-analyze.php (gs umgeht Imagick-PDF-Delegate unter open_basedir).
 */
function pdfFirstPageToJpegBase64(string $pdfPath): ?string {
    $tmpJpg = tempnam('/tmp', 'sheet_') . '.jpg';
    try {
        $cmd = sprintf(
            'gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -dJPEGQ=80 -r200 -dFirstPage=1 -dLastPage=1 -sOutputFile=%s %s 2>&1',
            escapeshellarg($tmpJpg),
            escapeshellarg($pdfPath)
        );
        exec($cmd, $output, $exitCode);
        if ($exitCode !== 0 || !file_exists($tmpJpg) || filesize($tmpJpg) < 100) {
            error_log('[ai-sheet-analyze] Ghostscript error (exit ' . $exitCode . '): ' . implode("\n", $output));
            return null;
        }
        if (class_exists('Imagick')) {
            $im = new Imagick($tmpJpg);
            if ($im->getImageWidth() > 1500) {
                $im->resizeImage(1500, 0, Imagick::FILTER_LANCZOS, 1);
            }
            $im->setImageCompressionQuality(80);
            $base64 = base64_encode($im->getImageBlob());
            $im->clear();
            $im->destroy();
            return $base64;
        }
        return base64_encode(file_get_contents($tmpJpg));
    } catch (\Throwable $e) {
        error_log('[ai-sheet-analyze] PDF conversion error: ' . $e->getMessage());
        return null;
    } finally {
        @unlink($tmpJpg);
    }
}

if ($mime === 'application/pdf') {
    $base64 = pdfFirstPageToJpegBase64($file['tmp_name']);
    if (!$base64) {
        http_response_code(422);
        die(json_encode(['error' => 'PDF conversion failed (Ghostscript)']));
    }
    $mime = 'image/jpeg';
} else {
    $base64 = base64_encode(file_get_contents($file['tmp_name']));
}

$prompt = <<<PROMPT
Du analysierst ein Sheet-Music-Dokument (Noten) für eine Music-Database.
Extrahiere die folgenden Felder. Wenn etwas nicht erkennbar ist, setze null.

Antwort AUSSCHLIESSLICH als JSON-Objekt (kein Vortext, keine ```-Backticks):
{
  "title": "...",
  "composer": "...",
  "arranger": null,
  "key": "...",
  "voicing": "SATB|SAB|Unison|...",
  "difficulty": "easy|medium|hard|null",
  "duration_min": null,
  "liturgical_use": ["opening","offertory","communion","closing","psalm","alleluia","mass-part",...],
  "season": ["advent","christmas","lent","easter","ordinary","funeral","wedding",...],
  "language": "english|latin|spanish|german|...",
  "publisher": null,
  "copyright_year": null,
  "category_guess": "hymntune|psalm|alleluia|liturgy|choir|organ|other",
  "notes": "1 Satz Zusatzinfo wenn relevant"
}
PROMPT;

try {
    $claude = new ClaudeService();
    $resp = $claude->vision($base64, $mime, $prompt, [
        'feature' => 'sheet-analyze',
        'max_tokens' => 800,
    ]);

    $clean = trim($resp['text']);
    if (str_starts_with($clean, '```')) {
        $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    }
    $extracted = json_decode($clean, true);
    if (!is_array($extracted)) {
        throw new Exception('AI response could not be parsed: ' . substr($resp['text'], 0, 200));
    }

    echo json_encode([
        'extracted' => $extracted,
        'usage' => $resp['usage'],
    ]);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
