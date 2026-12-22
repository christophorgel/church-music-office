<?php
/**
 * scripts/migrate.php — Idempotenter Migration-Runner mit Applied-State-Tracking.
 *
 * Verarbeitet die SQL-Dateien in migrations/ in Dateinamen-Reihenfolge. Version =
 * voller Dateiname ohne Endung (so kollidieren doppelte Nummern wie 033-a und
 * 033-b bzw. 034-a und 034-b NICHT).
 * Bereits angewandte Migrationen (Tabelle _schema_migrations) werden übersprungen.
 *
 * Nutzung (CLI, via /opt/plesk/php/8.3/bin/php):
 *   php scripts/migrate.php --status     Zeigt applied/pending
 *   php scripts/migrate.php --dry-run    Zeigt, was liefe (ohne Ausführung)
 *   php scripts/migrate.php              Wendet ausstehende Migrationen an
 *   php scripts/migrate.php --baseline   Markiert ALLE als applied OHNE Ausführung
 *                                        (für eine bereits vollständig migrierte DB)
 *
 * WICHTIG — Provisioning eines NEUEN Tenants (die Migrationen allein bauen KEIN
 * vollständiges Schema; die Kern-Tabellen kommen aus dem Basis-Schema):
 *   1. Basis-Schema laden:   mysql <tenant_db> < data/schema.sql
 *   2. Tracking initialisieren: php scripts/migrate.php --baseline
 *   3. Laufend (später):        php scripts/migrate.php   (nur NEUE Migrationen)
 *
 * data/schema.sql = aktuelles Voll-Schema (Struktur, ohne Daten). Nach Schema-
 * Änderungen neu erzeugen: scripts/dump-schema.sh (mariadb-dump --no-data, ohne AUTO_INCREMENT)
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); die("CLI only\n"); }

require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/migration-status.php';

$MIGRATIONS_DIR = __DIR__ . '/../migrations';
$mode = $argv[1] ?? '';

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

// --- Tracking-Tabelle sicherstellen ---
$pdo->exec("CREATE TABLE IF NOT EXISTS _schema_migrations (
    version     VARCHAR(191) NOT NULL PRIMARY KEY,
    checksum    CHAR(32) NOT NULL,
    applied_at  DATETIME NOT NULL,
    applied_by  VARCHAR(64) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

// --- Migrationen einlesen ---
$migrations = [];
foreach (migrationFileVersions($MIGRATIONS_DIR) as $version) {
    $f = "$MIGRATIONS_DIR/$version.sql";
    $sql = file_get_contents($f);
    $migrations[$version] = ['file' => $f, 'sql' => $sql, 'checksum' => md5($sql)];
}

// --- Applied-State laden ---
$applied = [];
foreach ($pdo->query("SELECT version, checksum FROM _schema_migrations") as $row) {
    $applied[$row['version']] = $row['checksum'];
}

// --- Checksum-Drift warnen ---
foreach ($applied as $v => $cs) {
    if (isset($migrations[$v]) && $migrations[$v]['checksum'] !== $cs) {
        fwrite(STDERR, "WARN: '$v' hat sich seit Anwendung geändert (Checksum-Drift)\n");
    }
}

$pending = migrationsPendingFrom(array_keys($migrations), array_keys($applied));

// --- --status ---
if ($mode === '--status') {
    echo "Migrationen: " . count($migrations) . " gesamt, " . count($applied) . " applied, " . count($pending) . " pending\n";
    if ($pending) { echo "PENDING:\n"; foreach ($pending as $v) echo "  - $v\n"; }
    exit(0);
}

// --- SQL-Statement-Splitter: migrationSplitSql() in api/migration-status.php (; in Kommentaren und Strings trennt nicht) ---

// --- --baseline: alle als applied markieren, nichts ausführen ---
if ($mode === '--baseline') {
    $ins = $pdo->prepare("INSERT IGNORE INTO _schema_migrations (version, checksum, applied_at, applied_by) VALUES (?, ?, NOW(), 'baseline')");
    $n = 0;
    foreach ($migrations as $v => $m) {
        if (!isset($applied[$v])) { $ins->execute([$v, $m['checksum']]); $n++; }
    }
    echo "Baseline: $n Migrationen als applied markiert (ohne Ausführung).\n";
    exit(0);
}

// --- --dry-run ---
if ($mode === '--dry-run') {
    echo count($pending) . " Migration(en) würden laufen:\n";
    foreach ($pending as $v) echo "  → $v (" . count(migrationSplitSql($migrations[$v]['sql'])) . " Statements)\n";
    exit(0);
}

// --- Anwenden ---
if (!$pending) { echo "Nichts zu tun — alle Migrationen sind applied.\n"; exit(0); }

$ins = $pdo->prepare("INSERT INTO _schema_migrations (version, checksum, applied_at, applied_by) VALUES (?, ?, NOW(), 'migrate.php')");
$done = 0;
foreach ($pending as $v) {
    $m = $migrations[$v];
    echo "→ $v … ";
    try {
        $pdo->beginTransaction();
        foreach (migrationSplitSql($m['sql']) as $stmt) { $pdo->exec($stmt); }
        // DDL committet in MariaDB implizit; Transaktion hier v.a. für Multi-DML.
        if ($pdo->inTransaction()) $pdo->commit();
        $ins->execute([$v, $m['checksum']]);
        echo "OK\n"; $done++;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        fwrite(STDERR, "FEHLER bei '$v': " . $e->getMessage() . "\n");
        fwrite(STDERR, "Abbruch. $done Migration(en) angewandt.\n");
        exit(1);
    }
}
echo "Fertig: $done Migration(en) angewandt.\n";
