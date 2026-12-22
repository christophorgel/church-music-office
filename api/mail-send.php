<?php
require_once __DIR__ . '/file-type-names.php';
/**
 * api/mail-send.php — Kantoren-/Service-Mail-Versand via Gmail API.
 *
 * Payload:
 *   { kantorEmails: [], ccEmails: [], bccEmails: [], emailSubject, emailBodyHtml, emailBodyText,
 *     pdfUrls: [], pdfUrl, pdfFile: <base64>, pdfFileName, attachments: [{data,name,mime}], archiveFiles: [Files.id] }
 *
 * Anhänge werden SERVER-seitig gebaut:
 *   - pdfUrls/pdfUrl → eigene Dateien LOKAL gelesen (uploads/<worksId>/…, /uploads/temp-pdfs/…,
 *                      occFile); externe URLs per HTTPS-Fallback (%%TOKEN%% → AUTOMATION_DOWNLOAD_TOKEN)
 *   - pdfFile        → base64-dekodiert
 *   - alle PDFs → zu EINER Datei zusammengeführt (PdfMerger), dann via GmailClient versendet.
 *
 * Log: logs/mail.log (Empfänger + Betreff + Ergebnis — KEINE Mail-Bodies).
 */

require_once __DIR__ . '/security-headers.php';

header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('POST, OPTIONS', 'Content-Type, X-CSRF-Token')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'Only POST allowed']));
}

// Auth check (gleiches Muster wie hooks.php)
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'Not authenticated']));
}
// Ausnahme „keine Mails" (Benutzer.Restrictions, z. B. Bulletin-Rolle)
require_once __DIR__ . '/user-restrictions.php';
restrictionGuard('noEmail');
$sessionUserEmail = $_SESSION['user']['email'] ?? '?';

// CSRF: schreibender Endpunkt (löst externen Mail-Versand aus)
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
// Session-Lock VOR den langen externen Calls (Downloads + Gmail API) freigeben
session_write_close();

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/GmailClient.php';
require_once __DIR__ . '/PdfMerger.php';

function mailSendLog(string $line): void {
    $logDir = __DIR__ . '/../logs';
    if (!is_dir($logDir)) @mkdir($logDir, 0755, true);
    @file_put_contents($logDir . '/mail.log', church_log_stamp() . ' ' . $line . "\n", FILE_APPEND);
}

function mailSendFail(int $code, string $error, array $extra = []): never {
    http_response_code($code);
    die(json_encode(array_merge(['success' => false, 'error' => $error], $extra)));
}

// ─────────────── Payload (Kantoren-Mail-Flow) ───────────────

$input = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($input)) {
    mailSendFail(400, 'Invalid JSON payload');
}

// To/Cc/Bcc (mail-send-policy.php); reine Cc/Bcc-Mail → Absender im To
require_once __DIR__ . '/mail-send-policy.php';
['to' => $recipients, 'cc' => $ccRecipients, 'bcc' => $bccRecipients, 'invalid' => $invalidRecipients]
    = mailSendRecipientLists($input, $sessionUserEmail);
if ($invalidRecipients) {
    mailSendFail(400, 'Invalid Cc/Bcc address: ' . implode(', ', $invalidRecipients), ['code' => 'INVALID_RECIPIENT']);
}
if (!$recipients) {
    mailSendFail(400, 'No valid recipients (kantorEmails)');
}
$allRecipients = array_merge($recipients, $ccRecipients, $bccRecipients);
// logs/mail.log: Bcc nur als Anzahl (OLQA hat kein Mail-Protokoll — Bcc-Adressen werden nirgends geloggt)
$logRecipients = mailSendRecipientsForLog($recipients, $ccRecipients, $bccRecipients);
/** Bcc-Adressen aus Text für logs/mail.log entfernen (Fehlermeldungen des Providers nennen Empfänger). */
$logMaskBcc = fn(string $text): string => mailSendMaskAddresses($text, $bccRecipients);

