<?php
require_once __DIR__ . '/file-type-names.php';
/**
 * api/generate-service-scores.php — Erzeugt & speichert die rollenbasierten Noten-PDFs
 * eines Gottesdienstes (für App + Web-Anhänge), aus den auf Google Drive abgelegten Dateien.
 *
 * 3 Versionen (vom Client zusammengestellt, je nach Anlass):
 *   - cantor    → Melodie (inkl. Chorstueck-Melodie), ohne Processional/Recessional
 *   - choir     → Chorsätze (inkl. Chorstueck), ohne Processional/Recessional
 *   - organist  → wie choir + Processional + Recessional
 *   - oneanddone → wie organist, ohne Prelude/Postlude (One & Done Choir, nur dessen Sonntags-Dienste)
 *   - guest      → „Guest Singer“ (18.11.2026): wie choir, aber immer mit Mass Parts (Chorsatz) und Chorstueck.
 *                  Nur an Diensten mit Zusatzsaengern (appServiceGuestSingers); an den anderen wird eine alte
 *                  Guest-Mappe entfernt.
 * Musiker-Anweisungen (13.12.2026, service-piece-notes-lib.php): Ziel Organist/Cantor/Choir bzw. „alle Musiker“ (Organist) —
 * Infoblatt hinter dem Übersichtsblatt, grüne Kästen auf dem Stück, zugeteilte Blätter kommen hinter die Noten des Stücks.
 * Wochenend-Mappen: gilt ein Hinweis nur für einen Teil der Messen, steht „Sun 12pm: …“ davor.
 * Die Chor-Schalter (pdf_choir_<id>_acclamations / _choir_piece, Fallback pdf_include_*) gelten
 * AUSSCHLIESSLICH für die choir-Version — der Client lässt Akklamationen bzw. das Chorstueck nur
 * dort weg. cantor und organist enthalten IMMER alles.
 *
 * POST {
 *   serviceIds: int[],                       // alle Wochenend-Dienste (Persistenz je Dienst)
 *   versions: [ {
 *       role: 'cantor'|'choir'|'organist'|'oneanddone',
 *       serviceIds?: int[],                  // optional: nur diese Dienste (Teilmenge von serviceIds)
 *       fileName: string,                    // Merge-Dateiname / ServiceScores-Titel
 *       title?: string(base64 PDF),          // Übersichtsblatt (optional, kommt zuerst)
 *       items: [ { worksId:int, file:string } ]   // Noten in liturgischer Reihenfolge
 *   } ]
 * }
 * → { versions:[{role,size,missing:[],pdf:base64?}], serviceIds:[] }
 *   `pdf` (base64) wird nur für die cantor-Version zurückgegeben (für den Mail-Versand).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/PdfMerger.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/pdf-pages-lib.php';
require_once __DIR__ . '/service-piece-notes-lib.php';
require_once __DIR__ . '/ensemble-parts-lib.php';   // epSheet (Infoblatt)

$input      = json_decode(file_get_contents('php://input'), true) ?: [];
$serviceIds = array_values(array_unique(array_filter(array_map('intval', (array)($input['serviceIds'] ?? [])), fn($i) => $i > 0)));
$versions   = is_array($input['versions'] ?? null) ? $input['versions'] : [];
// force=true → immer neu erzeugen & überschreiben (Button „Generate PDFs"). Ohne force wird eine
// Version übersprungen, wenn sie für ALLE Dienste bereits als ServiceScores-Datei existiert
// (spart den teuren Drive-Download + Ghostscript-Merge beim wiederholten „PDF for Musicians").
$force      = !empty($input['force']);
if (!$serviceIds || !$versions) { http_response_code(400); die(json_encode(['error' => 'serviceIds and versions required'])); }

$pdo  = getDB();
$user = (string)($_SESSION['user']['email'] ?? $_SESSION['user']['Email'] ?? 'unknown');

// Eine Werk-Datei (Drive ODER lokal) als rohe Bytes laden. null wenn nicht auffindbar.
$fetchWorkFile = function (int $worksId, string $file) use ($pdo): ?string {
    $file = basename($file);
    if ($worksId <= 0 || $file === '') return null;
    $st = $pdo->prepare("SELECT storage, drive_file_id FROM Files WHERE WorksID=? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
    $st->execute([$worksId, ...fileNameVariantParams($file)]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if ($row && ($row['storage'] ?? '') === 'drive' && !empty($row['drive_file_id'])) {
        // Gleicher Zwischenspeicher wie download.php (<id>_pfull.pdf, verworfen von pdfPurgeFileCaches
        // nach Drehen/Zuschneiden, nach 3 Tagen neu geholt): Am OLQA-Wochenende entsteht pro Messe
        // eine eigene Mappe — ohne Cache kaeme jedes Stueck fuer jede Messe und Rolle neu von Drive.
        $driveId = (string)$row['drive_file_id'];
        $cacheDir = __DIR__ . '/../uploads/.cache';
        $cache = preg_match('/^[A-Za-z0-9_-]+$/', $driveId) ? $cacheDir . '/' . $driveId . '_pfull.pdf' : null;
        if ($cache && is_file($cache) && filesize($cache) > 0 && filemtime($cache) >= time() - 3 * 86400) {
            $bytes = (string)file_get_contents($cache);
            if (strncmp($bytes, '%PDF', 4) === 0) return $bytes;
        }
        require_once __DIR__ . '/DriveClient.php';
        $tmp = tempnam(sys_get_temp_dir(), 'svcpdf_');
        if ($tmp !== false && (new DriveClient())->downloadToFile((string)$row['drive_file_id'], $tmp)) {
            $bytes = (string)file_get_contents($tmp); @unlink($tmp);
            if ($cache && strncmp($bytes, '%PDF', 4) === 0) {
                if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
                $part = $cache . '.' . bin2hex(random_bytes(4)) . '.tmp';
                if (@file_put_contents($part, $bytes) === strlen($bytes)) @rename($part, $cache);
                @unlink($part);
            }
            return $bytes !== '' ? $bytes : null;
        }
        if ($tmp !== false) @unlink($tmp);
        return null;
    }
    $base = realpath(church_scores_dir());
    if ($base === false) return null;
    $abs = realpath($base . '/' . $worksId . '/' . $file);
    if ($abs === false || !is_file($abs) || strpos($abs, $base) !== 0) return null;
    return (string)file_get_contents($abs);
};
// Bytes laden + ggf. auf den Sammelband-Seitenbereich des Werks beschneiden.
$fetchWorkPiece = function (int $worksId, string $file) use ($fetchWorkFile, $pdo): ?string {
    $bytes = $fetchWorkFile($worksId, $file);
    if ($bytes === null) return null;
    // Files-Zeile mitgeben: nur die geteilte Album-PDF wird beschnitten, eine eigene
    // Melodie/Stimme des Stuecks kommt vollstaendig in die Mappe.
    $row = pdfFileRowFor($pdo, $worksId, $file);
    return pdfApplyWorkPageRange($pdo, $worksId, $bytes, $row);
};

// Werk-Titel für den Hinweistext auf der Leerseite (kleiner Cache, die Mappe wiederholt Werke).
$workTitle = function (int $worksId) use ($pdo): ?string {
    static $cache = [];
    if ($worksId <= 0) return null;
    if (array_key_exists($worksId, $cache)) return $cache[$worksId];
    try {
        $st = $pdo->prepare("SELECT Title FROM Works WHERE id=? LIMIT 1");
        $st->execute([$worksId]);
        $t = (string)($st->fetchColumn() ?: '');
    } catch (\Throwable $e) { $t = ''; }
    return $cache[$worksId] = ($t !== '' ? $t : null);
};

/**
 * Hinweis-Kasten (z. B. „ONLY Sun 12pm") auf die erste Seite eines Stuecks setzen — mit
 * scripts/pdftools/stamp-label.mjs (pdf-lib). Klappt es nicht, bleibt das Stueck unveraendert.
 */
