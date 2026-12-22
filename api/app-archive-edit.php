<?php
/**
 * api/app-archive-edit.php — Archiv-Bearbeitung der iPad-App (Bearer, NUR Admin).
 *
 * Ergänzt das read-only `archive-browse.php` um Bearbeiten der Work-Metadaten, kategorie-
 * bewusst: die editierbaren Felder kommen aus dem Modal-Layout der Kategorie (gleiche
 * Quelle wie das Web-Modal, `/layouts/archive-*.json`). Der Server whitelistet beim Speichern
 * gegen genau diese Felder — der Client kann keine fremden Spalten schreiben.
 *
 *   GET  ?schema=<categoryId>            → Feld-Schema der Kategorie (Render-Vorlage der App)
 *   GET  ?work=<id>                      → aktuelle Werte eines Works + Schema seiner Kategorie
 *   GET  ?lookup=<composer|tune|language|hymnal>&q=<suche>  → FK-Auswahlliste [{id,label}]
 *   PUT  ?work=<id>   {fields:{dbKey:value,…}}             → speichert (nur erlaubte Felder)
 *   POST ?create=<composer|tune|language|hymnal>  {fields:{…}} → neuen FK-Datensatz anlegen → {id,label}
 *
 * Response immer JSON. Fehler: {error, code}.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/occasion-helper.php';   // occasionCatalog / isValidOccasionKey / occasionKeyLabel

$pdo  = getDB();
$user = appAuthRequire($pdo);
if (!appIsAdmin($user)) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin only', 'code' => 'FORBIDDEN']));
}

$method = $_SERVER['REQUEST_METHOD'];

// ─────────────── Konfiguration ───────────────

// Kategorien, die „Assigned Sundays"/Occasions tragen dürfen (Spiegel occasion-suggest.php).
// Choir, HymnTune, Psalm + die liturgischen Propriums-Kategorien (Liturgy, Alleluia,
// Sequence, Other, Introit, Communion, Gregorian Chant).
const OCCASION_CATEGORIES = [1, 4, 5, 6, 9, 11, 14, 17, 24, 28];

// Kategorie → Layout-Name, falls Category.Modal leer ist (Spiegel von Archive.js).
const LAYOUT_FALLBACK = [
    1 => 'archive-choir', 2 => 'archive-organ', 3 => 'archive-orchestra', 4 => 'archive-hymn',
    5 => 'archive-psalm', 6 => 'archive-liturgy', 8 => 'archive-instruments', 9 => 'archive-alleluia',
    12 => 'archive-organ', 13 => 'archive-organ-plus',
];

// Feldtyp → FK-Lookup-Ressource (alles andere = Skalarfeld).
const TYPE_LOOKUP = [
    'archive-composer'    => 'composer',
    'archive-tune'        => 'tune',
    'archive-tune-picker' => 'tune',
    'archive-language'    => 'language',
    'archive-hymnal'      => 'hymnal',
];

// Feldtyp → UI-Control für den Client (uniform: text|number|checkbox|select|lookup).
// Unbekannte Typen mit dbKey → 'text' (alle Archiv-Skalarspalten sind Text/Zahl).
const TYPE_CONTROL = [
    'archive-rehearsals-needed' => 'number',
    'archive-digital'           => 'checkbox',
    'archive-difficulty'        => 'select',
    'archive-key'               => 'select',
];

// Optionslisten für select-Felder (gespiegelt aus src/core/archive-helpers.js).
const DIFFICULTY_OPTIONS = [
    ['value' => '1', 'label' => 'Easy'],
    ['value' => '2', 'label' => 'Medium'],
    ['value' => '3', 'label' => 'Hard'],
];
const KEY_OPTIONS = [
    ['value' => 'C-Major', 'label' => 'C Major'], ['value' => 'G-Major', 'label' => 'G Major'],
    ['value' => 'D-Major', 'label' => 'D Major'], ['value' => 'A-Major', 'label' => 'A Major'],
    ['value' => 'E-Major', 'label' => 'E Major'], ['value' => 'B-Major', 'label' => 'B Major'],
    ['value' => 'F#-Major', 'label' => 'F# Major'], ['value' => 'Gb-Major', 'label' => 'Gb Major'],
    ['value' => 'Db-Major', 'label' => 'Db Major'],
    ['value' => 'Ab-Major', 'label' => 'Ab Major'], ['value' => 'Eb-Major', 'label' => 'Eb Major'],
    ['value' => 'Bb-Major', 'label' => 'Bb Major'], ['value' => 'F-Major', 'label' => 'F Major'],
    ['value' => 'a-minor', 'label' => 'a minor'], ['value' => 'e-minor', 'label' => 'e minor'],
    ['value' => 'b-minor', 'label' => 'b minor'], ['value' => 'f#-minor', 'label' => 'f# minor'],
    ['value' => 'c#-minor', 'label' => 'c# minor'], ['value' => 'g#-minor', 'label' => 'g# minor'],
    ['value' => 'd#-minor', 'label' => 'd# minor'], ['value' => 'eb-minor', 'label' => 'eb minor'],
    ['value' => 'bb-minor', 'label' => 'bb minor'],
    ['value' => 'f-minor', 'label' => 'f minor'], ['value' => 'c-minor', 'label' => 'c minor'],
    ['value' => 'g-minor', 'label' => 'g minor'], ['value' => 'd-minor', 'label' => 'd minor'],
];

/** Options-Liste für einen select-Feldtyp (oder null). */
function aeOptionsForType(string $type): ?array {
    if ($type === 'archive-difficulty') return DIFFICULTY_OPTIONS;
    if ($type === 'archive-key')        return KEY_OPTIONS;
    return null;
}