$subject  = trim((string)($input['emailSubject'] ?? ''));
$bodyHtml = (string)($input['emailBodyHtml'] ?? '');
$bodyText = (string)($input['emailBodyText'] ?? '');
if ($subject === '' || ($bodyHtml === '' && $bodyText === '')) {
    mailSendFail(400, 'emailSubject and emailBodyHtml/emailBodyText required');
}

// Empfänger-Recht: ohne Admin/Services nur an interne Adressen (api/mail-send-policy.php), auch in Cc/Bcc.
$senderPermissions = $_SESSION['user']['permissions'] ?? [];
if (!mailSendCanMailAnyone($senderPermissions)) {
    try {
        require_once __DIR__ . '/db.php';
        $internal = getDB()->query("SELECT Email FROM Benutzer WHERE Aktiv = 1 AND Email IS NOT NULL AND Email <> ''")
            ->fetchAll(PDO::FETCH_COLUMN);
        $internal = array_merge($internal, mailSendSplitAddresses((string)AppConfig::instance()->get('admin_email', '')));
    } catch (\Throwable $e) {
        error_log('[mail-send] recipient check failed: ' . $e->getMessage());
        mailSendFail(503, 'Could not verify recipients. Please try again.');
    }
    $blocked = mailSendDisallowedRecipients($allRecipients, $senderPermissions, $internal);
    if ($blocked) {
        mailSendLog("DENIED from=$sessionUserEmail " . mailSendBlockedForLog($blocked, $bccRecipients)
            . " (external recipient without Services/Admin)");
        mailSendFail(403, 'You can only email registered users. Ask an admin to send mail to other addresses.', ['code' => 'RECIPIENT_NOT_ALLOWED']);
    }
}

// ─────────────── Anhänge server-seitig bauen ───────────────

/**
 * Erlaubt nur URLs auf eigenen Hosts (SSRF-Schutz) und ersetzt den
 * Make.com-Token-Platzhalter %%TOKEN%% durch AUTOMATION_DOWNLOAD_TOKEN.
 */
function mailSendResolvePdfUrl(string $url): ?string {
    // Nur die eigene Adresse (Konfiguration, nicht der vom Client setzbare Host-Header).
    $allowedHosts = array_filter([
        strtolower((string)parse_url((string)(church_identity()['url'] ?? ''), PHP_URL_HOST)),
    ]);
    $host = strtolower((string)(parse_url($url, PHP_URL_HOST) ?? ''));
    $scheme = strtolower((string)(parse_url($url, PHP_URL_SCHEME) ?? ''));
    if ($scheme !== 'https' || !in_array($host, $allowedHosts, true)) {
        return null;
    }
    if (strpos($url, '%%TOKEN%%') !== false) {
        $token = $_ENV['AUTOMATION_DOWNLOAD_TOKEN'] ?? '';
        if ($token === '') return null;
        $url = str_replace('%%TOKEN%%', rawurlencode($token), $url);
    }
    return $url;
}

/**
 * Eigene download_for_automation.php-URLs LOKAL auflösen (kein HTTP → kein Cloudflare/
 * Token-Problem; mail-send läuft auf demselben Server wie die Dateien). Spiegelt die
 * Pfad-/Sicherheitslogik von src/server/download_for_automation.php.
 * @return array{path:string,name:string}|null  null wenn nicht lokal auflösbar
 */
