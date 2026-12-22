<?php
/**
 * scripts/tests/test-piece-notes.php — Musiker-Anweisungen (13.12.2026): Ziel-Regeln, Speichern, Zuteilung in den
 * Musiker-Mappen (epBuild 'plan', ohne Download/Schreiben von PDFs). Echte DB in einer Transaktion mit Rollback.
 * Aufruf: php scripts/tests/test-piece-notes.php [serviceId mit Instrumentalisten-Plätzen, Standard 3063] [worksId, Standard 9029]
 */
$base = dirname(__DIR__, 2);
require "$base/api/env-loader.php"; require_once "$base/api/db.php"; require_once "$base/api/ensemble-parts-lib.php";
$pdo = getDB(); $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$sid = (int)($argv[1] ?? 3063); $wid = (int)($argv[2] ?? 9029);
$fail = 0;
$ok = function (bool $c, string $m) use (&$fail) { echo ($c ? '  ok   ' : '  FAIL ') . $m . "\n"; if (!$c) $fail++; };

// Ziel-Regeln
$ok(spnMatches('', ['seat' => 'Violin 1']), 'all musicians → violin seat');
$ok(spnMatches('', ['version' => 'organist']), 'all musicians → organist folder');
$ok(!spnMatches('', ['version' => 'choir']) && !spnMatches('', ['version' => 'cantor']), 'all musicians ≠ choir/cantor');
$ok(spnMatches('Flute', ['seat' => 'Flute 2']) && !spnMatches('Flute', ['seat' => 'Oboe']), 'Flute → Flute 2, not Oboe');
$ok(spnMatches('Organist', ['seat' => 'Organ']) && spnMatches('Organ', ['version' => 'organist']), 'Organist ↔ organ seat / Organ → organist folder');
$ok(spnMatches('Choir', ['version' => 'guest']) && !spnMatches('Choir', ['seat' => 'Violin 1']), 'Choir → guest folder, not seats');

