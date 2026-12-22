<?php
/**
 * api/scholars-lib.php — Choral Scholars (seit 10.10.2026, Menü „Scholars", nur oberster Admin).
 *
 * Bausteine von api/scholars.php:
 *  - Einstellungen in AppConfig: scholars_program (Text der Programmbeschreibung — Abschnitte wie das Dokument
 *    „OLQA Choral Scholars – Description": Introduction, Expectations mit Attendance Policies, Personal Expectations,
 *    Audition, Stipend; optionaler Anhang „Guidelines and Procedures"; Unterschriftenblock), scholars_settings
 *    (Stipendium, Unterrichtsminuten, Probe-/Messzeiten, Chor für die Aufnahme), scholars_templates (Mail-Vorlagen),
 *    scholars_checklist (Punkte je Scholar; 4 Auto-Punkte hängen an Zeitstempeln, SCH_AUTO_ITEMS).
 *  - Saison = Juli bis Juni, Schlüssel wie Concerts/Patrons („2026-27"), Anzeige „2026/27".
 *  - Platzhalter in Texten und Mails: {first} {name} {parents} {season} {stipend} {openings} {lessonMinutes}
 *    {payoutDay} {rehearsalDay} {rehearsalTime} {massTime} {warmupTime} {auditionDate} {church} {churchShort}
 *    {director} {directorTitle} {directorPhone} {directorEmail} {address} {phone}.
 */
require_once __DIR__ . '/env-loader.php';

const SCH_PROGRAMS = ['choral' => 'Choral Scholar', 'organ' => 'Organ Scholar'];
const SCH_STATUSES = ['applied' => 'Applied', 'audition' => 'Audition', 'offered' => 'Offered', 'active' => 'Active scholar', 'completed' => 'Completed', 'declined' => 'Declined', 'withdrawn' => 'Withdrawn'];
const SCH_OPEN_STATUSES = ['applied', 'audition', 'offered', 'active'];
const SCH_LESSON_KINDS = ['voice' => 'Voice', 'piano' => 'Piano', 'organ' => 'Organ', 'theory' => 'Music theory', 'sightreading' => 'Sight-reading', 'other' => 'Other'];
const SCH_DOC_KINDS = ['description' => 'Program description', 'application' => 'Application form', 'recommendation' => 'Recommendation letter', 'signed' => 'Signed agreement', 'other' => 'Other'];
const SCH_UPLOAD_EXT = ['pdf' => 'application/pdf', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'heic' => 'image/heic',
                        'doc' => 'application/msword', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'txt' => 'text/plain'];
// Felder, die „save" entgegennimmt → Höchstlänge (0 = Zahl, 10 = Datum, 16 = Datum+Zeit)
const SCH_FIELDS = ['FirstName' => 120, 'LastName' => 120, 'Email' => 255, 'Phone' => 60, 'Birthday' => 10, 'Address' => 255, 'City' => 120, 'State' => 40, 'Zip' => 20,
                    'School' => 160, 'Grade' => 20, 'VoiceID' => 0, 'ParentNames' => 255, 'ParentEmails' => 255, 'ParentPhones' => 255, 'ChoralTeacher' => 160, 'ChoralTeacherEmail' => 255,
                    'ExperienceHS' => 5000, 'ExperiencePrior' => 5000, 'Study' => 5000, 'Comments' => 5000, 'Program' => 20, 'Season' => 7,
                    'AppliedAt' => 10, 'AuditionAt' => 16, 'AuditionNotes' => 5000, 'StartDate' => 10, 'EndDate' => 10,
                    'StipendAmount' => 12, 'StipendPaidAt' => 10, 'StipendRef' => 100, 'Instruction' => 255, 'Notes' => 20000];
const SCH_TEMPLATE_KEYS = ['received', 'invite', 'offer', 'welcome', 'decline', 'stipend'];
// Checklisten-Punkte, die am Datensatz hängen (Haken = Spalte gesetzt)
const SCH_AUTO_ITEMS = ['doc_sent' => 'AgreementSentAt', 'doc_signed' => 'AgreementReceivedAt', 'enrolled' => 'UserID', 'stipend' => 'StipendPaidAt'];

// ============================================================
// STANDARDWERTE
// ============================================================

