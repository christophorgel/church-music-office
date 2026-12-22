<?php
/**
 * api/ws-notify.php — Fire-and-Forget Notification an den Church-WS-Server.
 *
 * Verwendet von db-proxy.php nach erfolgreichem Write, damit alle anderen
 * Browser-Tabs/User die Änderung sofort sehen (ohne Reload).
 *
 * Usage:
 *   require_once __DIR__ . '/ws-notify.php';
 *   wsNotify('create', 'Dienste', $newId);
 *
 * $revision: only when the caller knows that this counter value (api/table-revisions.php) stands
 * for the one record $id and nothing else (db-proxy, RevisionPDO::ownRevision). A browser that is
 * one value behind then fetches just that record instead of the whole table.
 */

function wsNotify($action, $table, $id = null, ?int $revision = null) {
    static $wsSecret = null;

    // Counter first, then the notice: a browser that reloads the table on it reads the counter too
    if (class_exists('RevisionPDO', false)) RevisionPDO::flushAll();

    if ($wsSecret === null) {
        require_once __DIR__ . '/env-loader.php';
        $wsSecret = $_ENV['CHURCH_WS_SECRET'] ?? '';
    }
    if (!$wsSecret) return;

    $wsPort = $_ENV['CHURCH_WS_PORT'] ?? 3010;   // nginx proxies /church-ws/ to 127.0.0.1:3010 (OLQA since 24.09.2026)
    $userId = $_SESSION['user']['id'] ?? null;

    $payload = json_encode([
        'table'  => $table,
        'action' => $action,
        'id'     => $id,
        'userId' => $userId,
        'revision' => $revision,
    ]);

    $ch = curl_init("http://localhost:$wsPort/internal/notify");
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $payload,
        CURLOPT_HTTPHEADER     => [
            'Content-Type: application/json',
            "X-WS-Secret: $wsSecret",
        ],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT_MS     => 500,
        CURLOPT_CONNECTTIMEOUT_MS => 200,
    ]);
    @curl_exec($ch);
    curl_close($ch);
}
