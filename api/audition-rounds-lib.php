<?php
/**
 * api/audition-rounds-lib.php — Audition-Termine mit persönlichem Buchungslink (seit 08.10.2026, Migration 175).
 *
 * Ein Termin (AuditionRounds) hat Datum, Startzeit, Raster (SlotMinutes × SlotCount), Ort, Einleitungstext und
 * ein Programm (JSON: [{title, composer, note, workId, files:[{id, label}]}] — Stücke aus dem Archiv).
 * Eingeladene Personen hängen über Applicants.RoundID daran; jede bekommt einen eigenen Link
 * (Applicants.BookingToken, api/audition-book.php), wählt dort eine freie Zeit (= Applicants.AuditionAt)
 * und lädt die Noten. Verwaltet wird alles in api/auditions.php (nur Admin).
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';

/** „Octavo - Dixit Maria (1350).pdf" → „Octavo" (Archiv-Dateinamen beginnen mit dem Typ). */
function arFileLabel(string $fileName): string {
    $t = trim((string)preg_replace('/\s+-\s+.*$/s', '', $fileName));
    return $t !== '' && $t !== $fileName ? str_replace('Piano-Organ', 'Piano/Organ', $t) : 'Music';
}

function arRound(PDO $pdo, int $id): ?array {
    $st = $pdo->prepare("SELECT * FROM AuditionRounds WHERE id = ?");
    $st->execute([$id]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    return $r ? arDecorate($r) : null;
}

/** Programm dekodieren und Zeit-Raster anhängen. */
function arDecorate(array $r): array {
    $p = json_decode((string)($r['Program'] ?? ''), true);
    $r['Program'] = is_array($p) ? array_values($p) : [];
    $r['Slots'] = arSlots($r);
    return $r;
}

/** Stimmen, die ein Programmpunkt für Doppel-Bewerbungen („Soprano/Alto") festlegen kann. */
const AR_PARTS = ['Soprano', 'Mezzo-soprano', 'Alto', 'Tenor', 'Baritone', 'Bass'];

/** Bewirbt sich für zwei Stimmen? („Soprano/Alto") */
function arIsDual(?string $voice): bool { return str_contains((string)$voice, '/'); }

/**
 * Hinweis für Doppel-Bewerbungen aus dem Programm (Feld part), z. B.
 * „Since you are applying for both soprano and alto, please sing soprano in piece 2 and alto in pieces 3 and 4." — sonst ''.
 */
function arVoiceNote(array $round, ?string $voice): string {
    if (!arIsDual($voice)) return arVoiceNoteGeneral($round);
    $by = [];
    foreach ($round['Program'] as $i => $it) if (!empty($it['part'])) $by[$it['part']][] = $i + 1;
    if (!$by) return '';
    $list = fn(array $n) => count($n) === 1 ? "piece {$n[0]}" : 'pieces ' . implode(', ', array_slice($n, 0, -1)) . ' and ' . end($n);
    $parts = [];
    foreach ($by as $p => $nums) $parts[] = strtolower($p) . ' in ' . $list($nums);
    $both = implode(' and ', array_map('strtolower', array_map('trim', explode('/', (string)$voice))));
    return 'Since you are applying for both ' . $both . ', please sing ' . implode(' and ', $parts) . '.';
}

/**
 * Hinweis für alle anderen (Nutzerwunsch 08.10.2026), z. B. „If you are a soprano and would also like to apply for the
 * alto position, please sing the alto part in piece 3 (Dixit Maria) and piece 4 (Sight-reading)." — nur bei genau zwei Stimmen.
 */
function arVoiceNoteGeneral(array $round): string {
    $base = null; $other = []; 
    foreach ($round['Program'] as $i => $it) {
        if (empty($it['part'])) continue;
        $base ??= $it['part'];
        if ($it['part'] !== $base) $other[$it['part']][] = 'piece ' . ($i + 1) . ' (' . $it['title'] . ')';
    }
    if (!$base || count($other) !== 1) return '';
    $voice = array_key_first($other);
    $items = $other[$voice];
    $list = count($items) === 1 ? $items[0] : implode(', ', array_slice($items, 0, -1)) . ' and ' . end($items);
    $a = preg_match('/^[aeiou]/i', $base) ? 'an' : 'a';
    return "If you are $a " . strtolower($base) . ' and would also like to apply for the ' . strtolower($voice) . ' position, please sing the ' . strtolower($voice) . " part in $list.";
}

/** Einladungstext für eine Person: {firstName}, {link}, {voiceNote} (Zeile fällt weg, wenn leer). */
function arFillInvite(string $text, array $a, string $link, array $round): string {
    $note = arVoiceNote($round, $a['VoicePart'] ?? '');
    if ($note === '') $text = preg_replace('/^[ \t]*\{voiceNote\}[ \t]*\R?/m', '', $text);
    $text = strtr($text, ['{firstName}' => trim((string)($a['FirstName'] ?? '')) ?: 'there', '{link}' => $link, '{voiceNote}' => $note]);
    return trim(preg_replace("/\n{3,}/", "\n\n", $text));
}

/** Alle Zeiten des Termins als 'Y-m-d H:i:s' (Ortszeit der Kirche, wie AuditionAt). */
function arSlots(array $r): array {
    $out = [];
    // Wanduhrzeit: im UTC-Rahmen rechnen (keine Zeitumstellung dazwischen)
    try { $start = new DateTimeImmutable(substr((string)$r['AuditionDate'], 0, 10) . ' ' . substr((string)$r['StartTime'], 0, 5), new DateTimeZone('UTC')); }
    catch (Exception) { return []; }
    $step = max(5, (int)$r['SlotMinutes']);
    for ($i = 0, $n = max(1, min(60, (int)$r['SlotCount'])); $i < $n; $i++) $out[] = $start->modify('+' . ($i * $step) . ' minutes')->format('Y-m-d H:i:s');
    return $out;
}

/** Eigenen Link der Person sicherstellen (einmal erzeugt, bleibt gleich — „Copy link" und erneutes Senden). */
function arEnsureToken(PDO $pdo, int $applicantId): string {
    $st = $pdo->prepare("SELECT BookingToken FROM Applicants WHERE id = ?");
    $st->execute([$applicantId]);
    $t = (string)$st->fetchColumn();
    if (preg_match('/^[a-f0-9]{48}$/', $t)) return $t;
    $t = bin2hex(random_bytes(24));
    $pdo->prepare("UPDATE Applicants SET BookingToken = ? WHERE id = ?")->execute([$t, $applicantId]);
    return $t;
}

function arBaseUrl(): string {
    return function_exists('church_identity') ? rtrim((string)church_identity()['url'], '/') : '';
}

function arBookingUrl(string $token): string {
    return arBaseUrl() . '/api/audition-book.php?k=' . $token;
}

function arTz(): DateTimeZone {
    return church_tz();
}

/** Jetzt in Ortszeit der Kirche (BookedAt/BookingSentAt — wie AuditionAt, nicht Server-Zeit). */
function arNow(): string { return church_now()->format('Y-m-d H:i:s'); }

/** „Monday, October 19" */
function arDayText(string $date): string { return church_format_day($date, 'l, F j'); }
/** „7:20 PM" */
function arTimeText(string $dt): string { return church_format_wall($dt, 'g:i A'); }

/** Ist die Zeit schon vorbei? (Buchen/Ändern nur vorher) */
function arIsPast(string $dt): bool {
    return new DateTimeImmutable($dt, church_tz()) <= church_now();
}

/** Datei-IDs, die das Programm zum Herunterladen freigibt. */
function arProgramFileIds(array $round, bool $withSecret = false): array {
    $ids = [];
    // secret = nur fürs Booklet (z. B. das Vom-Blatt-Stück) — die Bewerber sehen und laden es nicht
    foreach ($round['Program'] as $item) if ($withSecret || empty($item['secret'])) foreach ((array)($item['files'] ?? []) as $f) if ((int)($f['id'] ?? 0) > 0) $ids[] = (int)$f['id'];
    return array_values(array_unique($ids));
}

/** Programm säubern (aus dem Editor): Texte gekürzt, Dateien nur, wenn sie zum Werk gehören. */
function arCleanProgram(PDO $pdo, $list): string {
    $out = [];
    $chk = $pdo->prepare("SELECT id, FileName, FileTypes FROM Files WHERE id = ? AND WorksID = ?");
    $wq = $pdo->prepare("SELECT Title FROM Works WHERE id = ?");
    $wt = function (int $id) use ($wq) { $wq->execute([$id]); return $wq->fetchColumn(); };
    foreach (is_array($list) ? array_slice($list, 0, 12) : [] as $it) {
        if (!is_array($it)) continue;
        $title = mb_substr(trim((string)($it['title'] ?? '')), 0, 160);
        if ($title === '') continue;
        $workId = (int)($it['workId'] ?? 0);
        $files = [];
        if ($workId > 0) foreach (array_slice((array)($it['files'] ?? []), 0, 8) as $f) {
            $chk->execute([(int)($f['id'] ?? 0), $workId]);
            if ($row = $chk->fetch(PDO::FETCH_ASSOC)) {
                $label = mb_substr(trim((string)($f['label'] ?? '')), 0, 60) ?: arFileLabel((string)$row['FileName']);
                $files[] = ['id' => (int)$row['id'], 'label' => $label];
            }
        }
        $part = trim((string)($it['part'] ?? ''));
        $out[] = ['title' => $title, 'composer' => mb_substr(trim((string)($it['composer'] ?? '')), 0, 120),
                  'note' => mb_substr(trim((string)($it['note'] ?? '')), 0, 300), 'workId' => $workId ?: null, 'files' => $files,
                  // Stimme für Personen, die sich für zwei Stimmen bewerben (VoicePart „Soprano/Alto")
                  'part' => in_array($part, AR_PARTS, true) ? $part : '',
                  // Nur im Booklet: Noten und Komponist bleiben den Bewerbern verborgen
                  'secret' => !empty($it['secret']),
                  // Titel des verknüpften Werks (fürs Booklet, wenn der Programmpunkt anders heißt, z. B. „Sight-reading")
                  'workTitle' => $workId > 0 ? (string)($wt($workId) ?: '') : ''];
    }
    return json_encode($out, JSON_UNESCAPED_UNICODE);
}

/** Archiv-Datei ausliefern (Drive oder lokal, Sammelband-Seitenbereich wie api/score-download.php). */
function arStreamFile(PDO $pdo, int $fileId): never {
    $st = $pdo->prepare("SELECT f.*, w.PageStart, w.PageEnd FROM Files f LEFT JOIN Works w ON w.id = f.WorksID WHERE f.id = ?");
    $st->execute([$fileId]);
    $f = $st->fetch(PDO::FETCH_ASSOC);
    if (!$f) { http_response_code(404); exit('File not found'); }
    $name = str_replace(['"', "\r", "\n"], '', (string)($f['FileName'] ?: 'music.pdf'));
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    $mime = ['pdf' => 'application/pdf', 'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'mp4' => 'video/mp4', 'mov' => 'video/quicktime', 'wav' => 'audio/wav'][$ext] ?? 'application/octet-stream';
    $ps = (int)($f['PageStart'] ?? 0); $pe = (int)($f['PageEnd'] ?? 0);
    $cacheDir = __DIR__ . '/../uploads/.cache';
    $send = function (string $path) use ($mime, $name): never {
        while (ob_get_level() > 0) ob_end_clean();
        header('Content-Type: ' . $mime);
        header('Content-Length: ' . filesize($path));
        header('Content-Disposition: inline; filename="' . $name . '"');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
        exit;
    };
    $cut = function (string $src, string $cache) use ($ps, $pe, $cacheDir): bool {
        if (is_file($cache) && filesize($cache) > 0) return true;
        if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
        exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dFirstPage=%d %s -sOutputFile=%s %s 2>&1',
            max(1, $ps), $pe > 0 ? '-dLastPage=' . $pe : '', escapeshellarg($cache), escapeshellarg($src)), $o, $rc);
        return $rc === 0 && is_file($cache) && filesize($cache) > 0;
    };
    if (($f['storage'] ?? '') === 'drive' && !empty($f['drive_file_id'])) {
        require_once __DIR__ . '/DriveClient.php';
        $drive = new DriveClient();
        if ($ps > 0 && $ext === 'pdf') {
            $cache = $cacheDir . '/' . $f['drive_file_id'] . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
            if (!is_file($cache)) {
                $tmp = tempnam(sys_get_temp_dir(), 'arsrc_') . '.pdf';
                if (!$drive->downloadToFile($f['drive_file_id'], $tmp) || !$cut($tmp, $cache)) { @unlink($tmp); http_response_code(502); exit('Download failed'); }
                @unlink($tmp);
            }
            $send($cache);
        }
        $meta = $drive->getMeta($f['drive_file_id']);
        while (ob_get_level() > 0) ob_end_clean();
        header('Content-Type: ' . $mime);
        if (!empty($meta['size'])) header('Content-Length: ' . $meta['size']);
        header('Content-Disposition: inline; filename="' . $name . '"');
        header('X-Content-Type-Options: nosniff');
        $drive->streamFile($f['drive_file_id']);
        exit;
    }
    require_once __DIR__ . '/env-loader.php';
    $base = realpath(church_scores_dir()) ?: '';
    $abs = $base ? realpath($base . '/' . (int)$f['WorksID'] . '/' . basename($name)) : false;
    if ($abs === false || strncmp($abs, $base . '/', strlen($base) + 1) !== 0 || !is_file($abs)) { http_response_code(404); exit('File not found'); }
    if ($ps > 0 && $ext === 'pdf') {
        $cache = $cacheDir . '/local-' . (int)$f['WorksID'] . '-' . md5($name) . '_p' . $ps . '-' . ($pe > 0 ? $pe : 'end') . '.pdf';
        if ($cut($abs, $cache)) $send($cache);
    }
    $send($abs);
}

