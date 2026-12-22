<?php
/**
 * api/part-instruments-lib.php — Instrumentnamen vergleichen (16.11.2026): Stimmen-Upload (orchestra-parts.php)
 * und Musiker-Mappen (ensemble-parts-lib.php) nutzen denselben Schlüssel.
 */

/**
 * Vergleichsschlüssel für Instrumentnamen (16.11.2026): Stimmung („in Bb“), Klammerzusätze („(G, F, Bb, D)“, „(or B. Tbn.)“)
 * und Sammelangaben („1, 2“, „1-2“, „1 or 2“) fallen weg, Zahlen 1–4 werden römisch. „Trumpet I in Bb“ = „Trumpet in Bb 1“ = „trumpet i“.
 */
function partInstrKey(string $s): string {
    $s = mb_strtolower(trim($s));
    $s = preg_replace('/\([^)]*\)/', ' ', $s);
    // Schreibweisen/Abkürzungen (16.11.2026): Violoncello = Cello, Contrabass = Double Bass, Vln. = Violin, 1st Violin = Violin I …
    $s = preg_replace(['/\b(1st|first)\s+([a-z]+)/', '/\b(2nd|second)\s+([a-z]+)/', '/\b(3rd|third)\s+([a-z]+)/'], ['$2 1', '$2 2', '$2 3'], $s);
    foreach ([
        'violoncellos?|cellos?|vcl?|vlc' => 'cello', 'contrabass|kontrabass|double bass|string bass|upright bass|cb' => 'double bass',
        'violins?|violino|vln|vl' => 'violin', 'violas?|vla' => 'viola',
        'french horn|horns?|hn|hrn' => 'horn', 'trumpets?|trp|tpt' => 'trumpet', 'b\.?\s*tbn|bass tbn' => 'bass trombone', 'trombones?|tbn|trb' => 'trombone',
        // Schlagwerk = EINE Stimme „Percussion“ (16.12.2026, Christoph): Pauken, Becken, Glockenspiel, Chimes … — alles Percussion
        'timp|timpani|pauken?|cymbals?|cym|becken|suspended|crash|sizzle|glockenspiel|glock|xylophone?|xylo|marimba|vibraphone|vibes|chimes|tubular bells|orchestra bells|sleigh bells|bells|triangle|tambourine|tamb|snare drum|snare|bass drum|drums?|tam\s*tam|gong|crotales|wood\s*block|temple blocks|castanets|claves|shaker|cabasa|percussions|schlagwerk|schlagzeug' => 'percussion',   /* Pauken laufen als Percussion (17.11.2026), Becken auch („Cymbals & Timpani“, 13.12.2026) */ 'perc' => 'percussion', 'fl' => 'flute', 'ob' => 'oboe', 'cl|clar' => 'clarinet', 'bsn|fg' => 'bassoon',
    ] as $pat => $to) $s = preg_replace('/\b(?:' . $pat . ')\b\.?/', $to, $s);
    $s = preg_replace('/\bin\s+[a-g](?:\s*(?:b|#|♭|♯|flat|sharp))?(?=\s|$|,)/u', ' ', $s);
    $n = '(?:[1-4]|i{1,3}|iv)';
    $s = preg_replace("/\\b$n(?:\\s*(?:,|&|\\/|\\.|\\+|-|–|and|or)\\s*$n)+\\b/u", ' ', $s);
    $s = preg_replace_callback('/\b([1-4])\b/', fn($m) => ['', 'i', 'ii', 'iii', 'iv'][(int)$m[1]], $s);
    $s = preg_replace('/\b(part|stimme)\b/', ' ', $s);
    $s = trim(preg_replace('/\s+/', ' ', preg_replace('/[^a-z0-9 ]+/', ' ', $s)));
    $s = preg_replace('/\bpercussion(?: percussion)+\b/', 'percussion', $s);   // „Cymbals & Timpani“ → percussion
    if (preg_match('/\bpercussion\b/', $s)) return 'percussion';   // jede Schlagwerk-Stimme, auch „Percussion 2“, „Timpani, Suspended Cymbal & Glockenspiel“ (16.12.2026)
    return $s === 'bass' ? 'double bass' : $s;   // „Bass“ allein = Kontrabass-Stimme (Bass Trombone/Clarinet bleiben)
}

/**
 * Nummern einer Sammelstimme (17.11.2026, „1.2“/„1+2“ seit 15.12.2026): „Flute 1.2“, „Trumpet 1-2“, „Trumpets I & II“, „Horn in F 3-4“, „Trombone 1/2“ → [1,2] bzw. [3,4];
 * Einzelstimme → []. Bereiche mit Bindestrich werden aufgefüllt („1-3“ → 1,2,3).
 */
function partInstrNumbers(string $s): array {
    $s = mb_strtolower(preg_replace('/\([^)]*\)/', ' ', $s));
    $n = '(?:[1-4]|iv|i{1,3})';
    if (!preg_match("/\\b($n(?:\\s*(?:,|&|\\/|\\.|\\+|-|–|and|or)\\s*$n)+)\\b/u", $s, $m)) return [];
    $toInt = fn($t) => ctype_digit($t) ? (int)$t : (['i' => 1, 'ii' => 2, 'iii' => 3, 'iv' => 4][$t] ?? 0);
    preg_match_all("/$n|-|–/u", $m[1], $tok);
    $out = []; $range = false;
    foreach ($tok[0] as $t) {
        if ($t === '-' || $t === '–') { $range = true; continue; }
        $v = $toInt($t);
        if ($range && $out) { for ($x = end($out) + 1; $x <= $v; $x++) $out[] = $x; } else $out[] = $v;
        $range = false;
    }
    $out = array_values(array_unique(array_filter($out)));
    return count($out) >= 2 ? $out : [];
}

/** Schlüssel ohne römische Endzahl („trumpet i“ → „trumpet“). */
function partInstrBase(string $key): string {
    return trim(preg_replace('/\s+(i{1,3}|iv)$/', '', $key));
}

/** Passt eine Stimme (Files.Instrument) zu einem Platz (Ensemble-Rolle)? 2 = genau, 1 = gleiches Instrument, eine Seite ohne Nummer, 0 = nein. */
function partInstrMatch(string $seatRole, string $fileInstrument): int {
    $a = partInstrKey($seatRole); $b = partInstrKey($fileInstrument);
    if ($a === '' || $b === '') return 0;
    // Sammelstimme („Trumpet I & II“): nur für die genannten Spieler, z. B. nicht für Trumpet 3 (17.11.2026)
    if ($nums = partInstrNumbers($fileInstrument)) {
        if (partInstrBase($a) !== $b) return 0;
        $seatNo = preg_match('/\s(i{1,3}|iv)$/', $a, $m) ? ['i' => 1, 'ii' => 2, 'iii' => 3, 'iv' => 4][$m[1]] : 0;
        return (!$seatNo || in_array($seatNo, $nums, true)) ? 1 : 0;
    }
    if ($a === $b) return 2;
    if (partInstrBase($a) === partInstrBase($b) && ($a === partInstrBase($a) || $b === partInstrBase($b))) return 1;
    return 0;
}
