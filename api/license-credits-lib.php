<?php
/**
 * api/license-credits-lib.php — Copyright-Angabe eines Notenblatts lesen + Lizenz-Vorschlag (OLQA, 06.10.2026).
 *
 * Gemeinsam für den Upload („Add to archive", api/archive-import.php) und das Nachtrags-Skript
 * (scripts/license-credits-extract.php). Ergebnis ist Vorbefüllung: im Upload-Formular hellblau,
 * der Mensch prüft und ändert (src/core/license-info.js entscheidet später über die Meldung).
 *
 *   lcCreditFromPdf($claude, $pdfPath)  → wörtliche Abschrift ('' = keine Angabe gefunden)
 *   lcSuggestion($credit, $title, $composerId) → ['copyright' => …, 'license' => 'onelicense'|'other'|null]
 */

require_once __DIR__ . '/claude-service.php';

/** Eindeutige OneLicense-Verlage (Muster gegen die Abschrift hinter dem ©). */
const LC_ONELICENSE = '/\b(GIA Publications|G\.I\.A\.|OCP\b|Oregon Catholic Press|World Library Publications|\bWLP\b|Hope Publishing|Liturgical Press|Augsburg Fortress|Selah Publishing)/i';
/** Michael Upward (Composer-ID) — eigener Verlag Maestro Music Press, eigene Form der Zeile. */
const LC_UPWARD = 4031;

/**
 * Die Angabe suchen: Fuß der letzten Seite (Gesangbuch), Fuß der ersten (Einzelausgabe), ganze letzte, ganze erste Seite.
 */
function lcCreditFromPdf(ClaudeService $claude, string $pdf): string {
    $pages = lcPageCount($pdf);
    $tries = [[$pages, false]];
    if ($pages > 1) $tries[] = [1, false];
    // ganze letzte Seite: Begleitsätze (Piano/Organ) haben die Angabe oft nicht ganz unten (Salve Regina, 12.11.2026)
    if ($pages > 1) $tries[] = [$pages, true];
    $tries[] = [1, true];
    foreach ($tries as [$page, $full]) {
        $img = lcPageImage($pdf, $page, $full);
        if (!$img) continue;
        $credit = trim((string)(lcAsk($claude, $img)['credit_text'] ?? ''));
        // Kaufvermerk digitaler Noten („Licensed to Our Lady Queen of Angels …") ist keine Copyright-Angabe
        $credit = trim((string)preg_replace('/^Licensed to\b.*$/im', '', $credit));
        if ($credit !== '') return mb_substr(preg_replace("/[ \t]+/", ' ', $credit), 0, 2000);
    }
    return '';
}

/**
 * Vorschlag aus der Abschrift. OneLicense nur, wenn ein Verlag WÖRTLICH hinter einem © steht.
 * Michael Upward: „Maestro Music Press" ⏎ „“Titel” by Michael Upward © Jahr" — ohne lesbares Jahr keine Zeile
 * (nicht raten), Lizenz aber „other".
 */
function lcSuggestion(string $credit, string $title = '', ?int $composerId = null): array {
    if ($credit === '') return ['copyright' => null, 'license' => ($composerId === LC_UPWARD ? 'other' : null)];
    if ($composerId === LC_UPWARD || preg_match('/Upward|Maestro (Music|Company|Group)/i', $credit)) {
        $year = preg_match('/(?:©|\(c\)|copyright)\s*(\d{4})/iu', $credit, $m) ? $m[1]
            : (preg_match('/\b(19|20)\d{2}\b/', $credit, $m2) ? $m2[0] : '');
        return ['copyright' => ($year && $title !== '') ? "Maestro Music Press\n“" . trim($title) . '” by Michael Upward © ' . $year : null,
                'license' => 'other'];
    }
    $afterC = preg_match('/(©|\(c\)|copyright)(.*)$/isu', $credit, $m) ? $m[2] : '';
    return ['copyright' => $credit, 'license' => ($afterC !== '' && preg_match(LC_ONELICENSE, $afterC)) ? 'onelicense' : null];
}

