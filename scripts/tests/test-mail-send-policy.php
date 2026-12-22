<?php
/**
 * scripts/tests/test-mail-send-policy.php
 * Unit-Tests fuer api/mail-send-policy.php (Empfaenger-Recht + erlaubte /uploads/-Anhaenge).
 * Keine DB noetig.
 *
 * Run: php scripts/tests/test-mail-send-policy.php
 */

require_once __DIR__ . '/../../api/mail-send-policy.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$internal = ['Cantor@Parish.org', 'leader@parish.org', 'music@parish.org'];

// ── Empfaenger ──
check('Admin: beliebige Adresse', [], mailSendDisallowedRecipients(['x@evil.test'], ['Admin' => true], $internal));
check('Services: beliebige Adresse', [], mailSendDisallowedRecipients(['office@funeralhome.test'], ['Services' => true], $internal));
check('Chor-User: interne Adresse ok (Case egal)', [], mailSendDisallowedRecipients(['cantor@parish.org'], ['Choir' => true], $internal));
check('Chor-User: externe Adresse gesperrt', ['x@evil.test'], mailSendDisallowedRecipients(['leader@parish.org', 'x@evil.test'], ['Choir' => true], $internal));
check('ohne Permissions: extern gesperrt', ['x@evil.test'], mailSendDisallowedRecipients(['x@evil.test'], [], $internal));
check('Permission false zaehlt nicht', ['x@evil.test'], mailSendDisallowedRecipients(['x@evil.test'], ['Admin' => false, 'Services' => false], $internal));
check('admin_email mit mehreren Adressen', ['a@parish.org', 'b@parish.org'], mailSendSplitAddresses('a@parish.org, b@parish.org;'));

// ── To/Cc/Bcc ──
$all   = fn(array $in, string $sender = 'me@parish.org') => mailSendRecipientLists($in, $sender);
$lists = fn(array $in, string $sender = 'me@parish.org') => array_diff_key($all($in, $sender), ['invalid' => 1]);
check('Nur To (Array)', ['to' => ['a@parish.org'], 'cc' => [], 'bcc' => []], $lists(['kantorEmails' => ['a@parish.org']]));
check('To-Fallback kantorEmail (String)', ['to' => ['a@parish.org', 'b@parish.org'], 'cc' => [], 'bcc' => []],
    $lists(['kantorEmails' => [], 'kantorEmail' => 'a@parish.org; b@parish.org']));
check('Ungueltige Adressen und Nicht-Strings fallen weg', ['to' => ['a@parish.org'], 'cc' => ['c@parish.org'], 'bcc' => []],
    $lists(['kantorEmails' => ['a@parish.org', 'kaputt', ['x@parish.org']], 'ccEmails' => ['c@parish.org', 42], 'bccEmails' => 'nope']));
check('Ungueltiges in Cc/Bcc wird gemeldet (To nicht, Duplikate nicht, Leeres nicht)', ['nope', 'x@@parish.org', 'a..b@parish.org'],
    $all(['kantorEmails' => ['kaputt'], 'ccEmails' => ['nope', ' ', 'ok@parish.org'], 'bccEmails' => 'x@@parish.org; OK@parish.org; a..b@parish.org;'])['invalid']);
check('Alles gueltig: keine Meldung', [], $all(['kantorEmails' => ['a@parish.org'], 'bccEmails' => ['b@parish.org']])['invalid']);
check('Dubletten ueber alle Felder: To vor Cc vor Bcc (Case egal)',
    ['to' => ['a@parish.org'], 'cc' => ['c@parish.org'], 'bcc' => ['d@parish.org']],
    $lists(['kantorEmails' => ['a@parish.org', 'A@Parish.org'], 'ccEmails' => ['c@parish.org', 'a@parish.org'],
            'bccEmails' => ['C@parish.org', 'd@parish.org', 'a@PARISH.org']]));
check('Nur Bcc: Absender kommt ins To', ['to' => ['me@parish.org'], 'cc' => [], 'bcc' => ['x@parish.org', 'y@parish.org']],
    $lists(['kantorEmails' => [], 'bccEmails' => ['x@parish.org', 'y@parish.org']]));
