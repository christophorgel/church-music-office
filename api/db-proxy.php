<?php
/**
 * api/db-proxy.php — Ersetzt ninox-proxy.php
 *
 * Bietet das gleiche API-Interface (?table=X[&id=Y], GET/POST/PUT/DELETE)
 * mit Ninox-kompatiblem Antwort-Format ({id, sequence, createdAt, ..., fields: {...}}),
 * sodass die existierenden Frontend-Module unverändert weiterlaufen.
 *
 * Datenquelle: MariaDB (church_app), nicht mehr Ninox.
 */
require_once __DIR__ . '/security-headers.php';

// Zentrale Daten-API: große Tabellen (z.B. Works mit >7000 Zeilen × ~80 Spalten) werden
// ins Ninox-Format umgebaut + json_encode → zwei Array-Kopien sprengen den 128-MB-FPM-Pool
// (Fatal "Allowed memory size exhausted" → HTTP 500). Limit hochsetzen (CLI nutzt ohnehin 512M).
@ini_set('memory_limit', '512M');

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, PUT, DELETE, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();

if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'Not authenticated', 'code' => 'AUTH_REQUIRED']));
}

// CSRF (für schreibende Requests) — hart blockierend
$method = $_SERVER['REQUEST_METHOD'];
// Anmeldung über einen persönlichen Timesheet-Link (api/timesheet-link.php): nur lesen, geschrieben wird
// ausschließlich über api/timesheets.php
if (($_SESSION['scope'] ?? '') === 'timesheets' && $method !== 'GET' && $method !== 'OPTIONS') {
    http_response_code(403);
    die(json_encode(['error' => 'Not available with a timesheet link — please sign in.']));
}
if (in_array($method, ['POST', 'PUT', 'DELETE'])) {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}

// Session-Activity-Tracking + automatischer Timeout (3600s)
$timeout = (int)($_ENV['SESSION_TIMEOUT'] ?? 3600);
if (isset($_SESSION['last_activity']) && (time() - $_SESSION['last_activity']) > $timeout) {
    session_unset();
    session_destroy();
    http_response_code(401);
    die(json_encode(['error' => 'Session expired', 'code' => 'SESSION_EXPIRED']));
}
$_SESSION['last_activity'] = time();

// Einfaches Rate-Limiting per IP (300 Reads / Minute, 60 Writes / Minute)
// Nur REMOTE_ADDR: Client-Header (CF-Connecting-IP, X-Forwarded-For) sind frei setzbar, kein Cloudflare vor der Seite.
$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
$rateBucket = $method === 'GET' ? 'read' : 'write';
$limit = $method === 'GET' ? 300 : 60;
$rateFile = sys_get_temp_dir() . "/church_rate_{$rateBucket}_" . md5($ip) . '.json';
$now = time();
$entries = [];
if (file_exists($rateFile)) {
    $entries = json_decode(@file_get_contents($rateFile), true) ?: [];
    $entries = array_filter($entries, fn($t) => $t > $now - 60);
}
if (count($entries) >= $limit) {
    http_response_code(429);
    die(json_encode(['error' => 'Rate limit exceeded', 'code' => 'RATE_LIMIT', 'limit' => $limit]));
}
$entries[] = $now;
@file_put_contents($rateFile, json_encode(array_values($entries)), LOCK_EX);

$table = $_GET['table'] ?? null;
$id    = $_GET['id'] ?? null;

if (!$table) {
    http_response_code(400);
    die(json_encode(['error' => 'Parameter "table" required']));
}

require_once __DIR__ . '/sql-client.php';
require_once __DIR__ . '/ws-notify.php';
require_once __DIR__ . '/absences-helper.php';
require_once __DIR__ . '/table-acl.php';
$client = new SqlClient(getDB());

/*
 * Tabellenname EINMAL auflösen, bevor irgendetwas mit ihm verglichen wird: erst die Whitelist
 * (Schema), dann die Schreibweise aus dem Code (aclCanonicalTableName). Ab hier sehen ACL,
 * Lese-Filter, Sonderfälle (Works, Dienste, Benutzer), Activity-Log und wsNotify denselben Namen,
 * egal in welcher Schreibweise angefragt wurde.
 */
