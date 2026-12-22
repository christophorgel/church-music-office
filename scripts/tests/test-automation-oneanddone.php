<?php
/**
 * scripts/tests/test-automation-oneanddone.php
 * Tests for the One & Done invitations of api/automation-lib.php (automationRun) against the real
 * database, inside a TRANSACTION: everything is rolled back, nothing stays behind.
 *
 * A service needs an invitation because the One & Done Choir is assigned to it, on any date. The
 * choir's own "Service" rhythm (On Demand, 1st of Month …) does not matter: a choir set to 1st of
 * Month can sing an extra Saturday and skip a first Sunday.
 *
 * Run: php scripts/tests/test-automation-oneanddone.php
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../../api/automation-lib.php';
require_once __DIR__ . '/../../api/config-helper.php';

$failures = 0; $passed = 0;
function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->beginTransaction();
try {
    /* Start without a saved One & Done template or recipient choirs: the built-in text, to the
       members of the One & Done Choir. Only the One & Done invitations run: the other kinds of
       draft would write AI texts for the rehearsals of the instance. */
    $pdo->exec("DELETE FROM AppConfig WHERE `Key` IN ('email_oneanddone_subject', 'email_oneanddone_body', 'email_oneanddone_choirs', 'admin_email',
        'automation_oneanddone_enabled', 'automation_choir_thanks_enabled', 'automation_rehearsal_reminder_enabled', 'automation_payroll_reminder_enabled',
        'contact_music_director', 'contact_liturgical_coordinator')");
    $setCfg = $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`) VALUES (?, ?)");
    foreach (['automation_choir_thanks_enabled', 'automation_rehearsal_reminder_enabled', 'automation_payroll_reminder_enabled'] as $off) $setCfg->execute([$off, '0']);
    AppConfig::instance()->invalidate();
    $cfg = function (string $key, ?string $value) use ($pdo, $setCfg): void {
        $pdo->prepare("DELETE FROM AppConfig WHERE `Key` = ?")->execute([$key]);
        if ($value !== null) $setCfg->execute([$key, $value]);
        AppConfig::instance()->invalidate();
    };

    $insChoir = $pdo->prepare("INSERT INTO Choirs (Name, ServiceType, ServiceFrequency) VALUES (?, ?, ?)");
    $insChoir->execute(['TEST One & Done Choir', 'weekly', '1']);   // set to 1st of Month
    $od = (int)$pdo->lastInsertId();
    $insChoir->execute(['TEST One and Done Singers', 'ondemand', null]);
    $odOnDemand = (int)$pdo->lastInsertId();
    $insChoir->execute(['TEST First Sunday Choir', 'weekly', '1']);
    $monthly = (int)$pdo->lastInsertId();
    $insChoir->execute(['TEST One and Done Choir (empty)', 'ondemand', null]);
    $odEmpty = (int)$pdo->lastInsertId();
    $insChoir->execute(['TEST One-and-Done', 'ondemand', null]);   // the music PDFs do not count it either
    $hyphen = (int)$pdo->lastInsertId();
    $odIds = autoOneAndDoneChoirIds($pdo);
    check('choirs found by name, as for the music PDFs', [true, true, true, false, false],
        [in_array($od, $odIds, true), in_array($odOnDemand, $odIds, true), in_array($odEmpty, $odIds, true),
         in_array($monthly, $odIds, true), in_array($hyphen, $odIds, true)]);

    $people = [];
    $insUser = $pdo->prepare('INSERT INTO Benutzer (Vorname, Nachname, Email, Aktiv) VALUES (?, ?, ?, 1)');
    foreach ([['Ona', 'Singer', 'ona.singer@example.org'], ['Don', 'Singer', 'don.singer@example.org']] as $u) {
        $insUser->execute($u);
        $people[] = (int)$pdo->lastInsertId();
    }
    $insMember = $pdo->prepare("INSERT INTO ChoirMembers (ChoirID, BenutzerID, Active) VALUES (?, ?, 1)");
    foreach ($people as $p) foreach ([$od, $odOnDemand, $monthly] as $c) $insMember->execute([$c, $p]);

    $insSvc = $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, WarmUp, Auswahl, Feast) VALUES (?, '10:30:00', '09:45', ?, ?)");
    $insSc = $pdo->prepare("INSERT INTO ServiceChoirs (DiensteID, ChoirID) VALUES (?, ?)");
    $service = function (string $date, int|array $choirs, ?int $type = 1, string $feast = 'TEST Mass') use ($pdo, $insSvc, $insSc): int {
        $insSvc->execute([$date, $type, $feast]);
        $id = (int)$pdo->lastInsertId();
        foreach ((array)$choirs as $choir) $insSc->execute([$id, $choir]);
        return $id;
    };
    /* The services of the report: the choir is set to 1st of Month and sings Sunday Nov 1 and
       Saturday Nov 28, but not Sunday Dec 6, the first Sunday of December. */
    $nov1  = $service('2026-11-01', $od, 1, 'TEST All Saints');
    $nov28 = $service('2026-11-28', $od, 1, 'TEST Vigil');
    $dec6  = $service('2026-12-06', $monthly, 1, 'TEST Second Sunday of Advent');
    $monthlySvc = $service('2026-11-01', $monthly);   // a choir with a rhythm, not the One & Done Choir
    $rehearsal  = $service('2026-11-05', $od, AUTO_REHEARSAL_TYPES[0]);
    $emptySvc   = $service('2026-11-15', $odEmpty);

    $drafts = function (int $dienstId) use ($pdo): array {
        $st = $pdo->prepare("SELECT Milestone, ChoirID, TriggerDate, Subject, BodyHtml, Recipients FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = ? ORDER BY id");
        $st->execute([$dienstId]);
        return $st->fetchAll(PDO::FETCH_ASSOC);
    };
    $milestones = fn(int $dienstId) => array_column($drafts($dienstId), 'Milestone');

    // ── Nov 1, on time ──
    automationRun($pdo, '2026-10-17');
    check('15 days before: no draft yet', [], $milestones($nov1));
    $res = automationRun($pdo, '2026-10-18');
    check('14 days before: the 14-day draft', ['14d'], $milestones($nov1));
    check('14 days before: counted in the summary', true, in_array('invite[14d]: TEST One & Done Choir (2026-11-01)', $res['details'], true));
    $d = $drafts($nov1)[0];
    check('the draft goes to the choir members', count($people), count(json_decode($d['Recipients'], true)));
    check('the draft names the service', true, str_contains($d['Subject'], 'TEST All Saints') && str_contains($d['Subject'], 'Sunday, November 1'));
    check('14-day draft says save the date', true, str_contains($d['BodyHtml'], 'Save the date'));
    automationRun($pdo, '2026-10-18');
    automationRun($pdo, '2026-10-19');
    check('running again adds nothing', ['14d'], $milestones($nov1));
    $res = automationRun($pdo, '2026-10-25');
    check('7 days before: the 7-day draft', ['14d', '7d'], $milestones($nov1));
    check('the replaced 14-day draft is named in a notice', true,
        in_array('The unsent 14-day One & Done invitation for Sunday, November 1 was replaced by the 7-day draft. You find it under Dismissed.', $res['notices'], true));
    check('7-day draft says one week to go', true, str_contains($drafts($nov1)[1]['BodyHtml'], 'One week to go'));
    $status = $pdo->prepare("SELECT Status FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = ? ORDER BY id");
    $status->execute([$nov1]);
    check('the 7-day draft replaces the unsent 14-day draft', ['dismissed', 'draft'], $status->fetchAll(PDO::FETCH_COLUMN));

    // ── a 7-day draft that exists already still retires an open 14-day draft ──
    $heal = $service('2026-11-03', $od, 1, 'TEST Heal');
    $insDraft = $pdo->prepare("INSERT INTO AutomationDrafts (Type, DienstID, ChoirID, Milestone, Status, TriggerDate) VALUES ('oneanddone_invite', ?, ?, ?, 'draft', '2026-10-20')");
    $insDraft->execute([$heal, $od, '14d']);
    $insDraft->execute([$heal, $od, '7d']);
    automationRun($pdo, '2026-10-28');
    $status->execute([$heal]);
    check('existing 7-day draft: the open 14-day draft is retired', ['dismissed', 'draft'], $status->fetchAll(PDO::FETCH_COLUMN));

    // ── an old draft of the former rhythm rule, for another choir, does not block the invitation ──
    $legacy = $service('2026-11-08', [$monthly, $od], 1, 'TEST Legacy');
    $pdo->prepare("INSERT INTO AutomationDrafts (Type, DienstID, ChoirID, Milestone, Status, TriggerDate) VALUES ('oneanddone_invite', ?, ?, '14d', 'draft', '2026-10-25')")
        ->execute([$legacy, $monthly]);
    automationRun($pdo, '2026-10-25');
    check('old draft of another choir: the invitation is still made', true,
        (bool)$pdo->query("SELECT 1 FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = $legacy AND ChoirID = $od")->fetchColumn());

    // ── a choir with a "1st of Month" rhythm is not the One & Done Choir ──
    check('rhythm choir: no invitation', [], $milestones($monthlySvc));
    check('rehearsal with the One & Done Choir: no invitation', [], $milestones($rehearsal));

    // ── Nov 28: the 14-day run was missed (or the choir assigned late) ──
    check('Nov 28 has nothing before its window', [], $milestones($nov28));
    automationRun($pdo, '2026-11-18');
    check('missed day: the 14-day draft is made 10 days before', ['14d'], $milestones($nov28));
    check('missed day: dated the day it was made', '2026-11-18', $drafts($nov28)[0]['TriggerDate']);
    automationRun($pdo, '2026-11-25');
    check('3 days before: the 7-day draft follows', ['14d', '7d'], $milestones($nov28));
    check('late 7-day draft does not say one week to go', true,
        !str_contains($drafts($nov28)[1]['BodyHtml'], 'One week to go') && str_contains($drafts($nov28)[1]['BodyHtml'], 'Coming up soon'));

    // ── the first Sunday of December without the One & Done Choir ──
    automationRun($pdo, '2026-11-22');
    automationRun($pdo, '2026-11-29');
    check('first Sunday without the One & Done Choir: no invitation', [], $milestones($dec6));

    // ── an On Demand One & Done choir, assigned only a few days ahead: one draft, not two ──
    $late = $service('2026-12-10', $odOnDemand, 1, 'TEST Late');
    automationRun($pdo, '2026-12-06');
    check('assigned 4 days ahead: only the 7-day draft', ['7d'], $milestones($late));

    // ── a service on the day of the run or before it: too late for an invitation ──
    $today = $service('2026-12-15', $od, 1, 'TEST Today');
    $past  = $service('2026-12-14', $od, 1, 'TEST Yesterday');
    automationRun($pdo, '2026-12-15');
    check('nothing on the day itself', [], $milestones($today));
    check('nothing for a past service', [], $milestones($past));

    // ── a dismissed draft stays dismissed ──
    $dismissed = $service('2026-12-20', $od, 1, 'TEST Dismissed');
    automationRun($pdo, '2026-12-06');
    $pdo->prepare("UPDATE AutomationDrafts SET Status = 'dismissed' WHERE Type = 'oneanddone_invite' AND DienstID = ?")->execute([$dismissed]);
    automationRun($pdo, '2026-12-07');
    check('dismissed 14-day draft is not made again', ['14d'], $milestones($dismissed));

    // ── no one to write to: no draft, but the run says why, also to the admin who started it ──
    $res = automationRun($pdo, '2026-11-01');
    check('choir without members: no draft', [], $milestones($emptySvc));
    check('choir without members: the run says why', true,
        in_array('invite[14d] skipped: 2026-11-15, the TEST One and Done Choir (empty) has no members with an email address', $res['details'], true));
    check('choir without members: a notice for the app', true,
        in_array('No One & Done invitation for Sunday, November 15: the TEST One and Done Choir (empty) has no members with an email address.', $res['notices'], true));
    $service('2026-11-15', $odEmpty, 1, 'TEST Second Mass');
    $res = automationRun($pdo, '2026-11-01');
    check('two Masses that day: the notice once', 1, count(array_keys($res['notices'],
        'No One & Done invitation for Sunday, November 15: the TEST One and Done Choir (empty) has no members with an email address.', true)));

    // ── the One & Done choir of a service changes between its two drafts ──
    $moved = $service('2026-11-21', $od, 1, 'TEST Moved');
    automationRun($pdo, '2026-11-07');
    $pdo->prepare("UPDATE ServiceChoirs SET ChoirID = ? WHERE DiensteID = ?")->execute([$odOnDemand, $moved]);
    automationRun($pdo, '2026-11-08');
    automationRun($pdo, '2026-11-14');
    check('other One & Done choir: still one draft per milestone', ['14d', '7d'], $milestones($moved));

    // ── two One & Done choirs on one service: one draft, to the members of both ──
    $insUser->execute(['Solo', 'Singer', 'solo.singer@example.org']);
    $insMember->execute([$odOnDemand, (int)$pdo->lastInsertId()]);
    $both = $service('2026-12-31', [$od, $odOnDemand], 1, 'TEST New Year');
    automationRun($pdo, '2026-12-17');
    $d = $drafts($both);
    check('two One & Done choirs: one draft', ['14d'], array_column($d, 'Milestone'));
    check('two One & Done choirs: members of both, each once', 3, $d ? count(json_decode($d[0]['Recipients'], true)) : 0);

    // ── any kind of service the choir sings, except a rehearsal ──
    $noType  = $service('2027-01-03', $od, null, 'TEST No Type');
    $wedding = $service('2027-01-02', $od, 8, 'TEST Wedding');
    automationRun($pdo, '2026-12-20');
    check('service without a type: invitation', ['14d'], $milestones($noType));
    check('other kind of service: invitation', ['14d'], $milestones($wedding));

    // ── switched off in Settings → Automations ──
    $off = $service('2027-01-20', $od, 1, 'TEST Off');
    $cfg('automation_oneanddone_enabled', '0');
    $res = automationRun($pdo, '2027-01-06');
    check('switched off: no invitation', [[], 0], [$milestones($off), $res['oneanddone_invite']]);
    $cfg('automation_oneanddone_enabled', null);

    // ── the template and recipient choirs of Settings → Email Templates → One & Done ──
    $insUser->execute(['Third', 'Singer', 'third.singer@example.org']);
    $third = (int)$pdo->lastInsertId();
    $insUser->execute(['Ona', 'Again', 'ONA.SINGER@example.org']);   // the same address as Ona, other case
    $onaAgain = (int)$pdo->lastInsertId();
    $insChoir->execute(['TEST Parish Choir', 'weekly', null]);
    $parish = (int)$pdo->lastInsertId();
    $insMember->execute([$parish, $third]);
    $insMember->execute([$parish, $onaAgain]);
    $pdo->prepare("INSERT INTO Composer (FirstName, LastName) VALUES ('Anna', 'Composer')")->execute();
    $composer = (int)$pdo->lastInsertId();
    $insWork = $pdo->prepare("INSERT INTO Works (Title, ComposerID) VALUES (?, ?)");
    $insWork->execute(['Ave & Vale', $composer]);
    $offertory = (int)$pdo->lastInsertId();
    $insWork->execute(['Locus iste', null]);
    $anthem = (int)$pdo->lastInsertId();
    $jan10 = $service('2027-01-10', $od, 1, 'TEST Baptism of the Lord');
    $pdo->prepare("UPDATE Dienste SET Offertory = ?, PostCommunionAnthem = ? WHERE id = ?")->execute([$offertory, $anthem, $jan10]);
    $setCfg->execute(['email_oneanddone_choirs', json_encode([$parish, $od])]);
    $setCfg->execute(['email_oneanddone_subject', 'One & Done Choir – {date}']);
    $setCfg->execute(['email_oneanddone_body', 'Hello all,<br>On {date} we sing:{pieces}Warm-up {warmUpTime}, Mass {massTime}<br>Write to {adminEmail}.']);
    $setCfg->execute(['admin_email', 'music@example.org']);
    AppConfig::instance()->invalidate();

    automationRun($pdo, '2026-12-27');
    $d = $drafts($jan10)[0] ?? null;
    $emails = $d ? array_map('strtolower', array_column(json_decode($d['Recipients'], true), 'email')) : [];
    sort($emails);
    check('recipient choirs: their members, each address once', ['don.singer@example.org', 'ona.singer@example.org', 'third.singer@example.org'], $emails);
    check('saved template: its subject', 'One & Done Choir – Sunday, January 10', $d['Subject'] ?? null);
    check('saved template: its body with the placeholders filled in',
        'Hello all,<br>On Sunday, January 10 we sing:<ul><li>Ave &amp; Vale by Anna Composer</li><li>Locus iste</li></ul>Warm-up 9:45 a.m., Mass 10:30 a.m.<br>Write to music@example.org.',
        $d['BodyHtml'] ?? null);
    $text = $pdo->query("SELECT BodyText FROM AutomationDrafts WHERE Type = 'oneanddone_invite' AND DienstID = $jan10")->fetchColumn();
    check('saved template: plain text without tags', true, $text !== false && !str_contains($text, '<') && str_contains($text, 'Ave & Vale by Anna Composer'));
    $pdo->prepare("UPDATE AutomationDrafts SET Status = 'sent' WHERE Type = 'oneanddone_invite' AND DienstID = ?")->execute([$jan10]);
    automationRun($pdo, '2027-01-03');
    $d7 = $drafts($jan10)[1] ?? null;
    check('saved template: after the sent invitation, the 7-day draft is a reminder', 'Reminder: One & Done Choir – Sunday, January 10', $d7['Subject'] ?? null);
    check('saved template: the 7-day draft has the same text', $d['BodyHtml'] ?? null, $d7['BodyHtml'] ?? null);
    $lateTpl = $service('2027-01-07', $od, 1, 'TEST Late with template');
    automationRun($pdo, '2027-01-03');
    check('saved template: a first invitation inside the last week is no reminder', 'One & Done Choir – Thursday, January 7', $drafts($lateTpl)[0]['Subject'] ?? null);
    check('times as in the template of the button', ['TBD', 'TBD', '10 a.m.', '12:05 p.m.', '5 p.m.', '12:30 a.m.'],
        array_map('autoFmtTimeDots', [null, '', '10:00:00', '12:05', '17:00:00', '00:30']));

    // ── {adminEmail} without an Admin email: the Music Director's address ──
    $insUser->execute(['Dana', 'Director', 'dana.director@example.org']);
    $director = (int)$pdo->lastInsertId();
    $insUser->execute(['Lee', 'Coordinator', 'lee.coordinator@example.org']);
    $coordinator = (int)$pdo->lastInsertId();
    $cfg('admin_email', null);
    $cfg('contact_music_director', (string)$director);
    $noAdmin = $service('2027-01-14', $od, 1, 'TEST No Admin Email');
    automationRun($pdo, '2027-01-03');
    check('no Admin email: the Music Director in {adminEmail}', true, str_contains($drafts($noAdmin)[0]['BodyHtml'] ?? '', 'Write to dana.director@example.org.'));

    // ── who the invitation is addressed to (the singers go in Bcc) ──
    $to = fn() => array_column(autoOneAndDoneSendTo($pdo), 'email');
    check('To: the Music Director', ['dana.director@example.org'], $to());
    $cfg('contact_liturgical_coordinator', (string)$coordinator);
    check('To: the Music Director and the Liturgical coordinator', ['dana.director@example.org', 'lee.coordinator@example.org'], $to());
    $cfg('contact_liturgical_coordinator', (string)$director);
    check('To: one person in both roles once', ['dana.director@example.org'], $to());
    $cfg('contact_music_director', null);
    $cfg('contact_liturgical_coordinator', null);
    $cfg('admin_email', 'music@example.org');
    check('To: without a Music Director, the Admin email', ['music@example.org'], $to());
    $cfg('admin_email', null);
    check('To: nobody when neither is set', [], $to());
    $cfg('admin_email', 'music@example.org; office@example.org');
    check('To: an Admin email with two addresses', ['music@example.org', 'office@example.org'], $to());
    $cfg('admin_email', 'music@example.org');
    $cfg('contact_liturgical_coordinator', (string)$coordinator);
    check('To: the Admin email and the Liturgical coordinator', ['music@example.org', 'lee.coordinator@example.org'], $to());
    $pdo->prepare("UPDATE Benutzer SET Email = 'MUSIC@example.org' WHERE id = ?")->execute([$coordinator]);
    check('To: a coordinator with the Admin email once', ['music@example.org'], $to());
    $pdo->prepare("UPDATE Benutzer SET Email = 'lee.coordinator@example.org' WHERE id = ?")->execute([$coordinator]);
    $cfg('contact_music_director', (string)$director);
    $pdo->prepare("UPDATE Benutzer SET Email = '' WHERE id = ?")->execute([$director]);
    check('To: a Music Director without an address, the Admin email', ['music@example.org', 'lee.coordinator@example.org'], $to());
    $pdo->prepare("UPDATE Benutzer SET Email = 'dana.director@example.org', Aktiv = 0 WHERE id = ?")->execute([$director]);
    check('To: a deactivated Music Director, the Admin email', ['music@example.org', 'lee.coordinator@example.org'], $to());
    $pdo->prepare("UPDATE Benutzer SET Aktiv = 1 WHERE id = ?")->execute([$director]);

    // ── the envelope on approve: To as above, the singers in Bcc, nobody twice ──
    check('envelope: singers in Bcc, a singer who is in To only there',
        ['to' => ['dana.director@example.org', 'lee.coordinator@example.org'], 'bcc' => ['ona.singer@example.org', 'don.singer@example.org']],
        autoOneAndDoneEnvelope(['ona.singer@example.org', ' Dana.Director@example.org ', 'don.singer@example.org'], $to()));
    check('envelope: nobody in To', [], autoOneAndDoneEnvelope(['ona.singer@example.org'], [])['to']);
    $cfg('contact_music_director', null);
    $cfg('contact_liturgical_coordinator', null);

    // ── a subject longer than the column: shortened, the run goes on ──
    $cfg('email_oneanddone_subject', str_repeat('Sing with us! ', 25) . '{date}');
    $long = $service('2027-01-16', $od, 1, 'TEST Long Subject');
    $res = automationRun($pdo, '2027-01-03');
    check('long subject: cut to 255 characters', 255, mb_strlen($drafts($long)[0]['Subject'] ?? ''));
    check('long subject: no failure notice', [], array_values(array_filter($res['notices'], fn($n) => str_contains($n, 'could not be drafted'))));
    $cfg('email_oneanddone_subject', 'One & Done Choir – {date}');

    // ── only half of the template saved: the built-in text ──
    $cfg('email_oneanddone_subject', null);
    $half = $service('2027-01-24', $od, 1, 'TEST Half');
    automationRun($pdo, '2027-01-10');
    check('template without a subject: the built-in text', true, str_contains($drafts($half)[0]['BodyHtml'] ?? '', 'Save the date'));

    // ── recipient choirs that no longer exist: no draft, and the run says why ──
    $cfg('email_oneanddone_choirs', json_encode([999999999]));
    $gone = $service('2027-01-31', $od, 1, 'TEST Gone');
    $res = automationRun($pdo, '2027-01-17');
    check('deleted recipient choirs: no draft', [], $milestones($gone));
    check('deleted recipient choirs: the notice names them', true,
        in_array('No One & Done invitation for Sunday, January 31: the recipient choirs chosen in Email Templates no longer exist, choose them again there.', $res['notices'], true));
    $insChoir->execute(['TEST Empty Recipients', 'weekly', null]);
    $cfg('email_oneanddone_choirs', json_encode([(int)$pdo->lastInsertId()]));
    $res = automationRun($pdo, '2027-01-17');
    check('empty recipient choirs: the notice says so', true,
        in_array('No One & Done invitation for Sunday, January 31: the recipient choirs chosen in Email Templates have no members with an email address.', $res['notices'], true));
    $cfg('email_oneanddone_choirs', '[]');
    automationRun($pdo, '2027-01-17');
    check('no recipient choir chosen: the One & Done choir', ['14d'], $milestones($gone));

    // ── a parish without a One & Done choir ──
    $pdo->exec("UPDATE Choirs SET Name = CONCAT('TEST renamed ', id) WHERE id IN (" . implode(',', autoOneAndDoneChoirIds($pdo)) . ")");
    $res = automationRun($pdo, '2027-01-18');
    check('no One & Done choir: the run completes without invitations', [0, true],
        [$res['oneanddone_invite'], in_array('invite: no choir named "One & Done" or "One and Done"', $res['details'], true)]);
} finally {
    $pdo->rollBack();
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
