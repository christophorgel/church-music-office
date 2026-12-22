<?php
/**
 * api/env-loader.php — Lädt zentrales .secrets/.env (außerhalb Web-Root).
 * KEIN Fallback auf church/.env — Secrets gehören nie in den Web-Root.
 */

if (!defined('CHURCH_ENV_LOADED')) {
    define('CHURCH_ENV_LOADED', true);

    // Moments are UTC in the database and in PHP, whatever php.ini says. The parish zone
    // (APP_TIMEZONE) comes in only through the church_* helpers below.
    date_default_timezone_set('UTC');

    // Secrets-Pfad: APP_SECRETS_PATH (ENV) hat Vorrang, sonst die Datei der Instanz:
    // <home>/.secrets-<App-Ordner>/.env — Geschwister des Webroots, innerhalb von Plesks open_basedir,
    // ausserhalb des Webroots. Jede Instanz (olqa.church-management.com, olqa-test.…) hat ihre eigene.
    // Fehlt sie, bricht die Instanz ab — nie still auf eine andere .env zurueckfallen, sonst schriebe sie
    // in eine fremde Datenbank. (Die Pfade der alten Vorgänger-Installationen sind
    // seit 18.10.2026 entfernt; OLQA ist nie die „Haupt-Instanz“ in httpdocs.)
    $appDirName = basename(dirname(__DIR__));                        // olqa.church-management.com | olqa-test.…
    $candidates = array_filter([
        getenv('APP_SECRETS_PATH') ?: null,
        __DIR__ . '/../../.secrets-' . $appDirName . '/.env',
    ]);
    $envFile = null;
    foreach ($candidates as $c) {
        if (file_exists($c)) { $envFile = $c; break; }
    }
    if (!$envFile) {
        http_response_code(500);
        die(json_encode(['error' => "Instance .env missing (.secrets-$appDirName/.env)"]));
    }

    foreach (file($envFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
        if (strpos($line, '#') === 0 || strpos($line, '=') === false) continue;
        [$key, $value] = explode('=', $line, 2);
        $_ENV[trim($key)] = trim($value);
    }

    // APP_*-Pfade (APP_SCORES_DIR, APP_UPLOADS_DIR, APP_URL …) auch als echte Umgebungsvariable —
    // die Pfad-Helfer unten lesen getenv(). So legt jede Instanz ihre Ablagen in ihrer .env fest.
    foreach ($_ENV as $k => $v) {
        if (strncmp($k, 'APP_', 4) === 0 && getenv($k) === false) putenv("$k=$v");
    }

    // Church-spezifische Aliasse: CHURCH_DB_* → DB_* nur wenn nicht schon gesetzt
    foreach (['DB_HOST','DB_NAME','DB_USER','DB_PASS'] as $k) {
        if (isset($_ENV["CHURCH_$k"])) {
            $_ENV[$k] = $_ENV["CHURCH_$k"];
        }
    }

    // Verzeichnis der gefundenen .env — dort liegen auch die Token-JSONs
    // (gdrive-token.json, gmail-token-cache.json). Portabel statt hart.
    define('APP_SECRETS_DIR', dirname($envFile));
}

/** Pfad zu einer Datei im Secrets-Verzeichnis (z.B. Google-Token-JSONs). */
function church_secret_path(string $filename): string {
    return (defined('APP_SECRETS_DIR') ? APP_SECRETS_DIR : '/var/www/vhosts/.secrets') . '/' . $filename;
}

/**
 * Beschreibbarer Secrets-Ordner DIESER Instanz: <home>/.secrets-<App-Ordner>.
 * (Die Haupt-.env von St. Ignatius liegt in .secrets/ und gehört root → dort kann die App
 * keine neue Datei anlegen; deshalb der instanzeigene Ordner, wie beim .env-Overlay.)
 * Hier landet, was Admins in den Settings speichern (KI-Key, Mail-Zugänge).
 * Nur für Tests auf der Kommandozeile: CHURCH_TEST_SECRETS_DIR (Umgebungsvariable) setzt einen
 * Wegwerf-Ordner. Bewusst ohne APP_-Präfix — die .env exportiert APP_*-Keys per putenv(), und
 * eine kopierte .env darf nie auf den Secrets-Ordner einer anderen Instanz zeigen.
 */
function church_instance_secrets_dir(): string {
    $override = PHP_SAPI === 'cli' ? getenv('CHURCH_TEST_SECRETS_DIR') : false;
    if ($override) return rtrim($override, '/');
    $app = basename(dirname(__DIR__));
    if ($app === 'httpdocs') $app = 'st-ignatius.church-management.com';
    return dirname(__DIR__, 2) . '/.secrets-' . $app;
}

/**
 * Scores-Wurzel (worksId-Baum lokaler Noten-Dateien). Config-überschreibbar via
 * APP_SCORES_DIR; Default = eine Ebene über dem App-Root (Geschwister von httpdocs).
 * Zentralisiert die früher pro Endpoint unterschiedlich tiefen ../../..-Ketten.
 * __DIR__ ist api/ → ../../uploads = <subscription-home>/uploads.
 */
function church_scores_dir(): string {
    $d = getenv('APP_SCORES_DIR') ?: (__DIR__ . '/../../uploads');
    return rtrim($d, '/');
}

/**
 * App-Uploads-Wurzel (occasion-files, temp-pdfs, profile-photos, service-scores,
 * warmups …). Config-überschreibbar via APP_UPLOADS_DIR; Default = httpdocs/uploads.
 */
function church_uploads_dir(): string {
    $d = getenv('APP_UPLOADS_DIR') ?: (__DIR__ . '/../uploads');
    return rtrim($d, '/');
}

/**
 * Passt der Inhalt einer hochgeladenen Datei zu ihrer Endung? (Sicherheitsaudit H-2, 18.10.2026)
 * Die Endung prueft der Aufrufer gegen seine eigene Whitelist; hier zaehlt, was finfo im Inhalt sieht.
 * Bekannte Endung: der erkannte MIME-Typ muss zur Endung passen. Unbekannte Endung: alles ausser
 * Inhalten, die ein Browser als Seite oder Skript ausfuehren wuerde (HTML, XHTML, SVG, XML, PHP, JS).
 */
function church_upload_content_matches(string $tmpPath, string $ext): bool {
    static $types = [
        'pdf'  => ['application/pdf'],
        'png'  => ['image/png'], 'jpg' => ['image/jpeg'], 'jpeg' => ['image/jpeg'], 'gif' => ['image/gif'], 'webp' => ['image/webp'],
        'heic' => ['image/heic', 'image/heif'],
        'txt'  => ['text/plain'], 'md' => ['text/plain', 'text/markdown'], 'csv' => ['text/plain', 'text/csv', 'application/csv'],
        'rtf'  => ['application/rtf', 'text/rtf', 'text/plain'],
        'doc'  => ['application/msword', 'application/CDFV2', 'application/x-ole-storage'],
        'docx' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
        'xls'  => ['application/vnd.ms-excel', 'application/CDFV2', 'application/x-ole-storage'],
        'xlsx' => ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'],
        'ppt'  => ['application/vnd.ms-powerpoint', 'application/CDFV2', 'application/x-ole-storage'],
        'pptx' => ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip', 'application/octet-stream'],
        'zip'  => ['application/zip'],
        'mp3'  => ['audio/mpeg', 'application/octet-stream'], 'm4a' => ['audio/mp4', 'audio/x-m4a', 'video/mp4'], 'wav' => ['audio/x-wav', 'audio/wav'],
        'mid'  => ['audio/midi', 'audio/x-midi'], 'midi' => ['audio/midi', 'audio/x-midi'],
        'mxl'  => ['application/zip', 'application/vnd.recordare.musicxml'],
        'musicxml' => ['text/xml', 'application/xml'], 'xml' => ['text/xml', 'application/xml'],
    ];
    static $never = ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/x-php', 'text/x-php',
                     'application/javascript', 'text/javascript', 'application/x-httpd-php'];
    if (!is_file($tmpPath)) return false;
    $detected = strtolower((string)((new finfo(FILEINFO_MIME_TYPE))->file($tmpPath) ?: ''));
    $ext = strtolower(ltrim($ext, '.'));
    if (isset($types[$ext])) return in_array($detected, $types[$ext], true);
    return $detected !== '' && !in_array($detected, $never, true);
}

