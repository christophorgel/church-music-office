<?php
/**
 * api/parish-calendar-lib.php — Gemeinsame Logik für den Pfarrkalender-Scan (Settings → General).
 *
 * Parst den öffentlichen ICS-Feed des Pfarrkalenders und baut Vorschläge (Regeln von OLQA, seit 20.10.2026):
 *   - Wedding:  Titel enthält "Wedding" — NICHT "Wedding Rehearsal"/"Rehearsal for … wedding", "NO WEDDINGS",
 *               "Possible …", "Anniversary", "Validation", "Weddings/Funerals …" → Auswahl 8 („Hold" zählt mit)
 *   - Funeral (PARISH_CALENDAR_KINDS enthält "funeral", OLQA seit 07.12.2026): "Funeral(s)" im Titel mit Uhrzeit —
 *               NICHT die ganztägigen Sperrtage "No Funerals" / "NO WEDDINGS/Funerals" → Auswahl 7; der Name
 *               (ohne Uhrzeit und Zelebranten-Kürzel wie ": PDS", "Fr PDS") kommt nach Dienste.Deceased.
 *   - Quinceañera nur, wenn in PARISH_CALENDAR_KINDS freigeschaltet (Standard: nur wedding).
 *   - Baptism (PARISH_CALENDAR_KINDS enthält "baptism", seit 07.12.2026): "Baptism(s)" an einem Sonntag mit
 *               Beginn 13:30–14:30 — nicht Class, Set Up, Private, Possible → Auswahl 19; Kantor/Organist
 *               aus den Vorgaben des Service Types (set per service type).
 * Der tägliche Cron (scripts/parish-calendar-cron.php) legt fehlende Hochzeiten selbst an und meldet sie über die Glocke.
 * Zeiten im Feed sind UTC — Ausgabe in der Zeitzone der Pfarrei (DB hält Lokalzeit 1:1).
 *
 * Der Feed kommt aus der Instanz-.env (PARISH_CALENDAR_ICS_URL). Bis 18.10.2026 stand hier fest der
 * St.-Ignatius-Kalender — an OLQA haette der Scan Beerdigungen und Hochzeiten einer fremden Pfarrei
 * vorgeschlagen. Ohne Eintrag meldet der Scan, dass kein Feed konfiguriert ist. Seit 20.10.2026 steht dort der
 * OLQA-Kalender und der Cron läuft wieder (nur Hochzeiten).
 */

require_once __DIR__ . '/env-loader.php';
define('PC_ICS_URL', trim((string)($_ENV['PARISH_CALENDAR_ICS_URL'] ?? '')));
// Welche Arten der Sync übernimmt (Komma-Liste: wedding,funeral,quinceanera) — OLQA: nur Hochzeiten
define('PC_KINDS', array_filter(array_map('trim', explode(',', strtolower((string)($_ENV['PARISH_CALENDAR_KINDS'] ?? 'wedding'))))));
const PC_CACHE   = __DIR__ . '/../uploads/.cache/parish-calendar.ics';
const PC_TTL     = 900;   // 15 Min (UI-Scan)
require_once __DIR__ . '/rituals.php';
define('PC_TZ', church_identity()['tz']);   // Zeitzone der Pfarrei (Instanz-.env APP_TIMEZONE)

/** Cache frisch + vollständig (endet mit END:VCALENDAR)? */
function pcCacheFresh(int $ttl = PC_TTL): bool {
    if (!is_file(PC_CACHE) || filemtime(PC_CACHE) < time() - $ttl) return false;
    $fp = fopen(PC_CACHE, 'rb');
    fseek($fp, max(0, filesize(PC_CACHE) - 64));
    $tail = (string)fread($fp, 64);
    fclose($fp);
    return str_contains($tail, 'END:VCALENDAR');
}

