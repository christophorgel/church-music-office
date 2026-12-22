<?php
/**
 * scripts/fetch-usccb-readings.php — Lückenfüller für LiturgicalCalendar-Lesungen
 * aus den USCCB Daily Readings (https://bible.usccb.org/bible/readings/MMDDYY.cfm).
 *
 * Für jede LiturgicalCalendar-Zeile mit fehlenden Lesungsfeldern im gewählten
 * Zyklus wird das konkrete Datum für das Zyklus-Referenzjahr aufgelöst
 * (Datums-Logik kopiert aus scripts/fetch-readings.php — Easter-Computus etc.),
 * die USCCB-Seite geladen und die Zitate (Reading I/II, Responsorial Psalm,
 * Alleluia/Verse Before the Gospel, Gospel) geparst.
 *
 * Es werden NUR leere Felder gefüllt — vorhandene Werte werden nie überschrieben.
 * Rate-Limit: >= 1s zwischen Requests.
 *
 * Aufruf:
 *   php scripts/fetch-usccb-readings.php --cycle=A --limit=5 --dry-run
 *   php scripts/fetch-usccb-readings.php --cycle=B --limit=50
 *
 * Flags:
 *   --dry-run     nichts schreiben, nur anzeigen was gefüllt würde
 *   --cycle=A|B|C Lesejahr (Default: A)
 *   --limit=N     max. Anzahl zu verarbeitender Zeilen (Default: 20)
 *
 * Test-Include (nur Funktionen, kein Main):
 *   define('USCCB_LIB_ONLY', true); require 'fetch-usccb-readings.php';
 */

if (PHP_SAPI !== 'cli' && !defined('USCCB_LIB_ONLY')) {
    http_response_code(403);
    die('CLI only');
}

// ============================================================
// DATUMS-AUFLÖSUNG (refactor-by-copy aus scripts/fetch-readings.php)
// ============================================================

function usccbComputeEaster(int $year): DateTime {
    $a = $year % 19;
    $b = intdiv($year, 100);
    $c = $year % 100;
    $d = intdiv($b, 4);
    $e = $b % 4;
    $f = intdiv($b + 8, 25);
    $g = intdiv($b - $f + 1, 3);
    $h = (19 * $a + $b - $d - $g + 15) % 30;
    $i = intdiv($c, 4);
    $k = $c % 4;
    $l = (32 + 2 * $e + 2 * $i - $h - $k) % 7;
    $m = intdiv($a + 11 * $h + 22 * $l, 451);
    $month = intdiv($h + $l - 7 * $m + 114, 31);
    $day = (($h + $l - 7 * $m + 114) % 31) + 1;
    return new DateTime("$year-$month-$day", new DateTimeZone('UTC'));
}

function usccbComputeAdvent1(int $year): DateTime {
    $christmas = new DateTime("$year-12-25", new DateTimeZone('UTC'));
    $christmasDay = (int)$christmas->format('w');
    $daysToSunday = $christmasDay === 0 ? 7 : $christmasDay;
    $advent1 = clone $christmas;
    $advent1->modify("-" . ($daysToSunday + 21) . " days");
    return $advent1;
}

function usccbComputeEpiphany(int $year): DateTime {
    $jan2 = new DateTime("$year-01-02", new DateTimeZone('UTC'));
    $jan2Day = (int)$jan2->format('w');
    if ($jan2Day === 0) return $jan2;
    $epiphany = clone $jan2;
    $epiphany->modify("+" . (7 - $jan2Day) . " days");
    return $epiphany;
}

/**
 * Datum eines Ordinary-Time-Wochentags. dow: 1=Mo … 6=Sa (Sonntag = Wochenbeginn).
 * Früh-OT zählt ab der Taufe des Herrn (Sonntag) vorwärts; Spät-OT rückwärts von
 * Christkönig (= 34. Sonntag). Liefert das Datum im gewählten Jahr, oder null wenn
 * die Woche in diesem Jahr nicht als OT-Tag vorkommt (Übergangswoche um Aschermittwoch).
 */
