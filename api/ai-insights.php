<?php
/**
 * api/ai-insights.php — Wöchentliche AI-Analyse als kurze Karten.
 *
 * Sammelt Stats aus der DB (nächste/vergangene Dienste, Substitutions,
 * Repertoire-Trends), schickt sie an Claude als Kontext, und bekommt
 * 3-5 Insight-Karten zurück.
 *
 * Cache: AppConfig key `ai_insights_cache` mit Ablaufzeit (24h, höchstens bis Tagesende in der
 * Pfarrei: Prompt und Stats rechnen ab „heute"), damit nicht jeder Pageload einen API-Call triggert.
 *
 * GET → { insights: [{title, body}], generated_at: ISO }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
// Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle)
require_once __DIR__ . '/user-restrictions.php';
restrictionGuard('noAi');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/claude-service.php';

$pdo = getDB();

// Cache-Check
$cacheStmt = $pdo->prepare("SELECT Value FROM AppConfig WHERE `Key` = 'ai_insights_cache' LIMIT 1");
$cacheStmt->execute();
$cacheRaw = $cacheStmt->fetchColumn();
if ($cacheRaw) {
    $cache = json_decode($cacheRaw, true);
    // Nur vom selben Pfarrei-Tag: „Heute" und das 14-Tage-Fenster stehen im Ergebnis
    if ($cache && (time() - ($cache['ts'] ?? 0)) < 86400 && ($cache['day'] ?? '') === church_today()) {
        echo json_encode($cache['payload']);
        exit;
    }
}

// Stats sammeln
$stats = [];
$todaySql = $pdo->quote(church_today());   // parish calendar day, not the server's UTC day
$stats['next_services_count'] = (int)$pdo->query(
    "SELECT COUNT(*) FROM Dienste WHERE Datum BETWEEN $todaySql AND $todaySql + INTERVAL 14 DAY"
)->fetchColumn();
$stats['active_choir'] = (int)$pdo->query(
    "SELECT COUNT(*) FROM Benutzer WHERE Chor = 1"
)->fetchColumn();
$stats['absences_pending'] = (int)$pdo->query(
    "SELECT COUNT(*) FROM Absences WHERE Status = 'pending'"
)->fetchColumn();
$stats['top_hymns_30d'] = $pdo->query(
    "SELECT w.Title, COUNT(*) AS cnt
     FROM Dienste d
     JOIN Works w ON w.id IN (d.`Opening Hymn`, d.Offertory, d.Communion, d.Closing)
     WHERE d.Datum >= $todaySql - INTERVAL 60 DAY
     GROUP BY w.id
     ORDER BY cnt DESC
     LIMIT 5"
)->fetchAll(PDO::FETCH_ASSOC);

$today = church_today();
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du analysierst kurze Wochen-Insights für den Music Director einer katholischen Pfarrei ({$CHURCH}).
Heute: {$today}.

Eingabe: aggregierte Statistiken zur App.
Ausgabe: 3-5 KURZE, praktisch nützliche Insights als JSON-Array
   [ { "title": "...", "body": "1-2 Sätze, max 200 Zeichen" }, ... ].

Beispiele für gute Insights:
- "Repertoire-Wiederholung: 'Amazing Grace' war 4× in 60 Tagen — vielleicht alternative Gnaden-Hymnen einplanen?"
- "Anstehende Abwesenheiten: 3 Section-Leader fehlen in den nächsten 14 Tagen — Subs früh organisieren."
- "Choir-Beteiligung: 45 aktive Mitglieder — beste Quote des Quartals."

Schreibe title und body auf Englisch.
Antworte NUR mit dem JSON-Array, kein einleitender Text.
SYS;

$userMsg = "Statistiken (Stand {$today}):\n" . json_encode($stats, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);

try {
    $claude = new ClaudeService();
    $resp = $claude->ask($userMsg, [
        'system' => $systemPrompt,
        'cache_system' => true,
        'feature' => 'insights',
        'model' => ClaudeService::MODEL_FAST,
        'max_tokens' => 600,
    ]);

    // JSON aus Antwort parsen (manchmal in ```json ... ``` gewrappt)
    $clean = trim($resp);
    if (str_starts_with($clean, '```')) {
        $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    }
    $insights = json_decode($clean, true);
    if (!is_array($insights)) {
        $insights = [['title' => 'AI Analysis', 'body' => trim($resp)]];
    }

    $payload = ['insights' => $insights, 'generated_at' => date('c'), 'stats' => $stats];   // parish-time-ok: an ISO moment with its offset

    // Cache schreiben (24h)
    $up = $pdo->prepare(
        "INSERT INTO AppConfig (`Key`, Value, Type)
         VALUES ('ai_insights_cache', ?, 'json')
         ON DUPLICATE KEY UPDATE Value = VALUES(Value)"
    );
    $up->execute([json_encode(['ts' => time(), 'day' => $today, 'payload' => $payload], JSON_UNESCAPED_UNICODE)]);

    echo json_encode($payload);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
