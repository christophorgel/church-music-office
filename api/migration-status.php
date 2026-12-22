<?php
/**
 * api/migration-status.php — migrations that have not run yet, and who may use the app meanwhile.
 *
 * New code can read columns and tables that only exist once `php scripts/migrate.php` has run.
 * Between deploying the code and running the migrations the app would fail in odd places, so
 * login.php and session.php ask here first: with migrations pending, only an admin gets in, and
 * the client shows them a screen saying the migrations must run (src/core/migration-gate.js).
 *
 * "Pending" means the same as in scripts/migrate.php: a file in migrations/ whose name (without
 * .sql) is not in _schema_migrations.
 *
 *   migrationFileVersions($dir)          → versions of the files in migrations/, sorted
 *   migrationsPendingFrom($files, $done) → versions not applied yet (pure)
 *   migrationStatus($pdo, $dir)          → ['pending' => versions, 'untracked' => bool], read
 *                                          from disk and the database
 *   migrationGate($pending, $isAdmin)    → 'open' | 'admin' | 'blocked'
 *   migrationSplitSql($sql)              → the statements of a migration file, without comments
 *
 * scripts/migrate.php uses the first two as well, so the runner and the gate cannot disagree.
 *
 * Tests: scripts/tests/test-migration-status.php
 */

const MIGRATIONS_PENDING_MESSAGE = 'The app is being updated. Please try again in a few minutes.';

function migrationFileVersions(?string $dir = null): array {
    $files = glob(($dir ?? __DIR__ . '/../migrations') . '/*.sql') ?: [];
    // Sorted with the extension, which is the order scripts/migrate.php has always applied them in.
    sort($files, SORT_STRING);
    return array_map(fn($f) => basename($f, '.sql'), $files);
}

function migrationsPendingFrom(array $files, array $applied): array {
    return array_values(array_diff($files, $applied));
}

/**
 * The statements of a migration, as scripts/migrate.php runs them one by one. A `;` ends a
 * statement only outside quotes and comments: a comment that says "…gesetzt; leer, wenn…"
 * (123-reimbursement-recipient.sql) or a column's `-- Lesejahr; ALL = …` (040) is not the end
 * of one. Comments, line comments (`-- `) and block comments alike, are left out of the statements.
 */
function migrationSplitSql(string $sql): array {
    $out = [];
    $stmt = '';
    $n = strlen($sql);
    for ($i = 0; $i < $n; $i++) {
        $c = $sql[$i];
        // -- starts a comment when a space, a control character or the end follows (as in MariaDB)
        if ($c === '-' && ($sql[$i + 1] ?? '') === '-' && ($i + 2 >= $n || ord($sql[$i + 2]) <= 32)) {
            $end = strpos($sql, "\n", $i);
            $i = $end === false ? $n : $end - 1;
            continue;
        }
        if ($c === '/' && ($sql[$i + 1] ?? '') === '*') {
            $end = strpos($sql, '*/', $i + 2);
            $i = $end === false ? $n : $end + 1;
            $stmt .= ' ';
            continue;
        }
        if ($c === "'" || $c === '"' || $c === '`') {
            $j = $i + 1;
            while ($j < $n) {
                if ($sql[$j] === '\\' && $c !== '`') { $j += 2; continue; }
                if ($sql[$j] === $c) {
                    if (($sql[$j + 1] ?? '') === $c) { $j += 2; continue; }   // '' inside '…'
                    break;
                }
                $j++;
            }
            $stmt .= substr($sql, $i, $j - $i + 1);
            $i = $j;
            continue;
        }
        if ($c === ';') {
            if (trim($stmt) !== '') $out[] = trim($stmt);
            $stmt = '';
            continue;
        }
        $stmt .= $c;
    }
    if (trim($stmt) !== '') $out[] = trim($stmt);
    return $out;
}

/**
 * A database without _schema_migrations has never been tracked, so every file counts as pending.
 * So does one where the table is there but empty (data/schema.sql ships it that way). Both are
 * 'untracked': nothing says which migrations its schema already has, so the admin has to choose
 * between `migrate.php --baseline` and a plain run (see migrations/README.md).
 *
 * Any other database error returns nothing pending and is logged: an unreadable status must not
 * lock everyone out.
 */
function migrationStatus(PDO $pdo, ?string $dir = null): array {
    $files = migrationFileVersions($dir);
    if (!$files) return ['pending' => [], 'untracked' => false];
    try {
        $applied = $pdo->query('SELECT version FROM _schema_migrations')->fetchAll(PDO::FETCH_COLUMN);
    } catch (\Throwable $e) {
        if ($e instanceof PDOException && $e->getCode() === '42S02') {
            return ['pending' => $files, 'untracked' => true];
        }
        error_log('[migration-status] ' . $e->getMessage());
        return ['pending' => [], 'untracked' => false];
    }
    return ['pending' => migrationsPendingFrom($files, $applied), 'untracked' => !$applied];
}

function migrationGate(array $pending, bool $isAdmin): string {
    if (!$pending) return 'open';
    return $isAdmin ? 'admin' : 'blocked';
}
