<?php
/**
 * api/archive-search-lib.php — Werk-Suche wie die Archiv-Suche (14.10.2026 aus api/practice.php herausgelöst).
 * Genutzt von api/practice.php (Übungsseite) und api/mail-archive.php (Archiv-Anhänge im Mail-Fenster).
 */

/** Suchwörter wie normalizeText (src/core/utils.js): klein, ohne Akzente/Apostrophe, Satzzeichen → Leerzeichen */
function archiveSearchWords(string $q): array {
    $q = mb_strtolower(trim($q));
    if (class_exists('Normalizer')) $q = preg_replace('/\p{Mn}+/u', '', Normalizer::normalize($q, Normalizer::FORM_D));
    $q = preg_replace('/[\'\x{2018}\x{2019}\x{02bc}`\x{00b4}]/u', '', $q);
    $q = preg_replace('/[^\p{L}\p{N}\s]/u', ' ', $q);
    return array_values(array_filter(preg_split('/\s+/', $q)));
}

/** SELECT für Werk-Zeilen (id, Title, Opus, Voicing, HymnNumber, Composer) */
const ARCHIVE_SEARCH_SELECT = "SELECT w.id, w.Title, w.Opus, w.Voicing, w.`Hymnal Number` AS HymnNumber,
        TRIM(CONCAT(COALESCE(c.FirstName,''), ' ', COALESCE(c.LastName,''))) AS Composer
    FROM Works w LEFT JOIN Composer c ON c.id = w.ComposerID";

/**
 * Werke wortweise UND: jedes Wort in Titel, Opus, Stimmen, Hymnal-Nummer, Tags oder Komponist (auch Zusatz-
 * Komponisten; Vor-/Nachname in beliebiger Reihenfolge, Teilwörter). Ohne Sammelbände, Titel-Treffer zuerst.
 */
function archiveSearchRows(PDO $pdo, array $words, int $limit = 40): array {
    if (!$words) return [];
    $haystack = "LOWER(REPLACE(REPLACE(REPLACE(CONCAT_WS(' ', w.Title, w.Opus, w.Voicing, w.`Hymnal Number`, w.Tags, c.FirstName, c.LastName,
        (SELECT GROUP_CONCAT(CONCAT_WS(' ', c2.FirstName, c2.LastName) SEPARATOR ' ') FROM Composer c2
          WHERE w.AdditionalComposers IS NOT NULL AND w.AdditionalComposers <> '' AND FIND_IN_SET(c2.id, REPLACE(w.AdditionalComposers, ' ', '')))
        ), '\'', ''), '’', ''), '-', ' '))";
    $where = []; $args = [];
    foreach ($words as $wd) { $where[] = "$haystack LIKE ?"; $args[] = '%' . $wd . '%'; }
    $args[] = $words[0] . '%'; $args[] = '%' . $words[0] . '%';
    $st = $pdo->prepare(ARCHIVE_SEARCH_SELECT . " WHERE " . implode(' AND ', $where) . " AND COALESCE(w.IsCollection, 0) = 0
        ORDER BY (w.Title LIKE ?) DESC, (w.Title LIKE ?) DESC, w.Title LIMIT " . max(1, $limit));
    $st->execute($args);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}
