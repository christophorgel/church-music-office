<?php
/**
 * api/mail-archive.php — Archiv-Dateien als Mail-Anhang (Mail-Fenster modale/Email.js, „📚 From archive", 14.10.2026).
 *
 *   GET ?search=term → { works:[{id,title,composer,voicing,files}] }  wortweise UND wie die Archiv-Suche
 *   GET ?work=ID     → { work:{id,title,composer}, files:[{id,name,label,type,ext}] }
 *
 * Verschickt wird über mail-send.php (Payload archiveFiles:[Files.id]); dort werden die Dateien lokal
 * oder von Drive gelesen, Sammelband-Stücke auf ihren Seitenbereich geschnitten.
 * Zugriff: eingeloggt und ohne Ausnahme „keine Mails" — wie mail-send.php.
 */
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }
require_once __DIR__ . '/user-restrictions.php';
restrictionGuard('noEmail');
session_write_close();
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/opus-lib.php';
require_once __DIR__ . '/archive-search-lib.php';

function maOut(array $d): never { echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function maFail(string $msg, int $code = 400): never { http_response_code($code); maOut(['error' => $msg]); }

/** „Recording - Soprano (123).mp3" → „Soprano"; Werktitel vorn oder hinten weg (steht schon darüber) */
function maFileLabel(string $name, string $type, string $title): string {
    $n = preg_replace('/\.[a-z0-9]{2,8}$/i', '', $name);
    $n = preg_replace('/^(Recording|Rehearsal Track|Aufnahme|Übetrack|Uebetrack)\s*-\s*/iu', '', $n);
    $n = trim(preg_replace('/\s*\(\d+\)\s*$/', '', $n));
    if ($title !== '' && mb_stripos($n, $title) === 0) {
        $rest = trim(preg_replace('/^[\s\-–·:,]+/u', '', mb_substr($n, mb_strlen($title))));
        if ($rest !== '') $n = $rest;
    } elseif ($title !== '' && mb_strlen($n) > mb_strlen($title) && mb_strtolower(mb_substr($n, -mb_strlen($title))) === mb_strtolower($title)) {
        // „Full Score - Ave Verum" → „Full Score"
        $rest = trim(preg_replace('/[\s\-–·:,]+$/u', '', mb_substr($n, 0, -mb_strlen($title))));
        if ($rest !== '') $n = $rest;
    }
    return $n !== '' ? $n : ($type ?: 'File');
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') maFail('Only GET allowed', 405);
$pdo = getDB();
try {
    if (isset($_GET['search'])) {
        $rows = archiveSearchRows($pdo, archiveSearchWords((string)$_GET['search']), 30);
        if (!$rows) maOut(['works' => []]);
        $ids = array_map(fn($r) => (int)$r['id'], $rows);
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $st = $pdo->prepare("SELECT WorksID, COUNT(*) FROM Files WHERE WorksID IN ($ph) GROUP BY WorksID");
        $st->execute($ids);
        $counts = $st->fetchAll(PDO::FETCH_KEY_PAIR);
        $works = [];
        foreach ($rows as $r) {
            $works[] = ['id' => (int)$r['id'], 'title' => opusDisplayTitle($r['Opus'] ?? null, $r['Title']),
                'composer' => trim((string)$r['Composer']), 'voicing' => trim((string)($r['Voicing'] ?? '')),
                'files' => (int)($counts[$r['id']] ?? 0)];
        }
        maOut(['works' => $works]);
    }
    if (isset($_GET['work'])) {
        $st = $pdo->prepare(ARCHIVE_SEARCH_SELECT . " WHERE w.id = ?");
        $st->execute([(int)$_GET['work']]);
        $w = $st->fetch(PDO::FETCH_ASSOC) ?: maFail('Work not found', 404);
        $title = opusDisplayTitle($w['Opus'] ?? null, $w['Title']);
        $st = $pdo->prepare("SELECT f.id, f.FileName, f.FilePath, ft.Type FROM Files f
            LEFT JOIN FileTypes ft ON ft.id = f.FileTypes WHERE f.WorksID = ? ORDER BY ft.Type, f.FileName, f.id");
        $st->execute([(int)$w['id']]);
        $files = [];
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
            $name = basename((string)($f['FileName'] ?: $f['FilePath']));
            if ($name === '') continue;
            $type = trim((string)($f['Type'] ?? ''));
            $files[] = ['id' => (int)$f['id'], 'name' => $name, 'type' => $type,
                'label' => maFileLabel($name, $type, $title), 'ext' => strtolower(pathinfo($name, PATHINFO_EXTENSION))];
        }
        maOut(['work' => ['id' => (int)$w['id'], 'title' => $title, 'composer' => trim((string)$w['Composer'])], 'files' => $files]);
    }
    maFail('search or work required');
} catch (\Throwable $e) {
    error_log('[mail-archive] ' . $e->getMessage());
    maFail('Server error', 500);
}
