<?php
/**
 * api/ai-tools.php — Read-Only Tool-Definitionen für Claude Tool-Use.
 *
 * Stellt der KI gezielte DB-Lookups zur Verfügung, ohne ihr beliebigen
 * SQL-Zugriff zu geben. Jedes Tool ist eine kleine, gut dokumentierte
 * Funktion mit klar begrenztem Scope.
 */

require_once __DIR__ . '/env-loader.php';   // church_today() / church_event_instant() in the tool texts
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/table-acl.php';

class AiTools {
    /**
     * Gives the ClaudeService that writes the AI overview of a service: fn(): ClaudeService. Null
     * means a real one. Tests put a stand-in here, so they make no AI call.
     */
    public static $claudeFactory = null;

    /** After this many seconds of a request no overview is started anymore (see rewriteOverview). */
    const OVERVIEW_DEADLINE_SECONDS = 60;


    /** count_records: erlaubte Tabellen und Operatoren. Sichtbare Spalten/Zeilen wie im db-proxy (table-acl.php). */
    private const COUNT_TABLES = ['Dienste', 'Benutzer', 'Composer', 'Works', 'BudgetItems', 'Absences'];
    private const COUNT_OPS = ['=', '!=', '<', '<=', '>', '>=', 'like', 'is_null', 'is_not_null'];
    private const COUNT_MAX_FILTERS = 5;

