<?php
/**
 * api/concerts-lib.php — Externe Konzerte / Facility Use (seit 09.10.2026, Menü „Concerts", nur Admin).
 *
 * Hier liegen die Bausteine von api/concerts.php:
 *  - Einstellungen in AppConfig (concerts_policy = Policy-Text + Agreement, concerts_fees = Gebührensätze,
 *    concerts_checklist = Checklisten-Vorlage) mit den Standardwerten aus den Dokumenten der Gemeinde (Stand 2024/2026).
 *  - Gebührenrechnung aus den Terminen (conFees): Professional = Stunden am Aufführungstag (Minimum),
 *    Proben an anderen Tagen; Non-professional = Pauschale je Aufführung. Jede Zahl kann je Konzert überschrieben
 *    werden (Concerts.FeeOverrides, JSON) — außer dem Staff Attendant: Pflicht an jedem Aufführungstag
 *    (seit 10.12.2026 nur noch dort, nicht mehr bei Proben/Aufbau), fester Satz CON_ATTENDANT_RATE je
 *    Aufführungstag, nicht überschreibbar.
 *  - Special price (10.12.2026): FeeOverrides.special = {amount, includesAttendant, label} ersetzt die berechneten
 *    Aufführungs-/Probengebühren durch einen frei vereinbarten Preis (conSpecial). Der Staff Attendant ist darin
 *    enthalten oder kommt dazu (includesAttendant), Extra-Zeilen kommen immer dazu.
 *  - Checkliste je Konzert (Concerts.Checklist, JSON je Schlüssel) über der Vorlage; vier Punkte hängen
 *    an Zeitstempeln (Dokument verschickt / zurück, Versicherung, bezahlt).
 *  - Status-Kette inquiry → sent → signed → confirmed → done (cancelled daneben); nur vorwärts automatisch.
 *  - Ablage der Dateien außerhalb des Web-Ordners (olqa-data/concerts/<id>/).
 */
require_once __DIR__ . '/env-loader.php';

const CON_STATUSES = ['inquiry' => 'Inquiry', 'sent' => 'Document sent', 'signed' => 'Signed', 'confirmed' => 'Confirmed', 'done' => 'Done', 'cancelled' => 'Cancelled'];
const CON_CATEGORIES = ['professional' => 'Professional organization', 'nonprofit' => 'Non-professional organization', 'catholic' => 'Catholic Church affiliated'];
/** Staff Attendant: Pflicht an jedem Aufführungstag, fester Satz je Aufführungstag (Christoph, 08.12./10.12.2026). */
const CON_ATTENDANT_RATE = 350.0;
const CON_FACILITIES = ['Church Sanctuary', 'Parish Hall', 'Church Sanctuary and Parish Hall'];
const CON_DATE_KINDS = ['performance' => 'Performance', 'rehearsal' => 'Rehearsal', 'setup' => 'Set-up / other'];
const CON_DOC_KINDS = ['agreement' => 'Facilities Use Document', 'signed' => 'Signed agreement', 'insurance' => 'Insurance certificate', 'other' => 'Other'];
const CON_UPLOAD_EXT = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png',
                        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'doc' => 'application/msword', 'txt' => 'text/plain'];
const CON_ORG_FIELDS = ['Name' => 200, 'Category' => 30, 'ContactName' => 160, 'ContactTitle' => 120, 'Email' => 255, 'Phone' => 60, 'Website' => 255, 'Address' => 255, 'InsuranceUntil' => 10, 'Notes' => 20000];
const CON_FIELDS = ['Title' => 200, 'Facility' => 60, 'Purpose' => 200, 'AdmissionFee' => 1, 'AdmissionAmount' => 60, 'Equipment' => 5000, 'Personnel' => 5000, 'Publicity' => 5000,
                    'RateCategory' => 30, 'Notes' => 20000, 'InvoicedAt' => 10, 'PaidAt' => 10, 'PaidAmount' => 12, 'PaidRef' => 100, 'Expenses' => 12, 'ExpensesNote' => 255];
// Checklisten-Punkte, die an Zeitstempeln des Konzerts hängen (Haken setzt/löscht den Zeitstempel)
const CON_AUTO_ITEMS = ['doc_sent' => 'DocumentSentAt', 'doc_received' => 'DocumentReceivedAt', 'insurance' => 'InsuranceReceivedAt', 'fees_paid' => 'PaidAt'];

// ============================================================
// STANDARDTEXTE (aus „Facilities Use Document", Pacific Chorale 2026/27) UND SÄTZE („Charges for Concerts", Juli 2024)
// ============================================================

