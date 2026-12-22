<?php
/**
 * api/archive-duplicates-lib.php — gemeinsame Duplikat-Erkennung fürs Archiv.
 *
 * Self-contained (KEIN Router, KEINE Ausgabe). Endpoint: api/archive-duplicates.php,
 * Tests: scripts/tests/test-archive-duplicates.php.
 *
 * Baut auf den Heuristiken aus archive-import-helpers.php auf (aiFindBySha1 / aiFindDuplicates:
 * SHA-1 exakt, normalisierter Titel + Komponist-Nachname, Opus-Schlüssel, gleiche Kategorie)
 * und ergänzt: Score + Grund je Kandidat, excludeWorkId, Stücke in Sammelbänden, Opus-Widerspruch
 * (gleicher Komponist, verschiedene Werkverzeichnis-Nummer = verschiedene Werke), Band-Widerspruch
 * (Volume V ≠ Volume VI, Heft 1 ≠ Heft 2 — aiVolumeConflict) und die Hymnen-Regel.
 *
 * Hymnen (Kategorie 4): gleicher Titel + gleiche Tune ist eine weitere AUSGABE desselben Liedes,
 * kein Duplikat (siehe Memory hymn-ausgaben-titel-tune) → reason 'same_hymn_edition', info:true.
 * Für Hymnen gibt es keine Fuzzy-Titel-Warnung; nur identische Datei (same_file) ist ein Duplikat.
 *
 * TODO (später, nicht in dieser Phase): api/archive-import.php sollte statt aiFindBySha1 +
 * aiFindDuplicates (analyzeUploads, analyzeFolderFile, checkDuplicate) archiveFindDuplicates()
 * aufrufen — das Antwortformat dort ({id,title,opus,composer,categoryId,files}) müsste der
 * ArchiveImporter dann auf {workId,…,reason,score} umstellen.
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/archive-import-helpers.php';

const ADUP_CAT_HYMNTUNE = 4;

/** Reason → Grund-Score (höher = stärker). */
const ADUP_SCORES = [
    'same_file'           => 100,
    'same_title_composer' => 90,
    'same_opus_composer'  => 85,
    'similar_title'       => 50,   // + Ähnlichkeit/Komponist, max. 80
    'same_hymn_edition'   => 20,   // nur Info
];

/** Hymnen-Titelschlüssel wie ModalLayoutRenderer.js sameHymnEntries(): klein, ohne Akzente/Satzzeichen. */
function adupHymnTitleKey(string $t): string {
    $t = mb_strtolower($t);
    if (class_exists('Normalizer')) {
        $t = (string)preg_replace('/\p{Mn}+/u', '', (string)Normalizer::normalize($t, Normalizer::FORM_D));
    }
    return trim((string)preg_replace('/[^\p{L}\p{N}]+/u', ' ', $t));
}

/** Eingabe vereinheitlichen (camelCase + snake_case + Kurzformen). */
function adupNormalizeInput(array $in): array {
    $pick = function (array $keys, $default = '') use ($in) {
        foreach ($keys as $k) if (isset($in[$k]) && $in[$k] !== '' && $in[$k] !== null) return $in[$k];
        return $default;
    };
    $sha1 = strtolower(trim((string)$pick(['sha1', 'Sha1'])));
    $md5  = strtolower(trim((string)$pick(['md5', 'driveMd5', 'md5Checksum'])));
    return [
        'sha1'          => preg_match('/^[a-f0-9]{40}$/', $sha1) ? $sha1 : '',
        'md5'           => preg_match('/^[a-f0-9]{32}$/', $md5) ? $md5 : '',
        'title'         => trim((string)$pick(['title', 'Title'])),
        'composerId'    => (int)$pick(['composerId', 'composer_id', 'ComposerID'], 0),
        'composerName'  => trim((string)$pick(['composerName', 'composer'])),
        'opus'          => trim((string)$pick(['opus', 'Opus'])),
        'categoryId'    => (int)$pick(['categoryId', 'category_id', 'CategoryID'], 0),
        'tuneId'        => (int)$pick(['tuneId', 'tune_id', 'TunesID'], 0),
        'excludeWorkId' => (int)$pick(['excludeWorkId', 'exclude_work_id'], 0),
        'limit'         => max(1, min(50, (int)$pick(['limit'], 10))),
        'includeFiles'  => !in_array((string)$pick(['includeFiles'], '1'), ['0', 'false', ''], true),
    ];
}