check('Nur Cc: Absender kommt ins To', ['to' => ['me@parish.org'], 'cc' => ['x@parish.org'], 'bcc' => []],
    $lists(['ccEmails' => ['x@parish.org']]));
check('Absender im Bcc bei leerem To: nur noch im To', ['to' => ['me@parish.org'], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['bccEmails' => ['ME@parish.org', 'x@parish.org']]));
check('Leeres To ohne gueltigen Absender bleibt leer', ['to' => [], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['bccEmails' => ['x@parish.org']], '?'));
check('Gar keine Empfaenger: kein Absender-Fallback', ['to' => [], 'cc' => [], 'bcc' => []], $lists([]));
check('To nur mit ungueltigen Eintraegen: kein Absender-Fallback', ['to' => [], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['kantorEmails' => ['tippfehler@'], 'bccEmails' => ['x@parish.org']]));
check('To-String nur Trenner zaehlt als leer', ['to' => ['me@parish.org'], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['kantorEmail' => ' ,; ', 'bccEmails' => ['x@parish.org']]));
check('Absender im Cc bei leerem To: nur noch im To', ['to' => ['me@parish.org'], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['ccEmails' => ['Me@Parish.org'], 'bccEmails' => ['x@parish.org']]));
check('Cc/Bcc auch als Komma-/Semikolon-String', ['to' => ['a@parish.org'], 'cc' => ['c@parish.org', 'd@parish.org'], 'bcc' => ['e@parish.org']],
    $lists(['kantorEmails' => ['a@parish.org'], 'ccEmails' => 'c@parish.org, d@parish.org', 'bccEmails' => 'e@parish.org;']));
check('Nur schlichte Adressen (keine Anfuehrungszeichen/Steuerzeichen)', ['to' => ['a@parish.org'], 'cc' => [], 'bcc' => []],
    $lists(['kantorEmails' => ['a@parish.org', "\"x\\\ny\"@parish.org", '"quoted"@parish.org'], 'bccEmails' => ["\"a\\\r\\\nb\"@parish.org"]]));

// Empfaenger-Recht gilt fuer To, Cc UND Bcc (mail-send.php prueft die zusammengefuehrte Liste)
$merged = fn(array $l) => array_merge($l['to'], $l['cc'], $l['bcc']);
$l = $lists(['kantorEmails' => ['leader@parish.org'], 'ccEmails' => ['music@parish.org'], 'bccEmails' => ['x@evil.test']], 'cantor@parish.org');
check('Chor-User: externe Adresse im Bcc gesperrt', ['x@evil.test'], mailSendDisallowedRecipients($merged($l), ['Choir' => true], $internal));
check('Admin: externe Adresse im Bcc erlaubt', [], mailSendDisallowedRecipients($merged($l), ['Admin' => true], $internal));
$l = $lists(['bccEmails' => ['leader@parish.org', 'music@parish.org']], 'cantor@parish.org');
check('Chor-User: reine Bcc-Rundmail an interne Adressen ok (Absender im To)', [], mailSendDisallowedRecipients($merged($l), ['Choir' => true], $internal));

// ── Gemeinsame Adress-Faelle mit dem Email-Dialog (test-email-recipients.mjs) ──
$addresses = json_decode((string)file_get_contents(__DIR__ . '/fixtures/email-addresses.json'), true);
check('Was der Dialog annimmt, nimmt der Server an', [],
    array_values(array_filter($addresses['valid'], fn($e) => !mailSendIsPlainAddress($e))));
check('Nur der Server nimmt an (Dialog strenger)', $addresses['server_only'],
    array_values(array_filter($addresses['server_only'], 'mailSendIsPlainAddress')));

// ── logs/mail.log ohne Bcc-Adressen ──
check('Log-Zeile: Bcc nur als Anzahl', 'to=a@parish.org cc=c@parish.org bcc=2',
    mailSendRecipientsForLog(['a@parish.org'], ['c@parish.org'], ['secret1@parish.org', 'secret2@parish.org']));
