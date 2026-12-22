<?php
/**
 * api/ai-tunes-suggest.php — Hymn-Tune-Vorschläge fürs Service-Modal, gruppiert.
 *
 * Liefert pro Dienst zwei Gruppen:
 *   - archive : dem Anlass bereits zugeordnete Archiv-Werke (WorkLiturgicalOccasion)
 *   - ai      : KI-Themen-Tunes (Repertoire zuerst, dann Hymnal 1982, dann Rest)
 *
 * Gefiltert werden Works.Disliked (global) und HymnAiReject (pro Anlass).
 *
 * POST { service_id: int }
 * → { occasion: {feast, cycle, litCalId}, groups: [{key,label,items:[{tune,title,reason,slot,source,ref,in_library}]}] }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle), CSRF. Session-Lock
// SOFORT freigeben (closeSession): der KI-Call unten dauert ~30 s und würde sonst die PHP-Session-Sperre
// die ganze Zeit halten → jeder parallele Request (z. B. das Service-Modal erneut öffnen) hängt bis
// hierher fertig ist. Wir schreiben danach nicht mehr in $_SESSION.
['pdo' => $pdo] = apiBootstrap(['restriction' => 'noAi', 'closeSession' => true]);

require_once __DIR__ . '/lib-hymn-titles.php';
require_once __DIR__ . '/occasion-helper.php';
require_once __DIR__ . '/claude-service.php';

$input = json_decode(file_get_contents('php://input'), true);
$serviceId = (int)($input['service_id'] ?? 0);
if (!$serviceId) {
    http_response_code(400);
    die(json_encode(['error' => 'service_id required']));
}

$stmt = $pdo->prepare(
    "SELECT id, Datum, Feast, Jahreskreis, Farbe,
            `Lesung 1`, Psalm, `Lesung 2`, Evangelium, ReadingsSummary
     FROM Dienste WHERE id = ?"
);
$stmt->execute([$serviceId]);
$svc = $stmt->fetch(PDO::FETCH_ASSOC);
if (!$svc) {
    http_response_code(404);
    die(json_encode(['error' => 'Service not found']));
}

$norm = fn($s) => mb_strtoupper(trim((string)$s));

// Easter Vigil: für die Tune-Suche („Matching Hymn Tunes") gilt OSTERN — die
// Easter-Sunday-Zuordnungen/Lesungen passen.
$effFeast = trim((string)($svc['Feast'] ?? ''));
if (mb_strtolower($effFeast) === 'easter vigil') $effFeast = 'Easter Sunday';

// ── Anlass an den liturgischen Kalender koppeln (Feast → LiturgicalCalendarID) ──
$litCalId = 0;
if ($effFeast !== '') {
    $lc = $pdo->prepare("SELECT id FROM LiturgicalCalendar WHERE Feast = ? LIMIT 1");
    $lc->execute([$effFeast]);
    $litCalId = (int)($lc->fetchColumn() ?: 0);
}
$cycle = $norm($svc['Jahreskreis'] ?? '');
if (!in_array($cycle, ['A', 'B', 'C'], true)) $cycle = 'ALL';

// ── Anlass-Schlüssel fürs Archiv (WorkLiturgicalOccasion) — deckt auch benannte Feste ab ──
[$occKey] = resolveOccasionKey($effFeast);

// ── „Passt nicht zu diesem Anlass" (HymnAiReject): für diesen occasion_key abgelehnte KI-Tunes.
//    Werden aus der KI-Liste gefiltert UND Claude als „nicht vorschlagen" genannt → die KI lernt. ──
$aiRejected = [];   // normierter Tune-Key => true
if ($occKey) {
    try {
        $rj = $pdo->prepare("SELECT TuneKey FROM HymnAiReject WHERE OccasionKey = ?");
        $rj->execute([$occKey]);
        foreach ($rj->fetchAll(PDO::FETCH_COLUMN) as $tk) { $tk = $norm($tk); if ($tk !== '') $aiRejected[$tk] = true; }
    } catch (\Throwable $e) { /* Tabelle evtl. noch nicht migriert → kein Filter */ }
}

// „schlecht" markierte Werke: einheitliches Werk-Flag Works.Disliked (eine Wahrheit pro Werk).
$dislikedWorks = [];
foreach ($pdo->query("SELECT id FROM Works WHERE Disliked=1")->fetchAll(PDO::FETCH_COLUMN) as $wid) {
    $dislikedWorks[(int)$wid] = true;
}

