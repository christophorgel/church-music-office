<?php
/**
 * api/ai-journal-assign.php — Chor-Journal: die KI zerlegt eine (diktierte) Notiz in Teilnotizen je Stück
 * (18.10.2026, I-45). Nichts wird gespeichert: der Browser zeigt eine Vorschau, der Benutzer bestätigt und
 * legt die Einträge über api/choir-journal.php an.
 *
 * POST { choir: ID, dienst: ID, note: string }
 * → { notes: [{ workId: int|null, title: string|null, voice: 'S'|'A'|'T'|'B'|null, note: string, rehearse: bool }],
 *     pieces: [{ workId, title, composer, slot, measures }] }
 *
 * Stücke des Dienstes für diesen Chor wie im Journal (api/choir-journal-lib.php: bei Proben die geprobten
 * Stücke, sonst alle gefüllten Musikfelder). Textteile ohne Stückbezug → workId null (allgemeine Notiz).
 * Zugriff wie das Journal (Admin, Recht „Choir“ oder Section Leader), CSRF, keine KI bei der Ausnahme noAi.
 * KI-Nutzung: feature 'journal-assign' (Settings → AI, api/ai-usage.php).
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); die(json_encode(['error' => 'Method not allowed'])); }
require_once __DIR__ . '/user-restrictions.php';
restrictionGuard('noAi');
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
$me = $_SESSION['user'];
// Session-Lock freigeben: der KI-Aufruf dauert; danach wird nichts mehr in $_SESSION geschrieben.
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/choir-journal-lib.php';
require_once __DIR__ . '/claude-service.php';

function ajaOut(array $d, int $code = 200): never { http_response_code($code); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }

$pdo = getDB();
if (!cjMay($pdo, $me)) ajaOut(['error' => 'No access to the choir journal'], 403);

$in = json_decode(file_get_contents('php://input'), true) ?: [];
$choir = (int)($in['choir'] ?? 0);
$dienst = (int)($in['dienst'] ?? 0);
$note = trim((string)($in['note'] ?? ''));
if ($choir <= 0 || $dienst <= 0) ajaOut(['error' => 'choir and dienst required'], 400);
if ($note === '') ajaOut(['error' => 'Empty note'], 400);
if (mb_strlen($note) > 8000) ajaOut(['error' => 'The note is too long (8000 characters at most)'], 400);

$d = cjService($pdo, $choir, $dienst);
if (!$d) ajaOut(['error' => 'Service not found for this choir'], 404);
$pieces = cjPieces($pdo, cjServiceSlots($pdo, $d));
if (!$pieces) ajaOut(['error' => 'This ' . (cjIsRehearsal($d) ? 'rehearsal has no pieces' : 'service has no music') . ' to assign notes to'], 400);

$list = implode("\n", array_map(fn($p) => "- workId {$p['workId']}: \"{$p['title']}\""
    . ($p['composer'] !== '' ? " by {$p['composer']}" : '') . ($p['slot'] !== '' ? " ({$p['slot']}" . ($p['measures'] !== '' ? ", {$p['measures']}" : '') . ')' : ''), $pieces));

$system = <<<TXT
You sort a choir director's notes after a rehearsal or a Mass into the choir journal. The journal keeps one
entry per piece (or a general entry for the whole rehearsal) for the whole choir — there are no entries per
voice section — with a flag "rehearse again".

Split the director's text into entries. Rules:
- Each entry refers to exactly one piece from the list below (workId) or to none (workId null) when the text
  is about the rehearsal in general, attendance, a person, or a piece that is not on the list.
- Match pieces by title, composer, nickname, first words, or the slot named ("the offertory", "the psalm",
  "piece 2"). Do not guess: when it is unclear which piece is meant, use workId null.
- voice is always null. A remark about one section ("the altos in m. 114") stays inside the note of that piece.
- rehearse is true when the director wants to work on it again (intonation, rhythm, entrances, "needs work",
  "run it again", "not ready"), false for praise and finished points.
- note: the director's words for that piece in clear English — translate when the director spoke another
  language (often German) — cleaned of filler ("um", repeated words). Keep facts (measure numbers as "m."/"mm.",
  page numbers, names). Do not add anything.
- Keep the order of the text. Merge all remarks on the same piece into one entry.

Answer with JSON only, no prose, no code fence:
{"notes":[{"workId":123,"voice":null,"note":"…","rehearse":true}, {"workId":null,"voice":null,"note":"…","rehearse":false}]}
TXT;

$kind = cjIsRehearsal($d) ? 'Rehearsal' : 'Service';
$user = "$kind on {$d['Datum']}: " . cjServiceTitle($d) . "\nPieces:\n$list\n\nDirector's note:\n\"\"\"\n$note\n\"\"\"";

try {
    $claude = new ClaudeService();
    $resp = $claude->chat([['role' => 'user', 'content' => $user]], [
        'system'      => $system,
        'feature'     => 'journal-assign',
        'rate_limit'  => 30,
        'max_tokens'  => 3000,
        'temperature' => 0,
    ]);
    $text = trim((string)($resp['text'] ?? ''));
} catch (\Throwable $e) {
    ajaOut(['error' => 'AI request failed: ' . $e->getMessage()], 502);
}

// Tolerantes JSON-Parsing (Claude liefert nicht immer sauberes JSON)
$clean = $text;
if (str_starts_with($clean, '```')) $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
$parsed = json_decode($clean, true);
if (!is_array($parsed) || !isset($parsed['notes'])) {
    if (preg_match('/\{.*\}/s', $clean, $m)) $parsed = json_decode($m[0], true);
}
if (!is_array($parsed) || !is_array($parsed['notes'] ?? null)) {
    ajaOut(['error' => 'The AI answer could not be read. Try again or add the notes by hand.'], 502);
}

$byId = [];
foreach ($pieces as $p) $byId[(int)$p['workId']] = $p;
$notes = [];
foreach ($parsed['notes'] as $n) {
    if (!is_array($n)) continue;
    $t = trim((string)($n['note'] ?? ''));
    if ($t === '') continue;
    $w = isset($n['workId']) && is_numeric($n['workId']) ? (int)$n['workId'] : 0;
    if (!isset($byId[$w])) $w = 0;   // nur Stücke dieses Dienstes, alles andere ist allgemein
    $v = strtoupper(trim((string)($n['voice'] ?? '')));
    $notes[] = [
        'workId'   => $w ?: null,
        'title'    => $w ? $byId[$w]['title'] : null,
        'voice'    => null,   // keine Stimmgruppen (24.10.2026)
        'note'     => mb_substr($t, 0, 5000),
        'rehearse' => $w ? !empty($n['rehearse']) : false,
    ];
}
if (!$notes) $notes[] = ['workId' => null, 'title' => null, 'voice' => null, 'note' => mb_substr($note, 0, 5000), 'rehearse' => false];

ajaOut(['notes' => $notes, 'pieces' => $pieces]);