function mailSendResolveLocalPdf(string $rawUrl): ?array {
    $path = (string)(parse_url($rawUrl, PHP_URL_PATH) ?? '');
    $urlHost = strtolower((string)(parse_url($rawUrl, PHP_URL_HOST) ?? ''));
    $ownHost = strtolower((string)($_SERVER['HTTP_HOST'] ?? ''));

    // Direkte /uploads/…-Datei-URL des eigenen Hosts (z. B. generierte Title-Page) → church/uploads/…
    if ($urlHost === $ownHost && preg_match('#^/uploads/(.+)$#', $path, $m)) {
        $base = realpath(__DIR__ . '/../uploads');
        $rel  = ltrim(rawurldecode($m[1]), '/');
        if ($base !== false && strtolower(substr($rel, -4)) === '.pdf') {
            $abs = realpath($base . '/' . $rel);
            if ($abs !== false && is_file($abs) && strpos($abs, $base . '/') === 0) {
                return ['path' => $abs, 'name' => basename($abs)];
            }
        }
        return null;
    }

    if (stripos($path, 'download_for_automation.php') === false && stripos($path, '/download.php') === false) {
        return null;
    }
    parse_str((string)(parse_url($rawUrl, PHP_URL_QUERY) ?? ''), $q);

    // occFile-Modus → church/uploads/occasion-files/<folder>/<FileName>
    if (!empty($q['occFile'])) {
        require_once __DIR__ . '/db.php';
        $st = getDB()->prepare("SELECT occasion_key, FileName, OrigName FROM OccasionFiles WHERE id=? LIMIT 1");
        $st->execute([(int)$q['occFile']]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        $occBase = realpath(__DIR__ . '/../uploads/occasion-files');
        if ($occBase === false) return null;
        $folder = preg_replace('/[^A-Za-z0-9_]+/', '_', (string)$row['occasion_key']) ?: 'misc';
        $abs = realpath($occBase . '/' . $folder . '/' . basename((string)$row['FileName']));
        if ($abs === false || !is_file($abs) || strpos($abs, $occBase) !== 0) return null;
        return ['path' => $abs, 'name' => (string)($row['OrigName'] ?: basename($abs))];
    }

    // worksId+file-Modus
    $worksId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($q['worksId'] ?? ''));
    $file    = basename((string)($q['file'] ?? ''));
    if ($worksId === '' || $file === '') return null;
    require_once __DIR__ . '/db.php';
    require_once __DIR__ . '/pdf-pages-lib.php';
    // Sammelband-Stück → nur diesen Seitenbereich (sonst käme das ganze Album in die Mail).
    // Eigene Dateien des Stücks (z.B. Melodie) bleiben ungeschnitten — die Files-Zeile entscheidet.
    [$ps, $pe] = pdfPageRangeFor(getDB(), (int)$worksId, pdfFileRowFor(getDB(), (int)$worksId, $file));

    // Google-Drive-Auslagerung: liegt die Datei auf Drive (storage='drive'), direkt von Drive
    // laden — NICHT lokal (uploads/<id>/…) suchen, das gibt es bei Drive-Dateien nicht.
    try {
        $st = getDB()->prepare("SELECT storage, drive_file_id FROM Files WHERE WorksID=? AND (FileName IN (?,?) OR FilePath IN (?,?)) LIMIT 1");
        $st->execute([(int)$worksId, ...fileNameVariantParams($file)]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if ($row && ($row['storage'] ?? '') === 'drive' && !empty($row['drive_file_id'])) {
            require_once __DIR__ . '/DriveClient.php';
            $tmp = tempnam(sys_get_temp_dir(), 'mailpdf_');
            if ($tmp !== false && (new DriveClient())->downloadToFile((string)$row['drive_file_id'], $tmp)) {
                $bytes = (string)file_get_contents($tmp);
                @unlink($tmp);
                if ($bytes !== '') return ['data' => ($ps > 0 ? pdfExtractPagesFromBytes($bytes, $ps, $pe) : $bytes), 'name' => $file];
            }
            if ($tmp !== false) @unlink($tmp);
            return null; // Drive-Download fehlgeschlagen → präziser Fehler im Aufrufer
        }
    } catch (\Throwable $e) {
        error_log('[mail-send] Drive lookup failed: ' . $e->getMessage());
    }

    // Lokale Datei → <vhost>/uploads/<worksId>/<file>
    $base = realpath(church_scores_dir());
    if ($base === false) return null;
    $abs = realpath($base . '/' . $worksId . '/' . $file);
    if ($abs === false || !is_file($abs) || strpos($abs, $base) !== 0) return null;
    // Sammelband-Bereich → als Bytes zuschneiden; sonst Pfad (kein Re-Read nötig).
    if ($ps > 0) return ['data' => pdfExtractPagesFromBytes((string)file_get_contents($abs), $ps, $pe), 'name' => $file];
    return ['path' => $abs, 'name' => $file];
}

/** Sprechender Dateiname aus der pdfUrl (file=-Param, occFile oder Pfad-Basename). */
function mailSendAttachmentName(string $url, int $index): string {
    $query = [];
    parse_str((string)(parse_url($url, PHP_URL_QUERY) ?? ''), $query);
    if (!empty($query['file'])) return basename((string)$query['file']);
    if (!empty($query['occFile'])) return 'occasion-' . preg_replace('/\D/', '', (string)$query['occFile']) . '.pdf';
    $base = basename((string)(parse_url($url, PHP_URL_PATH) ?? ''));
    if ($base !== '' && stripos($base, '.pdf') !== false) return $base;
    return sprintf('attachment-%02d.pdf', $index);
}

$attachments = [];
$skippedUrls = 0;

// 1) Generiertes Titel-/Programm-PDF (base64 aus dem Modal)
if (!empty($input['pdfFile'])) {
    $decoded = base64_decode((string)$input['pdfFile'], true);
    if ($decoded === false || $decoded === '') {
        mailSendFail(400, 'pdfFile is not valid base64');
    }
    $attachments[] = [
        'data' => $decoded,
        'name' => (string)($input['pdfFileName'] ?? 'document.pdf'),
        'mime' => 'application/pdf',
    ];
}

// 2) Noten-PDFs (pdfUrls vom eigenen Host laden).
//    pdfUrl (Singular, z. B. Payroll-Mail aus Payments.js) wird mit aufgenommen.
$pdfUrls = $input['pdfUrls'] ?? [];
if (!is_array($pdfUrls)) $pdfUrls = [];
if (!empty($input['pdfUrl'])) $pdfUrls[] = (string)$input['pdfUrl'];
if (is_array($pdfUrls)) {
    $i = 0;
    foreach ($pdfUrls as $rawUrl) {
        $i++;
        // /uploads/-Dateien nur aus Noten-/PDF-Ordnern (keine Belege, Profilfotos, Jobs) — für
        // JEDEN Host, auch den HTTP-Fallback (siimarchive.com o. ä. kann derselbe Server sein).
        if (!mailSendUploadPathAllowed((string)(parse_url((string)$rawUrl, PHP_URL_PATH) ?? ''))) {
            $skippedUrls++;
            continue;
        }
        // 1. Bevorzugt SERVER-SEITIG lesen: lokale Datei (path) ODER direkt von Google Drive (data).
        $local = mailSendResolveLocalPdf((string)$rawUrl);
        if ($local !== null) {
            $att = ['name' => $local['name'], 'mime' => 'application/pdf'];
            if (isset($local['data'])) $att['data'] = $local['data']; else $att['path'] = $local['path'];
            $attachments[] = $att;
            continue;
        }
        // 2. Fallback: HTTP (z. B. externe Archiv-Hosts)
        $url = mailSendResolvePdfUrl((string)$rawUrl);
        if ($url === null) { $skippedUrls++; continue; }
        $attachments[] = [
            'url'  => $url,
            'name' => mailSendAttachmentName($url, $i),
            'mime' => 'application/pdf',
        ];
    }
}

// 3) Frei hochgeladene Anhänge aus dem Email-Modal (beliebiger Dateityp).
//    Werden NICHT in den PDF-Merge einbezogen — gehen unverändert als eigene Datei raus.
$userAttachments = [];
foreach ((array)($input['attachments'] ?? []) as $a) {
    if (!is_array($a)) continue;
    $data = base64_decode((string)($a['data'] ?? ''), true);
    if ($data === false || $data === '') continue;
    $name = basename((string)($a['name'] ?? '')) ?: 'attachment';
    $userAttachments[] = [
        'data' => $data,
        'name' => $name,
        'mime' => (string)($a['mime'] ?? '') ?: 'application/octet-stream',
    ];
}

// 4) Dateien aus dem Archiv (Mail-Fenster „📚 From archive", api/mail-archive.php): Files.id → lokal oder von
//    Drive lesen wie die Noten-PDFs (Sammelband-Stück → nur sein Seitenbereich). Jede Datei geht einzeln
//    und unverändert raus, wie die hochgeladenen Anhänge.
$archiveIds = array_values(array_unique(array_filter(array_map('intval', (array)($input['archiveFiles'] ?? [])), fn($i) => $i > 0)));
if ($archiveIds) {
    require_once __DIR__ . '/db.php';
    $ph = implode(',', array_fill(0, count($archiveIds), '?'));
    $st = getDB()->prepare("SELECT id, WorksID, FileName, FilePath FROM Files WHERE id IN ($ph)");
    $st->execute($archiveIds);
    $mimes = ['pdf' => 'application/pdf', 'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4', 'wav' => 'audio/wav', 'ogg' => 'audio/ogg',
        'mp4' => 'video/mp4', 'mov' => 'video/quicktime', 'mid' => 'audio/midi', 'midi' => 'audio/midi', 'png' => 'image/png',
        'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'musicxml' => 'application/vnd.recordare.musicxml+xml',
        'mxl' => 'application/vnd.recordare.musicxml', 'xml' => 'application/xml'];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $file = basename((string)($f['FileName'] ?: $f['FilePath']));
        $local = mailSendResolveLocalPdf('/download.php?' . http_build_query(['worksId' => (int)$f['WorksID'], 'file' => $file]));
        $data = $local ? ($local['data'] ?? @file_get_contents($local['path'])) : false;
        if ($data === false || $data === '') mailSendFail(502, 'Could not load "' . $file . '" from the archive. Nothing was sent.', ['code' => 'ARCHIVE_FILE_MISSING']);
        $userAttachments[] = ['data' => $data, 'name' => $file,
            'mime' => $mimes[strtolower(pathinfo($file, PATHINFO_EXTENSION))] ?? 'application/octet-stream'];
    }
    // Gmail nimmt höchstens 25 MB (Base64 bläht um ein Drittel auf) — lieber vorher klar abbrechen
    $userBytes = array_sum(array_map(fn($a) => strlen($a['data']), $userAttachments));
    if ($userBytes > 18 * 1024 * 1024) {
        mailSendFail(413, sprintf('Attachments are too large for email (%.1f MB, max. 18 MB). Please remove some files.', $userBytes / 1048576), ['code' => 'ATTACHMENTS_TOO_LARGE']);
    }
}

