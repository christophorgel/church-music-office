<?php
/**
 * Kasualien (Beerdigung, Hochzeit) — die EINE Liste für Anlass, Schlagwort, Bezeichnung und
 * Gottesdiensttyp, dazu die benannten Typ-Nummern. Gespiegelt in src/core/rituals.js;
 * scripts/tests/test-rituals.php prüft, dass beide gleich sind.
 *
 * Kasualien-Listen filtern über die Kirchenjahr-Zuordnung (WorkLiturgicalOccasion), der
 * Works.Tags-Marker wird nur mitgeführt (ritualSyncTag).
 */

const SVC_FUNERAL     = 7;
const SVC_WEDDING     = 8;
const SVC_CONCERT     = 9;    // Konzert: der eine Kalender-Eintrag eines Recitals/einer Vermietung (api/concert-service-lib.php)
const SVC_SCHOOL      = 10;
const SVC_QUINCEANERA = 15;

/** Privatgeschäft zwischen Familie und Musikern: kein Payroll, Zusatzmusiker, Pfarrkalender-Sync. */
const PRIVATE_SERVICE_TYPES = [SVC_FUNERAL, SVC_WEDDING, SVC_QUINCEANERA];

const RITUALS = [
    ['key' => 'LITYEAR/FUNERAL', 'tag' => 'funeral', 'label' => 'Funeral', 'serviceType' => SVC_FUNERAL],
    ['key' => 'LITYEAR/WEDDING', 'tag' => 'wedding', 'label' => 'Wedding', 'serviceType' => SVC_WEDDING],
];

/** Alle Kasualien-Anlässe, z. B. ['LITYEAR/FUNERAL', 'LITYEAR/WEDDING']. */
function ritualKeys(): array {
    return array_column(RITUALS, 'key');
}

function ritualByKey(string $key): ?array {
    foreach (RITUALS as $r) if ($r['key'] === $key) return $r;
    return null;
}

function ritualByServiceType(int $type): ?array {
    foreach (RITUALS as $r) if ($r['serviceType'] === $type) return $r;
    return null;
}

/** Works.Tags-Marker einer Kasualie synchron zur Anlass-Zuordnung halten (andere Anlässe: nichts). */
function ritualSyncTag(PDO $pdo, int $workId, string $key, bool $add): void {
    $tag = ritualByKey($key)['tag'] ?? null;
    if ($tag === null) return;
    $cur = (string)$pdo->query("SELECT Tags FROM Works WHERE id=" . (int)$workId)->fetchColumn();
    $parts = array_values(array_filter(array_map('trim', $cur === '' ? [] : explode(',', $cur))));
    $idx = array_search($tag, array_map('mb_strtolower', $parts), true);
    if ($add && $idx === false) { $parts[] = $tag; }
    elseif (!$add && $idx !== false) { array_splice($parts, $idx, 1); }
    else { return; }
    $pdo->prepare("UPDATE Works SET Tags=? WHERE id=?")->execute([implode(', ', $parts), $workId]);
    require_once __DIR__ . '/activity-log.php';
    churchActivityLog($pdo, 'update', 'Works', $workId, ['Tags' => implode(', ', $parts)], null, 'occasion');
}
