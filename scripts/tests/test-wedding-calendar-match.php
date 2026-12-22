<?php
// Kalender-Abgleich des Wedding Portals gegen die echte DB (nur lesend). Aufruf: php scripts/tests/test-wedding-calendar-match.php
require_once __DIR__ . '/../../api/env-loader.php';
require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/rituals.php';
if (!defined('WEDDING_SERVICE_TYPE')) define('WEDDING_SERVICE_TYPE', SVC_WEDDING);
if (!defined('MATCH_WINDOW_MIN')) define('MATCH_WINDOW_MIN', 30);
require_once __DIR__ . '/../../api/wedding-calendar-match.php';
$pdo = getDB();
$fail = 0;
$ok = function (bool $c, string $what) use (&$fail) { echo ($c ? 'OK   ' : 'FAIL ') . $what . "\n"; if (!$c) $fail++; };

$ok(weddingNameTokens('Nguyên  NGUYEN-Pastor') === ['nguyen', 'pastor'], 'Tokens ohne Akzente, Bindestrich getrennt');
$ok(weddingDienstTokens(['Bemerkung' => "Parish calendar: Wedding Eusbio/Nicholson CP\n\nWollen Violine", 'Couple' => null]) === ['eusbio', 'nicholson'], 'nur erste Bemerkungszeile');
$ok(weddingDienstTokens(['Bemerkung' => 'Parish calendar: Wedding: Humphries Fr Patrick', 'Couple' => null]) === ['humphries'], 'Stoppwörter/Priester raus');

// Echte Fälle (Dienst #4107 = Nguyen/Pastor 2027-12-04 12:30) — nur solange beide Termine bevorstehen
$live = (int)$pdo->query("SELECT COUNT(*) FROM Dienste WHERE id IN (4107, 3514) AND Datum >= CURDATE()")->fetchColumn() === 2;
if ($live) {
$m = weddingCalendarMatch($pdo, '2027-12-04', '12:30', 'Christine Nguyen', 'Kyle Pastor');
$ok($m['status'] === 'match' && (int)$m['dienst']['id'] === 4107, 'Christine Nguyen & Kyle Pastor → #4107');
$m = weddingCalendarMatch($pdo, '2027-12-04', '15:00', 'Christine', 'Kyle Pastor');
$ok($m['status'] === 'match' && (int)$m['dienst']['id'] === 4107, 'Name passt, Uhrzeit abweichend → trotzdem #4107');
$m = weddingCalendarMatch($pdo, '2027-12-04', '12:30', 'Jane Doe', 'John Smith');
$ok($m['status'] === 'namemismatch' && !$m['suggest'], 'fremde Namen am Tag → namemismatch');
$m = weddingCalendarMatch($pdo, '2027-12-03', '12:30', 'Christine Nguyen', 'Kyle Pastor');
$ok($m['status'] === 'noservice' && $m['suggest'] === [['2027-12-04', '12:30']], 'falscher Tag → noservice + nur Vorschlag 04.12.2027');
echo weddingMismatchAdminNote($m, '2027-12-03'), "\n";
$m = weddingCalendarMatch($pdo, '2026-12-12', '12:30', 'CHLOE NGUYEN', 'LEO NGUYEN');
$ok($m['status'] === 'match' && (int)$m['dienst']['id'] === 3514, 'Chloe & Leo → #3514');
} else echo "skip feste Fälle (#4107/#3514 vorbei)\n";

// Alle künftigen Hochzeiten mit Namen: mit den eigenen Namen muss der eigene Dienst gefunden werden
$st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Bemerkung, Couple FROM Dienste WHERE Auswahl = ? AND Datum >= CURDATE()");
$st->execute([WEDDING_SERVICE_TYPE]);
$n = 0;
foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
    $t = weddingDienstTokens($r);
    if (!$t) continue;
    $n++;
    $m = weddingCalendarMatch($pdo, $r['Datum'], substr($r['Uhrzeit'], 0, 5), 'X ' . end($t), 'Y');
    if ($m['status'] !== 'match') $ok(false, "Dienst #{$r['id']} nicht über eigenen Namen gefunden");
}
$ok($n > 10, "$n künftige Hochzeiten mit Namen geprüft");
exit($fail ? 1 : 0);