/** E-Mail des Music Directors (AppConfig contact_music_director), sonst ''. */
function arDirectorEmail(PDO $pdo): string {
    $md = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: 0);
    if (!$md) return '';
    $s = $pdo->prepare("SELECT Email FROM Benutzer WHERE id = ?");
    $s->execute([$md]);
    $e = trim((string)$s->fetchColumn());
    return filter_var($e, FILTER_VALIDATE_EMAIL) ? $e : '';
}

/** Kalender-Datei (.ics) für eine gebuchte Zeit. */
function arIcs(array $round, string $slot, string $summary): string {
    $tz = arTz();
    $start = (new DateTimeImmutable($slot, $tz))->setTimezone(new DateTimeZone('UTC'));
    $end = $start->modify('+' . max(5, (int)$round['SlotMinutes']) . ' minutes');
    $esc = fn($s) => str_replace(["\\", ';', ',', "\n"], ["\\\\", '\;', '\,', '\n'], (string)$s);
    return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//church-management//audition//EN\r\nBEGIN:VEVENT\r\n"
        . 'UID:audition-' . (int)$round['id'] . '-' . md5($slot . $summary) . "@church-management\r\n"
        . 'DTSTAMP:' . church_now()->setTimezone(new DateTimeZone('UTC'))->format('Ymd\THis\Z') . "\r\n"
        . 'DTSTART:' . $start->format('Ymd\THis\Z') . "\r\nDTEND:" . $end->format('Ymd\THis\Z') . "\r\n"
        . 'SUMMARY:' . $esc($summary) . "\r\n"
        . ($round['Location'] ? 'LOCATION:' . $esc($round['Location']) . "\r\n" : '')
        . "END:VEVENT\r\nEND:VCALENDAR\r\n";
}