/** Gibt es die Spalte Files.Md5? (Stand 13.09.2026: nein → md5 wird ignoriert.) */
function adupHasMd5Column(PDO $pdo): bool {
    static $has = null;
    if ($has === null) {
        try { $has = (bool)$pdo->query("SHOW COLUMNS FROM Files LIKE 'Md5'")->fetch(); }
        catch (\Throwable $e) { $has = false; }
    }
    return $has;
}

/** Nachnamen-Varianten für den Komponisten-Filter ("Bach, J.S." → Bach; "Johann Sebastian Bach" → auch "Bach"). */
function adupComposerLastNames(PDO $pdo, int $composerId, string $composerName): array {
    $names = [];
    if ($composerId > 0) {
        $st = $pdo->prepare("SELECT LastName FROM Composer WHERE id = ?");
        $st->execute([$composerId]);
        $ln = trim((string)$st->fetchColumn());
        if ($ln !== '') $names[] = $ln;
    }
    $composerName = aiCleanComposer($composerName);
    if ($composerName !== '') {
        foreach (aiParseComposers($composerName) as [$first, $last]) {
            $last = trim($last);
            if ($last === '') continue;
            $names[] = $last;
            // "Vorname Nachname" ohne Komma → letztes Wort zusätzlich
            if ($first === '' && preg_match('/\s/u', $last)) {
                $parts = preg_split('/\s+/u', $last);
                $names[] = (string)end($parts);
            }
            break;   // nur der Hauptkomponist
        }
    }
    return array_values(array_unique(array_filter($names, fn($n) => mb_strlen($n) >= 2)));
}

/** Kandidat in die Ergebnisliste übernehmen (pro Werk nur der stärkste Grund, alle Gründe gesammelt). */
function adupAdd(array &$cands, array $row, string $reason, int $score, array $extra = []): void {
    $wid = (int)$row['id'];
    $isPiece = !empty($row['ParentWorkID']);
    if ($isPiece && $reason !== 'same_file') $score -= 10;   // Stück in einem Sammelband: etwas schwächer
    $c = [
        'workId'       => $wid,
        'title'        => (string)$row['Title'],
        'opus'         => (string)($row['Opus'] ?? ''),
        'composer'     => trim((string)($row['composer'] ?? '')),
        'composerId'   => $row['ComposerID'] !== null ? (int)$row['ComposerID'] : null,
        'category'     => (string)($row['category'] ?? ''),
        'categoryId'   => (int)($row['CategoryID'] ?? 0),
        'parentWorkId' => $isPiece ? (int)$row['ParentWorkID'] : null,
        'parentTitle'  => $isPiece ? (string)($row['parentTitle'] ?? '') : null,
        'isCollection' => (int)($row['IsCollection'] ?? 0) === 1,   // Sammelband: eine Einzeldatei darf ihn nicht ersetzen
        'reason'       => $reason,
        'reasons'      => [$reason],
        'score'        => max(1, min(100, $score)),
        'info'         => $reason === 'same_hymn_edition',
    ] + $extra;
    if (!isset($cands[$wid])) { $cands[$wid] = $c; return; }
    $old = $cands[$wid];
    $reasons = array_values(array_unique(array_merge($old['reasons'], [$reason])));
    if ($c['score'] > $old['score']) { $cands[$wid] = $c; }
    $cands[$wid]['reasons'] = $reasons;
    $cands[$wid]['info'] = $c['info'] && $old['info'];   // Info nur, solange KEIN Grund ein echter Verdacht ist
    foreach (['fileName', 'fileId'] as $k) if (!isset($cands[$wid][$k]) && isset($extra[$k])) $cands[$wid][$k] = $extra[$k];
}

/** Gemeinsamer SELECT-Kopf für Werke. */
function adupWorkSelect(): string {
    return "SELECT w.id, w.Title, w.Opus, w.ComposerID, w.CategoryID, w.ParentWorkID, w.TunesID, w.IsCollection,
                   TRIM(CONCAT(IFNULL(c.FirstName,''),' ',IFNULL(c.LastName,''))) AS composer,
                   cat.Category AS category, p.Title AS parentTitle
            FROM Works w
            LEFT JOIN Composer c ON c.id = w.ComposerID
            LEFT JOIN Category cat ON cat.id = w.CategoryID
            LEFT JOIN Works p ON p.id = w.ParentWorkID";
}