// ── Repertoire-Tunes (Tunes.Tune) → in_library-Markierung + KI-Kontext ──
$repertoire = [];
foreach ($pdo->query("SELECT Tune FROM Tunes WHERE Tune IS NOT NULL AND Tune <> ''")->fetchAll(PDO::FETCH_COLUMN) as $n) {
    $n = trim((string)$n);
    if ($n !== '') $repertoire[$norm($n)] = $n;
}

// ── Tune → WorksID (mit vorhandener Datei) → für das 👁-Noten-Modal im Panel ──
$tuneWorkId = [];
foreach ($pdo->query(
    "SELECT t.Tune, w.id AS wid FROM Tunes t
       JOIN Works w ON w.TunesID = t.id
       JOIN Files f ON f.WorksID = w.id
      WHERE t.Tune IS NOT NULL AND t.Tune <> '' ORDER BY w.id"
)->fetchAll(PDO::FETCH_ASSOC) as $row) {
    $k = $norm($row['Tune']);
    if ($k !== '' && !isset($tuneWorkId[$k])) $tuneWorkId[$k] = (int)$row['wid'];
}

// ── Hymnal-1982-Tunes (Works⋈Tunes, HymnalsID=3) ──
$h1982 = [];
foreach ($pdo->query(
    "SELECT DISTINCT t.Tune FROM Works w
       JOIN Tunes t ON t.id = w.TunesID
      WHERE w.HymnalsID = 3 AND w.TunesID > 0 AND t.Tune IS NOT NULL AND t.Tune <> ''"
)->fetchAll(PDO::FETCH_COLUMN) as $n) {
    $n = trim((string)$n);
    if ($n !== '') $h1982[$norm($n)] = true;
}

// ── Dem Anlass bereits zugeordnete Archiv-Werke (WorkLiturgicalOccasion), occasion_key-basiert ──
$archiveItems = [];
$seenArchive  = [];   // Dedup-Menge (Titel|Slot)
if ($occKey) {
    // Nur Hymnen (CategoryID=4) — WLO enthält auch Antiphonen/Orgelwerke, die hier nicht hingehören.
    if (in_array($cycle, ['A', 'B', 'C'], true)) {
        $sqlW = "SELECT wlo.slot AS Slot, wlo.source AS Source, w.id AS wid, w.Title AS wtitle, t.Tune AS wtune
                   FROM WorkLiturgicalOccasion wlo
                   JOIN Works w ON w.id = wlo.work_id AND w.CategoryID = 4
                   LEFT JOIN Tunes t ON t.id = w.TunesID
                  WHERE wlo.occasion_key = ? AND (wlo.cycle = ? OR wlo.cycle IS NULL)
                  ORDER BY (wlo.slot = ''), wlo.slot, w.Title";
        $paramsW = [$occKey, $cycle];
    } else {
        $sqlW = "SELECT wlo.slot AS Slot, wlo.source AS Source, w.id AS wid, w.Title AS wtitle, t.Tune AS wtune
                   FROM WorkLiturgicalOccasion wlo
                   JOIN Works w ON w.id = wlo.work_id AND w.CategoryID = 4
                   LEFT JOIN Tunes t ON t.id = w.TunesID
                  WHERE wlo.occasion_key = ?
                  ORDER BY (wlo.slot = ''), wlo.slot, w.Title";
        $paramsW = [$occKey];
    }
    $ws = $pdo->prepare($sqlW);
    $ws->execute($paramsW);
    foreach ($ws->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $titleKey = hymnTitleKey((string)($r['wtitle'] ?? ''));
        $dedupKey = $titleKey . '|' . $norm($r['Slot'] ?? '');
        if ($titleKey !== '' && isset($seenArchive[$dedupKey])) continue;
        $seenArchive[$dedupKey] = true;
        $tune = (string)($r['wtune'] ?? '');
        $archiveItems[] = [
            'tune'       => $tune,
            'title'      => (string)($r['wtitle'] ?? ''),
            'reason'     => '',
            'slot'       => (string)($r['Slot'] ?? ''),
            'source'     => 'archive',
            'ref'        => '',
            'occasion_key'=> $occKey,   // für 🚫 „passt nicht" → WorkLiturgicalOccasion-Link dieses Anlasses lösen
            'in_library' => true,   // kommt aus dem Archiv → vorhanden
            'worksId'    => (int)$r['wid'],   // echtes Archiv-Werk fürs 👁-Modal
        ];
    }
}

