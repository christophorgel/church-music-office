<?php
/**
 * api/repertoire-stats.php — Repertoire-Analytics.
 *
 * Erfasst die Nutzung der Musik-Felder von Gottesdiensten.
 * WELCHE Messtypen und WELCHE Felder getrackt werden, ist frei konfigurierbar
 * (Insights → Repertoire → Tracking settings). Gespeichert in AppConfig:
 *   - repertoire_tracked_types : CSV von ServiceTypes-IDs (leer = alle Service-Typen ohne Schule)
 *   - repertoire_tracked_slots : CSV von Dienste-Spalten   (leer = alle verfügbaren Felder)
 *
 * Musik-Kategorien werden aus der Category-Tabelle abgeleitet (keine festen IDs mehr):
 * Musik = alles, dessen Modal nicht 'text' ist. Unterkategorien „Basis (Zusatz)" ohne eigenes
 * Modal erben das Modal der Basis-Kategorie.
 *
 * Zeitraum: since/until (YYYY-MM-DD). until wird immer auf „heute" (Pfarrei-Zeitzone) gekappt —
 * geplante Gottesdienste in der Zukunft zählen NICHT als Nutzung.
 *
 * GET ?work_id=N                                   → Stats für einen Work
 * GET ?action=overview[&since][&until][&category]  → Komplett-Auswertung für Insights
 * GET [?since=YYYY-MM-DD]                          → Top + Long-Unused (default 365 Tage)
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

require_once __DIR__ . '/db.php';
$pdo = getDB();

// ============================================================
// KONFIGURATION
// ============================================================

/**
 * MASTER-Liste aller trackbaren Musik-Felder (Work-Referenzen) eines Service-Modals.
 * Spalte => Anzeige-Label. Reihenfolge = Ablauf im Gottesdienst.
 */
const SERVICE_SLOTS = [
    'Processional'   => 'Processional',
    'Opening Hymn'   => 'Opening Hymn',
    'Kyrie'          => 'Kyrie',
    'Gloria'         => 'Gloria',
    'PsalmNumber'    => 'Psalm',
    'Gospel'         => 'Gospel Acclamation',
    'SequenceWorkID' => 'Sequence',
    'Offertory'      => 'Offertory',
    'Holy'           => 'Holy',
    'Mystery'        => 'Mystery of Faith',
    'Amen'           => 'Amen',
    'Agnus'          => 'Lamb of God',
    'Communion'      => 'Communion',
    'Closing'        => 'Closing',
    'Recessional'    => 'Recessional',
];

require_once __DIR__ . '/env-loader.php';
const REP_MIN_DATE  = '1000-01-01';

/** YYYY-MM-DD aus GET lesen oder null. */
function repDateParam(string $key): ?string {
    $v = $_GET[$key] ?? '';
    return (is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) ? $v : null;
}

/** AppConfig-Wert lesen (oder null). */
function cfgValue(PDO $pdo, string $key): ?string {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    return $v === false ? null : (string) $v;
}

/**
 * Musik-Kategorien aus der Category-Tabelle ableiten.
 * Regel: effektives Modal ≠ 'text'. Effektives Modal = eigenes Modal, sonst das der
 * Basis-Kategorie („Organ (Literature)" → „Organ"). Kategorien ganz ohne Modal (z. B.
 * „Other") zählen als Musik.
 * @return array<int,string> id => Name
 */
function musicCategories(PDO $pdo): array {
    $rows = $pdo->query("SELECT id, Category, Modal FROM Category ORDER BY Category")->fetchAll(PDO::FETCH_ASSOC);
    $modalByName = [];
    foreach ($rows as $r) {
        $modalByName[mb_strtolower(trim((string) $r['Category']))] = trim((string) $r['Modal']);
    }
    $out = [];
    foreach ($rows as $r) {
        $modal = trim((string) $r['Modal']);
        if ($modal === '' && preg_match('/^(.+?)\s*\(/u', (string) $r['Category'], $m)) {
            $modal = $modalByName[mb_strtolower(trim($m[1]))] ?? '';
        }
        if (strtolower($modal) === 'text') continue;
        $out[(int) $r['id']] = (string) $r['Category'];
    }
    return $out;
}

/** Default-Service-Typen: Category='service' ohne Schulgottesdienst. */
function defaultServiceTypeIds(PDO $pdo): array {
    $rows = $pdo->query(
        "SELECT id FROM ServiceTypes WHERE Category = 'service' AND LOWER(Service) NOT LIKE '%school%'"
    )->fetchAll(PDO::FETCH_COLUMN);
    $ids = array_map('intval', $rows);
    return $ids ?: [1];
}