/** FK-Ressourcen: Tabelle, durchsuchbare Spalten, Label-Bildung, anlegbare Felder. */
function lookupConfig(string $resource): ?array {
    $cfg = [
        'composer' => [
            'table'        => 'Composer',
            'search'       => ['FirstName', 'LastName'],
            'label'        => fn(array $r) => trim(($r['FirstName'] ?? '') . ' ' . ($r['LastName'] ?? '')),
            'select'       => 'id, FirstName, LastName',
            'createFields' => ['FirstName', 'LastName', 'BirthYear', 'DeathYear', 'Type', 'Notes'],
        ],
        'tune' => [
            'table'        => 'Tunes',
            'search'       => ['Tune'],
            'label'        => fn(array $r) => (string)($r['Tune'] ?? ''),
            'select'       => 'id, Tune',
            'createFields' => ['Tune'],
        ],
        'language' => [
            'table'        => 'Language',
            'search'       => ['Language'],
            'label'        => fn(array $r) => (string)($r['Language'] ?? ''),
            'select'       => 'id, Language',
            'createFields' => ['Language'],
        ],
        'hymnal' => [
            'table'        => 'Hymnals',
            'search'       => ['Name'],
            'label'        => fn(array $r) => trim((string)($r['Name'] ?? '') . (!empty($r['EditionYear']) ? ' (' . $r['EditionYear'] . ')' : '')),
            'select'       => 'id, Name, EditionYear',
            'createFields' => ['Name', 'EditionYear', 'Region'],
        ],
    ];
    return $cfg[$resource] ?? null;
}

// ─────────────── Helfer ───────────────

function aeFail(int $code, string $msg, string $errCode = ''): void {
    http_response_code($code);
    die(json_encode(['error' => $msg, 'code' => $errCode ?: 'ERROR']));
}

/** dbKey/id wie "EditionYear" → "Edition Year" (Fallback-Label). */
function aeHumanize(string $key): string {
    $s = preg_replace('/(?<=[a-z])(?=[A-Z])/', ' ', $key);
    $s = preg_replace('/ID$/', '', $s);
    return trim(ucfirst($s));
}

/** Layout-Name einer Kategorie ermitteln (Category.Modal → Fallback-Map → null). */
function aeLayoutName(PDO $pdo, int $categoryId): ?string {
    $st = $pdo->prepare('SELECT Modal FROM Category WHERE id = ?');
    $st->execute([$categoryId]);
    $modal = $st->fetchColumn();
    if (is_string($modal) && $modal !== '') return $modal;
    return LAYOUT_FALLBACK[$categoryId] ?? null;
}

/** Layout-JSON laden (nur erlaubte Dateinamen aus dem layouts-Verzeichnis). */
function aeLoadLayout(?string $name): ?array {
    if (!$name || !preg_match('/^[a-z0-9-]+$/i', $name)) return null;
    $path = __DIR__ . '/../layouts/' . $name . '.json';
    if (!is_file($path)) return null;
    $data = json_decode((string)file_get_contents($path), true);
    return is_array($data) ? $data : null;
}

