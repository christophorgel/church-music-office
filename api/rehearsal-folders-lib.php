<?php
/**
 * api/rehearsal-folders-lib.php — Mappen-Aufgaben für die Chorproben (OLQA, 23.10.2026).
 *
 * Für die Assistenz (AppConfig license_todo_user, Liste license_todo_list ) entstehen zwei Arten Todos:
 *   „Pianist folder — rehearsal …"   am Probentag ab 6 Uhr (Mittwoch früh): Mappe mit den Noten der Probe für den
 *                                     Pianisten. Kennung [pianist-folder:<DienstID>].
 *   „Guest folders (N) — rehearsal …" ab Montag der Probenwoche, sobald Subs/Gastsänger eingetragen sind (seit 11.11.2026,
 *                                     vorher 7 Tage im Voraus)
 *                                     (ServiceMusicians). Anzahl und Namen folgen der Liste; ohne Eintrag fällt ein
 *                                     offenes automatisches Todo wieder weg. Kennung [guest-folders:<DienstID>].
 *                                     Ein von Hand angelegtes Todo mit dieser Kennung lässt die Automatik in Ruhe.
 * Beide hängen dieselbe Mappen-PDF an: Seite 1 die Reihenfolge der Stücke (ChoirPiece1…10), danach die Octavo-Noten
 * jedes Stücks in dieser Reihenfolge (24.10.2026). Solange das Todo offen ist, wird sie bei geänderter Reihenfolge
 * ersetzt — Stand im Note-Feld [folder-pdf-v:<hash>]. Erzeugt wird sie nur im Cron-Lauf (Drive-Downloads), nicht beim
 * Speichern der Musiker.
 * Guest folders (18.11.2026): zusätzlich die Mappe „Guest Singer“ (ServiceScores Role guest) der Messe, deren Musik
 * die Probe vorbereitet (rsmAutoTarget, nächster Sonntag des Chors) — so viele Exemplare wie Zusatzsänger dort
 * eingetragen sind. Sie entsteht mit „Generate PDFs“/„PDF for Musicians“; der Cron hängt sie danach an.
 * Chor: AppConfig seating_todo_choir, sonst „Church Choir" (wie die Sitzplan-Todos). Abgesagte Proben (NoRehearsal) nie.
 * Aufrufer: scripts/rehearsal-folders-cron.php (stündlich) und api/timesheets.php nach musician_save/musician_remove.
 */
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/pdf-pages-lib.php';
require_once __DIR__ . '/PdfMerger.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/rehearsal-service-music-lib.php';

const RF_BY = 'rehearsal-folders';

function rfCfg(PDO $pdo, string $key): int {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    return (int)($st->fetchColumn() ?: 0);
}

function rfChoir(PDO $pdo): int {
    return rfCfg($pdo, 'seating_todo_choir')
        ?: (int)$pdo->query("SELECT id FROM Choirs WHERE Name = 'Church Choir' LIMIT 1")->fetchColumn();
}

