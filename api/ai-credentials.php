<?php
/**
 * api/ai-credentials.php — Woher die KI ihren Zugang bekommt.
 *
 * Reihenfolge:
 *   1. Anthropic-API-Key aus Settings → General → „AI (Claude)" (Datei im Secrets-Ordner
 *      der Instanz, nie in der DB und nie im Browser)
 *   2. AWS Bedrock (CHURCH_AI_AWS_* aus der .env) — bisheriger Weg
 * Ist ein Anthropic-Key da, wird Bedrock nicht mehr benutzt. Die Pfarrei zahlt dann
 * über ihr eigenes Anthropic-Konto.
 * ANTHROPIC_API_KEY aus der .env wird bewusst NICHT gelesen: in beiden .env steht ein alter,
 * nie benutzter Key ohne Guthaben — er würde Bedrock sonst still ablösen und die KI lahmlegen.
 */

require_once __DIR__ . '/env-loader.php';

/** Beschreibbarer Secrets-Ordner DIESER Instanz (env-loader.php church_instance_secrets_dir). */
function ai_instance_secrets_dir(): string {
    return church_instance_secrets_dir();
}

function ai_key_file(): string {
    return ai_instance_secrets_dir() . '/anthropic-api-key.json';
}

/** Gespeicherter Key aus den Settings: ['key', 'saved_at', 'saved_by'] oder null. */
function ai_stored_key(): ?array {
    $f = ai_key_file();
    if (!is_readable($f)) return null;
    $d = json_decode((string)file_get_contents($f), true);
    return (is_array($d) && !empty($d['key'])) ? $d : null;
}

function ai_save_key(string $key, string $savedBy): void {
    $dir = ai_instance_secrets_dir();
    if (!is_dir($dir) || !is_writable($dir)) {
        throw new RuntimeException('Secrets folder of this instance is not writable');
    }
    $f = ai_key_file();
    $tmp = $f . '.tmp';
    $json = json_encode(['key' => $key, 'saved_at' => date('c'), 'saved_by' => $savedBy], JSON_UNESCAPED_SLASHES);   // parish-time-ok: an ISO moment with its offset
    $old = umask(0077);
    try {
        if (file_put_contents($tmp, $json, LOCK_EX) === false) throw new RuntimeException('Could not write key file');
    } finally {
        umask($old);
    }
    chmod($tmp, 0600);
    if (!rename($tmp, $f)) { @unlink($tmp); throw new RuntimeException('Could not write key file'); }
}

function ai_remove_key(): void {
    $f = ai_key_file();
    if (is_file($f) && !unlink($f)) throw new RuntimeException('Could not remove key file');
}

/** Anthropic-Key aus den Settings oder ''. */
function ai_anthropic_key(): string {
    $stored = ai_stored_key();
    return $stored ? (string)$stored['key'] : '';
}

function ai_bedrock_configured(): bool {
    return ($_ENV['CHURCH_AI_AWS_ACCESS_KEY'] ?? '') !== '' && ($_ENV['CHURCH_AI_AWS_SECRET_KEY'] ?? '') !== '';
}

/** 'anthropic' | 'bedrock' | 'none' */
function ai_provider(): string {
    if (ai_anthropic_key() !== '') return 'anthropic';
    if (ai_bedrock_configured()) return 'bedrock';
    return 'none';
}

/** „sk-ant-…WXYZ" — nie mehr als die letzten 4 Zeichen zeigen. */
function ai_mask_key(string $key): string {
    return $key === '' ? '' : 'sk-ant-…' . substr($key, -4);
}

/**
 * Key bei Anthropic prüfen (GET /v1/models — kostet keine Tokens).
 * → ['ok' => bool, 'status' => int, 'error' => ?string]
 */
function ai_test_anthropic_key(string $key): array {
    $ch = curl_init('https://api.anthropic.com/v1/models?limit=1');
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER     => ['x-api-key: ' . $key, 'anthropic-version: 2023-06-01'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 20,
        CURLOPT_CONNECTTIMEOUT => 10,
    ]);
    $resp = curl_exec($ch);
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    if ($err) return ['ok' => false, 'status' => 0, 'error' => "Could not reach Anthropic: $err"];
    if ($http >= 200 && $http < 300) return ['ok' => true, 'status' => $http, 'error' => null];
    $msg = json_decode((string)$resp, true)['error']['message'] ?? "HTTP $http";
    return ['ok' => false, 'status' => $http, 'error' => $msg];
}
