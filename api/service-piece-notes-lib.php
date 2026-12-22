<?php
/**
 * api/service-piece-notes-lib.php — Musiker-Anweisungen je Dienst und Stück (13.12.2026, Tabelle ServicePieceNotes).
 *
 * Eine Zeile = Ziel (Target) + optional ein Blatt (FilesID) + optional ein Hinweis (Note):
 *   - Target ''         = alle Musiker (jeder Instrumentalisten-Platz + Organist-Mappe)
 *   - 'Organist'        = Organist-Mappe und Orgel-Plätze
 *   - 'Cantor' / 'Choir'= Cantor- bzw. Chor-Mappen (choir, guest, oneanddone)
 *   - sonst Instrument  = Plätze, deren Rolle dazu passt (partInstrMatch, „Organ“ trifft auch die Organist-Mappe)
 * WorksID 0 = allgemeiner Hinweis (Infoblatt/Deckblatt oben).
 * Blatt: bei Instrumentalisten ERSETZT es die automatische Stimme dieses Stücks, in Organist/Cantor/Choir-Mappen
 * kommt es hinter die vorhandenen Noten des Stücks (dort liegt der Chorsatz meist schon).
 * UI: src/core/behaviors/piece-notes.js (📝 im Dienst-Dialog), API: api/service-piece-notes.php.
 */
require_once __DIR__ . '/part-instruments-lib.php';

const SPN_SPECIAL = ['Organist', 'Cantor', 'Choir'];

