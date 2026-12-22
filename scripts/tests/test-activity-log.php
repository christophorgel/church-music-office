<?php
/**
 * scripts/tests/test-activity-log.php — der gemeinsame Log-Helfer (api/activity-log.php) und wie der Verlauf
 * (api/record-history-lib.php) dessen Herkunftsangaben liest. Ohne Datenbank.
 *
 *  - activityLogFields(): Geheimnis-Schlüssel fallen weg, `_via` wird angehängt, null bleibt null
 *  - rhHistoryFromLog(): `_via`/`via` erscheinen nicht als Änderung, sondern als Herkunft des Eintrags
 *  - rhActorLabel(): Name (iPad), Wedding portal, System (…)
 *
 * Run: php scripts/tests/test-activity-log.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

require_once dirname(__DIR__, 2) . '/api/activity-log.php';
require_once dirname(__DIR__, 2) . '/api/record-history-lib.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

echo "=== activityLogFields ===\n";
check('Felder bleiben, wie sie sind', activityLogFields(['Communion' => 12, 'Feast' => 'X']) === ['Communion' => 12, 'Feast' => 'X']);
check('null bleibt null (Löschen ohne Felder)', activityLogFields(null) === null);
check('Passwort, Token, Secret fallen weg (egal welche Schreibweise)',
    activityLogFields(['Passwort' => 'x', 'CalendarToken' => 'y', 'api_SECRET' => 'z', 'password_hash' => 'h', 'Title' => 'T']) === ['Title' => 'T']);
check('_via wird angehängt', activityLogFields(['Disliked' => 1], 'ipad') === ['Disliked' => 1, '_via' => 'ipad']);
check('Löschen mit Herkunft: nur _via', activityLogFields(null, 'concerts') === ['_via' => 'concerts']);
check('leere Herkunft wird nicht angehängt', activityLogFields(['A' => 1], '') === ['A' => 1]);

echo "\n=== Verlauf liest _via als Herkunft ===\n";
$h = rhHistoryFromLog([
    ['id' => 1, 'at' => '2026-10-18 10:00:00', 'by' => 'a@example.org', 'action' => 'update', 'fields' => ['Communion' => 5, '_via' => 'ipad']],
    ['id' => 2, 'at' => '2026-10-18 11:00:00', 'by' => 'a@example.org', 'action' => 'update', 'fields' => ['Communion' => 5, '_via' => 'ipad']],
    ['id' => 3, 'at' => '2026-10-18 12:00:00', 'by' => 'b@example.org', 'action' => 'delete', 'fields' => ['via' => 'delete_pieces', 'collection' => 7]],
]);
check('unveränderter Eintrag mit nur _via fällt weg', count($h) === 2, json_encode(array_column($h, 'id')));
check('_via ist keine Änderung', array_column($h[1]['changes'], 'field') === ['Communion'], json_encode($h[1]['changes']));
check('Herkunft am Eintrag', $h[1]['via'] === 'ipad');
check('älteres via von archive-import ist Herkunft, collection keine Änderung', $h[0]['via'] === 'delete_pieces' && $h[0]['changes'] === []);

echo "\n=== rhActorLabel ===\n";
$names = ['anna@example.org' => 'Anna Smith'];
check('Benutzer mit Namen', rhActorLabel('Anna@Example.org', null, $names) === 'Anna Smith');
check('iPad hinter dem Namen', rhActorLabel('anna@example.org', 'ipad', $names) === 'Anna Smith (iPad)');
check('KI-Assistent', rhActorLabel('anna@example.org', 'ai_chat', $names) === 'Anna Smith (AI assistant)');
check('unbekannter Login bleibt Login', rhActorLabel('x@example.org', null, $names) === 'x@example.org');
check('Wedding-Portal', rhActorLabel('wedding-portal', 'wedding-portal', $names) === 'Wedding portal');
check('Cron/Skript mit bekannter Herkunft', rhActorLabel('system:license-credits-extract', 'license-credits-extract', $names) === 'System (Copyright import)');
check('Cron/Skript ohne Herkunft', rhActorLabel('system:timesheets-cron', null, $names) === 'System (timesheets-cron)');
check('niemand, aber Herkunft', rhActorLabel(null, 'concerts', $names) === 'Concerts');
check('niemand, nichts', rhActorLabel('', null, $names) === '');

echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