// Tune-Namen, die schon als zugeordnetes Archiv-Item erscheinen → KI-Dubletten vermeiden
// (z. B. BICENTENNIAL assigned + KI-Tipp).
$ownedTuneSeen = [];
foreach ($archiveItems as $it) {
    $tn = $norm($it['tune'] ?? '');
    if ($tn !== '') $ownedTuneSeen[$tn] = true;
}

// ── KI: thematische Tune-Vorschläge ──
$libraryHint = $repertoire ? implode(', ', array_slice(array_values($repertoire), 0, 200)) : '';
$today = church_today();
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du bist ein katholischer Music-Director-Assistant für {$CHURCH}. Heute: {$today}.

Aufgabe: Nenne 8–12 HYMN-TUNES (Melodie-Namen, z. B. HYFRYDOL, NETTLETON, ABBOT'S LEIGH),
die thematisch zum Anlass und zu den Lesungen passen. KEINE Zuordnung zu Slots wie
Opening/Offertory/Communion — einfach eine Liste passender Tunes.

Für jeden Tune:
- "tune": Melodie-Name in Großbuchstaben
- "reason": EIN kurzer Satz, warum er thematisch passt (auf Englisch)
- "hymn": ein bekanntes Kirchenlied, das auf dieser Melodie gesungen wird (optional)

Bevorzuge nach Möglichkeit Tunes aus dem Repertoire der Pfarrei (unten gelistet),
ergänze aber auch passende Standard-Tunes (gern aus dem Hymnal 1982).

Antworte AUSSCHLIESSLICH mit gültigem JSON, ohne ```-Backticks und ohne Vortext:
{"tunes":[{"tune":"HYFRYDOL","reason":"…","hymn":"…"}]}
SYS;

$userMsg = "Anlass: " . ($svc['Feast'] ?: '—')
    . " | Datum: {$svc['Datum']} | Lesejahr: " . ($svc['Jahreskreis'] ?: '—')
    . " | Farbe: " . ($svc['Farbe'] ?: '—') . "\n"
    . "Lesung 1: " . ($svc['Lesung 1'] ?: '—') . "\n"
    . "Psalm: " . ($svc['Psalm'] ?: '—') . "\n"
    . "Lesung 2: " . ($svc['Lesung 2'] ?: '—') . "\n"
    . "Evangelium: " . ($svc['Evangelium'] ?: '—') . "\n"
    . ($svc['ReadingsSummary'] ? "Motto/Thema: {$svc['ReadingsSummary']}\n" : '')
    . ($libraryHint ? "\nTunes im Repertoire der Pfarrei: {$libraryHint}\n" : '')
    . ($aiRejected ? "\nVom Music Director für DIESEN Anlass als unpassend markiert — diese Melodien NICHT vorschlagen: " . implode(', ', array_keys($aiRejected)) . "\n" : '');

// Item-Deckel: stark überzeichnete Anlässe (z. B. Christ the King hat ~150 zugeordnete Hymnen,
// ein normaler Sonntag 30–80) erzeugen sonst eine riesige KI-Annotation → Antwort zu groß/langsam
// → Gateway-Timeout (504). Slot-sortiert ist bereits relevanteste-zuerst, also schneiden wir oben ab.
// Gleichzeitig bessere UX: 150 Vorschläge sind im Panel unbrauchbar.
const MAX_ARCHIVE = 24;
$archiveItems = array_slice($archiveItems, 0, MAX_ARCHIVE);

// Archiv-Stücke tragen keine eigene Begründung. Statt eines ZWEITEN (langsamen)
// KI-Calls — der zusammen mit dem ersten regelmäßig ins Gateway-Timeout (504) lief — lassen wir
// sie im SELBEN Request mitannotieren. Index-basierte nummerierte Liste rein, reasons[] raus.
$flat = [];
foreach ($archiveItems as $i => $it) $flat[] = ['g' => 'a', 'i' => $i, 'it' => $it];
if ($flat) {
    $annLines = [];
    foreach ($flat as $n => $f) {
        $it   = $f['it'];
        $disp = trim((string)($it['title'] ?? '')) ?: trim((string)($it['tune'] ?? ''));
        $tune = trim((string)($it['tune'] ?? ''));
        $annLines[] = ($n + 1) . '. ' . $disp
            . ($tune && mb_strtoupper($tune) !== mb_strtoupper($disp) ? " (Melodie: {$tune})" : '');
    }
    $systemPrompt .= "\n\nZUSÄTZLICH: Unten folgt eine nummerierte Liste bereits zugeordneter Kirchenlieder. "
        . "Schreibe zu JEDEM einen kurzen englischen Satz, warum es thematisch zum Anlass passt, und gib sie "
        . "als \"reasons\"-Array zurück — exakt " . count($flat) . " Einträge in genau dieser Reihenfolge. "
        . "Gesamtformat: {\"tunes\":[{\"tune\":\"…\",\"reason\":\"…\",\"hymn\":\"…\"}],\"reasons\":[\"…\"]}";
    $userMsg .= "\nBereits zugeordnete Lieder (Begründung als \"reasons\"):\n" . implode("\n", $annLines) . "\n";
}

$repItems = [];
$h82Items = [];
$moreItems = [];
try {
    $claude = new ClaudeService();
    $resp = $claude->ask($userMsg, [
        'system'       => $systemPrompt,
        'cache_system' => true,
        'feature'      => 'tunes-suggest',
        'max_tokens'   => 8000,
    ]);

    // Tolerantes JSON-Parsing (Claude liefert nicht immer sauberes JSON)
    $clean = trim($resp);
    if (str_starts_with($clean, '```')) {
        $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    }
    $parsed = json_decode($clean, true);
    if (!is_array($parsed) || !isset($parsed['tunes'])) {
        if (preg_match('/\{.*\}/s', $clean, $m)) $parsed = json_decode($m[0], true);
    }
    if (!is_array($parsed) || !isset($parsed['tunes']) || !is_array($parsed['tunes'])) {
        // Letzte Rettung: einzelne Tune-Objekte herausziehen (rettet auch abgeschnittenes JSON)
        if (preg_match_all('/\{[^{}]*"tune"\s*:[^{}]*\}/s', $clean, $mm) && $mm[0]) {
            $tunes = [];
            foreach ($mm[0] as $obj) {
                $o = json_decode($obj, true);
                if (is_array($o) && !empty($o['tune'])) $tunes[] = $o;
            }
            if ($tunes) $parsed = ['tunes' => $tunes];
        }
    }
    if (!is_array($parsed) || !isset($parsed['tunes']) || !is_array($parsed['tunes'])) {
        throw new Exception('AI response could not be parsed: ' . substr($resp, 0, 200));
    }

    $seen = [];
    foreach ($parsed['tunes'] as $t) {
        $name = trim((string)($t['tune'] ?? ''));
        if ($name === '') continue;
        $key = $norm($name);
        // KI-interne Duplikate + bereits zugeordnete Archiv-Werke + „passt nicht hier" raus
        if (isset($seen[$key]) || isset($ownedTuneSeen[$key]) || isset($aiRejected[$key])) continue;
        $seen[$key] = true;
        $item = [
            'tune'       => $name,
            'title'      => trim((string)($t['hymn'] ?? '')),
            'reason'     => trim((string)($t['reason'] ?? '')),
            'slot'       => '',
            'source'     => 'ai',
            'ref'        => '',
            'in_library' => isset($repertoire[$key]),
            'worksId'    => isset($tuneWorkId[$key]) ? $tuneWorkId[$key] : null,
        ];
        if (isset($repertoire[$key]))      $repItems[]  = $item;   // im Repertoire
        elseif (isset($h1982[$key]))       $h82Items[]  = $item;   // im Hymnal 1982
        else                               $moreItems[] = $item;   // sonstige
    }

    // Begründungen für die im selben Call mitgeschickten Archiv-Stücke übernehmen.
    if (!empty($flat)) {
        $reasons = (isset($parsed['reasons']) && is_array($parsed['reasons'])) ? array_values($parsed['reasons']) : [];
        foreach ($flat as $n => $f) {
            $r = trim((string)($reasons[$n] ?? ''));
            if ($r !== '') $archiveItems[$f['i']]['reason'] = $r;
        }
    }
} catch (\Throwable $e) {
    // KI-Fehler ist nicht fatal: Archiv-/leere Gruppen trotzdem ausliefern
    error_log('[ai-tunes] ' . $e->getMessage());
}