/** Programmbeschreibung — Wortlaut des Dokuments „OLQA Choral Scholars – Description" (2025/26) mit Platzhaltern.
 *  Abschnitte: sub=true → nummerierter Unterpunkt; Zeilen, die mit „- " beginnen, werden a., b., c. … */
function schDefaultProgram(): array {
    return [
        'title' => 'Choral Scholars Program',
        'sections' => [
            ['heading' => 'Introduction', 'sub' => false, 'text' =>
                "{church} Music Ministry is pleased to offer a Choral Scholars Program for the {season} season. There will be an opening for {openings}. The focus of the Choral Scholars is to provide scholarship assistance to these students as they study, rehearse, and sing various levels and styles of choral music as members of the Parish Choir at {churchShort} with an emphasis on liturgical music.\n\n"
                . "Responsibilities of the Choral Scholars include weekly rehearsal and liturgies as well as special liturgies at Christmas and during Holy Week. Regularly scheduled rehearsals occur on {rehearsalDay} evenings at {rehearsalTime}, and Mass at {massTime} on Sundays, with warm-up and rehearsal at {warmupTime}.\n\n"
                . "Interested and qualified students will be given an enrollment form to be submitted to {director}, {directorTitle}, either in person, email, or by mail. Each student will arrange an audition time."],
            ['heading' => 'Expectations', 'sub' => false, 'text' => ''],
            ['heading' => 'Attendance Policies', 'sub' => true, 'text' =>
                "- Attendance at all scheduled rehearsals and performances is required.\n"
                . "- Excused absences are those which cannot be avoided due to pre-existing schedule conflicts planned before the event was scheduled on the choir calendar, illness, important school events, or serious family conflicts which cannot be avoided. A note from a parent is required for these absences.\n"
                . "- Participation in the Christmas Eve Mass and Holy Week services are required.\n"
                . "- Oversleeping, excessive homework, or intentional scheduling of events at regular rehearsal or performance times are always unexcused.\n"
                . "- Frequent tardiness or unexcused absences at rehearsals, Sunday warm-up rehearsals and Mass are grounds for dismissal from the program."],
            ['heading' => 'Personal Expectations', 'sub' => true, 'text' =>
                "- Exercise good judgment in maintaining optimum vocal health by using proper singing technique, getting plenty of rest on Saturday night, and being hydrated during rehearsals and performances.\n"
                . "- Serve as a positive role model to the other musicians as well as parishioners.\n"
                . "- Follow choir guidelines for Sunday attire and wear school-appropriate clothing to rehearsals.\n"
                . "- Hair should be clean, appropriately styled, and away from the face. No unnatural colors are permitted.\n"
                . "- Treat music, folders, and other church equipment with care."],
            ['heading' => 'Audition', 'sub' => true, 'text' =>
                "- Submit a completed application form available from {director}.\n"
                . "- Arrange an audition with {director} at {directorPhone} or {directorEmail}."],
            ['heading' => 'Stipend', 'sub' => true, 'text' =>
                "- Each student will receive {stipend} for a season of participation in the {churchShort} Choral Scholar Program.\n"
                . "- Students will receive their scholarship money when the choral season concludes on {payoutDay}.\n"
                . "- Students will also receive {lessonMinutes} minutes of vocal, piano, organ, or music theory instruction concurrent with the choir schedule through the season. Times and location will be arranged with the {churchShort} music staff."],
        ],
        // Anhang aus „Choral Scholars Job Description" (Guidelines and Procedures) — abschaltbar
        'guidelinesEnabled' => false,
        'guidelinesTitle' => 'Choral Scholar Guidelines and Procedures',
        'guidelines' => [
            ['heading' => '', 'sub' => false, 'text' =>
                "The responsibility of the Choral Scholar is both to add their musical gifts to the {churchShort} Parish Choir and present leadership in the Mass, and also to participate in the liturgical experience through prayer, praise, and active listening. The choir is in constant view during the liturgy, and it is important for the choir as a whole to have a pleasant disposition and be involved with the worship time. Avoid drawing attention away from the worship activities – nothing should distract the congregation during the liturgy."],
            ['heading' => 'Sunday Procedures', 'sub' => true, 'text' =>
                "- The choir arrives at {warmupTime} for warm-up. Arrive on time, properly dressed and with music in order so that you are ready to begin promptly.\n"
                . "- During the liturgy, any talking should be kept to a minimum and other distractions should be avoided. Have music and hymnal already arranged so excess movement is eliminated.\n"
                . "- Cell phones need to be silenced and unused during rehearsals and services – no texting!\n"
                . "- After the service is concluded, wait patiently until the organ postlude is completed and the Director of Music has given the closing remarks, and please turn in that Sunday’s music to our music librarian."],
            ['heading' => 'Rehearsal Procedures', 'sub' => true, 'text' =>
                "- The choir normally rehearses in the choir room in the Ministry Center at {rehearsalTime} on {rehearsalDay}s during the school year. Scholars are expected to be in place five minutes early with music and pencil ready to rehearse.\n"
                . "- Positive rehearsal behavior is expected. Negative contributions such as excessive talking, disrespectful behavior, or lack of preparation may result in the dismissal of the singer from the Choral Scholar program.\n"
                . "- Students must have advance approval before leaving rehearsal before the normal rehearsal ending time.\n"
                . "- Keep a pencil with you during rehearsal and only mark your music with pencil.\n"
                . "- Pick up that week’s Green Sheet (opening and closing hymns) from the music stand as you enter the choir room, and check your assigned music slot for any music that may have been distributed to you.\n"
                . "- Keep your music in the assigned black folder – take responsibility for the location of all your music. Sunday music always goes in the Sunday folder, rehearsal music always in the rehearsal folder.\n"
                . "- Students who lose or damage music will be asked to refund the cost of the piece to the church."],
        ],
        // Unterschriften (Scholar + Eltern) am Ende — damit die Vereinbarung unterschrieben zurückkommt
        'signatureEnabled' => true,
        'signatureText' => "We have read and understood the {churchShort} Choral Scholars Program as outlined above and agree to its terms, including the attendance policies.",
    ];
}

