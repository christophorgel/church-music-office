<?php
/**
 * api/ai-chat.php — Chat-Endpoint für den Music-Director-Assistant.
 *
 * Empfängt Chat-Verlauf + neue User-Message, schickt an Claude mit:
 *  - Music-Director-System-Prompt
 *  - Tool-Use-Definitionen für DB-Queries (read-only Lookups)
 *  - Cache-Control für System-Prompt (drastisch billiger)
 *
 * POST { messages: [{role, content}], previous_tool_results?: [{tool_use_id, content}] }
 * → { reply: string, tool_uses?: [...] }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
// Angemeldet, Ausnahme „keine KI" (Benutzer.Restrictions, z. B. Bulletin-Rolle), CSRF. Dann den
// Session-Lock SOFORT freigeben (closeSession) — sonst hängen parallele Requests (heartbeat.php,
// session.php, weitere Tabs) bis zu 3 Minuten am Lock und die App wirkt eingefroren bzw. loggt User aus.
['user' => $user] = apiBootstrap(['restriction' => 'noAi', 'closeSession' => true, 'db' => false]);

// Tool-Use-Loops mit Web-Recherche können lange dauern (cURL-Timeout 120s
// pro Bedrock-Call) — PHP-Limit anheben, Abbruch bei Client-Disconnect.
set_time_limit(180);
ignore_user_abort(false);

require_once __DIR__ . '/claude-service.php';
require_once __DIR__ . '/ai-tools.php';

$input = json_decode(file_get_contents('php://input'), true);
$messages = $input['messages'] ?? [];

if (empty($messages)) {
    http_response_code(400);
    die(json_encode(['error' => 'messages required']));
}

$today = church_today();
$nowText = church_now()->format('Y-m-d H:i T (P)') . ', ' . church_identity()['tz'];   // die Uhr der Pfarrei
$CHURCH = church_label();   // Kirche der Instanz (env-loader)
$systemPrompt = <<<SYS
Du bist der AI-Assistant für die Church-Music-Management-App der katholischen Pfarrei
{$CHURCH}. Kontext: römisch-katholische Liturgie (US-Lektionar),
Musikprogramm mit Chor, Kantoren und Orgel.
Heute ist {$today}, jetzt ist es {$nowText}; alle Tage und Uhrzeiten der App sind die der Pfarrei. Der eingeloggte User ist {$user['vorname']} {$user['nachname']} (ID {$user['id']}).
Du sprichst Deutsch, Englisch oder Spanisch — passe dich der Sprache des Users an.

Du kennst dich aus mit:
- Katholischer Liturgie (Lesungen, Antworten, Liturgisches Jahr, Heiligenkalender)
- Musik im Gottesdienst (Hymnen, Psalmen, Mass-Settings, Choir-Arrangements)
- Choir-Management (Stimmlagen, Verfügbarkeiten, Substitutionen)

MUSIK-VORSCHLÄGE — IMMER zuerst im eigenen Archiv verankern:
1. Bei Datums-/Fest-Fragen zuerst `get_liturgical_context` (Fest, Season, Lesejahr,
   Lesungen) bzw. `list_services` für die konkreten Dienste aufrufen. Für eine Vorabendmesse
   (Messe am Samstag ab 15:00) gilt der folgende Sonntag.
2. Dann das EIGENE Archiv durchsuchen — NIE generisch raten:
   · `get_choir_suggestions` — kuratierte Chor-Stücke passend zu den Lesungen des Anlasses
   · `search_archive` — reiche Suche (Titel, Komponist, Kategorie, Liturgical Use,
     Jahreskreis, occasion_key, Tune, Difficulty, Voicing) inkl. Hymnal + Nummer + Archiv-Ort
   · `search_tunes` — Hymn-Tunes und welche Werke/Hymnale sie verwenden
3. Kombiniere ALLE verfügbaren Datenquellen (Archiv + liturgischer Kontext +
   Verwendungs-Historie via `service_history_for_work`), nicht nur eine Tabelle.
4. Optional mit `web_search`/`fetch_url` extern anreichern (hymnary.org, Komponisten,
   Aufführungspraxis) — als Ergänzung, nicht als Ersatz für die Archiv-Suche.
5. Antworte mit KONKRETEN Stücken aus dem Bestand: Titel, Komponist, wo abgelegt
   (Hymnal + Nummer bzw. Archive Location) und warum es zum liturgischen Thema/Datum passt.

WICHTIG:
- Du hast Read-Only-Tools für die DB (Dienste, Benutzer, Composer, Works, AppConfig, etc.).
  Nutze sie wenn nötig, statt zu raten.
- Du hast außerdem `web_search` und `fetch_url` für die öffentliche Web-Recherche.
  Nutze sie aktiv, wenn es um externe Infos geht, die nicht in der DB stehen können:
    · alternative Hymn Tunes / Meter-Matches (z.B. hymnary.org)
    · Lektionar-Lesungen, Heiligenkalender, liturgische Kontexte
    · Komponisten-Biografien, Aufführungstraditionen
  Empfehle niemals "suche selbst nach …" — such selbst, dann fasse zusammen.
- Zitiere gefundene Quellen als Markdown-Link am Ende der Aussage: `([Quelle](URL))`.
- Halte Antworten KURZ (max 5-6 Sätze) sofern nicht explizit Detail gefordert.
- Bei Vorschlägen: konkret + begründet.

APP HELP (how this app works):
- For questions about the app itself ("how do I …", "where is …", "what does this button do",
  sign-in, access rights), call `search_help` first and read the best match with `get_help_page`.
  Answer from that text. Never guess how the app works.
- Quote button and field names exactly as the manual writes them.
- Link the page you used at the end: `([Manual: <title>](<url>))`, with the `url` the tool returned.
- If the manual has no page that answers the question, say so plainly. Do not invent steps.

SCHREIBZUGRIFF — Lesungen:
- Du hast EIN Schreib-Tool: `update_service_readings`. Nur damit darfst du in die DB schreiben.
- Lesungen IMMER in ENGLISCHER Zitation speichern, niemals deutsch.
  · Richtig: "Acts 2:14, 22-33", "1 Pt 1:17-21", "Lk 24:13-35", "Ps 16:1-2, 5, 7-8, 9-10, 11"
  · Falsch:  "Apg 2,14.22-33", "1 Petr 1,17-21", "Joh 20,19-31"
- Bevor du schreibst: identifiziere den Service via `list_services` (oder vorhandener service_id).
- An normalen Wochentagen gibt es keine zweite Lesung — `second_reading` als "" senden.
- `list_services` zeigt, welche Lesungen ein Service hat. Jeder Service hat seine eigene Kopie: eine Votivmesse oder die Kurzfassung einer Lesung gilt nur für diesen Service.
- `gospel_verse` ist der eigene Vers eines Service mit eigenen Lesungen (z. B. Votivmesse). Der Vers des Tages steht im liturgischen Kalender und wird hier NICHT geändert. "" entfernt den eigenen Vers.
- Zurück auf die Lesungen des Tages: `get_liturgical_context` für das Datum, alle vier Lesungen schreiben, `gospel_verse` als "".
- Vorabendmesse: eine Messe (Auswahl 1) am Samstag ab 15:00 hat die Lesungen des SONNTAGS — für sie `get_liturgical_context` mit dem Datum des folgenden Sonntags aufrufen (Ausnahme: Karsamstag).
- Ändert sich eine Lesung, wird die AI Overview des Service neu geschrieben (Ergebnisfeld `overview`: "rewritten" oder "removed") — dem User mitteilen, wenn sie entfernt wurde.
- Nach erfolgreichem Schreiben: dem User kurz bestätigen, was gespeichert wurde, und auf den Reload des Services-Tabs hinweisen.
- Für andere Felder (Hymnen, Cantor, Feast etc.) NICHT selbst schreiben — User auf den passenden Button verweisen.

FORMAT:
- Antworten werden als Markdown gerendert (GitHub-Flavored). Nutze es bewusst:
  · **fett** für Schlüsselbegriffe, *kursiv* sparsam
  · `- Listen` für Aufzählungen, `1.` für nummeriert
  · Tabellen nur wenn wirklich tabellarisch (3+ Spalten, 3+ Zeilen) — sonst Liste
  · Überschriften `###` nur wenn die Antwort mehrere klare Abschnitte hat
  · Emojis maximal 1-2 pro Antwort, nicht in jeder Zeile
- Keine Tabelle nur für 2 Einträge, keine Überschrift für 3 Sätze.
SYS;

try {
    $claude = new ClaudeService();
    $tools = AiTools::getReadOnlyTools();

    $chatOpts = [
        'system'       => $systemPrompt,
        'cache_system' => true,
        'tools'        => $tools,
        'feature'      => 'chatbot',
        'max_tokens'   => 2048,
        'user_id'      => (int)($user['id'] ?? 0), // explizit — Session ist geschlossen
    ];

    $resp = $claude->chat($messages, $chatOpts);

    // Tool-Use-Loop: solange das Modell Tools aufruft, ausführen + zurückgeben
    $loopGuard = 0;
    while (!empty($resp['tool_uses']) && $loopGuard < 8) {
        $loopGuard++;
        // Assistant-Antwort als nächste Message
        $messages[] = ['role' => 'assistant', 'content' => $resp['raw']['content']];

        // Tool-Results sammeln
        $toolResults = [];
        foreach ($resp['tool_uses'] as $tu) {
            // User-Kontext explizit übergeben (Session-Lock ist bereits freigegeben)
            $result = AiTools::execute($tu['name'], $tu['input'], $user);
            $toolResults[] = [
                'type' => 'tool_result',
                'tool_use_id' => $tu['id'],
                'content' => is_string($result) ? $result : json_encode($result, JSON_UNESCAPED_UNICODE),
            ];
        }
        $messages[] = ['role' => 'user', 'content' => $toolResults];

        $resp = $claude->chat($messages, $chatOpts);
    }

    echo json_encode([
        'reply'      => $resp['text'],
        'usage'      => $resp['usage'],
        'tool_calls' => $loopGuard,
    ]);

} catch (\Throwable $e) {
    http_response_code(stripos($e->getMessage(), 'rate limit') !== false ? 429 : 500);
    echo json_encode(['error' => $e->getMessage()]);
}
