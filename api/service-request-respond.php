<?php
/**
 * api/service-request-respond.php — Antwort auf eine Anfrage-Mail (api/service-requests.php, seit 30.09.2026).
 * GET  ?k=<token>&a=yes|no   → zeigt eine Bestätigungsseite mit Knopf (ändert NICHTS)
 * POST k=<token>&a=yes|no    → Status accepted/declined, Dankesseite. Eine Absage ist endgültig
 *                              (der Ja-Link ändert danach nichts mehr).
 * Seit 18.10.2026 (Sicherheitsaudit M-10) ändert nur noch POST den Status: Mail-Scanner und Link-Vorschauen
 * (Outlook Safe Links, Messenger) rufen jede URL einer Mail per GET auf und hätten sonst „zugesagt" oder
 * endgültig „abgesagt", ohne dass die Person je geklickt hat.
 * Ohne Anmeldung (persönlicher Link). Gültig bis zum Tag des Gottesdienstes. Der Music Director bekommt
 * eine kurze Mail; eingetragen wird in Services (dort geht dann auch die Funeral-Benachrichtigung raus).
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rituals.php';
require_once __DIR__ . '/rate-limiter.php';
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

function srPage(int $code, string $title, string $body): never {
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
        . htmlspecialchars($title) . '</title></head><body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 16px;color:#1e293b;line-height:1.5">'
        . '<h1 style="font-size:1.3rem">' . htmlspecialchars($title) . '</h1>' . $body . '</body></html>';
    exit;
}

$isPost = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';
$token = (string)(($isPost ? ($_POST['k'] ?? null) : null) ?? $_GET['k'] ?? '');
$limiter = new RateLimiter();
$rid = $limiter->getIdentifier('service-request');
if (!$limiter->check($rid)['allowed']) srPage(429, 'Too many attempts', '<p>Please wait a few minutes and try again.</p>');
if (!preg_match('/^[a-f0-9]{48}$/', $token)) { $limiter->recordFailure($rid); srPage(404, 'Link not valid', '<p>This link is not valid.</p>'); }

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$st = $pdo->prepare("SELECT r.*, d.Datum, d.Uhrzeit, d.Auswahl, b.Vorname, b.Nachname
                       FROM ServiceRequests r JOIN Dienste d ON d.id = r.DiensteID JOIN Benutzer b ON b.id = r.BenutzerID
                      WHERE r.TokenHash = ?");
$st->execute([hash('sha256', $token)]);
$r = $st->fetch(PDO::FETCH_ASSOC);
if (!$r) { $limiter->recordFailure($rid); srPage(404, 'Link not valid', '<p>This link is not valid anymore. Please contact the music office.</p>'); }

$today = church_today();
$kind = ritualByServiceType((int)$r['Auswahl'])['tag'] ?? ((int)$r['Auswahl'] === 1 ? 'Mass' : 'service');
$when = church_format_day((string)$r['Datum'], 'l, F j')
      . (preg_match('/^(\d{1,2}):(\d{2})/', (string)$r['Uhrzeit'], $m) ? ' at ' . church_format_clock("$m[1]:$m[2]") : '');
$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$verb = $r['Role'] === 'organist' ? 'play' : 'sing';
if ($r['Datum'] < $today) srPage(410, 'This request has passed', '<p>The ' . $e($kind) . ' on ' . $e($when) . ' is over. Thank you!</p>');

$a = (string)(($isPost ? ($_POST['a'] ?? null) : null) ?? $_GET['a'] ?? '');
if (!in_array($a, ['yes', 'no'], true)) srPage(400, 'Please use the buttons', '<p>Please use one of the buttons in the email.</p>');
$status = $a === 'yes' ? 'accepted' : 'declined';

/** Knopf, der die Antwort per POST abschickt (Token und Antwort im Body). */
$button = function (string $answer, string $label, string $color) use ($token, $e): string {
    return '<form method="post" action="" style="display:inline-block;margin:6px 8px 6px 0">'
        . '<input type="hidden" name="k" value="' . $e($token) . '"><input type="hidden" name="a" value="' . $e($answer) . '">'
        . '<button type="submit" style="font:inherit;padding:10px 18px;border:0;border-radius:6px;background:' . $color . ';color:#fff;cursor:pointer">' . $e($label) . '</button></form>';
};

