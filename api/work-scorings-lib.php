<?php
/**
 * api/work-scorings-lib.php — Besetzungen (Scorings) je Werk, seit 13.12.2026 (Migration 248).
 *
 * Ein Werk kann mehrere Fassungen haben (z. B. „Original – Full Orchestra" und eine eigene Weihnachtsbesetzung).
 * WorkScorings = Fassungen, ScoringFiles = Dateien je Fassung (eine Datei kann in mehreren stecken).
 * Dateien ohne Fassung gelten für alle Fassungen des Werks (Chorpartitur, Aufnahmen, später hochgeladene Stimmen).
 * ServiceWorkScorings = gewählte Fassung je Dienst und Werk; ohne Eintrag gilt die Standard-Fassung.
 * Genutzt von api/work-scorings.php (Archiv + Anwesenheitsfenster), api/ensemble-parts-lib.php (Musiker-Mappen)
 * und api/orchestra-parts.php (aufgeteilte Stimmen erben die Fassungen der Sammel-PDF).
 */
require_once __DIR__ . '/part-instruments-lib.php';

/** Fassungen dieser Werke: worksId → [{id, name, notes, isDefault, sortOrder, fileIds:[]}] (Standard zuerst). */
function wsScoringsForWorks(PDO $pdo, array $workIds): array {
    $workIds = array_values(array_unique(array_filter(array_map('intval', $workIds), fn($v) => $v > 0)));
    if (!$workIds) return [];
    $ph = implode(',', array_fill(0, count($workIds), '?'));
    $q = $pdo->prepare("SELECT id, WorksID, Name, Notes, IsDefault, SortOrder FROM WorkScorings WHERE WorksID IN ($ph) ORDER BY WorksID, IsDefault DESC, SortOrder, id");
    $q->execute($workIds);
    $out = []; $byId = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $s = ['id' => (int)$r['id'], 'worksId' => (int)$r['WorksID'], 'name' => (string)$r['Name'], 'notes' => (string)($r['Notes'] ?? ''),
              'isDefault' => (bool)$r['IsDefault'], 'sortOrder' => (int)$r['SortOrder'], 'fileIds' => []];
        $out[$s['worksId']][] = $s;
        $byId[$s['id']] = [$s['worksId'], count($out[$s['worksId']]) - 1];
    }
    if ($byId) {
        // Nur Dateien, die es noch gibt und die zum selben Werk gehören (gelöschte Dateien hinterlassen sonst Leichen)
        $ph2 = implode(',', array_fill(0, count($byId), '?'));
        $q = $pdo->prepare("SELECT sf.ScoringID, sf.FilesID FROM ScoringFiles sf JOIN WorkScorings s ON s.id = sf.ScoringID
                             JOIN Files f ON f.id = sf.FilesID AND f.WorksID = s.WorksID WHERE sf.ScoringID IN ($ph2) ORDER BY sf.FilesID");
        $q->execute(array_keys($byId));
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
            [$w, $i] = $byId[(int)$r['ScoringID']];
            $out[$w][$i]['fileIds'][] = (int)$r['FilesID'];
        }
    }
    return $out;
}

/** Dateityp/Dateiname, der zu einer Fassung gehört (Stimmen, Partituren, Notensatz) — Chorpartitur, Aufnahmen usw. gelten für alle. */
function wsIsScoringFile(string $type, string $fileName): bool {
    return (bool)preg_match('/^(orchestra|instrumental part|full score|dorico|sibelius|finale|musescore)$/i', trim($type))
        || (bool)preg_match('/\.(dorico|sib|musx|mscz)$/i', $fileName);
}

/**
 * Werk ohne Fassungen: der jetzige Stand wird automatisch „Original" (Standard) mit allen Stimmen, Partituren und
 * Notensatz-Dateien (Christoph, 13.12.2026: „was jetzt in einem Eintrag ist, ist immer automatisch Original").
 * Gibt die id des Originals zurück, 0 wenn das Werk schon Fassungen hat.
 */