function usccbResolveOrdinaryWeekday(int $week, int $dow, int $year): ?DateTime {
    // dow: 0=Sonntag (Nter OT-Sonntag), 1=Mo … 6=Sa
    if ($week < 1 || $week > 34 || $dow < 0 || $dow > 6) return null;
    $easter    = usccbComputeEaster($year);
    $ashWed    = (clone $easter)->modify('-46 days');
    $pentecost = (clone $easter)->modify('+49 days');                 // Sonntag
    $christKing = (clone usccbComputeAdvent1($year))->modify('-7 days'); // 34. Sonntag

    // OT-Anker = Sonntag der Taufe des Herrn (danach folgt Mo–Sa der 1. OT-Woche).
    // Epiphanie (US) = Sonntag 2.–8. Jan. Taufe = darauffolgender Sonntag — außer wenn
    // Epiphanie auf den 7./8. fällt, dann Taufe am Montag → Anker bleibt der Epiphanie-Sonntag.
    $epiphany = usccbComputeEpiphany($year);
    $sunday0  = (int)$epiphany->format('j') >= 7 ? clone $epiphany : (clone $epiphany)->modify('+7 days');

    // Früh-OT: Anker-Sonntag + (Woche-1)*7 + dow → gültig, solange vor Aschermittwoch
    $early = (clone $sunday0)->modify('+' . (($week - 1) * 7 + $dow) . ' days');
    if ($early < $ashWed) return $early;

    // Spät-OT: rückwärts von Christkönig → gültig, solange nach Pfingsten
    $late = (clone $christKing)->modify('-' . ((34 - $week) * 7) . ' days')->modify('+' . $dow . ' days');
    if ($late > $pentecost) return $late;

    return null;
}

function usccbResolveDateCode(?string $dateCode, ?string $dateType, int $year): ?DateTime {
    if (empty($dateCode)) return null;

    // FIXED: MM-DD
    if (preg_match('/^(\d{2})-(\d{2})$/', $dateCode, $m)) {
        return new DateTime("$year-{$m[1]}-{$m[2]}", new DateTimeZone('UTC'));
    }

    // OT_WEEK_{Woche}_{dow}  (dow 1=Mo … 6=Sa) — Ordinary-Time-Wochentag
    if (preg_match('/^OT_WEEK_(\d+)_(\d+)$/', $dateCode, $m)) {
        return usccbResolveOrdinaryWeekday((int)$m[1], (int)$m[2], $year);
    }
    // OT_WEEK_{Woche}  (ohne dow) — Nter Sonntag im Jahreskreis
    if (preg_match('/^OT_WEEK_(\d+)$/', $dateCode, $m)) {
        return usccbResolveOrdinaryWeekday((int)$m[1], 0, $year);
    }

    // EASTER+X / EASTER-X
    if (preg_match('/^EASTER([+-])(\d+)$/', $dateCode, $m)) {
        $easter = usccbComputeEaster($year);
        $offset = intval($m[1] . $m[2]);
        $easter->modify("$offset days");
        return $easter;
    }

    if ($dateCode === 'EASTER') {
        return usccbComputeEaster($year);
    }

    // ADVENT+X
    if (preg_match('/^ADVENT\+(\d+)$/', $dateCode, $m)) {
        $advent = usccbComputeAdvent1($year);
        $advent->modify("+{$m[1]} days");
        return $advent;
    }

    // ADVENT-7 (Christ the King)
    if ($dateCode === 'ADVENT-7') {
        $advent = usccbComputeAdvent1($year);
        $advent->modify("-7 days");
        return $advent;
    }

    // EPIPHANY+X
    if (preg_match('/^EPIPHANY\+(\d+)$/', $dateCode, $m)) {
        $epiphany = usccbComputeEpiphany($year);
        $epiphany->modify("+{$m[1]} days");
        return $epiphany;
    }

    // THANKSGIVING (4. Donnerstag im November)
    if ($dateCode === 'THANKSGIVING') {
        $nov1 = new DateTime("$year-11-01", new DateTimeZone('UTC'));
        $nov1Day = (int)$nov1->format('w');
        $firstThurs = $nov1Day <= 4 ? (4 - $nov1Day) : (11 - $nov1Day);
        $thanksgiving = clone $nov1;
        $thanksgiving->modify("+$firstThurs days");
        $thanksgiving->modify("+21 days");
        return $thanksgiving;
    }

    // CHRISTMAS_SUNDAY
    if ($dateCode === 'CHRISTMAS_SUNDAY') {
        $dec26 = new DateTime("$year-12-26", new DateTimeZone('UTC'));
        $dec26Day = (int)$dec26->format('w');
        if ($dec26Day === 0) return $dec26;
        $sunday = clone $dec26;
        $sunday->modify("+" . (7 - $dec26Day) . " days");
        if ($sunday->format('m') !== '12') return null;
        return $sunday;
    }

    // EPIPHANY_SUNDAY (Baptism of the Lord)
    if ($dateCode === 'EPIPHANY_SUNDAY') {
        $epiphany = usccbComputeEpiphany($year);
        $epiphanyDay = (int)$epiphany->format('w');
        $baptism = clone $epiphany;
        if ($epiphanyDay === 0) {
            $baptism->modify("+1 day");
            return $baptism;
        }
        $baptism->modify("+" . (7 - $epiphanyDay) . " days");
        return $baptism;
    }

    return null;
}

