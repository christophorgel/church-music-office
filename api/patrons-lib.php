<?php
/**
 * api/patrons-lib.php — Förderer der Konzerte (seit 09.10.2026, Menü „Patrons", nur oberster Admin).
 *
 * Bausteine von api/patrons.php:
 *  - Einstellungen in AppConfig: patrons_levels (Spendenstufen mit Mindestbetrag je Saison), patrons_templates
 *    (Mail-Vorlagen mit Platzhaltern), patrons_program (Dankestext für das Programmheft).
 *  - Saison = Juli bis Juni, Schlüssel wie im Concerts-Modul („2026-27"), Anzeige „2026/27".
 *  - Stufe je Saison aus der Spendensumme (höchste Stufe, deren Mindestbetrag erreicht ist), je Person und Saison
 *    überschreibbar (Patrons.LevelOverrides, JSON {saison: stufe}).
 *  - Import der Excel/CSV-Mailingliste (ZipArchive für .xlsx) mit Dubletten-Abgleich gegen Patrons und Benutzer.
 *  - Platzhalter in Mails: {first} {name} {amount} {giftDate} {total} {season} {level} {church} {churchShort} {director}.
 */
require_once __DIR__ . '/env-loader.php';

const PAT_SOURCES = ['concert' => 'Concert audience', 'choir_family' => 'Choir family / friend', 'parish' => 'Parishioner', 'other' => 'Other'];
// Listen, in denen eine Person stehen kann (Patrons.Lists, komma-getrennt) — 13.11.2026
const PAT_LISTS = ['organ' => 'Organ donations', 'active' => 'Active donors'];  // 14.11.2026: Active donors
const PAT_STATUSES = ['active' => 'Active', 'no_mail' => 'No mailings', 'moved' => 'Moved / address unknown', 'deceased' => 'Deceased'];
const PAT_PURPOSES = ['choir' => 'Choir', 'organ' => 'Organ', 'concert' => 'Concert', 'tour' => 'Choir tour', 'general' => 'Music ministry', 'memorial' => 'In memory of', 'other' => 'Other'];
// Spende mit diesem Zweck setzt die Person auf diese Liste (13.11.2026: Organ → „Organ donations")
const PAT_PURPOSE_LIST = ['organ' => 'organ'];

/** Person auf die Liste des Spendenzwecks setzen (PAT_PURPOSE_LIST). */
function patListForPurpose(PDO $pdo, int $patronId, ?string $purpose): void {
    $list = PAT_PURPOSE_LIST[(string)$purpose] ?? null;
    if (!$list || !$patronId) return;
    $st = $pdo->prepare("SELECT Lists FROM Patrons WHERE id = ?"); $st->execute([$patronId]);
    $keys = array_filter(explode(',', (string)$st->fetchColumn()));
    if (in_array($list, $keys, true)) return;
    $keys[] = $list;
    $pdo->prepare("UPDATE Patrons SET Lists = ? WHERE id = ?")->execute([implode(',', $keys), $patronId]);
}
const PAT_METHODS = ['check' => 'Check', 'cash' => 'Cash', 'online' => 'Online', 'other' => 'Other'];
const PAT_FIELDS = ['FirstName' => 120, 'LastName' => 120, 'DisplayName' => 200, 'Email' => 255, 'Phone' => 60, 'Address' => 255, 'City' => 120, 'State' => 40, 'Zip' => 20,
                    'Source' => 30, 'Lists' => 255, 'Status' => 30, 'Relationship' => 255, 'Notes' => 20000, 'CheckNote' => 4000, 'UserID' => 0, 'Anonymous' => 1];
const PAT_DON_FIELDS = ['GiftDate' => 10, 'Amount' => 12, 'Purpose' => 30, 'ConcertID' => 0, 'Method' => 20, 'Reference' => 100, 'InKind' => 1, 'Note' => 255];
const PAT_TEMPLATE_KEYS = ['thanks', 'invitation', 'season', 'renewal'];

// ============================================================
// STANDARDWERTE
// ============================================================

