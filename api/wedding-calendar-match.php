<?php
/**
 * api/wedding-calendar-match.php — Kalender-Abgleich fürs Wedding Portal (Datum + Namen), getestet in
 * scripts/tests/test-wedding-calendar-match.php. Braucht WEDDING_SERVICE_TYPE und MATCH_WINDOW_MIN.
 */

/**
 * Namensabgleich mit dem Pfarrkalender (07.12.2026): Datum + Uhrzeit reichen nicht — am 04.12.2026 und
 * 04.12.2027 gab es je eine 12:30-Hochzeit; ein Paar mit falschem Jahr wäre in die fremde Hochzeit gerutscht.
 * Wörter (≥ 3 Buchstaben, ohne Akzente) aus Braut/Bräutigam müssen in der ersten Zeile der Bemerkung
 * („Parish calendar: Wedding: Nguyen/Pastor 12:30 Fr CP“) oder in Dienste.Couple vorkommen.
 */
const WEDDING_NAME_STOPWORDS = ['parish', 'calendar', 'wedding', 'mass', 'hold', 'portal', 'couple', 'and', 'the',
    'own', 'choir', 'father', 'deacon', 'patrick', 'bernie', 'pds', 'created', 'via', 'please', 'verify', 'date', 'time'];

function weddingNameTokens(string $s): array {
    if (class_exists('Normalizer')) $s = (string)Normalizer::normalize($s, Normalizer::FORM_D);
    $s = mb_strtolower(preg_replace('/\p{Mn}+/u', '', $s));
    $out = [];
    foreach (preg_split('/[^\p{L}]+/u', $s, -1, PREG_SPLIT_NO_EMPTY) as $w) {
        if (mb_strlen($w) >= 3 && !in_array($w, WEDDING_NAME_STOPWORDS, true)) $out[$w] = true;
    }
    return array_keys($out);
}

/** Namen eines Wedding-Dienstes: erste Zeile der Bemerkung (darunter stehen Notizen des Teams) + Couple. */
function weddingDienstTokens(array $d): array {
    $first = explode("\n", str_replace("\r", '', (string)($d['Bemerkung'] ?? '')))[0];
    return weddingNameTokens($first . ' ' . (string)($d['Couple'] ?? ''));
}

/**
 * Hochzeit im Kalender zu Datum + Namen finden.
 * → ['status' => 'match'|'noservice'|'namemismatch', 'dienst' => ?array, 'suggest' => [[Datum, Uhrzeit], …]]
 * Dienste ohne erkennbare Namen (leere Bemerkung) gelten nur bei passender Uhrzeit (±MATCH_WINDOW_MIN) als Treffer.
 */
function weddingCalendarMatch(PDO $pdo, string $date, string $time, string $bride, string $groom): array {
    $mine = weddingNameTokens($bride . ' ' . $groom);
    $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Bemerkung, Couple FROM Dienste WHERE Auswahl = ? AND Datum = ?");
    $st->execute([WEDDING_SERVICE_TYPE, $date]);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    $min = fn(string $hm) => (int)substr($hm, 0, 2) * 60 + (int)substr($hm, 3, 2);   // „HH:MM“ → Minuten
    $diff = fn($r) => abs($min((string)$r['Uhrzeit']) - $min($time)) * 60;
    $named = []; $unnamed = [];
    foreach ($rows as $r) {
        $t = weddingDienstTokens($r);
        if (!$t) { if ($diff($r) <= MATCH_WINDOW_MIN * 60) $unnamed[] = $r; }
        elseif (array_intersect($t, $mine)) $named[] = $r;
    }
    $pick = $named ?: $unnamed;
    if ($pick) {
        usort($pick, fn($a, $b) => $diff($a) <=> $diff($b));
        return ['status' => 'match', 'dienst' => $pick[0], 'suggest' => []];
    }
    // Vorschlag: dieselben Namen an einem anderen Tag (typisch: falsches Jahr)
    $suggest = [];
    if ($mine) {
        $st = $pdo->prepare("SELECT Datum, Uhrzeit, Bemerkung, Couple FROM Dienste WHERE Auswahl = ? AND Datum >= ? AND Datum <> ? ORDER BY Datum");
        $st->execute([WEDDING_SERVICE_TYPE, church_today(), $date]);
        // nur die Termine mit den meisten gemeinsamen Namen („Nguyen/Pastor“ schlägt „Nguyen/Clark“)
        $best = 0;
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $score = count(array_intersect(weddingDienstTokens($r), $mine));
            if (!$score || $score < $best) continue;
            if ($score > $best) { $best = $score; $suggest = []; }
            $suggest[] = [(string)$r['Datum'], substr((string)$r['Uhrzeit'], 0, 5)];
        }
        $suggest = array_slice($suggest, 0, 3);
    }
    return ['status' => $rows ? 'namemismatch' : 'noservice', 'dienst' => null, 'suggest' => $suggest];
}

/** Erklärung für den Music Director, wenn der Kalender-Abgleich nicht passt (Prüf-Mail, Dienst-Bemerkung). */
function weddingMismatchAdminNote(array $m, string $date): string {
    $day = church_format_day($date, 'l, F j, Y');
    $msg = $m['status'] === 'noservice'
        ? "There is no wedding on $day in the parish calendar."
        : "The wedding on $day in the parish calendar has different names.";
    if ($m['suggest']) {
        $msg .= ' Same name found on: ' . implode(' / ', array_map(fn($x) => church_format_day($x[0], 'l, F j, Y') . ' ' . church_format_clock($x[1]), $m['suggest'])) . ' — wrong date?';
    }
    return $msg;
}