function wsEnsureOriginal(PDO $pdo, int $wid, string $by): int {
    $q = $pdo->prepare("SELECT COUNT(*) FROM WorkScorings WHERE WorksID = ?");
    $q->execute([$wid]);
    if ((int)$q->fetchColumn() > 0) return 0;
    $pdo->prepare("INSERT INTO WorkScorings (WorksID, Name, Notes, IsDefault, SortOrder, created_at, created_by) VALUES (?, 'Original', NULL, 1, 1, NOW(), ?)")
        ->execute([$wid, $by]);
    $id = (int)$pdo->lastInsertId();
    $f = $pdo->prepare("SELECT f.id, COALESCE(ft.Type, '') AS Type, COALESCE(f.FileName, '') AS FileName FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes WHERE f.WorksID = ?");
    $f->execute([$wid]);
    $ins = $pdo->prepare("INSERT IGNORE INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) VALUES (?,?,NOW(),?)");
    foreach ($f->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if (wsIsScoringFile((string)$r['Type'], (string)$r['FileName'])) $ins->execute([$id, (int)$r['id'], $by]);
    }
    return $id;
}

/** Standard-Fassung einer Liste (IsDefault, sonst die erste); null = Werk hat keine Fassungen. */
function wsDefaultOf(array $scorings): ?array {
    foreach ($scorings as $s) if ($s['isDefault']) return $s;
    return $scorings[0] ?? null;
}

/** Gewählte Fassungen eines Dienstes: worksId → scoringId (nur gesetzte). */
function wsServiceChoices(PDO $pdo, int $sid): array {
    $q = $pdo->prepare("SELECT WorksID, ScoringID FROM ServiceWorkScorings WHERE DiensteID = ?");
    $q->execute([$sid]);
    return array_map('intval', $q->fetchAll(PDO::FETCH_KEY_PAIR));
}

/** Wirksame Fassung eines Werks in diesem Dienst (Wahl des Dienstes, sonst Standard); null = keine Fassungen. */
function wsEffective(array $scorings, ?int $chosenId): ?array {
    if ($chosenId) foreach ($scorings as $s) if ($s['id'] === $chosenId) return $s;
    return wsDefaultOf($scorings);
}

/**
 * Gehört diese Datei zur Fassung? Ja, wenn sie ihr zugeordnet ist oder keiner Fassung des Werks
 * (= gilt für alle). Ohne Fassung ($scoring null) gehört alles dazu.
 */
function wsFileInScoring(int $fileId, ?array $scoring, array $scoringsOfWork): bool {
    if (!$scoring) return true;
    if (in_array($fileId, $scoring['fileIds'], true)) return true;
    foreach ($scoringsOfWork as $s) if (in_array($fileId, $s['fileIds'], true)) return false;
    return true;
}

/**
 * Stimmen-Dateien eines Dienstes auf die gewählten Fassungen eingrenzen.
 * $files = worksId → [Files-Zeilen mit id]; Werke ohne Fassungen bleiben unverändert.
 */
function wsFilterServiceFiles(PDO $pdo, int $sid, array $files, array $sidByWork = []): array {
    if (!$files) return $files;
    $opts = wsOptionsForWorks($pdo, array_keys($files));
    if (!$opts) return $files;
    $chosenBy = [];   // $sidByWork: Werk → anderer Dienst, dessen Wahl gilt (Pre-Music-Konzert vor der Messe)
    foreach ($files as $wid => $list) {
        if (empty($opts[$wid])) continue;
        $from = (int)($sidByWork[$wid] ?? $sid);
        $chosen = $chosenBy[$from] ??= wsServiceChoices($pdo, $from);
        $eff = wsEffectiveOption($opts[$wid], $chosen[$wid] ?? null);
        if (!$eff || !empty($eff['virtual'])) continue;      // „Hymnal only": Stimmen der Hymne wie bisher
        if ((int)$eff['worksId'] !== (int)$wid) {
            // Arrangement gewählt (15.12.2026): statt der Stimmen der Hymne die Stimmen des Arrangements
            $full = (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn() ?: 0);
            $q = $pdo->prepare("SELECT id, WorksID, Instrument, FileName, FilePath, storage, drive_file_id FROM Files
                                 WHERE WorksID = ? AND COALESCE(Instrument, '') NOT IN ('', 'All parts') AND FileTypes <> ? ORDER BY id");
            $q->execute([(int)$eff['worksId'], $full]);
            $list = $q->fetchAll(PDO::FETCH_ASSOC);
        }
        $files[$wid] = array_values(array_filter($list, fn($f) => wsFileInScoring((int)$f['id'], $eff, $eff['ofWork'])));
    }
    return $files;
}

/** Instrumente einer Fassung (Stimmen-Dateien mit Instrument, ohne Full Score/„All parts"), in Partiturreihenfolge. */
function wsInstruments(PDO $pdo, int $wid, ?array $scoring, array $scoringsOfWork): array {
    $full = (int)($pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn() ?: 0);
    $q = $pdo->prepare("SELECT id, Instrument FROM Files WHERE WorksID = ? AND COALESCE(Instrument, '') NOT IN ('', 'All parts') AND FileTypes <> ?");
    $q->execute([$wid, $full]);
    $names = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $f) {
        if (wsFileInScoring((int)$f['id'], $scoring, $scoringsOfWork)) $names[(string)$f['Instrument']] = true;
    }
    static $order = null;
    $order ??= $pdo->query("SELECT Name, SortOrder FROM PartInstruments")->fetchAll(PDO::FETCH_KEY_PAIR);
    $list = array_keys($names);
    usort($list, fn($a, $b) => (($order[$a] ?? 999) <=> ($order[$b] ?? 999)) ?: strnatcasecmp($a, $b));
    return $list;
}

