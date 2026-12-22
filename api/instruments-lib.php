<?php
/**
 * api/instruments-lib.php — Instrumente je Person (Benutzer.Instruments, Migration 167, 05.10.2026).
 * Eine Liste fester Namen (auch fürs Benutzerformular) und das Herauslesen aus Freitext
 * (Ensemble-Rolle, Notizen wie „Parish Ensemble: oboe“, „Instrumentalist: Cello“).
 */

/** Anzeigename => Suchmuster (nur ganze Wörter). Reihenfolge = Reihenfolge im Formular. */
const INSTRUMENTS = [
    'Violin' => 'violins?|fiddle', 'Viola' => 'violas?', 'Cello' => 'cellos?|cellist|violoncello', 'Double Bass' => 'double bass|upright bass|contrabass',
    'Bass' => 'bass guitar|electric bass|bass player|bassist', 'Guitar' => 'guitars?|guitarist',
    'Flute' => 'flutes?|flautist|flutist', 'Oboe' => 'oboes?|oboist', 'Clarinet' => 'clarinets?|clarinetist', 'Bassoon' => 'bassoons?',
    'Saxophone' => 'saxophones?|sax', 'Trumpet' => 'trumpets?|trumpeter', 'Trombone' => 'trombones?', 'Horn' => 'french horn|horn',
    'Tuba' => 'tubas?', 'Timpani' => 'timpani', 'Percussion' => 'percussion|percussionist', 'Drums' => 'drums?|drummer',
    'Harp' => 'harps?|harpist', 'Handbells' => 'handbells?|hand bells?', 'Piano' => 'pianos?|pianist', 'Organ' => 'organs?|organist',
    'Keyboard' => 'keyboards?', 'Bagpipes' => 'bagpipes?',
];

/** Alle Instrumente in einem Text, in der Reihenfolge ihres Vorkommens. */
function instrumentsFromText(string $text): array {
    $hits = [];
    foreach (INSTRUMENTS as $name => $pat) {
        if (preg_match('/\b(?:' . $pat . ')\b/i', $text, $m, PREG_OFFSET_CAPTURE)) $hits[$name] = $m[0][1];
    }
    asort($hits);
    return array_keys($hits);
}

/** Komma-Liste aus Benutzer.Instruments → Array (nur bekannte Namen in Formular-Reihenfolge, Unbekanntes hinten). */
function instrumentsParse(?string $raw): array {
    $list = array_values(array_filter(array_map('trim', explode(',', (string)$raw))));
    $known = array_values(array_intersect(array_keys(INSTRUMENTS), $list));
    return array_values(array_unique(array_merge($known, array_diff($list, $known))));
}