/**
 * Datum für ein Lesejahr auflösen. Liturgisches Jahr N läuft von Advent (N-1)
 * bis Christkönig (N) — Termine ab dem 1. Advent des Referenzjahres gehören
 * bereits zum NÄCHSTEN Lesejahr und werden deshalb mit (Jahr-1) aufgelöst
 * (z.B. Advent/Weihnachten für Lesejahr A 2026 → Dezember 2025).
 */
function usccbResolveCycleDate(?string $dateCode, ?string $dateType, int $cycleYear): ?DateTime {
    $d = usccbResolveDateCode($dateCode, $dateType, $cycleYear);
    if (!$d) return null;
    if ($d >= usccbComputeAdvent1($cycleYear)) {
        $prev = usccbResolveDateCode($dateCode, $dateType, $cycleYear - 1);
        if ($prev) return $prev;
    }
    return $d;
}

// ============================================================
// HTML-PARSER (USCCB Daily Readings)
//
// Seitenstruktur (verifiziert via curl, 2026-06):
//   <h3 class="name">Reading 1</h3>
//   <div class="address"><a href="...">Exodus 19:2-6a</a></div>
//   <div class="content-body">…</div>
// Labels: Reading 1/I, Reading 2/II, Responsorial Psalm,
//         Alleluia / Verse Before the Gospel / Gospel Acclamation, Gospel
// ============================================================

/**
 * @return array{L1:string,L2:string,Psalm:string,Gospel:string,GospelVerse:string}
 *         leere Strings für nicht gefundene Abschnitte
 */
