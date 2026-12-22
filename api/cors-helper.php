<?php
/**
 * api/cors-helper.php — zentrale CORS-Logik.
 *
 * Wichtig: Bei fehlender / unbekannter Origin werden KEINE CORS-Header gesetzt.
 * Same-Origin-Requests brauchen keine — und Cross-Origin-Requests mit credentials
 * werden vom Browser blockiert, solange kein Access-Control-Allow-Origin kommt.
 * Damit schließen wir den alten Fallback, der auf eine fixe Default-Origin
 * setzte und in Kombination mit Allow-Credentials ein Risiko war.
 */

if (!function_exists('applyCors')) {

    function churchAllowedOrigins(): array {
        // Die eigene Adresse (church_identity()['url']); die Origins der alten Installation
        // (the old host, siimarchive.com, an old admin host) sind seit
        // 18.10.2026 draußen — fremde Origins mit Credentials braucht niemand mehr.
        require_once __DIR__ . '/env-loader.php';
        $base = [];
        $own = function_exists('church_identity') ? rtrim((string)(church_identity()['url'] ?? ''), '/') : '';
        if ($own !== '') $base[] = $own;
        // Zusätzliche Origins aus der Config (kommagetrennt) — z.B. Test-/Staging-Domain.
        $extra = trim($_ENV['CHURCH_EXTRA_ORIGINS'] ?? '');
        if ($extra !== '') {
            foreach (explode(',', $extra) as $o) {
                $o = trim($o);
                if ($o !== '') $base[] = $o;
            }
        }
        return array_values(array_unique($base));
    }

    /**
     * Setzt die CORS-Header, wenn die Request-Origin whitelisted ist.
     *
     * @param string $methods z.B. "GET, POST, OPTIONS"
     * @param string $headers z.B. "Content-Type, X-CSRF-Token"
     * @param array|null $extraOrigins zusätzlich erlaubte Origins für diesen Endpoint
     * @return bool true wenn Origin erlaubt (oder leer → same-origin), false wenn ein fremder Origin abgelehnt wurde
     */
    function applyCors(string $methods, string $headers = 'Content-Type', ?array $extraOrigins = null): bool {
        $allowed = churchAllowedOrigins();
        if ($extraOrigins) $allowed = array_unique(array_merge($allowed, $extraOrigins));

        $origin = $_SERVER['HTTP_ORIGIN'] ?? '';

        if ($origin === '') {
            // Same-Origin-Request (kein Origin-Header) → keine CORS-Header nötig
            header("Access-Control-Allow-Methods: $methods");
            header("Access-Control-Allow-Headers: $headers");
            return true;
        }

        if (in_array($origin, $allowed, true)) {
            header("Access-Control-Allow-Origin: $origin");
            header("Vary: Origin");
            header('Access-Control-Allow-Credentials: true');
            header("Access-Control-Allow-Methods: $methods");
            header("Access-Control-Allow-Headers: $headers");
            return true;
        }

        // Fremder Origin → keine CORS-Header. Für Preflight OPTIONS hart blocken.
        if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
            http_response_code(403);
            header('Content-Type: application/json');
            echo json_encode(['error' => 'Origin not allowed']);
            exit;
        }
        return false;
    }

    /**
     * Beendet einen Preflight-Request sauber mit 200.
     */
    function handlePreflight(): void {
        if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
            http_response_code(200);
            exit;
        }
    }
}
