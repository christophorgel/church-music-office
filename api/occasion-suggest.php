<?php
/**
 * api/occasion-suggest.php — KI-Vorschläge für die liturgische Zuordnung von
 * Chorstücken, die noch KEINEN Eintrag in WorkLiturgicalOccasion haben.
 *
 * Steuert die Settings-Seite "Liturgical Suggestions":
 *
 *   GET  ?action=unassigned[&q=&limit=&offset=]
 *        → { total, items: [{ id, title, composer, tags, has_text }] }
 *
 *   GET  ?action=stats
 *        → { total, assigned, unassigned }
 *
 *   POST { action:'suggest', work_id:int }
 *        → { work_id, suggestions: [...] }   (nur DB-Text, KEINE Web-Suche; für Batch)
 *
 *   POST { action:'analyze', work_id:int }   (Modal-Review)
 *        → { work_id, title, composer, voicing, key, tags,
 *            lyrics: { text, origin:'archive'|'web'|'none', source_url },
 *            suggestions: [{ occasion_key, label, cycle, confidence, reason }] }
 *          Holt den Songtext online nach, wenn im Archiv keiner hinterlegt ist,
 *          und gleicht ihn gegen die Sonntagslesungen (A/B/C) ab.
 *
 *   POST { action:'apply', work_id:int, occasions:[{occasion_key, cycle?, confidence?, reason?}] }
 *        → { saved:int }  (schreibt source='ai' in WorkLiturgicalOccasion)
 *
 * Löschen eines Werks läuft (wie im Archiv) direkt über db-proxy.php DELETE Works.
 * Choir = Category 1.
 */

require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/occasion-helper.php';

require_once __DIR__ . '/ws-notify.php';
const CHOIR_CATEGORY = 1;
// Kategorien, denen "Assigned Sundays"/Occasions zugeordnet werden dürfen.
// Choir (1), HymnTune (4), Psalm (5) — Psalmen werden per Titel dem Sonntag zugeordnet —
// plus alles Liturgische, das an einen Sonntag/ein Fest gebunden ist: Liturgy (6),
// Alleluia Refrain (9), Other (14), Gregorian Chant (17) und die Proprien Introit (24),
// Gradual (25), Alleluia (Gregorian) (26), Offertory (27), Communion (28), Sequence (29),
// Liturgy (Other) (34). 25/26/27/29/34 fehlten bis 21.09.2026 — der Sonntags-Editor lehnte
// Aenderungen an diesen Stuecken ab, obwohl sie Zuordnungen tragen (11 = alte Sequence-ID).
const OCCASION_CATEGORIES = [1, 4, 5, 6, 9, 14, 17, 24, 25, 26, 27, 28, 29, 34];

// Unter CLI nur die Funktionen laden (für Tests) — kein HTTP-Dispatch/Session/Auth.
// Top-level-Funktionen sind beim Include bereits definiert (Compile-Hoisting).
if (PHP_SAPI === 'cli') { return; }

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}

$pdo = getDB();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
ensureCacheTable($pdo);
ensureSkippedTable($pdo);

try {
    if ($method === 'GET') {
        $action = $_GET['action'] ?? 'unassigned';
        if ($action === 'stats')      { echo json_encode(stats($pdo)); exit; }
        if ($action === 'unassigned') { echo json_encode(listUnassigned($pdo)); exit; }
        if ($action === 'occasions')  { echo json_encode(['occasions' => occasionCatalog()]); exit; }
        if ($action === 'assigned') {
            // Mehrere Werke auf einmal (Sammelband-Stueckliste) — spart eine Runde je Stueck.
            if (isset($_GET['work_ids'])) { echo json_encode(assignedMany($pdo, (string)$_GET['work_ids'])); exit; }
            echo json_encode(assigned($pdo, (int)($_GET['work_id'] ?? 0))); exit;
        }
        if ($action === 'ids')        { echo json_encode(listIds($pdo)); exit; }
        http_response_code(400);
        echo json_encode(['error' => 'unknown action']);
        exit;
    }

    // POST → schreibende/teure Aktionen: CSRF erzwingen
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);

    // Schreibt Works.Tags/Verses + WorkLiturgicalOccasion → nur Archiv-Pfleger.
    require_once __DIR__ . '/table-acl.php';
    if (!aclCanEditArchive()) {
        http_response_code(403);
        die(json_encode(['error' => 'Archive is read-only for you', 'code' => 'ARCHIVE_READ_ONLY']));
    }

    // Session-Lock NACH der CSRF-Prüfung freigeben — analyze() läuft sekundenlang
    // (KI + Web-Suche). Ohne dies würden parallele Vorab-Analysen + der App-Heartbeat
    // am Session-Lock serialisieren/blockieren (Projekt-Regel session_write_close).
    // $_SESSION bleibt im Speicher lesbar; wir schreiben danach nichts mehr hinein.
    session_write_close();

    $input = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = $input['action'] ?? '';

    if ($action === 'suggest') { echo json_encode(suggest($pdo, (int)($input['work_id'] ?? 0))); exit; }
    if ($action === 'suggest_adhoc') { echo json_encode(suggestAdhoc($pdo, $input)); exit; }
    if ($action === 'analyze') { echo json_encode(analyze($pdo, (int)($input['work_id'] ?? 0), !empty($input['force']))); exit; }
    if ($action === 'apply')   { echo json_encode(apply($pdo, $input)); exit; }
    if ($action === 'unassign'){ echo json_encode(unassign($pdo, $input)); exit; }
    if ($action === 'enrich')  { echo json_encode(enrich($pdo, (int)($input['work_id'] ?? 0))); exit; }
    if ($action === 'skip')    { echo json_encode(setSkipped($pdo, (int)($input['work_id'] ?? 0), true)); exit; }
    if ($action === 'unskip')  { echo json_encode(setSkipped($pdo, (int)($input['work_id'] ?? 0), false)); exit; }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}

// ─────────────────────────────────────────────────────────────────────────