function schDefaultSettings(): array {
    return ['stipend' => 1500, 'lessonMinutes' => 30, 'openings' => 'a high school tenor and bass', 'payoutDay' => 'Corpus Christi Sunday',
            'rehearsalDay' => 'Wednesday', 'rehearsalTime' => '7:30 PM', 'massTime' => '10:15 AM', 'warmupTime' => '9:45 AM',
            'choirId' => 4, 'choirRole' => 'Choral Scholar', 'directorPhone' => '', 'directorEmail' => ''];
}

function schDefaultTemplates(): array {
    return [
        'received' => ['label' => 'Application received', 'subject' => 'Your application for the {churchShort} Choral Scholars Program',
            'body' => "Dear {first},\n\nThank you for applying to the Choral Scholars Program at {church} for the {season} season. I have received your application and will be in touch shortly to arrange an audition.\n\nAttached is the program description with our expectations, the rehearsal schedule and the stipend, so you and your parents know what the year looks like.\n\nWith warm regards,\n{director}"],
        'invite' => ['label' => 'Audition invitation', 'subject' => 'Audition for the Choral Scholars Program at {churchShort}',
            'body' => "Dear {first},\n\nI would like to invite you to audition for the Choral Scholars Program at {church}.\n\nAudition: {auditionDate}\nLocation: Choir Room, Ministry Center\n\nPlease prepare a short piece of your choice – a hymn or an art song is perfect. I will also check your range and do a little sight-reading with you; there is nothing to worry about.\n\nPlease confirm that this time works for you.\n\nWith warm regards,\n{director}"],
        'offer' => ['label' => 'Scholarship offer', 'subject' => 'Welcome to the {churchShort} Choral Scholars Program!',
            'body' => "Dear {first},\n\nI am delighted to offer you a place in the Choral Scholars Program at {church} for the {season} season, with a scholarship of {stipend} presented on {payoutDay}.\n\nRehearsals are on {rehearsalDay} evenings at {rehearsalTime}; on Sundays we sing the {massTime} Mass with warm-up at {warmupTime}. Christmas Eve and Holy Week are part of the program. You will also receive {lessonMinutes} minutes of individual instruction each week.\n\nAttached is the program description. Please read it together with your parents, sign the last page and return it to me. Then we will arrange your first rehearsal.\n\nWith warm regards,\n{director}"],
        'welcome' => ['label' => 'First rehearsal', 'subject' => 'Your first rehearsal with the {churchShort} choir',
            'body' => "Dear {first},\n\nWelcome! Here is everything for your first rehearsal on {rehearsalDay} at {rehearsalTime} in the choir room (Ministry Center):\n\n• Please be in place five minutes early with a pencil.\n• You will receive a black folder and a music slot with your name; the week’s Green Sheet is on the music stand.\n• On Sundays we meet at {warmupTime} for warm-up; Sunday attire is church-appropriate.\n\nWe will also fix a time for your weekly {lessonMinutes}-minute lesson. I am looking forward to singing with you!\n\nWith warm regards,\n{director}"],
        'decline' => ['label' => 'Not this year', 'subject' => 'Your application to the {churchShort} Choral Scholars Program',
            'body' => "Dear {first},\n\nThank you very much for your interest in the Choral Scholars Program at {church} and for taking the time to audition. This year we were able to offer only a very small number of places, and I am sorry that I cannot offer you one at this time.\n\nI hope you will keep singing – and you are always welcome to join us as a member of the choir or to apply again next season.\n\nWith warm regards,\n{director}"],
        'stipend' => ['label' => 'Stipend at season end', 'subject' => 'Thank you for a wonderful season',
            'body' => "Dear {first},\n\nCongratulations on completing the {season} season as a Choral Scholar at {church}. Thank you for your reliability, your voice and your leadership in the choir.\n\nYour scholarship of {stipend} will be presented on {payoutDay}. Please let me know if a different arrangement is needed.\n\nWith gratitude,\n{director}"],
    ];
}