// Archiv-Gruppe = NUR die dem Anlass fest zugeordneten Archiv-Werke (Quelle 2).
// ALLE KI-Tipps — auch die im Repertoire bzw. Hymnal 1982 vorhandenen — kommen in eine
// eigene „AI Suggestions"-Gruppe, damit klar ist, dass sie KI-generiert sind (nicht aus
// dem liturgischen Kalender/Archiv kommen). Reihenfolge: Repertoire, dann Hymnal 1982, dann Rest.
$archiveGroup = $archiveItems;
$moreItems    = array_merge($repItems, $h82Items, $moreItems);

// Gleiches Lied (Tune + Titel) für mehrere Slots → EIN Eintrag mit kombinierter Slot-Liste
// (z. B. „Offertory, Recessional") statt mehrfacher Anzeige desselben Lieds.
$mergeBySlots = function (array $items): array {
    $slotOrder = [
        'prelude' => 0, 'entrance' => 1, 'opening' => 1, 'processional' => 1, 'gathering' => 1,
        'psalm' => 2, 'preparation' => 3, 'offertory' => 3, 'communion' => 4, 'meditation' => 4,
        'recessional' => 5, 'closing' => 5, 'sending' => 5,
    ];
    $byKey = []; $order = []; $passthrough = [];
    foreach ($items as $it) {
        $tune = mb_strtoupper(trim((string)($it['tune'] ?? '')));
        $tk   = hymnTitleKey((string)($it['title'] ?? ''));
        if ($tune === '' && $tk === '') { $passthrough[] = $it; continue; }   // nicht eindeutig → unverändert
        $key = $tune . '||' . $tk;
        if (!isset($byKey[$key])) { $it['_slots'] = []; $byKey[$key] = $it; $order[] = $key; }
        $slot = trim((string)($it['slot'] ?? ''));
        if ($slot !== '') $byKey[$key]['_slots'][$slot] = $slotOrder[mb_strtolower($slot)] ?? 99;
        // nützliche Felder vom Duplikat übernehmen, falls im Erst-Eintrag leer
        if (empty($byKey[$key]['worksId']) && !empty($it['worksId'])) $byKey[$key]['worksId'] = $it['worksId'];
        if (!empty($it['in_library'])) $byKey[$key]['in_library'] = true;
    }
    $out = [];
    foreach ($order as $key) {
        $it = $byKey[$key];
        $slots = $it['_slots']; unset($it['_slots']);
        asort($slots);                                  // liturgische Reihenfolge
        if ($slots) $it['slot'] = implode(', ', array_keys($slots));
        $out[] = $it;
    }
    return array_merge($out, $passthrough);
};
$archiveGroup = $mergeBySlots($archiveGroup);
$moreItems    = $mergeBySlots($moreItems);

