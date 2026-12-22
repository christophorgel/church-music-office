<?php
/**
 * api/timesheets.php — Stundenzettel und Check Requests (Modul Timesheets).
 *
 * GET  ?action=bootstrap                 → Rolle, Codes, Zahlungswege, Rollen, (Admin) Einstellungen
 * GET  ?action=deadlines&from=&to=        → Payroll-Fristen im Zeitraum (Services)
 * GET  ?action=period&date=YYYY-MM-DD    → Zeitraum des Tages + Nachbarn
 * GET  ?action=overview&periodId=        → Admin: alle Zettel des Zeitraums (füllt vorher automatisch aus)
 * GET  ?action=mine&periodId=            → eigene Zettel des Zeitraums (füllt den eigenen vorher aus)
 * GET  ?action=sheet&id=                 → ein Zettel mit Zeilen, Abweichungen, Summen
 * GET  ?action=people                    → Admin: Personen mit Zahlungsweg-Profil
 * GET  ?action=signature                 → eigene hinterlegte Unterschrift
 * GET  ?action=settings                  → Admin: Einstellungen + Codes
 * GET  ?action=export&periodId=          → Admin: alle Zettel des Zeitraums inkl. Unterschriften (PDF-Export)
 * POST {action: line_save|line_delete|line_restore|line_revert|sheet_create|submit|withdraw|return|approve|
 *               unapprove|profile_save|signature_save|signature_delete|settings_save|codes_save|
 *               period_close|period_reopen|period_send, …}
 *
 * Ensemble & fees (Migration 201, api/ensemble-lib.php, nur oberster Admin):
 * GET  ?action=ensemble&serviceId=       → Plätze, Auswahl (mit letzter Gage), Vorlagen
 * POST {action: ensemble_save {serviceId, seats}|ensemble_template_save {name, roles}|ensemble_template_delete {name}|
 *               ensemble_new_person {first, last, email, phone, address, instrument}|ensemble_w9_mark {userId, onFile}}
 * GET  ?action=ensemble_w9&userId=      → {w9} (Benutzer.W9OnFile)
 *
 * Direkter db-proxy-Zugriff auf die Tabellen ist per table-acl Admin-only. Logik: timesheets-lib.php.
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
require_once __DIR__ . '/csrf-helper.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/timesheets-lib.php';
require_once __DIR__ . '/ensemble-lib.php';
require_once __DIR__ . '/rehearsal-folders-lib.php';

$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'POST') CsrfHelper::validateRequest(true);

$user    = $_SESSION['user'];
$userId  = (int)($user['id'] ?? 0);
$perms   = $user['permissions'] ?? [];
// Timesheets (Übersicht, fremde Zettel, Genehmigen, Zahlungswege, Einstellungen) darf nur der oberste
// Admin (Admin ohne Ausnahmen, tsIsPayrollAdmin); alle anderen sehen nur ihren eigenen Zettel.
// Die Dienst-Funktionen dieser API (Anwesenheit, Zusatzmusiker, Chorleitung) bleiben für alle Admins.
$isServiceAdmin = !empty($perms['Admin']);
$isAdmin = tsIsPayrollAdmin($userId, $isServiceAdmin);
$login   = (string)($user['email'] ?? $user['benutzername'] ?? "user#$userId");
session_write_close();   // Mail-/PDF-Versand kann dauern

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

function tsOut(array $data): never {
    echo json_encode(['success' => true] + $data, JSON_UNESCAPED_UNICODE);
    exit;
}

/** Anwesenheitsdaten + (oberster Admin) Besetzung/Gagen fürs Fenster „Ensemble & fees". */
function tsAttOut(PDO $pdo, array $data, bool $isAdmin): never {
    // Tabs im Anwesenheitsfenster (20.10.2026): Singers / Instrumentalists. Ensemble-Mitglied mit Instrument als Rolle →
    // Instrumentalist; Zusatzmusiker: Bereich des Platzes (Ensemble & fees), sonst aus Rolle/Stimme geraten.
    require_once __DIR__ . '/instruments-lib.php';
    foreach ($data['people'] ?? [] as $i => $p) $data['people'][$i]['section'] = instrumentsFromText((string)($p['role'] ?? '')) ? 'instrumental' : 'vocal';
    if (!empty($data['extras'])) {
        $ids = array_map('intval', array_column($data['extras'], 'id'));
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $q = $pdo->prepare("SELECT id, VoiceID, Instruments FROM Benutzer WHERE id IN ($ph)");
        $q->execute($ids);
        $info = [];
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $info[(int)$r['id']] = $r;
        $q = $pdo->prepare("SELECT BenutzerID, Section FROM EnsembleSeats WHERE DiensteID = ? AND BenutzerID IS NOT NULL");
        $q->execute([(int)$data['serviceId']]);
        $seatSec = $q->fetchAll(PDO::FETCH_KEY_PAIR);
        foreach ($data['extras'] as $i => $x) {
            $b = $info[(int)$x['id']] ?? [];
            $data['extras'][$i]['section'] = $seatSec[$x['id']] ?? ensGuessSection((string)$x['role'], isset($b['VoiceID']) ? (int)$b['VoiceID'] : null, (string)($b['Instruments'] ?? ''));
        }
    }
    // Besetzung: oberster Admin; Gruppenleiter (ChoirStaff director) bei Diensten seiner Gruppen — ohne Gagen (seit 25.10.2026)
    $leader = !$isAdmin && tsLeaderLeadsService($pdo, (int)($GLOBALS['userId'] ?? 0), (int)$data['serviceId']);
    if (($isAdmin || $leader) && !empty($data['withExtras'])) {
        $sum = ensSummary($pdo, (int)$data['serviceId']);
        if ($leader) { $sum['total'] = 0; $sum['fees'] = (object)[]; }
        $data += ['canEnsemble' => true, 'ensembleLeader' => $leader, 'ensemble' => $sum];
    }
    tsOut($data);
}