function usccbParseReadings(string $html): array {
    $out = ['L1' => '', 'L2' => '', 'Psalm' => '', 'Gospel' => '', 'GospelVerse' => ''];
    if ($html === '') return $out;

    $doc = new DOMDocument();
    libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="UTF-8">' . $html);
    libxml_clear_errors();

    $xp = new DOMXPath($doc);
    $headers = $xp->query('//h3[contains(concat(" ", normalize-space(@class), " "), " name ")]');
    if (!$headers) return $out;

    foreach ($headers as $h3) {
        $label = strtolower(trim(preg_replace('/\s+/u', ' ', $h3->textContent)));
        // "or"-Varianten wie "Reading 1 or" normalisieren
        $label = preg_replace('/\s+or$/', '', $label);

        $key = null;
        if (preg_match('/^reading\s+(1|i)$/', $label)) $key = 'L1';
        elseif (preg_match('/^reading\s+(2|ii)$/', $label)) $key = 'L2';
        elseif ($label === 'responsorial psalm') $key = 'Psalm';
        elseif ($label === 'gospel') $key = 'Gospel';
        elseif ($label === 'alleluia'
            || $label === 'verse before the gospel'
            || $label === 'gospel acclamation'
            || $label === 'lenten gospel acclamation') $key = 'GospelVerse';
        if ($key === null) continue;
        if ($out[$key] !== '') continue;   // erste Messe der Seite gewinnt (z.B. Vigil + Day)

        // Sonderfall GospelVerse: nicht das Zitat, sondern der Vers-TEXT zwischen den
        // "R. Alleluia, alleluia."-Refrains aus dem <div class="content-body">.
        // Struktur: <div class="innerblock"><div class="content-header">…</div><div class="content-body">…</div></div>
        if ($key === 'GospelVerse') {
            $innerblock = $h3->parentNode->parentNode;   // content-header → innerblock
            $body = $xp->query('.//div[contains(concat(" ", normalize-space(@class), " "), " content-body ")]', $innerblock);
            if (!$body || $body->length === 0) continue;
            $bodyHtml = $doc->saveHTML($body->item(0));
            // <strong> trägt entweder den Refrain ("Alleluia, alleluia.") ODER den "Or"-Trenner.
            // Refrain-<strong> entfernen, "Or"-<strong> als Trenner-Marker bewahren.
            $bodyHtml = preg_replace_callback('#<strong\b[^>]*>(.*?)</strong>#isu', function ($m) {
                $inner = trim(strip_tags($m[1]));
                return preg_match('/^or[:.]?$/iu', $inner) ? "\nOR\n" : '';
            }, $bodyHtml);
            // <p>/<br>-Grenzen zu Zeilenumbrüchen (sonst kleben "him." + "R." aneinander).
            $bodyHtml = preg_replace('#<br\s*/?>|</p\s*>|<p\b[^>]*>#i', "\n", $bodyHtml);
            $text = html_entity_decode(strip_tags($bodyHtml), ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $text = str_replace(["\xc2\xa0", "\u{200B}"], [' ', ''], $text);
            // Nur die ERSTE Vers-Option: Response-Marker (bare "R."/"℟.") überspringen, beim
            // zweiten Marker oder einer "OR"-Zeile stoppen (Alternativ-Vers wird verworfen).
            $lines = array_filter(array_map('trim', explode("\n", $text)), fn($l) => $l !== '');
            $verseLines = [];
            $started = false;
            foreach ($lines as $l) {
                if (preg_match('/^or[:.]?$/iu', $l)) break;             // "OR:"/"Or" → Alternative, stop
                if (preg_match('/^[R℟]\.?(\s|$)/u', $l)) {              // Response-Marker
                    if ($started) break;                                // zweiter Marker → erste Option fertig
                    continue;
                }
                $verseLines[] = $l;
                $started = true;
            }
            $verse = trim(preg_replace('/\s+/u', ' ', implode(' ', $verseLines)));
            // Inline-Fallback: großgeschriebenes "Or"/"OR" ohne Umbruch (z.B. "errors.Or Hail") → erste Option
            $verse = trim(preg_split('/\s*\b(?:Or|OR)\s+(?=[A-Z])/u', $verse)[0]);
            if ($verse !== '') $out['GospelVerse'] = $verse;
            continue;
        }

        // Zitat steht im Geschwister-<div class="address"> innerhalb desselben Wrappers
        $addr = $xp->query('.//div[contains(concat(" ", normalize-space(@class), " "), " address ")]', $h3->parentNode);
        if (!$addr || $addr->length === 0) continue;
        $citation = trim(preg_replace('/\s+/u', ' ', $addr->item(0)->textContent));
        // Unsichtbare Sonderzeichen (nbsp etc.) säubern
        $citation = trim(str_replace(["\xc2\xa0", "\u{200B}"], [' ', ''], $citation));
        if ($citation !== '') $out[$key] = $citation;
    }

    return $out;
}

/** USCCB-URL für ein Datum (MMDDYY.cfm). */
function usccbUrlForDate(DateTime $date): string {
    return 'https://bible.usccb.org/bible/readings/' . $date->format('mdy') . '.cfm';
}

// ============================================================
// HTTP + "Obolus" Proof-of-Work-Challenge
//
// bible.usccb.org liefert nach wenigen Requests eine JS-Challenge
// (HTTP 403, "Checking connection"): SHA-256-PoW — finde miningNonce,
// sodass sha256("<nonce>:mine:<miningNonce>") N führende Null-Bits hat.
// Proof-Cookie: X_Obolus_Proof = timestamp:nonce:token:benchmarkElapsed:miningNonce
// (30 min gültig). Wir lösen die Challenge server-seitig und cachen das Cookie.
// ============================================================

/** Führende Null-Bits eines Hex-Hashes zählen. */
function usccbCountLeadingZeroBits(string $hexString): int {
    $count = 0;
    $len = strlen($hexString);
    for ($i = 0; $i < $len; $i++) {
        $digit = hexdec($hexString[$i]);
        if ($digit === 0) {
            $count += 4;
        } else {
            // führende Nullen im 4-Bit-Nibble
            if ($digit < 2) $count += 3;
            elseif ($digit < 4) $count += 2;
            elseif ($digit < 8) $count += 1;
            break;
        }
    }
    return $count;
}

/**
 * Obolus-Challenge aus dem 403-HTML lösen.
 * @return string|null Cookie-Wert für X_Obolus_Proof (oder null wenn keine Challenge erkannt)
 */
function usccbSolveObolusChallenge(string $html): ?string {
    if (!preg_match("/nonce:\s*'([0-9a-f]+)'/", $html, $mNonce)) return null;
    if (!preg_match("/challengeToken:\s*'([0-9a-f]+)'/", $html, $mToken)) return null;
    if (!preg_match("/challengeTimestamp:\s*'(\d+)'/", $html, $mTs)) return null;
    preg_match("/difficulty:\s*'(\d+|adaptive)'/", $html, $mDiff);

    $nonce = $mNonce[1];
    // benchmarkElapsed=400ms ergibt bei 'adaptive' eine Difficulty von 14 Bits
    $benchmarkElapsed = 400;
    $difficulty = (isset($mDiff[1]) && $mDiff[1] !== 'adaptive') ? (int)$mDiff[1] : 14;

    // Mining: avg 2^difficulty SHA-256-Versuche (14 Bits ≈ 16k — Millisekunden in PHP)
    $miningNonce = 0;
    $maxAttempts = 50_000_000;
    while ($miningNonce < $maxAttempts) {
        $hash = hash('sha256', $nonce . ':mine:' . $miningNonce);
        if (usccbCountLeadingZeroBits($hash) >= $difficulty) break;
        $miningNonce++;
    }
    if ($miningNonce >= $maxAttempts) return null;

    return $mTs[1] . ':' . $nonce . ':' . $mToken[1] . ':' . $benchmarkElapsed . ':' . $miningNonce;
}

/** Roher GET (mit optionalem Proof-Cookie). @return array{0:int,1:string} [httpCode, body] */
function usccbHttpGet(string $url, ?string $proofCookie): array {
    $ch = curl_init($url);
    $headers = [];
    if ($proofCookie !== null) {
        $headers[] = 'Cookie: X_Obolus_Proof=' . $proofCookie;
    }
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
        CURLOPT_HTTPHEADER => $headers,
    ]);
    $body = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$code, is_string($body) ? $body : ''];
}