// „schlecht" markierte Archiv-Werke (Works.Disliked) global aus allen Gruppen entfernen.
if ($dislikedWorks) {
    $dropDisliked = fn($arr) => array_values(array_filter($arr, fn($it) => empty($it['worksId']) || !isset($dislikedWorks[(int)$it['worksId']])));
    $archiveGroup = $dropDisliked($archiveGroup);
    $moreItems    = $dropDisliked($moreItems);
}

// has_file: existiert eine Datei zum Werk? → steuert das 👁-Auge (Noten-Vorschau) im Panel.
$wids = [];
foreach (array_merge($archiveGroup, $moreItems) as $it) {
    if (!empty($it['worksId'])) $wids[(int)$it['worksId']] = true;
}
$withFile = [];
if ($wids) {
    $ids = array_keys($wids);
    $ph  = implode(',', array_fill(0, count($ids), '?'));
    $fq  = $pdo->prepare("SELECT DISTINCT WorksID FROM Files WHERE WorksID IN ($ph)");
    $fq->execute($ids);
    foreach ($fq->fetchAll(PDO::FETCH_COLUMN) as $wid) $withFile[(int)$wid] = true;
}
foreach ([&$archiveGroup, &$moreItems] as &$grp) {
    foreach ($grp as &$it) { $it['has_file'] = !empty($it['worksId']) && isset($withFile[(int)$it['worksId']]); }
    unset($it);
}
unset($grp);

