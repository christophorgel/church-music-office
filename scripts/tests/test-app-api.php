<?php
/**
 * scripts/tests/test-app-api.php — Tests für die iPad-App-API (IPAD-APP-PLAN.md A7).
 *
 * Testet Token-Flow + Scope-Logik (app-auth-helper.php / app-scores-lib.php)
 * gegen die echte DB in einer TRANSAKTION (alles wird zurückgerollt, kein
 * persistenter Schreibzugriff — nur DML, kein DDL).
 *
 * Run: php scripts/tests/test-app-api.php
 */

require_once __DIR__ . '/../../api/db.php';
require_once __DIR__ . '/../../api/app-auth-helper.php';
require_once __DIR__ . '/../../api/app-scores-lib.php';

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) {
        $passed++;
        echo "  ok - $name\n";
    } else {
        $failures++;
        echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n";
    }
}

$pdo = getDB();
$pdo->beginTransaction();

try {
    // ── Fixtures ──────────────────────────────────────────────
    $D1 = date('Y-m-d', strtotime('+2 days'));
    $D2 = date('Y-m-d', strtotime('+3 days'));

    $insUser = $pdo->prepare("INSERT INTO Benutzer (Vorname, Nachname, Email, Kantor, Chor, Admin, Passwort) VALUES (?,?,?,?,?,?,?)");
    $insUser->execute(['Test', 'Cantor', 'test-cantor@app-test.local', 1, 0, 0, password_hash('pw-cantor', PASSWORD_ARGON2ID)]);
    $cantorId = (int)$pdo->lastInsertId();
    $insUser->execute(['Test', 'Singer', 'test-singer@app-test.local', 0, 1, 0, '']);
    $singerId = (int)$pdo->lastInsertId();
    $insUser->execute(['Test', 'Admin', 'test-admin@app-test.local', 0, 0, 1, '']);
    $adminId = (int)$pdo->lastInsertId();
    $insUser->execute(['Test', 'Stranger', 'test-stranger@app-test.local', 0, 0, 0, '']);
    $strangerId = (int)$pdo->lastInsertId();

    $pdo->prepare("INSERT INTO Choirs (Name) VALUES ('App-Test Choir')")->execute();
    $choirId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO ChoirMembers (ChoirID, BenutzerID, Active) VALUES (?,?,1)")->execute([$choirId, $singerId]);

    // Chorsatz-FileType sicherstellen
    $chorsatzIds = appChorsatzTypeIds($pdo);
    if (!$chorsatzIds) {
        $pdo->prepare("INSERT INTO FileTypes (Type) VALUES ('Chorsatz')")->execute();
        $chorsatzIds = [(int)$pdo->lastInsertId()];
    }
    $chorsatzType = $chorsatzIds[0];

    // Work mit Chorsatz-Datei
    $pdo->prepare("INSERT INTO Works (Title) VALUES ('App-Test Anthem')")->execute();
    $workId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO Files (WorksID, FileName, FilePath, FileTypes, storage) VALUES (?,?,?,?,'local')")
        ->execute([$workId, 'Chorsatz - App-Test Anthem.pdf', 'Chorsatz - App-Test Anthem.pdf', $chorsatzType]);

    // Dienste: 1 Kantor-Dienst, 1 Chor-Dienst (mit ChoirPiece), 1 fremder Dienst, 1 vergangener
    $insDienst = $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, Feast, Auswahl, BenutzerID, ChoirPiece1) VALUES (?,?,?,?,?,?)");
    $insDienst->execute([$D1, '09:30:00', 'App-Test Sunday', 1, $cantorId, null]);
    $cantorDienstId = (int)$pdo->lastInsertId();
    $insDienst->execute([$D2, '17:00:00', 'App-Test Choir Mass', 1, null, $workId]);
    $choirDienstId = (int)$pdo->lastInsertId();
    $insDienst->execute([$D1, '07:30:00', 'App-Test Foreign', 1, null, null]);
    $foreignDienstId = (int)$pdo->lastInsertId();
    $insDienst->execute([date('Y-m-d', strtotime('-7 days')), '09:30:00', 'App-Test Past', 1, $cantorId, null]);
    $pastDienstId = (int)$pdo->lastInsertId();

    $pdo->prepare("INSERT INTO ServiceChoirs (DiensteID, ChoirID) VALUES (?,?)")->execute([$choirDienstId, $choirId]);

    // ServiceScores: Kantor-Paket am Kantor-Dienst, Chor-Paket am Chor-Dienst
    $insScore = $pdo->prepare("INSERT INTO ServiceScores (DiensteID, Role, Title, FilePath, FileSize, created_at) VALUES (?,?,?,?,?,NOW())");
    $insScore->execute([$cantorDienstId, 'cantor', 'Cantor Package', $cantorDienstId . '/Cantor Package.pdf', 1000]);
    $cantorScoreId = (int)$pdo->lastInsertId();
    $insScore->execute([$choirDienstId, 'choir', 'Choir Package', $choirDienstId . '/Choir Package.pdf', 2000]);
    $choirScoreId = (int)$pdo->lastInsertId();
    $insScore->execute([$foreignDienstId, 'cantor', 'Foreign Package', $foreignDienstId . '/Foreign.pdf', 500]);
    $foreignScoreId = (int)$pdo->lastInsertId();

    // User-Arrays laden
    $loadUser = function (int $id) use ($pdo): array {
        $st = $pdo->prepare("SELECT * FROM Benutzer WHERE id=?");
        $st->execute([$id]);
        return appAuthUserArray($st->fetch(PDO::FETCH_ASSOC));
    };
    $cantor   = $loadUser($cantorId);
    $singer   = $loadUser($singerId);
    $admin    = $loadUser($adminId);
    $stranger = $loadUser($strangerId);

    // ── Token-Flow (A2) ──────────────────────────────────────
    echo "Token-Flow:\n";
    $token = appTokenCreate($pdo, $cantorId, 'Test iPad');
    check('Token ist 64 hex', 1, preg_match('/^[a-f0-9]{64}$/', $token));
    $tu = appAuthValidateToken($pdo, $token);
    check('Token → richtiger User', $cantorId, $tu['id'] ?? null);
    check('Token-User hat Kantor-Flag', true, $tu['Kantor'] ?? null);
    check('Falsches Token → null', null, appAuthValidateToken($pdo, str_repeat('0', 64)));
    check('Revoke löscht Token', true, appTokenRevoke($pdo, $token));
    check('Revoked Token → null', null, appAuthValidateToken($pdo, $token));

    // ── Scope: Service-Liste (A3) ────────────────────────────
    echo "Scope my-scores:\n";
    $ids = fn(array $rows) => array_map(fn($r) => (int)$r['id'], $rows);
    $testIds = [$cantorDienstId, $choirDienstId, $foreignDienstId, $pastDienstId];
    $own = fn(array $rows) => array_values(array_intersect($ids($rows), $testIds));

    $cantorServices = appScopedServices($pdo, $cantor);
    check('Kantor sieht NUR eigenen Dienst', [$cantorDienstId], $own($cantorServices));
    $cantorRow = current(array_filter($cantorServices, fn($r) => (int)$r['id'] === $cantorDienstId));
    check('Kantor-Rolle = cantor', 'cantor', $cantorRow['_myRole']);

    $singerServices = appScopedServices($pdo, $singer);
    check('Chormitglied sieht NUR Chor-Dienst', [$choirDienstId], $own($singerServices));
    $singerRow = current(array_filter($singerServices, fn($r) => (int)$r['id'] === $choirDienstId));
    check('Chor-Rolle = choir', 'choir', $singerRow['_myRole']);

    check('Fremder sieht keinen Test-Dienst', [], $own(appScopedServices($pdo, $stranger)));

    $adminOwn = $own(appScopedServices($pdo, $admin));
    sort($adminOwn);
    $expectedAdmin = [$cantorDienstId, $choirDienstId, $foreignDienstId];
    sort($expectedAdmin);
    check('Admin sieht alle (zukünftigen) Test-Dienste', $expectedAdmin, $adminOwn);
    check('Vergangener Dienst taucht nirgends auf', false, in_array($pastDienstId, $adminOwn, true));

    // ── Scope: Datei-Listen (A3) ─────────────────────────────
    echo "Datei-Listen:\n";
    $cantorFiles = appServiceFiles($pdo, $cantorRow, false);
    check('Kantor bekommt sein Paket', ['service:' . $cantorScoreId], array_column($cantorFiles, 'fileKey'));

    $singerFiles = appServiceFiles($pdo, $singerRow, false);
    $singerKeys = array_column($singerFiles, 'fileKey');
    check('Chor bekommt Chor-Paket', true, in_array('service:' . $choirScoreId, $singerKeys, true));
    check('Chor bekommt Chorsatz des ChoirPiece', true,
        in_array('work:' . $workId . ':Chorsatz - App-Test Anthem.pdf', $singerKeys, true));
    check('Chor bekommt KEIN Kantor-Paket', false, in_array('service:' . $cantorScoreId, $singerKeys, true));

    // ── Scope: Download (A4) ─────────────────────────────────
    echo "Download-Scope:\n";
    check('Kantor darf eigenes Paket', true, appUserMayDownloadServiceScore($pdo, $cantor, $cantorScoreId) !== null);
    check('Kantor darf FREMDES Paket NICHT (403)', null, appUserMayDownloadServiceScore($pdo, $cantor, $foreignScoreId));
    check('Chor darf Chor-Paket', true, appUserMayDownloadServiceScore($pdo, $singer, $choirScoreId) !== null);
    check('Chor darf Kantor-Paket NICHT', null, appUserMayDownloadServiceScore($pdo, $singer, $cantorScoreId));
    check('Fremder darf nichts', null, appUserMayDownloadServiceScore($pdo, $stranger, $cantorScoreId));
    check('Admin darf alles', true, appUserMayDownloadServiceScore($pdo, $admin, $foreignScoreId) !== null);

    check('Chor darf Chorsatz-Work', true, appUserMayDownloadWorkFile($pdo, $singer, $workId));
    check('Kantor darf Chorsatz-Work NICHT', false, appUserMayDownloadWorkFile($pdo, $cantor, $workId));
    check('Fremder darf Chorsatz-Work NICHT', false, appUserMayDownloadWorkFile($pdo, $stranger, $workId));
    check('Admin darf jedes Work', true, appUserMayDownloadWorkFile($pdo, $admin, $workId));

    // ── Annotations-Roundtrip (A5) ───────────────────────────
    echo "Annotations:\n";
    $drawing = random_bytes(256);
    $fileKey = 'service:' . $cantorScoreId;
    $mod1 = appAnnotationUpsert($pdo, $cantorId, $fileKey, 1, $drawing);
    check('Upsert liefert ISO-Zeitstempel', 1, preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/', $mod1));

    $got = appAnnotationsGet($pdo, $cantorId, $fileKey);
    check('GET liefert 1 Seite', 1, count($got['pages']));
    check('Drawing-Roundtrip binär identisch', base64_encode($drawing), $got['pages'][0]['drawing']);

    $drawing2 = random_bytes(128);
    appAnnotationUpsert($pdo, $cantorId, $fileKey, 1, $drawing2);  // Update gleiche Seite
    appAnnotationUpsert($pdo, $cantorId, $fileKey, 2, $drawing);   // neue Seite
    $got = appAnnotationsGet($pdo, $cantorId, $fileKey);
    check('Upsert überschreibt statt dupliziert', 2, count($got['pages']));
    check('Seite 1 hat neuen Stand', base64_encode($drawing2), $got['pages'][0]['drawing']);

    check('Fremder User sieht KEINE fremden Annotations', 0, count(appAnnotationsGet($pdo, $singerId, $fileKey)['pages']));

    // ── ServiceScores-Upsert (A1) ────────────────────────────
    echo "ServiceScores-Persist:\n";
    $pdfData = '%PDF-1.4 app-test';
    $sid1 = appPersistServiceScore($pdo, $cantorDienstId, 'Roundtrip Package.pdf', $pdfData, 'cantor', 'test');
    $sid2 = appPersistServiceScore($pdo, $cantorDienstId, 'Roundtrip Package.pdf', $pdfData . '2', 'cantor', 'test');
    check('Gleicher Titel überschreibt (Upsert)', $sid1, $sid2);
    $st = $pdo->prepare("SELECT FileSize FROM ServiceScores WHERE id=?");
    $st->execute([$sid1]);
    check('FileSize aktualisiert', strlen($pdfData) + 1, (int)$st->fetchColumn());
    // Datei aufräumen (liegt außerhalb der Transaktion)
    @unlink(APP_SERVICE_SCORES_DIR . '/' . $cantorDienstId . '/Roundtrip Package.pdf');
    @rmdir(APP_SERVICE_SCORES_DIR . '/' . $cantorDienstId);

    // Config-Fenster deterministisch weit öffnen (rollt mit der Transaktion zurück),
    // damit das Dashboard die +2/+3-Tage-Fixtures unabhängig vom echten
    // availability_end sehen.
    $pdo->prepare("UPDATE AppConfig SET Value = ? WHERE `Key` = 'availability_start'")
        ->execute([date('Y-m-d', strtotime('-1 day'))]);
    $pdo->prepare("UPDATE AppConfig SET Value = '9999-12-31' WHERE `Key` = 'availability_end'")->execute();

    // ── Dashboard (A8) ───────────────────────────────────────
    echo "Dashboard:\n";
    $dashCantor = appDashboardSummary($pdo, $cantor);
    check('Dashboard zählt Kantor-Dienst', true, $dashCantor['counts']['cantor'] >= 1);
    check('Dashboard enthält eigenen Kantor-Dienst', true,
        in_array($cantorDienstId, array_column($dashCantor['services'], 'id'), true));
    check('Dashboard-Karte hat serviceType + liturgicalColor', true,
        array_key_exists('serviceType', $dashCantor['services'][0]) &&
        array_key_exists('liturgicalColor', $dashCantor['services'][0]));
    $dashSinger = appDashboardSummary($pdo, $singer);
    check('Dashboard zählt Chor-Dienst', true, $dashSinger['counts']['choir'] >= 1);

    // ── Payments (A10) ───────────────────────────────────────
    echo "Payments:\n";
    $insUser->execute(['Pay', 'Leader', 'test-payleader@app-test.local', 0, 0, 0, '']);
    $payLeaderId = (int)$pdo->lastInsertId();
    $payLeader = $loadUser($payLeaderId);
    $pdo->prepare("INSERT INTO BudgetLines (Name, Active) VALUES ('Pay Leader', 1)")->execute();
    $subId = (int)$pdo->lastInsertId();
    $payMonth = date('Y-m');
    $payDate  = date('Y-m-01');
    $pdo->prepare("INSERT INTO BudgetItems (Beschreibung, Datum, Betrag, BudgetLineID, Paid) VALUES (?,?,?,?,0)")
        ->execute(["Payroll: Pay Leader — Service ($payDate)", $payDate, '70', $subId]);

    $payData = appPaymentsData($pdo, $payLeader, $payMonth, $payMonth);
    check('Payments-Scope = self', 'self', $payData['scope']);
    $mine = array_values(array_filter($payData['items'], fn($i) => $i['person'] === 'Pay Leader'));
    check('Eigene Payroll-Zeile sichtbar', 1, count($mine));
    check('Betrag korrekt geparst (70.0)', 70.0, $mine[0]['amount'] ?? null);
    check('Kind = service', 'service', $mine[0]['kind'] ?? null);

    $strangerPay = appPaymentsData($pdo, $cantor, $payMonth, $payMonth);
    check('Fremder sieht Pay-Leader-Zeile NICHT', 0,
        count(array_filter($strangerPay['items'], fn($i) => $i['person'] === 'Pay Leader')));

    $adminPay = appPaymentsData($pdo, $admin, $payMonth, $payMonth);
    check('Admin-Scope = admin', 'admin', $adminPay['scope']);
    check('Admin sieht Pay-Leader-Zeile', true,
        count(array_filter($adminPay['items'], fn($i) => $i['person'] === 'Pay Leader')) >= 1);

    // ── Absences (A12) ───────────────────────────────────────
    echo "Absences:\n";
    $absElig = array_column(appAbsenceEligibleDienste($pdo, $singer), 'id');
    check('Chor-Dienst ist absence-fähig', true, in_array($choirDienstId, $absElig, true));
    check('Kantor-Dienst NICHT absence-fähig', false, in_array($cantorDienstId, $absElig, true));
    check('Fremder (kein Chor) hat keine absence-fähigen Dienste', [],
        array_column(appAbsenceEligibleDienste($pdo, $stranger), 'id'));

    $absC = appAbsenceCreate($pdo, $singer, $choirDienstId, 'Vacation');
    check('Antrag angelegt (pending)', 'pending', $absC['status'] ?? null);
    $absId = (int)$absC['id'];
    $absRow = current(array_filter(appAbsenceList($pdo, $singer), fn($r) => (int)$r['id'] === $choirDienstId));
    check('Status in Liste = pending', 'pending', $absRow['absenceStatus']);
    check('absenceId in Liste = Antrags-ID (für Cancel)', $absId, $absRow['absenceId']);

    $absC2 = appAbsenceCreate($pdo, $singer, $choirDienstId, 'again');
    check('Zweiter Antrag idempotent', true, ($absC2['existing'] ?? false) === true && (int)$absC2['id'] === $absId);

    $absStranger = appAbsenceCreate($pdo, $stranger, $choirDienstId, 'x');
    check('Fremder darf keinen Antrag (NOT_ELIGIBLE)', 'NOT_ELIGIBLE', $absStranger['code'] ?? null);

    check('Antrag in Pending-Liste', 1,
        count(array_filter(appAbsencePending($pdo), fn($p) => $p['id'] === $absId)));

    check('User storniert eigenen pending', true, appAbsenceCancel($pdo, $singer, $absId));
    $absRowC = current(array_filter(appAbsenceList($pdo, $singer), fn($r) => (int)$r['id'] === $choirDienstId));
    check('Nach Storno: Status null', null, $absRowC['absenceStatus']);

    $absId2 = (int)appAbsenceCreate($pdo, $singer, $choirDienstId, 'Vacation')['id'];
    check('Admin-Decide setzt approved', true, appAbsenceDecide($pdo, $absId2, 'approved'));
    $absRowA = current(array_filter(appAbsenceList($pdo, $singer), fn($r) => (int)$r['id'] === $choirDienstId));
    check('Status nach Approve = approved', 'approved', $absRowA['absenceStatus']);
    check('User kann approved NICHT stornieren', false, appAbsenceCancel($pdo, $singer, $absId2));
    check('Admin storniert jeden', true, appAbsenceCancel($pdo, $admin, $absId2));

    // ── Planned Songs (A0/my-scores) ─────────────────────────
    echo "Planned Songs:\n";
    $pdo->prepare("INSERT INTO Composer (FirstName, LastName) VALUES ('Amy','Beach')")->execute();
    $composerId = (int)$pdo->lastInsertId();
    $pdo->prepare("UPDATE Works SET ComposerID = ?, `Hymnal Number` = '123' WHERE id = ?")->execute([$composerId, $workId]);
    $planned = appPlannedSongsForDienste($pdo, appScopedServices($pdo, $singer));
    $cs = $planned[$choirDienstId] ?? [];
    $piece = current(array_filter($cs, fn($s) => $s['title'] === 'App-Test Anthem'));
    check('PlannedSong vorhanden (ChoirPiece1)', true, $piece !== false);
    check('Song-Slot = Piece 1', 'Piece 1', $piece['slot'] ?? null);
    check('Song-Composer aufgelöst', 'Amy Beach', $piece['composer'] ?? null);
    check('Song-HymnNumber aufgelöst', '123', $piece['hymnNumber'] ?? null);
    check('Song hat worksId', $workId, $piece['worksId'] ?? null);
    check('Song ist anklickbar (fileKey gesetzt)', true, !empty($piece['fileKey']));
    check('Song hat files-Array', true, is_array($piece['files'] ?? null) && count($piece['files']) >= 1);
    check('files[0] trägt fileType', true, in_array($piece['files'][0]['fileType'] ?? null, ['Octavo', 'Chorsatz'], true));
    // Hymne im Kantor-Dienst → Kantor darf die Datei öffnen (Programm-Scope, nicht nur ChoirPieces)
    $pdo->prepare("UPDATE Dienste SET Offertory = ? WHERE id = ?")->execute([$workId, $cantorDienstId]);
    check('Kantor darf Programm-Work seines Dienstes laden', true, appUserMayDownloadWorkFile($pdo, $cantor, $workId));
    $offSong = current(array_filter(appPlannedSongsForDienste($pdo, appScopedServices($pdo, $cantor))[$cantorDienstId] ?? [],
        fn($s) => $s['slot'] === 'Offertory'));
    check('Kantor-Dienst plannedSongs enthält Offertory', 'App-Test Anthem', $offSong['title'] ?? null);
    check('Fremder darf Programm-Work weiterhin NICHT laden', false, appUserMayDownloadWorkFile($pdo, $stranger, $workId));

    // ── Profile (A13) ────────────────────────────────────────
    echo "Profile:\n";
    check('Profil liefert Email', 'test-cantor@app-test.local', appProfileGet($pdo, $cantorId)['email']);
    $upd = appProfileUpdate($pdo, $cantorId, ['phone' => '+1 555 1234', 'geburtstag' => '1990-05-01', 'email' => 'hacker@evil.com']);
    check('Phone gespeichert', '+1 555 1234', $upd['phone']);
    check('Geburtstag gespeichert', '1990-05-01', $upd['geburtstag']);
    check('Email NICHT änderbar (read-only)', 'test-cantor@app-test.local', $upd['email']);
    check('Ungültiges Geburtstag ignoriert', '1990-05-01', appProfileUpdate($pdo, $cantorId, ['geburtstag' => 'not-a-date'])['geburtstag']);

    // ── Calendar URL (A13) ───────────────────────────────────
    echo "Calendar:\n";
    $url = appCalendarUrl($pdo, $cantorId, 'church.example.org');
    check('CalendarUrl webcal-Format + Token', 1,
        preg_match('#^webcal://church\.example\.org/api/calendar-feed\.php\?token=[a-f0-9]{32}$#', $url));
    check('CalendarToken stabil (kein Neugenerieren)', $url, appCalendarUrl($pdo, $cantorId, 'church.example.org'));

    // ── OLQA: Organisten, zusätzliche Musiker, gekoppelte Messen ──
    echo "Organist & musicians:\n";
    $insUser->execute(['Test', 'Organist', 'test-organist@app-test.local', 0, 0, 0, '']);
    $organistId = (int)$pdo->lastInsertId();
    $insUser->execute(['Test', 'Violinist', 'test-violin@app-test.local', 0, 0, 0, '']);
    $violinId = (int)$pdo->lastInsertId();
    $pdo->prepare("UPDATE Dienste SET OrganistID = ? WHERE id = ?")->execute([$organistId, $cantorDienstId]);
    $pdo->prepare("INSERT INTO ServiceMusicians (DiensteID, BenutzerID, Role) VALUES (?,?,'Violin')")->execute([$foreignDienstId, $violinId]);
    $insScore->execute([$cantorDienstId, 'organist', 'Organ Package', $cantorDienstId . '/Organ.pdf', 800]);
    $organScoreId = (int)$pdo->lastInsertId();
    $insScore->execute([$foreignDienstId, 'all', 'Everyone Package', $foreignDienstId . '/All.pdf', 300]);
    $allScoreId = (int)$pdo->lastInsertId();
    $organist = $loadUser($organistId);
    $violin   = $loadUser($violinId);
    $orgRows = array_values(array_filter(appScopedServices($pdo, $organist), fn($r) => in_array((int)$r['id'], $testIds, true)));
    check('Organist sieht seinen Dienst', [$cantorDienstId], $ids($orgRows));
    check('Organist-Rolle', 'organist', $orgRows[0]['_myRole'] ?? null);
    check('Organist sieht Orgel-Paket', ['Organ Package'], array_column(appServiceFiles($pdo, $orgRows[0], false), 'title'));
    check('Organist darf Orgel-Paket laden', true, appUserMayDownloadServiceScore($pdo, $organist, $organScoreId) !== null);
    check('Organist darf Kantor-Paket NICHT', null, appUserMayDownloadServiceScore($pdo, $organist, $cantorScoreId));
    check('Kantor darf Orgel-Paket NICHT', null, appUserMayDownloadServiceScore($pdo, $cantor, $organScoreId));
    $vRows = array_values(array_filter(appScopedServices($pdo, $violin), fn($r) => in_array((int)$r['id'], $testIds, true)));
    check('Musiker sieht seinen Dienst', [$foreignDienstId], $ids($vRows));
    check('Musiker-Rolle', 'musician', $vRows[0]['_myRole'] ?? null);
    check('Musiker sieht nur all-Paket', ['Everyone Package'], array_column(appServiceFiles($pdo, $vRows[0], false), 'title'));
    check('Musiker darf all-Paket laden', true, appUserMayDownloadServiceScore($pdo, $violin, $allScoreId) !== null);
    check('Musiker darf Kantor-Paket NICHT', null, appUserMayDownloadServiceScore($pdo, $violin, $foreignScoreId));
    check('Fremder darf all-Paket NICHT', null, appUserMayDownloadServiceScore($pdo, $stranger, $allScoreId));
    $card = appServiceCard($orgRows[0], appServiceTypeMetaMap($pdo));
    check('Karte trägt Organist-Namen', 'Test Organist', $card['organist']);
    check('Karte trägt Features', true, isset(((array)$card['features'])['hasCantor']));

    echo "Linked masses:\n";
    $mk = function (string $date, string $time, int $standalone = 0) use ($pdo): array {
        $pdo->prepare("INSERT INTO Dienste (Datum, Uhrzeit, Feast, Auswahl, Standalone) VALUES (?,?,'App-Test Linked',1,?)")->execute([$date, $time, $standalone]);
        $st = $pdo->prepare("SELECT * FROM Dienste WHERE id = ?");
        $st->execute([(int)$pdo->lastInsertId()]);
        return $st->fetch(PDO::FETCH_ASSOC);
    };
    $mainId = fn(array $d) => (int)(appLinkedMainMassRow($pdo, $d)['id'] ?? 0);
    // Wochenende 2031-03-01 (Sa) / 03-02 (So): French Mass Sa 16:00 standalone, Vigil 17:00
    $french = $mk('2031-03-01', '16:00:00', 1);
    $vigil  = $mk('2031-03-01', '17:00:00');
    $sun10  = $mk('2031-03-02', '10:15:00');
    check('Vigil ist Master (nicht gekoppelt)', 0, $mainId($vigil));
    check('Sonntag erbt von der Vigil, nicht von der Standalone-Messe', (int)$vigil['id'], $mainId($sun10));
    check('Standalone-Messe erbt nichts', 0, $mainId($french));
    // Aschermittwoch 2030-03-06: 07:00 erbt von 19:30
    $ash7  = $mk('2030-03-06', '07:00:00');
    $ash19 = $mk('2030-03-06', '19:30:00');
    check('Aschermittwoch 07:00 erbt von 19:30', (int)$ash19['id'], $mainId($ash7));
    check('Aschermittwoch 19:30 ist Hauptmesse', 0, $mainId($ash19));
    // Weihnachten 2030: 24.12. 16:00 + 25.12. 10:00 erben von 25.12. 00:00
    $x16 = $mk('2030-12-24', '16:00:00');
    $x00 = $mk('2030-12-25', '00:00:00');
    $x10 = $mk('2030-12-25', '10:00:00');
    check('Heiligabend 16:00 erbt von 00:00', (int)$x00['id'], $mainId($x16));
    check('25.12. 10:00 erbt von 00:00', (int)$x00['id'], $mainId($x10));
    check('25.12. 00:00 ist Hauptmesse', 0, $mainId($x00));

    echo "Todo lists:\n";
    $lr = appTodoListCreate($pdo, $cantor, ['title' => 'App-Test Meeting', 'kind' => 'meeting', 'sections' => ['A', 'B']]);
    $lid = $lr['list']['id'] ?? 0;
    check('Agenda angelegt mit Blöcken', ['A', 'B'], $lr['list']['sections'] ?? null);
    $tr = appTodoCreate($pdo, $cantor, ['text' => 'App-Test topic', 'listId' => $lid, 'section' => 'B', 'note' => 'n', 'assignedTo' => $singerId]);
    check('Aufgabe in Liste/Block', [$lid, 'B'], [$tr['todo']['listId'] ?? null, $tr['todo']['section'] ?? null]);
    check('Zuweisung mit Namen', 'Test Singer', $tr['todo']['assignedName'] ?? null);
    $tid = (int)($tr['todo']['id'] ?? 0);
    $sl = appTodosList($pdo, $singer);
    check('Zugewiesene sieht die Aufgabe', true, in_array($tid, array_column($sl['todos'], 'id'), true));
    check('Zugewiesene sieht die fremde Liste nicht', false, in_array($lid, array_column($sl['lists'], 'id'), true));
    check('Zugewiesene darf nur Status ändern', null, appTodoUpdate($pdo, $singer, $tid, ['text' => 'x']));
    check('Zugewiesene darf abhaken', 'done', appTodoUpdate($pdo, $singer, $tid, ['status' => 'done'])['todo']['status'] ?? null);
    check('Fremder darf Liste nicht ändern', null, appTodoListUpdate($pdo, $stranger, $lid, ['held' => true]));
    check('Besitzer setzt „Meeting held"', true, appTodoListUpdate($pdo, $cantor, $lid, ['held' => true])['list']['held'] ?? null);
    check('Liste löschen nimmt Aufgaben mit', true, appTodoListDelete($pdo, $cantor, $lid) && !appTodoLoadIfAllowed($pdo, $admin, $tid));

} catch (\Throwable $e) {
    $failures++;
    echo "  EXCEPTION: " . $e->getMessage() . "\n" . $e->getTraceAsString() . "\n";
} finally {
    $pdo->rollBack();
}

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
