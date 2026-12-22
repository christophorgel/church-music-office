<?php
/**
 * api/orchestra-parts.php — Orchesterstimmen im Archiv (13.11.2026).
 *
 * POST JSON, Session + CSRF + Archiv-Schreibrecht:
 *   {action:'instruments'}                         → Auswahlliste (PartInstruments)
 *   {action:'add_instrument', name, family?}       → neues Instrument in die Liste
 *   {action:'set_instrument', fileId, instrument}  → Files.Instrument setzen, Datei „Orchestra - Titel - Instrument (Werk).pdf" benennen
 *   {action:'prepare', fileId}                     → Sammel-PDF holen (Drive), { pages }
 *   {action:'detect', fileId, page}                → Instrument dieser Seite per KI (Kopfzeile der Stimme): { instrument }
 *   {action:'split', fileId, parts:[{instrument, from, to}], deleteSource?}
 *        → je Stimme eine PDF (Seiten from–to) in den Drive-Ordner des Werks, Files-Zeile mit Instrument; { created:[…] }
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/DriveClient.php';
require_once __DIR__ . '/archive-import-helpers.php';
require_once __DIR__ . '/drive-upload-lib.php';
require_once __DIR__ . '/claude-service.php';
require_once __DIR__ . '/license-credits-lib.php';
require_once __DIR__ . '/table-acl.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/work-scorings-lib.php';

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['POST'], 'closeSession' => true]);
if (!aclCanEditArchive()) { http_response_code(403); die(json_encode(['error' => 'Archive is read-only for you'])); }
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$login = mb_substr((string)($user['email'] ?? 'unknown'), 0, 64);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$action = (string)($in['action'] ?? '');
const OP_CACHE = __DIR__ . '/../uploads/orchestra-parts-cache';

function opOut($d, int $c = 200): never { http_response_code($c); header('Content-Type: application/json'); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function opFail(string $m, int $c = 400): never { opOut(['error' => $m], $c); }
function opFile(PDO $pdo, int $id): array {
    $st = $pdo->prepare("SELECT f.*, w.Title, t.Type AS TypeName FROM Files f JOIN Works w ON w.id = f.WorksID LEFT JOIN FileTypes t ON t.id = f.FileTypes WHERE f.id = ?");
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: opFail('File not found', 404);
}
/** Sammel-PDF lokal (Cache je Datei) */
function opLocal(array $f): string {
    @mkdir(OP_CACHE, 0775, true);
    $path = OP_CACHE . '/' . (int)$f['id'] . '.pdf';
    if (is_file($path) && filesize($path) > 1000) return $path;
    if ($f['storage'] === 'drive' && $f['drive_file_id']) {
        if (!(new DriveClient())->downloadToFile($f['drive_file_id'], $path)) opFail('Drive download failed', 502);
    } else {
        $local = __DIR__ . '/../uploads/' . (int)$f['WorksID'] . '/' . basename($f['FilePath'] ?: $f['FileName']);
        if (!is_file($local) || !copy($local, $path)) opFail('File not found on the server', 404);
    }
    return $path;
}
require_once __DIR__ . '/part-instruments-lib.php';
function opInstrKey(string $s): string { return partInstrKey($s); }

/** Gedruckten/eingetippten Namen auf den Eintrag der Auswahlliste abbilden; '' = kein passender Eintrag. */
function opCanonicalInstrument(PDO $pdo, string $name): string {
    static $map = null;
    if ($map === null) {
        $map = [];
        // Sammelstimmen („Trumpet I & II“) haben denselben Schlüssel wie das bloße Instrument — nicht in die Zuordnung
        foreach ($pdo->query("SELECT Name FROM PartInstruments ORDER BY SortOrder, id")->fetchAll(PDO::FETCH_COLUMN) as $n) if (!partInstrNumbers($n)) $map[opInstrKey($n)] ??= $n;
    }
    $k = opInstrKey($name);
    if ($k === '') return '';
    if ($k === 'percussion') return 'Percussion';   // alles Schlagwerk (16.12.2026)
    // Sammelstimme (17.11.2026): „Trumpet in Bb 1-2“ → „Trumpet I & II“, nie auf „Trumpet I“ verkürzen
    if ($nums = partInstrNumbers($name)) {
        $base = $map[$k] ?? (isset($map["$k i"]) ? preg_replace('/\s+(I{1,3}|IV)$/', '', $map["$k i"]) : '');
        if ($base === '') return '';
        return $base . ' ' . implode(' & ', array_map(fn($v) => ['', 'I', 'II', 'III', 'IV'][$v], $nums));
    }
    if (isset($map[$k])) return $map[$k];
    if (!preg_match('/\b(i{1,3}|iv)$/', $k) && isset($map["$k i"])) return $map["$k i"];   // „Trumpet“ allein → „Trumpet I“
    if (preg_match('/^(.+) i$/', $k, $mm) && isset($map[$mm[1]])) return $map[$mm[1]];         // „Oboe I“ → „Oboe“ (Liste ohne I, 15.12.2026)
    return '';
}

