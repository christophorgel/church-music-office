<?php
/**
 * api/ai-organ-suggest.php — Orgelvorschläge für Processional/Prelude & Recessional/Postlude.
 *
 * NUR ORGAN LITERATURE (seit 30.09.2026, Wunsch des Nutzers): Quelle ist ausschließlich die Archiv-Kategorie
 * „Organ (Literature)" — nie die anderen Orgelkategorien (Organ +, 4 Hands & Feet, Hymn Tune Playing,
 * Organ School …) und keine externen Vorschläge. Aus dieser Kategorie entsteht eine Kandidatenliste
 * (passend zu Tages-Tunes, Thema, Saison), die KI wählt daraus; alles andere wird verworfen.
 *
 * POST { service_id } → { groups: [organ_processional, organ_recessional] }
 *   items: { tune, title(=Komponist), reason, source:'organ', in_library, worksId, organ:true }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle), CSRF;
// langer KI-Call → Session-Lock sofort freigeben (closeSession)
['pdo' => $pdo] = apiBootstrap(['restriction' => 'noAi', 'closeSession' => true]);

require_once __DIR__ . '/lib-hymn-titles.php';
require_once __DIR__ . '/occasion-helper.php';
require_once __DIR__ . '/claude-service.php';

$input     = json_decode(file_get_contents('php://input'), true) ?: [];
$serviceId = (int)($input['service_id'] ?? 0);
if (!$serviceId) { http_response_code(400); die(json_encode(['error' => 'service_id required'])); }

// Einzige Quelle: Kategorie „Organ (Literature)" (per Name, nicht per fester ID)
$litCat = (int)$pdo->query("SELECT id FROM Category WHERE Category = 'Organ (Literature)' LIMIT 1")->fetchColumn();
if (!$litCat) { http_response_code(500); die(json_encode(['error' => 'Category "Organ (Literature)" not found'])); }
$norm = fn($s) => mb_strtoupper(trim((string)$s));
// Titel-Normierung fürs Archiv-Matching (Kleinbuchstaben, Satzzeichen weg, Whitespace kollabiert)
$titleKey = function ($s) {
    $s = mb_strtolower(trim((string)$s));
    $s = preg_replace('/[\p{P}\p{S}]+/u', ' ', $s);
    return trim(preg_replace('/\s+/', ' ', $s));
};

$stmt = $pdo->prepare(
    "SELECT Datum, Feast, Jahreskreis, Farbe, ReadingsSummary,
            `Opening Hymn` AS OpeningHymn, Closing, Offertory, Communion
       FROM Dienste WHERE id = ?"
);
$stmt->execute([$serviceId]);
$svc = $stmt->fetch(PDO::FETCH_ASSOC);
if (!$svc) { http_response_code(404); die(json_encode(['error' => 'Service not found'])); }

// ── Tages-Tunes auflösen (WorksID → Tune-Name / Titel) ──
$resolveTune = function ($worksId) use ($pdo) {
    $worksId = (int)$worksId;
    if (!$worksId) return null;
    $r = $pdo->prepare("SELECT w.Title, t.Tune FROM Works w LEFT JOIN Tunes t ON t.id = w.TunesID WHERE w.id = ? LIMIT 1");
    $r->execute([$worksId]);
    $row = $r->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;
    $title = trim((string)($row['Title'] ?? ''));
    $tune  = trim((string)($row['Tune'] ?? ''));
    return ($title === '' && $tune === '') ? null : ['title' => $title, 'tune' => $tune];
};
$dayHymns = [
    'Eingangslied (Processional)' => $resolveTune($svc['OpeningHymn']),
    'Schlusslied (Recessional)'   => $resolveTune($svc['Closing']),
    'Gabenbereitung (Offertory)'  => $resolveTune($svc['Offertory']),
    'Kommunion (Communion)'       => $resolveTune($svc['Communion']),
];

// ── Pfarr-Orgelarchiv vollständig indexieren (id → Titel/Komponist, Titel-Key → id) ──
$archiveById = [];       // id => ['title','composer']
$archiveByTitleKey = []; // normierter Titel => id (für Matching von KI-Vorschlägen aufs Archiv)
foreach ($pdo->query(
    "SELECT w.id, w.Title, CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,'')) AS Composer
       FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
      WHERE w.CategoryID = $litCat AND w.Title IS NOT NULL AND w.Title <> ''"
)->fetchAll(PDO::FETCH_ASSOC) as $r) {
    $id = (int)$r['id'];
    $t  = trim((string)$r['Title']);
    $comp = trim((string)$r['Composer']);
    $archiveById[$id] = ['title' => $t, 'composer' => $comp];
    $k = $titleKey($t);
    if ($k !== '' && !isset($archiveByTitleKey[$k])) $archiveByTitleKey[$k] = $id;
}

// ── Kandidaten aus dem Archiv: passend zu Tages-Tunes + Thematik des Sonntags + Saison ──
$stop = ['the','and','for','with','from','your','dein','und','der','die','das','ein','eine','mass','hymn','song',
    'lord','gott','herr','jesu','jesus','christ','holy','that','this','they','them','their','then','than','will',
    'have','will','unto','into','about','which','while','when','where','there','here','were','was','are','our','out',
    'theme','reading','readings','first','second','gospel','psalm','sunday','ordinary','time','year','god','his','her',
    'who','whom','not','but','yet','sich','wird','dass','nicht','auch','eine','wird','sind'];
$tokensFrom = function ($text, $minLen = 5) use ($stop) {
    $out = [];
    foreach (preg_split('/\s+/', mb_strtolower((string)$text)) as $w) {
        $w = trim($w, " .,;:()\"'’—-");
        if (mb_strlen($w) >= $minLen && !in_array($w, $stop, true) && !is_numeric($w)) $out[$w] = true;
    }
    return $out;
};

$kw = [];      // Tages-Tunes (kurze Tokens ok)
foreach ($dayHymns as $h) {
    if (!$h) continue;
    foreach ([$h['tune'], $h['title']] as $s) foreach ($tokensFrom($s, 4) as $w => $_) $kw[$w] = true;
}
// Thematik des Sonntags (aus ReadingsSummary + Feast) → thematisch passende Orgelwerke finden
$themeKw = array_keys($tokensFrom(($svc['Feast'] ?? '') . ' ' . mb_substr((string)($svc['ReadingsSummary'] ?? ''), 0, 600), 5));
foreach (array_slice($themeKw, 0, 10) as $w) $kw[$w] = true;

$feastLc = mb_strtolower(($svc['Feast'] ?? '') . ' ' . ($svc['ReadingsSummary'] ?? ''));
$seasonMap = [
    'advent'    => ['advent', 'nun komm', 'veni', 'wachet auf', 'rorate'],
    'christmas' => ['christmas', 'noël', 'noel', 'nativity', 'weihnacht', 'in dulci', 'puer natus'],
    'epiphany'  => ['epiphany', 'wie schön leuchtet', 'stern'],
    'lent'      => ['lent', 'passion', 'kreuz', 'herzlich', 'attende', 'o sacred'],
    'holy'      => ['passion', 'crux', 'o sacred', 'tenebrae'],
    'easter'    => ['easter', 'ostern', 'victimae', 'erstanden', 'o filii', 'resurrection'],
    'ascension' => ['ascension', 'himmelfahrt'],
    'pentecost' => ['pentecost', 'pfingst', 'veni creator', 'komm heiliger'],
];
foreach ($seasonMap as $needle => $kws) {
    if (str_contains($feastLc, $needle)) foreach ($kws as $k) $kw[$k] = true;
}

$candidates = [];   // id => "Titel — Komponist"
$kws = array_slice(array_keys($kw), 0, 18);
if ($kws) {
    $likes = implode(' OR ', array_fill(0, count($kws), 'w.Title LIKE ?'));
    $params = array_map(fn($k) => '%' . $k . '%', $kws);
    $q = $pdo->prepare(
        "SELECT w.id, w.Title, CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,'')) AS Composer
           FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID
          WHERE w.CategoryID = $litCat AND ($likes) LIMIT 80"
    );
    $q->execute($params);
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $candidates[(int)$r['id']] = trim((string)$r['Title']) . (trim($r['Composer']) ? ' — ' . trim($r['Composer']) : '');
    }
}

// „schlecht" markierte Werke: einheitliches Werk-Flag Works.Disliked (eine Wahrheit pro Werk).
$dislikedWorks = [];
foreach ($pdo->query("SELECT id FROM Works WHERE Disliked=1")->fetchAll(PDO::FETCH_COLUMN) as $wid) { $dislikedWorks[(int)$wid] = true; }

// „Passt nicht zu diesem Anlass" (HymnAiReject, geteilt mit den Hymn-Tunes): für diesen
// occasion_key abgelehnte Stücke werden gefiltert UND Claude als „nicht vorschlagen" genannt.
[$occKey] = resolveOccasionKey(trim((string)($svc['Feast'] ?? '')));
$aiRejected = [];   // normierter Stück-Key => true
if ($occKey) {
    try {
        $rj = $pdo->prepare("SELECT TuneKey FROM HymnAiReject WHERE OccasionKey = ?");
        $rj->execute([$occKey]);
        foreach ($rj->fetchAll(PDO::FETCH_COLUMN) as $tk) { $tk = $norm($tk); if ($tk !== '') $aiRejected[$tk] = true; }
    } catch (\Throwable $e) { /* Tabelle fehlt → kein Filter */ }
}