/**
 * Wedding-/Funeral-Ausschluss für die Unassigned-Queues: solche Werke gehören zu
 * KEINEM Kirchenjahr-Anlass — sie sind als Kasualien-Occasion (LITYEAR/WEDDING|FUNERAL)
 * markiert und sollen die KI-Zuordnungsliste nicht verstopfen. Erwartet Alias `w` für Works.
 */
function weddingFuneralExclusion(): string {
    return " AND NOT EXISTS (SELECT 1 FROM WorkLiturgicalOccasion oWF
                             WHERE oWF.work_id = w.id
                               AND oWF.occasion_key IN ('" . implode("','", ritualKeys()) . "'))";
}

/**
 * Die bereits gespeicherten liturgischen Anlässe eines Werks (für die Archiv-Anzeige).
 * GET ?action=assigned&work_id=N → { work_id, occasions:[{occasion_key,label,cycle,confidence,reason,source}] }
 */
function assigned(PDO $pdo, int $workId): array {
    if (!$workId) { http_response_code(400); return ['error' => 'work_id required']; }
    $stmt = $pdo->prepare(
        "SELECT occasion_key, cycle, confidence, reason, source
         FROM WorkLiturgicalOccasion WHERE work_id=?
         ORDER BY FIELD(confidence,'high','medium','low'), occasion_key"
    );
    $stmt->execute([$workId]);
    $occasions = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $occasions[] = [
            'occasion_key' => $r['occasion_key'],
            'label'        => occasionKeyLabel($r['occasion_key'], $r['cycle']),
            'cycle'        => $r['cycle'],
            'confidence'   => $r['confidence'],
            'reason'       => $r['reason'],
            'source'       => $r['source'],
        ];
    }
    return ['work_id' => $workId, 'occasions' => $occasions];
}

/**
 * GET ?action=assigned&work_ids=1,2,3 → { works: { "1": [occasion, …], … } }
 * Gleiche Satzform je Werk wie assigned(), nur gebuendelt. Leere Werke fehlen im Ergebnis.
 */
function assignedMany(PDO $pdo, string $csv): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', $csv)))));
    if (!$ids) return ['works' => (object)[]];
    $ids = array_slice($ids, 0, 500);
    $ph  = implode(',', array_fill(0, count($ids), '?'));

    $stmt = $pdo->prepare(
        "SELECT work_id, occasion_key, cycle, confidence, reason, source
           FROM WorkLiturgicalOccasion
          WHERE work_id IN ($ph)
          ORDER BY work_id, FIELD(confidence,'high','medium','low'), occasion_key"
    );
    $stmt->execute($ids);

    $out = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[(string)$r['work_id']][] = [
            'occasion_key' => $r['occasion_key'],
            'label'        => occasionKeyLabel($r['occasion_key'], $r['cycle']),
            'cycle'        => $r['cycle'],
            'confidence'   => $r['confidence'],
            'reason'       => $r['reason'],
            'source'       => $r['source'] ?: 'manual',
        ];
    }
    return ['works' => $out ?: (object)[]];
}

function stats(PDO $pdo): array {
    $excl = weddingFuneralExclusion();
    $total = (int)$pdo->query(
        "SELECT COUNT(*) FROM Works w WHERE w.CategoryID=" . CHOIR_CATEGORY . $excl
    )->fetchColumn();
    $assigned = (int)$pdo->query(
        "SELECT COUNT(DISTINCT w.id) FROM Works w
         JOIN WorkLiturgicalOccasion o ON o.work_id = w.id
         WHERE w.CategoryID=" . CHOIR_CATEGORY . $excl
    )->fetchColumn();
    $skipped = (int)$pdo->query(
        "SELECT COUNT(*) FROM WorkOccasionSkipped s JOIN Works w ON w.id=s.work_id
         WHERE w.CategoryID=" . CHOIR_CATEGORY .
        " AND NOT EXISTS (SELECT 1 FROM WorkLiturgicalOccasion x WHERE x.work_id=w.id)" . $excl
    )->fetchColumn();
    return [
        'total' => $total, 'assigned' => $assigned,
        'unassigned' => $total - $assigned, 'skipped' => $skipped,
    ];
}

function listUnassigned(PDO $pdo): array {
    $q              = trim((string)($_GET['q'] ?? ''));
    $limit          = max(1, min(200, (int)($_GET['limit'] ?? 50)));
    $offset         = max(0, (int)($_GET['offset'] ?? 0));
    $includeSkipped = !empty($_GET['include_skipped']);

    $where = "w.CategoryID=" . CHOIR_CATEGORY .
             " AND NOT EXISTS (SELECT 1 FROM WorkLiturgicalOccasion x WHERE x.work_id = w.id)" .
             weddingFuneralExclusion();
    if (!$includeSkipped) {
        $where .= " AND NOT EXISTS (SELECT 1 FROM WorkOccasionSkipped s WHERE s.work_id = w.id)";
    }
    $params = [];
    if ($q !== '') {
        $where .= " AND (w.Title LIKE ? OR CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,'')) LIKE ?)";
        $params[] = "%$q%";
        $params[] = "%$q%";
    }

    $countStmt = $pdo->prepare("SELECT COUNT(*) FROM Works w LEFT JOIN Composer c ON c.id=w.ComposerID WHERE $where");
    $countStmt->execute($params);
    $total = (int)$countStmt->fetchColumn();

    $stmt = $pdo->prepare(
        "SELECT w.id, w.Title, w.Tags, w.Verses,
                TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer,
                ai.top_label, ai.top_confidence, ai.n_suggestions,
                (sk.work_id IS NOT NULL) AS skipped
         FROM Works w
         LEFT JOIN Composer c ON c.id=w.ComposerID
         LEFT JOIN WorkOccasionAiCache ai ON ai.work_id = w.id
         LEFT JOIN WorkOccasionSkipped sk ON sk.work_id = w.id
         WHERE $where ORDER BY w.Title LIMIT $limit OFFSET $offset"
    );
    $stmt->execute($params);

    $items = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $items[] = [
            'id'       => (int)$r['id'],
            'title'    => (string)$r['Title'],
            'composer' => $r['composer'] !== '' ? $r['composer'] : null,
            'tags'     => $r['Tags'] ?: null,
            'has_text' => trim(strip_tags((string)$r['Verses'])) !== '',
            'analyzed' => $r['top_label'] !== null || (int)$r['n_suggestions'] > 0,
            'skipped'  => (bool)$r['skipped'],
            'top'      => $r['top_label'] !== null ? [
                'label'      => $r['top_label'],
                'confidence' => $r['top_confidence'],
                'more'       => max(0, (int)$r['n_suggestions'] - 1),
            ] : null,
        ];
    }
    return ['total' => $total, 'limit' => $limit, 'offset' => $offset, 'items' => $items];
}

