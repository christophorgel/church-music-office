<?php
/**
 * scripts/tests/test-arrangement-hymns.php — Arrangements für Hymnen (15.12.2026, ArrangementHymns):
 * freigegebenes Arrangement erscheint als Besetzung der Hymne, Wahl im Dienst tauscht die Stimmen der Mappen,
 * Kandidatenliste nach Titel/Tune. Läuft gegen die echte DB in einer Transaktion, die zurückgerollt wird.
 * Aufruf: php scripts/tests/test-arrangement-hymns.php [Arrangement mit Stimmen, Standard 847] [Hymne, Standard 260]
 */
$base = dirname(__DIR__, 2);
require "$base/api/env-loader.php"; require_once "$base/api/db.php"; require_once "$base/api/work-scorings-lib.php";
$pdo = getDB(); $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$aid = (int)($argv[1] ?? 847); $hid = (int)($argv[2] ?? 260);
$fail = 0;
$ok = function (bool $c, string $m) use (&$fail) { echo ($c ? '  ok   ' : '  FAIL ') . $m . "\n"; if (!$c) $fail++; };
$pdo->beginTransaction();
try {
    $sid = -998;
    $full = (int)$pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn();
    $q = $pdo->prepare("SELECT id, WorksID, Instrument FROM Files WHERE WorksID = ? AND COALESCE(Instrument,'') NOT IN ('', 'All parts') AND FileTypes <> ? ORDER BY id");
    $q->execute([$hid, $full]); $hymnParts = $q->fetchAll(PDO::FETCH_ASSOC);
    $files = [$hid => $hymnParts];
    $pdo->prepare("DELETE FROM ArrangementHymns WHERE HymnWorksID = ?")->execute([$hid]);
    $ok(!isset(wsOptionsForWorks($pdo, [$hid])[$hid]), 'hymn without arrangement → no options');

    wsEnsureOriginal($pdo, $aid, 'test');
    $pdo->prepare("INSERT INTO ArrangementHymns (ArrangementWorksID, HymnWorksID, created_at, created_by) VALUES (?,?,NOW(),'test')")->execute([$aid, $hid]);
    $opts = wsOptionsForWorks($pdo, [$hid])[$hid] ?? [];
    $ok(count($opts) >= 2, count($opts) . ' options for the hymn');
    $ok(($opts[0]['id'] ?? -1) === 0 && $opts[0]['name'] === 'Hymnal only' && $opts[0]['isDefault'], 'first option = Hymnal only (default)');
    $arr = array_values(array_filter($opts, fn($o) => $o['arrangement']));
    $ok($arr && (int)$arr[0]['worksId'] === $aid && str_starts_with($arr[0]['name'], 'Arr.: '), 'arrangement option: ' . ($arr[0]['name'] ?? '-'));
    $ok(count(wsFilterServiceFiles($pdo, $sid, $files)[$hid]) === count($hymnParts), 'default → hymn parts unchanged');

    $pdo->prepare("INSERT INTO ServiceWorkScorings (DiensteID, WorksID, ScoringID) VALUES (?,?,?)")->execute([$sid, $hid, $arr[0]['id']]);
    $got = wsFilterServiceFiles($pdo, $sid, $files)[$hid];
    $ok($got && count(array_filter($got, fn($f) => (int)$f['WorksID'] === $aid)) === count($got), count($got) . ' parts, all from the arrangement');
    $ok(count($got) === count(wsInstruments($pdo, $aid, $arr[0], $arr[0]['ofWork'])) || count($got) >= count(wsOptionInstruments($pdo, $arr[0])), 'instruments of the arrangement option: ' . implode(', ', wsOptionInstruments($pdo, $arr[0])));

    // Musiker-Anweisungen: Blatt des Arrangements darf an der Hymne hängen, fremdes Blatt nicht (15.12.2026)
    require_once "$base/api/service-piece-notes-lib.php";
    $af = (int)$got[0]['id'];
    $ok(spnSave($pdo, $sid, $hid, [['target' => 'Flute', 'fileId' => $af, 'note' => '']], 'test') === 1, 'arrangement sheet accepted on the hymn');
    $other = (int)$pdo->query("SELECT id FROM Files WHERE WorksID NOT IN ($aid, $hid) AND FileName LIKE '%.pdf' LIMIT 1")->fetchColumn();
    $ok(spnSave($pdo, $sid, $hid, [['target' => 'Flute', 'fileId' => $other, 'note' => '']], 'test') === 0, 'sheet of an unrelated work rejected');
    // Kandidaten: Joy to the World (Choir 12246) findet die Hymnal-Ausgaben
    $c = array_column(wsArrangementCandidates($pdo, 12246), 'id');
    $ok(in_array(260, $c, true) && in_array(2502, $c, true), 'candidates for 12246: ' . implode(',', $c));
} catch (Throwable $e) { $ok(false, 'exception: ' . $e->getMessage()); }
$pdo->rollBack();
echo $fail ? "FAILED ($fail)\n" : "all ok\n";
exit($fail ? 1 : 0);