/** Gast-Mappen-Todo der Probe nachziehen (api/rehearsal-folders-lib.php) — darf das Speichern nie stören */
function rfAfterMusicians(PDO $pdo, int $serviceId): void {
    if ($serviceId <= 0) return;
    try { rfSync($pdo, $serviceId); } catch (\Throwable $e) { error_log('[rehearsal-folders] ' . $e->getMessage()); }
}

function tsNeedAdmin(bool $isAdmin): void {
    if (!$isAdmin) tsFail('Only the music director can do this.', 403);
}

try {
    $cfg = tsConfig($pdo);
    // Chorleitung (nur Namen) sieht jeder im Choirs-Modul — vor der Timesheets-Sperre
    if ($method === 'GET' && ($_GET['action'] ?? '') === 'choir_leaders') tsOut(['leaders' => tsChoirLeaders($pdo)]);
    // Payroll-Fristen („Timesheets due") in Services — seit 06.10.2026 nur für den Music Director
    // (AppConfig contact_music_director; ist keiner eingetragen, für Admins). Vor der Timesheets-Sperre.
    if ($method === 'GET' && ($_GET['action'] ?? '') === 'deadlines') {
        require_once __DIR__ . '/check-request-lib.php';
        $mdId = crMusicDirectorId($pdo);
        if ($mdId > 0 ? (int)$userId !== $mdId : !$isAdmin) tsOut(['deadlines' => []]);
        $from = tsValidDate((string)($_GET['from'] ?? '')) ?? tsAddDays(tsToday(), -60);
        $to   = tsValidDate((string)($_GET['to'] ?? '')) ?? tsAddDays(tsToday(), 400);
        if ($to < $from || tsDaysBetween($from, $to) > 1500) tsFail('Invalid range.');
        tsOut(['deadlines' => tsDeadlinesBetween($pdo, $cfg, $from, $to)]);
    }
    $reqAction = (string)($_GET['action'] ?? '');
    if ($method === 'POST' && $reqAction === '') $reqAction = (string)((json_decode(file_get_contents('php://input'), true) ?: [])['action'] ?? '');
    $serviceAction = in_array($reqAction, TS_SERVICE_ACTIONS, true);
    // Zahlungsprofil für Gruppenleiter (eingeschränkt, siehe tsLeaderProfile) — vor der Timesheets-Sperre
    if (!$isAdmin && $reqAction === 'profile' && $method === 'GET') {
        $lp = tsLeaderProfile($pdo, $userId, (int)($_GET['userId'] ?? 0));
        tsOut($lp ?? ['scope' => 'none']);
    }
    if (!$isAdmin && $reqAction === 'profile_save' && $method === 'POST') {
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        tsOut(tsLeaderSaveProfile($pdo, $userId, (int)($in['userId'] ?? 0), (array)($in['profile'] ?? []), $login));
    }
    if (!$isAdmin && !($serviceAction && $isServiceAdmin) && !tsUserSeesTimesheets($pdo, $userId, false)) tsFail('Timesheets are not available for you.', 403);

    if ($method === 'GET') {
        $action = (string)($_GET['action'] ?? '');
        switch ($action) {
            case 'coordinators':
                // Auswahl „Coordinator" in Services (seit 04.11.2026): wer einen Satz für Event coordination hat
                $ids = [];
                foreach (tsRatesAll($pdo, true) as $cuid => $r) if ((float)($r['Event'] ?? 0) > 0) $ids[] = (int)$cuid;
                $list = [];
                if ($ids) {
                    foreach ($pdo->query("SELECT id, Vorname, Nachname FROM Benutzer WHERE Aktiv = 1 AND id IN (" . implode(',', $ids) . ") ORDER BY Vorname, Nachname")->fetchAll(PDO::FETCH_ASSOC) as $b)
                        $list[] = ['id' => (string)$b['id'], 'name' => trim($b['Vorname'] . ' ' . $b['Nachname'])];
                }
                tsOut(['coordinators' => $list]);
            case 'bootstrap':
                $me = tsProfile($pdo, $userId) ?? [];
                tsOut([
                    'isAdmin' => $isAdmin,
                    'userId'  => $userId,
                    'enabled' => $cfg['enabled'],
                    'today'   => tsToday(),
                    // per persönlichem Link angemeldet: gleich den Zeitraum des Links öffnen (auch nach dessen Ende)
                    'startDate' => !empty($_SESSION['scope']) ? ($_SESSION['ts_link_period'] ?? null) : null,
                    'codes'   => array_values(tsCodesFor($pdo, $isAdmin ? null : $userId)),   // persönliche Codes nur dem Besitzer
                    'methods' => TS_METHODS,
                    'roles'   => TS_ROLES,
                    'me'      => ['payMethod' => $me['PayMethod'] ?? null, 'name' => tsPersonName($me)],
                    'hasSignature' => (bool)tsGetSignature($pdo, $userId),
                    'config'  => $isAdmin ? $cfg : null,
                ]);
            case 'period':
                $day = tsValidDate((string)($_GET['date'] ?? '')) ?? tsToday();
                tsOut(tsPeriodView($pdo, $cfg, tsPeriodFor($pdo, $cfg, $day)));
            case 'overview': {
                tsNeedAdmin($isAdmin);
                $period = tsPeriodById($pdo, (int)($_GET['periodId'] ?? 0)) ?? tsFail('Pay period not found.', 404);
                tsEnsurePeriod($pdo, $cfg, $period);
                $sheets = tsPeriodSheets($pdo, (int)$period['id']);
                // Nur wer in diesem Zeitraum wirklich etwas hat (Einträge) oder schon unterschrieben/eingereicht hat.
                // Ausnahme: AppConfig timesheets_always_show (BenutzerIDs, z. B. der Office Assistant, der nachträgt).
                $always = tsAlwaysShow($pdo);
                $sheets = array_values(array_filter($sheets, fn($s) => $s['counts']['lines'] > 0 || $s['Status'] !== 'draft' || in_array((int)$s['BenutzerID'], $always, true)));
                // Personen mit Zahlungsweg ohne Zettel in diesem Zeitraum (zum Anlegen von Hand)
                $have = array_flip(array_map(fn($s) => $s['BenutzerID'] . '|' . $s['Kind'], $sheets));
                $without = [];
                foreach (tsProfilesWithMethod($pdo) as $p) {
                    if (!tsMethodActiveIn($p, $period['StartDate'], $period['EndDate'])) continue;
                    if (isset($have[$p['BenutzerID'] . '|' . tsKindFor($p['PayMethod'])])) continue;
                    $without[] = ['BenutzerID' => (int)$p['BenutzerID'], 'name' => tsPersonName($p), 'PayMethod' => $p['PayMethod']];
                }
                tsOut(tsPeriodView($pdo, $cfg, tsPeriodById($pdo, (int)$period['id'])) + ['sheets' => $sheets, 'without' => $without,
                      'noProfile' => tsParticipantsWithoutProfile($pdo, $period['StartDate'], $period['EndDate']),
                      'openAttendance' => tsOpenAttendance($pdo, $period['StartDate'], $period['EndDate'])]);
            }
            case 'attendance':
                tsNeedAdmin($isServiceAdmin);
                tsAttOut($pdo, tsAttendanceFor($pdo, (int)($_GET['serviceId'] ?? 0)), $isAdmin);
            case 'ensemble': {
                $sid = (int)($_GET['serviceId'] ?? 0);
                $leader = !$isAdmin && tsLeaderLeadsService($pdo, $userId, $sid);
                tsNeedAdmin($isAdmin || $leader);
                tsOut(ensData($pdo, $sid, $login, $leader));
            }
            case 'ensemble_w9': {   // W-9-Haken einer Person (Fenster aus dem Anwesenheitsfenster, 20.12.2026)
                tsNeedAdmin($isAdmin);
                $st = $pdo->prepare("SELECT W9OnFile FROM Benutzer WHERE id = ?");
                $st->execute([(int)($_GET['userId'] ?? 0)]);
                $v = $st->fetchColumn();
                if ($v === false) tsFail('Person not found');
                tsOut(['w9' => (bool)$v]);
            }
            case 'ensemble_print':   // Druckliste Gastsänger/Musiker mit Zahlweg + W-9 (18.11.2026), nur Payroll-Admin
                tsNeedAdmin($isAdmin);
                tsOut(['rows' => ensPrintRows($pdo, (int)($_GET['serviceId'] ?? 0))]);
            case 'musicians_range':
                tsNeedAdmin($isServiceAdmin);
                tsOut(['musicians' => (object)tsMusiciansRange($pdo, (string)($_GET['start'] ?? ''), (string)($_GET['end'] ?? ''))]);
            case 'mine': {
                $period = tsPeriodById($pdo, (int)($_GET['periodId'] ?? 0)) ?? tsFail('Pay period not found.', 404);
                tsEnsurePeriod($pdo, $cfg, $period, $userId);
                $sheets = tsPeriodSheets($pdo, (int)$period['id'], $userId);
                $me = tsProfile($pdo, $userId) ?? [];
                $canStart = !$sheets && tsKindFor($me['PayMethod'] ?? null) === 'timesheet'
                    && tsMethodActiveIn($me, $period['StartDate'], $period['EndDate']) && $period['Status'] === 'open';
                // Letzte eigene Zettel (Verlauf)
                $h = $pdo->prepare("SELECT t.id, t.Status, t.Kind, p.StartDate, p.EndDate, p.id AS PeriodID FROM Timesheets t JOIN PayPeriods p ON p.id = t.PeriodID
                                    WHERE t.BenutzerID = ? ORDER BY p.StartDate DESC LIMIT 12");
                $h->execute([$userId]);
                tsOut(tsPeriodView($pdo, $cfg, tsPeriodById($pdo, (int)$period['id'])) + ['sheets' => $sheets, 'canStart' => $canStart, 'history' => $h->fetchAll(PDO::FETCH_ASSOC)]);
            }
            case 'sheet':
                $full = tsSheetFull($pdo, (int)($_GET['id'] ?? 0), $userId, $isAdmin);
                // Unterschriftsbilder nur zeigen, wenn noch gültig
                if (!$full['sheet']['employeeSignatureValid']) $full['sheet']['EmployeeSignature'] = null;
                if (!$full['sheet']['supervisorSignatureValid']) $full['sheet']['SupervisorSignature'] = null;
                tsOut($full + ['codes' => array_values(tsCodesFor($pdo, (int)$full['sheet']['BenutzerID']))]);
            case 'employment': {   // Substitute Pool (16.11.2026): wer bei OLQA bzw. woanders angestellt ist — nur Zahlweg + Arbeitgeber
                tsNeedAdmin($isAdmin);
                tsOut(['employment' => $pdo->query("SELECT BenutzerID, PayMethod, Employer FROM PayrollProfiles WHERE PayMethod LIKE '%\\_olqa' OR PayMethod LIKE '%\\_elsewhere'")->fetchAll(PDO::FETCH_ASSOC)]);
            }
            case 'people': {
                tsNeedAdmin($isAdmin);
                $rows = $pdo->query("SELECT p.*, " . TS_PERSON_COLS . " FROM Benutzer b LEFT JOIN PayrollProfiles p ON p.BenutzerID = b.id
                                     WHERE b.Aktiv = 1 OR p.PayMethod IS NOT NULL ORDER BY b.Nachname, b.Vorname")->fetchAll(PDO::FETCH_ASSOC);
                $staff = [];
                foreach (tsChoirStaffFor($pdo) as $cs) $staff[(int)$cs['BenutzerID']][] = $cs;
                $own = [];   // persönliche Codes je Person (Übersicht „Personal rates / codes“)
                foreach (tsCodes($pdo) as $c) if (!empty($c['BenutzerID']) && (int)$c['Active']) $own[(int)$c['BenutzerID']][] = $c;
                foreach ($rows as &$r) {
                    $r['RoleCodes'] = tsJson((string)($r['RoleCodes'] ?? ''), []);
                    $r['ChoirStaff'] = $staff[(int)$r['BenutzerID']] ?? [];
                    $r['Rates'] = tsRatesAll($pdo)[(int)$r['BenutzerID']] ?? [];   // persönliche Sätze je Code
                    $r['PersonalCodes'] = $own[(int)$r['BenutzerID']] ?? [];
                }
                unset($r);
                $choirs = $pdo->query("SELECT id, Name FROM Choirs ORDER BY Name")->fetchAll(PDO::FETCH_ASSOC);
                tsOut(['people' => $rows, 'choirs' => $choirs, 'choirFunctions' => TS_CHOIR_FUNCTIONS, 'codes' => array_values(tsCodes($pdo))]);
            }
            case 'profile': {
                // Zahlungsprofil EINER Person fürs Benutzerformular (Reiter „Payment") samt Auswahllisten
                tsNeedAdmin($isAdmin);
                $uid = (int)($_GET['userId'] ?? 0);
                $st = $pdo->prepare("SELECT * FROM PayrollProfiles WHERE BenutzerID = ?");
                $st->execute([$uid]);
                $prof = $st->fetch(PDO::FETCH_ASSOC) ?: ['BenutzerID' => $uid];
                $prof['RoleCodes'] = tsJson((string)($prof['RoleCodes'] ?? ''), []);
                $prof['ChoirStaff'] = tsChoirStaffFor($pdo, $uid);
                $prof['Rates'] = tsRatesAll($pdo)[$uid] ?? [];   // persönliche Sätze je Code (leer = Standardsatz)
                // Bezahlung je Gruppe (ChoirMembers.PayRole) — seit 30.09.2026 hier statt in der Chor-Liste
                $gp = $pdo->prepare("SELECT m.id, m.PayRole, c.Name AS ChoirName FROM ChoirMembers m JOIN Choirs c ON c.id = m.ChoirID
                                      WHERE m.BenutzerID = ? AND COALESCE(m.Active, 1) = 1 ORDER BY c.Name");
                $gp->execute([$uid]);
                $prof['GroupPay'] = $gp->fetchAll(PDO::FETCH_ASSOC);
                tsOut(['profile' => $prof, 'codes' => array_values(tsCodesFor($pdo, $uid)), 'methods' => TS_METHODS, 'roles' => TS_ROLES,
                       'defaultCodes' => $cfg['defaultCodes'], 'choirFunctions' => TS_CHOIR_FUNCTIONS]);
            }
            case 'choir_staff': {
                tsNeedAdmin($isServiceAdmin);
                $st = $pdo->prepare("SELECT * FROM ChoirStaff WHERE ChoirID = ? ORDER BY id");
                $st->execute([(int)($_GET['choirId'] ?? 0)]);
                tsOut(['staff' => $st->fetchAll(PDO::FETCH_ASSOC), 'codes' => array_values(tsCodes($pdo)), 'functions' => TS_CHOIR_FUNCTIONS]);
            }
            case 'signature':
                tsOut(['signature' => tsGetSignature($pdo, $userId)]);
            case 'settings':
                tsNeedAdmin($isAdmin);
                tsOut(['config' => $cfg, 'codes' => array_values(tsCodes($pdo)), 'roles' => TS_ROLES,
                       'choirs' => $pdo->query("SELECT id, Name FROM Choirs ORDER BY Name")->fetchAll(PDO::FETCH_ASSOC),
                       // Personen mit Zahlungsweg — für „Only for“ bei persönlichen Codes
                       'people' => $pdo->query("SELECT b.id, b.Vorname, b.Nachname FROM Benutzer b JOIN PayrollProfiles p ON p.BenutzerID = b.id
                                                WHERE p.PayMethod IS NOT NULL AND p.PayMethod <> '' ORDER BY b.Nachname, b.Vorname")->fetchAll(PDO::FETCH_ASSOC),
                       'budgetKeys' => TS_BUDGET_KEYS,
                       // Budget-Unterkategorien (BudgetLines) und Kontenplan (BudgetAccounts) — seit 30.09.2026
                       'accounts' => $pdo->query("SELECT Code, Name FROM BudgetAccounts WHERE Active = 1 AND IsGroup = 0 ORDER BY Sort, Code")->fetchAll(PDO::FETCH_ASSOC),
                       'budgetSubs' => $pdo->query("SELECT l.id, l.Name AS name, a.name AS cat FROM BudgetLines l LEFT JOIN BudgetAreas a ON a.id = l.AreaID WHERE l.Active = 1
                                                    ORDER BY a.sequence, a.name, l.Sort, l.Name")->fetchAll(PDO::FETCH_ASSOC)]);
            case 'export': {
                tsNeedAdmin($isAdmin);
                $period = tsPeriodById($pdo, (int)($_GET['periodId'] ?? 0)) ?? tsFail('Pay period not found.', 404);
                $sets = tsPeriodExportSets($pdo, $period);
                $fullOf = function (int $id, ?string $tag = null) use ($pdo, $userId) {
                    $full = tsSheetFull($pdo, $id, $userId, true);
                    if (!$full['sheet']['employeeSignatureValid']) $full['sheet']['EmployeeSignature'] = null;
                    if (!$full['sheet']['supervisorSignatureValid']) $full['sheet']['SupervisorSignature'] = null;
                    if ($tag) $full['early'] = $tag;
                    return $full;
                };
                $out = array_map(fn($id) => $fullOf($id), $sets['own']);
                // Vorab mitgeschickte Check Requests späterer Zeiträume gehören zu diesem Paket
                foreach ($sets['sentHere'] as $id) $out[] = $fullOf($id, 'sent');
                $early = array_map(fn($id) => $fullOf($id, 'candidate'), $sets['early']);
                $extraUsers = array_map(fn($f) => (int)$f['sheet']['BenutzerID'], array_merge(array_filter($out, fn($f) => !empty($f['early'])), $early));
                $people = [];
                foreach (tsProfilesWithMethod($pdo) as $p) {
                    if (!tsMethodActiveIn($p, $period['StartDate'], $period['EndDate']) && !in_array((int)$p['BenutzerID'], $extraUsers, true)) continue;
                    $people[] = ['BenutzerID' => (int)$p['BenutzerID'], 'name' => tsLegalName($p), 'PayMethod' => $p['PayMethod'],
                                 'Employer' => $p['Employer'], 'Email' => $p['Email'], 'Address' => $p['Address']];
                }
                tsOut(['period' => $period, 'sheets' => $out, 'early' => $early,
                       'sentElsewhere' => array_map(fn($s) => ['PersonName' => $s['PersonName'], 'Kind' => $s['Kind'], 'SentWithStart' => $s['SentWithStart'], 'SentWithEnd' => $s['SentWithEnd']], $sets['sentElsewhere']),
                       'people' => $people, 'codes' => array_values(tsCodes($pdo)), 'config' => $cfg,
                       'weddings' => tsPeriodWeddings($pdo, $period['StartDate'], $period['EndDate']),
                       'signoff' => $pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'automation_director_name' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: '',
                       'director' => $pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'music_director_name' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: '']);
            }
            default:
                tsFail('Unknown action.');
        }
    }

    if ($method !== 'POST') tsFail('Method not allowed.', 405);
    $in = json_decode(file_get_contents('php://input'), true);
    if (!is_array($in)) tsFail('Invalid JSON body.');
    $sheetId = (int)($in['sheetId'] ?? 0);
    $lineId = (int)($in['lineId'] ?? 0);

    switch ($in['action'] ?? '') {
        case 'line_save':
            tsOut(tsLineSave($pdo, $sheetId, $lineId ?: null, (array)($in['fields'] ?? []), $userId, $isAdmin, $login));
        case 'line_delete':
            tsOut(tsLineDelete($pdo, $sheetId, $lineId, $userId, $isAdmin, $login));
        case 'line_restore':
            tsOut(tsLineRestore($pdo, $sheetId, $lineId, $userId, $isAdmin, $login));
        case 'line_revert':
            tsNeedAdmin($isAdmin);
            tsOut(tsLineRevert($pdo, $sheetId, $lineId, $userId, $login));
        case 'sheet_create':
            tsOut(tsSheetCreate($pdo, $cfg, (int)($in['periodId'] ?? 0), (int)($in['userId'] ?? $userId), $userId, $isAdmin, $login));
        case 'submit':
            tsOut(tsSubmit($pdo, $cfg, $sheetId, $userId, $in['signature'] ?? null, $login));
        case 'withdraw':
            tsOut(tsWithdraw($pdo, $sheetId, $userId, $login));
        case 'send_link':   // persönlicher Link zum Timesheet (19.11.2026)
            tsNeedAdmin($isAdmin);
            tsOut(tsSendPersonalLink($pdo, $sheetId, in_array($in['mode'] ?? '', ['copy', 'text'], true) ? $in['mode'] : 'email', $userId, $login));
        case 'return':
            tsNeedAdmin($isAdmin);
            tsOut(tsReturn($pdo, $cfg, $sheetId, $userId, (string)($in['note'] ?? ''), $login));
        case 'approve':
            tsNeedAdmin($isAdmin);
            tsOut(tsApprove($pdo, $cfg, (array)($in['sheetIds'] ?? []), $userId, $in['signature'] ?? null, $login, true, !empty($in['unsigned'])));
        case 'unapprove':
            tsNeedAdmin($isAdmin);
            tsOut(tsUnapprove($pdo, $sheetId, $userId, $login));
        case 'profile_save':
            tsNeedAdmin($isAdmin);
            $p = tsSaveProfile($pdo, (int)($in['userId'] ?? 0), (array)($in['profile'] ?? []), $login);
            // Bezahlung je Gruppe: nur Mitgliedschaften DIESER Person, nur bekannte Werte
            if (isset($in['profile']['GroupPay']) && is_array($in['profile']['GroupPay'])) {
                $upd = $pdo->prepare("UPDATE ChoirMembers SET PayRole = ?, modified_at = NOW(), modified_by = ? WHERE id = ? AND BenutzerID = ?");
                foreach ($in['profile']['GroupPay'] as $mid => $role) {
                    $role = (string)$role;
                    if (!in_array($role, ['', 'cantor', 'ensemble', 'service_cantor'], true)) tsFail('Invalid group payment.');
                    $upd->execute([$role === '' ? null : $role, mb_substr($login, 0, 64), (int)$mid, (int)($in['userId'] ?? 0)]);
                }
            }
            $p['RoleCodes'] = tsJson((string)($p['RoleCodes'] ?? ''), []);
            $p['ChoirStaff'] = tsChoirStaffFor($pdo, (int)($in['userId'] ?? 0));
            tsOut(['profile' => $p]);
        case 'attendance_save':
            tsNeedAdmin($isServiceAdmin);
            $res = tsAttendanceSave($pdo, (int)($in['serviceId'] ?? 0), (array)($in['present'] ?? []), $login, (array)($in['subs'] ?? []), empty($in['draft']));
            rfAfterMusicians($pdo, (int)($in['serviceId'] ?? 0));
            tsAttOut($pdo, $res, $isAdmin);
        case 'musician_save':
            tsNeedAdmin($isServiceAdmin);
            $res = tsMusicianSave($pdo, (int)($in['serviceId'] ?? 0), (int)($in['userId'] ?? 0), (string)($in['role'] ?? ''), $login);
            rfAfterMusicians($pdo, (int)($in['serviceId'] ?? 0));
            tsAttOut($pdo, $res, $isAdmin);
        case 'musician_remove':
            tsNeedAdmin($isServiceAdmin);
            $res = tsMusicianRemove($pdo, (int)($in['serviceId'] ?? 0), (int)($in['userId'] ?? 0), $login);
            rfAfterMusicians($pdo, (int)($in['serviceId'] ?? 0));
            tsAttOut($pdo, $res, $isAdmin);
        case 'ensemble_save': {
            $sid = (int)($in['serviceId'] ?? 0);
            $leader = !$isAdmin && tsLeaderLeadsService($pdo, $userId, $sid);
            tsNeedAdmin($isAdmin || $leader);
            tsOut(ensSave($pdo, $sid, (array)($in['seats'] ?? []), $login, $leader));
        }
        case 'ensemble_template_save': {
            tsNeedAdmin($isAdmin);
            $name = mb_substr(trim((string)($in['name'] ?? '')), 0, 80);
            // roles: [{role, section}] (oder nur Namen — dann rät ensTemplates den Bereich)
            $roles = array_values(array_filter(array_map(fn($r) => is_array($r)
                ? ['role' => mb_substr(trim((string)($r['role'] ?? '')), 0, 60), 'section' => in_array($r['section'] ?? '', ENS_SECTIONS, true) ? $r['section'] : '']
                : ['role' => mb_substr(trim((string)$r), 0, 60), 'section' => ''], array_slice((array)($in['roles'] ?? []), 0, ENS_MAX_SEATS)), fn($r) => $r['role'] !== ''));
            if ($name === '' || !$roles) tsFail('Name and at least one seat are required.');
            $list = array_values(array_filter(ensTemplates($pdo), fn($t) => mb_strtolower($t['name']) !== mb_strtolower($name)));
            $list[] = ['name' => $name, 'roles' => array_map(fn($r) => $r['section'] === '' ? $r['role'] : $r, $roles)];
            tsOut(['templates' => ensSaveTemplates($pdo, $list)]);
        }
        case 'ensemble_template_delete':
            tsNeedAdmin($isAdmin);
            tsOut(['templates' => ensSaveTemplates($pdo, array_values(array_filter(ensTemplates($pdo), fn($t) => $t['name'] !== (string)($in['name'] ?? ''))))]);
        case 'ensemble_w9_mark': {   // „W-9 on file“ ohne Upload (z. B. Papierexemplar), 20.12.2026
            tsNeedAdmin($isAdmin);
            $st = $pdo->prepare("UPDATE Benutzer SET W9OnFile = ?, modified_at = NOW(), modified_by = ? WHERE id = ?");
            $st->execute([!empty($in['onFile']) ? 1 : 0, $login, (int)($in['userId'] ?? 0)]);
            tsOut(['ok' => true]);
        }
        case 'ensemble_new_person':
            tsNeedAdmin($isAdmin || tsLedGroups($pdo, $userId));
            tsOut(['person' => ensNewPerson($pdo, $in, $login)]);
        case 'choir_staff_save':
            tsNeedAdmin($isServiceAdmin);
            tsOut(['staff' => tsSaveChoirStaffForChoir($pdo, (int)($in['choirId'] ?? 0), (array)($in['rows'] ?? []), $login)]);
        case 'signature_save':
            tsOut(['signature' => tsSaveSignature($pdo, $userId, $in['image'] ?? null)]);
        case 'signature_delete':
            tsDeleteSignature($pdo, $userId);
            tsOut(['signature' => null]);
        case 'settings_save':
            tsNeedAdmin($isAdmin);
            tsOut(['config' => tsSaveConfig($pdo, (array)($in['config'] ?? []), $login)]);
        case 'codes_save':
            tsNeedAdmin($isAdmin);
            tsOut(['codes' => array_values(tsSaveCodes($pdo, (array)($in['codes'] ?? []), $login))]);
        case 'period_close':
            tsNeedAdmin($isAdmin);
            tsOut(['period' => tsPeriodClose($pdo, (int)($in['periodId'] ?? 0), $userId)]);
        case 'period_reopen':
            tsNeedAdmin($isAdmin);
            tsOut(['period' => tsPeriodReopen($pdo, (int)($in['periodId'] ?? 0), $userId)]);
        case 'period_send':
            tsNeedAdmin($isAdmin);
            tsOut(['period' => tsPeriodSend($pdo, $cfg, (int)($in['periodId'] ?? 0), (array)($in['files'] ?? []),
                                            (string)($in['to'] ?? ''), (string)($in['message'] ?? ''), $userId, $login, (string)($in['subject'] ?? ''), !empty($in['signature']), (array)($in['earlyIds'] ?? []))]);
        default:
            tsFail('Unknown action.');
    }
} catch (TimesheetError $e) {
    http_response_code($e->http);
    echo json_encode(['success' => false, 'error' => $e->getMessage()]);
} catch (Throwable $e) {
    tsLog('error: ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    http_response_code(500);
    echo json_encode(['success' => false, 'error' => 'Server error']);
}
