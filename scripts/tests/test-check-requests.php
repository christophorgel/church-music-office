<?php
/**
 * scripts/tests/test-check-requests.php
 * Tests für api/check-request-lib.php (Rechte + Ablauf) gegen die echte DB in einer TRANSAKTION —
 * alles wird zurückgerollt. Keine Push-Nachrichten (CR_NO_NOTIFY).
 *
 * Run: php scripts/tests/test-check-requests.php
 */
define('CR_NO_NOTIFY', true);
define('CR_MAIL_CAPTURE', true);   // Mails nur mitschreiben ($GLOBALS['CR_MAILS'])
$GLOBALS['CR_MAILS'] = [];
require_once __DIR__ . '/../../api/env-loader.php';
require_once __DIR__ . '/../../api/check-request-lib.php';

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}
function fails(string $name, callable $fn, int $http): void {
    try { $fn(); check($name, "error $http", 'no error'); }
    catch (CheckRequestError $e) { check($name, $http, $e->http); }
}

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$md = crMusicDirectorId($pdo);
$other = (int)$pdo->query("SELECT id FROM Benutzer WHERE Aktiv = 1 AND Admin = 0 AND id <> $md ORDER BY id LIMIT 1")->fetchColumn();
$mdUser = ['id' => $md, 'permissions' => ['Admin' => true]];
$user   = ['id' => $other, 'permissions' => []];
$png = 'data:image/png;base64,' . base64_encode(base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='));

$line = (int)$pdo->query("SELECT id FROM BudgetLines WHERE Active = 1 ORDER BY id LIMIT 1")->fetchColumn();
$pdo->beginTransaction();
try {
    check('Music Director ist Genehmiger', true, crIsApprover($pdo, $mdUser));
    check('normaler Benutzer ist kein Genehmiger', false, crIsApprover($pdo, $user));

    $check = json_encode(['name' => 'Test Payee', 'street' => '1 Main St', 'city' => 'Newport Beach', 'state' => 'CA', 'zip' => '92660', 'reason' => 'Test', 'payeeRef' => "u:$other"]);
    $ins = $pdo->prepare("INSERT INTO ReimbursementDrafts (Title, Status, OwnerID, CheckData) VALUES (?, 'draft', ?, ?)");
    $ins->execute(['TEST user draft', $other, $check]); $uDraft = (int)$pdo->lastInsertId();
    $ins->execute(['TEST md draft', $md, $check]);      $mDraft = (int)$pdo->lastInsertId();
    $item = $pdo->prepare("INSERT INTO ReimbursementDraftItems (DraftID, Datum, Vendor, Betrag) VALUES (?, '2026-09-20', ?, ?)");

    // Sichtbarkeit
    $rows = [['id' => $uDraft, 'OwnerID' => $other], ['id' => $mDraft, 'OwnerID' => $md]];
    check('Benutzer sieht nur den eigenen', [$uDraft], array_column(crFilterRows('ReimbursementDrafts', $rows, $user), 'id'));
    check('Music Director sieht alle', 2, count(crFilterRows('ReimbursementDrafts', $rows, $mdUser)));

    // db-proxy-Schreibrechte
    $_SESSION['user'] = $user;
    check('eigenen Entwurf anlegen', true, crAclDraftWrite('POST', ['OwnerID' => $other, 'Title' => 'x'], null));
    check('Entwurf für andere anlegen verboten', false, crAclDraftWrite('POST', ['OwnerID' => $md, 'Title' => 'x'], null));
    check('Titel ändern (eigener, offen)', true, crAclDraftWrite('PUT', ['Title' => 'y'], $uDraft));
    check('Status per db-proxy verboten', false, crAclDraftWrite('PUT', ['Status' => 'approved'], $uDraft));
    check('fremden Entwurf ändern verboten', false, crAclDraftWrite('PUT', ['Title' => 'y'], $mDraft));
    check('Position im eigenen Entwurf anlegen', true, crAclItemWrite('POST', ['DraftID' => $uDraft], null));
    check('Position im fremden Entwurf verboten', false, crAclItemWrite('POST', ['DraftID' => $mDraft], null));

    // Ablauf
    fails('Einreichen ohne Positionen', fn() => crSubmit($pdo, $uDraft, $user, 't'), 400);
    $item->execute([$uDraft, 'J.W. Pepper', 12.5]);
    fails('fremden Entwurf einreichen', fn() => crSubmit($pdo, $mDraft, $user, 't'), 409);
    check('Einreichen', 'submitted', crSubmit($pdo, $uDraft, $user, 't')['Status']);
    $m = array_pop($GLOBALS['CR_MAILS']);
    check('Mail an den Music Director', [crUserEmail($pdo, $md)], $m['to'] ?? null);
    check('Betreff nennt Antragsteller + Summe', true, str_contains($m['subject'] ?? '', crPersonName($pdo, $other)) && str_contains($m['subject'] ?? '', '$12.50'));
    check('Mail listet die Position', true, str_contains($m['html'] ?? '', 'J.W. Pepper'));
    check('nach Einreichen nicht mehr änderbar', false, crAclDraftWrite('PUT', ['Title' => 'z'], $uDraft));
    fails('Benutzer kann nicht genehmigen', fn() => crApprove($pdo, $uDraft, $user, ['image' => $png], 't'), 403);
    check('Zurückgeben', 'returned', crReturn($pdo, $uDraft, $mdUser, 'Please add the receipt', 't')['Status']);
    check('zurückgegeben wieder änderbar', true, crAclDraftWrite('PUT', ['Title' => 'z'], $uDraft));
    check('erneut einreichen', 'submitted', crSubmit($pdo, $uDraft, $user, 't')['Status']);
    // Budget-Unterkategorie: Pflicht vor dem Genehmigen, setzen darf der Genehmiger (nur dieses Feld)
    fails('Genehmigen ohne Budget-Unterkategorie', fn() => crApprove($pdo, $uDraft, $mdUser, ['image' => $png], 't'), 400);
    $uItem = (int)$pdo->query("SELECT id FROM ReimbursementDraftItems WHERE DraftID = $uDraft LIMIT 1")->fetchColumn();
    $_SESSION['user'] = $user;
    check('Antragsteller setzt Budget nach Einreichen nicht', false, crAclItemWrite('PUT', ['BudgetLineID' => $line], $uItem));
    $_SESSION['user'] = $mdUser;
    check('Genehmiger setzt Budget-Unterkategorie', true, crAclItemWrite('PUT', ['BudgetLineID' => $line], $uItem));
    check('Genehmiger ändert sonst nichts', false, crAclItemWrite('PUT', ['Betrag' => 99], $uItem));
    $pdo->prepare("UPDATE ReimbursementDraftItems SET BudgetLineID = ? WHERE DraftID = ?")->execute([$line, $uDraft]);
    $GLOBALS['CR_MAILS'] = [];
    $a = crApprove($pdo, $uDraft, $mdUser, ['image' => $png], 't');
    $m = $GLOBALS['CR_MAILS'][0] ?? [];
    check('Genehmigt: Mail an den Antragsteller', [crUserEmail($pdo, $other)], $m['to'] ?? null);
    check('Genehmigt: englischer Betreff', true, str_starts_with($m['subject'] ?? '', 'Your check request was approved'));
    check('Genehmigen', 'approved', $a['Status']);
    check('Unterschrift abgelegt', $png, $a['SupervisorSignature']);
    check('Genehmiger vermerkt', $md, (int)$a['ApprovedBy']);
    $booked = $pdo->query("SELECT b.BudgetLineID, b.Betrag FROM ReimbursementDraftItems i JOIN BudgetItems b ON b.id = i.BudgetItemID WHERE i.DraftID = $uDraft")->fetch(PDO::FETCH_ASSOC);
    check('ins Budget gebucht', [$line, '12.50'], $booked ? [(int)$booked['BudgetLineID'], $booked['Betrag']] : null);
    check('Genehmigung zurücknehmen', 'submitted', crUnapprove($pdo, $uDraft, $mdUser, 't')['Status']);
    check('Buchung wieder entfernt', 0, (int)$pdo->query("SELECT COUNT(*) FROM ReimbursementDraftItems WHERE DraftID = $uDraft AND BudgetItemID IS NOT NULL")->fetchColumn());

    // Music Director = eigener Supervisor: eigenen offenen Entwurf direkt genehmigen
    $item->execute([$mDraft, 'GIA', 20]);
    $pdo->prepare("UPDATE ReimbursementDraftItems SET BudgetLineID = ? WHERE DraftID = ?")->execute([$line, $mDraft]);
    $GLOBALS['CR_MAILS'] = [];
    check('eigenen Entwurf direkt genehmigen', 'approved', crApprove($pdo, $mDraft, $mdUser, ['image' => $png], 't')['Status']);
    check('eigene Genehmigung: keine Mail', 0, count($GLOBALS['CR_MAILS']));

    // Normale Benutzer: Check nur an sich selbst
    $ins->execute(['TEST other payee', $other, json_encode(['name' => 'Someone Else', 'street' => '1 Main St', 'city' => 'X', 'reason' => 'T', 'payeeRef' => "u:$md"])]); $foreign = (int)$pdo->lastInsertId();
    $item->execute([$foreign, 'Vendor', 5]);
    fails('Benutzer: Check an andere Person abgelehnt', fn() => crSubmit($pdo, $foreign, $user, 't'), 400);

    // Abholung: Adresse keine Pflicht — Schicken schon
    $noAddr = ['name' => 'Walk-in Payee', 'reason' => 'Test', 'street' => '', 'city' => '', 'payeeRef' => "u:$other"];
    $ins->execute(['TEST pickup', $other, json_encode($noAddr + ['delivery' => 'pickup'])]); $pick = (int)$pdo->lastInsertId();
    $item->execute([$pick, 'Vendor', 5]);
    check('Abholung ohne Adresse einreichbar', 'submitted', crSubmit($pdo, $pick, $user, 't')['Status']);
    $ins->execute(['TEST mail', $other, json_encode($noAddr + ['delivery' => 'mail'])]); $mail = (int)$pdo->lastInsertId();
    $item->execute([$mail, 'Vendor', 5]);
    fails('Schicken ohne Adresse abgelehnt', fn() => crSubmit($pdo, $mail, $user, 't'), 400);

    // Grenze: höchstens CR_MAX_ITEMS Positionen
    $ins->execute(['TEST many', $other, $check]); $many = (int)$pdo->lastInsertId();
    for ($k = 0; $k <= CR_MAX_ITEMS; $k++) $item->execute([$many, "V$k", 1]);
    fails('mehr als ' . CR_MAX_ITEMS . ' Positionen', fn() => crSubmit($pdo, $many, $user, 't'), 400);
} finally {
    $pdo->rollBack();
}
echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
