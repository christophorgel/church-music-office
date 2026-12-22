<?php
/**
 * api/presence-offline.php — markiert den eingeloggten User sofort als offline (IsOffline = 1).
 * Wird per navigator.sendBeacon() beim Schließen des Tabs (pagehide) aufgerufen.
 * Bewusst ohne CSRF: sendBeacon kann keine Header setzen; der Effekt ist harmlos
 * (nur die eigene Präsenz wird zurückgesetzt) und an die gültige Session gebunden.
 */

header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();

$uid = (int)($_SESSION['user']['id'] ?? 0);
if ($uid <= 0) { http_response_code(204); exit; }

try {
    require_once __DIR__ . '/db.php';
    require_once __DIR__ . '/presence.php';
    presenceMarkOffline(getDB(), $uid);
} catch (\Throwable $t) { /* best effort */ }

echo json_encode(['ok' => true]);