/** Checkliste je Scholar; auto = Haken hängt am Datensatz (SCH_AUTO_ITEMS). */
function schDefaultChecklist(): array {
    $out = [];
    $add = function (string $group, array $items) use (&$out) {
        foreach ($items as $it) $out[] = ['key' => $it[0], 'label' => $it[1], 'group' => $group, 'auto' => !empty($it[2])];
    };
    $add('Application', [['app_received', 'Application form received'], ['recommendation', 'Letter of recommendation received'], ['audition', 'Audition held']]);
    $add('Agreement', [['doc_sent', 'Program description sent to the student and parents', true], ['doc_signed', 'Signed program agreement received', true]]);
    $add('Onboarding', [['enrolled', 'Added to the choir (user account)', true], ['folder', 'Music folder and music slot assigned'],
                        ['dates', 'Christmas Eve and Holy Week dates shared with the family'], ['instruction', 'Weekly instruction arranged (teacher, time, place)']]);
    $add('Season end', [['review', 'End-of-season review with the scholar'], ['check_request', 'Check request for the stipend submitted'], ['stipend', 'Stipend paid', true]]);
    return $out;
}

// ============================================================
// EINSTELLUNGEN (AppConfig)
// ============================================================

function schConfigRaw(PDO $pdo, string $key): ?array {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    if ($v === false || $v === null || $v === '') return null;
    $d = json_decode((string)$v, true);
    return is_array($d) ? $d : null;
}

function schConfig(PDO $pdo): array {
    return [
        'program' => schCleanProgram(schConfigRaw($pdo, 'scholars_program') ?? schDefaultProgram()),
        'settings' => schCleanSettings(schConfigRaw($pdo, 'scholars_settings') ?? schDefaultSettings()),
        'templates' => schCleanTemplates(schConfigRaw($pdo, 'scholars_templates') ?? schDefaultTemplates()),
        'checklist' => schCleanChecklist(schConfigRaw($pdo, 'scholars_checklist') ?? schDefaultChecklist()),
    ];
}

function schCleanSections($in, array $fallback): array {
    $s = fn($v, $max = 20000) => mb_substr(trim((string)$v), 0, $max);
    $out = [];
    foreach ((array)$in as $sec) {
        if (!is_array($sec)) continue;
        $h = $s($sec['heading'] ?? '', 120); $t = $s($sec['text'] ?? '');
        if ($h === '' && $t === '') continue;
        $out[] = ['heading' => $h, 'sub' => !empty($sec['sub']), 'text' => $t];
    }
    return $out ?: $fallback;
}