// ─────────────── GET: nur bestätigen lassen ───────────────
if (!$isPost) {
    if ($r['Status'] === 'declined' && $status === 'accepted') {
        srPage(200, 'Thank you', '<p>You have already let us know that you are not available for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>. If something changed, please contact the music office directly.</p>');
    }
    $question = $status === 'accepted'
        ? '<p>Can you ' . $e($verb) . ' for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>?</p>'
        : '<p>You are <strong>not</strong> available for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>?</p>';
    srPage(200, 'Please confirm', $question
        . '<p>' . ($status === 'accepted' ? $button('yes', 'Yes, I can', '#15803d') . $button('no', 'No, I cannot', '#64748b')
                                           : $button('no', 'No, I cannot', '#b91c1c') . $button('yes', 'Actually, yes I can', '#64748b')) . '</p>'
        . '<p style="font-size:13px;color:#64748b">Nothing is recorded until you press a button.</p>');
}

// ─────────────── POST: Antwort eintragen ───────────────
/** Kurze Mail an den Music Director (und an den, der gefragt hat). */
$notify = function (string $status, ?string $note) use ($pdo, $r, $kind, $when) {
    try {
        require_once __DIR__ . '/mail-helper.php';
        $to = [];
        $md = (int)($pdo->query("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' ORDER BY id DESC LIMIT 1")->fetchColumn() ?: 0);
        if ($md) { $s = $pdo->prepare("SELECT Email FROM Benutzer WHERE id = ?"); $s->execute([$md]); $to[] = (string)$s->fetchColumn(); }
        if (!empty($r['created_by'])) $to[] = (string)$r['created_by'];
        $to = array_values(array_unique(array_filter($to, fn($x) => filter_var($x, FILTER_VALIDATE_EMAIL))));
        if (!$to) return;
        $name = trim($r['Vorname'] . ' ' . $r['Nachname']);
        $singer = $r['Role'] === 'singer';
        $role = $r['Role'] === 'organist' ? 'organist' : 'cantor';
        // Zusatzsänger: „can sing at the Mass" statt „can cantor the Mass"
        $doWhat = $singer ? "sing at the $kind" : "$role the $kind";
        $subject = ($status === 'accepted' ? '✓ ' : '✗ ') . "$name " . ($status === 'accepted' ? 'can' : "can't") . " $doWhat ($when)";
        $html = '<p><strong>' . htmlspecialchars($name) . '</strong> ' . ($status === 'accepted' ? '<span style="color:#15803d">said yes</span>' : '<span style="color:#b91c1c">' . ($singer ? 'is not available' : 'declined') . '</span>')
              . ($singer ? ' to sing at the ' . $kind : " to $role the $kind") . ' on ' . htmlspecialchars($when) . '.</p>'
              . ($note ? '<p>Reason: ' . htmlspecialchars($note) . '</p>' : '')
              . ($status === 'accepted' && !$singer ? '<p>Assign them in Services (📞 next to the ' . $role . ').</p>' : '');
        sendChurchMail($to, $subject, $html, strip_tags($html), ['noFamilyCopy' => true]);
    } catch (Throwable $ex) { error_log('[service-request-respond] notify: ' . $ex->getMessage()); }
};

// Wer abgesagt hat, sagt nicht mehr zu (Nutzerwunsch) — der Ja-Knopf ändert dann nichts mehr
if ($r['Status'] === 'declined' && $status === 'accepted') {
    srPage(200, 'Thank you', '<p>You have already let us know that you are not available for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>. If something changed, please contact the music office directly.</p>');
}
$changed = $r['Status'] !== $status;
$pdo->prepare("UPDATE ServiceRequests SET Status = ?, RespondedAt = NOW(), RespondedVia = 'email', modified_at = NOW(), modified_by = 'email' WHERE id = ?")
    ->execute([$status, $r['id']]);
$limiter->recordSuccess($rid);
if ($changed) $notify($status, null);

if ($status === 'accepted') {
    srPage(200, 'Thank you!', '<p>Wonderful — we have noted that you can ' . $e($verb) . ' for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>. The music director will confirm with you.</p>'
        . '<p style="font-size:13px;color:#64748b">Changed your mind? ' . $button('no', 'Decline instead', '#64748b') . '</p>');
}
srPage(200, 'Thank you for letting us know', '<p>We have noted that you are not available for the ' . $e($kind) . ' on <strong>' . $e($when) . '</strong>.</p>');