/** Lädt den Feed SYNCHRON in den Cache (für CLI/Cron). true bei Erfolg. */
function pcFetchSync(int $timeout = 240): bool {
    if (PC_ICS_URL === '') return false;
    @mkdir(dirname(PC_CACHE), 0775, true);
    $tmp = PC_CACHE . '.tmp';
    $fp = fopen($tmp, 'wb');
    if (!$fp) return false;
    $ch = curl_init(PC_ICS_URL);
    curl_setopt_array($ch, [
        CURLOPT_FILE => $fp, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 4,
        CURLOPT_TIMEOUT => $timeout, CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; ChurchApp/1.0)',
    ]);
    $ok = curl_exec($ch);
    $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch); fclose($fp);
    if (!$ok || $http < 200 || $http >= 300 || filesize($tmp) < 10000) { @unlink($tmp); return false; }
    // Vollständigkeit prüfen, dann atomar aktivieren
    $tail = (string)file_get_contents($tmp, false, null, max(0, filesize($tmp) - 64));
    if (!str_contains($tail, 'END:VCALENDAR')) { @unlink($tmp); return false; }
    return rename($tmp, PC_CACHE);
}

/** Startet den Hintergrund-Download (für den UI-Scan), falls nicht schon einer läuft. */
function pcSpawnFetch(): void {
    if (PC_ICS_URL === '') return;
    $tmp = PC_CACHE . '.tmp';
    if (is_file($tmp) && filemtime($tmp) > time() - 180) return;   // läuft bereits
    @mkdir(dirname(PC_CACHE), 0775, true);
    @touch($tmp);
    $cmd = sprintf(
        'nohup sh -c %s >/dev/null 2>&1 &',
        escapeshellarg(sprintf(
            'curl -sS -m 150 -o %s %s && mv %s %s || rm -f %s',
            escapeshellarg($tmp), escapeshellarg(PC_ICS_URL),
            escapeshellarg($tmp), escapeshellarg(PC_CACHE), escapeshellarg($tmp)
        ))
    );
    exec($cmd);
}

/** Entfaltet ICS-Zeilen (Continuation-Lines) und parst die VEVENTs im Zeitfenster. */
function pcParseEvents(string $ics, DateTimeImmutable $from, DateTimeImmutable $to): array {
    $ics = preg_replace("/\r?\n[ \t]/", '', $ics);   // unfold
    $tz  = church_tz();
    $events = [];

    foreach (explode('BEGIN:VEVENT', $ics) as $i => $block) {
        if ($i === 0) continue;
        $block = strstr($block, 'END:VEVENT', true) ?: $block;

        if (!preg_match('/^SUMMARY:(.*)$/m', $block, $m)) continue;
        $summary = trim(str_replace(['\\,', '\\;', '\\n'], [',', ';', ' '], $m[1]));

        if (preg_match('/^STATUS:CANCELLED/mi', $block)) continue;
        if (!preg_match('/^DTSTART(;[^:]*)?:(\S+)/m', $block, $dm)) continue;

        $params = strtoupper($dm[1] ?? '');
        $rawDt  = $dm[2];
        $allDay = str_contains($params, 'VALUE=DATE');

        try {
            if ($allDay) {
                $dt = new DateTimeImmutable($rawDt, church_tz());          // ein Tag: Mitternacht in der Pfarrei
            } elseif (str_ends_with($rawDt, 'Z')) {
                $dt = (new DateTimeImmutable($rawDt, new DateTimeZone('UTC')))->setTimezone($tz);
            } elseif (preg_match('/TZID=([^;:]+)/', $dm[1] ?? '', $tzm)) {
                $dt = (new DateTimeImmutable($rawDt, new DateTimeZone($tzm[1])))->setTimezone($tz);
            } else {
                $dt = new DateTimeImmutable($rawDt, church_tz());          // floating: Uhrzeit der Pfarrei
            }
        } catch (Throwable $e) { continue; }

        if ($dt < $from || $dt > $to) continue;

        $desc = '';
        if (preg_match('/^DESCRIPTION:(.*)$/m', $block, $dsc)) $desc = trim(str_replace(['\\,', '\\;', '\\n'], [',', ';', ' '], $dsc[1]));
        $loc = '';
        if (preg_match('/^LOCATION:(.*)$/m', $block, $lm)) $loc = trim(str_replace(['\\,', '\\;'], [',', ';'], $lm[1]));
        $uid = '';
        if (preg_match('/^UID:(\S+)/m', $block, $um)) $uid = $um[1];

        $events[] = [
            'summary' => $summary, 'desc' => $desc, 'loc' => $loc, 'uid' => $uid,
            'dt' => $dt, 'allDay' => $allDay,
        ];
    }
    return $events;
}

