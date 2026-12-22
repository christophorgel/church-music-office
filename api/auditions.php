<?php
/**
 * api/auditions.php — Modul „Auditions“ (seit 30.09.2026, nur Admin): Bewerbungen z. B. als Section Leader.
 *
 * GET  ?action=list[&archived=1]        → Bewerber (ohne Lebenslauf-Text)
 * GET  ?action=get&id=                  → Bewerber + Verlauf
 * GET  ?action=cv&id=[&download=1]      → Lebenslauf (liegt außerhalb des Web-Ordners)
 * GET  ?action=calendar&from=&to=        → Vorsinge-Termine (für Services)
 * POST multipart action=upload, file    → neuer Bewerber; die KI liest den CV danach im Hintergrund
 *                                          (AiStatus pending → done/error; der Browser fragt nach)
 * POST JSON {action: update|reextract|archive|delete|note|email|draft_email|translate_comment, id, …}
 *   translate_comment {id, text}: Kommentar vom Vorsingen (deutsch) → Englisch per KI; speichert beides (Migration 200)
 *
 * Audition-Termine mit Buchungslink (seit 08.10.2026, api/audition-rounds-lib.php, öffentlich api/audition-book.php):
 * GET  ?action=rounds&track=            → Termine des Bereichs mit Zählern
 * GET  ?action=round&id=                → Termin + eingeladene Personen (mit Link)
 * GET  ?action=work_search&q=           → Archiv-Werke mit Dateien (für das Programm)
 * POST JSON {action: round_save|round_delete|round_assign|round_unassign|round_send|round_slot|round_add_test, …}
 *
 * Die KI-Werte sind nur Vorbefüllung — erneutes Auslesen füllt nur leere Felder.
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
appSessionStart();
header('Content-Type: application/json; charset=UTF-8');
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
if (empty($_SESSION['user']['permissions']['Admin'])) { http_response_code(403); die(json_encode(['error' => 'Admins only'])); }
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/audition-rounds-lib.php';

$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($_SESSION['user']['email'] ?? 'admin'), 0, 64);
if ($method === 'POST') { require_once __DIR__ . '/csrf-helper.php'; CsrfHelper::validateRequest(true); }
session_write_close();
$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

const AUD_STATUSES = ['new', 'contacted', 'audition', 'offer', 'hired', 'declined'];
// Zwei Bereiche (seit 30.09.2026): Section Leader (bezahlte Stelle) und Choir (Chormitglieder)
const AUD_TRACKS = ['section_leader' => 'Section Leader', 'choir' => 'Choir member'];
const AUD_NOT_CHOIRS = ['Cantors', 'Priests', 'Section Leaders'];   // Rollen-Gruppen, keine Chöre zum Vorsingen
// „Soprano/Alto" = bewirbt sich für beide Stellen (Programm-Feld part sagt, was sie wo singen)
const AUD_VOICES = ['Soprano', 'Mezzo-soprano', 'Alto', 'Soprano/Alto', 'Tenor', 'Baritone', 'Bass'];
const AUD_EXT = ['pdf' => 'application/pdf', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                 'doc' => 'application/msword', 'txt' => 'text/plain', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png'];
const AUD_FIELDS = ['FirstName' => 100, 'LastName' => 100, 'Email' => 255, 'Phone' => 60, 'City' => 160, 'VoicePart' => 20, 'Position' => 100,
                    'Summary' => 5000, 'Highlights' => 5000, 'Education' => 3000, 'Languages' => 255, 'Notes' => 20000,
                    // Bewertungsbogen Chor-Audition (Migration 155)
                    'ChoralExperience' => 5000, 'VoiceStudyYears' => 60, 'Instruments' => 255, 'ChurchYears' => 60, 'Comments' => 5000,
                    'VoiceRange' => 100, 'VoiceQuality' => 255, 'Intonation' => 255, 'PartAssigned' => 60,
                    // Kommentar vom Vorsingen (Migration 200)
                    'AuditionComment' => 8000, 'AuditionCommentDe' => 8000];

function audOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function audFail(string $msg, int $code = 400): never { audOut(['error' => $msg], $code); }

function audDir(): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/auditions';
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) audFail('Storage folder missing', 500);
    return $dir;
}

function audRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT * FROM Applicants WHERE id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: audFail('Applicant not found', 404);
}

function audLog(PDO $pdo, int $id, string $kind, ?string $subject, ?string $body, string $by): void {
    $pdo->prepare("INSERT INTO ApplicantActivity (ApplicantID, Kind, Subject, Body, created_at, created_by) VALUES (?, ?, ?, ?, NOW(), ?)")
        ->execute([$id, $kind, $subject !== null ? mb_substr($subject, 0, 255) : null, $body, $by]);
}

function audTrack($t): string { return isset(AUD_TRACKS[$t]) ? $t : 'section_leader'; }

/** Chöre, für die man vorsingen kann (mit Probenzeit für Mails). */
function audChoirs(PDO $pdo): array {
    $in = implode(',', array_fill(0, count(AUD_NOT_CHOIRS), '?'));
    $st = $pdo->prepare("SELECT id, Name, RehearsalDay, RehearsalTime FROM Choirs WHERE Name NOT IN ($in) ORDER BY Name");
    $st->execute(AUD_NOT_CHOIRS);
    return array_map(fn($c) => $c + ['Rehearsal' => audRehearsalText($c)], $st->fetchAll(PDO::FETCH_ASSOC));
}

/** „Wednesdays at 7:15 PM" aus RehearsalDay (0 = Sonntag, wie im Choir-Modul) und RehearsalTime. */
function audRehearsalText(array $c): string {
    $days = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
    $d = ($c['RehearsalDay'] ?? '') !== '' && isset($days[(int)$c['RehearsalDay']]) ? $days[(int)$c['RehearsalDay']] : '';
    $t = preg_match('/^(\d{1,2}):(\d{2})/', (string)($c['RehearsalTime'] ?? ''), $m) ? church_format_clock("$m[1]:$m[2]") : '';
    return trim($d . ($t ? ($d ? ' at ' : '') . $t : ''));
}