function conDefaultPolicy(): array {
    return [
        'title' => 'Policy',
        'subtitle' => 'Facility Use for Musical Events',
        'sections' => [
            ['heading' => 'Introduction', 'text' =>
                "{church} has an active ministry to children, youth, adults, and senior adults. It has a significant outreach into the community through its music ministry, as well as through many religious, educational and social services.\n\n"
                . "Facility use for musical events falls under the jurisdiction of the Director of Music Ministries, who coordinates each event with the approval of the Pastor and the Pastoral Administrator. As part of our mission to promote Christian principles and community service, {churchShort} Church is willing to make our facilities available to outside vocal, choral or instrumental musical groups or individuals and event attendees (“Facilities Users”), at the discretion of the Director of Music Ministries. The Facilities User’s policies, practices, programs or purposes must not be in conflict with Christian principles or Catholic teachings.\n\n"
                . "Two areas of the church facilities are available for musical events: the Church Sanctuary and the Parish Hall. The Church Sanctuary is reserved for events of a primarily sacred or classical music nature. The Parish Hall is available for primarily secular musical events. This determination will be made by the Director of Music Ministries after consultation with the event requestor."],
            ['heading' => 'Rules', 'text' =>
                "Each Facility User must ensure that proper behavior and conduct are maintained during the use of our facilities.\n\n"
                . "{churchShort} Church Sanctuary is a sacred environment, consecrated by the Bishop of Orange. It is the holy place where thousands worship each week. It is the responsibility of the leader of any Facility User using the Sanctuary to ensure that proper decorum and reverence be observed at all times (rehearsal and performance). Any Facility User who persist(s) in an activity that is out of character with this requirement will be asked to leave the facility.\n\n"
                . "A competent leader 21 years of age or over must be present during all hours of negotiated use.\n\n"
                . "All Facility Users are expected to exercise reasonable care and judgment in such use in order to prevent defacement, damage, or breakage. The event requestor shall be responsible for paying costs incurred by the church in cleaning, repairing, or replacing any part of the building or its furnishings and equipment which in the judgment of the Director of Music Ministries has been carelessly or irresponsibly subjected to more than normal wear and tear.\n\n"
                . "No food is permitted in the Church Sanctuary at any time. Only water in covered containers is permitted. Food and beverages are permitted in the Parish Hall. These spaces shall be left clean and all trash or garbage shall be disposed of in the dumpster.\n\n"
                . "Food and non-alcoholic beverages are permitted in the plaza in front of the church as part of a reception after a concert. Tables are also available for this purpose. Care must be taken to minimize food spillage on the plaza grounds, as the bricks stain easily. The space shall be left clean and all trash or garbage shall be disposed of in trash containers.\n\n"
                . "Smoking, use of smokeless tobacco, e-cigarettes, and illegal drugs are prohibited at all times on the {churchShort} campus. Violation of this rule is sufficient ground for a staff member to withdraw immediately any Facility User’s use of the facilities and/or to deny use in the future.\n\n"
                . "No alcoholic beverages may be brought onto church property. Violation of this rule is sufficient ground for a staff member to withdraw immediately any Facility User’s use of the facilities and/or to deny use in the future.\n\n"
                . "Violent behavior, abusive or profane language, and other forms of detrimental conduct are prohibited on the {churchShort} campus. Violation of this rule is sufficient ground for a staff member to withdraw immediately any Facility User’s use of the facilities and/or to deny use in the future.\n\n"
                . "{church} will not be responsible for the loss or theft of any personal property. Personal items are the sole responsibility of the owner."],
            ['heading' => 'Environment', 'text' =>
                "The Church Sanctuary environment is arranged according to the liturgical norms of the Catholic Church and in keeping with each liturgical season. Liturgical furnishings (e.g., altar, ambo, presider’s chair) cannot be moved. Some minor accommodations can be made (e.g., addition of chairs or risers) in keeping with the sacredness of the building and with the approval of the Director of Music Ministries.\n\n"
                . "The Parish Hall has chairs and tables available for set up. Please consult with the Director of Music Ministries as to your requirements. Church custodial personnel will set up and take down the chairs and tables.\n\n"
                . "It is customary for music groups to bring their own music stands and lights, if required. Any other arrangements must be made in advance with the Director of Music Ministries."],
            ['heading' => 'Organ and Piano Use', 'text' =>
                "Use of the organ or piano must be approved in advance by the Director of Music Ministries. The church's new pipe organ may be played only by persons with an organ background (training and experience as an organist), approved by the Director of Music Ministries. Facility Users that wish to have a piano tuned before an event may make the request to the Director of Music Ministries. Only the church's piano tuner will be allowed and the Facility User will pay the expense. Tuning will be done as close to the event as possible, but will be done on a schedule convenient to the church and its tuner. No materials, other than music, may be placed on the organ console or the piano case."],
            ['heading' => 'Sound Systems', 'text' =>
                "The Church Sanctuary and Parish Hall sound reinforcement or recording systems are available upon request. The systems must be operated by the church sound technicians. Facility User-provided sound, recording, or video equipment may not be attached to this sound system through cables or connectors without prior approval."],
            ['heading' => 'Insurance', 'text' =>
                "There are risks connected with activities. {church} and the Diocese of Orange are not responsible for injury to someone participating in activities under this agreement. This includes suits and demands whatsoever in law or in equity.\n\n"
                . "{church} is required by the Diocese of Orange to have \$1,000,000 liability insurance coverage for all non-parish sponsored events held on our premises. At least one month prior to an event, you must provide the Director of Music Ministries a certificate of proof of liability insurance."],
        ],
        'agreement' => [
            'title' => 'Agreement for Use of Church Premises',
            'intro' => "In consideration of the use of the building, facilities, and adjacent property (“premises”) of {church} (the “Church”), I make the following representations and agreements on behalf of myself and on behalf of all Facility Users as their authorized representative:",
            'clause1' => "I have requested the use of the premises, have inspected the premises to my satisfaction, and find the premises to be safe and suitable in all respects for our intended uses and activities. I understand that there is a charge to cover custodian/attendant fees and a portion of the light, heat, air conditioning and other direct costs associated with making the premises available for our event. I understand that the Church makes the premises available to individuals and community groups as a public service and not for compensation. I understand that the charge includes no contribution toward any liability insurance to cover this event.",
            'clause1Standard' => "I have requested the use of the premises, have inspected the premises to my satisfaction, and find the premises to be safe and suitable in all respects for our intended uses and activities. I understand that there may be a nominal charge to cover custodian charges and a portion of the light, heat, air conditioning and other direct costs associated with making the premises available for our event. I understand that the Church makes the premises available to individuals and community groups as a public service and not for compensation. I understand that the charge includes no contribution toward any liability insurance to cover this event.",
            'feesIntro' => 'In consideration for use of the premises, I agree to the following:',
            'clauses' => [
                "On behalf of myself, my heirs and executors, and in like manner on behalf of all those who enter upon the premises as my or our invitees while we are utilizing the premises, I AND WE DO HEREBY RELEASE AND FOREVER DISCHARGE, INDEMNIFY, AND HOLD HARMLESS the Church, together with its clergy, employees and members FROM ANY AND ALL CLAIMS of any kind and nature whatsoever, whether arising through negligence, intentional acts or omissions or in any other manner. This includes all past, present, or future actions, causes of action, demands, claims, damages, costs, expenses and other compensation of any kind and nature which may arise out of our use of the premises. This extends to any injury, property damage, or other loss, which may be sustained by me, or any of our party while on the premises and otherwise participating in any activities on the premises.",
                "I AGREE TO ASSUME ALL LIABILITY for any injury or damages that may arise from any accident or action that occurs on or about the premises in connection with our event and also agree to indemnify the Church and save the Church harmless from all claims filed by parties injured or suffering damages from our activities on or about the premises. This also includes damage to any of the church’s property.",
                "I understand and agree to abide by the attached “Policy, Facility Use for Musical Events, {church}” (which are incorporated herein as if fully set forth herein) including those given to me orally and in writing. Any Facility User can be asked to leave or can be denied access to the premises without notice whenever the Church deems that it is necessary for any reason, and we will leave promptly when instructed.",
                "I understand that a Church staff attendant is required on every performance day. The fixed rate is \$350 per performance day and is part of the fees listed above.",
                "I agree to pay the total fee no later than one week before the event, preferably by check made payable to {church}, with a note on the check that it is the payment for the concert.",
                "I understand that any use of the organ or piano must be approved in advance by the Director of Music Ministries, and that only persons with an organ background (training and experience as an organist) approved by the Director of Music Ministries may play the church's new pipe organ.",
                "The Church may impose and I agree to pay the cost of cleanup, janitorial, or repair services needed because of the event and that such costs may be demanded.",
                "I will provide, at my own expense, liability insurance and insurance against any possible loss described in this agreement. A certificate of this insurance must be provided to the Director of Music Ministries at least one month before the event. {church} must be listed on the policy as an \"additional insured.\"",
            ],
            'covidEnabled' => false,   // seit 10.12.2026 standardmäßig aus (Christoph: wird nicht mehr gebraucht)
            'covidTitle' => 'COVID-19 WAIVER OF LIABILITY',
            'covidText' => "COVID-19 can cause serious and potentially life-threatening illness and even death. {churchShort} cannot prevent you from becoming exposed to, contracting, or spreading COVID-19 while utilizing our premises. Therefore, if you choose to enter onto {churchShort} premises you may be exposing yourself to and/or increasing your risk of contracting or spreading COVID-19.\n\n"
                . "ASSUMPTION OF RISK. -- I have read and understood the above warning concerning COVID-19. I hereby choose to accept the risk of contracting COVID-19 for myself and/or those in my organization in order to enter {churchShort} premises.\n\n"
                . "WAIVER OF LAWSUIT/LIABILITY. -- I hereby forever release and waive my right to bring suit against {churchShort}, the Roman Catholic Diocese of Orange and its officials, agents, employees, clergy, or other representatives in connection with exposure, infection, and/or spread of COVID-19 related to utilizing {churchShort} premises. I understand that this waiver means I give up my right to bring any claims including for personal injuries, death, disease or property losses, or any other loss, including but not limited to claims of negligence and give up any claim I may have to seek damages, whether known or unknown, foreseen or unforeseen.",
            'feesNoteTitle' => 'Fees',
            'feesNote' => "Fees for facility use are dependent upon the individual requirements of each organization requesting use. At a minimum, a custodial and facility overhead fee of {minFee} is due for all events. Additional fees for facility set-up, sound technician, and general assistance may be assessed. Professional groups will be assessed additional fees in keeping with the local norms. As mentioned previously, costs incurred by the church in cleaning, repairing, or replacing any part of the building or its furnishings and equipment which in the judgment of the Director of Music Ministries has been carelessly or irresponsibly subjected to more than normal wear and tear by the persons or group involved may also be assessed.",
            'closing' => "I have read this Agreement and understand all of its terms.\nNo other promises or inducements, written or oral, have been made to me or to any Facility User, and I execute this Waiver, Indemnification and Release Agreement on my behalf and on behalf of all Facility Users.",
        ],
    ];
}