/**
 * Kirche der Instanz fuer Texte im Code (Mails, KI-Prompts, Kalender, oeffentliche Seiten).
 * Aus der .env der Instanz; ohne Eintrag gilt St. Ignatius (httpdocs).
 *   name  = APP_NAME            „St. Ignatius Martyr"
 *   full  = APP_CHURCH_FULL     „St. Ignatius Martyr Catholic Church"
 *   short = APP_CHURCH_SHORT    „St. Ignatius" (Fliesstext, Dateinamen)
 *   city  = APP_CHURCH_CITY     „Austin, TX"
 *   address = APP_CHURCH_ADDRESS  Adresszeile der Wedding-Seite (leer = ausblenden)
 *   url   = APP_URL             Adresse der App (Links in Mails, auch aus Cronjobs ohne HTTP_HOST)
 *   tz    = APP_TIMEZONE        Zeitzone der Pfarrei („America/Chicago"; OLQA: America/Los_Angeles)
 */
/**
 * Testumgebung (olqa-test…, APP_ENV=test in der Instanz-.env, seit 30.09.2026): gleiche Datenbank wie Live,
 * aber Mails nur an TEST_MAIL_TO (mail-helper.php).
 */
function church_is_test(): bool {
    return ($_ENV['APP_ENV'] ?? getenv('APP_ENV') ?: '') === 'test';
}