/** Name aus Erkennung/Eingabe → Listeneintrag; nur wirklich Unbekanntes wird neu angelegt. */
function opResolveInstrument(PDO $pdo, string $name, string $by): string {
    $name = trim($name);
    if ($name === '' || preg_match('/^(all parts|full\s*score)$/i', $name)) return $name;
    $c = opCanonicalInstrument($pdo, $name);
    if ($c !== '') return $c;
    opEnsureInstrument($pdo, $name, $by);
    return $name;
}

/** Instrument in die Auswahlliste aufnehmen, falls neu (Name wie geschrieben). */
function opEnsureInstrument(PDO $pdo, string $name, string $by): void {
    $name = trim($name);
    if ($name === '' || preg_match('/^(all parts|full\s*score)$/i', $name) || partInstrNumbers($name) || partInstrKey($name) === 'percussion') return;
    $pdo->prepare("INSERT IGNORE INTO PartInstruments (Name, SortOrder, created_at, created_by) VALUES (?, 900, NOW(), ?)")->execute([mb_substr($name, 0, 80), $by]);
}

function opName(array $f, string $instrument): string {
    return duArchiveFileName((int)$f['WorksID'], trim($f['Title']) . ($instrument !== '' ? ' - ' . $instrument : ''), $f['TypeName'] ?: 'Orchestra', 'pdf');
}
/**
 * Eine Stimme für mehrere Spieler (17.11.2026): „Trumpet in Bb 1-2“ / „Trumpet I & II“ → ['Trumpet I', 'Trumpet II'].
 * Die Auswahlliste enthält nur Einzelstimmen; dieselbe Datei steht dann je Spieler einmal in der Übersicht.
 */
function opExpandInstruments(PDO $pdo, string $name, string $by): array {
    $nums = partInstrNumbers($name);
    if (!$nums) return [opResolveInstrument($pdo, $name, $by)];
    $coll = opCanonicalInstrument($pdo, $name);   // „Trumpet I & II“ oder '' (unbekanntes Instrument)
    $base = $coll !== '' ? preg_replace('/\s+(?:I{1,3}|IV)(?:\s*&\s*(?:I{1,3}|IV))+$/', '', $coll)
                         : trim(preg_replace('/\b(?:[1-4]|iv|i{1,3})(?:\s*(?:,|&|\/|\.|\+|-|–|and|or)\s*(?:[1-4]|iv|i{1,3}))+\b/iu', ' ', $name));
    return array_map(fn($v) => opResolveInstrument($pdo, $base . ' ' . ['', 'I', 'II', 'III', 'IV'][$v], $by), $nums);
}

/** Weitere Files-Zeile auf dieselbe Datei (gleiche Drive-ID) für ein anderes Instrument. */
function opLinkRow(PDO $pdo, array $f, string $instr, string $by): array {
    $name = duUniqueFileName($pdo, (int)$f['WorksID'], opName($f, $instr));
    $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, Instrument, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,NOW(),?)")
        ->execute([$f['WorksID'], $name, $f['storage'] === 'drive' ? $name : $f['FilePath'], $f['FileTypes'], $instr, $f['storage'], $f['drive_file_id'], $f['Sha1'] ?? null, $by]);
    $nid = (int)$pdo->lastInsertId();
    if (function_exists('wsNotify')) wsNotify('create', 'Files', $nid);
    // Besetzungen (13.12.2026): weitere Zeile derselben Datei steht in denselben Fassungen
    if (!empty($f['id'])) wsCopyFileScorings($pdo, (int)$f['id'], $nid, $by);
    return ['id' => $nid, 'FileName' => $name, 'Instrument' => $instr, 'WorksID' => (int)$f['WorksID'], 'FileTypes' => (int)$f['FileTypes'], 'storage' => $f['storage']];
}

