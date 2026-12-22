<?php
/**
 * api/score-import.php — Menü „Score Import" (seit 15.11.2026, nur oberster Admin): PDF mit Noten hochladen →
 * Notenerkennung (Audiveris) + KI-Textprüfung → Download als MusicXML und als Dorico-Datei auf Basis der Hymn-Vorlage.
 * Pipeline/Ablage: api/score-import-lib.php (olqa-data/score-import/, Test und Live teilen den Ordner).
 *
 * GET  ?action=list                         → { jobs[], template{} }
 * GET  ?action=status&id=                   → { job }
 * GET  ?action=file&id=&kind=pdf|page|musicxml|dorico[&page=N][&download=1]
 * GET  ?action=model&id=                    → { model } (für die Vorschau)
 * POST multipart action=upload, file        → { ok, id }   (PDF max. 8 MB oder TIFF max. 40 MB → wird in PDF umgewandelt) — startet die Pipeline im Hintergrund
 * POST multipart action=template, kind=melody|satb, file → { ok }  (Melodie = Hymn-Vorlage der Kirche, satb = Standardprojekt mit Chorsystem)
 * POST JSON {action: rerun, id}             → { ok }       (Pipeline neu, im Hintergrund)
 * POST JSON {action: save, id, fields}      → { ok, job }  (Titel/Kopfzeile/Credits ändern → Dateien neu bauen)
 * POST JSON {action: delete, id}            → { ok }
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/score-import-lib.php';
['user' => $user] = apiBootstrap(['topAdmin' => true, 'deny' => 'Score Import is only available to the top administrator', 'closeSession' => true, 'db' => false]);

function siOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function siFail(string $msg, int $code = 400): never { siOut(['error' => $msg], $code); }
function siPublic(array $m): array {
    $m['outputs'] = ['musicxml' => is_file(siJobDir($m['id']) . '/out.musicxml'), 'dorico' => is_file(siJobDir($m['id']) . '/out.dorico')];
    if (($m['status'] ?? '') === 'running' && time() - (int)($m['updated'] ?? 0) > 900) { $m['status'] = 'error'; $m['error'] = 'The job stopped unexpectedly — try “Run again”.'; }
    return $m;
}
function siTemplateInfo(string $kind = 'melody'): array {
    $p = siTemplatePath($kind);
    $nameFile = siBaseDir() . ($kind === 'satb' ? '/template-satb-name.txt' : '/template-name.txt');
    return is_file($p) ? ['exists' => true, 'size' => filesize($p), 'updated' => filemtime($p), 'name' => trim((string)@file_get_contents($nameFile)) ?: ($kind === 'satb' ? 'Choir template' : 'Hymn template')] : ['exists' => false];
}
/** Pipeline im Hintergrund starten: Antwort raus, dann weiterrechnen (Proxy kappt nach 60 s). */
function siStartBackground(string $id, int $uid, array $response): never {
    echo json_encode($response, JSON_UNESCAPED_UNICODE);
    if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
    ignore_user_abort(true);
    @set_time_limit(0);
    siRunPipeline($id, $uid);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'];
$uid = (int)($user['id'] ?? 0);
$in = ($method === 'POST' && empty($_FILES)) ? (json_decode((string)file_get_contents('php://input'), true) ?: []) : [];
$action = (string)($method === 'GET' ? ($_GET['action'] ?? 'list') : ($_POST['action'] ?? ($in['action'] ?? '')));

try {
    if ($method === 'GET') {
        switch ($action) {
            case 'list': {
                $jobs = [];
                foreach (glob(siBaseDir() . '/jobs/*/meta.json') ?: [] as $f) {
                    $m = json_decode((string)file_get_contents($f), true);
                    if (is_array($m) && !empty($m['id'])) $jobs[] = siPublic($m);
                }
                usort($jobs, fn($a, $b) => ($b['created'] ?? 0) <=> ($a['created'] ?? 0));
                siOut(['jobs' => $jobs, 'template' => siTemplateInfo('melody'), 'templateSatb' => siTemplateInfo('satb')]);
            }
            case 'status': {
                $dir = siJobDir((string)($_GET['id'] ?? ''));
                if (!is_file($dir . '/meta.json')) siFail('Job not found', 404);
                siOut(['job' => siPublic(siMeta($dir))]);
            }
            case 'model': {
                $dir = siJobDir((string)($_GET['id'] ?? ''));
                $f = is_file($dir . '/build.json') ? $dir . '/build.json' : $dir . '/final.json';
                if (!is_file($f)) siFail('Not ready yet', 404);
                siOut(['model' => json_decode((string)file_get_contents($f), true)]);
            }
            case 'file': {
                $id = (string)($_GET['id'] ?? '');
                $dir = siJobDir($id);
                $meta = siMeta($dir);
                $kind = (string)($_GET['kind'] ?? '');
                $base = siSafeName(($meta['title'] ?? '') ?: pathinfo((string)($meta['fileName'] ?? 'Score'), PATHINFO_FILENAME));
                [$path, $mime, $name] = match ($kind) {
                    'pdf' => [$dir . '/input.pdf', 'application/pdf', preg_replace('/\.tiff?$/i', '.pdf', (string)($meta['fileName'] ?? 'score.pdf'))],
                    'page' => [$dir . '/page-' . max(1, (int)($_GET['page'] ?? 1)) . '.png', 'image/png', 'page.png'],
                    'musicxml' => [$dir . '/out.musicxml', 'application/vnd.recordare.musicxml+xml', $base . '.musicxml'],
                    'dorico' => [$dir . '/out.dorico', 'application/octet-stream', $base . '.dorico'],
                    default => siFail('Unknown file'),
                };
                if (!is_file($path)) siFail('File not found', 404);
                header_remove('Content-Type');
                header('Content-Type: ' . $mime);
                header('Content-Length: ' . filesize($path));
                header('Cache-Control: private, max-age=60');
                $disp = (!empty($_GET['download']) || in_array($kind, ['musicxml', 'dorico'], true)) ? 'attachment' : 'inline';
                header('Content-Disposition: ' . $disp . '; filename="' . str_replace('"', '', preg_replace('/[^\x20-\x7e]/', '_', $name)) . '"; filename*=UTF-8\'\'' . rawurlencode($name));
                readfile($path);
                exit;
            }
        }
        siFail('Unknown action');
    }

    switch ($action) {
        case 'upload': {
            $f = $_FILES['file'] ?? null;
            if (!$f || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) siFail(($f['error'] ?? 0) === UPLOAD_ERR_INI_SIZE ? 'The file is too large' : 'Upload failed');
            $head = (string)file_get_contents($f['tmp_name'], false, null, 0, 5);
            $isTiff = in_array(substr($head, 0, 4), ["II*\0", "MM\0*"], true);
            if ($head !== '%PDF-' && !$isTiff) siFail('Please upload a PDF or TIFF file');
            if ($f['size'] > ($isTiff ? 40 : 8) * 1024 * 1024) siFail($isTiff ? 'The TIFF is larger than 40 MB' : 'The PDF is larger than 8 MB');
            $id = bin2hex(random_bytes(8));
            $dir = siJobDir($id);
            if (!@mkdir($dir, 0750, true)) siFail('Storage folder missing', 500);
            if ($isTiff) {
                if (!move_uploaded_file($f['tmp_name'], $dir . '/input.tif')) siFail('Could not store the TIFF', 500);
                try { siTiffToPdf($dir . '/input.tif', $dir . '/input.pdf'); }
                catch (Throwable $e) { array_map('unlink', glob($dir . '/*') ?: []); @rmdir($dir); siFail($e->getMessage()); }
            } elseif (!move_uploaded_file($f['tmp_name'], $dir . '/input.pdf')) siFail('Could not store the PDF', 500);
            siMetaSet($dir, ['id' => $id, 'fileName' => mb_substr(basename((string)$f['name']), 0, 160), 'created' => time(), 'user' => $uid,
                'userName' => (string)($user['name'] ?? $user['email'] ?? ''), 'status' => 'running', 'step' => 'Queued']);
            siStartBackground($id, $uid, ['ok' => true, 'id' => $id]);
        }
        case 'template': {
            $kind = (($_POST['kind'] ?? '') === 'satb') ? 'satb' : 'melody';
            $f = $_FILES['file'] ?? null;
            if (!$f || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) siFail('Upload failed');
            $zip = new ZipArchive();
            if ($zip->open($f['tmp_name']) !== true || $zip->locateName('score.dtn') === false) siFail('This is not a Dorico project (.dorico)');
            $zip->close();
            $tmp = siTemplatePath($kind) . '.new';
            if (!move_uploaded_file($f['tmp_name'], $tmp)) siFail('Could not store the template', 500);
            // Probe: die Vorlage muss sich mit einem Mini-Stück füllen lassen
            $probe = sys_get_temp_dir() . '/si-probe-' . bin2hex(random_bytes(4));
            $pn = fn($p, $st) => [['pos' => [0, 1], 'dur' => [4, 1], 'pitch' => $p, 'step' => $st, 'alter' => 0, 'lyrics' => []]];
            $probeSatb = $kind === 'satb' ? ['satb' => ['A' => $pn(55, 'G'), 'T' => $pn(52, 'E'), 'B' => $pn(48, 'C')]] : [];
            file_put_contents($probe . '.json', json_encode($probeSatb + ['title' => 'Probe', 'fifths' => 0, 'mode' => 'major', 'timeSigs' => [['pos' => [0, 1], 'num' => 4, 'den' => 4]],
                'pickup' => null, 'length' => [4, 1], 'clef' => 'G', 'notes' => [['pos' => [0, 1], 'dur' => [4, 1], 'pitch' => 60, 'step' => 'C', 'alter' => 0, 'lyrics' => [['line' => 0, 'text' => 'la', 'syllabic' => 'single']]]]]));
            try { siNode(array_merge(['build', $probe . '.json', $tmp, $probe], $kind === 'satb' && is_file(siTemplatePath('melody')) ? [siTemplatePath('melody')] : [])); }
            catch (\Throwable $e) { @unlink($tmp); siFail('This Dorico file cannot be used as a template: ' . $e->getMessage()); }
            finally { foreach (glob($probe . '*') ?: [] as $x) @unlink($x); }
            if (is_file(siTemplatePath($kind))) @rename(siTemplatePath($kind), siBaseDir() . '/template-' . $kind . '-' . time() . '.dorico');
            rename($tmp, siTemplatePath($kind));
            file_put_contents(siBaseDir() . ($kind === 'satb' ? '/template-satb-name.txt' : '/template-name.txt'), mb_substr(pathinfo((string)$f['name'], PATHINFO_FILENAME), 0, 120));
            siOut(['ok' => true, 'template' => siTemplateInfo('melody'), 'templateSatb' => siTemplateInfo('satb')]);
        }
        case 'rerun': {
            $id = (string)($in['id'] ?? '');
            $dir = siJobDir($id);
            if (!is_file($dir . '/input.pdf')) siFail('Job not found', 404);
            siMetaSet($dir, ['status' => 'running', 'step' => 'Queued', 'error' => null, 'overrides' => []]);
            siStartBackground($id, $uid, ['ok' => true, 'id' => $id]);
        }
        case 'save': {
            $id = (string)($in['id'] ?? '');
            $dir = siJobDir($id);
            if (!is_file($dir . '/final.json')) siFail('Job not ready', 409);
            $ov = [];
            foreach (['title', 'heading', 'subtitle', 'composer', 'lyricist', 'copyright'] as $k) if (isset($in['fields'][$k])) $ov[$k] = mb_substr(trim((string)$in['fields'][$k]), 0, 300);
            siMetaSet($dir, ['overrides' => $ov]);
            siOut(['ok' => true, 'job' => siPublic(siBuild($id))]);
        }
        case 'delete': {
            $id = (string)($in['id'] ?? '');
            $dir = siJobDir($id);
            if (!is_dir($dir)) siFail('Job not found', 404);
            $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
            foreach ($it as $x) $x->isDir() ? rmdir($x->getPathname()) : unlink($x->getPathname());
            rmdir($dir);
            siOut(['ok' => true]);
        }
    }
    siFail('Unknown action');
} catch (\Throwable $e) {
    error_log('[score-import] ' . $e->getMessage());
    siFail($e->getMessage(), 500);
}