/** Editierbare Felder (mit dbKey) aus einem Layout extrahieren — als Render-/Whitelist-Quelle. */
function aeSchemaFields(array $layout): array {
    $out = [];
    foreach (($layout['sections'] ?? []) as $sec) {
        foreach (($sec['fields'] ?? []) as $f) {
            $dbKey = $f['dbKey'] ?? '';
            if ($dbKey === '') continue;                 // Divider/Preview etc. = nicht editierbar
            $type    = (string)($f['type'] ?? 'text');
            $lookup  = TYPE_LOOKUP[$type] ?? null;
            $control = $lookup ? 'lookup' : (TYPE_CONTROL[$type] ?? 'text');
            $out[] = [
                'id'      => (string)($f['id'] ?? $dbKey),
                'dbKey'   => (string)$dbKey,
                'type'    => $type,
                'label'   => (string)($f['label'] ?? aeHumanize((string)$dbKey)),
                'control' => $control,                    // text | number | checkbox | select | lookup
                'lookup'  => $lookup,                     // FK-Ressource bei control=lookup
                'options' => aeOptionsForType($type),     // [{value,label}] bei control=select
                'row'     => $f['row'] ?? 0,
                'col'     => $f['columnInRow'] ?? 0,
            ];
        }
    }
    return $out;
}

/** Schema-Paket für eine Kategorie (oder null wenn kein Layout existiert). */
function aeSchemaForCategory(PDO $pdo, int $categoryId): ?array {
    $name   = aeLayoutName($pdo, $categoryId);
    $layout = aeLoadLayout($name);
    if (!$layout) return null;
    return [
        'categoryId'        => $categoryId,
        'layout'            => $name,
        'title'             => (string)($layout['modalTitle'] ?? $layout['badge'] ?? 'Edit'),
        'fields'            => aeSchemaFields($layout),
        // Trägt diese Kategorie „Assigned Sundays"? → Client zeigt dann den Occasion-Editor.
        'supportsOccasions' => in_array($categoryId, OCCASION_CATEGORIES, true),
    ];
}

/** Wedding/Funeral-Occasion ↔ Works.Tags synchron halten (api/rituals.php). */
function aeSyncRitualTag(PDO $pdo, int $workId, string $key, bool $add): void {
    ritualSyncTag($pdo, $workId, $key, $add);
}

/** Zugeordnete Occasions eines Works (mit Label). */
function aeAssignedOccasions(PDO $pdo, int $workId): array {
    $st = $pdo->prepare(
        "SELECT occasion_key, cycle, reason, source, confidence
           FROM WorkLiturgicalOccasion WHERE work_id = ? ORDER BY occasion_key, cycle"
    );
    $st->execute([$workId]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = [
            'occasion_key' => $r['occasion_key'],
            'cycle'        => $r['cycle'],
            'label'        => occasionKeyLabel((string)$r['occasion_key'], $r['cycle'] ?: null),
            'source'       => $r['source'],
            'confidence'   => $r['confidence'],
            'reason'       => $r['reason'],
        ];
    }
    return $out;
}

/** Tatsächliche Spalten einer Tabelle (gegen DB validiert, Cache pro Request). */
function aeTableColumns(PDO $pdo, string $table): array {
    static $cache = [];
    if (isset($cache[$table])) return $cache[$table];
    $cols = $pdo->query("SHOW COLUMNS FROM `$table`")->fetchAll(PDO::FETCH_COLUMN);
    return $cache[$table] = array_flip($cols);
}

function aeReadJsonBody(): array {
    $raw = file_get_contents('php://input');
    $data = json_decode((string)$raw, true);
    return is_array($data) ? $data : [];
}

// ─────────────── Routen ───────────────

// GET ?lookup=<resource>&q=
if ($method === 'GET' && isset($_GET['lookup'])) {
    $resource = (string)$_GET['lookup'];
    $cfg = lookupConfig($resource);
    if (!$cfg) aeFail(400, 'Unknown lookup resource', 'BAD_LOOKUP');
    $q = trim((string)($_GET['q'] ?? ''));

    $sql = "SELECT {$cfg['select']} FROM `{$cfg['table']}`";
    $params = [];
    if ($q !== '') {
        $likes = [];
        foreach ($cfg['search'] as $col) { $likes[] = "`$col` LIKE ?"; $params[] = '%' . $q . '%'; }
        // Composer: auch "Vorname Nachname" am Stück durchsuchbar
        if ($resource === 'composer') { $likes[] = "CONCAT_WS(' ', FirstName, LastName) LIKE ?"; $params[] = '%' . $q . '%'; }
        $sql .= ' WHERE ' . implode(' OR ', $likes);
    }
    $sql .= ' ORDER BY ' . $cfg['search'][0] . ' LIMIT 50';
    $st = $pdo->prepare($sql);
    $st->execute($params);
    $items = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $items[] = ['id' => (int)$r['id'], 'label' => ($cfg['label'])($r)];
    }
    die(json_encode(['items' => $items], JSON_UNESCAPED_UNICODE));
}