/** Kopf der Seite als Bild (oberes Viertel) */
function opTopImage(string $pdf, int $page): ?string {
    $jpg = tempnam(sys_get_temp_dir(), 'op_') . '.jpg';
    try {
        exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -dJPEGQ=85 -r200 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1', $page, $page, escapeshellarg($jpg), escapeshellarg($pdf)), $o, $rc);
        if ($rc !== 0 || !is_file($jpg) || filesize($jpg) < 500) return null;
        exec(sprintf('convert %s -gravity North -crop 100%%x28%%+0+0 +repage -resize 1568x\> -quality 85 %s 2>&1', escapeshellarg($jpg), escapeshellarg($jpg)));
        return base64_encode(file_get_contents($jpg));
    } finally { @unlink($jpg); }
}

try {
    switch ($action) {
        case 'instruments': {
            $list = array_values(array_filter($pdo->query("SELECT id, Name, Family FROM PartInstruments ORDER BY SortOrder, Name")->fetchAll(PDO::FETCH_ASSOC), fn($r) => !partInstrNumbers((string)$r['Name']) && (partInstrKey((string)$r['Name']) !== 'percussion' || $r['Name'] === 'Percussion')));
            opOut(['ok' => true, 'instruments' => $list]);   // Schlagwerk nur als „Percussion“ (16.12.2026)   // nur Einzelstimmen (15.12.2026)
        }
        case 'add_instrument': {
            $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 80);
            if ($name === '') opFail('Name required');
            // Keine Sammelnamen in der Liste (15.12.2026, Christoph): „Flute 1.2“ → Flute 1 + Flute 2, eine Datei kann mehreren Stimmen gehören
            if (partInstrNumbers($name)) opFail('Add single voices only (e.g. Flute 1 and Flute 2) — one file can then be assigned to both');
            if (partInstrKey($name) === 'percussion' && $name !== 'Percussion') opFail('Timpani, cymbals, glockenspiel and all other percussion go under “Percussion”');
            $pdo->prepare("INSERT IGNORE INTO PartInstruments (Name, Family, SortOrder, created_at, created_by) VALUES (?, ?, 900, NOW(), ?)")->execute([$name, mb_substr(trim((string)($in['family'] ?? '')), 0, 40) ?: null, $login]);
            opOut(['ok' => true, 'name' => $name]);
        }
        case 'set_instrument': {
            $f = opFile($pdo, (int)($in['fileId'] ?? 0));
            $all = opExpandInstruments($pdo, mb_substr(trim((string)($in['instrument'] ?? '')), 0, 80), $login);
            $instr = array_shift($all);
            $name = duUniqueFileName($pdo, (int)$f['WorksID'], opName($f, $instr), (int)$f['id']);
            $shared = 0;
            if ($f['drive_file_id']) { $sq = $pdo->prepare("SELECT COUNT(*) FROM Files WHERE drive_file_id = ? AND id <> ?"); $sq->execute([$f['drive_file_id'], $f['id']]); $shared = (int)$sq->fetchColumn(); }
            if ($shared || $all) { if ($f['storage'] !== 'drive') $name = $f['FileName']; }   // geteilte Datei: Drive-Name bleibt
            elseif ($f['storage'] === 'drive' && $f['drive_file_id']) { try { (new DriveClient())->updateFile($f['drive_file_id'], $name); } catch (Throwable $e) { error_log('[orchestra-parts] rename ' . $e->getMessage()); $name = $f['FileName']; } }
            else $name = $f['FileName'];   // lokale Datei: Name bleibt (Pfad hängt daran)
            $pdo->prepare("UPDATE Files SET Instrument = ?, FileName = ?, FilePath = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$instr !== '' ? $instr : null, $name, $name, $login, $f['id']]);
            if (function_exists('wsNotify')) wsNotify('update', 'Files', (int)$f['id']);
            $linked = [];
            foreach ($all as $more) $linked[] = opLinkRow($pdo, $f, $more, $login);
            opOut(['ok' => true, 'fileName' => $name, 'instrument' => $instr, 'linked' => $linked]);
        }
        case 'link_instrument': {
            // Dieselbe Datei zusätzlich für ein anderes Instrument (z. B. Trumpet II) — eigene Zeile in der Übersicht
            $f = opFile($pdo, (int)($in['fileId'] ?? 0));
            $created = [];
            foreach (opExpandInstruments($pdo, mb_substr(trim((string)($in['instrument'] ?? '')), 0, 80), $login) as $instr) {
                if ($instr === '' || $instr === (string)$f['Instrument']) continue;
                $dup = $pdo->prepare("SELECT COUNT(*) FROM Files WHERE WorksID = ? AND drive_file_id <=> ? AND Instrument = ?");
                $dup->execute([$f['WorksID'], $f['drive_file_id'], $instr]);
                if ((int)$dup->fetchColumn()) continue;
                $created[] = opLinkRow($pdo, $f, $instr, $login);
            }
            opOut(['ok' => true, 'created' => $created]);
        }
        case 'prepare': {
            $f = opFile($pdo, (int)($in['fileId'] ?? 0));
            $path = opLocal($f);
            opOut(['ok' => true, 'pages' => lcPageCount($path), 'title' => $f['Title']]);
        }
        case 'detect': {
            $f = opFile($pdo, (int)($in['fileId'] ?? 0));
            $page = max(1, (int)($in['page'] ?? 1));
            $img = opTopImage(opLocal($f), $page);
            if (!$img) opFail('Could not render the page', 500);
            $prompt = <<<TXT
The image is the top of one page of an orchestral / instrumental part. The instrument (and its key/number) is printed in a corner or above the title,
e.g. "Violin I", "Violin 2", "Viola", "Violoncello", "Contrabass", "Flute", "Oboe", "Clarinet in Bb", "Bassoon", "Horn in F 1-2", "Trumpet in Bb 1", "Trombone", "Timpani", "Harp", "Organ", "Full Score".
Reply with ONLY this JSON: {"instrument": "", "first_page": true}
- instrument: the instrument name as printed, normalized to English with key and number (e.g. "Trumpet in Bb 1"). "" if none is printed.
  If the part is for two or more players (e.g. "Trumpet 1 & 2", "Trumpets I-II", "Horns 1.2"), keep ALL numbers: "Trumpet in Bb 1-2".
- first_page: true if this looks like the FIRST page of a part (title and instrument printed big at the top), false if it is a continuation page.
TXT;
            $resp = (new ClaudeService())->vision($img, 'image/jpeg', $prompt, ['model' => ClaudeService::MODEL_VISION, 'max_tokens' => 200, 'temperature' => 0, 'feature' => 'orchestra-parts', 'rate_limit' => 2000]   /* eine Seite = eine Abfrage */);
            $txt = (string)($resp['text'] ?? '');
            if (preg_match('/\{.*\}/s', $txt, $m)) $txt = $m[0];
            $d = json_decode($txt, true) ?: [];
            // Gedruckten Namen gleich auf die Liste abbilden (sonst bleibt er, damit das Aufteilen die Stimmen trennt)
            $printed = trim((string)($d['instrument'] ?? ''));
            opOut(['ok' => true, 'page' => $page, 'instrument' => opCanonicalInstrument($pdo, $printed) ?: $printed, 'printed' => $printed, 'firstPage' => !empty($d['first_page'])]);
        }
        case 'split': {
            $f = opFile($pdo, (int)($in['fileId'] ?? 0));
            $src = opLocal($f);
            $pages = lcPageCount($src);
            // Im Editor zum Löschen markierte Seiten: erst eine Kopie ohne diese Seiten — die Seitenzahlen der Stimmen
            // kommen schon umgerechnet (pieces-editor planPageRemap)
            $del = array_values(array_unique(array_filter(array_map('intval', (array)($in['deletedPages'] ?? [])), fn($n) => $n >= 1 && $n <= $pages)));
            $reduced = null;
            if ($del) {
                $keep = array_values(array_diff(range(1, $pages), $del));
                if (!$keep) opFail('All pages are marked for deletion');
                $reduced = tempnam(sys_get_temp_dir(), 'opr_') . '.pdf';
                exec(sprintf('gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -sPageList=%s -sOutputFile=%s %s 2>&1', escapeshellarg(implode(',', $keep)), escapeshellarg($reduced), escapeshellarg($src)), $o, $rc);
                if ($rc !== 0 || !is_file($reduced)) opFail('Could not remove the marked pages', 500);
                $src = $reduced; $pages = count($keep);
            }
            $fullScoreType = (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn() ?: 0);
            // Quelle ist keine Stimmen-Datei (z. B. „Other“, Full Score, Octavo): neue Stimmen werden „Instrumental Part“ (17.11.2026)
            $srcIsPart = (bool)preg_match('/^(orchestra|instrumental part)$/i', (string)$f['TypeName']);
            $partType = $srcIsPart ? (int)$f['FileTypes'] : (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Instrumental Part' LIMIT 1")->fetchColumn() ?: $f['FileTypes']);
            $parts = array_values(array_filter((array)($in['parts'] ?? []), fn($p) => trim((string)($p['instrument'] ?? '')) !== '' && (int)($p['from'] ?? 0) >= 1 && (int)($p['to'] ?? 0) >= (int)($p['from'] ?? 0) && (int)$p['to'] <= $pages));
            if (!$parts) opFail('No parts to create');
            $drive = new DriveClient();
            $root = aiArchiveRoot($drive);
            $folder = $root ? $drive->findOrCreateFolder((string)(int)$f['WorksID'], $root) : null;
            if (empty($folder['id'])) opFail('Drive work folder not available', 500);
            $created = [];
            foreach ($parts as $p) {
                $alsoFor = opExpandInstruments($pdo, mb_substr(trim((string)$p['instrument']), 0, 80), $login);
                $instr = array_shift($alsoFor);
                $tmp = tempnam(sys_get_temp_dir(), 'opp_') . '.pdf';
                exec(sprintf('gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pdfwrite -dAutoRotatePages=/None -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1', (int)$p['from'], (int)$p['to'], escapeshellarg($tmp), escapeshellarg($src)), $o, $rc);
                if ($rc !== 0 || !is_file($tmp)) { @unlink($tmp); opFail("Could not cut pages {$p['from']}–{$p['to']}", 500); }
                // „Full Score" ist keine Stimme: eigener Dateityp, ohne Instrument
                $isFull = $fullScoreType && preg_match('/^\s*full\s*score\s*$/i', $instr);
                $type = $isFull ? $fullScoreType : $partType;
                $name = duUniqueFileName($pdo, (int)$f['WorksID'], $isFull ? duArchiveFileName((int)$f['WorksID'], trim($f['Title']), 'Full Score', 'pdf') : opName(['TypeName' => $srcIsPart ? $f['TypeName'] : 'Instrumental Part'] + $f, $instr));
                if ($isFull) $instr = '';
                $up = $drive->createFile($tmp, $name, (string)$folder['id']);
                $sha1 = sha1_file($tmp);
                @unlink($tmp);
                $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, Instrument, storage, drive_file_id, Sha1, created_at, created_by) VALUES (?,?,?,?,?,'drive',?,?,NOW(),?)")
                    ->execute([$f['WorksID'], $name, $name, $type, $instr !== '' ? $instr : null, $up['id'] ?? null, $sha1, $login]);
                $nid = (int)$pdo->lastInsertId();
                if (function_exists('wsNotify')) wsNotify('create', 'Files', $nid);
                wsCopyFileScorings($pdo, (int)$f['id'], $nid, $login);   // Stimme erbt die Fassungen der Sammel-PDF (13.12.2026)
                $created[] = ['id' => $nid, 'FileName' => $name, 'Instrument' => $instr !== '' ? $instr : null, 'WorksID' => (int)$f['WorksID'], 'FileTypes' => $type, 'storage' => 'drive'];
                if (!$isFull) foreach ($alsoFor as $more) {
                    $created[] = opLinkRow($pdo, ['id' => $f['id'], 'WorksID' => $f['WorksID'], 'Title' => $f['Title'], 'TypeName' => $srcIsPart ? $f['TypeName'] : 'Instrumental Part', 'FileTypes' => $type,
                        'storage' => 'drive', 'drive_file_id' => $up['id'] ?? null, 'Sha1' => $sha1, 'FilePath' => $name], $more, $login);
                }
            }
            // Sammeldatei: als „All parts" kennzeichnen (bleibt als Gesamtheft) oder auf Wunsch löschen
            if (!empty($in['deleteSource'])) {
                if ($f['storage'] === 'drive' && $f['drive_file_id']) { try { $drive->trashFile($f['drive_file_id']); } catch (Throwable $e) { error_log('[orchestra-parts] trash ' . $e->getMessage()); } }
                $pdo->prepare("DELETE FROM Files WHERE id = ?")->execute([$f['id']]);
                if (function_exists('wsNotify')) wsNotify('delete', 'Files', (int)$f['id']);
            } elseif ($srcIsPart) {
                $pdo->prepare("UPDATE Files SET Instrument = 'All parts' WHERE id = ? AND (Instrument IS NULL OR Instrument = '')")->execute([$f['id']]);
            }
            @unlink(OP_CACHE . '/' . (int)$f['id'] . '.pdf');
            if ($reduced) @unlink($reduced);
            opOut(['ok' => true, 'created' => $created]);
        }
    }
    opFail('Unknown action');
} catch (Throwable $e) {
    error_log('[orchestra-parts] ' . $e->getMessage());
    opFail('Error: ' . $e->getMessage(), 500);
}