function patDefaultLevels(): array {
    return [
        ['key' => 'friend', 'label' => 'Friend', 'min' => 1],
        ['key' => 'supporter', 'label' => 'Supporter', 'min' => 100],
        ['key' => 'patron', 'label' => 'Patron', 'min' => 250],
        ['key' => 'benefactor', 'label' => 'Benefactor', 'min' => 500],
        ['key' => 'angel', 'label' => 'Angel', 'min' => 1000],
    ];
}

function patDefaultTemplates(): array {
    return [
        'thanks' => ['label' => 'Thank you for a gift', 'subject' => 'Thank you for your gift to the {churchShort} Music Ministry',
            'body' => "Dear {first},\n\nThank you so much for your generous gift of {amount} to the Music Ministry of {church}. Your support makes our concerts possible — from the music we commission and rent to the musicians who join us and the care we take with every performance.\n\nYou will be listed as a {level} in the program of our next concert. If you prefer not to be named, just let me know.\n\nWith heartfelt thanks,\n{director}"],
        'invitation' => ['label' => 'Concert invitation', 'subject' => 'You are invited: our next concert at {churchShort}',
            'body' => "Dear {first},\n\nAs a friend of our Music Ministry you are warmly invited to our next concert at {church}. I would love to see you there — please save the date and bring your friends.\n\nDate and time: \nProgram: \n\nWith warm regards,\n{director}"],
        'season' => ['label' => 'Season letter', 'subject' => 'Our {season} concert season at {churchShort}',
            'body' => "Dear {first},\n\nA new concert season is beginning at {church}, and I want to thank you for being part of our circle of patrons. Here is what we have planned for {season}:\n\n• \n• \n\nGifts of any size help cover music, guest musicians and instrument care. If you would like to support the season again, checks can be made payable to {church} (memo: Music Ministry).\n\nWith gratitude,\n{director}"],
        'renewal' => ['label' => 'Patron renewal', 'subject' => 'Will you join us again this season?',
            'body' => "Dear {first},\n\nLast season your support as a {level} meant a great deal to our Music Ministry. As we plan {season}, I hope you will consider renewing your gift so that we can continue to bring sacred music of the highest quality to {churchShort}.\n\nThank you for everything you have already done for us.\n\nWith warm regards,\n{director}"],
    ];
}

function patDefaultProgram(): array {
    return ['heading' => 'With gratitude to our Concert Patrons',
            'intro' => 'The Music Ministry of {church} thanks the following friends whose gifts during the {season} season make our concerts possible.',
            'anonymousLabel' => 'Anonymous', 'descending' => true, 'showCounts' => false];
}

// ============================================================
// EINSTELLUNGEN (AppConfig)
// ============================================================

function patConfigRaw(PDO $pdo, string $key): ?array {
    $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$key]);
    $v = $st->fetchColumn();
    if ($v === false || $v === null || $v === '') return null;
    $d = json_decode((string)$v, true);
    return is_array($d) ? $d : null;
}

function patConfig(PDO $pdo): array {
    return [
        'levels' => patCleanLevels(patConfigRaw($pdo, 'patrons_levels') ?? patDefaultLevels()),
        'templates' => patCleanTemplates(patConfigRaw($pdo, 'patrons_templates') ?? patDefaultTemplates()),
        'program' => patCleanProgram(patConfigRaw($pdo, 'patrons_program') ?? patDefaultProgram()),
    ];
}

function patCleanLevels(array $in): array {
    $out = []; $seen = [];
    foreach ($in as $l) {
        if (!is_array($l)) continue;
        $label = mb_substr(trim((string)($l['label'] ?? '')), 0, 60);
        if ($label === '') continue;
        $key = preg_replace('/[^a-z0-9]+/', '_', strtolower((string)($l['key'] ?? $label)));
        $key = trim($key, '_') ?: 'level';
        $base = $key; $n = 2;
        while (isset($seen[$key])) $key = $base . '_' . $n++;
        $seen[$key] = true;
        $out[] = ['key' => $key, 'label' => $label, 'min' => max(0, round((float)($l['min'] ?? 0), 2))];
    }
    usort($out, fn($a, $b) => $a['min'] <=> $b['min']);
    return $out ?: patDefaultLevels();
}