function lcPageCount(string $pdf): int {
    exec(sprintf('gs -q -dNODISPLAY -dNOSAFER -c %s 2>/dev/null',
        escapeshellarg('(' . $pdf . ') (r) file runpdfbegin pdfpagecount = quit')), $out);
    return max(1, (int)trim(implode('', $out)));
}

/** Seite als JPEG (300 dpi); ohne $full nur der untere Teil des Inhalts (Kleingedrucktes groß). */
function lcPageImage(string $pdf, int $page, bool $full): ?string {
    $jpg = tempnam(sys_get_temp_dir(), 'lc_') . '.jpg';
    try {
        exec(sprintf('gs -dSAFER -dBATCH -dNOPAUSE -sDEVICE=jpeg -dJPEGQ=88 -r300 -dFirstPage=%d -dLastPage=%d -sOutputFile=%s %s 2>&1',
            $page, $page, escapeshellarg($jpg), escapeshellarg($pdf)), $o, $rc);
        if ($rc !== 0 || !file_exists($jpg) || filesize($jpg) < 500) return null;
        if ($full) {
            exec(sprintf('convert %s -resize 1568x1568\> -quality 88 %s 2>&1', escapeshellarg($jpg), escapeshellarg($jpg)));
        } else {
            exec(sprintf('convert %s -fuzz 8%% -trim +repage -gravity South -crop 100%%x30%%+0+0 +repage -resize 1568x\> -quality 88 %s 2>&1',
                escapeshellarg($jpg), escapeshellarg($jpg)));
        }
        return base64_encode(file_get_contents($jpg));
    } finally {
        @unlink($jpg);
    }
}

/**
 * Wörtliche Abschrift der Quellen-/Copyright-Angabe. Kein ausgefülltes Beispiel (würde
 * abgeschrieben) und keine Zweifels-Option (würde zur Standardantwort) — nur die Form.
 */
function lcAsk(ClaudeService $claude, string $imgB64): array {
    $prompt = <<<TXT
Das Bild zeigt einen Ausschnitt einer gedruckten Notenseite für den Gottesdienst (Lied, Psalm,
Messteil, Antiphon oder Ruf). Darin steht meist klein gedruckt die Quellen- und Copyright-Angabe:
Zeilen, die mit "Text:", "Words:", "Tune:", "Music:", "Setting:", "Refrain:", "Verses:" oder
"Psalm:" beginnen, und/oder eine Zeile mit "©" samt Jahr und Rechteinhaber, oft gefolgt von
"All rights reserved." oder einem Hinweis auf den Verlag.

Antworte mit NUR diesem JSON, ohne Vor- und Nachwort:
{"credit_text": ""}

- credit_text: schreibe genau diese Angabe woertlich ab, Zeile fuer Zeile, mit \\n getrennt —
  Namen, Lebensdaten, Jahreszahlen, Verlage und Satzzeichen so, wie sie gedruckt sind.
- Nicht dazu gehoeren: Liedtext, Strophen, Notenzeilen, Seitenzahlen, Titel, Bibelstellen,
  Liednummern, Hinweise auf andere Seiten und Kauf-/Lizenzvermerke digitaler Noten
  ("Licensed to …", Name der Gemeinde, Bestellnummer).
- Zeigt das Bild keine solche Angabe, ist credit_text "".
TXT;
    $resp = $claude->vision($imgB64, 'image/jpeg', $prompt, [
        'model' => ClaudeService::MODEL_VISION, 'max_tokens' => 600, 'temperature' => 0, 'feature' => 'license-credits',
    ]);
    $txt = (string)($resp['text'] ?? '');
    if (preg_match('/\{.*\}/s', $txt, $m)) $txt = $m[0];
    $data = json_decode($txt, true);
    return is_array($data) ? $data : [];
}

