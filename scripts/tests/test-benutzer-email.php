<?php
/**
 * scripts/tests/test-benutzer-email.php
 * Eine E-Mail-Adresse nur für EIN Benutzerkonto (api/benutzer-email-lib.php).
 * Der DB-Teil legt Benutzer in einer Transaktion an und rollt sie am Ende zurück.
 *
 * Run: php scripts/tests/test-benutzer-email.php
 */

require_once __DIR__ . '/../../api/benutzer-email-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

// ── Schlüssel + Dubletten innerhalb einer Anfrage (ohne DB) ──
check('Schlüssel: Trim + Kleinschreibung', 'anna@example.org', benutzerEmailKey('  Anna@Example.ORG '));
check('Schlüssel: null = leer', '', benutzerEmailKey(null));
check('Batch: zwei gleiche Adressen', 'B@x.org', benutzerEmailBatchConflict([['id' => 1, 'email' => 'b@x.org'], ['id' => 2, 'email' => ' B@x.org']]));
check('Batch: verschiedene Adressen', null, benutzerEmailBatchConflict([['id' => 1, 'email' => 'a@x.org'], ['id' => 2, 'email' => 'b@x.org']]));
check('Batch: leere Adressen mehrfach erlaubt', null, benutzerEmailBatchConflict([['id' => 1, 'email' => ''], ['id' => 2, 'email' => '  '], ['id' => 3, 'email' => null]]));

// ── Gegen die echte Benutzer-Tabelle ──
require_once __DIR__ . '/../../api/db.php';
$pdo = getDB();
$pdo->beginTransaction();
try {
    $ins = $pdo->prepare('INSERT INTO Benutzer (Vorname, Nachname, Email, Aktiv) VALUES (?, ?, ?, ?)');
    $ins->execute(['Anna', 'Test', 'dup-test-anna@example.org', 1]);
    $anna = (int)$pdo->lastInsertId();
    $ins->execute(['Ben', 'Test', 'dup-test-ben@example.org', 0]);
    $ben = (int)$pdo->lastInsertId();

    $conflict = fn(array $writes) => benutzerEmailConflict($pdo, $writes);

    check('Neu: freie Adresse', null, $conflict([['id' => null, 'email' => 'dup-test-new@example.org']]));
    check('Neu: leere Adresse', null, $conflict([['id' => null, 'email' => '']]));
    check('Neu: vergebene Adresse (andere Schreibweise) gesperrt', true,
        str_contains((string)$conflict([['id' => null, 'email' => ' DUP-TEST-ANNA@example.org']]), 'Anna Test'));
    check('Neu: Adresse eines INAKTIVEN Kontos gesperrt', true,
        str_contains((string)$conflict([['id' => null, 'email' => 'dup-test-ben@example.org']]), 'Ben Test, inactive'));
    check('Ändern: eigene Adresse behalten', null, $conflict([['id' => $anna, 'email' => 'dup-test-anna@example.org']]));
    check('Ändern: eigene Adresse, andere Schreibweise', null, $conflict([['id' => $anna, 'email' => 'Dup-Test-Anna@example.org ']]));
    check('Ändern: auf fremde Adresse gesperrt', true, $conflict([['id' => $anna, 'email' => 'dup-test-ben@example.org']]) !== null);
    check('Bulk: Adressen tauschen erlaubt', null, $conflict([
        ['id' => $anna, 'email' => 'dup-test-ben@example.org'],
        ['id' => $ben, 'email' => 'dup-test-anna@example.org'],
    ]));
    check('Bulk: geleerte Adresse wird in derselben Anfrage frei', null, $conflict([
        ['id' => $anna, 'email' => ''],
        ['id' => $ben, 'email' => 'dup-test-anna@example.org'],
    ]));
    check('Bulk: zwei Konten auf dieselbe neue Adresse gesperrt', true, $conflict([
        ['id' => $anna, 'email' => 'dup-test-same@example.org'],
        ['id' => $ben, 'email' => 'dup-test-same@example.org'],
    ]) !== null);

    // Dieselbe id mehrfach: die Updates laufen der Reihe nach, der letzte Wert bleibt stehen
    check('Bulk: id doppelt, am Ende zwei Konten mit derselben Adresse gesperrt', true, str_contains((string)$conflict([
        ['id' => $anna, 'email' => 'dup-test-elsewhere@example.org'],
        ['id' => $ben, 'email' => 'dup-test-anna@example.org'],
        ['id' => $anna, 'email' => 'dup-test-anna@example.org'],
    ]), 'Anna Test'));
    check('Bulk: id doppelt mit derselben neuen Adresse erlaubt', null, $conflict([
        ['id' => $anna, 'email' => 'dup-test-twice@example.org'],
        ['id' => $anna, 'email' => 'dup-test-twice@example.org'],
    ]));

    // Altbestand: zwei Konten teilen sich schon eine Adresse → andere Felder bleiben speicherbar
    $ins->execute(['Cara', 'Test', 'dup-test-anna@example.org', 1]);
    $cara = (int)$pdo->lastInsertId();
    check('Altbestand: unveränderte Adresse blockiert nicht', null, $conflict([['id' => $cara, 'email' => 'dup-test-anna@example.org']]));
    check('Altbestand: beide Dubletten unverändert in EINER Anfrage', null, $conflict([
        ['id' => $anna, 'email' => 'dup-test-anna@example.org'],
        ['id' => $cara, 'email' => 'dup-test-anna@example.org'],
    ]));
    check('Bulk: Adresse eines unveränderten Records der Anfrage bleibt gesperrt', true, str_contains((string)$conflict([
        ['id' => $ben, 'email' => 'dup-test-ben@example.org'],
        ['id' => $anna, 'email' => 'dup-test-ben@example.org'],
    ]), 'Ben Test'));
    check('Bulk: Adresse eines Kontos außerhalb der Anfrage bleibt gesperrt', true, str_contains((string)$conflict([
        ['id' => $cara, 'email' => 'dup-test-free@example.org'],
        ['id' => $anna, 'email' => 'dup-test-ben@example.org'],
    ]), 'Ben Test'));
} finally {
    $pdo->rollBack();
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
