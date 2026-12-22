<?php
/**
 * api/claude-service.php — Zentraler Wrapper für Claude (Anthropic-API oder AWS Bedrock).
 *
 * Wird von allen AI-Features genutzt (Repertoire-Vorschläge, Sheet-Music-Analyzer,
 * Natural-Language-Search, Music-Director-Chatbot, Voice-Memo, Insights, ...).
 *
 * Features:
 *   - Auth: Anthropic-API-Key aus Settings → General, sonst
 *     Bedrock (CHURCH_AI_AWS_* aus .secrets/.env) — siehe ai-credentials.php
 *   - Modell-Defaults (Sonnet 4.6 / Haiku 4.5)
 *   - Tool-Use Support (für Chatbot mit DB-Access)
 *   - Vision-Support (für Sheet-Music-Analyzer)
 *   - Prompt-Caching (cache_control: ephemeral) — drastisch billiger bei Folge-Requests
 *   - Rate-Limit pro User (max 60 calls/Stunde)
 *   - Response-Logging in `_ai_log` für Debugging + Cost-Tracking
 *
 * Usage:
 *   require_once __DIR__ . '/claude-service.php';
 *   $svc = new ClaudeService();
 *   $resp = $svc->chat([
 *     ['role' => 'user', 'content' => 'Hallo']
 *   ], ['system' => 'You are a helpful assistant', 'feature' => 'chatbot']);
 *   echo $resp['text'];
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/aws-sig-v4.php';
require_once __DIR__ . '/ai-credentials.php';

class ClaudeService {
    const MODEL_DEFAULT = 'claude-sonnet-4-6';
    const MODEL_FAST    = 'claude-haiku-4-5-20251001';
    const MODEL_VISION  = 'claude-sonnet-4-6';

    // Bedrock Inference Profile IDs (EU Region) — siehe /admin/email-assistant/ai_client.py
    const BEDROCK_MODELS = [
        'claude-haiku-4-5-20251001' => 'eu.anthropic.claude-haiku-4-5-20251001-v1:0',
        'claude-sonnet-4-6'         => 'eu.anthropic.claude-sonnet-4-6',
    ];

    private ?AwsSigV4 $awsSigner = null;
    private string $anthropicKey = '';
    private int $httpTimeout = 120;   // cURL-Timeout (s); via opts['http_timeout'] erhöhbar (z. B. PDF-Import)

    public function __construct(?array $opts = null) {
        // Eigener Anthropic-Key der Pfarrei hat Vorrang; Bedrock nur, wenn keiner hinterlegt ist.
        $this->anthropicKey = ai_anthropic_key();
        if ($this->anthropicKey === '') {
            if (!ai_bedrock_configured()) {
                throw new Exception('AI is not set up. An admin can add an Anthropic API key under Settings → General → AI (Claude).');
            }
            $region = $_ENV['CHURCH_AI_AWS_REGION'] ?? 'eu-central-1';
            $this->awsSigner = new AwsSigV4($_ENV['CHURCH_AI_AWS_ACCESS_KEY'], $_ENV['CHURCH_AI_AWS_SECRET_KEY'], $region, 'bedrock');
        }
        $this->ensureLogTable();
    }

    /**
     * Standard-Chat-Aufruf.
     *
     * @param array  $messages  Liste von ['role' => 'user'|'assistant', 'content' => string|array]
     * @param array  $opts      [model, system, max_tokens, temperature, tools, feature, user_id, cache_system]
     * @return array  ['text' => string, 'stop_reason' => string, 'tool_uses' => array, 'usage' => array, 'raw' => array]
     */
    public function chat(array $messages, array $opts = []): array {
        $userId = (int)($opts['user_id'] ?? $_SESSION['user']['id'] ?? 0);
        $feature = $opts['feature'] ?? 'unknown';

        $this->checkRateLimit($userId, (int)($opts['rate_limit'] ?? 60), $feature);
        $this->checkMonthlyBudget($feature);

        $payload = [
            'model'      => $opts['model']       ?? self::MODEL_DEFAULT,
            'max_tokens' => $opts['max_tokens']  ?? 2048,
            'messages'   => $messages,
        ];

        if (!empty($opts['system'])) {
            // System-Prompt mit Cache-Control wenn lang/wiederverwendet
            if (!empty($opts['cache_system'])) {
                $payload['system'] = [[
                    'type' => 'text',
                    'text' => $opts['system'],
                    'cache_control' => ['type' => 'ephemeral'],
                ]];
            } else {
                $payload['system'] = $opts['system'];
            }
        }
        if (isset($opts['temperature'])) $payload['temperature'] = $opts['temperature'];
        if (!empty($opts['tools']))      $payload['tools'] = $opts['tools'];
        if (!empty($opts['tool_choice'])) $payload['tool_choice'] = $opts['tool_choice'];
        if (!empty($opts['http_timeout'])) $this->httpTimeout = max(120, (int)$opts['http_timeout']);

        $start = microtime(true);
        $response = $this->callApi($payload);
        $latencyMs = (int)((microtime(true) - $start) * 1000);

        $result = $this->parseResponse($response);

        // Logging
        $this->logCall($userId, $feature, $payload['model'], $result['usage'] ?? [], $latencyMs);

        return $result;
    }

    /**
     * Helper: einmalige Frage → reine Text-Antwort.
     */
    public function ask(string $question, array $opts = []): string {
        $messages = [['role' => 'user', 'content' => $question]];
        $resp = $this->chat($messages, $opts);
        return $resp['text'];
    }

    /**
     * Vision: Bild + Text-Frage. $imageBase64 ist die base64-encoded Image-Daten.
     * mediaType: image/png, image/jpeg, image/webp, image/gif (KEIN PDF — dafür document()).
     */
    public function vision(string $imageBase64, string $mediaType, string $prompt, array $opts = []): array {
        $messages = [[
            'role' => 'user',
            'content' => [
                ['type' => 'image', 'source' => [
                    'type' => 'base64',
                    'media_type' => $mediaType,
                    'data' => $imageBase64,
                ]],
                ['type' => 'text', 'text' => $prompt],
            ],
        ]];
        return $this->chat($messages, array_merge(['model' => self::MODEL_VISION], $opts));
    }

    /**
     * Document: PDF + Text-Frage. $pdfBase64 ist die base64-encoded PDF-Daten.
     * Nutzt den Anthropic/Bedrock "document"-Block (image-Block akzeptiert kein PDF).
     */
    public function document(string $pdfBase64, string $prompt, array $opts = []): array {
        $messages = [[
            'role' => 'user',
            'content' => [
                ['type' => 'document', 'source' => [
                    'type' => 'base64',
                    'media_type' => 'application/pdf',
                    'data' => $pdfBase64,
                ]],
                ['type' => 'text', 'text' => $prompt],
            ],
        ]];
        return $this->chat($messages, array_merge(['model' => self::MODEL_VISION], $opts));
    }

    // ─────────────── INTERN ───────────────

    private function callApi(array $payload): array {
        return $this->anthropicKey !== '' ? $this->callAnthropic($payload) : $this->callBedrock($payload);
    }

    private function callAnthropic(array $payload): array {
        $payload['model'] = $payload['model'] ?? self::MODEL_DEFAULT;
        $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        $ch = curl_init('https://api.anthropic.com/v1/messages');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => [
                'content-type: application/json',
                'accept: application/json',
                'x-api-key: ' . $this->anthropicKey,
                'anthropic-version: 2023-06-01',
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $this->httpTimeout,
            CURLOPT_CONNECTTIMEOUT => 15,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);

        if ($err) throw new Exception("Anthropic cURL error: $err");
        $decoded = json_decode($resp, true);
        if ($http < 200 || $http >= 300) {
            $msg = $decoded['error']['message'] ?? "HTTP $http";
            throw new Exception("Anthropic error ($http): $msg");
        }
        return $decoded ?? [];
    }

    private function callBedrock(array $payload): array {
        // Modell-ID auf Bedrock Inference Profile mappen
        $modelKey = $payload['model'] ?? self::MODEL_DEFAULT;
        $bedrockModel = self::BEDROCK_MODELS[$modelKey] ?? $modelKey;

        // Bedrock erwartet anthropic_version + KEIN model im Body, KEINE x-api-key
        unset($payload['model']);
        $payload = array_merge(['anthropic_version' => 'bedrock-2023-05-31'], $payload);

        $region = $_ENV['CHURCH_AI_AWS_REGION'] ?? 'eu-central-1';
        $url = "https://bedrock-runtime.{$region}.amazonaws.com/model/" . urlencode($bedrockModel) . "/invoke";

        $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $headers = $this->awsSigner->sign('POST', $url, [
            'content-type' => 'application/json',
            'accept' => 'application/json',
        ], $body);

        // Header-Array → cURL-Format
        $curlHeaders = [];
        foreach ($headers as $k => $v) $curlHeaders[] = "$k: $v";

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => $curlHeaders,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $this->httpTimeout,
            CURLOPT_CONNECTTIMEOUT => 15,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);

        if ($err) throw new Exception("Bedrock cURL error: $err");
        $decoded = json_decode($resp, true);
        if ($http < 200 || $http >= 300) {
            $msg = $decoded['message'] ?? $decoded['Message'] ?? "HTTP $http";
            throw new Exception("Bedrock error ($http): $msg");
        }
        return $decoded ?? [];
    }

    private function parseResponse(array $raw): array {
        $text = '';
        $toolUses = [];
        foreach (($raw['content'] ?? []) as $block) {
            if (($block['type'] ?? '') === 'text') {
                $text .= $block['text'];
            } elseif (($block['type'] ?? '') === 'tool_use') {
                $toolUses[] = $block;
            }
        }
        return [
            'text'        => $text,
            'stop_reason' => $raw['stop_reason'] ?? null,
            'tool_uses'   => $toolUses,
            'usage'       => $raw['usage'] ?? [],
            'raw'         => $raw,
        ];
    }

    private function ensureLogTable(): void {
        try {
            $pdo = getDB();
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS _ai_log (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    ts DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    user_id INT NULL,
                    feature VARCHAR(64) NOT NULL,
                    model VARCHAR(64) NOT NULL,
                    input_tokens INT NULL,
                    output_tokens INT NULL,
                    cache_read_tokens INT NULL,
                    cache_write_tokens INT NULL,
                    latency_ms INT NULL,
                    INDEX idx_ts (ts),
                    INDEX idx_user_feature (user_id, feature)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            ");
        } catch (\Throwable $e) { /* non-critical */ }
    }

    private function logCall(int $userId, string $feature, string $model, array $usage, int $latencyMs): void {
        try {
            $pdo = getDB();
            $stmt = $pdo->prepare(
                "INSERT INTO _ai_log (user_id, feature, model, input_tokens, output_tokens,
                                       cache_read_tokens, cache_write_tokens, latency_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            );
            $stmt->execute([
                $userId ?: null, $feature, $model,
                $usage['input_tokens']               ?? null,
                $usage['output_tokens']              ?? null,
                $usage['cache_read_input_tokens']    ?? null,
                $usage['cache_creation_input_tokens'] ?? null,
                $latencyMs,
            ]);
        } catch (\Throwable $e) { /* non-critical */ }
    }

    /**
     * Monatsbudget (AppConfig ai_monthly_budget_usd, Settings → AI) hart durchsetzen: bisher wurde es nur
     * angezeigt (Sicherheitsaudit M-9, 18.10.2026). Kosten wie in api/ai-usage.php aus _ai_log geschätzt
     * (Listenpreise je Modell, Cache 0,1× / 1,25×). Ohne Budget oder bei DB-Fehler: kein Block.
     * Einmal pro Request berechnet (static), Test-Features zählen nicht.
     */
    private function checkMonthlyBudget(string $feature = ''): void {
        static $checked = null;
        if ($checked !== null) { if ($checked !== '') throw new Exception($checked); return; }
        $checked = '';
        try {
            $pdo = getDB();
            $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'ai_monthly_budget_usd' ORDER BY id DESC LIMIT 1");
            $st->execute();
            $raw = trim((string)$st->fetchColumn());
            if ($raw === '' || !is_numeric($raw) || (float)$raw <= 0) return;
            $limit = (float)$raw;

            $monthStart = church_day_bounds_db(substr(church_today(), 0, 7) . '-01')[0];
            $st = $pdo->prepare("SELECT feature, model,
                        COALESCE(SUM(input_tokens),0) AS ti, COALESCE(SUM(output_tokens),0) AS tout,
                        COALESCE(SUM(cache_read_tokens),0) AS cr, COALESCE(SUM(cache_write_tokens),0) AS cw
                   FROM _ai_log WHERE ts >= ? GROUP BY feature, model");
            $st->execute([$monthStart]);
            $cost = 0.0;
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
                $f = (string)$r['feature'];
                if (in_array($f, ['test', 'smoketest', 'test-bedrock', 'dbg'], true) || str_ends_with($f, '-test')) continue;
                $m = preg_replace('/^(?:[a-z]{2,6}\.)?anthropic\./', '', strtolower((string)$r['model']));
                [$pin, $pout] = str_starts_with($m, 'claude-opus') ? [5.0, 25.0] : (str_starts_with($m, 'claude-haiku') ? [1.0, 5.0] : [3.0, 15.0]);
                $cost += (int)$r['ti'] / 1e6 * $pin + (int)$r['tout'] / 1e6 * $pout
                       + (int)$r['cr'] / 1e6 * $pin * 0.10 + (int)$r['cw'] / 1e6 * $pin * 1.25;
            }
            if ($cost >= $limit) {
                $checked = sprintf('AI monthly budget reached ($%.2f of $%.2f). An admin can raise it under Settings → AI.', $cost, $limit);
                throw new Exception($checked);
            }
        } catch (Exception $e) {
            if ($checked !== '' && $e->getMessage() === $checked) throw $e;
            // DB-Fehler o. ä.: kein Block
        }
    }

    private function checkRateLimit(int $userId, int $limit = 60, string $feature = ''): void {
        if (!$userId) return;
        $limit = max(1, $limit);
        $msg = "AI rate limit exceeded ($limit/h). Please retry later.";
        try {
            $pdo = getDB();
            // PRO FEATURE zählen: Bulk-Features (Archiv-Import, Liturgie etc. mit eigenem hohen
            // rate_limit) dürfen NICHT den interaktiven Chat/Assistenten (Limit 60) blockieren.
            if ($feature !== '') {
                $stmt = $pdo->prepare(
                    "SELECT COUNT(*) FROM _ai_log WHERE user_id = ? AND feature = ? AND ts > NOW() - INTERVAL 1 HOUR"
                );
                $stmt->execute([$userId, $feature]);
            } else {
                $stmt = $pdo->prepare(
                    "SELECT COUNT(*) FROM _ai_log WHERE user_id = ? AND ts > NOW() - INTERVAL 1 HOUR"
                );
                $stmt->execute([$userId]);
            }
            $count = (int)$stmt->fetchColumn();
            if ($count >= $limit) {
                throw new Exception($msg);
            }
        } catch (Exception $e) {
            if ($e->getMessage() === $msg) throw $e;
            // DB-Fehler: kein Block
        }
    }
}