function schCleanProgram(array $p): array {
    $d = schDefaultProgram();
    $s = fn($v, $max = 20000) => mb_substr(trim((string)$v), 0, $max);
    return [
        'title' => $s($p['title'] ?? $d['title'], 120) ?: $d['title'],
        'sections' => schCleanSections($p['sections'] ?? null, $d['sections']),
        'guidelinesEnabled' => array_key_exists('guidelinesEnabled', $p) ? !empty($p['guidelinesEnabled']) : $d['guidelinesEnabled'],
        'guidelinesTitle' => $s($p['guidelinesTitle'] ?? $d['guidelinesTitle'], 120),
        'guidelines' => schCleanSections($p['guidelines'] ?? null, $d['guidelines']),
        'signatureEnabled' => array_key_exists('signatureEnabled', $p) ? !empty($p['signatureEnabled']) : $d['signatureEnabled'],
        'signatureText' => $s($p['signatureText'] ?? $d['signatureText'], 2000),
    ];
}

function schCleanSettings(array $in): array {
    $d = schDefaultSettings();
    $s = fn($k, $max = 120) => mb_substr(trim((string)($in[$k] ?? $d[$k])), 0, $max);
    $stip = (float)str_replace(['$', ','], '', (string)($in['stipend'] ?? $d['stipend']));
    return ['stipend' => $stip >= 0 && $stip < 100000 ? round($stip, 2) : $d['stipend'],
            'lessonMinutes' => max(5, min(240, (int)($in['lessonMinutes'] ?? $d['lessonMinutes']))),
            'openings' => $s('openings', 200), 'payoutDay' => $s('payoutDay'), 'rehearsalDay' => $s('rehearsalDay', 30), 'rehearsalTime' => $s('rehearsalTime', 30),
            'massTime' => $s('massTime', 30), 'warmupTime' => $s('warmupTime', 30), 'choirId' => max(0, (int)($in['choirId'] ?? $d['choirId'])), 'choirRole' => $s('choirRole', 60),
            'directorPhone' => $s('directorPhone', 60), 'directorEmail' => $s('directorEmail', 255)];
}

function schCleanTemplates(array $in): array {
    $def = schDefaultTemplates(); $out = [];
    foreach (SCH_TEMPLATE_KEYS as $k) {
        $t = is_array($in[$k] ?? null) ? $in[$k] : [];
        $out[$k] = ['label' => mb_substr(trim((string)($t['label'] ?? $def[$k]['label'])), 0, 60) ?: $def[$k]['label'],
                    'subject' => mb_substr(trim((string)($t['subject'] ?? $def[$k]['subject'])), 0, 200),
                    'body' => mb_substr((string)($t['body'] ?? $def[$k]['body']), 0, 20000)];
    }
    return $out;
}

function schCleanChecklist(array $list): array {
    $out = []; $seen = [];
    foreach ($list as $it) {
        if (!is_array($it)) continue;
        $label = mb_substr(trim((string)($it['label'] ?? '')), 0, 200);
        if ($label === '') continue;
        $key = preg_replace('/[^a-z0-9_]+/', '_', strtolower((string)($it['key'] ?? $label)));
        $key = trim($key, '_') ?: 'item';
        $base = $key; $n = 2;
        while (isset($seen[$key])) $key = $base . '_' . $n++;
        $seen[$key] = true;
        $out[] = ['key' => $key, 'label' => $label, 'group' => mb_substr(trim((string)($it['group'] ?? '')), 0, 60), 'auto' => isset(SCH_AUTO_ITEMS[$key])];
    }
    return $out ?: schDefaultChecklist();
}