/** Neue Datei (aufgeteilte Stimme, weitere Zeile derselben Datei) in dieselben Fassungen wie die Quelle. */
function wsCopyFileScorings(PDO $pdo, int $fromFileId, int $toFileId, string $by): void {
    if ($fromFileId <= 0 || $toFileId <= 0) return;
    try {
        $pdo->prepare("INSERT IGNORE INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) SELECT ScoringID, ?, NOW(), ? FROM ScoringFiles WHERE FilesID = ?")
            ->execute([$toFileId, $by, $fromFileId]);
    } catch (Throwable $e) { error_log('[work-scorings] copy ' . $e->getMessage()); }
}

/**
 * Pre-Music (13.12.2026): Konzert direkt vor der Messe (selber Tag, Typ Concert, höchstens 3 Std. vorher,
 * gemeinsamer Chor — z. B. Christmas Concert 22:15 vor der Christmette 23:00). Konzert und Messe sind ein Block:
 * die Musiker der Messe spielen auch das Konzert, ihre Mappe beginnt mit den Konzertstücken.
 * → ['id' => Konzert-Dienst, 'pieces' => [{worksId, section, scoringService}]] oder null.
 */
function wsPreMusicConcert(PDO $pdo, int $sid): ?array {
    $st = $pdo->prepare("SELECT c.* FROM Dienste m JOIN Dienste c ON DATE(c.Datum) = DATE(m.Datum) AND c.Auswahl = 9 AND c.id <> m.id
                          AND c.Uhrzeit IS NOT NULL AND m.Uhrzeit IS NOT NULL AND c.Uhrzeit <= m.Uhrzeit
                          AND TIME_TO_SEC(m.Uhrzeit) - TIME_TO_SEC(c.Uhrzeit) <= 10800
                          AND EXISTS (SELECT 1 FROM ServiceChoirs a JOIN ServiceChoirs b ON b.ChoirID = a.ChoirID WHERE a.DiensteID = m.id AND b.DiensteID = c.id)
                         WHERE m.id = ? AND m.Auswahl BETWEEN 1 AND 4 ORDER BY c.Uhrzeit DESC LIMIT 1");
    $st->execute([$sid]);
    $c = $st->fetch(PDO::FETCH_ASSOC);
    if (!$c) return null;
    $nums = [];
    foreach (array_keys($c) as $k) if (preg_match('/^ChoirPiece(\d+)$/', $k, $m)) $nums[] = (int)$m[1];
    sort($nums);
    $pieces = [];
    foreach ($nums as $n) {
        $wid = (int)($c['ChoirPiece' . $n] ?? 0);
        if ($wid > 0) $pieces[] = ['worksId' => $wid, 'section' => 'Pre-Music ' . $n, 'scoringService' => (int)$c['id']];
    }
    return $pieces ? ['id' => (int)$c['id'], 'pieces' => $pieces] : null;
}


/**
 * Werke für die Besetzungswahl eines Dienstes: zuerst die Pre-Music des Konzerts davor, dann die eigenen.
 * → [worksId => Dienst, dessen Wahl gilt] (Konzert gewinnt, wie in den Musiker-Mappen).
 */
function wsWorksWithPreMusic(PDO $pdo, int $sid, array $worksIds): array {
    $from = [];
    $pre = wsPreMusicConcert($pdo, $sid);
    foreach ($pre['pieces'] ?? [] as $p) $from[(int)$p['worksId']] ??= $pre['id'];
    foreach ($worksIds as $w) if ((int)$w > 0) $from[(int)$w] ??= $sid;
    return $from;
}

// ── Arrangements für Hymnen (15.12.2026, Migration 250) ───────────────────────────────────────────
// Ein eigenes Arrangement (eigenes Werk mit Partitur + Stimmen, z. B. „Joy to the World" mit Bläsern) wird
// ausdrücklich für einzelne Hymnal-Ausgaben freigegeben (ArrangementHymns). Nicht automatisch über Titel + Tune,
// weil die Texte der Chorstimmen nicht zu jedem Hymnal passen (Christoph, 15.12.2026).
// Im Dienst hat eine freigegebene Hymne dann die Besetzungen „Hymnal only" (bzw. ihre eigenen Fassungen) + die
// Fassungen der Arrangements. Die Wahl steht wie sonst in ServiceWorkScorings (WorksID = Hymne, ScoringID = Fassung
// des Arrangement-Werks); die Musiker-Mappen nehmen dann die Stimmen des Arrangements.

/** Freigegebene Arrangements je Hymne: hymnId → [arrangementWorksId, …]. */
function wsArrangementsForHymns(PDO $pdo, array $hymnIds): array {
    $hymnIds = array_values(array_unique(array_filter(array_map('intval', $hymnIds), fn($v) => $v > 0)));
    if (!$hymnIds) return [];
    try {
        $ph = implode(',', array_fill(0, count($hymnIds), '?'));
        $q = $pdo->prepare("SELECT HymnWorksID, ArrangementWorksID FROM ArrangementHymns WHERE HymnWorksID IN ($ph) ORDER BY ArrangementWorksID");
        $q->execute($hymnIds);
    } catch (Throwable $e) { return []; }   // Tabelle fehlt (Migration noch nicht gelaufen)
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_NUM) as [$h, $a]) $out[(int)$h][] = (int)$a;
    return $out;
}