/** Sätze (Stand „Charges for Concerts", Juli 2024). Professional: Stunden am Aufführungstag mit Minimum; andere: Pauschale je Aufführung. */
function conDefaultFees(): array {
    return [
        'effective' => '2024-07-01',
        'professional' => ['performanceHour' => 225, 'minHours' => 4, 'rehearsal' => 225, 'attendant' => CON_ATTENDANT_RATE],
        'nonprofit'    => ['performance' => 500, 'rehearsal' => 100, 'attendant' => CON_ATTENDANT_RATE],
        'catholic'     => ['performance' => 400, 'rehearsal' => 100, 'attendant' => CON_ATTENDANT_RATE],
    ];
}

/** Checklisten-Vorlage — Reihenfolge und Punkte wie „Concert Checklist.xlsx" der Gemeinde. auto = hängt am Zeitstempel (CON_AUTO_ITEMS). */
function conDefaultChecklist(): array {
    $out = [];
    $add = function (string $group, array $items) use (&$out) {
        foreach ($items as $it) $out[] = ['key' => $it[0], 'label' => $it[1], 'group' => $group, 'auto' => !empty($it[2])];
    };
    $add('Publicity', [['pub_requested', 'Publicity information requested from the group'], ['pub_sent', 'Publicity information to the parish contact']]);
    $add('Agreement', [['doc_sent', 'Facility Use Document sent', true], ['doc_received', 'Facility Use Document received (signed)', true],
                       ['insurance', 'Proof of insurance received', true]]);
    $add('Schedule', [['perf_reserved', 'Performance date, time and location established and reserved'],
                      ['reh_reserved', 'Rehearsal dates, times and location established and reserved'],
                      ['singers', 'Number of singers'], ['orchestra', 'Number of orchestra members']]);
    $add('Performance requirements', [['audio', 'Audio'], ['lighting', 'Lighting'], ['organ_piano', 'Organ / Piano'], ['stands', 'Music stands'], ['chairs', 'Chairs'],
                      ['environment', 'Other environment'], ['baskets', 'Collection baskets'], ['vestibule', 'Vestibule table / chairs'], ['tickets', 'Ticketed / FWO / Free'],
                      ['intermission', 'Intermission?'], ['intermission_lights', 'If intermission: flash lights before the second portion of the concert?'],
                      ['room_altar', 'Room behind altar / Nursery'], ['ushers', 'OLQA ushers needed?'], ['cd_sales', 'CD sales?'],
                      ['refreshments', 'Refreshments served?'], ['refreshments_where', 'Refreshments: time and location']]);
    $add('Staff', [['janitor', 'Janitor arranged? Who?'], ['audio_spec', 'Audio specialist required? Who?'],
                   ['reh_attendant', 'Rehearsal attendant required? Who?'], ['light_attendant', 'Lighting attendant required? Who?']]);
    $add('Fees', [['fees_paid', 'Payment of fees', true]]);
    return $out;
}

