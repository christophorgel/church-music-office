<?php
/**
 * api/record-history-lib.php — der Verlauf eines Dienstes oder Werks aus _activity_log (I-60, 18.10.2026).
 *
 * _activity_log hält je Schreibvorgang über db-proxy die geschriebenen Felder mit ihrem NEUEN Wert
 * (fields_json), nicht den alten. Den alten Wert eines Feldes liefert der vorige Eintrag desselben
 * Datensatzes, in dem das Feld vorkommt; vor dem ersten gibt es keinen ("earlier value not recorded").
 * Steht das Anlegen im Log, war ein Feld, das es nicht mitbrachte, bis zur ersten Änderung leer.
 *
 *  - rhHistoryFromLog(): reine Funktion — aus den Log-Zeilen (älteste zuerst) die Einträge (neueste zuerst)
 *    mit den echten Änderungen je Feld (before → after). Test: scripts/tests/test-record-history.php.
 *  - rhLoadLog(), rhUserNames(), rhDisplayValues(): die Datenbank-Seite für api/record-history.php.
 *
 * Nur Dienste und Works (RH_TABLES) — kein Weg zu Benutzer, AppConfig oder anderen Tabellen mit Geheimnissen.
 * Seit 18.10.2026 loggen alle Schreibwege auf Dienste/Works über api/activity-log.php (auch iPad-App, Wedding-Portal,
 * Rehearsal-Autofill, Concerts, Timesheets …). Lücken bleiben vor diesem Tag: was diese Wege davor schrieben, fehlt,
 * und der "before"-Wert der nächsten geloggten Änderung kann daher veraltet sein.
 * Felder mit "_" vorn (und das ältere `via`/`collection` von archive-import) sind Herkunftsangaben, keine Spalten:
 * `_via` wird zur Herkunft des Eintrags (rhActorLabel()), als Änderung erscheinen sie nicht.
 */

const RH_TABLES = ['Dienste', 'Works'];

/** Felder, die ein Schreibvorgang mitbringen kann und die keine inhaltliche Änderung sind. */
const RH_IGNORED_FIELDS = ['id', 'sequence', 'created_at', 'created_by', 'modified_at', 'modified_by', 'ReportedAt', 'via', 'collection'];

/** Herkunft (`_via`) → Zusatz hinter dem Namen. */
const RH_VIA_LABELS = [
    'ipad' => 'iPad', 'ai_chat' => 'AI assistant', 'wedding-portal' => 'Wedding portal', 'rehearsal-autofill' => 'Rehearsal autofill',
    'readings-overview' => 'Readings overview', 'concerts' => 'Concerts', 'timesheets' => 'Timesheets', 'attendance' => 'Attendance',
    'archive-import' => 'Archive import', 'wishlist' => 'Wishlist', 'occasion' => 'Occasions', 'occasion-suggest' => 'Occasion suggestions',
    'license-credits-extract' => 'Copyright import',
];

/**
 * Wer einen Eintrag geschrieben hat, für die Anzeige: Name (aus $names, login => Name) bzw. Login, dazu die Herkunft
 * („Anna Smith (iPad)"). Kennungen ohne Benutzer: 'wedding-portal' → „Wedding portal", 'system:<skript>' → „System (…)".
 */
function rhActorLabel(?string $by, ?string $via, array $names): string {
    $by = trim((string)$by);
    $viaLabel = $via !== null && $via !== '' ? (RH_VIA_LABELS[$via] ?? $via) : null;
    if ($by === 'wedding-portal') return 'Wedding portal';
    if (str_starts_with($by, 'system:')) {
        $what = $viaLabel ?? trim(substr($by, 7));
        return $what !== '' ? "System ($what)" : 'System';
    }
    if ($by === '') return $viaLabel ?? '';
    $name = $names[strtolower($by)] ?? $by;
    return $viaLabel !== null ? "$name ($viaLabel)" : $name;
}

/** Musik-Slots: negative Werte sind Platzhalter (wie src/core/MusicFieldRegistry.js). */
const RH_SENTINELS = [
    -1 => 'Spoken', -2 => 'Omitted', -3 => 'No presentation', -4 => 'Improvisation',
    -5 => 'Depart in silence', -6 => 'Priest', -7 => 'Silent', -8 => 'Free text', -9 => 'Instrumental',
];