function patCleanTemplates(array $in): array {
    $def = patDefaultTemplates(); $out = [];
    foreach (PAT_TEMPLATE_KEYS as $k) {
        $t = is_array($in[$k] ?? null) ? $in[$k] : [];
        $out[$k] = ['label' => mb_substr(trim((string)($t['label'] ?? $def[$k]['label'])), 0, 60) ?: $def[$k]['label'],
                    'subject' => mb_substr(trim((string)($t['subject'] ?? $def[$k]['subject'])), 0, 200),
                    'body' => mb_substr((string)($t['body'] ?? $def[$k]['body']), 0, 20000)];
    }
    return $out;
}

function patCleanProgram(array $in): array {
    $d = patDefaultProgram();
    return ['heading' => mb_substr(trim((string)($in['heading'] ?? $d['heading'])), 0, 200),
            'intro' => mb_substr((string)($in['intro'] ?? $d['intro']), 0, 5000),
            'anonymousLabel' => mb_substr(trim((string)($in['anonymousLabel'] ?? $d['anonymousLabel'])), 0, 60) ?: 'Anonymous',
            'descending' => !empty($in['descending']), 'showCounts' => !empty($in['showCounts'])];
}

function patSaveConfig(PDO $pdo, array $in, string $login): array {
    $vals = [];
    if (isset($in['levels']) && is_array($in['levels'])) $vals['patrons_levels'] = json_encode(patCleanLevels($in['levels']), JSON_UNESCAPED_UNICODE);
    if (isset($in['templates']) && is_array($in['templates'])) $vals['patrons_templates'] = json_encode(patCleanTemplates($in['templates']), JSON_UNESCAPED_UNICODE);
    if (isset($in['program']) && is_array($in['program'])) $vals['patrons_program'] = json_encode(patCleanProgram($in['program']), JSON_UNESCAPED_UNICODE);
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = ? WHERE `Key` = ?");
    $ins = $pdo->prepare("INSERT INTO AppConfig (created_at, created_by, `Key`, `Value`, `Type`, Category, Label) VALUES (NOW(), ?, ?, ?, 'json', 'patrons', ?)");
    foreach ($vals as $k => $v) {
        $upd->execute([$v, mb_substr($login, 0, 64), $k]);
        if ($upd->rowCount() === 0) {
            $chk = $pdo->prepare("SELECT 1 FROM AppConfig WHERE `Key` = ?");
            $chk->execute([$k]);
            if (!$chk->fetchColumn()) $ins->execute([mb_substr($login, 0, 64), $k, $v, $k]);
        }
    }
    return patConfig($pdo);
}

function patChurchVars(): array {
    require_once __DIR__ . '/config-helper.php';
    $id = church_identity();
    $cfg = AppConfig::instance();
    $name = trim((string)$cfg->get('music_director_name', '')) ?: trim((string)$cfg->get('automation_director_name', 'Music Director'));
    return ['church' => $id['full'], 'churchShort' => $id['short'] ?: $id['name'], 'director' => $name,
            'directorTitle' => trim((string)$cfg->get('music_director_title', 'Director of Music Ministries'))];
}

// ============================================================
// SAISON UND STUFEN
// ============================================================

function patNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }
function patToday(): string { return substr(patNow(), 0, 10); }

/** „2026-27" für ein Datum (Juli–Juni). */
function patSeasonOf(?string $day): string {
    if (!$day || strlen($day) < 7) return '';
    $y = (int)substr($day, 0, 4); $m = (int)substr($day, 5, 2);
    $s = $m >= 7 ? $y : $y - 1;
    return $s . '-' . substr((string)($s + 1), 2);
}
function patSeasonLabel(string $season): string { return str_replace('-', '/', $season); }
function patSeasonValid(string $s): bool { return (bool)preg_match('/^\d{4}-\d{2}$/', $s); }
/** [erster Tag, letzter Tag] einer Saison. */
function patSeasonBounds(string $season): array { $y = (int)substr($season, 0, 4); return [$y . '-07-01', ($y + 1) . '-06-30']; }

