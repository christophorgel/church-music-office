<?php
/**
 * api/choir-suggestions.php — Kuratierte Chorvorschläge für einen liturgischen Anlass.
 *
 * Speist die Chorvorschlag-Spalte im Service-Modal + (Phase 3) den KI-Assistenten.
 * Liest die in der Chor-Import-Phase angelegten WorkLiturgicalOccasion-Zuordnungen.
 *
 * GET ?occasion=ORDINARY/02[&cycle=A][&limit=20]
 *   → { occasion, cycle, items:[ {work_id, title, composer, reason, cycle, last_used, use_count} ] }
 *
 * Match-Regel: cycle = angefragtes Lesejahr ODER cycle IS NULL (gilt für alle Jahre).
 *
 * Zusätzlich (Wedding/Funeral & weitere Kirchenjahr-Flags):
 *   GET ?occasion=LITYEAR/WEDDING  bzw.  LITYEAR/FUNERAL  (Slug = LiturgicalYear.Label,
 *   uppercase, Nicht-Alphanumerik → '_'). Liefert AUSSCHLIESSLICH Werke, die über die
 *   neue Junction WorkLiturgicalYear ODER (Alt-Daten) WorkLiturgicalUse mit genau
 *   diesem Label geflaggt sind — eine Hochzeits-Suche liefert also nur Wedding-Stücke.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/archive-import-helpers.php';   // AI_CAT_CHOIR (kanonische Choir-Kategorie-ID)
session_write_close();

$pdo = getDB();

$occasion = trim($_GET['occasion'] ?? '');
$feast    = trim($_GET['feast'] ?? '');
$cycle    = strtoupper(trim($_GET['cycle'] ?? ''));
$reqDate  = trim($_GET['date'] ?? '');
$limit    = min(50, max(1, (int)($_GET['limit'] ?? 50)));
$cycleParam = in_array($cycle, ['A', 'B', 'C'], true) ? $cycle : null;

require_once __DIR__ . '/occasion-helper.php';

// One-&-Done-Chor (fixe Choir-ID 10, s. Client ModalBehaviors): singt anlass-unabhängig ein
// kleines, mit EINER Probe machbares Kernrepertoire. Statt kuratierter Anlass-Vorschläge zeigt
// das Modal dann ALLE als Works.OneAndDone markierten Chorwerke — inkl. kürzlich gesungener
// (die 6-Monats-Sperre weiter unten wird für diesen Modus übersprungen).
$oneAndDone = ((int)($_GET['oneanddone'] ?? 0)) === 1;

if ($oneAndDone) {
    $label = 'One & Done Repertoire';
    $occasion = 'ONEANDDONE';
    $cycleParam = null;
    $sql = "
        SELECT w.id AS work_id, NULL AS cycle, NULL AS reason, NULL AS confidence,
               w.Title AS title, w.ComposerID, w.ParentWorkID,
               pw.Title AS collection_title,
               c.FirstName, c.LastName
        FROM Works w
        LEFT JOIN Works pw ON pw.id = w.ParentWorkID
        LEFT JOIN Composer c ON c.id = w.ComposerID
        WHERE w.OneAndDone = 1
          AND w.CategoryID = ?                   -- NUR Chor-Werke
        ORDER BY w.Title ASC
        LIMIT $limit
    ";
    $stmt = $pdo->prepare($sql);
    $stmt->execute([AI_CAT_CHOIR]);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
} else {

// Anlass-Auflösung: Der Feast-Text des Dienstes ist die autoritative Quelle (deckt benannte
// Feste wie Christ the King / Christmas / Trinity ab — nicht nur nummerierte Sonntage). Ein vom
// Client übergebener occasion_key dient nur noch als Fallback (datums-abgeleitet, z.B. Kasualien).
$label = '';
if ($feast !== '') {
    [$resolved, $label] = resolveOccasionKey($feast, $reqDate);
    if ($resolved) $occasion = $resolved;
}

// Kein bestimmbarer Anlass → leeres Set statt Fehler, damit das Panel im Modal sichtbar bleibt
// (Chor ist ausgewählt → Vorschlagsspalte immer anzeigen).
if ($occasion === '' || !preg_match('#^[A-Z]+/[A-Z0-9_]+$#', $occasion)) {
    echo json_encode(['occasion' => null, 'label' => $label, 'cycle' => $cycleParam, 'items' => []], JSON_UNESCAPED_UNICODE);
    exit;
}
if ($label === '') $label = occasionKeyLabel($occasion, $cycleParam);

// Weihnachten (The Nativity of the Lord): Vigil (24.12. Abend), Nacht & Tag (25.12.) teilen
// sich die Chorvorschläge. Zeigt der Anlass irgendeine Weihnachts-Messe, werden ALLE Werke
// der ganzen Weihnachts-Familie zusammengeführt (24.12. zeigt auch 25.12. und umgekehrt).
$XMAS_FAMILY = ['FEAST/CHRISTMAS_VIGIL', 'FEAST/CHRISTMAS', 'FEAST/THE_NATIVITY_DURING_NIGHT'];
$occasionKeys = in_array($occasion, $XMAS_FAMILY, true) ? $XMAS_FAMILY : [$occasion];
$inClause = implode(',', array_fill(0, count($occasionKeys), '?'));

// Vorschläge laden (cycle == angefragt ODER NULL).
// Kasualien LITYEAR/WEDDING|FUNERAL sind jetzt echte occasion_keys in WorkLiturgicalOccasion.
$sql = "
    SELECT o.work_id, o.cycle, o.reason, o.confidence,
           w.Title AS title, w.ComposerID, w.ParentWorkID,
           pw.Title AS collection_title,
           c.FirstName, c.LastName
    FROM WorkLiturgicalOccasion o
    JOIN Works w ON w.id = o.work_id
    LEFT JOIN Works pw ON pw.id = w.ParentWorkID
    LEFT JOIN Composer c ON c.id = w.ComposerID
    WHERE o.occasion_key IN ($inClause)
      AND o.occasion_key NOT LIKE 'SEASON/%'   -- ganze-Saison / alle-Sonntage vorerst NICHT im Service-Modal (zu unuebersichtlich; bessere UX noch offen)
      AND w.CategoryID = ?                      -- NUR Chor-Werke (keine Hymnen/Orgel etc.)
      AND (o.cycle = ? OR o.cycle IS NULL)
    ORDER BY (o.cycle IS NULL) ASC, FIELD(o.confidence, 'high', 'medium', 'low'), w.Title ASC   -- in OLQA Gesungenes vor bloßen Verlagsvorschlägen
    LIMIT $limit
";
$stmt = $pdo->prepare($sql);
$stmt->execute([...$occasionKeys, AI_CAT_CHOIR, $cycleParam]);
$rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

// Dedup: dasselbe Werk kann in mehreren Anlässen der Weihnachts-Familie hängen → nur einmal zeigen.
// (ORDER BY oben listet lesejahr-spezifische Treffer vor den cycle=NULL-Treffern → erster gewinnt.)
$seenWork = [];
$rows = array_values(array_filter($rows, function ($r) use (&$seenWork) {
    $wid = (int)$r['work_id'];
    if (isset($seenWork[$wid])) return false;
    $seenWork[$wid] = true;
    return true;
}));

}   // Ende Anlass-Modus (!$oneAndDone)

// 👍-Bewertungen laden (Kurations-Marker, 'good' → Status mitgeben). 👎/„schlecht" läuft
// jetzt einheitlich über das Werk-Flag Works.Disliked (eine Wahrheit pro Werk).
$feedback = [];
try {
    foreach ($pdo->query("SELECT WorkID, Rating FROM ChoirSuggestionFeedback WHERE Rating='good'") as $f) {
        $feedback[(int)$f['WorkID']] = $f['Rating'];
    }
} catch (\Throwable $e) { /* Tabelle evtl. noch nicht migriert → kein Feedback */ }