function audDirector(): array {
    require_once __DIR__ . '/config-helper.php';
    $cfg = AppConfig::instance();
    $name = trim((string)$cfg->get('music_director_name', '')) ?: trim((string)$cfg->get('automation_director_name', 'Music Director'));
    return ['name' => $name, 'title' => trim((string)$cfg->get('music_director_title', 'Music Director')),
            'church' => function_exists('church_identity') ? (church_identity()['full'] ?? '') : ''];
}

const AUD_EXP_KEYS = ['role', 'organization', 'period', 'details'];
const AUD_EDU_KEYS = ['degree', 'institution', 'year', 'honors'];

/** Liste von Einträgen säubern → JSON ('' wenn leer). Nur die erlaubten Schlüssel, Texte gekürzt. */
function audListJson($list, array $keys, int $max): string {
    $out = [];
    foreach (is_array($list) ? $list : [] as $e) {
        if (!is_array($e)) continue;
        $row = [];
        foreach ($keys as $k) $row[$k] = mb_substr(trim((string)($e[$k] ?? '')), 0, $k === 'details' ? 600 : 200);
        if (implode('', $row) !== '') $out[] = $row;
        if (count($out) >= $max) break;
    }
    return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : '';
}

/** Text aus einer .docx (word/document.xml) */
function audDocxText(string $path): string {
    $zip = new ZipArchive();
    if ($zip->open($path) !== true) return '';
    $xml = (string)$zip->getFromName('word/document.xml');
    $zip->close();
    $xml = preg_replace(['/<w:tab\/>/', '/<\/w:p>/', '/<w:br\/>/'], ["\t", "\n", "\n"], $xml);
    return trim(html_entity_decode(strip_tags($xml), ENT_QUOTES | ENT_XML1, 'UTF-8'));
}

/** KI liest den Lebenslauf. Füllt nur leere Felder (Nutzer-Eingaben bleiben). */
function audExtract(PDO $pdo, int $id): void {
    $row = audRow($pdo, $id);
    $set = fn(string $status, ?string $err = null) => $pdo->prepare("UPDATE Applicants SET AiStatus = ?, AiError = ? WHERE id = ?")->execute([$status, $err, $id]);
    try {
        $path = audDir() . '/' . basename((string)$row['CvFile']);
        if (!$row['CvFile'] || !is_file($path)) throw new RuntimeException('CV file missing');
        $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        $prompt = "This is the CV / résumé of someone applying to a Catholic parish music program, usually for a paid Section Leader position "
            . "(a professional singer who leads and supports one voice section of the choir). Read it and return ONLY a JSON object with these keys:\n"
            . "first_name, last_name, email, phone, city (city and state/country),\n"
            . "voice_part (one of: " . implode(', ', AUD_VOICES) . " — only as stated or clearly implied by the roles they sang; otherwise an empty string),\n"
            . "summary (2–3 sentences in English: who they are and what makes them relevant for leading a section in a church choir),\n"
            . "experience (array, newest first, at most 12 entries; each an object {\"role\", \"organization\", \"period\", \"details\"}: "
            . "role = what they did (e.g. member, soloist, section leader, teacher, competition prize), organization = choir/church/ensemble/company/competition, "
            . "period = years as written (e.g. 2023–2026, or empty), details = one short sentence with director, venues, tours or repertoire, or empty),\n"
            . "education (array; each an object {\"degree\", \"institution\", \"year\", \"honors\"}: degree or program, school, graduation year or years, honors or empty),\n"
            . "languages (comma-separated languages they speak or sing in, if mentioned).\n"
            . "Use only what the document says. Use an empty string or empty array for anything it does not contain.";
        require_once __DIR__ . '/claude-service.php';
        $ai = new ClaudeService();
        $opts = ['feature' => 'auditions-cv', 'max_tokens' => 1200, 'temperature' => 0.1, 'http_timeout' => 180];
        if ($ext === 'pdf') $raw = $ai->document(base64_encode(file_get_contents($path)), $prompt, $opts)['text'] ?? '';
        elseif (in_array($ext, ['jpg', 'jpeg', 'png'], true)) $raw = $ai->vision(base64_encode(file_get_contents($path)), AUD_EXT[$ext], $prompt, $opts)['text'] ?? '';
        else {
            $text = $ext === 'docx' ? audDocxText($path) : ($ext === 'txt' ? (string)file_get_contents($path) : '');
            if (trim($text) === '') throw new RuntimeException($ext === 'doc' ? 'Old .doc files cannot be read — please upload PDF or DOCX' : 'No text found in the file');
            $raw = $ai->ask($prompt . "\n\n--- CV ---\n" . mb_substr($text, 0, 60000), $opts);
        }
        if (!preg_match('/\{.*\}/s', (string)$raw, $m) || !is_array($j = json_decode($m[0], true))) throw new RuntimeException('AI answer could not be read');
        $s = fn($k, $max) => mb_substr(trim(is_array($j[$k] ?? '') ? implode("\n", $j[$k]) : (string)($j[$k] ?? '')), 0, $max);
        $voice = $s('voice_part', 20);
        $voice = in_array($voice, AUD_VOICES, true) ? $voice : '';
        $email = $s('email', 255);
        $vals = [
            'FirstName' => $s('first_name', 100), 'LastName' => $s('last_name', 100),
            'Email' => filter_var($email, FILTER_VALIDATE_EMAIL) ? $email : '', 'Phone' => $s('phone', 60), 'City' => $s('city', 160),
            'VoicePart' => $voice, 'Summary' => $s('summary', 5000),
            'Experience' => audListJson($j['experience'] ?? [], AUD_EXP_KEYS, 12),
            'EducationList' => audListJson($j['education'] ?? [], AUD_EDU_KEYS, 8),
            'Languages' => $s('languages', 255),
        ];
        $row = audRow($pdo, $id);   // frisch: der Nutzer kann schon getippt haben
        $upd = [];
        foreach ($vals as $k => $v) if ($v !== '' && trim((string)($row[$k] ?? '')) === '') $upd[$k] = $v;
        if ($upd) {
            $sql = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($upd)));
            $pdo->prepare("UPDATE Applicants SET $sql WHERE id = ?")->execute([...array_values($upd), $id]);
        }
        $set('done');
    } catch (Throwable $e) {
        error_log('[auditions] extract #' . $id . ': ' . $e->getMessage());
        $set('error', mb_substr($e->getMessage(), 0, 255));
    }
}