/** Dienste-Spalten mit Benutzer-IDs (alle anderen bigint-Spalten außer Auswahl sind Werk-IDs). */
const RH_DIENSTE_USER_COLUMNS = ['BenutzerID', 'OrganistID'];

/** Gleich im Sinne des Verlaufs: null und '' sind leer, ganze Zahlen als Text verglichen ("12" == 12), true/false als 1/0. */
function rhNormalize($v): ?string {
    if ($v === null) return null;
    if (is_bool($v)) return $v ? '1' : '0';
    if (is_array($v)) return json_encode($v, JSON_UNESCAPED_UNICODE);
    $s = trim((string)$v);
    if ($s === '') return null;
    if (preg_match('/^-?\d+(\.0+)?$/', $s)) return (string)(int)$s;
    return $s;
}

function rhSame($a, $b): bool {
    return rhNormalize($a) === rhNormalize($b);
}

/**
 * Aus Log-Zeilen (älteste zuerst; je Zeile id, at, by, action, fields = array|null) die Einträge,
 * neueste zuerst: ['id','at','by','action','changes' => [['field','before','after','beforeKnown']]].
 *  - create: alle nicht leeren Felder, before leer (vorher gab es den Datensatz nicht)
 *  - update: nur Felder, deren Wert sich gegenüber dem zuletzt bekannten unterscheidet; ein Feld ohne
 *    früheren Wert (und ohne Anlegen im Log) zählt als Änderung mit beforeKnown = false.
 *    Ein Eintrag ohne echte Änderung entfällt (der Dialog schickt manchmal unveränderte Felder mit).
 *  - delete und andere Aktionen: ohne Felder.
 */
function rhHistoryFromLog(array $rows): array {
    $known = [];        // field => letzter bekannter Wert
    $created = false;   // das Anlegen steht im Log
    $out = [];
    foreach ($rows as $r) {
        $action = (string)($r['action'] ?? '');
        $fields = is_array($r['fields'] ?? null) ? $r['fields'] : [];
        $changes = [];
        if ($action === 'create' || $action === 'update') {
            foreach ($fields as $field => $after) {
                $field = (string)$field;
                if (in_array($field, RH_IGNORED_FIELDS, true) || str_starts_with($field, '_')) continue;
                if ($action === 'create') {
                    if (rhNormalize($after) !== null) $changes[] = ['field' => $field, 'before' => null, 'after' => $after, 'beforeKnown' => true];
                } else {
                    $logged = array_key_exists($field, $known);
                    $has = $logged || $created;
                    $before = $known[$field] ?? null;
                    // Seit dem Anlegen nie geschrieben = Spaltenvorgabe; eine 0 (Häkchen aus, leerer Slot) ist dann keine Änderung
                    $unchanged = $logged ? rhSame($before, $after) : ($created && in_array(rhNormalize($after), [null, '0'], true));
                    if (!$unchanged) {
                        $changes[] = ['field' => $field, 'before' => $has ? $before : null, 'after' => $after, 'beforeKnown' => $has];
                    }
                }
                $known[$field] = $after;
            }
        }
        if ($action === 'create') $created = true;
        if ($action === 'update' && !$changes) continue;
        $via = $fields['_via'] ?? $fields['via'] ?? null;
        $out[] = ['id' => (int)($r['id'] ?? 0), 'at' => $r['at'] ?? null, 'by' => $r['by'] ?? null, 'via' => is_string($via) ? $via : null,
                  'action' => $action, 'changes' => $changes];
    }
    return array_reverse($out);
}

/** Werte, die angezeigt werden: alle before/after der Einträge (für rhDisplayValues). */
function rhCollectValues(array $entries): array {
    $vals = [];
    foreach ($entries as $e) foreach ($e['changes'] as $c) {
        foreach (['before', 'after'] as $k) if (rhNormalize($c[$k]) !== null) $vals[$c['field']][] = $c[$k];
    }
    return $vals;
}

// ── Datenbank ────────────────────────────────────────────────────────────