function church_identity(): array {
    $ignatius = !isset($_ENV['APP_NAME']);
    $name = $_ENV['APP_NAME'] ?? 'St. Ignatius Martyr';
    // A typo here must not take sign-in down with it (church_today() feeds the daily token).
    static $zones = [];   // raw value → checked zone
    $rawTz = (string)($_ENV['APP_TIMEZONE'] ?? 'America/Chicago');
    if (!isset($zones[$rawTz])) {
        // St. Ignatius may leave it out; another parish without it would run on Chicago's days unnoticed
        if (!isset($_ENV['APP_TIMEZONE']) && !$ignatius) error_log('APP_TIMEZONE is not set, using America/Chicago');
        $tz = trim($rawTz, " \t\"'");
        if ($tz === '' || !in_array($tz, DateTimeZone::listIdentifiers(DateTimeZone::ALL_WITH_BC), true)) {
            error_log('APP_TIMEZONE is not a known time zone ("' . $tz . '"), using America/Chicago');
            $tz = 'America/Chicago';
        }
        $zones[$rawTz] = $tz;
    }
    $tz = $zones[$rawTz];
    return [
        'name'    => $name,
        'full'    => $_ENV['APP_CHURCH_FULL']  ?? ($name . ' Catholic Church'),
        'short'   => $_ENV['APP_CHURCH_SHORT'] ?? ($ignatius ? 'St. Ignatius' : $name),
        'city'    => $_ENV['APP_CHURCH_CITY']  ?? ($ignatius ? 'Austin, TX' : ''),
        'tz'      => $tz,
        'url'     => rtrim($_ENV['APP_URL'] ?? 'https://st-ignatius.church-management.com', '/'),
        'address' => $_ENV['APP_CHURCH_ADDRESS'] ?? ($ignatius ? '2309 Euclid Ave, Austin, TX 78704 · 512.442.3602 · st-ignatius.org' : ''),
    ];
}

/**
 * Today's calendar day in the parish time zone ('Y-m-d'). The server clock is UTC, so date('Y-m-d')
 * and CURDATE() turn to tomorrow in the early evening, parish time. $offset shifts the day,
 * e.g. '-30 days'. $now is for tests: the moment to take as "now".
 */