function schSaveConfig(PDO $pdo, array $in, string $login): array {
    $vals = [];
    if (isset($in['program']) && is_array($in['program'])) $vals['scholars_program'] = json_encode(schCleanProgram($in['program']), JSON_UNESCAPED_UNICODE);
    if (isset($in['settings']) && is_array($in['settings'])) $vals['scholars_settings'] = json_encode(schCleanSettings($in['settings']), JSON_UNESCAPED_UNICODE);
    if (isset($in['templates']) && is_array($in['templates'])) $vals['scholars_templates'] = json_encode(schCleanTemplates($in['templates']), JSON_UNESCAPED_UNICODE);
    if (isset($in['checklist']) && is_array($in['checklist'])) $vals['scholars_checklist'] = json_encode(schCleanChecklist($in['checklist']), JSON_UNESCAPED_UNICODE);
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = ?");
    $ins = $pdo->prepare("INSERT INTO AppConfig (created_at, created_by, `Key`, `Value`, `Type`, Category, Label) VALUES (NOW(), ?, ?, ?, 'json', 'scholars', ?)");
    foreach ($vals as $k => $v) {
        $upd->execute([$v, mb_substr($login, 0, 64), $k]);
        if ($upd->rowCount() === 0) {
            $chk = $pdo->prepare("SELECT 1 FROM AppConfig WHERE `Key` = ?");
            $chk->execute([$k]);
            if (!$chk->fetchColumn()) $ins->execute([mb_substr($login, 0, 64), $k, $v, $k]);
        }
    }
    return schConfig($pdo);
}

/** Kirchen-Variablen für Texte: Name, Kurzname, Adresse, Telefon, Music Director (Name, Titel, E-Mail aus dem Benutzer). */
function schChurchVars(PDO $pdo, array $settings): array {
    require_once __DIR__ . '/config-helper.php';
    $id = church_identity();
    $cfg = AppConfig::instance();
    $name = trim((string)$cfg->get('music_director_name', '')) ?: trim((string)$cfg->get('automation_director_name', 'Music Director'));
    $mail = $settings['directorEmail'];
    if ($mail === '') {
        $mdId = (int)$cfg->get('contact_music_director', 0);
        if ($mdId) { $st = $pdo->prepare("SELECT Email FROM Benutzer WHERE id = ?"); $st->execute([$mdId]); $mail = trim((string)$st->fetchColumn()); }
    }
    return ['church' => $id['full'], 'churchShort' => $id['short'] ?: $id['name'], 'address' => $id['address'] ?? '', 'phone' => trim((string)$cfg->get('church_phone', '')),
            'director' => $name, 'directorTitle' => trim((string)$cfg->get('music_director_title', 'Director of Music Ministries')),
            'directorPhone' => $settings['directorPhone'] !== '' ? $settings['directorPhone'] : trim((string)$cfg->get('church_phone', '')), 'directorEmail' => $mail];
}

// ============================================================
// SAISON, ZEIT, NAMEN
// ============================================================

function schNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }
function schToday(): string { return substr(schNow(), 0, 10); }
/** „2026-27" für ein Datum (Juli–Juni). */
function schSeasonOf(?string $day): string {
    if (!$day || strlen($day) < 7) return '';
    $y = (int)substr($day, 0, 4); $m = (int)substr($day, 5, 2);
    $s = $m >= 7 ? $y : $y - 1;
    return $s . '-' . substr((string)($s + 1), 2);
}
function schSeasonLabel(string $season): string { return str_replace('-', '/', $season); }
function schSeasonValid(string $s): bool { return (bool)preg_match('/^\d{4}-\d{2}$/', $s); }
/** [erster Tag, letzter Tag] einer Saison. */
function schSeasonBounds(string $season): array { $y = (int)substr($season, 0, 4); return [$y . '-07-01', ($y + 1) . '-06-30']; }
function schDateIso($v): ?string {
    $v = trim((string)$v);
    if ($v === '') return null;
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) return $v;
    // Freitext-Datum ('10/5/2026', 'Oct 5 2026'): ein Kalendertag, im UTC-Rahmen gelesen
    $d = date_create_immutable($v, new DateTimeZone('UTC'));
    return $d ? $d->format('Y-m-d') : null;
}
function schDateTimeIso($v): ?string {
    $v = trim((string)$v);
    if ($v === '') return null;
    if (preg_match('/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/', $v, $m)) return $m[1] . ' ' . $m[2] . ':00';
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) return $v . ' 00:00:00';
    return null;
}
function schMoney(float $n): string { return '$' . ($n == floor($n) ? number_format($n, 0) : number_format($n, 2)); }
function schName(array $p): string {
    $n = trim(trim((string)($p['FirstName'] ?? '')) . ' ' . trim((string)($p['LastName'] ?? '')));
    return $n !== '' ? $n : (string)($p['Email'] ?? 'Scholar');
}
function schFirst(array $p): string { $f = trim((string)($p['FirstName'] ?? '')); return $f !== '' ? (preg_split('/\s+/', $f)[0] ?? $f) : 'there'; }
/** Erste gültige Adresse aus einer Liste „a@b, c@d". */
function schEmails(?string $list): array {
    return array_values(array_filter(array_map('trim', preg_split('/[,;\s]+/', (string)$list) ?: []), fn($e) => filter_var($e, FILTER_VALIDATE_EMAIL)));
}
/** „Saturday, 12/5/2026 at 4:30 pm" */
function schDateTimeText(?string $dt): string {
    if (!$dt) return '';
    // Wanduhrzeit der Pfarrei (AuditionAt), kein Zeitpunkt
    $s = church_format_wall($dt, 'l, n/j/Y');
    if ($s === '') return (string)$dt;
    if (church_format_wall($dt, 'H:i') !== '00:00') $s .= ' at ' . church_format_wall($dt, 'g:i a');
    return $s;
}