// ============================================================
// EINSTELLUNGEN (AppConfig)
// ============================================================

function conConfigRaw(PDO $pdo, string $key): ?array {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    if ($v === false || $v === null || $v === '') return null;
    $d = json_decode((string)$v, true);
    return is_array($d) ? $d : null;
}

function conConfig(PDO $pdo): array {
    return [
        'policy' => conCleanPolicy(conConfigRaw($pdo, 'concerts_policy') ?? conDefaultPolicy()),
        'fees' => conCleanFees(conConfigRaw($pdo, 'concerts_fees') ?? conDefaultFees()),
        'checklist' => conCleanChecklist(conConfigRaw($pdo, 'concerts_checklist') ?? conDefaultChecklist()),
    ];
}

function conCleanPolicy(array $p): array {
    $d = conDefaultPolicy();
    $s = fn($v, $max = 20000) => mb_substr(trim((string)$v), 0, $max);
    $sections = [];
    foreach ((array)($p['sections'] ?? []) as $sec) {
        if (!is_array($sec)) continue;
        $h = $s($sec['heading'] ?? '', 120); $t = $s($sec['text'] ?? '');
        if ($h === '' && $t === '') continue;
        $sections[] = ['heading' => $h, 'text' => $t];
    }
    $a = (array)($p['agreement'] ?? []);
    $da = $d['agreement'];
    $clauses = array_values(array_filter(array_map(fn($c) => $s(is_array($c) ? '' : $c, 5000), (array)($a['clauses'] ?? $da['clauses'])), fn($c) => $c !== ''));
    return [
        'title' => $s($p['title'] ?? $d['title'], 120) ?: $d['title'],
        'subtitle' => $s($p['subtitle'] ?? $d['subtitle'], 160),
        'sections' => $sections ?: $d['sections'],
        'agreement' => [
            'title' => $s($a['title'] ?? $da['title'], 160) ?: $da['title'],
            'intro' => $s($a['intro'] ?? $da['intro'], 5000),
            'clause1' => $s($a['clause1'] ?? $da['clause1'], 5000),
            'clause1Standard' => $s($a['clause1Standard'] ?? $da['clause1Standard'], 5000),
            'feesIntro' => $s($a['feesIntro'] ?? $da['feesIntro'], 500),
            'clauses' => $clauses,
            'covidEnabled' => array_key_exists('covidEnabled', $a) ? !empty($a['covidEnabled']) : $da['covidEnabled'],
            'covidTitle' => $s($a['covidTitle'] ?? $da['covidTitle'], 160),
            'covidText' => $s($a['covidText'] ?? $da['covidText'], 10000),
            'feesNoteTitle' => $s($a['feesNoteTitle'] ?? $da['feesNoteTitle'], 120),
            'feesNote' => $s($a['feesNote'] ?? $da['feesNote'], 5000),
            'closing' => $s($a['closing'] ?? $da['closing'], 3000),
        ],
    ];
}

function conMoney($v, float $fallback): float {
    if ($v === null || $v === '') return $fallback;
    $n = (float)str_replace([',', '$', ' '], '', (string)$v);
    return $n >= 0 && $n < 100000 ? round($n, 2) : $fallback;
}