// ─────────────── Versand (Gmail, Microsoft 365 oder SMTP je nach Instanz, mail-helper.php) ───────────────

require_once __DIR__ . '/mail-helper.php';
try {
    // Antworten an den Absender, außer die Antwortadresse aus den Settings gilt für alle Mails
    $replyTo = mail_reply_to_for_sender($sessionUserEmail);
    $from = null;
    $fromName = null;
    if (!empty($input['asUser'])) {
        // Selbst geschriebene Mail (Mail-Fenster) → vom eigenen Google-Konto, falls erlaubt über das
        // Standardkonto (user_mail_sender(), user-gmail.php)
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/user-gmail.php';
        $selfId = (int)($_SESSION['user']['id'] ?? 0);
        $sender = user_mail_sender(getDB(), $selfId);
        if (!$sender) mailSendFail(403, USER_GMAIL_NOT_CONNECTED, ['code' => 'GOOGLE_NOT_CONNECTED']);
        $gmail = $sender['client'];
        $from = $sender['opts']['from'] ?? null;
        $fromName = $sender['opts']['fromName'] ?? null;
        $replyTo = $sender['opts']['replyTo'];   // eigenes Konto: null, Antworten gehen an die eigene Adresse
    } else {
        $gmail = churchMailClient();      // Name historisch; GmailClient, MsGraphMailClient oder SmtpMailClient
    }
    if (!$gmail->isConfigured()) {
        mailSendFail(503, 'Parish mail credentials not configured (' . churchMailProvider() . ')');
    }

    // Anhänge auflösen (URL-Anhänge server-seitig laden), dann — wie der bisherige
    // Make.com-Flow — alle PDFs zu EINER Datei zusammenführen (Reihenfolge bleibt:
    // Titel/Programm zuerst, dann Noten). Schlägt der Merge fehl → einzeln senden.
    // Anhänge auflösen. Schlägt EINER fehl (fehlende Datei/404), wirft resolveAttachments mit
    // präziser Meldung (welcher Anhang, warum) → catch unten → 502, es wird NICHTS gesendet.
    $sendAttachments = $gmail->resolveAttachments($attachments);
    $merged = 0;
    if (count($sendAttachments) > 1 && PdfMerger::isAvailable()
        && array_reduce($sendAttachments, fn($c, $a) => $c && ($a['mime'] ?? '') === 'application/pdf', true)) {
        try {
            $mergedName = (string)($input['pdfFileName'] ?? '') ?: 'Cantor.pdf';
            $sendAttachments = [PdfMerger::mergeToAttachment(array_column($sendAttachments, 'data'), $mergedName)];
            $merged = 1;
        } catch (Throwable $e) {
            mailSendLog('[WARN] PDF-Merge fehlgeschlagen, sende einzeln: ' . $e->getMessage());
        }
    }

    // Hochgeladene User-Anhänge nach dem Merge anhängen (werden nie zusammengeführt).
    if ($userAttachments) {
        $sendAttachments = array_merge($sendAttachments, $userAttachments);
    }

    $baseOpts = ['subject' => $subject, 'replyTo' => $replyTo, 'attachments' => $sendAttachments]
        + ($from ? ['from' => $from] : []) + ($fromName ? ['fromName' => $fromName] : []);

    require_once __DIR__ . '/practice-lib.php';
    if (ppHasPlaceholder($bodyHtml . "\n" . $bodyText)) {
        // {PracticeTracks}: jeder Empfänger bekommt eine EIGENE Mail mit seinem persönlichen Übungs-Link
        // (api/practice-lib.php). To und Bcc werden zu Einzelmails, Cc gibt es dabei nicht.
        if ($ccRecipients) mailSendFail(400, 'Personal practice links: please put everyone in To or Bcc (Cc is not available).', ['code' => 'PRACTICE_NO_CC']);
        require_once __DIR__ . '/db.php';
        $ppPdo = getDB();
        $sentN = 0; $noUser = []; $errors = [];
        $result = ['ok' => true, 'http' => 200, 'id' => null, 'error' => null];
        $ppChoir = ppMailChoir($ppPdo, array_merge($recipients, $bccRecipients));   // für Aushilfen ohne eigenen Chor
        foreach (array_merge($recipients, $bccRecipients) as $one) {
            $filled = ppFillMail($ppPdo, $bodyHtml, $bodyText, $one, 'mail', $ppChoir);
            if (!$filled['issued']) $noUser[] = $one;
            $r = $gmail->sendMessage($baseOpts + ['to' => [$one], 'html' => $filled['html'], 'text' => $filled['text']]);
            if ($r['ok']) { $sentN++; $result['id'] = $r['id'] ?? null; }
            else $errors[] = $one . ': ' . ($r['error'] ?? 'unknown');
        }
        mailSendLog('[PRACTICE] by ' . $sessionUserEmail . ' personal links sent=' . $sentN . ' noUser=' . count($noUser) . ($errors ? ' errors=' . count($errors) : ''));
        if ($sentN === 0) { $result = ['ok' => false, 'http' => 502, 'id' => null, 'error' => implode('; ', $errors) ?: 'no mail sent']; }
        elseif ($errors) { $result['error'] = 'Sent to ' . $sentN . ', failed: ' . implode('; ', $errors); }
        $practiceInfo = ['sent' => $sentN, 'noLinkFor' => $noUser, 'failed' => $errors];
    } else {
        $result = $gmail->sendMessage($baseOpts + [
            'to'   => $recipients,
            'cc'   => $ccRecipients,
            'bcc'  => $bccRecipients,
            'html' => $bodyHtml,
            'text' => $bodyText,
        ]);
    }
} catch (Throwable $e) {
    mailSendLog('[FAIL] by ' . $sessionUserEmail . ' ' . $logRecipients
        . ' subject="' . $subject . '" error=' . $logMaskBcc($e->getMessage()));
    mailSendFail(502, 'Mail send failed (' . churchMailProvider() . '): ' . $e->getMessage());
}