function gssStampLabel(string $bytes, array $labels, string $side): string {
    $node = null;
    foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) {
        if (@is_executable($c)) { $node = $c; break; }
    }
    $script = __DIR__ . '/../scripts/pdftools/stamp-label.mjs';
    if (!$node || !is_file($script)) return $bytes;
    $in = tempnam(sys_get_temp_dir(), 'stmp_');
    $out = $in . '.out.pdf';
    try {
        file_put_contents($in, $bytes);
        $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script) . ' --stdin',
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
        if (!is_resource($proc)) return $bytes;
        fwrite($pipes[0], json_encode(['in' => $in, 'out' => $out, 'labels' => $labels, 'side' => $side], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        fclose($pipes[0]);
        $res = json_decode(trim((string)stream_get_contents($pipes[1])), true);
        $err = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]);
        proc_close($proc);
        $stamped = empty($res['ok']) ? '' : (string)@file_get_contents($out);
        if (strncmp($stamped, '%PDF', 4) === 0) return $stamped;
        error_log('[generate-service-scores] stamp failed: ' . ($res['error'] ?? trim(substr((string)$err, 0, 200))));
        return $bytes;
    } finally {
        @unlink($in); @unlink($out);
    }
}

if (!PdfMerger::isAvailable()) { http_response_code(500); die(json_encode(['error' => 'PDF merge not available (Ghostscript)'])); }

