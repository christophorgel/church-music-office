<?php
/**
 * /practice/index.php — Übungsseite für Chormitglieder (10.10.2026).
 *
 * Aufruf nur über den persönlichen Link aus der Mail (?k=<Token>, api/practice-lib.php). KEIN Login,
 * KEINE Session. Zeigt je Chor der Person: nächste Messe (nur die Chor-Mappe zum Laden), nächste Probe
 * (Stücke als Akkordeon) und links das gepflegte Archiv (Titel; Klick zeigt das Stück im Hauptbereich,
 * Zurück führt zur Übersicht; die Stücke der Termine der nächsten zwei Monate stehen automatisch darin) — jedes Stück mit Noten,
 * Aufnahmen, Übedateien und Videos.
 * Für Suchmaschinen gesperrt (robots.txt, X-Robots-Tag, meta), kein Referrer, kein Caching.
 * Jeder Aufruf wird protokolliert (PracticeHits), Dateien laufen über file.php mit demselben Token.
 */
declare(strict_types=1);

header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Referrer-Policy: no-referrer');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');   // seit 05.11.2026: Reiter „Practice" der Handy-App bettet die Seite ein
header("Content-Security-Policy: default-src 'self'; img-src 'self' https://i.ytimg.com data:; media-src 'self' blob:; frame-src https://www.youtube-nocookie.com; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/practice-lib.php';
require_once __DIR__ . '/../api/rate-limiter.php';

$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$C = church_identity();

/**
 * Farben und Logo der Instanz (wie index.php: APP_BRAND_COLOR, APP_LOGO) — OLQA-Blau statt Gold, Logo im Kopf.
 * Liefert ['css' => '<style>…</style>', 'logo' => URL|''].
 */
function ppBrand(): array {
    $hex = '';
    if (preg_match('/^#?([0-9a-f]{6})$/i', trim((string)($_ENV['APP_BRAND_COLOR'] ?? '')), $m)) $hex = '#' . strtoupper($m[1]);
    $logo = trim((string)($_ENV['APP_LOGO'] ?? ''));
    if ($logo !== '' && !preg_match('#^/[A-Za-z0-9_./-]+$#', $logo)) $logo = '';
    if ($logo !== '' && !is_file(__DIR__ . '/..' . $logo)) $logo = '';
    $css = '';
    if ($hex !== '') {
        [$r, $g, $b] = array_map('hexdec', str_split(substr($hex, 1), 2));
        $mix = fn(float $t, int $to) => sprintf('#%02X%02X%02X', round($r + ($to - $r) * $t), round($g + ($to - $g) * $t), round($b + ($to - $b) * $t));
        $css = '<style>:root{--gold:' . $hex . ';--gold-dark:' . $hex . ';--navy:' . $hex . ';--brand-rgb:' . "$r,$g,$b" . ';--brand-soft:' . $mix(0.9, 255) . '}'
            . '@media (prefers-color-scheme: dark){:root{--gold:' . $mix(0.45, 255) . ';--gold-dark:' . $mix(0.55, 255) . ';--navy:' . $mix(0.6, 255) . ';--brand-soft:' . $mix(0.75, 0) . '}}</style>';
    }
    return ['css' => $css, 'logo' => $logo];
}
$B = ppBrand();

function ppPage(int $code, string $title, string $msg, array $C): never {
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    $e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>'
        . $e($title) . '</title><link rel="stylesheet" href="practice.css?v=9">' . ppBrand()['css'] . '</head><body class="pp-msg">'
        . '<main class="pp-card pp-center">' . (ppBrand()['logo'] ? '<img class="pp-logo" src="' . $e(ppBrand()['logo']) . '" alt="' . $e($C['full']) . '">' : '<div class="pp-parish">' . $e($C['full']) . '</div>')
        . '<h1>' . $e($title) . '</h1><p>' . $e($msg) . '</p></main></body></html>';
    exit;
}

$token = (string)($_GET['k'] ?? '');
$limiter = new RateLimiter();
$rid = $limiter->getIdentifier('practice-page');
if (!$limiter->check($rid)['allowed']) ppPage(429, 'Too many attempts', 'Please wait a few minutes and try again.', $C);

$pdo = getDB();
$v = ppVerifyToken($pdo, $token);
if (!$v['ok']) {
    if ($v['why'] === 'replaced') ppPage(410, 'A newer link has been sent', 'You have received a newer practice link by email, so this one no longer works. Please open the link in your latest choir email.', $C);
    if ($v['why'] === 'expired') ppPage(410, 'This link has expired', 'Practice links are good until the next rehearsal. Please use the link from the latest choir email, or ask the music office for a new one.', $C);
    if ($v['why'] === 'inactive') ppPage(403, 'Account not active', 'Please contact the music office.', $C);
    $limiter->recordFailure($rid);
    ppPage(404, 'Link not valid', 'This link is not valid. Please use the link from your latest choir email.', $C);
}
$link = $v['link'];
$sections = ppPageContent($pdo, $link);
ppLogHit($pdo, $link, 'open');

$expires = (new DateTimeImmutable($link['ExpiresAt'], new DateTimeZone('UTC')));
$firstName = trim((string)$link['Vorname']);
$preview = $link['Source'] === 'preview';
$k = rawurlencode($token);
$fileUrl = fn(int $fileId, int $workId, bool $dl = false) => 'file.php?k=' . $k . '&f=' . $fileId . '&w=' . $workId . ($dl ? '&dl=1' : '');
$folderUrl = fn(int $scoreId, bool $dl = false) => 'file.php?k=' . $k . '&s=' . $scoreId . ($dl ? '&dl=1' : '');
$goUrl = fn(int $linkId) => 'file.php?k=' . $k . '&go=' . $linkId;
$zipUrl = fn(int $workId) => 'file.php?k=' . $k . '&z=' . $workId;

/**
 * Stimme eines Übetracks aus dem Label: „Soprano 1", „Kyrie – Alto 2", „T1", „Bass" → ['B', 0].
 * @return array{0: string, 1: int}|null  Gruppe S/A/T/B und Nummer (0 = ohne)
 */
function ppTrackVoice(string $label): ?array {
    $l = trim(preg_replace('/\s+/', ' ', $label));
    if (preg_match('/(?:^|[\s\-–—:,(])(Soprano|Sopran|Sop|Alto|Alt|Tenor|Bass|Bariton|Baritone)\.?\s*(1|2|3|I{1,3})?\)?$/iu', $l, $m)
        || preg_match('/^([SATB])\s*([1-3])?$/i', $l, $m)) {
        $g = strtoupper(substr($m[1], 0, 1));
        $n = $m[2] ?? '';
        $num = $n === '' ? 0 : (ctype_digit($n) ? (int)$n : strlen($n));
        return [$g, $num];
    }
    return null;
}

/**
 * Übetracks anordnen (Nutzerwunsch 10.10.2026): Stimmen immer S1 S2 A1 A2 T1 T2 B1 B2, zwei je Zeile, jede
 * Stimmgruppe in eigener Zeile; S+A bzw. T+B teilen sich eine Zeile, wenn beide nur einen Track haben
 * (SATB → „S A" / „T B"; S A1 A2 T B → „S" / „A1 A2" / „T B"). Gesamtaufnahmen vorn, Klavier/„Balanced" hinten.
 * @return array{0: array, 1: array<array>, 2: array}  [vorher, Zeilen, nachher]
 */
function ppTrackLayout(array $audio): array {
    $groups = ['S' => [], 'A' => [], 'T' => [], 'B' => []];
    $before = []; $after = [];
    foreach ($audio as $a) {
        $v = ppTrackVoice((string)$a['label']);
        if ($v) { $groups[$v[0]][] = $a + ['_n' => $v[1]]; continue; }
        if (preg_match('/piano|accomp|balanced|organ|instrument|karaoke|minus/i', (string)$a['label'])) $after[] = $a; else $before[] = $a;
    }
    foreach ($groups as &$g) usort($g, fn($x, $y) => $x['_n'] <=> $y['_n']);
    unset($g);
    $rows = [];
    foreach ([['S', 'A'], ['T', 'B']] as [$x, $y]) {
        if (count($groups[$x]) === 1 && count($groups[$y]) === 1) { $rows[] = [$groups[$x][0], $groups[$y][0]]; continue; }
        foreach ([$x, $y] as $k) foreach (array_chunk($groups[$k], 2) as $chunk) $rows[] = $chunk;
    }
    return [$before, $rows, $after];
}

/** Inhalt einer Stück-Karte (Noten, Aufnahmen, Videos) */
function ppCardBody(array $w, callable $e, callable $fileUrl, callable $goUrl, callable $zipUrl): string {
    $has = $w['scores'] || $w['audio'] || $w['video'] || $w['files'] || $w['links'];
    if (!$has) return '<div class="pp-none">No files for this piece yet.</div>';
    $h = '';
    $recN = count($w['audio']) + count($w['video']);
    if ($w['scores'] || $w['files'] || $recN) {
        $h .= '<div class="pp-chips">';
        foreach ($w['scores'] as $s) {
            $h .= '<span class="pp-chipgrp"><a class="pp-chip" href="' . $e($fileUrl((int)$s['fileId'], (int)$w['id'])) . '" target="_blank" rel="noopener noreferrer">📄 ' . $e($s['label']) . '</a>'
                . '<a class="pp-chip pp-chip-dl" href="' . $e($fileUrl((int)$s['fileId'], (int)$w['id'], true)) . '" title="Download" aria-label="Download ' . $e($s['label']) . '">⬇</a></span>';
        }
        if ($recN) {
            $h .= '<a class="pp-chip" href="' . $e($zipUrl((int)$w['id'])) . '" title="Download all recordings of this piece as a zip file">⬇ Recordings' . ($recN > 1 ? ' (' . $recN . ')' : '') . '</a>';
        }
        foreach ($w['files'] as $f) {
            $h .= '<a class="pp-chip pp-chip-file" href="' . $e($fileUrl((int)$f['fileId'], (int)$w['id'], true)) . '">🎼 ' . $e($f['label']) . '</a>';
        }
        $h .= '</div>';
    }
    $player = fn(array $a) => '<div class="pp-audio"><div class="pp-audio-label"><span>🎧 ' . $e($a['label']) . '</span></div>'
        . '<audio controls preload="none" src="' . $e($fileUrl((int)$a['fileId'], (int)$w['id'])) . '"></audio></div>';
    [$before, $rows, $after] = ppTrackLayout($w['audio']);
    foreach ($before as $a) $h .= $player($a);
    if ($rows) {
        $h .= '<div class="pp-tracks">';
        foreach ($rows as $row) $h .= '<div class="pp-tracks-row">' . implode('', array_map($player, $row)) . '</div>';
        $h .= '</div>';
    }
    if ($after) $h .= '<div class="pp-tracks"><div class="pp-tracks-row">' . implode('', array_map($player, $after)) . '</div></div>';
    foreach ($w['video'] as $vf) {
        $h .= '<div class="pp-audio"><div class="pp-audio-label"><span>🎬 ' . $e($vf['label']) . '</span></div>'
            . '<video controls preload="none" playsinline src="' . $e($fileUrl((int)$vf['fileId'], (int)$w['id'])) . '"></video></div>';
    }
    foreach ($w['links'] as $l) {
        if ($l['youtube']) {
            $h .= '<div class="pp-yt" data-yt="' . $e($l['youtube']) . '" data-log="' . $e($goUrl((int)$l['linkId'])) . '" role="button" tabindex="0" aria-label="Play video">'
                . '<img loading="lazy" src="https://i.ytimg.com/vi/' . $e($l['youtube']) . '/hqdefault.jpg" alt="">'
                . '<span class="pp-play">▶</span><span class="pp-yt-cap">Watch on YouTube</span></div>';
        } else {
            $h .= '<div class="pp-chips"><a class="pp-chip" href="' . $e($goUrl((int)$l['linkId'])) . '" target="_blank" rel="noopener noreferrer">🔗 ' . $e($l['host'] ?: 'Link') . '</a></div>';
        }
    }
    return $h;
}

/** Schild für Stücke, die nur die Section Leaders singen (29.11.2026) */
function ppSlBadge(): string {
    return '<span class="pp-badge-sl" title="Only the section leaders sing this piece">Section Leaders only</span>';
}

/** Inhalt einer Probe: Notiz, Mappe, Stücke */
function ppRehearsalBody(array $r, array $works, callable $e, callable $fileUrl, callable $folderUrl, callable $goUrl, callable $zipUrl): string {
    $h = ppFolderHtml($r['folder'], $e, $folderUrl, 'Service music for this rehearsal');
    if (!$r['pieces']) $h .= '<p class="pp-none">The rehearsal plan is not published yet. Check back after the next email.</p>';
    foreach ($r['pieces'] as $p) {
        $t = $p['from'] ? appFormatTime12($p['from']) . ($p['to'] ? ' – ' . appFormatTime12($p['to']) : '') : '';
        $h .= ppCard($works[$p['workId']], ['time' => $t, 'slOnly' => !empty($p['slOnly'])], $e, $fileUrl, $goUrl, $zipUrl);
    }
    return $h;
}

/** Aufklappbare Stück-Karte: Titel sichtbar, Inhalt auf Klick */
function ppCard(array $w, array $opts, callable $e, callable $fileUrl, callable $goUrl, callable $zipUrl): string {
    $meta = array_filter([$w['composer'], $w['voicing'], $w['hymnNumber'] !== '' ? '#' . $w['hymnNumber'] : '']);
    $n = count($w['scores']) + count($w['audio']) + count($w['video']) + count($w['files']) + count($w['links']);
    $h = '<details class="pp-piece" id="w' . (int)$w['id'] . '"><summary>';
    $h .= '<span class="pp-sum-main">';
    if (!empty($opts['time'])) $h .= '<span class="pp-slot">' . $e($opts['time']) . '</span>';
    $h .= '<span class="pp-title">' . $e($w['title']) . (!empty($opts['slOnly']) ? ' ' . ppSlBadge() : '') . '</span>';
    if ($meta) $h .= '<span class="pp-meta">' . $e(implode(' · ', $meta)) . '</span>';
    $h .= '</span><span class="pp-sum-side">' . ($n ? '' : '<span class="pp-icons pp-dim">no files</span>') . '<span class="pp-chev">›</span></span>';
    $h .= '</summary><div class="pp-piece-body">';
    if (!empty($opts['note'])) $h .= '<div class="pp-note">💬 ' . nl2br($e($opts['note'])) . '</div>';
    $h .= ppCardBody($w, $e, $fileUrl, $goUrl, $zipUrl);
    return $h . '</div></details>';
}

function ppFolderHtml(?array $folder, callable $e, callable $folderUrl, string $label): string {
    if (!$folder) return '';
    return '<div class="pp-folder"><span class="pp-folder-ic">📁</span><div class="pp-folder-txt"><b>' . $e($label) . '</b><span>' . $e($folder['title']) . ($folder['size'] ?? 0 ? ' · ' . round(((int)$folder['size']) / 1048576, 1) . ' MB' : '') . '</span></div>'
        . '<a class="pp-chip" href="' . $e($folderUrl((int)$folder['scoreId'])) . '" target="_blank" rel="noopener noreferrer">Open</a>'
        . '<a class="pp-chip pp-chip-dl" href="' . $e($folderUrl((int)$folder['scoreId'], true)) . '" aria-label="Download folder">⬇</a></div>';
}

header('Content-Type: text/html; charset=UTF-8');
?><!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>Choir Practice — <?= $e($C['name']) ?></title>
<link rel="stylesheet" href="practice.css?v=10">
<?= $B['css'] ?>
</head>
<body>
<header class="pp-header">
    <div class="pp-head-inner">
    <?php if ($B['logo']): ?><img class="pp-logo" src="<?= $e($B['logo']) ?>" alt="<?= $e($C['full']) ?>"><?php else: ?><div class="pp-parish"><?= $e($C['full']) ?></div><?php endif; ?>
    <div class="pp-head-text">
    <h1>Choir Practice</h1>
    <p class="pp-hello"><?= $firstName !== '' ? 'Hi ' . $e($firstName) . ', ' : '' ?>here is everything to prepare for our next Mass and rehearsal.</p>
    <?php if ($preview): ?><div class="pp-preview">Preview · this is how members see their page</div><?php endif; ?>
    </div>
    </div>
</header>

<main class="pp-main">
<?php if (!$sections): ?>
    <section class="pp-card pp-center"><h2>Nothing to practice yet</h2><p>You are not in a choir with a practice page at the moment. Please contact the music office if that seems wrong.</p></section>
<?php endif; ?>
<?php foreach ($sections as $sec):
    $works = $sec['works']; $cid = $sec['choir']['id']; $many = count($sections) > 1; ?>
    <?php if ($many): ?><h2 class="pp-choir" style="--c:<?= $e($sec['choir']['color'] ?: '#CC9500') ?>"><?= $e($sec['choir']['name']) ?></h2><?php endif; ?>
    <?php if ($sec['intro'] !== ''): ?><div class="pp-card pp-intro"><?= nl2br($e($sec['intro'])) ?></div><?php endif; ?>

    <nav class="pp-nav" aria-label="Sections">
        <a href="#mass<?= $cid ?>">Mass</a><a href="#reh<?= $cid ?>">Rehearsal</a><a href="#arch<?= $cid ?>">Archive</a>
    </nav>

    <div class="pp-layout">
    <div class="pp-content">
    <div class="pp-default" id="home<?= $cid ?>">
    <section class="pp-card pp-mass" id="mass<?= $cid ?>">
        <div class="pp-sec-head"><span class="pp-kicker">Next Mass</span>
        <?php if ($sec['service']): $s = $sec['service']; ?>
            <h2><?= $e(ppFmtDayLong($s['date'])) ?><?= $s['time'] ? ' · ' . $e($s['time']) : '' ?></h2>
            <p class="pp-sub"><?= $e($s['title']) ?><?= $s['warmUp'] ? ' · warm-up ' . $e($s['warmUp']) : '' ?></p>
        </div>
            <?php if ($s['folder']): ?>
                <?= ppFolderHtml($s['folder'], $e, $folderUrl, 'Choir folder · all music for this Mass') ?>
            <?php else: ?>
                <p class="pp-none">The choir folder for this Mass is not ready yet. Check back after the next email.</p>
            <?php endif; ?>
        <?php else: ?>
            <h2>No Mass scheduled</h2></div>
        <?php endif; ?>
    </section>

    <section class="pp-card" id="reh<?= $cid ?>">
        <?php if (count($sec['rehearsals']) > 1): /* Ausnahme Dezember 2026: alle Proben, eingeklappt, nur eine offen */ ?>
        <div class="pp-sec-head"><span class="pp-kicker">Next rehearsals</span>
            <h2><?= count($sec['rehearsals']) ?> rehearsals planned</h2>
            <p class="pp-sub pp-tap">Tap a rehearsal to see its pieces.</p>
        </div>
            <?php foreach ($sec['rehearsals'] as $r): ?>
            <details class="pp-reh" name="reh<?= $cid ?>">
                <summary><span class="pp-sum-main"><span class="pp-title"><?= $e(ppFmtDayLong($r['date'])) ?><?= $r['time'] ? ' · ' . $e($r['time']) : '' ?></span>
                    <span class="pp-meta"><?= count($r['pieces']) ? count($r['pieces']) . ' piece' . (count($r['pieces']) === 1 ? '' : 's') : 'plan not published yet' ?><?= $r['note'] !== '' ? ' · ' . $e($r['note']) : '' ?></span></span>
                    <span class="pp-sum-side"><span class="pp-chev">›</span></span></summary>
                <div class="pp-reh-body"><?= ppRehearsalBody($r, $works, $e, $fileUrl, $folderUrl, $goUrl, $zipUrl) ?></div>
            </details>
            <?php endforeach; ?>
        <?php else: ?>
        <div class="pp-sec-head"><span class="pp-kicker">Next rehearsal</span>
        <?php if ($sec['rehearsal']): $r = $sec['rehearsal']; ?>
            <h2><?= $e(ppFmtDayLong($r['date'])) ?><?= $r['time'] ? ' · ' . $e($r['time']) : '' ?></h2>
            <?php if ($r['note'] !== ''): ?><p class="pp-sub"><?= nl2br($e($r['note'])) ?></p><?php endif; ?>
            <?php if ($r['pieces']): ?><p class="pp-sub pp-tap">Tap a piece for scores, recordings and videos.</p><?php endif; ?>
        </div>
            <?= ppRehearsalBody($r, $works, $e, $fileUrl, $folderUrl, $goUrl, $zipUrl) ?>
        <?php else: ?>
            <h2>No rehearsal scheduled</h2></div>
        <?php endif; ?>
        <?php endif; ?>
    </section>
    </div>

    <?php foreach ($sec['archive'] as $a): $w = $works[$a['workId']];
        $meta = array_filter([$w['composer'], $w['voicing'], $w['hymnNumber'] !== '' ? '#' . $w['hymnNumber'] : '']); ?>
    <section class="pp-card pp-arch-view" id="a<?= $cid ?>-<?= (int)$w['id'] ?>" hidden>
        <a class="pp-back" href="#home<?= $cid ?>">‹ Back to Mass &amp; rehearsal</a>
        <div class="pp-sec-head">
            <h2 class="pp-arch-title"><?= $e($w['title']) ?><?php if (!empty($a['slOnly'])): ?> <?= ppSlBadge() ?><?php endif; ?><?php if ($meta): ?> <span class="pp-arch-meta"><?= $e(implode(' · ', $meta)) ?></span><?php endif; ?></h2>
        </div>
        <?php if (!empty($a['tagDate'])): ?><div class="pp-when"><?= $a['tagKind'] === 'Mass' ? '⛪' : ($a['tagKind'] === 'Concert' ? '🎻' : '📅') ?> <?= $e($a['tagKind']) ?> · <?= $e(ppFmtDayLong($a['tagDate'])) ?></div><?php endif; ?>
        <?= ppCardBody($w, $e, $fileUrl, $goUrl, $zipUrl) ?>
    </section>
    <?php endforeach; ?>
    </div>

    <aside class="pp-side">
    <a class="pp-card pp-tile pp-tile-home" href="#home<?= $cid ?>" data-home="<?= $cid ?>" aria-current="page">
        <span class="pp-tile-ic">📅</span>
        <span class="pp-sum-main"><span class="pp-title">Next week</span><span class="pp-meta">Mass &amp; rehearsal<?php if ($sec['service']): ?> · <?= $e(ppFmtDay($sec['service']['date'])) ?><?php endif; ?></span></span>
        <span class="pp-chev">›</span>
    </a>
    <section class="pp-card" id="arch<?= $cid ?>">
        <div class="pp-sec-head"><span class="pp-kicker">Practice archive</span><h2>Keep working on</h2>
            <?php if ($sec['archive']): ?><p class="pp-sub pp-tap">Tap a title to open it.</p><?php endif; ?></div>
        <?php if (!$sec['archive']): ?><p class="pp-none">Nothing in the archive yet.</p><?php endif; ?>
        <?php foreach ($sec['archive'] as $a): $w = $works[$a['workId']];
            $meta = array_filter([$w['composer'], $w['voicing']]);
            ?>
        <a class="pp-arch-link" href="#a<?= $cid ?>-<?= (int)$w['id'] ?>">
            <span class="pp-sum-main"><span class="pp-title"><?= $e($w['title']) ?><?php if (!empty($a['slOnly'])): ?> <?= ppSlBadge() ?><?php endif; ?></span><?php if ($meta): ?><span class="pp-meta"><?= $e(implode(' · ', $meta)) ?></span><?php endif; ?></span>
            <span class="pp-sum-side"><span class="pp-chev">›</span></span>
        </a>
        <?php endforeach; ?>
    </section>
    </aside>
    </div>
<?php endforeach; ?>
</main>

<footer class="pp-footer">
    <p>This page is private and valid until <b><?= $e(ppFmtWhen($expires)) ?></b>. Please don't share the link — every member receives their own.</p>
    <?php if ($C['address'] !== ''): ?><p class="pp-addr"><?= $e($C['address']) ?></p><?php endif; ?>
</footer>

<script>
(function () {
    // YouTube erst auf Klick laden (schnelle Seite, kein Tracking durch Google vorher); Klick protokollieren.
    function play(el) {
        var id = el.getAttribute('data-yt'), log = el.getAttribute('data-log');
        if (log && navigator.sendBeacon) { try { navigator.sendBeacon(log + '&beacon=1'); } catch (e) {} }
        var f = document.createElement('iframe');
        // YouTube verlangt eine Herkunft (sonst Fehler 153 „Video player configuration error“, 05.11.2026).
        // Nur die Domain (strict-origin), nie die Adresse mit dem persönlichen Token — der Rest der Seite bleibt no-referrer.
        f.referrerPolicy = 'strict-origin';
        f.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0&playsinline=1&origin=' + encodeURIComponent(location.origin);
        f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        f.setAttribute('allowfullscreen', '');
        f.title = 'Video';
        el.replaceWith(f);
        f.className = 'pp-yt-frame';
    }
    document.querySelectorAll('.pp-yt').forEach(function (el) {
        el.addEventListener('click', function () { play(el); });
        el.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); play(el); } });
    });
    // Nur ein Player gleichzeitig
    document.addEventListener('play', function (ev) {
        document.querySelectorAll('audio, video').forEach(function (m) { if (m !== ev.target) m.pause(); });
    }, true);
    // Archiv: Titel links öffnet das Stück im Hauptbereich (#a<choir>-<work>), „Back" oder Browser-Zurück → Übersicht
    function showHash() {
        var h = location.hash || '';
        var m = h.match(/^#a(\d+)-(\d+)$/);
        document.querySelectorAll('.pp-arch-view').forEach(function (v) { v.hidden = true; v.querySelectorAll('audio, video').forEach(function (p) { p.pause(); }); });
        document.querySelectorAll('.pp-default').forEach(function (d) { d.hidden = false; });
        document.querySelectorAll('.pp-arch-link').forEach(function (a) { a.classList.toggle('active', a.getAttribute('href') === h); });
        // Kachel „Next week": ausgegraut, solange die Übersicht zu sehen ist
        document.querySelectorAll('.pp-tile-home').forEach(function (t) {
            var here = !m || m[1] !== t.getAttribute('data-home');
            t.classList.toggle('current', here);
            t.setAttribute('aria-current', here ? 'page' : 'false');
        });
        if (!m) return;
        var view = document.getElementById(h.slice(1));
        var home = document.getElementById('home' + m[1]);
        if (!view || !home) return;
        home.hidden = true;
        view.hidden = false;
        if (window.innerWidth < 900) view.scrollIntoView({ block: 'start' });
        else window.scrollTo({ top: 0 });
    }
    window.addEventListener('hashchange', showHash);
    showHash();
    document.querySelectorAll('.pp-back').forEach(function (b) {
        b.addEventListener('click', function (ev) { ev.preventDefault(); history.length > 1 ? history.back() : (location.hash = ''); });
    });
    // Proben-Akkordeon (Dezember 2026): immer nur eine Probe offen (Fallback für Browser ohne <details name>)
    document.querySelectorAll('details.pp-reh').forEach(function (d) {
        d.addEventListener('toggle', function () {
            if (!d.open) { d.querySelectorAll('audio, video').forEach(function (m) { m.pause(); }); return; }
            document.querySelectorAll('details.pp-reh').forEach(function (o) { if (o !== d && o.getAttribute('name') === d.getAttribute('name')) o.open = false; });
        });
    });
    // Zugeklapptes Stück: Player anhalten
    document.querySelectorAll('details.pp-piece').forEach(function (d) {
        d.addEventListener('toggle', function () { if (!d.open) d.querySelectorAll('audio, video').forEach(function (m) { m.pause(); }); });
    });
})();
</script>
</body>
</html>