/**
 * Wählbare Besetzungen je Werk eines Dienstes: worksId → [Option…]. Option = Fassung (wie wsScoringsForWorks) mit
 * 'worksId' = Werk, dem die Fassung gehört (bei Arrangements das Arrangement-Werk), 'ofWork' = alle Fassungen dieses
 * Werks (für wsFileInScoring), 'arrangement' = bool. Hat eine Hymne Arrangements, aber keine eigenen Fassungen, steht
 * vorn das virtuelle „Hymnal only" (id 0, Standard). Werke ohne Fassungen und ohne Arrangements fehlen.
 */
function wsOptionsForWorks(PDO $pdo, array $workIds): array {
    $workIds = array_values(array_unique(array_filter(array_map('intval', $workIds), fn($v) => $v > 0)));
    if (!$workIds) return [];
    $arr = wsArrangementsForHymns($pdo, $workIds);
    $arrIds = $arr ? array_values(array_unique(array_merge(...array_values($arr)))) : [];
    $all = wsScoringsForWorks($pdo, array_merge($workIds, $arrIds));
    $titles = [];
    if ($arrIds) {
        $ph = implode(',', array_fill(0, count($arrIds), '?'));
        $q = $pdo->prepare("SELECT id, Title FROM Works WHERE id IN ($ph)");
        $q->execute($arrIds);
        $titles = $q->fetchAll(PDO::FETCH_KEY_PAIR);
    }
    $out = [];
    foreach ($workIds as $wid) {
        $own = $all[$wid] ?? [];
        $opts = [];
        foreach ($own as $s) $opts[] = $s + ['ofWork' => $own, 'arrangement' => false];
        foreach ($arr[$wid] ?? [] as $aid) {
            if ($aid === $wid) continue;
            $list = $all[$aid] ?? [];
            $t = trim((string)($titles[$aid] ?? "Work $aid"));
            foreach ($list as $s) {
                // short = Abzeichen im Dienst (nur die Fassung, sonst rutscht es in eine zweite Zeile), name = Auswahlliste
                $opts[] = array_merge($s, ['name' => 'Arr.: ' . $t . (count($list) > 1 ? ' – ' . $s['name'] : ''),
                    'short' => count($list) > 1 ? $s['name'] : 'Arrangement',
                    'isDefault' => false, 'ofWork' => $list, 'arrangement' => true]);
            }
        }
        if (!$opts) continue;
        if (!$own) {
            array_unshift($opts, ['id' => 0, 'worksId' => $wid, 'name' => 'Hymnal only', 'notes' => '', 'isDefault' => true,
                'sortOrder' => 0, 'fileIds' => [], 'ofWork' => [], 'arrangement' => false, 'virtual' => true]);
        }
        $out[$wid] = $opts;
    }
    return $out;
}