function church_today(string $offset = 'now', ?DateTimeInterface $now = null): string {
    $local = church_now($now);
    return ($offset === 'now' ? $local : $local->modify($offset))->format('Y-m-d');
}

/** The parish time zone (APP_TIMEZONE, checked by church_identity()). */
function church_tz(): DateTimeZone {
    return new DateTimeZone(church_identity()['tz']);
}

/** A moment (now by default) on the parish wall clock. $now is for tests. */
function church_now(?DateTimeInterface $now = null): DateTimeImmutable {
    return DateTimeImmutable::createFromInterface($now ?? new DateTimeImmutable('now'))->setTimezone(church_tz());
}

/** This month in the parish, 'Y-m'. */
function church_month(?DateTimeInterface $now = null): string {
    return church_now($now)->format('Y-m');
}

/**
 * A calendar day ('Y-m-d', a longer value is cut) as midnight UTC, the frame for day arithmetic
 * and for printing a day: a day has no zone, and UTC has no DST to skip or repeat an hour. null
 * when it is not a real day (no 2026-02-31).
 */
function church_parse_day(?string $day): ?DateTimeImmutable {
    $day = substr(trim((string)$day), 0, 10);
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $day, $d) || !checkdate((int)$d[2], (int)$d[3], (int)$d[1])) return null;
    return new DateTimeImmutable($day . ' 00:00:00', new DateTimeZone('UTC'));
}

/** A calendar day in a date() format ('l, F j, Y' → 'Sunday, October 18, 2026'). '' when it is not a day. */
function church_format_day(?string $day, string $format): string {
    $d = church_parse_day($day);
    return $d ? $d->format($format) : '';
}

/**
 * A calendar day moved by a modify() phrase ('+2 days', '-6 months', 'last day of previous
 * month'), 'Y-m-d'. '' when it is not a day.
 */
function church_day_modify(?string $day, string $modify): string {
    $d = church_parse_day($day);
    return $d ? $d->modify($modify)->format('Y-m-d') : '';
}

/**
 * A moment as PHP stores it: 'Y-m-d H:i:s' in UTC. Every DATETIME that PHP writes goes through this.
 * OLQA: NOW()/CURRENT_TIMESTAMP in SQL are NOT UTC but the database clock (church_db_timezone(),
 * Europe/Berlin; the database is shared with live, so its session zone stays SYSTEM) — compare such
 * columns with church_db_stamp() / church_day_bounds_db().
 */
function church_utc_stamp(?DateTimeInterface $at = null): string {
    return DateTimeImmutable::createFromInterface($at ?? new DateTimeImmutable('now'))
        ->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
}

/**
 * A stored moment ('Y-m-d H:i:s', ISO or epoch seconds) as a DateTimeImmutable, or null. A string
 * without offset is read in $zone: UTC (what PHP writes) by default; OLQA columns filled by SQL NOW()
 * pass church_db_timezone().
 */
function church_parse_instant(string|int|null $utc, string $zone = 'UTC'): ?DateTimeImmutable {
    if ($utc === null || $utc === '') return null;
    try {
        if (is_int($utc) || ctype_digit((string)$utc)) return (new DateTimeImmutable('@' . (int)$utc));
        return new DateTimeImmutable((string)$utc, new DateTimeZone($zone));   // an offset in the string wins
    } catch (Exception) {
        return null;
    }
}

/** A stored moment (see church_parse_instant) on the parish wall clock, in a date() format. '' when there is none. */
function church_format_instant(string|int|null $utc, string $format, string $zone = 'UTC'): string {
    $at = church_parse_instant($utc, $zone);
    return $at ? church_now($at)->format($format) : '';
}

/** The parish day ('Y-m-d') a stored moment falls on. '' when there is none. */
function church_instant_day(string|int|null $utc, string $zone = 'UTC'): string {
    return church_format_instant($utc, 'Y-m-d', $zone);
}