/** Höchste Stufe, deren Mindestbetrag erreicht ist (null = unter der ersten Stufe / keine Spende). */
function patLevelFor(float $total, array $levels): ?array {
    $hit = null;
    foreach ($levels as $l) if ($total >= $l['min'] && $total > 0) $hit = $l;
    return $hit;
}
function patLevelByKey(string $key, array $levels): ?array { foreach ($levels as $l) if ($l['key'] === $key) return $l; return null; }

function patMoney(float $n): string { return '$' . ($n == floor($n) ? number_format($n, 0) : number_format($n, 2)); }

// ============================================================
// NAMEN, DUBLETTEN
// ============================================================

/** „Rob & Lisa" + „Webber" → Anzeige-Name; DisplayName geht vor. */
function patName(array $p): string {
    $n = trim(trim((string)($p['FirstName'] ?? '')) . ' ' . trim((string)($p['LastName'] ?? '')));
    return $n !== '' ? $n : (string)($p['Email'] ?? 'Patron');
}
function patListName(array $p): string { return trim((string)($p['DisplayName'] ?? '')) ?: patName($p); }
function patFirst(array $p): string { $f = trim((string)($p['FirstName'] ?? '')); return $f !== '' ? preg_replace('/\s+(&|and)\s+.*$/i', '', $f) ?: $f : 'friend'; }

/** Schlüssel für den Dubletten-Abgleich: erstes Wort des Vornamens (ohne Dr./Mr.) + Nachname, nur Buchstaben. */
function patKey(string $first, string $last): string {
    $clean = fn(string $s) => preg_replace('/[^a-z]/', '', strtolower(iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $s) ?: $s));
    $words = preg_split('/\s+/', trim($first)) ?: [];
    $words = array_values(array_filter($words, fn($w) => !preg_match('/^(dr|mr|mrs|ms|miss|rev|fr|sr|e)\.?$/i', $w)));
    $f = $clean($words[0] ?? '');
    $l = $clean(preg_split('/[,]/', $last)[0] ?? '');
    return $l === '' && $f === '' ? '' : $f . '|' . $l;
}

/** „Francine Jacome" ohne Nachnamen → aufteilen (letztes Wort = Nachname). */
function patSplitName(string $first, string $last): array {
    $first = trim(preg_replace('/\s+/', ' ', $first)); $last = trim(preg_replace('/\s+/', ' ', $last));
    if ($last === '' && str_contains($first, ' ')) {
        $parts = explode(' ', $first);
        $last = array_pop($parts);
        $first = implode(' ', $parts);
    } elseif ($last !== '' && str_contains($first, ' ') && strcasecmp(substr($first, -strlen($last)), $last) === 0) {
        $first = trim(substr($first, 0, -strlen($last)));   // „Liz Tutton" + „Tutton" → „Liz"
    }
    return [$first, $last];
}

/** „Newport Beach, CA 92660" / „CDM, CA 92625" / „Newport Beach 92663" → Ort, Staat, PLZ. */
function patSplitCsz(string $s): array {
    $s = trim(preg_replace('/\s+/', ' ', $s));
    if ($s === '') return ['', '', ''];
    if (preg_match('/^(.*?)[,\s]+([A-Za-z]{2})\.?\s*(\d{5}(?:-\d{4})?)?$/', $s, $m) && strtoupper($m[2]) !== strtolower($m[2])) return [trim($m[1], ' ,'), strtoupper($m[2]), $m[3] ?? ''];
    if (preg_match('/^(.*?)[,\s]+(\d{5}(?:-\d{4})?)$/', $s, $m)) return [trim($m[1], ' ,'), '', $m[2]];
    return [trim($s, ' ,'), '', ''];
}

