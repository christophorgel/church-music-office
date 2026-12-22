<?php
/**
 * api/timesheets-lib.php — Logik der Stundenzettel (Timesheets) und Check Requests je Abrechnungszeitraum.
 *
 * Zahlungsweg je Person (PayrollProfiles.PayMethod, wie die „Payroll names"-Liste der Buchhaltung):
 *   exempt_olqa / exempt_elsewhere       → Stundenzettel, NUR Extras (Hochzeiten, Beerdigungen)
 *   nonexempt_olqa / nonexempt_elsewhere → Stundenzettel mit allen Einsätzen (ADP; elsewhere: „OLQA is 207")
 *   ap                                   → Check Request (ein Formular je Person und Zeitraum)
 *
 * Ablauf: Entwurf wird aus den Diensten gefüllt (tsEnsurePeriod) → Mitarbeiter ändert und reicht
 * mit Unterschrift ein → Admin sieht die Abweichungen zum automatischen Stand (AutoValues), gibt
 * zurück oder genehmigt mit seiner Unterschrift → Paket an die Buchhaltung, Zeitraum geschlossen.
 *
 * Jede Unterschrift speichert einen Hash des Inhalts (tsContentHash). Ändert sich danach etwas,
 * fällt der Zettel zurück (Unterschrift verfällt) — nachträgliche Änderungen fallen immer auf.
 *
 * Satz pro Einsatz (RateType 'event'); Stunden werden trotzdem erfasst (Formular). Code „Hourly"
 * rechnet Stunden × persönlicher Satz. Getrennt vom Endpoint (timesheets.php), damit die Logik
 * ohne Session testbar ist (scripts/tests/test-timesheets.php).
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/rituals.php';

const TS_METHODS = [
    'exempt_olqa'         => ['label' => 'Exempt at OLQA',         'kind' => 'timesheet',     'extrasOnly' => true,  'group' => 'EXEMPT AT OLQA (Timesheet for EXTRAS)'],
    'exempt_elsewhere'    => ['label' => 'Exempt elsewhere',       'kind' => 'timesheet',     'extrasOnly' => true,  'group' => 'EXEMPT ELSEWHERE (Timesheet for EXTRAS)'],
    'nonexempt_olqa'      => ['label' => 'Non-exempt at OLQA',     'kind' => 'timesheet',     'extrasOnly' => false, 'group' => 'NON-EXEMPT AT OLQA (Timesheet & ADP)'],
    'nonexempt_elsewhere' => ['label' => 'Non-exempt elsewhere',   'kind' => 'timesheet',     'extrasOnly' => false, 'group' => 'NON-EXEMPT ELSEWHERE (Timesheet & ADP – OLQA is 207)'],
    'ap'                  => ['label' => 'Paid by AP (check request)', 'kind' => 'check_request', 'extrasOnly' => false, 'group' => 'PAID BY AP – CHECK REQUESTS'],
];

const TS_ROLES = [
    'section_leader'           => 'Section Leader',
    'section_leader_rehearsal' => 'Section Leader Rehearsal',
    'cantor'                   => 'Cantor',
    'organist'                 => 'Organist',
    'organist_rehearsal'       => 'Organist Rehearsal',
    'funeral'                  => 'Funeral',
    'wedding'                  => 'Wedding',
    'choir_director'           => 'Choir Director',
    'choir_assistant'          => 'Choir Assistant',
    'choir_accompanist'        => 'Choir Accompanist',
    'ensemble'                 => 'Ensemble Musician',
    'event_coordinator'        => 'Event Coordination',
    'sub_conductor'            => 'Substitute Conductor',
];

/** Bezahlung eines Ensemble-Mitglieds (ChoirMembers.PayRole) — leer = freiwillig. */
const TS_MEMBER_PAY_ROLES = ['cantor' => 'Paid – cantor rate', 'ensemble' => 'Paid – ensemble rate'];
/** Stamm-Kantor einer Gruppe: steht in der Anwesenheit; wer da ist (oder für ihn einspringt), wird beim
 *  Bestätigen als Kantor der Messe eingetragen und darüber bezahlt (Teil 1) — keine Ensemble-Zeile. */
const TS_SERVICE_CANTOR = 'service_cantor';
/** Dienst-Arten mit zusätzlichen Musikern (ServiceMusicians): Beerdigung, Hochzeit, Quinceañera und seit
 *  05.10.2026 auch Messen (1–4, z. B. zusätzliche Instrumente am Sonntag) und Chorproben (5). Bezahlt wird
 *  nur, wer ein Payroll-Profil hat — ohne Profil ist die Person ehrenamtlich (keine Zeile). */
const TS_EXTRA_MUSICIAN_TYPES = [1, 2, 3, 4, 5, 7, 8, 15];
/** Messen und Chorproben: zusätzliche Musiker → Ensemble-Zeile (Teil 2c). */
const TS_MASS_TYPES = [1, 2, 3, 4, 5];
/** Rollen mit eigenem Check-Request-Konto (Settings → Timesheets → Check requests); leer = Konto der Kategorie. */
const TS_AP_ROLE_KEYS = ['section_leader', 'section_leader_rehearsal', 'organist', 'organist_rehearsal', 'cantor'];
/** Aushilfe für einen Section Leader: ServiceAttendance.PayRole → Section-Leader-Zeile (Dienst/Probe). */
const TS_SL_SUB_ROLE = 'section_leader';

/** Funktionen in der Chorleitung (ChoirStaff.Function) → Rolle auf dem Zettel. */
const TS_CHOIR_FUNCTIONS = ['director' => 'Director', 'assistant' => 'Assistant', 'accompanist' => 'Accompanist'];

/** Rollen, die bei Exempt-Mitarbeitern auf den Zettel kommen (Extras). */
/** Dirigier-Vertretung (Dienste.SubConductorID, 22.11.2026) zählt als Extra — auch Exempt-Leute bekommen sie bezahlt. */
const TS_EXTRA_ROLES = ['funeral', 'wedding', 'event_coordinator', 'sub_conductor'];

/** Seit 04.11.2026 nur noch sechs Raten (Employee Database). Jede Rolle zahlt fest auf eine davon,
 *  der Satz ist der der Person (PayRates). Chorleitung kann über ChoirStaff.Code abweichen (Children Choir). */
const TS_ROLE_RATE = [
    'section_leader' => '1', 'section_leader_rehearsal' => '1',
    'cantor' => '3', 'organist' => '3', 'organist_rehearsal' => '3', 'ensemble' => '3',
    'choir_director' => '3', 'choir_assistant' => '3', 'choir_accompanist' => '3',
    'funeral' => '8', 'wedding' => '8',
    'event_coordinator' => 'Event',
    'sub_conductor' => '3',
];
/** Spalten der Employee Database, die die Sätze der Person SIND (Spalten-ID → PayCodes.Code). */
const TS_EDB_RATE_COLUMNS = ['admin' => 'Admin', 'funeral' => '8', 'sl' => '1', 'cantor' => '3', 'children' => 'Children Choir', 'cva7y4q' => 'Event'];

function tsRoleCode(string $role): string { return TS_ROLE_RATE[$role] ?? 'Default'; }

const TS_STATUS = ['draft', 'submitted', 'returned', 'approved'];

/** Kategorie der Standardzeiten / Konten je Rolle. */
const TS_ROLE_CATEGORY = [
    'event_coordinator' => 'service',
    'section_leader' => 'service', 'cantor' => 'service', 'organist' => 'service',
    'section_leader_rehearsal' => 'rehearsal', 'organist_rehearsal' => 'rehearsal',
    'funeral' => 'funeral', 'wedding' => 'wedding',
    'choir_director' => 'service', 'choir_assistant' => 'service', 'choir_accompanist' => 'service',   // Proben: 'rehearsal' (tsAutoLines)
    'ensemble' => 'service',
    'sub_conductor' => 'service',   // Proben: 'rehearsal' (tsAutoLines)
];

const TS_CONFIG_DEFAULTS = [
    'timesheets_enabled'          => '0',
    // Einzelne Personen schon vor dem Einschalten freigeben (Komma-Liste von Benutzer-IDs, 15.10.2026: Carrie Dike)
    'timesheets_early_users'      => '',
    'timesheets_period_mode'      => 'biweekly',
    'timesheets_period_anchor'    => '2026-09-13',
    'timesheets_deadline_days'    => '2',
    'timesheets_deadline_time'    => '12:00',   // Frist der Mitarbeiter (OLQA: Samstag 12 Uhr = letzter Periodentag)
    'timesheets_payroll_days'     => '2',       // Abgabe an Payroll (Music Director): Tage nach Periodenende (OLQA: Montag)
    'timesheets_payroll_time'     => '17:00',
    'timesheets_payday_days'      => '6',       // Zahltag: Tage nach Periodenende (OLQA: Freitag, laut Payroll-Plan 2026/27)
    'timesheets_accounting_email' => '',
    'timesheets_test_email'       => '',
    'timesheets_notify_ready'     => '0',
    'timesheets_notify_reminder'  => '0',
    'timesheets_notify_submitted' => '0',
    'timesheets_notify_decided'   => '0',
    'timesheets_default_codes'    => '{"section_leader":"1","section_leader_rehearsal":"1","cantor":"3","organist":"5","organist_rehearsal":"5","funeral":"8","wedding":"Wedding"}',
    'timesheets_standard_times'   => '{"service":{"before":30,"after":75},"rehearsal":{"before":0,"after":120},"funeral":{"before":30,"after":60},"wedding":{"before":30,"after":60}}',
    'timesheets_ap_accounts'      => '{"wedding":{"acct":"6408.01","cls":"Wedding"},"funeral":{"acct":"","cls":"Funeral"},"service":{"acct":"","cls":""},"rehearsal":{"acct":"","cls":""}}',
    'timesheets_sl_choirs'        => '',
    'timesheets_budget_map'       => '',
];

/** Budget-Zuordnung: Schlüssel → Bezeichnung (Settings). Werte: Unterkategorie-ID, '' (nicht buchen), '@choir', '@person'. */
const TS_BUDGET_KEYS = [
    'section_leader' => 'Section Leader (services)', 'section_leader_rehearsal' => 'Section Leader (rehearsals)',
    'cantor' => 'Cantor', 'organist' => 'Organist (services)', 'organist_rehearsal' => 'Organist (rehearsals)',
    'funeral' => 'Funerals', 'wedding' => 'Weddings', 'choir' => 'Choir leadership', 'other' => 'Other entries (added by hand)',
];

class TimesheetError extends RuntimeException {
    public int $http;
    public function __construct(string $msg, int $http = 400) { parent::__construct($msg); $this->http = $http; }
}

function tsFail(string $msg, int $http = 400): never { throw new TimesheetError($msg, $http); }

function tsLog(string $msg): void {
    @file_put_contents(__DIR__ . '/../logs/timesheets.log', church_log_stamp() . " $msg\n", FILE_APPEND);
}

// ============================================================
// HILFEN: Datum, Zeit, Zahlen
// ============================================================

function tsValidDate($d): ?string {
    if (!is_string($d) || $d === '') return null;
    $dt = DateTimeImmutable::createFromFormat('!Y-m-d', $d, new DateTimeZone('UTC'));
    return ($dt && $dt->format('Y-m-d') === $d) ? $d : null;
}

function tsAddDays(string $day, int $n): string {
    $dt = new DateTimeImmutable($day . ' 00:00:00', new DateTimeZone('UTC'));
    return $dt->modify(($n >= 0 ? '+' : '') . $n . ' days')->format('Y-m-d');
}

function tsDaysBetween(string $a, string $b): int {
    $da = church_parse_day($a); $db = church_parse_day($b);
    if (!$da || !$db) throw new InvalidArgumentException("Not a day: $a / $b");
    return (int)round(($db->getTimestamp() - $da->getTimestamp()) / 86400);
}

/** Heute in der Zeitzone der Pfarrei. */
function tsToday(): string {
    $tz = function_exists('church_identity') ? church_identity()['tz'] : 'America/Los_Angeles';
    return (new DateTimeImmutable('now', new DateTimeZone($tz)))->format('Y-m-d');
}

/** Jetzt in der Zeitzone der Pfarrei ('Y-m-d H:i:s') — für Unterschrifts-/Genehmigungszeitpunkte (DB-Uhr ist UTC). */
function tsNowLocal(): string {
    $tz = function_exists('church_identity') ? church_identity()['tz'] : 'America/Los_Angeles';
    return (new DateTimeImmutable('now', new DateTimeZone($tz)))->format('Y-m-d H:i:s');
}

/** 'HH:MM' aus '9:05', '09:05:00' … sonst null. */
function tsTime($t): ?string {
    if (!is_string($t) || !preg_match('/^(\d{1,2}):(\d{2})/', trim($t), $m)) return null;
    $h = (int)$m[1]; $mi = (int)$m[2];
    if ($h > 23 || $mi > 59) return null;
    return sprintf('%02d:%02d', $h, $mi);
}

function tsMinutes(string $hm): int { return (int)substr($hm, 0, 2) * 60 + (int)substr($hm, 3, 2); }

function tsFromMinutes(int $min): string {
    $min = (($min % 1440) + 1440) % 1440;
    return sprintf('%02d:%02d', intdiv($min, 60), $min % 60);
}

/** Stunden zwischen Beginn und Ende (über Mitternacht: +24 h), auf 2 Stellen. */
function tsCalcHours(?string $start, ?string $end): ?float {
    if (!$start || !$end) return null;
    $d = tsMinutes($end) - tsMinutes($start);
    if ($d <= 0) $d += 1440;
    return round($d / 60, 2);
}

function tsCalcAmount(?float $rate, string $rateType, ?float $hours): ?float {
    if ($rate === null) return null;
    if ($rateType === 'hour') return $hours === null ? null : round($rate * $hours, 2);
    return round($rate, 2);
}

/** Einheitliche Zahl-Darstellung für Hash und Vergleich. */
function tsNum($v): ?string {
    if ($v === null || $v === '') return null;
    return number_format((float)$v, 2, '.', '');
}

function tsFmtTime12(?string $hm): string {
    if (!$hm) return '';
    $h = (int)substr($hm, 0, 2); $m = (int)substr($hm, 3, 2);
    return sprintf('%d:%02d %s', ($h % 12) ?: 12, $m, $h >= 12 ? 'PM' : 'AM');
}

/** Ostersonntag (gregorianisch, anonymer Algorithmus) als 'YYYY-MM-DD'. */
function tsEaster(int $y): string {
    $a = $y % 19; $b = intdiv($y, 100); $c = $y % 100; $d = intdiv($b, 4); $e = $b % 4;
    $f = intdiv($b + 8, 25); $g = intdiv($b - $f + 1, 3); $h = (19 * $a + $b - $d - $g + 15) % 30;
    $i = intdiv($c, 4); $k = $c % 4; $l = (32 + 2 * $e + 2 * $i - $h - $k) % 7;
    $m = intdiv($a + 11 * $h + 22 * $l, 451);
    $month = intdiv($h + $l - 7 * $m + 114, 31); $day = (($h + $l - 7 * $m + 114) % 31) + 1;
    return sprintf('%04d-%02d-%02d', $y, $month, $day);
}

// ============================================================
// EINSTELLUNGEN
// ============================================================

function tsConfigRaw(PDO $pdo): array {
    $out = TS_CONFIG_DEFAULTS;
    $st = $pdo->query("SELECT `Key`, `Value` FROM AppConfig WHERE `Key` LIKE 'timesheets\\_%' ORDER BY id");
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if (array_key_exists($r['Key'], TS_CONFIG_DEFAULTS)) $out[$r['Key']] = (string)$r['Value'];   // neuester Eintrag gewinnt
    }
    return $out;
}

function tsJson(string $s, array $fallback): array {
    $d = json_decode($s, true);
    return is_array($d) ? $d : $fallback;
}

/** 'HH:MM' oder '' */
function tsValidTime($t): string {
    $t = trim((string)$t);
    return preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t) ? $t : '';
}

function tsConfig(PDO $pdo): array {
    $r = tsConfigRaw($pdo);
    $on = fn($k) => in_array(strtolower(trim($r[$k])), ['1', 'true', 'yes'], true);
    return [
        // Schalter „Show Timesheets to employees“ seit 08.11.2026 entfernt: wer einen Timesheet-Zahlungsweg hat, sieht seinen Zettel
        'enabled'         => true,
        'earlyUsers'      => array_values(array_filter(array_map('intval', explode(',', (string)$r['timesheets_early_users'])))),
        'mode'            => $r['timesheets_period_mode'] === 'semimonthly' ? 'semimonthly' : 'biweekly',
        'anchor'          => tsValidDate($r['timesheets_period_anchor']) ?? '2026-09-13',
        // Frist relativ zum Periodenende: positiv = Tage davor, negativ = Tage danach (OLQA seit 30.09.2026: -2 = Montag danach)
        'deadlineDays'    => max(-13, min(13, (int)$r['timesheets_deadline_days'])),
        'deadlineTime'    => tsValidTime($r['timesheets_deadline_time']),
        'payrollDays'     => max(0, min(13, (int)$r['timesheets_payroll_days'])),
        'payrollTime'     => tsValidTime($r['timesheets_payroll_time']),
        'paydayDays'      => max(0, min(21, (int)$r['timesheets_payday_days'])),
        'accountingEmail' => trim($r['timesheets_accounting_email']),
        'testEmail'       => filter_var(trim($r['timesheets_test_email']), FILTER_VALIDATE_EMAIL) ?: '',
        'notify'          => [
            'ready'     => $on('timesheets_notify_ready'),
            'reminder'  => $on('timesheets_notify_reminder'),
            'submitted' => $on('timesheets_notify_submitted'),
            'decided'   => $on('timesheets_notify_decided'),
        ],
        'defaultCodes'    => tsJson($r['timesheets_default_codes'], json_decode(TS_CONFIG_DEFAULTS['timesheets_default_codes'], true)),
        'standardTimes'   => tsJson($r['timesheets_standard_times'], json_decode(TS_CONFIG_DEFAULTS['timesheets_standard_times'], true)),
        'apAccounts'      => tsJson($r['timesheets_ap_accounts'], json_decode(TS_CONFIG_DEFAULTS['timesheets_ap_accounts'], true)),
        // Chöre, deren Proben/Messen Section Leader bezahlt bekommen (leer = alle, wie die alte Payroll)
        'slChoirs'        => array_values(array_map('strval', tsJson($r['timesheets_sl_choirs'], []))),
        'budgetMap'       => tsBudgetMap($pdo, tsJson($r['timesheets_budget_map'], [])),
    ];
}