/** A stored moment with its offset, for anyone reading it as text (the assistant, logs). */
function church_instant_iso(string|int|null $utc, string $zone = 'UTC'): string {
    return church_format_instant($utc, 'Y-m-d\TH:i:sP', $zone);
}

/**
 * Parish days $from … $to (both included) as UTC moments [start, end): for comparing with a
 * UTC column, `col >= start AND col < end`.
 * @return array{0:string,1:string}
 */
function church_day_bounds_utc(string $from, ?string $to = null): array {
    $tz = church_tz();
    $start = new DateTimeImmutable(substr($from, 0, 10) . ' 00:00:00', $tz);
    $end = (new DateTimeImmutable(substr($to ?? $from, 0, 10) . ' 00:00:00', $tz))->modify('+1 day');
    return [church_utc_stamp($start), church_utc_stamp($end)];
}

/** A parish month ('Y-m') as UTC moments [start, end). */
function church_month_bounds_utc(string $ym): array {
    $first = substr($ym, 0, 7) . '-01';
    $last = (new DateTimeImmutable($first))->format('Y-m-t');
    return church_day_bounds_utc($first, $last);
}

/**
 * The moment a day and a time of day happen in the parish. A time the spring change skips moves
 * forward (2:30 → 3:30 CDT); one the fall change repeats is the first (1:30 CDT) in US zones. The
 * browser's eventInstant() (src/core/parish-time.js) does the same there
 * (scripts/tests/fixtures/event-instants.json).
 */
function church_event_instant(string $day, string $time = '00:00'): DateTimeImmutable {
    return new DateTimeImmutable(substr($day, 0, 10) . ' ' . (substr($time, 0, 5) ?: '00:00'), church_tz());
}

/**
 * OLQA: a time of day ('H:i' or 'H:i:s') in a date() format ('g:i A' → '7:30 PM'). A time of day
 * has no zone. '' when it is no time.
 */
function church_format_clock(?string $time, string $format = 'g:i A'): string {
    if (!preg_match('/^(\d{1,2}):(\d{2})/', trim((string)$time), $m) || (int)$m[1] > 23 || (int)$m[2] > 59) return '';
    return (new DateTimeImmutable(sprintf('2000-01-01 %02d:%02d:00', (int)$m[1], (int)$m[2]), new DateTimeZone('UTC')))->format($format);
}

/**
 * OLQA: a parish wall-clock time as stored ('Y-m-d H:i[:s]', e.g. AuditionAt, arNow()/schNow()) in a
 * date() format. It is not a moment, so no zone is involved. '' when it is none.
 */
function church_format_wall(?string $wall, string $format): string {
    $w = trim((string)$wall);
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/', $w, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return '';
    return (new DateTimeImmutable(sprintf('%s-%s-%s %02d:%02d:%02d', $m[1], $m[2], $m[3], (int)($m[4] ?? 0), (int)($m[5] ?? 0), (int)($m[6] ?? 0)), new DateTimeZone('UTC')))->format($format);
}

/** Now on the parish clock with its offset, for log lines: '2026-10-16T20:15:03-05:00'. */
function church_log_stamp(?DateTimeInterface $now = null): string {
    return church_now($now)->format('Y-m-d\TH:i:sP');
}

/** Now on the parish clock for file names: '20261016-201503'. */
function church_file_stamp(?DateTimeInterface $now = null): string {
    return church_now($now)->format('Ymd-His');
}

/**
 * For a cron job that runs every hour: is it, in the parish, the given weekday (0 = Sunday, null =
 * every day) at or after the hour? So a job set for Sunday 8 pm stays there through DST, and a run
 * missed at 8 pm is caught up that evening. The job keeps its own "already done today" marker.
 */
function church_cron_due(?int $weekday, int $hour, ?DateTimeInterface $now = null): bool {
    $local = church_now($now);
    return (int)$local->format('G') >= $hour && ($weekday === null || (int)$local->format('w') === $weekday);
}