/** Alle Personen (auch archiviert) als Abgleich-Index: key → id, email → id. */
function patIndex(PDO $pdo): array {
    $byKey = []; $byMail = []; $byLast = [];
    foreach ($pdo->query("SELECT id, FirstName, LastName, Email FROM Patrons") as $r) {
        $k = patKey($r['FirstName'], $r['LastName']);
        if ($k !== '') $byKey[$k][] = (int)$r['id'];
        $e = strtolower(trim((string)$r['Email']));
        if ($e !== '') $byMail[$e] = (int)$r['id'];
        $ln = preg_replace('/[^a-z]/', '', strtolower($r['LastName']));
        if ($ln !== '') $byLast[$ln][] = ['id' => (int)$r['id'], 'first' => strtolower(trim($r['FirstName']))];
    }
    return ['key' => $byKey, 'mail' => $byMail, 'last' => $byLast];
}

/** Benutzer (Chor) als Abgleich-Index. */
function patUserIndex(PDO $pdo): array {
    $byKey = []; $byMail = []; $names = [];
    foreach ($pdo->query("SELECT id, Vorname, Nachname, Email FROM Benutzer") as $r) {
        $id = (int)$r['id'];
        $names[$id] = trim($r['Vorname'] . ' ' . $r['Nachname']);
        $k = patKey((string)$r['Vorname'], (string)$r['Nachname']);
        if ($k !== '') $byKey[$k] = $id;
        $e = strtolower(trim((string)$r['Email']));
        if ($e !== '') $byMail[$e] = $id;
    }
    return ['key' => $byKey, 'mail' => $byMail, 'names' => $names];
}

function patMatchUser(array $p, array $users): ?int {
    $e = strtolower(trim((string)($p['Email'] ?? '')));
    if ($e !== '' && isset($users['mail'][$e])) return $users['mail'][$e];
    $k = patKey((string)($p['FirstName'] ?? ''), (string)($p['LastName'] ?? ''));
    return $k !== '' && isset($users['key'][$k]) ? $users['key'][$k] : null;
}

// ============================================================
// IMPORT (xlsx / csv)
// ============================================================

/** Zeilen (Arrays von Strings) aus einer .xlsx- oder .csv-Datei; erste Zeile = Überschriften. */
function patReadSheet(string $path, string $ext): array {
    if ($ext === 'csv' || $ext === 'txt') {
        $rows = [];
        $h = fopen($path, 'r');
        if (!$h) throw new RuntimeException('File could not be read');
        $first = true;
        while (($r = fgetcsv($h, 0, ',', '"', '\\')) !== false) {
            if ($first) { $first = false; if (isset($r[0])) $r[0] = preg_replace('/^\xEF\xBB\xBF/', '', (string)$r[0]); }
            $rows[] = array_map(fn($v) => trim((string)$v), $r);
        }
        fclose($h);
        return $rows;
    }
    $zip = new ZipArchive();
    if ($zip->open($path) !== true) throw new RuntimeException('The file is not a valid .xlsx workbook');
    $shared = [];
    if (($xml = $zip->getFromName('xl/sharedStrings.xml')) !== false) {
        $sx = @simplexml_load_string($xml);
        if ($sx) foreach ($sx->si as $si) { $t = ''; foreach ($si->xpath('.//*[local-name()="t"]') ?: [] as $tt) $t .= (string)$tt; $shared[] = $t; }
    }
    $sheet = null;
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $n = $zip->getNameIndex($i);
        if (preg_match('#^xl/worksheets/sheet1\.xml$#', $n)) { $sheet = $n; break; }
        if ($sheet === null && preg_match('#^xl/worksheets/sheet\d+\.xml$#', $n)) $sheet = $n;
    }
    if ($sheet === null) throw new RuntimeException('No worksheet found');
    $sx = @simplexml_load_string($zip->getFromName($sheet));
    $zip->close();
    if (!$sx) throw new RuntimeException('Worksheet could not be parsed');
    $rows = [];
    foreach ($sx->sheetData->row as $row) {
        $cells = [];
        foreach ($row->c as $c) {
            $ref = (string)$c['r'];
            $col = 0;
            foreach (str_split(preg_replace('/\d+/', '', $ref)) as $ch) $col = $col * 26 + (ord($ch) - 64);
            $type = (string)$c['t'];
            $v = $type === 'inlineStr' ? (string)($c->is->t ?? '') : (string)($c->v ?? '');
            if ($type === 's') $v = $shared[(int)$v] ?? '';
            $cells[max(0, $col - 1)] = trim($v);
        }
        if (!$cells) continue;
        $max = max(array_keys($cells));
        $line = [];
        for ($i = 0; $i <= $max; $i++) $line[] = $cells[$i] ?? '';
        $rows[] = $line;
    }
    return $rows;
}