/** Nur die IDs aller zuweisbaren (nicht zugeordneten, nicht übersprungenen) Stücke. */
function listIds(PDO $pdo): array {
    $q              = trim((string)($_GET['q'] ?? ''));
    $includeSkipped = !empty($_GET['include_skipped']);
    $where = "w.CategoryID=" . CHOIR_CATEGORY .
             " AND NOT EXISTS (SELECT 1 FROM WorkLiturgicalOccasion x WHERE x.work_id = w.id)" .
             weddingFuneralExclusion();
    if (!$includeSkipped) {
        $where .= " AND NOT EXISTS (SELECT 1 FROM WorkOccasionSkipped s WHERE s.work_id = w.id)";
    }
    $params = [];
    if ($q !== '') {
        $where .= " AND (w.Title LIKE ? OR CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,'')) LIKE ?)";
        $params[] = "%$q%"; $params[] = "%$q%";
    }
    $stmt = $pdo->prepare(
        "SELECT w.id FROM Works w LEFT JOIN Composer c ON c.id=w.ComposerID WHERE $where ORDER BY w.Title"
    );
    $stmt->execute($params);
    return ['ids' => array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN))];
}

/** Lädt ein Werk + abgeleiteten Kontext für den KI-Prompt.
 *  Occasion-fähige Kategorien: siehe OCCASION_CATEGORIES — nicht nur Chor. */
function loadWork(PDO $pdo, int $workId): ?array {
    $cats = implode(',', array_map('intval', OCCASION_CATEGORIES));
    $stmt = $pdo->prepare(
        "SELECT w.id, w.Title, w.Tags, w.`Key`, w.Notes, w.Verses, w.Voicing,
                TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer,
                l.Language AS language
         FROM Works w
         LEFT JOIN Composer c ON c.id = w.ComposerID
         LEFT JOIN Language l ON l.id = w.LanguageID
         WHERE w.id = ? AND w.CategoryID IN ($cats) LIMIT 1"
    );
    $stmt->execute([$workId]);
    $w = $stmt->fetch(PDO::FETCH_ASSOC);
    return $w ?: null;
}

/** Schnell-Variante (Batch): nur Archiv-Text, keine Web-Suche. */
function suggest(PDO $pdo, int $workId): array {
    if (!$workId) { http_response_code(400); return ['error' => 'work_id required']; }
    $w = loadWork($pdo, $workId);
    if (!$w) { http_response_code(404); return ['error' => 'Choir work not found']; }

    $lyrics = cleanLyrics((string)$w['Verses']);
    return [
        'work_id'     => $workId,
        'title'       => $w['Title'],
        'suggestions' => generateSuggestions($pdo, $w, $lyrics),
    ];
}

/**
 * Ad-hoc-Vorschläge OHNE work_id (für den Archiv-Import VOR dem Anlegen des Werks).
 * Baut ein Work-ähnliches Array aus Titel/Komponist/Besetzung, holt online ggf. den
 * Songtext und erzeugt Vorschläge. allowEmpty=true → bei generischen/unsicheren Stücken
 * (z.B. Gloria) eine LEERE Liste statt zu raten.
 */
function suggestAdhoc(PDO $pdo, array $in): array {
    $title = trim((string)($in['title'] ?? ''));
    if ($title === '') return ['suggestions' => [], 'lyrics_origin' => 'none'];
    $w = [
        'id' => 0, 'Title' => $title,
        'composer' => trim((string)($in['composer'] ?? '')),
        'Voicing'  => trim((string)($in['voicing'] ?? '')),
        'Key' => '', 'Tags' => '', 'Notes' => '', 'Verses' => '', 'language' => '',
    ];
    $lyrics = resolveLyrics($w);
    try {
        $suggestions = generateSuggestions($pdo, $w, $lyrics['text'], true);
    } catch (\Throwable $e) {
        return ['suggestions' => [], 'lyrics_origin' => $lyrics['origin'], 'lyrics' => $lyrics['text'], 'error' => $e->getMessage()];
    }
    // Beim Upload (nur dort laeuft suggest_adhoc) NIE Wedding/Funeral vorschlagen — Nutzerwunsch
    // 18.09.2026: Kasualien ordnet der Nutzer selbst zu, die KI nur das Kirchenjahr.
    $suggestions = array_values(array_filter($suggestions,
        fn($s) => !in_array($s['occasion_key'] ?? '', ritualKeys(), true)));

    // Proprien (Introitus, Communio, Psalm, Alleluia …) tragen den Sonntag im Titel — oder im
    // Dateinamen („Advent 4 - Behold, A Virgin …"). Das ist sicherer als jede Textdeutung.
    // Ein KONKRETER Sonntag/Fest ersetzt alle anderen Vorschlaege (Nutzerwunsch 25.09.2026: „3rd
    // Sunday of Advent" heisst nur der 3. Advent, nicht alle); nur eine ganze Zeit (SEASON/…)
    // kommt oben dazu.
    $fileName = trim(preg_replace('/\.pdf$/i', '', (string)($in['filename'] ?? '')));
    $subtitle = trim((string)($in['subtitle'] ?? ''));
    $fromTitle = occasionFromTitle($title);
    $source = $title;
    // Reihenfolge: Titel → Untertitel (bis zu 2 Zeilen unter dem Titel) → Dateiname
    foreach ([$subtitle, $fileName] as $alt) {
        if ($fromTitle && !str_starts_with($fromTitle[0], 'SEASON/')) break;
        if ($alt === '' || !($fromAlt = occasionFromTitle($alt))) continue;
        if (str_starts_with($fromAlt[0], 'SEASON/') && $fromTitle) continue;
        $fromTitle = $fromAlt;
        $source = $alt;
    }
    if ($fromTitle && $fromTitle[1] === null) {
        foreach ([$title, $subtitle, $fileName] as $alt) {
            if ($alt !== '' && ($o = occasionFromTitle($alt)) && $o[1] !== null && ($o[0] === $fromTitle[0] || str_starts_with($o[0], 'SEASON/') === false)) {
                if ($o[0] === $fromTitle[0]) { $fromTitle[1] = $o[1]; break; }
            }
        }
    }
    if ($fromTitle) {
        $explicit = [
            'occasion_key' => $fromTitle[0],
            'cycle'        => $fromTitle[1],
            'confidence'   => 'high',
            'label'        => occasionKeyLabel($fromTitle[0], $fromTitle[1]),
            'reason'       => ($source === $title ? 'Steht im Titel: „' : ($source === $subtitle ? 'Steht im Untertitel: „' : 'Steht im Dateinamen: „')) . mb_substr($source, 0, 80) . '"',
        ];
        if (str_starts_with($fromTitle[0], 'SEASON/')) {
            $suggestions = array_values(array_filter($suggestions, fn($s) => ($s['occasion_key'] ?? '') !== $fromTitle[0]));
            array_unshift($suggestions, $explicit);
        } else {
            $suggestions = [$explicit];
        }
    }
    return ['title' => $title, 'lyrics_origin' => $lyrics['origin'], 'lyrics' => $lyrics['text'], 'suggestions' => $suggestions];
}

