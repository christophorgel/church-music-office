<?php
/**
 * api/tenant-context.php — Mandanten-Kontext (Phase-0-Stub, No-Op).
 *
 * ZWECK: EINE Stelle, an der „welcher Tenant + dessen Konfiguration" bestimmt wird.
 * Aktuell gibt es genau EINEN Tenant (die heutige Instanz aus .secrets/.env) —
 * resolve() liefert immer 'default', das Verhalten ist unverändert. Wenn später
 * Multi-Tenant scharfgeschaltet wird, ändert sich NUR dieser Resolver (Subdomain/
 * Token → Tenant), nicht die ~90 Aufrufer.
 *
 * Siehe docs/SAAS-PHASE-0-PLAN.md (WS-0.3).
 */

require_once __DIR__ . '/env-loader.php';

final class TenantContext {
    private static ?TenantContext $current = null;

    public string $id;
    public string $dbHost;
    public string $dbName;
    public string $dbUser;
    public string $secretsDir;
    public string $uploadsDir;
    public string $scoresDir;

    private function __construct(string $id) {
        $this->id         = $id;
        $this->dbHost     = $_ENV['DB_HOST'] ?? 'localhost';
        $this->dbName     = $_ENV['DB_NAME'] ?? '';
        $this->dbUser     = $_ENV['DB_USER'] ?? '';
        $this->secretsDir = defined('APP_SECRETS_DIR') ? APP_SECRETS_DIR : '';
        $this->uploadsDir = function_exists('church_uploads_dir') ? church_uploads_dir() : '';
        $this->scoresDir  = function_exists('church_scores_dir')  ? church_scores_dir()  : '';
    }

    /**
     * Bestimmt den Tenant für den aktuellen Request. STUB: immer 'default'.
     * Später: Subdomain (Web) bzw. Tenant-Claim aus Bearer-Token/Session (App).
     */
    public static function resolve(): string {
        return 'default';
    }

    /** Singleton für diesen Request. */
    public static function current(): TenantContext {
        if (self::$current === null) {
            self::$current = new self(self::resolve());
        }
        return self::$current;
    }

    /** Ein tenant-spezifisches Credential (BYO-Modell). STUB: aus der globalen Env. */
    public function credential(string $kind): string {
        static $map = [
            'anthropic_key' => 'ANTHROPIC_API_KEY',
            'gdrive_folder' => 'GDRIVE_FOLDER_ID',
            'gmail_from'    => 'GMAIL_FROM',
            'ws_secret'     => 'CHURCH_WS_SECRET',
        ];
        $env = $map[$kind] ?? null;
        return $env ? (string)($_ENV[$env] ?? '') : '';
    }
}
