<?php
/**
 * api/ensemble-parts-mail.php — Musiker-Mappen per Mail verschicken (15.12.2026). Jeder Instrumentalist bekommt eine
 * eigene Mail mit der Mappe seiner Stimme („Part - <Rolle>“, ServiceScores Role 'parts', erzeugt mit Generate PDFs).
 * POST JSON (Admin, CSRF, nicht bei Ausnahme „keine Mails“):
 *   {action:'list', serviceId}  → {service:{title,when}, from, musicians:[{userId,name,first,role,status,email,file:{id,title,size,created}|null}]}
 *   {action:'send', serviceId, userId, role, subject, body}  → {ok, to, file}  (eine Mail; der Client schickt nacheinander)
 * Platzhalter in Betreff/Text: {first} {name} {instrument}. Absender wie im Mail-Fenster: eigenes Google-Konto bzw. Standardkonto.
 * UI: modale/PartsMailModal.js (Knopf „✉ Send music“ im Instrumentalisten-Reiter).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['POST'], 'admin' => true, 'restriction' => 'noEmail', 'closeSession' => true]);
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/mail-helper.php';
require_once __DIR__ . '/user-gmail.php';
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
@set_time_limit(90);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$out = function ($d, int $c = 200) { http_response_code($c); header('Content-Type: application/json'); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; };
$sid = (int)($in['serviceId'] ?? 0);
if ($sid <= 0) $out(['error' => 'serviceId required'], 400);
$selfId = (int)($user['id'] ?? 0);

/** Plätze mit Person + Mappe. */
$musicians = function () use ($pdo, $sid): array {
    $q = $pdo->prepare("SELECT s.Role, s.Status, s.BenutzerID, b.Vorname, b.Nachname, b.Email FROM EnsembleSeats s JOIN Benutzer b ON b.id = s.BenutzerID
                         WHERE s.DiensteID = ? AND s.Section = 'instrumental' AND s.Status <> 'declined' AND TRIM(COALESCE(s.Role, '')) <> '' ORDER BY s.SortOrder, s.id");
    $q->execute([$sid]);
    $f = $pdo->prepare("SELECT id, Title, FilePath, FileSize, created_at FROM ServiceScores WHERE DiensteID = ? AND Role = 'parts' AND Title = ? LIMIT 1");
    $list = [];
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $name = trim($r['Vorname'] . ' ' . $r['Nachname']);
        $f->execute([$sid, 'Part - ' . trim((string)$r['Role'])]);   // eine Mappe je Stimme, ohne Namen (15.12.2026)
        $file = $f->fetch(PDO::FETCH_ASSOC) ?: null;
        $abs = $file ? APP_SERVICE_SCORES_DIR . '/' . $file['FilePath'] : '';
        $list[] = ['userId' => (int)$r['BenutzerID'], 'name' => $name, 'first' => trim((string)$r['Vorname']), 'role' => (string)$r['Role'],
            'status' => (string)$r['Status'], 'email' => trim((string)$r['Email']),
            'file' => $file && is_file($abs) ? ['id' => (int)$file['id'], 'title' => (string)$file['Title'], 'size' => (int)$file['FileSize'], 'created' => (string)$file['created_at'], 'abs' => $abs] : null];
    }
    return $list;
};
$public = fn(array $m) => ['file' => $m['file'] ? array_diff_key($m['file'], ['abs' => 1]) : null] + $m;

