<?php
/**
 * api/ai-usage.php — Übersicht aller KI-Einsatzstellen in der App (Insights → AI Usage).
 *
 * Liefert einen statischen Katalog jeder Stelle, an der wir Claude/Bedrock
 * verwenden (Feature-Tag, Zweck, Modell, Endpoint, aufrufendes UI), und
 * kombiniert ihn mit Live-Nutzung + Kosten aus der `_ai_log`-Tabelle
 * (Aufrufe, Tokens, letzte Nutzung, geschätzte Kosten pro Feature).
 *
 * Kosten werden aus den real geloggten Tokens × Preisen je Modell berechnet
 * (siehe PRICING). Test-Feature-Tags werden gefiltert, entfernte Endpoints als
 * „Retired" markiert.
 *
 * GET [?since=YYYY-MM-DD][&until=YYYY-MM-DD][&months=N]
 *   since/until filtern Katalog-Stats + Totals (until inklusive).
 *   Monatstrend: im Zeitraum since..until; ohne since die letzten `months` Monate (Default 12).
 * → {
 *   models:   [{ key, name, suited_for, price_in, price_out }],
 *   features: [{ key, name, purpose, model, endpoint, surface, area,
 *                calls, input_tokens, output_tokens, last_used, cost_usd }],
 *   totals:   { calls, input_tokens, output_tokens, cost_usd },
 *   monthly:  { months: ['YYYY-MM', …], features: [{ key, name, cost: [..], calls: [..] }] },
 *   budget:   { limit_usd: float|null, month: 'YYYY-MM', month_cost_usd: float },
 *   pricing_note, logged_since, since, until
 * }
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin only']));
}

require_once __DIR__ . '/db.php';

$pdo = getDB();

// ── Parameter ──
$dateParam = static function (string $key): ?string {
    $v = $_GET[$key] ?? '';
    return (is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) ? $v : null;
};
$since  = $dateParam('since');
$until  = $dateParam('until');
$months = max(1, min(60, (int) ($_GET['months'] ?? 12)));

// ── Preise pro Modell (USD / 1 Mio. Tokens, Anthropic-Listenpreise) ──
// Schlüssel = Modell-Präfix nach Normalisierung (Region-Präfix „eu.anthropic." und
// Bedrock-Suffix „-v1:0" werden entfernt). Cache: read ≈ 0,1× input, write ≈ 1,25× input.
$PRICING = [
    'claude-opus-4-5'   => ['in' => 5.00, 'out' => 25.00],
    'claude-opus-4-6'   => ['in' => 5.00, 'out' => 25.00],
    'claude-sonnet-4-6' => ['in' => 3.00, 'out' => 15.00],
    'claude-haiku-4-5'  => ['in' => 1.00, 'out' => 5.00],
];
$PRICE_DEFAULT = ['in' => 3.00, 'out' => 15.00];   // Fallback = Sonnet
const CACHE_READ_FACTOR  = 0.10;
const CACHE_WRITE_FACTOR = 1.25;

/** Modell-ID auf den Preis-Schlüssel abbilden. */
$priceFor = static function (string $model) use ($PRICING, $PRICE_DEFAULT): array {
    $m = strtolower(trim($model));
    $m = preg_replace('/^(?:[a-z]{2,6}\.)?anthropic\./', '', $m);
    $m = preg_replace('/-v\d+(?::\d+)?$/', '', $m);
    foreach ($PRICING as $prefix => $p) {
        if (str_starts_with($m, $prefix)) return $p;
    }
    return $PRICE_DEFAULT;
};

// ── Modell-Übersicht: wofür welches Modell + Kosten ──
$MODELS = [
    [
        'key' => 'claude-sonnet-4-6',
        'name' => 'Claude Sonnet 4.6',
        'suited_for' => 'Default for demanding tasks: chat with tool use, analysis, vision (scores/PDF), repertoire and occasion suggestions.',
        'price_in' => 3.00, 'price_out' => 15.00,
    ],
    [
        'key' => 'claude-haiku-4-5-20251001',
        'name' => 'Claude Haiku 4.5',
        'suited_for' => 'Fast and inexpensive for simple, frequent tasks: insights, lyrics/psalm extraction, spell checking, hymn research.',
        'price_in' => 1.00, 'price_out' => 5.00,
    ],
];

