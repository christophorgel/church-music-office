<?php
/**
 * api/ai-settings.php — Anthropic-API-Key der Instanz verwalten (Settings → General → AI).
 * Nur Admins. Der Key wird nie zurückgegeben, nur maskiert („sk-ant-…WXYZ").
 *
 * GET                          → { provider, source, masked, saved_at, saved_by, bedrock_available }
 * POST { action: 'save', key } → Key bei Anthropic prüfen, dann speichern → Status wie GET
 * POST { action: 'test' }      → gespeicherten Key erneut prüfen → { ok, error? }
 * POST { action: 'remove' }    → Settings-Key löschen → Status wie GET
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'AUTH_REQUIRED']));
}
if (empty($_SESSION['user']['permissions']['Admin'])) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin only', 'code' => 'ADMIN_ONLY']));
}
require_once __DIR__ . '/ai-credentials.php';

$status = static function (): array {
    $stored = ai_stored_key();
    return [
        'provider'          => ai_provider(),
        'source'            => $stored ? 'settings' : null,
        'masked'            => $stored ? ai_mask_key((string)$stored['key']) : '',
        'saved_at'          => $stored['saved_at'] ?? null,
        'saved_by'          => $stored['saved_by'] ?? null,
        'bedrock_available' => ai_bedrock_configured(),
    ];
};

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    echo json_encode($status());
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);

$input  = json_decode(file_get_contents('php://input'), true) ?: [];
$action = (string)($input['action'] ?? '');

try {
    if ($action === 'save') {
        $key = trim((string)($input['key'] ?? ''));
        if (!preg_match('/^sk-ant-[A-Za-z0-9_\-]{20,}$/', $key)) {
            http_response_code(400);
            die(json_encode(['error' => 'This does not look like an Anthropic API key (it should start with "sk-ant-").', 'code' => 'KEY_FORMAT']));
        }
        $test = ai_test_anthropic_key($key);
        if (!$test['ok']) {
            http_response_code(422);
            die(json_encode([
                'error' => $test['status'] === 401 ? 'Anthropic rejected this key. Please check it and try again.' : $test['error'],
                'code'  => 'KEY_REJECTED',
            ]));
        }
        $u = $_SESSION['user'];
        $who = trim(($u['vorname'] ?? '') . ' ' . ($u['nachname'] ?? '')) ?: (string)($u['email'] ?? ('user ' . ($u['id'] ?? '?')));
        ai_save_key($key, $who);
        echo json_encode($status());
        exit;
    }
    if ($action === 'test') {
        $key = ai_anthropic_key();
        if ($key === '') { http_response_code(400); die(json_encode(['error' => 'No Anthropic key is set.', 'code' => 'NO_KEY'])); }
        $test = ai_test_anthropic_key($key);
        echo json_encode(['ok' => $test['ok'], 'error' => $test['ok'] ? null : $test['error']]);
        exit;
    }
    if ($action === 'remove') {
        ai_remove_key();
        echo json_encode($status());
        exit;
    }
    http_response_code(400);
    echo json_encode(['error' => 'Unknown action']);
} catch (Throwable $e) {
    error_log('[ai-settings] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