/**
 * Voll-Analyse fürs Modal: Songtext (Archiv ODER Web) + Vorschläge.
 * Ergebnis wird in WorkOccasionAiCache persistiert → übersteht Reload, Modal
 * öffnet beim erneuten Aufruf sofort (kein KI-/Web-Call). $force erzwingt Neu-Analyse.
 */
function analyze(PDO $pdo, int $workId, bool $force = false): array {
    if (!$workId) { http_response_code(400); return ['error' => 'work_id required']; }

    if (!$force) {
        $cached = readCache($pdo, $workId);
        if ($cached) { $cached['cached'] = true; return $cached; }
    }

    $w = loadWork($pdo, $workId);
    if (!$w) { http_response_code(404); return ['error' => 'Choir work not found']; }

    $lyrics = resolveLyrics($w);   // ['text','origin','source_url']

    $result = [
        'work_id'     => $workId,
        'title'       => $w['Title'],
        'composer'    => $w['composer'] ?: null,
        'language'    => $w['language'] ?: null,
        'voicing'     => $w['Voicing'] ?: null,
        'key'         => $w['Key'] ?: null,
        'tags'        => $w['Tags'] ?: null,
        'lyrics'      => $lyrics,
        'files'       => loadFiles($pdo, $workId),
        'suggestions' => generateSuggestions($pdo, $w, $lyrics['text']),
    ];
    writeCache($pdo, $workId, $result);
    $result['cached'] = false;
    return $result;
}

/** Stellt die Cache-Tabelle sicher (falls Migration 022 nicht gelaufen ist). */
function ensureCacheTable(PDO $pdo): void {
    try {
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS WorkOccasionAiCache (
                work_id INT NOT NULL PRIMARY KEY,
                payload MEDIUMTEXT NOT NULL,
                top_label VARCHAR(255) NULL,
                top_confidence VARCHAR(16) NULL,
                n_suggestions INT NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                created_by VARCHAR(255) NULL,
                CONSTRAINT fk_woaic_work FOREIGN KEY (work_id) REFERENCES Works(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
    } catch (\Throwable $e) { /* non-critical */ }
}

/** Stellt die Skip-Tabelle sicher (falls Migration 023 nicht gelaufen ist). */
function ensureSkippedTable(PDO $pdo): void {
    try {
        $pdo->exec(
            "CREATE TABLE IF NOT EXISTS WorkOccasionSkipped (
                work_id INT NOT NULL PRIMARY KEY,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                created_by VARCHAR(255) NULL,
                CONSTRAINT fk_wosk_work FOREIGN KEY (work_id) REFERENCES Works(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
        );
    } catch (\Throwable $e) { /* non-critical */ }
}

/** Markiert ein Stück als übersprungen ($skip=true) oder holt es zurück. */
function setSkipped(PDO $pdo, int $workId, bool $skip): array {
    if (!$workId) { http_response_code(400); return ['error' => 'work_id required']; }
    if ($skip) {
        $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? null);
        $pdo->prepare("INSERT IGNORE INTO WorkOccasionSkipped (work_id, created_by) VALUES (?, ?)")
            ->execute([$workId, $by !== null ? (string)$by : null]);
    } else {
        $pdo->prepare("DELETE FROM WorkOccasionSkipped WHERE work_id=?")->execute([$workId]);
    }
    return ['ok' => true, 'skipped' => $skip];
}

/** Liest ein gecachtes analyze()-Resultat (oder null). */
function readCache(PDO $pdo, int $workId): ?array {
    try {
        $stmt = $pdo->prepare("SELECT payload FROM WorkOccasionAiCache WHERE work_id = ?");
        $stmt->execute([$workId]);
        $payload = $stmt->fetchColumn();
        if (!$payload) return null;
        $data = json_decode($payload, true);
        return is_array($data) ? $data : null;
    } catch (\Throwable $e) { return null; }
}

/** Speichert ein analyze()-Resultat persistent (denormalisiert top-Vorschlag für die Liste). */
function writeCache(PDO $pdo, int $workId, array $result): void {
    try {
        $top = $result['suggestions'][0] ?? null;
        $by  = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? null);
        $stmt = $pdo->prepare(
            "INSERT INTO WorkOccasionAiCache (work_id, payload, top_label, top_confidence, n_suggestions, created_by)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE payload=VALUES(payload), top_label=VALUES(top_label),
               top_confidence=VALUES(top_confidence), n_suggestions=VALUES(n_suggestions),
               created_at=CURRENT_TIMESTAMP, created_by=VALUES(created_by)"
        );
        $stmt->execute([
            $workId,
            json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            $top['label'] ?? null,
            $top['confidence'] ?? null,
            count($result['suggestions'] ?? []),
            $by !== null ? (string)$by : null,
        ]);
    } catch (\Throwable $e) { /* Cache ist optional */ }
}

/** Noten-/Dokument-Dateien eines Werks (für die Vorschau im Modal). */
function loadFiles(PDO $pdo, int $workId): array {
    $stmt = $pdo->prepare(
        "SELECT WorksID, FileName, FilePath FROM Files WHERE WorksID = ? ORDER BY id"
    );
    $stmt->execute([$workId]);
    $out = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $name = (string)$f['FileName'];
        $path = (string)($f['FilePath'] ?: $f['FileName']);
        $ext  = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        $isPdf = $ext === 'pdf';
        $out[] = [
            'name'      => $name,
            'url'       => '/src/server/download.php?worksId=' . (int)$f['WorksID'] . '&file=' . rawurlencode($path),
            'thumb_url' => $isPdf ? '/api/score-thumb.php?worksId=' . (int)$f['WorksID'] . '&file=' . rawurlencode($path) : null,
            'is_pdf'    => $isPdf,
            'is_image'  => in_array($ext, ['png', 'jpg', 'jpeg', 'gif', 'webp'], true),
        ];
    }
    return $out;
}

