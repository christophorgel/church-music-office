<?php
/**
 * scripts/tests/test-work-scorings.php — Besetzungen (13.12.2026): Filter der Musiker-Mappen, Instrumente,
 * Standard/Wahl je Dienst. Läuft gegen die echte DB in einer Transaktion, die am Ende zurückgerollt wird.
 * Aufruf: php scripts/tests/test-work-scorings.php [worksId mit Stimmen, Standard 847]
 */
$base = dirname(__DIR__, 2);
require "$base/api/env-loader.php"; require_once "$base/api/db.php"; require_once "$base/api/work-scorings-lib.php";
$pdo = getDB(); $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$wid = (int)($argv[1] ?? 847);
$fail = 0;
$ok = function (bool $c, string $m) use (&$fail) { echo ($c ? '  ok   ' : '  FAIL ') . $m . "\n"; if (!$c) $fail++; };
$pdo->beginTransaction();
try {
    $full = (int)$pdo->query("SELECT id FROM FileTypes WHERE Type = 'Full Score' LIMIT 1")->fetchColumn();
    $q = $pdo->prepare("SELECT id, Instrument FROM Files WHERE WorksID = ? AND COALESCE(Instrument,'') NOT IN ('', 'All parts') AND FileTypes <> ? ORDER BY id");
    $q->execute([$wid, $full]);
    $parts = $q->fetchAll(PDO::FETCH_ASSOC);
    $ok(count($parts) >= 4, count($parts) . ' parts on work ' . $wid);
    $files = [$wid => $parts];
    $sid = -999;   // kein echter Dienst
    // Echte Fassungen des Werks (z. B. Original) nur in dieser Transaktion wegnehmen — Rollback stellt sie wieder her
    $pdo->prepare("DELETE sf FROM ScoringFiles sf JOIN WorkScorings w ON w.id = sf.ScoringID WHERE w.WorksID = ?")->execute([$wid]);
    $pdo->prepare("DELETE FROM WorkScorings WHERE WorksID = ?")->execute([$wid]);
    // Ohne Fassungen: alles
    $ok(count(wsFilterServiceFiles($pdo, $sid, $files)[$wid]) === count($parts), 'no scorings → all parts');

    $ins = $pdo->prepare("INSERT INTO WorkScorings (WorksID, Name, IsDefault, SortOrder, created_at, created_by) VALUES (?,?,?,?,NOW(),'test')");
    $ins->execute([$wid, 'Original', 1, 1]); $orig = (int)$pdo->lastInsertId();
    $ins->execute([$wid, 'Christmas', 0, 2]); $xmas = (int)$pdo->lastInsertId();
    $sf = $pdo->prepare("INSERT INTO ScoringFiles (ScoringID, FilesID, created_at, created_by) VALUES (?,?,NOW(),'test')");
    // Original: alle außer der letzten Stimme (die bleibt „für alle“); Christmas: nur die ersten zwei
    $shared = (int)end($parts)['id'];
    foreach ($parts as $p) if ((int)$p['id'] !== $shared) $sf->execute([$orig, $p['id']]);
    $sf->execute([$xmas, $parts[0]['id']]); $sf->execute([$xmas, $parts[1]['id']]);

    $r = wsFilterServiceFiles($pdo, $sid, $files)[$wid];
    $ok(count($r) === count($parts), 'default (Original) → all parts incl. shared');
    $pdo->prepare("INSERT INTO ServiceWorkScorings (DiensteID, WorksID, ScoringID) VALUES (?,?,?)")->execute([$sid, $wid, $xmas]);
    $r = array_map(fn($f) => (int)$f['id'], wsFilterServiceFiles($pdo, $sid, $files)[$wid]);
    sort($r);
    $exp = [(int)$parts[0]['id'], (int)$parts[1]['id'], $shared]; sort($exp);
    $ok($r === $exp, 'Christmas chosen → its 2 parts + the shared one (' . implode(',', $r) . ')');

    $all = wsScoringsForWorks($pdo, [$wid])[$wid];
    $instr = wsInstruments($pdo, $wid, wsEffective($all, $xmas), $all);
    $ok(count($instr) === count(array_unique(array_map(fn($f) => $f['Instrument'], [$parts[0], $parts[1], end($parts)]))), 'instruments of Christmas: ' . implode(' · ', $instr));
    $ok(wsDefaultOf($all)['id'] === $orig, 'default = Original');
    // Kopieren der Zuordnung (aufgeteilte Stimme)
    wsCopyFileScorings($pdo, (int)$parts[0]['id'], $shared, 'test');
    $all = wsScoringsForWorks($pdo, [$wid])[$wid];
    $ok(in_array($shared, $all[0]['fileIds'], true) && in_array($shared, $all[1]['fileIds'], true), 'copy scorings → file now in Original and Christmas');

    // Werk ohne Fassungen: erste eigene Fassung legt automatisch „Original" mit allen Stimmen an
    $pdo->prepare("DELETE sf FROM ScoringFiles sf JOIN WorkScorings w ON w.id = sf.ScoringID WHERE w.WorksID = ?")->execute([$wid]);
    $pdo->prepare("DELETE FROM WorkScorings WHERE WorksID = ?")->execute([$wid]);
    $oid = wsEnsureOriginal($pdo, $wid, 'test');
    $all = wsScoringsForWorks($pdo, [$wid])[$wid] ?? [];
    $ok($oid > 0 && count($all) === 1 && $all[0]['name'] === 'Original' && $all[0]['isDefault'], 'no scorings → Original created as default');
    $partIds = array_map(fn($p) => (int)$p['id'], $parts);
    $ok(!array_diff($partIds, $all[0]['fileIds']), 'Original holds all ' . count($partIds) . ' parts');
    $ok(wsEnsureOriginal($pdo, $wid, 'test') === 0, 'second call creates nothing');
} finally {
    $pdo->rollBack();
}
$left = (int)$pdo->query("SELECT COUNT(*) FROM WorkScorings WHERE created_by = 'test'")->fetchColumn();
$ok($left === 0, 'rolled back, nothing left');
echo $fail ? "$fail FAILED\n" : "all passed\n";
exit($fail ? 1 : 0);
