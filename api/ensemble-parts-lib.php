<?php
/**
 * api/ensemble-parts-lib.php — Musiker-Mappen (16.11.2026): je eingetragenem Instrumentalisten (EnsembleSeats,
 * Bereich instrumental, Person gesetzt, nicht abgesagt) eine PDF mit Deckblatt + seinen Stimmen in der Reihenfolge
 * der Messe; wer keine einzige Stimme hat, bekommt keine Mappe. Dazu „Parts overview“: Stücke × Instrumente mit X.
 * Abgelegt als ServiceScores (Role 'parts', nur Admins sehen sie). Aufruf über api/ensemble-parts.php
 * beim „Generate PDFs“ / „PDF for Musicians“ (ServiceMailHelper.js).
 * Musiker-Anweisungen (13.12.2026, service-piece-notes-lib.php): zugeteiltes Blatt ersetzt die Stimme, Hinweise stehen
 * auf dem Deckblatt (allgemein oben, je Stück grün) und als grüner Kasten auf der ersten Seite des Stücks.
 */
require_once __DIR__ . '/part-instruments-lib.php';
require_once __DIR__ . '/PdfMerger.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/pdf-pages-lib.php';
require_once __DIR__ . '/work-scorings-lib.php';
require_once __DIR__ . '/service-piece-notes-lib.php';

/** Stimmen-PDF (Drive mit Cache wie generate-service-scores, sonst lokal) → Bytes oder null. */
function epFileBytes(array $f): ?string {
    if (($f['storage'] ?? '') === 'drive' && !empty($f['drive_file_id'])) {
        $id = (string)$f['drive_file_id'];
        $dir = __DIR__ . '/../uploads/.cache';
        $cache = preg_match('/^[A-Za-z0-9_-]+$/', $id) ? "$dir/{$id}_pfull.pdf" : null;
        if ($cache && is_file($cache) && filesize($cache) > 0 && filemtime($cache) >= time() - 3 * 86400) {
            $b = (string)file_get_contents($cache);
            if (strncmp($b, '%PDF', 4) === 0) return $b;
        }
        require_once __DIR__ . '/DriveClient.php';
        $tmp = tempnam(sys_get_temp_dir(), 'epf_');
        if ($tmp === false || !(new DriveClient())->downloadToFile($id, $tmp)) { if ($tmp) @unlink($tmp); return null; }
        $b = (string)file_get_contents($tmp); @unlink($tmp);
        if (strncmp($b, '%PDF', 4) !== 0) return null;
        if ($cache) { if (!is_dir($dir)) @mkdir($dir, 0775, true); $part = "$cache." . bin2hex(random_bytes(4)) . '.tmp'; if (@file_put_contents($part, $b) === strlen($b)) @rename($part, $cache); @unlink($part); }
        return $b;
    }
    $base = realpath(church_scores_dir());
    $abs = $base ? realpath($base . '/' . (int)$f['WorksID'] . '/' . basename((string)($f['FilePath'] ?: $f['FileName']))) : false;
    if (!$abs || strpos($abs, $base) !== 0) return null;
    $b = (string)file_get_contents($abs);
    return strncmp($b, '%PDF', 4) === 0 ? $b : null;
}

