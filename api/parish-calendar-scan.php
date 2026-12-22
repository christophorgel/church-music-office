<?php
/**
 * api/parish-calendar-scan.php — Pfarrkalender-Scan (ICS-Feed aus PARISH_CALENDAR_ICS_URL).
 *
 * Liest den öffentlichen ICS-Feed des Pfarrkalenders und schlägt Einträge für den
 * Dienstplan vor (Vorschau im Modal, Settings → General). Angelegt wird nur, was der Nutzer
 * dort bestätigt. Regeln + Parser: parish-calendar-lib.php.
 *
 * Der Feed ist ~14 MB → Hintergrund-Fetch (nohup curl) + Datei-Cache (TTL 15 Min);
 * der Client pollt, bis {pending:false} mit den Vorschlägen kommt.
 *
 *   GET ?action=scan[&days=365][&force=1]  → { pending } | { proposals:[…], … }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403); die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/parish-calendar-lib.php';

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
session_write_close();

ini_set('memory_limit', '512M');

try {
    $action = $_GET['action'] ?? 'scan';
    if ($action !== 'scan') { http_response_code(400); echo json_encode(['error' => 'unknown action']); exit; }

    if (PC_ICS_URL === '') {
        echo json_encode(['error' => 'No parish calendar feed is configured for this instance (PARISH_CALENDAR_ICS_URL in the .env).']);
        exit;
    }
    if (!empty($_GET['force'])) @unlink(PC_CACHE);

    if (!pcCacheFresh()) {
        pcSpawnFetch();
        echo json_encode(['pending' => true, 'hint' => 'Loading parish calendar (~1 minute on first fetch)…']);
        exit;
    }

    $days = max(7, min(400, (int)($_GET['days'] ?? 365)));
    $from = new DateTimeImmutable(church_today(), church_tz());   // heute 0:00 in der Pfarrei
    $to   = $from->modify("+$days days 23:59:59");

    $proposals = pcBuildProposals(pcParseEvents((string)file_get_contents(PC_CACHE), $from, $to));

    // Dedup gegen bestehende Dienste (gleicher Tag + gleicher Typ = vorhanden)
    $pdo = getDB();
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Auswahl, Feast FROM Dienste WHERE Auswahl IN (" . implode(',', PC_AUSWAHL) . ") AND Datum BETWEEN ? AND ?");
    $st->execute([$from->format('Y-m-d'), $to->format('Y-m-d')]);
    $existing = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $existing[$r['Datum'] . '|' . $r['Auswahl']][] = ['id' => (int)$r['id'], 'time' => substr((string)$r['Uhrzeit'], 0, 5), 'feast' => $r['Feast']];
    }
    foreach ($proposals as &$p) {
        $hits = pcMatchExisting($existing, $p);   // zeit-tolerant, identisch zum Cron
        $p['exists']   = (bool)$hits;
        $p['existing'] = $hits;
    }
    unset($p);

    echo json_encode([
        'pending'   => false,
        'proposals' => $proposals,
        'window'    => ['from' => $from->format('Y-m-d'), 'to' => $to->format('Y-m-d')],
        'fetched_at'=> (new DateTime('@' . filemtime(PC_CACHE)))->setTimezone(new DateTimeZone(PC_TZ))->format('Y-m-d H:i'),
    ], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