/** Log-Zeilen eines Datensatzes, älteste zuerst; `at` als UTC-Stempel ('Y-m-d H:i:s'), ts steht auf der DB-Uhr (NOW()). */
function rhLoadLog(PDO $pdo, string $table, int $id): array {
    $st = $pdo->prepare("SELECT id, ts, user_email, action, fields_json FROM _activity_log
                          WHERE table_name = ? AND record_id = ? ORDER BY id ASC LIMIT 2000");
    $st->execute([$table, $id]);
    $rows = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $at = church_parse_instant((string)$r['ts'], church_db_timezone());
        $fields = $r['fields_json'] !== null ? json_decode((string)$r['fields_json'], true) : null;
        $rows[] = ['id' => (int)$r['id'], 'at' => $at ? church_utc_stamp($at) : null, 'by' => $r['user_email'],
                   'action' => (string)$r['action'], 'fields' => is_array($fields) ? $fields : null];
    }
    return $rows;
}

/** Anzeigenamen zu den Logins (E-Mail) der Einträge: login => "Vorname Nachname" (fehlt er, bleibt der Login). */
function rhUserNames(PDO $pdo, array $entries): array {
    $logins = array_values(array_unique(array_filter(array_map(fn($e) => strtolower(trim((string)$e['by'])), $entries))));
    if (!$logins) return [];
    $in = implode(',', array_fill(0, count($logins), '?'));
    $st = $pdo->prepare("SELECT LOWER(TRIM(Email)) AS e, TRIM(CONCAT(COALESCE(Vorname, ''), ' ', COALESCE(Nachname, ''))) AS n FROM Benutzer WHERE LOWER(TRIM(Email)) IN ($in)");
    $st->execute($logins);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) if ($r['n'] !== '') $out[$r['e']] = $r['n'];
    return $out;
}

/** Namen zu IDs aus einer Tabelle: id => Text. */
function rhNames(PDO $pdo, string $sql, array $ids): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), fn($i) => $i > 0)));
    if (!$ids) return [];
    $st = $pdo->query(sprintf($sql, implode(',', $ids)));
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_NUM) as [$id, $name]) $out[(int)$id] = trim((string)$name);
    return $out;
}

/**
 * Lesbare Werte für Referenz-Spalten: ['field' => ['<raw>' => 'Text']]. Dienste: Werk-Slots (bigint) → Werktitel,
 * Platzhalter (−1 … −8) → ihr Name, BenutzerID/OrganistID → Name. Works: Komponist, Kategorie, Sprache, Band.
 */
function rhDisplayValues(PDO $pdo, string $table, array $values): array {
    $kinds = [];   // field => 'work' | 'user' | 'composer' | 'category' | 'language'
    if ($table === 'Dienste') {
        $big = $pdo->query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Dienste' AND DATA_TYPE = 'bigint'")->fetchAll(PDO::FETCH_COLUMN);
        foreach ($big as $col) $kinds[$col] = in_array($col, RH_DIENSTE_USER_COLUMNS, true) ? 'user' : ($col === 'Auswahl' ? null : 'work');
    } else {
        $kinds = ['ComposerID' => 'composer', 'CategoryID' => 'category', 'LanguageID' => 'language', 'ParentWorkID' => 'work', 'AlleluiaRefrain' => 'work'];
    }
    $want = [];
    foreach ($values as $field => $vals) {
        $kind = $kinds[$field] ?? null;
        if ($kind) foreach ($vals as $v) $want[$kind][] = (int)$v;
    }
    $sql = [
        'work' => "SELECT id, Title FROM Works WHERE id IN (%s)",
        'user' => "SELECT id, CONCAT(COALESCE(Vorname, ''), ' ', COALESCE(Nachname, '')) FROM Benutzer WHERE id IN (%s)",
        'composer' => "SELECT id, CONCAT(COALESCE(FirstName, ''), ' ', COALESCE(LastName, '')) FROM Composer WHERE id IN (%s)",
        'category' => "SELECT id, Category FROM Category WHERE id IN (%s)",
        'language' => "SELECT id, Language FROM Language WHERE id IN (%s)",
    ];
    $names = [];
    foreach ($want as $kind => $ids) $names[$kind] = rhNames($pdo, $sql[$kind], $ids);
    $out = [];
    foreach ($values as $field => $vals) {
        $kind = $kinds[$field] ?? null;
        if (!$kind) continue;
        foreach ($vals as $v) {
            $n = (int)$v;
            $text = $kind === 'work' && isset(RH_SENTINELS[$n]) ? RH_SENTINELS[$n]
                  : ($n === 0 ? '' : ($names[$kind][$n] ?? "#$n (deleted)"));
            if ($text !== '') $out[$field][(string)$v] = $text;
        }
    }
    return $out;
}