// GET ?schema=<categoryId>
if ($method === 'GET' && isset($_GET['schema'])) {
    $categoryId = (int)$_GET['schema'];
    $schema = aeSchemaForCategory($pdo, $categoryId);
    if (!$schema) aeFail(404, 'No layout for category', 'NO_LAYOUT');
    die(json_encode($schema, JSON_UNESCAPED_UNICODE));
}

// GET ?work=<id> → Werte + Schema
if ($method === 'GET' && isset($_GET['work'])) {
    $workId = (int)$_GET['work'];
    $st = $pdo->prepare('SELECT * FROM Works WHERE id = ?');
    $st->execute([$workId]);
    $work = $st->fetch(PDO::FETCH_ASSOC);
    if (!$work) aeFail(404, 'Work not found', 'NOT_FOUND');

    $categoryId = (int)($work['CategoryID'] ?? 0);
    $schema = aeSchemaForCategory($pdo, $categoryId);
    if (!$schema) aeFail(404, 'No layout for category', 'NO_LAYOUT');

    // Nur die im Schema definierten dbKeys als Werte zurückgeben (+ Labels für FK-Felder).
    $values = [];
    $labels = [];
    foreach ($schema['fields'] as $f) {
        $dbKey = $f['dbKey'];
        $values[$dbKey] = $work[$dbKey] ?? null;
        if ($f['lookup'] && !empty($work[$dbKey])) {
            $cfg = lookupConfig($f['lookup']);
            if ($cfg) {
                $ls = $pdo->prepare("SELECT {$cfg['select']} FROM `{$cfg['table']}` WHERE id = ?");
                $ls->execute([(int)$work[$dbKey]]);
                $row = $ls->fetch(PDO::FETCH_ASSOC);
                if ($row) $labels[$dbKey] = ($cfg['label'])($row);
            }
        }
    }
    die(json_encode([
        'id'         => $workId,
        'categoryId' => $categoryId,
        'schema'     => $schema,
        'values'     => $values,
        'labels'     => $labels,
    ], JSON_UNESCAPED_UNICODE));
}

// PUT ?favorite=<workId> {preferred:bool} → ⭐ Favorit (Works.Preferred) setzen
if ($method === 'PUT' && isset($_GET['favorite'])) {
    $workId = (int)$_GET['favorite'];
    if ($workId <= 0) aeFail(400, 'Bad work id', 'BAD_INPUT');
    $pref = !empty(aeReadJsonBody()['preferred']);
    if (!appArchiveSetFavorite($pdo, $workId, $pref)) aeFail(404, 'Work not found', 'NOT_FOUND');
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'update', 'Works', $workId, ['Preferred' => $pref ? 1 : 0], activityLogAppActor($user), 'ipad');
    die(json_encode(['success' => true, 'preferred' => $pref]));
}

// DELETE ?work=<workId> → Werk + Files-Zuordnung löschen (Drive-Dateien bleiben).
//   Sammelband-Parent mit Kindern → 409 HAS_CHILDREN (keine Kaskade).
if ($method === 'DELETE' && isset($_GET['work'])) {
    $workId = (int)$_GET['work'];
    if ($workId <= 0) aeFail(400, 'Bad work id', 'BAD_INPUT');
    require_once __DIR__ . '/user-restrictions.php';   // Admin-Ausnahme, z. B. keine Orgelstücke löschen
    if (!restrictionAllowsWorkDelete((int)$user['id'], $workId)) aeFail(403, 'You may not delete pieces of this archive category (e.g. organ pieces).', 'RESTRICTED_CATEGORY');
    $res = appArchiveDeleteWork($pdo, $workId);
    if (isset($res['error'])) aeFail($res['code'] === 'HAS_CHILDREN' ? 409 : 404, $res['error'], $res['code']);
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'delete', 'Works', $workId, null, activityLogAppActor($user), 'ipad');
    die(json_encode(['success' => true]));
}