function conCleanFees(array $f): array {
    $d = conDefaultFees();
    $pro = (array)($f['professional'] ?? []);
    $np = (array)($f['nonprofit'] ?? []);
    $ca = (array)($f['catholic'] ?? []);
    $eff = (string)($f['effective'] ?? '');
    return [
        'effective' => preg_match('/^\d{4}-\d{2}-\d{2}$/', $eff) ? $eff : $d['effective'],
        'professional' => ['performanceHour' => conMoney($pro['performanceHour'] ?? null, $d['professional']['performanceHour']),
                           'minHours' => max(0, min(24, (int)($pro['minHours'] ?? $d['professional']['minHours']))),
                           'rehearsal' => conMoney($pro['rehearsal'] ?? null, $d['professional']['rehearsal']),
                           'attendant' => conMoney($pro['attendant'] ?? null, $d['professional']['attendant'])],
        'nonprofit' => ['performance' => conMoney($np['performance'] ?? null, $d['nonprofit']['performance']),
                        'rehearsal' => conMoney($np['rehearsal'] ?? null, $d['nonprofit']['rehearsal']),
                        'attendant' => conMoney($np['attendant'] ?? null, $d['nonprofit']['attendant'])],
        'catholic' => ['performance' => conMoney($ca['performance'] ?? null, $d['catholic']['performance']),
                       'rehearsal' => conMoney($ca['rehearsal'] ?? null, $d['catholic']['rehearsal']),
                       'attendant' => conMoney($ca['attendant'] ?? null, $d['catholic']['attendant'])],
    ];
}

function conCleanChecklist(array $list): array {
    $out = []; $seen = [];
    foreach ($list as $it) {
        if (!is_array($it)) continue;
        $label = mb_substr(trim((string)($it['label'] ?? '')), 0, 200);
        if ($label === '') continue;
        $key = preg_replace('/[^a-z0-9_]+/', '_', strtolower(trim((string)($it['key'] ?? ''))));
        $key = trim($key, '_') ?: 'item_' . substr(md5($label), 0, 8);
        if (isset($seen[$key])) continue;
        $seen[$key] = true;
        $out[] = ['key' => $key, 'label' => $label, 'group' => mb_substr(trim((string)($it['group'] ?? '')), 0, 80), 'auto' => isset(CON_AUTO_ITEMS[$key])];
        if (count($out) >= 80) break;
    }
    return $out;
}

/** Einstellungen speichern (nur die mitgeschickten Teile). */
function conSaveConfig(PDO $pdo, array $in, string $login): array {
    $vals = [];
    if (isset($in['policy']) && is_array($in['policy'])) $vals['concerts_policy'] = json_encode(conCleanPolicy($in['policy']), JSON_UNESCAPED_UNICODE);
    if (isset($in['fees']) && is_array($in['fees'])) $vals['concerts_fees'] = json_encode(conCleanFees($in['fees']), JSON_UNESCAPED_UNICODE);
    if (isset($in['checklist']) && is_array($in['checklist'])) $vals['concerts_checklist'] = json_encode(conCleanChecklist($in['checklist']), JSON_UNESCAPED_UNICODE);
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = ?");
    $ins = $pdo->prepare("INSERT INTO AppConfig (created_at, created_by, `Key`, `Value`, `Type`, Category, Label) VALUES (NOW(), ?, ?, ?, 'json', 'concerts', ?)");
    foreach ($vals as $k => $v) {
        $upd->execute([$v, mb_substr($login, 0, 64), $k]);
        if ($upd->rowCount() === 0) {
            $chk = $pdo->prepare("SELECT 1 FROM AppConfig WHERE `Key` = ?");
            $chk->execute([$k]);
            if (!$chk->fetchColumn()) $ins->execute([mb_substr($login, 0, 64), $k, $v, $k]);
        }
    }
    return conConfig($pdo);
}

/** Platzhalter {church}, {churchShort}, {director} im Policy-Text ersetzen. */
function conFillText(string $text, array $vars): string {
    return strtr($text, ['{church}' => $vars['church'] ?? '', '{churchShort}' => $vars['churchShort'] ?? '', '{director}' => $vars['director'] ?? '']);
}

function conChurchVars(): array {
    require_once __DIR__ . '/config-helper.php';
    $id = church_identity();
    $cfg = AppConfig::instance();
    $name = trim((string)$cfg->get('music_director_name', '')) ?: trim((string)$cfg->get('automation_director_name', 'Music Director'));
    return ['church' => $id['full'], 'churchShort' => $id['short'] ?: $id['name'], 'director' => $name,
            'directorTitle' => trim((string)$cfg->get('music_director_title', 'Director of Music Ministries')), 'address' => $id['address'] ?? ''];
}

// ============================================================
// GEBÜHREN
// ============================================================

function conMinutes(?string $t): ?int {
    if (!$t || !preg_match('/^(\d{1,2}):(\d{2})/', $t, $m)) return null;
    return (int)$m[1] * 60 + (int)$m[2];
}

/**
 * Gebührenzeilen eines Konzerts. $dates = ConcertDates-Zeilen, $cat = Satz-Kategorie, $overrides = FeeOverrides (JSON-Array).
 * Rückgabe: category, lines[{key,label,qtyLabel,qty,rate,amount,auto:{qty,rate},overridden}], extra[{label,amount}], total.
 */
