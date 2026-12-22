<?php
/**
 * /api/config-helper.php
 * PHP Configuration Helper - Reads from AppConfig table
 *
 * Usage:
 *   require_once 'config-helper.php';
 *   $config = AppConfig::instance();
 *   $value = $config->get('church_name', '');
 *   $bool = $config->getBool('pdf_include_acclamations');
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sql-client.php';

class AppConfig {
    private $client;
    private $cache = [];
    private $loaded = false;

    private static ?AppConfig $instance = null;

    public function __construct($client = null) {
        $this->client = $client ?? new SqlClient(getDB());
    }

    /**
     * Singleton pro Request — so fällt nur EIN AppConfig-DB-Roundtrip
     * pro HTTP-Request an, auch wenn 5 verschiedene Helper Werte wollen.
     * Ohne Argument baut die Instanz ihren SqlClient selbst.
     */
    public static function instance($client = null): AppConfig {
        if (self::$instance === null) {
            self::$instance = new self($client);
        }
        return self::$instance;
    }

    /**
     * Forciert Neuladen — z.B. wenn ein Endpoint gerade einen Wert geschrieben hat
     * und ihn im selben Request wieder lesen will. Normal nicht nötig.
     */
    public function invalidate(): void {
        $this->cache = [];
        $this->loaded = false;
    }

    /**
     * Load all config values from AppConfig table
     */
    public function load() {
        if ($this->loaded) return;

        try {
            $records = $this->client->getAllRecords('AppConfig');

            foreach ($records as $record) {
                $fields = $record['fields'] ?? $record;
                $key = $fields['Key'] ?? null;

                if ($key) {
                    $this->cache[$key] = [
                        'value' => $fields['Value'] ?? '',
                        'type' => $fields['Type'] ?? 'text',
                        'id' => $record['id'] ?? $fields['AppConfigID'] ?? null
                    ];
                }
            }

            $this->loaded = true;
        } catch (Exception $e) {
            error_log("[AppConfig] Failed to load: " . $e->getMessage());
            $this->loaded = true; // Mark as loaded to prevent repeated attempts
        }
    }

    /**
     * Get a config value as string
     *
     * @param string $key Config key
     * @param string $default Default value
     * @return string
     */
    public function get($key, $default = '') {
        $this->load();

        if (isset($this->cache[$key]) && $this->cache[$key]['value'] !== '') {
            return $this->cache[$key]['value'];
        }

        return $default;
    }

    /**
     * Get a config value as boolean
     *
     * @param string $key Config key
     * @param bool $default Default value
     * @return bool
     */
    public function getBool($key, $default = false) {
        $value = $this->get($key, $default ? 'true' : 'false');
        return $value === 'true' || $value === '1' || $value === true;
    }

    /**
     * Get a config value as integer
     *
     * @param string $key Config key
     * @param int $default Default value
     * @return int
     */
    public function getInt($key, $default = 0) {
        $value = $this->get($key, (string)$default);
        return intval($value);
    }

    /**
     * Check if a config key exists
     *
     * @param string $key Config key
     * @return bool
     */
    public function has($key) {
        $this->load();
        return isset($this->cache[$key]);
    }

    /**
     * Get all config values
     *
     * @return array
     */
    public function getAll() {
        $this->load();
        return $this->cache;
    }
}
