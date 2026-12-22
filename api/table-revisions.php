<?php
/**
 * api/table-revisions.php — one counter per table, raised after every write to it.
 *
 * The browser keeps the tables it downloaded and has to notice when one of them changed on the
 * server. The WebSocket notice (api/ws-notify.php) is sent by some endpoints only and can get
 * lost, so the browser also compares these counters (preload.php and heartbeat.php send them)
 * and reloads a table whose counter moved.
 *
 * No writer has to remember anything: getDB() hands out a RevisionPDO, which looks at every
 * statement that runs through it. An INSERT, UPDATE, DELETE or REPLACE that changed rows marks
 * its table, and the marked tables get `revision + 1` in _table_revisions
 *   - right after the write, when no transaction is open (at most once a second per request),
 *   - after commit(),
 *   - at the end of the request.
 * Always AFTER the rows are committed, never before: a browser that reads the new counter must
 * find the new rows with it. The other order only costs it one reload too many.
 *
 * The counters are written on a connection of their own. That keeps lastInsertId() of the
 * connection the app works on untouched, and no counter row stays locked inside a transaction.
 *
 * Not counted: tables whose name starts with "_" (logs, bookkeeping), and statements that carry
 * RevisionPDO::NO_BUMP. The latter is for presence (Benutzer.LastSeen is written by every
 * heartbeat) and similar writes no screen depends on.
 */

class RevisionPDO extends PDO {
    /** Put this into a statement that must not raise the counter of its table. */
    public const NO_BUMP = '/* no-revision */';

    private const FLUSH_INTERVAL = 1.0;   // seconds between two flushes outside a transaction
    private const MAX_FAILURES = 3;       // failed flushes after which a request stops trying

    /** @var list<RevisionPDO> every connection of this request, for flushAll() */
    private static array $open = [];

    /** @var array<string,int> table => rows changed since the last flush */
    private array $pending = [];
    /** @var array<string,list<array{revision:int,rows:int}>> counters this request has raised */
    private array $raised = [];
    private float $lastFlush = 0.0;
    private bool $off = false;
    private int $failures = 0;
    private ?PDO $counterDb = null;
    /** @var callable():PDO */
    private $connect;