/** Wirksame Option (Wahl des Dienstes, sonst Standard). */
function wsEffectiveOption(array $opts, ?int $chosenId): ?array {
    if ($chosenId) foreach ($opts as $o) if ($o['id'] === $chosenId) return $o;
    foreach ($opts as $o) if ($o['isDefault']) return $o;
    return $opts[0] ?? null;
}

/** Instrumente einer Option (virtuelles „Hymnal only" = alle Stimmen der Hymne). */
function wsOptionInstruments(PDO $pdo, array $o): array {
    return wsInstruments($pdo, (int)$o['worksId'], !empty($o['virtual']) ? null : $o, $o['ofWork']);
}

/** Kandidaten für die Freigabe eines Arrangements: Hymnen (Kat. HymnTune) mit passendem Titel oder deren Tune, dazu alle schon freigegebenen. */
function wsArrangementCandidates(PDO $pdo, int $aid): array {
    $q = $pdo->prepare("SELECT Title, TunesID FROM Works WHERE id = ?");
    $q->execute([$aid]);
    $a = $q->fetch(PDO::FETCH_ASSOC);
    if (!$a) return [];
    $norm = fn($s) => trim(preg_replace('/[^a-z0-9]+/', ' ', mb_strtolower(preg_replace("/['\x{2018}\x{2019}]/u", '', (string)$s))));
    $title = $norm($a['Title']);
    $hymnCat = (int)($pdo->query("SELECT id FROM Category WHERE Category = 'HymnTune' LIMIT 1")->fetchColumn() ?: 4);
    $q = $pdo->prepare("SELECT HymnWorksID FROM ArrangementHymns WHERE ArrangementWorksID = ?");
    $q->execute([$aid]);
    $approved = array_flip(array_map('intval', $q->fetchAll(PDO::FETCH_COLUMN)));
    $q = $pdo->prepare("SELECT w.id, w.Title, w.TunesID, w.`Hymnal Number` AS Num, h.Name AS Hymnal, t.Tune AS Tune
                         FROM Works w LEFT JOIN Hymnals h ON h.id = w.HymnalsID LEFT JOIN Tunes t ON t.id = w.TunesID
                         WHERE w.CategoryID = ? AND w.id <> ?");
    $q->execute([$hymnCat, $aid]);
    $rows = $q->fetchAll(PDO::FETCH_ASSOC);
    $titleHit = function (array $r) use ($norm, $title): bool {
        $t = $norm($r['Title']);
        return $title !== '' && $t !== '' && (str_starts_with($t, $title) || str_starts_with($title, $t));
    };
    // Tunes der Titel-Treffer (+ Tune des Arrangements) — so kommen auch Ausgaben mit abweichendem Titel dazu
    $tunes = [];
    if ((int)$a['TunesID'] > 0) $tunes[(int)$a['TunesID']] = true;
    foreach ($rows as $r) if ($titleHit($r) && (int)$r['TunesID'] > 0) $tunes[(int)$r['TunesID']] = true;
    $out = [];
    foreach ($rows as $r) {
        $id = (int)$r['id'];
        if (!isset($approved[$id]) && !$titleHit($r) && !isset($tunes[(int)$r['TunesID']])) continue;
        $out[] = ['id' => $id, 'title' => (string)$r['Title'], 'hymnal' => (string)($r['Hymnal'] ?? ''), 'number' => (string)($r['Num'] ?? ''),
                  'tune' => (string)($r['Tune'] ?? ''), 'approved' => isset($approved[$id])];
    }
    usort($out, fn($x, $y) => strnatcasecmp($x['hymnal'] ?: '~', $y['hymnal'] ?: '~') ?: strnatcasecmp($x['title'], $y['title']));
    return $out;
}
