<?php
/**
 * api/practice-open.php — Übungsseite aus der App öffnen (05.11.2026).
 *
 * Für den Reiter „Practice" der Handy-App (mobile/modules/practice.js, iframe).
 * Für angemeldete Benutzer: stellt einen frischen, kurz gültigen persönlichen Übungslink aus (Source 'app',
 * 4 Stunden) und leitet direkt auf /practice/?k=… weiter. Anders als ein neuer Mail-Link beendet er die
 * per Mail verschickten Links NICHT (ppIssueLink), damit der Link aus der letzten Mail weiter funktioniert.
 * Ohne Übungsseite für die Chöre der Person → kurze Meldung.
 */
declare(strict_types=1);
require_once __DIR__ . '/app-session.php';
appSessionStart();
$uid = (int)($_SESSION['user']['id'] ?? 0);
session_write_close();

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/practice-lib.php';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');

if ($uid <= 0) { header('Location: /mobile/'); exit; }   // nicht angemeldet → Anmeldung der App

$pdo = getDB();
// Mitglied: Link ohne Chor (die Seite zeigt alle eigenen Chöre). Nur Chorleiter (ChoirStaff): Link auf den geleiteten Chor.
$pinChoir = null;
if (!ppChoirsForUser($pdo, $uid)) {
    $staff = ppStaffChoirsForUser($pdo, $uid);
    if ($staff) $pinChoir = (int)$staff[0]['id'];
}
if (!$pinChoir && !ppChoirsForUser($pdo, $uid)) {
    http_response_code(404);
    header('Content-Type: text/html; charset=UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Practice</title>'
        . '<link rel="stylesheet" href="/practice/practice.css?v=9"></head><body class="pp-msg"><main class="pp-card pp-center">'
        . '<h1>No practice page</h1><p>None of your choirs has a practice page at the moment.</p><p><a href="/mobile/">Back to the app</a></p></main></body></html>';
    exit;
}
$exp = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->add(new DateInterval('PT4H'));
$link = ppIssueLink($pdo, $uid, 'app', $pinChoir, $exp);
header('Location: ' . $link['url'], true, 302);
