<?php
/**
 * scripts/tests/test-ai-tools.php — CLI-Tests für die AI-Tool-Schicht.
 *
 * Testet die neuen Such-Tools direkt gegen die echte DB (read-only):
 *   - search_archive  (Titel/Komponist + Join-Filter)
 *   - search_tunes    (Tune-Name inkl. Werke/Hymnale)
 *   - get_liturgical_context (Datum → Fest/Season/Zyklus/Lesungen)
 *   - update_service_readings ohne Admin-Kontext → muss verweigern
 * Plus statische Assertions: ai-chat.php gibt den Session-Lock VOR dem
 * Claude-Call frei (session_write_close) und setzt set_time_limit.
 *
 * KEINE Bedrock-Calls. Aufruf: php scripts/tests/test-ai-tools.php
 * needs-database: ai-tools.php liest Archiv und liturgischen Kalender (scripts/tests/run-all.sh ueberspringt
 * den Test ohne --with-db).
 */

if (PHP_SAPI !== 'cli') {
    die("CLI only\n");
}

require_once __DIR__ . '/../../api/ai-tools.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) {
        $pass++;
        echo "  ✓ $name\n";
    } else {
        $fail++;
        echo "  ✗ $name" . ($detail !== '' ? " — $detail" : '') . "\n";
    }
}

// ─────────── 1. search_archive ───────────
echo "[search_archive]\n";
$r = AiTools::execute('search_archive', ['query' => 'Ave', 'limit' => 10]);
check('liefert keinen Fehler', !isset($r['error']), json_encode($r['error'] ?? ''));
check('count > 0', ($r['count'] ?? 0) > 0, 'count=' . ($r['count'] ?? 'n/a'));
$first = $r['results'][0] ?? [];
check('Row hat id + title', isset($first['id'], $first['title']), json_encode($first));
check('Titel matcht "Ave"', stripos($first['title'] ?? '', 'ave') !== false, $first['title'] ?? '');

$r2 = AiTools::execute('search_archive', ['liturgical_use' => 'Funeral', 'limit' => 5]);
check('Filter liturgical_use=Funeral liefert Treffer', ($r2['count'] ?? 0) > 0, 'count=' . ($r2['count'] ?? 'n/a'));
// Funeral ist jetzt eine Kasualien-Occasion (LITYEAR/FUNERAL) → occasions-Spalte.
$hasUse = false;
foreach (($r2['results'] ?? []) as $row) {
    if (stripos($row['occasions'] ?? '', 'FUNERAL') !== false) { $hasUse = true; break; }
}
check('occasions-Spalte enthält FUNERAL', $hasUse);

$r3 = AiTools::execute('search_archive', []);
check('ohne Filter → Fehler statt Volldump', isset($r3['error']));

// ─────────── 2. search_tunes ───────────
echo "[search_tunes]\n";
$t = AiTools::execute('search_tunes', ['query' => 'ADESTE']);
check('liefert keinen Fehler', !isset($t['error']), json_encode($t['error'] ?? ''));
check('count > 0', ($t['count'] ?? 0) > 0, 'count=' . ($t['count'] ?? 'n/a'));
$tune = $t['tunes'][0] ?? [];
check('Row hat tune + work_count', isset($tune['tune'], $tune['work_count']), json_encode($tune));
check('Tune-Name matcht', stripos($tune['tune'] ?? '', 'ADESTE') !== false, $tune['tune'] ?? '');

// ─────────── 3. get_liturgical_context ───────────
echo "[get_liturgical_context]\n";
$c = AiTools::execute('get_liturgical_context', ['date' => '2026-12-25']);
check('liefert keinen Fehler', !isset($c['error']), json_encode($c['error'] ?? ''));
check('season = CHRISTMAS', ($c['season'] ?? '') === 'CHRISTMAS', $c['season'] ?? 'n/a');
check('lectionary_cycle = B (Advent 2026 → Jahr B)', ($c['lectionary_cycle'] ?? '') === 'B', $c['lectionary_cycle'] ?? 'n/a');
check('mind. 1 Feast gefunden', !empty($c['feasts']));
$feastNames = implode(' | ', array_column($c['feasts'] ?? [], 'feast'));
check('Feast enthält "Nativity"', stripos($feastNames, 'Nativity') !== false, $feastNames);
$readings = $c['feasts'][0]['readings'] ?? [];
check('Lesungen vorhanden (gospel nicht leer)', !empty($readings['gospel']), json_encode($readings));

// Ostersonntag 2026 (EASTER-DateCode) — 2026-04-05
$e = AiTools::execute('get_liturgical_context', ['date' => '2026-04-05']);
check('Ostern 2026: season = EASTER', ($e['season'] ?? '') === 'EASTER', ($e['season'] ?? 'n/a') . ' / ' . implode('|', array_column($e['feasts'] ?? [], 'feast')));
check('Ostern 2026: cycle = A', ($e['lectionary_cycle'] ?? '') === 'A', $e['lectionary_cycle'] ?? 'n/a');

$bad = AiTools::execute('get_liturgical_context', ['date' => 'not-a-date']);
check('invalides Datum → Fehler', isset($bad['error']));

// ─────────── 4. update_service_readings ohne Admin-Kontext ───────────
echo "[update_service_readings permission]\n";
$w = AiTools::execute('update_service_readings', ['service_id' => 1, 'psalm' => 'TEST'], []);
check('ohne Admin-Kontext verweigert', ($w['error'] ?? '') === 'admin permission required', json_encode($w));

// ─────────── 5. Statische Checks an ai-chat.php ───────────
echo "[ai-chat.php session lock]\n";
$src = file_get_contents(__DIR__ . '/../../api/ai-chat.php');
// Seit 18.10.2026 gibt apiBootstrap(['closeSession' => true]) die Sperre frei (api/endpoint-bootstrap.php)
$posClose  = strpos($src, 'session_write_close()');
if ($posClose === false && preg_match("/apiBootstrap\\(\\[[^\\]]*'closeSession' => true/", $src, $mClose, PREG_OFFSET_CAPTURE)) $posClose = $mClose[0][1];
$posClaude = strpos($src, 'new ClaudeService()');
check('session_write_close() vorhanden', $posClose !== false);
check('session_write_close() steht VOR dem Claude-Call', $posClose !== false && $posClaude !== false && $posClose < $posClaude,
    "close@" . var_export($posClose, true) . " claude@" . var_export($posClaude, true));
check('set_time_limit(180) gesetzt', strpos($src, 'set_time_limit(180)') !== false);
check('ignore_user_abort(false) gesetzt', strpos($src, 'ignore_user_abort(false)') !== false);
check('User-Kontext wird an AiTools::execute übergeben', strpos($src, "AiTools::execute(\$tu['name'], \$tu['input'], \$user)") !== false);

// ─────────── Ergebnis ───────────
echo "\n$pass passed, $fail failed\n";
exit($fail > 0 ? 1 : 0);
