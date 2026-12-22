<?php
/**
 * api/lib-hymn-titles.php — Titel-Normierung für Hymn-/Tune-Dedup.
 *
 * hymnTitleKey() — normierter Schlüssel für Dedup (UPPERCASE, Apostrophe/
 *                  „, Year B"-Affixe entfernt) → „'Twas …" == „Twas …".
 */

/** Normierter Identitäts-Schlüssel eines Lied-Titels (bzw. AI-Tune-Namens). */
function hymnTitleKey(string $s): string {
    $s = trim($s);
    // typografische Varianten vereinheitlichen
    $s = strtr($s, ['’' => "'", '‘' => "'", '“' => '"', '”' => '"', '–' => '-', '—' => '-']);
    // angehängtes „, Year A/B/C" (+ evtl. Klammerzusatz) abschneiden
    $s = preg_replace('/,\s*year\s+[abc]\b.*$/i', '', $s);
    // Apostrophe/Anführungszeichen entfernen → „'Twas"=="Twas", „God's"=="Gods"
    $s = preg_replace('/[\'"]/', '', $s);
    $s = preg_replace('/\s+/', ' ', $s);
    $s = rtrim($s, " .;:,");
    return mb_strtoupper(trim($s));
}