/**
 * Duplikat-Kandidaten für ein (neues) Werk bzw. eine Datei.
 *
 * @param array $input {sha1?, md5?|driveMd5?, title?, composerId?|composerName?, opus?, categoryId?,
 *                      tuneId?, excludeWorkId?, limit? (10), includeFiles? (true)}
 * @return array Liste, stärkste zuerst:
 *   [{workId, title, opus, composer, composerId, category, categoryId, parentWorkId, parentTitle,
 *     reason: 'same_file'|'same_title_composer'|'same_opus_composer'|'similar_title'|'same_hymn_edition',
 *     reasons[], score (1–100), info (true = nur Hinweis, kein Duplikat), fileName?, fileId?,
 *     files?:[{id,name,type,thumb}]}]
 */
function archiveFindDuplicates(PDO $pdo, array $input): array {
    $in = adupNormalizeInput($input);
    $ex = $in['excludeWorkId'];
    $cands = [];
    $excludeSql = $ex > 0 ? " AND w.id <> $ex AND (w.ParentWorkID IS NULL OR w.ParentWorkID <> $ex)" : '';

    // 1) Identische Datei (SHA-1, optional MD5)
    $hashConds = []; $hashParams = [];
    if ($in['sha1'] !== '') { $hashConds[] = 'f.Sha1 = ?'; $hashParams[] = $in['sha1']; }
    if ($in['md5'] !== '' && adupHasMd5Column($pdo)) { $hashConds[] = 'f.Md5 = ?'; $hashParams[] = $in['md5']; }
    if ($hashConds) {
        $st = $pdo->prepare(str_replace('SELECT w.id,', 'SELECT f.id AS fileId, f.FileName, w.id,', adupWorkSelect())
            . " JOIN Files f ON f.WorksID = w.id WHERE (" . implode(' OR ', $hashConds) . ")$excludeSql ORDER BY f.id LIMIT 20");
        $st->execute($hashParams);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
            adupAdd($cands, $r, 'same_file', ADUP_SCORES['same_file'], ['fileName' => (string)$r['FileName'], 'fileId' => (int)$r['fileId']]);
        }
    }

    // 2) Hymnen: gleiche Tune + gleicher Titel = weitere Ausgabe (nur Info)
    if ($in['title'] !== '' && $in['categoryId'] === ADUP_CAT_HYMNTUNE) {
        if ($in['tuneId'] > 0) {
            $key = adupHymnTitleKey($in['title']);
            $st = $pdo->prepare(adupWorkSelect() . " WHERE w.CategoryID = " . ADUP_CAT_HYMNTUNE . " AND w.TunesID = ?$excludeSql LIMIT 500");
            $st->execute([$in['tuneId']]);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
                if ($key !== '' && adupHymnTitleKey((string)$r['Title']) === $key) {
                    adupAdd($cands, $r, 'same_hymn_edition', ADUP_SCORES['same_hymn_edition']);
                }
            }
        }
    }
    // 3) Titel / Komponist / Opus (nicht für Hymnen)
    elseif ($in['title'] !== '') {
        adupFuzzyTitle($pdo, $in, $excludeSql, $cands);
    }

    $list = array_values($cands);
    usort($list, function ($a, $b) {
        return [$b['score'], $b['info'] ? 0 : 1] <=> [$a['score'], $a['info'] ? 0 : 1]
            ?: strcasecmp($a['title'], $b['title']) ?: $a['workId'] <=> $b['workId'];
    });
    $list = array_slice($list, 0, $in['limit']);
    if ($in['includeFiles'] && $list) adupAttachFiles($pdo, $list);
    return $list;
}