/**
 * Is the calendar day $date ('Y-m-d', a longer value is cut) over in the parish? Links that are
 * good "through" a day use this. Anything that is not a date counts as over.
 */
function church_day_has_passed(string $date, ?DateTimeInterface $now = null): bool {
    $day = substr($date, 0, 10);
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $day)) return true;
    return $day < church_today('now', $now);
}

/**
 * Zeitzone der DB-Uhr (OLQA): MariaDB läuft mit time_zone=SYSTEM, NOW()/CURRENT_TIMESTAMP schreiben also
 * Serverzeit (Europe/Berlin), PHP date() dagegen UTC. Die Anzeige (parseInstant in src/core/utils.js)
 * braucht die Quelle je Spalte. APP_DB_TIMEZONE in der Instanz-.env überschreibt die Erkennung.
 */
function church_db_timezone(): string {
    static $tz = null;
    if ($tz !== null) return $tz;
    $tz = trim((string)($_ENV['APP_DB_TIMEZONE'] ?? ''), " \t\"'");
    if ($tz === '') {
        $link = @readlink('/etc/localtime');
        if (is_string($link) && preg_match('#zoneinfo/(.+)$#', $link, $m)) $tz = $m[1];
    }
    if (!in_array($tz, DateTimeZone::listIdentifiers(DateTimeZone::ALL_WITH_BC), true)) $tz = 'UTC';
    return $tz;
}

/**
 * OLQA: a moment as NOW()/CURRENT_TIMESTAMP store it — 'Y-m-d H:i:s' on the database clock
 * (church_db_timezone(), Europe/Berlin). For comparing with columns that SQL fills with NOW().
 */
function church_db_stamp(?DateTimeInterface $at = null): string {
    return DateTimeImmutable::createFromInterface($at ?? new DateTimeImmutable('now'))
        ->setTimezone(new DateTimeZone(church_db_timezone()))->format('Y-m-d H:i:s');
}

/**
 * OLQA: parish days $from … $to as [start, end) on the database clock, for columns that SQL fills
 * with NOW() (church_day_bounds_utc() is for the ones PHP writes in UTC).
 * @return array{0:string,1:string}
 */
function church_day_bounds_db(string $from, ?string $to = null): array {
    $tz = church_tz();
    $start = new DateTimeImmutable(substr($from, 0, 10) . ' 00:00:00', $tz);
    $end = (new DateTimeImmutable(substr($to ?? $from, 0, 10) . ' 00:00:00', $tz))->modify('+1 day');
    return [church_db_stamp($start), church_db_stamp($end)];
}

/**
 * Has a link's stored expiry passed (Benutzer.ResetTokenExpires)? A moment ('Y-m-d H:i:s', UTC:
 * the app's password reset) is good until that moment, a day ('Y-m-d': invitations, the web reset)
 * through its end in the parish. Anything else, empty included, counts as passed.
 */
function church_link_expired(string $expiresAt, ?DateTimeInterface $now = null): bool {
    $expiresAt = trim($expiresAt);
    if (strlen($expiresAt) <= 10) {
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $expiresAt, $d) || !checkdate((int)$d[2], (int)$d[3], (int)$d[1])) return true;
        return church_day_has_passed($expiresAt, $now);
    }
    // Only a real moment: no 2026-02-31, no 24:00, nothing PHP would roll over
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/', $expiresAt, $d)
        || !checkdate((int)$d[2], (int)$d[3], (int)$d[1])) return true;
    $at = church_parse_instant($expiresAt);
    return $at === null || $at <= ($now ?? new DateTimeImmutable('now'));
}

/**
 * Shortest password an account may have. The one place this number is set: the reset page, the
 * profile dialog and api/password-reset.php all read it from here.
 */
const PASSWORD_MIN_LENGTH = 8;

/** „St. Ignatius (Austin, TX)" — Kirche mit Ort fuer KI-Prompts. */
function church_label(): string {
    $c = church_identity();
    return $c['short'] . ($c['city'] !== '' ? ' (' . $c['city'] . ')' : '');
}
