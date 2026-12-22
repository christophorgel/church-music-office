<?php
/**
 * api/wedding-portal.php — Öffentliche Mini-API für das Wedding Music Portal (/wedding/).
 *
 * KEIN Login, KEINE Session. Scope strikt begrenzt (docs/wedding-portal-konzept.md):
 *   liest NUR aktive WeddingOptions + AppConfig-Wedding-Keys,
 *   schreibt NUR WeddingRequests/WeddingChoices des eigenen Tokens,
 *   Dienst-Anlage server-seitig mit fixen Werten (Auswahl=8).
 *
 * GET  ?action=bootstrap        → Config (Fees, Fristen, Orchester-Kontakt) + Slots + Optionen
 * GET  ?action=resume&token=…   → gespeicherter Request + Choices (Edit-Link aus der Mail)
 * POST {action:'start', date, time, bride, groom, email, phone?}
 *      → prüft Kalender (Datum + Namen, api/wedding-calendar-match.php; nur Hinweis, keine Ablehnung),
 *        legt Draft an (oder findet bestehenden zu email+date)
 * POST {action:'submit', token, choices:{slot:{worksId|other}}, orchestra, extraMusicians?, notes?}
 *      (orchestra = interessiert an weiteren Musikern, extraMusicians = welche; seit 25.10.2026)
 *      → speichert, ordnet Kalender-Dienst mit passenden Namen zu (sonst eigener „PLEASE CHECK“-Dienst + Prüf-Mail, 07.12.2026), übernimmt Musik, benachrichtigt, mailt
 *
 * Sicherheit: Rate-Limit pro IP, Honeypot-Feld ('website'), Token 128 bit,
 * Submit idempotent, Sperrfrist wedding_edit_lock_days vor der Hochzeit.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/wedding-calendar-match.php';

/** „CHLOE NGUYEN“ + „LEO NGUYEN“ → „Chloe Nguyen & Leo Nguyen“ (nur reine Großschreibung wird angepasst). */
function weddingCoupleName(string $bride, string $groom): string {
    $nice = function (string $n): string {
        $n = trim(preg_replace('/\s+/u', ' ', $n));
        return ($n !== '' && mb_strtoupper($n) === $n) ? mb_convert_case(mb_strtolower($n), MB_CASE_TITLE) : $n;
    };
    return mb_substr(implode(' & ', array_filter([$nice($bride), $nice($groom)], 'strlen')), 0, 200);
}

