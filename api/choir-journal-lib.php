<?php
/**
 * api/choir-journal-lib.php — Gemeinsames des Chor-Journals (Tabelle ChoirJournal, Migration 160):
 * Zugriff, Dienst eines Chors, seine Stücke. Genutzt von api/choir-journal.php und
 * api/ai-journal-assign.php (KI ordnet eine diktierte Notiz den Stücken zu, 18.10.2026).
 */

/** Admin, Recht „Choir“ oder Section Leader */
function cjMay(PDO $pdo, array $me): bool {
    $p = $me['permissions'] ?? [];
    if (!empty($p['Admin']) || !empty($p['Choir'])) return true;
    $st = $pdo->prepare("SELECT `Section Leader` FROM Benutzer WHERE id = ?");
    $st->execute([(int)($me['id'] ?? 0)]);
    return (bool)$st->fetchColumn();
}

/** Spalten eines Dienstes, die auf Works zeigen (alle bigint-Musikfelder) */
function cjMusicColumns(PDO $pdo): array {
    static $cols = null;
    if ($cols !== null) return $cols;
    $skip = ['BenutzerID', 'OrganistID', 'Auswahl'];
    $cols = array_values(array_filter($pdo->query("SELECT COLUMN_NAME FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Dienste' AND DATA_TYPE = 'bigint' ORDER BY ORDINAL_POSITION")
        ->fetchAll(PDO::FETCH_COLUMN), fn($c) => !in_array($c, $skip, true)));
    return $cols;
}

function cjSlotLabel(string $col): string {
    if (preg_match('/^ChoirPiece(\d+)$/', $col, $m)) return 'Choir piece ' . $m[1];
    $col = preg_replace('/WorkID$/', '', $col);
    return trim(preg_replace('/(?<=[a-z])(?=[A-Z0-9])/', ' ', $col));
}

function cjIsRehearsal(array $d): bool { return in_array((int)$d['Auswahl'], [5, 6], true); }

function cjServiceTitle(array $d): string {
    $t = trim((string)($d['Feast'] ?? ''));
    return $t !== '' ? $t : (string)($d['TypeName'] ?? 'Service');
}

function cjWorkTitles(PDO $pdo, array $ids): array {
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), fn($i) => $i > 0)));
    if (!$ids) return [];
    $in = implode(',', $ids);
    $out = [];
    foreach ($pdo->query("SELECT w.id, w.Title, TRIM(CONCAT(COALESCE(c.FirstName, ''), ' ', COALESCE(c.LastName, ''))) AS Composer
        FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID WHERE w.id IN ($in)") as $r) {
        $out[(int)$r['id']] = ['title' => (string)$r['Title'], 'composer' => (string)$r['Composer']];
    }
    return $out;
}

/** Dienst des Chors laden (oder null, wenn er nicht zu diesem Chor gehört) */
function cjService(PDO $pdo, int $choir, int $dienst): ?array {
    $st = $pdo->prepare("SELECT d.*, t.Service AS TypeName FROM Dienste d JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID = ?
        LEFT JOIN ServiceTypes t ON t.id = d.Auswahl WHERE d.id = ?");
    $st->execute([$choir, $dienst]);
    return $st->fetch() ?: null;
}

/**
 * Stücke eines Dienstes, wie das Journal sie zeigt: bei Proben die geprobten Stücke (ChoirPiece1–10, mit
 * Takten), sonst alle gefüllten Musikfelder. Je Werk einmal, in Spaltenreihenfolge.
 * @return array<int, array{slot:string, measures:string}>  WorkID → Slot
 */
function cjServiceSlots(PDO $pdo, array $d): array {
    $slots = [];
    foreach (cjMusicColumns($pdo) as $col) {
        $w = (int)($d[$col] ?? 0);
        if ($w <= 0 || isset($slots[$w])) continue;
        if (cjIsRehearsal($d) && !str_starts_with($col, 'ChoirPiece')) continue;
        $m = '';
        if (preg_match('/^ChoirPiece(\d+)$/', $col, $mm)) {
            $von = trim((string)($d['ChoirVon' . $mm[1]] ?? '')); $bis = trim((string)($d['ChoirBis' . $mm[1]] ?? ''));
            if ($von !== '' || $bis !== '') $m = 'mm. ' . $von . ($bis !== '' ? '–' . $bis : '');
        }
        $slots[$w] = ['slot' => cjSlotLabel($col), 'measures' => $m];
    }
    return $slots;
}

/** Slots → Stücke mit Titel und Komponist: [{workId, title, composer, slot, measures}] */
function cjPieces(PDO $pdo, array $slots): array {
    $titles = cjWorkTitles($pdo, array_keys($slots));
    $pieces = [];
    foreach ($slots as $w => $s) $pieces[] = ['workId' => $w, 'title' => $titles[$w]['title'] ?? "Work #$w", 'composer' => $titles[$w]['composer'] ?? ''] + $s;
    return $pieces;
}