/** Alle Zeilen eines oder mehrerer Dienste (mit Dateiname), sortiert. */
function spnRows(PDO $pdo, array $sids): array {
    $sids = array_values(array_unique(array_filter(array_map('intval', $sids), fn($v) => $v > 0)));
    if (!$sids) return [];
    try {
        $ph = implode(',', array_fill(0, count($sids), '?'));
        $q = $pdo->prepare("SELECT n.id, n.DiensteID, n.WorksID, n.Target, n.FilesID, n.Note, n.FullScore, n.Tacet, n.SortOrder, f.FileName, f.Instrument AS FileInstrument
                             FROM ServicePieceNotes n LEFT JOIN Files f ON f.id = n.FilesID
                             WHERE n.DiensteID IN ($ph) ORDER BY n.DiensteID, n.WorksID, n.SortOrder, n.id");
        $q->execute($sids);
        return $q->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) { error_log('[piece-notes] ' . $e->getMessage()); return []; }   // Tabelle fehlt → nichts
}

/**
 * Trifft eine Zeile den Empfänger? $who = ['seat' => Rolle] (Instrumentalisten-Platz) oder ['version' => cantor|choir|guest|oneanddone|organist].
 */
function spnMatches(string $target, array $who): bool {
    $t = trim($target);
    if (isset($who['seat'])) {
        $role = (string)$who['seat'];
        $isOrgan = partInstrBase(partInstrKey($role)) === 'organ';
        if ($t === '') return true;
        if ($t === 'Organist') return $isOrgan;
        if (in_array($t, SPN_SPECIAL, true)) return false;
        return partInstrMatch($role, $t) > 0;
    }
    $v = (string)($who['version'] ?? '');
    if ($v === 'organist') return $t === '' || $t === 'Organist' || partInstrBase(partInstrKey($t)) === 'organ';
    if ($v === 'cantor') return $t === 'Cantor';
    if (in_array($v, ['choir', 'guest', 'oneanddone'], true)) return $t === 'Choir';
    return false;
}

/** Für einen Empfänger: ['general' => [Text], 'notes' => [wid => [Text]], 'files' => [wid => [FilesID]]]. */
function spnFor(array $rows, array $who): array {
    // fullScore: [wid => true], 0 = alle Stücke (Haken „Full score“, 15.12.2026 — für den Organisten gedacht)
    // tacet: [wid => Bits] — 1 = ohne Instrumente, 2 = ohne Orgel, 3 = beides (15.12.2026)
    $out = ['general' => [], 'notes' => [], 'files' => [], 'fullScore' => [], 'tacet' => []];
    foreach ($rows as $r) {
        if (!spnMatches((string)$r['Target'], $who)) continue;
        $wid = (int)$r['WorksID'];
        if (!empty($r['FullScore'])) $out['fullScore'][$wid] = true;
        if ((int)($r['Tacet'] ?? 0) > 0 && $wid > 0) $out['tacet'][$wid] = ($out['tacet'][$wid] ?? 0) | (int)$r['Tacet'];
        $note = trim((string)($r['Note'] ?? ''));
        if ($note !== '') {
            if ($wid === 0) $out['general'][] = $note; else $out['notes'][$wid][] = $note;
        }
        if ($wid > 0 && (int)$r['FilesID'] > 0) $out['files'][$wid][] = (int)$r['FilesID'];
    }
    foreach ($out['notes'] as &$n) $n = array_values(array_unique($n)); unset($n);
    foreach ($out['files'] as &$f) $f = array_values(array_unique($f)); unset($f);
    $out['general'] = array_values(array_unique($out['general']));
    return $out;
}

/** Anzeigename des Ziels auf Blättern. */
function spnTargetLabel(string $t): string { return trim($t) === '' ? 'All musicians' : trim($t); }

/**
 * Zeilen eines Dienstes für ein Stück (WorksID 0 = allgemein) ersetzen. $rows = [{target, fileId?, note?}].
 * Datei muss zum Werk gehören (bei WorksID 0 keine Datei). Leere Zeilen fallen weg.
 */
function spnSave(PDO $pdo, int $sid, int $wid, array $rows, string $by): int {
    $clean = [];
    $fileOk = function (int $fid) use ($pdo, $wid): bool {
        if ($fid <= 0 || $wid <= 0) return false;
        $q = $pdo->prepare("SELECT WorksID FROM Files WHERE id = ?");
        $q->execute([$fid]);
        $owner = (int)$q->fetchColumn();
        if ($owner === $wid) return true;
        // Blatt eines für diese Hymne freigegebenen Arrangements (15.12.2026)
        require_once __DIR__ . '/work-scorings-lib.php';
        return $owner > 0 && in_array($owner, wsArrangementsForHymns($pdo, [$wid])[$wid] ?? [], true);
    };
    foreach (array_slice($rows, 0, 60) as $r) {
        $target = mb_substr(trim((string)($r['target'] ?? '')), 0, 60);
        // Zeilenumbrüche bleiben (15.12.2026), Leerzeichen je Zeile zusammengefasst, höchstens eine Leerzeile am Stück
        $note = preg_replace(["/\r\n?/u", "/[^\S\n]+/u", "/ *\n */u", "/\n{3,}/u"], ["\n", ' ', "\n", "\n\n"], (string)($r['note'] ?? ''));
        $note = mb_substr(trim($note), 0, 2000);
        $fid = (int)($r['fileId'] ?? 0);
        if (!$fileOk($fid)) $fid = 0;
        $full = !empty($r['fullScore']) ? 1 : 0;
        $tacet = $wid > 0 ? max(0, min(3, (int)($r['tacet'] ?? 0))) : 0;
        // „No instruments“ (Ziel leer = alle) bzw. einzelner Musiker tacet (Ziel gesetzt, z. B. Piano beim Psalm, 15.12.2026)
        if ($tacet) { $clean[] = [$target, null, $target !== '' && $note !== '' ? $note : null, 0, $tacet]; continue; }
        if ($note === '' && $fid === 0 && !$full) continue;
        $clean[] = [$target, $fid ?: null, $note !== '' ? $note : null, $full, 0];
    }
    $own = !$pdo->inTransaction();
    if ($own) $pdo->beginTransaction();
    try {
        $pdo->prepare("DELETE FROM ServicePieceNotes WHERE DiensteID = ? AND WorksID = ?")->execute([$sid, $wid]);
        $ins = $pdo->prepare("INSERT INTO ServicePieceNotes (DiensteID, WorksID, Target, FilesID, Note, FullScore, Tacet, SortOrder, created_at, created_by, modified_at, modified_by)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, NOW(), ?)");
        foreach ($clean as $i => [$t, $f, $n, $fs, $tc]) $ins->execute([$sid, $wid, $t, $f, $n, $fs, $tc, $i + 1, $by, $by]);
        if ($own) $pdo->commit();
    } catch (Throwable $e) { if ($own) $pdo->rollBack(); throw $e; }
    return count($clean);
}

/** Files-Zeilen per id (für Zuteilungen), Schlüssel = id. */
function spnFileRows(PDO $pdo, array $ids): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), fn($v) => $v > 0)));
    if (!$ids) return [];
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $q = $pdo->prepare("SELECT f.id, f.WorksID, f.Instrument, f.FileName, f.FilePath, f.storage, f.drive_file_id, t.Type AS TypeName
                         FROM Files f LEFT JOIN FileTypes t ON t.id = f.FileTypes WHERE f.id IN ($ph)");
    $q->execute($ids);
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $out[(int)$r['id']] = $r;
    return $out;
}

/** Kurzlabel eines Dienstes für Wochenend-Mappen, z. B. „Sun 12pm“. */
function spnServiceShort(PDO $pdo, int $sid): string {
    $q = $pdo->prepare("SELECT Datum, Uhrzeit FROM Dienste WHERE id = ?");
    $q->execute([$sid]);
    $r = $q->fetch(PDO::FETCH_ASSOC);
    if (!$r) return '#' . $sid;
    $d = (new DateTimeImmutable(substr((string)$r['Datum'], 0, 10), church_tz()))->format('D');
    $t = $r['Uhrzeit'] ? strtolower(str_replace([':00', ' '], '', appFormatTime12((string)$r['Uhrzeit']))) : '';
    return trim("$d $t");
}