/** Überschriften → Feldnamen. */
function patHeaderMap(array $header): array {
    $map = [];
    foreach ($header as $i => $h) {
        $k = preg_replace('/[^a-z]/', '', strtolower((string)$h));
        $f = match (true) {
            in_array($k, ['firstname', 'first', 'givenname'], true) => 'FirstName',
            in_array($k, ['lastname', 'last', 'surname', 'familyname'], true) => 'LastName',
            in_array($k, ['name', 'fullname', 'patron', 'donor'], true) => 'Name',
            in_array($k, ['email', 'emailaddress', 'mail'], true) => 'Email',
            in_array($k, ['phone', 'telephone', 'cell', 'mobile', 'phonenumber'], true) => 'Phone',
            in_array($k, ['address', 'street', 'addressline', 'streetaddress'], true) => 'Address',
            $k === 'city' => 'City',
            $k === 'state' => 'State',
            in_array($k, ['zip', 'zipcode', 'postalcode', 'postcode'], true) => 'Zip',
            in_array($k, ['citystatezip', 'citystate', 'citystatezipcode'], true) => 'Csz',
            in_array($k, ['notes', 'note', 'comments', 'comment', 'relationship', 'relation'], true) => 'Relationship',
            default => null,
        };
        if ($f) $map[$i] = $f;
    }
    return $map;
}