/**
 * Zeit-toleranter Duplikat-Abgleich: Ein Vorschlag gilt als vorhanden, wenn am selben Tag
 * ein Dienst gleichen Typs existiert, dessen Uhrzeit ≤ $tolMin Minuten abweicht (oder eine
 * der beiden Zeiten fehlt). Zwei echte Hochzeiten am selben Samstag (z.B. 11:00 + 14:00)
 * bleiben so getrennt, während Feed 14:00 vs. manuell 13:30 als dasselbe Event erkannt wird.
 *
 * @param array $existingByKey  'Y-m-d|auswahl' => [ ['id'=>..,'time'=>'HH:MM'|''], … ]
 * @return array Trefferliste (leer = neu)
 */
function pcMatchExisting(array $existingByKey, array $p, int $tolMin = 120): array {
    $hits = [];
    foreach ($existingByKey[$p['date'] . '|' . $p['auswahl']] ?? [] as $ex) {
        $et = (string)($ex['time'] ?? '');
        if ($p['time'] === '' || $et === '') { $hits[] = $ex; continue; }
        [$ph, $pm] = array_map('intval', explode(':', $p['time']));
        [$eh, $em] = array_map('intval', explode(':', $et));
        if (abs(($ph * 60 + $pm) - ($eh * 60 + $em)) <= $tolMin) $hits[] = $ex;
    }
    return $hits;
}

const SVC_BAPTISM = 19;
/** Alle vom Parish-Sync verwalteten ServiceType-IDs. */
const PC_AUSWAHL = [...PRIVATE_SERVICE_TYPES, SVC_BAPTISM];   // Funeral, Wedding, Quinceañera, Baptism

/** Anzeige-Metadaten je ServiceType (Feast-Wert, Glocken-Icon, Label). */
function pcKindMeta(int $auswahl): array {
    return match ($auswahl) {
        7  => ['feast' => 'Funeral',     'icon' => '⚱️', 'label' => 'Funeral'],
        15 => ['feast' => 'Quinceañera', 'icon' => '👑', 'label' => 'Quinceañera'],
        SVC_BAPTISM => ['feast' => 'Baptism', 'icon' => '💧', 'label' => 'Baptism'],
        default => ['feast' => 'Wedding', 'icon' => '💒', 'label' => 'Wedding Mass'],
    };
}

/**
 * Name des Verstorbenen aus dem Kalendertitel: "Funeral for Betty Cordova: CP" → "Betty Cordova",
 * "Devine Funeral: CP" → "Devine", "Funeral 10:30am: Cristina Sturich PDS" → "Cristina Sturich",
 * "Funeral: Gary Davidson Fr PDS" → "Gary Davidson". Weg fallen "Funeral", "for", eine Uhrzeit und das
 * Zelebranten-Kürzel am Ende (2–3 Buchstaben, auch mit "Fr"/"Dcn" davor).
 */
function pcFuneralName(string $summary): string {
    $s = preg_replace('/\bfunerals?\b/i', ' ', $summary);
    $s = preg_replace('/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/i', ' ', $s);
    $initials = '(?:P[dD]S|[A-Z]{2,3})';
    $parts = array_filter(array_map('trim', explode(':', $s)), fn($p) => $p !== '' && !preg_match('/^(?:(?:Fr|Dcn|Msgr)\.?\s+)?' . $initials . '$/', $p));
    $s = implode(' ', $parts);
    $s = preg_replace('/^\s*for\b/i', '', $s);
    $s = preg_replace('/\s+(?:(?:Fr|Dcn|Msgr)\.?\s+)?' . $initials . '\s*$/', '', ' ' . trim($s));
    return trim(preg_replace('/\s+/', ' ', $s), " \t-–,;");
}