// PUT ?work=<id> → speichern (gegen Kategorie-Layout gewhitelistet)
if ($method === 'PUT' && isset($_GET['work'])) {
    $workId = (int)$_GET['work'];
    $st = $pdo->prepare('SELECT CategoryID FROM Works WHERE id = ?');
    $st->execute([$workId]);
    $cat = $st->fetchColumn();
    if ($cat === false) aeFail(404, 'Work not found', 'NOT_FOUND');

    $schema = aeSchemaForCategory($pdo, (int)$cat);
    if (!$schema) aeFail(404, 'No layout for category', 'NO_LAYOUT');

    $allowed = [];
    foreach ($schema['fields'] as $f) $allowed[$f['dbKey']] = true;
    $worksCols = aeTableColumns($pdo, 'Works');

    $body   = aeReadJsonBody();
    $fields = $body['fields'] ?? [];
    if (!is_array($fields) || !$fields) aeFail(400, 'No fields provided', 'NO_FIELDS');

    // Opus im Standard und nie im Titel (api/opus-lib.php, wie db-proxy). Loest die Regel ein
    // Opus aus dem Titel, muss das Feld Opus mitgeschrieben werden — auch wenn es im App-Schema fehlt.
    require_once __DIR__ . '/opus-lib.php';
    $hadOpus = array_key_exists('Opus', $fields);
    opusApplyToWorkFields($fields, function () use ($pdo, $workId) {
        $st = $pdo->prepare('SELECT Opus FROM Works WHERE id = ?');
        $st->execute([$workId]);
        $v = $st->fetchColumn();
        return $v === false ? null : $v;
    });
    if (!$hadOpus && array_key_exists('Opus', $fields) && isset($worksCols['Opus'])) $allowed['Opus'] = true;

    $set = [];
    $params = [];
    $written = [];   // Spalte => geschriebener Wert (für den Verlauf)
    foreach ($fields as $key => $val) {
        if (!isset($allowed[$key]) || !isset($worksCols[$key])) continue;   // doppelte Whitelist
        $set[] = "`$key` = ?";
        if (is_bool($val))      $params[] = $val ? 1 : 0;
        elseif ($val === '')    $params[] = null;
        else                    $params[] = $val;
        $written[$key] = end($params);
    }
    if (!$set) aeFail(400, 'No editable fields in request', 'NO_VALID_FIELDS');

    $params[] = $workId;
    $sql = 'UPDATE Works SET ' . implode(', ', $set) . ', modified_at = NOW(), modified_by = ? WHERE id = ?';
    // modified_by vor id einsetzen
    array_splice($params, count($params) - 1, 0, ['app:' . ($user['email'] ?? 'admin')]);
    $pdo->prepare($sql)->execute($params);
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'update', 'Works', $workId, $written, activityLogAppActor($user), 'ipad');

    die(json_encode(['success' => true, 'id' => $workId, 'updated' => count($set)]));
}

// POST ?create=<resource> → neuen FK-Datensatz anlegen
if ($method === 'POST' && isset($_GET['create'])) {
    $resource = (string)$_GET['create'];
    $cfg = lookupConfig($resource);
    if (!$cfg) aeFail(400, 'Unknown create resource', 'BAD_CREATE');

    $body   = aeReadJsonBody();
    $fields = $body['fields'] ?? [];
    if (!is_array($fields)) $fields = [];
    $cols = aeTableColumns($pdo, $cfg['table']);

    $insCols = [];
    $insVals = [];
    foreach ($cfg['createFields'] as $col) {
        if (!array_key_exists($col, $fields) || !isset($cols[$col])) continue;
        $v = $fields[$col];
        $insCols[] = "`$col`";
        $insVals[] = ($v === '') ? null : $v;
    }
    if (!$insCols) aeFail(400, 'No valid fields to create', 'NO_VALID_FIELDS');

    $insCols[] = '`created_at`'; $insVals[] = church_utc_stamp();
    $insCols[] = '`created_by`'; $insVals[] = 'app:' . ($user['email'] ?? 'admin');
    $ph = implode(', ', array_fill(0, count($insVals), '?'));
    $sql = "INSERT INTO `{$cfg['table']}` (" . implode(', ', $insCols) . ") VALUES ($ph)";
    $pdo->prepare($sql)->execute($insVals);
    $newId = (int)$pdo->lastInsertId();

    // Label des neuen Datensatzes zurückgeben
    $ls = $pdo->prepare("SELECT {$cfg['select']} FROM `{$cfg['table']}` WHERE id = ?");
    $ls->execute([$newId]);
    $row = $ls->fetch(PDO::FETCH_ASSOC) ?: [];
    die(json_encode(['id' => $newId, 'label' => ($cfg['label'])($row)], JSON_UNESCAPED_UNICODE));
}

