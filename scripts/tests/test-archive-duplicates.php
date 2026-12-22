<?php
/**
 * scripts/tests/test-archive-duplicates.php
 * Tests für api/archive-duplicates-lib.php gegen die echte DB — NUR LESEND.
 * Die Fixtures werden aus vorhandenen Werken gewählt (kein Insert/Update).
 *
 * Run: php scripts/tests/test-archive-duplicates.php
 */
require_once __DIR__ . '/../../api/archive-duplicates-lib.php';

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}
function findCand(array $list, int $workId): ?array {
    foreach ($list as $c) if ($c['workId'] === $workId) return $c;
    return null;
}

// ── reine Helfer ──
check('hymn key: Satzzeichen/Groß', 'o come all ye faithful', adupHymnTitleKey('O Come, All Ye Faithful!'));
check('hymn key: Akzente', 'duermete nino lindo', adupHymnTitleKey('Duérmete, niño lindo'));
check('input: snake_case', 42, adupNormalizeInput(['exclude_work_id' => '42'])['excludeWorkId']);
check('input: ungültiger sha1 verworfen', '', adupNormalizeInput(['sha1' => 'xyz'])['sha1']);
check('strong: info zählt nicht', false, archiveHasStrongDuplicate([['info' => true, 'score' => 100]]));
check('strong: score 85', true, archiveHasStrongDuplicate([['info' => false, 'score' => 85]]));
check('volume: römisch = arabisch', ['vol' => '5'], aiVolumeKeys('Hymn Intonations, Volume V'));
check('volume: Vol. 36', ['vol' => '36'], aiVolumeKeys("The Organist's Companion, Vol 36"));
check('volume: Heft + Op.', ['book' => '2'], aiVolumeKeys('Op. 65, Choralimprovisationen Heft 2'));
check('volume: Set III', ['set' => '3'], aiVolumeKeys('10 Hymn Preludes Set III'));
check('volume: kein Treffer in Wörtern', [], aiVolumeKeys('Variations on a Theme, Setting in Blue'));
check('conflict: Volume V vs VI', true, aiVolumeConflict(aiVolumeKeys('Hymn Intonations, Volume V'), aiVolumeKeys('Harmonizations: Hymn Intonations, Volume VI')));
check('conflict: Band 1 vs Band I', false, aiVolumeConflict(aiVolumeKeys('Orgelwerke Band 1'), aiVolumeKeys('Orgelwerke Band I')));
check('conflict: nur einer mit Band', false, aiVolumeConflict(aiVolumeKeys('Orgelwerke'), aiVolumeKeys('Orgelwerke Band 2')));
check('conflict: XIV vs XIII', true, aiVolumeConflict(aiVolumeKeys('Choralwerke Heft XIV'), aiVolumeKeys('Choralwerke Heft XIII')));

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

check('leere Eingabe → keine Kandidaten', [], archiveFindDuplicates($pdo, []));

// ── Fixture: Einzelwerk mit Komponist, Werkverzeichnis-Opus und SHA-1-Datei (keine Hymne) ──
$w = null;
$st = $pdo->query("SELECT w.id, w.Title, w.Opus, w.CategoryID, w.ComposerID, c.FirstName, c.LastName, f.Sha1
    FROM Works w JOIN Composer c ON c.id = w.ComposerID JOIN Files f ON f.WorksID = w.id
    WHERE w.ParentWorkID IS NULL AND w.CategoryID IS NOT NULL AND w.CategoryID <> 4
      AND f.Sha1 IS NOT NULL AND f.Sha1 <> '' AND c.LastName <> '' AND CHAR_LENGTH(w.Title) >= 12
      AND w.Opus REGEXP '^(BWV|BuxWV|Op\\\\.|HWV|KV) ?[0-9]+'
    ORDER BY w.id LIMIT 50");
foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
    // Datei darf nur an diesem einen Werk hängen, sonst ist der exclude-Test nicht eindeutig
    $n = $pdo->prepare("SELECT COUNT(DISTINCT WorksID) FROM Files WHERE Sha1 = ?"); $n->execute([$r['Sha1']]);
    if ((int)$n->fetchColumn() === 1 && aiOpusKey((string)$r['Opus']) !== '' && mb_strlen(aiNormTitle($r['Title'])) >= 8) { $w = $r; break; }
}
if (!$w) { echo "  FAIL - keine Fixture gefunden\n"; exit(1); }
$wid = (int)$w['id'];
echo "  (Fixture: #$wid „{$w['Title']}\" {$w['Opus']} — {$w['LastName']}, Kat. {$w['CategoryID']})\n";