/** Wendet die Funeral-/Wedding-/Quinceañera-Regeln an und liefert Vorschläge. */
function pcBuildProposals(array $events): array {
    $out = [];
    foreach ($events as $e) {
        $inMain = stripos($e['desc'], 'C-Main') !== false || stripos($e['loc'], 'C-Main') !== false;

        // Beerdigung: "Funeral" im Titel, mit Uhrzeit; Sperrtage ("No Funerals", "NO WEDDINGS/Funerals", ganztägig) nicht
        $isFuneral = in_array('funeral', PC_KINDS, true) && (bool)preg_match('/\bfunerals?\b/i', $e['summary'])
            && !$e['allDay']
            && !preg_match('/^\W*no\b|weddings?\s*\/\s*funerals?|possible|^\W*poss\b/i', $e['summary']);
        // Hochzeit: "Wedding" im Titel; Proben, Sperrtage ("NO WEDDINGS"), Vormerkungen ("Possible", "Hold") u. Ä. nicht
        $isWedding = !$isFuneral && in_array('wedding', PC_KINDS, true)
            && preg_match('/\bwedding\b/i', $e['summary'])
            && !$e['allDay']
            && !preg_match('/rehears|anniversar|validation|possible|^\W*no\b|weddings?\s*\/\s*funerals?/i', $e['summary']);
        // Quinceañera: "Quinceaneras [Name]" in C-Main — Proben ("Quinceaneras Rehearsal …") nicht
        $isQuince = !$isFuneral && !$isWedding && in_array('quinceanera', PC_KINDS, true)
            && preg_match('/quincea/i', $e['summary'])
            && !preg_match('/rehearsal|probe/i', $e['summary'])
            && $inMain;
        // Taufen: "Baptisms" sonntags um 14 Uhr (13:30–14:30) — Kurse, Aufbau, private Taufen und Vormerkungen nicht
        $hm = $e['dt']->format('H:i');
        $isBaptism = !$isFuneral && !$isWedding && !$isQuince && in_array('baptism', PC_KINDS, true)
            && preg_match('/\bbaptisms?\b/i', $e['summary'])
            && !$e['allDay'] && $e['dt']->format('w') === '0' && $hm >= '13:30' && $hm <= '14:30'
            && !preg_match('/class|set\s*up|private|poss|rehears/i', $e['summary']);
        if (!$isFuneral && !$isWedding && !$isQuince && !$isBaptism) continue;

        // Namen aus dem Titel ziehen ("Funerals Payden Maloney" / "Smith Wedding" / "Quinceaneras Maria Lopez")
        $name = $isFuneral ? pcFuneralName($e['summary']) : '';
        if ($isWedding) $name = trim(preg_replace(['/\bwedding\b\s*[:\-–]?\s*/i', '/^\W*hold\b\W*/i'], '', $e['summary']), " \t:-–");
        if ($isQuince)  $name = trim(preg_replace('/quincean[eñ]?eras?\b[:\s]*/i', '', $e['summary']));

        $type    = $isFuneral ? 'funeral' : ($isWedding ? 'wedding' : ($isBaptism ? 'baptism' : 'quinceanera'));
        $auswahl = $isFuneral ? SVC_FUNERAL : ($isWedding ? SVC_WEDDING : ($isBaptism ? SVC_BAPTISM : SVC_QUINCEANERA));
        $out[] = [
            'type'    => $type,
            'auswahl' => $auswahl,
            'date'    => $e['dt']->format('Y-m-d'),
            'weekday' => $e['dt']->format('D'),
            'time'    => $e['allDay'] ? '' : $e['dt']->format('H:i'),
            'summary' => $e['summary'],
            'name'    => $name,
            'facility'=> trim(str_ireplace('Facility Name:', '', $e['desc'])),
            'uid'     => $e['uid'],
        ];
    }
    usort($out, fn($a, $b) => [$a['date'], $a['time']] <=> [$b['date'], $b['time']]);
    return $out;
}
