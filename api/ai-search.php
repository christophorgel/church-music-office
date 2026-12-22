<?php
/**
 * api/ai-search.php — Natural-Language-Search.
 *
 * Eingabe: User-Anfrage in natürlicher Sprache.
 * Verarbeitung: Claude bekommt einen kurzen DB-Schema-Overview + die Anfrage,
 * antwortet mit (a) einem strukturierten Such-Plan und (b) einem ausgeführten
 * Tool-Result. Wir geben die Resultate + ein kurzes Summary zurück.
 *
 * POST { query: string }
 * → { summary: string, results: [...], tool_calls: int }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle), CSRF
apiBootstrap(['restriction' => 'noAi', 'db' => false]);

require_once __DIR__ . '/claude-service.php';
require_once __DIR__ . '/ai-tools.php';

$input = json_decode(file_get_contents('php://input'), true);
$query = trim($input['query'] ?? '');
if ($query === '') {
    http_response_code(400);
    die(json_encode(['error' => 'query required']));
}

$today = church_today();
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du bist eine Such-Engine für die Church-Music-Database von {$CHURCH}. Heute: {$today}.

Tabellen: Dienste, Benutzer, Composer, Works, AppConfig, BudgetItems, Absences, LiturgicalCalendar, ServiceTypes.

Workflow:
1. Verstehe die User-Anfrage.
2. Wähle das passende Tool und führe die Suche aus.
3. Antworte mit einem KURZEN englischen Summary (1-2 Sätze) der was du gefunden hast.

Bei mehrdeutigen Anfragen: triff eine Annahme und nenne sie kurz im Summary.
SYS;

try {
    $claude = new ClaudeService();
    $tools = AiTools::getReadOnlyTools();

    $messages = [['role' => 'user', 'content' => $query]];
    $resp = $claude->chat($messages, [
        'system'       => $systemPrompt,
        'cache_system' => true,
        'tools'        => $tools,
        'tool_choice'  => ['type' => 'auto'],
        'feature'      => 'search',
        'max_tokens'   => 800,
    ]);

    // Tool-Use-Loop wie in chat
    $allResults = [];
    $loop = 0;
    while (!empty($resp['tool_uses']) && $loop < 4) {
        $loop++;
        $messages[] = ['role' => 'assistant', 'content' => $resp['raw']['content']];
        $toolResults = [];
        foreach ($resp['tool_uses'] as $tu) {
            $r = AiTools::execute($tu['name'], $tu['input']);
            $allResults[] = ['tool' => $tu['name'], 'input' => $tu['input'], 'result' => $r];
            $toolResults[] = [
                'type' => 'tool_result',
                'tool_use_id' => $tu['id'],
                'content' => json_encode($r, JSON_UNESCAPED_UNICODE),
            ];
        }
        $messages[] = ['role' => 'user', 'content' => $toolResults];
        $resp = $claude->chat($messages, [
            'system'       => $systemPrompt,
            'cache_system' => true,
            'tools'        => $tools,
            'feature'      => 'search',
            'max_tokens'   => 800,
        ]);
    }

    echo json_encode([
        'summary'    => $resp['text'],
        'results'    => $allResults,
        'tool_calls' => $loop,
    ]);

} catch (\Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => $e->getMessage()]);
}