/** Ablage der Dateien: olqa-data/scholars/<id>/ (außerhalb des Web-Ordners, Test und Live teilen ihn). */
function schDir(int $scholarId): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/scholars/' . $scholarId;
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new RuntimeException('Storage folder missing');
    return $dir;
}

function schLog(PDO $pdo, int $id, string $kind, ?string $subject, ?string $body, string $by): void {
    $pdo->prepare("INSERT INTO ScholarActivity (ScholarID, Kind, Subject, Body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
        ->execute([$id, $kind, $subject !== null ? mb_substr($subject, 0, 255) : null, $body, schNow(), mb_substr($by, 0, 64)]);
}

// ============================================================
// PLATZHALTER, CHECKLISTE
// ============================================================

/** Alle Platzhalter füllen. $p = Scholar (darf leer sein), $season = „2026-27". */
function schFill(string $text, array $p, array $vars, array $settings, string $season = ''): string {
    $stip = $p['StipendAmount'] ?? null;
    $rep = ['{first}' => schFirst($p), '{name}' => $p ? schName($p) : '', '{parents}' => trim((string)($p['ParentNames'] ?? '')) ?: 'Parents',
            '{season}' => schSeasonLabel($season ?: ($p['Season'] ?? schSeasonOf(schToday()))),
            '{stipend}' => schMoney((float)($stip !== null && $stip !== '' ? $stip : $settings['stipend'])), '{openings}' => $settings['openings'], '{lessonMinutes}' => (string)$settings['lessonMinutes'],
            '{payoutDay}' => $settings['payoutDay'], '{rehearsalDay}' => $settings['rehearsalDay'], '{rehearsalTime}' => $settings['rehearsalTime'], '{massTime}' => $settings['massTime'], '{warmupTime}' => $settings['warmupTime'],
            '{auditionDate}' => schDateTimeText($p['AuditionAt'] ?? null) ?: '(date and time to be arranged)',
            '{church}' => $vars['church'], '{churchShort}' => $vars['churchShort'], '{address}' => $vars['address'], '{phone}' => $vars['phone'],
            '{director}' => $vars['director'], '{directorTitle}' => $vars['directorTitle'], '{directorPhone}' => $vars['directorPhone'], '{directorEmail}' => $vars['directorEmail']];
    return strtr($text, $rep);
}

/** Checkliste eines Scholars: Vorlage + gespeicherte Haken (Scholars.Checklist JSON) + Auto-Punkte. */
function schChecklist(array $p, array $tpl): array {
    $saved = json_decode((string)($p['Checklist'] ?? ''), true) ?: [];
    $items = []; $done = 0;
    foreach ($tpl as $t) {
        $row = (array)($saved[$t['key']] ?? []);
        $isDone = $t['auto'] ? !empty($p[SCH_AUTO_ITEMS[$t['key']]]) : !empty($row['done']);
        if ($isDone) $done++;
        $items[] = ['key' => $t['key'], 'label' => $t['label'], 'group' => $t['group'], 'auto' => $t['auto'], 'done' => $isDone,
                    'at' => $t['auto'] ? ($p[SCH_AUTO_ITEMS[$t['key']]] ?? null) : ($row['at'] ?? null), 'by' => $row['by'] ?? null, 'comment' => (string)($row['comment'] ?? '')];
    }
    return ['items' => $items, 'done' => $done, 'total' => count($tpl)];
}