if (!$client->isAllowedTable($table)) {
    http_response_code(403);
    die(json_encode(['error' => "Table not allowed: $table"]));
}
$table = aclCanonicalTableName($table);

// For writing requests we need the JSON body both here (for Absences auth)
// and later in the switch. Read once, reuse.
$rawInput = null;
$parsedFields = null;
if (in_array($method, ['POST', 'PUT'], true)) {
    $rawInput = file_get_contents('php://input');
    $decoded = json_decode($rawInput, true);
    if (is_array($decoded)) {
        $parsedFields = $decoded['fields'] ?? $decoded;
    }
}

// Bulk-Update (PUT ?table=X&bulk=1, Body { updates: [{ id, fields }, …] }): viele Records in
// EINER Anfrage und EINER Transaktion — z. B. einen Sammelband samt allen Stücken abhaken.
// Einzeln wären das dutzende PUTs, und ab 60 Writes/Minute antwortet das Rate-Limit mit 429
// (Sammelband „Familiar Hymns with Descants", 11.09.2026: 6 Stücke blieben offen).
// ACL wird pro Record geprüft; Tabellen mit Seiteneffekten beim Update sind ausgenommen.
$isBulk = $method === 'PUT' && !empty($_GET['bulk']);
$bulkUpdates = [];
if ($isBulk) {
    if (isAbsencesTable($table) || $table === 'Dienste') {
        http_response_code(400);
        die(json_encode(['error' => "Bulk update not allowed for $table"]));
    }
    $bulkUpdates = is_array($decoded['updates'] ?? null) ? array_values($decoded['updates']) : [];
    if (!$bulkUpdates || count($bulkUpdates) > 500) {
        http_response_code(400);
        die(json_encode(['error' => 'updates: 1–500 entries required']));
    }
    foreach ($bulkUpdates as $u) {
        if (!is_array($u) || (int)($u['id'] ?? 0) < 1 || empty($u['fields']) || !is_array($u['fields'])) {
            http_response_code(400);
            die(json_encode(['error' => 'Each entry needs id and fields']));
        }
        authorizeTableRequest($table, 'PUT', $u['fields'], (int)$u['id']);
    }
} else {
    // Role-based authorization for Absences table (spezifische Self-Logik)
    if (isAbsencesTable($table)) {
        authorizeAbsencesRequest($method, $parsedFields, $id);
    }

    // Generische Table-ACL für alle anderen Tabellen mit Policy
    authorizeTableRequest($table, $method, $parsedFields, $id);
}

// Works: Opus immer im Standard („Op. 15 No. 7") und NIE im Titel — ein Opus im Titel wandert
// ins Feld Opus (api/opus-lib.php; gleiche Regel im Browser: src/core/opus.js). Greift fuer jeden
// Schreibweg ueber den Proxy (Werk-Dialog, Stueck-Editor, Bulk).
if ($table === 'Works' && in_array($method, ['POST', 'PUT'], true)) {
    require_once __DIR__ . '/opus-lib.php';
    $opusOf = function (int $workId): ?string {
        if ($workId < 1) return null;
        $st = getDB()->prepare('SELECT Opus FROM Works WHERE id = ?');
        $st->execute([$workId]);
        $v = $st->fetchColumn();
        return $v === false ? null : $v;
    };
    if ($isBulk) {
        foreach ($bulkUpdates as $i => $u) {
            opusApplyToWorkFields($bulkUpdates[$i]['fields'], fn() => $opusOf((int)$u['id']));
        }
    } elseif (is_array($parsedFields)) {
        opusApplyToWorkFields($parsedFields, $method === 'PUT' ? fn() => $opusOf((int)$id) : null);
    }
}

// Benutzer: eine E-Mail-Adresse nur für EIN Konto (Login/Passwort-Reset suchen per E-Mail).
// Greift für jeden Schreibweg über den Proxy (Settings → Users, Chor-Dialoge, Bulk). Tabellenname
// ohne Rücksicht auf Groß-/Kleinschreibung, wie isAllowedTable und tableAclPolicyFor.
if (strcasecmp($table, 'Benutzer') === 0 && in_array($method, ['POST', 'PUT'], true)) {
    require_once __DIR__ . '/benutzer-email-lib.php';
    $emailWrites = [];
    if ($isBulk) {
        foreach ($bulkUpdates as $u) {
            if (array_key_exists('Email', $u['fields'])) $emailWrites[] = ['id' => (int)$u['id'], 'email' => $u['fields']['Email']];
        }
    } elseif (is_array($parsedFields) && array_key_exists('Email', $parsedFields)) {
        $emailWrites[] = ['id' => $method === 'PUT' ? (int)$id : null, 'email' => $parsedFields['Email']];
    }
    $emailConflict = $emailWrites ? benutzerEmailConflict(getDB(), $emailWrites) : null;
    if ($emailConflict !== null) {
        http_response_code(409);
        die(json_encode(['error' => $emailConflict, 'code' => 'EMAIL_TAKEN']));
    }
}