// SHA-1
$r = archiveFindDuplicates($pdo, ['sha1' => $w['Sha1']]);
$c = findCand($r, $wid);
check('sha1: Werk gefunden', true, $c !== null);
check('sha1: reason same_file', 'same_file', $c['reason'] ?? null);
check('sha1: score 100', 100, $c['score'] ?? null);
check('sha1: fileName gesetzt', true, !empty($c['fileName']));
check('sha1: files angehängt', true, is_array($c['files'] ?? null) && count($c['files']) >= 1);
check('sha1 + excludeWorkId → leer', null, findCand(archiveFindDuplicates($pdo, ['sha1' => $w['Sha1'], 'excludeWorkId' => $wid]), $wid));

// Titel + Komponist (Id)
$base = ['title' => $w['Title'], 'composerId' => (int)$w['ComposerID'], 'categoryId' => (int)$w['CategoryID'], 'opus' => $w['Opus']];
$r = archiveFindDuplicates($pdo, $base);
$c = findCand($r, $wid);
check('titel+composerId: gefunden', true, $c !== null);
check('titel+composerId: same_title_composer', 'same_title_composer', $c['reason'] ?? null);
check('titel+composerId: score >= 90', true, ($c['score'] ?? 0) >= 90);
check('titel+composerId: hasStrong', true, archiveHasStrongDuplicate($r));
check('excludeWorkId wirkt', null, findCand(archiveFindDuplicates($pdo, $base + ['excludeWorkId' => $wid]), $wid));
check('includeFiles=0 → kein files-Feld', false, array_key_exists('files', findCand(archiveFindDuplicates($pdo, $base + ['includeFiles' => 0]), $wid) ?? ['files' => 1]));

// Komponist als Name („Nachname, Vorname") und als „Vorname Nachname"
$nameComma = trim($w['LastName'] . ', ' . $w['FirstName'], ', ');
check('composerName „Nachname, Vorname"', true, findCand(archiveFindDuplicates($pdo, ['title' => $w['Title'], 'composerName' => $nameComma, 'categoryId' => (int)$w['CategoryID']]), $wid) !== null);
if (!preg_match('/\s/', $w['LastName'])) {
    $nameFree = trim($w['FirstName'] . ' ' . $w['LastName']);
    check('composerName „Vorname Nachname"', true, findCand(archiveFindDuplicates($pdo, ['title' => $w['Title'], 'composerName' => $nameFree, 'categoryId' => (int)$w['CategoryID']]), $wid) !== null);
}

// Kategorie-Filter: gleicher Titel in anderer Rubrik ist kein Duplikat
$otherCat = (int)$w['CategoryID'] === 1 ? 2 : 1;
check('andere Kategorie → nicht gefunden', null, findCand(archiveFindDuplicates($pdo, ['title' => $w['Title'], 'composerId' => (int)$w['ComposerID'], 'categoryId' => $otherCat]), $wid));

// Opus: gleicher Komponist + andere Werkverzeichnis-Nummer = anderes Werk
check('Opus-Widerspruch → nicht gefunden', null, findCand(archiveFindDuplicates($pdo, ['title' => $w['Title'], 'composerId' => (int)$w['ComposerID'], 'categoryId' => (int)$w['CategoryID'], 'opus' => 'BWV 99999']), $wid));
// Opus-Treffer trotz anderem Titel
$c = findCand(archiveFindDuplicates($pdo, ['title' => 'Zzz Völlig anderer Titel', 'composerId' => (int)$w['ComposerID'], 'categoryId' => (int)$w['CategoryID'], 'opus' => $w['Opus']]), $wid);
check('gleiches Opus + Komponist → same_opus_composer', 'same_opus_composer', $c['reason'] ?? null);

// Tippfehler im Titel → similar_title
$typo = $w['Title'];
$pos = (int)floor(mb_strlen($typo) / 2);
$typo = mb_substr($typo, 0, $pos) . 'x' . mb_substr($typo, $pos + 1);
$c = findCand(archiveFindDuplicates($pdo, ['title' => $typo, 'composerId' => (int)$w['ComposerID'], 'categoryId' => (int)$w['CategoryID']]), $wid);
check('Tippfehler → similar_title', 'similar_title', $c['reason'] ?? null);
check('similar_title schwächer als same_title', true, ($c['score'] ?? 100) < 85);