/** Antwort schicken und danach im Hintergrund weiterrechnen (Proxy kappt nach 60 s). */
function audRespondThen(array $data, callable $then): never {
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    if (function_exists('fastcgi_finish_request')) {
        fastcgi_finish_request();
        ignore_user_abort(true);
        @set_time_limit(0);
    }
    $then();
    exit;
}

/** Audition-Termine (POST round_*). */
function audRoundAction(PDO $pdo, string $action, array $in, string $login): never {
    $rid = (int)($in['roundId'] ?? 0);
    if ($action === 'round_save') {
        $r = (array)($in['round'] ?? []);
        $date = (string)($r['AuditionDate'] ?? '');
        $time = (string)($r['StartTime'] ?? '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) audFail('Please choose a date');
        if (!preg_match('/^\d{1,2}:\d{2}/', $time)) audFail('Please choose a start time');
        $title = mb_substr(trim((string)($r['Title'] ?? '')), 0, 160) ?: 'Auditions';
        // Kartenpunkt „33.631801, -117.877150" (aus Google Maps kopiert) oder leer
        $lat = $lng = null;
        if (preg_match('/^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/', (string)($r['Map'] ?? ''), $mm)) { $lat = (float)$mm[1]; $lng = (float)$mm[2]; }
        elseif (trim((string)($r['Map'] ?? '')) !== '') audFail('Map pin: please paste coordinates like 33.631801, -117.877150');
        $vals = [audTrack($r['Track'] ?? 'section_leader'), $title, $date, substr($time, 0, 5) . ':00',
                 max(5, min(120, (int)($r['SlotMinutes'] ?? 20))), max(1, min(60, (int)($r['SlotCount'] ?? 6))),
                 mb_substr(trim((string)($r['Location'] ?? '')), 0, 255) ?: null, $lat, $lng, mb_substr(trim((string)($r['Intro'] ?? '')), 0, 3000) ?: null,
                 arCleanProgram($pdo, $r['Program'] ?? []), !empty($r['IsTest']) ? 1 : 0, !empty($r['Closed']) ? 1 : 0];
        if ($rid > 0) {
            arRound($pdo, $rid) ?? audFail('Audition not found', 404);
            $pdo->prepare("UPDATE AuditionRounds SET Track = ?, Title = ?, AuditionDate = ?, StartTime = ?, SlotMinutes = ?, SlotCount = ?, Location = ?, MapLat = ?, MapLng = ?, Intro = ?, Program = ?, IsTest = ?, Closed = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([...$vals, $login, $rid]);
        } else {
            $pdo->prepare("INSERT INTO AuditionRounds (Track, Title, AuditionDate, StartTime, SlotMinutes, SlotCount, Location, MapLat, MapLng, Intro, Program, IsTest, Closed, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)")
                ->execute([...$vals, $login]);
            $rid = (int)$pdo->lastInsertId();
        }
        audOut(['ok' => true, 'id' => $rid]);
    }
    $round = arRound($pdo, $rid) ?? audFail('Audition not found', 404);
    if ($action === 'round_delete') {
        // Personen bleiben (nur vom Termin gelöst); Test-Personen gehen mit
        $pdo->prepare("UPDATE Applicants SET AuditionAt = IF(AuditionAt IN (" . implode(',', array_fill(0, count($round['Slots']), '?')) . "), NULL, AuditionAt), RoundID = NULL WHERE RoundID = ? AND IsTest = 0")
            ->execute([...$round['Slots'], $rid]);
        $pdo->prepare("DELETE x FROM ApplicantActivity x JOIN Applicants a ON a.id = x.ApplicantID WHERE a.RoundID = ? AND a.IsTest = 1")->execute([$rid]);
        $pdo->prepare("DELETE FROM Applicants WHERE RoundID = ? AND IsTest = 1")->execute([$rid]);
        $pdo->prepare("DELETE FROM AuditionRounds WHERE id = ?")->execute([$rid]);
        audOut(['ok' => true]);
    }
    if ($action === 'round_assign') {
        $ids = array_values(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($x) => $x > 0));
        if (!$ids) audFail('Nobody selected');
        $up = $pdo->prepare("UPDATE Applicants SET RoundID = ? WHERE id = ? AND Archived = 0");
        foreach ($ids as $aid) { $up->execute([$rid, $aid]); arEnsureToken($pdo, $aid); }
        audOut(['ok' => true]);
    }
    if ($action === 'round_add_test') {
        // Test-Personen mit der eigenen Adresse (nur für Test-Termine)
        if (empty($round['IsTest'])) audFail('Test people can only be added to a test audition');
        $email = trim((string)($in['email'] ?? '')) ?: (string)($_SESSION['user']['email'] ?? '');
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) audFail('Invalid email address');
        $names = (array)($in['people'] ?? []);
        $ins = $pdo->prepare("INSERT INTO Applicants (FirstName, LastName, Email, VoicePart, Position, Track, RoundID, IsTest, Status, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'contacted', NOW(), ?)");
        $n = 0;
        foreach (array_slice($names, 0, 20) as $p) {
            $fn = mb_substr(trim((string)($p['FirstName'] ?? '')), 0, 100);
            if ($fn === '') continue;
            $v = in_array($p['VoicePart'] ?? '', AUD_VOICES, true) ? $p['VoicePart'] : null;
            $ins->execute([$fn, mb_substr(trim((string)($p['LastName'] ?? '')), 0, 100) ?: null, $email, $v, AUD_TRACKS[$round['Track']] ?? 'Section Leader', $round['Track'], $rid, $login]);
            arEnsureToken($pdo, (int)$pdo->lastInsertId());
            $n++;
        }
        audOut(['ok' => true, 'added' => $n]);
    }
    $aid = (int)($in['id'] ?? 0);
    if ($action === 'round_unassign') {
        $a = audRow($pdo, $aid);
        if ((int)$a['RoundID'] !== $rid) audFail('Not part of this audition');
        if (!empty($a['IsTest'])) { $pdo->prepare("DELETE FROM ApplicantActivity WHERE ApplicantID = ?")->execute([$aid]); $pdo->prepare("DELETE FROM Applicants WHERE id = ?")->execute([$aid]); }
        else $pdo->prepare("UPDATE Applicants SET RoundID = NULL, AuditionAt = IF(AuditionAt IN (" . implode(',', array_fill(0, count($round['Slots']), '?')) . "), NULL, AuditionAt) WHERE id = ?")
                 ->execute([...$round['Slots'], $aid]);
        audOut(['ok' => true]);
    }
    if ($action === 'round_slot') {
        // Von Hand einteilen bzw. Zeit freigeben (slot = '' )
        $a = audRow($pdo, $aid);
        if ((int)$a['RoundID'] !== $rid) audFail('Not part of this audition');
        $slot = (string)($in['slot'] ?? '');
        if ($slot !== '') {
            if (!in_array($slot, $round['Slots'], true)) audFail('Unknown time');
            $t = $pdo->prepare("SELECT CONCAT(FirstName, ' ', COALESCE(LastName, '')) FROM Applicants WHERE RoundID = ? AND AuditionAt = ? AND id <> ? AND Archived = 0 LIMIT 1");
            $t->execute([$rid, $slot, $aid]);
            if ($other = $t->fetchColumn()) audFail(trim($other) . ' already has this time');
        }
        $pdo->prepare("UPDATE Applicants SET AuditionAt = ?, Status = IF(? IS NOT NULL AND Status IN ('new','contacted'), 'audition', Status) WHERE id = ?")
            ->execute([$slot ?: null, $slot ?: null, $aid]);
        audLog($pdo, $aid, 'booking', $slot ? 'Time set by the music office: ' . arDayText($round['AuditionDate']) . ' at ' . arTimeText($slot) : 'Time cleared by the music office', null, $login);
        audOut(['ok' => true]);
    }
    if ($action === 'round_send') {
        // Persönliche Links verschicken: {firstName} und {link} im Text, Link zusätzlich als Knopf
        $subject = trim((string)($in['subject'] ?? ''));
        $body = trim((string)($in['body'] ?? ''));
        if ($subject === '' || $body === '') audFail('Subject and message are required');
        $ids = array_values(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($x) => $x > 0));
        if (!$ids) audFail('Nobody selected');
        require_once __DIR__ . '/mail-helper.php';
        $sig = null;
        if (!empty($in['signature'])) { require_once __DIR__ . '/email-signature-lib.php'; $sig = esForUser($pdo, (int)($_SESSION['user']['id'] ?? 0)); }
        $sent = 0; $failed = [];
        foreach ($ids as $aid) {
            $a = audRow($pdo, $aid);
            $nm = trim($a['FirstName'] . ' ' . $a['LastName']);
            if ((int)$a['RoundID'] !== $rid) { $failed[] = "$nm (not part of this audition)"; continue; }
            $to = trim((string)$a['Email']);
            if (!filter_var($to, FILTER_VALIDATE_EMAIL)) { $failed[] = "$nm (no email)"; continue; }
            $link = arBookingUrl(arEnsureToken($pdo, $aid));
            $txt = arFillInvite($body, $a, $link, $round);
            $subj = strtr($subject, ['{firstName}' => trim((string)$a['FirstName'])]);
            $h = htmlspecialchars($txt, ENT_QUOTES, 'UTF-8');
            $h = str_replace(htmlspecialchars($link, ENT_QUOTES, 'UTF-8'), '<a href="' . htmlspecialchars($link, ENT_QUOTES, 'UTF-8') . '">' . htmlspecialchars($link, ENT_QUOTES, 'UTF-8') . '</a>', $h);
            $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br($h)
                . '<p style="margin:20px 0"><a href="' . htmlspecialchars($link, ENT_QUOTES, 'UTF-8') . '" style="display:inline-block;padding:11px 20px;background:#1f3a63;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Choose my audition time</a></p></div>';
            $text = $txt;
            if ($sig) { $html .= $sig['html']; $text .= "\n\n" . $sig['text']; }
            $res = sendChurchMail([$to], mb_substr($subj, 0, 200), $html, $text, ['asUser' => (int)($_SESSION['user']['id'] ?? 0), 'noFamilyCopy' => true]);
            if (empty($res['ok'])) { $failed[] = "$nm (" . ($res['error'] ?? 'error') . ')'; continue; }
            audLog($pdo, $aid, 'email', $subj, $txt, $login);
            $pdo->prepare("UPDATE Applicants SET BookingSentAt = ?, Status = IF(Status = 'new', 'contacted', Status) WHERE id = ?")->execute([arNow(), $aid]);
            $sent++;
        }
        // Text als Vorlage für weitere Einladungen zu diesem Termin merken
        $pdo->prepare("UPDATE AuditionRounds SET InviteSubject = ?, InviteBody = ? WHERE id = ?")->execute([mb_substr($subject, 0, 200), $body, $rid]);
        audOut(['ok' => true, 'sent' => $sent, 'failed' => $failed]);
    }
    audFail('Unknown action');
}