// ─────────────── Rate-Limit (Muster calendar-feed.php) ───────────────
$rateLimitDir = __DIR__ . '/../logs/ratelimit';
if (!is_dir($rateLimitDir)) mkdir($rateLimitDir, 0755, true);
$ipHash = 'wedding-' . md5($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$rateLimitFile = "$rateLimitDir/$ipHash.json";
$now = time();
$rateData = file_exists($rateLimitFile) ? json_decode(file_get_contents($rateLimitFile), true) : [];
$rateData = array_filter($rateData ?? [], fn($ts) => $ts > $now - 3600);
$limit = ($_SERVER['REQUEST_METHOD'] === 'POST') ? 30 : 120;
if (count($rateData) >= $limit) {
    http_response_code(429);
    die(json_encode(['error' => 'Too many requests']));
}
$rateData[] = $now;
file_put_contents($rateLimitFile, json_encode(array_values($rateData)));

/**
 * Zweiter Zähler je E-Mail-Adresse (Sicherheitsaudit H-1/M-4, 18.10.2026): `start` schickt bei einer
 * bestehenden Anfrage den Edit-Link erneut an die Adresse — ohne dieses Limit wäre das ein Mail-Hebel.
 */
function weddingEmailLimit(string $email, int $max, int $windowSec): bool {
    $dir = __DIR__ . '/../logs/ratelimit';
    $file = $dir . '/wedding-mail-' . md5(strtolower($email)) . '.json';
    $now = time();
    $hits = file_exists($file) ? (json_decode((string)file_get_contents($file), true) ?: []) : [];
    $hits = array_values(array_filter($hits, fn($ts) => $ts > $now - $windowSec));
    if (count($hits) >= $max) return false;
    $hits[] = $now;
    @file_put_contents($file, json_encode($hits));
    return true;
}

/** WeddingRequests.token hält seit 18.10.2026 nur den SHA-256 des Links (Migration 199). */
function weddingTokenHash(string $token): string { return hash('sha256', $token); }

/** Hochzeitsdatum: in der Zukunft und höchstens so viele Monate voraus. */
const WEDDING_MAX_MONTHS_AHEAD = 24;

const IMPROVISATION_SENTINEL_DEFAULT = -4;   // = IMPROVISATION_SENTINEL (Organ Solo / Improvisation), für die Slot-Vorgabe

// ─────────────── Slot-Definitionen (Single Source für den Wizard) ───────────────
// slot = Dienste-Spalte (layouts/wedding.json). Reihenfolge = Wizard-Reihenfolge.
const WEDDING_SLOTS = [
    'Processional' => [
        'title' => 'Procession of the Bridal Party',
        'help' => 'This includes the seating of family members, sponsors (padrinos), and the bridal party.',
        'required' => true, 'allowOther' => true,
    ],
    'Procession of the Bride' => [
        'title' => 'Procession of the Bride',
        'help' => 'The bride\'s procession is quite short — usually only about 20 seconds — so a brief excerpt of the chosen piece (or a very short piece) is played. Please note that the diocese prohibits the use of "Here Comes The Bride" (Wagner\'s Bridal Chorus) and Mendelssohn\'s Wedding March.',
        'required' => true, 'allowOther' => true,
        'excludeFrom' => 'Processional',   // schon für die Bridal Party gewählt → hier ausblenden (25.10.2026)
    ],
    'PsalmNumber' => [
        'title' => 'Responsorial Psalm',
        'help' => 'The Responsorial Psalm is always sung.',
        'required' => true, 'allowOther' => false,
    ],
    'Offertory' => [
        'title' => 'Offertory',
        'help' => 'The altar is prepared and gifts of bread and wine are brought forward.',
        'required' => true, 'allowOther' => true,
        'defaultWorksId' => IMPROVISATION_SENTINEL_DEFAULT,   // Organ Solo vorausgewählt (25.10.2026)
    ],
    'Communion' => [
        'title' => 'Communion Hymn',
        'help' => 'The following will be sung during the distribution of Holy Communion.',
        'required' => true, 'allowOther' => false,
    ],
    'Presentation of the Flowers' => [
        'title' => 'Presentation of Flowers to the Blessed Virgin Mary',
        'help' => 'The couple offers flowers to the Blessed Virgin Mary.',
        'required' => false, 'allowOther' => false,
        // Skip → NO_PRESENTATION_SENTINEL (-3, "no presentation" im Service-Modal); im Wizard als Häkchen
        'skipSentinel' => -3, 'skipLabel' => 'No presentation of the flowers',
    ],
    'Recessional' => [
        'title' => 'Recessional',
        'help' => 'The couple and the bridal party depart the church. The recessional is always instrumental music.',
        'required' => true, 'allowOther' => true,
    ],
];

const WEDDING_SERVICE_TYPE = SVC_WEDDING;   // ServiceTypes.id "Wedding" (api/rituals.php)
const IMPROVISATION_SENTINEL = -4;   // wie src/core/MusicFieldRegistry.js
const MATCH_WINDOW_MIN = 30;         // Kalender-Match: Uhrzeit ±30 Minuten

function fail(int $code, string $msg): void {
    http_response_code($code);
    die(json_encode(['error' => $msg]));
}

function weddingConfig(): array {
    $c = AppConfig::instance();
    $contact = json_decode($c->get('wedding_orchestra_contact', '{}'), true) ?: [];
    return [
        'feeOrganist' => (int)$c->get('wedding_fee_organist', '300'),
        'feeCantor' => (int)$c->get('wedding_fee_cantor', '200'),
        'lateFee' => (int)$c->get('wedding_late_fee', '100'),
        'lateDays' => (int)$c->get('wedding_late_days', '30'),
        'lockDays' => (int)$c->get('wedding_edit_lock_days', '14'),
        'orchestraContact' => $contact,
        'directorContact' => json_decode($c->get('wedding_director_contact', '{}'), true) ?: [],
    ];
}

/** true, wenn die Late Fee greift (Ausfüllen ≤ lateDays vor der Hochzeit). */
/** Tage von heute (Pfarrei) bis zur Hochzeit; kein Datum → 0 (gilt als „jetzt“) */
function weddingDaysAhead(string $weddingDate): int {
    $w = church_parse_day($weddingDate); $t = church_parse_day(church_today());
    return $w && $t ? (int)floor(($w->getTimestamp() - $t->getTimestamp()) / 86400) : 0;
}

function isLateFee(string $weddingDate, int $lateDays): bool {
    $days = weddingDaysAhead($weddingDate);
    return $days <= $lateDays;
}

/** true, wenn Änderungen gesperrt sind (≤ lockDays vor der Hochzeit). */
function isLocked(string $weddingDate, int $lockDays): bool {
    $days = weddingDaysAhead($weddingDate);
    return $days < $lockDays;
}

/**
 * Persönliche Freischaltung (04.12.2026): der Music Director öffnet EINEN Request über
 * scripts/wedding-edit-link.php bis einschließlich unlock_until (Pfarrei-Datum) — die Sperrfrist
 * gilt dann nicht, und die Late Fee wird für diese Änderungen weder angezeigt noch vermerkt.
 */
function weddingUnlocked(array $req): bool {
    $until = (string)($req['unlock_until'] ?? '');
    return $until !== '' && $until >= church_today();
}

/**
 * Hängt der Request an einem Dienst, der in der App gelöscht wurde, ist er tot:
 * Status → cancelled, Zugriff → 410. Requests ohne DiensteID bleiben unberührt.
 */
function assertDienstAlive(PDO $pdo, array $req): void {
    $dienstId = (int)($req['DiensteID'] ?? 0);
    if (!$dienstId) return;
    $st = $pdo->prepare("SELECT id FROM Dienste WHERE id = ? LIMIT 1");
    $st->execute([$dienstId]);
    if ($st->fetch()) return;
    if ($req['status'] !== 'cancelled') {
        $pdo->prepare("UPDATE WeddingRequests SET status = 'cancelled' WHERE id = ?")
            ->execute([$req['id']]);
    }
    fail(410, 'This wedding is no longer scheduled with us. Please contact the music director if you have any questions.');
}

/**
 * Aktive Optionen je Slot, sortiert.
 * YouTube: Kuratierungs-Override (WeddingOptions.youtube_url) gewinnt, sonst
 * automatisch der YouTube-Link des Werks aus dem Archiv (ExternalLinks).
 */
function loadOptions(PDO $pdo): array {
    $rows = $pdo->query(
        "SELECT o.slot, o.works_id, o.display_label, o.youtube_url,
                (SELECT el.Url FROM ExternalLinks el
                 WHERE el.WorksID = o.works_id
                   AND (el.Url LIKE '%youtube%' OR el.Url LIKE '%youtu.be%')
                 ORDER BY el.id LIMIT 1) AS archive_youtube
         FROM WeddingOptions o
         -- nur Werke, die es im Archiv noch gibt (gelöschte Werke ergaben leere Felder im Termin, 25.10.2026); Sentinels < 0 immer
         WHERE o.active = 1 AND (o.works_id < 0 OR EXISTS (SELECT 1 FROM Works w WHERE w.id = o.works_id))
         ORDER BY o.slot, o.sort, o.id"
    )->fetchAll(PDO::FETCH_ASSOC);
    $bySlot = [];
    foreach ($rows as $r) {
        $bySlot[$r['slot']][] = [
            'worksId' => (int)$r['works_id'],
            'label' => $r['display_label'],
            'youtube' => $r['youtube_url'] ?: ($r['archive_youtube'] ?: null),
        ];
    }
    return $bySlot;
}

/**
 * Empfänger der Benachrichtigungen (seit 25.10.2026): Settings → General → Contacts → „Wedding portal notifications"
 * (AppConfig contact_wedding_portal), sonst der Music Director — nicht mehr alle Admins (Assistenz und Organist bekamen
 * sonst jede Einreichung). Ist keiner eingetragen: Admins ohne Ausnahmen (oberster Admin).
 */
function weddingRecipientIds(PDO $pdo): array {
    $cfg = fn($k) => (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = " . $pdo->quote($k) . " ORDER BY id DESC LIMIT 1")->fetchColumn() ?: 0);
    $md = $cfg('contact_wedding_portal') ?: $cfg('contact_music_director');
    if ($md > 0) return [$md];
    return array_map('intval', $pdo->query("SELECT id FROM Benutzer WHERE Admin = 1 AND COALESCE(Restrictions, '') IN ('', '{}', '[]', 'null')")->fetchAll(PDO::FETCH_COLUMN));
}

/** Reminder (Glocke) für den Music Director. */
function notifyAdmins(PDO $pdo, string $title, string $body): void {
    $ins = $pdo->prepare(
        "INSERT INTO Reminders (user_id, title, body, category, created_at) VALUES (?, ?, ?, 'wedding', NOW())"
    );
    foreach (weddingRecipientIds($pdo) as $uid) $ins->execute([(int)$uid, $title, $body]);
}

/** E-Mail-Adressen der Empfänger (Music Director). */
function adminEmails(PDO $pdo): array {
    $ids = weddingRecipientIds($pdo);
    if (!$ids) return [];
    $st = $pdo->prepare("SELECT Email FROM Benutzer WHERE id IN (" . implode(',', array_fill(0, count($ids), '?')) . ") AND Email IS NOT NULL AND Email <> ''");
    $st->execute($ids);
    return $st->fetchAll(PDO::FETCH_COLUMN);
}

$pdo = getDB();
$method = $_SERVER['REQUEST_METHOD'];
$action = $_GET['action'] ?? '';
$in = [];
if ($method === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = $in['action'] ?? $action;
    // Honeypot: echte Nutzer füllen 'website' nie aus.
    if (!empty($in['website'])) fail(400, 'Invalid request');
}

try {
    switch ($action) {

        // ─────────────── Bootstrap: Config + Slots + Optionen ───────────────
        case 'bootstrap': {
            $cfg = weddingConfig();
            $options = loadOptions($pdo);
            $slots = [];
            foreach (WEDDING_SLOTS as $key => $def) {
                $slots[] = $def + ['slot' => $key, 'options' => $options[$key] ?? []];
            }
            echo json_encode(['ok' => true, 'config' => $cfg, 'slots' => $slots], JSON_UNESCAPED_UNICODE);
            break;
        }

        // ─────────────── Start: Draft anlegen + Kalender-Match melden ───────────────
        case 'start': {
            if ($method !== 'POST') fail(405, 'POST required');
            $date = trim((string)($in['date'] ?? ''));
            $time = trim((string)($in['time'] ?? ''));
            $bride = mb_substr(trim((string)($in['bride'] ?? '')), 0, 120);
            $groom = mb_substr(trim((string)($in['groom'] ?? '')), 0, 120);
            $email = mb_substr(trim((string)($in['email'] ?? '')), 0, 255);
            $phone = mb_substr(trim((string)($in['phone'] ?? '')), 0, 60);

            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)
                || !checkdate((int)substr($date, 5, 2), (int)substr($date, 8, 2), (int)substr($date, 0, 4))) {
                fail(400, 'Invalid date');
            }
            if ($date < church_today()) fail(400, 'The wedding date must be in the future.');
            if ($date > church_today('+' . WEDDING_MAX_MONTHS_AHEAD . ' months')) fail(400, 'Please choose a wedding date within the next ' . WEDDING_MAX_MONTHS_AHEAD . ' months, or contact the music director.');
            if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time)) fail(400, 'Invalid time');
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(400, 'Invalid email address');
            if ($bride === '' || $groom === '') fail(400, 'Please enter both names.');

            $cfg = weddingConfig();

            // Höchstens 3 Starts je Adresse und Stunde (jeder kann eine Mail auslösen, siehe unten).
            if (!weddingEmailLimit($email, 3, 3600)) fail(429, 'Too many requests for this email address. Please try again later.');

            // Bestehenden Request zu email+date: NICHT überschreiben und KEIN Token herausgeben — E-Mail und
            // Hochzeitsdatum stehen auf jeder Einladung, das Token muss das einzige Geheimnis bleiben
            // (Sicherheitsaudit H-1, 18.10.2026). Stattdessen bekommt die hinterlegte Adresse einen frischen
            // Edit-Link per Mail; der alte Link verfällt damit.
            $st = $pdo->prepare(
                "SELECT * FROM WeddingRequests WHERE email = ? AND wedding_date = ? LIMIT 1"
            );
            $st->execute([$email, $date]);
            $existing = $st->fetch(PDO::FETCH_ASSOC);
            if ($existing) assertDienstAlive($pdo, $existing);

            // Kalender-Abgleich (Datum + Namen) — lehnt seit 07.12.2026 nicht ab; ohne Treffer prüft der
            // Music Director per Mail beim Absenden. Hier nur für den Hinweis „We found your wedding“.
            $match = null;
            if (!$existing || !(int)($existing['DiensteID'] ?? 0)) {
                $m = weddingCalendarMatch($pdo, $date, $time, $bride, $groom);
                $match = $m['dienst'];
            }

            if ($existing) {
                $token = bin2hex(random_bytes(16));
                $pdo->prepare("UPDATE WeddingRequests SET token = ? WHERE id = ?")
                    ->execute([weddingTokenHash($token), $existing['id']]);
                try {
                    require_once __DIR__ . '/mail-helper.php';
                    $esc = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
                    $editUrl = rtrim((string)church_identity()['url'], '/') . '/wedding/?token=' . $token;
                    $couple = trim($existing['bride_name'] . ' & ' . $existing['groom_name']);
                    $html = '<p>Dear ' . $esc($couple) . ',</p>'
                        . '<p>Someone started the wedding music form for your wedding on <b>' . $esc(church_format_day((string)$existing['wedding_date'], 'F j, Y')) . '</b> again. '
                        . 'Your selections are safe — use this link to review or change them:<br>'
                        . '<a href="' . $esc($editUrl) . '">' . $esc($editUrl) . '</a></p>'
                        . '<p style="color:#6b7280;font-size:13px">Earlier links to this form no longer work. If this was not you, you can ignore this email.</p>'
                        . '<p>God bless,<br>' . $esc(church_identity()['name']) . ' Music Ministry</p>';
                    sendChurchMail([(string)$existing['email']], 'Your wedding music form — ' . church_identity()['name'], $html, strip_tags($html));
                } catch (\Throwable $e) { error_log('[wedding-portal] resume mail: ' . $e->getMessage()); }

                echo json_encode(['ok' => true, 'resumed' => true, 'emailed' => true]);
                break;
            }

            $token = bin2hex(random_bytes(16));
            $pdo->prepare(
                "INSERT INTO WeddingRequests
                    (token, bride_name, groom_name, email, phone, wedding_date, wedding_time, ip)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            )->execute([
                weddingTokenHash($token), $bride, $groom, $email, $phone ?: null, $date, $time,
                mb_substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 64),
            ]);

            echo json_encode([
                'ok' => true,
                'token' => $token,
                'serviceFound' => (bool)$match,
                'serviceTime' => $match ? substr((string)$match['Uhrzeit'], 0, 5) : null,
                'lateFee' => isLateFee($date, $cfg['lateDays']),
                'locked' => isLocked($date, $cfg['lockDays']),
                'resumed' => false,
            ]);
            break;
        }

        // ─────────────── Resume: Request + Choices laden (Edit-Link) ───────────────
        case 'resume': {
            $token = (string)($_GET['token'] ?? '');
            if (!preg_match('/^[a-f0-9]{32}$/', $token)) fail(401, 'Invalid token');
            $st = $pdo->prepare("SELECT * FROM WeddingRequests WHERE token = ? LIMIT 1");
            $st->execute([weddingTokenHash($token)]);
            $req = $st->fetch(PDO::FETCH_ASSOC);
            if (!$req) fail(404, 'Not found');
            assertDienstAlive($pdo, $req);

            $cfg = weddingConfig();
            $st = $pdo->prepare("SELECT slot, works_id, other_text FROM WeddingChoices WHERE request_id = ?");
            $st->execute([$req['id']]);
            $choices = [];
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $c) {
                $choices[$c['slot']] = [
                    'worksId' => $c['works_id'] !== null ? (int)$c['works_id'] : null,
                    'other' => $c['other_text'],
                ];
            }
            echo json_encode([
                'ok' => true,
                'request' => [
                    'bride' => $req['bride_name'], 'groom' => $req['groom_name'],
                    'email' => $req['email'], 'phone' => $req['phone'],
                    'date' => $req['wedding_date'], 'time' => substr((string)$req['wedding_time'], 0, 5),
                    'orchestra' => (bool)$req['orchestra'], 'extraMusicians' => $req['extra_musicians'] ?? '', 'notes' => $req['notes'],
                    'status' => $req['status'],
                ],
                'choices' => $choices,
                'lateFee' => !weddingUnlocked($req) && isLateFee($req['wedding_date'], $cfg['lateDays']),
                'locked' => !weddingUnlocked($req) && isLocked($req['wedding_date'], $cfg['lockDays']),
            ], JSON_UNESCAPED_UNICODE);
            break;
        }

        // ─────────────── Submit: speichern, Dienst matchen/anlegen, übernehmen ───────────────
        case 'submit': {
            if ($method !== 'POST') fail(405, 'POST required');
            $token = (string)($in['token'] ?? '');
            if (!preg_match('/^[a-f0-9]{32}$/', $token)) fail(401, 'Invalid token');
            $st = $pdo->prepare("SELECT * FROM WeddingRequests WHERE token = ? LIMIT 1");
            $st->execute([weddingTokenHash($token)]);
            $req = $st->fetch(PDO::FETCH_ASSOC);
            if (!$req) fail(404, 'Not found');
            assertDienstAlive($pdo, $req);
            // Jede Einreichung mailt an Admins und das Paar — je Adresse begrenzt (wie `start`).
            if (!weddingEmailLimit((string)$req['email'], 3, 3600)) fail(429, 'Too many submissions in a short time. Please try again later.');

            $cfg = weddingConfig();
            $unlocked = weddingUnlocked($req);
            if (!$unlocked && isLocked($req['wedding_date'], $cfg['lockDays'])) {
                fail(423, 'Your selections are locked this close to the wedding. Please contact the music director.');
            }

            // Choices validieren: nur bekannte Slots, nur aktive Optionen (oder Other/Skip).
            $options = loadOptions($pdo);
            $rawChoices = (array)($in['choices'] ?? []);
            $clean = [];
            foreach (WEDDING_SLOTS as $slot => $def) {
                $c = $rawChoices[$slot] ?? null;
                $worksId = isset($c['worksId']) && $c['worksId'] !== null && $c['worksId'] !== ''
                    ? (int)$c['worksId'] : null;
                $other = mb_substr(trim((string)($c['other'] ?? '')), 0, 500);

                if ($worksId !== null) {
                    $valid = array_column($options[$slot] ?? [], 'worksId');
                    if (!in_array($worksId, $valid, true)) fail(400, "Invalid selection for {$def['title']}");
                    $clean[$slot] = ['worksId' => $worksId, 'other' => null];
                } elseif ($other !== '' && $def['allowOther']) {
                    $clean[$slot] = ['worksId' => null, 'other' => $other];
                } elseif ($def['required']) {
                    fail(400, "Please make a selection for {$def['title']}");
                }
                // optionaler Slot ohne Auswahl = Skip → kein Eintrag
            }

            $orchestra = !empty($in['orchestra']) ? 1 : 0;
            $extra = $orchestra ? mb_substr(trim((string)($in['extraMusicians'] ?? '')), 0, 500) : '';
            $extraText = 'Interested in additional musicians' . ($extra !== '' ? ": $extra" : '');
            $notes = mb_substr(trim((string)($in['notes'] ?? '')), 0, 2000);
            $lateFee = !$unlocked && isLateFee($req['wedding_date'], $cfg['lateDays']) ? 1 : 0;
            $isResubmit = $req['status'] !== 'draft';

            // ── Dienst matchen oder anlegen ──
            $dienstId = (int)($req['DiensteID'] ?? 0);
            $dienstCreated = false;
            $mismatchNote = '';
            if (!$dienstId) {
                // Nur einem Kalendertermin mit passenden Namen zuordnen (07.12.2026). Ohne Treffer: eigener, markierter
                // Dienst — so landet die Musik nie in der Hochzeit eines anderen Paares — und Prüf-Mail an den Music Director.
                $time = substr((string)$req['wedding_time'], 0, 5);
                $m = weddingCalendarMatch($pdo, (string)$req['wedding_date'], $time, (string)$req['bride_name'], (string)$req['groom_name']);
                if ($m['status'] === 'match') {
                    $dienstId = (int)$m['dienst']['id'];
                } else {
                    $mismatchNote = weddingMismatchAdminNote($m, (string)$req['wedding_date']);
                    $bem = '[Wedding Portal] ⚠ PLEASE CHECK — ' . $mismatchNote
                        . "\nCouple: " . weddingCoupleName((string)$req['bride_name'], (string)$req['groom_name']);
                    $pdo->prepare(
                        "INSERT INTO Dienste (Datum, Uhrzeit, Auswahl, Feast, Bemerkung, WithChoir, NoRehearsal, created_at, created_by)
                         VALUES (?, ?, ?, 'Wedding', ?, 0, 0, NOW(), 'wedding-portal')"
                    )->execute([$req['wedding_date'], $time, WEDDING_SERVICE_TYPE, $bem]);
                    $dienstId = (int)$pdo->lastInsertId();
                    $dienstCreated = true;
                    require_once __DIR__ . '/activity-log.php';
                    churchActivityLog($pdo, 'create', 'Dienste', $dienstId, [
                        'Datum' => $req['wedding_date'], 'Uhrzeit' => $time, 'Auswahl' => WEDDING_SERVICE_TYPE, 'Feast' => 'Wedding',
                        'Bemerkung' => $bem, 'WithChoir' => 0, 'NoRehearsal' => 0,
                    ], ['id' => null, 'email' => 'wedding-portal'], 'wedding-portal');
                }
            }

            // ── Transaktion: Request + Choices speichern ──
            $pdo->beginTransaction();
            try {
                $pdo->prepare(
                    "UPDATE WeddingRequests
                     SET DiensteID = ?, dienst_created = dienst_created OR ?, orchestra = ?, extra_musicians = ?, late_fee = ?,
                         notes = ?, status = 'submitted', submitted_at = NOW()
                     WHERE id = ?"
                )->execute([$dienstId, $dienstCreated ? 1 : 0, $orchestra, $extra !== '' ? $extra : null, $lateFee, $notes ?: null, $req['id']]);

                $pdo->prepare("DELETE FROM WeddingChoices WHERE request_id = ?")->execute([$req['id']]);
                $ins = $pdo->prepare(
                    "INSERT INTO WeddingChoices (request_id, slot, works_id, other_text) VALUES (?, ?, ?, ?)"
                );
                foreach ($clean as $slot => $c) {
                    $ins->execute([$req['id'], $slot, $c['worksId'], $c['other']]);
                }
                $pdo->commit();
            } catch (\Throwable $e) {
                $pdo->rollBack();
                throw $e;
            }

            // ── Auto-Übernahme in den Dienst (nur leere Slots, nie überschreiben) ──
            $st = $pdo->prepare("SELECT * FROM Dienste WHERE id = ? LIMIT 1");
            $st->execute([$dienstId]);
            $dienst = $st->fetch(PDO::FETCH_ASSOC) ?: [];
            $applied = [];
            $conflicts = [];
            $bemerkungAdd = [];
            $written = [];   // Spalte => Wert, ein Verlaufseintrag am Ende

            foreach ($clean as $slot => $c) {
                $label = WEDDING_SLOTS[$slot]['title'];
                if ($c['worksId'] !== null) {
                    $current = $dienst[$slot] ?? null;
                    $isEmpty = ($current === null || $current === '' || (string)$current === '0');
                    if ($isEmpty) {
                        // Spaltenname aus der WEDDING_SLOTS-Whitelist — kein User-Input.
                        $pdo->prepare("UPDATE Dienste SET `$slot` = ? WHERE id = ?")
                            ->execute([$c['worksId'], $dienstId]);
                        $applied[] = $slot;
                        $written[$slot] = $c['worksId'];
                    } elseif ((int)$current !== $c['worksId']) {
                        $conflicts[] = $slot;
                    }
                } else {
                    $bemerkungAdd[] = "$label: {$c['other']}";
                }
            }
            // Übersprungene optionale Slots mit Skip-Sentinel (Presentation of the
            // Flowers → -3 "no presentation") auch in den Dienst schreiben,
            // damit das Feld im Modal nicht leer wirkt.
            foreach (WEDDING_SLOTS as $slot => $def) {
                if (isset($clean[$slot]) || !isset($def['skipSentinel'])) continue;
                $current = $dienst[$slot] ?? null;
                if ($current === null || $current === '' || (string)$current === '0') {
                    $pdo->prepare("UPDATE Dienste SET `$slot` = ? WHERE id = ?")
                        ->execute([$def['skipSentinel'], $dienstId]);
                    $applied[] = $slot;
                    $written[$slot] = $def['skipSentinel'];
                } elseif ((int)$current !== $def['skipSentinel']) {
                    $conflicts[] = $slot;
                }
            }
            // Namen des Paares in die Notes (25.10.2026) — nur einmal, auch bei erneutem Absenden
            $coupleLine = 'Couple: ' . trim($req['bride_name'] . ' & ' . $req['groom_name'], ' &');
            if (!str_contains((string)($dienst['Bemerkung'] ?? ''), $coupleLine)) array_unshift($bemerkungAdd, $coupleLine);
            if ($orchestra) $bemerkungAdd[] = "Couple: $extraText.";
            if ($notes !== '') $bemerkungAdd[] = "Notes from couple: $notes";

            $updates = [];
            $params = [];
            if ($bemerkungAdd) {
                $prefix = trim((string)($dienst['Bemerkung'] ?? ''));
                $newBem = ($prefix !== '' ? $prefix . "\n" : '') . '[Portal] ' . implode("\n[Portal] ", $bemerkungAdd);
                $updates[] = 'Bemerkung = ?';
                $params[] = mb_substr($newBem, 0, 5000);
                $written['Bemerkung'] = end($params);
            }
            // Namen des Paares fürs Worship Aid (Dienste.Couple, 22.11.2026) — nur wenn noch leer
            if (array_key_exists('Couple', $dienst) && trim((string)($dienst['Couple'] ?? '')) === '') {
                $updates[] = 'Couple = ?';
                $params[] = weddingCoupleName($req['bride_name'], $req['groom_name']);
                $written['Couple'] = end($params);
            }
            if (empty($dienst['Email'])) {
                $updates[] = 'Email = ?';
                $params[] = $req['email'];
                $written['Email'] = $req['email'];
            }
            if ($updates) {
                $params[] = $dienstId;
                $pdo->prepare('UPDATE Dienste SET ' . implode(', ', $updates) . ' WHERE id = ?')->execute($params);
            }
            if ($written) {
                require_once __DIR__ . '/activity-log.php';
                churchActivityLog($pdo, 'update', 'Dienste', $dienstId, $written, ['id' => null, 'email' => 'wedding-portal'], 'wedding-portal');
            }

            // Live-Refresh für offene App-Tabs.
            require_once __DIR__ . '/ws-notify.php';
            wsNotify($dienstCreated ? 'create' : 'update', 'Dienste', $dienstId);

            // ── Benachrichtigungen ──
            $couple = trim($req['bride_name'] . ' & ' . $req['groom_name']);
            $dateNice = church_format_day((string)$req['wedding_date'], 'F j, Y');
            $timeNice = church_format_clock((string)$req['wedding_time']);

            $summaryLines = [];
            foreach ($clean as $slot => $c) {
                $label = WEDDING_SLOTS[$slot]['title'];
                if ($c['worksId'] !== null) {
                    $optLabel = '';
                    foreach ($options[$slot] ?? [] as $o) {
                        if ($o['worksId'] === $c['worksId']) { $optLabel = $o['label']; break; }
                    }
                    $summaryLines[] = "$label: $optLabel";
                } else {
                    $summaryLines[] = "$label (request): {$c['other']}";
                }
            }
            foreach (WEDDING_SLOTS as $slot => $def) {
                if (!$def["required"] && !isset($clean[$slot])) $summaryLines[] = "{$def["title"]}: — " . ($def["skipLabel"] ?? "skipped") . " —";
            }
            $summaryText = implode("\n", $summaryLines);

            $bellTitle = ($mismatchNote !== '' ? '⚠ PLEASE CHECK — ' : '') . ($isResubmit
                ? "Wedding portal: updated selection — $couple"
                : "Wedding portal: new submission — $couple");
            $bellBody = "$dateNice, $timeNice"
                . ($mismatchNote !== '' ? "\n⚠ NOT MATCHED to the parish calendar: $mismatchNote A separate service was created — please check and fix or delete it." : '')
                . ($conflicts ? "\n⚠ Conflicts (already set, NOT overwritten): " . implode(', ', $conflicts) : '')
                . ($orchestra ? "\n🎻 $extraText" : '')
                . "\n\n$summaryText";
            notifyAdmins($pdo, $bellTitle, $bellBody);

            require_once __DIR__ . '/mail-helper.php';
            $esc = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

            // Mail an den Music Director (Admins)
            $adminHtml = '<h2>' . $esc($bellTitle) . '</h2>'
                . '<p><b>' . $esc($couple) . '</b><br>' . $esc($dateNice) . ', ' . $esc($timeNice)
                . '<br>Email: ' . $esc($req['email'])
                . ($req['phone'] ? '<br>Phone: ' . $esc($req['phone']) : '') . '</p>'
                . ($mismatchNote !== '' ? '<div style="border:2px solid #b45309;padding:10px;margin:10px 0;color:#7c2d12"><b>⚠ Please check: not matched to the parish calendar.</b><br>' . $esc($mismatchNote)
                    . '<br>The portal created a separate service on this date with the selections. Please check the date and names with the couple, then fix that service (date, names) or move the music to the correct wedding and delete it.</div>' : '')
                . ($conflicts ? '<p style="color:#b45309"><b>⚠ Not overwritten (already set):</b> ' . $esc(implode(', ', $conflicts)) . '</p>' : '')
                . ($orchestra ? '<p>🎻 <b>' . $esc($extraText) . '</b></p>' : '')
                . '<pre style="font-family:inherit">' . $esc($summaryText) . '</pre>'
                . ($notes !== '' ? '<p><b>Notes:</b> ' . nl2br($esc($notes)) . '</p>' : '');
            $admins = adminEmails($pdo);
            if ($admins) sendChurchMail($admins, $bellTitle, $adminHtml, strip_tags($bellBody));

            // Bestätigungsmail ans Paar
            // Musiker-Gebühren stecken seit 25.10.2026 in der Kirchengebühr — in der Mail nur noch die Late Fee
            // Eigene Adresse aus der Konfiguration, nie aus dem Host-Header (der ist vom Client setzbar).
            $editUrl = rtrim((string)church_identity()['url'], '/') . '/wedding/?token=' . $token;

            $coupleHtml = '<h2>Your Wedding Music — ' . htmlspecialchars(church_identity()['name']) . '</h2>'
                . '<p>Dear ' . $esc($couple) . ',</p>'
                . '<p>Thank you! We received your music selections for your wedding on <b>'
                . $esc($dateNice) . ' at ' . $esc($timeNice) . '</b>:</p>'
                . '<pre style="font-family:inherit">' . $esc($summaryText) . '</pre>'
                . '<h3>Parish musicians</h3>'
                . '<p>Our parish cantor and organist/pianist are included in the church\'s one-time wedding fee.</p>'
                . ($lateFee
                    ? '<p><b>Late fee:</b> since the wedding is less than ' . $cfg['lateDays'] . ' days away, a late fee of $'
                        . $cfg['lateFee'] . ' each for the cantor and the organist/pianist applies. Please pay it by check or in cash — '
                        . 'hand it to the musicians before the wedding or drop it off at the parish office.</p>'
                    : '')
                . ($orchestra
                    ? '<p><b>Additional musicians:</b> ' . ($extra !== '' ? $esc($extra) . ' — ' : '')
                        . 'the Director of Music will get in touch with you and recommend musicians.</p>'
                    : '')
                . '<p><b>Review or change your selections</b> any time until '
                . ($unlocked ? $esc(church_format_day((string)$req['unlock_until'], 'F j, Y')) : $cfg['lockDays'] . ' days before the wedding') . ':<br>'
                . '<a href="' . $esc($editUrl) . '">' . $esc($editUrl) . '</a></p>'
                . (($dc = $cfg['directorContact'])
                    ? '<p><b>Questions?</b> Contact ' . $esc($dc['name'] ?? '')
                        . ($dc['title'] ?? '' ? ', ' . $esc($dc['title']) : '')
                        . ($dc['email'] ?? '' ? '<br>✉️ <a href="mailto:' . $esc($dc['email']) . '">' . $esc($dc['email']) . '</a>' : '')
                        . ($dc['phone'] ?? '' ? ' · 📞 ' . $esc($dc['phone']) : '')
                        . '</p>'
                    : '')
                . '<p>God bless,<br>' . htmlspecialchars(church_identity()['name']) . ' Music Ministry</p>';
            sendChurchMail([$req['email']], 'Your Wedding Music Selections — ' . church_identity()['name'], $coupleHtml);

            echo json_encode([
                'ok' => true,
                'applied' => $applied,
                'conflicts' => $conflicts,
                'serviceCreated' => $dienstCreated,
                'lateFee' => (bool)$lateFee,
            ]);
            break;
        }

        default:
            fail(400, 'Unknown action');
    }
} catch (\Throwable $e) {
    error_log('[wedding-portal] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
