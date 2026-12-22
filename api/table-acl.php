<?php
/**
 * api/table-acl.php — rollenbasierte Zugriffskontrolle pro Tabelle.
 *
 * Wird von db-proxy.php vor jedem CRUD-Request aufgerufen. Liefert 403, wenn
 * die aktuelle Session nicht berechtigt ist.
 *
 * Policy-Format pro Tabelle:
 *   'read'   => 'all'    | 'admin' | 'self' | callable
 *   'create' => 'admin'  | 'all'   | 'self' | 'archive_editor' | callable
 *   'update' => 'admin'  | 'all'   | 'self' | 'archive_editor' | callable
 *   'delete' => 'admin'  | 'all'   | 'self' | 'archive_editor' | callable
 *
 * 'archive_editor' = Admin ODER Archiv-Pfleger (Complete/MusicEditor) — die reine
 * `Archive`-Permission gibt nur Lesezugriff (siehe aclCanEditArchive()).
 *
 * 'self' bedeutet: der Record gehört dem eingeloggten User (BenutzerID == session.user.id)
 * callable($method, $fields, $id) → bool|void
 *
 * Tabellen ohne Policy (aclDefaultPolicy): LESEN 'deny', SCHREIBEN nur Admin. Fehlt in einer Policy
 * ein Key, gilt derselbe Default. Seit 18.10.2026 ist Lesen nicht mehr von sich aus erlaubt: eine neue
 * Tabelle, die das Frontend ueber db-proxy/preload liest, braucht hier eine Zeile mit 'read' (meist
 * 'all') — scripts/tests/test-table-acl-frontend.php prueft das gegen den Quelltext, und db-proxy
 * schreibt fuer eine vergessene Tabelle "[table-acl] read denied by default" ins error_log
 * (aclLogDefaultDeny). Lesen 'deny' gilt auch fuer Admins.
 * Absences wird nicht hier behandelt (absences-helper.php), steht daher mit 'all' in der Liste.
 */