/** Deckblatt/Übersicht über scripts/pdftools/parts-sheets.mjs → PDF-Bytes oder null. */
function epSheet(array $spec): ?string {
    $node = null;
    foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) if (@is_executable($c)) { $node = $c; break; }
    $script = __DIR__ . '/../scripts/pdftools/parts-sheets.mjs';
    if (!$node || !is_file($script)) return null;
    $out = tempnam(sys_get_temp_dir(), 'eps_') . '.pdf';
    $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script) . ' --stdin', [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
    if (!is_resource($proc)) return null;
    fwrite($pipes[0], json_encode($spec + ['out' => $out], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    fclose($pipes[0]);
    $res = json_decode(trim((string)stream_get_contents($pipes[1])), true);
    $err = stream_get_contents($pipes[2]);
    fclose($pipes[1]); fclose($pipes[2]); proc_close($proc);
    $b = !empty($res['ok']) ? (string)@file_get_contents($out) : '';
    @unlink($out);
    if (strncmp($b, '%PDF', 4) !== 0) { error_log('[ensemble-parts] sheet: ' . ($res['error'] ?? substr((string)$err, 0, 200))); return null; }
    return $b;
}

/**
 * Mappen eines Dienstes neu erzeugen. $pieces = [{worksId, section}] in Reihenfolge der Messe.
 * → ['musicians' => [{name, role, parts, title}], 'without' => [Namen ohne Stimme], 'overview' => bool, 'missing' => []]
 * $mode (Proxy kappt nach 60 s, deshalb in Schritten): 'plan' = nur Plätze {idx, name, role, parts} ohne Download,
 * 'seat' = nur Platz $only, 'finish' = Übersicht + alte Mappen aufräumen, 'all' = alles (CLI).
 */
/** Pre-Music des Konzerts davor in die Musiker-Mappen? Vorläufig aus (15.12.2026). */
const EP_WITH_PRE_MUSIC = false;

function epBuild(PDO $pdo, int $sid, array $pieces, string $by, string $mode = 'all', int $only = -1, array $organistItems = []): array {
    $st = $pdo->prepare("SELECT Datum, Uhrzeit, Feast FROM Dienste WHERE id = ?");
    $st->execute([$sid]);
    $svc = $st->fetch(PDO::FETCH_ASSOC);
    if (!$svc) throw new RuntimeException('Service not found');
    $when = (new DateTimeImmutable(substr((string)$svc['Datum'], 0, 10), church_tz()))->format('l, F j, Y') . ($svc['Uhrzeit'] ? ' · ' . appFormatTime12((string)$svc['Uhrzeit']) : '');
    $title = trim((string)($svc['Feast'] ?? '')) ?: 'Mass';
    $church = function_exists('church_identity') ? (string)(church_identity()['name'] ?? '') : '';

    $st = $pdo->prepare("SELECT s.Role, s.BenutzerID, b.Vorname, b.Nachname FROM EnsembleSeats s JOIN Benutzer b ON b.id = s.BenutzerID
                          WHERE s.DiensteID = ? AND s.Section = 'instrumental' AND s.Status <> 'declined' ORDER BY s.SortOrder, s.id");
    $st->execute([$sid]);
    $seats = array_values(array_filter($st->fetchAll(PDO::FETCH_ASSOC), fn($s) => trim((string)$s['Role']) !== ''));

    // Pre-Music: Stücke des Konzerts direkt davor kommen zuerst (Fassung = Wahl im Konzert)
    // Vorläufig aus (15.12.2026, Christoph): Mappen bilden nur den Gottesdienst ab — EP_WITH_PRE_MUSIC wieder auf true, dann kommt sie zurück
    $pre = EP_WITH_PRE_MUSIC ? wsPreMusicConcert($pdo, $sid) : null;
    if ($pre) $pieces = [...$pre['pieces'], ...$pieces];
    // Stücke (jedes Werk einmal) mit Titel/Komponist
    $list = []; $seen = []; $scoringSid = [];
    foreach ($pieces as $p) {
        $wid = (int)($p['worksId'] ?? 0);
        if ($wid <= 0 || isset($seen[$wid])) continue;
        $seen[$wid] = true;
        $list[] = ['worksId' => $wid, 'section' => mb_substr(trim((string)($p['section'] ?? '')), 0, 40)];
        if (!empty($p['scoringService']) && $pre && (int)$p['scoringService'] === $pre['id']) $scoringSid[$wid] = $pre['id'];
    }
    $titles = [];
    if ($list) {
        $ph = implode(',', array_fill(0, count($list), '?'));
        $q = $pdo->prepare("SELECT w.id, w.Title, TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) AS Composer FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id IN ($ph)");
        $q->execute(array_column($list, 'worksId'));
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $titles[(int)$r['id']] = $r;
    }
    // Stimmen dieser Werke
    $files = [];
    if ($list) {
        $full = (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn() ?: 0);
        $ph = implode(',', array_fill(0, count($list), '?'));
        $q = $pdo->prepare("SELECT id, WorksID, Instrument, FileName, FilePath, storage, drive_file_id FROM Files
                             WHERE WorksID IN ($ph) AND COALESCE(Instrument, '') NOT IN ('', 'All parts') AND FileTypes <> ? ORDER BY id");
        $q->execute([...array_column($list, 'worksId'), $full]);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $f) $files[(int)$f['WorksID']][] = $f;
        // Werke ohne eigene Stimmen trotzdem aufnehmen — sonst greift ein gewähltes Arrangement nicht (Hymne ohne Stimmen, 15.12.2026)
        foreach (array_column($list, 'worksId') as $w) $files[$w] ??= [];
        // Besetzungen (13.12.2026): nur Stimmen der im Dienst gewählten Fassung (sonst Standard-Fassung des Werks)
        require_once __DIR__ . '/work-scorings-lib.php';
        $files = wsFilterServiceFiles($pdo, $sid, $files, $scoringSid);
    }
    // Organisten-Noten je Werk (17.11.2026): was der Organist in seiner Mappe hat — Orgel-Plätze bekommen es hinter der Orgelstimme
    $organ = [];
    if ($organistItems) {
        $q = $pdo->prepare("SELECT f.id, f.WorksID, f.Instrument, f.FileName, f.FilePath, f.storage, f.drive_file_id, t.Type AS TypeName
                             FROM Files f LEFT JOIN FileTypes t ON t.id = f.FileTypes WHERE f.WorksID = ? AND (f.FileName = ? OR f.FilePath = ?) LIMIT 1");
        foreach ($organistItems as $it) {
            $wid = (int)($it['worksId'] ?? 0); $fn = basename((string)($it['file'] ?? ''));
            if ($wid <= 0 || $fn === '' || !preg_match('/\.pdf$/i', $fn)) continue;
            $q->execute([$wid, $fn, $fn]);
            if ($r = $q->fetch(PDO::FETCH_ASSOC)) $organ[$wid][(int)$r['id']] = $r;
        }
    }
    // Musiker-Anweisungen (13.12.2026): Zeilen dieses Dienstes (+ Konzert davor für dessen Stücke)
    $spnAll = spnRows($pdo, array_filter([$sid, $pre['id'] ?? 0]));
    $spnFiles = spnFileRows($pdo, array_column($spnAll, 'FilesID'));
    $spnCache = [];
    $spnOf = function (string $role) use (&$spnCache, $spnAll): array { return $spnCache[$role] ??= spnFor($spnAll, ['seat' => $role]); };
    $isOrganSeat = fn(string $role): bool => partInstrBase(partInstrKey($role)) === 'organ';
    // Haken „Full score“ (15.12.2026): Partitur je Stück, bei gewähltem Arrangement die des Arrangements
    $fullSrc = [];
    if ($list && array_filter($spnAll, fn($r) => !empty($r['FullScore']))) {
        $opts = wsOptionsForWorks($pdo, array_column($list, 'worksId'));
        $ch = [];
        foreach ($list as $p) {
            $wid = $p['worksId'];
            $from = (int)($scoringSid[$wid] ?? $sid);
            $eff = isset($opts[$wid]) ? wsEffectiveOption($opts[$wid], ($ch[$from] ??= wsServiceChoices($pdo, $from))[$wid] ?? null) : null;
            $fullSrc[$wid] = $eff && empty($eff['virtual']) ? (int)$eff['worksId'] : $wid;
        }
    }
    $fullFiles = $fullSrc ? spnFullScoreFiles($pdo, $fullSrc) : [];
    /** Dateien eines Platzes für ein Werk: Orgel = Orgelstimme + Organisten-Noten (ohne Doppel), sonst die beste Stimme. */
    $filesFor = function (string $role, int $wid) use (&$pick, &$percAll, &$organ, $isOrganSeat, $spnOf, $spnFiles, $fullFiles): array {
        if (spnIsTacet($spnOf($role), $wid, $isOrganSeat($role))) return [];   // „No instruments“ (15.12.2026)
        $full = isset($fullFiles[$wid]) && spnWantsFullScore($spnOf($role), $wid) ? $fullFiles[$wid] : null;
        $withFull = function (array $l) use ($full): array {   // Partitur hinten dran, nicht doppelt
            if ($full && !in_array((int)$full['id'], array_map(fn($f) => (int)$f['id'], $l), true)) $l[] = $full;
            return $l;
        };
        $assigned = array_values(array_filter(array_map(fn($id) => $spnFiles[$id] ?? null, $spnOf($role)['files'][$wid] ?? [])));
        if ($assigned) return $withFull($assigned);            // Zuteilung ersetzt die automatische Stimme
        if (partInstrKey($role) === 'percussion') return $withFull($percAll($wid));   // alle Schlagwerk-Stimmen (16.12.2026)
        $part = $pick($role, $wid);
        if (!$isOrganSeat($role)) return $withFull($part ? [$part] : []);
        $out = $part ? [(int)$part['id'] => $part] : [];
        foreach ($organ[$wid] ?? [] as $id => $f) {
            if (isset($out[$id]) || ($part && $f['drive_file_id'] && $f['drive_file_id'] === $part['drive_file_id'])) continue;
            $out[$id] = $f;
        }
        return $withFull(array_values($out));
    };

    /*
     * Percussion (16.12.2026): Schlagwerk ist EINE Stimme. Der Platz bekommt alle Schlagwerk-Dateien des Stücks (gleiche Datei
     * nur einmal). Steht eine Sammelstimme da („Timpani, Suspended Cymbal & Glockenspiel“ — der alte Name steckt im Dateinamen),
     * fallen die Einzelstimmen weg, die sie schon enthält.
     */
    $percAll = function (int $wid) use ($files): array {
        $label = fn(array $f): string => mb_strtolower(trim(preg_match('/.* - (.+?)(?: \(\d+\))? \(\d+\)\.pdf$/u', (string)$f['FileName'], $m) ? $m[1] : (string)$f['Instrument']));
        $perc = array_values(array_filter($files[$wid] ?? [], fn($f) => partInstrKey((string)$f['Instrument']) === 'percussion'));
        $covered = [];
        foreach ($perc as $f) {
            $l = $label($f);
            if (preg_match('/[,&+]| and /u', $l)) foreach (preg_split('/\s*(?:,|&|\+|\band\b)\s*/u', $l) as $part) if (trim($part) !== '') $covered[trim($part)] = true;
        }
        $out = []; $seen = [];
        foreach ($perc as $f) {
            $l = $label($f);
            if (isset($covered[$l]) || isset($covered[rtrim($l, 's')]) || isset($covered[$l . 's'])) continue;
            $d = (string)($f['drive_file_id'] ?: 'id' . $f['id']);
            if (isset($seen[$d])) continue;
            $seen[$d] = true; $out[] = $f;
        }
        return $out;
    };

    // Beste Stimme je Platz und Werk (genau vor „gleiches Instrument ohne Nummer“)
    $pick = function (string $role, int $wid) use ($files): ?array {
        $best = null; $score = 0;
        // Gleichstand (Platz „Flute“, Dateien „Flute II“ + „Flute 1“): erste Stimme bzw. Sammelstimme mit 1 vor höheren Nummern (15.12.2026)
        $low = function (string $instr): int { $k = partInstrKey($instr); $nums = partInstrNumbers($instr);
            return $nums ? min($nums) : (preg_match('/\s(i{1,3}|iv)$/', $k, $mm) ? ['i' => 1, 'ii' => 2, 'iii' => 3, 'iv' => 4][$mm[1]] : 0); };
        foreach ($files[$wid] ?? [] as $f) {
            $m = partInstrMatch($role, (string)$f['Instrument']) * 10;
            if ($m) $m += 5 - min(4, $low((string)$f['Instrument']));
            if ($m > $score) { $best = $f; $score = $m; }
        }
        return $best;
    };

    // Orgel = Organist (15.12.2026): Orgel-Plätze bekommen eine Kopie der Organisten-Mappe dieses Dienstes (dort steckt
    // schon alles drin: Hymnen, Messteile, Orgelstimmen der Orchesterstücke, Partitur, Anweisungen) — eine Mappe statt zwei.
    $st = $pdo->prepare("SELECT FilePath FROM ServiceScores WHERE DiensteID = ? AND Role = 'organist' ORDER BY created_at DESC, id DESC LIMIT 1");
    $st->execute([$sid]);
    $fp = (string)($st->fetchColumn() ?: '');
    $organistPdf = $fp !== '' && is_file(APP_SERVICE_SCORES_DIR . '/' . $fp) ? APP_SERVICE_SCORES_DIR . '/' . $fp : '';

    $made = []; $without = []; $missing = []; $titlesKeep = [];
    // Plan: welche Plätze bekommen eine Mappe (ohne Download)
    // Eine Mappe je Stimme, ohne Namen (15.12.2026): zwei Violin-1-Spieler → eine Datei „Part - Violin 1“
    $roleKey = fn(string $r): string => mb_strtolower(trim(preg_replace('/\s+/u', ' ', $r)));
    $firstOf = []; $namesOf = [];
    foreach ($seats as $i => $s) { $k = $roleKey((string)$s['Role']); $firstOf[$k] ??= $i; $namesOf[$k][] = trim($s['Vorname'] . ' ' . $s['Nachname']); }
    $plan = [];
    foreach ($seats as $i => $s) {
        if ($firstOf[$roleKey((string)$s['Role'])] !== $i) continue;
        $n = 0;
        foreach ($list as $p) if ($filesFor((string)$s['Role'], $p['worksId'])) $n++;
        if ($organistPdf && $isOrganSeat((string)$s['Role'])) $n = max($n, 1);
        $plan[] = ['idx' => $i, 'name' => implode(', ', $namesOf[$roleKey((string)$s['Role'])]), 'role' => (string)$s['Role'], 'parts' => $n,
                   'title' => 'Part - ' . trim((string)$s['Role'])];
    }
    if ($mode === 'plan') return ['seats' => $plan];
    if ($mode === 'finish') foreach ($plan as $p) if ($p['parts'] > 0) $titlesKeep[] = $p['title'];
    $bytesCache = [];
    foreach ($seats as $i => $s) {
        if ($mode === 'finish' || ($mode === 'seat' && $i !== $only)) continue;
        if ($firstOf[$roleKey((string)$s['Role'])] !== $i) continue;      // gleiche Stimme schon erzeugt
        $name = implode(', ', $namesOf[$roleKey((string)$s['Role'])]);
        if ($organistPdf && $isOrganSeat((string)$s['Role'])) {
            $bytes = (string)@file_get_contents($organistPdf);
            if (strncmp($bytes, '%PDF', 4) === 0) {
                $fileTitle = 'Part - ' . trim((string)$s['Role']);
                appPersistServiceScore($pdo, $sid, $fileTitle . '.pdf', $bytes, 'parts', $by);
                $titlesKeep[] = $fileTitle;
                $made[] = ['name' => $name, 'role' => (string)$s['Role'], 'parts' => -1, 'title' => $fileTitle, 'sameAsOrganist' => true];
                continue;
            }
        }
        $rows = []; $parts = [];
        foreach ($list as $p) {
            $w = $titles[$p['worksId']] ?? ['Title' => 'Work ' . $p['worksId'], 'Composer' => ''];
            $pieceNotes = $spnOf((string)$s['Role'])['notes'][$p['worksId']] ?? [];
            $row = ['section' => $p['section'], 'title' => (string)$w['Title'], 'composer' => (string)$w['Composer'], 'part' => '', 'page' => 0,
                    'note' => implode(' · ', $pieceNotes), 'tacet' => spnIsTacet($spnOf((string)$s['Role']), $p['worksId'], $isOrganSeat((string)$s['Role']))];
            $labels = []; $first = true;
            foreach ($filesFor((string)$s['Role'], $p['worksId']) as $f) {
                $b = $bytesCache[$f['id']] ??= epFileBytes($f);
                if ($b === null) { $missing[] = (string)$f['FileName']; continue; }
                $labels[] = (string)($f['Instrument'] ?: ($f['TypeName'] ?? 'Score'));
                if ($first && $pieceNotes) $b = spnStamp($b, $pieceNotes, 'right', (string)$w['Title']);
                $first = false;
                $parts[] = ['row' => count($rows), 'bytes' => $b];
            }
            $row['part'] = implode(' + ', array_unique($labels));
            $rows[] = $row;
        }
        if (!$parts) { $without[] = "$name ({$s['Role']})"; continue; }
        // Seitenzahlen: Deckblatt = 1
        $page = 2;
        foreach ($parts as $pt) { if (!$rows[$pt['row']]['page']) $rows[$pt['row']]['page'] = $page; $page += max(1, pdfPageCountFromBytes($pt['bytes'])); }
        $cover = epSheet(['kind' => 'cover', 'church' => $church, 'title' => $title, 'when' => $when, 'person' => '', 'instrument' => (string)$s['Role'], 'rows' => $rows,
                         'notes' => $spnOf((string)$s['Role'])['general']]);
        // Deckblatt länger als eine Seite → Seitenzahlen der Noten verschieben sich, einmal neu erzeugen
        $coverPages = $cover ? pdfPageCountFromBytes($cover) : 1;
        if ($coverPages > 1) {
            foreach ($rows as &$rw) if ($rw['page']) $rw['page'] += $coverPages - 1;
            unset($rw);
            $cover = epSheet(['kind' => 'cover', 'church' => $church, 'title' => $title, 'when' => $when, 'person' => '', 'instrument' => (string)$s['Role'], 'rows' => $rows,
                             'notes' => $spnOf((string)$s['Role'])['general']]);
        }
        $datas = array_merge($cover ? [$cover] : [], array_column($parts, 'bytes'));
        $merged = PdfMerger::merge($datas);
        $fileTitle = 'Part - ' . trim((string)$s['Role']);
        appPersistServiceScore($pdo, $sid, $fileTitle . '.pdf', $merged, 'parts', $by);
        $titlesKeep[] = $fileTitle;
        $made[] = ['name' => $name, 'role' => (string)$s['Role'], 'parts' => count($parts), 'title' => $fileTitle];
    }

    // Übersicht: Stücke × gebuchte Stimmen
    $overview = false;
    if ($mode === 'seat') return ['musicians' => $made, 'without' => $without, 'overview' => false, 'missing' => array_values(array_unique($missing))];
    if ($list && $seats) {
        $cols = [];
        // Nur gebuchte Stimmen, je Stimme eine Spalte, ohne Namen (15.12.2026, Christoph: nicht gebuchte Instrumente nicht zeigen)
        foreach ($seats as $i => $s) if ($firstOf[$roleKey((string)$s['Role'])] === $i)
            $cols[] = ['label' => trim((string)$s['Role']), 'sub' => '', 'booked' => true, 'role' => (string)$s['Role']];
        $orows = [];
        foreach ($list as $p) {
            $w = $titles[$p['worksId']] ?? ['Title' => 'Work ' . $p['worksId']];
            $cells = [];
            foreach ($cols as $c) {
                $cells[] = isset($c['role']) ? (bool)$filesFor($c['role'], $p['worksId'])
                    : (bool)array_filter($files[$p['worksId']] ?? [], fn($f) => (string)$f['Instrument'] === $c['instr']);
            }
            $orows[] = ['section' => $p['section'], 'title' => (string)$w['Title'], 'cells' => $cells];
        }
        $sheet = epSheet(['kind' => 'overview', 'church' => $church, 'title' => $title, 'when' => $when,
            'columns' => array_map(fn($c) => ['label' => $c['label'], 'sub' => $c['sub'], 'booked' => $c['booked']], $cols), 'rows' => $orows]);
        if ($sheet) { appPersistServiceScore($pdo, $sid, 'Parts overview.pdf', $sheet, 'parts', $by); $titlesKeep[] = 'Parts overview'; $overview = true; }
    }

    // Alte Mappen (Platz entfernt/umbesetzt) aufräumen
    $q = $pdo->prepare("SELECT id, Title, FilePath FROM ServiceScores WHERE DiensteID = ? AND Role = 'parts'");
    $q->execute([$sid]);
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $old) {
        if (in_array($old['Title'], $titlesKeep, true)) continue;
        $abs = realpath(APP_SERVICE_SCORES_DIR . '/' . $old['FilePath']);
        if ($abs && strpos($abs, realpath(APP_SERVICE_SCORES_DIR)) === 0) @unlink($abs);
        $pdo->prepare("DELETE FROM ServiceScores WHERE id = ?")->execute([$old['id']]);
    }
    return ['musicians' => $made, 'without' => $without, 'overview' => $overview, 'missing' => array_values(array_unique($missing))];
}