try {
    switch ((string)($in['action'] ?? '')) {
        case 'list': {
            $q = $pdo->prepare("SELECT Datum, Uhrzeit, Feast FROM Dienste WHERE id = ?");
            $q->execute([$sid]);
            $s = $q->fetch(PDO::FETCH_ASSOC) ?: [];
            $when = !empty($s['Datum']) ? (new DateTimeImmutable(substr((string)$s['Datum'], 0, 10), church_tz()))->format('l, F j, Y') . (!empty($s['Uhrzeit']) ? ' · ' . appFormatTime12((string)$s['Uhrzeit']) : '') : '';
            $sender = user_mail_sender($pdo, $selfId);
            // Veraltet? (15.12.2026) Letzte Erzeugung (Übersicht = letzter Schritt) gegen die letzte Änderung an Anweisungen,
            // Plätzen, Fassungen oder Werkdateien des Dienstes — Send music erzeugt dann vorher neu.
            $gen = $pdo->prepare("SELECT MAX(created_at) FROM ServiceScores WHERE DiensteID = ? AND Role = 'parts' AND Title = 'Parts overview'");
            $gen->execute([$sid]); $generatedAt = (string)$gen->fetchColumn();
            $chg = $pdo->prepare("SELECT GREATEST(
                COALESCE((SELECT MAX(GREATEST(created_at, COALESCE(modified_at, created_at))) FROM ServicePieceNotes WHERE DiensteID = ?), '1970-01-01'),
                COALESCE((SELECT MAX(created_at) FROM EnsembleSeats WHERE DiensteID = ?), '1970-01-01'),
                COALESCE((SELECT MAX(modified_at) FROM ServiceWorkScorings WHERE DiensteID = ?), '1970-01-01'))");
            $chg->execute([$sid, $sid, $sid]); $changedAt = (string)$chg->fetchColumn();
            $stale = $generatedAt === '' || $changedAt > $generatedAt;
            $out(['ok' => true, 'service' => ['title' => trim((string)($s['Feast'] ?? '')) ?: 'Mass', 'when' => $when],
                'from' => $sender ? (string)($sender['opts']['from'] ?? '') : '', 'canSend' => (bool)$sender,
                'musicians' => array_map($public, $musicians()), 'generatedAt' => $generatedAt, 'stale' => $stale]);
        }
        case 'send': {
            $uid = (int)($in['userId'] ?? 0); $role = (string)($in['role'] ?? '');
            $m = array_values(array_filter($musicians(), fn($x) => $x['userId'] === $uid && $x['role'] === $role))[0] ?? null;
            if (!$m) $out(['error' => 'Musician is not booked at this service'], 404);
            if (!filter_var($m['email'], FILTER_VALIDATE_EMAIL)) $out(['error' => 'No valid email address'], 400);
            if (!$m['file']) $out(['error' => 'No music generated for this seat — use Generate PDFs first'], 400);
            $fill = fn(string $t) => strtr($t, ['{first}' => $m['first'] ?: $m['name'], '{name}' => $m['name'], '{instrument}' => $m['role']]);
            $subject = mb_substr(trim($fill((string)($in['subject'] ?? ''))), 0, 200);
            $body = $fill(str_replace("\r\n", "\n", (string)($in['body'] ?? '')));
            if ($subject === '' || trim($body) === '') $out(['error' => 'Subject and text required'], 400);
            $bytes = @file_get_contents($m['file']['abs']);
            if ($bytes === false || strncmp($bytes, '%PDF', 4) !== 0) $out(['error' => 'Music file missing on the server'], 500);
            $fname = preg_replace('/[^\w\-. ]+/u', '_', $m['file']['title']) . '.pdf';
            $html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;">' . nl2br(htmlspecialchars($body, ENT_QUOTES, 'UTF-8')) . '</div>';
            $r = sendChurchMail([$m['email']], $subject, $html, $body, ['attachments' => [['data' => $bytes, 'name' => $fname, 'mime' => 'application/pdf']], 'asUser' => $selfId]);
            $line = date('c') . " parts-mail service=$sid to={$m['email']} file=$fname by=" . ($user['email'] ?? '?') . ' → ' . ($r['ok'] ? 'ok' : 'FAIL ' . ($r['error'] ?? ''));   // parish-time-ok: an ISO moment with its offset
            @file_put_contents(__DIR__ . '/../logs/mail.log', $line . "\n", FILE_APPEND);
            if (!$r['ok']) $out(['error' => (string)($r['error'] ?: 'Sending failed')], 502);
            $out(['ok' => true, 'to' => $m['email'], 'file' => $fname]);
        }
    }
    $out(['error' => 'Unknown action'], 400);
} catch (Throwable $e) {
    error_log('[parts-mail] ' . $e->getMessage());
    $out(['error' => $e->getMessage()], 500);
}