    public function __construct(string $dsn, ?string $user, ?string $pass, array $options) {
        parent::__construct($dsn, $user, $pass, $options);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS, [RevisionStatement::class, [$this]]);
        $this->connect = static fn(): PDO => new PDO($dsn, $user, $pass, $options);
        register_shutdown_function([$this, 'flushRevisions']);
        self::$open[] = $this;
    }

    /**
     * Counts what the request has written so far, on every connection. For the moment before
     * others are told about a change (api/ws-notify.php) or before slow work that is not a
     * write: a browser that reloads on the notice must find the counter already raised.
     */
    public static function flushAll(): void {
        foreach (self::$open as $pdo) $pdo->flushRevisions();
    }

    public function exec(string $statement): int|false {
        $rows = parent::exec($statement);
        if ($rows !== false) $this->noteWrite($statement, $rows);
        return $rows;
    }

    public function query(string $query, ?int $fetchMode = null, mixed ...$fetchModeArgs): PDOStatement|false {
        $stmt = $fetchMode === null ? parent::query($query) : parent::query($query, $fetchMode, ...$fetchModeArgs);
        if ($stmt !== false && self::writtenTable($query) !== null) $this->noteWrite($query, $stmt->rowCount());
        return $stmt;
    }

    public function commit(): bool {
        $ok = parent::commit();
        if ($ok) $this->flushRevisions();
        return $ok;
    }

    /** Called for every statement that ran (RevisionStatement::execute, exec, query). */
    public function noteWrite(string $sql, int $rows): void {
        if ($rows < 1 || $this->off) return;
        $table = self::writtenTable($sql);
        if ($table === null) return;
        $this->pending[$table] = ($this->pending[$table] ?? 0) + $rows;
        if (microtime(true) - $this->lastFlush >= self::FLUSH_INTERVAL) $this->flushRevisions();
    }

    /**
     * Raises the counter of every table written since the last call. Does nothing while a
     * transaction is open: those rows are not committed yet.
     */
    public function flushRevisions(): void {
        if ($this->off || !$this->pending) return;
        try {
            if ($this->inTransaction()) return;
            $this->lastFlush = microtime(true);
            $this->counterDb ??= ($this->connect)();
            $up = $this->counterDb->prepare(
                'INSERT INTO _table_revisions (table_name, revision) VALUES (?, LAST_INSERT_ID(1))
                 ON DUPLICATE KEY UPDATE revision = LAST_INSERT_ID(revision + 1)'
            );
            ksort($this->pending);
            // A table leaves the list only once its counter is raised: what fails stays for the next try
            foreach ($this->pending as $table => $rows) {
                $up->execute([$table]);
                $this->raised[$table][] = ['revision' => (int)$this->counterDb->lastInsertId(), 'rows' => $rows];
                unset($this->pending[$table]);
            }
            $this->failures = 0;
        } catch (\Throwable $e) {
            error_log('[table-revisions] ' . $e->getMessage());
            /* The write itself went through. _table_revisions not there yet (migration pending):
               nothing to count in this request, the browser has the WebSocket notice. Anything
               else (no connection free, a lock that timed out) can pass: the tables stay marked
               and the next flush, at the latest the one at the end of the request, tries again
               on a fresh connection. */
            $this->counterDb = null;
            if (self::tableMissing($e) || ++$this->failures >= self::MAX_FAILURES) {
                $this->off = true;
                $this->pending = [];
            }
        }
    }

    /** MariaDB error 1146 / SQLSTATE 42S02: the table does not exist. */
    private static function tableMissing(\Throwable $e): bool {
        return $e instanceof PDOException && (($e->errorInfo[1] ?? null) === 1146 || $e->getCode() === '42S02');
    }

    /**
     * The counter value this request produced for $table, if it raised that counter exactly once
     * and for exactly $rows changed rows ($orFewer: at most). Then the value stands for these rows and nothing else:
     * whoever was at value - 1 and takes over these rows is up to date. Otherwise null.
     */
    public function ownRevision(string $table, int $rows, bool $orFewer = false): ?int {
        $this->flushRevisions();
        $raised = $this->raised[$table] ?? [];
        if (count($raised) !== 1) return null;
        $changed = $raised[0]['rows'];
        if ($changed !== $rows && !($orFewer && $changed < $rows)) return null;
        return $raised[0]['revision'];
    }

    /**
     * The table a writing statement targets, in the spelling of the statement. null for
     * everything that does not count: reads, DDL, "_" tables, statements with NO_BUMP.
     */
    public static function writtenTable(string $sql): ?string {
        static $seen = [];
        if (array_key_exists($sql, $seen)) return $seen[$sql];
        $name = '`?([^\s`(,;]+)`?';
        $table = null;
        if (preg_match('/^[\s(]*(INSERT|REPLACE|UPDATE|DELETE)\b/i', $sql, $m) && !str_contains($sql, self::NO_BUMP)) {
            $found = match (strtoupper($m[1])) {
                'INSERT', 'REPLACE' => preg_match('/\bINTO\s+' . $name . '/i', $sql, $t),
                'UPDATE'            => preg_match('/^[\s(]*UPDATE\s+(?:(?:LOW_PRIORITY|IGNORE)\s+)*' . $name . '/i', $sql, $t),
                'DELETE'            => preg_match('/\bFROM\s+' . $name . '/i', $sql, $t),
            };
            if ($found && $t[1][0] !== '_') $table = $t[1];
        }
        if (count($seen) > 500) $seen = [];
        return $seen[$sql] = $table;
    }
}

/** Statement of a RevisionPDO: reports what it ran. */
class RevisionStatement extends PDOStatement {
    protected function __construct(private RevisionPDO $pdo) {}

    public function execute(?array $params = null): bool {
        $ok = parent::execute($params);
        if ($ok && RevisionPDO::writtenTable($this->queryString) !== null) {
            $this->pdo->noteWrite($this->queryString, $this->rowCount());
        }
        return $ok;
    }
}

/**
 * All counters, table name in lower case => value (a table never written has no entry).
 * null when they cannot be read (migration pending, database trouble): the browser then leaves
 * its tables alone, instead of taking "no counters" for "everything changed".
 */
function tableRevisions(PDO $pdo): ?array {
    try {
        $out = [];
        foreach ($pdo->query('SELECT table_name, revision FROM _table_revisions') as $row) {
            $out[strtolower($row['table_name'])] = (int)$row['revision'];
        }
        return $out;
    } catch (\Throwable $e) {
        return null;
    }
}

/** The counter of one table (0 = never written since the counters exist), null when it cannot be read. */
function tableRevision(PDO $pdo, string $table): ?int {
    try {
        $st = $pdo->prepare('SELECT revision FROM _table_revisions WHERE table_name = ?');
        $st->execute([$table]);
        return (int)$st->fetchColumn();
    } catch (\Throwable $e) {
        return null;
    }
}
