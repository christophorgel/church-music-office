<?php
/**
 * /practice/file.php — Dateien der Übungsseite, nur mit gültigem Token (api/practice-lib.php).
 *
 *   ?k=<Token>&f=<Files.id>&w=<WorksID>[&dl=1]  → Werk-Datei (PDF, MP3, MIDI …), nur wenn das Werk auf der Seite
 *                                                 der Person steht (nächste Probe, nächste Messe, Archiv)
 *   ?k=<Token>&s=<ServiceScores.id>[&dl=1]      → Chor-Mappe eines Dienstes der Seite
 *   ?k=<Token>&z=<WorksID>                       → alle Aufnahmen des Werks als ZIP
 *   ?k=<Token>&go=<ExternalLinks.id>[&beacon=1] → externen Link protokollieren und weiterleiten (beacon: nur loggen)
 *
 * Jede Auslieferung wird in PracticeHits protokolliert (Range-Folgeanfragen beim Spulen nicht doppelt).
 */
declare(strict_types=1);

header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Referrer-Policy: no-referrer');

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/practice-lib.php';
require_once __DIR__ . '/../api/rate-limiter.php';

function pfFail(int $code, string $msg): never {
    http_response_code($code);
    header('Content-Type: text/plain; charset=UTF-8');
    header('Cache-Control: no-store');
    exit($msg);
}

$token = (string)($_GET['k'] ?? '');
$limiter = new RateLimiter();
$rid = $limiter->getIdentifier('practice-page');
if (!$limiter->check($rid)['allowed']) pfFail(429, 'Too many attempts. Please wait a few minutes.');

$pdo = getDB();
$v = ppVerifyToken($pdo, $token);
if (!$v['ok']) {
    if ($v['why'] === 'invalid') $limiter->recordFailure($rid);
    $msg = ['replaced' => 'A newer practice link has been sent to you. Please use the link in your latest choir email.',
            'expired' => 'This link has expired. Please use the link from the latest choir email.'][$v['why']] ?? 'Link not valid.';
    pfFail(in_array($v['why'], ['expired', 'replaced'], true) ? 410 : 403, $msg);
}
$link = $v['link'];
$download = !empty($_GET['dl']);
// Beim Spulen schickt der Browser weitere Range-Anfragen: nur den Start zählen
$range = (string)($_SERVER['HTTP_RANGE'] ?? '');
$firstRequest = $range === '' || preg_match('/bytes=0-/', $range);

$sections = ppPageContent($pdo, $link);
$allowedWorks = [];
$allowedScores = [];
foreach ($sections as $sec) {
    foreach ($sec['works'] as $wid => $_) $allowedWorks[(int)$wid] = true;
    foreach ($sec['folders'] as $sid => $_) $allowedScores[(int)$sid] = true;
}

// ─────────────── Externer Link ───────────────
if (isset($_GET['go'])) {
    $lid = (int)$_GET['go'];
    $st = $pdo->prepare("SELECT id, WorksID, Url FROM ExternalLinks WHERE id = ?");
    $st->execute([$lid]);
    $l = $st->fetch(PDO::FETCH_ASSOC);
    if (!$l || !isset($allowedWorks[(int)$l['WorksID']]) || !preg_match('~^https?://~i', (string)$l['Url'])) pfFail(404, 'Link not found');
    ppLogHit($pdo, $link, 'video', (int)$l['WorksID'], (string)$l['Url']);
    if (!empty($_GET['beacon'])) { http_response_code(204); exit; }
    header('Cache-Control: no-store');
    header('Location: ' . $l['Url'], true, 302);
    exit;
}

// ─────────────── Chor-Mappe ───────────────
if (isset($_GET['s'])) {
    $sid = (int)$_GET['s'];
    if (!isset($allowedScores[$sid])) pfFail(403, 'This folder is not part of your practice page.');
    if ($firstRequest) ppLogHit($pdo, $link, 'folder', null, 'ServiceScores ' . $sid);
    ppStreamServiceScore($pdo, $sid, $download);
}

// ─────────────── Alle Aufnahmen eines Werks als ZIP ───────────────
if (isset($_GET['z'])) {
    $zw = (int)$_GET['z'];
    if (!isset($allowedWorks[$zw])) pfFail(403, 'This piece is not part of your practice page.');
    $title = '';
    foreach ($sections as $sec) if (isset($sec['works'][$zw])) { $title = $sec['works'][$zw]['title']; break; }
    ppLogHit($pdo, $link, 'download', $zw, 'all recordings (zip)');
    ppStreamRecordingsZip($pdo, $zw, $title);
}

// ─────────────── Werk-Datei ───────────────
$fid = (int)($_GET['f'] ?? 0);
$wid = (int)($_GET['w'] ?? 0);
if ($fid <= 0 || $wid <= 0) pfFail(400, 'Missing parameters');
if (!isset($allowedWorks[$wid])) pfFail(403, 'This piece is not part of your practice page.');
$st = $pdo->prepare("SELECT id, WorksID, FileName, FilePath, storage, drive_file_id FROM Files WHERE id = ? AND WorksID = ?");
$st->execute([$fid, $wid]);
$file = $st->fetch(PDO::FETCH_ASSOC);
if (!$file) pfFail(404, 'File not found');
$name = (string)($file['FileName'] ?: $file['FilePath']);
$kind = ppMediaKind($name);
if ($kind === '') pfFail(404, 'File not available');
if ($firstRequest) ppLogHit($pdo, $link, $kind === 'score' ? ($download ? 'download' : 'pdf') : $kind, $wid, $name);
ppStreamWorkFile($pdo, $file, $download);