// „schlecht" markierte Werke (Works.Disliked) global ausblenden.
$disliked = [];
foreach ($pdo->query("SELECT id FROM Works WHERE Disliked=1") as $d) { $disliked[(int)$d['id']] = true; }
$rows = array_values(array_filter($rows, fn($r) => empty($disliked[(int)$r['work_id']])));

// "Zuletzt gesungen" / Nutzungszahl best-effort aus Dienste (Offertory, Chorstueck nach der Kommunion, ChoirPiece1..10)
$usage = [];
$recentlySung = [];                              // work_id => true, falls in den letzten 6 Monaten gesungen
// Referenz ist das geplante Dienst-Datum (nicht „heute"): ein am 23.8. geplanter Dienst
// sperrt Stücke, die zwischen dem 23.2. und 23.8. gesungen wurden. Fallback = heute.
$refDate = trim($_GET['date'] ?? '');
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $refDate) || !church_parse_day($refDate)) $refDate = church_today();   // kein 2026-02-31
$today  = $refDate;
$cutoff = church_day_modify($refDate, '-6 months'); // 6-Monats-Sperre: solche Stücke nicht mehr vorschlagen
if ($rows) {
    $ids = array_column($rows, 'work_id');
    $in  = implode(',', array_fill(0, count($ids), '?'));
    $slotCols = ['Offertory', 'PostCommunionAnthem', 'ChoirPiece1','ChoirPiece2','ChoirPiece3','ChoirPiece4','ChoirPiece5','ChoirPiece6','ChoirPiece7',
                 'ChoirPiece8','ChoirPiece9','ChoirPiece10','ChoirPiece11','ChoirPiece12','ChoirPiece13','ChoirPiece14','ChoirPiece15','ChoirPiece16','ChoirPiece17','ChoirPiece18','ChoirPiece19','ChoirPiece20',
                 'Lesson1Music','Lesson2Music','Lesson3Music','Lesson4Music','Lesson5Music','Lesson6Music','Lesson7Music','Lesson8Music','Lesson9Music','VesperResponsory'];
    foreach ($slotCols as $col) {
        try {
            $q = $pdo->prepare("SELECT $col AS wid, MAX(Datum) AS last_used, COUNT(*) AS n,
                                MAX(CASE WHEN Datum BETWEEN ? AND ? THEN 1 ELSE 0 END) AS recent
                                FROM Dienste WHERE $col IN ($in) GROUP BY $col");
            $q->execute(array_merge([$cutoff, $today], $ids));
            foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $u) {
                $wid = (int)$u['wid'];
                if (!isset($usage[$wid])) $usage[$wid] = ['last_used' => null, 'use_count' => 0];
                $usage[$wid]['use_count'] += (int)$u['n'];
                if ($u['last_used'] && $u['last_used'] > ($usage[$wid]['last_used'] ?? '')) {
                    $usage[$wid]['last_used'] = $u['last_used'];
                }
                if ((int)$u['recent']) $recentlySung[$wid] = true;
            }
        } catch (\Throwable $e) { /* Spalte evtl. nicht vorhanden */ }
    }
}