$pdo->beginTransaction();
try {
    $pdo->prepare("DELETE FROM ServicePieceNotes WHERE DiensteID = ?")->execute([$sid]);
    $plan0 = epBuild($pdo, $sid, [['worksId' => $wid, 'section' => 'Offertory']], 'test', 'plan')['seats'];
    $q = $pdo->prepare("SELECT f.id FROM Files f JOIN FileTypes t ON t.id = f.FileTypes WHERE f.WorksID = ? AND t.Type = 'Octavo' LIMIT 1");
    $q->execute([$wid]); $oct = (int)$q->fetchColumn();
    $ok($oct > 0, "octavo on work $wid: $oct");
    // Platz ohne Stimme in diesem Werk (gewählte Fassung) suchen
    $q = $pdo->prepare("SELECT id, WorksID, Instrument FROM Files WHERE WorksID = ? AND COALESCE(Instrument,'') NOT IN ('', 'All parts')");
    $q->execute([$wid]);
    $eff = wsFilterServiceFiles($pdo, $sid, [$wid => $q->fetchAll(PDO::FETCH_ASSOC)])[$wid] ?? [];
    $noPart = null;
    foreach ($plan0 as $p) {
        if (!array_filter($eff, fn($f) => partInstrMatch($p['role'], (string)$f['Instrument']) > 0)) { $noPart = $p; break; }
    }
    $ok($noPart !== null, 'a seat without part in this piece: ' . ($noPart['role'] ?? '-'));
    $n = spnSave($pdo, $sid, $wid, [
        ['target' => $noPart['role'] ?? 'Harp', 'fileId' => $oct, 'note' => 'Play the SOPRANO line'],
        ['target' => 'Flute', 'note' => '8va in verse 3'],
        ['target' => '', 'fileId' => 999999999, 'note' => ''],          // fremde Datei, ohne Hinweis → fällt weg
    ], 'test');
    $ok($n === 2, "saved 2 of 3 lines ($n)");
    spnSave($pdo, $sid, 0, [['target' => '', 'note' => 'Call time 10:30 in the loft'], ['target' => '', 'fileId' => $oct, 'note' => '']], 'test');
    $rows = spnRows($pdo, [$sid]);
    $ok(count($rows) === 3, 'general line kept, file dropped on general (' . count($rows) . ' rows)');
    $plan1 = epBuild($pdo, $sid, [['worksId' => $wid, 'section' => 'Offertory']], 'test', 'plan')['seats'];
    $by = fn($plan, $role) => array_values(array_filter($plan, fn($p) => $p['role'] === $role))[0]['parts'] ?? -1;
    $ok($by($plan1, $noPart['role']) === $by($plan0, $noPart['role']) + 1, "{$noPart['role']} now gets the assigned sheet");
    $f = spnFor($rows, ['seat' => 'Flute']);
    $ok(($f['notes'][$wid] ?? []) === ['8va in verse 3'] && $f['general'] === ['Call time 10:30 in the loft'], 'Flute: piece note + general note');
    $o = spnFor($rows, ['version' => 'organist']);
    $ok(!isset($o['notes'][$wid]) && $o['general'] === ['Call time 10:30 in the loft'], 'Organist: only general note');
    $c = spnFor($rows, ['version' => 'choir']);
    $ok(!$c['general'] && !$c['notes'], 'Choir: nothing');
    spnSave($pdo, $sid, $wid, [], 'test');
    $ok(count(spnRows($pdo, [$sid])) === 1, 'empty save removes the piece lines');
    // Haken „Full score“ (15.12.2026): Zeile ohne Hinweis/Blatt bleibt, gilt für Organist + Orgel-Plätze
    $ok(spnSave($pdo, $sid, $wid, [['target' => 'Organist', 'fullScore' => true]], 'test') === 1, 'full-score-only line is kept');
    $rows = spnRows($pdo, [$sid]);
    $ok(spnWantsFullScore(spnFor($rows, ['version' => 'organist']), $wid), 'Organist folder wants the full score');
    $ok(spnWantsFullScore(spnFor($rows, ['seat' => 'Organ']), $wid), 'Organ seat wants the full score');
    $ok(!spnWantsFullScore(spnFor($rows, ['seat' => 'Flute']), $wid) && !spnWantsFullScore(spnFor($rows, ['seat' => 'Organ']), $wid + 1), 'Flute / other piece: no full score');
    spnSave($pdo, $sid, 0, [['target' => 'Organist', 'fullScore' => true]], 'test');
    $ok(spnWantsFullScore(spnFor(spnRows($pdo, [$sid]), ['seat' => 'Organ']), $wid + 1), 'General line: full score of every piece');
    $fs = spnFullScoreFiles($pdo, [847 => 847]);
    $ok(isset($fs[847]) && preg_match('/\.pdf$/i', $fs[847]['FileName']), 'full score PDF of work 847: ' . ($fs[847]['FileName'] ?? 'none'));
    // „No instruments“ (15.12.2026): Stufe 1 = Instrumentalisten nichts, Orgel schon; Stufe 2 = auch Orgel nichts
    spnSave($pdo, $sid, 0, [], 'test');
    $ok(spnSave($pdo, $sid, $wid, [['target' => '', 'tacet' => 1]], 'test') === 1, 'tacet line replaces the line content (one row)');
    $rows = spnRows($pdo, [$sid]);
    $ok(spnIsTacet(spnFor($rows, ['seat' => 'Flute']), $wid, false) && !spnIsTacet(spnFor($rows, ['seat' => 'Organ']), $wid, true), 'level 1: Flute tacet, Organ plays');
    $withPart = array_values(array_filter($plan0, fn($p) => $p['parts'] > 0 && !preg_match('/organ/i', $p['role'])))[0] ?? null;
    if ($withPart) {
        $plan2 = epBuild($pdo, $sid, [['worksId' => $wid, 'section' => 'Offertory']], 'test', 'plan')['seats'];
        $ok($by($plan2, $withPart['role']) === $withPart['parts'] - 1, "{$withPart['role']} gets no music for the tacet piece");
    }
    spnSave($pdo, $sid, $wid, [['tacet' => 3]], 'test');
    $ok(spnIsTacet(spnFor(spnRows($pdo, [$sid]), ['seat' => 'Organ']), $wid, true), 'bits 3: Organ tacet too');
    // einzelner Musiker tacet: nur Flute, Violin spielt
    spnSave($pdo, $sid, $wid, [['target' => 'Flute', 'tacet' => 1]], 'test');
    $ok(spnIsTacet(spnFor(spnRows($pdo, [$sid]), ['seat' => 'Flute']), $wid, false) && !spnIsTacet(spnFor(spnRows($pdo, [$sid]), ['seat' => 'Violin 1']), $wid, false), 'seat tacet: Flute only');
    // „Piano instead of organ“: nur Orgel raus, Instrumente spielen
    spnSave($pdo, $sid, $wid, [['target' => 'Piano', 'note' => 'Piano plays'], ['tacet' => 2]], 'test');
    $sp = spnFor(spnRows($pdo, [$sid]), ['seat' => 'Flute']);
    $ok(spnIsTacet(spnFor(spnRows($pdo, [$sid]), ['seat' => 'Organ']), $wid, true) && !spnIsTacet($sp, $wid, false), 'bit 2: organ out, instruments play');
    $ok(count(array_filter(spnRows($pdo, [$sid]), fn($r) => (int)$r['WorksID'] === $wid)) === 2, 'no-organ row keeps the piano line');
    // Orgel = Organist (15.12.2026): Orgelstimme aus der gewählten Fassung
    $op = spnOrganParts($pdo, $sid, [18706]);
    $ok(isset($op[18706]) && stripos($op[18706]['Instrument'], 'organ') !== false, 'organ part of Kyrie 18706: ' . ($op[18706]['FileName'] ?? 'none'));
} finally {
    $pdo->rollBack();
}
echo $fail ? "$fail failed\n" : "all passed\n";
exit($fail ? 1 : 0);