function conFees(array $dates, string $cat, array $overrides, array $feeCfg): array {
    $cat = isset(CON_CATEGORIES[$cat]) ? $cat : 'professional';
    $r = $feeCfg[$cat] ?? $feeCfg['professional'];
    $perfDays = []; $allDays = []; $attDays = []; $perfCount = 0; $rehearsals = 0;
    foreach ($dates as $d) {
        $allDays[$d['Day']] = true;
        // Attendant ist nur am Aufführungstag Pflicht, einmal je Aufführungstag (10.12.2026)
        if ($d['Kind'] === 'performance') { $perfDays[$d['Day']] = true; $attDays[$d['Day']] = true; $perfCount++; }
    }
    foreach ($dates as $d) if ($d['Kind'] === 'rehearsal' && !isset($perfDays[$d['Day']])) $rehearsals++;
    $lines = [];
    if ($cat === 'professional') {
        // Stunden je Aufführungstag: vom ersten Beginn bis zum letzten Ende an diesem Tag, mindestens das Minimum
        $hours = 0.0;
        foreach (array_keys($perfDays) as $day) {
            $start = null; $end = null;
            foreach ($dates as $d) {
                if ($d['Day'] !== $day) continue;
                $s = conMinutes($d['StartTime']); $e = conMinutes($d['EndTime']);
                if ($s !== null && ($start === null || $s < $start)) $start = $s;
                if ($e !== null && ($end === null || $e > $end)) $end = $e;
            }
            $span = ($start !== null && $end !== null && $end > $start) ? ceil(($end - $start) / 30) / 2 : 0;
            $hours += max((float)$r['minHours'], $span);
        }
        $lines[] = ['key' => 'performance', 'label' => '$' . conFmt($r['performanceHour']) . ' per hour performance day with a ' . conWords((int)$r['minHours']) . '-hour minimum',
                    'qtyLabel' => 'Estimated hours of use', 'qty' => $hours, 'rate' => (float)$r['performanceHour']];
    } else {
        $lines[] = ['key' => 'performance', 'label' => '$' . conFmt($r['performance']) . ' custodial and facility fee per performance',
                    'qtyLabel' => 'Number of performances', 'qty' => (float)$perfCount, 'rate' => (float)$r['performance']];
    }
    $lines[] = ['key' => 'rehearsal', 'label' => '$' . conFmt($r['rehearsal']) . ' per rehearsal', 'qtyLabel' => 'Estimated number of rehearsals', 'qty' => (float)$rehearsals, 'rate' => (float)$r['rehearsal']];
    $lines[] = ['key' => 'attendant', 'label' => 'Required staff attendant: $' . conFmt(CON_ATTENDANT_RATE) . ' per performance day (fixed rate)',
                'qtyLabel' => 'Number of performance days', 'qty' => (float)count($attDays), 'rate' => CON_ATTENDANT_RATE, 'fixed' => true];
    $total = 0.0;
    foreach ($lines as &$l) {
        $l['auto'] = ['qty' => $l['qty'], 'rate' => $l['rate']];
        $o = !empty($l['fixed']) ? [] : (array)($overrides[$l['key']] ?? []);   // fester Satz: keine Überschreibung
        $l['overridden'] = false;
        if (isset($o['qty']) && $o['qty'] !== '' && is_numeric($o['qty'])) { $l['qty'] = max(0, (float)$o['qty']); $l['overridden'] = true; }
        if (isset($o['rate']) && $o['rate'] !== '' && is_numeric($o['rate'])) { $l['rate'] = max(0, (float)$o['rate']); $l['overridden'] = true; }
        if ($l['overridden']) $l['label'] = conRelabel($l['key'], $l['rate'], $cat, (int)$r['minHours']);
        $l['amount'] = round($l['qty'] * $l['rate'], 2);
        $total += $l['amount'];
    }
    unset($l);
    $extra = [];
    foreach ((array)($overrides['extra'] ?? []) as $x) {
        if (!is_array($x)) continue;
        $label = mb_substr(trim((string)($x['label'] ?? '')), 0, 160);
        $amt = round((float)($x['amount'] ?? 0), 2);
        if ($label === '' && $amt == 0) continue;
        $extra[] = ['label' => $label ?: 'Other', 'amount' => $amt];
        $total += $amt;
    }
    // Special price: ersetzt die berechneten Zeilen (covered); Attendant je nach Haken darin oder zusätzlich, Extras zusätzlich
    $regular = round($total, 2);
    $special = conSpecial($overrides['special'] ?? null);
    if ($special) {
        $total = $special['amount'];
        foreach ($lines as &$l) {
            $l['covered'] = $l['key'] !== 'attendant' || $special['includesAttendant'];
            if (!$l['covered']) $total += $l['amount'];
        }
        unset($l);
        foreach ($extra as $x) $total += $x['amount'];
    }
    return ['category' => $cat, 'lines' => $lines, 'extra' => $extra, 'special' => $special, 'regularTotal' => $regular, 'total' => round($total, 2)];
}

/**
 * Special price eines Konzerts aus FeeOverrides.special: null = keiner (regulär rechnen).
 * amount = vereinbarter Preis (0 ist erlaubt = kostenlos), includesAttendant = Staff Attendant ist enthalten (Standard),
 * label = eigener Wortlaut für das Agreement, text = Wortlaut, der im Dokument steht (label oder Standardsatz).
 */