// Nur Titel (ohne Komponist/Kategorie): gefunden, aber schwächer + Laufzeit
$t0 = microtime(true);
$r = archiveFindDuplicates($pdo, ['title' => $w['Title']]);
$ms = (int)round((microtime(true) - $t0) * 1000);
$c = findCand($r, $wid);
check('nur Titel: gefunden', true, $c !== null);
check('nur Titel: kein starker Verdacht aus Titel allein', true, ($c['score'] ?? 0) <= 80);
check("nur Titel: < 3 s ({$ms} ms)", true, $ms < 3000);

// Sortierung: absteigende Scores
$r = archiveFindDuplicates($pdo, $base + ['sha1' => $w['Sha1'], 'limit' => 20]);
$scores = array_column($r, 'score');
$sorted = $scores; rsort($sorted);
check('Sortierung nach score absteigend', $sorted, $scores);
check('same_file gewinnt bei Mehrfach-Grund', 'same_file', findCand($r, $wid)['reason'] ?? null);
check('reasons sammelt beide Gründe', true, count(findCand($r, $wid)['reasons'] ?? []) >= 2);

// ── Hymnen: gleicher Titel + gleiche Tune = Ausgabe (nur Info) ──
$h = $pdo->query("SELECT w.TunesID, MIN(w.id) a, MAX(w.id) b, MIN(w.Title) t FROM Works w
    WHERE w.CategoryID = 4 AND w.TunesID IS NOT NULL AND w.Title <> ''
    GROUP BY w.TunesID, LOWER(w.Title) HAVING COUNT(*) = 2 ORDER BY w.TunesID LIMIT 1")->fetch(PDO::FETCH_ASSOC);
if ($h) {
    $r = archiveFindDuplicates($pdo, ['title' => $h['t'], 'categoryId' => 4, 'tuneId' => (int)$h['TunesID'], 'excludeWorkId' => (int)$h['a']]);
    $c = findCand($r, (int)$h['b']);
    check('Hymne: andere Ausgabe gefunden', 'same_hymn_edition', $c['reason'] ?? null);
    check('Hymne: info=true', true, $c['info'] ?? null);
    check('Hymne: kein starker Verdacht', false, archiveHasStrongDuplicate($r));
    check('Hymne: exclude selbst', null, findCand($r, (int)$h['a']));
    check('Hymne ohne Tune → keine Titel-Warnung', [], archiveFindDuplicates($pdo, ['title' => $h['t'], 'categoryId' => 4]));
    check('Hymne andere Tune → nichts', null, findCand(archiveFindDuplicates($pdo, ['title' => $h['t'], 'categoryId' => 4, 'tuneId' => 999999999]), (int)$h['b']));
} else {
    echo "  (skip Hymnen: kein Paar gefunden)\n";
}

// ── Stück in einem Sammelband: Kandidat mit parentWorkId, Dateien des Bands ──
$p = $pdo->query("SELECT w.id, w.Title, w.ParentWorkID, w.CategoryID, w.ComposerID FROM Works w
    JOIN Composer c ON c.id = w.ComposerID
    WHERE w.ParentWorkID IS NOT NULL AND w.CategoryID <> 4 AND c.LastName NOT IN ('', 'Anonymous', 'Various Composers')
      AND CHAR_LENGTH(w.Title) >= 10 ORDER BY w.id LIMIT 1")->fetch(PDO::FETCH_ASSOC);
if ($p) {
    $q = ['title' => $p['Title'], 'composerId' => (int)$p['ComposerID'], 'categoryId' => (int)$p['CategoryID']];
    $c = findCand(archiveFindDuplicates($pdo, $q), (int)$p['id']);
    check('Stück: gefunden', true, $c !== null);
    check('Stück: parentWorkId', (int)$p['ParentWorkID'], $c['parentWorkId'] ?? null);
    check('Stück: exclude über Band', null, findCand(archiveFindDuplicates($pdo, $q + ['excludeWorkId' => (int)$p['ParentWorkID']]), (int)$p['id']));
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