/**
 * Eingefügter ©-Vermerk → Felder des Lizenz-Bausteins (api/license-parse.php, 08.10.2026):
 * Text von, Musik von, ©-Jahre und Rechteinhaber je Teil, Verlag. Die KI liest nur ab; was nicht
 * dasteht, bleibt leer. Lebensdaten, Melodienamen und Versmaße fallen weg (lcTidyNoticeFields).
 */
function lcParseNotice(ClaudeService $claude, string $text, string $title = '', string $composerName = '', int $userId = 0): array {
    $ctx = $title !== '' ? "Stück: \"$title\"" : 'Stück: unbekannt';
    if ($composerName !== '') $ctx .= " — Komponist laut Archiv: $composerName";
    $prompt = <<<TXT
Der folgende Text ist die Quellen- und Copyright-Angabe eines Kirchenlieds oder liturgischen Stücks, so wie sie
auf dem Notenblatt oder bei OneLicense steht (vom Benutzer eingefügt). Lies daraus die Felder für unsere
Lizenzmeldung. $ctx

Angabe:
<<<
$text
>>>

Antworte mit NUR diesem JSON, ohne Vor- und Nachwort:
{"words":"","wordsYear":"","wordsHolder":"","music":"","musicYear":"","musicHolder":"","publisher":""}

- words: Verfasser des Textes — Name wie gedruckt, aber ohne Lebensdaten („1903–2000", „b. 1957"); Ordenskürzel
  („CSP", „SJ") bleiben. Übersetzer/Bearbeiter nur, wenn kein Verfasser genannt ist. Bibeltext, Lektionar,
  Psalm oder „Traditional" ohne Person → "" (Textquellen wie „ICEL" oder „USCCB" gelten als Verfasser).
- music: Komponist der Melodie bzw. des Satzes, ohne Lebensdaten. Arrangeur, Harmonisierung („arr.", „harm.",
  „acc.") nur, wenn kein Komponist genannt ist — sonst weglassen. Quelle einer gemeinfreien Melodie ohne Person
  (z. B. „Paris Antiphoner", „Trad. Irish melody", „Gregorian chant") steht ebenfalls in music. Melodienamen in
  Großbuchstaben (z. B. HYFRYDOL) und Versmaße (8 7 8 7 D) gehören nicht hinein.
- Nennt die Angabe weder Text- noch Musikverfasser, aber eine PERSON als ©-Inhaber („© 1994, Gregory Norbet"),
  dann hat diese Person Text und Musik geschrieben: words = music = diese Person. Ist der ©-Inhaber ein Verlag
  oder eine Institution, bleiben words und music leer, sofern nichts anderes dasteht.
- Steht nur „Words and Music by …" oder „Text and tune …", gilt der Name für words und music.
- wordsYear / musicYear: ©-Jahr(e) des jeweiligen Teils genau wie gedruckt, mehrere mit Komma („1993, 2000").
  Gilt ein einzelnes © für das ganze Stück, steht es in beiden Feldern. Kein © für einen Teil → "" (dann ist er
  gemeinfrei; Entstehungsjahre wie „Paris Antiphoner, 1681" sind KEIN ©-Jahr).
- wordsHolder / musicHolder: Rechteinhaber hinter dem © des jeweiligen Teils (Person oder Verlag), ohne „All rights
  reserved", ohne „Published by …", ohne Adresse, ohne „admin. by …". Ein gemeinsames © → beide Felder gleich.
- publisher: der Verlag — „Published by OCP" → "OCP"; „GIA Publications, Inc." → "GIA Publications, Inc.";
  „administered by Music Services" → "Music Services". Ist der ©-Inhaber selbst ein Verlag (OCP, GIA, WLP, Hope
  Publishing …), steht er auch hier. Kein Verlag genannt → "".
- Nichts erfinden und nichts ergänzen, was nicht dasteht. Fehlt etwas, bleibt das Feld "".
TXT;
    $resp = $claude->chat([['role' => 'user', 'content' => $prompt]], [
        'model' => ClaudeService::MODEL_DEFAULT, 'max_tokens' => 400, 'temperature' => 0,
        'feature' => 'license-parse', 'user_id' => $userId, 'rate_limit' => 300,
    ]);
    $txt = (string)($resp['text'] ?? '');
    if (preg_match('/\{.*\}/s', $txt, $m)) $txt = $m[0];
    $data = json_decode($txt, true);
    if (!is_array($data)) throw new RuntimeException('AI answer was not readable');
    return lcTidyNoticeFields($data);
}

/** Antwort der KI in saubere Strings: Namen ohne Lebensdaten/Schlussfloskeln, Jahre nur Ziffern und Kommas. */
function lcTidyNoticeFields(array $d): array {
    $name = function ($v): string {
        $v = trim(preg_replace('/\s+/', ' ', (string)$v));
        $v = preg_replace('/,?\s*\(?\b(?:b\.|d\.|c\.)?\s*\d{4}\s*[–-]\s*(?:\d{4})?\)?/u', '', $v);   // „1903–2000", „(b. 1957)"
        $v = preg_replace('/,?\s*\bb\.\s*\d{4}/u', '', $v);
        $v = preg_replace('/\b(All rights reserved|Used (?:with|by) permission|International copyright secured)\.?/i', '', $v);
        $v = preg_replace('/\.\s*Published by\b.*$/i', '', $v);
        $v = preg_replace('/^\s*(?:©|\(c\))\s*(?:\d{4}(?:\s*,\s*\d{4})*)?,?\s*/u', '', $v);   // „© 1994, Name" → Name
        $v = preg_replace('/,?\s*\b\d{4}\s*$/u', '', $v);   // Entstehungsjahr („Paris Antiphoner, 1681")
        $v = trim($v, " \t\n\r,;:");
        return preg_match('/\b(Inc|Ltd|Co|Jr|Sr)\.$/', $v) ? $v : rtrim($v, '.');
    };
    $year = function ($v): string {
        preg_match_all('/\b(?:19|20)\d{2}\b/', (string)$v, $m);
        return implode(', ', array_values(array_unique($m[0])));
    };
    $out = [
        'words' => $name($d['words'] ?? ''), 'wordsYear' => $year($d['wordsYear'] ?? ''), 'wordsHolder' => $name($d['wordsHolder'] ?? ''),
        'music' => $name($d['music'] ?? ''), 'musicYear' => $year($d['musicYear'] ?? ''), 'musicHolder' => $name($d['musicHolder'] ?? ''),
        'publisher' => $name($d['publisher'] ?? ''),
    ];
    foreach ($out as $k => $v) $out[$k] = mb_substr($v, 0, 200);
    return $out;
}

/**
 * Lizenzart nach festen Regeln (die KI entscheidet das nicht): Upward/Maestro → eigene Erlaubnis („other"),
 * CCLI genannt → ccli, OneLicense-Verlag als Verlag/Rechteinhaber oder hinter dem © → onelicense, sonst
 * unbekannt. „Public domain" wird nie abgeleitet — nur von Hand (Nutzer 06.10.2026).
 */
function lcLicenseFor(string $text, string $publisher = '', string $holder = ''): ?string {
    if (preg_match('/Upward|Maestro (Music|Company|Group)/i', $text . ' ' . $publisher)) return 'other';
    if (preg_match('/\bCCLI\b/i', $text)) return 'ccli';
    if (preg_match(LC_ONELICENSE, $publisher . ' ' . $holder)) return 'onelicense';
    $afterC = preg_match('/(©|\(c\)|copyright)(.*)$/isu', $text, $m) ? $m[2] : '';
    return ($afterC !== '' && preg_match(LC_ONELICENSE, $afterC)) ? 'onelicense' : null;
}