function logActivity(string $action, string $table, ?int $recordId, ?array $fields = null): void {
    try {
        require_once __DIR__ . '/activity-log.php';   // gemeinsamer Helfer aller Schreibwege (Verlauf I-60)
        churchActivityLog(getDB(), $action, $table, $recordId, $fields);
    } catch (\Throwable $e) {
        // Activity-Log darf den Request nicht killen
    }
}

/**
 * The counter value (api/table-revisions.php) this request gave $table, when that value stands
 * for exactly the record(s) the response returns: one write, $rows changed rows ($orFewer: at
 * most $rows). It is sent as X-Table-Revision, and the browser that was one value behind moves
 * on to it without reloading the table. null (no header) whenever that is not certain.
 */
function ownTableRevision(string $table, int $rows, bool $orFewer = false): ?int {
    $pdo = getDB();
    if (!$pdo instanceof RevisionPDO) return null;
    $revision = $pdo->ownRevision($table, $rows, $orFewer);
    if ($revision !== null && !headers_sent()) header('X-Table-Revision: ' . $revision);
    return $revision;
}

/**
 * The conflicts of a save that count for this user (SqlClient::lockAndCompare result), as the
 * 409 CONFLICT answer names them: field => ['theirs' => stored value], plus who saved last.
 * null when there is none.
 *
 * Only fields this user may read are considered, through the same filter as every other answer
 * (row scope, secret columns of Benutzer, internal AppConfig keys). For a field they may not
 * read, the base is ignored and the write goes through as it does without `base`. Otherwise
 * "conflict or not" would tell them whether the stored value is the one they sent as base.
 */
function readableConflicts(string $table, array $state): ?array {
    if (!$state['conflicts']) return null;
    $visible = filterRowsForUser($table, [$state['record']], $_SESSION['user'] ?? null);
    $shown = $visible[0]['fields'] ?? null;
    if (!is_array($shown)) return null;
    $conflicts = [];
    foreach ($state['conflicts'] as $field => $stored) {
        if (array_key_exists($field, $shown) && $shown[$field] === $stored) $conflicts[$field] = ['theirs' => $stored];
    }
    if (!$conflicts) return null;
    return [
        'conflicts'  => $conflicts,
        'modifiedBy' => $state['record']['modifiedBy'] ?? null,
        'modifiedAt' => $state['record']['modifiedAt'] ?? null,
    ];
}

/** Antwort-Records sensibler Tabellen bereinigen (Benutzer-Secrets, interne AppConfig-Keys). */
function sanitizeResponseRecord(string $table, $rec) {
    if (!$rec || !in_array($table, ['Benutzer', 'AppConfig'], true)) return $rec;
    $out = filterRowsForUser($table, [$rec], $_SESSION['user'] ?? null);
    return $out[0] ?? null;
}