$out = [];
foreach ($versions as $v) {
    $role     = in_array(($v['role'] ?? ''), ['cantor', 'choir', 'organist', 'oneanddone', 'guest'], true) ? $v['role'] : null;
    if (!$role) continue;
    // Optional nur ein Teil der Wochenend-Dienste (z. B. One & Done: nur die Dienste mit diesem Chor)
    $vServiceIds = $serviceIds;
    if (isset($v['serviceIds']) && is_array($v['serviceIds'])) {
        $vServiceIds = array_values(array_intersect($serviceIds, array_map('intval', $v['serviceIds'])));
        if (!$vServiceIds) continue;
    }
    // Guest Singer nur dort, wo Zusatzsaenger eingetragen sind — sonst alte Mappe weg
    if ($role === 'guest') {
        $withGuests = [];
        foreach ($vServiceIds as $sid) {
            if (appServiceGuestSingers($pdo, $sid)) $withGuests[] = $sid;
            else appRemoveServiceScores($pdo, $sid, 'guest');
        }
        $vServiceIds = $withGuests;
        if (!$vServiceIds) { $out[] = ['role' => $role, 'size' => 0, 'missing' => [], 'persisted' => 0, 'noGuests' => true]; continue; }
    }
    $fileName = preg_replace('/[^\w\-. ]+/u', '_', basename((string)($v['fileName'] ?? ($role . '.pdf')))) ?: ($role . '.pdf');
    if (!str_ends_with(strtolower($fileName), '.pdf')) $fileName .= '.pdf';

    // Skip, wenn nicht erzwungen und diese Version für ALLE Dienste schon als Datei vorliegt.
    if (!$force) {
        $titleClean = preg_replace('/\.pdf$/i', '', $fileName);
        $chk = $pdo->prepare("SELECT FilePath FROM ServiceScores WHERE DiensteID=? AND Role=? AND Title=? LIMIT 1");
        $allPresent = true;
        foreach ($vServiceIds as $sid) {
            $chk->execute([$sid, $role, $titleClean]);
            $fp  = (string)($chk->fetchColumn() ?: '');
            $abs = $fp !== '' ? realpath(APP_SERVICE_SCORES_DIR . '/' . $fp) : false;
            if ($fp === '' || $abs === false || !is_file($abs)) { $allPresent = false; break; }
        }
        if ($allPresent) {
            $out[] = ['role' => $role, 'size' => 0, 'missing' => [], 'persisted' => count($vServiceIds), 'skipped' => true];
            continue;
        }
    }

    $datas   = [];
    $missing = [];

    // Leerseiten gegen frühe Blattwenden: die Mappe wird doppelseitig gedruckt und links
    // gelocht, Seite 1 liegt allein rechts, danach sind die Aufschläge [2|3] [4|5] [6|7] …
    // Seite 1 ist immer der Gottesdienstablauf, die laufende Nummer startet daher bei 1.
    // Mehrseitige Stücke beginnen links (gerade), einseitige liegen rechts (ungerade).
    // Regel + Begründung in pdf-pages-lib.php.
    $nextPage   = 1;
    $trackPages = true;    // sobald eine Seitenzahl unbekannt ist, keine Leerseiten mehr
    $spacers    = 0;

    // Übersichtsblatt zuerst (optional)
    if (!empty($v['title'])) {
        $t = base64_decode((string)$v['title'], true);
        if ($t !== false && $t !== '') {
            $datas[] = $t;
            $n = pdfPageCountFromBytes($t);
            if ($n > 0) $nextPage += $n; else $trackPages = false;
        }
    }
    // Erst alle Noten einsammeln (Bytes + Seitenzahl), dann anordnen: bei einem einseitigen
    // Stück muss für die Leerseiten-Regel bekannt sein, ob das FOLGENDE mehrseitig ist.
    // Fehlende Dateien fallen hier schon raus — der Vorgriff zeigt damit auf das nächste
    // Stück, das wirklich in der Mappe landet. Zusätzlichen Speicher kostet das nicht:
    // vor dem Merge liegen ohnehin alle Bytes im RAM.
    $pieces = [];
    foreach ((array)($v['items'] ?? []) as $it) {
        $wid  = (int)($it['worksId'] ?? 0);
        $file = (string)($it['file'] ?? '');
        $bytes = $fetchWorkPiece($wid, $file);
        // Nicht-PDF (MP3/MusicXML/Dorico) wie eine fehlende Datei behandeln: PdfMerger wirft
        // sonst 'attachment is not a PDF' und die KOMPLETTE Rolle faellt aus, statt nur des
        // einen Stuecks. Der Client waehlt zwar nur noch PDFs aus — der Riegel bleibt, weil
        // ein stiller Totalausfall der Mappe teurer ist als eine Luecke.
        if ($bytes !== null && strncmp($bytes, '%PDF', 4) !== 0) $bytes = null;
        if ($bytes === null) { $missing[] = $file !== '' ? basename($file) : ('Work ' . $wid); continue; }
        $pieces[] = ['bytes' => $bytes, 'worksId' => $wid, 'file' => basename($file), 'pages' => pdfPageCountFromBytes($bytes),
                     'stamp' => trim(mb_substr((string)($it['stamp'] ?? ''), 0, 80)),
                     'posture' => trim(mb_substr((string)($it['posture'] ?? ''), 0, 240))];
    }

    // Musiker-Anweisungen (13.12.2026) für diese Mappe
    $spnBySid = [];
    foreach (spnRows($pdo, $vServiceIds) as $r) $spnBySid[(int)$r['DiensteID']][] = $r;
    $spnGeneral = []; $spnNotes = []; $spnExtra = [];
    foreach ($vServiceIds as $sid0) {
        $f = spnFor($spnBySid[$sid0] ?? [], ['version' => $role]);
        foreach ($f['general'] as $t) $spnGeneral[$t][] = $sid0;
        foreach ($f['notes'] as $w => $ts) foreach ($ts as $t) $spnNotes[$w][$t][] = $sid0;
        foreach ($f['files'] as $w => $ids) foreach ($ids as $id) $spnExtra[$w][$id] = true;
        // Haken „Full score“ (15.12.2026): Partitur des Stücks kommt wie ein zugeteiltes Blatt dahinter
        if ($f['fullScore']) {
            $ws = array_values(array_unique(array_column($pieces, 'worksId')));
            $want = array_filter($ws, fn($w) => spnWantsFullScore($f, (int)$w));
            foreach (spnFullScoreFiles($pdo, array_combine($want, $want) ?: []) as $w => $fr) $spnExtra[$w][(int)$fr['id']] = true;
        }
    }
    // Orgel = Organist (15.12.2026): EINE Mappe. Die Organisten-Mappe bekommt die Orgelstimmen der gewählten Fassungen
    // (hinter das Stück bzw. neu an seiner Stelle im Ablauf, pieceOrder vom Client); „No instruments – Organ too“ nimmt
    // das Stück heraus. Der Orgel-Platz der Musiker-Mappen bekommt danach eine Kopie dieser Mappe (ensemble-parts-lib.php).
    if ($role === 'organist' && count($vServiceIds) === 1) {
        $sid0 = $vServiceIds[0];
        $order = array_values(array_filter(array_map('intval', (array)($v['pieceOrder'] ?? [])), fn($x) => $x > 0));
        $tac = spnFor($spnBySid[$sid0] ?? [], ['version' => 'organist'])['tacet'];
        $pieces = array_values(array_filter($pieces, fn($p) => !(($tac[$p['worksId']] ?? 0) & 2)));
        $pos = array_flip($order);
        foreach (spnOrganParts($pdo, $sid0, array_merge($order, array_column($pieces, 'worksId'))) as $w => $fr) {
            if (($tac[$w] ?? 0) & 2) continue;
            if (array_filter($pieces, fn($p) => $p['worksId'] === $w)) { $spnExtra[$w][(int)$fr['id']] = true; continue; }
            if (!isset($pos[$w])) continue;
            $b = $fetchWorkPiece((int)$fr['WorksID'], (string)$fr['FileName']);
            if ($b === null || strncmp($b, '%PDF', 4) !== 0) { $missing[] = (string)$fr['FileName']; continue; }
            $at = count($pieces);
            foreach ($pieces as $i => $p) if (isset($pos[$p['worksId']]) && $pos[$p['worksId']] > $pos[$w]) { $at = $i; break; }
            array_splice($pieces, $at, 0, [['bytes' => $b, 'worksId' => $w, 'file' => basename((string)$fr['FileName']),
                'pages' => pdfPageCountFromBytes($b), 'stamp' => '', 'posture' => '', 'extra' => true]]);
            // neu dazugekommenes Stück: Haken „Full score“ auch hier
            if (spnWantsFullScore(spnFor($spnBySid[$sid0] ?? [], ['version' => 'organist']), $w))
                foreach (spnFullScoreFiles($pdo, [$w => $w]) as $fw => $ff) $spnExtra[$fw][(int)$ff['id']] = true;
        }
    }
    $spnText = function (array $byText) use ($pdo, $vServiceIds): array {
        $out = [];
        foreach ($byText as $t => $sids) $out[] = count($sids) < count($vServiceIds) ? implode('/', array_map(fn($x) => spnServiceShort($pdo, $x), $sids)) . ': ' . $t : (string)$t;
        return $out;
    };
    // Zugeteilte Blätter hinter das jeweilige Stück (nur wenn nicht schon drin)
    if ($spnExtra) {
        $spnF = spnFileRows($pdo, array_merge(...array_map('array_keys', array_values($spnExtra))));
        $withExtra = [];
        foreach ($pieces as $i => $pc) {
            $withExtra[] = $pc;
            $w = $pc['worksId'];
            if (($pieces[$i + 1]['worksId'] ?? null) === $w || empty($spnExtra[$w])) continue;
            $have = array_column(array_filter($pieces, fn($x) => $x['worksId'] === $w), 'file');
            foreach (array_keys($spnExtra[$w]) as $fid) {
                $fr = $spnF[$fid] ?? null;
                if (!$fr || in_array(basename((string)$fr['FileName']), $have, true)) continue;
                $b = $fetchWorkPiece((int)($fr['WorksID'] ?: $w), (string)$fr['FileName']);   // Arrangement-Blatt: liegt beim Arrangement-Werk
                if ($b === null || strncmp($b, '%PDF', 4) !== 0) { $missing[] = (string)$fr['FileName']; continue; }
                $withExtra[] = ['bytes' => $b, 'worksId' => $w, 'file' => basename((string)$fr['FileName']), 'pages' => pdfPageCountFromBytes($b), 'stamp' => '', 'posture' => '', 'extra' => true];
            }
            unset($spnExtra[$w]);
        }
        $pieces = $withExtra;
    }
    // Infoblatt (hinter dem Übersichtsblatt), wenn es für diese Mappe Hinweise gibt
    if ($spnGeneral || $spnNotes) {
        $infoRows = []; $seenW = [];
        foreach ($pieces as $pc) {
            $w = $pc['worksId'];
            if (isset($seenW[$w]) || empty($spnNotes[$w])) continue;
            $seenW[$w] = true;
            $infoRows[] = ['section' => '', 'title' => (string)($workTitle($w) ?? ('Work ' . $w)), 'note' => implode(' · ', $spnText($spnNotes[$w]))];
        }
        $sv = $pdo->prepare("SELECT Datum, Uhrzeit, Feast FROM Dienste WHERE id = ?");
        $sv->execute([$vServiceIds[0]]);
        $svc = $sv->fetch(PDO::FETCH_ASSOC) ?: [];
        $when = !empty($svc['Datum']) ? (new DateTimeImmutable(substr((string)$svc['Datum'], 0, 10), church_tz()))->format('l, F j, Y') . (count($vServiceIds) === 1 && !empty($svc['Uhrzeit']) ? ' · ' . appFormatTime12((string)$svc['Uhrzeit']) : '') : '';
        $info = epSheet(['kind' => 'info', 'church' => function_exists('church_identity') ? (string)(church_identity()['name'] ?? '') : '',
            'title' => trim((string)($svc['Feast'] ?? '')) ?: 'Mass', 'when' => $when,
            'person' => ['organist' => 'Organist', 'cantor' => 'Cantor'][$role] ?? 'Choir',
            'notes' => $spnText($spnGeneral), 'rows' => $infoRows]);
        if ($info) {
            $datas[] = $info;
            $n = pdfPageCountFromBytes($info);
            if ($n > 0) $nextPage += $n; else $trackPages = false;
        }
    }
    $spnStamped = [];

    // Noten in Reihenfolge
    foreach ($pieces as $i => $piece) {
        // grün: Musiker-Anweisung zuerst — lange Anweisungen werden eine eigene Seite vor dem Stück (15.12.2026),
        // deshalb vor der Seitenzählung (Wendestellen/Leerseiten)
        if (!empty($spnNotes[$piece['worksId']]) && !isset($spnStamped[$piece['worksId']])) {
            $spnStamped[$piece['worksId']] = true;
            $piece['bytes'] = spnStamp($piece['bytes'], $spnText($spnNotes[$piece['worksId']]), 'right', (string)$workTitle($piece['worksId']));
            $np = pdfPageCountFromBytes($piece['bytes']);
            if ($piece['pages'] > 0 && $np > 0) $piece['pages'] = $np;
        }
        $startPage = 0;   // Seite, auf der das Stueck beginnt (0 = unbekannt)
        if ($trackPages) {
            $n = $piece['pages'];
            if ($n <= 0) {
                $trackPages = false;   // Paritaet nicht mehr sicher → ab hier keine Leerseiten
            } else {
                $following = $pieces[$i + 1]['pages'] ?? 0;   // 0 = letztes Stück oder unbekannt
                if (pdfNeedsSpacerPage($n, $nextPage, $following)) {
                    $spacer = pdfSpacerPage($workTitle($piece['worksId']), $n < 2);
                    if ($spacer !== null) { $datas[] = $spacer; $nextPage++; $spacers++; }
                }
                $startPage = $nextPage;
                $nextPage += $n;
            }
        }
        // Kästen oben an der Außenkante — linke Seiten (gerade) links, rechte (ungerade) rechts:
        // rot „ONLY …" (Stück gilt nur für einen Teil der Messen), darunter blau der Steh-/Sitz-Hinweis (Choir-Mappe)
        $labels = [];
        if ($piece['stamp'] !== '') $labels[] = ['text' => $piece['stamp'], 'color' => 'red'];
        // Steh-/Sitz-Hinweis: jede Zeile ein eigener blauer Kasten (z. B. Offertory: stehen, dann setzen)
        foreach (preg_split('/\R/', $piece['posture']) as $ln) if (trim($ln) !== '') $labels[] = ['text' => mb_substr(trim($ln), 0, 80), 'color' => 'blue'];
        if ($labels) {
            $side = ($startPage > 0 && $startPage % 2 === 0) ? 'left' : 'right';
            $piece['bytes'] = gssStampLabel($piece['bytes'], $labels, $side);
        }
        $datas[] = $piece['bytes'];
    }

    if (!$datas) { $out[] = ['role' => $role, 'size' => 0, 'missing' => $missing, 'persisted' => 0]; continue; }

    try {
        $merged = PdfMerger::merge($datas);
    } catch (\Throwable $e) {
        error_log('[generate-service-scores] merge ' . $role . ': ' . $e->getMessage());
        $out[] = ['role' => $role, 'size' => 0, 'missing' => $missing, 'error' => 'merge_failed'];
        continue;
    }

    // Pro Wochenend-Dienst als ServiceScores ablegen. appPersistServiceScore upsertet
    // selbst per (DiensteID, Role, Title) → neuester Stand gewinnt, keine Dubletten.
    $persisted = 0;
    foreach ($vServiceIds as $sid) {
        try {
            appPersistServiceScore($pdo, $sid, $fileName, $merged, $role, $user);
            $persisted++;
        } catch (\Throwable $e) {
            error_log('[generate-service-scores] persist ' . $role . ' #' . $sid . ': ' . $e->getMessage());
        }
    }

    $entry = ['role' => $role, 'size' => strlen($merged), 'missing' => $missing, 'persisted' => $persisted, 'spacers' => $spacers];
    if ($role === 'cantor') $entry['pdf'] = base64_encode($merged);   // für den Mail-Versand
    $out[] = $entry;
}

echo json_encode(['versions' => $out, 'serviceIds' => $serviceIds], JSON_UNESCAPED_UNICODE);