// ── Prompt ──
$tunesLines = [];
foreach ($dayHymns as $slot => $h) {
    if (!$h) continue;
    $tunesLines[] = "- {$slot}: " . ($h['title'] ?: '—') . ($h['tune'] ? " (Tune: {$h['tune']})" : '');
}
$tunesBlock = $tunesLines ? implode("\n", $tunesLines) : '- (noch keine Lieder gewählt)';

$candLines = [];
foreach ($candidates as $id => $label) $candLines[] = "[{$id}] {$label}";
$candBlock = $candLines ? implode("\n", $candLines) : '- (keine passenden Archiv-Treffer gefunden)';

$today = church_today();
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du bist Organist und Music-Director an {$CHURCH}, einer katholischen Pfarrei. Heute: {$today}.

Aufgabe: Empfiehl ORGELWERKE für DIESEN Gottesdienst — frei und breit verwendbar (Prelude, Postlude,
Voluntary, Meditation zur Gabenbereitung/Kommunion). KEINE feste Beschränkung auf je EIN Ein-/Auszugsstück;
gib eine breite Auswahl passender Orgelwerke, aus der der Organist frei wählen kann.

Wähle nach diesen Kriterien (in dieser Priorität):
1. Passt das Stück zur THEMATIK/zu den Lesungen DIESES Sonntags (siehe Thema/Lesungen unten)?
2. Passt es zu den Hymn-Tunes des Tages (Orgelsatz/Choralvorspiel über eine der Tunes)?
3. Passt es zur liturgischen Saison, zum Fest und zur Farbe?