/** Fuzzy-Teil: gleiche Kategorie (wenn bekannt), gleicher Komponist-Nachname (wenn bekannt). */
function adupFuzzyTitle(PDO $pdo, array $in, string $excludeSql, array &$cands): void {
    $lastNames = adupComposerLastNames($pdo, $in['composerId'], $in['composerName']);
    $composerKnown = (bool)$lastNames;
    $normIn = aiNormTitle($in['title']);
    $opusIn = aiOpusKey($in['opus'] !== '' ? $in['opus'] : aiExtractOpus($in['title']));
    if ($normIn === '' && ($opusIn === '' || !$composerKnown)) return;

    $sql = adupWorkSelect() . " WHERE 1=1$excludeSql";
    $params = [];
    // Gleicher Titel in anderer Rubrik ist kein Duplikat (wie aiFindDuplicates). Ohne Kategorie:
    // alles außer Hymnen (für die gilt die Ausgaben-Regel oben).
    if ($in['categoryId'] > 0) { $sql .= " AND w.CategoryID = ?"; $params[] = $in['categoryId']; }
    else                       { $sql .= " AND (w.CategoryID IS NULL OR w.CategoryID <> " . ADUP_CAT_HYMNTUNE . ")"; }
    if ($composerKnown) {
        $sql .= " AND c.LastName IN (" . implode(',', array_fill(0, count($lastNames), '?')) . ") LIMIT 3000";
        $params = array_merge($params, $lastNames);
    } else {
        $sql .= " LIMIT 25000";
    }
    $st = $pdo->prepare($sql);
    $st->execute($params);

    $lenIn = mb_strlen($normIn);
    $volIn = aiVolumeKeys($in['title']);
    foreach ($st as $r) {
        // Anderer Band / anderes Heft derselben Reihe → nie ein Duplikat (auch nicht ueber das Opus).
        if ($volIn && aiVolumeConflict($volIn, aiVolumeKeys((string)$r['Title']))) continue;
        // Anderer Sonntag / anderes Fest / andere Nummer (Psalm, Akklamation, Proprium) → kein Duplikat
        if (aiOccasionConflict($in['title'], (string)$r['Title'])) continue;
        $nt = aiNormTitle((string)$r['Title']);
        $opusRow = aiOpusKey((string)$r['Opus'] !== '' ? (string)$r['Opus'] : aiExtractOpus((string)$r['Title']));
        // Gleicher Komponist, beide mit Werkverzeichnis-Nummer, aber verschieden → verschiedene Werke
        // (z. B. „Präludium und Fuge a-Moll BWV 543" vs. „… BWV 559").
        if ($composerKnown && $opusIn !== '' && $opusRow !== '' && $opusIn !== $opusRow) continue;
        $opusHit = $composerKnown && $opusIn !== '' && $opusIn === $opusRow;
        $sameComposerId = $in['composerId'] > 0 && (int)$r['ComposerID'] === $in['composerId'];

        $exact = $nt !== '' && $nt === $normIn;
        if ($composerKnown && $exact) {
            adupAdd($cands, $r, 'same_title_composer', ADUP_SCORES['same_title_composer'] + ($sameComposerId ? 4 : 0) + ($opusHit ? 4 : 0));
            continue;
        }
        if ($opusHit) {
            adupAdd($cands, $r, 'same_opus_composer', ADUP_SCORES['same_opus_composer'] + ($sameComposerId ? 4 : 0));
            continue;
        }
        if ($nt === '' || $normIn === '') continue;
        if ($exact) {   // gleicher Titel, Komponist unbekannt
            adupAdd($cands, $r, 'similar_title', 70);
            continue;
        }
        $contains = $lenIn >= 4 && mb_strlen($nt) >= 4 && (str_contains($nt, $normIn) || str_contains($normIn, $nt));
        similar_text($nt, $normIn, $pct);
        if (!$contains && $pct < 88) continue;
        $score = ADUP_SCORES['similar_title'] + ($composerKnown ? 15 : 0) + (int)max(0, min(15, round(($pct - 60) / 2.5)));
        adupAdd($cands, $r, 'similar_title', min(80, $score));
    }
}

/** Vorhandene Dateien je Kandidat (bei Stücken die des Sammelbands) inkl. Vorschau-URL. */
function adupAttachFiles(PDO $pdo, array &$list): void {
    $fst = $pdo->prepare("SELECT f.id, f.FileName, f.FilePath, f.storage, f.drive_file_id, ft.Type AS type_name
                          FROM Files f LEFT JOIN FileTypes ft ON ft.id = f.FileTypes
                          WHERE f.WorksID = ? ORDER BY f.id LIMIT 20");
    foreach ($list as &$c) {
        $wid = $c['parentWorkId'] ?: $c['workId'];
        $fst->execute([$wid]);
        $c['files'] = array_map(function ($f) use ($wid) {
            $thumb = '';
            if (($f['storage'] ?? '') === 'drive' && !empty($f['drive_file_id'])) {
                $thumb = '/api/score-thumb.php?drive=' . rawurlencode((string)$f['drive_file_id']);
            } elseif (!empty($f['FilePath'])) {
                $thumb = '/api/score-thumb.php?worksId=' . $wid . '&file=' . rawurlencode(basename((string)$f['FilePath']));
            }
            return ['id' => (int)$f['id'], 'name' => (string)$f['FileName'], 'type' => (string)($f['type_name'] ?? ''), 'thumb' => $thumb];
        }, $fst->fetchAll(PDO::FETCH_ASSOC));
    }
    unset($c);
}

/** Gibt es einen echten Duplikat-Verdacht (nicht nur Info)? Schwelle wie im UI: score >= 85. */
function archiveHasStrongDuplicate(array $candidates): bool {
    foreach ($candidates as $c) if (empty($c['info']) && (int)$c['score'] >= 85) return true;
    return false;
}