check('Log-Zeile: nur To', 'to=a@parish.org,b@parish.org', mailSendRecipientsForLog(['a@parish.org', 'b@parish.org'], [], []));
check('Maskieren: Punkt davor = anderes Wort', 'x.a@x.org [bcc]', mailSendMaskAddresses('x.a@x.org a@x.org', ['a@x.org']));
check('Maskieren: ganze Adressen, laengste zuerst, Case egal',
    'Recipient [bcc] rejected; also <[bcc]>, not ba@x.org or a@x.org.uk',
    mailSendMaskAddresses('Recipient AA@x.org rejected; also <a@X.org>, not ba@x.org or a@x.org.uk', ['a@x.org', 'aa@x.org']));
check('Maskieren: Adresse am Satzende', 'Rejected: [bcc].', mailSendMaskAddresses('Rejected: a@x.org.', ['a@x.org']));
check('Maskieren: ohne Bcc unveraendert', 'error a@x.org', mailSendMaskAddresses('error a@x.org', []));
check('Maskieren: Sonderzeichen im lokalen Teil', 'x [bcc] y', mailSendMaskAddresses('x o\'b+1@x.org y', ["o'b+1@x.org"]));
check('DENIED-Zeile: Bcc nur als Anzahl', 'to=ext@evil.test bcc=2',
    mailSendBlockedForLog(['ext@evil.test', 'B1@evil.test', 'b2@evil.test'], ['b1@evil.test', 'b2@evil.test', 'ok@parish.org']));
check('DENIED-Zeile: ohne Bcc', 'to=ext@evil.test', mailSendBlockedForLog(['ext@evil.test'], []));
check('Absender mit Anfuehrungszeichen: kein Fallback', ['to' => [], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['bccEmails' => ['x@parish.org']], '"a b"@parish.org'));
check('To nur aus Zeilenumbruechen zaehlt als leer', ['to' => ['me@parish.org'], 'cc' => [], 'bcc' => ['x@parish.org']],
    $lists(['kantorEmail' => "\r\n", 'bccEmails' => ['x@parish.org']]));
check('Ungueltiges nur einmal gemeldet', ['nope'], $all(['kantorEmails' => ['a@parish.org'], 'ccEmails' => ['nope'], 'bccEmails' => ['nope']])['invalid']);

// ── /uploads/-Anhaenge ──
check('temp-pdfs erlaubt', true, mailSendUploadPathAllowed('/uploads/temp-pdfs/title.pdf'));
check('service-scores erlaubt', true, mailSendUploadPathAllowed('/uploads/service-scores/12/Choir.pdf'));
check('Works-Ordner (numerisch) erlaubt', true, mailSendUploadPathAllowed('/uploads/4711/Melodie.pdf'));
check('Belege gesperrt', false, mailSendUploadPathAllowed('/uploads/reimbursement-receipts/9/receipt.pdf'));
check('Profilfotos gesperrt', false, mailSendUploadPathAllowed('/uploads/profile-photos/5.pdf'));
check('Datei direkt in /uploads gesperrt', false, mailSendUploadPathAllowed('/uploads/secret.pdf'));
check('.. gesperrt', false, mailSendUploadPathAllowed('/uploads/temp-pdfs/../reimbursement-receipts/r.pdf'));
check('kodiertes .. gesperrt', false, mailSendUploadPathAllowed('/uploads/temp-pdfs/%2e%2e/reimbursement-receipts/r.pdf'));
check('Nicht-/uploads/-Pfad: Resolver entscheidet', true, mailSendUploadPathAllowed('/src/server/download.php'));
check('doppelter Slash gesperrt', false, mailSendUploadPathAllowed('//uploads/reimbursement-receipts/9/r.pdf'));
check('Grossschreibung gesperrt', false, mailSendUploadPathAllowed('/UPLOADS/reimbursement-receipts/9/r.pdf'));
check('kodierter Slash gesperrt', false, mailSendUploadPathAllowed('/uploads%2Freimbursement-receipts/9/r.pdf'));
check('/./uploads gesperrt', false, mailSendUploadPathAllowed('/./uploads/reimbursement-receipts/9/r.pdf'));
check('/x/../uploads gesperrt', false, mailSendUploadPathAllowed('/src/../uploads/reimbursement-receipts/9/r.pdf'));
check('Slash im Ordnerteil zusammengefasst', true, mailSendUploadPathAllowed('/uploads//temp-pdfs/title.pdf'));

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
