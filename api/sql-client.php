<?php
/**
 * api/sql-client.php — SQL Abstraction Layer für church_app.
 *
 * Bietet CRUD-Methoden, die Ninox-API-Format simulieren:
 *   { id, sequence, createdAt, createdBy, modifiedAt, modifiedBy, fields: { ... } }
 *
 * Sicherheit:
 *  - Tabellen-Whitelist (Schema-Discovery aus information_schema)
 *  - Spalten-Whitelist (alle Spalten der Tabelle ausser Meta-Spalten)
 *  - Prepared Statements für alle Werte
 *  - JSON-Felder werden automatisch encoded/decoded
 *  - Boolean-Felder werden zu/von 0/1 normalisiert
 */

require_once __DIR__ . '/env-loader.php';   // church_utc_stamp(), church_parse_instant()
require_once __DIR__ . '/db.php';

/** A value that is no day or moment for its DATE / DATETIME column: the client's mistake (400). */
class SqlClientValueError extends InvalidArgumentException {}

class SqlClient {
    private PDO $pdo;
    private array $schemaCache = [];

    public function __construct(PDO $pdo) {
        $this->pdo = $pdo;
    }

    public function isAllowedTable(string $table): bool {
        // Erlaubt nur Tabellen die in der DB existieren (Schema = Whitelist)
        if (!preg_match('/^[A-Za-z0-9_]+$/', $table)) return false;
        $stmt = $this->pdo->prepare(
            "SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?"
        );
        $stmt->execute([$table]);
        return (bool)$stmt->fetchColumn();
    }

