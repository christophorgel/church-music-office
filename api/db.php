<?php
/**
 * api/db.php — PDO Connection Singleton für church_app.
 *
 * Nutzt CHURCH_DB_* aus .secrets/.env (via env-loader.php).
 *
 * Usage:
 *   require_once __DIR__ . '/db.php';
 *   $pdo = getDB();
 */

// RevisionPDO: a PDO that raises the counter of every table it writes
require_once __DIR__ . '/table-revisions.php';

function getDB() {
    static $pdo = null;
    if ($pdo !== null) return $pdo;

    require_once __DIR__ . '/env-loader.php';

    $host = $_ENV['DB_HOST'] ?? 'localhost';
    $name = $_ENV['DB_NAME'] ?? '';
    $user = $_ENV['DB_USER'] ?? '';
    $pass = $_ENV['DB_PASS'] ?? '';

    if (!$name || !$user) {
        throw new Exception('CHURCH_DB_NAME / CHURCH_DB_USER must be set in .env');
    }

    $dsn = "mysql:host=$host;dbname=$name;charset=utf8mb4";
    $pdo = new RevisionPDO($dsn, $user, $pass, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);

    return $pdo;
}