// ── Statischer Katalog (key = 'feature'-Tag aus ClaudeService) ──
// area: 'ui' | 'background' | 'cli'
$CATALOG = [
    // ─── UI-Features ───
    ['key' => 'chatbot', 'area' => 'ui', 'name' => 'AI Chat (music director assistant)',
     'purpose' => 'Chatbot with database access through tools (services, archive, liturgy, web search).',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/ai-chat.php', 'surface' => 'AI sidebar / ReAnalyzeArchive'],
    ['key' => 'search', 'area' => 'ui', 'name' => 'AI Search (natural language)',
     'purpose' => 'Natural-language search with tool use over the database.',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/ai-search.php', 'surface' => 'Global search'],
    ['key' => 'insights', 'area' => 'ui', 'name' => 'Weekly AI Insights',
     'purpose' => 'Short insight cards from service and repertoire stats (24 h cache).',
     'model' => 'claude-haiku-4-5-20251001', 'endpoint' => 'api/ai-insights.php', 'surface' => 'Dashboard'],
    ['key' => 'repertoire-suggest', 'area' => 'ui', 'name' => 'Repertoire Suggestions',
     'purpose' => 'AI hymn suggestions for a service based on the readings.',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/ai-repertoire-suggest.php', 'surface' => 'AIRepertoireModal'],
    ['key' => 'sheet-analyze', 'area' => 'ui', 'name' => 'Sheet Music Analysis (vision)',
     'purpose' => 'Sheet music analyzer: title, composer and voicing from PDF or image.',
     'model' => 'claude-sonnet-4-6 (Vision)', 'endpoint' => 'api/ai-sheet-analyze.php', 'surface' => 'Archive / score upload'],
    ['key' => 'readings-overview', 'area' => 'ui', 'name' => 'Readings Overview',
     'purpose' => 'AI overview of the liturgy (theme + readings) for a Sunday.',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/readings-overview-generate.php', 'surface' => 'Service detail, Generate Plan'],
    ['key' => 'occasion-suggest', 'area' => 'ui', 'name' => 'Occasion Suggestions',
     'purpose' => 'AI suggestions for assigning liturgical occasions to choir pieces.',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/occasion-suggest.php', 'surface' => 'Archive / work editor'],
    ['key' => 'lyrics-extract', 'area' => 'ui', 'name' => 'Lyrics Extraction',
     'purpose' => 'Extracts lyrics from sources (part of occasion suggestions).',
     'model' => 'claude-haiku-4-5-20251001', 'endpoint' => 'api/occasion-suggest.php', 'surface' => 'Archive / work editor'],
    ['key' => 'archive-import', 'area' => 'ui', 'name' => 'Archive Bulk Import',
     'purpose' => 'Multi-page PDF analysis that extracts work data during bulk import.',
     'model' => 'claude-sonnet-4-6 (Vision)', 'endpoint' => 'api/archive-import.php', 'surface' => 'Archive import'],
    ['key' => 'psalm-verses-extract', 'area' => 'ui', 'name' => 'Psalm Verse Extraction',
     'purpose' => 'Extracts psalm verses from a cantor PDF or text.',
     'model' => 'claude-haiku-4-5-20251001', 'endpoint' => 'api/psalm-verses-extract.php', 'surface' => 'Psalm editor'],
    ['key' => 'psalm-spellcheck', 'area' => 'ui', 'name' => 'Psalm Spell Check',
     'purpose' => 'Spell check of the extracted psalm verses.',
     'model' => 'claude-haiku-4-5-20251001', 'endpoint' => 'api/psalm-verses-extract.php', 'surface' => 'Psalm editor'],
    ['key' => 'journal-assign', 'area' => 'ui', 'name' => 'Choir Journal: Assign Notes to Pieces',
     'purpose' => 'Splits a dictated or typed rehearsal note into one journal note per piece (preview, saved only on confirmation).',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/ai-journal-assign.php', 'surface' => 'Choir → Journal'],

    // ─── Hintergrund / Automation ───
    ['key' => 'automation-choir-thanks', 'area' => 'background', 'name' => 'Automation: Choir Thank-You Email',
     'purpose' => 'Generates email drafts for the automation engine (e.g. choir thank-you).',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'api/automation-lib.php', 'surface' => 'Automations'],
    ['key' => 'email-digest', 'area' => 'background', 'name' => 'Email Digest (cron)',
     'purpose' => 'Automated email digests from the automation engine.',
     'model' => 'claude-sonnet-4-6', 'endpoint' => 'scripts/email-digest-cron.php', 'surface' => 'Cron'],

    // ─── CLI / Batch-Skripte ───
];

// ── Eingestellte Features (Endpoint entfernt, Log-Daten bleiben) ──
$RETIRED = [
    'forscore-import'    => 'ForScore Import (removed 06/12/2026)',
    'tune-extract'       => 'Tune Extraction (endpoint removed)',
    'choir-import'       => 'Choir Import (endpoint removed)',
    'choir-import-reason'=> 'Choir Import: Reasoning (removed)',
    'pdf-split-analyze'  => 'PDF Split Analysis (removed)',
    'tune-spelling'      => 'Tune Spelling (removed)',
    'pdf-analyze'        => 'PDF Title/Composer (removed 07/09/2026)',
    'voice-memo'         => 'Voice Memo Structuring (removed 07/09/2026)',
    'tunes-review'       => 'AI Curator Tune Review (removed 07/09/2026)',
    'composer-enrich'    => 'Composer Birth/Death Years (removed 09/13/2026)',
    'composer-enrich-bulk' => 'Composer Years, bulk CLI (removed 09/13/2026)',
];

// ── Test-/Wegwerf-Tags ausfiltern ──
$isTestTag = static function (string $key): bool {
    return $key === 'test' || $key === 'smoketest' || $key === 'test-bedrock' || $key === 'dbg'
        || str_ends_with($key, '-test');
};

// ── Kostenberechnung aus geloggten Tokens ──
$costFor = static function (string $model, array $r) use ($priceFor): float {
    $p = $priceFor($model);
    return ((int)$r['ti']) / 1e6 * $p['in']
         + ((int)$r['tout']) / 1e6 * $p['out']
         + ((int)$r['cr']) / 1e6 * $p['in'] * CACHE_READ_FACTOR
         + ((int)$r['cw']) / 1e6 * $p['in'] * CACHE_WRITE_FACTOR;
};

// Zeitfilter auf _ai_log.ts: from/to sind Tage der Pfarrei, to inklusive. OLQA: ts ist CURRENT_TIMESTAMP,
// also die Uhr der Datenbank (church_db_timezone()), nicht UTC → Grenzen auf der DB-Uhr
$rangeSql = static function (?string $from, ?string $to, array &$params): string {
    $w = [];
    if ($from) { $w[] = 'ts >= ?'; $params[] = church_day_bounds_db($from)[0]; }
    if ($to)   { $w[] = 'ts < ?';  $params[] = church_day_bounds_db($to)[1]; }
    return $w ? ('WHERE ' . implode(' AND ', $w)) : '';
};

const AGG_COLS = "COUNT(*) AS calls,
                  COALESCE(SUM(input_tokens),0)       AS ti,
                  COALESCE(SUM(output_tokens),0)      AS tout,
                  COALESCE(SUM(cache_read_tokens),0)  AS cr,
                  COALESCE(SUM(cache_write_tokens),0) AS cw";

// ── Live-Stats aus _ai_log (pro Feature + Modell aggregiert, im Zeitraum) ──
$stats = [];        // feature => aggregierte Werte inkl. cost
$loggedSince = null;
$monthly = ['months' => [], 'features' => []];
$budget = ['limit_usd' => null, 'month' => substr(church_today(), 0, 7), 'month_cost_usd' => 0.0];

try {
    $params = [];
    $where = $rangeSql($since, $until, $params);
    $st = $pdo->prepare(
        "SELECT feature, model, " . AGG_COLS . ", MAX(ts) AS last_used
           FROM _ai_log $where
          GROUP BY feature, model"
    );
    $st->execute($params);

    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $f = $r['feature'];
        if (!isset($stats[$f])) {
            $stats[$f] = ['calls' => 0, 'ti' => 0, 'to' => 0, 'cost' => 0.0, 'last_used' => null];
        }
        $stats[$f]['calls'] += (int)$r['calls'];
        $stats[$f]['ti']    += (int)$r['ti'];
        $stats[$f]['to']    += (int)$r['tout'];
        $stats[$f]['cost']  += $costFor($r['model'] ?? '', $r);
        if ($r['last_used'] && $r['last_used'] > ($stats[$f]['last_used'] ?? '')) {
            $stats[$f]['last_used'] = $r['last_used'];
        }
    }
    $loggedSince = $pdo->query("SELECT MIN(ts) FROM _ai_log")->fetchColumn() ?: null;

    // ── Monatstrend je Feature ──
    // Nach Stunden (UTC) gezählt, dann jede Stunde dem Monat der Pfarrei zugeordnet: ein Aufruf
    // am letzten Abend eines Monats gehört zu diesem Monat, nicht zum nächsten.
    $trendFrom = $since ?? substr(church_today('first day of -' . ($months - 1) . ' months'), 0, 7) . '-01';
    $tParams = [];
    $tWhere = $rangeSql($trendFrom, $until, $tParams);
    $tst = $pdo->prepare(
        "SELECT DATE_FORMAT(ts, '%Y-%m-%d %H:00:00') AS hour_utc, feature, model, " . AGG_COLS . "
           FROM _ai_log $tWhere
          GROUP BY hour_utc, feature, model"
    );
    $tst->execute($tParams);
    $byFeature = [];   // feature => [ym => [cost, calls]]
    $monthSet = [];
    foreach ($tst->fetchAll(PDO::FETCH_ASSOC) as $r) {
        if ($isTestTag($r['feature'])) continue;
        $ym = church_format_instant($r['hour_utc'], 'Y-m', church_db_timezone());   // Stunde auf der DB-Uhr
        $monthSet[$ym] = true;
        $byFeature[$r['feature']][$ym]['cost']  = ($byFeature[$r['feature']][$ym]['cost'] ?? 0) + $costFor($r['model'] ?? '', $r);
        $byFeature[$r['feature']][$ym]['calls'] = ($byFeature[$r['feature']][$ym]['calls'] ?? 0) + (int)$r['calls'];
    }
    // Lückenlose Monatsachse (auch Monate ohne Aufrufe)
    if ($monthSet) {
        $first = min(array_keys($monthSet));
        $last  = max(array_keys($monthSet));
        for ($d = new DateTimeImmutable($first . '-01', new DateTimeZone('UTC')); $d->format('Y-m') <= $last; $d = $d->modify('+1 month')) {
            $monthly['months'][] = $d->format('Y-m');
        }
    }
    $names = array_column($CATALOG, 'name', 'key') + $RETIRED;
    foreach ($byFeature as $key => $perMonth) {
        $cost = [];
        $calls = [];
        foreach ($monthly['months'] as $ym) {
            $cost[]  = round($perMonth[$ym]['cost'] ?? 0, 4);
            $calls[] = (int)($perMonth[$ym]['calls'] ?? 0);
        }
        $monthly['features'][] = ['key' => $key, 'name' => $names[$key] ?? $key, 'cost' => $cost, 'calls' => $calls];
    }
    usort($monthly['features'], fn($a, $b) => array_sum($b['cost']) <=> array_sum($a['cost']));

    // ── Budget: Kosten des laufenden Monats (unabhängig vom Zeitraum) ──
    $bst = $pdo->prepare(
        "SELECT feature, model, " . AGG_COLS . "
           FROM _ai_log
          WHERE ts >= ?
          GROUP BY feature, model"
    );
    $bst->execute([church_day_bounds_db(substr($budget['month'], 0, 7) . '-01')[0]]);   // ab Mitternacht am 1. in der Pfarrei (DB-Uhr)
    $bRows = $bst->fetchAll(PDO::FETCH_ASSOC);
    $monthCost = 0.0;
    foreach ($bRows as $r) {
        if ($isTestTag($r['feature'])) continue;
        $monthCost += $costFor($r['model'] ?? '', $r);
    }
    $budget['month_cost_usd'] = round($monthCost, 2);
} catch (Throwable $e) {
    // _ai_log fehlt evtl. → Katalog ohne Live-Daten
}

try {
    $bst = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'ai_monthly_budget_usd' LIMIT 1");
    $bst->execute();
    $raw = $bst->fetchColumn();
    if ($raw !== false && is_numeric(trim((string) $raw)) && (float) $raw > 0) {
        $budget['limit_usd'] = round((float) $raw, 2);
    }
} catch (Throwable $e) {
    // ohne Budget weiter
}

$totals = ['calls' => 0, 'input_tokens' => 0, 'output_tokens' => 0, 'cost_usd' => 0.0];
$features = [];

$pushFeature = static function (array $f, ?array $s) use (&$features, &$totals) {
    $f['calls']         = $s['calls'] ?? 0;
    $f['input_tokens']  = $s['ti'] ?? 0;
    $f['output_tokens'] = $s['to'] ?? 0;
    $f['cost_usd']      = round($s['cost'] ?? 0.0, 4);
    $f['last_used']     = $s['last_used'] ?? null;
    $totals['calls']         += $f['calls'];
    $totals['input_tokens']  += $f['input_tokens'];
    $totals['output_tokens'] += $f['output_tokens'];
    $totals['cost_usd']      += $f['cost_usd'];
    $features[] = $f;
};

// 1) Katalog-Features
foreach ($CATALOG as $f) {
    $pushFeature($f, $stats[$f['key']] ?? null);
}

// 2) Log-Tags ohne Katalog: Test rausfiltern, Eingestellte labeln, Rest = „Other"
$known = array_column($CATALOG, 'key');
foreach ($stats as $key => $s) {
    if (in_array($key, $known, true)) continue;
    if ($isTestTag($key)) continue;

    if (isset($RETIRED[$key])) {
        $pushFeature([
            'key' => $key, 'area' => 'retired', 'name' => $RETIRED[$key],
            'purpose' => 'Endpoint was removed — historical log data only.',
            'model' => '—', 'endpoint' => '— (removed)', 'surface' => '—',
        ], $s);
    } else {
        $pushFeature([
            'key' => $key, 'area' => 'other', 'name' => $key,
            'purpose' => '(not in the catalog — feature tag from the log)',
            'model' => '—', 'endpoint' => '—', 'surface' => '—',
        ], $s);
    }
}

$totals['cost_usd'] = round($totals['cost_usd'], 2);

echo json_encode([
    'models'       => $MODELS,
    'features'     => $features,
    'totals'       => $totals,
    'monthly'      => $monthly,
    'budget'       => $budget,
    'since'        => $since,
    'until'        => $until,
    'pricing_note' => 'Cost = logged tokens × list price per model (Opus 4.5: $5/$25 per 1M tokens). Cache: read 0.1× / write 1.25× input price. Amounts in US$, estimates only.',
    'logged_since' => $loggedSince,
]);
