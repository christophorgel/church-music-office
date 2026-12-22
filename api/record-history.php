<?php
/**
 * api/record-history.php — Verlauf eines Dienstes oder Werks (I-60, 18.10.2026), für den „History"-Dialog
 * (src/core/record-history.js, geöffnet aus der „Last changed"-Zeile, behaviors/last-changed.js).
 *
 * GET ?table=Dienste|Works&id=N
 *   → {entries: [{id, at (UTC 'Y-m-d H:i:s'), by, byName, action, changes: [{field, before, after, beforeKnown,
 *       beforeText, afterText}]}], current: {field: value}, canRestore: bool, truncated: bool}
 *
 * Lesen: Admin, bei Diensten auch das Recht Services, bei Werken Archive/Complete/MusicEditor.
 * canRestore sagt dem Browser nur, ob er „Restore" anbieten soll; das Zurückschreiben selbst läuft wie jede
 * Änderung des Dialogs über db-proxy (dort gilt api/table-acl.php, und der Schritt steht wieder im Log).
 * Daten und Lücken: siehe api/record-history-lib.php.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['GET'], 'csrf' => 'none', 'closeSession' => true]);
require_once __DIR__ . '/record-history-lib.php';
require_once __DIR__ . '/table-acl.php';

if (!empty($_SESSION['scope'])) apiFail(403, 'Not available in this session');

$table = (string)($_GET['table'] ?? '');
$id = (int)($_GET['id'] ?? 0);
if (!in_array($table, RH_TABLES, true) || $id < 1) apiFail(400, 'table (Dienste or Works) and id are required');

$perms = $user['permissions'] ?? [];
$isAdmin = !empty($perms['Admin']);
$mayRead = $isAdmin || ($table === 'Dienste' ? !empty($perms['Services'])
                                             : (!empty($perms['Archive']) || !empty($perms['Complete']) || !empty($perms['MusicEditor'])));
if (!$mayRead) apiFail(403, 'Not allowed');
$canRestore = $table === 'Dienste' ? $isAdmin : aclCanEditArchive();

$log = rhLoadLog($pdo, $table, $id);
$entries = rhHistoryFromLog($log);
$truncated = count($log) >= 2000;

// Die heutigen Werte der vorkommenden Felder (der Browser bietet „Restore" nur an, wo der frühere Wert ein anderer ist)
$columns = $pdo->query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = " . $pdo->quote($table))->fetchAll(PDO::FETCH_COLUMN);
$fields = [];
foreach ($entries as $e) foreach ($e['changes'] as $c) if (in_array($c['field'], $columns, true)) $fields[$c['field']] = true;
$current = [];
if ($fields) {
    $cols = implode(', ', array_map(fn($c) => '`' . str_replace('`', '', $c) . '`', array_keys($fields)));
    $st = $pdo->prepare("SELECT $cols FROM `$table` WHERE id = ?");
    $st->execute([$id]);
    $current = $st->fetch(PDO::FETCH_ASSOC) ?: [];
}

$display = rhDisplayValues($pdo, $table, rhCollectValues($entries));
$names = rhUserNames($pdo, $entries);
foreach ($entries as &$e) {
    $e['byName'] = rhActorLabel($e['by'], $e['via'] ?? null, $names);
    foreach ($e['changes'] as &$c) {
        $c['beforeText'] = $display[$c['field']][(string)$c['before']] ?? null;
        $c['afterText'] = $display[$c['field']][(string)$c['after']] ?? null;
        // Spalten, die es nicht mehr gibt (z. B. Dienste.`Choir Anthem`), lassen sich nicht zurückschreiben
        $c['restorable'] = isset($fields[$c['field']]);
    }
    unset($c);
}
unset($e);

echo json_encode(['entries' => $entries, 'current' => $current, 'canRestore' => $canRestore, 'truncated' => $truncated], JSON_UNESCAPED_UNICODE);