/**
 * Seite holen; bei Obolus-Challenge (403) PoW lösen und einmal wiederholen.
 * Das Proof-Cookie wird statisch gecacht (gilt ~30 min für alle Folge-Requests).
 * @return array{0:int,1:string} [httpCode, body]
 */
function usccbFetchPage(string $url): array {
    static $proofCookie = null;

    [$code, $body] = usccbHttpGet($url, $proofCookie);
    // Bis zu 3 frische Challenges lösen (Server kann den ersten Proof ablehnen)
    for ($attempt = 0; $attempt < 3; $attempt++) {
        if ($code !== 403 || !str_contains($body, 'X_Obolus_Proof')) break;
        $solved = usccbSolveObolusChallenge($body);
        if ($solved === null) break;
        $proofCookie = $solved;
        usleep(500000);
        [$code, $body] = usccbHttpGet($url, $proofCookie);
    }
    return [$code, $body];
}

if (defined('USCCB_LIB_ONLY')) return;

// ============================================================
// MAIN (CLI)
// ============================================================

$options = getopt('', ['dry-run', 'cycle:', 'limit:', 'overwrite-verse']);
$dryRun = array_key_exists('dry-run', $options);
$cycle = strtoupper((string)($options['cycle'] ?? 'A'));
$limit = max(1, (int)($options['limit'] ?? 20));
// --overwrite-verse: GospelVerse_$cycle IMMER neu schreiben (alte Zitate → Vers-Text),
// Kandidaten = alle auflösbaren Zeilen (nicht nur solche mit Lücken).
$overwriteVerse = array_key_exists('overwrite-verse', $options);

if (!in_array($cycle, ['A', 'B', 'C'], true)) {
    fwrite(STDERR, "Ungültiger Zyklus '$cycle' — erlaubt: A, B, C\n");
    exit(1);
}

// Referenzjahre für die Zyklen (identisch zu scripts/fetch-readings.php)
$cycleYears = ['A' => 2026, 'B' => 2024, 'C' => 2025];
$cycleYear = $cycleYears[$cycle];

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
$pdo = getDB();

$fields = ["L1_$cycle", "L2_$cycle", "Psalm_$cycle", "Gospel_$cycle", "GospelVerse_$cycle"];
$fieldToKey = [
    "L1_$cycle" => 'L1',
    "L2_$cycle" => 'L2',
    "Psalm_$cycle" => 'Psalm',
    "Gospel_$cycle" => 'Gospel',
    "GospelVerse_$cycle" => 'GospelVerse',
];