try {
    switch ($method) {
        case 'GET':
            if ($id !== null && $id !== '') {
                $rec = $client->getRecord($table, (int)$id);
                if (!$rec) { http_response_code(404); die(json_encode(['error' => 'Record not found'])); }
                // Row-Scope (BudgetItems u. a.): fremde Einzel-Records wie nicht vorhanden behandeln
                $scoped = filterRowsForUser($table, [$rec], $_SESSION['user'] ?? null);
                if (empty($scoped)) { http_response_code(404); die(json_encode(['error' => 'Record not found'])); }
                echo json_encode($scoped[0]);
            } else {
                /* The counter of the table, read BEFORE its rows: the browser remembers it as
                   the state it has loaded. Read afterwards, it could already count a write
                   that these rows do not contain yet, and that write would never be fetched. */
                $loadedRevision = tableRevision(getDB(), $table);
                if ($loadedRevision !== null) header('X-Table-Revision: ' . $loadedRevision);
                // Row-Scope-Filter (no-op für alle nicht gescopten Tabellen)
                $out = json_encode(filterRowsForUser($table, $client->getAllRecords($table), $_SESSION['user'] ?? null));
                // Whole tables are reloaded whenever someone changes them: send them compressed
                // (the server does not compress JSON, see preload.php).
                if ($out !== false && strlen($out) > 1024 && function_exists('gzencode')
                    && str_contains((string)($_SERVER['HTTP_ACCEPT_ENCODING'] ?? ''), 'gzip')) {
                    header('Content-Encoding: gzip');
                    header('Vary: Accept-Encoding');
                    $out = gzencode($out, 6);
                }
                echo $out;
            }
            break;

        case 'POST':
            $fields = $parsedFields;
            if (empty($fields)) { http_response_code(400); die(json_encode(['error' => 'No fields sent'])); }
            $newId = $client->createRecord($table, $fields, $_SESSION['user']['email'] ?? 'unknown');
            $rec = $client->getRecord($table, $newId);
            logActivity('create', $table, $newId, $fields);
            $revision = ownTableRevision($table, 1);
            wsNotify('create', $table, $newId, $revision);

            // Side-effect: notify admin about new pending absence request
            if (isAbsencesTable($table) && strtolower((string)($fields['Status'] ?? '')) === 'pending') {
                sendAbsenceRequestEmail(
                    getDB(),
                    (int)($fields['BenutzerID'] ?? 0),
                    (int)($fields['DiensteID'] ?? 0),
                    (string)($fields['Grund'] ?? '')
                );
            }

            http_response_code(201);
            echo json_encode(['success' => true, 'data' => [sanitizeResponseRecord($table, $rec)], 'id' => $newId]);
            break;

        case 'PUT':
            if ($isBulk) {
                // Alles oder nichts: bricht ein Record ab, bleibt auch keiner der anderen geändert.
                // An entry may carry `base` (see the single PUT below): one conflict or one
                // missing record stops the whole batch.
                $pdoBulk = getDB();
                $bulkUser = $_SESSION['user']['email'] ?? 'unknown';
                $pdoBulk->beginTransaction();
                try {
                    $bulkConflicts = [];
                    foreach ($bulkUpdates as $u) {
                        if (is_array($u['base'] ?? null)) {
                            $state = $client->lockAndCompare($table, (int)$u['id'], $u['fields'], $u['base']);
                            if ($state === null) $bulkConflicts[(int)$u['id']] = ['missing' => true];
                            elseif (($conflict = readableConflicts($table, $state)) !== null) $bulkConflicts[(int)$u['id']] = $conflict;
                        }
                        if (!$bulkConflicts) $client->updateRecord($table, (int)$u['id'], $u['fields'], $bulkUser);
                    }
                    if ($bulkConflicts) {
                        $pdoBulk->rollBack();
                        http_response_code(409);
                        echo json_encode(['error' => 'Changed by someone else in the meantime', 'code' => 'CONFLICT', 'records' => $bulkConflicts]);
                        break;
                    }
                    $pdoBulk->commit();
                } catch (\Throwable $e) {
                    if ($pdoBulk->inTransaction()) $pdoBulk->rollBack();
                    throw $e;
                }
                $recs = [];
                foreach ($bulkUpdates as $u) {
                    logActivity('update', $table, (int)$u['id'], $u['fields']);
                    $rec = $client->getRecord($table, (int)$u['id']);
                    if ($rec) $recs[] = sanitizeResponseRecord($table, $rec);
                }
                // Fewer rows than entries is fine: an entry that changes nothing is not a write
                // The browser that saved gets the value in the header and drops this notice, the others reload the table
                $revision = ownTableRevision($table, count($recs), true);
                wsNotify('update', $table, null, $revision);
                echo json_encode(['success' => true, 'bulk' => true, 'count' => count($bulkUpdates), 'data' => $recs]);
                break;
            }
            if (!$id) { http_response_code(400); die(json_encode(['error' => 'Parameter "id" required'])); }
            $fields = $parsedFields;
            if (empty($fields)) { http_response_code(400); die(json_encode(['error' => 'No fields sent'])); }

            /*
             * `base` (optional): for the fields being written, the values the client's form was
             * filled with. With it the write only goes through when nobody else has changed one
             * of these fields since. Otherwise nothing is written and the answer is 409 CONFLICT
             * with the stored values, or 404 NOT_FOUND when the record is gone. Check and write
             * happen under one row lock (SqlClient::lockAndCompare). Fields the user may not
             * read are not checked (readableConflicts).
             * Without `base` the request behaves as it always has: the last write wins.
             */
            $base = is_array($decoded['base'] ?? null) ? $decoded['base'] : null;
            if ($base !== null) {
                $pdoTx = getDB();
                $pdoTx->beginTransaction();
                try {
                    $state = $client->lockAndCompare($table, (int)$id, $fields, $base);
                    if ($state === null) {
                        $pdoTx->rollBack();
                        http_response_code(404);
                        die(json_encode(['error' => 'Record not found', 'code' => 'NOT_FOUND']));
                    }
                    if (($conflict = readableConflicts($table, $state)) !== null) {
                        $pdoTx->rollBack();
                        http_response_code(409);
                        die(json_encode(['error' => 'Changed by someone else in the meantime', 'code' => 'CONFLICT'] + $conflict));
                    }
                    $client->updateRecord($table, (int)$id, $fields, $_SESSION['user']['email'] ?? 'unknown');
                    $pdoTx->commit();
                } catch (\Throwable $e) {
                    if ($pdoTx->inTransaction()) $pdoTx->rollBack();
                    throw $e;
                }
            } else {
                $client->updateRecord($table, (int)$id, $fields, $_SESSION['user']['email'] ?? 'unknown');
            }
            $rec = $client->getRecord($table, (int)$id);
            logActivity('update', $table, (int)$id, $fields);
            $revision = ownTableRevision($table, 1);
            wsNotify('update', $table, (int)$id, $revision);

            // Side-effect: notify Section Leader when their absence is approved/denied
            if (isAbsencesTable($table) && isset($fields['Status'])) {
                $newStatus = strtolower((string)$fields['Status']);
                if ($newStatus === 'approved' || $newStatus === 'denied') {
                    sendAbsenceDecisionEmail(getDB(), (int)$id, $newStatus);
                }
            }

            echo json_encode(['success' => true, 'data' => sanitizeResponseRecord($table, $rec), 'id' => $id]);
            break;

        case 'DELETE':
            if (!$id) { http_response_code(400); die(json_encode(['error' => 'Parameter "id" required'])); }
            // Werk löschen → Untereinträge und zugehörige Dateien mit aufräumen.
            // Ein Sammelband wird IMMER als ganzer Baum gelöscht: Kinder blieben sonst mit einem
            // ins Leere zeigenden ParentWorkID liegen und tauchten als lose Einzeleinträge wieder
            // auf — während ihr Noten-PDF (Band + Stücke teilen sich EINE Drive-Datei) längst im
            // Papierkorb lag. Verlinkte PDFs gehen dabei mit in den Drive-Papierkorb.
            $deletedIds = [(int)$id];
            $keptDriveFiles = [];
            $trashDriveFiles = [];
            if ($table === 'Works') {
                try {
                    $pdoDel = getDB();

                    // Ganzen Teilbaum einsammeln (heute ist er einstufig; die Schleife hält auch,
                    // falls später Bände in Bänden entstehen).
                    $frontier = [(int)$id];
                    $seen = [(int)$id => true];
                    while ($frontier) {
                        $ph = implode(',', array_fill(0, count($frontier), '?'));
                        $kst = $pdoDel->prepare("SELECT id FROM Works WHERE ParentWorkID IN ($ph)");
                        $kst->execute($frontier);
                        $next = [];
                        foreach ($kst->fetchAll(PDO::FETCH_COLUMN) as $kid) {
                            $kid = (int)$kid;
                            if (isset($seen[$kid])) continue;   // Zyklus-Schutz
                            $seen[$kid] = true;
                            $deletedIds[] = $kid;
                            $next[] = $kid;
                        }
                        $frontier = $next;
                    }

                    $in = implode(',', array_fill(0, count($deletedIds), '?'));
                    $fst = $pdoDel->prepare(
                        "SELECT DISTINCT drive_file_id FROM Files
                         WHERE WorksID IN ($in) AND storage = 'drive'
                           AND drive_file_id IS NOT NULL AND drive_file_id <> ''"
                    );
                    $fst->execute($deletedIds);
                    $driveIds = $fst->fetchAll(PDO::FETCH_COLUMN);

                    foreach ($driveIds as $fid) {
                        // Dieselbe Drive-Datei hängt oft an vielen Werken (ein Sammelband-Scan für
                        // Band + alle Stücke). Innerhalb des Baums ist das gewollt — trashen. Nutzt
                        // sie aber ein Werk AUSSERHALB weiter, bliebe das ohne Noten zurück: dann
                        // nur die Files-Zeile entfernen und die Datei stehen lassen.
                        $chk = $pdoDel->prepare("SELECT COUNT(*) FROM Files WHERE drive_file_id = ? AND WorksID NOT IN ($in)");
                        $chk->execute(array_merge([$fid], $deletedIds));
                        if ((int)$chk->fetchColumn() > 0) $keptDriveFiles[] = $fid;
                        else $trashDriveFiles[] = (string)$fid;
                    }

                    $pdoDel->prepare("DELETE FROM Files WHERE WorksID IN ($in)")->execute($deletedIds);
                } catch (\Throwable $e) {
                    error_log('[db-proxy] Works file cascade failed: ' . $e->getMessage());
                }
            }
            foreach ($deletedIds as $delId) {
                $client->deleteRecord($table, $delId);
                logActivity('delete', $table, $delId, null);
            }
            /* Counted now, before the answer and the slow work after it (notices, Drive). The
               value goes out in the header: the browser that deleted removes these rows itself
               and is then up to date. null when the request raised the counter in more than one
               step (a collection with files), then every browser reloads the table once. */
            $revision = ownTableRevision($table, count($deletedIds));
            RevisionPDO::flushAll();
            echo json_encode([
                'success'     => true,
                'deleted'     => $id,
                'deletedIds'  => $deletedIds,
                'children'    => count($deletedIds) - 1,
                'keptFiles'   => $keptDriveFiles,
                'trashedFiles' => count($trashDriveFiles),
            ]);

            // Drive-Papierkorb ZULETZT — erst nachdem die Antwort raus ist. Ein Band wie
            // "Abbey Psalms" hat 358 PDFs; 358 HTTPS-Roundtrips sprengen max_execution_time (30s),
            // und läge das VOR dem DB-Teil, bliebe die Datenbank bei jedem Timeout halb gelöscht
            // zurück. Jetzt ist die DB sicher fertig und der Browser wartet nicht mit.
            if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
            @set_time_limit(0);

            // wsNotify erst jetzt: der Aufruf hat 500ms Timeout pro ID. Bei einem Band mit 550
            // Stücken und einem hängenden WS-Server wären das im schlimmsten Fall 275s — mitten
            // im Request hätte das den Löschvorgang gerissen. Nach der Antwort ist es harmlos.
            foreach ($deletedIds as $delId) {
                wsNotify('delete', $table, $delId, $revision);
            }

            if ($trashDriveFiles) {
                try {
                    require_once __DIR__ . '/DriveClient.php';
                    $drive = new DriveClient();
                    foreach ($trashDriveFiles as $fid) {
                        try { $drive->trashFile($fid); }
                        catch (\Throwable $e) { error_log('[db-proxy] Drive trash failed (' . $fid . '): ' . $e->getMessage()); }
                    }
                } catch (\Throwable $e) {
                    error_log('[db-proxy] Drive trash batch failed: ' . $e->getMessage());
                }
            }
            break;

        default:
            http_response_code(405);
            die(json_encode(['error' => "Method $method not allowed"]));
    }
} catch (\Throwable $e) {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) mkdir($logDir, 0755, true);
    file_put_contents(
        "$logDir/db-proxy.log",
        church_log_stamp() . " [$method] $table" . ($id ? "/$id" : "") . " ERROR: " . $e->getMessage() . "\n",
        FILE_APPEND
    );
    // A value the column cannot hold (api/sql-client.php) is the request's fault
    http_response_code($e instanceof SqlClientValueError ? 400 : 500);
    die(json_encode(['error' => $e->getMessage()], JSON_INVALID_UTF8_SUBSTITUTE));
}