/**
 * Service-Typen, die NIE ins Repertoire zählen: Beerdigung & Hochzeit.
 * Dort ist die Musikauswahl praktisch immer dieselbe und würde die Statistik verzerren.
 */
function excludedTypeIds(PDO $pdo): array {
    $rows = $pdo->query(
        "SELECT id FROM ServiceTypes WHERE LOWER(Service) LIKE '%funeral%' OR LOWER(Service) LIKE '%wedding%'"
    )->fetchAll(PDO::FETCH_COLUMN);
    return array_map('intval', $rows);
}

/** Aktive Service-Typ-IDs (Config oder Default) — abzüglich Beerdigung/Hochzeit. */
function activeTypeIds(PDO $pdo): array {
    $raw = cfgValue($pdo, 'repertoire_tracked_types');
    if ($raw !== null && trim($raw) !== '') {
        $ids = array_values(array_filter(array_map('intval', explode(',', $raw)), fn($i) => $i > 0));
    } else {
        $ids = defaultServiceTypeIds($pdo);
    }
    $ids = array_values(array_diff($ids, excludedTypeIds($pdo)));
    return $ids ?: [1];
}

/** Aktive Slots (assoc col=>label) gefiltert nach Config, sonst alle. */
function activeSlots(PDO $pdo): array {
    $raw = cfgValue($pdo, 'repertoire_tracked_slots');
    if ($raw !== null && trim($raw) !== '') {
        $wanted = array_filter(array_map('trim', explode(',', $raw)));
        $slots = [];
        foreach (SERVICE_SLOTS as $col => $label) {
            if (in_array($col, $wanted, true)) $slots[$col] = $label;
        }
        if ($slots) return $slots;
    }
    return SERVICE_SLOTS;
}

/** Spaltenname sicher quoten (nur Namen aus SERVICE_SLOTS kommen hier an). */
function q(string $col): string {
    return '`' . str_replace('`', '', $col) . '`';
}

/**
 * Nutzungs-Set als temporäre Tabelle tmp_rep_used vorberechnen:
 * je Werk letzte Nutzung (≤ until), Anzahl gesamt, Anzahl im Zeitraum, letzte Nutzung im Zeitraum.
 * Ersetzt das langsame NOT EXISTS mit `w.id IN (Spalten…)` (2,3 s → wenige ms).
 * Hinweis: MariaDB erlaubt eine Temp-Tabelle nur EINMAL pro Query.
 */
function buildUsedTable(PDO $pdo, array $slots, string $typeIn, string $since, string $until): void {
    $pdo->exec("DROP TEMPORARY TABLE IF EXISTS tmp_rep_used");
    $pdo->exec(
        "CREATE TEMPORARY TABLE tmp_rep_used (
            wid BIGINT NOT NULL PRIMARY KEY,
            last_used DATE NULL,
            uses_total INT NOT NULL DEFAULT 0,
            uses_period INT NOT NULL DEFAULT 0,
            last_in_period DATE NULL
         ) ENGINE=MEMORY"
    );
    $parts = [];
    $params = [$since, $since];
    foreach (array_keys($slots) as $col) {
        $c = q($col);
        $parts[] = "SELECT $c AS wid, Datum FROM Dienste WHERE Auswahl IN ($typeIn) AND Datum <= ? AND $c > 0";
        $params[] = $until;
    }
    $st = $pdo->prepare(
        "INSERT INTO tmp_rep_used (wid, last_used, uses_total, uses_period, last_in_period)
         SELECT wid, MAX(Datum), COUNT(*), SUM(Datum >= ?), MAX(CASE WHEN Datum >= ? THEN Datum END)
           FROM (" . implode(' UNION ALL ', $parts) . ") x
          GROUP BY wid"
    );
    $st->execute($params);
}

const WORK_COLS = "w.id, w.Title, w.CategoryID, cat.Category AS Category,
                   TRIM(CONCAT(IFNULL(c.FirstName,''), ' ', IFNULL(c.LastName,''))) AS Komponist";
const WORK_JOINS = "LEFT JOIN Composer c ON c.id = w.ComposerID
                    LEFT JOIN Category cat ON cat.id = w.CategoryID";

$typeIds = activeTypeIds($pdo);
$typeIn  = implode(',', $typeIds);          // sichere Integer-Liste
$slots   = activeSlots($pdo);

