<?php
/**
 * api/birthdays-lib.php — Geburtstage der Chormitglieder (I-10, 18.10.2026).
 *
 * Wer einen Chor leitet (ChoirStaff), sieht die Geburtstage von dessen aktiven Mitgliedern: im
 * Kalender-Feed (api/calendar-feed.php, jährlicher Ganztagstermin) und in Services als Tageszeile
 * (api/birthdays.php → modules/Services/Services.js). Beide lesen hier, damit die Regel nur einmal steht.
 *
 * Das Jahr in Benutzer.Geburtstag zählt nicht (oft unbekannt, dann 1900) — nur Monat und Tag.
 * Wer am 29.02. Geburtstag hat, steht in Jahren ohne Schalttag am 28.02. (wie BYMONTHDAY=-1 im Feed).
 */

/**
 * Aktive Mitglieder der Chöre $choirIds mit Geburtstag: [['id', 'name', 'md' => 'MM-DD', 'choirs' => 'A, B'], …].
 * Benutzer mit unbrauchbarem Datum (NULL, 00-00) fehlen.
 */
function churchChoirBirthdays(PDO $pdo, array $choirIds): array {
    $ids = array_values(array_filter(array_map('intval', $choirIds), fn($i) => $i > 0));
    if (!$ids) return [];
    $in = implode(',', $ids);
    $rows = $pdo->query("SELECT b.id, b.Vorname, b.Nachname, b.Geburtstag,
                                GROUP_CONCAT(DISTINCT c.Name ORDER BY c.Name SEPARATOR ', ') AS choirs
                           FROM Benutzer b
                           JOIN ChoirMembers m ON m.BenutzerID = b.id AND m.Active = 1 AND m.ChoirID IN ($in)
                           JOIN Choirs c ON c.id = m.ChoirID
                          WHERE b.Geburtstag IS NOT NULL AND COALESCE(b.Aktiv, 1) = 1
                          GROUP BY b.id")->fetchAll(PDO::FETCH_ASSOC);
    $out = [];
    foreach ($rows as $b) {
        $md = birthdayMonthDay((string)$b['Geburtstag']);
        if ($md === null) continue;
        $out[] = ['id' => (int)$b['id'], 'name' => trim($b['Vorname'] . ' ' . $b['Nachname']), 'md' => $md, 'choirs' => (string)($b['choirs'] ?? '')];
    }
    return $out;
}

/** 'YYYY-MM-DD' (auch mit Uhrzeit) → 'MM-DD', sonst null (kein Datum, 00-00, 02-31 …). */
function birthdayMonthDay(string $date): ?string {
    if (!preg_match('/^\d{4}-(\d{2})-(\d{2})/', $date, $m)) return null;
    $mo = (int)$m[1]; $d = (int)$m[2];
    if ($mo < 1 || $mo > 12 || $d < 1 || !checkdate($mo, $d, 2000)) return null;   // 2000: Schaltjahr, 02-29 gilt
    return $m[1] . '-' . $m[2];
}

/** Der Tag des Geburtstags 'MM-DD' im Jahr $year: 'YYYY-MM-DD'; 02-29 in Jahren ohne Schalttag → 02-28. */
function birthdayDayInYear(string $md, int $year): string {
    if ($md === '02-29' && !checkdate(2, 29, $year)) return sprintf('%04d-02-28', $year);
    return sprintf('%04d-%s', $year, $md);
}

/**
 * Alle Geburtstage zwischen $from und $to (je 'YYYY-MM-DD', einschließlich), nach Tag sortiert:
 * [['day', 'id', 'name', 'choirs'], …]. Höchstens drei Jahre, damit eine falsche Anfrage klein bleibt.
 */
function birthdaysBetween(array $people, string $from, string $to): array {
    $y0 = (int)substr($from, 0, 4); $y1 = min((int)substr($to, 0, 4), $y0 + 2);
    $out = [];
    for ($y = $y0; $y <= $y1; $y++) {
        foreach ($people as $p) {
            $day = birthdayDayInYear($p['md'], $y);
            if ($day < $from || $day > $to) continue;
            $out[] = ['day' => $day, 'id' => $p['id'], 'name' => $p['name'], 'choirs' => $p['choirs']];
        }
    }
    usort($out, fn($a, $b) => strcmp($a['day'] . $a['name'], $b['day'] . $b['name']));
    return $out;
}