// ─────────────── Gemergtes PDF persistieren (iPad-App, IPAD-APP-PLAN.md A1) ───────────────
// Nur wenn tatsächlich gemergt wurde, der Versand ok war und der Request Dienste
// referenziert (serviceIds[] von ServiceMailHelper, serviceId/DienstID als Fallback).
if ($result['ok'] && $merged) {
    $persistIds = [];
    if (!empty($input['serviceIds']) && is_array($input['serviceIds'])) {
        $persistIds = array_map('intval', $input['serviceIds']);
    } elseif (!empty($input['serviceId'])) {
        $persistIds = [(int)$input['serviceId']];
    } elseif (!empty($input['DienstID'])) {
        $persistIds = [(int)$input['DienstID']];
    }
    $persistIds = array_values(array_unique(array_filter($persistIds, fn($i) => $i > 0)));
    if ($persistIds) {
        try {
            require_once __DIR__ . '/db.php';
            require_once __DIR__ . '/app-scores-lib.php';
            $persistPdo = getDB();
            $persistTitle = (string)($sendAttachments[0]['name'] ?? 'Cantor.pdf');
            foreach ($persistIds as $persistId) {
                appPersistServiceScore($persistPdo, $persistId, $persistTitle,
                    (string)$sendAttachments[0]['data'], 'cantor', $sessionUserEmail);
            }
            mailSendLog('[SCORES] persisted "' . $persistTitle . '" for Dienste ' . implode(',', $persistIds));
        } catch (Throwable $e) {
            mailSendLog('[WARN] ServiceScores-Persist fehlgeschlagen: ' . $e->getMessage());
        }
    }
}

mailSendLog(($result['ok'] ? '[OK]' : '[FAIL]') . ' by ' . $sessionUserEmail
    . ' ' . $logRecipients
    . ' subject="' . $subject . '"'
    . ' attachments=' . (count($attachments) + count($userAttachments)) . ($merged ? ' (merged→1)' : '')
    . ($userAttachments ? ' uploads=' . count($userAttachments) : '')
    . ($skippedUrls ? ' skippedUrls=' . $skippedUrls : '')
    . ' http=' . $result['http']
    . ($result['ok'] ? ' id=' . $result['id'] : ' error=' . $logMaskBcc((string)$result['error'])));

if (!$result['ok']) {
    mailSendFail(502, 'Gmail send failed: ' . ($result['error'] ?? 'unknown'), ['http' => $result['http']]);
}

echo json_encode([
    'success'     => true,
    'practice'    => $practiceInfo ?? null,
    'provider'    => 'google',
    'messageId'   => $result['id'],
    'recipients'  => count($allRecipients),
    'attachments' => count($attachments) + count($userAttachments),
]);
