<?php
/**
 * api/readings-overview-lib.php
 *
 * Single Source of Truth für die KI-Readings-Übersicht (Motto + Lesungen/Psalm).
 * Genutzt von:
 *   - readings-overview-generate.php    (nach Plan-Erstellung, und aus dem Service-Modal mit force)
 *   - ai-tools.php                      (update_service_readings des Assistenten)
 */

const READINGS_OVERVIEW_SYSTEM =
      "You are a Catholic parish music director writing a brief overview of the Sunday liturgy "
    . "for the music team. You know the Roman Catholic lectionary and scripture well. Given the day's "
    . "readings as scripture citations, write a short, warm overview that helps the team grasp the day "
    . "at a glance. Cover: (1) the theme or motto of the day in a few words, and (2) what the readings "
    . "and the psalm are about and how they connect. "
    . "Roughly 90-130 words, one rich paragraph. Start with 'Theme: <few words>.' then the summary. "
    . "Refer to the readings naturally (e.g. 'In the Gospel, ...'). Warm and accessible, not academic — "
    . "written for ordinary parish volunteers. No markdown, no headings, no bullet points, no quotation "
    . "marks around the whole text. Write in English and output ONLY the overview.";

/**
 * Baut die Kontext-Zeilen für die KI aus einem (assoziativen) Readings-Array.
 * Keys: date, feast, l1, psalm, l2, gospel.
 */
function readings_overview_context(array $r): array {
    $ctx = [];
    if (!empty($r['date']))   $ctx[] = "Date: {$r['date']}";
    if (!empty($r['feast']))  $ctx[] = "Feast/Sunday: {$r['feast']}";
    if (!empty($r['l1']))     $ctx[] = "First Reading: {$r['l1']}";
    if (!empty($r['psalm']))  $ctx[] = "Responsorial Psalm: {$r['psalm']}";
    if (!empty($r['l2']))     $ctx[] = "Second Reading: {$r['l2']}";
    if (!empty($r['gospel'])) $ctx[] = "Gospel: {$r['gospel']}";
    return $ctx;
}

/**
 * Ruft Claude (Bedrock) und liefert den bereinigten Übersichts-Text (oder '' bei leer).
 */
function readings_overview_generate(ClaudeService $svc, array $ctx): string {
    if (!$ctx) return '';
    $text = $svc->ask("Write the overview for this Sunday's liturgy:\n" . implode("\n", $ctx), [
        'system'      => READINGS_OVERVIEW_SYSTEM,
        'max_tokens'  => 500,
        'temperature' => 0.6,
        'feature'     => 'readings-overview',
    ]);
    $text = trim((string)$text);
    return trim($text, "\"'\u{201C}\u{201D}\u{2018}\u{2019} \r\n\t");
}

/**
 * Generiert + speichert Übersichten für eine Menge Dienste-IDs.
 * Dedupliziert nach Readings-Signatur (gleiche Lesungen → ein Call).
 * @return array{generated:int, updated:int, texts:array<int,string>}  texts = service id → the overview stored for it
 */
function readings_overview_for_ids(PDO $pdo, ClaudeService $svc, array $ids, bool $force = false): array {
    $ids = array_values(array_unique(array_map('intval', $ids)));
    if (!$ids) return ['generated' => 0, 'updated' => 0, 'texts' => []];

    $place = implode(',', array_fill(0, count($ids), '?'));
    /* Filling in missing overviews is for services with a Gospel. A forced rewrite (one service,
       after its readings changed) takes any service that has a reading at all. */
    $where = $force
        ? "id IN ($place) AND TRIM(CONCAT(COALESCE(`Lesung 1`, ''), COALESCE(Psalm, ''), COALESCE(`Lesung 2`, ''), COALESCE(Evangelium, ''))) <> ''"
        : "id IN ($place) AND Evangelium IS NOT NULL AND TRIM(Evangelium) <> ''"
          . " AND (ReadingsSummary IS NULL OR TRIM(ReadingsSummary) = '')";

    $stmt = $pdo->prepare(
        "SELECT id, Datum, Feast, `Lesung 1` AS L1, Psalm, `Lesung 2` AS L2, Evangelium AS Gospel
         FROM Dienste WHERE $where"
    );
    $stmt->execute($ids);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) return ['generated' => 0, 'updated' => 0, 'texts' => []];

    // Nach Readings-Signatur gruppieren.
    $groups = [];
    foreach ($rows as $r) {
        $sig = implode('|', [trim((string)$r['Datum']), trim((string)$r['L1']), trim((string)$r['Psalm']), trim((string)$r['L2']), trim((string)$r['Gospel'])]);
        $groups[$sig]['meta'] ??= $r;
        $groups[$sig]['ids'][] = (int)$r['id'];
    }

    $upd = $pdo->prepare("UPDATE Dienste SET ReadingsSummary = :s WHERE id = :id");
    $generated = 0; $updated = 0; $texts = [];
    foreach ($groups as $g) {
        $m = $g['meta'];
        $ctx = readings_overview_context([
            'date' => $m['Datum'], 'feast' => $m['Feast'],
            'l1' => $m['L1'], 'psalm' => $m['Psalm'], 'l2' => $m['L2'], 'gospel' => $m['Gospel'],
        ]);
        try {
            $text = readings_overview_generate($svc, $ctx);
        } catch (\Throwable $e) {
            error_log('[readings-overview] ' . $e->getMessage());
            continue;
        }
        if ($text === '') continue;
        require_once __DIR__ . '/activity-log.php';
        foreach ($g['ids'] as $id) {
            $upd->execute([':s' => $text, ':id' => $id]); $updated++; $texts[$id] = $text;
            churchActivityLog($pdo, 'update', 'Dienste', $id, ['ReadingsSummary' => $text], null, 'readings-overview');
        }
        $generated++;
    }
    return ['generated' => $generated, 'updated' => $updated, 'texts' => $texts];
}
