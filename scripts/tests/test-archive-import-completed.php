<?php
/**
 * scripts/tests/test-archive-import-completed.php
 * Bulk-Import (api/archive-import.php): Anlegen setzt Works.Completed = 1 (manueller Haken, angelegt =
 * angeschaut); leere Pflichtfelder kommen nur als Hinweis `missing` zurück — für Einzelwerke,
 * Sammelband + Stücke (mit Vererbung vom Band) und promote_collection.
 *
 * Läuft gegen die ECHTE DB, aber komplett in EINER Transaktion, die am Ende zurückgerollt wird
 * (auch bei Fehlern). Kein Drive-Zugriff außer mit --drive: dann eine winzige Test-PDF im
 * Staging-Ordner Archiv/_incoming (MD5-Abgleich Temp ↔ Staging) — danach in den Papierkorb.
 *
 * Run: php scripts/tests/test-archive-import-completed.php [--drive]
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../../api/archive-import.php';

$_SESSION = ['user' => ['id' => 0, 'email' => 'test-archive-import@localhost', 'permissions' => []]];

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . json_encode($expected, JSON_UNESCAPED_UNICODE) . ", got " . json_encode($actual, JSON_UNESCAPED_UNICODE) . "\n"; }
}

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$MARK = 'ZZ-TEST-IMPORT-' . bin2hex(random_bytes(3));
$by = 'test-archive-import';

function catId(PDO $pdo, string $name): int {
    $id = aiCategoryIdByName($pdo, $name);
    if (!$id) { echo "  FAIL - Kategorie „$name\" fehlt\n"; exit(1); }
    return $id;
}
function dbRow(PDO $pdo, int $id): array {
    $st = $pdo->prepare('SELECT * FROM Works WHERE id = ?');
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: [];
}

// ── reine Helfer (ohne DB-Schreibzugriff) ──
echo "Helfer\n";
check('Duration m:ss → ms', 270000, aiDurationMs('4:30'));
check('Duration ms bleibt', 90000, aiDurationMs(90000));
check('Duration 0 → null', null, aiDurationMs('0'));
check('AdditionalComposers ohne Hauptkomponist', '[5,7]', aiAdditionalComposersJson(['5', 3, 7, 5], 3));
check('AdditionalComposers leer → null', null, aiAdditionalComposersJson('[]', 3));
check('Flag „true"', 1, aiFlag('true'));
check('Flag leer', 0, aiFlag(''));

$tmp = tempnam(sys_get_temp_dir(), 'aitest');
file_put_contents($tmp, '%PDF-1.4 test');
check('Staging-Abgleich: gleiche MD5', true, aiStagedMatchesFile(['size' => filesize($tmp), 'md5Checksum' => md5_file($tmp)], $tmp));
check('Staging-Abgleich: andere MD5', false, aiStagedMatchesFile(['size' => filesize($tmp), 'md5Checksum' => str_repeat('0', 32)], $tmp));
check('Staging-Abgleich: andere Größe', false, aiStagedMatchesFile(['size' => 1, 'md5Checksum' => md5_file($tmp)], $tmp));
check('Staging-Abgleich: nur SHA-1', true, aiStagedMatchesFile(['appProperties' => ['sha1' => sha1_file($tmp)]], $tmp));
@unlink($tmp);

$CHOIR = catId($pdo, 'Choir');
$ORGAN_LIT = catId($pdo, 'Organ (Literature)');
$ORGAN_PLUS = catId($pdo, 'Organ +');
// Seit 26.09.2026 heißt die Akklamation mit Cantor-Vers „Liturgy (Alleluia Verse)“; nur sie verlangt den Refrain
// („Liturgy (Alleluia Refrain)“ ist jetzt der Gemeinderuf selbst).
$ALLELUIA_VERSE = catId($pdo, 'Liturgy (Alleluia Verse)');
$composerId = (int)$pdo->query("SELECT id FROM Composer WHERE LastName <> '' AND LastName NOT LIKE 'Various%' ORDER BY id LIMIT 1")->fetchColumn();
$composer2 = (int)$pdo->query("SELECT id FROM Composer WHERE LastName <> '' AND LastName NOT LIKE 'Various%' AND id <> $composerId ORDER BY id LIMIT 1")->fetchColumn();
$langId = (int)$pdo->query("SELECT id FROM Language ORDER BY id LIMIT 1")->fetchColumn();

$pdo->beginTransaction();
try {
    // ── Einzelwerke ──
    echo "Einzelwerk (import)\n";
    $full = aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Choir complete", 'CategoryID' => $CHOIR, 'ComposerID' => $composerId, 'LanguageID' => $langId,
        'Voicing' => 'SATB', 'Key' => 'C-Major', 'Difficulty' => '2', 'Duration' => '3:05', 'Preferred' => true, 'Disliked' => false,
        'AdditionalComposers' => [$composer2, $composerId], 'RehearsalsNeeded' => '0',
    ]]);
    $r = aiInsertWork($pdo, $full, $by);
    $row = dbRow($pdo, $r['id']);
    check('Chor mit allen Pflichtfeldern → Completed 1', 1, (int)$row['Completed']);
    check('Rückgabe completed', 1, $r['completed']);
    check('missing leer', [], $r['missing']);
    check('Duration in ms gespeichert', 185000, (int)$row['Duration']);
    check('AdditionalComposers ohne Hauptkomponist', json_encode([$composer2]), $row['AdditionalComposers']);
    check('Preferred gesetzt', 1, (int)$row['Preferred']);
    check('RehearsalsNeeded 0 erlaubt', 0, (int)$row['RehearsalsNeeded']);

    $r = aiInsertWork($pdo, aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Choir no key", 'CategoryID' => $CHOIR, 'ComposerID' => $composerId, 'LanguageID' => $langId,
        'Voicing' => 'SATB', 'Difficulty' => '1', 'Preferred' => 1, 'Disliked' => 1,
    ]]), $by);
    $row = dbRow($pdo, $r['id']);
    check('Chor ohne Tonart → trotzdem Completed 1 (Hinweis per missing)', 1, (int)$row['Completed']);
    check('missing = Key', ['Key'], $r['missing']);
    check('Disliked schlägt Preferred', [0, 1], [(int)$row['Preferred'], (int)$row['Disliked']]);

    $r = aiInsertWork($pdo, aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Organ", 'CategoryID' => $ORGAN_LIT, 'ComposerID' => $composerId, 'Voicing' => 'SATB', 'LanguageID' => $langId,
    ]]), $by);
    $row = dbRow($pdo, $r['id']);
    check('Orgel: Titel + Komponist reichen → Completed 1', 1, (int)$row['Completed']);
    check('Orgel: ausgeblendete Felder geleert (Voicing/Language)', [null, null], [$row['Voicing'], $row['LanguageID']]);

    $r = aiInsertWork($pdo, aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Alleluia", 'CategoryID' => $ALLELUIA_VERSE, 'ComposerID' => $composerId, 'LanguageID' => $langId,
        'Voicing' => 'SATB', 'Key' => 'F-Major', 'Difficulty' => '1',
    ]]), $by);
    check('Alleluia Verse ohne Refrain → Completed 1', 1, (int)dbRow($pdo, $r['id'])['Completed']);
    check('missing = AlleluiaRefrain', ['AlleluiaRefrain'], $r['missing']);

    // Altes Eingabeformat (Server-Ordner-Import vor Phase 2) + Opus aus dem Titel
    $legacy = aiWorkFieldsFromInput($pdo, ['title' => "$MARK Toccata BWV 565", 'categoryId' => $ORGAN_LIT, 'favorite' => true]);
    check('Legacy: Opus aus Titel', 'BWV 565', $legacy['Opus']);
    check('Legacy: Opus aus Titel entfernt', "$MARK Toccata", $legacy['Title']);
    $r = aiInsertWork($pdo, $legacy, $by);
    check('Legacy ohne Komponist → Completed 1, missing = ComposerID', [1, ['ComposerID']], [(int)dbRow($pdo, $r['id'])['Completed'], $r['missing']]);

    // ── Sammelband (import_collection, DB-Teil) ──
    echo "Sammelband (import_collection)\n";
    $album = aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Trumpet Album", 'CategoryID' => $ORGAN_PLUS, 'ComposerID' => $composerId, 'Instruments' => 'Trumpet',
        'IsCollection' => 1,
    ]]);
    $album['IsCollection'] = 1;
    $a = aiInsertWork($pdo, $album, $by);
    check('Band (IsCollection) mit Titel + Komponist → Completed 1', 1, $a['completed']);
    $file = ['drive_id' => 'TEST-DRIVE-' . $MARK, 'name' => "Partitur - $MARK.pdf", 'file_type' => AI_FILETYPE_SCORE, 'sha1' => null];
    $res = aiCreateCollectionPieces($pdo, $a['id'], $album, [
        ['title' => 'Piece B', 'page' => 5, 'page_end' => null, 'composer_id' => $composerId, 'key' => null, 'fields' => ['Difficulty' => '2'], 'completed' => 1],
        ['title' => 'Piece A', 'page' => 1, 'page_end' => null, 'composer_id' => $composerId, 'key' => 'D-Major', 'fields' => ['Difficulty' => '3']],
        ['title' => '', 'page' => 9],   // ungültig → übersprungen
    ], $file, $by);
    check('2 Stücke angelegt', 2, $res['created'] ?? null);
    $kids = $pdo->query("SELECT * FROM Works WHERE ParentWorkID = " . (int)$a['id'] . " ORDER BY PageStart")->fetchAll(PDO::FETCH_ASSOC);
    check('Seitenbereich A 1–4', [1, 4], [(int)$kids[0]['PageStart'], (int)$kids[0]['PageEnd']]);
    check('Stück A vollständig → Completed 1', 1, (int)$kids[0]['Completed']);
    check('Stück B ohne Tonart → Completed 1', 1, (int)$kids[1]['Completed']);
    check('Stück B missing = Key', ['Key'], $res['children'][1]['missing'] ?? null);
    check('band-weites Instruments in Stücke geschrieben', ['Trumpet', 'Trumpet'], [$kids[0]['Instruments'], $kids[1]['Instruments']]);
    check('Stücke tragen Kategorie des Bandes', [$ORGAN_PLUS, $ORGAN_PLUS], [(int)$kids[0]['CategoryID'], (int)$kids[1]['CategoryID']]);
    $fc = $pdo->prepare('SELECT COUNT(*) FROM Files WHERE drive_file_id = ?'); $fc->execute([$file['drive_id']]);
    check('Files-Zeile je Stück auf dieselbe Drive-Datei', 2, (int)$fc->fetchColumn());
    check('Band nach Stücken Completed 1', 1, $res['albumCompleted'] ?? null);

    echo "Chorbuch mit Vererbung\n";
    $book = aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Choir Book", 'CategoryID' => $CHOIR, 'LanguageID' => $langId, 'Voicing' => 'SATB',
    ]]);
    $book['IsCollection'] = 1;
    $book['ComposerID'] = aiVariousComposerId($pdo);
    $b = aiInsertWork($pdo, $book, $by);
    $res = aiCreateCollectionPieces($pdo, $b['id'], $book, [
        ['title' => 'Anthem 1', 'page' => 1, 'page_end' => 3, 'composer_id' => $composerId, 'key' => 'G-Major', 'fields' => ['Difficulty' => '1']],
        ['title' => 'Anthem 2', 'page' => 4, 'page_end' => 6, 'composer_id' => $composer2, 'key' => 'G-Major', 'fields' => ['Difficulty' => '1', 'Voicing' => 'SSA']],
        ['title' => 'Anthem 3', 'page' => 7, 'composer' => '', 'key' => 'G-Major', 'fields' => ['Difficulty' => '1']],
    ], null, $by);
    $kids = $pdo->query("SELECT * FROM Works WHERE ParentWorkID = " . (int)$b['id'] . " ORDER BY PageStart")->fetchAll(PDO::FETCH_ASSOC);
    check('Sprache vom Band geschrieben', [$langId, $langId, $langId], array_map(fn($k) => (int)$k['LanguageID'], $kids));
    check('Voicing nur leere geerbt', ['SATB', 'SSA', 'SATB'], array_column($kids, 'Voicing'));
    check('Stücke mit Komponist vollständig', [1, 1], [(int)$kids[0]['Completed'], (int)$kids[1]['Completed']]);
    check('Stück ohne Komponist (Band = Various) → Completed 1, Hinweis missing', [1, ['ComposerID']], [(int)$kids[2]['Completed'], $res['children'][2]['missing'] ?? null]);
    check('letztes Stück ohne Ende bleibt offen', null, $kids[2]['PageEnd']);

    // ── promote_collection: Completed je Stück serverseitig ──
    echo "promote_collection\n";
    $w = aiInsertWork($pdo, aiWorkFieldsFromInput($pdo, ['fields' => [
        'Title' => "$MARK Promote Me", 'CategoryID' => $CHOIR, 'ComposerID' => $composerId, 'LanguageID' => $langId, 'Voicing' => 'SATB',
    ]]), $by);
    $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage, drive_file_id, created_at, created_by) VALUES (?,?,?,?,'drive',?,NOW(),?)")
        ->execute([$w['id'], "$MARK.pdf", "$MARK.pdf", AI_FILETYPE_SCORE, 'TEST-PROMOTE-' . $MARK, $by]);
    check('Werk angelegt → Completed 1 (auch ohne Key/Difficulty)', 1, (int)dbRow($pdo, $w['id'])['Completed']);
    $p = promoteToCollection($pdo, ['work_id' => $w['id'], 'completed' => 1, 'pieces' => [
        ['title' => 'Movement 1', 'page' => 1, 'key' => 'C-Major', 'fields' => ['Difficulty' => '2'], 'completed' => 0],
        ['title' => 'Movement 2', 'page' => 3, 'completed' => 1],
    ]]);
    check('promote ok', true, !empty($p['ok']));
    $byTitle = array_column($p['children'] ?? [], null, 'Title');
    check('Stück mit Key/Difficulty → Completed 1', 1, (int)($byTitle['Movement 1']['Completed'] ?? -1));
    check('Stück ohne Key → Completed 1 (neu angelegt)', 1, (int)($byTitle['Movement 2']['Completed'] ?? -1));
    check('promote schreibt Sprache nicht ins Stück (keine Vererbung)', null, array_key_exists('LanguageID', $byTitle['Movement 1'] ?? []) ? $byTitle['Movement 1']['LanguageID'] : 'x');
    check('Band nach Umwandlung: Karte braucht nur Titel + Komponist → 1', 1, (int)dbRow($pdo, $w['id'])['Completed']);
    check('incomplete-Zähler (Stücke mit Hinweis missing)', 1, $p['incomplete'] ?? null);
} catch (\Throwable $e) {
    $failures++;
    echo "  FAIL - Exception: " . $e->getMessage() . ' @ ' . basename($e->getFile()) . ':' . $e->getLine() . "\n";
} finally {
    if ($pdo->inTransaction()) $pdo->rollBack();
}
$left = $pdo->prepare("SELECT COUNT(*) FROM Works WHERE Title LIKE ?");
$left->execute([$MARK . '%']);
check('Rollback: keine Testwerke übrig', 0, (int)$left->fetchColumn());

// ── Temp-PDF bearbeiten (lokal, ohne Drive) ──
echo "edit_temp (lokal)\n";
$node = aiNodeBin();
if (!$node) {
    echo "  skip - node nicht gefunden\n";
} else {
    aiEnsureTempDir();
    $tempName = bin2hex(random_bytes(8)) . '_test-edit.pdf';
    $tempPath = AI_TEMP_DIR . '/' . $tempName;
    $mk = sprintf('%s --input-type=module -e %s', escapeshellarg($node), escapeshellarg(
        "import { PDFDocument } from 'pdf-lib'; import { writeFileSync } from 'node:fs';"
        . "const d = await PDFDocument.create(); for (let i = 0; i < 3; i++) d.addPage([200, 300]);"
        . "writeFileSync(process.argv[1], await d.save());"));
    exec('cd ' . escapeshellarg(__DIR__ . '/../pdftools') . ' && ' . $mk . ' ' . escapeshellarg($tempPath) . ' 2>&1', $o, $rc);
    if ($rc !== 0 || !is_file($tempPath)) {
        $failures++; echo "  FAIL - Test-PDF nicht erzeugt: " . implode(' ', $o) . "\n";
    } else {
        $md5Before = md5_file($tempPath);
        $e1 = editTempPdf(['tempFile' => $tempName, 'rotate' => 90, 'expected_pages' => 3]);
        check('drehen ok', true, !empty($e1['ok']));
        check('drehen: Seitenzahl bleibt', 3, $e1['pages_after'] ?? null);
        check('drehen ändert die Datei (→ Import lädt bearbeitete Fassung)', false,
            aiStagedMatchesFile(['md5Checksum' => $md5Before], $tempPath));
        $e2 = editTempPdf(['tempFile' => $tempName, 'delete' => [2], 'expected_pages' => 3]);
        check('Seite löschen ok', true, !empty($e2['ok']));
        check('Seite löschen: 2 übrig', 2, $e2['pages_after'] ?? null);
        $e3 = editTempPdf(['tempFile' => $tempName, 'delete' => [1], 'expected_pages' => 3]);
        check('falsche expected_pages → nichts geändert', true, isset($e3['error']));
        check('Datei danach weiter 2 Seiten', 2, aiCountPdfPages($tempPath));
        check('ohne Anweisung → Fehler', true, array_key_exists('error', @editTempPdf(['tempFile' => $tempName])));
        @unlink($tempPath);
    }
}

// ── optional: Staging-Ordner auf Drive (winzige Test-PDF, danach Papierkorb) ──
if (in_array('--drive', $argv, true)) {
    echo "Drive-Staging (--drive)\n";
    $drive = new DriveClient();
    if (!$drive->isConnected()) {
        echo "  skip - Drive nicht verbunden\n";
    } else {
        $local = tempnam(sys_get_temp_dir(), 'aistg') . '.pdf';
        file_put_contents($local, "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
        $fileId = null;
        try {
            $created = $drive->createFile($local, 'ZZ-test-archive-import-' . bin2hex(random_bytes(3)) . '.pdf', duIncomingFolderId($drive));
            $fileId = (string)$created['id'];
            $drive->setAppProperties($fileId, ['uploadedBy' => '0', 'stagedAt' => (string)time()]);
            $info = duLoadStaged($drive, ['fileId' => $fileId]);
            check('Staging-Datei geladen', false, isset($info['error']));
            check('unveränderte Temp-Kopie = Staging (→ verschieben)', true, aiStagedMatchesFile($info, $local));
            file_put_contents($local, "\n% edited", FILE_APPEND);
            check('bearbeitete Temp-Kopie ≠ Staging (→ hochladen)', false, aiStagedMatchesFile($info, $local));
        } catch (\Throwable $e) {
            $failures++; echo "  FAIL - Drive: " . $e->getMessage() . "\n";
        } finally {
            if ($fileId) { aiDiscardStaged($drive, $fileId); echo "  (Test-Datei $fileId in den Papierkorb)\n"; }
            @unlink($local);
        }
    }
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