/** Grüne Hinweis-Kästen oben auf die erste Seite (scripts/pdftools/stamp-label.mjs); bei Fehler bleibt die PDF unverändert. */
function spnStamp(string $bytes, array $notes, string $side = 'right', string $title = ''): string {
    $labels = array_map(fn($t) => ['text' => mb_substr((string)$t, 0, 600), 'color' => 'green'], array_values(array_filter($notes, fn($t) => trim((string)$t) !== '')));
    if (!$labels) return $bytes;
    $node = null;
    foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) if (@is_executable($c)) { $node = $c; break; }
    $script = __DIR__ . '/../scripts/pdftools/stamp-label.mjs';
    if (!$node || !is_file($script)) return $bytes;
    $in = tempnam(sys_get_temp_dir(), 'spn_'); $out = $in . '.out.pdf';
    try {
        file_put_contents($in, $bytes);
        $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script) . ' --stdin', [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
        if (!is_resource($proc)) return $bytes;
        fwrite($pipes[0], json_encode(['in' => $in, 'out' => $out, 'labels' => $labels, 'side' => $side, 'title' => $title], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        fclose($pipes[0]);
        $res = json_decode(trim((string)stream_get_contents($pipes[1])), true);
        $err = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]); proc_close($proc);
        $b = empty($res['ok']) ? '' : (string)@file_get_contents($out);
        if (strncmp($b, '%PDF', 4) === 0) return $b;
        error_log('[piece-notes] stamp: ' . ($res['error'] ?? trim(substr((string)$err, 0, 200))));
        return $bytes;
    } finally { @unlink($in); @unlink($out); }
}

/** Will der Empfänger die Partitur dieses Stücks? ($spn = Ergebnis von spnFor) */
function spnWantsFullScore(array $spn, int $wid): bool { return !empty($spn['fullScore'][0]) || !empty($spn['fullScore'][$wid]); }

/**
 * Partitur (Dateityp Full Score, PDF) je Werk: [wid => Files-Zeile]. $src = [wid => Werk, dessen Partitur gilt]
 * (bei gewähltem Arrangement das Arrangement-Werk). Mehrere Partituren → die zuerst hochgeladene.
 */
function spnFullScoreFiles(PDO $pdo, array $src): array {
    $out = [];
    $q = $pdo->prepare("SELECT f.id, f.WorksID, f.Instrument, f.FileName, f.FilePath, f.storage, f.drive_file_id, t.Type AS TypeName
                         FROM Files f JOIN FileTypes t ON t.id = f.FileTypes
                         WHERE f.WorksID = ? AND t.Type = 'Full Score' AND LOWER(COALESCE(f.FileName, '')) LIKE '%.pdf' ORDER BY f.id LIMIT 1");
    foreach ($src as $wid => $from) {
        $q->execute([(int)$from]);
        if ($r = $q->fetch(PDO::FETCH_ASSOC)) $out[(int)$wid] = $r;
    }
    return $out;
}

/** Stück ohne Noten für diesen Empfänger? Bit 1 = Instrumente, Bit 2 = Orgel („Organ too“ / „Piano instead of organ“). */
function spnIsTacet(array $spn, int $wid, bool $organ): bool {
    $lvl = (int)($spn['tacet'][$wid] ?? 0);
    return (bool)($lvl & ($organ ? 2 : 1));
}

/**
 * Orgel = Organist (15.12.2026): Orgelstimme je Werk aus der im Dienst gewählten Fassung (bzw. dem gewählten Arrangement),
 * [wid => Files-Zeile]. Treffer: Stimme „Organ“ (partInstrMatch) oder ein Instrumentname mit „Organ“ (z. B. Piano/Organ).
 */
function spnOrganParts(PDO $pdo, int $sid, array $wids): array {
    $wids = array_values(array_unique(array_filter(array_map('intval', $wids), fn($v) => $v > 0)));
    if (!$wids) return [];
    require_once __DIR__ . '/work-scorings-lib.php';
    $full = (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn() ?: 0);
    $ph = implode(',', array_fill(0, count($wids), '?'));
    $q = $pdo->prepare("SELECT id, WorksID, Instrument, FileName, FilePath, storage, drive_file_id FROM Files
                         WHERE WorksID IN ($ph) AND COALESCE(Instrument, '') NOT IN ('', 'All parts') AND FileTypes <> ?
                           AND LOWER(COALESCE(FileName, '')) LIKE '%.pdf' ORDER BY id");
    $q->execute([...$wids, $full]);
    $files = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $f) $files[(int)$f['WorksID']][] = $f;
    foreach ($wids as $w) $files[$w] ??= [];
    $files = wsFilterServiceFiles($pdo, $sid, array_filter($files) + array_fill_keys($wids, []));
    $out = [];
    foreach ($files as $w => $list) {
        $best = null; $score = 0;
        foreach ($list as $f) {
            $m = partInstrMatch('Organ', (string)$f['Instrument']) * 2 ?: (preg_match('/\borgan\b/i', (string)$f['Instrument']) ? 1 : 0);
            if ($m > $score) { $best = $f; $score = $m; }
        }
        if ($best) $out[(int)$w] = $best;
    }
    return $out;
}