    /** Liefert die Tool-Definitions für die Claude API (JSONSchema). */
    public static function getReadOnlyTools(): array {
        return [
            [
                'name' => 'list_services',
                'description' => 'List church services in a date range. Returns date, time, type, feast, cantor, main hymns, the readings the service has (first_reading, psalm, second_reading, gospel) and gospel_verse, the Gospel verse of its own (null when it uses the verse of the day from the liturgical calendar).',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'from'  => ['type' => 'string', 'description' => 'ISO date YYYY-MM-DD (inclusive)'],
                        'to'    => ['type' => 'string', 'description' => 'ISO date YYYY-MM-DD (inclusive)'],
                        'limit' => ['type' => 'integer', 'description' => 'Max results, default 20', 'default' => 20],
                    ],
                    'required' => ['from', 'to'],
                ],
            ],
            [
                'name' => 'get_user',
                'description' => 'Get details about a choir member by name (Vorname/Nachname/Email). LastSeen is when they last had the app open (null = never).',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query' => ['type' => 'string', 'description' => 'Name fragment to search for'],
                    ],
                    'required' => ['query'],
                ],
            ],
            [
                'name' => 'list_users_online',
                'description' => 'List currently active/online choir members and their voice parts.',
                'input_schema' => ['type' => 'object', 'properties' => new stdClass()],
            ],
            [
                'name' => 'search_works',
                'description' => 'Search the music library (Works) by title, composer, or category. Returns up to 25 matches.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query' => ['type' => 'string', 'description' => 'Title or composer fragment'],
                        'category' => ['type' => 'string', 'description' => 'Optional category filter (hymntune/psalm/alleluia/liturgy/choir/organ/other)'],
                    ],
                    'required' => ['query'],
                ],
            ],
            [
                'name' => 'get_app_config',
                'description' => 'Read a configuration value from AppConfig (e.g. church_name, season, etc.)',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'key' => ['type' => 'string', 'description' => 'AppConfig key'],
                    ],
                    'required' => ['key'],
                ],
            ],
            [
                'name' => 'count_records',
                'description' => 'Count rows in a table, optionally filtered. Allowed tables: ' . implode(', ', self::COUNT_TABLES) . ' (BudgetItems only for users with Budget or Admin permission). Filters are ANDed; use literal values (dates as YYYY-MM-DD, today is in the system prompt). Day columns (Datum and the like) hold parish days; timestamp columns (LastSeen, created_at, modified_at) hold the database clock (' . church_db_timezone() . '), so today in the parish starts there at ' . church_event_instant(church_today())->setTimezone(new DateTimeZone(church_db_timezone()))->format('H:i') . '.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'table'   => ['type' => 'string', 'enum' => self::COUNT_TABLES],
                        'filters' => [
                            'type' => 'array',
                            'maxItems' => self::COUNT_MAX_FILTERS,
                            'description' => 'Optional, e.g. [{"column":"Status","op":"=","value":"pending"}] or [{"column":"Datum","op":">=","value":"2026-09-01"}]',
                            'items' => [
                                'type' => 'object',
                                'properties' => [
                                    'column' => ['type' => 'string', 'description' => 'Exact column name of the table'],
                                    'op'     => ['type' => 'string', 'enum' => self::COUNT_OPS],
                                    'value'  => ['type' => 'string', 'description' => 'Compared value; not used for is_null / is_not_null'],
                                ],
                                'required' => ['column', 'op'],
                            ],
                        ],
                    ],
                    'required' => ['table'],
                ],
            ],
            [
                'name' => 'service_history_for_work',
                'description' => 'When was a specific Work last used in services? Returns the 10 most recent dates.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'work_id' => ['type' => 'integer'],
                    ],
                    'required' => ['work_id'],
                ],
            ],
            [
                'name' => 'get_choir_suggestions',
                'description' => 'Curated choir-piece suggestions for a Sunday/feast, sourced from the parish music director\'s collection (the Ademar repertoire). Each result includes a short reason why the piece fits that Sunday\'s readings. Pass EITHER occasion_key (e.g. "ORDINARY/17") OR feast (e.g. "17th Sunday in Ordinary Time") OR date (YYYY-MM-DD of an existing service). Use this BEFORE generic suggestions when planning choir music — these are hand-picked for the readings.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'occasion_key' => ['type' => 'string', 'description' => 'Canonical key, e.g. "ORDINARY/17"'],
                        'feast'        => ['type' => 'string', 'description' => 'Feast text, e.g. "17th Sunday in Ordinary Time"'],
                        'date'         => ['type' => 'string', 'description' => 'YYYY-MM-DD of an existing service (its feast is resolved)'],
                        'cycle'        => ['type' => 'string', 'description' => 'Lectionary year A/B/C (optional; NULL-tagged pieces always match)'],
                    ],
                ],
            ],
            [
                'name' => 'search_archive',
                'description' => 'Rich search across the parish music archive (Works joined with Composer, Category, Tunes, Hymnals, liturgical uses and curated occasions). Use this FIRST when suggesting music — it shows what the parish actually owns and where it is filed. All parameters are optional filters (AND-combined); pass at least one. Returns compact rows: id, title, composer, category, tune, jahreskreis, difficulty, voicing, hymnal + number, archive location, liturgical uses, occasion keys.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query'          => ['type' => 'string', 'description' => 'Title or composer fragment'],
                        'category'       => ['type' => 'string', 'description' => 'Category name fragment, e.g. Choir, Organ, Psalm, HymnTune, Alleluia'],
                        'liturgical_use' => ['type' => 'string', 'description' => 'Liturgical use label fragment, e.g. Advent, Wedding, Funeral, Communion, Easter'],
                        'jahreskreis'    => ['type' => 'string', 'description' => 'Lectionary cycle A, B or C (matches works tagged with that cycle or A/B/C)'],
                        'occasion_key'   => ['type' => 'string', 'description' => 'Canonical occasion key, e.g. "ORDINARY/17", "ADVENT/01"'],
                        'tune'           => ['type' => 'string', 'description' => 'Hymn tune name fragment, e.g. HYFRYDOL'],
                        'difficulty'     => ['type' => 'string', 'description' => 'Easy / Medium / Hard'],
                        'voicing'        => ['type' => 'string', 'description' => 'Voicing fragment, e.g. SATB, SAB, Unison'],
                        'limit'          => ['type' => 'integer', 'description' => 'Max results 1-50, default 25', 'default' => 25],
                    ],
                ],
            ],
            [
                'name' => 'search_tunes',
                'description' => 'Find hymn tunes by name and see which works/hymnals use them. Useful for tune/meter questions ("which of our hymns use HYFRYDOL?"). Returns tune name, number of works, and the works with hymnal + number.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query' => ['type' => 'string', 'description' => 'Tune name fragment, e.g. "ADESTE" or "HYFRYDOL"'],
                        'limit' => ['type' => 'integer', 'description' => 'Max tunes 1-25, default 10', 'default' => 10],
                    ],
                    'required' => ['query'],
                ],
            ],
            [
                'name' => 'get_liturgical_context',
                'description' => 'Resolve the liturgical context for a calendar date from the parish LiturgicalCalendar: feast(s), rank, color, season, lectionary cycle (A/B/C + weekday cycle I/II) and the readings for that cycle. Also lists any services scheduled on that date. Use this when planning music for a specific date. A Mass (Auswahl 1) on a Saturday from 15:00 is the vigil of the Sunday and has the Sunday\'s readings: pass the date of the following Sunday for it (not on Holy Saturday).',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'date' => ['type' => 'string', 'description' => 'ISO date YYYY-MM-DD'],
                    ],
                    'required' => ['date'],
                ],
            ],
            [
                'name' => 'web_search',
                'description' => 'Search the public web (Brave Search if configured, else DuckDuckGo). Use this to look up external info like alternative hymn tunes, composer biographies, liturgical context, lectionary readings etc. Returns up to 8 results with title, url and snippet. Prefer this over guessing.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query' => ['type' => 'string', 'description' => 'Search query. Be specific (e.g. "alternative hymn tunes for The King of Love My Shepherd Is site:hymnary.org").'],
                        'limit' => ['type' => 'integer', 'description' => 'Max results 1-8, default 6', 'default' => 6],
                    ],
                    'required' => ['query'],
                ],
            ],
            [
                'name' => 'fetch_url',
                'description' => 'Fetch a public URL and return its main readable text (HTML stripped, max ~8000 chars). Use to read a specific page found via web_search, e.g. a Hymnary.org entry. Do not use for binary files. Only public HTTP(S) URLs.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'url' => ['type' => 'string', 'description' => 'Absolute http(s) URL'],
                    ],
                    'required' => ['url'],
                ],
            ],
            [
                'name' => 'search_help',
                'description' => 'Search the user manual of THIS app (how to do something in the app, what a screen, button or setting does, sign-in, access). Returns matching manual pages with title, summary, slug and link. The notes this church added to pages are searched too. Use it before answering any question about how the app works, then read the best match with get_help_page.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'query' => ['type' => 'string', 'description' => 'What the user wants to do or the words on the screen, in English, e.g. "reset password" or "Forgot password"'],
                        'limit' => ['type' => 'integer', 'description' => 'Max results 1-10, default 5', 'default' => 5],
                    ],
                    'required' => ['query'],
                ],
            ],
            [
                'name' => 'get_help_page',
                'description' => 'Read one page of the user manual of this app as Markdown. Pass the slug from search_help, or pass screen to get the help page for a screen of the app. Returns title, summary, link, who the page is written for, the text, and church_note when this church added a note to the page (how things are done here: it outranks the general text). Links in the text to other pages read /help/?p=<slug>: pass that slug to read them. The manual home and a section also return pages, the list of what they contain.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'slug'   => ['type' => 'string', 'description' => 'Page slug from search_help, e.g. "getting-started/sign-in". Empty string is the manual home.'],
                        'screen' => ['type' => 'string', 'description' => 'Instead of slug: a screen of the app, e.g. "Services", "Settings/users" or "dialog:mass". Falls back to a general page when the screen has none.'],
                    ],
                ],
            ],
            [
                'name' => 'update_service_readings',
                'description' => 'Write or replace the lectionary readings for a single service row in the Dienste table. ALWAYS use ENGLISH citations (e.g. "Acts 2:14, 22-33", "Ps 16:1-2, 5, 7-8, 9-10, 11", "1 Pt 1:17-21", "Lk 24:13-35") — never German abbreviations like "Apg" or "Joh". Identify the service either by service_id, or by date (YYYY-MM-DD) plus optional time (HH:MM) if multiple services share that date. Only the fields you pass are written; omit a field to leave it untouched. Pass an empty string to clear a field (e.g. second_reading on weekdays). When a reading changes, the AI overview of the service is written again for the new readings (result field "overview": "rewritten", or "removed" when that was not possible). To put a service back to the readings of the day, look them up with get_liturgical_context, write all four and pass gospel_verse "". A Mass (Auswahl 1) on a Saturday from 15:00 is the vigil of the Sunday: look up the following Sunday for it (not on Holy Saturday). Requires admin permission.',
                'input_schema' => [
                    'type' => 'object',
                    'properties' => [
                        'service_id'     => ['type' => 'integer', 'description' => 'Optional Dienste.id'],
                        'date'           => ['type' => 'string', 'description' => 'YYYY-MM-DD if no service_id is given'],
                        'time'           => ['type' => 'string', 'description' => 'Optional HH:MM to disambiguate when multiple services share the date'],
                        'first_reading'  => ['type' => 'string', 'description' => 'First Reading citation in English (writes Dienste."Lesung 1")'],
                        'psalm'          => ['type' => 'string', 'description' => 'Responsorial Psalm citation in English (writes Dienste.Psalm)'],
                        'second_reading' => ['type' => 'string', 'description' => 'Second Reading citation in English (writes Dienste."Lesung 2"). Use "" on weekdays.'],
                        'gospel'         => ['type' => 'string', 'description' => 'Gospel citation in English (writes Dienste.Evangelium)'],
                        'gospel_verse'   => ['type' => 'string', 'description' => 'Gospel verse (the text sung with the Gospel acclamation) of THIS service only (writes Dienste."Gospel Verse"). Only for a service with readings of its own, e.g. a votive Mass: a service with the readings of the day uses the verse of the day from the liturgical calendar, which this tool does not change. Use "" to remove the service\'s own verse, so it uses the verse of the day again.'],
                    ],
                ],
            ],
        ];
    }

    /**
     * Führt einen Tool-Aufruf aus und gibt das Ergebnis zurück.
     *
     * @param array $userCtx  User-Kontext (id, email, permissions, ...) — explizit
     *                        durchgereicht, damit der Endpoint die Session VOR dem
     *                        langen Claude-Call schließen kann (session_write_close).
     *                        Fallback auf $_SESSION['user'] für Alt-Aufrufer.
     */
    public static function execute(string $name, array $input, array $userCtx = []) {
        try {
            switch ($name) {
                case 'list_services':       return self::listServices($input);
                case 'get_user':            return self::getUser($input, $userCtx ?: ($_SESSION['user'] ?? []));
                case 'list_users_online':   return self::listUsersOnline();
                case 'search_works':        return self::searchWorks($input);
                case 'search_archive':      return self::searchArchive($input);
                case 'search_tunes':        return self::searchTunes($input);
                case 'get_liturgical_context': return self::getLiturgicalContext($input);
                case 'get_app_config':      return self::getAppConfig($input, $userCtx ?: ($_SESSION['user'] ?? []));
                case 'count_records':       return self::countRecords($input, $userCtx ?: ($_SESSION['user'] ?? []));
                case 'service_history_for_work': return self::serviceHistoryForWork($input);
                case 'get_choir_suggestions': return self::getChoirSuggestions($input);
                case 'web_search':          return self::webSearch($input);
                case 'fetch_url':           return self::fetchUrl($input);
                case 'search_help':         return self::searchHelp($input);
                case 'get_help_page':       return self::getHelpPage($input);
                case 'update_service_readings': return self::updateServiceReadings($input, $userCtx ?: ($_SESSION['user'] ?? []));
            }
            return ['error' => "Unknown tool: $name"];
        } catch (\Throwable $e) {
            return ['error' => $e->getMessage()];
        }
    }

    // ─────────── Implementierungen ───────────

    /** Longest manual text handed to the model in one answer. */
    private const HELP_PAGE_MAX_CHARS = 12000;

    /** search_help: pages of the user manual (api/help-lib.php) that match a question. */
    private static function searchHelp(array $i): array {
        require_once __DIR__ . '/help-notes-lib.php';
        $query = trim((string)($i['query'] ?? ''));
        if ($query === '') return ['error' => 'query required'];
        $limit = max(1, min(10, (int)($i['limit'] ?? 5)));
        // What this church added to a page is searched with the page.
        $pages = helpPages();
        $results = helpSearch($pages, $query, $limit, null, helpNoteTexts(helpNotesDb(), $pages));
        return ['count' => count($results), 'results' => $results];
    }

    /** get_help_page: one page of the user manual, by slug or as the help for a screen. */
    private static function getHelpPage(array $i): array {
        require_once __DIR__ . '/help-live.php';
        $pages = helpPages();
        $note = null;
        $standIn = false;   // the general page, standing in for a screen nobody wrote about
        if (is_string($i['screen'] ?? null) && trim($i['screen']) !== '') {
            $found = helpPageForContext($pages, $i['screen']);
            if (!$found) return ['error' => 'The manual has no page for this screen.'];
            $page = $found['page'];
            if (!$found['exact']) $note = 'There is no page written for this screen. This is the closest general page.';
            $standIn = !$found['exact'] && $found['matched'] === HELP_CONTEXT_ANY;
        } else {
            // Also the slug as a link in a page carries it: /help/?p=<slug>#<heading>.
            $slug = $i['slug'] ?? '';
            if (is_string($slug) && $slug !== '') {
                $named = trim((string)preg_replace('~^/help/(\?p=)?|#.*$~', '', trim($slug)), '/');
                // Nothing left of something that was not the home's own address: no page, not the home.
                $slug = $named === '' && !preg_match('~^/help/?(#.*)?$~', trim($slug)) ? null : $named;
            }
            $page = is_string($slug) ? helpFindPage($pages, $slug) : null;
            if (!$page) return ['error' => 'No manual page with this slug. Use search_help to find one.'];
        }
        // Names of this church, its settings and its lists are filled in, as a reader sees them.
        $text = helpLinkedMarkdown(helpExpandText(helpSplitOverview(helpPageBody($page))['article'], helpLiveData()));
        $out = [
            'slug'        => $page['slug'],
            'title'       => $page['title'],
            'summary'     => $page['summary'],
            'url'         => helpUrl($page['slug']),
            'written_for' => $page['audience'],
            'markdown'    => mb_substr($text, 0, self::HELP_PAGE_MAX_CHARS),
        ];
        if (mb_strlen($text) > self::HELP_PAGE_MAX_CHARS) $out['truncated'] = true;
        // What this church added to the page. It is how things are done here: it goes first.
        require_once __DIR__ . '/help-notes-lib.php';
        // As in the app's help: the note of the general page is not about a screen it only stands in for.
        $churchNote = $standIn ? null : helpNoteFor(helpNotesDb(), $page);
        if (helpNoteShows($churchNote)) $out['church_note'] = helpLinkedMarkdown($churchNote['body']);
        // The home and a section point at "the pages below": the website lists them, so does this.
        if ($page['isIndex']) {
            $inside = [];
            foreach (helpSections($pages) as $section) {
                if ($page['slug'] === '') $inside[] = $section['index'];
                elseif ($section['index']['slug'] === $page['slug']) $inside = $section['pages'];
            }
            $out['pages'] = array_map(fn($p) => ['slug' => $p['slug'], 'title' => $p['title'], 'summary' => $p['summary'],
                'url' => helpUrl($p['slug']), 'written_for' => $p['audience']], $inside);
        }
        if ($note !== null) $out['note'] = $note;
        return $out;
    }


    private static function listServices(array $i): array {
        $pdo = getDB();
        $limit = max(1, min(50, (int)($i['limit'] ?? 20)));
        $stmt = $pdo->prepare(
            "SELECT id, Datum, Uhrzeit, Auswahl, Feast, BenutzerID,
                    `Opening Hymn`, Offertory, Communion, Closing,
                    `Lesung 1` AS first_reading, Psalm AS psalm, `Lesung 2` AS second_reading,
                    Evangelium AS gospel, LEFT(`Gospel Verse`, 300) AS gospel_verse
             FROM Dienste
             WHERE Datum BETWEEN ? AND ?
             ORDER BY Datum, Uhrzeit
             LIMIT $limit"
        );
        $stmt->execute([$i['from'], $i['to']]);
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    private static function getUser(array $i, array $user = []): array {
        $pdo = getDB();
        $q = '%' . str_replace('%', '\%', $i['query']) . '%';
        $stmt = $pdo->prepare(
            "SELECT id, Vorname, Nachname, Email, Chor, Kantor, `Section Leader` AS Section_Leader, Admin, LastSeen
             FROM Benutzer
             WHERE Vorname LIKE ? OR Nachname LIKE ? OR Email LIKE ?
             LIMIT 5"
        );
        $stmt->execute([$q, $q, $q]);
        // E-Mail und „zuletzt gesehen" anderer Personen nur für Admins (wie die Benutzer-Spalten im db-proxy)
        $isAdmin = !empty($user['permissions']['Admin']);
        // LastSeen is a moment (OLQA: NOW(), the database clock): hand it over in parish time with its offset
        return array_map(function (array $u) use ($isAdmin): array {
            if (!$isAdmin) { unset($u['Email'], $u['LastSeen']); return $u; }
            $u['LastSeen'] = $u['LastSeen'] ? church_instant_iso($u['LastSeen'], church_db_timezone()) : null;
            return $u;
        }, $stmt->fetchAll(PDO::FETCH_ASSOC));
    }

    private static function listUsersOnline(): array {
        require_once __DIR__ . '/presence.php';
        return presenceOnlineUsers(getDB(), 300, true);
    }

    private static function searchWorks(array $i): array {
        $pdo = getDB();
        $q = '%' . str_replace('%', '\%', $i['query']) . '%';
        $cat = $i['category'] ?? null;
        // Tune/Hymnal mitliefern → der Assistent sieht, in welchen Hymnals ein Lied steht
        // (gleicher Titel + gleiche TunesID = dasselbe Lied, siehe Hymnal-Tabelle im Werk-Dialog).
        $sql = "SELECT w.id, w.Title, cat.Category, CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,'')) AS Komponist,
                       w.TunesID, t.Tune, h.Name AS Hymnal, w.`Hymnal Number` AS HymnalNumber, w.ParentWorkID
                FROM Works w
                LEFT JOIN Composer c ON c.id = w.ComposerID
                LEFT JOIN Category cat ON cat.id = w.CategoryID
                LEFT JOIN Tunes t ON t.id = w.TunesID
                LEFT JOIN Hymnals h ON h.id = w.HymnalsID
                WHERE (w.Title LIKE ? OR CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,'')) LIKE ?)";
        $params = [$q, $q];
        if ($cat) { $sql .= " AND cat.Category = ?"; $params[] = $cat; }
        $sql .= " ORDER BY w.Title LIMIT 25";
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    /**
     * Reiche Archiv-Suche: Works + Composer + Category + Tunes + Hymnals
     * + WorkLiturgicalUse/LiturgicalUse + WorkLiturgicalOccasion.
     * Alle Filter optional, AND-verknüpft, mindestens einer erforderlich.
     */
    private static function searchArchive(array $i): array {
        $pdo = getDB();
        $limit = max(1, min(50, (int)($i['limit'] ?? 25)));

        $where  = [];
        $params = [];
        $like = fn(string $s) => '%' . str_replace(['%', '_'], ['\%', '\_'], trim($s)) . '%';

        if (!empty($i['query'])) {
            $q = $like($i['query']);
            $where[] = "(w.Title LIKE ? OR CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,'')) LIKE ?)";
            $params[] = $q; $params[] = $q;
        }
        if (!empty($i['category'])) {
            $where[] = "cat.Category LIKE ?";
            $params[] = $like($i['category']);
        }
        if (!empty($i['liturgical_use'])) {
            // Liturgische Zuordnung steckt jetzt in Occasions (occasion_key) + Works.Tags.
            $where[] = "(EXISTS (SELECT 1 FROM WorkLiturgicalOccasion oF
                                 WHERE oF.work_id = w.id AND oF.occasion_key LIKE ?)
                        OR w.Tags LIKE ?)";
            $params[] = '%' . strtoupper(str_replace(' ', '_', trim($i['liturgical_use']))) . '%';
            $params[] = $like($i['liturgical_use']);
        }
        if (!empty($i['jahreskreis'])) {
            // Werte in Works.Jahreskreis: 'A', 'B', 'C', 'A/B/C' — LIKE matcht beides
            $jk = strtoupper(substr(trim($i['jahreskreis']), 0, 1));
            if (in_array($jk, ['A', 'B', 'C'], true)) {
                $where[] = "w.Jahreskreis LIKE ?";
                $params[] = '%' . $jk . '%';
            }
        }
        if (!empty($i['occasion_key'])) {
            $where[] = "EXISTS (SELECT 1 FROM WorkLiturgicalOccasion oF
                               WHERE oF.work_id = w.id AND oF.occasion_key = ?)";
            $params[] = trim($i['occasion_key']);
        }
        if (!empty($i['tune'])) {
            $where[] = "t.Tune LIKE ?";
            $params[] = $like($i['tune']);
        }
        if (!empty($i['difficulty'])) {
            $where[] = "w.Difficulty LIKE ?";
            $params[] = $like($i['difficulty']);
        }
        if (!empty($i['voicing'])) {
            $where[] = "w.Voicing LIKE ?";
            $params[] = $like($i['voicing']);
        }

        if (empty($where)) {
            return ['error' => 'Pass at least one filter (query, category, liturgical_use, jahreskreis, occasion_key, tune, difficulty, voicing).'];
        }

        $sql = "SELECT w.id,
                       w.Title AS title,
                       TRIM(CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,''))) AS composer,
                       cat.Category AS category,
                       t.Tune AS tune,
                       w.Jahreskreis AS jahreskreis,
                       w.Difficulty AS difficulty,
                       w.Voicing AS voicing,
                       h.Name AS hymnal,
                       w.`Hymnal Number` AS hymnal_number,
                       w.ArchiveLocation AS archive_location,
                       w.Tags AS uses,
                       (SELECT GROUP_CONCAT(DISTINCT o.occasion_key ORDER BY o.occasion_key SEPARATOR ', ')
                          FROM WorkLiturgicalOccasion o
                         WHERE o.work_id = w.id) AS occasions
                FROM Works w
                LEFT JOIN Composer c   ON c.id   = w.ComposerID
                LEFT JOIN Category cat ON cat.id = w.CategoryID
                LEFT JOIN Tunes t      ON t.id   = w.TunesID
                LEFT JOIN Hymnals h    ON h.id   = w.HymnalsID
                WHERE " . implode(' AND ', $where) . "
                ORDER BY w.Title
                LIMIT $limit";
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        // Leere Felder raus, damit die Tool-Results kompakt bleiben
        foreach ($rows as &$r) {
            $r = array_filter($r, fn($v) => $v !== null && $v !== '');
        }
        return ['count' => count($rows), 'results' => $rows];
    }

    /** Hymn-Tunes nach Name suchen — inkl. welche Werke/Hymnale sie verwenden. */
    private static function searchTunes(array $i): array {
        $pdo = getDB();
        $limit = max(1, min(25, (int)($i['limit'] ?? 10)));
        $q = '%' . str_replace(['%', '_'], ['\%', '\_'], trim((string)($i['query'] ?? ''))) . '%';
        if ($q === '%%') return ['error' => 'query required'];

        try { $pdo->exec("SET SESSION group_concat_max_len = 4096"); } catch (\Throwable $e) {}

        $stmt = $pdo->prepare(
            "SELECT t.id,
                    t.Tune AS tune,
                    COUNT(w.id) AS work_count,
                    GROUP_CONCAT(DISTINCT CONCAT(
                        w.Title,
                        IF(h.Name IS NULL, '', CONCAT(' [', h.Name,
                            IF(w.`Hymnal Number` IS NULL, '', CONCAT(' #', w.`Hymnal Number`)), ']'))
                    ) ORDER BY w.Title SEPARATOR ' | ') AS works
             FROM Tunes t
             LEFT JOIN Works w   ON w.TunesID = t.id
             LEFT JOIN Hymnals h ON h.id = w.HymnalsID
             WHERE t.Tune LIKE ?
             GROUP BY t.id, t.Tune
             ORDER BY t.Tune
             LIMIT $limit"
        );
        $stmt->execute([$q]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        return ['count' => count($rows), 'tunes' => $rows];
    }

    /**
     * Liturgischer Kontext für ein Datum: Feast(s) aus LiturgicalCalendar
     * (FIXED / MOVEABLE / SUNDAY_OT / WEEKDAY DateCodes aufgelöst), Season,
     * Lesejahr (A/B/C) + Werktagszyklus (I/II), Lesungen des Zyklus,
     * plus geplante Dienste an dem Tag.
     */
    private static function getLiturgicalContext(array $i): array {
        $dateStr = trim((string)($i['date'] ?? ''));
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $dateStr)) {
            return ['error' => 'date must be YYYY-MM-DD'];
        }
        $target = DateTime::createFromFormat('!Y-m-d', $dateStr, new DateTimeZone('UTC'));
        if (!$target || $target->format('Y-m-d') !== $dateStr) {
            return ['error' => 'invalid date'];
        }
        $year = (int)$target->format('Y');

        // Lesejahr: liturgisches Jahr beginnt am 1. Advent und ist nach dem
        // Kalenderjahr benannt, in dem es ENDET (Advent 2025 → Jahr A 2026).
        $advent1 = self::litAdvent1($year);
        $litYear = ($target >= $advent1) ? $year + 1 : $year;
        $cycle = ['C', 'A', 'B'][$litYear % 3];
        $weekdayCycle = ($litYear % 2 === 1) ? 'I' : 'II';

        $pdo = getDB();
        $rows = $pdo->query(
            "SELECT id, Feast, DateType, DateCode, Rank, Color, Season,
                    L1_$cycle AS L1, Psalm_$cycle AS Psalm, L2_$cycle AS L2,
                    Gospel_$cycle AS Gospel, GospelVerse_$cycle AS GospelVerse,
                    L1_A, Psalm_A, L2_A, Gospel_A, GospelVerse_A
             FROM LiturgicalCalendar"
        )->fetchAll(PDO::FETCH_ASSOC);

        $rankOrder = ['SOLEMNITY' => 0, 'FEAST' => 1, 'SUNDAY' => 2, 'MEMORIAL' => 3, 'OPTIONAL_MEMORIAL' => 4];
        $matches = [];
        foreach ($rows as $r) {
            $resolved = self::litResolveDateCode((string)$r['DateCode'], $year);
            if (!$resolved || $resolved->format('Y-m-d') !== $dateStr) continue;
            $matches[] = [
                'feast'  => $r['Feast'],
                'rank'   => $r['Rank'],
                'color'  => $r['Color'],
                'season' => $r['Season'],
                'readings' => [
                    'first_reading'  => $r['L1']     ?: $r['L1_A'],
                    'psalm'          => $r['Psalm']  ?: $r['Psalm_A'],
                    'second_reading' => $r['L2']     ?: $r['L2_A'],
                    'gospel'         => $r['Gospel'] ?: $r['Gospel_A'],
                    'gospel_verse'   => $r['GospelVerse'] ?: $r['GospelVerse_A'],
                ],
            ];
        }
        usort($matches, fn($a, $b) =>
            ($rankOrder[strtoupper((string)$a['rank'])] ?? 9) <=> ($rankOrder[strtoupper((string)$b['rank'])] ?? 9)
        );

        // Season-Fallback, wenn kein Kalendereintrag matcht
        $season = $matches[0]['season'] ?? self::litSeasonForDate($target);

        // Geplante Dienste an dem Tag
        $stmt = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, Feast FROM Dienste WHERE Datum = ? ORDER BY Uhrzeit LIMIT 6");
        $stmt->execute([$dateStr]);
        $services = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return [
            'date'           => $dateStr,
            'weekday'        => $target->format('l'),
            'lectionary_cycle' => $cycle,
            'weekday_cycle'  => $weekdayCycle,
            'season'         => $season,
            'feasts'         => $matches,
            'services_on_date' => $services,
        ];
    }

    // ─────────── Liturgische Datums-Helfer (portiert aus scripts/fetch-readings.php
    //             + scripts/fetch-ot-readings.php) ───────────

    /** Ein Kalendertag als Mitternacht UTC: nur der Rahmen fürs Tagerechnen, ein Tag hat keine Zone. */
    private static function litDay(string $ymd): DateTime {
        return new DateTime($ymd, new DateTimeZone('UTC'));
    }

    private static function litEaster(int $year): DateTime {
        $a = $year % 19; $b = intdiv($year, 100); $c = $year % 100;
        $d = intdiv($b, 4); $e = $b % 4;
        $f = intdiv($b + 8, 25); $g = intdiv($b - $f + 1, 3);
        $h = (19 * $a + $b - $d - $g + 15) % 30;
        $i = intdiv($c, 4); $k = $c % 4;
        $l = (32 + 2 * $e + 2 * $i - $h - $k) % 7;
        $m = intdiv($a + 11 * $h + 22 * $l, 451);
        $month = intdiv($h + $l - 7 * $m + 114, 31);
        $day = (($h + $l - 7 * $m + 114) % 31) + 1;
        return self::litDay("$year-$month-$day");
    }

    private static function litAdvent1(int $year): DateTime {
        $christmas = self::litDay("$year-12-25");
        $christmasDay = (int)$christmas->format('w');
        $daysToSunday = $christmasDay === 0 ? 7 : $christmasDay;
        $advent1 = clone $christmas;
        $advent1->modify('-' . ($daysToSunday + 21) . ' days');
        return $advent1;
    }

    private static function litEpiphany(int $year): DateTime {
        // USA: Epiphanie am Sonntag zwischen 2. und 8. Januar
        $jan2 = self::litDay("$year-01-02");
        $jan2Day = (int)$jan2->format('w');
        if ($jan2Day === 0) return $jan2;
        $epiphany = clone $jan2;
        $epiphany->modify('+' . (7 - $jan2Day) . ' days');
        return $epiphany;
    }

    private static function litBaptismOfLord(int $year): DateTime {
        $epiphany = self::litEpiphany($year);
        if ((int)$epiphany->format('d') >= 7) {
            $baptism = clone $epiphany;
            $baptism->modify('+1 day');
            return $baptism;
        }
        $baptism = clone $epiphany;
        $baptism->modify('+7 days');
        return $baptism;
    }

    /** Sonntag der X. Woche im Jahreskreis (OT1 ab Taufe des Herrn, OT2 rückwärts ab Christkönig). */
    private static function litOTSunday(int $weekNum, int $year): ?DateTime {
        $baptism = self::litBaptismOfLord($year);
        $easter = self::litEaster($year);
        $ashWednesday = (clone $easter)->modify('-46 days');
        $pentecost = (clone $easter)->modify('+49 days');
        $christKing = (clone self::litAdvent1($year))->modify('-7 days');

        $ot1Start = clone $baptism;
        if ((int)$baptism->format('w') !== 0) {
            $ot1Start->modify('+' . (7 - (int)$baptism->format('w')) . ' days');
        } else {
            $ot1Start->modify('+7 days');
        }

        $weeksInOT1 = 0;
        $checkDate = clone $ot1Start;
        while ($checkDate < $ashWednesday) {
            $weeksInOT1++;
            $checkDate->modify('+7 days');
        }

        if ($weekNum <= $weeksInOT1 + 1) {
            return (clone $ot1Start)->modify('+' . (($weekNum - 2) * 7) . ' days');
        }
        $sunday = (clone $christKing)->modify('-' . ((34 - $weekNum) * 7) . ' days');
        if ($sunday <= $pentecost) return null;
        return $sunday;
    }

    /** Löst einen LiturgicalCalendar.DateCode für ein Jahr in ein Datum auf. */
    private static function litResolveDateCode(string $dateCode, int $year): ?DateTime {
        if ($dateCode === '') return null;

        // FIXED: MM-DD
        if (preg_match('/^(\d{2})-(\d{2})$/', $dateCode, $m)) {
            return DateTime::createFromFormat('!Y-m-d', sprintf('%04d-%s-%s', $year, $m[1], $m[2]), new DateTimeZone('UTC')) ?: null;
        }
        // EASTER / EASTER±X
        if ($dateCode === 'EASTER') return self::litEaster($year);
        if (preg_match('/^EASTER([+-])(\d+)$/', $dateCode, $m)) {
            return self::litEaster($year)->modify(intval($m[1] . $m[2]) . ' days');
        }
        // ADVENT-7 (Christkönig) / ADVENT+X
        if ($dateCode === 'ADVENT-7') return self::litAdvent1($year)->modify('-7 days');
        if (preg_match('/^ADVENT\+(\d+)$/', $dateCode, $m)) {
            return self::litAdvent1($year)->modify("+{$m[1]} days");
        }
        // EPIPHANY+X
        if (preg_match('/^EPIPHANY\+(\d+)$/', $dateCode, $m)) {
            return self::litEpiphany($year)->modify("+{$m[1]} days");
        }
        // THANKSGIVING (4. Donnerstag im November)
        if ($dateCode === 'THANKSGIVING') {
            $nov1 = self::litDay("$year-11-01");
            $nov1Day = (int)$nov1->format('w');
            $firstThurs = $nov1Day <= 4 ? (4 - $nov1Day) : (11 - $nov1Day);
            return $nov1->modify("+$firstThurs days")->modify('+21 days');
        }
        // CHRISTMAS_SUNDAY (Heilige Familie)
        if ($dateCode === 'CHRISTMAS_SUNDAY') {
            $dec26 = self::litDay("$year-12-26");
            $dec26Day = (int)$dec26->format('w');
            if ($dec26Day === 0) return $dec26;
            $sunday = (clone $dec26)->modify('+' . (7 - $dec26Day) . ' days');
            return $sunday->format('m') === '12' ? $sunday : null;
        }
        // EPIPHANY_SUNDAY (Taufe des Herrn)
        if ($dateCode === 'EPIPHANY_SUNDAY') {
            return self::litBaptismOfLord($year);
        }
        // OT_WEEK_X (Sonntag) / OT_WEEK_X_Y (Werktag, 1=Mo..6=Sa)
        if (preg_match('/^OT_WEEK_(\d+)$/', $dateCode, $m)) {
            return self::litOTSunday((int)$m[1], $year);
        }
        if (preg_match('/^OT_WEEK_(\d+)_(\d)$/', $dateCode, $m)) {
            $sunday = self::litOTSunday((int)$m[1], $year);
            return $sunday ? $sunday->modify("+{$m[2]} days") : null;
        }
        return null;
    }

    /** Grobe Season-Bestimmung als Fallback, wenn kein Kalendereintrag matcht. */
    private static function litSeasonForDate(DateTime $d): string {
        $year = (int)$d->format('Y');
        $easter = self::litEaster($year);
        $ashWednesday = (clone $easter)->modify('-46 days');
        $pentecost = (clone $easter)->modify('+49 days');
        $advent1 = self::litAdvent1($year);
        $christmasEnd = self::litBaptismOfLord($year);

        if ($d >= $advent1 && $d < self::litDay("$year-12-25")) return 'ADVENT';
        if ($d >= self::litDay("$year-12-25")) return 'CHRISTMAS';
        if ($d <= $christmasEnd) return 'CHRISTMAS';
        if ($d >= $ashWednesday && $d < $easter) return 'LENT';
        if ($d >= $easter && $d <= $pentecost) return 'EASTER';
        return 'ORDINARY';
    }

    /** Kuratierte Chorvorschläge für einen liturgischen Anlass (WorkLiturgicalOccasion). */
    private static function getChoirSuggestions(array $i): array {
        require_once __DIR__ . '/occasion-helper.php';
        $pdo = getDB();

        // Anlass auflösen: occasion_key > feast > date
        $occ = null;
        if (!empty($i['occasion_key']) && preg_match('#^[A-Z]+/[A-Z0-9_]+$#', $i['occasion_key'])) {
            $occ = $i['occasion_key'];
        } elseif (!empty($i['feast'])) {
            $occ = feastToOccasion($i['feast']);
        } elseif (!empty($i['date']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $i['date'])) {
            $st = $pdo->prepare("SELECT Feast FROM Dienste WHERE Datum = ? AND Feast IS NOT NULL AND Feast <> '' LIMIT 1");
            $st->execute([$i['date']]);
            $feast = $st->fetchColumn();
            if ($feast) $occ = feastToOccasion($feast);
        }
        if (!$occ) return ['error' => 'Could not resolve occasion. Pass occasion_key, feast, or a date with an existing service. Only Ordinary Time is currently covered.'];

        $cycle = strtoupper(trim($i['cycle'] ?? ''));
        $cycleParam = in_array($cycle, ['A', 'B', 'C'], true) ? $cycle : null;

        $stmt = $pdo->prepare("
            SELECT w.id AS work_id, w.Title AS title,
                   TRIM(CONCAT(IFNULL(c.LastName,''), IF(c.FirstName IS NULL OR c.FirstName='', '', CONCAT(', ', c.FirstName)))) AS composer,
                   o.cycle, o.reason
            FROM WorkLiturgicalOccasion o
            JOIN Works w ON w.id = o.work_id
            LEFT JOIN Composer c ON c.id = w.ComposerID
            WHERE o.occasion_key = ? AND (o.cycle = ? OR o.cycle IS NULL)
            ORDER BY (o.cycle IS NULL) ASC, w.Title ASC
            LIMIT 30
        ");
        $stmt->execute([$occ, $cycleParam]);
        $items = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return [
            'occasion_key' => $occ,
            'cycle'        => $cycleParam,
            'count'        => count($items),
            'suggestions'  => $items,
        ];
    }

    private static function getAppConfig(array $i, array $user = []): array {
        $key = (string)($i['key'] ?? '');
        // Dieselben Regeln wie der db-proxy (api/table-acl.php): interne Schlüssel (Token, Secrets,
        // Cache) nur für Admins, Honorarsätze nur für Admin/Budget. Sonst liefert die KI, was die
        // Tabelle dem Nutzer selbst verbirgt (Sicherheitsaudit H-4, 18.10.2026).
        require_once __DIR__ . '/table-acl.php';
        $isAdmin = !empty($user['permissions']['Admin']);
        if (!$isAdmin && aclAppConfigSecretKey($key)) return ['error' => 'not available'];
        if (!$isAdmin && empty($user['permissions']['Budget']) && aclAppConfigFeeKey($key)) return ['error' => 'not available'];
        $pdo = getDB();
        $stmt = $pdo->prepare("SELECT `Key`, Value FROM AppConfig WHERE `Key` = ? ORDER BY id DESC LIMIT 1");
        $stmt->execute([$key]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: ['error' => 'not found'];
    }

    private static function countRecords(array $i, array $user): array {
        $table = (string)($i['table'] ?? '');
        if (!in_array($table, self::COUNT_TABLES, true)) return ['error' => 'table not allowed'];

        $pdo = getDB();
        $stmt = $pdo->prepare(
            "SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?"
        );
        $stmt->execute([$table]);
        $query = self::buildCountQuery($table, $i['filters'] ?? [], $stmt->fetchAll(PDO::FETCH_COLUMN), $user);
        if (isset($query['error'])) return $query;

        $stmt = $pdo->prepare($query['sql']);
        $stmt->execute($query['params']);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return ['count' => (int)($row['cnt'] ?? 0)];
    }

    /**
     * COUNT-Query aus strukturierten Filtern. Spalten nur aus $columns (echtes Schema), ohne die
     * Benutzer-Spalten, die dieser User im db-proxy nicht sieht (Secrets, fremde Honorare);
     * BudgetItems nur für Admin/Budget (sonst per Row-Scope auf eigene Zeilen beschränkt).
     * Operatoren nur aus COUNT_OPS, Werte immer als gebundene Parameter — die KI (bzw. per
     * fetch_url eingeschleuster Text) kann so kein SQL einschleusen.
     *
     * @param array $user  Session-User ($_SESSION['user']); leer = keine Rechte
     * @return array{sql:string,params:array}|array{error:string}
     */
    public static function buildCountQuery(string $table, $filters, array $columns, array $user = []): array {
        if (!in_array($table, self::COUNT_TABLES, true)) return ['error' => 'table not allowed'];
        if ($table === 'BudgetItems' && !aclUserSeesAllBudgetRows($user)) {
            return ['error' => 'BudgetItems can only be counted with Budget or Admin permission'];
        }
        if (!is_array($filters)) return ['error' => 'filters must be an array'];
        if (count($filters) > self::COUNT_MAX_FILTERS) return ['error' => 'too many filters (max ' . self::COUNT_MAX_FILTERS . ')'];

        $hidden = $table === 'Benutzer' ? aclBenutzerHiddenColumns($user) : [];
        $allowedColumns = array_values(array_diff($columns, $hidden));
        $where = [];
        $params = [];
        foreach ($filters as $f) {
            if (!is_array($f)) return ['error' => 'invalid filter'];
            $column = (string)($f['column'] ?? '');
            $op = strtolower((string)($f['op'] ?? ''));
            if (!in_array($column, $allowedColumns, true)) return ['error' => "unknown column: $column"];
            if (!in_array($op, self::COUNT_OPS, true)) return ['error' => "unsupported op: $op"];

            $quoted = '`' . str_replace('`', '``', $column) . '`';
            if ($op === 'is_null' || $op === 'is_not_null') {
                $where[] = $quoted . ($op === 'is_null' ? ' IS NULL' : ' IS NOT NULL');
                continue;
            }
            $value = $f['value'] ?? null;
            if (!is_string($value) && !is_int($value) && !is_float($value)) return ['error' => "value required for $column"];
            $where[] = $quoted . ($op === 'like' ? ' LIKE' : " $op") . ' ?';
            $params[] = $value;
        }

        $sql = "SELECT COUNT(*) AS cnt FROM `$table`" . ($where ? ' WHERE ' . implode(' AND ', $where) : '');
        return ['sql' => $sql, 'params' => $params];
    }

    private static function serviceHistoryForWork(array $i): array {
        $pdo = getDB();
        $wid = (int)$i['work_id'];
        // Suche in allen Hymn-Spalten
        $sql = "SELECT id, Datum, Feast, Auswahl
                FROM Dienste
                WHERE `Opening Hymn` = ? OR Offertory = ? OR Communion = ?
                   OR Closing = ? OR Psalm = ? OR Alleluia = ?
                ORDER BY Datum DESC
                LIMIT 10";
        $stmt = $pdo->prepare($sql);
        $stmt->execute(array_fill(0, 6, $wid));
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    // ─────────── Schreib-Tools (admin-only) ───────────

    private static function updateServiceReadings(array $i, array $userCtx = []): array {
        // $userCtx wird vom Endpoint explizit übergeben (Session ist dort bereits
        // via session_write_close() freigegeben) — NICHT mehr aus $_SESSION lesen.
        if (empty($userCtx['permissions']['Admin'])) {
            return ['error' => 'admin permission required'];
        }
        $pdo = getDB();

        $serviceId = isset($i['service_id']) ? (int)$i['service_id'] : 0;
        if ($serviceId <= 0) {
            $date = trim((string)($i['date'] ?? ''));
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
                return ['error' => 'service_id or date (YYYY-MM-DD) required'];
            }
            $time = trim((string)($i['time'] ?? ''));
            $sql = "SELECT id, Datum, Uhrzeit, Auswahl, Feast FROM Dienste WHERE Datum = ?";
            $params = [$date];
            if ($time !== '') { $sql .= " AND Uhrzeit = ?"; $params[] = $time; }
            $sql .= " ORDER BY Uhrzeit LIMIT 5";
            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
            if (count($rows) === 0) {
                return ['error' => "no service found for $date" . ($time !== '' ? " $time" : '')];
            }
            if (count($rows) > 1) {
                return ['error' => 'multiple services on this date — pass time or service_id', 'options' => $rows];
            }
            $serviceId = (int)$rows[0]['id'];
        }

        $map = [
            'first_reading'  => 'Lesung 1',
            'psalm'          => 'Psalm',
            'second_reading' => 'Lesung 2',
            'gospel'         => 'Evangelium',
        ];
        $sets = [];
        $params = [];
        $applied = [];
        foreach ($map as $in => $col) {
            if (array_key_exists($in, $i)) {
                $value = trim((string)$i[$in]);
                // Dienste keeps a citation in 255 characters
                if (mb_strlen($value) > 255) return ['error' => "$in is longer than 255 characters"];
                $sets[] = "`$col` = ?";
                $params[] = $value;
                $applied[$col] = $value;
            }
        }
        // The service's own Gospel verse. Without one (NULL) it has the verse of the day.
        if (array_key_exists('gospel_verse', $i)) {
            $verse = trim((string)$i['gospel_verse']);
            if (mb_strlen($verse) > 1000) return ['error' => 'gospel_verse is longer than 1000 characters'];
            $sets[] = "`Gospel Verse` = ?";
            $params[] = $verse === '' ? null : $verse;
            $applied['Gospel Verse'] = $verse;
        }
        if (empty($sets)) return ['error' => 'no reading fields provided'];

        $check = $pdo->prepare("SELECT `Lesung 1`, Psalm, `Lesung 2`, Evangelium FROM Dienste WHERE id = ?");
        $check->execute([$serviceId]);
        $before = $check->fetch(PDO::FETCH_ASSOC);
        if (!$before) return ['error' => "service_id $serviceId not found"];

        /* The AI overview (ReadingsSummary) is written for the readings. With a reading changed it
           no longer fits: it goes with this write and is written again below, as in the dialog. */
        $readingsChanged = false;
        foreach ($map as $col) {
            if (array_key_exists($col, $applied) && trim((string)$before[$col]) !== trim($applied[$col])) $readingsChanged = true;
        }
        if ($readingsChanged) $sets[] = "ReadingsSummary = NULL";

        $params[] = $serviceId;
        $stmt = $pdo->prepare("UPDATE Dienste SET " . implode(', ', $sets) . " WHERE id = ?");
        $stmt->execute($params);

        try {
            $log = $pdo->prepare(
                "INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
                 VALUES (?, ?, 'update', 'Dienste', ?, ?, ?)"
            );
            $log->execute([
                $userCtx['id'] ?? null,
                $userCtx['email'] ?? null,
                $serviceId,
                $_SERVER['REMOTE_ADDR'] ?? null,
                json_encode($applied + ['_via' => 'ai_chat'], JSON_UNESCAPED_UNICODE),
            ]);
        } catch (\Throwable $e) {
            // Activity-Log darf den Tool-Call nicht killen
        }

        // WebSocket-Notify, damit IndexedDB/State in allen offenen Tabs invalidiert wird
        wsNotify('update', 'Dienste', $serviceId);

        /* The overview comes last: it is an AI call that can take a while, and the log entry and
           the notice for the readings must not wait for it. A new overview is announced again. */
        $overview = null;
        if ($readingsChanged) {
            $overview = self::rewriteOverview($pdo, $serviceId) ? 'rewritten' : 'removed';
            if ($overview === 'rewritten') wsNotify('update', 'Dienste', $serviceId);
        }

        $result = ['ok' => true, 'service_id' => $serviceId, 'updated' => $applied];
        if ($overview !== null) $result['overview'] = $overview;
        return $result;
    }

    /**
     * Has the AI overview of a service written for the readings it has now. False when that did
     * not work, or was not tried: this is an AI call inside the chat request (api/ai-chat.php,
     * 180 seconds), and a chat that changes several services must not run out of time over it.
     * Late in the request the overview is left removed, and the result of the tool says so.
     */
    private static function rewriteOverview(PDO $pdo, int $serviceId): bool {
        $started = (float)($_SERVER['REQUEST_TIME_FLOAT'] ?? microtime(true));
        if (microtime(true) - $started > self::OVERVIEW_DEADLINE_SECONDS) return false;
        try {
            require_once __DIR__ . '/claude-service.php';
            require_once __DIR__ . '/readings-overview-lib.php';
            $svc = self::$claudeFactory ? (self::$claudeFactory)() : new ClaudeService();
            $res = readings_overview_for_ids($pdo, $svc, [$serviceId], true);
            return ($res['updated'] ?? 0) > 0;
        } catch (\Throwable $e) {
            error_log('[ai-tools] readings overview: ' . $e->getMessage());
            return false;
        }
    }


    // ─────────── Web-Recherche ───────────

    private static function webSearch(array $i): array {
        $query = trim((string)($i['query'] ?? ''));
        $limit = max(1, min(8, (int)($i['limit'] ?? 6)));
        if ($query === '') return ['error' => 'query required'];

        $includeDomains = array_values(array_filter((array)($i['include_domains'] ?? [])));
        $tavilyKey = $_ENV['TAVILY_API_KEY'] ?? '';
        $googleKey = $_ENV['GOOGLE_SEARCH_API_KEY'] ?? '';
        $googleCx  = $_ENV['GOOGLE_SEARCH_CX'] ?? '';
        $braveKey  = $_ENV['BRAVE_SEARCH_API_KEY'] ?? '';

        // Provider in Reihenfolge versuchen und bei Fehler ODER 0 Treffern auf den nächsten
        // zurückfallen — sonst killt z.B. ein aufgebrauchtes Tavily-Kontingent (HTTP 432) die
        // gesamte Suche, statt auf Google/Brave/DuckDuckGo auszuweichen.
        $providers = [];
        if ($tavilyKey)               $providers[] = ['tavily',     fn() => self::searchTavily($query, $limit, $tavilyKey, $includeDomains)];
        if ($googleKey && $googleCx)  $providers[] = ['google',     fn() => self::searchGoogle($query, $limit, $googleKey, $googleCx)];
        if ($braveKey)                $providers[] = ['brave',      fn() => self::searchBrave($query, $limit, $braveKey)];
        $providers[]                               = ['duckduckgo', fn() => self::searchDuckDuckGo($query, $limit)];

        $errors = [];
        foreach ($providers as [$name, $fn]) {
            try {
                $results = $fn();
                if (!empty($results)) return ['provider' => $name, 'results' => $results];
                $errors[] = "$name: 0 results";
            } catch (\Throwable $e) {
                $errors[] = "$name: " . $e->getMessage();
            }
        }
        return ['provider' => 'none', 'results' => [], 'error' => 'web_search: all providers failed (' . implode(' | ', $errors) . ')'];
    }

    /** Tavily Search API (bereits konfiguriert: TAVILY_API_KEY) — liefert saubere Treffer. */
    private static function searchTavily(string $q, int $limit, string $key, array $includeDomains = []): array {
        $payload = ['api_key' => $key, 'query' => $q, 'max_results' => max(1, min(10, $limit))];
        if ($includeDomains) $payload['include_domains'] = array_values($includeDomains);   // z.B. nur giamusic.com
        $ch = curl_init('https://api.tavily.com/search');
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => json_encode($payload),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 12,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'Accept: application/json'],
        ]);
        $body = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = json_decode((string)$body, true) ?: [];
        if ($http < 200 || $http >= 300) throw new \Exception('Tavily HTTP ' . $http . ': ' . ($data['error'] ?? ''));
        $out = [];
        foreach (($data['results'] ?? []) as $r) {
            $out[] = [
                'title'   => $r['title']   ?? '',
                'url'     => $r['url']     ?? '',
                'snippet' => self::stripTags($r['content'] ?? ''),
            ];
            if (count($out) >= $limit) break;
        }
        return $out;
    }

    /** Google Programmable Search (Custom Search JSON API) — 100 Abfragen/Tag gratis. */
    private static function searchGoogle(string $q, int $limit, string $key, string $cx): array {
        $url = 'https://www.googleapis.com/customsearch/v1?key=' . rawurlencode($key)
            . '&cx=' . rawurlencode($cx) . '&q=' . rawurlencode($q) . '&num=' . max(1, min(10, $limit));
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER     => ['Accept: application/json'],
        ]);
        $body = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = json_decode((string)$body, true) ?: [];
        if ($http < 200 || $http >= 300) throw new \Exception('Google CSE HTTP ' . $http . ': ' . ($data['error']['message'] ?? ''));
        $out = [];
        foreach (($data['items'] ?? []) as $r) {
            $out[] = [
                'title'   => $r['title'] ?? '',
                'url'     => $r['link'] ?? '',
                'snippet' => self::stripTags($r['snippet'] ?? ''),
            ];
            if (count($out) >= $limit) break;
        }
        return $out;
    }

    private static function searchBrave(string $q, int $limit, string $key): array {
        $url = 'https://api.search.brave.com/res/v1/web/search?q=' . rawurlencode($q) . '&count=' . $limit;
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_HTTPHEADER     => [
                'Accept: application/json',
                'X-Subscription-Token: ' . $key,
            ],
        ]);
        $body = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($http < 200 || $http >= 300) throw new \Exception("Brave HTTP $http");
        $data = json_decode($body, true) ?: [];
        $out = [];
        foreach (($data['web']['results'] ?? []) as $r) {
            $out[] = [
                'title'   => $r['title']       ?? '',
                'url'     => $r['url']         ?? '',
                'snippet' => self::stripTags($r['description'] ?? ''),
            ];
            if (count($out) >= $limit) break;
        }
        return $out;
    }

    private static function searchDuckDuckGo(string $q, int $limit): array {
        $url = 'https://html.duckduckgo.com/html/?q=' . rawurlencode($q);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS      => 3,
            CURLOPT_USERAGENT      => 'Mozilla/5.0 (compatible; ChurchAI/1.0)',
            CURLOPT_HTTPHEADER     => ['Accept: text/html'],
        ]);
        $html = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($http < 200 || $http >= 300) throw new \Exception("DDG HTTP $http");

        // HTML-Parsen mit DOMDocument (robuster als Regex)
        libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $dom->loadHTML('<?xml encoding="UTF-8">' . $html);
        $xp = new DOMXPath($dom);
        $nodes = $xp->query("//div[contains(@class,'result') and contains(@class,'results_links')]");

        $out = [];
        foreach ($nodes as $node) {
            $titleNode   = $xp->query(".//a[contains(@class,'result__a')]", $node)->item(0);
            $snippetNode = $xp->query(".//*[contains(@class,'result__snippet')]", $node)->item(0);
            if (!$titleNode) continue;
            $href = $titleNode->getAttribute('href');
            // DDG wraps URLs in /l/?uddg=…
            if (preg_match('/[?&]uddg=([^&]+)/', $href, $m)) {
                $href = urldecode($m[1]);
            }
            $out[] = [
                'title'   => trim($titleNode->textContent),
                'url'     => $href,
                'snippet' => $snippetNode ? trim($snippetNode->textContent) : '',
            ];
            if (count($out) >= $limit) break;
        }
        libxml_clear_errors();
        return $out;
    }

    private static function fetchUrl(array $i): array {
        $url = trim((string)($i['url'] ?? ''));
        if (!self::isPublicHttpUrl($url)) return ['error' => 'invalid or non-public url'];

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 12,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS      => 3,
            CURLOPT_USERAGENT      => 'Mozilla/5.0 (compatible; ChurchAI/1.0)',
            CURLOPT_HTTPHEADER     => ['Accept: text/html, text/plain'],
            // Nach Redirects erneut validieren (protocol_int = https/http)
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
        ]);
        $body = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $ctype = strtolower((string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE));
        $finalUrl = curl_getinfo($ch, CURLINFO_EFFECTIVE_URL) ?: $url;
        curl_close($ch);

        if ($http < 200 || $http >= 400) return ['error' => "HTTP $http"];
        if ($ctype && !preg_match('~^(text/|application/(xhtml|json|xml))~', $ctype)) {
            return ['error' => 'unsupported content-type: ' . $ctype];
        }
        // Redirect-Ziel nochmal validieren (SSRF via Redirect)
        if (!self::isPublicHttpUrl($finalUrl)) return ['error' => 'redirect to non-public url blocked'];

        $text = self::htmlToText($body);
        if (mb_strlen($text) > 8000) $text = mb_substr($text, 0, 8000) . "\n…[truncated]";
        return [
            'url'     => $finalUrl,
            'length'  => mb_strlen($text),
            'content' => $text,
        ];
    }

    /** SSRF-Schutz analog /admin/api/hooks.php */
    private static function isPublicHttpUrl(string $url): bool {
        $parsed = parse_url($url);
        if (!$parsed || !isset($parsed['scheme'], $parsed['host'])) return false;
        if (!in_array(strtolower($parsed['scheme']), ['https', 'http'], true)) return false;
        $host = strtolower($parsed['host']);
        if (in_array($host, ['localhost', 'localhost.localdomain', '0.0.0.0', '::1'], true)) return false;
        $ip = gethostbyname($host);
        if (filter_var($ip, FILTER_VALIDATE_IP)) {
            if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                return false;
            }
        }
        return true;
    }

    private static function stripTags(string $s): string {
        return trim(preg_replace('/\s+/', ' ', strip_tags($s)));
    }

    /** Wandelt HTML in lesbaren Text um — entfernt script/style, reduziert Whitespace. */
    private static function htmlToText(string $html): string {
        // BOM + Script/Style raus
        $html = preg_replace('~<(script|style|noscript|template)\b[^>]*>.*?</\1>~is', ' ', $html);
        // Nav/Footer/Header-Regionen reduzieren (grobe Heuristik)
        $html = preg_replace('~<(nav|footer|aside)\b[^>]*>.*?</\1>~is', ' ', $html);
        // Block-Level: Zeilenumbrüche einfügen
        $html = preg_replace('~</(p|div|li|tr|h[1-6]|br|section|article)\s*/?>~i', "\n", $html);
        $html = preg_replace('~<br\s*/?>~i', "\n", $html);
        $text = strip_tags($html);
        $text = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = preg_replace("/[ \t]+/", ' ', $text);
        $text = preg_replace("/\n{3,}/", "\n\n", $text);
        return trim($text);
    }
}