// ============================================================
// MODE 1: Einzelner Work
// ============================================================
if (isset($_GET['work_id'])) {
    $wid = (int) $_GET['work_id'];

    $sumExprs = [];
    $matchExprs = [];
    foreach (array_keys($slots) as $col) {
        $sumExprs[] = 'SUM(' . q($col) . ' = ?) AS ' . q($col);
        $matchExprs[] = q($col) . ' = ?';
    }
    $n = count($slots);
    $whereExpr = implode(' OR ', $matchExprs);

    $stmt = $pdo->prepare(
        "SELECT COUNT(*) AS total_uses, MAX(Datum) AS last_used, MIN(Datum) AS first_used, "
        . implode(', ', $sumExprs)
        . " FROM Dienste WHERE Auswahl IN ($typeIn) AND ($whereExpr)"
    );
    $stmt->execute(array_fill(0, $n * 2, $wid));
    $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: [];

    $bySlot = [];
    $caseParts = [];
    foreach ($slots as $col => $label) {
        $cnt = (int) ($row[str_replace('`', '', $col)] ?? 0);
        if ($cnt > 0) $bySlot[$label] = $cnt;
        $caseParts[] = 'WHEN ' . q($col) . ' = ? THEN ' . $pdo->quote($label);
    }
    $rstmt = $pdo->prepare(
        "SELECT id AS service_id, Datum, Feast, Auswahl, BenutzerID,
                CASE " . implode(' ', $caseParts) . " END AS slot
           FROM Dienste
          WHERE Auswahl IN ($typeIn) AND ($whereExpr)
          ORDER BY Datum DESC LIMIT 20"
    );
    $rstmt->execute(array_fill(0, $n * 2, $wid));

    echo json_encode([
        'work_id'    => $wid,
        'total_uses' => (int) ($row['total_uses'] ?? 0),
        'last_used'  => $row['last_used'] ?? null,
        'first_used' => $row['first_used'] ?? null,
        'by_slot'    => $bySlot,
        'recent'     => $rstmt->fetchAll(PDO::FETCH_ASSOC),
    ]);
    exit;
}

// ============================================================
// SHARED: Listen (setzen tmp_rep_used voraus)
// ============================================================
function listTop(PDO $pdo, string $catIn, int $limit): array {
    return $pdo->query(
        "SELECT " . WORK_COLS . ", u.uses_period AS uses, u.last_in_period AS last_used
           FROM tmp_rep_used u
           JOIN Works w ON w.id = u.wid
           " . WORK_JOINS . "
          WHERE u.uses_period > 0 AND w.CategoryID IN ($catIn)
          ORDER BY uses DESC, last_used DESC
          LIMIT $limit"
    )->fetchAll(PDO::FETCH_ASSOC);
}

/** Früher genutzt, im Zeitraum aber nicht — am längsten ungenutzt zuerst. */
function listLongUnused(PDO $pdo, string $catIn, int $limit): array {
    return $pdo->query(
        "SELECT " . WORK_COLS . ", u.uses_total AS uses, u.last_used
           FROM tmp_rep_used u
           JOIN Works w ON w.id = u.wid
           " . WORK_JOINS . "
          WHERE u.uses_period = 0 AND w.CategoryID IN ($catIn)
          ORDER BY u.last_used ASC
          LIMIT $limit"
    )->fetchAll(PDO::FETCH_ASSOC);
}

/** Nie genutzt (bis until) — neueste Archiv-Einträge zuerst. */
function listNeverUsed(PDO $pdo, string $catIn, int $limit): array {
    return $pdo->query(
        "SELECT " . WORK_COLS . ", 0 AS uses, NULL AS last_used
           FROM Works w
           LEFT JOIN tmp_rep_used u ON u.wid = w.id
           " . WORK_JOINS . "
          WHERE u.wid IS NULL AND w.CategoryID IN ($catIn)
          ORDER BY w.id DESC
          LIMIT $limit"
    )->fetchAll(PDO::FETCH_ASSOC);
}