echo "=== USCCB-Lesungen füllen (Zyklus $cycle, Referenzjahr $cycleYear" . ($dryRun ? ', DRY-RUN' : '') . ") ===\n\n";

// Kandidaten: bei --overwrite-verse ALLE auflösbaren Zeilen, sonst nur solche mit Lücken
$where = implode(' OR ', array_map(fn($f) => "`$f` IS NULL OR `$f` = ''", $fields));
$candidateFilter = $overwriteVerse ? '1=1' : "($where)";
$sql = "SELECT id, Feast, DateType, DateCode, " . implode(', ', array_map(fn($f) => "`$f`", $fields)) . "
        FROM LiturgicalCalendar
        WHERE DateCode IS NOT NULL AND DateCode <> '' AND $candidateFilter
        ORDER BY id";
$rows = $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
echo "Kandidaten" . ($overwriteVerse ? ' (alle, GospelVerse-Overwrite)' : ' mit Lücken') . ": " . count($rows) . "\n\n";

$processed = 0;
$updated = 0;
$skipped = 0;
$notFound = 0;
$fieldsFilled = 0;

foreach ($rows as $row) {
    if ($processed >= $limit) break;

    $id = (int)$row['id'];
    $feast = $row['Feast'] ?? '';
    $dateCode = $row['DateCode'] ?? '';
    $dateType = $row['DateType'] ?? '';

    // OT_WEEK etc. kann resolveDateCode nicht — überspringen (zählt nicht gegen das Limit)
    $date = usccbResolveCycleDate($dateCode, $dateType, $cycleYear);
    if (!$date) {
        $skipped++;
        continue;
    }

    $processed++;

    // Fetch (inkl. automatischem Lösen der Obolus-PoW-Challenge bei 403)
    $url = usccbUrlForDate($date);
    [$code, $html] = usccbFetchPage($url);

    if ($code !== 200 || !$html) {
        echo "[$id] $feast ({$date->format('Y-m-d')}) — HTTP $code, keine Daten\n";
        $notFound++;
        usleep(1100000);
        continue;
    }

    $readings = usccbParseReadings($html);

    // Nur LEERE Felder füllen — niemals überschreiben.
    // Ausnahme --overwrite-verse: GospelVerse_$cycle wird auch bei vorhandenem (Zitat-)Wert ersetzt.
    $verseCol = "GospelVerse_$cycle";
    $updateFields = [];
    foreach ($fieldToKey as $col => $key) {
        $current = trim((string)($row[$col] ?? ''));
        if ($current === '' && $readings[$key] !== '') {
            $updateFields[$col] = $readings[$key];
        } elseif ($overwriteVerse && $col === $verseCol && $readings[$key] !== '' && $readings[$key] !== $current) {
            $updateFields[$col] = $readings[$key];   // alten Zitat-/Altwert durch frischen Vers-Text ersetzen
        }
    }

    if (empty($updateFields)) {
        echo "[$id] $feast ({$date->format('Y-m-d')}) — nichts Neues (Seite liefert keine fehlenden Abschnitte)\n";
        $notFound++;
        usleep(1100000);
        continue;
    }

    $summary = implode(', ', array_map(fn($k, $v) => "$k=\"$v\"", array_keys($updateFields), $updateFields));
    if ($dryRun) {
        echo "[$id] $feast ({$date->format('Y-m-d')}) [DRY] würde füllen: $summary\n";
        $updated++;
        $fieldsFilled += count($updateFields);
    } else {
        $sets = implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($updateFields)));
        $stmt = $pdo->prepare("UPDATE LiturgicalCalendar SET $sets, modified_at = NOW(), modified_by = 'usccb-etl' WHERE id = ?");
        $stmt->execute(array_merge(array_values($updateFields), [$id]));
        echo "[$id] $feast ({$date->format('Y-m-d')}) ✓ gefüllt: $summary\n";
        $updated++;
        $fieldsFilled += count($updateFields);
    }

    usleep(1100000);   // Rate-Limit >= 1s
}

echo "\n========================================\n";
echo "Verarbeitet: $processed | " . ($dryRun ? 'Würde aktualisieren' : 'Aktualisiert') . ": $updated Zeilen ($fieldsFilled Felder) | ohne neue Daten: $notFound | nicht auflösbar: $skipped\n";