function conSpecial($in): ?array {
    if (!is_array($in) || !isset($in['amount']) || $in['amount'] === '' || !is_numeric($in['amount'])) return null;
    $amount = round((float)$in['amount'], 2);
    if ($amount < 0 || $amount >= 1000000) return null;
    $incl = !array_key_exists('includesAttendant', $in) || (!empty($in['includesAttendant']) && $in['includesAttendant'] !== '0' && $in['includesAttendant'] !== 'false');
    $label = mb_substr(trim((string)($in['label'] ?? '')), 0, 300);
    $text = $label !== '' ? $label : ($incl
        ? 'Special price for this event, as agreed with the Director of Music Ministries. It replaces the regular facility fees and includes the required staff attendant'
        : 'Special price for this event, as agreed with the Director of Music Ministries. It replaces the regular performance and rehearsal fees');
    return ['amount' => $amount, 'includesAttendant' => $incl, 'label' => $label, 'text' => $text];
}

function conRelabel(string $key, float $rate, string $cat, int $minHours): string {
    if ($key === 'performance') return $cat === 'professional'
        ? '$' . conFmt($rate) . ' per hour performance day with a ' . conWords($minHours) . '-hour minimum'
        : '$' . conFmt($rate) . ' custodial and facility fee per performance';
    if ($key === 'rehearsal') return '$' . conFmt($rate) . ' per rehearsal';
    return '$' . conFmt($rate) . ' for a staff attendant per event';
}

function conFmt(float $n): string { return $n == floor($n) ? number_format($n, 0) : number_format($n, 2); }
function conWords(int $n): string { $w = [1 => 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']; return $w[$n] ?? (string)$n; }

/** FeeOverrides aus der Eingabe säubern (qty/rate je Zeile, extra-Liste). */
function conCleanOverrides($in): array {
    $out = [];
    foreach (['performance', 'rehearsal'] as $k) {   // attendant: fester Satz, keine Überschreibung
        $o = (array)($in[$k] ?? []);
        $row = [];
        foreach (['qty', 'rate'] as $f) if (isset($o[$f]) && $o[$f] !== '' && is_numeric($o[$f])) $row[$f] = round((float)$o[$f], 2);
        if ($row) $out[$k] = $row;
    }
    $extra = [];
    foreach ((array)($in['extra'] ?? []) as $x) {
        if (!is_array($x)) continue;
        $label = mb_substr(trim((string)($x['label'] ?? '')), 0, 160);
        $amt = round((float)($x['amount'] ?? 0), 2);
        if ($label === '' && $amt == 0) continue;
        $extra[] = ['label' => $label, 'amount' => $amt];
        if (count($extra) >= 10) break;
    }
    if ($extra) $out['extra'] = $extra;
    $special = conSpecial($in['special'] ?? null);
    if ($special) $out['special'] = ['amount' => $special['amount'], 'includesAttendant' => $special['includesAttendant'], 'label' => $special['label']];
    return $out;
}

// ============================================================
// CHECKLISTE UND STATUS
// ============================================================

/** Checkliste eines Konzerts: Vorlage + gespeicherte Haken/Kommentare; Auto-Punkte aus den Zeitstempeln. */
function conChecklist(array $concert, array $template): array {
    $saved = json_decode((string)($concert['Checklist'] ?? ''), true);
    $saved = is_array($saved) ? $saved : [];
    $out = []; $done = 0;
    foreach ($template as $t) {
        $s = (array)($saved[$t['key']] ?? []);
        $isDone = !empty($s['done']);
        if ($t['auto']) $isDone = !empty($concert[CON_AUTO_ITEMS[$t['key']]]);
        if ($isDone) $done++;
        $out[] = $t + ['done' => $isDone, 'comment' => (string)($s['comment'] ?? ''), 'by' => (string)($s['by'] ?? ''), 'at' => (string)($s['at'] ?? '')];
    }
    return ['items' => $out, 'done' => $done, 'total' => count($out)];
}

/** Status nur vorwärts aus den Zeitstempeln ableiten; done/cancelled/confirmed bleiben, wie sie sind. */
function conAutoStatus(array $c): string {
    $cur = (string)$c['Status'];
    if (in_array($cur, ['done', 'cancelled', 'confirmed'], true)) return $cur;
    $order = array_keys(CON_STATUSES);
    $want = 'inquiry';
    if (!empty($c['DocumentSentAt'])) $want = 'sent';
    if (!empty($c['DocumentReceivedAt'])) $want = 'signed';
    if (!empty($c['DocumentReceivedAt']) && !empty($c['InsuranceReceivedAt'])) $want = 'confirmed';
    return array_search($want, $order, true) > array_search($cur, $order, true) ? $want : $cur;
}

// ============================================================
// ABLAGE, ZEIT, VERLAUF
// ============================================================

function conNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }

function conDir(int $concertId): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/concerts/' . $concertId;
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new RuntimeException('Storage folder missing');
    return $dir;
}