/** Datei → Personen-Zeilen mit Abgleich (duplicate / similar / user) und vorgeschlagener Aktion. */
function patImportPreview(PDO $pdo, string $path, string $ext): array {
    $rows = patReadSheet($path, $ext);
    if (count($rows) < 2) throw new RuntimeException('The file has no data rows');
    $map = patHeaderMap($rows[0]);
    if (!array_intersect(['FirstName', 'LastName', 'Name', 'Email'], $map)) throw new RuntimeException('Could not find name or email columns in the first row');
    $idx = patIndex($pdo); $users = patUserIndex($pdo);
    $names = [];
    foreach ($pdo->query("SELECT id, FirstName, LastName FROM Patrons") as $r) $names[(int)$r['id']] = patName($r);
    $out = []; $seenKeys = []; $seenLast = [];
    foreach (array_slice($rows, 1) as $n => $r) {
        $p = ['FirstName' => '', 'LastName' => '', 'Email' => '', 'Phone' => '', 'Address' => '', 'City' => '', 'State' => '', 'Zip' => '', 'Relationship' => ''];
        foreach ($map as $i => $f) {
            $v = trim((string)($r[$i] ?? ''));
            if ($v === '') continue;
            if ($f === 'Name') { [$p['FirstName'], $p['LastName']] = patSplitName($v, ''); }
            elseif ($f === 'Csz') { [$c, $s, $z] = patSplitCsz($v); $p['City'] = $p['City'] ?: $c; $p['State'] = $p['State'] ?: $s; $p['Zip'] = $p['Zip'] ?: $z; }
            else $p[$f] = $v;
        }
        [$p['FirstName'], $p['LastName']] = patSplitName($p['FirstName'], $p['LastName']);
        if ($p['Email'] !== '' && !filter_var($p['Email'], FILTER_VALIDATE_EMAIL)) { $p['Relationship'] = trim($p['Relationship'] . ' (email: ' . $p['Email'] . ')'); $p['Email'] = ''; }
        if (patName($p) === 'Patron' && $p['Email'] === '') continue;    // leere Zeile
        $key = patKey($p['FirstName'], $p['LastName']);
        $hint = ''; $action = 'add'; $mergeId = 0;
        $mail = strtolower($p['Email']);
        if ($mail !== '' && isset($idx['mail'][$mail])) { $mergeId = $idx['mail'][$mail]; $action = 'merge'; $hint = 'Same email as ' . ($names[$mergeId] ?? '#' . $mergeId); }
        elseif ($key !== '' && !empty($idx['key'][$key])) { $mergeId = $idx['key'][$key][0]; $action = 'merge'; $hint = 'Already in Patrons: ' . ($names[$mergeId] ?? '#' . $mergeId); }
        elseif ($key !== '' && isset($seenKeys[$key])) { $action = 'merge'; $mergeId = -($seenKeys[$key] + 1); $hint = 'Same name as row ' . ($seenKeys[$key] + 1) . ' of this file'; }
        else {
            $ln = preg_replace('/[^a-z]/', '', strtolower($p['LastName']));
            foreach ($idx['last'][$ln] ?? [] as $cand) {
                $f = strtolower($p['FirstName']);
                if ($f !== '' && $cand['first'] !== '' && (str_starts_with($cand['first'], substr($f, 0, 3)) || str_starts_with($f, substr($cand['first'], 0, 3)))) { $hint = 'Similar: ' . ($names[$cand['id']] ?? '') . ' — merge if it is the same person'; $mergeId = $cand['id']; break; }
            }
        }
        if ($hint === '' && $p['LastName'] !== '') {
            $ln = preg_replace('/[^a-z]/', '', strtolower($p['LastName'])); $f = strtolower($p['FirstName']);
            foreach ($seenLast[$ln] ?? [] as [$row, $pf]) if ($f !== '' && $pf !== '' && (str_starts_with($pf, substr($f, 0, 3)) || str_starts_with($f, substr($pf, 0, 3)))) { $hint = 'Similar to row ' . $row . ' of this file — merge if it is the same person'; $mergeId = -$row; break; }
            $seenLast[$ln][] = [$n + 1, $f];
        }
        if ($key !== '' && !isset($seenKeys[$key])) $seenKeys[$key] = $n;
        $uid = patMatchUser($p, $users);
        $out[] = $p + ['row' => $n + 1, 'action' => $action, 'mergeId' => $mergeId, 'hint' => $hint, 'UserID' => $uid, 'UserName' => $uid ? ($users['names'][$uid] ?? '') : ''];
    }
    return ['rows' => $out, 'columns' => array_values(array_unique($map))];
}

// ============================================================
// VERLAUF, PLATZHALTER
// ============================================================

function patLog(PDO $pdo, int $id, string $kind, ?string $subject, ?string $body, string $by): void {
    $pdo->prepare("INSERT INTO PatronActivity (PatronID, Kind, Subject, Body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
        ->execute([$id, $kind, $subject !== null ? mb_substr($subject, 0, 255) : null, $body, patNow(), mb_substr($by, 0, 64)]);
}

/** Platzhalter für eine Person füllen (Spenden-Werte aus der Saison). */
function patFill(string $text, array $p, array $vars, array $gift): string {
    $rep = ['{first}' => patFirst($p), '{name}' => patName($p), '{display}' => patListName($p),
            '{amount}' => isset($gift['amount']) ? patMoney((float)$gift['amount']) : '', '{giftDate}' => !empty($gift['date']) ? church_format_day((string)$gift['date'], 'F j, Y') : '',
            '{total}' => isset($gift['total']) ? patMoney((float)$gift['total']) : '', '{season}' => $gift['season'] ?? '', '{level}' => $gift['level'] ?? 'friend of the Music Ministry',
            '{church}' => $vars['church'] ?? '', '{churchShort}' => $vars['churchShort'] ?? '', '{director}' => $vars['director'] ?? ''];
    return strtr($text, $rep);
}