/**
 * One-Shot für den Bulk-Import: Songtext online ermitteln (+ ins Archiv speichern,
 * falls noch keiner da ist) und ALLE liturgischen Anlass-Vorschläge direkt anwenden.
 * Nur für Choir-Werke.
 */
function enrich(PDO $pdo, int $workId): array {
    if (!$workId) { http_response_code(400); return ['error' => 'work_id required']; }
    $w = loadWork($pdo, $workId);
    if (!$w) { return ['work_id' => $workId, 'skipped' => 'not_choir', 'applied' => 0]; }

    $lyrics = resolveLyrics($w);   // ['text','origin','source_url']

    // Online gefundenen Songtext ins leere Verses-Feld übernehmen (Archiv-Text nie überschreiben)
    $savedLyrics = false;
    if ($lyrics['origin'] === 'web' && trim((string)$w['Verses']) === '' && trim($lyrics['text']) !== '') {
        $html = '<p>' . nl2br(htmlspecialchars($lyrics['text'], ENT_QUOTES, 'UTF-8')) . '</p>';
        try {
            $pdo->prepare("UPDATE Works SET Verses=? WHERE id=?")->execute([$html, $workId]);
            require_once __DIR__ . '/activity-log.php';
            churchActivityLog($pdo, 'update', 'Works', $workId, ['Verses' => $html], null, 'occasion-suggest');
            wsNotify('update', 'Works', $workId);
            $savedLyrics = true;
        } catch (\Throwable $e) { /* nicht kritisch */ }
    }

    $suggestions = generateSuggestions($pdo, $w, $lyrics['text']);
    $applied = $suggestions
        ? (apply($pdo, ['work_id' => $workId, 'occasions' => $suggestions])['saved'] ?? 0)
        : 0;

    return [
        'work_id'      => $workId,
        'title'        => $w['Title'],
        'lyrics_origin' => $lyrics['origin'],
        'lyrics_saved' => $savedLyrics,
        'applied'      => $applied,
        'suggestions'  => $suggestions,
    ];
}