function conLog(PDO $pdo, int $id, string $kind, ?string $subject, ?string $body, string $by): void {
    $pdo->prepare("INSERT INTO ConcertActivity (ConcertID, Kind, Subject, Body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
        ->execute([$id, $kind, $subject !== null ? mb_substr($subject, 0, 255) : null, $body, conNow(), mb_substr($by, 0, 64)]);
}

/** „Saturday, 12/5/2026" */
function conDayText(string $iso): string {
    return church_format_day($iso, 'l, n/j/Y') ?: $iso;
}

/** „7:30 pm" bzw. „7:30 – 10:15 pm" */
function conTimeText(?string $start, ?string $end): string {
    $f = function (?string $t): string { $m = conMinutes($t); if ($m === null) return ''; $h = intdiv($m, 60); $mi = $m % 60; return (($h % 12) ?: 12) . ':' . sprintf('%02d', $mi) . ($h >= 12 ? ' pm' : ' am'); };
    $s = $f($start); $e = $f($end);
    if ($s === '') return '';
    if ($e === '') return $s;
    // gleiche Tageshälfte: „7:30 – 10:15 pm"
    $sa = substr($s, -2); $ea = substr($e, -2);
    return ($sa === $ea ? substr($s, 0, -3) : $s) . ' – ' . $e;
}


// =====================================================================
// TO-DOS JE KONZERT (06.11.2026)
// =====================================================================
// Aufgaben mit Fälligkeit stehen als normale Zeilen in ToDo (Liste „Concerts", Id in AppConfig concerts_todo_list),
// mit der Kennung [concert:<id>] im Note-Feld. Dadurch erscheinen sie ohne Extra-Weg im Menü To-Do und im
// Kalender-Abo (api/calendar-feed.php: offene To-dos mit Until); Services zeigt sie über ?action=calendar.

function conTodoMark(int $concertId): string { return "[concert:$concertId]"; }

/** Liste „Concerts" in To-Do (einmal angelegt) */
function conTodoList(PDO $pdo, int $owner): int {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'concerts_todo_list' LIMIT 1");
    $st->execute();
    $id = (int)($st->fetchColumn() ?: 0);
    if ($id && $pdo->query("SELECT 1 FROM TodoLists WHERE id = $id")->fetchColumn()) return $id;
    $pdo->prepare("INSERT INTO TodoLists (Title, Kind, Sections, Held, SortOrder, Owner, created_at, created_by)
                   VALUES ('Concerts', 'area', '[]', 0, 0, ?, NOW(), 'concerts')")->execute([$owner]);
    $id = (int)$pdo->lastInsertId();
    $pdo->prepare("DELETE FROM AppConfig WHERE `Key` = 'concerts_todo_list'")->execute();
    $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`, `Type`, Category, Label, created_at, created_by)
                   VALUES ('concerts_todo_list', ?, 'string', 'todo', 'Concert to-dos: list id', NOW(), 'concerts')")->execute([(string)$id]);
    return $id;
}

/** Note ohne Kennung */
function conTodoCleanNote(?string $note): string {
    return trim((string)preg_replace('/\s*\[concert:\d+\]/', '', (string)$note));
}

/** To-dos eines Konzerts: offene nach Fälligkeit, erledigte am Ende */
function conTodos(PDO $pdo, int $concertId): array {
    $st = $pdo->prepare("SELECT id, What, Until, Status, Note, AssignedTo FROM ToDo WHERE Note LIKE ?
                          ORDER BY LOWER(Status) = 'done', Until IS NULL, Until, SortOrder, id");
    $st->execute(['%' . conTodoMark($concertId) . '%']);
    return array_map(fn($t) => ['id' => (int)$t['id'], 'what' => (string)$t['What'], 'until' => $t['Until'] ?: '',
        'done' => strtolower((string)$t['Status']) === 'done', 'note' => conTodoCleanNote($t['Note'])], $st->fetchAll(PDO::FETCH_ASSOC));
}

/** Ein To-do anlegen oder ändern (what/until/note; fehlende Schlüssel bleiben). Liefert die Id. */
function conTodoSave(PDO $pdo, int $concertId, int $todoId, array $in, int $owner, string $login): int {
    $mark = conTodoMark($concertId);
    $until = array_key_exists('until', $in) ? (conDateIso((string)$in['until']) ?? null) : false;
    $what = array_key_exists('what', $in) ? mb_substr(trim((string)$in['what']), 0, 255) : null;
    $note = array_key_exists('note', $in) ? mb_substr(trim((string)$in['note']), 0, 2000) : null;
    if ($todoId > 0) {
        $st = $pdo->prepare("SELECT id FROM ToDo WHERE id = ? AND Note LIKE ?");
        $st->execute([$todoId, "%$mark%"]);
        if (!$st->fetchColumn()) conFail('To-do not found');
        $set = []; $vals = [];
        if ($what !== null) { if ($what === '') conFail('Please enter the task'); $set[] = 'What = ?'; $vals[] = $what; }
        if ($until !== false) { $set[] = 'Until = ?'; $vals[] = $until; }
        if ($note !== null) { $set[] = 'Note = ?'; $vals[] = trim($note . ' ' . $mark); }
        if ($set) $pdo->prepare("UPDATE ToDo SET " . implode(', ', $set) . ", modified_at = NOW(), modified_by = ? WHERE id = ?")->execute([...$vals, $login, $todoId]);
        return $todoId;
    }
    if (!$what) conFail('Please enter the task');
    $list = conTodoList($pdo, $owner);
    $sort = (int)$pdo->query("SELECT COALESCE(MAX(SortOrder), 0) + 1 FROM ToDo WHERE ListID = $list")->fetchColumn();
    $pdo->prepare("INSERT INTO ToDo (What, Note, Status, Owner, ListID, Until, SortOrder, created_at, created_by)
                   VALUES (?, ?, 'open', ?, ?, ?, ?, NOW(), ?)")
        ->execute([$what, trim(($note ?? '') . ' ' . $mark), $owner, $list, $until ?: null, $sort, $login]);
    return (int)$pdo->lastInsertId();
}