// ─────────────── Assigned Sundays / Liturgical Year (Occasions) ───────────────

// GET ?occasionCatalog=1 → vollständige Auswahlliste (gruppiert), zum Picken.
//   Einträge mit cyclic=true brauchen zusätzlich einen cycle (A/B/C).
if ($method === 'GET' && isset($_GET['occasionCatalog'])) {
    die(json_encode(['occasions' => occasionCatalog()], JSON_UNESCAPED_UNICODE));
}

// GET ?occasions=<workId> → aktuell zugeordnete Occasions des Works.
if ($method === 'GET' && isset($_GET['occasions'])) {
    $workId = (int)$_GET['occasions'];
    die(json_encode(['workId' => $workId, 'occasions' => aeAssignedOccasions($pdo, $workId)], JSON_UNESCAPED_UNICODE));
}

// PUT ?occasions=<workId> {occasions:[{occasion_key, cycle?}]} → manuell zuordnen (upsert).
if ($method === 'PUT' && isset($_GET['occasions'])) {
    $workId = (int)$_GET['occasions'];

    // Kategorie muss Occasions tragen dürfen.
    $st = $pdo->prepare('SELECT CategoryID FROM Works WHERE id = ?');
    $st->execute([$workId]);
    $cat = $st->fetchColumn();
    if ($cat === false) aeFail(404, 'Work not found', 'NOT_FOUND');
    if (!in_array((int)$cat, OCCASION_CATEGORIES, true)) aeFail(400, 'Category not occasion-eligible', 'NOT_ELIGIBLE');

    $occs = aeReadJsonBody()['occasions'] ?? [];
    if (!is_array($occs) || !$occs) aeFail(400, 'No occasions provided', 'NO_OCCASIONS');

    // NULL-sicherer Upsert (Unique-Key behandelt NULL-cycle als verschieden → erst löschen).
    $del = $pdo->prepare("DELETE FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=? AND cycle <=> ?");
    $ins = $pdo->prepare(
        "INSERT INTO WorkLiturgicalOccasion (work_id, occasion_key, cycle, reason, source, confidence, created_by, created_at)
         VALUES (?, ?, ?, NULL, 'manual', NULL, ?, NOW())"
    );
    $by = 'app:' . ($user['email'] ?? 'admin');
    $saved = 0;
    foreach ($occs as $o) {
        $key = (string)($o['occasion_key'] ?? '');
        if (!isValidOccasionKey($key)) continue;
        $cycle = strtoupper((string)($o['cycle'] ?? ''));
        if (!in_array($cycle, ['A', 'B', 'C'], true)) $cycle = null;
        if (str_starts_with($key, 'LITYEAR/')) $cycle = null;   // Wedding/Funeral/School Service: kein Lesejahr, immer „All"
        $del->execute([$workId, $key, $cycle]);
        $ins->execute([$workId, $key, $cycle, $by]);
        aeSyncRitualTag($pdo, $workId, $key, true);
        $saved++;
    }
    die(json_encode(['saved' => $saved, 'occasions' => aeAssignedOccasions($pdo, $workId)], JSON_UNESCAPED_UNICODE));
}

// DELETE ?occasions=<workId>&key=<occasion_key> → eine Zuordnung entfernen.
if ($method === 'DELETE' && isset($_GET['occasions'])) {
    $workId = (int)$_GET['occasions'];
    $key    = (string)($_GET['key'] ?? '');
    if ($key === '') aeFail(400, 'occasion key required', 'NO_KEY');
    $del = $pdo->prepare("DELETE FROM WorkLiturgicalOccasion WHERE work_id=? AND occasion_key=?");
    $del->execute([$workId, $key]);
    aeSyncRitualTag($pdo, $workId, $key, false);
    die(json_encode(['removed' => $del->rowCount(), 'occasions' => aeAssignedOccasions($pdo, $workId)], JSON_UNESCAPED_UNICODE));
}

aeFail(400, 'Unsupported request', 'BAD_REQUEST');