WICHTIG — NUR aus dem Pfarr-Orgelarchiv (Orgelliteratur):
- Dir wird eine Liste mit ARCHIV-KANDIDATEN gegeben (Format „[ID] Titel — Komponist"). Wähle AUSSCHLIESSLICH
  aus DIESER Liste und gib die jeweilige ID zurück (Feld "id"). Keine Stücke außerhalb der Liste.
- Begründe je Stück KURZ, warum es zum Sonntag passt (Thema/Tune/Saison) — auf Englisch.
- Gib bis zu 12 Vorschläge; wenn weniger Kandidaten wirklich passen, gib entsprechend weniger.

Antworte AUSSCHLIESSLICH mit gültigem JSON, ohne ```-Backticks und ohne Vortext:
{"organ":[{"id":123,"piece":"…","composer":"…","reason":"…"}]}
SYS;

$userMsg = "Anlass: " . ($svc['Feast'] ?: '—')
    . " | Datum: {$svc['Datum']} | Lesejahr: " . ($svc['Jahreskreis'] ?: '—')
    . " | Farbe: " . ($svc['Farbe'] ?: '—') . "\n"
    . ($svc['ReadingsSummary'] ? "Thema: {$svc['ReadingsSummary']}\n" : '')
    . "\nHymn-Tunes des Tages:\n{$tunesBlock}\n"
    . ($aiRejected ? "\nVom Music Director für DIESEN Anlass als unpassend markiert — diese Stücke NICHT vorschlagen: " . implode(', ', array_keys($aiRejected)) . "\n" : '')
    . "\nARCHIV-KANDIDATEN (nur hieraus wählen, ID zurückgeben):\n{$candBlock}";

try {
    $claude = new ClaudeService();
    $resp = $claude->ask($userMsg, ['system' => $systemPrompt, 'feature' => 'organ-suggest', 'max_tokens' => 8000]);

    $clean = trim($resp);
    if (str_starts_with($clean, '```')) $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    $parsed = json_decode($clean, true);
    if (!is_array($parsed) && preg_match('/\{.*\}/s', $clean, $m)) $parsed = json_decode($m[0], true);
    if (!is_array($parsed)) $parsed = [];

    $seen = [];
    $mkItem = function ($v) use (&$seen, $archiveById, $archiveByTitleKey, $titleKey, $dislikedWorks, $aiRejected, $norm) {
        $piece = trim((string)($v['piece'] ?? ''));
        if ($piece === '') return null;

        // Archiv-Auflösung: 1) gültige ID vom Modell, 2) Titel-Match gegen das ganze Archiv.
        $wid = 0;
        $id = (int)($v['id'] ?? 0);
        if ($id && isset($archiveById[$id])) {
            $wid = $id;
        } else {
            $k = $titleKey($piece);
            if ($k !== '' && isset($archiveByTitleKey[$k])) $wid = $archiveByTitleKey[$k];
        }
        // Nur Organ Literature: was sich nicht einem Werk dieser Kategorie zuordnen lässt, fällt weg
        if (!$wid) return null;
        // Titel/Komponist aus dem Archiv übernehmen (verlässlicher als Modell-Text).
        $piece = $archiveById[$wid]['title'] ?: $piece;

        // Echtes Werk als „schlecht" markiert (Works.Disliked) → nicht vorschlagen.
        if ($wid && isset($dislikedWorks[$wid])) return null;
        // 🚫 für diesen Anlass abgelehnt (HymnAiReject) → nicht vorschlagen.
        if (isset($aiRejected[$norm($piece)])) return null;

        $dupKey = hymnTitleKey($piece);
        if (isset($seen[$dupKey])) return null;
        $seen[$dupKey] = true;

        $composer = $wid ? ($archiveById[$wid]['composer'] ?: trim((string)($v['composer'] ?? '')))
                         : trim((string)($v['composer'] ?? ''));
        return [
            'tune'        => $piece,
            'title'       => $composer,         // Komponist als Subzeile
            'reason'      => trim((string)($v['reason'] ?? '')),
            'slot'        => '',
            'source'      => 'organ',
            'ref'         => $wid ? '' : 'not in archive',
            'in_library'  => (bool)$wid,
            'organ'       => true,
            'worksId'     => $wid ?: null,
        ];
    };

    // Eine breite Liste statt fixer Ein-/Auszugs-Slots (akzeptiert auch das alte processional/recessional-Format)
    $organItems = [];
    $rawList = array_merge(
        (array)($parsed['organ'] ?? []),
        (array)($parsed['processional'] ?? []),
        (array)($parsed['recessional'] ?? [])
    );
    foreach ($rawList as $v) { $it = $mkItem($v); if ($it) $organItems[] = $it; }

    // Nutzungs-Historie pro Orgelwerk: wann zuletzt (text_last) bzw. als Nächstes (text_next)
    // in einer regulären Messe gespielt? Organ-Werke liegen in denselben Slot-Spalten wie Hymnen.
    $serviceDate = substr((string)($svc['Datum'] ?? ''), 0, 10);
    $organWids = array_values(array_filter(array_map(fn($it) => (int)($it['worksId'] ?? 0), $organItems)));
    $usageByWork = [];   // wid => [dates]
    if ($organWids) {
        $widSet  = array_flip($organWids);
        $rotCols = ['Opening Hymn', 'Offertory', 'Communion', 'Closing', 'PostCommunionAnthem', 'Processional',
            'Recessional', 'ChoirPiece1', 'ChoirPiece2', 'ChoirPiece3', 'ChoirPiece4', 'ChoirPiece5', 'ChoirPiece6', 'ChoirPiece7'];
        $colList = implode(',', array_map(fn($c) => "`$c`", $rotCols));
        foreach ($pdo->query("SELECT id, Datum, $colList FROM Dienste WHERE Auswahl = 1") as $row) {
            if ((int)$row['id'] === $serviceId) continue;            // aktuellen Dienst ausnehmen
            $date = substr((string)$row['Datum'], 0, 10);
            if ($date === '') continue;
            foreach ($rotCols as $c) {
                $w = (int)($row[$c] ?? 0);
                if ($w > 0 && isset($widSet[$w])) $usageByWork[$w][] = $date;
            }
        }
    }
    $cut90   = $serviceDate !== '' ? church_day_modify($serviceDate, '-90 days') : '';
    $pastMax = function (array $dates) use ($serviceDate) {
        $p = $serviceDate === '' ? $dates : array_filter($dates, fn($d) => $d <= $serviceDate);
        return $p ? max($p) : null;
    };
    $futMin = function (array $dates) use ($serviceDate) {
        if ($serviceDate === '') return null;
        $f = array_filter($dates, fn($d) => $d > $serviceDate);
        return $f ? min($f) : null;
    };
    foreach ($organItems as &$it) {
        $wid   = (int)($it['worksId'] ?? 0);
        $dates = $wid > 0 ? ($usageByWork[$wid] ?? []) : [];
        $it['text_last']   = $pastMax($dates);
        $it['text_next']   = $futMin($dates);
        $it['recent_used'] = $cut90 !== '' && $it['text_last'] && $it['text_last'] >= $cut90;
    }
    unset($it);

    $groups = [];
    if ($organItems) $groups[] = ['key' => 'organ', 'label' => '🎹 Organ works', 'items' => $organItems];

    echo json_encode(['groups' => $groups], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[ai-organ-suggest] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Organ suggestions failed']);
}