/** Einstellungen speichern (nur Admin). $in im Format von tsConfig(). */
function tsSaveConfig(PDO $pdo, array $in, string $login): array {
    $cur = tsConfig($pdo);
    $vals = [];
    if (array_key_exists('enabled', $in)) $vals['timesheets_enabled'] = !empty($in['enabled']) ? '1' : '0';
    if (array_key_exists('mode', $in)) {
        if (!in_array($in['mode'], ['biweekly', 'semimonthly'], true)) tsFail('Invalid pay period rhythm.');
        $vals['timesheets_period_mode'] = $in['mode'];
    }
    if (array_key_exists('anchor', $in)) {
        if (!tsValidDate((string)$in['anchor'])) tsFail('Please enter the first day of a pay period.');
        $vals['timesheets_period_anchor'] = $in['anchor'];
    }
    if (array_key_exists('deadlineDays', $in)) {
        $n = (int)$in['deadlineDays'];
        if ($n < -13 || $n > 13) tsFail('The deadline must be within 13 days of the period end.');
        $vals['timesheets_deadline_days'] = (string)$n;
    }
    foreach (['deadlineTime' => 'timesheets_deadline_time', 'payrollTime' => 'timesheets_payroll_time'] as $k => $key) {
        if (!array_key_exists($k, $in)) continue;
        $t = trim((string)$in[$k]);
        if ($t !== '' && tsValidTime($t) === '') tsFail('Invalid time.');
        $vals[$key] = $t;
    }
    if (array_key_exists('payrollDays', $in)) {
        $n = (int)$in['payrollDays'];
        if ($n < 0 || $n > 13) tsFail('The payroll deadline must be 0 to 13 days after the period ends.');
        $vals['timesheets_payroll_days'] = (string)$n;
    }
    if (array_key_exists('paydayDays', $in)) {
        $n = (int)$in['paydayDays'];
        if ($n < 0 || $n > 21) tsFail('Payday must be 0 to 21 days after the period ends.');
        $vals['timesheets_payday_days'] = (string)$n;
    }
    if (array_key_exists('accountingEmail', $in)) {
        $list = array_filter(array_map('trim', preg_split('/[,;\s]+/', (string)$in['accountingEmail'])));
        foreach ($list as $e) if (!filter_var($e, FILTER_VALIDATE_EMAIL)) tsFail("Invalid email address: $e");
        $vals['timesheets_accounting_email'] = implode(', ', $list);
    }
    if (array_key_exists('testEmail', $in)) {
        $t = trim((string)$in['testEmail']);
        if ($t !== '' && !filter_var($t, FILTER_VALIDATE_EMAIL)) tsFail("Invalid test email address: $t");
        $vals['timesheets_test_email'] = $t;
    }
    if (isset($in['budgetMap']) && is_array($in['budgetMap'])) {
        $clean = [];
        foreach (TS_BUDGET_KEYS as $k => $_) {
            $v = (string)($in['budgetMap'][$k] ?? '');
            if ($v !== '' && $v !== '@choir' && $v !== '@person' && !ctype_digit($v)) tsFail('Invalid budget category.');
            $clean[$k] = $v;
        }
        $vals['timesheets_budget_map'] = json_encode($clean);
    }
    if (isset($in['slChoirs']) && is_array($in['slChoirs'])) {
        $vals['timesheets_sl_choirs'] = json_encode(array_values(array_unique(array_map(fn($v) => (string)(int)$v, $in['slChoirs']))));
    }
    if (isset($in['notify']) && is_array($in['notify'])) {
        foreach (['ready', 'reminder', 'submitted', 'decided'] as $k) {
            if (array_key_exists($k, $in['notify'])) $vals["timesheets_notify_$k"] = !empty($in['notify'][$k]) ? '1' : '0';
        }
    }
    if (isset($in['defaultCodes']) && is_array($in['defaultCodes'])) {
        $codes = tsCodes($pdo);
        $clean = [];
        foreach (TS_ROLES as $role => $_) {
            $c = (string)($in['defaultCodes'][$role] ?? ($cur['defaultCodes'][$role] ?? 'Default'));
            if (!isset($codes[$c])) tsFail("Unknown event code for $role: $c");
            $clean[$role] = $c;
        }
        $vals['timesheets_default_codes'] = json_encode($clean);
    }
    if (isset($in['standardTimes']) && is_array($in['standardTimes'])) {
        $clean = [];
        foreach (['service', 'rehearsal', 'funeral', 'wedding'] as $cat) {
            $b = (int)($in['standardTimes'][$cat]['before'] ?? 0);
            $a = (int)($in['standardTimes'][$cat]['after'] ?? 0);
            if ($b < 0 || $b > 240 || $a < 0 || $a > 720) tsFail('Standard times: minutes out of range.');
            $clean[$cat] = ['before' => $b, 'after' => $a];
        }
        $vals['timesheets_standard_times'] = json_encode($clean);
    }
    if (isset($in['apAccounts']) && is_array($in['apAccounts'])) {
        $clean = [];
        // Kategorien + Rollen mit eigenem Konto (Rolle geht vor Kategorie, z. B. Section Leader 6473, Organist 6408)
        foreach (array_merge(['service', 'rehearsal', 'funeral', 'wedding'], TS_AP_ROLE_KEYS) as $cat) {
            $clean[$cat] = [
                'acct' => mb_substr(trim((string)($in['apAccounts'][$cat]['acct'] ?? '')), 0, 50),
                'cls'  => mb_substr(trim((string)($in['apAccounts'][$cat]['cls'] ?? '')), 0, 100),
            ];
        }
        $vals['timesheets_ap_accounts'] = json_encode($clean);
    }

    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = ?");
    $ins = $pdo->prepare("INSERT INTO AppConfig (created_at, created_by, `Key`, `Value`, `Type`, Category, Label)
                          VALUES (NOW(), ?, ?, ?, 'text', 'timesheets', ?)");
    foreach ($vals as $k => $v) {
        $upd->execute([$v, mb_substr($login, 0, 64), $k]);
        if ($upd->rowCount() === 0) {
            $chk = $pdo->prepare("SELECT 1 FROM AppConfig WHERE `Key` = ?");
            $chk->execute([$k]);
            if (!$chk->fetchColumn()) $ins->execute([mb_substr($login, 0, 64), $k, $v, $k]);
        }
    }
    tsLog("config saved by $login: " . implode(',', array_keys($vals)));
    return tsConfig($pdo);
}

/** Budget-Zuordnung mit Standardwerten (Budget-Unterkategorien = BudgetLines, nach Namen; seit 30.09.2026). */
function tsBudgetMap(PDO $pdo, array $saved): array {
    static $byName = null;
    if ($byName === null) {
        $byName = [];
        foreach ($pdo->query("SELECT id, Name FROM BudgetLines WHERE Active = 1")->fetchAll(PDO::FETCH_ASSOC) as $r) $byName[mb_strtolower(trim((string)$r['Name']))] = (string)$r['id'];
    }
    $sub = fn($n) => $byName[$n] ?? '';
    $def = [
        'section_leader' => $sub('section leaders'), 'section_leader_rehearsal' => $sub('section leaders'),
        'cantor' => $sub('cantors'), 'organist' => $sub('organists'), 'organist_rehearsal' => $sub('organists'),
        'funeral' => '', 'wedding' => '', 'choir' => '@choir', 'other' => '@person',
    ];
    $out = [];
    foreach (TS_BUDGET_KEYS as $k => $_) $out[$k] = array_key_exists($k, $saved) ? (string)$saved[$k] : $def[$k];
    return $out;
}

// ============================================================
// CODES (Lohnarten) & SÄTZE JE PERSON
// ============================================================
// Ein Code ist eine Lohnart der Gemeinde (PayCodes.PayrollCode, z. B. 207921 Wedding, 207920 Section Leader,
// 207919 Admin Hours Office), bezahlt pro Einsatz (event) oder pro Stunde (hour). Codes ohne Nummer hat die
// Gemeinde noch nicht angelegt (Cantor Rate, Organist Rate, Wedding / Funeral, Children Choir).
// Der Satz ist je Person fest (PayRates, tsSaveRates). PayCodes.Rate ist nur der Standard für Personen ohne
// eigenen Satz. Der interne Schlüssel PayCodes.Code (1, 3, 5, 8, Admin, …) bleibt stabil: TimesheetLines,
// ChoirStaff, RoleCodes und die Signatur-Hashes zeigen darauf. Seit 09.10.2026 (Migration 184).

/** Code → Zeile (auch inaktive, damit alte Zeilen ihren Code behalten). Lädt die persönlichen Sätze mit (tsRatesOf). */
function tsCodes(PDO $pdo): array {
    $out = [];
    foreach ($pdo->query("SELECT * FROM PayCodes ORDER BY SortOrder, id")->fetchAll(PDO::FETCH_ASSOC) as $r) $out[$r['Code']] = $r;
    tsRatesAll($pdo);
    return $out;
}

/** Darf diese Person den Code verwenden? Allgemeine Codes immer, persönliche (PayCodes.BenutzerID) nur der Besitzer. */
function tsCodeOwnedBy(array $c, ?int $uid): bool {
    return empty($c['BenutzerID']) || ($uid !== null && (int)$c['BenutzerID'] === $uid);
}

/** Codes, die eine Person sieht: alle allgemeinen plus ihre persönlichen (null = nur allgemeine). */
function tsCodesFor(PDO $pdo, ?int $uid): array {
    return array_filter(tsCodes($pdo), fn($c) => tsCodeOwnedBy($c, $uid));
}

/** Anzeige eines Codes: Lohnart-Nummer, sonst die Bezeichnung (Codes ohne Nummer). */
function tsCodeName(array $codes, string $code): string {
    $c = $codes[$code] ?? null;
    if (!$c) return $code;
    return trim((string)($c['PayrollCode'] ?? '')) !== '' ? (string)$c['PayrollCode'] : (string)$c['Label'];
}

/** Alle persönlichen Sätze: BenutzerID → [Code → Satz]. Einmal je Request geladen (tsCodes), nach dem Speichern neu. */
function tsRatesAll(?PDO $pdo = null, bool $reload = false): array {
    static $all = null;
    if (($all === null || $reload) && $pdo) {
        $all = [];
        foreach ($pdo->query("SELECT BenutzerID, Code, Rate FROM PayRates")->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $all[(int)$r['BenutzerID']][$r['Code']] = (float)$r['Rate'];
        }
    }
    return $all ?? [];
}

/** Persönliche Sätze einer Person: Code → Satz (aus dem Request-Cache, tsCodes() lädt ihn). */
function tsRatesOf(int $uid): array {
    return tsRatesAll()[$uid] ?? [];
}

/**
 * Satz und Art für einen Code: persönlicher Satz der Person (PayRates), sonst Standardsatz des Codes.
 * Stunden-Codes ohne Satz (z. B. der alte Code Sick) nehmen den persönlichen Satz eines anderen aktiven Stunden-Codes
 * der Person (Admin Hours Office). $profile['Rates'] oder, wenn nicht gesetzt, der Cache zu BenutzerID.
 */
function tsResolveRate(array $codes, ?array $profile, string $code): array {
    $c = $codes[$code] ?? null;
    if (!$c) return [null, 'event'];
    $type = ($c['RateType'] ?? 'event') === 'hour' ? 'hour' : 'event';
    $rates = isset($profile['Rates']) && is_array($profile['Rates']) ? $profile['Rates']
           : (!empty($profile['BenutzerID']) ? tsRatesOf((int)$profile['BenutzerID']) : []);
    $rate = isset($rates[$code]) ? (float)$rates[$code] : (($c['Rate'] ?? null) === null ? null : (float)$c['Rate']);
    if ($rate === null && $type === 'hour') {
        foreach ($rates as $k => $v) {
            $o = $codes[$k] ?? null;
            if ($o && ($o['RateType'] ?? '') === 'hour' && (int)($o['Active'] ?? 1)) { $rate = (float)$v; break; }
        }
    }
    return [$rate, $type];
}

/** Wirksame Sätze einer Person je sichtbarem Code: Code → [rate, type, own]. Für Zettel, PDF und Formular. */
function tsEffectiveRates(array $codes, array $profile): array {
    $uid = (int)($profile['BenutzerID'] ?? 0);
    $own = isset($profile['Rates']) && is_array($profile['Rates']) ? $profile['Rates'] : tsRatesOf($uid);
    $out = [];
    foreach ($codes as $code => $c) {
        if (!tsCodeOwnedBy($c, $uid)) continue;
        [$rate, $type] = tsResolveRate($codes, $profile, (string)$code);
        $out[$code] = ['rate' => $rate, 'type' => $type, 'own' => isset($own[$code])];
    }
    return $out;
}

/** Persönliche Sätze einer Person speichern: [Code → Satz]. Leer = Standardsatz des Codes. */
function tsSaveRates(PDO $pdo, int $uid, array $rates, array $codes, string $login): void {
    $clean = [];
    foreach ($rates as $code => $v) {
        $code = (string)$code;
        if ($v === null || $v === '') continue;
        if (!isset($codes[$code])) tsFail("Unknown event code: $code");
        if (!tsCodeOwnedBy($codes[$code], $uid)) tsFail("Event code $code belongs to another person.");
        if (!is_numeric($v) || (float)$v < 0 || (float)$v > 100000) tsFail('Invalid rate for ' . $codes[$code]['Label'] . '.');
        $clean[$code] = round((float)$v, 2);
    }
    $pdo->prepare("DELETE FROM PayRates WHERE BenutzerID = ?")->execute([$uid]);
    $ins = $pdo->prepare("INSERT INTO PayRates (BenutzerID, Code, Rate, created_at, modified_at, modified_by) VALUES (?, ?, ?, NOW(), NOW(), ?)");
    foreach ($clean as $code => $rate) $ins->execute([$uid, $code, $rate, mb_substr($login, 0, 64)]);
    tsRatesAll($pdo, true);
    tsLog("rates #$uid saved by $login: " . json_encode($clean));
}

/** Codes speichern (nur Admin): [{Code?, PayrollCode, Label, Rate, RateType, Active, BenutzerID}]. Codes werden nie gelöscht,
 *  nur deaktiviert. Code = interner Schlüssel. Fehlt er (neue Zeile), wird er aus der Lohnart-Nummer, sonst aus der
 *  Bezeichnung gebildet. BenutzerID = persönlicher Code, den nur diese Person sieht (leer = für alle). */
function tsSaveCodes(PDO $pdo, array $list, string $login): array {
    $existing = tsCodes($pdo);
    $seen = [];
    $u = $pdo->prepare("SELECT id FROM Benutzer WHERE id = ?");
    $pdo->beginTransaction();
    try {
        foreach ($list as $i => $c) {
            $owner = (int)($c['BenutzerID'] ?? 0) ?: null;
            if ($owner !== null) { $u->execute([$owner]); if (!$u->fetchColumn()) tsFail('Person for code ' . ($c['Label'] ?? '') . ' not found.'); }
            $label = trim((string)($c['Label'] ?? ''));
            if ($label === '' || mb_strlen($label) > 255) tsFail('Please enter a description for every code.');
            $no = trim((string)($c['PayrollCode'] ?? ''));
            if ($no !== '' && (mb_strlen($no) > 20 || !preg_match('/^[\w.\-]+$/u', $no))) tsFail("Invalid payroll code: $no");
            // Dieselbe Lohnart-Nummer darf mehrfach vorkommen (207921 = Wedding und Funeral), die Bezeichnung unterscheidet
            $code = trim((string)($c['Code'] ?? ''));
            if ($code === '') {
                $base = trim($no !== '' ? $no : mb_substr(preg_replace('/\s+/u', ' ', preg_replace('/[^\w ]+/u', '', $label)), 0, 20)) ?: 'Code';
                $code = $base;
                for ($k = 2; isset($existing[$code]) || isset($seen[$code]); $k++) $code = mb_substr($base, 0, 16) . '-' . $k;
            }
            if (mb_strlen($code) > 20 || !preg_match('/^[\w#.\- ]+$/u', $code)) tsFail('Invalid code: ' . $code);
            if (isset($seen[$code])) tsFail("Code $code appears twice.");
            $seen[$code] = true;
            $rate = ($c['Rate'] ?? '') === '' || $c['Rate'] === null ? null : (is_numeric($c['Rate']) ? round((float)$c['Rate'], 2) : tsFail("Invalid rate for $label."));
            if ($rate !== null && ($rate < 0 || $rate > 100000)) tsFail("Invalid rate for $label.");
            $type = ($c['RateType'] ?? 'event') === 'hour' ? 'hour' : 'event';
            $active = !isset($c['Active']) || !empty($c['Active']) ? 1 : 0;
            // Konto / Class Code für Check Requests (vor Rolle und Kategorie)
            $acct = mb_substr(trim((string)($c['Acct'] ?? '')), 0, 50) ?: null;
            $cls = mb_substr(trim((string)($c['ClassCode'] ?? '')), 0, 100) ?: null;
            if (isset($existing[$code])) {
                $pdo->prepare("UPDATE PayCodes SET PayrollCode = ?, Label = ?, Rate = ?, RateType = ?, Acct = ?, ClassCode = ?, SortOrder = ?, Active = ?, BenutzerID = ?, modified_at = NOW(), modified_by = ? WHERE Code = ?")
                    ->execute([$no ?: null, $label, $rate, $type, $acct, $cls, $i + 1, $active, $owner, mb_substr($login, 0, 64), $code]);
            } else {
                $pdo->prepare("INSERT INTO PayCodes (Code, PayrollCode, Label, Rate, RateType, Acct, ClassCode, SortOrder, Active, BenutzerID, created_at, modified_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)")
                    ->execute([$code, $no ?: null, $label, $rate, $type, $acct, $cls, $i + 1, $active, $owner, mb_substr($login, 0, 64)]);
            }
        }
        // Nicht mehr übergebene Codes deaktivieren (nie löschen: alte Zettel verweisen darauf)
        foreach ($existing as $code => $_) {
            if (!isset($seen[$code])) $pdo->prepare("UPDATE PayCodes SET Active = 0, modified_at = NOW() WHERE Code = ?")->execute([$code]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("codes saved by $login");
    return tsCodes($pdo);
}

// ============================================================
// ZEITRÄUME
// ============================================================

/** [Beginn, Ende] des Zeitraums, in dem $day liegt, nach den Einstellungen. */
function tsComputeRange(array $cfg, string $day): array {
    if ($cfg['mode'] === 'semimonthly') {
        $ym = substr($day, 0, 7);
        if ((int)substr($day, 8, 2) <= 15) return ["$ym-01", "$ym-15"];
        return ["$ym-16", (new DateTimeImmutable("$ym-01", new DateTimeZone('UTC')))->format('Y-m-t')];
    }
    $k = (int)floor(tsDaysBetween($cfg['anchor'], $day) / 14);
    $start = tsAddDays($cfg['anchor'], $k * 14);
    return [$start, tsAddDays($start, 13)];
}

function tsPeriodById(PDO $pdo, int $id): ?array {
    $s = $pdo->prepare("SELECT * FROM PayPeriods WHERE id = ?");
    $s->execute([$id]);
    return $s->fetch(PDO::FETCH_ASSOC) ?: null;
}

/** Zeitraum für einen Tag — gespeicherte zuerst (auch nach Wechsel des Rhythmus), sonst neu anlegen. */
function tsPeriodFor(PDO $pdo, array $cfg, string $day): array {
    if (!tsValidDate($day)) tsFail('Invalid date.');
    $s = $pdo->prepare("SELECT * FROM PayPeriods WHERE StartDate <= ? AND EndDate >= ? ORDER BY StartDate DESC LIMIT 1");
    $s->execute([$day, $day]);
    if ($row = $s->fetch(PDO::FETCH_ASSOC)) return $row;
    [$start, $end] = tsComputeRange($cfg, $day);
    // Nicht in einen gespeicherten Zeitraum hineinragen (Rhythmus gewechselt): kürzen
    $n = $pdo->prepare("SELECT MIN(StartDate) FROM PayPeriods WHERE StartDate > ? AND StartDate <= ?");
    $n->execute([$day, $end]);
    if ($next = $n->fetchColumn()) $end = tsAddDays($next, -1);
    $p = $pdo->prepare("SELECT MAX(EndDate) FROM PayPeriods WHERE EndDate < ? AND EndDate >= ?");
    $p->execute([$day, $start]);
    if ($prev = $p->fetchColumn()) $start = tsAddDays($prev, 1);
    $deadline = tsAddDays($end, -$cfg['deadlineDays']);
    if ($deadline < $start) $deadline = $end;
    $pdo->prepare("INSERT IGNORE INTO PayPeriods (StartDate, EndDate, Deadline, Status, created_at) VALUES (?, ?, ?, 'open', NOW())")
        ->execute([$start, $end, $deadline]);
    $s->execute([$day, $day]);
    return $s->fetch(PDO::FETCH_ASSOC) ?: tsFail('Could not create the pay period.', 500);
}

/** Zeitraum + Nachbarn für die Navigation. */
/** „Monday, October 12, 5:00 PM" — Frist mit Uhrzeit aus den Einstellungen. */
function tsFmtDeadline(PDO $pdo, string $day, ?string $time = null): string {
    $t = tsValidTime($time ?? '') ?: tsConfig($pdo)['deadlineTime'];   // eigene Uhrzeit des Zeitraums (PayPeriods.DeadlineTime)
    return church_format_day($day, 'l, F j') . ($t ? ', ' . church_format_clock($t) : '');
}

/**
 * Fristen zwischen from und to (Services zeigt sie als Termin): gespeicherte Zeiträume, danach
 * ausgerechnete — ohne neue PayPeriods anzulegen.
 * [['day' => Frist Mitarbeiter, 'time', 'payrollDay' => Abgabe an Payroll, 'payrollTime', 'payday', 'start', 'end'], …]
 */
function tsDeadlinesBetween(PDO $pdo, array $cfg, string $from, string $to): array {
    $out = [];
    $st = $pdo->prepare("SELECT StartDate, EndDate, Deadline, DeadlineTime FROM PayPeriods WHERE Deadline BETWEEN ? AND ? ORDER BY StartDate");
    $st->execute([$from, $to]);
    $lastEnd = '';
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $p) {
        $out[] = ['day' => (string)$p['Deadline'], 'start' => (string)$p['StartDate'], 'end' => (string)$p['EndDate'], 'time' => tsValidTime($p['DeadlineTime'] ?? '')];
        $lastEnd = max($lastEnd, (string)$p['EndDate']);
    }
    $mx = $pdo->query("SELECT MAX(EndDate) FROM PayPeriods")->fetchColumn();
    $day = tsAddDays(max((string)$mx, $lastEnd, tsAddDays($from, -31)), 1);
    for ($i = 0; $i < 200; $i++) {
        [$start, $end] = tsComputeRange($cfg, $day);
        $dl = tsAddDays($end, -$cfg['deadlineDays']);
        if ($dl < $start) $dl = $end;
        if ($dl > $to) break;
        if ($dl >= $from) $out[] = ['day' => $dl, 'start' => $start, 'end' => $end];
        $day = tsAddDays($end, 1);
    }
    foreach ($out as &$o) {
        $o['time'] = ($o['time'] ?? '') ?: $cfg['deadlineTime'];
        $o['payrollDay'] = tsAddDays($o['end'], $cfg['payrollDays']);   // Abgabe an Payroll (MD)
        $o['payrollTime'] = $cfg['payrollTime'];
        $o['payday'] = tsAddDays($o['end'], $cfg['paydayDays']);
    }
    unset($o);
    return $out;
}

function tsPeriodView(PDO $pdo, array $cfg, array $period): array {
    return [
        'period'   => $period,
        'deadlineTime' => tsValidTime($period['DeadlineTime'] ?? '') ?: $cfg['deadlineTime'],
        'prevDate' => tsAddDays($period['StartDate'], -1),
        'nextDate' => tsAddDays($period['EndDate'], 1),
        'today'    => tsToday(),
    ];
}

// ============================================================
// PERSONEN / PROFILE
// ============================================================

function tsPersonName(array $p): string {
    return trim(($p['Vorname'] ?? '') . ' ' . ($p['Nachname'] ?? '')) ?: 'Unknown';
}

/** Anzeigename auf den Formularen: LegalName, sonst Vor- und Nachname. */
function tsLegalName(array $p): string {
    $l = trim((string)($p['LegalName'] ?? ''));
    return $l !== '' ? $l : tsPersonName($p);
}

const TS_PERSON_COLS = "b.id AS BenutzerID, b.Vorname, b.Nachname, b.Email, b.Phone, b.Address, b.Aktiv, b.AktivBis,
                        b.`Section Leader` AS SectionLeader, b.Kantor, b.Organist, b.Pianist, b.Staff";

function tsProfile(PDO $pdo, int $uid): ?array {
    $s = $pdo->prepare("SELECT p.*, " . TS_PERSON_COLS . " FROM Benutzer b LEFT JOIN PayrollProfiles p ON p.BenutzerID = b.id WHERE b.id = ?");
    $s->execute([$uid]);
    $r = $s->fetch(PDO::FETCH_ASSOC);
    if (!$r) return null;
    $r['BenutzerID'] = (int)$uid;
    $r['Rates'] = tsRatesAll($pdo)[(int)$uid] ?? [];   // persönliche Sätze je Code (PayRates)
    return $r;
}

/** Alle Personen mit Zahlungsweg (für einen Zeitraum). */
function tsProfilesWithMethod(PDO $pdo, ?int $onlyUser = null): array {
    $sql = "SELECT p.*, " . TS_PERSON_COLS . " FROM PayrollProfiles p JOIN Benutzer b ON b.id = p.BenutzerID
            WHERE p.PayMethod IS NOT NULL AND p.PayMethod <> ''" . ($onlyUser ? " AND p.BenutzerID = ?" : '') . " ORDER BY b.Nachname, b.Vorname";
    $s = $pdo->prepare($sql);
    $s->execute($onlyUser ? [$onlyUser] : []);
    $rows = $s->fetchAll(PDO::FETCH_ASSOC);
    $rates = tsRatesAll($pdo);
    foreach ($rows as &$r) $r['Rates'] = $rates[(int)$r['BenutzerID']] ?? [];
    unset($r);
    return $rows;
}

function tsMethodActiveIn(array $p, string $start, string $end): bool {
    if (empty($p['PayMethod']) || !isset(TS_METHODS[$p['PayMethod']])) return false;
    if (!empty($p['ActiveFrom']) && $p['ActiveFrom'] > $end) return false;
    if (!empty($p['ActiveUntil']) && $p['ActiveUntil'] < $start) return false;
    return true;
}

function tsPersonActiveOn(array $p, string $day): bool {
    if (!isset($p['Aktiv']) || (int)$p['Aktiv'] === 1) return true;
    return !empty($p['AktivBis']) && $day <= substr((string)$p['AktivBis'], 0, 10);
}

function tsKindFor(?string $method): ?string {
    return TS_METHODS[$method]['kind'] ?? null;
}

/** Profil speichern (nur Admin). */
/**
 * Neuer Name für die Buchhaltung → offene Zettel der Person übernehmen ihn, aber nur in offenen Zeiträumen,
 * für die das (neue) Profil gilt. Genehmigte Zettel und Zettel früherer Zahlungswege behalten ihren Namen (08.11.2026).
 */
function tsRefreshSheetNames(PDO $pdo, int $uid): void {
    $p = tsProfilesWithMethod($pdo, $uid)[0] ?? null;
    if (!$p) return;
    $name = mb_substr(tsLegalName($p), 0, 255);
    $st = $pdo->prepare("SELECT t.id, p.StartDate, p.EndDate FROM Timesheets t JOIN PayPeriods p ON p.id = t.PeriodID
                         WHERE t.BenutzerID = ? AND t.Status <> 'approved' AND p.Status = 'open' AND COALESCE(t.EmployeeName, '') <> ?");
    $st->execute([$uid, $name]);
    $up = $pdo->prepare("UPDATE Timesheets SET EmployeeName = ? WHERE id = ?");
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if (tsMethodActiveIn($p, $r['StartDate'], $r['EndDate'])) $up->execute([$name, $r['id']]);
    }
}

function tsSaveProfile(PDO $pdo, int $uid, array $in, string $login): array {
    $chk = $pdo->prepare("SELECT id FROM Benutzer WHERE id = ?");
    $chk->execute([$uid]);
    if (!$chk->fetchColumn()) tsFail('Person not found.', 404);

    $method = trim((string)($in['PayMethod'] ?? ''));
    if ($method !== '' && !isset(TS_METHODS[$method])) tsFail('Invalid payment method.');
    $from = ($in['ActiveFrom'] ?? '') === '' ? null : (tsValidDate((string)$in['ActiveFrom']) ?? tsFail('Invalid "from" date.'));
    $until = ($in['ActiveUntil'] ?? '') === '' ? null : (tsValidDate((string)$in['ActiveUntil']) ?? tsFail('Invalid "until" date.'));
    if ($from && $until && $until < $from) tsFail('"Until" is before "from".');
    $codes = tsCodes($pdo);
    $roleCodes = [];
    foreach ((array)($in['RoleCodes'] ?? []) as $role => $code) {
        if (!isset(TS_ROLES[$role]) || $code === '' || $code === null) continue;
        if (!isset($codes[$code])) tsFail("Unknown event code: $code");
        $roleCodes[$role] = (string)$code;
    }
    $str = fn($k, $max) => ($v = trim((string)($in[$k] ?? ''))) === '' ? null : mb_substr($v, 0, $max);

    // Sätze je Code stehen in PayRates (tsSaveRates). Die alten Spalten HourlyRate/DefaultRate werden nicht mehr beschrieben.
    $pdo->prepare("INSERT INTO PayrollProfiles (BenutzerID, PayMethod, ActiveFrom, ActiveUntil, Employer, LegalName, RoleCodes, Notes, created_at, modified_at, modified_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), ?)
                   ON DUPLICATE KEY UPDATE PayMethod = VALUES(PayMethod), ActiveFrom = VALUES(ActiveFrom), ActiveUntil = VALUES(ActiveUntil),
                          Employer = VALUES(Employer), LegalName = VALUES(LegalName), RoleCodes = VALUES(RoleCodes),
                          Notes = VALUES(Notes), modified_at = NOW(), modified_by = VALUES(modified_by)")
        ->execute([$uid, $method ?: null, $from, $until, $str('Employer', 255), $str('LegalName', 255),
                   $roleCodes ? json_encode($roleCodes) : null, $str('Notes', 2000), mb_substr($login, 0, 64)]);
    if (isset($in['Rates']) && is_array($in['Rates'])) tsSaveRates($pdo, $uid, $in['Rates'], $codes, $login);
    if (isset($in['ChoirStaff']) && is_array($in['ChoirStaff'])) tsSaveChoirStaff($pdo, $uid, $in['ChoirStaff'], $codes);
    tsRefreshSheetNames($pdo, $uid);
    tsLog("profile #$uid saved by $login method=" . ($method ?: '-'));
    return tsProfile($pdo, $uid);
}

/** Chorleitung einer Person: [{ChoirID, Function, Code, RehBefore, RehAfter, SvcBefore, SvcAfter}]. */
function tsChoirStaffFor(PDO $pdo, ?int $uid = null): array {
    $s = $pdo->prepare("SELECT cs.*, c.Name AS ChoirName FROM ChoirStaff cs LEFT JOIN Choirs c ON c.id = cs.ChoirID"
                     . ($uid ? " WHERE cs.BenutzerID = ?" : '') . " ORDER BY cs.id");
    $s->execute($uid ? [$uid] : []);
    return $s->fetchAll(PDO::FETCH_ASSOC);
}

/** Chorleitung aller Chöre, nur Namen und Funktion (Anzeige im Choirs-Modul, für alle sichtbar). */
function tsChoirLeaders(PDO $pdo): array {
    return $pdo->query("SELECT cs.ChoirID, cs.BenutzerID, cs.`Function`, CONCAT_WS(' ', b.Vorname, b.Nachname) AS name
                        FROM ChoirStaff cs JOIN Benutzer b ON b.id = cs.BenutzerID ORDER BY cs.ChoirID, cs.id")->fetchAll(PDO::FETCH_ASSOC);
}

/** Chorleitung eines Chors ersetzen (Choirs → Edit). $rows = [{BenutzerID, Function, Code, RehBefore, RehAfter, SvcBefore, SvcAfter}] */
function tsSaveChoirStaffForChoir(PDO $pdo, int $choirId, array $rows, string $login): array {
    $c = $pdo->prepare("SELECT id FROM Choirs WHERE id = ?");
    $c->execute([$choirId]);
    if (!$c->fetchColumn()) tsFail('Choir not found.', 404);
    $codes = tsCodes($pdo);
    $mins = function ($v, int $max) {
        if ($v === null || $v === '') return null;
        if (!is_numeric($v) || (int)$v < 0 || (int)$v > $max) tsFail('Choir leadership: minutes out of range.');
        return (int)$v;
    };
    $clean = [];
    $u = $pdo->prepare("SELECT id FROM Benutzer WHERE id = ?");
    foreach ($rows as $r) {
        $uid = (int)($r['BenutzerID'] ?? 0);
        if (!$uid) continue;
        $u->execute([$uid]);
        if (!$u->fetchColumn()) tsFail('Person not found.', 404);
        $fn = (string)($r['Function'] ?? 'director');
        if (!isset(TS_CHOIR_FUNCTIONS[$fn])) tsFail('Invalid choir function.');
        $code = (string)($r['Code'] ?? '');
        if ($code !== '' && !isset($codes[$code])) tsFail("Unknown event code: $code");
        if ($code !== '' && !tsCodeOwnedBy($codes[$code], $uid)) tsFail("Event code $code belongs to another person.");
        $clean[] = [$uid, $fn, $code ?: null, $mins($r['RehBefore'] ?? null, 240), $mins($r['RehAfter'] ?? null, 720),
                    $mins($r['SvcBefore'] ?? null, 240), $mins($r['SvcAfter'] ?? null, 720)];
    }
    $pdo->beginTransaction();
    try {
        $pdo->prepare("DELETE FROM ChoirStaff WHERE ChoirID = ?")->execute([$choirId]);
        $ins = $pdo->prepare("INSERT INTO ChoirStaff (ChoirID, BenutzerID, `Function`, Code, RehBefore, RehAfter, SvcBefore, SvcAfter, created_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())");
        foreach ($clean as $x) $ins->execute([$choirId, ...$x]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("choir staff #$choirId saved by $login (" . count($clean) . ')');
    $s = $pdo->prepare("SELECT * FROM ChoirStaff WHERE ChoirID = ? ORDER BY id");
    $s->execute([$choirId]);
    return $s->fetchAll(PDO::FETCH_ASSOC);
}

/** Chorleitung einer Person ersetzen (Teil von tsSaveProfile). */
function tsSaveChoirStaff(PDO $pdo, int $uid, array $rows, array $codes): void {
    $clean = [];
    $mins = function ($v, int $max) {
        if ($v === null || $v === '') return null;
        if (!is_numeric($v) || (int)$v < 0 || (int)$v > $max) tsFail('Choir times: minutes out of range.');
        return (int)$v;
    };
    foreach ($rows as $r) {
        $cid = (int)($r['ChoirID'] ?? 0);
        if (!$cid) continue;
        $fn = (string)($r['Function'] ?? 'director');
        if (!isset(TS_CHOIR_FUNCTIONS[$fn])) tsFail('Invalid choir function.');
        $code = (string)($r['Code'] ?? '');
        if ($code !== '' && !isset($codes[$code])) tsFail("Unknown event code: $code");
        if ($code !== '' && !tsCodeOwnedBy($codes[$code], $uid)) tsFail("Event code $code belongs to another person.");
        $clean[] = [$cid, $fn, $code ?: null, $mins($r['RehBefore'] ?? null, 240), $mins($r['RehAfter'] ?? null, 720),
                    $mins($r['SvcBefore'] ?? null, 240), $mins($r['SvcAfter'] ?? null, 720)];
    }
    $pdo->prepare("DELETE FROM ChoirStaff WHERE BenutzerID = ?")->execute([$uid]);
    $ins = $pdo->prepare("INSERT INTO ChoirStaff (ChoirID, BenutzerID, `Function`, Code, RehBefore, RehAfter, SvcBefore, SvcAfter, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())");
    foreach ($clean as $c) $ins->execute([$c[0], $uid, $c[1], $c[2], $c[3], $c[4], $c[5], $c[6]]);
}

/** Darf dieser Benutzer den Timesheets-Tab sehen? Admin immer; sonst Modul freigeschaltet + Stundenzettel-Zahlungsweg. */
/** Aktionen von api/timesheets.php, die zu Services/Choirs gehören (nicht zu den Stundenzetteln): alle Admins. */
const TS_SERVICE_ACTIONS = ['attendance', 'musicians_range', 'choir_staff', 'attendance_save', 'musician_save', 'musician_remove', 'choir_staff_save',
                            'ensemble', 'ensemble_save', 'ensemble_new_person', 'coordinators'];   // Besetzung: oberster Admin oder Gruppenleiter (je Fall geprüft)

/** Timesheets verwalten (alle Zettel, Genehmigen, Zahlungswege, Einstellungen): nur der oberste Admin =
 *  Admin ohne Ausnahmen (api/user-restrictions.php). Assistenten mit Ausnahmen sehen nur den eigenen Zettel. */
function tsIsPayrollAdmin(int $uid, bool $isAdmin): bool {
    if (!$isAdmin || $uid <= 0) return false;
    require_once __DIR__ . '/user-restrictions.php';
    return !hasRestrictions(userRestrictions($uid));
}

/** Tab-Keys aus Benutzer.ForcedTabs (Access im Profil: „Always"). */
function tsForcedTabs(PDO $pdo, int $uid): array {
    try {
        $st = $pdo->prepare("SELECT ForcedTabs FROM Benutzer WHERE id = ?");
        $st->execute([$uid]);
        return array_values(array_filter(array_map('trim', explode(',', (string)$st->fetchColumn()))));
    } catch (Throwable $e) { return []; }   // Spalte fehlt noch (Migration 214)
}

/**
 * Automatische Regel für den Timesheets-Reiter mit Begründung (für Access im Benutzerprofil):
 * [sichtbar, Grund]. Admin der Payroll immer; sonst Timesheet-Zahlungsweg (oder früher schon Zettel gehabt).
 */
function tsTimesheetsAuto(PDO $pdo, int $uid, bool $isAdmin): array {
    if ($isAdmin) return [true, 'payroll admin'];
    if ($uid <= 0) return [false, 'not signed in'];
    $s = $pdo->prepare("SELECT PayMethod, ActiveUntil FROM PayrollProfiles WHERE BenutzerID = ?");
    $s->execute([$uid]);
    $p = $s->fetch(PDO::FETCH_ASSOC);
    $label = $p && !empty($p['PayMethod']) ? (TS_METHODS[$p['PayMethod']]['label'] ?? $p['PayMethod']) : null;
    if (!$p || tsKindFor($p['PayMethod']) !== 'timesheet') {
        // Früher einmal einen Zettel gehabt → eigene alte Zettel weiter sehen
        $h = $pdo->prepare("SELECT 1 FROM Timesheets WHERE BenutzerID = ? AND Kind = 'timesheet' LIMIT 1");
        $h->execute([$uid]);
        if ($h->fetchColumn()) return [true, 'has earlier timesheets' . ($label ? " (now: $label)" : '')];
        return [false, $label ? "paid as: $label" : 'no payment method'];
    }
    if (!empty($p['ActiveUntil']) && $p['ActiveUntil'] < tsAddDays(tsToday(), -120)) return [false, 'timesheet pay ended ' . $p['ActiveUntil']];
    return [true, "paid as: $label"];
}

function tsUserSeesTimesheets(PDO $pdo, int $uid, bool $isAdmin): bool {
    // Access im Benutzerprofil (08.11.2026): „Always" (ForcedTabs) zeigt den Reiter immer; „Never" blendet HiddenTabs aus
    if (!$isAdmin && $uid > 0 && in_array('Timesheets', tsForcedTabs($pdo, $uid), true)) return true;
    return tsTimesheetsAuto($pdo, $uid, $isAdmin)[0];
}

// ============================================================
// AUTOMATISCHES AUSFÜLLEN
// ============================================================

/** Chorsaison wie src/core/choir-season.js: SeasonStart (MM-DD) bis SeasonEnd (Corpus Christi o. Datum). */
function tsSeasonChecker(array $choirs): callable {
    $cc = null;
    foreach ($choirs as $c) if (preg_match('/church choir/i', (string)$c['Name'])) { $cc = $c; break; }
    if (!$cc) foreach ($choirs as $c) if (!empty($c['SeasonStart']) && empty($c['IgnoreSeason'])) { $cc = $c; break; }
    $startMD = substr((string)($cc['SeasonStart'] ?? '') ?: '09-01', -5);
    $endKey = (string)($cc['SeasonEnd'] ?? '') ?: 'CORPUS_CHRISTI';
    return function (string $day) use ($startMD, $endKey): bool {
        $md = substr($day, 5, 5);
        if ($md >= $startMD) return true;
        $year = (int)substr($day, 0, 4);
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $endKey)) $endISO = $year . '-' . substr($endKey, 5);
        elseif (stripos($endKey, 'corpus') !== false) $endISO = tsAddDays(tsEaster($year), 63);
        else $endISO = "$year-06-30";
        return $day <= $endISO;
    };
}

/**
 * Proben ohne Endzeit (z. B. aus der iPad-App angelegt) bekommen das Ende aus der Standard-Dauer
 * ihres Chors (Choirs → Edit → Length). Von Hand gesetzte Endzeiten bleiben unberührt.
 */
function tsFillRehearsalEnds(PDO $pdo, string $start, string $end): int {
    // Für den Verlauf vorher die betroffenen Dienste (das UPDATE selbst kennt nur ein WHERE)
    $ids = $pdo->prepare("SELECT DISTINCT d.id FROM Dienste d
                            JOIN ServiceChoirs sc ON sc.DiensteID = d.id
                            JOIN Choirs c ON c.id = sc.ChoirID
                          WHERE d.Datum BETWEEN ? AND ? AND d.Auswahl IN (5, 6) AND d.EndTime IS NULL
                            AND c.RehearsalDuration > 0 AND d.Uhrzeit REGEXP '^[0-9]{1,2}:[0-9]{2}'");
    $ids->execute([$start, $end]);
    $ids = array_map('intval', $ids->fetchAll(PDO::FETCH_COLUMN));
    if (!$ids) return 0;
    $s = $pdo->prepare("UPDATE Dienste d
                          JOIN ServiceChoirs sc ON sc.DiensteID = d.id
                          JOIN Choirs c ON c.id = sc.ChoirID
                        SET d.EndTime = TIME_FORMAT(ADDTIME(STR_TO_DATE(LEFT(d.Uhrzeit, 5), '%H:%i'), SEC_TO_TIME(c.RehearsalDuration * 60)), '%H:%i:%s')
                        WHERE d.Datum BETWEEN ? AND ? AND d.Auswahl IN (5, 6) AND d.EndTime IS NULL
                          AND c.RehearsalDuration > 0 AND d.Uhrzeit REGEXP '^[0-9]{1,2}:[0-9]{2}'");
    $s->execute([$start, $end]);
    $n = $s->rowCount();
    if ($n > 0) {
        require_once __DIR__ . '/activity-log.php';
        $after = $pdo->query("SELECT id, EndTime FROM Dienste WHERE id IN (" . implode(',', $ids) . ")")->fetchAll(PDO::FETCH_KEY_PAIR);
        foreach ($after as $id => $endTime) if ($endTime !== null) churchActivityLog($pdo, 'update', 'Dienste', (int)$id, ['EndTime' => $endTime], null, 'timesheets');
    }
    return $n;
}

/** Alle Daten, die das Ausfüllen eines Zeitraums braucht (einmal je Zeitraum laden). */
function tsLoadContext(PDO $pdo, string $start, string $end): array {
    $s = $pdo->prepare("SELECT id, Datum, Uhrzeit, EndTime, Auswahl, Feast, WithChoir, NoRehearsal, NotResponsible, AttendanceConfirmedAt,
                               BenutzerID, OrganistID, CantorStipend, OrganistStipend, CoordinatorID, SubConductorID
                        FROM Dienste WHERE Datum BETWEEN ? AND ? ORDER BY Datum, Uhrzeit, id");
    $s->execute([$start, $end]);
    $services = $s->fetchAll(PDO::FETCH_ASSOC);
    $ids = array_map(fn($d) => (int)$d['id'], $services);
    $choirsBySvc = []; $absences = []; $attendance = []; $subUsers = []; $musicians = []; $fees = [];
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $q = $pdo->prepare("SELECT DiensteID, ChoirID FROM ServiceChoirs WHERE DiensteID IN ($ph)");
        $q->execute($ids);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $choirsBySvc[(int)$r['DiensteID']][] = (string)$r['ChoirID'];
        $q = $pdo->prepare("SELECT DiensteID, BenutzerID, Status FROM Absences WHERE DiensteID IN ($ph)");
        $q->execute($ids);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $st = strtolower(trim((string)$r['Status']));
            if ($st === '' || $st === 'approved') $absences[(int)$r['DiensteID'] . '|' . (int)$r['BenutzerID']] = true;   // nur genehmigte zählen
        }
        // Abgehakte Anwesenheit — zählt erst, wenn die Messe bestätigt ist. Aushilfen (PayRole gesetzt)
        // tragen den Satz der vertretenen Person mit: ['role' => …, 'replaces' => BenutzerID].
        $q = $pdo->prepare("SELECT a.DiensteID, a.BenutzerID, a.PayRole, a.ReplacesID FROM ServiceAttendance a JOIN Dienste d ON d.id = a.DiensteID
                            WHERE a.DiensteID IN ($ph) AND d.AttendanceConfirmedAt IS NOT NULL");
        $q->execute($ids);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $attendance[(int)$r['DiensteID']][(int)$r['BenutzerID']] = !empty($r['PayRole'])
                ? ['role' => (string)$r['PayRole'], 'replaces' => (int)$r['ReplacesID']] : true;
            if (!empty($r['PayRole'])) $subUsers[(int)$r['BenutzerID']] = true;
        }
        // Zusätzliche Musiker (Hochzeit/Beerdigung): DiensteID → BenutzerID → Rolle („Violin")
        $q = $pdo->prepare("SELECT DiensteID, BenutzerID, Role FROM ServiceMusicians WHERE DiensteID IN ($ph)");
        $q->execute($ids);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $musicians[(int)$r['DiensteID']][(int)$r['BenutzerID']] = (string)$r['Role'];
        // Gage je Einsatz (Ensemble & fees, Migration 201): DiensteID → BenutzerID → Betrag — ersetzt den Satz der Person
        $q = $pdo->prepare("SELECT DiensteID, BenutzerID, Fee FROM EnsembleSeats WHERE DiensteID IN ($ph) AND Status = 'confirmed' AND BenutzerID IS NOT NULL AND Fee IS NOT NULL");
        $q->execute($ids);
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $fees[(int)$r['DiensteID']][(int)$r['BenutzerID']] = (float)$r['Fee'];
    }
    // Bezahlte Ensemble-Mitglieder: BenutzerID → ChoirID → PayRole
    $payRoles = [];
    foreach ($pdo->query("SELECT BenutzerID, ChoirID, PayRole FROM ChoirMembers WHERE PayRole IS NOT NULL AND PayRole <> ''")->fetchAll(PDO::FETCH_ASSOC) as $r)
        $payRoles[(int)$r['BenutzerID']][(string)$r['ChoirID']] = (string)$r['PayRole'];
    $choirNames = []; $choirPay = [];
    foreach ($pdo->query("SELECT id, Name, PayRate, PayAcct, PayClass FROM Choirs")->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $choirNames[(string)$r['id']] = (string)$r['Name'];
        // Gruppen-Bezahlung (Choirs.PayRate/PayAcct/PayClass) für Ensemble-Zeilen, z. B. SNE: $125, Konto 6408.05
        if ($r['PayRate'] !== null || trim((string)$r['PayAcct']) !== '' || trim((string)$r['PayClass']) !== '') {
            $choirPay[(string)$r['id']] = ['rate' => $r['PayRate'] !== null ? (float)$r['PayRate'] : null,
                                           'acct' => trim((string)$r['PayAcct']) ?: null, 'cls' => trim((string)$r['PayClass']) ?: null];
        }
    }
    // Mitgliedschaften: BenutzerID → ChoirID → bis (null = aktiv)
    $members = [];
    foreach ($pdo->query("SELECT BenutzerID, ChoirID, Active, ActiveUntil FROM ChoirMembers")->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $until = (int)$r['Active'] === 1 ? null : (substr((string)$r['ActiveUntil'], 0, 10) ?: '');
        if ($until === '') continue;
        $b = (string)$r['BenutzerID']; $c = (string)$r['ChoirID'];
        if (!isset($members[$b]) || !array_key_exists($c, $members[$b])) $members[$b][$c] = $until;
        elseif ($members[$b][$c] !== null && ($until === null || $until > $members[$b][$c])) $members[$b][$c] = $until;
    }
    $choirs = $pdo->query("SELECT id, Name, SeasonStart, SeasonEnd, IgnoreSeason FROM Choirs")->fetchAll(PDO::FETCH_ASSOC);
    $types = [];
    foreach ($pdo->query("SELECT id, Service FROM ServiceTypes")->fetchAll(PDO::FETCH_ASSOC) as $t) $types[(int)$t['id']] = (string)$t['Service'];
    $staff = [];
    foreach ($pdo->query("SELECT * FROM ChoirStaff")->fetchAll(PDO::FETCH_ASSOC) as $r) $staff[(int)$r['BenutzerID']][] = $r;
    return ['services' => $services, 'choirsBySvc' => $choirsBySvc, 'absences' => $absences,
            'attendance' => $attendance, 'subUsers' => $subUsers, 'musicians' => $musicians, 'fees' => $fees, 'payRoles' => $payRoles, 'choirNames' => $choirNames,
            'choirPay' => $choirPay,
            'members' => $members, 'inSeason' => tsSeasonChecker($choirs), 'types' => $types, 'staff' => $staff];
}

/** Kategorie eines Termintyps (ServiceTypes.Category), je Anfrage einmal geladen. */
function tsServiceTypeCategory(int $typeId): ?string {
    static $cat = null;
    if ($cat === null) {
        try { $cat = getDB()->query("SELECT id, Category FROM ServiceTypes")->fetchAll(PDO::FETCH_KEY_PAIR); }
        catch (Throwable $e) { $cat = []; }
    }
    return isset($cat[$typeId]) ? (string)$cat[$typeId] : null;
}

/** Messe im Sinne der Payroll: Typ 1–5 oder eigener Gottesdienst-Typ (ServiceTypes.Category = service,
 *  z. B. Remembrance Mass #44, seit 06.11.2026) — keine Schulmesse. */
function tsIsMassType(int $a): bool {
    return in_array($a, TS_MASS_TYPES, true) || ($a !== SVC_SCHOOL && tsServiceTypeCategory($a) === 'service');
}

/** Darf der Termin zusätzliche Musiker haben? TS_EXTRA_MUSICIAN_TYPES plus eigene Gottesdienst-Typen (wie Messen). */
function tsAllowsExtraMusicians(int $a): bool {
    return in_array($a, TS_EXTRA_MUSICIAN_TYPES, true) || tsIsMassType($a);
}

/** Section-Leader-Art eines Dienstes wie Payments.js getEventType: 'service' | 'rehearsal' | null. */
function tsLeaderEventKind(array $d): ?string {
    $a = (int)$d['Auswahl'];
    if (in_array($a, [SVC_FUNERAL, SVC_WEDDING, SVC_SCHOOL], true)) return null;
    if ($a >= 1 && $a <= 4) return !empty($d['WithChoir']) ? 'service' : null;
    // Weitere Gottesdienst-Typen (ServiceTypes.Category = service, z. B. Remembrance Mass #44, seit 05.11.2026):
    // wie eine Messe — mit Chor singen die Section Leader
    if (tsServiceTypeCategory($a) === 'service') return !empty($d['WithChoir']) ? 'service' : null;
    // Konzerte nur mit eigenem Chor („With choir“) — externe Konzerte (Vermietungen aus Concerts)
    // und Orgelkonzerte haben nichts mit unseren Section Leadern zu tun (23.11.2026)
    if ($a === 9) return !empty($d['WithChoir']) ? 'service' : null;
    if ($a === 5 || $a === 6) return empty($d['NoRehearsal']) ? 'rehearsal' : null;
    return null;
}

/** Rolle für Kantor/Organist bei einem Dienst — null = kommt nicht auf den Zettel.
 *  $slSing: singen bei diesem Dienst die Section Leader (Chor aus „Section Leaders sing with")?
 *  Bei den Ensembles (Parish Ensemble 8:30, Sunday Night 5 PM) nicht — dort bleibt der Kantor bezahlt. */
function tsDutyRole(array $d, string $role, bool $slSing = true): ?string {
    if (!empty($d['NotResponsible'])) return null;
    $a = (int)$d['Auswahl'];
    if ($a === SVC_FUNERAL) return 'funeral';
    if ($a === SVC_WEDDING || $a === SVC_QUINCEANERA) return 'wedding';
    if ($a === 5 || $a === 6) return ($role === 'organist' && empty($d['NoRehearsal'])) ? 'organist_rehearsal' : null;
    // Die Ignatius-Regel „Messe mit Chor → kein Kantor“ gilt bei OLQA nicht (08.11.2026): der Kantor bekommt immer seine Zeile,
    // ist er im selben Gottesdienst auch Section Leader, bleibt die höhere Rate (tsAutoLines)
    return $role;
}

function tsEventName(array $d, array $types): string {
    $a = (int)$d['Auswahl'];
    $label = match ($a) {
        1, 2, 3, 4 => 'Mass',
        5 => 'Choir Rehearsal',
        6 => 'Section Leader Rehearsal',
        7 => 'Funeral',
        8 => 'Wedding',
        default => $types[$a] ?? 'Service',
    };
    if (in_array($a, [5, 6], true) && stripos((string)$d['Feast'], 'rehearsal') !== false) $label = trim((string)$d['Feast']);
    $t = tsTime((string)$d['Uhrzeit']);
    return trim(($t ? tsFmtTime12($t) . ' ' : '') . $label);
}

/**
 * Soll-Zeilen einer Person für einen Zeitraum. Schlüssel: "DiensteID|Rolle".
 * Regeln wie die bisherige Payroll (Section Leader: Saison/Chorzugehörigkeit, genehmigte
 * Abwesenheit; Kantor/Organist: Stipend-Häkchen), aber Beerdigungen und Hochzeiten KOMMEN auf den
 * Zettel (Codes 7/8). Exempt: nur diese Extras.
 */
function tsAutoLines(array $ctx, array $cfg, array $codes, array $person): array {
    $uid = (int)$person['BenutzerID'];
    $method = (string)$person['PayMethod'];
    $extrasOnly = TS_METHODS[$method]['extrasOnly'] ?? false;
    $isAp = tsKindFor($method) === 'check_request';
    $lines = [];
    $paidSlots = [];

    $add = function (array $d, string $role, array $opt = []) use (&$lines, $cfg, $codes, $person, $ctx, $isAp) {
        // Seit 04.11.2026: feste Rate je Rolle (TS_ROLE_RATE), keine Codes je Person mehr
        $code = (string)($opt['code'] ?? tsRoleCode($role));
        if (!isset($codes[$code]) || !tsCodeOwnedBy($codes[$code], (int)$person['BenutzerID'])) $code = 'Default';   // fremde persönliche Codes nie
        [$rate, $type] = tsResolveRate($codes, $person, $code);
        // Satz der Person (Employee Database) zuerst — Gruppen-Satz nur ohne eigenen Satz
        // Gage je Einsatz (Ensemble & fees) schlägt dagegen jeden Satz (16.12.2026, Nutzer: Special-Gage schlägt alle anderen Werte)
        if (isset($opt['fee']) && $opt['fee'] !== null) { $rate = (float)$opt['fee']; $type = 'event'; }
        elseif ($rate === null && isset($opt['rate']) && $opt['rate'] !== null) { $rate = (float)$opt['rate']; $type = 'event'; }
        $cat = $opt['cat'] ?? TS_ROLE_CATEGORY[$role] ?? 'service';
        $t = tsTime((string)$d['Uhrzeit']);
        $start = $end = null;
        if ($t) {
            $st = $cfg['standardTimes'][$cat] ?? ['before' => 0, 'after' => 60];
            if (isset($opt['before']) && $opt['before'] !== null) $st['before'] = $opt['before'];
            if (isset($opt['after']) && $opt['after'] !== null) $st['after'] = $opt['after'];
            $start = tsFromMinutes(tsMinutes($t) - (int)$st['before']);
            if ($cat === 'rehearsal') {
                // Proben: bis zum Ende der Probe (Dienste.EndTime, sonst 90 Min.) plus Minuten danach
                $probeEnd = tsTime((string)($d['EndTime'] ?? '')) ?? tsFromMinutes(tsMinutes($t) + 90);
                $end = tsFromMinutes(tsMinutes($probeEnd) + (int)$st['after']);
            } else {
                $end = tsFromMinutes(tsMinutes($t) + (int)$st['after']);
            }
        }
        $hours = tsCalcHours($start, $end);
        $name = tsEventName($d, $ctx['types']);
        // keine Zusätze in Klammern (Stimme, Vertretung, Gruppe, „Organist") — der Code sagt genug (04.11.2026)
        $acct = $cls = null;
        if ($isAp) {
            // Konto: Gruppe (Choirs.PayAcct) → Rolle → Kategorie
            $roleAcct = trim((string)($cfg['apAccounts'][$role]['acct'] ?? '')) ?: null;
            $roleCls = trim((string)($cfg['apAccounts'][$role]['cls'] ?? '')) ?: null;
            // Konto: Gruppe (Choirs.PayAcct) → Lohnart (PayCodes.Acct) → Rolle → Kategorie
            $codeAcct = trim((string)($codes[$code]['Acct'] ?? '')) ?: null;
            $codeCls = trim((string)($codes[$code]['ClassCode'] ?? '')) ?: null;
            $acct = $opt['acct'] ?? $codeAcct ?? $roleAcct ?? ($cfg['apAccounts'][$cat]['acct'] ?? null);
            $cls = $opt['cls'] ?? $codeCls ?? $roleCls ?? ($cfg['apAccounts'][$cat]['cls'] ?? null);
        }
        $lines[(int)$d['id'] . '|' . $role] = [
            'DiensteID' => (int)$d['id'], 'Role' => $role,
            'EventDate' => substr((string)$d['Datum'], 0, 10), 'EventName' => $name,
            'Code' => $code, 'Rate' => $rate, 'RateType' => $type,
            'StartTime' => $start, 'EndTime' => $end, 'Hours' => $hours,
            'Amount' => tsCalcAmount($rate, $type, $hours),
            'Acct' => $acct ?: null, 'ClassCode' => $cls ?: null,
        ];
    };

    // Teil 1: Section Leader (Chor-Dienste und Proben)
    if (!$extrasOnly && !empty($person['SectionLeader'])) {
        foreach ($ctx['services'] as $d) {
            $kind = tsLeaderEventKind($d);
            if (!$kind) continue;
            $day = substr((string)$d['Datum'], 0, 10);
            if (!tsPersonActiveOn($person, $day)) continue;
            // Nur Dienste der Chöre, in denen Section Leader singen (z. B. nicht die Kinderchor-Probe)
            $svcChoirs = $ctx['choirsBySvc'][(int)$d['id']] ?? [];
            if ($cfg['slChoirs'] && $svcChoirs && !array_intersect($svcChoirs, $cfg['slChoirs'])) continue;
            if (!($ctx['inSeason'])($day)) {
                $mine = $ctx['members'][(string)$uid] ?? [];
                $ok = false;
                foreach ($ctx['choirsBySvc'][(int)$d['id']] ?? [] as $cid) {
                    if (array_key_exists($cid, $mine) && ($mine[$cid] === null || $day <= $mine[$cid])) { $ok = true; break; }
                }
                if (!$ok) continue;
            }
            if (isset($ctx['absences'][(int)$d['id'] . '|' . $uid])) continue;
            // Anwesenheit bestätigt → nur wer abgehakt ist (nicht vertreten). Ohne Bestätigung wie bisher.
            if (!empty($d['AttendanceConfirmedAt']) && ($ctx['attendance'][(int)$d['id']][$uid] ?? null) !== true) continue;
            $add($d, $kind === 'service' ? 'section_leader' : 'section_leader_rehearsal');
            $paidSlots[$day . '|' . (tsTime((string)$d['Uhrzeit']) ?? '')] = true;
        }
    }

    // Teil 2: Kantor und Organist (inkl. Beerdigungen/Hochzeiten)
    foreach ($ctx['services'] as $d) {
        foreach (['cantor' => ['BenutzerID', 'CantorStipend'], 'organist' => ['OrganistID', 'OrganistStipend']] as $baseRole => [$field, $stipend]) {
            if ((int)$d[$field] !== $uid) continue;
            $svcChoirs = $ctx['choirsBySvc'][(int)$d['id']] ?? [];
            $slSing = !$cfg['slChoirs'] || !$svcChoirs || (bool)array_intersect($svcChoirs, $cfg['slChoirs']);
            $role = tsDutyRole($d, $baseRole, $slSing);
            $day = substr((string)$d['Datum'], 0, 10);
            if (!$role) continue;
            if ($extrasOnly && !in_array($role, TS_EXTRA_ROLES, true)) continue;
            if (!tsPersonActiveOn($person, $day)) continue;
            // Stipend-Häkchen: ausdrücklich „nein" → nie. Leer → Staff nur bei Extras.
            if ($d[$stipend] !== null && $d[$stipend] !== '' && (int)$d[$stipend] === 0) continue;
            if (($d[$stipend] === null || $d[$stipend] === '') && !empty($person['Staff']) && !in_array($role, TS_EXTRA_ROLES, true)) continue;
            // Singt schon als Section Leader: beide Zeilen entstehen, unten bleibt nur die höher bezahlte (08.11.2026)
            $add($d, $role);
        }
    }

    // Teil 2b: bezahlte Ensemble-Mitglieder (ChoirMembers.PayRole) — nur, wenn nach der Messe abgehakt
    // und bestätigt. Wer in der Messe als Kantor eingetragen ist, bekommt nur die Kantor-Zeile.
    // Aushilfen stehen nicht in der Gruppe: Satz und Chor kommen von der Person, die sie vertreten.
    if (!$extrasOnly && (!empty($ctx['payRoles'][$uid]) || !empty($ctx['subUsers'][$uid]))) {
        foreach ($ctx['services'] as $d) {
            $sid = (int)$d['id'];
            $att = $ctx['attendance'][$sid][$uid] ?? null;
            if (empty($att)) continue;
            $role = $choir = null;
            $payer = is_array($att) ? $att['replaces'] : $uid;
            foreach ($ctx['choirsBySvc'][$sid] ?? [] as $cid) {
                if (!empty($ctx['payRoles'][$payer][$cid])) { $role = $ctx['payRoles'][$payer][$cid]; $choir = $cid; break; }
            }
            if (is_array($att)) $role = $att['role'];   // festgehaltener Satz gilt, auch wenn die Gruppe sich später ändert
            if (is_array($att) && $role === TS_SL_SUB_ROLE) {
                $kind = tsLeaderEventKind($d);
                if (!$kind || isset($lines[$sid . '|section_leader']) || isset($lines[$sid . '|section_leader_rehearsal'])) continue;
                if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
                $add($d, $kind === 'service' ? 'section_leader' : 'section_leader_rehearsal');
                continue;
            }
            if (!$role || !isset(TS_MEMBER_PAY_ROLES[$role])) continue;
            if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
            if (isset($lines[$sid . '|' . $role])) continue;
            $pay = $role === 'ensemble' ? ($ctx['choirPay'][$choir] ?? null) : null;
            // Bezahlte Sänger in einem Section-Leader-Chor (z. B. Church Choir) = Rate Section Leader (04.11.2026)
            $slGroup = $role === 'ensemble' && in_array((string)$choir, array_map('strval', $cfg['slChoirs'] ?? []), true);
            $add($d, $role, ['suffix' => $ctx['choirNames'][$choir] ?? ''] + ($slGroup ? ['code' => '1'] : []) + ($pay ? array_filter($pay, fn($v) => $v !== null) : []));
        }
    }

    // Teil 2c: zusätzliche Musiker/Substitutes (ServiceMusicians) — sobald eingetragen, nach dem Bestätigen nur abgehakt
    // → Ensemble- bzw. Wedding-/Funeral-Zeile zum eigenen Satz (Profil, z. B. Code 7/8/9).
    // Gilt auch für Exempt-Mitarbeiter (Wedding/Funeral sind Extras). Wer als Kantor/Organist des
    // Termins schon eine Zeile hat, bekommt keine zweite.
    foreach ($ctx['services'] as $d) {
        $sid = (int)$d['id'];
        if (!isset($ctx['musicians'][$sid][$uid])) continue;
        // Wie bei den Section Leadern (15.10.2026): eingetragen = schon auf dem Zettel; nach „Confirm" nur, wer abgehakt ist.
        // Wird die Person wieder ausgetragen, nimmt der Abgleich (tsSyncSheet) die unveränderte Zeile wieder heraus.
        if (!empty($d['AttendanceConfirmedAt']) && empty($ctx['attendance'][$sid][$uid])) continue;
        // Messe/Chorprobe: zusätzliche Instrumente → Ensemble-Zeile (nicht für Exempt-Mitarbeiter, nicht doppelt
        // neben Kantor/Organist/Ensemble/Section Leader desselben Termins)
        if (tsIsMassType((int)$d['Auswahl'])) {
            if ($extrasOnly) continue;
            if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
            $add($d, 'ensemble', ['suffix' => $ctx['musicians'][$sid][$uid], 'fee' => $ctx['fees'][$sid][$uid] ?? null]);
            continue;
        }
        $role = tsDutyRole($d, 'cantor');
        if (!in_array($role, ['wedding', 'funeral'], true)) continue;
        if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
        if (isset($lines[$sid . '|' . $role])) continue;
        $add($d, $role, ['suffix' => $ctx['musicians'][$sid][$uid], 'fee' => $ctx['fees'][$sid][$uid] ?? null]);
    }

    // Mehrere Aufgaben in derselben Messe (Section Leader, Kantor, Organist, Ensemble, Aushilfe):
    // es gilt nur die höchste Rate, also bleibt je Gottesdienst (DiensteID) die Zeile mit dem höchsten Betrag (08.11.2026).
    // Chorleitung (Teil 3) und Event coordination (Teil 4) kommen weiter zusätzlich.
    $best = [];
    foreach ($lines as $k => $l) {
        $slot = (int)$l['DiensteID'];
        $amt = $l['Amount'] === null ? -1.0 : (float)$l['Amount'];
        if (!isset($best[$slot]) || $amt > $best[$slot][1]) $best[$slot] = [$k, $amt];   // Gleichstand: die erste (Section Leader) bleibt
    }
    $keep = array_flip(array_column($best, 0));
    $lines = array_intersect_key($lines, $keep);

    // Teil 3: Chorleitung — jede Probe/jeder Dienst, dem der Chor zugeordnet ist (ausgefallene Proben und
    // genehmigte Abwesenheiten nicht). Zeiten je Chor, sonst die Standardzeiten.
    if (!$extrasOnly) {
        foreach ($ctx['staff'][$uid] ?? [] as $st) {
            foreach ($ctx['services'] as $d) {
                if (!in_array((string)$st['ChoirID'], $ctx['choirsBySvc'][(int)$d['id']] ?? [], true)) continue;
                $a = (int)$d['Auswahl'];
                $isReh = $a === 5 || $a === 6;
                if ($isReh && !empty($d['NoRehearsal'])) continue;
                if (!empty($d['NotResponsible'])) continue;
                // Dirigier-Vertretung eingetragen → die Leitung bekommt für diesen Termin keine Zeile
                if ($st['Function'] === 'director' && !empty($d['SubConductorID']) && (int)$d['SubConductorID'] !== $uid) continue;
                $day = substr((string)$d['Datum'], 0, 10);
                if (!tsPersonActiveOn($person, $day)) continue;
                if (isset($ctx['absences'][(int)$d['id'] . '|' . $uid])) continue;
                $role = 'choir_' . $st['Function'];
                if (isset($lines[(int)$d['id'] . '|' . $role])) continue;
                $add($d, $role, [
                    'code' => $st['Code'] ?: null,
                    'cat' => $isReh ? 'rehearsal' : 'service',
                    'before' => $isReh ? $st['RehBefore'] : $st['SvcBefore'],
                    'after' => $isReh ? $st['RehAfter'] : $st['SvcAfter'],
                ]);
            }
        }
    }

    // Teil 3b: Dirigier-Vertretung (Dienste.SubConductorID, 22.11.2026) — auch für Exempt-Mitarbeiter (Extra)
    foreach ($ctx['services'] as $d) {
        if ((int)($d['SubConductorID'] ?? 0) !== $uid) continue;
        $a = (int)$d['Auswahl'];
        $isReh = $a === 5 || $a === 6;
        if ($isReh && !empty($d['NoRehearsal'])) continue;
        if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
        if (isset($lines[(int)$d['id'] . '|choir_director'])) continue;
        $add($d, 'sub_conductor', ['cat' => $isReh ? 'rehearsal' : 'service']);
    }

    // Teil 4: Event coordination (seit 04.11.2026) — wer in Services als Coordinator eingetragen ist (Dienste.CoordinatorID)
    foreach ($ctx['services'] as $d) {
        if ((int)($d['CoordinatorID'] ?? 0) !== $uid) continue;
        if (!tsPersonActiveOn($person, substr((string)$d['Datum'], 0, 10))) continue;
        $add($d, 'event_coordinator');
    }

    uasort($lines, fn($a, $b) => [$a['EventDate'], $a['StartTime'] ?? '', $a['DiensteID']] <=> [$b['EventDate'], $b['StartTime'] ?? '', $b['DiensteID']]);
    return $lines;
}

/** Felder, die der Admin-Vergleich zeigt (Stand beim automatischen Ausfüllen). */
function tsAutoSnapshot(array $l): string {
    return json_encode([
        'EventDate' => $l['EventDate'], 'EventName' => $l['EventName'], 'Code' => $l['Code'],
        'StartTime' => $l['StartTime'], 'EndTime' => $l['EndTime'], 'Hours' => tsNum($l['Hours']),
        'Amount' => tsNum($l['Amount']), 'Rate' => tsNum($l['Rate']),
        'Acct' => $l['Acct'] ?? null, 'ClassCode' => $l['ClassCode'] ?? null,
    ], JSON_UNESCAPED_UNICODE);
}

/**
 * Automatische Zeilen eines Entwurfs abgleichen. Unveränderte Zeilen folgen dem Dienstplan;
 * geänderte behalten die Werte des Mitarbeiters (nur der Vergleichsstand wandert mit).
 * @return bool true, wenn sich etwas geändert hat
 */
function tsSyncSheet(PDO $pdo, int $sheetId, array $auto): bool {
    $s = $pdo->prepare("SELECT * FROM TimesheetLines WHERE TimesheetID = ? AND Source = 'auto'");
    $s->execute([$sheetId]);
    $existing = [];
    foreach ($s->fetchAll(PDO::FETCH_ASSOC) as $r) $existing[(int)$r['DiensteID'] . '|' . $r['Role']] = $r;
    $changed = false;

    $cols = ['EventDate', 'EventName', 'Code', 'Rate', 'RateType', 'StartTime', 'EndTime', 'Hours', 'Amount', 'Acct', 'ClassCode'];
    foreach ($auto as $key => $l) {
        $snap = tsAutoSnapshot($l);
        if (isset($existing[$key])) {
            $row = $existing[$key];
            unset($existing[$key]);
            if ($row['EditedBy'] === null && !(int)$row['Deleted']) {
                if ($row['AutoValues'] === $snap) continue;
                $set = implode(', ', array_map(fn($c) => "$c = ?", $cols));
                $pdo->prepare("UPDATE TimesheetLines SET $set, AutoValues = ?, modified_at = NOW(), modified_by = 'auto' WHERE id = ?")
                    ->execute([...array_map(fn($c) => $l[$c], $cols), $snap, $row['id']]);
                $changed = true;
            } elseif ($row['AutoValues'] !== $snap) {
                $pdo->prepare("UPDATE TimesheetLines SET AutoValues = ?, modified_at = NOW() WHERE id = ?")->execute([$snap, $row['id']]);
                $changed = true;
            }
        } else {
            $pdo->prepare("INSERT INTO TimesheetLines (TimesheetID, DiensteID, Role, Source, " . implode(', ', $cols) . ", AutoValues, created_at, modified_by)
                           VALUES (?, ?, ?, 'auto', " . implode(', ', array_fill(0, count($cols), '?')) . ", ?, NOW(), 'auto')")
                ->execute([$sheetId, $l['DiensteID'], $l['Role'], ...array_map(fn($c) => $l[$c], $cols), $snap]);
            $changed = true;
        }
    }
    // Nicht mehr im Dienstplan: unveränderte/gelöschte Zeilen weg, geänderte bleiben als eigene Zeile
    foreach ($existing as $row) {
        if ($row['EditedBy'] === null || (int)$row['Deleted']) {
            $pdo->prepare("DELETE FROM TimesheetLines WHERE id = ?")->execute([$row['id']]);
        } else {
            $pdo->prepare("UPDATE TimesheetLines SET Source = 'manual', AutoValues = NULL, modified_at = NOW() WHERE id = ?")->execute([$row['id']]);
        }
        $changed = true;
    }
    return $changed;
}

/**
 * Entwürfe eines Zeitraums anlegen und abgleichen. Nur offene Zeiträume, nur Entwürfe ohne
 * Unterschrift. Ohne Einsätze wird kein neuer Zettel angelegt (kann man von Hand anlegen).
 */
function tsEnsurePeriod(PDO $pdo, array $cfg, array $period, ?int $onlyUser = null): int {
    if ($period['Status'] !== 'open') return 0;
    $lock = 'ts_ensure_' . (int)$period['id'];
    $got = $pdo->query("SELECT GET_LOCK(" . $pdo->quote($lock) . ", 10)")->fetchColumn();
    if (!$got) return 0;
    $n = 0;
    try {
        $people = array_filter(tsProfilesWithMethod($pdo, $onlyUser),
            fn($p) => tsMethodActiveIn($p, $period['StartDate'], $period['EndDate']));
        // Zahlungsweg inzwischen umgestellt (z. B. Check Request → Timesheet ab dem nächsten Zeitraum): offene Zettel
        // dieses Zeitraums gleichen weiter nach ihrem eigenen Zahlungsweg ab, damit Nachträge (Anwesenheit) ankommen (08.11.2026)
        $have = array_map(fn($p) => (int)$p['BenutzerID'], $people);
        $os = $pdo->prepare("SELECT BenutzerID, PayMethod FROM Timesheets WHERE PeriodID = ? AND Status = 'draft' AND EmployeeSignedAt IS NULL AND PayMethod IS NOT NULL"
                          . ($onlyUser ? " AND BenutzerID = ?" : ''));
        $os->execute($onlyUser ? [$period['id'], $onlyUser] : [$period['id']]);
        foreach ($os->fetchAll(PDO::FETCH_ASSOC) as $o) {
            if (in_array((int)$o['BenutzerID'], $have, true) || !isset(TS_METHODS[$o['PayMethod']])) continue;
            $base = tsProfilesWithMethod($pdo, (int)$o['BenutzerID'])[0] ?? null;
            if (!$base) continue;
            $people[] = ['PayMethod' => $o['PayMethod'], 'ActiveFrom' => null, 'ActiveUntil' => null] + $base;
            $have[] = (int)$o['BenutzerID'];
        }
        if (!$people) return 0;
        tsFillRehearsalEnds($pdo, $period['StartDate'], $period['EndDate']);
        $ctx = tsLoadContext($pdo, $period['StartDate'], $period['EndDate']);
        $codes = tsCodes($pdo);
        $find = $pdo->prepare("SELECT id, Status, EmployeeSignedAt FROM Timesheets WHERE PeriodID = ? AND BenutzerID = ? AND Kind = ?");
        foreach ($people as $p) {
            $kind = tsKindFor($p['PayMethod']);
            $lines = tsAutoLines($ctx, $cfg, $codes, $p);
            $find->execute([$period['id'], $p['BenutzerID'], $kind]);
            $sheet = $find->fetch(PDO::FETCH_ASSOC);
            if (!$sheet && !$lines) continue;
            $pdo->beginTransaction();
            try {
                if (!$sheet) {
                    $pdo->prepare("INSERT INTO Timesheets (PeriodID, BenutzerID, Kind, Status, PayMethod, EmployeeName, created_at, modified_by)
                                   VALUES (?, ?, ?, 'draft', ?, ?, NOW(), 'auto')")
                        ->execute([$period['id'], $p['BenutzerID'], $kind, $p['PayMethod'], tsLegalName($p)]);
                    $sheet = ['id' => (int)$pdo->lastInsertId(), 'Status' => 'draft', 'EmployeeSignedAt' => null];
                    $n++;
                }
                if ($sheet['Status'] === 'draft' && !$sheet['EmployeeSignedAt']) {
                    if (tsSyncSheet($pdo, (int)$sheet['id'], $lines)) $n++;
                }
                $pdo->commit();
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                tsLog("ensure period #{$period['id']} user #{$p['BenutzerID']}: " . $e->getMessage());
            }
        }
    } finally {
        $pdo->query("SELECT RELEASE_LOCK(" . $pdo->quote($lock) . ")");
    }
    return $n;
}

// ============================================================
// ZETTEL LESEN
// ============================================================

function tsSheetRow(PDO $pdo, int $id): ?array {
    $s = $pdo->prepare("SELECT t.*, p.StartDate, p.EndDate, p.Deadline, p.DeadlineTime, p.Status AS PeriodStatus,
                               CONCAT_WS(' ', b.Vorname, b.Nachname) AS PersonName, b.Email AS PersonEmail, b.Phone AS PersonPhone,
                               CONCAT_WS(' ', a.Vorname, a.Nachname) AS ApproverName,
                               CONCAT_WS(' ', r.Vorname, r.Nachname) AS RequesterName
                        FROM Timesheets t
                        JOIN PayPeriods p ON p.id = t.PeriodID
                        LEFT JOIN Benutzer b ON b.id = t.BenutzerID
                        LEFT JOIN Benutzer a ON a.id = t.ApprovedBy
                        LEFT JOIN Benutzer r ON r.id = t.RequestedBy
                        WHERE t.id = ?");
    $s->execute([$id]);
    $row = $s->fetch(PDO::FETCH_ASSOC) ?: null;
    // Ausnahme je Zettel (05.12.2026, Migration 246): trotz geschlossenem Zeitraum offen bis KeepOpenUntil
    // (Pfarrei-Zeit), z. B. wer krank ist und später unterschreibt. Gilt überall, wo PeriodStatus geprüft wird.
    if ($row && $row['PeriodStatus'] !== 'open' && !empty($row['KeepOpenUntil'])
        && church_now() <= new DateTimeImmutable((string)$row['KeepOpenUntil'], church_tz())) {
        $row['PeriodStatus'] = 'open';
        $row['KeptOpen'] = true;
    }
    return $row;
}

function tsLines(PDO $pdo, int $sheetId): array {
    $s = $pdo->prepare("SELECT * FROM TimesheetLines WHERE TimesheetID = ?
                        ORDER BY EventDate IS NULL, EventDate, StartTime IS NULL, StartTime, id");
    $s->execute([$sheetId]);
    return $s->fetchAll(PDO::FETCH_ASSOC);
}

/** Hash des unterschriebenen Inhalts: Kopf + alle nicht gelöschten Zeilen. */
function tsContentHash(array $sheet, array $lines): string {
    $body = [];
    $active = array_values(array_filter($lines, fn($l) => !(int)$l['Deleted']));
    usort($active, fn($a, $b) => (int)$a['id'] <=> (int)$b['id']);
    foreach ($active as $l) {
        $row = [(int)$l['id'], $l['EventDate'], $l['EventName'], $l['Code'], tsNum($l['Rate']), $l['StartTime'], $l['EndTime'],
                tsNum($l['Hours']), tsNum($l['Amount']), $l['Note'], $l['Acct'], $l['ClassCode']];
        if ((int)($l['Sick'] ?? 0)) $row[] = 'sick';   // nur wenn gesetzt: ältere Unterschriften bleiben gültig (29.11.2026)
        $body[] = $row;
    }
    return hash('sha256', json_encode([(int)$sheet['id'], (int)$sheet['PeriodID'], (int)$sheet['BenutzerID'], $sheet['Kind'], $body], JSON_UNESCAPED_UNICODE));
}

/** Art der Abweichung einer Zeile zum automatischen Stand: null | added | deleted | changed (+ Felder). */
function tsLineDiff(array $l): array {
    if ((int)$l['Deleted']) return ['state' => 'deleted', 'fields' => []];
    if ($l['Source'] !== 'auto' || $l['AutoValues'] === null) return ['state' => 'added', 'fields' => []];
    $auto = json_decode((string)$l['AutoValues'], true) ?: [];
    $fields = [];
    foreach (['EventDate', 'EventName', 'Code', 'StartTime', 'EndTime', 'Hours', 'Amount', 'Acct', 'ClassCode'] as $f) {
        $cur = in_array($f, ['Hours', 'Amount'], true) ? tsNum($l[$f]) : ($l[$f] ?? null);
        $old = $auto[$f] ?? null;
        if ((string)$cur !== (string)$old) $fields[$f] = $old;
    }
    // Sick leave: der Dienstplan kennt keine Krankheit (Schnappschuss ohne Sick = 0)
    if ((int)($l['Sick'] ?? 0) !== (int)($auto['Sick'] ?? 0)) $fields['Sick'] = (int)($auto['Sick'] ?? 0);
    return ['state' => $fields ? 'changed' : null, 'fields' => $fields];
}

/** Sick leave (29.11.2026): Haken „Sick“ auf der Zeile — Code und Satz bleiben (Section Leader bekommt seinen Satz).
 *  Alte Zeilen mit dem abgeschalteten Stunden-Code „Sick“ zählen mit. */
function tsLineIsSick(array $l): bool {
    return (int)($l['Sick'] ?? 0) === 1 || (string)($l['Code'] ?? '') === 'Sick';
}

/**
 * Wie oft eine Person Sick leave genommen hat: Zeilen aller ihrer Zettel (auch offene Entwürfe), ohne gestrichene.
 * Erstmal nur Zählen je Kalenderjahr; Anspruch/Guthaben kommt später (Nutzer 29.11.2026).
 */
function tsSickLeave(PDO $pdo, int $uid, int $year): array {
    $st = $pdo->prepare("SELECT l.EventDate, l.Hours FROM TimesheetLines l JOIN Timesheets t ON t.id = l.TimesheetID
                         WHERE t.BenutzerID = ? AND l.Deleted = 0 AND (l.Sick = 1 OR l.Code = 'Sick') AND YEAR(l.EventDate) = ?
                         ORDER BY l.EventDate");
    $st->execute([$uid, $year]);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    $dates = array_values(array_unique(array_column($rows, 'EventDate')));
    return [
        'year'  => $year,
        'count' => count($rows),
        'days'  => count($dates),
        'hours' => round(array_sum(array_map(fn($r) => (float)$r['Hours'], $rows)), 2),
        'dates' => $dates,
    ];
}

/** Zusammenfassung je Code (wie der untere Teil des Formulars). */
/** Summen je Code; alle Raten, die die Person in der Employee Database hat, erscheinen auch ohne Einträge (04.11.2026). */
function tsCodeSummary(array $lines, array $personRates = []): array {
    $out = [];
    foreach (TS_EDB_RATE_COLUMNS as $code) {
        if ((float)($personRates[$code] ?? 0) > 0) $out[(string)$code] = ['count' => 0, 'sick' => 0, 'hours' => 0.0, 'amount' => 0.0, 'amountMissing' => false];
    }
    foreach ($lines as $l) {
        if ((int)$l['Deleted']) continue;
        $c = (string)$l['Code'];
        $out[$c] ??= ['count' => 0, 'sick' => 0, 'hours' => 0.0, 'amount' => 0.0, 'amountMissing' => false];
        $out[$c]['count']++;
        if (tsLineIsSick($l)) $out[$c]['sick']++;
        $out[$c]['hours'] = round($out[$c]['hours'] + (float)$l['Hours'], 2);
        if ($l['Amount'] === null) $out[$c]['amountMissing'] = true;
        $out[$c]['amount'] = round($out[$c]['amount'] + (float)$l['Amount'], 2);
    }
    return $out;
}

function tsCanView(array $sheet, int $userId, bool $isAdmin): bool {
    return $isAdmin || (int)$sheet['BenutzerID'] === $userId;
}

/**
 * Frist der Mitarbeiter vorbei? (PayPeriods.Deadline + Uhrzeit aus den Einstellungen, Ortszeit der Kirche)
 * Danach ist ein Entwurf für den Mitarbeiter gesperrt — wieder offen nur, wenn der Music Director ihn zurückgibt
 * (Status „returned“). Nutzerwunsch 15.10.2026.
 */
function tsDeadlinePassed(array $sheet): bool {
    if (empty($sheet['Deadline'])) return false;
    $now = church_now();
    // Persönlicher Link vom Music Director (19.11.2026): Frist dieser Person bis zum Ablauf des Links verlängert
    if (!empty($sheet['DeadlineUntil']) && $now <= new DateTimeImmutable((string)$sheet['DeadlineUntil'], church_tz())) return false;
    if (!empty($sheet['KeptOpen'])) return false;   // Ausnahme trotz geschlossenem Zeitraum (tsSheetRow)
    $time = tsValidTime($sheet['DeadlineTime'] ?? '') ?: (tsConfig(getDB())['deadlineTime'] ?: '23:59');
    return $now > new DateTimeImmutable(substr((string)$sheet['Deadline'], 0, 10) . " $time", church_tz());
}

/** Wer darf gerade Zeilen ändern? */
function tsCanEdit(array $sheet, int $userId, bool $isAdmin): bool {
    if ($sheet['PeriodStatus'] !== 'open') return false;
    if ($isAdmin) return in_array($sheet['Status'], ['draft', 'returned', 'submitted'], true);
    if ($sheet['Status'] === 'draft' && tsDeadlinePassed($sheet)) return false;   // nach der Frist nur noch zurückgegebene
    return (int)$sheet['BenutzerID'] === $userId && $sheet['Kind'] === 'timesheet'
        && in_array($sheet['Status'], ['draft', 'returned'], true);
}

/** Vollständiger Zettel für die Anzeige. Unterschrift-Bilder nur mitsenden, wenn gewünscht. */
function tsSheetFull(PDO $pdo, int $id, int $userId, bool $isAdmin): array {
    $sheet = tsSheetRow($pdo, $id) ?? tsFail('Timesheet not found.', 404);
    if (!tsCanView($sheet, $userId, $isAdmin)) tsFail('Not your timesheet.', 403);
    $lines = tsLines($pdo, $id);
    $hash = tsContentHash($sheet, $lines);
    foreach ($lines as &$l) $l['diff'] = tsLineDiff($l);
    unset($l);
    $profile = tsProfile($pdo, (int)$sheet['BenutzerID']) ?? [];
    $sheet['employeeSignatureValid'] = $sheet['EmployeeHash'] !== null && hash_equals($sheet['EmployeeHash'], $hash);
    $sheet['supervisorSignatureValid'] = $sheet['SupervisorHash'] !== null && hash_equals($sheet['SupervisorHash'], $hash);
    $sheet['canEdit'] = tsCanEdit($sheet, $userId, $isAdmin);
    $sheet['deadlinePassed'] = tsDeadlinePassed($sheet);
    $sheet['isOwner'] = (int)$sheet['BenutzerID'] === $userId;
    // Jeder Zettel behält seinen Namen (EmployeeName), z. B. Firmenname auf alten Check Requests (08.11.2026)
    $sheet['legalName'] = trim((string)($sheet['EmployeeName'] ?? '')) !== '' ? trim((string)$sheet['EmployeeName']) : tsLegalName($profile ?: ['Vorname' => $sheet['PersonName']]);
    $sheet['WaitingFor'] = tsWaitingForLeader($pdo, $sheet, (string)$sheet['StartDate']);
    if ($isAdmin) $sheet['personalLink'] = tsLastPersonalLink($pdo, (int)$sheet['BenutzerID'], (string)$sheet['StartDate']);
    return [
        'sheet'   => $sheet,
        'lines'   => $lines,
        'summary' => tsCodeSummary($lines, tsRatesAll($pdo, true)[(int)$sheet['BenutzerID']] ?? []),
        'person'  => array_intersect_key($profile, array_flip(['BenutzerID', 'Vorname', 'Nachname', 'Email', 'Address', 'PayMethod', 'Employer', 'LegalName', 'Rates'])),
        // wirksamer Satz je Code für diese Person (persönlich vor Standard) — Auswahlliste, Summen, PDF
        'rates'   => tsEffectiveRates(tsCodes($pdo), $profile ?: ['BenutzerID' => (int)$sheet['BenutzerID']]),
        // Sick leave der Person im Kalenderjahr des Zeitraums (29.11.2026, erstmal nur zählen)
        'sickLeave' => tsSickLeave($pdo, (int)$sheet['BenutzerID'], (int)substr((string)$sheet['EndDate'], 0, 4)),
    ];
}

/** Liste der Zettel eines Zeitraums (Admin-Übersicht) mit Zählern. */
/** BenutzerIDs, die in der Übersicht immer erscheinen, auch ohne Einträge (AppConfig timesheets_always_show, „300,…"). */
function tsAlwaysShow(PDO $pdo): array {
    $v = (string)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'timesheets_always_show' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: '');
    return array_values(array_filter(array_map('intval', preg_split('/[\s,;]+/', $v)), fn($x) => $x > 0));
}

/**
 * Wer im Zeitraum mitgewirkt hat (Kantor, Organist, Zusatzmusiker, abgehakte Anwesenheit), aber noch keinen
 * Zahlungsweg hat — taucht sonst in Timesheets gar nicht auf. [{BenutzerID, name, count}]
 */
function tsParticipantsWithoutProfile(PDO $pdo, string $start, string $end): array {
    $q = $pdo->prepare("SELECT x.uid, CONCAT_WS(' ', b.Vorname, b.Nachname) AS name, COUNT(*) AS n FROM (
                            SELECT BenutzerID AS uid FROM Dienste WHERE Datum BETWEEN ? AND ? AND BenutzerID IS NOT NULL
                            UNION ALL SELECT OrganistID FROM Dienste WHERE Datum BETWEEN ? AND ? AND OrganistID IS NOT NULL
                            UNION ALL SELECT CoordinatorID FROM Dienste WHERE Datum BETWEEN ? AND ? AND CoordinatorID IS NOT NULL
                            UNION ALL SELECT m.BenutzerID FROM ServiceMusicians m JOIN Dienste d ON d.id = m.DiensteID WHERE d.Datum BETWEEN ? AND ?
                            UNION ALL SELECT a.BenutzerID FROM ServiceAttendance a JOIN Dienste d ON d.id = a.DiensteID WHERE d.Datum BETWEEN ? AND ?
                        ) x JOIN Benutzer b ON b.id = x.uid
                        LEFT JOIN PayrollProfiles p ON p.BenutzerID = x.uid
                        WHERE (p.BenutzerID IS NULL OR p.PayMethod IS NULL OR p.PayMethod = '') AND b.Aktiv = 1
                        GROUP BY x.uid, b.Vorname, b.Nachname ORDER BY b.Nachname, b.Vorname");
    $q->execute([$start, $end, $start, $end, $start, $end, $start, $end, $start, $end]);
    return array_map(fn($r) => ['BenutzerID' => (int)$r['uid'], 'name' => $r['name'], 'count' => (int)$r['n']], $q->fetchAll(PDO::FETCH_ASSOC));
}

function tsPeriodSheets(PDO $pdo, int $periodId, ?int $onlyUser = null): array {
    $s = $pdo->prepare("SELECT t.id, t.PeriodID, t.BenutzerID, t.Kind, t.Status, t.PayMethod, t.EmployeeName, t.SubmittedAt,
                               t.EmployeeSignedAt, t.EmployeeHash, t.ApprovedAt, t.SupervisorHash, t.ReturnNote,
                               CONCAT_WS(' ', b.Vorname, b.Nachname) AS PersonName, b.Nachname, b.Vorname, b.Email AS PersonEmail,
                               pr.Employer, pr.LegalName, t.RequestedBy, CONCAT_WS(' ', rq.Vorname, rq.Nachname) AS RequesterName,
                               t.SentWithPeriodID, sw.StartDate AS SentWithStart, sw.EndDate AS SentWithEnd
                        FROM Timesheets t
                        LEFT JOIN Benutzer b ON b.id = t.BenutzerID
                        LEFT JOIN PayrollProfiles pr ON pr.BenutzerID = t.BenutzerID
                        LEFT JOIN Benutzer rq ON rq.id = t.RequestedBy
                        LEFT JOIN PayPeriods sw ON sw.id = t.SentWithPeriodID
                        WHERE t.PeriodID = ?" . ($onlyUser ? " AND t.BenutzerID = ?" : '') . "
                        ORDER BY t.Kind, b.Nachname, b.Vorname");
    $s->execute($onlyUser ? [$periodId, $onlyUser] : [$periodId]);
    $rows = $s->fetchAll(PDO::FETCH_ASSOC);
    $ps = $pdo->prepare("SELECT StartDate FROM PayPeriods WHERE id = ?");
    $ps->execute([$periodId]);
    $periodStart = (string)$ps->fetchColumn();
    foreach ($rows as &$r) {
        $lines = tsLines($pdo, (int)$r['id']);
        $hash = tsContentHash($r, $lines);
        $r['WaitingFor'] = tsWaitingForLeader($pdo, $r, $periodStart);
        $cnt = ['lines' => 0, 'added' => 0, 'deleted' => 0, 'changed' => 0];
        $hours = 0.0; $amount = 0.0; $missing = false;
        foreach ($lines as $l) {
            $d = tsLineDiff($l)['state'];
            if ($d) $cnt[$d]++;
            if ((int)$l['Deleted']) continue;
            $cnt['lines']++;
            $hours += (float)$l['Hours'];
            if ($l['Amount'] === null) $missing = true;
            $amount += (float)$l['Amount'];
        }
        $r['counts'] = $cnt;
        $r['hours'] = round($hours, 2);
        $r['amount'] = round($amount, 2);
        $r['amountMissing'] = $missing;
        $r['employeeSignatureValid'] = $r['EmployeeHash'] !== null && hash_equals($r['EmployeeHash'], $hash);
        $r['supervisorSignatureValid'] = $r['SupervisorHash'] !== null && hash_equals($r['SupervisorHash'], $hash);
        unset($r['EmployeeHash'], $r['SupervisorHash']);
    }
    return $rows;
}

// ============================================================
// ZEILEN ÄNDERN
// ============================================================

/**
 * Nach jeder Änderung: reicht der Admin einen eingereichten Zettel an, geht er an den
 * Mitarbeiter zurück (Unterschrift verfällt, muss neu unterschreiben).
 * Ausnahme (18.11.2026, Nutzerwunsch): streicht der Admin nur eine Zeile, bleibt die Unterschrift
 * stehen — der Zettel bleibt eingereicht, die Prüfsumme wird auf den neuen Stand gesetzt.
 */
function tsAfterEdit(PDO $pdo, array $sheet, bool $isAdmin, string $login, bool $removalOnly = false): void {
    if ($removalOnly && $isAdmin && $sheet['Status'] === 'submitted' && $sheet['Kind'] === 'timesheet' && !empty($sheet['EmployeeSignature'])) {
        $hash = tsContentHash($sheet, tsLines($pdo, (int)$sheet['id']));
        $pdo->prepare("UPDATE Timesheets SET EmployeeHash = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
            ->execute([$hash, mb_substr($login, 0, 64), $sheet['id']]);
    } elseif ($isAdmin && $sheet['Status'] === 'submitted' && $sheet['Kind'] === 'timesheet') {
        $pdo->prepare("UPDATE Timesheets SET Status = 'returned', EmployeeSignature = NULL, EmployeeSignedAt = NULL, EmployeeHash = NULL,
                              ReturnNote = COALESCE(ReturnNote, 'Changed by the music director. Please review and sign again.'),
                              modified_at = NOW(), modified_by = ? WHERE id = ?")
            ->execute([mb_substr($login, 0, 64), $sheet['id']]);
    } elseif ($sheet['Kind'] === 'check_request' && $sheet['Status'] === 'submitted' && empty($sheet['RequestedBy'])) {
        $pdo->prepare("UPDATE Timesheets SET Status = 'draft', modified_at = NOW(), modified_by = ? WHERE id = ?")
            ->execute([mb_substr($login, 0, 64), $sheet['id']]);
    } else {
        $pdo->prepare("UPDATE Timesheets SET modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([mb_substr($login, 0, 64), $sheet['id']]);
    }
}

function tsLoadEditable(PDO $pdo, int $sheetId, int $userId, bool $isAdmin): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if (!tsCanView($sheet, $userId, $isAdmin)) tsFail('Not your timesheet.', 403);
    if (!tsCanEdit($sheet, $userId, $isAdmin)) {
        if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
        tsFail($sheet['Status'] === 'submitted' ? 'Already submitted. Withdraw it first to make changes.' : 'This timesheet can no longer be changed.', 409);
    }
    return $sheet;
}

function tsLineRow(PDO $pdo, int $sheetId, int $lineId): array {
    $s = $pdo->prepare("SELECT * FROM TimesheetLines WHERE id = ? AND TimesheetID = ?");
    $s->execute([$lineId, $sheetId]);
    return $s->fetch(PDO::FETCH_ASSOC) ?: tsFail('Line not found.', 404);
}

/** Zeile anlegen oder ändern. Satz kommt aus dem Code; Admin darf den Betrag überschreiben. */
function tsLineSave(PDO $pdo, int $sheetId, ?int $lineId, array $in, int $userId, bool $isAdmin, string $login): array {
    $sheet = tsLoadEditable($pdo, $sheetId, $userId, $isAdmin);
    $line = $lineId ? tsLineRow($pdo, $sheetId, $lineId) : null;
    if ($line && (int)$line['Deleted']) tsFail('This line was removed. Restore it first.', 409);

    $date = tsValidDate((string)($in['EventDate'] ?? '')) ?? tsFail('Please enter the date.');
    if ($date < $sheet['StartDate'] || $date > $sheet['EndDate']) tsFail('The date must be within the pay period.');
    $name = trim((string)($in['EventName'] ?? ''));
    if ($name === '' || mb_strlen($name) > 255) tsFail('Please enter the event (max 255 characters).');
    $codes = tsCodes($pdo);
    $code = (string)($in['Code'] ?? '');
    if (!isset($codes[$code])) tsFail('Please choose an event code.');
    if (!tsCodeOwnedBy($codes[$code], (int)$sheet['BenutzerID'])) tsFail('This event code belongs to another person.');
    if (!(int)$codes[$code]['Active'] && (!$line || $line['Code'] !== $code)) tsFail('This event code is no longer in use.');
    $start = ($in['StartTime'] ?? '') === '' ? null : (tsTime((string)$in['StartTime']) ?? tsFail('Invalid start time.'));
    $end = ($in['EndTime'] ?? '') === '' ? null : (tsTime((string)$in['EndTime']) ?? tsFail('Invalid end time.'));
    $note = trim((string)($in['Note'] ?? ''));
    if (mb_strlen($note) > 500) tsFail('Note is too long (max 500 characters).');
    // Sick leave: ohne Angabe bleibt der Stand der Zeile
    $sick = array_key_exists('Sick', $in) ? (filter_var($in['Sick'], FILTER_VALIDATE_BOOLEAN) ? 1 : 0) : (int)($line['Sick'] ?? 0);

    $profile = tsProfile($pdo, (int)$sheet['BenutzerID']);
    [$rate, $type] = tsResolveRate($codes, $profile, $code);
    // gleicher Code: Satz der Zeile behalten (z. B. Honorar je Einsatz); der Admin kann den Satz ändern.
    // Der Betrag wird immer aus Satz und Stunden gerechnet, nicht mehr eingegeben (04.11.2026).
    if ($line && $line['Code'] === $code && $line['Rate'] !== null) { $rate = (float)$line['Rate']; $type = $line['RateType'] ?: $type; }
    if ($isAdmin && array_key_exists('Rate', $in) && $in['Rate'] !== '' && $in['Rate'] !== null) {
        if (!is_numeric($in['Rate']) || (float)$in['Rate'] < 0 || (float)$in['Rate'] > 100000) tsFail('Invalid rate.');
        $rate = round((float)$in['Rate'], 2);
    }
    $hours = tsCalcHours($start, $end);
    $amount = tsCalcAmount($rate, $type, $hours);
    $acct = $line['Acct'] ?? null; $cls = $line['ClassCode'] ?? null;
    if ($isAdmin) {
        if (array_key_exists('Acct', $in)) $acct = ($v = trim((string)$in['Acct'])) === '' ? null : mb_substr($v, 0, 50);
        if (array_key_exists('ClassCode', $in)) $cls = ($v = trim((string)$in['ClassCode'])) === '' ? null : mb_substr($v, 0, 100);
    }

    $pdo->beginTransaction();
    try {
        $editedBy = $isAdmin ? 'admin' : 'employee';
        if ($line) {
            $pdo->prepare("UPDATE TimesheetLines SET EventDate = ?, EventName = ?, Code = ?, Rate = ?, RateType = ?, StartTime = ?, EndTime = ?,
                                  Hours = ?, Amount = ?, Note = ?, Acct = ?, ClassCode = ?, Sick = ?, EditedBy = ?, modified_at = NOW(), modified_by = ?
                           WHERE id = ?")
                ->execute([$date, $name, $code, $rate, $type, $start, $end, $hours, $amount, $note ?: null, $acct, $cls, $sick, $editedBy, mb_substr($login, 0, 64), $line['id']]);
            $id = (int)$line['id'];
        } else {
            if ($sheet['Kind'] === 'check_request' && !$acct && !$cls) {
                // Konto der Lohnart, sonst das der Kategorie „Masses and services“
                $cfg = tsConfig($pdo);
                $acct = (trim((string)($codes[$code]['Acct'] ?? '')) ?: null) ?? ($cfg['apAccounts']['service']['acct'] ?? null ?: null);
                $cls = (trim((string)($codes[$code]['ClassCode'] ?? '')) ?: null) ?? ($cfg['apAccounts']['service']['cls'] ?? null ?: null);
            }
            $pdo->prepare("INSERT INTO TimesheetLines (TimesheetID, Source, EventDate, EventName, Code, Rate, RateType, StartTime, EndTime, Hours, Amount,
                                  Note, Acct, ClassCode, Sick, EditedBy, created_at, modified_by)
                           VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)")
                ->execute([$sheetId, $date, $name, $code, $rate, $type, $start, $end, $hours, $amount, $note ?: null, $acct, $cls, $sick, $editedBy, mb_substr($login, 0, 64)]);
            $id = (int)$pdo->lastInsertId();
        }
        tsAfterEdit($pdo, $sheet, $isAdmin, $login);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog(($line ? 'update' : 'add') . " line #$id sheet #$sheetId by $login");
    return tsSheetFull($pdo, $sheetId, $userId, $isAdmin);
}

/** Löschen: automatische Zeilen werden nur markiert (Admin sieht sie rot), eigene verschwinden. */
function tsLineDelete(PDO $pdo, int $sheetId, int $lineId, int $userId, bool $isAdmin, string $login): array {
    $sheet = tsLoadEditable($pdo, $sheetId, $userId, $isAdmin);
    $line = tsLineRow($pdo, $sheetId, $lineId);
    $pdo->beginTransaction();
    try {
        if ($line['Source'] === 'auto') {
            $pdo->prepare("UPDATE TimesheetLines SET Deleted = 1, EditedBy = ?, modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([$isAdmin ? 'admin' : 'employee', mb_substr($login, 0, 64), $lineId]);
        } else {
            $pdo->prepare("DELETE FROM TimesheetLines WHERE id = ?")->execute([$lineId]);
        }
        tsAfterEdit($pdo, $sheet, $isAdmin, $login, true);   // nur gestrichen: Unterschrift bleibt
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("delete line #$lineId sheet #$sheetId by $login");
    return tsSheetFull($pdo, $sheetId, $userId, $isAdmin);
}

/** Gelöschte automatische Zeile zurückholen. */
function tsLineRestore(PDO $pdo, int $sheetId, int $lineId, int $userId, bool $isAdmin, string $login): array {
    $sheet = tsLoadEditable($pdo, $sheetId, $userId, $isAdmin);
    tsLineRow($pdo, $sheetId, $lineId);
    $pdo->beginTransaction();
    try {
        $pdo->prepare("UPDATE TimesheetLines SET Deleted = 0, modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([mb_substr($login, 0, 64), $lineId]);
        tsAfterEdit($pdo, $sheet, $isAdmin, $login);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    return tsSheetFull($pdo, $sheetId, $userId, $isAdmin);
}

/** Admin: Änderung einer automatischen Zeile verwerfen (zurück auf den automatischen Stand). */
function tsLineRevert(PDO $pdo, int $sheetId, int $lineId, int $userId, string $login): array {
    $sheet = tsLoadEditable($pdo, $sheetId, $userId, true);
    $line = tsLineRow($pdo, $sheetId, $lineId);
    if ($line['Source'] !== 'auto' || $line['AutoValues'] === null) tsFail('Only lines from the schedule can be reset.', 409);
    $a = json_decode((string)$line['AutoValues'], true) ?: [];
    // ältere Schnappschüsse ohne RateType: Satzart des Codes für diese Person
    if (!isset($a['RateType'])) $a['RateType'] = tsResolveRate(tsCodes($pdo), tsProfile($pdo, (int)$sheet['BenutzerID']), (string)($a['Code'] ?? $line['Code']))[1];
    $pdo->beginTransaction();
    try {
        // RateType gehört dazu (Satz je Stunde/Einsatz), sonst rechnet die Zeile nach einem Code-Wechsel falsch (04.11.2026)
        $pdo->prepare("UPDATE TimesheetLines SET EventDate = ?, EventName = ?, Code = ?, Rate = ?, RateType = ?, StartTime = ?, EndTime = ?, Hours = ?, Amount = ?,
                              Acct = ?, ClassCode = ?, Sick = 0, Deleted = 0, EditedBy = NULL, modified_at = NOW(), modified_by = ? WHERE id = ?")
            ->execute([$a['EventDate'] ?? $line['EventDate'], $a['EventName'] ?? $line['EventName'], $a['Code'] ?? $line['Code'], $a['Rate'] ?? null,
                       $a['RateType'] ?? $line['RateType'], $a['StartTime'] ?? null, $a['EndTime'] ?? null, $a['Hours'] ?? null, $a['Amount'] ?? null,
                       $a['Acct'] ?? null, $a['ClassCode'] ?? null, mb_substr($login, 0, 64), $lineId]);
        tsAfterEdit($pdo, $sheet, true, $login);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("revert line #$lineId sheet #$sheetId by $login");
    return tsSheetFull($pdo, $sheetId, $userId, true);
}

/** Zettel von Hand anlegen: Admin für jede Person mit Zahlungsweg, Mitarbeiter nur den eigenen Stundenzettel. */
function tsSheetCreate(PDO $pdo, array $cfg, int $periodId, int $forUser, int $userId, bool $isAdmin, string $login): array {
    $period = tsPeriodById($pdo, $periodId) ?? tsFail('Pay period not found.', 404);
    if ($period['Status'] !== 'open') tsFail('This pay period is closed.', 409);
    if (!$isAdmin && $forUser !== $userId) tsFail('Not allowed.', 403);
    $p = tsProfile($pdo, $forUser) ?? tsFail('Person not found.', 404);
    if (!tsMethodActiveIn($p, $period['StartDate'], $period['EndDate'])) tsFail('No payment method set for this person in this pay period.', 409);
    $kind = tsKindFor($p['PayMethod']);
    if (!$isAdmin && $kind !== 'timesheet') tsFail('Not allowed.', 403);
    $pdo->prepare("INSERT IGNORE INTO Timesheets (PeriodID, BenutzerID, Kind, Status, PayMethod, EmployeeName, created_at, modified_by)
                   VALUES (?, ?, ?, 'draft', ?, ?, NOW(), ?)")
        ->execute([$periodId, $forUser, $kind, $p['PayMethod'], tsLegalName($p), mb_substr($login, 0, 64)]);
    $s = $pdo->prepare("SELECT id FROM Timesheets WHERE PeriodID = ? AND BenutzerID = ? AND Kind = ?");
    $s->execute([$periodId, $forUser, $kind]);
    $id = (int)$s->fetchColumn();
    tsEnsurePeriod($pdo, $cfg, $period, $forUser);
    return tsSheetFull($pdo, $id, $userId, $isAdmin);
}

// ============================================================
// UNTERSCHRIFTEN
// ============================================================

/** PNG-data:-URL prüfen (max. ~300 KB). */
function tsCheckSignatureImage($img): string {
    if (!is_string($img) || !preg_match('#^data:image/png;base64,([A-Za-z0-9+/=]+)$#', $img, $m)) tsFail('Invalid signature image.');
    if (strlen($img) > 400000) tsFail('Signature image is too large.');
    $bin = base64_decode($m[1], true);
    if ($bin === false || strncmp($bin, "\x89PNG\r\n\x1a\n", 8) !== 0) tsFail('Invalid signature image.');
    return $img;
}

function tsGetSignature(PDO $pdo, int $uid): ?array {
    $s = $pdo->prepare("SELECT Image, updated_at FROM UserSignatures WHERE BenutzerID = ?");
    $s->execute([$uid]);
    return $s->fetch(PDO::FETCH_ASSOC) ?: null;
}

function tsSaveSignature(PDO $pdo, int $uid, $img): array {
    $img = tsCheckSignatureImage($img);
    $pdo->prepare("INSERT INTO UserSignatures (BenutzerID, Image, updated_at) VALUES (?, ?, NOW())
                   ON DUPLICATE KEY UPDATE Image = VALUES(Image), updated_at = NOW()")->execute([$uid, $img]);
    tsLog("signature saved user #$uid");
    return tsGetSignature($pdo, $uid);
}

function tsDeleteSignature(PDO $pdo, int $uid): void {
    $pdo->prepare("DELETE FROM UserSignatures WHERE BenutzerID = ?")->execute([$uid]);
    tsLog("signature deleted user #$uid");
}

/** Unterschrift für einen Vorgang: {mode:'stored'} oder {mode:'drawn', image, remember?}. */
function tsSignatureForAction(PDO $pdo, int $uid, $sig): string {
    if (!is_array($sig)) tsFail('Please sign.');
    if (($sig['mode'] ?? '') === 'stored') {
        $stored = tsGetSignature($pdo, $uid) ?? tsFail('You have no saved signature. Please draw your signature.', 409);
        return $stored['Image'];
    }
    $img = tsCheckSignatureImage($sig['image'] ?? null);
    if (!empty($sig['remember'])) tsSaveSignature($pdo, $uid, $img);
    return $img;
}

// ============================================================
// ABLAUF: einreichen, zurückziehen, zurückgeben, genehmigen
// ============================================================

function tsSubmit(PDO $pdo, array $cfg, int $sheetId, int $userId, $sig, string $login, bool $notify = true): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if ((int)$sheet['BenutzerID'] !== $userId) tsFail('Only the employee can sign their own timesheet.', 403);
    if ($sheet['Kind'] !== 'timesheet') tsFail('Check requests are approved by the music director.', 409);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
    if (!in_array($sheet['Status'], ['draft', 'returned'], true)) tsFail('This timesheet was already submitted.', 409);
    if ($sheet['Status'] === 'draft' && tsDeadlinePassed($sheet)) tsFail('The deadline has passed — your timesheet is locked. Please contact the music director.', 409);
    $lines = tsLines($pdo, $sheetId);
    if (!array_filter($lines, fn($l) => !(int)$l['Deleted'])) tsFail('Your timesheet has no entries.', 409);
    foreach ($lines as $l) {
        if ((int)$l['Deleted']) continue;
        if (!$l['StartTime'] || !$l['EndTime']) tsFail('Please enter start and end time for every entry (' . $l['EventName'] . ').', 409);
    }
    $img = tsSignatureForAction($pdo, $userId, $sig);
    $hash = tsContentHash($sheet, $lines);
    $now = tsNowLocal();
    $pdo->prepare("UPDATE Timesheets SET Status = 'submitted', SubmittedAt = ?, EmployeeSignedAt = ?, EmployeeSignature = ?, EmployeeHash = ?,
                          ReturnNote = NULL, modified_at = NOW(), modified_by = ? WHERE id = ? AND Status IN ('draft', 'returned')")
        ->execute([$now, $now, $img, $hash, mb_substr($login, 0, 64), $sheetId]);
    tsLog("submit sheet #$sheetId by $login");
    // Persönliche Links verfallen mit dem Abschicken (api/timesheet-link.php)
    try { require_once __DIR__ . '/payroll-reminder-lib.php'; prExpireLinks($pdo, (int)$sheet['BenutzerID'], (string)$sheet['StartDate']); }
    catch (Throwable $e) { tsLog('expire links failed: ' . $e->getMessage()); }
    if ($notify && $cfg['notify']['submitted']) tsNotifySubmitted($pdo, tsSheetRow($pdo, $sheetId));
    return tsSheetFull($pdo, $sheetId, $userId, false);
}

function tsWithdraw(PDO $pdo, int $sheetId, int $userId, string $login): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if ((int)$sheet['BenutzerID'] !== $userId) tsFail('Not your timesheet.', 403);
    if ($sheet['Status'] !== 'submitted') tsFail('Only a submitted timesheet can be withdrawn.', 409);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
    if (tsDeadlinePassed($sheet)) tsFail('The deadline has passed — the timesheet can no longer be withdrawn. Please contact the music director.', 409);
    $pdo->prepare("UPDATE Timesheets SET Status = 'draft', EmployeeSignature = NULL, EmployeeSignedAt = NULL, EmployeeHash = NULL, SubmittedAt = NULL,
                          modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([mb_substr($login, 0, 64), $sheetId]);
    tsLog("withdraw sheet #$sheetId by $login");
    return tsSheetFull($pdo, $sheetId, $userId, false);
}

/** Admin: an den Mitarbeiter zurückgeben (mit Hinweis). Unterschrift verfällt. */
function tsReturn(PDO $pdo, array $cfg, int $sheetId, int $adminId, string $note, string $login, bool $notify = true): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if ($sheet['Kind'] !== 'timesheet') tsFail('Check requests are not returned; edit them directly.', 409);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
    // Nach der Frist auch nicht abgeschickte Entwürfe: Zurückgeben ist dann der Weg, sie wieder zu öffnen
    if (!in_array($sheet['Status'], ['submitted', 'approved'], true) && !($sheet['Status'] === 'draft' && tsDeadlinePassed($sheet))) tsFail('Only submitted timesheets can be returned.', 409);
    $note = trim($note);
    if (mb_strlen($note) < 3) tsFail('Please tell the employee what to fix.');
    if (mb_strlen($note) > 2000) tsFail('Note is too long (max 2000 characters).');
    tsUnbookSheet($pdo, $sheetId);   // war schon genehmigt → Buchung zurücknehmen
    $pdo->prepare("UPDATE Timesheets SET Status = 'returned', ReturnNote = ?, EmployeeSignature = NULL, EmployeeSignedAt = NULL, EmployeeHash = NULL,
                          SupervisorSignature = NULL, SupervisorHash = NULL, ApprovedAt = NULL, ApprovedBy = NULL,
                          modified_at = NOW(), modified_by = ? WHERE id = ?")
        ->execute([$note, mb_substr($login, 0, 64), $sheetId]);
    tsLog("return sheet #$sheetId by $login");
    // Zurückgeben ist eine bewusste Handlung mit Hinweis → Mail geht immer raus (mit neuem persönlichem Link)
    if ($notify) tsNotifyDecided($pdo, tsSheetRow($pdo, $sheetId), 'returned');
    return tsSheetFull($pdo, $sheetId, $adminId, true);
}

/**
 * Admin: genehmigen und als Supervisor unterschreiben (einer oder mehrere).
 * Stundenzettel brauchen eine gültige Mitarbeiter-Unterschrift; Check Requests nicht.
 * @return array ['approved' => ids, 'skipped' => [id => Grund]]
 */
/** Genehmigen + unterschreiben. $unsigned = Stundenzettel auch ohne Unterschrift des Mitarbeiters abhaken (Entwurf/zurückgegeben),
 *  ausdrücklich je Zettel vom Admin gewählt — „Alle genehmigen“ nimmt weiterhin nur unterschriebene. */
function tsApprove(PDO $pdo, array $cfg, array $sheetIds, int $adminId, $sig, string $login, bool $notify = true, bool $unsigned = false): array {
    $sheetIds = array_values(array_unique(array_map('intval', $sheetIds)));
    if (!$sheetIds) tsFail('Nothing selected.');
    $img = tsSignatureForAction($pdo, $adminId, $sig);
    $done = []; $skipped = [];
    foreach ($sheetIds as $id) {
        $sheet = tsSheetRow($pdo, $id);
        if (!$sheet) { $skipped[$id] = 'not found'; continue; }
        if ($sheet['PeriodStatus'] !== 'open') { $skipped[$id] = 'period closed'; continue; }
        $lines = tsLines($pdo, $id);
        $hash = tsContentHash($sheet, $lines);
        if (!array_filter($lines, fn($l) => !(int)$l['Deleted'])) { $skipped[$id] = 'no entries'; continue; }
        if ($sheet['Kind'] === 'timesheet') {
            if ($sheet['Status'] === 'submitted') {
                if (!$sheet['EmployeeHash'] || !hash_equals($sheet['EmployeeHash'], $hash)) { $skipped[$id] = 'employee signature no longer matches'; continue; }
            } elseif (in_array($sheet['Status'], ['draft', 'returned'], true)) {
                if (!$unsigned) { $skipped[$id] = 'not signed by the employee'; continue; }
            } else { $skipped[$id] = 'already ' . $sheet['Status']; continue; }
        } else {
            if (!in_array($sheet['Status'], ['draft', 'submitted'], true)) { $skipped[$id] = 'already ' . $sheet['Status']; continue; }
            $missing = array_filter($lines, fn($l) => !(int)$l['Deleted'] && $l['Amount'] === null);
            if ($missing) { $skipped[$id] = 'amount missing'; continue; }
        }
        $pdo->beginTransaction();
        try {
            $pdo->prepare("UPDATE Timesheets SET Status = 'approved', ApprovedAt = ?, ApprovedBy = ?, SupervisorSignature = ?, SupervisorHash = ?,
                                  modified_at = NOW(), modified_by = ? WHERE id = ?")
                ->execute([tsNowLocal(), $adminId, $img, $hash, mb_substr($login, 0, 64), $id]);
            tsBookSheet($pdo, $cfg, $id, $login);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            tsLog("approve sheet #$id FAIL: " . $e->getMessage());
            $skipped[$id] = 'could not be booked into the budget';
            continue;
        }
        $done[] = $id;
        tsLog("approve sheet #$id by $login" . ($sheet['Status'] !== 'submitted' && $sheet['Kind'] === 'timesheet' ? ' (without employee signature)' : ''));
        if ($notify && $cfg['notify']['decided'] && $sheet['Kind'] === 'timesheet') tsNotifyDecided($pdo, tsSheetRow($pdo, $id), 'approved');
    }
    return ['approved' => $done, 'skipped' => $skipped];
}

// ============================================================
// BUDGET (genehmigte Beträge → BudgetItems)
// ============================================================

/** Budget-Unterkategorie (BudgetLines.id) für eine Zeile nach der Budget-Zuordnung (null = nicht buchen). */
function tsBudgetSubFor(PDO $pdo, array $cfg, array $line, array $person): ?int {
    $role = (string)($line['Role'] ?? '');
    $key = str_starts_with($role, 'choir_') ? 'choir' : ($role !== '' && isset(TS_BUDGET_KEYS[$role]) ? $role : 'other');
    $v = (string)($cfg['budgetMap'][$key] ?? '');
    if ($v === '') return null;
    if (ctype_digit($v)) return (int)$v;
    $find = function (string $name) use ($pdo): ?int {
        $s = $pdo->prepare("SELECT id FROM BudgetLines WHERE Active = 1 AND LOWER(TRIM(Name)) = LOWER(TRIM(?)) LIMIT 1");
        $s->execute([$name]);
        $id = $s->fetchColumn();
        return $id ? (int)$id : null;
    };
    if ($v === '@choir') {
        if (empty($line['DiensteID'])) return null;
        $s = $pdo->prepare("SELECT c.Name FROM ServiceChoirs sc JOIN Choirs c ON c.id = sc.ChoirID
                            JOIN ChoirStaff cs ON cs.ChoirID = c.id AND cs.BenutzerID = ? WHERE sc.DiensteID = ? LIMIT 1");
        $s->execute([(int)$person['BenutzerID'], (int)$line['DiensteID']]);
        $name = $s->fetchColumn();
        return $name ? $find((string)$name) : null;
    }
    // '@person': nach der Hauptrolle der Person
    if (!empty($person['SectionLeader'])) return $find('Section Leaders');
    if (!empty($person['Kantor'])) return $find('Cantors');
    if (!empty($person['Organist'])) return $find('Organists');
    return null;
}

/**
 * Zahltag vorbei → Payroll-Buchungen im Budget auf „Paid" setzen (26.10.2026, Wunsch Christoph).
 * Zahltag = Periodenende + paydayDays (OLQA: Freitag nach der Abgabe an Payroll). Läuft täglich im
 * Housekeeping-Cron; nur Zahltage der letzten 21 Tage, damit ein später von Hand zurückgesetztes
 * „Paid" bei alten Perioden nicht immer wieder überschrieben wird. Liefert die Anzahl gesetzter Zeilen.
 */
function tsMarkPaidAfterPayday(PDO $pdo, array $cfg, string $today): int {
    $st = $pdo->prepare("SELECT id FROM PayPeriods WHERE DATE_ADD(EndDate, INTERVAL ? DAY) <= ? AND DATE_ADD(EndDate, INTERVAL ? DAY) >= DATE_SUB(?, INTERVAL 21 DAY)");
    $st->execute([$cfg['paydayDays'], $today, $cfg['paydayDays'], $today]);
    $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    if (!$ids) return 0;
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $up = $pdo->prepare("UPDATE BudgetItems b JOIN TimesheetLines l ON l.BudgetItemID = b.id JOIN Timesheets t ON t.id = l.TimesheetID
                         SET b.Paid = 1, b.modified_at = NOW(), b.modified_by = 'cron:payday'
                         WHERE b.Paid = 0 AND t.Status = 'approved' AND t.PeriodID IN ($ph)");
    $up->execute($ids);
    $n = $up->rowCount();
    if ($n) tsLog("budget: payday passed, $n line(s) set to paid");
    return $n;
}

/** Gebuchte Zeilen eines Zettels wieder aus dem Budget nehmen. */
function tsUnbookSheet(PDO $pdo, int $sheetId): int {
    $s = $pdo->prepare("SELECT BudgetItemID FROM TimesheetLines WHERE TimesheetID = ? AND BudgetItemID IS NOT NULL");
    $s->execute([$sheetId]);
    $ids = array_map('intval', $s->fetchAll(PDO::FETCH_COLUMN));
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $pdo->prepare("DELETE FROM BudgetItems WHERE id IN ($ph) AND Beschreibung LIKE 'Timesheet:%'")->execute($ids);
        $pdo->prepare("UPDATE TimesheetLines SET BudgetItemID = NULL WHERE TimesheetID = ?")->execute([$sheetId]);
    }
    return count($ids);
}

/** Genehmigten Zettel ins Budget buchen: je Zeile mit Betrag eine BudgetItems-Zeile. */
function tsBookSheet(PDO $pdo, array $cfg, int $sheetId, string $login): int {
    tsUnbookSheet($pdo, $sheetId);
    $sheet = tsSheetRow($pdo, $sheetId);
    $person = tsProfile($pdo, (int)$sheet['BenutzerID']) ?? [];
    $name = tsLegalName($person ?: ['Vorname' => $sheet['PersonName']]);
    $ins = $pdo->prepare("INSERT INTO BudgetItems (Beschreibung, Datum, Betrag, BudgetLineID, BenutzerID, Paid, Notiz, created_at, created_by)
                          VALUES (?, ?, ?, ?, ?, 0, ?, NOW(), ?)");
    $upd = $pdo->prepare("UPDATE TimesheetLines SET BudgetItemID = ? WHERE id = ?");
    $n = 0;
    foreach (tsLines($pdo, $sheetId) as $l) {
        if ((int)$l['Deleted'] || $l['Amount'] === null || (float)$l['Amount'] == 0.0) continue;
        $sub = tsBudgetSubFor($pdo, $cfg, $l, $person);
        if (!$sub) continue;
        $desc = mb_substr("Timesheet: $name — " . str_replace(['[', ']'], ['(', ')'], (string)$l['EventName']) . " ({$l['EventDate']})", 0, 255);
        $ins->execute([$desc, $l['EventDate'], number_format((float)$l['Amount'], 2, '.', ''), $sub, (int)$sheet['BenutzerID'],
                       ($sheet['Kind'] === 'check_request' ? 'Check request #' : 'Timesheet #') . $sheetId, mb_substr($login, 0, 64)]);
        $upd->execute([(int)$pdo->lastInsertId(), $l['id']]);
        $n++;
    }
    tsLog("budget: sheet #$sheetId booked $n line(s)");
    return $n;
}

/** Admin: Genehmigung zurücknehmen (Zeitraum noch offen). */
function tsUnapprove(PDO $pdo, int $sheetId, int $adminId, string $login): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed. Reopen the period first.', 409);
    if ($sheet['Status'] !== 'approved') tsFail('This timesheet is not approved.', 409);
    // Ohne Unterschrift des Mitarbeiters genehmigt → zurück in den Entwurf, sonst zu „unterschrieben“
    $next = ($sheet['Kind'] === 'timesheet' && $sheet['EmployeeHash']) || ($sheet['Kind'] === 'check_request' && $sheet['RequestedBy']) ? 'submitted' : 'draft';
    $pdo->beginTransaction();
    try {
        $pdo->prepare("UPDATE Timesheets SET Status = ?, ApprovedAt = NULL, ApprovedBy = NULL, SupervisorSignature = NULL, SupervisorHash = NULL,
                              modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([$next, mb_substr($login, 0, 64), $sheetId]);
        tsUnbookSheet($pdo, $sheetId);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    tsLog("unapprove sheet #$sheetId by $login");
    return tsSheetFull($pdo, $sheetId, $adminId, true);
}

// ============================================================
// ZEITRAUM ABSCHLIESSEN / VERSENDEN
// ============================================================

/**
 * Zettel für den Versand eines Zeitraums (08.11.2026):
 * - own: eigene Zettel ohne die, die schon mit einem anderen Versand rausgingen
 * - sentHere: Zettel anderer Zeiträume, die mit diesem Versand schon rausgingen
 * - early: genehmigte Check Requests späterer, offener Zeiträume, die noch nicht verschickt sind (nur solange dieser Zeitraum offen ist)
 * - sentElsewhere: eigene Zettel, die schon mit einem früheren Versand rausgingen
 */
function tsPeriodExportSets(PDO $pdo, array $period): array {
    $pid = (int)$period['id'];
    $own = []; $elsewhere = [];
    foreach (tsPeriodSheets($pdo, $pid) as $s) {
        if (!empty($s['SentWithPeriodID']) && (int)$s['SentWithPeriodID'] !== $pid) $elsewhere[] = $s;
        else $own[] = (int)$s['id'];
    }
    $st = $pdo->prepare("SELECT id FROM Timesheets WHERE SentWithPeriodID = ? AND PeriodID <> ?");
    $st->execute([$pid, $pid]);
    $sentHere = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    $early = [];
    if ($period['Status'] === 'open') {
        $st = $pdo->prepare("SELECT t.id FROM Timesheets t JOIN PayPeriods p ON p.id = t.PeriodID
                             WHERE t.Kind = 'check_request' AND t.Status = 'approved' AND t.SentWithPeriodID IS NULL
                               AND p.StartDate > ? AND p.Status = 'open' ORDER BY p.StartDate, t.id");
        $st->execute([$period['EndDate']]);
        $early = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    }
    return ['own' => $own, 'sentHere' => $sentHere, 'early' => $early, 'sentElsewhere' => $elsewhere];
}

function tsPeriodClose(PDO $pdo, int $periodId, int $adminId): array {
    $p = tsPeriodById($pdo, $periodId) ?? tsFail('Pay period not found.', 404);
    $pdo->prepare("UPDATE PayPeriods SET Status = 'closed', ClosedAt = ?, ClosedBy = ? WHERE id = ?")->execute([tsNowLocal(), $adminId, $periodId]);
    tsLog("close period #$periodId by #$adminId");
    return tsPeriodById($pdo, $periodId);
}

function tsPeriodReopen(PDO $pdo, int $periodId, int $adminId): array {
    tsPeriodById($pdo, $periodId) ?? tsFail('Pay period not found.', 404);
    $pdo->prepare("UPDATE PayPeriods SET Status = 'open', ClosedAt = NULL, ClosedBy = NULL WHERE id = ?")->execute([$periodId]);
    tsLog("reopen period #$periodId by #$adminId");
    return tsPeriodById($pdo, $periodId);
}

/**
 * Paket an die Buchhaltung: PDFs (im Browser erzeugt, base64) als Anhänge, danach Zeitraum schließen.
 * $files = [{name, data}] (data = base64 ohne data:-Präfix).
 */
/** Hochzeiten im Zeitraum (für die Mail an Payroll): [['date', 'time'], …] */
function tsPeriodWeddings(PDO $pdo, string $start, string $end): array {
    $st = $pdo->prepare("SELECT Datum AS date, Uhrzeit AS time FROM Dienste WHERE Auswahl = " . SVC_WEDDING . " AND Datum BETWEEN ? AND ? ORDER BY Datum, Uhrzeit");
    $st->execute([$start, $end]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function tsPeriodSend(PDO $pdo, array $cfg, int $periodId, array $files, string $to, string $message, int $adminId, string $login, string $subject = '', bool $withSignature = false, array $earlyIds = []): array {
    $period = tsPeriodById($pdo, $periodId) ?? tsFail('Pay period not found.', 404);
    $recipients = array_values(array_filter(array_map('trim', preg_split('/[,;\s]+/', $to))));
    if (!$recipients) tsFail('Please enter the accounting email address.');
    foreach ($recipients as $e) if (!filter_var($e, FILTER_VALIDATE_EMAIL)) tsFail("Invalid email address: $e");
    if (!$files) tsFail('Nothing to send.');
    $attachments = []; $total = 0;
    foreach ($files as $f) {
        $name = preg_replace('/[^\w.\- ]+/', '_', (string)($f['name'] ?? 'file.pdf'));
        $bin = base64_decode((string)($f['data'] ?? ''), true);
        if ($bin === false || strncmp($bin, '%PDF', 4) !== 0) tsFail("Invalid PDF: $name");
        $total += strlen($bin);
        $attachments[] = ['data' => $bin, 'name' => $name, 'mime' => 'application/pdf'];
    }
    if ($total > 20 * 1024 * 1024) tsFail('The PDFs are too large to email (max 20 MB).');

    require_once __DIR__ . '/mail-helper.php';
    $end = church_format_day($period['EndDate'], 'n/j/y');
    $start = church_format_day($period['StartDate'], 'n/j/y');
    $church = function_exists('church_identity') ? church_identity()['short'] : 'OLQA';
    $subject = trim($subject) !== '' ? mb_substr(trim($subject), 0, 200) : "$church Payroll — pay period $start – $end";
    $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $html = '<p>' . nl2br($esc(trim($message) !== '' ? $message : "Attached are the timesheets and check requests for the pay period $start – $end.")) . '</p><ul>'
          . implode('', array_map(fn($a) => '<li>' . $esc($a['name']) . '</li>', $attachments)) . '</ul>';
    // Eigene Signatur des Absenders (Dashboard → Edit Profile)
    if ($withSignature) {
        require_once __DIR__ . '/email-signature-lib.php';
        if ($sig = esForUser($pdo, $adminId)) $html .= $sig['html'];
    }
    $res = tsMail($pdo, $recipients, $subject, $html, strip_tags(str_replace('</li>', "\n", $html)), ['attachments' => $attachments]);
    if (empty($res['ok'])) {
        tsLog("send period #$periodId FAIL: " . ($res['error'] ?? '?'));
        tsFail('Email could not be sent: ' . ($res['error'] ?? 'unknown error'), 502);
    }
    $now = tsNowLocal();
    if ($cfg['testEmail'] !== '') {
        // Testmodus: Versand vermerken, Zeitraum bleibt offen
        $pdo->prepare("UPDATE PayPeriods SET SentAt = ?, SentTo = ? WHERE id = ?")
            ->execute([$now, mb_substr($cfg['testEmail'] . ' (TEST, instead of ' . implode(', ', $recipients) . ')', 0, 500), $periodId]);
        tsLog("send period #$periodId (TEST) to {$cfg['testEmail']} by $login (" . count($attachments) . " files)");
        return tsPeriodById($pdo, $periodId);
    }
    // Genehmigte Check Requests späterer Zeiträume, die vorab mitgingen (08.11.2026): bleiben in ihrem Zeitraum, gehen dort aber nicht noch einmal mit
    $earlyIds = array_values(array_unique(array_filter(array_map('intval', $earlyIds))));
    if ($earlyIds) {
        $ph = implode(',', array_fill(0, count($earlyIds), '?'));
        $pdo->prepare("UPDATE Timesheets t JOIN PayPeriods p ON p.id = t.PeriodID SET t.SentWithPeriodID = ?
                       WHERE t.id IN ($ph) AND t.Kind = 'check_request' AND t.Status = 'approved' AND t.SentWithPeriodID IS NULL AND p.StartDate > ?")
            ->execute(array_merge([$periodId], $earlyIds, [$period['EndDate']]));
        tsLog("send period #$periodId: early check requests " . implode(',', $earlyIds));
    }
    $pdo->prepare("UPDATE PayPeriods SET Status = 'closed', ClosedAt = COALESCE(ClosedAt, ?), ClosedBy = COALESCE(ClosedBy, ?), SentAt = ?, SentTo = ? WHERE id = ?")
        ->execute([$now, $adminId, $now, mb_substr($cfg['testEmail'] !== '' ? $cfg['testEmail'] . ' (TEST, instead of ' . implode(', ', $recipients) . ')' : implode(', ', $recipients), 0, 500), $periodId]);
    tsLog("send period #$periodId to " . implode(',', $recipients) . " by $login (" . count($attachments) . " files)");
    return tsPeriodById($pdo, $periodId);
}

// ============================================================
// BENACHRICHTIGUNGEN (alle standardmäßig AUS — Settings → Payroll & Timesheets)
// ============================================================

/**
 * Alle Mails des Moduls laufen hierüber. Testmodus (Settings: timesheets_test_email): JEDE Mail geht
 * nur an die Test-Adresse, mit den eigentlichen Empfängern im Text.
 */
function tsMail(PDO $pdo, array $to, string $subject, string $html, string $text = '', array $extra = []): array {
    require_once __DIR__ . '/mail-helper.php';
    $test = tsConfig($pdo)['testEmail'];
    if ($test !== '') {
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $html = '<p style="padding:8px 10px;background:#fef3c7;color:#92400e;border-radius:6px">TEST MODE — this email would have gone to: '
              . $esc(implode(', ', $to) ?: '(nobody)') . '</p>' . $html;
        $text = 'TEST MODE — this email would have gone to: ' . implode(', ', $to) . "\n\n" . $text;
        $subject = '[TEST] ' . $subject;
        $to = [$test];
        tsLog("test mode: mail redirected to $test");
    }
    return sendChurchMail($to, $subject, $html, $text, $extra);
}

function tsAppLink(): string {
    $url = function_exists('church_identity') ? church_identity()['url'] : '';
    return $url ? "$url/?tab=Timesheets" : '';
}

function tsFmtPeriod(array $s): string {
    return church_format_day($s['StartDate'], 'n/j') . ' – ' . church_format_day($s['EndDate'], 'n/j/y');
}

// ============================================================
// GRUPPENLEITER: Check Requests der Musiker der eigenen Gruppen (24.10.2026)
// Wer eine Gruppe leitet (ChoirStaff Function 'director', z. B. für die Ensembles), sieht im Reiter
// Check Requests die AP-Zettel (Kind check_request) mit Einsätzen in seinen Gruppen und gibt sie mit
// „Request check" an den Music Director weiter (Status submitted, RequestedBy). Genehmigt wird in Timesheets.
// ============================================================

/** Start des Ablaufs: erst ab dem Payrun 11.–24.10.2026, ältere Zeiträume zählen nicht (Nutzerwunsch 24.10.2026). */
const TS_LEADER_START = '2026-10-11';

/** Gruppen (Choirs.id), die der Benutzer leitet. */
function tsLedGroups(PDO $pdo, int $uid): array {
    if ($uid <= 0) return [];
    $s = $pdo->prepare("SELECT DISTINCT ChoirID FROM ChoirStaff WHERE BenutzerID = ? AND Function = 'director'");
    $s->execute([$uid]);
    return array_map('intval', $s->fetchAll(PDO::FETCH_COLUMN));
}

/** Leitet $uid eine der Gruppen dieses Dienstes? (Besetzung im Anwesenheitsfenster, seit 25.10.2026) */
function tsLeaderLeadsService(PDO $pdo, int $uid, int $serviceId): bool {
    $groups = tsLedGroups($pdo, $uid);
    if (!$groups || $serviceId <= 0) return false;
    $ph = implode(',', array_fill(0, count($groups), '?'));
    $s = $pdo->prepare("SELECT 1 FROM ServiceChoirs WHERE DiensteID = ? AND ChoirID IN ($ph) LIMIT 1");
    $s->execute(array_merge([$serviceId], $groups));
    return (bool)$s->fetchColumn();
}

/** Darf der Gruppenleiter diesen Zettel sehen/anfordern? (Check Request mit mindestens einem Einsatz in seinen Gruppen) */
function tsLeaderCanSee(PDO $pdo, array $sheet, int $uid): bool {
    $groups = tsLedGroups($pdo, $uid);
    if (!$groups || $sheet['Kind'] !== 'check_request' || (int)$sheet['BenutzerID'] === $uid) return false;
    if ((string)$sheet['StartDate'] < TS_LEADER_START) return false;
    $ph = implode(',', array_fill(0, count($groups), '?'));
    $s = $pdo->prepare("SELECT 1 FROM TimesheetLines l JOIN ServiceChoirs sc ON sc.DiensteID = l.DiensteID
                        WHERE l.TimesheetID = ? AND l.Deleted = 0 AND sc.ChoirID IN ($ph) LIMIT 1");
    $s->execute(array_merge([(int)$sheet['id']], $groups));
    return (bool)$s->fetchColumn();
}

/** Wartet dieser Check Request noch auf den Gruppenleiter? → Namen der Leiter (für Timesheets), sonst null. */
function tsWaitingForLeader(PDO $pdo, array $sheet, string $periodStart): ?string {
    if ($sheet['Kind'] !== 'check_request' || $sheet['Status'] !== 'draft' || $periodStart < TS_LEADER_START) return null;
    $s = $pdo->prepare("SELECT DISTINCT cs.BenutzerID, CONCAT_WS(' ', b.Vorname, b.Nachname) AS Name, b.Admin
                        FROM TimesheetLines l JOIN ServiceChoirs sc ON sc.DiensteID = l.DiensteID
                        JOIN ChoirStaff cs ON cs.ChoirID = sc.ChoirID AND cs.Function = 'director'
                        JOIN Benutzer b ON b.id = cs.BenutzerID
                        WHERE l.TimesheetID = ? AND l.Deleted = 0 AND cs.BenutzerID <> ?");
    $s->execute([(int)$sheet['id'], (int)$sheet['BenutzerID']]);
    $names = [];
    foreach ($s->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if (tsIsPayrollAdmin((int)$r['BenutzerID'], (bool)$r['Admin'])) continue;   // der Music Director selbst
        $names[] = $r['Name'];
    }
    return $names ? implode(', ', array_unique($names)) : null;
}

/** Liste für den Reiter Check Requests: Zettel der letzten 60 Tage (laufender Zeitraum vorher ausgefüllt). */
function tsLeaderSheets(PDO $pdo, array $cfg, int $uid): array {
    $groups = tsLedGroups($pdo, $uid);
    if (!$groups) return [];
    // Der Payroll-Admin genehmigt selbst in Timesheets — für ihn keine eigene Liste
    $a = $pdo->prepare("SELECT Admin FROM Benutzer WHERE id = ?");
    $a->execute([$uid]);
    if (tsIsPayrollAdmin($uid, (bool)$a->fetchColumn())) return [];
    // Laufenden Zeitraum für die AP-Musiker ausfüllen, damit neue Einsätze gleich erscheinen
    try {
        $period = tsPeriodFor($pdo, $cfg, tsToday());
        foreach (tsProfilesWithMethod($pdo) as $p) {
            if (tsKindFor($p['PayMethod']) === 'check_request') tsEnsurePeriod($pdo, $cfg, $period, (int)$p['BenutzerID']);
        }
    } catch (Throwable $e) { tsLog('leader sheets ensure: ' . $e->getMessage()); }
    $ph = implode(',', array_fill(0, count($groups), '?'));
    $s = $pdo->prepare("SELECT DISTINCT t.id FROM Timesheets t
                        JOIN PayPeriods p ON p.id = t.PeriodID
                        JOIN TimesheetLines l ON l.TimesheetID = t.id AND l.Deleted = 0
                        JOIN ServiceChoirs sc ON sc.DiensteID = l.DiensteID
                        WHERE t.Kind = 'check_request' AND t.BenutzerID <> ? AND p.EndDate >= ? AND p.StartDate >= ? AND sc.ChoirID IN ($ph)
                          AND (p.Status = 'open' OR t.Status = 'approved')");
    $s->execute(array_merge([$uid, tsAddDays(tsToday(), -60), TS_LEADER_START], $groups));
    $names = $pdo->prepare("SELECT GROUP_CONCAT(DISTINCT c.Name ORDER BY c.Name SEPARATOR ', ')
                            FROM ServiceChoirs sc JOIN Choirs c ON c.id = sc.ChoirID WHERE sc.DiensteID = ?");
    $out = [];
    foreach ($s->fetchAll(PDO::FETCH_COLUMN) as $id) $out[] = tsLeaderSheet($pdo, (int)$id, $groups, $names);
    usort($out, fn($a, $b) => strcmp($b['EndDate'], $a['EndDate']) ?: strcmp($a['PersonName'], $b['PersonName']));
    return $out;
}

/** Ein Zettel für den Gruppenleiter: nur, was er braucht (keine Unterschriften, keine Sätze anderer Personen). */
function tsLeaderSheet(PDO $pdo, int $id, ?array $groups = null, ?PDOStatement $names = null): array {
    $sheet = tsSheetRow($pdo, $id) ?? tsFail('Check request not found.', 404);
    $names ??= $pdo->prepare("SELECT GROUP_CONCAT(DISTINCT c.Name ORDER BY c.Name SEPARATOR ', ')
                              FROM ServiceChoirs sc JOIN Choirs c ON c.id = sc.ChoirID WHERE sc.DiensteID = ?");
    $lines = [];
    $total = 0.0;
    foreach (tsLines($pdo, $id) as $l) {
        if ((int)$l['Deleted']) continue;
        $group = '';
        if ($l['DiensteID']) { $names->execute([(int)$l['DiensteID']]); $group = (string)$names->fetchColumn(); }
        $lines[] = ['EventDate' => $l['EventDate'], 'EventName' => $l['EventName'], 'Amount' => $l['Amount'] === null ? null : (float)$l['Amount'], 'Group' => $group];
        $total += (float)$l['Amount'];
    }
    return [
        'id' => (int)$sheet['id'], 'Status' => $sheet['Status'], 'PersonName' => $sheet['PersonName'],
        'StartDate' => $sheet['StartDate'], 'EndDate' => $sheet['EndDate'], 'PeriodStatus' => $sheet['PeriodStatus'],
        'SubmittedAt' => $sheet['SubmittedAt'], 'RequestedBy' => $sheet['RequestedBy'] ? (int)$sheet['RequestedBy'] : null,
        'RequesterName' => $sheet['RequesterName'], 'ApprovedAt' => $sheet['ApprovedAt'], 'ApproverName' => $sheet['ApproverName'],
        'lines' => $lines, 'total' => round($total, 2),
    ];
}

/** Gruppenleiter fordert den Check an → wartet beim Music Director (Timesheets). */
function tsLeaderRequest(PDO $pdo, int $sheetId, int $uid, string $login): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Check request not found.', 404);
    if (!tsLeaderCanSee($pdo, $sheet, $uid)) tsFail('This check request is not for one of your groups.', 403);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
    if ($sheet['Status'] !== 'draft') tsFail($sheet['Status'] === 'approved' ? 'This check request is already approved.' : 'This check request was already requested.', 409);
    $lines = array_filter(tsLines($pdo, $sheetId), fn($l) => !(int)$l['Deleted']);
    if (!$lines) tsFail('This check request has no entries.', 409);
    foreach ($lines as $l) if ($l['Amount'] === null) tsFail('An amount is missing (' . $l['EventName'] . '). Please ask the music director.', 409);
    $pdo->prepare("UPDATE Timesheets SET Status = 'submitted', SubmittedAt = ?, RequestedBy = ?, modified_at = NOW(), modified_by = ?
                   WHERE id = ? AND Status = 'draft'")
        ->execute([tsNowLocal(), $uid, mb_substr($login, 0, 64), $sheetId]);
    tsLog("leader request sheet #$sheetId by $login");
    tsNotifyRequested($pdo, tsSheetRow($pdo, $sheetId));
    return tsLeaderSheet($pdo, $sheetId);
}

/** Anforderung zurückziehen (solange nicht genehmigt). */
function tsLeaderWithdraw(PDO $pdo, int $sheetId, int $uid, string $login): array {
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Check request not found.', 404);
    if (!tsLeaderCanSee($pdo, $sheet, $uid)) tsFail('This check request is not for one of your groups.', 403);
    if ($sheet['Status'] !== 'submitted') tsFail('Only a requested check can be withdrawn.', 409);
    $pdo->prepare("UPDATE Timesheets SET Status = 'draft', SubmittedAt = NULL, RequestedBy = NULL, modified_at = NOW(), modified_by = ? WHERE id = ? AND Status = 'submitted'")
        ->execute([mb_substr($login, 0, 64), $sheetId]);
    tsLog("leader withdraw sheet #$sheetId by $login");
    return tsLeaderSheet($pdo, $sheetId);
}

/** Angefordert → Mail an den Music Director (contact_music_director, sonst admin_email). */
/* ---------------------------------------------------------------------------------------------
 * Zahlungsprofil durch den Gruppenleiter (seit 25.10.2026): Der Leiter (ChoirStaff director) einer
 * Gruppe sieht im Benutzerformular (Reiter „Payment") bei Mitgliedern SEINER Gruppen nur die
 * allgemeinen Angaben und „Paid per group" für seine Gruppen — keine Sätze, keine Codes, keine Notizen.
 * Zahlungsweg nur „keiner" oder AP (Check Request). Wer schon über Timesheet/ADP bezahlt wird, bleibt
 * dort schreibgeschützt. Jede Änderung geht per Mail an den Music Director.
 * ------------------------------------------------------------------------------------------- */
const TS_LEADER_METHODS = ['', 'ap'];
const TS_LEADER_GROUP_PAY = ['', 'ensemble'];

/** Aktive Mitgliedschaften von $uid in Gruppen, die $leader leitet: [{id, ChoirID, PayRole, ChoirName}] */
function tsLeaderMemberships(PDO $pdo, int $leader, int $uid): array {
    $groups = tsLedGroups($pdo, $leader);
    if (!$groups || $uid <= 0 || $uid === $leader) return [];
    $ph = implode(',', array_fill(0, count($groups), '?'));
    $s = $pdo->prepare("SELECT m.id, m.ChoirID, m.PayRole, c.Name AS ChoirName FROM ChoirMembers m JOIN Choirs c ON c.id = m.ChoirID
                        WHERE m.BenutzerID = ? AND COALESCE(m.Active, 1) = 1 AND m.ChoirID IN ($ph) ORDER BY c.Name");
    $s->execute(array_merge([$uid], $groups));
    return $s->fetchAll(PDO::FETCH_ASSOC);
}

/** Eingeschränktes Profil für den Gruppenleiter, null = kein Zugriff. */
function tsLeaderProfile(PDO $pdo, int $leader, int $uid): ?array {
    $groups = tsLeaderMemberships($pdo, $leader, $uid);
    if (!$groups) return null;
    $s = $pdo->prepare("SELECT PayMethod, ActiveFrom, ActiveUntil, Employer, LegalName FROM PayrollProfiles WHERE BenutzerID = ?");
    $s->execute([$uid]);
    $p = $s->fetch(PDO::FETCH_ASSOC) ?: ['PayMethod' => null, 'ActiveFrom' => null, 'ActiveUntil' => null, 'Employer' => null, 'LegalName' => null];
    $p['BenutzerID'] = $uid;
    $p['GroupPay'] = $groups;
    $locked = !in_array((string)($p['PayMethod'] ?? ''), TS_LEADER_METHODS, true);
    $methods = ['ap' => TS_METHODS['ap']];
    if ($locked) $methods = [$p['PayMethod'] => TS_METHODS[$p['PayMethod']] ?? ['label' => $p['PayMethod']]] + $methods;
    return ['scope' => 'leader', 'locked' => $locked, 'profile' => $p, 'methods' => $methods];
}

/** Speichern durch den Gruppenleiter: nur allgemeine Angaben + PayRole seiner Gruppen. */
function tsLeaderSaveProfile(PDO $pdo, int $leader, int $uid, array $in, string $login): array {
    $cur = tsLeaderProfile($pdo, $leader, $uid);
    if (!$cur) tsFail('You can only edit payment for members of the groups you lead.', 403);
    $old = $cur['profile'];
    $changes = [];
    if (!$cur['locked']) {
        $method = trim((string)($in['PayMethod'] ?? ''));
        if (!in_array($method, TS_LEADER_METHODS, true)) tsFail('Group leaders can only choose "Paid by AP (check request)" or none.');
        $from = ($in['ActiveFrom'] ?? '') === '' ? null : (tsValidDate((string)$in['ActiveFrom']) ?? tsFail('Invalid "from" date.'));
        $until = ($in['ActiveUntil'] ?? '') === '' ? null : (tsValidDate((string)$in['ActiveUntil']) ?? tsFail('Invalid "until" date.'));
        if ($from && $until && $until < $from) tsFail('"Until" is before "from".');
        $str = fn($k) => ($v = trim((string)($in[$k] ?? ''))) === '' ? null : mb_substr($v, 0, 255);
        $new = ['PayMethod' => $method ?: null, 'ActiveFrom' => $from, 'ActiveUntil' => $until, 'Employer' => $str('Employer'), 'LegalName' => $str('LegalName')];
        foreach ($new as $k => $v) {
            if ((string)($old[$k] ?? '') !== (string)($v ?? '')) $changes[] = [$k, $old[$k] ?? null, $v];
        }
        if ($changes) {
            $pdo->prepare("INSERT INTO PayrollProfiles (BenutzerID, PayMethod, ActiveFrom, ActiveUntil, Employer, LegalName, created_at, modified_at, modified_by)
                           VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW(), ?)
                           ON DUPLICATE KEY UPDATE PayMethod = VALUES(PayMethod), ActiveFrom = VALUES(ActiveFrom), ActiveUntil = VALUES(ActiveUntil),
                                  Employer = VALUES(Employer), LegalName = VALUES(LegalName), modified_at = NOW(), modified_by = VALUES(modified_by)")
                ->execute([$uid, $new['PayMethod'], $from, $until, $new['Employer'], $new['LegalName'], mb_substr($login, 0, 64)]);
        }
    }
    if (isset($in['GroupPay']) && is_array($in['GroupPay'])) {
        $mine = [];
        foreach ($cur['profile']['GroupPay'] as $g) $mine[(int)$g['id']] = $g;
        $upd = $pdo->prepare("UPDATE ChoirMembers SET PayRole = ?, modified_at = NOW(), modified_by = ? WHERE id = ? AND BenutzerID = ?");
        foreach ($in['GroupPay'] as $mid => $role) {
            $g = $mine[(int)$mid] ?? null;
            if (!$g) continue;   // fremde Gruppe: nicht anfassen
            $role = (string)$role;
            if ((string)($g['PayRole'] ?? '') === $role) continue;
            if (!in_array($role, TS_LEADER_GROUP_PAY, true)) tsFail('Group leaders can only set "Paid – ensemble rate" or volunteer.');
            $upd->execute([$role === '' ? null : $role, mb_substr($login, 0, 64), (int)$mid, $uid]);
            $changes[] = ['Paid per group: ' . $g['ChoirName'], $g['PayRole'] ?? null, $role ?: null];
        }
    }
    if ($changes) {
        tsLog("profile #$uid changed by group leader $login: " . json_encode($changes));
        tsRefreshSheetNames($pdo, $uid);
        tsNotifyLeaderProfile($pdo, $leader, $uid, $changes);
    }
    return tsLeaderProfile($pdo, $leader, $uid);
}

/** Mail an den Music Director: Gruppenleiter hat ein Zahlungsprofil geändert. */
function tsNotifyLeaderProfile(PDO $pdo, int $leader, int $uid, array $changes): void {
    try {
        require_once __DIR__ . '/config-helper.php';
        require_once __DIR__ . '/mail-helper.php';
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $md = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' LIMIT 1")->fetchColumn() ?: 0);
        $s = $pdo->prepare("SELECT id, CONCAT_WS(' ', Vorname, Nachname) AS name, Email FROM Benutzer WHERE id IN (?, ?, ?)");
        $s->execute([$md, $leader, $uid]);
        $u = [];
        foreach ($s->fetchAll(PDO::FETCH_ASSOC) as $r) $u[(int)$r['id']] = $r;
        $to = trim((string)($u[$md]['Email'] ?? '')) ?: AppConfig::instance()->get('admin_email', '');
        if (!$to) return;
        $who = $u[$leader]['name'] ?? 'A group leader';
        $name = $u[$uid]['name'] ?? 'a musician';
        $label = function ($k, $v) {
            if ($v === null || $v === '') return '—';
            if ($k === 'PayMethod') return TS_METHODS[$v]['label'] ?? $v;
            if (str_starts_with($k, 'Paid per group')) return ['ensemble' => 'Paid – ensemble rate', 'cantor' => 'Paid – cantor rate', 'service_cantor' => 'Cantor of the Mass'][$v] ?? $v;
            return $v;
        };
        $keyLabel = ['PayMethod' => 'Payment method', 'ActiveFrom' => 'Valid from', 'ActiveUntil' => 'Valid until', 'Employer' => 'Employer', 'LegalName' => 'Name for accounting'];
        $rows = '';
        foreach ($changes as [$k, $a, $b]) {
            $rows .= '<tr><td style="padding:2px 12px 2px 0;">' . $esc($keyLabel[$k] ?? $k) . '</td><td style="padding:2px 12px 2px 0;color:#6b7280;">' . $esc($label($k, $a))
                   . '</td><td style="padding:2px 0;">→ <strong>' . $esc($label($k, $b)) . '</strong></td></tr>';
        }
        $html = '<p><strong>' . $esc($who) . '</strong> changed the payment settings of <strong>' . $esc($name) . '</strong>:</p>'
              . '<table style="border-collapse:collapse;font-size:14px;">' . $rows . '</table>'
              . '<p>Rates and payroll codes are unchanged (standard rate of the code). You can adjust them in the user form → Payment.</p>';
        $res = tsMail($pdo, [$to], "Payment settings: $name (changed by $who)", $html, strip_tags(str_replace('</tr>', "\n", $html)));
        tsLog(empty($res['ok']) ? "mail(leader profile) FAIL #$uid: " . ($res['error'] ?? '?') : "mail(leader profile) ok #$uid");
    } catch (Throwable $e) {
        tsLog("notify(leader profile) exception #$uid: " . $e->getMessage());
    }
}

function tsNotifyRequested(PDO $pdo, array $sheet): void {
    try {
        require_once __DIR__ . '/config-helper.php';
        require_once __DIR__ . '/mail-helper.php';
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $to = '';
        $md = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' LIMIT 1")->fetchColumn() ?: 0);
        if ($md > 0) {
            $s = $pdo->prepare("SELECT Email FROM Benutzer WHERE id = ?");
            $s->execute([$md]);
            $to = trim((string)$s->fetchColumn());
        }
        if ($to === '') $to = AppConfig::instance()->get('admin_email', '');
        if (!$to) return;
        $s = $pdo->prepare("SELECT COALESCE(SUM(Amount), 0) FROM TimesheetLines WHERE TimesheetID = ? AND Deleted = 0");
        $s->execute([(int)$sheet['id']]);
        $total = '$' . number_format((float)$s->fetchColumn(), 2);
        $who = $sheet['RequesterName'] ?: 'A group leader';
        $name = $sheet['PersonName'] ?: 'a musician';
        $link = tsAppLink();
        $html = '<p><strong>' . $esc($who) . '</strong> requested the check for <strong>' . $esc($name) . '</strong> (' . $esc($total) . ', pay period ' . $esc(tsFmtPeriod($sheet)) . ').</p>'
              . '<p>Please approve it in <strong>Timesheets</strong>' . ($link ? ' (<a href="' . $esc($link) . '">open</a>)' : '') . '.</p>';
        $res = tsMail($pdo, [$to], "Check request: $name — $total (requested by $who)", $html, strip_tags($html));
        tsLog(empty($res['ok']) ? "mail(requested) FAIL #{$sheet['id']}: " . ($res['error'] ?? '?') : "mail(requested) ok #{$sheet['id']}");
    } catch (Throwable $e) {
        tsLog("notify(requested) exception #{$sheet['id']}: " . $e->getMessage());
    }
}

/** Eingereicht → Mail an admin_email. */
function tsNotifySubmitted(PDO $pdo, array $sheet): void {
    try {
        require_once __DIR__ . '/config-helper.php';
        require_once __DIR__ . '/mail-helper.php';
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $name = $sheet['PersonName'] ?: 'An employee';
        $to = AppConfig::instance()->get('admin_email', '');
        if ($to) {
            $link = tsAppLink();
            $html = '<p><strong>' . $esc($name) . '</strong> signed and submitted the timesheet for ' . $esc(tsFmtPeriod($sheet)) . '.</p>'
                  . '<p>Please review it in <strong>Timesheets</strong>' . ($link ? ' (<a href="' . $esc($link) . '">open</a>)' : '') . '.</p>';
            $res = tsMail($pdo, [$to], "Timesheet submitted: $name (" . tsFmtPeriod($sheet) . ')', $html, strip_tags($html));
            tsLog(empty($res['ok']) ? "mail(submitted) FAIL #{$sheet['id']}: " . ($res['error'] ?? '?') : "mail(submitted) ok #{$sheet['id']}");
        }
    } catch (Throwable $e) {
        tsLog("notify(submitted) exception #{$sheet['id']}: " . $e->getMessage());
    }
}

/** Genehmigt / zurückgegeben → Mail an den Mitarbeiter. */
function tsNotifyDecided(PDO $pdo, array $sheet, string $decision): void {
    try {
        require_once __DIR__ . '/mail-helper.php';
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $approved = $decision === 'approved';
        $email = trim((string)($sheet['PersonEmail'] ?? ''));
        if ($email) {
            $link = tsAppLink();
            $personal = false;
            if (!$approved) {
                // Korrektur: neuer persönlicher Link bis zur Payroll-Frist (Mo 17:00 kalifornische Zeit) oder bis zum Abschicken.
                // Admins und Leute mit Passwort melden sich normal an.
                $u = $pdo->prepare("SELECT * FROM Benutzer WHERE id = ?");
                $u->execute([(int)$sheet['BenutzerID']]);
                $b = $u->fetch(PDO::FETCH_ASSOC) ?: [];
                require_once __DIR__ . '/permissions.php';
                if ($b && empty(buildPermissions($b)['Admin'])) {
                    require_once __DIR__ . '/payroll-reminder-lib.php';
                    $cfg = tsConfig($pdo);
                    $link = prIssueLink($pdo, (int)$sheet['BenutzerID'], (string)$sheet['StartDate'],
                                        tsAddDays((string)$sheet['EndDate'], $cfg['payrollDays']), $cfg['payrollTime']);
                    $personal = true;
                }
            }
            $html = '<p>Your timesheet for ' . $esc(tsFmtPeriod($sheet)) . ' was <strong>' . ($approved ? 'approved' : 'returned to you') . '</strong>.</p>'
                  . (!$approved && $sheet['ReturnNote'] ? '<p><strong>Note:</strong><br>' . nl2br($esc($sheet['ReturnNote'])) . '</p><p>Please correct it and sign again.</p>' : '')
                  . ($link ? '<p><a href="' . $esc($link) . '">Open ' . ($personal ? 'my timesheet' : 'Timesheets') . '</a></p>' : '')
                  . ($personal ? '<p style="font-size:12px;color:#94a3b8">This link is personal — please do not forward it. It stops working once you submit your timesheet or at the payroll deadline. You can always sign in to the app as usual, too.</p>' : '');
            $res = tsMail($pdo, [$email], $approved ? 'Your timesheet was approved' : 'Your timesheet needs a change', $html, strip_tags($html));
            tsLog(empty($res['ok']) ? "mail(decided) FAIL #{$sheet['id']}: " . ($res['error'] ?? '?') : "mail(decided) ok #{$sheet['id']}");
        }
    } catch (Throwable $e) {
        tsLog("notify(decided) exception #{$sheet['id']}: " . $e->getMessage());
    }
}

/** Zettel bereit / Erinnerung vor der Frist (Cron: scripts/timesheets-cron.php). */
function tsNotifyEmployee(PDO $pdo, array $sheet, string $kind): bool {
    try {
        require_once __DIR__ . '/mail-helper.php';
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $email = trim((string)($sheet['PersonEmail'] ?? ''));
        $link = tsAppLink();
        $deadline = $sheet['Deadline'] ? tsFmtDeadline($pdo, (string)$sheet['Deadline'], $sheet['DeadlineTime'] ?? null) : '';
        if ($kind === 'ready') {
            $subject = 'Your timesheet is ready (' . tsFmtPeriod($sheet) . ')';
            $html = '<p>Your timesheet for ' . $esc(tsFmtPeriod($sheet)) . ' was filled in from the schedule. Please check it, correct anything that is off, and sign it'
                  . ($deadline ? ' by <strong>' . $esc($deadline) . '</strong>' : '') . '.</p>';
        } else {
            $subject = 'Reminder: please sign your timesheet (' . tsFmtPeriod($sheet) . ')';
            $html = '<p>Your timesheet for ' . $esc(tsFmtPeriod($sheet)) . ' is not signed yet' . ($deadline ? '. It is due <strong>' . $esc($deadline) . '</strong>' : '') . '.</p>';
        }
        if ($link) $html .= '<p><a href="' . $esc($link) . '">Open Timesheets</a></p>';
        $ok = false;
        if ($email) {
            $res = tsMail($pdo, [$email], $subject, $html, strip_tags($html));
            $ok = !empty($res['ok']);
            tsLog(($ok ? "mail($kind) ok" : "mail($kind) FAIL") . " #{$sheet['id']}" . ($ok ? '' : ': ' . ($res['error'] ?? '?')));
        }
        return $ok;
    } catch (Throwable $e) {
        tsLog("notify($kind) exception #{$sheet['id']}: " . $e->getMessage());
        return false;
    }
}


// ============================================================
// ANWESENHEIT BEZAHLTER ENSEMBLE-MITGLIEDER
// ============================================================

/** Bezahlte Mitglieder der Chöre eines Dienstes, mit abgehakter Anwesenheit; dazu eingesprungene
 *  Aushilfen (subs) und die Liste der möglichen Aushilfen (candidates, Benutzer.IsSubstitute). */
function tsAttendanceFor(PDO $pdo, int $serviceId): array {
    $q = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, WithChoir, NoRehearsal, BenutzerID, AttendanceConfirmedAt, AttendanceConfirmedBy FROM Dienste WHERE id = ?");
    $q->execute([$serviceId]);
    $d = $q->fetch(PDO::FETCH_ASSOC) ?: tsFail('Service not found.', 404);
    $day = substr((string)$d['Datum'], 0, 10);
    $q = $pdo->prepare("SELECT m.BenutzerID, m.PayRole, m.Role, c.Name AS ChoirName, b.Vorname, b.Nachname
                        FROM ServiceChoirs sc
                        JOIN ChoirMembers m ON m.ChoirID = sc.ChoirID AND m.PayRole IS NOT NULL AND m.PayRole <> ''
                        JOIN Choirs c ON c.id = m.ChoirID
                        JOIN Benutzer b ON b.id = m.BenutzerID
                        WHERE sc.DiensteID = ? AND (m.Active = 1 OR m.ActiveUntil >= ?)
                        ORDER BY b.Nachname, b.Vorname");
    $q->execute([$serviceId, $day]);
    $p = $pdo->prepare("SELECT a.BenutzerID, a.PayRole, a.ReplacesID, b.Vorname, b.Nachname
                        FROM ServiceAttendance a JOIN Benutzer b ON b.id = a.BenutzerID WHERE a.DiensteID = ?");
    $p->execute([$serviceId]);
    $attRows = $p->fetchAll(PDO::FETCH_ASSOC);
    $present = []; $subs = [];
    foreach ($attRows as $r) {
        if (!empty($r['PayRole'])) {
            $subs[] = ['id' => (int)$r['BenutzerID'], 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']),
                       'replaces' => (int)$r['ReplacesID'], 'payRole' => $r['PayRole']];
        } else {
            $present[(int)$r['BenutzerID']] = true;
        }
    }
    $people = [];
    $choirNames = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $uid = (int)$r['BenutzerID'];
        $choirNames[$r['ChoirName']] = true;
        if (isset($people[$uid])) continue;
        $people[$uid] = [
            'id' => $uid, 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']), 'choir' => $r['ChoirName'],
            'role' => (string)($r['Role'] ?? ''),
            'payRole' => $r['PayRole'],
            'payLabel' => $r['PayRole'] === TS_SERVICE_CANTOR ? 'Cantor of the Mass – paid as cantor' : (TS_MEMBER_PAY_ROLES[$r['PayRole']] ?? $r['PayRole']),
            'present' => isset($present[$uid]), 'isCantor' => (int)$d['BenutzerID'] === $uid,
            'isStandardCantor' => $r['PayRole'] === TS_SERVICE_CANTOR,
        ];
    }
    // Section Leaders dieses Termins (wie Teil 1 der Stundenzettel: alle aktiven mit Haken, wenn ein
    // SL-Chor eingetragen ist). Abwesenheit aus Absences: genehmigt → nicht abhakbar, beantragt → prüfen.
    $sectionLeaders = [];
    if (tsLeaderEventKind($d)) {
        $sc = $pdo->prepare("SELECT ChoirID FROM ServiceChoirs WHERE DiensteID = ?");
        $sc->execute([$serviceId]);
        $svcChoirs = array_map('strval', $sc->fetchAll(PDO::FETCH_COLUMN));
        $slChoirs = tsConfig($pdo)['slChoirs'];
        if ($svcChoirs && (!$slChoirs || array_intersect($svcChoirs, $slChoirs))) {
            foreach ($svcChoirs as $cn) { $n = $pdo->prepare("SELECT Name FROM Choirs WHERE id = ?"); $n->execute([$cn]); if ($nm = $n->fetchColumn()) $choirNames[$nm] = true; }
            $ab = $pdo->prepare("SELECT id, BenutzerID, Status, Grund FROM Absences WHERE DiensteID = ?");
            $ab->execute([$serviceId]);
            $absBy = [];
            foreach ($ab->fetchAll(PDO::FETCH_ASSOC) as $r) $absBy[(int)$r['BenutzerID']] = $r;
            $sl = $pdo->query("SELECT b.id, b.Vorname, b.Nachname, v.Label AS Voice FROM Benutzer b LEFT JOIN VoiceParts v ON v.id = b.VoiceID
                               WHERE b.`Section Leader` = 1 AND b.Aktiv = 1 ORDER BY v.SortOrder IS NULL, v.SortOrder, b.Nachname")->fetchAll(PDO::FETCH_ASSOC);
            foreach ($sl as $r) {
                $uid = (int)$r['id'];
                $a = $absBy[$uid] ?? null;
                $st = $a ? (strtolower(trim((string)$a['Status'])) ?: 'approved') : '';
                $sectionLeaders[] = ['id' => $uid, 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']), 'voice' => (string)($r['Voice'] ?? ''),
                    'absence' => $a ? ['id' => (int)$a['id'], 'status' => $st, 'reason' => (string)($a['Grund'] ?? '')] : null,
                    'present' => isset($present[$uid])];
            }
        }
    }
    // Mögliche Aushilfen: markierte Substitutes und (seit 05.11.2026) alle Kantoren, z. B. Carrie Dike für einen
    // Section Leader; wer in der Notiz den Chor nennt, steht oben. Wer hier schon Stammplatz/SL ist, fehlt.
    $candidates = [];
    if ($people || $sectionLeaders) {
        $c = $pdo->query("SELECT id, Vorname, Nachname, SubstituteNotes FROM Benutzer
                          WHERE (IsSubstitute = 1 OR Kantor = 1) AND Aktiv = 1 ORDER BY Nachname, Vorname")->fetchAll(PDO::FETCH_ASSOC);
        $slIds = array_flip(array_column($sectionLeaders, 'id'));
        foreach ($c as $r) {
            if (isset($people[(int)$r['id']]) || isset($slIds[(int)$r['id']])) continue;
            $notes = (string)($r['SubstituteNotes'] ?? '');
            $match = false;
            foreach (array_keys($choirNames) as $cn) if ($cn !== '' && stripos($notes, $cn) !== false) $match = true;
            $candidates[] = ['id' => (int)$r['id'], 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']), 'notes' => $notes, 'match' => $match];
        }
        usort($candidates, fn($a, $b) => ($b['match'] <=> $a['match']) ?: strcasecmp($a['name'], $b['name']));
    }
    // Zusätzliche Musiker (nur Hochzeit/Beerdigung/Quinceañera): geplant, abhaken wie die anderen
    $extras = []; $musicianCandidates = [];
    $withExtras = tsAllowsExtraMusicians((int)$d['Auswahl']);
    if ($withExtras) {
        // paid = hat ein Payroll-Profil (dann rechnet die Payroll ab), sonst ehrenamtlich
        $q = $pdo->prepare("SELECT m.BenutzerID, m.Role, b.Vorname, b.Nachname,
                                   EXISTS (SELECT 1 FROM PayrollProfiles pp WHERE pp.BenutzerID = m.BenutzerID) AS Paid
                            FROM ServiceMusicians m JOIN Benutzer b ON b.id = m.BenutzerID WHERE m.DiensteID = ? ORDER BY m.id");
        $q->execute([$serviceId]);
        $presentAll = array_flip(array_map('intval', array_column($attRows, 'BenutzerID')));
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $extras[] = ['id' => (int)$r['BenutzerID'], 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']),
                         'role' => (string)$r['Role'], 'present' => isset($presentAll[(int)$r['BenutzerID']]), 'paid' => (bool)$r['Paid']];
        }
        // Auswahl: alle Aktiven; Kantoren, Organisten, Pianisten und Aushilfen zuerst
        $c = $pdo->query("SELECT b.id, b.Vorname, b.Nachname, b.Kantor, b.Organist, b.Pianist, b.IsSubstitute, b.SubstituteNotes, b.Instruments, b.W9OnFile,
                                 (SELECT GROUP_CONCAT(m.Role SEPARATOR ' | ') FROM ChoirMembers m WHERE m.BenutzerID = b.id AND COALESCE(m.Role, '') <> '') AS MemberRoles
                          FROM Benutzer b WHERE b.Aktiv = 1 ORDER BY b.Nachname, b.Vorname")->fetchAll(PDO::FETCH_ASSOC);
        foreach ($c as $r) {
            $tags = array_filter([$r['Kantor'] ? 'Cantor' : '', $r['Organist'] ? 'Organist' : '', $r['Pianist'] ? 'Pianist' : '',
                                  $r['IsSubstitute'] ? 'Substitute' : '']);
            $musicianCandidates[] = ['id' => (int)$r['id'], 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']),
                                     'instrument' => tsGuessInstrument((string)$r['MemberRoles'] . ' | ' . (string)$r['SubstituteNotes'], $r),
                                     'w9' => (bool)$r['W9OnFile'],
                                     'plays' => tsInstrumentsAll((string)$r['MemberRoles'] . ' | ' . (string)$r['SubstituteNotes'], $r),
                                     'musician' => $tags || trim((string)$r['SubstituteNotes']) !== '', 'notes' => trim(implode(', ', $tags) . ((string)$r['SubstituteNotes'] !== '' ? ' — ' . $r['SubstituteNotes'] : ''))];
        }
    }
    return ['serviceId' => $serviceId, 'confirmedAt' => $d['AttendanceConfirmedAt'], 'confirmedBy' => $d['AttendanceConfirmedBy'],
            'drafted' => !$d['AttendanceConfirmedAt'] && $attRows,   // Entwurf gespeichert → Haken so zeigen, wie gespeichert
            'cantorId' => $d['BenutzerID'] ? (int)$d['BenutzerID'] : null,
            'withExtras' => $withExtras, 'extras' => $extras, 'musicianCandidates' => $musicianCandidates,
            'people' => array_values($people), 'sectionLeaders' => $sectionLeaders, 'subs' => $subs, 'candidates' => $candidates];
}

/** Anwesenheit speichern und bestätigen (ersetzt die bisherige Liste).
 *  $subs: [{id, replaces}] — Aushilfe springt für ein bezahltes Stamm-Mitglied ein und bekommt dessen Satz;
 *  die vertretene Person gilt damit als nicht da. */
function tsAttendanceSave(PDO $pdo, int $serviceId, array $presentIds, string $login, array $subs = [], bool $confirm = true): array {
    $cur = tsAttendanceFor($pdo, $serviceId);
    // Entwurf (vor der Messe planen, z. B. Aushilfe eintragen): nur solange nicht bestätigt — zählt nicht für Stundenzettel
    if (!$confirm && $cur['confirmedAt']) return $cur;
    $byId = [];
    foreach ($cur['people'] as $pp) $byId[$pp['id']] = $pp;
    $absentSl = [];
    foreach ($cur['sectionLeaders'] as $sl) {
        $byId[$sl['id']] ??= ['id' => $sl['id'], 'payRole' => TS_SL_SUB_ROLE, 'isCantor' => false, 'isStandardCantor' => false];
        if (($sl['absence']['status'] ?? '') === 'approved') $absentSl[] = $sl['id'];
    }
    $subRows = [];
    $chk = $pdo->prepare("SELECT 1 FROM Benutzer WHERE id = ? AND Aktiv = 1");
    foreach ($subs as $sub) {
        $sid = (int)($sub['id'] ?? 0); $rep = (int)($sub['replaces'] ?? 0);
        $who = $byId[$rep] ?? null;
        if (!$sid || !$who || ($who['isCantor'] && !$who['isStandardCantor']) || isset($byId[$sid]) || isset($subRows[$rep])) continue;
        $chk->execute([$sid]);
        if (!$chk->fetchColumn()) continue;
        if (in_array($sid, array_column($subRows, 'id'), true)) continue;
        $subRows[$rep] = ['id' => $sid, 'role' => $who['payRole']];
    }
    $allowed = array_merge(array_keys($byId), array_column($cur['extras'], 'id'));
    $ids = array_values(array_unique(array_diff(array_intersect($allowed, array_map('intval', $presentIds)), array_keys($subRows), $absentSl)));
    $pdo->beginTransaction();
    $pdo->prepare("DELETE FROM ServiceAttendance WHERE DiensteID = ?")->execute([$serviceId]);
    $ins = $pdo->prepare("INSERT INTO ServiceAttendance (DiensteID, BenutzerID, PayRole, ReplacesID, created_at, created_by) VALUES (?, ?, ?, ?, NOW(), ?)");
    foreach ($ids as $uid) $ins->execute([$serviceId, $uid, null, null, $login]);
    foreach ($subRows as $rep => $sr) $ins->execute([$serviceId, $sr['id'], $sr['role'], $rep, $login]);
    if (!$confirm) {
        $pdo->commit();
        tsLog("attendance $serviceId draft by $login: " . implode(',', $ids)
            . ($subRows ? ' subs ' . implode(',', array_map(fn($r, $s) => $s['id'] . '→' . $r, array_keys($subRows), $subRows)) : ''));
        return tsAttendanceFor($pdo, $serviceId);
    }
    $pdo->prepare("UPDATE Dienste SET AttendanceConfirmedAt = NOW(), AttendanceConfirmedBy = ? WHERE id = ?")->execute([$login, $serviceId]);
    // Stamm-Kantor da → er ist Kantor der Messe; springt jemand für ihn ein → die Aushilfe.
    // Weder noch: nur austragen, wenn er selbst eingetragen war (sonst bleibt der Eintrag aus dem Plan).
    $cantorChanged = false;
    foreach ($cur['people'] as $pp) {
        if (!$pp['isStandardCantor']) continue;
        $new = in_array($pp['id'], $ids, true) ? $pp['id'] : ($subRows[$pp['id']]['id'] ?? null);
        if ($new === null && $cur['cantorId'] !== $pp['id']) continue;
        if ($new === $cur['cantorId']) break;
        $pdo->prepare("UPDATE Dienste SET BenutzerID = ?, CantorStipend = NULL WHERE id = ?")->execute([$new, $serviceId]);
        $cantorChanged = true;
        break;
    }
    $pdo->commit();
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'update', 'Dienste', $serviceId,
        ['AttendanceConfirmedBy' => $login] + ($cantorChanged ? ['BenutzerID' => $new, 'CantorStipend' => null] : []), null, 'attendance');
    if ($cantorChanged) {
        require_once __DIR__ . '/ws-notify.php';
        wsNotify('update', 'Dienste', $serviceId);   // offene Services-Tabellen zeigen den neuen Kantor
    }
    tsLog("attendance $serviceId confirmed by $login: " . implode(',', $ids)
        . ($subRows ? ' subs ' . implode(',', array_map(fn($r, $s) => $s['id'] . '→' . $r, array_keys($subRows), $subRows)) : ''));
    return tsAttendanceFor($pdo, $serviceId);
}

/** Vergangene Dienste im Zeitraum mit bezahlten Ensemble-Mitgliedern oder zusätzlichen Musikern,
 *  deren Anwesenheit noch offen ist. */
function tsOpenAttendance(PDO $pdo, string $start, string $end): array {
    $q = $pdo->prepare("SELECT DISTINCT d.id, d.Datum, d.Uhrzeit, c.Name AS ChoirName
                        FROM Dienste d
                        JOIN ServiceChoirs sc ON sc.DiensteID = d.id
                        JOIN ChoirMembers m ON m.ChoirID = sc.ChoirID AND m.PayRole IS NOT NULL AND m.PayRole <> ''
                        JOIN Choirs c ON c.id = sc.ChoirID
                        WHERE d.Datum BETWEEN ? AND ? AND d.Datum <= ? AND d.AttendanceConfirmedAt IS NULL
                        UNION
                        SELECT DISTINCT d.id, d.Datum, d.Uhrzeit, 'Additional musicians' AS ChoirName
                        FROM Dienste d JOIN ServiceMusicians sm ON sm.DiensteID = d.id
                        WHERE d.Datum BETWEEN ? AND ? AND d.Datum <= ? AND d.AttendanceConfirmedAt IS NULL
                        ORDER BY Datum, Uhrzeit");
    $q->execute([$start, $end, tsToday(), $start, $end, tsToday()]);
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $out[(int)$r['id']] ??= $r;
    return array_values($out);
}

/** Zusätzliche Musiker je Dienst im Zeitraum (Services-Tabelle): { DiensteID: [{id, name, role}] }. */
function tsMusiciansRange(PDO $pdo, string $start, string $end): array {
    $q = $pdo->prepare("SELECT m.DiensteID, m.BenutzerID, m.Role, b.Vorname, b.Nachname
                        FROM ServiceMusicians m JOIN Dienste d ON d.id = m.DiensteID JOIN Benutzer b ON b.id = m.BenutzerID
                        WHERE d.Datum BETWEEN ? AND ? ORDER BY m.id");
    $q->execute([$start, $end]);
    $out = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[(int)$r['DiensteID']][] = ['id' => (int)$r['BenutzerID'], 'name' => trim($r['Vorname'] . ' ' . $r['Nachname']), 'role' => (string)$r['Role']];
    }
    return $out;
}

/**
 * Instrument einer Person für „Additional musicians“ vorschlagen (05.10.2026): erst Benutzer.Instruments
 * (Migration 167), sonst Instrument-Wörter aus Ensemble-Rolle/Notiz (instruments-lib.php), sonst
 * Cantor/Organ/Piano nach Haken. '' = kein Vorschlag.
 */
function tsGuessInstrument(string $texts, array $flags): string {
    require_once __DIR__ . '/instruments-lib.php';
    $own = instrumentsParse($flags['Instruments'] ?? null);   // gepflegtes Feld (Benutzerformular) zuerst
    if ($own) return $own[0];
    $found = instrumentsFromText($texts);
    if ($found) return $found[0];
    if (!empty($flags['Kantor'])) return 'Cantor';
    if (!empty($flags['Organist'])) return 'Organ';
    if (!empty($flags['Pianist'])) return 'Piano';
    return '';
}

/** Alle Instrumente einer Person (Ensemble-Filter „nur Trompeter“, 16.11.2026): Benutzerformular + Rollen/Notizen + Organist/Pianist. */
function tsInstrumentsAll(string $texts, array $flags): array {
    require_once __DIR__ . '/instruments-lib.php';
    $all = array_merge(instrumentsParse($flags['Instruments'] ?? null), instrumentsFromText($texts));
    if (!empty($flags['Organist'])) $all[] = 'Organ';
    if (!empty($flags['Pianist'])) $all[] = 'Piano';
    return array_values(array_unique($all));
}

/** Musiker für einen Termin eintragen/ändern (Rolle frei, z. B. „Cantor", „Violin"). */
function tsMusicianSave(PDO $pdo, int $serviceId, int $userId, string $role, string $login): array {
    $q = $pdo->prepare("SELECT Auswahl FROM Dienste WHERE id = ?");
    $q->execute([$serviceId]);
    $a = $q->fetchColumn();
    if ($a === false) tsFail('Service not found.', 404);
    if (!tsAllowsExtraMusicians((int)$a)) tsFail('Additional musicians only for Masses, choir rehearsals, weddings and funerals.', 400);
    $chk = $pdo->prepare("SELECT 1 FROM Benutzer WHERE id = ? AND Aktiv = 1");
    $chk->execute([$userId]);
    if (!$chk->fetchColumn()) tsFail('Person not found.', 404);
    $role = mb_substr(trim($role), 0, 60);
    $pdo->prepare("INSERT INTO ServiceMusicians (DiensteID, BenutzerID, Role, created_at, created_by) VALUES (?, ?, ?, NOW(), ?)
                   ON DUPLICATE KEY UPDATE Role = VALUES(Role)")->execute([$serviceId, $userId, $role, $login]);
    tsLog("musician $userId ($role) added to $serviceId by $login");
    return tsAttendanceFor($pdo, $serviceId);
}

function tsMusicianRemove(PDO $pdo, int $serviceId, int $userId, string $login): array {
    $pdo->prepare("DELETE FROM ServiceMusicians WHERE DiensteID = ? AND BenutzerID = ?")->execute([$serviceId, $userId]);
    $pdo->prepare("DELETE FROM EnsembleSeats WHERE DiensteID = ? AND BenutzerID = ?")->execute([$serviceId, $userId]);   // Platz mit Gage
    $pdo->prepare("DELETE FROM ServiceAttendance WHERE DiensteID = ? AND BenutzerID = ? AND PayRole IS NULL")->execute([$serviceId, $userId]);
    tsLog("musician $userId removed from $serviceId by $login");
    return tsAttendanceFor($pdo, $serviceId);
}


// ============================================================
// PERSÖNLICHER LINK VOM MUSIC DIRECTOR (19.11.2026)
// ============================================================

/**
 * Letzter persönlicher Link einer Person für einen Zeitraum (Anzeige im Zettel für den Admin).
 * ['sentAt', 'sentTo', 'expiresAt' (Ortszeit), 'active', 'uses', 'byAdmin']
 */
function tsLastPersonalLink(PDO $pdo, int $uid, string $periodStart): ?array {
    $st = $pdo->prepare("SELECT created_at, ExpiresAt, UseCount, SentBy, SentTo FROM TimesheetLinks WHERE BenutzerID = ? AND PeriodStart = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$uid, $periodStart]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    if (!$r) return null;
    $exp = new DateTimeImmutable((string)$r['ExpiresAt'], new DateTimeZone('UTC'));
    return [
        'sentAt'    => (new DateTimeImmutable((string)$r['created_at'], new DateTimeZone('UTC')))->setTimezone(church_tz())->format('Y-m-d H:i:s'),   // NOW() der DB = UTC
        'sentTo'    => (string)($r['SentTo'] ?? ''),
        'expiresAt' => $exp->setTimezone(church_tz())->format('Y-m-d H:i:s'),
        'active'    => $exp > new DateTimeImmutable('now', new DateTimeZone('UTC')),
        'uses'      => (int)$r['UseCount'],
        'byAdmin'   => !empty($r['SentBy']),
    ];
}

/**
 * Music Director schickt einer Person einen gesicherten Link zu ihrem Timesheet (Erinnerung, vergessen einzutragen,
 * einmalige Aushilfe ohne Passwort). Der Link gilt bis zum Ende des Abrechnungszeitraums (letzter Tag 23:59, mindestens
 * 24 Stunden) oder bis die Person abschickt; so lange ist auch ihre Frist verlängert (Timesheets.DeadlineUntil).
 * $mode 'email' = per Mail an die hinterlegte Adresse, 'copy' = nur Link zurückgeben (z. B. für eine SMS).
 */
function tsSendPersonalLink(PDO $pdo, int $sheetId, string $mode, int $adminId, string $login): array {
    require_once __DIR__ . '/payroll-reminder-lib.php';
    require_once __DIR__ . '/permissions.php';
    $sheet = tsSheetRow($pdo, $sheetId) ?? tsFail('Timesheet not found.', 404);
    if ($sheet['Kind'] !== 'timesheet') tsFail('Check requests do not need a link — they are approved by the music director.', 409);
    if ($sheet['PeriodStatus'] !== 'open') tsFail('This pay period is closed.', 409);
    if (!in_array($sheet['Status'], ['draft', 'returned'], true)) tsFail('This timesheet is already signed.', 409);
    $u = $pdo->prepare("SELECT * FROM Benutzer WHERE id = ?");
    $u->execute([(int)$sheet['BenutzerID']]);
    $b = $u->fetch(PDO::FETCH_ASSOC) ?: tsFail('Person not found.', 404);
    if (isset($b['Aktiv']) && (string)$b['Aktiv'] === '0') tsFail('This account is not active. Please activate it first.', 409);
    $email = trim((string)($b['Email'] ?? ''));
    if ($mode === 'email' && !filter_var($email, FILTER_VALIDATE_EMAIL)) tsFail('No valid email address on file — use “Copy link” instead.', 409);
    $phone = trim((string)($b['Phone'] ?? ''));
    if ($mode === 'text' && strlen(preg_replace('/\D/', '', $phone)) < 10) tsFail('No phone number on file — use “Copy link” instead.', 409);

    // gültig bis zum letzten Tag des Zeitraums 23:59, mindestens 24 Stunden (wie prIssueLink)
    $exp = new DateTimeImmutable((string)$sheet['EndDate'] . ' 23:59', church_tz());
    $min = church_now()->modify('+24 hours');
    if ($exp < $min) $exp = $min;
    $link = prIssueLink($pdo, (int)$sheet['BenutzerID'], (string)$sheet['StartDate'], $exp->format('Y-m-d'), $exp->format('H:i'));
    $linkId = (int)$pdo->lastInsertId();
    $pdo->prepare("UPDATE TimesheetLinks SET SentBy = ?, SentTo = ? WHERE id = ?")
        ->execute([$adminId, $mode === 'email' ? mb_substr($email, 0, 255) : ($mode === 'text' ? 'text' : 'copied'), $linkId]);
    // Frist der Person bis zum Ablauf des Links verlängern (nie verkürzen)
    $until = $exp->format('Y-m-d H:i:s');
    if (empty($sheet['DeadlineUntil']) || (string)$sheet['DeadlineUntil'] < $until) {
        $pdo->prepare("UPDATE Timesheets SET DeadlineUntil = ? WHERE id = ?")->execute([$until, $sheetId]);
    }
    $validLabel = $exp->format('l, F j') . ', ' . church_format_clock($exp->format('H:i'));
    tsLog("personal link sheet #$sheetId user #{$sheet['BenutzerID']} by $login via $mode until $until");

    if ($mode === 'email') {
        $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
        $first = trim((string)($b['Vorname'] ?? '')) ?: 'there';
        $C = church_identity();
        $abbr = tsChurchAbbr();
        $returned = $sheet['Status'] === 'returned';
        $period = tsFmtPeriod($sheet);
        // Signatur des Absenders (Dashboard → Edit Profile); ohne gespeicherte Signatur Name, Titel, Kirche, E-Mail
        require_once __DIR__ . '/email-signature-lib.php';
        $sig = esForUser($pdo, $adminId);
        if (!$sig) {
            require_once __DIR__ . '/config-helper.php';
            $cfgv = AppConfig::instance();
            $wd = json_decode((string)$cfgv->get('wedding_director_contact', ''), true) ?: [];
            $rows = array_values(array_filter([(string)$cfgv->get('music_director_name', ''), (string)$cfgv->get('music_director_title', ''), (string)$C['full'], (string)($wd['email'] ?? '')]));
            $sig = ['html' => '<p>' . implode('<br>', array_map($esc, $rows)) . '</p>', 'text' => implode("\n", $rows)];
        }
        $intro = $returned ? "your $abbr timesheet for <strong>" . $esc($period) . '</strong> needs a quick correction.'
                           : "please check and sign your <strong>$abbr timesheet</strong> (" . $esc((string)$C['full']) . ' music ministry) for <strong>' . $esc($period) . '</strong>.';
        $html = '<p>Hi ' . $esc($first) . ',</p>'
              . '<p>' . $intro . ' The link below opens it directly — no password needed. Please make sure every service you played or sang is listed, then sign it.</p>'
              . '<p style="margin:22px 0"><a href="' . $esc($link) . '" style="background:#1e3a5f;color:#fff;padding:11px 20px;border-radius:6px;text-decoration:none;font-weight:600">Open my ' . $esc($abbr) . ' timesheet</a></p>'
              . '<p>The link is valid until <strong>' . $esc($validLabel) . '</strong>.</p>'
              . '<p>Thank you!</p>' . $sig['html']
              . '<p style="font-size:12px;color:#94a3b8;margin-top:18px">This link is personal — please do not forward it. It opens only your own timesheet and stops working once you submit it or when it expires.</p>';
        $text = "Hi $first,\n\n" . strip_tags($intro)
              . "\n\nOpen your $abbr timesheet (no password needed):\n$link\n\nValid until $validLabel.\n\nThank you!\n\n" . $sig['text'] . "\n\n"
              . 'This link is personal — please do not forward it.';
        $res = tsMail($pdo, [$email], "$abbr Timesheet – please sign ($period)", $html, $text);
        if (empty($res['ok'])) {
            prExpireLinks($pdo, (int)$sheet['BenutzerID'], (string)$sheet['StartDate']);   // nicht zugestellt → Link gleich wieder sperren
            tsLog("personal link mail FAIL #$sheetId: " . ($res['error'] ?? '?'));
            tsFail('The email could not be sent: ' . ($res['error'] ?? 'unknown error'), 502);
        }
        return ['sent' => true, 'to' => $email, 'validUntil' => $validLabel, 'sheet' => tsSheetFull($pdo, $sheetId, $adminId, true)['sheet']];
    }
    $out = ['sent' => false, 'link' => $link, 'validUntil' => $validLabel, 'sheet' => tsSheetFull($pdo, $sheetId, $adminId, true)['sheet']];
    if ($mode === 'text') {
        // Textnachricht (05.12.2026): die App verschickt nichts, sie liefert Nummer und Text für die
        // Nachrichten-App des Admins (src/core/text-message.js). Endet mit dem Vornamen des Absenders.
        $a = $pdo->prepare("SELECT Vorname FROM Benutzer WHERE id = ?");
        $a->execute([$adminId]);
        $out['phone'] = $phone;
        $out['text'] = tsPersonalLinkText((string)($b['Vorname'] ?? ''), tsChurchAbbr(), tsFmtPeriod($sheet), $sheet['Status'] === 'returned', $link, $validLabel, (string)($a->fetchColumn() ?: ''));
    }
    return $out;
}

/** Kürzel der Kirche für Betreff und Texte: APP_CHURCH_ABBR oder die Großbuchstaben des Namens. */
function tsChurchAbbr(): string {
    $C = church_identity();
    return trim((string)($_ENV['APP_CHURCH_ABBR'] ?? '')) ?: implode('', array_map(fn($w) => $w[0], array_filter(preg_split('/\s+/', (string)$C['name']), fn($w) => $w !== '' && ctype_upper($w[0]))));
}

/** Text der Erinnerung per Textnachricht mit dem persönlichen Link (reine Funktion, siehe test-timesheets.php). */
function tsPersonalLinkText(string $first, string $abbr, string $period, bool $returned, string $link, string $validLabel, string $from): string {
    $first = trim($first) ?: 'there';
    $intro = $returned ? "your $abbr timesheet for $period needs a quick correction."
                       : "a quick reminder: please check and sign your $abbr timesheet for $period.";
    return "Hi $first, $intro This link opens it directly, no password needed:\n$link\nIt is valid until $validLabel. Thank you!"
         . (trim($from) !== '' ? "\n" . trim($from) : '');
}


// ============================================================
// EIGENE TIMESHEET-SEITE ÜBER DEN LINK (/timesheet/?k=…, 19.11.2026)
// Kein Login, keine Session, kein Menü: der Token öffnet nur den einen Zettel dieser Person.
// ============================================================

/**
 * Token → ['ok' => true, 'uid', 'sheetId', 'linkId'] oder ['ok' => false, 'why' => invalid|expired|submitted|inactive|nosheet].
 */
function tsPublicResolve(PDO $pdo, string $token): array {
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) return ['ok' => false, 'why' => 'invalid'];
    $st = $pdo->prepare("SELECT l.id, l.BenutzerID, l.PeriodStart, l.ExpiresAt, b.Aktiv FROM TimesheetLinks l JOIN Benutzer b ON b.id = l.BenutzerID WHERE l.TokenHash = ?");
    $st->execute([hash('sha256', $token)]);
    $l = $st->fetch(PDO::FETCH_ASSOC);
    if (!$l) return ['ok' => false, 'why' => 'invalid'];
    $uid = (int)$l['BenutzerID'];
    $pp = $pdo->prepare("SELECT * FROM PayPeriods WHERE StartDate = ?");
    $pp->execute([(string)$l['PeriodStart']]);
    $period = $pp->fetch(PDO::FETCH_ASSOC);
    if (!$period) return ['ok' => false, 'why' => 'invalid'];
    $expired = new DateTimeImmutable((string)$l['ExpiresAt'], new DateTimeZone('UTC')) < new DateTimeImmutable('now', new DateTimeZone('UTC'));
    if (!$expired && (string)$l['Aktiv'] === '0') return ['ok' => false, 'why' => 'inactive'];
    if (!$expired) tsEnsurePeriod($pdo, tsConfig($pdo), $period, $uid);
    $ts = $pdo->prepare("SELECT id, Status FROM Timesheets WHERE BenutzerID = ? AND PeriodID = ? AND Kind = 'timesheet' ORDER BY id DESC LIMIT 1");
    $ts->execute([$uid, (int)$period['id']]);
    $sheet = $ts->fetch(PDO::FETCH_ASSOC);
    if ($expired) return ['ok' => false, 'why' => $sheet && in_array($sheet['Status'], ['submitted', 'approved'], true) ? 'submitted' : 'expired'];
    if (!$sheet) return ['ok' => false, 'why' => 'nosheet'];
    return ['ok' => true, 'uid' => $uid, 'sheetId' => (int)$sheet['id'], 'linkId' => (int)$l['id'], 'expiresAt' => (string)$l['ExpiresAt']];
}

/** Nur was die Person für ihren Zettel braucht (keine Konten, keine Admin-Felder). */
function tsPublicView(PDO $pdo, array $r): array {
    $full = tsSheetFull($pdo, $r['sheetId'], $r['uid'], false);
    $s = $full['sheet'];
    $codes = tsCodes($pdo);
    $own = array_filter(tsCodesFor($pdo, $r['uid']), fn($c) => (int)$c['Active']);
    $label = fn($code) => (string)($codes[$code]['Label'] ?? $code);
    $lines = array_map(fn($l) => [
        'id' => (int)$l['id'], 'date' => (string)$l['EventDate'], 'event' => (string)$l['EventName'],
        'code' => (string)$l['Code'], 'codeLabel' => $label((string)$l['Code']),
        'start' => substr((string)$l['StartTime'], 0, 5), 'end' => substr((string)$l['EndTime'], 0, 5),
        'hours' => $l['Hours'] !== null ? (float)$l['Hours'] : null, 'amount' => $l['Amount'] !== null ? (float)$l['Amount'] : null,
        'note' => (string)($l['Note'] ?? ''), 'deleted' => (bool)(int)$l['Deleted'], 'manual' => ($l['Source'] ?? '') === 'manual',
        'sick' => tsLineIsSick($l),
    ], $full['lines']);
    $exp = (new DateTimeImmutable($r['expiresAt'], new DateTimeZone('UTC')))->setTimezone(church_tz());
    $dl = $s['Deadline'] ? tsFmtDeadline($pdo, (string)$s['Deadline'], $s['DeadlineTime'] ?? null) : '';
    if (!empty($s['DeadlineUntil'])) { $u = new DateTimeImmutable((string)$s['DeadlineUntil'], church_tz()); $dl = $u->format('l, F j') . ', ' . church_format_clock($u->format('H:i')); }
    return [
        'name' => (string)($s['PersonName'] ?? ''),
        'period' => tsFmtPeriod($s), 'start' => (string)$s['StartDate'], 'end' => (string)$s['EndDate'],
        'status' => (string)$s['Status'], 'returnNote' => (string)($s['ReturnNote'] ?? ''),
        'canEdit' => (bool)$s['canEdit'], 'deadlinePassed' => (bool)$s['deadlinePassed'], 'due' => $dl,
        'validUntil' => $exp->format('l, F j') . ', ' . church_format_clock($exp->format('H:i')),
        'submittedAt' => (string)($s['SubmittedAt'] ?? ''),
        'signature' => $s['employeeSignatureValid'] ? (string)($s['EmployeeSignature'] ?? '') : '',
        'hasSavedSignature' => (bool)tsGetSignature($pdo, $r['uid']),
        'codes' => array_values(array_map(fn($c) => ['code' => (string)$c['Code'], 'label' => (string)$c['Label']], $own)),
        'lines' => $lines,
    ];
}