// ── Nutzungs-Hinweise: wann wurde der TEXT (genau dieses Werk) und wann die MELODIE (irgendein
//    Werk mit demselben Tune) zuletzt in einer regulären Messe verwendet? Hilft gegen Wiederholung.
$serviceDate = substr((string)($svc['Datum'] ?? ''), 0, 10);
// Werk → Tune (UPPER), für den Melodie-Abgleich über verschiedene Werke hinweg
$workTune = [];
foreach ($pdo->query("SELECT w.id, UPPER(t.Tune) AS tu FROM Works w JOIN Tunes t ON t.id = w.TunesID WHERE t.Tune <> ''") as $r) {
    $workTune[(int)$r['id']] = (string)$r['tu'];
}
// Reguläre Messen (Auswahl=1) scannen — nur rotations-relevante Hymnen-/Chor-Slots
$rotCols = ['Opening Hymn', 'Offertory', 'Communion', 'Closing', 'PostCommunionAnthem', 'Processional',
    'Recessional', 'Procession of the Bride', 'Presentation of the Flowers', 'Song of Farewell',
    'ChoirPiece1', 'ChoirPiece2', 'ChoirPiece3', 'ChoirPiece4', 'ChoirPiece5', 'ChoirPiece6', 'ChoirPiece7'];
$colList = implode(',', array_map(fn($c) => "`$c`", $rotCols));
$usageByWork = [];   // workId    → [dates]
$usageByTune = [];   // tuneUpper → [dates]
foreach ($pdo->query("SELECT id, Datum, $colList FROM Dienste WHERE Auswahl = 1") as $row) {
    if ((int)$row['id'] === $serviceId) continue;               // aktuellen Dienst ausnehmen
    $date = substr((string)$row['Datum'], 0, 10);
    if ($date === '') continue;
    foreach ($rotCols as $c) {
        $wid = (int)($row[$c] ?? 0);
        if ($wid <= 0) continue;
        $usageByWork[$wid][] = $date;
        if (isset($workTune[$wid])) $usageByTune[$workTune[$wid]][] = $date;
    }
}
$pastMax = function (array $dates) use ($serviceDate) {
    $p = $serviceDate === '' ? $dates : array_filter($dates, fn($d) => $d <= $serviceDate);
    return $p ? max($p) : null;
};
$futMin = function (array $dates) use ($serviceDate) {
    if ($serviceDate === '') return null;
    $f = array_filter($dates, fn($d) => $d > $serviceDate);
    return $f ? min($f) : null;
};
// Stichtag „in den letzten 90 Tagen genutzt" (vor dem Dienst-Datum) → eigenes „Recently used"-Akkordeon im Frontend
$cut90 = $serviceDate !== '' ? church_day_modify($serviceDate, '-90 days') : '';
foreach ([&$archiveGroup, &$moreItems] as &$grp) {
    foreach ($grp as &$it) {
        $wid = (int)($it['worksId'] ?? 0);
        $tuneU = mb_strtoupper(trim((string)($it['tune'] ?? '')));
        $wDates = $wid > 0 ? ($usageByWork[$wid] ?? []) : [];
        $tDates = $tuneU !== '' ? ($usageByTune[$tuneU] ?? []) : [];
        $it['text_last'] = $pastMax($wDates);
        $it['text_next'] = $futMin($wDates);
        $it['tune_last'] = $pastMax($tDates);
        $it['tune_next'] = $futMin($tDates);
        // Text ODER Melodie in den letzten 90 Tagen verwendet?
        $recent = max((string)$it['text_last'], (string)$it['tune_last']);   // jüngstes Vergangenheits-Datum
        $it['recent_used'] = $cut90 !== '' && $recent !== '' && $recent >= $cut90;
    }
    unset($it);
}
unset($grp);

$groups = [];
if ($archiveGroup) $groups[] = ['key' => 'archive', 'label' => 'From the archive', 'items' => $archiveGroup];
if ($moreItems)    $groups[] = ['key' => 'ai',      'label' => '✨ AI Suggestions',              'items' => $moreItems];

echo json_encode([
    'occasion' => ['feast' => (string)($svc['Feast'] ?? ''), 'cycle' => $cycle, 'litCalId' => $litCalId],
    'groups'   => $groups,
], JSON_UNESCAPED_UNICODE);
