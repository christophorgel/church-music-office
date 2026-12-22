<?php
/**
 * api/ai-repertoire-suggest.php — A1: AI-Repertoire-Vorschläge.
 *
 * Eingabe: service_id (oder direkt die Lesungs-Daten + Liturgical Season).
 * Ausgabe: 5-8 Hymn-Vorschläge mit Begründung, gefiltert nach existierenden
 * Works in der DB.
 *
 * POST { service_id: int }
 * → { suggestions: [{ slot: 'open'|'offertory'|'communion'|'close', work_id: int|null,
 *                     title: string, composer?: string, reason: string,
 *                     last_used?: string, in_library: bool }] }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle), CSRF
['pdo' => $pdo] = apiBootstrap(['restriction' => 'noAi']);

require_once __DIR__ . '/claude-service.php';

$input = json_decode(file_get_contents('php://input'), true);
$serviceId = (int)($input['service_id'] ?? 0);
if (!$serviceId) {
    http_response_code(400);
    die(json_encode(['error' => 'service_id required']));
}

// Service laden
$stmt = $pdo->prepare(
    "SELECT id, Datum, Auswahl, Feast, Rang, Farbe, Jahreskreis,
            `Lesung 1`, Psalm, `Lesung 2`, Evangelium,
            `Opening Hymn`, Offertory, Communion, Closing
     FROM Dienste WHERE id = ?"
);
$stmt->execute([$serviceId]);
$svc = $stmt->fetch(PDO::FETCH_ASSOC);
if (!$svc) {
    http_response_code(404);
    die(json_encode(['error' => 'Service not found']));
}

// Kandidaten-Liste: alle Hymnen mit Composer-Name (CategoryID 1=Choir, 4=HymnTune)
$worksStmt = $pdo->query(
    "SELECT w.id, w.Title, cat.Category, CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,'')) AS Komponist
     FROM Works w
     LEFT JOIN Composer c ON c.id = w.ComposerID
     LEFT JOIN Category cat ON cat.id = w.CategoryID
     WHERE w.CategoryID IN (1, 4)
     ORDER BY w.Title"
);
$works = $worksStmt->fetchAll(PDO::FETCH_ASSOC);

// Repertoire-History: was wurde in den letzten 90 Tagen verwendet?
$historyStmt = $pdo->prepare(
    "SELECT w.id, w.Title, MAX(d.Datum) AS last_used, COUNT(*) AS uses_60d
     FROM Dienste d
     JOIN Works w ON w.id IN (d.`Opening Hymn`, d.Offertory, d.Communion, d.Closing)
     WHERE d.Datum BETWEEN ? - INTERVAL 90 DAY AND ?
     GROUP BY w.id"
);
$historyStmt->execute([church_today(), $svc['Datum']]);
$history = [];
foreach ($historyStmt->fetchAll(PDO::FETCH_ASSOC) as $h) {
    $history[(int)$h['id']] = $h;
}

// Library auf <500 Einträge limitieren um Tokens zu sparen — sortiere nach
// "wann zuletzt benutzt" (long unused first → bekommt Vorrang in Vorschlägen)
usort($works, function($a, $b) use ($history) {
    $aLast = $history[(int)$a['id']]['last_used'] ?? '0000-00-00';
    $bLast = $history[(int)$b['id']]['last_used'] ?? '0000-00-00';
    return strcmp($aLast, $bLast);
});
$worksTrim = array_slice($works, 0, 400);

$libraryText = "ID|Title|Composer|Category|LastUsed\n";
foreach ($worksTrim as $w) {
    $hi = $history[(int)$w['id']] ?? null;
    $libraryText .= sprintf(
        "%d|%s|%s|%s|%s\n",
        $w['id'],
        str_replace('|', ' ', (string)$w['Title']),
        str_replace('|', ' ', (string)($w['Komponist'] ?? '')),
        $w['Category'] ?? '',
        $hi['last_used'] ?? '-'
    );
}

$today = church_today();
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du bist ein katholischer Music-Director-Assistant für {$CHURCH}.
Heute: {$today}.

Deine Aufgabe: Für einen konkreten Sonntags-Service Vorschläge für 4 Hymn-Slots:
opening, offertory, communion, closing.

Kriterien:
- Liturgisch passend (Lesungen, Saison, Feast)
- Variation (vermeide Lieder die im letzten Monat liefen)
- Bevorzuge Werke aus der bereitgestellten Library (gib `work_id` an)
- Wenn nichts Passendes in der Library ist, schlage extern vor (`work_id: null`)

Antworte AUSSCHLIESSLICH mit gültigem JSON in dieser Form:
{
  "suggestions": [
    {"slot":"open","work_id":123,"title":"...","composer":"...","reason":"1 Satz warum, auf Englisch"},
    {"slot":"offertory","work_id":456,"title":"...","composer":"...","reason":"..."},
    {"slot":"communion","work_id":789,"title":"...","composer":"...","reason":"..."},
    {"slot":"close","work_id":234,"title":"...","composer":"...","reason":"..."}
  ]
}
Keine ```-Backticks, kein einleitender Text — nur das JSON-Objekt.
SYS;

// Kuratierte Chorvorschläge dieses Anlasses als Kontext (read-only, hilft bei passender Hymnenwahl)
$curatedText = '';
require_once __DIR__ . '/occasion-helper.php';
$occKey = $svc['Feast'] ? feastToOccasion($svc['Feast']) : null;
if ($occKey) {
    $cs = $pdo->prepare("
        SELECT w.Title AS t, o.reason AS r
        FROM WorkLiturgicalOccasion o JOIN Works w ON w.id = o.work_id
        WHERE o.occasion_key = ? ORDER BY w.Title LIMIT 12");
    $cs->execute([$occKey]);
    $lines = [];
    foreach ($cs->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $lines[] = '- ' . $row['t'] . ($row['r'] ? ' — ' . $row['r'] : '');
    }
    if ($lines) {
        $curatedText = "\n\nKuratierte Chorstücke (Repertoire des Chorleiters) für diesen Sonntag — als thematischer Anhalt für passende Gemeindelieder, NICHT in die Slots übernehmen:\n" . implode("\n", $lines);
    }
}

$userMsg = "Service-Daten:\n"
    . "Datum: {$svc['Datum']}, Feast: " . ($svc['Feast'] ?: '—')
    . ", Saison: " . ($svc['Jahreskreis'] ?: '—') . ", Farbe: " . ($svc['Farbe'] ?: '—') . "\n"
    . "Lesung 1: " . ($svc['Lesung 1'] ?: '—') . "\n"
    . "Psalm: " . ($svc['Psalm'] ?: '—') . "\n"
    . "Lesung 2: " . ($svc['Lesung 2'] ?: '—') . "\n"
    . "Evangelium: " . ($svc['Evangelium'] ?: '—') . "\n\n"
    . "Verfügbare Library (sortiert: lange ungenutzt zuerst):\n" . $libraryText
    . $curatedText;

try {
    $claude = new ClaudeService();
    $resp = $claude->ask($userMsg, [
        'system' => $systemPrompt,
        'cache_system' => true,
        'feature' => 'repertoire-suggest',
        'max_tokens' => 1024,
    ]);

    $clean = trim($resp);
    if (str_starts_with($clean, '```')) {
        $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    }
    $parsed = json_decode($clean, true);
    if (!is_array($parsed) || !isset($parsed['suggestions'])) {
        throw new Exception('AI response could not be parsed: ' . substr($resp, 0, 200));
    }

    // Anreichern: lookup last_used + in_library
    foreach ($parsed['suggestions'] as &$s) {
        $wid = isset($s['work_id']) && $s['work_id'] !== null ? (int)$s['work_id'] : null;
        if ($wid && isset($history[$wid])) {
            $s['last_used'] = $history[$wid]['last_used'];
        }
        $s['in_library'] = $wid !== null;
    }

    echo json_encode($parsed);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