    /** Liefert für eine Tabelle: ['col_name' => ['type' => 'json', 'is_meta' => bool]] */
    public function getColumns(string $table): array {
        if (isset($this->schemaCache[$table])) return $this->schemaCache[$table];

        $stmt = $this->pdo->prepare(
            "SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, COLUMN_COMMENT
             FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = ?
             ORDER BY ORDINAL_POSITION"
        );
        $stmt->execute([$table]);
        $cols = [];
        $meta = ['id','sequence','created_at','created_by','modified_at','modified_by'];
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $name = $row['COLUMN_NAME'];
            $dataType = strtolower($row['DATA_TYPE']);
            // MariaDB speichert JSON als longtext. Erkennung via COLUMN_COMMENT='JSON'.
            $isJson = ($dataType === 'json') || (strtoupper($row['COLUMN_COMMENT']) === 'JSON');
            $cols[$name] = [
                'name'        => $name,
                'data_type'   => $isJson ? 'json' : $dataType,
                'column_type' => strtolower($row['COLUMN_TYPE']),
                'is_meta'     => in_array($name, $meta, true),
            ];
        }
        $this->schemaCache[$table] = $cols;
        return $cols;
    }

    public function getAllRecords(string $table): array {
        $sql = "SELECT * FROM `$table`";
        $stmt = $this->pdo->query($sql);
        $cols = $this->getColumns($table);
        // Zeile für Zeile umbauen statt fetchAll + array_map: sonst liegen Rohzeilen UND Records
        // gleichzeitig im Speicher (Works: ~27 000 Zeilen × 85 Spalten → mehrere hundert MB).
        $records = [];
        while (($r = $stmt->fetch(PDO::FETCH_ASSOC)) !== false) {
            $records[] = $this->rowToNinoxRecord($r, $cols);
        }
        $stmt->closeCursor();
        $this->enrichRelations($table, $records);
        return $records;
    }

    public function getRecord(string $table, int $id): ?array {
        $stmt = $this->pdo->prepare("SELECT * FROM `$table` WHERE id = ?");
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        $rec = $this->rowToNinoxRecord($row, $this->getColumns($table));
        $list = [&$rec];
        $this->enrichRelations($table, $list);
        return $rec;
    }

    /**
     * For a save that says what it started from: locks the record and names the fields someone
     * else has changed since.
     *
     * $fields are the values to be written, $base the values the client had for them when its
     * form was filled. A field is in conflict when what is stored now is neither the base (then
     * nobody touched it) nor the new value (then both want the same). Fields without a base
     * entry, and fields that are no column of the table, are not checked.
     *
     * Must run inside a transaction: the row stays locked (SELECT … FOR UPDATE) until the
     * caller has written and committed, so nobody can slip in between check and write.
     *
     * @return array|null null when the record does not exist, otherwise
     *         ['record' => record as getRecord() returns it, 'conflicts' => [field => stored value]]
     */
    public function lockAndCompare(string $table, int $id, array $fields, array $base): ?array {
        $stmt = $this->pdo->prepare("SELECT * FROM `$table` WHERE id = ? FOR UPDATE");
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        $cols = $this->getColumns($table);
        $rec = $this->rowToNinoxRecord($row, $cols);

        $conflicts = [];
        foreach ($fields as $field => $mine) {
            if (!array_key_exists($field, $base) || !isset($cols[$field]) || $cols[$field]['is_meta']) continue;
            $stored = $rec['fields'][$field] ?? null;
            $now = $this->comparable($stored, $cols[$field]);
            if ($now !== $this->comparable($base[$field], $cols[$field]) && $now !== $this->comparable($mine, $cols[$field])) {
                $conflicts[$field] = $stored;
            }
        }
        return ['record' => $rec, 'conflicts' => $conflicts];
    }

    /**
     * One spelling per value of a column, so that what a client sends can be compared with what
     * is stored: the value goes the same way a write and the following read would take it
     * (normalizeValueForDb, normalizeValueForApi). "5" and 5, "2026-10-11T00:00" and the date,
     * true and 1 come out the same, and so do an empty string and NULL, which a form cannot
     * tell apart.
     */
    private function comparable($value, array $colInfo): string {
        if ($value === '') $value = null;
        try {
            $value = $this->normalizeValueForApi($this->normalizeValueForDb($value, $colInfo), $colInfo);
        } catch (SqlClientValueError) {
            return 'invalid:' . (string)$value;   // no day or moment: equal only to itself
        }
        if ($value === null || $value === '') return "\0null";
        if (is_bool($value)) return $value ? '1' : '0';
        if (is_array($value)) return 'json:' . json_encode($value, JSON_UNESCAPED_UNICODE);
        return (string)$value;
    }

    /**
     * Fields that are no column of the table are not saved. Until 18.10.2026 they were dropped in
     * silence — a layout field whose dbKey misses the column lost its input without a trace. Now the
     * loss is logged (the write itself goes on, so a stale client never blocks saving). A table with
     * a `data` catch-all column keeps unknown fields there and is not reported.
     */
    private function logUnknownFields(string $table, array $fields, array $cols, string $op): void {
        if (isset($cols['data'])) return;
        $unknown = array_keys(array_diff_key($fields, $cols));
        if ($unknown) error_log("[SqlClient] $op $table: unknown field(s) not saved: " . implode(', ', $unknown));
    }

    public function createRecord(string $table, array $fields, string $user): int {
        $cols = $this->getColumns($table);
        $insertCols = ['created_at','created_by','modified_at','modified_by'];
        $now = church_utc_stamp();
        $values = [
            'created_at'  => $now,
            'created_by'  => $user,
            'modified_at' => $now,
            'modified_by' => $user,
        ];

        // Relations aus den Feldern extrahieren (z.B. Works.LiturgicalUse → M:N-Tabelle)
        $relations = $this->extractRelations($table, $fields);

        $this->logUnknownFields($table, $fields, $cols, 'create');
        foreach ($fields as $field => $value) {
            // Spalte muss existieren und darf keine Meta-Spalte sein
            if (!isset($cols[$field]) || $cols[$field]['is_meta']) continue;
            $insertCols[] = $field;
            $values[$field] = $this->normalizeValueForDb($value, $cols[$field]);
        }

        // Hat die Tabelle eine `data`-Spalte (catchall)? Dann unbekannte Felder dort ablegen
        if (isset($cols['data'])) {
            $extra = array_diff_key($fields, $cols);
            if (!empty($extra)) {
                if (!in_array('data', $insertCols, true)) $insertCols[] = 'data';
                $values['data'] = json_encode($extra, JSON_UNESCAPED_UNICODE);
            }
        }

        // ID wird per AUTO_INCREMENT vergeben (race-condition-safe)
        $colList = implode(',', array_map(fn($c) => "`$c`", $insertCols));
        $placeholders = implode(',', array_map(fn($c) => ':' . md5($c), $insertCols));
        $sql = "INSERT INTO `$table` ($colList) VALUES ($placeholders)";
        $stmt = $this->pdo->prepare($sql);
        $params = [];
        foreach ($insertCols as $c) $params[':' . md5($c)] = $values[$c];
        $stmt->execute($params);

        $newId = (int)$this->pdo->lastInsertId();
        $this->writeRelations($table, $newId, $relations);
        return $newId;
    }

    public function updateRecord(string $table, int $id, array $fields, string $user): void {
        $cols = $this->getColumns($table);
        $updateCols = ['modified_at','modified_by'];
        $values = [
            'modified_at' => church_utc_stamp(),
            'modified_by' => $user,
        ];

        // Relations aus den Feldern extrahieren
        $relations = $this->extractRelations($table, $fields);

        $this->logUnknownFields($table, $fields, $cols, 'update');
        foreach ($fields as $field => $value) {
            if (!isset($cols[$field]) || $cols[$field]['is_meta']) continue;
            $updateCols[] = $field;
            $values[$field] = $this->normalizeValueForDb($value, $cols[$field]);
        }

        $setSql = implode(',', array_map(fn($c) => "`$c` = :" . md5($c), $updateCols));
        $sql = "UPDATE `$table` SET $setSql WHERE id = :__id";
        $stmt = $this->pdo->prepare($sql);
        $params = [':__id' => $id];
        foreach ($updateCols as $c) $params[':' . md5($c)] = $values[$c];
        $stmt->execute($params);

        $this->writeRelations($table, $id, $relations);
    }

    public function deleteRecord(string $table, int $id): void {
        $stmt = $this->pdo->prepare("DELETE FROM `$table` WHERE id = ?");
        $stmt->execute([$id]);
    }

    // ───────────── M:N-Relationen ─────────────
    //
    // Aktuell unterstützt: Works.LiturgicalUse → WorkLiturgicalUse(work_id, lit_use_id).
    // Pattern ist erweiterbar: weitere Tabellen-Relationen kommen in `getRelationConfig()`.

    /**
     * Konfiguration der M:N-Relationen pro Tabelle.
     * Format: tableName => [ fieldName => [ link_table, fk_self, fk_other ], ... ]
     */
    private static function getRelationConfig(): array {
        // LiturgicalUse + LiturgicalYear abgeschafft → keine M:N-Relations mehr.
        // Liturgische Zuordnung läuft über WorkLiturgicalOccasion + Works.Tags.
        return [];
    }

    /**
     * Reichert die `fields` der Records um die M:N-Werte (Arrays von IDs) an.
     * Modifiziert $records by reference.
     */
    private function enrichRelations(string $table, array &$records): void {
        $cfg = self::getRelationConfig()[$table] ?? null;
        if (!$cfg || empty($records)) return;

        $ids = array_column(array_map(fn($r) => is_array($r) ? $r : [], $records), 'id');
        // Mit reference-array (& in array_map nicht trivial): manueller Loop
        $ids = [];
        foreach ($records as $r) { if (is_array($r) && isset($r['id'])) $ids[] = (int)$r['id']; }
        if (empty($ids)) return;

        foreach ($cfg as $field => $rel) {
            $placeholders = implode(',', array_fill(0, count($ids), '?'));
            $sql = "SELECT {$rel['fk_self']} AS sid, {$rel['fk_other']} AS oid
                    FROM `{$rel['link_table']}` WHERE {$rel['fk_self']} IN ($placeholders)";
            $stmt = $this->pdo->prepare($sql);
            $stmt->execute($ids);
            $byId = [];
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $byId[(int)$row['sid']][] = (int)$row['oid'];
            }
            // In jedes Record die Liste schreiben (überschreibt evtl. vorhandene VARCHAR-Spalte)
            foreach ($records as &$r) {
                if (!is_array($r)) continue;
                $r['fields'][$field] = $byId[(int)$r['id']] ?? [];
            }
            unset($r);
        }
    }

    /**
     * Holt die Relations-Werte aus dem `$fields` Input und ENTFERNT sie daraus,
     * damit das normale INSERT/UPDATE die VARCHAR-Spalte nicht touched.
     */
    private function extractRelations(string $table, array &$fields): array {
        $cfg = self::getRelationConfig()[$table] ?? null;
        if (!$cfg) return [];

        $extracted = [];
        foreach ($cfg as $field => $rel) {
            if (!array_key_exists($field, $fields)) continue;
            $val = $fields[$field];
            unset($fields[$field]); // VARCHAR-Spalte nicht mehr beschreiben

            if ($val === null || $val === '') {
                $extracted[$field] = [];
            } elseif (is_array($val)) {
                $extracted[$field] = array_values(array_filter(array_map('intval', $val)));
            } elseif (is_string($val)) {
                // Backwards-Compat: Komma-Liste oder JSON-Array
                if (str_starts_with(trim($val), '[')) {
                    $arr = json_decode($val, true);
                    $extracted[$field] = is_array($arr) ? array_values(array_filter(array_map('intval', $arr))) : [];
                } else {
                    $extracted[$field] = array_values(array_filter(array_map('intval', explode(',', $val))));
                }
            }
        }
        return $extracted;
    }

    /**
     * Schreibt die M:N-Werte: löscht alte, fügt neue ein. Atomar pro Field.
     */
    private function writeRelations(string $table, int $id, array $relations): void {
        if (empty($relations)) return;
        $cfg = self::getRelationConfig()[$table] ?? null;
        if (!$cfg) return;

        foreach ($relations as $field => $ids) {
            $rel = $cfg[$field] ?? null;
            if (!$rel) continue;

            $del = $this->pdo->prepare("DELETE FROM `{$rel['link_table']}` WHERE {$rel['fk_self']} = ?");
            $del->execute([$id]);

            if (!empty($ids)) {
                $ins = $this->pdo->prepare(
                    "INSERT IGNORE INTO `{$rel['link_table']}` ({$rel['fk_self']}, {$rel['fk_other']}) VALUES (?, ?)"
                );
                foreach (array_unique($ids) as $oid) {
                    $ins->execute([$id, (int)$oid]);
                }
            }
        }
    }

    // ───────────── Helpers ─────────────

    private function rowToNinoxRecord(array $row, array $cols): array {
        $rec = [
            'id'         => (int)($row['id'] ?? 0),   // einige M:N-/Cache-Tabellen haben keine id-Spalte
            'sequence'   => isset($row['sequence']) ? (int)$row['sequence'] : null,
            'createdAt'  => $row['created_at']  ?? null,
            'createdBy'  => $row['created_by']  ?? null,
            'modifiedAt' => $row['modified_at'] ?? null,
            'modifiedBy' => $row['modified_by'] ?? null,
            'fields'     => [],
        ];
        foreach ($row as $col => $val) {
            if (!isset($cols[$col]) || $cols[$col]['is_meta']) continue;
            $rec['fields'][$col] = $this->normalizeValueForApi($val, $cols[$col]);
        }
        return $rec;
    }

    private function normalizeValueForApi($value, array $colInfo) {
        if ($value === null) return null;
        $type = $colInfo['data_type'];
        if ($type === 'json') {
            $decoded = json_decode($value, true);
            return $decoded === null ? $value : $decoded;
        }
        // Nur tinyint(1) ist ein Boolean (MySQL-Konvention). Breitere tinyints (z.B.
        // Works.RehearsalsNeeded = tinyint(4)) sind echte Zähl-Integer und dürfen NICHT
        // auf true/false geklemmt werden — sonst geht der Wert beim Laden verloren.
        if ($type === 'tinyint') return $colInfo['column_type'] === 'tinyint(1)' ? (bool)(int)$value : (int)$value;
        if (in_array($type, ['int','bigint','smallint','mediumint'])) return (int)$value;
        if (in_array($type, ['decimal','float','double'])) return (float)$value;
        return $value;
    }

    private function normalizeValueForDb($value, array $colInfo) {
        if ($value === null) return null;
        $type = $colInfo['data_type'];

        if ($type === 'tinyint') {
            // tinyint(M>1) = numerischer Zähler (nicht 0/1 klemmen)
            if ($colInfo['column_type'] !== 'tinyint(1)') {
                return ($value === '' || $value === null) ? null : (int)$value;
            }
            if ($value === true || $value === 'true' || $value === 1 || $value === '1') return 1;
            if ($value === false || $value === 'false' || $value === 0 || $value === '0' || $value === '') return 0;
            return (int)(bool)$value;
        }
        if (in_array($type, ['int','bigint','smallint','mediumint'])) {
            return ($value === '' || $value === null) ? null : (int)$value;
        }
        if (in_array($type, ['decimal','float','double'])) {
            return ($value === '' || $value === null) ? null : (float)$value;
        }
        if ($type === 'json') {
            if (is_string($value)) {
                json_decode($value); // validate
                return json_last_error() === JSON_ERROR_NONE ? $value : json_encode($value);
            }
            return json_encode($value, JSON_UNESCAPED_UNICODE);
        }
        if ($type === 'date') {
            if (!is_string($value) || $value === '') return null;
            return self::dayForDb($value, $colInfo['name'] ?? '');
        }
        if ($type === 'datetime' || $type === 'timestamp') {
            if (!is_string($value) || $value === '') return null;
            return self::momentForDb($value, $colInfo['name'] ?? '');
        }
        if (is_array($value) || is_object($value)) {
            return json_encode($value, JSON_UNESCAPED_UNICODE);
        }
        return (string)$value;
    }

    /*
     * A DATE column takes a calendar day of the parish, 'YYYY-MM-DD'. A day with a midnight time
     * ('2026-10-11T00:00', '2026-10-11T00:00:00.000Z', as forms and older clients send it) is that
     * day, whatever zone follows it. A moment with Z or an offset ('2026-10-17T02:30:00.000Z' from
     * toISOString()) is the parish day it falls on (Oct 16 in Chicago), not cut to its first ten
     * characters, which would be its UTC day. A time without a zone ('2026-10-17 02:30:00') is
     * most likely a wall-clock time, so it keeps the day it is written on. The shapes MariaDB took
     * when the value was only cut to ten characters stay accepted: '0000-00-00' (older rows hold
     * it and whole-record saves send it back) as it is, and '2026-1-5', '2026/10/16', '20261016'
     * as 'Y-m-d'. Anything else is refused.
     */
    private static function dayForDb(string $value, string $column): string {
        $v = trim($value);
        $zone = '(?:Z|[+-]\d{2}(?::?\d{2})?)';
        if (preg_match('/^0000-00-00(?:[T ]00:00(?::00(?:\.0+)?)?\s*' . $zone . '?)?$/iD', $v)) {
            return '0000-00-00';
        }
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?\s*' . $zone . '?)?$/iD', $v, $m)
            && checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            return "$m[1]-$m[2]-$m[3]";
        }
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(\s*' . $zone . ')?$/iD', $v, $m)
            && checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            if (!isset($m[5]) || $m[5] === '') return "$m[1]-$m[2]-$m[3]";
            if (($day = church_instant_day(strtoupper($v))) !== '') return $day;
        }
        if (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})$/D', $v, $m) || preg_match('/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/D', $v, $m)
            || preg_match('/^(\d{4})(\d{2})(\d{2})$/D', $v, $m)) {
            if (checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return sprintf('%s-%02d-%02d', $m[1], (int)$m[2], (int)$m[3]);
        }
        throw new SqlClientValueError("$column: not a day (YYYY-MM-DD): " . self::excerpt($value));
    }

    /** The start of a value a client sent, for an error message (and the log): no control characters. */
    private static function excerpt(string $value): string {
        // Control characters, line and paragraph separators, direction marks: '?'
        $cut = mb_substr($value, 0, 40);
        return preg_replace('/[\p{Cc}\p{Cf}\x{2028}\x{2029}]/u', '?', $cut) ?? preg_replace('/[\x00-\x1F\x7F]/', '?', $cut);
    }

    /*
     * A DATETIME column holds a moment in UTC. One sent with Z or an offset
     * ('2026-10-16T19:00:00-05:00') is converted to UTC. One without ('2026-10-16 19:00:00',
     * '2026-10-16T19:00') is taken as UTC already and kept as it was sent.
     */
    private static function momentForDb(string $value, string $column): string {
        $v = trim($value);
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i', $v, $m)) {
            $at = checkdate((int)$m[2], (int)$m[3], (int)$m[1]) ? church_parse_instant(strtoupper($v)) : null;
            if ($at === null) throw new SqlClientValueError("$column: not a moment: " . self::excerpt($value));
            return church_utc_stamp($at);
        }
        return str_replace('T', ' ', substr($value, 0, 19));
    }
}