try {
    if ($method === 'GET') {
        $action = (string)($_GET['action'] ?? 'list');
        if ($action === 'list') {
            $arch = !empty($_GET['archived']) ? 1 : 0;
            $track = audTrack($_GET['track'] ?? 'section_leader');
            $st = $pdo->prepare("SELECT a.id, a.FirstName, a.LastName, a.Email, a.Phone, a.City, a.VoicePart, a.Position, a.Track, a.ChoirID, a.Status, a.Archived,
                                        a.AuditionAt, a.Rating, a.Summary, a.CvName, a.AiStatus, a.created_at,
                                        a.ChoralExperience, a.VoiceStudyYears, a.Instruments, a.ChurchYears, a.Comments, a.VoiceRange, a.VoiceQuality, a.Intonation, a.PartAssigned,
                                        a.AuditionComment, a.AuditionCommentDe,
                                        (SELECT MAX(created_at) FROM ApplicantActivity x WHERE x.ApplicantID = a.id AND x.Kind = 'email') AS LastContact
                                   FROM Applicants a WHERE a.Archived = ? AND a.Track = ? AND a.IsTest = 0 ORDER BY a.created_at DESC, a.id DESC");
            $st->execute([$arch, $track]);
            $c = $pdo->prepare("SELECT Archived, COUNT(*) n FROM Applicants WHERE Track = ? AND IsTest = 0 GROUP BY Archived");
            $c->execute([$track]);
            $counts = $c->fetchAll(PDO::FETCH_KEY_PAIR);
            $tc = $pdo->query("SELECT Track, COUNT(*) n FROM Applicants WHERE Archived = 0 AND IsTest = 0 GROUP BY Track")->fetchAll(PDO::FETCH_KEY_PAIR);
            audOut(['applicants' => $st->fetchAll(PDO::FETCH_ASSOC), 'counts' => ['active' => (int)($counts[0] ?? 0), 'archived' => (int)($counts[1] ?? 0)],
                    'trackCounts' => ['section_leader' => (int)($tc['section_leader'] ?? 0), 'choir' => (int)($tc['choir'] ?? 0)],
                    'statuses' => AUD_STATUSES, 'voices' => AUD_VOICES, 'choirs' => audChoirs($pdo), 'director' => audDirector()]);
        }
        if ($action === 'calendar') {
            // Vorsinge-Termine für Services (nur Admin — die Datei prüft das oben)
            $from = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['from'] ?? '')) ? $_GET['from'] : church_today('-60 days');
            $to = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['to'] ?? '')) ? $_GET['to'] : church_today('+400 days');
            $st = $pdo->prepare("SELECT a.id, a.FirstName, a.LastName, a.VoicePart, a.Track, a.Status, a.AuditionAt, c.Name AS ChoirName
                                   FROM Applicants a LEFT JOIN Choirs c ON c.id = a.ChoirID
                                  WHERE a.Archived = 0 AND a.IsTest = 0 AND a.AuditionAt IS NOT NULL AND DATE(a.AuditionAt) BETWEEN ? AND ? ORDER BY a.AuditionAt");
            $st->execute([$from, $to]);
            audOut(['auditions' => $st->fetchAll(PDO::FETCH_ASSOC)]);
        }
        if ($action === 'rounds') {
            $st = $pdo->prepare("SELECT r.id, r.Track, r.Title, r.AuditionDate, r.StartTime, r.SlotMinutes, r.SlotCount, r.IsTest, r.Closed,
                                        (SELECT COUNT(*) FROM Applicants a WHERE a.RoundID = r.id AND a.Archived = 0) AS Invited,
                                        (SELECT COUNT(*) FROM Applicants a WHERE a.RoundID = r.id AND a.Archived = 0 AND a.AuditionAt IS NOT NULL) AS Booked
                                   FROM AuditionRounds r WHERE r.Track = ? ORDER BY r.AuditionDate DESC, r.id DESC");
            $st->execute([audTrack($_GET['track'] ?? 'section_leader')]);
            audOut(['rounds' => $st->fetchAll(PDO::FETCH_ASSOC)]);
        }
        if ($action === 'round') {
            $r = arRound($pdo, (int)($_GET['id'] ?? 0)) ?? audFail('Audition not found', 404);
            $st = $pdo->prepare("SELECT a.id, a.FirstName, a.LastName, a.Email, a.Phone, a.VoicePart, a.Status, a.AuditionAt, a.BookingToken, a.BookingSentAt, a.BookedAt, a.IsTest, a.CvFile IS NOT NULL AS HasCv, a.CvMime, a.CvName,
                                        a.AuditionComment, a.AuditionCommentDe,
                                        (SELECT Subject FROM ApplicantActivity x WHERE x.ApplicantID = a.id AND x.Kind = 'booking' ORDER BY x.id DESC LIMIT 1) AS LastBooking
                                   FROM Applicants a WHERE a.RoundID = ? AND a.Archived = 0 ORDER BY a.AuditionAt IS NULL, a.AuditionAt, a.LastName, a.FirstName");
            $st->execute([(int)$r['id']]);
            $people = array_map(function ($p) {
                $p['Link'] = $p['BookingToken'] ? arBookingUrl($p['BookingToken']) : null;
                unset($p['BookingToken']);
                return $p;
            }, $st->fetchAll(PDO::FETCH_ASSOC));
            audOut(['round' => $r, 'people' => $people, 'director' => audDirector()]);
        }
        if ($action === 'work_search') {
            $q = trim((string)($_GET['q'] ?? ''));
            if (mb_strlen($q) < 2) audOut(['works' => []]);
            $like = '%' . str_replace(['%', '_'], ['\\%', '\\_'], $q) . '%';
            $st = $pdo->prepare("SELECT w.id, w.Title, TRIM(CONCAT(COALESCE(c.FirstName, ''), ' ', COALESCE(c.LastName, ''))) AS Composer
                                   FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
                                  WHERE w.Title LIKE ? OR c.LastName LIKE ? OR CONCAT(w.Title, ' ', COALESCE(c.LastName, '')) LIKE ?
                                  ORDER BY (SELECT COUNT(*) FROM Files f WHERE f.WorksID = w.id) = 0, w.Title LIMIT 15");
            $st->execute([$like, $like, $like]);
            $works = $st->fetchAll(PDO::FETCH_ASSOC);
            $fs = $pdo->prepare("SELECT id, FileName FROM Files WHERE WorksID = ? ORDER BY FileName");
            foreach ($works as &$w) {
                $fs->execute([(int)$w['id']]);
                $w['Files'] = array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['FileName'], 'label' => arFileLabel((string)$f['FileName'])], $fs->fetchAll(PDO::FETCH_ASSOC));
            }
            unset($w);
            audOut(['works' => $works]);
        }
        if ($action === 'round_file') {
            // Noten des Programms für das Booklet (nur Dateien, die das Programm freigibt)
            $r = arRound($pdo, (int)($_GET['roundId'] ?? 0)) ?? audFail('Audition not found', 404);
            $fid = (int)($_GET['fileId'] ?? 0);
            if (!in_array($fid, arProgramFileIds($r, true), true)) audFail('File not in this program', 404);
            header_remove('Content-Type');
            arStreamFile($pdo, $fid);
        }
        if ($action === 'cv_text') {
            // Lebenslauf als Text (Word/Text) — fürs Booklet, wenn es kein PDF/Bild ist
            $row = audRow($pdo, (int)($_GET['id'] ?? 0));
            $path = audDir() . '/' . basename((string)$row['CvFile']);
            if (!$row['CvFile'] || !is_file($path)) audFail('CV file missing', 404);
            $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
            $text = $ext === 'docx' ? audDocxText($path) : ($ext === 'txt' ? (string)file_get_contents($path) : '');
            audOut(['text' => mb_substr($text, 0, 60000)]);
        }
        if ($action === 'work_files') {
            $fs = $pdo->prepare("SELECT id, FileName FROM Files WHERE WorksID = ? ORDER BY FileName");
            $fs->execute([(int)($_GET['workId'] ?? 0)]);
            audOut(['files' => array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['FileName'], 'label' => arFileLabel((string)$f['FileName'])], $fs->fetchAll(PDO::FETCH_ASSOC))]);
        }
        $id = (int)($_GET['id'] ?? 0);
        if ($action === 'get') {
            $row = audRow($pdo, $id);
            $st = $pdo->prepare("SELECT id, Kind, Subject, Body, created_at, created_by FROM ApplicantActivity WHERE ApplicantID = ? ORDER BY created_at DESC, id DESC");
            $st->execute([$id]);
            audOut(['applicant' => $row, 'activity' => $st->fetchAll(PDO::FETCH_ASSOC)]);
        }
        if ($action === 'annotations') {
            $st = $pdo->prepare("SELECT CvAnnotations FROM Applicants WHERE id = ?");
            $st->execute([$id]);
            $a = json_decode((string)$st->fetchColumn(), true);
            audOut(['annotations' => is_array($a) ? $a : null]);
        }
        if ($action === 'cv') {
            $row = audRow($pdo, $id);
            $path = audDir() . '/' . basename((string)$row['CvFile']);
            if (!$row['CvFile'] || !is_file($path)) audFail('CV file missing', 404);
            header_remove('Content-Type');
            header('Content-Type: ' . ($row['CvMime'] ?: 'application/octet-stream'));
            header('X-Content-Type-Options: nosniff');
            header('X-Frame-Options: SAMEORIGIN');   // Vorschau im Detail-Fenster (iframe)
            // Kein CSP hier: Chromes PDF-Vorschau im iframe würde sonst blockiert (Typ steht fest, nosniff gesetzt)
            $name = preg_replace('/[^\w.\- ]+/u', '_', (string)$row['CvName']) ?: 'cv';
            header('Content-Disposition: ' . (!empty($_GET['download']) ? 'attachment' : 'inline') . '; filename="' . $name . '"');
            header('Content-Length: ' . filesize($path));
            readfile($path);
            exit;
        }
        audFail('Unknown action');
    }

    // ---- POST ----
    if (($_POST['action'] ?? '') === 'upload') {
        $f = $_FILES['file'] ?? null;
        if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) audFail('Upload failed' . ($f ? ' (code ' . $f['error'] . ')' : ''));
        $orig = mb_substr(basename((string)$f['name']), 0, 200);
        $ext = strtolower(pathinfo($orig, PATHINFO_EXTENSION));
        if (!isset(AUD_EXT[$ext])) audFail('Please upload PDF, Word (DOCX), text or an image (JPG/PNG)');
        if ($f['size'] > 8 * 1024 * 1024) audFail('The file is larger than 8 MB');
        $track = audTrack($_POST['track'] ?? 'section_leader');
        $pdo->prepare("INSERT INTO Applicants (Position, Track, Status, AiStatus, CvName, CvMime, CvSize, created_at, created_by) VALUES (?, ?, 'new', 'pending', ?, ?, ?, NOW(), ?)")
            ->execute([AUD_TRACKS[$track], $track, $orig, AUD_EXT[$ext], (int)$f['size'], $login]);
        $id = (int)$pdo->lastInsertId();
        $file = $id . '-' . bin2hex(random_bytes(6)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], audDir() . '/' . $file)) {
            $pdo->prepare("DELETE FROM Applicants WHERE id = ?")->execute([$id]);
            audFail('Could not store the file', 500);
        }
        @chmod(audDir() . '/' . $file, 0640);
        $pdo->prepare("UPDATE Applicants SET CvFile = ? WHERE id = ?")->execute([$file, $id]);
        audLog($pdo, $id, 'upload', 'CV uploaded', $orig, $login);
        audRespondThen(['ok' => true, 'id' => $id], fn() => audExtract($pdo, $id));
    }

    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    $id = (int)($in['id'] ?? 0);
    if ($action === 'create') {
        // Ohne Lebenslauf anlegen (v. a. Chor: Anmeldung per Telefon/Mail/nach der Messe)
        $track = audTrack($in['track'] ?? 'choir');
        $first = mb_substr(trim((string)($in['FirstName'] ?? '')), 0, 100);
        $last = mb_substr(trim((string)($in['LastName'] ?? '')), 0, 100);
        if ($first === '' && $last === '') audFail('Please enter a name');
        $email = trim((string)($in['Email'] ?? ''));
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) audFail('Invalid email address');
        $voice = trim((string)($in['VoicePart'] ?? ''));
        if ($voice !== '' && !in_array($voice, AUD_VOICES, true)) audFail('Invalid voice part');
        $choir = (int)($in['ChoirID'] ?? 0) ?: null;
        $pdo->prepare("INSERT INTO Applicants (FirstName, LastName, Email, Phone, VoicePart, Position, Track, ChoirID, Status, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', NOW(), ?)")
            ->execute([$first ?: null, $last ?: null, $email ?: null, mb_substr(trim((string)($in['Phone'] ?? '')), 0, 60) ?: null, $voice ?: null, AUD_TRACKS[$track], $track, $choir, $login]);
        $nid = (int)$pdo->lastInsertId();
        audLog($pdo, $nid, 'note', 'Added without CV', null, $login);
        audOut(['ok' => true, 'id' => $nid]);
    }
    if (str_starts_with($action, 'round_')) audRoundAction($pdo, $action, $in, $login);
    $row = audRow($pdo, $id);

    switch ($action) {
        case 'update': {
            $f = (array)($in['fields'] ?? []);
            $set = []; $vals = [];
            foreach (AUD_FIELDS as $k => $max) {
                if (!array_key_exists($k, $f)) continue;
                $v = trim((string)$f[$k]);
                if ($k === 'Email' && $v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) audFail('Invalid email address');
                if ($k === 'VoicePart' && $v !== '' && !in_array($v, AUD_VOICES, true)) audFail('Invalid voice part');
                $set[] = "`$k` = ?"; $vals[] = $v === '' ? null : mb_substr($v, 0, $max);
            }
            foreach (['Experience' => [AUD_EXP_KEYS, 30], 'EducationList' => [AUD_EDU_KEYS, 15]] as $k => [$keys, $max]) {
                if (!array_key_exists($k, $f)) continue;
                $json = audListJson($f[$k], $keys, $max);
                $set[] = "`$k` = ?"; $vals[] = $json === '' ? null : $json;
            }
            if (array_key_exists('Track', $f)) { $set[] = '`Track` = ?'; $vals[] = audTrack($f['Track']); }
            if (array_key_exists('ChoirID', $f)) { $set[] = '`ChoirID` = ?'; $vals[] = (int)$f['ChoirID'] ?: null; }
            if (array_key_exists('Status', $f)) {
                if (!in_array($f['Status'], AUD_STATUSES, true)) audFail('Invalid status');
                $set[] = '`Status` = ?'; $vals[] = $f['Status'];
                if ($f['Status'] !== $row['Status']) audLog($pdo, $id, 'status', 'Status: ' . $f['Status'], null, $login);
            }
            if (array_key_exists('AuditionAt', $f)) {
                $v = trim((string)$f['AuditionAt']);
                if ($v !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/', $v)) audFail('Invalid audition date');
                $set[] = '`AuditionAt` = ?'; $vals[] = $v === '' ? null : $v;
            }
            if (array_key_exists('Rating', $f)) {
                $r = (int)$f['Rating'];
                $set[] = '`Rating` = ?'; $vals[] = $r >= 1 && $r <= 5 ? $r : null;
            }
            if (!$set) audOut(['applicant' => $row]);
            $pdo->prepare("UPDATE Applicants SET " . implode(', ', $set) . ", modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([...$vals, $login, $id]);
            audOut(['applicant' => audRow($pdo, $id)]);
        }
        case 'reextract':
            $pdo->prepare("UPDATE Applicants SET AiStatus = 'pending', AiError = NULL WHERE id = ?")->execute([$id]);
            audRespondThen(['ok' => true], fn() => audExtract($pdo, $id));
        case 'archive': {
            $a = !empty($in['archived']) ? 1 : 0;
            $pdo->prepare("UPDATE Applicants SET Archived = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$a, $login, $id]);
            audLog($pdo, $id, 'status', $a ? 'Archived' : 'Restored from archive', null, $login);
            audOut(['ok' => true]);
        }
        case 'delete': {
            if ($row['CvFile']) @unlink(audDir() . '/' . basename((string)$row['CvFile']));
            $pdo->prepare("DELETE FROM ApplicantActivity WHERE ApplicantID = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM Applicants WHERE id = ?")->execute([$id]);
            audOut(['ok' => true]);
        }
        case 'save_annotations': {
            // Markierungen im Lebenslauf (PdfAnnotator), Koordinaten normiert je Seite
            $json = json_encode($in['annotations'] ?? new stdClass(), JSON_UNESCAPED_UNICODE);
            if (strlen($json) > 2 * 1024 * 1024) audFail('Too many markings');
            $pdo->prepare("UPDATE Applicants SET CvAnnotations = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$json, $login, $id]);
            audOut(['ok' => true]);
        }
        case 'translate_comment': {
            // Kommentar vom Vorsingen: deutsch tippen → Knopf → Englisch. Original bleibt in AuditionCommentDe.
            $text = trim((string)($in['text'] ?? ''));
            if ($text === '') audFail('Please type a comment first');
            $text = mb_substr($text, 0, 8000);
            $prompt = "Translate these notes into natural American English. A church music director wrote them during a singing audition"
                . " (about the applicant's voice, musicianship and impression); they are mostly German and may contain English words.\n"
                . "Keep the meaning, tone and brevity, keep names, musical terms and abbreviations, keep line breaks and bullet points."
                . " If the text is already English, return it unchanged.\nReturn ONLY the translation, nothing else.\n\n--- NOTES ---\n" . $text;
            require_once __DIR__ . '/claude-service.php';
            $en = trim((new ClaudeService())->ask($prompt, ['feature' => 'auditions-translate', 'max_tokens' => 2000, 'temperature' => 0.2]));
            if ($en === '') audFail('The translation came back empty — please try again', 502);
            $en = mb_substr($en, 0, 8000);
            $pdo->prepare("UPDATE Applicants SET AuditionComment = ?, AuditionCommentDe = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([$en, $text, $login, $id]);
            audOut(['comment' => $en, 'original' => $text]);
        }
        case 'note': {
            $body = trim((string)($in['body'] ?? ''));
            if ($body === '') audFail('Empty note');
            audLog($pdo, $id, 'note', null, mb_substr($body, 0, 5000), $login);
            audOut(['ok' => true]);
        }
        case 'email': {
            $to = trim((string)$row['Email']);
            if (!filter_var($to, FILTER_VALIDATE_EMAIL)) audFail('This applicant has no valid email address');
            $subject = trim((string)($in['subject'] ?? ''));
            $body = trim((string)($in['body'] ?? ''));
            if ($subject === '' || $body === '') audFail('Subject and message are required');
            require_once __DIR__ . '/mail-helper.php';
            $html = '<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">' . nl2br(htmlspecialchars($body, ENT_QUOTES, 'UTF-8')) . '</div>';
            $text = $body;
            // Eigene Signatur (Dashboard → Edit Profile) anhängen
            if (!empty($in['signature'])) {
                require_once __DIR__ . '/email-signature-lib.php';
                if ($sig = esForUser($pdo, (int)($_SESSION['user']['id'] ?? 0))) { $html .= $sig['html']; $text .= "\n\n" . $sig['text']; }
            }
            $res = sendChurchMail([$to], mb_substr($subject, 0, 200), $html, $text, ['asUser' => (int)($_SESSION['user']['id'] ?? 0)]);   // vom eigenen Google-Konto
            if (empty($res['ok'])) audFail(($res['http'] ?? 0) === 403 ? $res['error'] : 'Email could not be sent: ' . ($res['error'] ?? 'unknown error'), ($res['http'] ?? 0) === 403 ? 403 : 502);
            audLog($pdo, $id, 'email', $subject, $body, $login);
            if ($row['Status'] === 'new') $pdo->prepare("UPDATE Applicants SET Status = 'contacted' WHERE id = ?")->execute([$id]);
            audOut(['ok' => true]);
        }
        case 'draft_email': {
            // KI-Entwurf — der Nutzer prüft und ändert ihn vor dem Senden
            $purposes = [
                'received' => 'confirm that we received their application and will be in touch soon',
                'invite' => 'invite them to an audition' . ($row['AuditionAt'] ? ' on ' . church_format_wall((string)$row['AuditionAt'], 'l, F j, Y \a\t g:i A') . ' (use exactly this date and time)' : ' and ask which of a few dates would suit them (do not name specific dates)'),
                'info' => 'ask them for more information (for example recordings, repertoire list or availability)',
                'offer' => 'offer them the Section Leader position and suggest a short conversation about the next steps',
                'decline' => 'thank them sincerely and let them know kindly that we will not move forward this time; keep the door open for the future',
            ];
            $isChoir = ($row['Track'] ?? '') === 'choir';
            $choirInfo = '';
            if ($isChoir) {
                $c = $row['ChoirID'] ? $pdo->query("SELECT Name, RehearsalDay, RehearsalTime FROM Choirs WHERE id = " . (int)$row['ChoirID'])->fetch(PDO::FETCH_ASSOC) : null;
                $choirName = $c['Name'] ?? 'our parish choir';
                $reh = $c ? audRehearsalText($c) : '';
                $choirInfo = $reh !== '' ? " Rehearsals are on {$reh} (use exactly this)." : '';
                $purposes['offer'] = "warmly welcome them to the {$choirName} and invite them to their first rehearsal" . ($choirInfo ? '' : ' (do not invent a time)');
                $purposes['invite'] = str_replace('invite them to an audition', 'invite them to a short, relaxed voice check / audition', $purposes['invite']);
            }
            $purpose = $purposes[(string)($in['purpose'] ?? '')] ?? audFail('Unknown purpose');
            $d = audDirector();
            $extra = trim((string)($in['extra'] ?? ''));
            $prompt = "Write a short, warm and professional email from {$d['name']}, {$d['title']}" . ($d['church'] ? " at {$d['church']}" : '')
                . ($isChoir ? ", to someone who would like to sing in the parish choir as a volunteer ({$choirName}). Purpose: {$purpose}.{$choirInfo}\n"
                            : ", to an applicant for the " . ($row['Position'] ?: 'Section Leader') . " position. Purpose: {$purpose}.\n")
                . "Applicant: " . trim($row['FirstName'] . ' ' . $row['LastName']) . ($row['VoicePart'] ? ", {$row['VoicePart']}" : '') . ".\n"
                . ($extra !== '' ? "Also take this into account: {$extra}\n" : '')
                . "Address them by first name. Plain text only, American English, no placeholders in brackets. "
                . (!empty($in['ownSignature']) ? "End with a closing phrase such as \"Warm regards,\" but no name — the sender's signature is added separately.\n" : "Sign with {$d['name']}.\n")
                . "Return ONLY JSON: {\"subject\": \"…\", \"body\": \"…\"}";
            require_once __DIR__ . '/claude-service.php';
            $raw = (new ClaudeService())->ask($prompt, ['feature' => 'auditions-email', 'max_tokens' => 700, 'temperature' => 0.7]);
            if (!preg_match('/\{.*\}/s', $raw, $m) || !is_array($j = json_decode($m[0], true)) || empty($j['body'])) audFail('The AI draft could not be read — please try again', 502);
            audOut(['subject' => (string)($j['subject'] ?? ''), 'body' => (string)$j['body']]);
        }
    }
    audFail('Unknown action');
} catch (Throwable $e) {
    error_log('[auditions] ' . $e->getMessage());
    audFail('Server error: ' . $e->getMessage(), 500);
}