if (!function_exists('authorizeTableRequest')) {

    function aclIsAdmin(): bool {
        return !empty($_SESSION['user']['permissions']['Admin']);
    }

    /**
     * Darf Archiv-Inhalte (Werke, Komponisten, Dateien, Links) ÄNDERN?
     * Die Permission `Archive` gibt nur den Tab frei = NUR LESEN. Schreiben darf,
     * wer Admin ist oder das Archiv pflegt (Permission `Complete` = „Archive editing", Music Editor).
     */
    function aclCanEditArchive(): bool {
        $perms = $_SESSION['user']['permissions'] ?? [];
        return !empty($perms['Admin']) || !empty($perms['MusicEditor']) || !empty($perms['Complete']);
    }

    /** Budget-Pflege: Admin oder Permission `Budget` (Budget-Tab, Check Requests, Reimbursements). */
    function aclHasBudget(): bool {
        $perms = $_SESSION['user']['permissions'] ?? [];
        return !empty($perms['Admin']) || !empty($perms['Budget']);
    }
    /** Privat-Einkommen: nur wer die Permission `Privat` hat (auch Admins nicht automatisch). */
    function aclHasPrivat(): bool {
        return !empty($_SESSION['user']['permissions']['Privat']);
    }
    function aclUserId(): int {
        return (int)($_SESSION['user']['id'] ?? 0);
    }

    /**
     * Policies. "admin" = nur Admin, "all" = jeder angemeldete User, "self" = nur eigener Record.
     * Default pro Methode (falls Key fehlt): aclDefaultPolicy() — 'deny' für read, 'admin' für create/update/delete.
     */
    function tableAclPolicies(): array {
        return [
            // ── Stammdaten, die das Frontend beim Start laedt (preload) oder je Modul ueber db-proxy liest:
            //    lesen alle Angemeldeten (Zeilenfilter fuer Benutzer/AppConfig und die Row-Scope-Tabellen
            //    bleiben), schreiben nur Admin, soweit unten nichts anderes steht.
            'Dienste'          => ['read' => 'all', 'create' => 'admin_or_schoolservice_typ10', 'update' => 'admin_or_schoolservice_typ10', 'delete' => 'admin_or_schoolservice_typ10'],
            'ServiceTypes'     => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'ServiceTemplates' => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'ServiceChoirs'    => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'ServiceMusicians' => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],   // Dashboard
            'DayMarkers'       => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'Choirs'           => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'ChoirMembers'     => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'VoiceParts'       => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'LiturgicalCalendar' => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'Language'         => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            // Rollen-/Self-Logik steckt in absences-helper.php (läuft in db-proxy vorher); lesen alle.
            'Absences'         => ['read' => 'all', 'create' => 'all', 'update' => 'all', 'delete' => 'all'],
            // Sensible Stammdaten — CUD nur Admin
            // Benutzer: Selbst-Update nur Profilfelder (aclBenutzerSelfFields) — nie Rechte, Rollen, Honorare
            'Benutzer'         => ['read' => 'all', 'create' => 'admin', 'update' => 'benutzer_update', 'delete' => 'admin'],
            'AppConfig'        => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            // Privat-Einkommen des Music Directors: nur mit Permission `Privat` (lesen UND schreiben)
            'PrivatEinkommen'  => ['read' => 'privat', 'create' => 'privat', 'update' => 'privat', 'delete' => 'privat'],
            // Meetings: jeder legt eigene an; lesen nur Ersteller + geteilt (Row-Scope, aclMeetingVisible)
            'Meetings'         => ['read' => 'all', 'create' => 'meeting_write', 'update' => 'meeting_write', 'delete' => 'meeting_write'],
            'AutomationDrafts' => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            // Timesheets/Check Requests: Nicht-Admins NUR über api/timesheets.php (eigene Zettel,
            // Status und Unterschriften werden dort erzwungen). Unterschriften nie über den Proxy.
            'PayCodes'         => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'PayrollProfiles'  => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'PayPeriods'       => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'TimesheetLinks'   => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/timesheet-link.php
            'UserPrefs'        => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/user-prefs.php
            'ServiceRequests'  => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/service-requests.php
            'Applicants'       => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/auditions.php
            'ApplicantActivity' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/auditions.php
            'ConcertOrganizations' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/concerts.php
            'Concerts'         => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/concerts.php
            'ConcertDates'     => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/concerts.php
            'ConcertDocuments' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/concerts.php
            'ConcertActivity'  => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/concerts.php
            'Patrons'          => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/patrons.php
            'PatronDonations'  => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/patrons.php
            'PatronActivity'   => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/patrons.php
            'Scholars'         => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/scholars.php
            'ScholarLessons'   => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/scholars.php
            'ScholarDocuments' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/scholars.php
            'W9Documents'      => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/w9.php (verschlüsselte W-9)
            'W9AccessLog'      => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/w9.php
            'ScholarActivity'  => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/scholars.php
            'Prayers'          => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/prayers.php
            'Instruments'      => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/instruments-maintenance.php (Instrumenten-Kartei)
            'InstrumentService' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/instruments-maintenance.php
            'InstrumentDocuments' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/instruments-maintenance.php
            'InstrumentActivity' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/instruments-maintenance.php
            // Notes of this church on pages of the user manual: only through api/help.php, which
            // checks that the page exists, lets administrators write and renders the text safely.
            'HelpNotes'        => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],
            'ChoirTraditions'  => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/choir-traditions.php
            'EmployeeDatabase' => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/employee-database.php (Sätze)
            'PrayerFiles'      => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/prayers.php
            'VaultMembers'     => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/vault.php (Passwort-Tresor)
            'VaultItems'       => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/vault.php (Passwort-Tresor)
            'VaultSecondFactor'=> ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/vault.php (Passwort-Tresor)
            'VaultPasskeys'    => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/vault.php (Passwort-Tresor)
            'VaultLog'         => ['read' => 'deny', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],   // nur api/vault.php (Passwort-Tresor)
            'Timesheets'       => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'TimesheetLines'   => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'UserSignatures'   => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'ChoirStaff'       => ['read' => 'admin', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            // ShareLinks liest nur login-session-lib.php (Tabellenliste der Sitzung), kein Browser: Lesen bleibt Default (deny)
            'ShareLinks'       => ['create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],

            // ── Archiv: lesen darf jeder mit `Archive`-Permission, ÄNDERN nur Admin
            //    bzw. Archiv-Pfleger (Complete/MusicEditor) — siehe aclCanEditArchive().
            //    Löschen von Werken bleibt bewusst Admin-only.
            'Works'         => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'archive_editor', 'delete' => 'admin'],
            'Composer'      => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'archive_editor', 'delete' => 'admin'],
            'Files'         => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'archive_editor', 'delete' => 'archive_editor'],
            'ExternalLinks' => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'archive_editor', 'delete' => 'archive_editor'],
            'Hymnals'       => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'admin', 'delete' => 'admin'],
            'Tunes'         => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'admin', 'delete' => 'admin'],
            'WishlistItems' => ['read' => 'all', 'create' => 'archive_editor', 'update' => 'archive_editor', 'delete' => 'archive_editor'],
            // Archiv-Stammdaten (Settings-Panels) — nur Admin
            'Category'  => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'FileTypes' => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],

            // Budget — Schreiben nur Admin oder Permission `Budget` (vorher 'all': jeder
            // eingeloggte User konnte per db-proxy Beträge/Paid ändern oder Zeilen löschen).
            // BudgetItems bleibt für alle LESBAR (Payments braucht die eigenen Payroll-Zeilen),
            // gefiltert per Row-Scope (filterRowsForUser). Budget/BudgetSubCategory/BudgetPlan: altes System, entfernt 18.10.2026.
            'BudgetItems'             => ['read' => 'all', 'create' => 'admin_or_budget', 'update' => 'admin_or_budget', 'delete' => 'admin_or_budget'],
            // Budget New (Kontenplan + Budget-Positionen, seit 30.09.2026 neben dem alten Budget): nur Budget-Pflege
            'BudgetAccounts'          => ['read' => 'admin_or_budget', 'create' => 'admin_or_budget', 'update' => 'admin_or_budget', 'delete' => 'admin_or_budget'],
            'BudgetLines'             => ['read' => 'admin_or_budget', 'create' => 'admin_or_budget', 'update' => 'admin_or_budget', 'delete' => 'admin_or_budget'],
            'BudgetAreas'             => ['read' => 'admin_or_budget', 'create' => 'admin_or_budget', 'update' => 'admin_or_budget', 'delete' => 'admin_or_budget'],
            'BudgetLinePlan'          => ['read' => 'admin_or_budget', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],   // wie BudgetPlan
            // Zahlungsempfänger: seit 30.09.2026 stellt JEDER Benutzer Check Requests → alle dürfen
            // lesen und neue Empfänger anlegen, ändern/löschen bleibt Budget-Pflege.
            'CheckPayees'             => ['read' => 'all', 'create' => 'all', 'update' => 'admin_or_budget', 'delete' => 'admin_or_budget'],
            // Check Requests (Tabellen heißen noch Reimbursement…): jeder sieht die eigenen, der Music
            // Director/Admin alle (Row-Scope crFilterRows). Schreiben nur Besitzer offener Entwürfe,
            // Status/Unterschrift nur über api/check-requests.php (check-request-lib.php).
            'ReimbursementDrafts'     => ['read' => 'all', 'create' => 'cr_draft_write', 'update' => 'cr_draft_write', 'delete' => 'cr_draft_write'],
            'ReimbursementDraftItems' => ['read' => 'all', 'create' => 'cr_item_write', 'update' => 'cr_item_write', 'delete' => 'cr_item_write'],
            // Belege nur über api/reimbursement-receipts.php (prüft dieselben Rechte)
            'ReimbursementReceipts'   => ['read' => 'all', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],

            // Self-only: eigene Erinnerungen (Glocke). Gelesen werden sie ueber api/reminders.php, nicht per db-proxy
            'Reminders'         => ['create' => 'self', 'update' => 'self', 'delete' => 'self'],

            // Aufgaben: lesen nur, wer sie sehen darf (Row-Scope unten, aclTodoVisible);
            // ändern/löschen Ersteller + Admin, Zugewiesene nur den Status (aclTodoWrite).
            'ToDo'              => ['read' => 'all', 'create' => 'todo_write', 'update' => 'todo_write', 'delete' => 'todo_write'],
            // To-Do-Listen (Meeting-Agenden, Bereiche): wie Aufgaben — Besitzer oder Admin ändern
            'TodoLists'         => ['read' => 'all', 'create' => 'todolist_write', 'update' => 'todolist_write', 'delete' => 'todolist_write'],

            // System-Logs — niemand darf aus dem Frontend schreiben
            '_activity_log' => ['read' => 'admin', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],
            '_ai_log'       => ['read' => 'admin', 'create' => 'deny', 'update' => 'deny', 'delete' => 'deny'],
            '_tune_not_duplicate'     => ['create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],

            // Noch in ShareLinks (die Tabellenliste, die der Browser beim Start laedt), aber von keinem Code mehr
            // gelesen: altes Budget (abgeloest 18.10.2026 durch BudgetAccounts/BudgetLines) und Reste aus St. Ignatius
            // (Availability, Worship-Aid-Vorlagen, Dokumenttypen). Ausdruecklich deny, damit preload sie still
            // ueberspringt statt sie als "vergessen" ins Log zu schreiben.
            'Budget'            => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'BudgetSubCategory' => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'BudgetPlan'        => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'Verfuegbarkeiten'  => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'VorlageWorshipaid' => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
            'DocumentTypes'     => ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'],
        ];
    }

    // ============================================================
    // ROW-LEVEL READ SCOPING (Budget-Tabellen)
    //
    // BudgetItems ist per Policy 'all' lesbar —
    // ohne Row-Scope sähe jeder eingeloggte User die Payroll ALLER
    // Section Leader. Deshalb: GET-Listen für Nicht-Admins ohne
    // `Budget`-Permission auf die eigenen Zeilen einschränken.
    // Genutzt von db-proxy.php (GET) UND preload.php (Batch).
    // ============================================================

    /** Tabellen, deren GET-Antworten zeilenweise gescoped werden. */
    function aclRowScopedTables(): array {
        return ['BudgetItems', 'ToDo', 'TodoLists', 'Meetings', 'ReimbursementDrafts', 'ReimbursementDraftItems', 'ReimbursementReceipts'];
    }

    // ============================================================
    // TODO — eine Regel fuer Web (db-proxy/preload) und App (api/app-todos.php)
    //   sehen:   Admin; Ersteller; Zugewiesener; geteilt mit „all" oder einem eigenen Chor
    //   ändern:  Admin oder Ersteller (alle Felder, Owner bleibt)
    //   Status:  zusätzlich der Zugewiesene — aber nur das Feld Status
    //   löschen: Admin oder Ersteller
    // ============================================================
    /** Benutzer-IDs, deren zugewiesene Aufgaben $uid mitliest (Benutzer.TodoWatch, Migration 166). */
    function aclTodoWatch(int $uid): array {
        static $cache = [];
        if ($uid <= 0) return [];
        if (!array_key_exists($uid, $cache)) {
            try {
                require_once __DIR__ . '/db.php';
                $st = getDB()->prepare("SELECT TodoWatch FROM Benutzer WHERE id = ? LIMIT 1");
                $st->execute([$uid]);
                $cache[$uid] = array_values(array_filter(array_map('intval', explode(',', (string)$st->fetchColumn()))));
            } catch (\Throwable $e) {
                $cache[$uid] = [];   // Spalte fehlt (Migration 166 noch nicht gelaufen)
            }
        }
        return $cache[$uid];
    }

    function aclTodoVisible(array $row, int $uid, array $choirIds, bool $isAdmin): bool {
        if ($isAdmin) return true;
        if ($uid <= 0) return false;
        if ((int)aclRowField($row, 'Owner') === $uid) return true;
        if ((int)aclRowField($row, 'AssignedTo') === $uid) return true;
        $assigned = (int)aclRowField($row, 'AssignedTo');
        if ($assigned > 0 && in_array($assigned, aclTodoWatch($uid), true)) return true;   // mitlesen (z. B. Leitung → Assistenz)
        $shared = strtolower(trim((string)aclRowField($row, 'SharedWith')));
        if ($shared === '') return false;
        if ($shared === 'all') return true;
        foreach (explode(',', $shared) as $t) {
            if (preg_match('/^choir:(\d+)$/', trim($t), $m) && in_array((int)$m[1], $choirIds, true)) return true;
        }
        return false;
    }

    function aclTodoCanEdit(array $row, int $uid, bool $isAdmin): bool {
        return $isAdmin || ($uid > 0 && (int)aclRowField($row, 'Owner') === $uid);
    }

    /** Darf $fields auf die bestehende Aufgabe $row geschrieben werden? */
    function aclTodoCanWriteFields(array $row, array $fields, int $uid, bool $isAdmin): bool {
        if ($isAdmin) return true;
        if (aclTodoCanEdit($row, $uid, false)) {
            // Ersteller darf die Aufgabe nicht an jemand anderen „verschenken"
            return !array_key_exists('Owner', $fields) || (int)$fields['Owner'] === $uid;
        }
        $isAssignee = $uid > 0 && (int)aclRowField($row, 'AssignedTo') === $uid;
        return $isAssignee && $fields && !array_diff(array_keys($fields), ['Status']);
    }

    /** Aktive Chor-IDs eines Users (fuer „geteilt mit Chor"). */
    function aclUserChoirIds(int $uid): array {
        if ($uid <= 0) return [];
        try {
            require_once __DIR__ . '/db.php';
            $st = getDB()->prepare("SELECT DISTINCT ChoirID FROM ChoirMembers WHERE BenutzerID = ? AND Active = 1 AND ChoirID IS NOT NULL");
            $st->execute([$uid]);
            return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** POST/PUT/DELETE auf ToDo ueber db-proxy. */
    function aclTodoWrite(string $method, ?array $fields, $id): bool {
        $uid = aclUserId();
        $isAdmin = aclIsAdmin();
        if ($method === 'POST') {
            // Neue Aufgabe gehoert immer dem, der sie anlegt
            return $isAdmin || ($uid > 0 && (int)($fields['Owner'] ?? 0) === $uid);
        }
        if ($id === null || $id === '') return false;
        try {
            require_once __DIR__ . '/db.php';
            $st = getDB()->prepare("SELECT Owner, AssignedTo FROM ToDo WHERE id = ? LIMIT 1");
            $st->execute([(int)$id]);
            $row = $st->fetch(PDO::FETCH_ASSOC);
        } catch (\Throwable $e) {
            return false;
        }
        if (!$row) return $isAdmin;
        if ($method === 'DELETE') return aclTodoCanEdit($row, $uid, $isAdmin);
        return aclTodoCanWriteFields($row, is_array($fields) ? $fields : [], $uid, $isAdmin);
    }

    /** POST/PUT/DELETE auf TodoLists: anlegen für sich selbst; ändern/löschen Besitzer oder Admin. */
    function aclTodoListWrite(string $method, ?array $fields, $id): bool {
        $uid = aclUserId();
        $isAdmin = aclIsAdmin();
        if ($method === 'POST') return $isAdmin || ($uid > 0 && (int)($fields['Owner'] ?? 0) === $uid);
        if ($id === null || $id === '') return false;
        try {
            require_once __DIR__ . '/db.php';
            $st = getDB()->prepare("SELECT Owner FROM TodoLists WHERE id = ? LIMIT 1");
            $st->execute([(int)$id]);
            $owner = $st->fetchColumn();
        } catch (\Throwable $e) {
            return false;
        }
        if ($owner === false) return $isAdmin;
        if (!$isAdmin && (int)$owner !== $uid) return false;
        return $isAdmin || !is_array($fields) || !array_key_exists('Owner', $fields) || (int)$fields['Owner'] === $uid;
    }

    /** GET-Listen von ToDo auf sichtbare Aufgaben einschraenken. $choirIds injizierbar (Tests). */
    function aclFilterTodoRows(array $rows, ?array $user, ?array $choirIds = null): array {
        $isAdmin = !empty($user['permissions']['Admin']);
        if ($isAdmin) return $rows;
        $uid = (int)($user['id'] ?? 0);
        $choirIds = $choirIds ?? aclUserChoirIds($uid);
        return array_values(array_filter($rows, fn($row) => aclTodoVisible($row, $uid, $choirIds, false)));
    }

    // ============================================================
    // MEETINGS — persoenliche Terminverwaltung (Year Calendar, Kalender-Feed, App) · OLQA 27.09.2026
    //   sehen:   Ersteller (Owner) und wer in SharedWith steht: user:<id>, staff (Benutzer.Staff),
    //            choir:<id> (aktive Chorgruppe), all. KEIN Admin-Durchgriff — private Termine
    //            bleiben privat. Alte Zeilen ohne Owner: nur Admin/Year-Calendar-Pfleger.
    //   aendern/loeschen: Ersteller; Serientermine (TemplateID) zusaetzlich Admin/Year-Calendar-Pfleger.
    // ============================================================
    function aclUserIsStaff(int $uid): bool {
        if ($uid <= 0) return false;
        try {
            require_once __DIR__ . '/db.php';
            $st = getDB()->prepare("SELECT Staff FROM Benutzer WHERE id = ? LIMIT 1");
            $st->execute([$uid]);
            return (int)$st->fetchColumn() === 1;
        } catch (\Throwable $e) {
            return false;
        }
    }

    function aclMeetingVisible(array $row, int $uid, array $choirIds, bool $isStaff, bool $isMaintainer = false): bool {
        $owner = (int)aclRowField($row, 'Owner');
        if ($owner <= 0) return $isMaintainer;
        if ($uid > 0 && $owner === $uid) return true;
        foreach (explode(',', strtolower((string)aclRowField($row, 'SharedWith'))) as $t) {
            $t = trim($t);
            if ($t === '') continue;
            if ($t === 'all') return true;
            if ($t === 'staff' && $isStaff) return true;
            if ($uid > 0 && preg_match('/^user:(\d+)$/', $t, $m) && (int)$m[1] === $uid) return true;
            if (preg_match('/^choir:(\d+)$/', $t, $m) && in_array((int)$m[1], $choirIds, true)) return true;
        }
        return false;
    }

    function aclMeetingCanEdit(array $row, int $uid, bool $isMaintainer): bool {
        $owner = (int)aclRowField($row, 'Owner');
        if ($uid > 0 && $owner === $uid) return true;
        return $isMaintainer && ((int)aclRowField($row, 'TemplateID') > 0 || $owner <= 0);
    }

    /** POST/PUT/DELETE auf Meetings ueber db-proxy. */
    function aclMeetingWrite(string $method, ?array $fields, $id): bool {
        $uid = aclUserId();
        if ($uid <= 0) return false;
        $maint = aclIsAdmin();
        // Neuer Termin gehoert immer dem, der ihn anlegt
        if ($method === 'POST') return (int)($fields['Owner'] ?? 0) === $uid;
        if ($id === null || $id === '') return false;
        try {
            require_once __DIR__ . '/db.php';
            $st = getDB()->prepare("SELECT Owner, TemplateID FROM Meetings WHERE id = ? LIMIT 1");
            $st->execute([(int)$id]);
            $row = $st->fetch(PDO::FETCH_ASSOC);
        } catch (\Throwable $e) {
            return false;
        }
        if (!$row) return $maint;
        if (!aclMeetingCanEdit($row, $uid, $maint)) return false;
        // Termin nicht an jemand anderen „verschenken"
        if (is_array($fields) && array_key_exists('Owner', $fields) && (int)$fields['Owner'] !== (int)$row['Owner']) return false;
        return true;
    }

    /** GET-Listen von Meetings auf die fuer diesen User sichtbaren einschraenken. */
    function aclFilterMeetingRows(array $rows, ?array $user): array {
        $uid = (int)($user['id'] ?? 0);
        $perms = $user['permissions'] ?? [];
        $maint = !empty($perms['Admin']);
        $choirIds = aclUserChoirIds($uid);
        $isStaff = aclUserIsStaff($uid);
        return array_values(array_filter($rows, fn($r) => aclMeetingVisible($r, $uid, $choirIds, $isStaff, $maint)));
    }

    /** Geteilte Payroll-Subkategorien, die jeder Leader zum Rendern braucht (Payments.js).
     *  „Section Leaders" ist seit der Zusammenlegung EINE gemeinsame Subkategorie — die
     *  Personen-Trennung läuft über BudgetItems.BenutzerID, nicht mehr über den Subkat-Namen. */
    function aclSharedSubCategoryNames(): array {
        return ['section leaders', 'cantors', 'organists', 'extra services'];
    }

    /** Namen normalisieren: trim, Whitespace kollabieren, lowercase. */
    function aclNormalizeName(?string $s): string {
        return strtolower(trim(preg_replace('/\s+/u', ' ', (string)$s)));
    }

    /** Feld aus Ninox-Shape ({id, fields:{...}}) ODER flachem Row lesen. */
    function aclRowField(array $row, string $field) {
        if (isset($row['fields']) && is_array($row['fields'])) {
            return $row['fields'][$field] ?? null;
        }
        return $row[$field] ?? null;
    }

    /** Darf dieser User Budget-Tabellen ungefiltert lesen? */
    function aclUserSeesAllBudgetRows(?array $user): bool {
        if (!is_array($user)) return false;
        $perms = $user['permissions'] ?? [];
        return !empty($perms['Admin']) || !empty($perms['Budget']);
    }

    /**
     * Post-Query-Filter: schränkt GET-Listen von BudgetItems
     * für Nicht-Admins ohne Budget-Permission auf eigene Zeilen ein.
     *
     * - BudgetItems: eigene Zeilen per BenutzerID; Alt-Items ohne BenutzerID
     *   per Name in der Beschreibung. Ohne identifizierbare Eigentuemerschaft
     *   bleibt die Zeile unsichtbar (fail-closed).
     *
     * @param array      $rows Records (Ninox-Shape {id, fields} oder flach)
     * @param array|null $user Session-User ($_SESSION['user'])
     */
    function filterRowsForUser(string $table, array $rows, ?array $user): array {
        $table = aclCanonicalTableName($table);
        if ($table === 'Benutzer') return aclSanitizeBenutzerRows($rows, $user);
        if ($table === 'AppConfig') return aclFilterAppConfigRows($rows, $user);
        if (!in_array($table, aclRowScopedTables(), true)) return $rows;
        if ($table === 'ToDo' || $table === 'TodoLists') return aclFilterTodoRows($rows, $user);   // gleiche Sichtbarkeit
        if ($table === 'Meetings') return aclFilterMeetingRows($rows, $user);
        if (str_starts_with($table, 'Reimbursement')) {   // Check Requests: eigene bzw. alle für den Genehmiger
            require_once __DIR__ . '/check-request-lib.php';
            return crFilterRows($table, $rows, $user);
        }
        if (aclUserSeesAllBudgetRows($user)) return $rows;

        $userId = (int)($user['id'] ?? 0);
        $fullName = aclNormalizeName(($user['vorname'] ?? '') . ' ' . ($user['nachname'] ?? ''));
        // BudgetItems: eigene Zeilen per BenutzerID; Alt-Items ohne BenutzerID per Name in der Beschreibung.
        // fail-closed: ohne identifizierbare Eigentümerschaft NICHT sichtbar.
        return array_values(array_filter($rows, function ($row) use ($userId, $fullName) {
            $bid = aclRowField($row, 'BenutzerID');
            if ($bid !== null && $bid !== '') return $userId > 0 && (int)$bid === $userId;
            if ($fullName === '') return false;
            $desc = aclNormalizeName((string)aclRowField($row, 'Beschreibung'));
            return str_contains($desc, $fullName);
        }));
    }

    function tableOwnerField(string $table): ?string {
        static $map = [
            'Reminders'         => 'BenutzerID',
            'Benutzer'          => 'id',
        ];
        return $map[aclCanonicalTableName($table)] ?? null;
    }

    function aclDeny(string $reason, string $code): void {
        http_response_code(403);
        die(json_encode(['error' => $reason, 'code' => $code]));
    }

    function aclOwnerIsSelf(string $table, ?array $fields, $id): bool {
        $ownerField = tableOwnerField($table);
        if (!$ownerField) return false;
        $uid = aclUserId();
        if ($uid === 0) return false;

        // Update/Delete: maßgeblich ist der BESTEHENDE Record hinter der URL-id. Ein Owner-Feld im
        // Body darf den Record nicht umhängen (und ein Body-`id` nichts vortäuschen — sql-client
        // ignoriert es und schreibt in die URL-id).
        if ($id !== null && $id !== '') {
            if (is_array($fields) && $ownerField !== 'id' && array_key_exists($ownerField, $fields)
                && (int)$fields[$ownerField] !== $uid) {
                return false;
            }
            try {
                require_once __DIR__ . '/db.php';
                $pdo = getDB();
                $col = $ownerField === 'id' ? 'id' : $ownerField;
                $stmt = $pdo->prepare("SELECT `$col` FROM `$table` WHERE id = ? LIMIT 1");
                $stmt->execute([(int)$id]);
                $val = $stmt->fetchColumn();
                return $val !== false && (int)$val === $uid;
            } catch (\Throwable $e) {
                return false;
            }
        }

        // Create: Owner-Feld im Payload muss der eigene User sein
        if (is_array($fields) && array_key_exists($ownerField, $fields)) {
            return (int)$fields[$ownerField] === $uid;
        }
        return false;
    }

    // ============================================================
    // BENUTZER — Selbst-Update nur Profilfelder, sensible Felder nie ausliefern
    // ============================================================

    /**
     * Felder, die ein Nicht-Admin am EIGENEN Benutzer ändern darf (Dashboard-Profil).
     * Passwort und Kalender-Token laufen seit 18.10.2026 über eigene Endpunkte (api/change-password.php,
     * api/calendar-token.php): altes Passwort nötig, Hash und Token entstehen serverseitig.
     */
    function aclBenutzerSelfFields(): array {
        return ['Geburtstag', 'Address', 'Phone', 'ProfilePhoto'];
    }

    function aclBenutzerUpdate(?array $fields, $id): bool {
        if (aclIsAdmin()) return true;
        $uid = aclUserId();
        if ($uid === 0 || $id === null || $id === '' || (int)$id !== $uid) return false;
        if (!is_array($fields) || !$fields) return false;
        $allowed = aclBenutzerSelfFields();
        foreach (array_keys($fields) as $f) {
            if (!in_array($f, $allowed, true)) return false;
        }
        return true;
    }

    /** Nie an den Browser: Passwort-Hash und Reset-Token. */
    function aclBenutzerSecretFields(): array {
        return ['Passwort', 'ResetToken', 'ResetTokenExpires'];
    }

    /**
     * Spalten, die dieser User in FREMDEN Benutzer-Zeilen nicht sehen darf: Secrets,
     * Kalender-Token, Honorare (außer Admin/Budget). Auch für das KI-Tool count_records.
     */
    function aclBenutzerHiddenColumns(?array $user): array {
        $perms = $user['permissions'] ?? [];
        $hidden = array_merge(aclBenutzerSecretFields(), ['CalendarToken']);
        if (empty($perms['Admin']) && empty($perms['Budget'])) {
            $hidden[] = 'FeeRehearsal';
            $hidden[] = 'FeeService';
        }
        if (empty($perms['Admin'])) array_push($hidden, 'AdminNotes', 'SubRating', 'SubComment');   // interne Notizen (216) + Aushilfen-Ampel (232) nur für Admins
        return $hidden;
    }

    /**
     * Benutzer-Zeilen für die Auslieferung bereinigen: Secrets für alle weg; Kalender-Token nur
     * in der eigenen Zeile; Honorare nur für Admin/Budget oder die eigene Zeile.
     */
    function aclSanitizeBenutzerRows(array $rows, ?array $user): array {
        $uid = (int)($user['id'] ?? 0);
        $secret = aclBenutzerSecretFields();
        $hiddenForeign = aclBenutzerHiddenColumns($user);
        foreach ($rows as &$row) {
            $own = $uid > 0 && (int)($row['id'] ?? 0) === $uid;
            $strip = $own ? $secret : $hiddenForeign;
            if ($own && empty($user['permissions']['Admin'])) array_push($strip, 'AdminNotes', 'SubRating', 'SubComment');   // auch nicht in der eigenen Zeile
            foreach ($strip as $f) {
                if (isset($row['fields']) && is_array($row['fields'])) unset($row['fields'][$f]);
                unset($row[$f]);
            }
        }
        unset($row);
        return $rows;
    }

    // ============================================================
    // APPCONFIG — interne Schlüssel nur für Admins lesbar
    // ============================================================
    function aclAppConfigSecretKey(string $key): bool {
        $k = strtolower($key);
        if (in_array($k, ['automation_style_examples', 'worshipaid_token', 'ai_insights_cache'], true)) return true;
        return (bool)preg_match('/(secret|api_key|apikey|password|_token$)/', $k);
    }

    /** Standard-Honorare (payroll_fee_*) nur für Admin/Budget — wie die persönlichen Sätze in Benutzer. */
    function aclAppConfigFeeKey(string $key): bool {
        return str_starts_with(strtolower($key), 'payroll_fee_');
    }

    function aclFilterAppConfigRows(array $rows, ?array $user): array {
        if (!empty($user['permissions']['Admin'])) return $rows;
        $seesFees = !empty($user['permissions']['Budget']);
        return array_values(array_filter($rows, function ($row) use ($seesFees) {
            $key = (string)(aclRowField($row, 'Key') ?? '');
            return !aclAppConfigSecretKey($key) && ($seesFees || !aclAppConfigFeeKey($key));
        }));
    }

    /**
     * Tabellenname in der Schreibweise, die der Code verwendet ('benutzer' → 'Benutzer').
     *
     * Vergleiche wie `$table === 'Benutzer'` greifen nur bei exakt dieser Schreibweise. MariaDB
     * dagegen findet die Tabelle mit lower_case_table_names=1 in jeder — und führt sie in
     * information_schema dann klein ('benutzer'). Das Schema liefert die Schreibweise aus dem
     * Code also nicht; sie kommt aus den Namen, für die es hier Regeln gibt. Tabellen ohne
     * Regel bleiben, wie sie angefragt wurden (für sie gibt es auch keinen Vergleich).
     *
     * Neuer wörtlicher Vergleich auf einen Tabellennamen → die Tabelle braucht einen Eintrag in
     * tableAclPolicies() oder aclRowScopedTables() (prüft test-table-acl-defaults.php).
     */
    function aclCanonicalTableName(string $table): string {
        static $names = null;
        if ($names === null) {
            $names = [];
            foreach (array_merge(array_keys(tableAclPolicies()), aclRowScopedTables()) as $name) {
                $names[strtolower($name)] = $name;
            }
        }
        return $names[strtolower($table)] ?? $table;
    }

    /**
     * Policy einer Tabelle, Groß-/Kleinschreibung egal (isAllowedTable und isAbsencesTable
     * sind es auch). Unbekannte Tabelle → leere Policy = Defaults (aclDefaultPolicy: lesen niemand, schreiben Admin).
     */
    function tableAclPolicyFor(string $table): array {
        return tableAclPolicies()[aclCanonicalTableName($table)] ?? [];
    }

    /**
     * Regel je Methode, wenn die Policy einer Tabelle keine nennt. Lesen ist seit 18.10.2026 'deny':
     * eine Tabelle wird erst lesbar, wenn tableAclPolicies() es sagt (vorher 'all' — jede neue
     * Tabelle war sofort fuer alle Angemeldeten sichtbar, bis jemand eine Zeile eintrug).
     */
    function aclDefaultPolicy(): array {
        return ['read' => 'deny', 'create' => 'admin', 'update' => 'admin', 'delete' => 'admin'];
    }

    /** HTTP-Methode → Policy-Key. */
    function aclMethodKey(string $method): ?string {
        return ['GET' => 'read', 'POST' => 'create', 'PUT' => 'update', 'DELETE' => 'delete'][$method] ?? null;
    }

    /**
     * Die Regel, die fuer $table und $method gilt: aus der Policy, sonst aus aclDefaultPolicy().
     * $explicit sagt, ob die Policy die Regel selbst nennt. null bei einer unbekannten Methode.
     */
    function aclRuleFor(string $table, string $method, ?bool &$explicit = null): ?string {
        $key = aclMethodKey($method);
        if ($key === null) { $explicit = false; return null; }
        $policy = tableAclPolicyFor($table);
        $explicit = array_key_exists($key, $policy);
        return $explicit ? $policy[$key] : aclDefaultPolicy()[$key];
    }

    /**
     * Eine Tabelle, die nur wegen des Lese-Defaults verweigert wurde (keine Policy), kommt EINMAL
     * ins error_log: "[table-acl] read denied by default: <Tabelle> (user <id>)" — hoechstens einmal
     * pro Minute je Tabelle (Marker-Datei in sys_get_temp_dir()), damit eine vergessene Tabelle nach
     * dem Deploy sofort auffaellt, ohne das Log mit jedem Request zu fuellen. Genutzt von db-proxy
     * (authorizeTableRequest) und preload.php.
     */
    function aclLogDefaultDeny(string $table, int $throttleSeconds = 60): void {
        $marker = sys_get_temp_dir() . '/church_acl_denied_' . md5(appRootDirForAcl() . "\0" . strtolower($table));
        $last = @filemtime($marker);
        if ($last !== false && time() - $last < $throttleSeconds) return;
        @touch($marker);
        error_log('[table-acl] read denied by default: ' . $table . ' (user ' . aclUserId() . ')');
    }

    /** App-Ordner fuer den Marker-Namen (mehrere Instanzen teilen sich das Temp-Verzeichnis). */
    function appRootDirForAcl(): string {
        return function_exists('appRootDir') ? appRootDir() : dirname(__DIR__);
    }

    /**
     * Main entry. Wirft 403 oder kehrt silent zurück.
     */
    function authorizeTableRequest(string $table, string $method, ?array $fields, $id): void {
        aclEnforceRestrictions($table, $method, $fields, $id);
        $policy = tableAclPolicyFor($table);

        // Dienste.ReportedAt is the "reported" mark of the license report. Only
        // api/license-report.php sets it (admin only, parish time, never over an existing mark),
        // so it is not writable through db-proxy, for admins either.
        if ($fields && in_array($method, ['POST', 'PUT'], true) && aclCanonicalTableName($table) === 'Dienste') {
            foreach (array_keys($fields) as $key) {
                if (strcasecmp((string)$key, 'ReportedAt') === 0) {
                    aclDeny('Dienste.ReportedAt is set by the license report only', 'FIELD_READONLY');
                }
            }
        }

        $rule = aclRuleFor($table, $method, $explicit);
        if ($rule === null) return;

        if ($rule === 'all') return;
        if ($rule === 'deny') {
            if ($method === 'GET' && !$explicit) {
                // Keine Policy: der neue Lese-Default. Ins Log, damit eine vergessene Tabelle auffaellt.
                aclLogDefaultDeny($table);
                aclDeny("Table $table: no read access (no policy in table-acl.php)", 'TABLE_READ_DENIED');
            }
            aclDeny("Table $table is read-only", 'TABLE_READONLY');
        }
        if ($rule === 'admin') {
            if (aclIsAdmin()) return;
            aclDeny("Table $table: admin rights required", 'TABLE_ADMIN_ONLY');
        }
        if ($rule === 'admin_or_self') {
            if (aclIsAdmin()) return;
            if (aclOwnerIsSelf($table, $fields, $id)) return;
            aclDeny("Table $table: admin or own record only", 'TABLE_ADMIN_OR_SELF');
        }
        if ($rule === 'self') {
            if (aclIsAdmin()) return;
            if (aclOwnerIsSelf($table, $fields, $id)) return;
            aclDeny("Table $table: own record only", 'TABLE_SELF_ONLY');
        }
        if ($rule === 'archive_editor') {
            if (aclCanEditArchive()) return;
            aclDeny("Table $table: archive is read-only for you", 'ARCHIVE_READ_ONLY');
        }
        if ($rule === 'admin_or_schoolservice_typ10') {
            if (aclIsAdmin()) return;
            if (aclSchoolserviceTyp10($method, $fields, $id)) return;
            aclDeny("Table $table: admin or Schoolservice permission only, on records with Auswahl=10", 'TABLE_SCHOOLSERVICE_ONLY');
        }
        if ($rule === 'admin_or_budget') {
            if (aclHasBudget()) return;
            aclDeny("Table $table: admin or Budget permission only", 'TABLE_BUDGET_ONLY');
        }
        if ($rule === 'privat') {
            if (aclHasPrivat()) return;
            aclDeny("Table $table: Privat permission only", 'TABLE_PRIVAT_ONLY');
        }
        if ($rule === 'benutzer_update') {
            if (aclBenutzerUpdate($fields, $id)) return;
            aclDeny("Benutzer: admin only, or own profile fields", 'BENUTZER_SELF_FIELDS_ONLY');
        }
        if ($rule === 'meeting_write') {
            if (aclMeetingWrite($method, $fields, $id)) return;
            aclDeny('Meeting: only its creator may change it', 'MEETING_NOT_ALLOWED');
        }
        if ($rule === 'todolist_write') {
            if (aclTodoListWrite($method, $fields, $id)) return;
            aclDeny('To-do list: only its owner or an admin may change it', 'TODOLIST_NOT_ALLOWED');
        }
        if ($rule === 'cr_draft_write' || $rule === 'cr_item_write') {
            require_once __DIR__ . '/check-request-lib.php';
            if ($rule === 'cr_draft_write' ? crAclDraftWrite($method, $fields, $id) : crAclItemWrite($method, $fields, $id)) return;
            aclDeny('Check request: only open drafts of your own can be changed', 'CHECK_REQUEST_NOT_ALLOWED');
        }
        if ($rule === 'todo_write') {
            if (aclTodoWrite($method, $fields, $id)) return;
            aclDeny("Task: creator or admin only (assignees may only change the status)", 'TODO_NOT_ALLOWED');
        }
        // Unbekannte Regel: lieber sperren als still erlauben
        aclDeny("Table $table: unknown access rule", 'TABLE_ACL_UNKNOWN_RULE');
    }

    /**
     * Ausnahmen für Admins (Benutzer.Restrictions, api/user-restrictions.php) — greifen VOR den Policies:
     *  - Werke gesperrter Archiv-Kategorien (z. B. Orgel) nicht löschen; ihre Dateien nicht löschen;
     *    die Kategorie eines solchen Werks nicht ändern (sonst Umweg: umhängen, dann löschen).
     *  - noDeleteServices: keine Termine (Dienste) löschen.
     *  - noManageUsers: keine Rechte-Spalten (Admin, Modul-Zugriffe, AccessRole, Restrictions) setzen,
     *    keine Benutzer löschen.
     */
    function aclEnforceRestrictions(string $table, string $method, ?array $fields, $id): void {
        if ($method === 'GET') return;
        $uid = aclUserId();
        if ($uid <= 0) return;
        require_once __DIR__ . '/user-restrictions.php';
        $r = userRestrictions($uid);
        if (!hasRestrictions($r)) return;

        if ($r['noDeleteCategories']) {
            $workId = 0;
            if ($table === 'Works' && ($method === 'DELETE' || ($method === 'PUT' && is_array($fields) && array_key_exists('CategoryID', $fields)))) {
                $workId = (int)$id;
            } elseif ($table === 'Files' && $method === 'DELETE' && $id !== null && $id !== '') {
                $st = getDB()->prepare("SELECT WorksID FROM Files WHERE id = ?");
                $st->execute([(int)$id]);
                $workId = (int)$st->fetchColumn();
            }
            if ($workId > 0 && !restrictionAllowsWorkDelete($uid, $workId)) {
                aclDeny('You may not delete pieces of this archive category (e.g. organ pieces).', 'RESTRICTED_CATEGORY');
            }
        }

        if ($r['noDeleteServices'] && $table === 'Dienste' && $method === 'DELETE') {
            aclDeny('You may not delete services.', 'RESTRICTED_SERVICES');
        }

        if ($r['noManageUsers'] && $table === 'Benutzer') {
            if ($method === 'DELETE') aclDeny('Only the music director can delete users.', 'RESTRICTED_USERS');
            if (is_array($fields)) {
                $rights = array_intersect(array_keys($fields), rightsColumns());
                if ($method === 'PUT' && $rights) {
                    // Unveränderte Werte (Formular schickt alle Häkchen mit) sind ok — nur echte Änderungen sperren
                    $st = getDB()->prepare("SELECT * FROM Benutzer WHERE id = ?");
                    $st->execute([(int)$id]);
                    $cur = $st->fetch(PDO::FETCH_ASSOC) ?: [];
                    $rights = array_filter($rights, fn($k) => aclRightValue($k, $fields[$k]) !== aclRightValue($k, $cur[$k] ?? null));
                }
                if ($method === 'POST') {
                    $rights = array_filter($rights, fn($k) => aclRightValue($k, $fields[$k]) !== aclRightValue($k, null));
                }
                if ($rights) aclDeny('Only the music director can change access rights.', 'RESTRICTED_USERS');
            }
        }
    }

    /** Vergleichbarer Wert einer Rechte-Spalte: Modul-Zugriff als 0/1, Ausnahmen normalisiert, Rolle als Text. */
    function aclRightValue(string $col, $v): string {
        if ($col === 'Restrictions') return json_encode(normalizeRestrictions($v));
        if ($col === 'AccessRole') return trim((string)($v ?? ''));
        if ($col === 'HiddenTabs' || $col === 'ForcedTabs') { $k = array_filter(array_map('trim', explode(',', (string)($v ?? '')))); sort($k); return implode(',', $k); }
        return ($v === true || $v === 1 || $v === '1' || $v === 'true') ? '1' : '0';
    }

    /**
     * Erlaubt Schoolservice-User (Permission `Schoolservice`) das CUD ausschliesslich
     * fuer Dienste-Records mit Auswahl=10 (School Service). Mass/Concert/etc. bleiben Admin-only.
     */
    function aclSchoolserviceTyp10(string $method, ?array $fields, $id): bool {
        if (empty($_SESSION['user']['permissions']['Schoolservice'])) return false;

        // CREATE: Auswahl muss im Payload =10 sein
        if ($method === 'POST') {
            return is_array($fields) && (int)($fields['Auswahl'] ?? 0) === 10;
        }

        if ($id === null || $id === '') return false;

        // UPDATE/DELETE: bestehender Record muss Auswahl=10 haben
        try {
            require_once __DIR__ . '/db.php';
            $pdo = getDB();
            $stmt = $pdo->prepare("SELECT Auswahl FROM Dienste WHERE id = ? LIMIT 1");
            $stmt->execute([(int)$id]);
            $auswahl = $stmt->fetchColumn();
            if ($auswahl === false || (int)$auswahl !== 10) return false;
        } catch (\Throwable $e) {
            return false;
        }

        // UPDATE: Schoolservice-User darf den Typ nicht aus 10 raus aendern
        if ($method === 'PUT' && is_array($fields) && array_key_exists('Auswahl', $fields)) {
            if ((int)$fields['Auswahl'] !== 10) return false;
        }

        return true;
    }
}