/** HTML/Whitespace aus einem gespeicherten Verses-Feld putzen. */
function cleanLyrics(string $raw): string {
    $t = html_entity_decode(strip_tags($raw), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = preg_replace("/[ \t]+/", ' ', $t);
    $t = preg_replace("/\n{3,}/", "\n\n", $t);
    return trim($t);
}

/**
 * Songtext ermitteln: zuerst Archiv (Verses), sonst online suchen + extrahieren.
 * @return array ['text'=>string, 'origin'=>'archive'|'web'|'none', 'source_url'=>?string]
 */
function resolveLyrics(array $w): array {
    $db = cleanLyrics((string)$w['Verses']);
    if ($db !== '') return ['text' => $db, 'origin' => 'archive', 'source_url' => null];

    $found = fetchLyricsOnline((string)$w['Title'], (string)$w['composer']);
    if ($found && trim($found['text']) !== '') {
        return ['text' => trim($found['text']), 'origin' => 'web', 'source_url' => $found['url']];
    }
    return ['text' => '', 'origin' => 'none', 'source_url' => null];
}

/**
 * Songtext online suchen (DuckDuckGo/Brave via AiTools), Treffer holen und mit
 * Haiku auf den reinen Liedtext reduzieren. Best-Effort — bei Misserfolg leer.
 * @return array|null ['text','url']
 */
function fetchLyricsOnline(string $title, string $composer): ?array {
    if (trim($title) === '') return null;
    require_once __DIR__ . '/ai-tools.php';
    require_once __DIR__ . '/claude-service.php';

    $query = '"' . $title . '"' . ($composer ? ' ' . $composer : '') . ' hymn lyrics text';
    $search = AiTools::execute('web_search', ['query' => $query, 'limit' => 4]);
    $results = $search['results'] ?? [];
    if (!$results) return null;

    $claude = new ClaudeService();
    // Bevorzugt bekannte Liedtext-Quellen, sonst die ersten Treffer
    usort($results, fn($a, $b) => lyricHostRank($b['url'] ?? '') <=> lyricHostRank($a['url'] ?? ''));

    foreach (array_slice($results, 0, 2) as $r) {
        $url = $r['url'] ?? '';
        if ($url === '') continue;
        $page = AiTools::execute('fetch_url', ['url' => $url]);
        $content = $page['content'] ?? '';
        if (trim($content) === '') continue;
        if (mb_strlen($content) > 5000) $content = mb_substr($content, 0, 5000);

        $extract = $claude->ask(
            "Extrahiere NUR den reinen Lied-/Hymnentext (Strophen/Refrain) für das Stück \""
            . $title . "\" aus dieser Webseite. KEINE Navigation, Werbung, Kommentare oder "
            . "Copyright-Zeilen. Wenn KEIN passender Liedtext erkennbar ist, antworte exakt mit: NONE\n\nSEITE:\n"
            . $content,
            ['model' => ClaudeService::MODEL_FAST, 'feature' => 'lyrics-extract',
             'max_tokens' => 700, 'temperature' => 0, 'rate_limit' => 5000]
        );
        $extract = trim($extract);
        if ($extract !== '' && stripos($extract, 'NONE') !== 0 && mb_strlen($extract) > 40) {
            if (mb_strlen($extract) > 2000) $extract = mb_substr($extract, 0, 2000) . '…';
            return ['text' => $extract, 'url' => ($page['url'] ?? $url)];
        }
    }
    return null;
}

/** Heuristik: bekannte Liedtext-Domains höher gewichten. */
function lyricHostRank(string $url): int {
    $host = strtolower((string)parse_url($url, PHP_URL_HOST));
    foreach (['hymnary.org' => 5, 'hymnallibrary' => 4, 'oremus' => 4, 'cyberhymnal' => 4,
              'traditionalhymns' => 3, 'praise.org' => 3, 'genius.com' => 2, 'azlyrics' => 2,
              'lyrics' => 2, 'hymn' => 1] as $needle => $score) {
        if (str_contains($host, $needle)) return $score;
    }
    return 0;
}

/** Gemeinsamer KI-Kern: validierte Vorschläge für ein Werk + Songtext. */
function generateSuggestions(PDO $pdo, array $w, string $lyricsText, bool $allowEmpty = false): array {
    require_once __DIR__ . '/claude-service.php';

    if (mb_strlen($lyricsText) > 1500) $lyricsText = mb_substr($lyricsText, 0, 1500) . '…';

    $systemPrompt = suggestSystemPrompt($pdo, $allowEmpty);

    $userMsg = "Chorstück:\n"
        . "Titel: " . ($w['Title'] ?: '—') . "\n"
        . "Komponist: " . ($w['composer'] ?: '—') . "\n"
        . "Sprache: " . ($w['language'] ?: '—') . "\n"
        . "Besetzung: " . ($w['Voicing'] ?: '—') . "\n"
        . "Tonart: " . ($w['Key'] ?: '—') . "\n"
        . "Tags: " . ($w['Tags'] ?: '—') . "\n"
        . "Notizen: " . ($w['Notes'] ?: '—') . "\n"
        . "Songtext:\n" . ($lyricsText !== '' ? $lyricsText
            : '(Kein Songtext verfügbar — identifiziere das Stück anhand von Titel und Komponist aus deinem Wissen über Kirchenlieder/Hymnen/Chorliteratur und ordne es danach thematisch ein.)') . "\n";

    $claude = new ClaudeService();
    $resp = $claude->ask($userMsg, [
        'system'       => $systemPrompt,
        'cache_system' => true,         // identischer System-Prompt → Cache-Hit über alle Stücke
        'feature'      => 'occasion-suggest',
        'max_tokens'   => 900,
        'temperature'  => 0.2,
        'rate_limit'   => 5000,   // interner Admin-Batch (bis zu 100 Stücke vorab)
    ]);

    $rawSuggestions = extractSuggestions($resp);
    if (!$rawSuggestions) {
        if ($allowEmpty) return [];   // generisch/unsicher → bewusst nichts zuordnen
        throw new Exception('AI response could not be parsed: ' . substr($resp, 0, 200));
    }

    $clean = [];
    foreach ($rawSuggestions as $s) {
        $key = (string)($s['occasion_key'] ?? '');
        if (!isValidOccasionKey($key)) continue;
        $cycle = strtoupper((string)($s['cycle'] ?? ''));
        if (!in_array($cycle, ['A', 'B', 'C'], true)) $cycle = null;
        if (str_starts_with($key, 'LITYEAR/')) $cycle = null;   // Wedding/Funeral/School Service: kein Lesejahr, immer „All"
        $conf = strtolower((string)($s['confidence'] ?? ''));
        if (!in_array($conf, ['high', 'medium', 'low'], true)) $conf = 'medium';
        $clean[] = [
            'occasion_key' => $key,
            'label'        => occasionKeyLabel($key, $cycle),
            'cycle'        => $cycle,
            'confidence'   => $conf,
            'reason'       => trim((string)($s['reason'] ?? '')),
        ];
        if (count($clean) >= 4) break;
    }
    return $clean;
}

/** System-Prompt inkl. Anlass-Katalog + Sonntagslesungs-Referenz (cache-stabil). */
function suggestSystemPrompt(PDO $pdo, bool $allowEmpty = false): string {
    // Erlaubte Anlässe gruppiert
    $catLines = '';
    $lastGroup = '';
    foreach (occasionCatalog() as $o) {
        if ($o['group'] !== $lastGroup) { $catLines .= "\n# {$o['group']}\n"; $lastGroup = $o['group']; }
        $catLines .= "{$o['key']} — {$o['label']}\n";
    }
    $readings = readingsReference($pdo);

    $emptyClause = $allowEmpty
        ? "- Ordne NUR zu, wenn ein KLARER liturgischer Bezug besteht (Fest, Saison oder konkrete Lesung).\n"
          . "  Ist das Stück thematisch GENERISCH (z.B. ein Gloria, allgemeines Lob/Anbetung) oder bist du dir\n"
          . "  unsicher, gib eine LEERE Liste zurück: {\"suggestions\":[]}. FANTASIERE NIEMALS einen Anlass."
        : "- AUCH OHNE SONGTEXT IMMER EINORDNEN: Erkenne bekannte Hymnen/Chorstücke am Titel\n"
          . "  und leite Thema und Anlass aus deinem Wissen über Kirchenmusik ab. Übersetze den Titel\n"
          . "  gedanklich, wenn nötig. Gib IMMER mindestens EINEN Vorschlag zurück — ist der konkrete\n"
          . "  Sonntag unklar, nenne die passende Saison (SEASON/…) oder das Fest. Eine leere Liste ist NIEMALS erlaubt.";

    $CHURCH = church_label();   // Kirche der Instanz (env-loader)
    return <<<SYS
Du bist ein katholischer Music-Director-Assistant für {$CHURCH}.
Aufgabe: Ein Chorstück liturgisch im Kirchenjahr verorten — wo im katholischen
Kirchenjahr (Novus Ordo, Lesejahre A/B/C) passt es am besten?

Wähle 1 bis 4 Anlässe AUSSCHLIESSLICH aus der Liste erlaubter occasion_key-Werte
unten. Erfinde NIEMALS eigene Keys. Bestes/konkretestes Ergebnis zuerst.

Vorgehen & Regeln:
- Begründe liturgisch: Songtext/Titel/Thema gegen die Lesungen, Saison oder das Fest.
- GREGORIANISCHE PROPRIEN (Introitus, Graduale, Alleluia, Tractus, Offertorium, Communio — oft am
  lateinischen Incipit erkennbar, z. B. „Communion — Passer invenit“): Diese Gesänge haben im Graduale
  Romanum einen FESTEN Platz im Kirchenjahr. Ordne sie GENAU dem Sonntag/Fest zu, dem sie dort
  zugewiesen sind (z. B. Communio „Passer invenit“ = 3. Fastensonntag, Communio „Ego sum pastor bonus“
  = 4. Ostersonntag) — NICHT nach thematischer Nähe zu den Lesungen. Nur wenn du die feste Zuweisung
  nicht sicher kennst, gilt die normale thematische Einordnung. Bei festem Platz ohne Lesejahr-Bindung:
  alle drei Lesejahre (A, B, C) als eigene Einträge, bei benannten Festen cycle null.
$emptyClause
- WICHTIG: Bevorzuge KONKRETE Anlässe. Wenn der Text thematisch zu den Lesungen eines
  bestimmten Sonntags passt, nenne diesen Sonntag MIT Lesejahr (z.B. ORDINARY/17 cycle "A"),
  NICHT nur die Saison. Nutze dazu die Lesungs-Referenz unten (Gospel/L1/L2/Psalm je A/B/C).
  Eine ganze Saison (SEASON/…) nur, wenn das Stück wirklich generisch ist.
- Ein Stück darf mehreren Sonntagen/Lesejahren zugeordnet werden (je ein Eintrag).
- cycle: nur bei nummerierten Sonntagen "A"/"B"/"C" setzen, wenn der Lesungsbezug das
  stützt; sonst null. Bei benannten Festen und Saisons IMMER null.
- confidence: "high" nur bei klarem Bezug (eindeutiger Fest-/Lesungstext),
  "medium" bei plausibler thematischer Passung, "low" bei vager Vermutung.
- reason: GENAU EIN kurzer englischer Satz; nenne den konkreten Lesungsbezug, wenn vorhanden.

ERLAUBTE occasion_key-Werte:
$catLines

LESUNGS-REFERENZ DER SONNTAGE (Schriftstellen je Lesejahr A/B/C — zum Abgleich mit dem Songtext):
$readings

Antworte AUSSCHLIESSLICH mit gültigem JSON (keine Backticks, kein Fließtext):
{"suggestions":[{"occasion_key":"ORDINARY/17","cycle":"A","confidence":"high","reason":"…"}]}
SYS;
}

/**
 * Kompakte Referenz aller Sonntagslesungen aus LiturgicalCalendar, gemappt auf
 * occasion_key. Eine Zeile pro Sonntag mit Gospel/L1/L2/Psalm je Lesejahr.
 * Statisch pro Deployment → über cache_system günstig.
 */
function readingsReference(PDO $pdo): string {
    $rows = $pdo->query(
        "SELECT Feast, L1_A,L1_B,L1_C, L2_A,L2_B,L2_C, Psalm_A,Psalm_B,Psalm_C, Gospel_A,Gospel_B,Gospel_C
         FROM LiturgicalCalendar WHERE Feast LIKE '%Sunday%'"
    )->fetchAll(PDO::FETCH_ASSOC);

    $lines = [];
    foreach ($rows as $r) {
        $key = feastToOccasion((string)$r['Feast']);
        if (!$key) continue;
        $cyc = [];
        foreach (['A', 'B', 'C'] as $c) {
            $parts = array_filter([
                $r["Gospel_$c"] ? 'Ev ' . $r["Gospel_$c"] : '',
                $r["L1_$c"]     ? 'L1 ' . $r["L1_$c"] : '',
                $r["L2_$c"]     ? 'L2 ' . $r["L2_$c"] : '',
                $r["Psalm_$c"]  ? 'Ps ' . $r["Psalm_$c"] : '',
            ]);
            if ($parts) $cyc[] = "$c: " . implode(', ', $parts);
        }
        if ($cyc) $lines[$key] = $key . ' — ' . implode('  |  ', $cyc);
    }
    ksort($lines);
    return implode("\n", $lines);
}

function apply(PDO $pdo, array $input): array {
    $workId = (int)($input['work_id'] ?? 0);
    $occs   = $input['occasions'] ?? [];
    if (!$workId || !is_array($occs) || !$occs) {
        http_response_code(400);
        return ['error' => 'work_id and occasions required'];
    }
    // Existenz + Kategorie prüfen (Choir + HymnTune dürfen Occasions tragen)
    $catList = implode(',', array_map('intval', OCCASION_CATEGORIES));
    $exists = $pdo->prepare("SELECT 1 FROM Works WHERE id=? AND CategoryID IN ($catList)");
    $exists->execute([$workId]);
    if (!$exists->fetchColumn()) { http_response_code(404); return ['error' => 'Work not found or category not occasion-eligible']; }

    $by = $_SESSION['user']['email'] ?? ($_SESSION['user']['id'] ?? 'ai');

    // Upsert: erst NULL-sicher löschen (cycle <=> ?), dann neu einfügen. Nötig, weil
    // der Unique-Key (work_id, occasion_key, cycle) NULL-Werte als verschieden behandelt
    // → ON DUPLICATE KEY griffe bei cycle=NULL nicht und würde Duplikate erzeugen.
    $del = $pdo->prepare(
        "DELETE FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=? AND cycle <=> ?"
    );
    $ins = $pdo->prepare(
        "INSERT INTO WorkLiturgicalOccasion (work_id, occasion_key, cycle, reason, source, confidence, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    );

    $saved = 0;
    foreach ($occs as $o) {
        $key = (string)($o['occasion_key'] ?? '');
        if (!isValidOccasionKey($key)) continue;
        $cycle = strtoupper((string)($o['cycle'] ?? ''));
        if (!in_array($cycle, ['A', 'B', 'C'], true)) $cycle = null;
        if (str_starts_with($key, 'LITYEAR/')) $cycle = null;   // Wedding/Funeral/School Service: kein Lesejahr, immer „All"
        $conf = strtolower((string)($o['confidence'] ?? ''));
        if (!in_array($conf, ['high', 'medium', 'low'], true)) $conf = null;
        $source = ($o['source'] ?? '') === 'manual' ? 'manual' : 'ai';
        $reason = trim((string)($o['reason'] ?? '')) ?: null;
        $del->execute([$workId, $key, $cycle]);
        $ins->execute([$workId, $key, $cycle, $reason, $source, $conf, (string)$by]);
        syncRitualTag($pdo, $workId, $key, true);   // Kasualien → Works.Tags (Filter-Marker)
        $saved++;
    }
    // Vorschlags-Cache + Skip verwerfen — das Stück ist jetzt zugeordnet (raus aus der Liste).
    try { $pdo->prepare("DELETE FROM WorkOccasionAiCache WHERE work_id=?")->execute([$workId]); } catch (\Throwable $e) {}
    try { $pdo->prepare("DELETE FROM WorkOccasionSkipped WHERE work_id=?")->execute([$workId]); } catch (\Throwable $e) {}
    // syncRitualTag schreibt Works.Tags → offene Clients nachziehen lassen
    if ($saved > 0) wsNotify('update', 'Works', $workId);
    return ['saved' => $saved];
}

/**
 * Entfernt eine einzelne Anlass-Zuordnung (alle Zyklen) eines Stücks.
 * POST { action:'unassign', work_id:int, occasion_key:string }
 */
function unassign(PDO $pdo, array $input): array {
    $workId = (int)($input['work_id'] ?? 0);
    $key    = (string)($input['occasion_key'] ?? '');
    if (!$workId || $key === '') {
        http_response_code(400);
        return ['error' => 'work_id and occasion_key required'];
    }
    // Optional cycle-spezifisch: nur die eine Lesejahr-Zeile (bzw. die NULL-Zeile = "All")
    // entfernen. Ohne `cycle`-Feld werden ALLE Zeilen des Anlasses gelöscht (Alt-Verhalten).
    if (array_key_exists('cycle', $input)) {
        $cycle = strtoupper((string)($input['cycle'] ?? ''));
        if (!in_array($cycle, ['A', 'B', 'C'], true)) $cycle = null;   // null = "All years"
        $del = $pdo->prepare("DELETE FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=? AND cycle <=> ?");
        $del->execute([$workId, $key, $cycle]);
    } else {
        $del = $pdo->prepare("DELETE FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=?");
        $del->execute([$workId, $key]);
    }
    // Kasualien-Tag (Works.Tags) nur entfernen, wenn KEINE Zuordnung dieses Anlasses mehr übrig ist.
    $remain = $pdo->prepare("SELECT 1 FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=? LIMIT 1");
    $remain->execute([$workId, $key]);
    if (!$remain->fetchColumn()) syncRitualTag($pdo, $workId, $key, false);
    return ['removed' => $del->rowCount()];
}

/** Works.Tags-Marker für Kasualien synchron zur Anlass-Zuordnung (api/rituals.php). */
function syncRitualTag(PDO $pdo, int $workId, string $key, bool $add): void {
    ritualSyncTag($pdo, $workId, $key, $add);
}

/**
 * Robustes Extrahieren der Vorschläge aus einer Claude-Antwort.
 *
 * Claude liefert NIE zuverlässig sauberes JSON (siehe Projekt-Notiz „Claude
 * JSON-Output"): vor allem `reason`-Texte enthalten unescapte Anführungszeichen
 * (z.B. „Alleluia"), die json_decode() killen. Daher 2 Stufen:
 *   1) json_decode (nach Backtick-Strip) — der Normalfall.
 *   2) Regex pro flachem {…}-Objekt: occasion_key/confidence/cycle sind quote-frei,
 *      `reason` wird zuletzt als Rest bis zum schließenden " des Objekts gegriffen.
 *
 * @return array  Liste von ['occasion_key','cycle','confidence','reason']
 */
function extractSuggestions(string $resp): array {
    $clean = trim($resp);
    if (str_starts_with($clean, '```')) {
        $clean = preg_replace('/^```(json)?\s*|\s*```$/m', '', $clean);
    }

    // Stufe 1: sauberes JSON
    $parsed = json_decode($clean, true);
    if (is_array($parsed) && isset($parsed['suggestions']) && is_array($parsed['suggestions'])) {
        return $parsed['suggestions'];
    }

    // Stufe 2: pro flachem Objekt regexen (toleriert unescapte Quotes im reason)
    $out = [];
    if (preg_match_all('/\{[^{}]*\}/s', $clean, $objs)) {
        foreach ($objs[0] as $obj) {
            if (!preg_match('/"occasion_key"\s*:\s*"([^"]+)"/', $obj, $k)) continue;
            $cycle = null;
            if (preg_match('/"cycle"\s*:\s*"([ABC])"/i', $obj, $c)) $cycle = strtoupper($c[1]);
            $conf = 'medium';
            if (preg_match('/"confidence"\s*:\s*"(high|medium|low)"/i', $obj, $cf)) $conf = strtolower($cf[1]);
            $reason = '';
            if (preg_match('/"reason"\s*:\s*"(.*?)"\s*\}?\s*$/s', $obj, $r)) {
                $reason = str_replace(['\\"', "\\n"], ['"', ' '], trim($r[1]));
            }
            $out[] = ['occasion_key' => $k[1], 'cycle' => $cycle, 'confidence' => $conf, 'reason' => $reason];
        }
    }
    return $out;
}
