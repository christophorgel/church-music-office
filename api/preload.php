<?php
/**
 * api/preload.php — Batch-Preload aller Tabellen beim Login.
 *
 * Ersetzt 35 einzelne GET /api/db-proxy.php?table=X durch EINEN Request:
 *   GET ?tables=Dienste,Works,…  →  { revisions:{…}, tables: { Dienste:[…], Works:[…] }, skipped:[…], failed:[…] }
 *
 * skipped = tables this user may not read or that do not exist: nothing to load.
 * failed  = tables that could not be read or encoded this time: the frontend loads each of
 *           them on its own (db-proxy), instead of going on without them.
 *
 * Format pro Tabelle = identisch zu db-proxy GET (SqlClient::getAllRecords, Ninox-Shape
 * {id, fields}); das Frontend (#ninoxToFlat) flacht wie gehabt ab.
 * Tabellen-ACL wird respektiert: read='all' immer, read='admin' nur für Admins, admin_or_budget mit
 * Budget-Recht, alles andere (privat/deny/callable, und seit 18.10.2026 der Default 'deny' einer Tabelle
 * ohne Policy) wird übersprungen statt den Batch zu killen. Eine Tabelle, die nur am Default scheitert,
 * steht einmal pro Minute im error_log (aclLogDefaultDeny) — sie fehlt dann in api/table-acl.php.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sql-client.php';
require_once __DIR__ . '/table-acl.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
session_write_close();   // Read-only Batch — Session-Lock sofort freigeben

ini_set('memory_limit', '512M');

/** Read-ACL ohne die() prüfen (Batch darf nicht an einer Tabelle sterben). */
function preloadReadable(string $table): bool {
    $rule = aclRuleFor($table, 'GET', $explicit);
    if ($rule === 'all') return true;
    if ($rule === 'deny' && !$explicit) { aclLogDefaultDeny($table); return false; }   // keine Policy: vergessen?
    if ($rule === 'admin') return aclIsAdmin();
    if ($rule === 'admin_or_budget') return aclHasBudget();
    return false;   // self/deny/callable → einzeln über db-proxy laden
}

try {
    $requested = array_values(array_filter(array_map('trim', explode(',', (string)($_GET['tables'] ?? '')))));
    if (!$requested) { http_response_code(400); echo json_encode(['error' => 'tables parameter required']); exit; }
    if (count($requested) > 60) { http_response_code(400); echo json_encode(['error' => 'too many tables']); exit; }

    $pdo = getDB();
    $client = new SqlClient($pdo);

    // Tabelle für Tabelle STREAMEN statt alles auf einmal zu halten: früher lagen alle Tabellen
    // gleichzeitig im Speicher, dazu der fertige JSON-String und seine gzip-Kopie — bei ~27 000
    // Works (allein ~240 MB als PHP-Array) riss das regelmäßig die 512 MB. Jetzt ist höchstens
    // EINE Tabelle im Speicher; Format der Antwort unverändert.
    $gzip = str_contains((string)($_SERVER['HTTP_ACCEPT_ENCODING'] ?? ''), 'gzip') && function_exists('deflate_init');
    $z = $gzip ? deflate_init(ZLIB_ENCODING_GZIP, ['level' => 6]) : null;
    if ($gzip) {
        // Selbst gzippen — der Server komprimiert JSON-Responses nicht
        header('Content-Encoding: gzip');
        header('Vary: Accept-Encoding');
    }
    while (ob_get_level() > 0) ob_end_clean();
    $emit = static function (string $chunk, bool $last = false) use ($z): void {
        echo $z ? deflate_add($z, $chunk, $last ? ZLIB_FINISH : ZLIB_NO_FLUSH) : $chunk;
    };

    /* One snapshot for the whole batch: tables that refer to each other are read as of the same
       moment, and so are the counters (api/table-revisions.php) the browser stores as "this is
       what I have". A write committed during the batch is in none of it, its counter moves
       afterwards, and the browser fetches that table again. */
    $pdo->exec('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    $revisions = tableRevisions($pdo);
    $emit('{"revisions":' . json_encode($revisions === null ? null : (object)$revisions) . ',"tables":{');
    $skipped = []; $failed = []; $first = true;
    foreach ($requested as $table) {
        if (!$client->isAllowedTable($table) || !preloadReadable($table)) { $skipped[] = $table; continue; }
        try {
            // Row-Scope (BudgetItems) — identisch zu db-proxy GET
            $rows = filterRowsForUser($table, $client->getAllRecords($table), $_SESSION['user'] ?? null);
            $json = json_encode($rows, JSON_UNESCAPED_UNICODE);
            unset($rows);
        } catch (Throwable $e) {
            error_log('[preload] ' . $table . ': ' . $e->getMessage());
            $failed[] = $table;
            continue;
        }
        // Nicht kodierbar (z. B. kaputtes UTF-8) → weglassen; das Frontend lädt sie dann einzeln
        if ($json === false) { error_log('[preload] ' . $table . ': ' . json_last_error_msg()); $failed[] = $table; continue; }
        $emit(($first ? '' : ',') . json_encode($table) . ':' . $json);
        $first = false;
        unset($json);
    }
    $emit('},"skipped":' . json_encode($skipped, JSON_UNESCAPED_UNICODE)
        . ',"failed":' . json_encode($failed, JSON_UNESCAPED_UNICODE) . '}', true);
    $pdo->exec('COMMIT');
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