// ============================================================
// MODE 2: Overview (Insights)
// ============================================================
if (($_GET['action'] ?? '') === 'overview') {
    $today = church_today();
    $since = repDateParam('since') ?? REP_MIN_DATE;
    $until = repDateParam('until') ?? $today;
    if ($until > $today) $until = $today;          // Zukunft zählt nicht als Nutzung
    $emptyRange = $since > $until;                  // Zeitraum liegt komplett in der Zukunft

    $musicCats = musicCategories($pdo);
    $catFilter = (int) ($_GET['category'] ?? 0);
    if ($catFilter > 0 && !isset($musicCats[$catFilter])) $catFilter = 0;
    $catIn = $catFilter > 0 ? (string) $catFilter : (implode(',', array_keys($musicCats)) ?: '0');

    buildUsedTable($pdo, $slots, $typeIn, $since, $until);

    // Feld-Abdeckung im Zeitraum — alle aktiven Slots in EINER Abfrage
    $exprs = [];
    $i = 0;
    foreach (array_keys($slots) as $col) {
        $c = q($col);
        $exprs[] = "SUM($c > 0) AS u$i, COUNT(DISTINCT NULLIF($c, 0)) AS d$i, MAX(CASE WHEN $c > 0 THEN Datum END) AS l$i";
        $i++;
    }
    $st = $pdo->prepare(
        "SELECT COUNT(*) AS services, " . implode(', ', $exprs) . "
           FROM Dienste WHERE Auswahl IN ($typeIn) AND Datum >= ? AND Datum <= ?"
    );
    $st->execute([$since, $until]);
    $agg = $st->fetch(PDO::FETCH_ASSOC) ?: [];

    $slotStats = [];
    $totalSelections = 0;
    $i = 0;
    foreach ($slots as $col => $label) {
        $used = (int) ($agg["u$i"] ?? 0);
        $totalSelections += $used;
        $slotStats[] = [
            'col'       => $col,
            'label'     => $label,
            'used'      => $used,
            'distinct'  => (int) ($agg["d$i"] ?? 0),
            'last_used' => $agg["l$i"] ?? null,
        ];
        $i++;
    }

    $libraryTotal = (int) $pdo->query("SELECT COUNT(*) FROM Works WHERE CategoryID IN ($catIn)")->fetchColumn();
    $usedInPeriod = (int) $pdo->query(
        "SELECT COUNT(*) FROM tmp_rep_used u JOIN Works w ON w.id = u.wid
          WHERE u.uses_period > 0 AND w.CategoryID IN ($catIn)"
    )->fetchColumn();
    $everUsed = (int) $pdo->query(
        "SELECT COUNT(*) FROM tmp_rep_used u JOIN Works w ON w.id = u.wid WHERE w.CategoryID IN ($catIn)"
    )->fetchColumn();

    // Kategorien-Auswahl mit Werkzahlen
    $catCounts = $pdo->query(
        "SELECT CategoryID, COUNT(*) AS n FROM Works WHERE CategoryID IN (" . (implode(',', array_keys($musicCats)) ?: '0') . ")
          GROUP BY CategoryID"
    )->fetchAll(PDO::FETCH_KEY_PAIR);
    $categories = [];
    foreach ($musicCats as $id => $name) {
        $n = (int) ($catCounts[$id] ?? 0);
        if ($n > 0) $categories[] = ['id' => $id, 'name' => $name, 'works' => $n];
    }

    $availableSlots = [];
    foreach (SERVICE_SLOTS as $col => $label) {
        $availableSlots[] = ['col' => $col, 'label' => $label];
    }

    echo json_encode([
        'since'           => $since === REP_MIN_DATE ? null : $since,
        'until'           => $until,
        'empty_range'     => $emptyRange,
        'category'        => $catFilter ?: null,
        'categories'      => $categories,
        'available_slots' => $availableSlots,
        'config' => [
            'tracked_types' => $typeIds,
            'tracked_slots' => array_keys($slots),
        ],
        'summary' => [
            'library_total'      => $libraryTotal,
            'used_in_period'     => $usedInPeriod,
            'not_used_in_period' => max(0, $libraryTotal - $usedInPeriod),
            'never_used'         => max(0, $libraryTotal - $everUsed),
            'total_selections'   => $totalSelections,
            'services_counted'   => (int) ($agg['services'] ?? 0),
            'tracked_slots'      => count($slots),
        ],
        'slots'  => $slotStats,
        'top'    => listTop($pdo, $catIn, 100),
        'unused' => listLongUnused($pdo, $catIn, 100),
        'never'  => listNeverUsed($pdo, $catIn, 100),
    ]);
    exit;
}

// ============================================================
// MODE 3: Default (rückwärtskompatibel: Top + Long-Unused seit `since`)
// ============================================================
$since = repDateParam('since') ?? church_today('-365 days');
$musicIn = implode(',', array_keys(musicCategories($pdo))) ?: '0';
buildUsedTable($pdo, $slots, $typeIn, $since, church_today());

echo json_encode([
    'since'  => $since,
    'top'    => listTop($pdo, $musicIn, 30),
    'unused' => listLongUnused($pdo, $musicIn, 30),
]);