/** Proben des Chors zwischen zwei Tagen (inkl.), nicht abgesagt */
function rfRehearsals(PDO $pdo, string $from, string $to, ?int $only = null): array {
    $choir = rfChoir($pdo);
    if (!$choir) return [];
    $sql = "SELECT d.* FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
             WHERE d.Auswahl = 5 AND COALESCE(d.NoRehearsal, 0) = 0 AND d.Datum BETWEEN ? AND ?";
    $args = [$choir, $from, $to];
    if ($only) { $sql .= " AND d.id = ?"; $args[] = $only; }
    $st = $pdo->prepare($sql . " ORDER BY d.Datum, d.Uhrzeit");
    $st->execute($args);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function rfLabel(array $d): string {
    return 'rehearsal ' . church_format_day((string)$d['Datum'], 'D, M j');
}

function rfTodo(PDO $pdo, string $marker): ?array {
    $st = $pdo->prepare("SELECT id, Status, What, Note, created_by FROM ToDo WHERE Note LIKE ? ORDER BY id DESC LIMIT 1");
    $st->execute(['%' . $marker . '%']);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

function rfIsOpen(array $t): bool { return strtolower((string)$t['Status']) !== 'done'; }

/** Stücke der Probe in Reihenfolge: [{title, composer, time}] */
function rfPieces(PDO $pdo, array $d): array {
    $w = $pdo->prepare("SELECT w.Title, TRIM(CONCAT(COALESCE(c.FirstName, ''), ' ', COALESCE(c.LastName, ''))) AS Composer
                          FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id = ?");
    $fmt = function (?string $t): string {
        if (!preg_match('/^(\d{1,2}):(\d{2})/', (string)$t, $m)) return '';
        $h = (int)$m[1];
        return ($h % 12 ?: 12) . ':' . $m[2] . ($h < 12 ? ' AM' : ' PM');
    };
    $out = [];
    for ($i = 1; $i <= 10; $i++) {
        $id = (int)($d["ChoirPiece$i"] ?? 0);
        if ($id <= 0) continue;
        $w->execute([$id]);
        $r = $w->fetch(PDO::FETCH_ASSOC);
        if (!$r) continue;
        $from = $fmt($d["ChoirVon$i"] ?? null);
        $to = $fmt($d["ChoirBis$i"] ?? null);
        $out[] = ['id' => $id, 'title' => (string)$r['Title'], 'composer' => (string)$r['Composer'],
                  'time' => $from ? ($to ? "$from - $to" : $from) : ''];
    }
    return $out;
}

/** Reihenfolge als PDF (scripts/pdftools/list-pdf.mjs) → Bytes oder null */
function rfOrderPdf(array $d, array $pieces): ?string {
    $node = null;
    foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) {
        if (@is_executable($c)) { $node = $c; break; }
    }
    $script = __DIR__ . '/../scripts/pdftools/list-pdf.mjs';
    if (!$node || !is_file($script)) { error_log('[rehearsal-folders] node or list-pdf.mjs missing'); return null; }
    $out = tempnam(sys_get_temp_dir(), 'rfpdf_');
    try {
        $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script),
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
        if (!is_resource($proc)) return null;
        $time = preg_match('/^(\d{1,2}):(\d{2})/', (string)$d['Uhrzeit'], $m) ? (((int)$m[1] % 12 ?: 12) . ':' . $m[2] . ((int)$m[1] < 12 ? ' AM' : ' PM')) : '';
        fwrite($pipes[0], json_encode([
            'out' => $out,
            'title' => trim((string)$d['Feast']) ?: 'Choir Rehearsal',
            'subtitle' => trim(church_format_day((string)$d['Datum'], 'l, F j, Y') . ($time ? " · $time" : '')) . ' — order of pieces',
            'items' => array_map(fn($p) => ['title' => $p['title'], 'time' => $p['time'],
                'composer' => trim($p['composer'] . (empty($p['missing']) ? '' : ($p['composer'] !== '' ? ' · ' : '') . 'no octavo in the archive'))], $pieces),
            'footer' => 'Rehearsal folder · ' . church_now()->format('n/j/Y g:i A'),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        fclose($pipes[0]);
        $res = json_decode(trim((string)stream_get_contents($pipes[1])), true);
        $err = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]);
        proc_close($proc);
        $bytes = empty($res['ok']) ? '' : (string)@file_get_contents($out);
        if (strncmp($bytes, '%PDF', 4) === 0) return $bytes;
        error_log('[rehearsal-folders] pdf failed: ' . ($res['error'] ?? trim(substr((string)$err, 0, 200))));
        return null;
    } finally {
        @unlink($out);
    }
}

/** Octavo-PDF eines Werks (erste Octavo/Chorsatz-Datei; Drive mit dem Cache von download.php, sonst lokal), auf den Sammelband-Bereich beschnitten */
function rfOctavo(PDO $pdo, int $worksId): ?string {
    $st = $pdo->prepare("SELECT f.FileName, f.FilePath, f.storage, f.drive_file_id FROM Files f JOIN FileTypes t ON t.id = f.FileTypes
                          WHERE f.WorksID = ? AND t.Type IN ('Octavo', 'Chorsatz') AND LOWER(COALESCE(f.FileName, f.FilePath)) LIKE '%.pdf'
                          ORDER BY f.id LIMIT 1");
    $st->execute([$worksId]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;
    $file = basename((string)($row['FileName'] ?: $row['FilePath']));
    $bytes = null;
    if (($row['storage'] ?? '') === 'drive' && !empty($row['drive_file_id'])) {
        $driveId = (string)$row['drive_file_id'];
        $cacheDir = __DIR__ . '/../uploads/.cache';
        $cache = preg_match('/^[A-Za-z0-9_-]+$/', $driveId) ? $cacheDir . '/' . $driveId . '_pfull.pdf' : null;
        if ($cache && is_file($cache) && filesize($cache) > 0 && filemtime($cache) >= time() - 3 * 86400) {
            $b = (string)file_get_contents($cache);
            if (strncmp($b, '%PDF', 4) === 0) $bytes = $b;
        }
        if ($bytes === null) {
            require_once __DIR__ . '/DriveClient.php';
            $tmp = tempnam(sys_get_temp_dir(), 'rfoct_');
            if ($tmp !== false && (new DriveClient())->downloadToFile($driveId, $tmp)) {
                $b = (string)file_get_contents($tmp);
                if (strncmp($b, '%PDF', 4) === 0) {
                    $bytes = $b;
                    if ($cache) {
                        if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
                        $part = $cache . '.' . bin2hex(random_bytes(4)) . '.tmp';
                        if (@file_put_contents($part, $b) === strlen($b)) @rename($part, $cache);
                        @unlink($part);
                    }
                }
            }
            if ($tmp !== false) @unlink($tmp);
        }
    } else {
        $base = realpath(church_scores_dir());
        $abs = $base ? realpath($base . '/' . $worksId . '/' . $file) : false;
        if ($abs && is_file($abs) && strpos($abs, $base) === 0) $bytes = (string)file_get_contents($abs);
    }
    if ($bytes === null || strncmp($bytes, '%PDF', 4) !== 0) return null;
    try { return pdfApplyWorkPageRange($pdo, $worksId, $bytes, pdfFileRowFor($pdo, $worksId, $file)); }
    catch (\Throwable $e) { return $bytes; }
}

/** Mappen-PDF: Reihenfolge, dann alle Octavos → Bytes oder null */
function rfFolderPdf(PDO $pdo, array $d, array $pieces): ?string {
    $scores = [];
    foreach ($pieces as $i => $p) {
        $b = rfOctavo($pdo, (int)$p['id']);
        if ($b === null) $pieces[$i]['missing'] = true; else $scores[] = $b;
    }
    $order = rfOrderPdf($d, $pieces);
    if ($order === null) return null;
    if (!$scores || !PdfMerger::isAvailable()) return $order;
    try { return PdfMerger::merge([$order, ...$scores]); }
    catch (\Throwable $e) { error_log('[rehearsal-folders] merge failed: ' . $e->getMessage()); return $order; }
}

/** Stand der Mappe (Reihenfolge + Dateien der Stücke) */
function rfFolderHash(PDO $pdo, array $d, array $pieces): string {
    $ids = array_map(fn($p) => (int)$p['id'], $pieces);
    $files = [];
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $st = $pdo->prepare("SELECT WorksID, id, COALESCE(modified_at, created_at) FROM Files WHERE WorksID IN ($ph) AND FileTypes IN (SELECT id FROM FileTypes WHERE Type IN ('Octavo', 'Chorsatz')) ORDER BY id");
        $st->execute($ids);
        $files = $st->fetchAll(PDO::FETCH_NUM);
    }
    return substr(sha1(json_encode([$pieces, $files, $d['Feast'], $d['Uhrzeit']])), 0, 10);
}

/**
 * Guest-Singer-Mappe der Messe nach der Probe: ['svc', 'score', 'guests', 'label'] oder null
 * (keine Zielmesse, keine Zusatzsänger dort oder Mappe noch nicht erzeugt).
 */
function rfGuestScore(PDO $pdo, array $d): ?array {
    $svc = rsmAutoTarget($pdo, $d);
    if (!$svc) return null;
    $guests = appServiceGuestSingers($pdo, (int)$svc['id']);
    if (!$guests) return null;
    $st = $pdo->prepare("SELECT id, Title, FilePath, ContentHash FROM ServiceScores WHERE DiensteID = ? AND Role = 'guest' ORDER BY id DESC LIMIT 1");
    $st->execute([(int)$svc['id']]);
    $score = $st->fetch(PDO::FETCH_ASSOC);
    if (!$score) return null;
    return ['svc' => $svc, 'score' => $score, 'guests' => $guests, 'label' => rsmServiceLabel($svc)];
}

/** Bytes einer ServiceScores-Datei oder null */
function rfScoreBytes(array $score): ?string {
    $base = realpath(APP_SERVICE_SCORES_DIR);
    $abs = $base ? realpath(APP_SERVICE_SCORES_DIR . '/' . $score['FilePath']) : false;
    if (!$abs || !str_starts_with($abs, $base . '/') || !is_file($abs)) return null;
    $b = (string)file_get_contents($abs);
    return strncmp($b, '%PDF', 4) === 0 ? $b : null;
}

/** Druckanzahl: „Guest folders (2) — …" → 2 Exemplare, sonst 1 */
function rfCopies(string $what): int {
    return preg_match('/^Guest folders \((\d+)\)/', $what, $m) ? max(1, (int)$m[1]) : 1;
}

/** Mappen-PDF ans offene Todo hängen bzw. erneuern; $marker z. B. [guest-folders:ID]. 1 = geändert */
function rfSyncFolderPdf(PDO $pdo, array $d, int $todoId, int $by): int {
    $st = $pdo->prepare("SELECT What, Note, Status FROM ToDo WHERE id = ?");
    $st->execute([$todoId]);
    $t = $st->fetch(PDO::FETCH_ASSOC);
    if (!$t || strtolower((string)$t['Status']) === 'done') return 0;
    $pieces = rfPieces($pdo, $d);
    $isGuest = str_starts_with((string)$t['What'], 'Guest folders');
    $gs = $isGuest ? rfGuestScore($pdo, $d) : null;
    $hash = rfFolderHash($pdo, $d, $pieces);
    if ($gs) $hash = substr(sha1($hash . '|' . $gs['score']['ContentHash'] . '|' . count($gs['guests'])), 0, 10);
    if (str_contains((string)$t['Note'], "[folder-pdf-v:$hash]")) return 0;
    $pdf = rfFolderPdf($pdo, $d, $pieces);
    if ($pdf === null) return 0;
    $note = trim(preg_replace('/\s*\[(folder-pdf-v|pianist-folder-v):[0-9a-f]+\]/', '', (string)$t['Note'])) . " [folder-pdf-v:$hash]";
    $files = [['Rehearsal folder ' . church_format_day((string)$d['Datum'], 'Y-m-d') . '.pdf', $pdf, rfCopies((string)$t['What'])]];
    if ($gs && ($gb = rfScoreBytes($gs['score'])) !== null) {
        $files[] = ['Guest Singer ' . church_format_day((string)$gs['svc']['Datum'], 'Y-m-d') . ' ' . substr((string)$gs['svc']['Uhrzeit'], 0, 5) . '.pdf', $gb, count($gs['guests'])];
    }
    rfAttach($pdo, $todoId, $files, $by);
    $pdo->prepare("UPDATE ToDo SET Note = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$note, RF_BY, $todoId]);
    try { wsNotify('update', 'ToDo', $todoId); } catch (\Throwable $e) {}
    return 1;
}

/** PDFs als Upload-Anhänge ans Todo hängen ([[Name, Bytes, Exemplare], …]); vorhandene Upload-Anhänge vorher entfernen */
function rfAttach(PDO $pdo, int $todoId, array $files, int $by): void {
    $dir = church_uploads_dir() . '/todo-files';
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $old = $pdo->prepare("SELECT id, StoredName FROM TodoAttachments WHERE TodoID = ? AND Kind = 'upload'");
    $old->execute([$todoId]);
    foreach ($old->fetchAll(PDO::FETCH_ASSOC) as $a) {
        if ($a['StoredName']) @unlink("$dir/" . basename((string)$a['StoredName']));
        $pdo->prepare("DELETE FROM TodoAttachments WHERE id = ?")->execute([$a['id']]);
    }
    foreach ($files as [$fileName, $pdf, $copies]) {
        $stored = bin2hex(random_bytes(8)) . '-' . $fileName;
        if (file_put_contents("$dir/$stored", $pdf) === false) throw new RuntimeException('Could not store the PDF');
        $pdo->prepare("INSERT INTO TodoAttachments (TodoID, Kind, FileName, StoredName, Copies, Duplex, Staple, Color, Booklet, created_at, created_by)
                       VALUES (?, 'upload', ?, ?, ?, 0, 0, 0, 0, NOW(), ?)")->execute([$todoId, $fileName, $stored, max(1, (int)$copies), $by]);
    }
}

/** Todo „Pianist folder" am Probentag (ab 6 Uhr) anlegen; die Mappen-PDF hängt rfSyncFolderPdf an */
function rfSyncPianist(PDO $pdo, array $d, int $assignee, int $owner, ?int $list): int {
    $sid = (int)$d['id'];
    $marker = "[pianist-folder:$sid]";
    $todo = rfTodo($pdo, $marker);
    $n = 0;
    if (!$todo) {
        $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                       VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), ?)")
            ->execute(['Pianist folder — ' . rfLabel($d),
                "Prepare a folder with the music for this rehearsal for the pianist, in the order of the attached PDF (order first, then all pieces). $marker",
                $owner, $assignee, $list, substr((string)$d['Datum'], 0, 10), RF_BY]);
        $todo = ['id' => (int)$pdo->lastInsertId()];
        try { wsNotify('create', 'ToDo', $todo['id']); } catch (\Throwable $e) {}
        $n = 1;
    }
    return $n + rfSyncFolderPdf($pdo, $d, (int)$todo['id'], $owner);
}

/** Todo „Guest folders (N)" nach den eingetragenen Zusatzsängern der Probe */
function rfSyncGuests(PDO $pdo, array $d, int $assignee, int $owner, ?int $list): int {
    $sid = (int)$d['id'];
    $st = $pdo->prepare("SELECT TRIM(CONCAT(COALESCE(b.Vorname, ''), ' ', COALESCE(b.Nachname, ''))) AS Name, COALESCE(sm.Role, '') AS Role
                           FROM ServiceMusicians sm JOIN Benutzer b ON b.id = sm.BenutzerID WHERE sm.DiensteID = ? ORDER BY b.Nachname, b.Vorname");
    $st->execute([$sid]);
    $guests = $st->fetchAll(PDO::FETCH_ASSOC);
    $marker = "[guest-folders:$sid]";
    $todo = rfTodo($pdo, $marker);
    if ($todo && $todo['created_by'] !== RF_BY) return 0;   // von Hand angelegt
    if (!$guests) {
        if ($todo && rfIsOpen($todo)) {
            $pdo->prepare("DELETE FROM ToDo WHERE id = ?")->execute([$todo['id']]);
            try { wsNotify('delete', 'ToDo', (int)$todo['id']); } catch (\Throwable $e) {}
            return 1;
        }
        return 0;
    }
    $n = count($guests);
    $what = "Guest folders ($n) — " . rfLabel($d);
    $names = implode('; ', array_map(fn($g) => $g['Name'] . ($g['Role'] !== '' ? " ({$g['Role']})" : ''), $guests));
    $note = "Prepare " . ($n === 1 ? 'a music folder for the guest singer' : "$n music folders for the guest singers") . ": $names. The attached PDF has the order and all pieces.";
    if ($gs = rfGuestScore($pdo, $d)) {
        $gn = count($gs['guests']);
        $note .= " Also print the Guest Singer folder for the Mass {$gs['label']} ($gn " . ($gn === 1 ? 'copy' : 'copies') . ': '
            . implode('; ', array_map(fn($g) => $g['name'] . ($g['role'] !== '' ? " ({$g['role']})" : ''), $gs['guests'])) . ').';
    }
    $note .= " $marker";
    if ($todo) {
        $pdfMark = preg_match('/\[folder-pdf-v:[0-9a-f]+\]/', (string)$todo['Note'], $m) ? ' ' . $m[0] : '';
        $note .= $pdfMark;
        if (!rfIsOpen($todo) && $todo['What'] === $what) return 0;
        if ($todo['What'] === $what && $todo['Note'] === $note) return 0;
        // erledigt, aber jetzt mehr/andere Gäste → wieder öffnen
        $pdo->prepare("UPDATE ToDo SET What = ?, Note = ?, Status = 'open', modified_at = NOW(), modified_by = ? WHERE id = ?")
            ->execute([$what, $note, RF_BY, $todo['id']]);
        // Druckanzahl der Mappen-PDF folgt der Zahl der Gäste
        $pdo->prepare("UPDATE TodoAttachments SET Copies = ? WHERE TodoID = ? AND Kind = 'upload' AND FileName LIKE 'Rehearsal folder%'")->execute([$n, $todo['id']]);
        try { wsNotify('update', 'ToDo', (int)$todo['id']); } catch (\Throwable $e) {}
        return 1;
    }
    $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, AssignedTo, ListID, Until, SortOrder, created_at, created_by)
                   VALUES (?, ?, 'open', ?, ?, ?, ?, 0, NOW(), ?)")
        ->execute([$what, $note, $owner, $assignee, $list, substr((string)$d['Datum'], 0, 10), RF_BY]);
    try { wsNotify('create', 'ToDo', (int)$pdo->lastInsertId()); } catch (\Throwable $e) {}
    return 1;
}

/**
 * Abgleich. $onlyService: nur diese Probe (nach musician_save), sonst alle Proben von heute bis Sonntag dieser
 * Woche — Gast-Todos erscheinen also erst ab Montag der Probenwoche.
 * Cron-Lauf ($withPianist): Pianisten-Mappe für die Probe von heute ab 6 Uhr, Mappen-PDFs (auch an von Hand
 * angelegten Gast-Todos mit Kennung) anhängen bzw. erneuern.
 * @return int Anzahl geänderter Todos
 */
function rfSync(PDO $pdo, ?int $onlyService = null, bool $withPianist = false): int {
    $assignee = rfCfg($pdo, 'license_todo_user');
    if (!$assignee) return 0;
    $owner = rfCfg($pdo, 'contact_music_director') ?: 1;
    $list = rfCfg($pdo, 'license_todo_list') ?: null;
    $today = church_today();
    $n = 0;
    $weekEnd = church_day_modify($today, 'sunday this week');
    foreach (rfRehearsals($pdo, $today, $weekEnd, $onlyService) as $d) {
        $n += rfSyncGuests($pdo, $d, $assignee, $owner, $list);
        if ($withPianist && ($g = rfTodo($pdo, '[guest-folders:' . (int)$d['id'] . ']'))) $n += rfSyncFolderPdf($pdo, $d, (int)$g['id'], $owner);
        if ($withPianist && substr((string)$d['Datum'], 0, 10) === $today && (int)church_now()->format('G') >= 6) {
            $n += rfSyncPianist($pdo, $d, $assignee, $owner, $list);
        }
    }
    return $n;
}