// In den letzten 6 Monaten gesungene Chorstücke nicht mehr vorschlagen.
// Ausnahme One-&-Done-Chor: dessen Kernrepertoire wird bewusst wiederholt → NICHT ausblenden.
if (!$oneAndDone) {
    $rows = array_values(array_filter($rows, fn($r) => empty($recentlySung[(int)$r['work_id']])));
}

$items = array_map(function ($r) use ($usage, $feedback) {
    $wid = (int)$r['work_id'];
    $composer = trim(($r['LastName'] ?? '') . ($r['FirstName'] ? ', ' . $r['FirstName'] : ''));
    return [
        'work_id'   => $wid,
        'title'     => $r['title'],
        'composer'  => $composer,
        'reason'    => $r['reason'],
        'cycle'     => $r['cycle'],
        'last_used' => $usage[$wid]['last_used'] ?? null,
        'use_count' => $usage[$wid]['use_count'] ?? 0,
        'rating'    => $feedback[$wid] ?? null,   // 'good' | null ('bad' ist bereits ausgefiltert)
        // Sammelband-Zugehörigkeit: Stücke eines Bandes (ParentWorkID) werden im Modal
        // unter EINER aufklappbaren Sammelband-Karte gruppiert statt einzeln gelistet.
        'collection_id'    => !empty($r['ParentWorkID']) ? (int)$r['ParentWorkID'] : null,
        'collection_title' => $r['collection_title'] ?? null,
    ];
}, $rows);

echo json_encode(['occasion' => $occasion, 'label' => $label, 'cycle' => $cycleParam, 'items' => $items], JSON_UNESCAPED_UNICODE);
