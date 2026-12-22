<?php
/**
 * api/audition-book.php — persönlicher Audition-Link (seit 08.10.2026, api/audition-rounds-lib.php).
 *
 * GET  ?k=<token>            → Seite: Termin, freie Zeiten, Programm mit Noten zum Herunterladen
 * GET  ?k=<token>&f=<fileId> → Noten-Datei aus dem Programm (Archiv, Drive oder lokal)
 * GET  ?k=<token>&ics=1      → gebuchte Zeit als Kalender-Datei
 * GET  ?k=<token>&live=1     → JSON {taken, mine}: die Seite fragt alle paar Sekunden nach, damit eine Zeit,
 *                              die gerade jemand anderes gebucht hat, sofort als vergeben erscheint
 * POST k, slot=<Y-m-d H:i:s> → Zeit buchen bzw. ändern (nur freie Zeiten, nur bis zum Beginn). Keine Bestätigungsmail
 *                              an die Person (Nutzerwunsch 08.10.2026) — nur der Music Director wird benachrichtigt.
 * POST k, none=1, message    → „Keine Zeit passt" → Nachricht an den Music Director
 *
 * Ohne Anmeldung; der Link gehört genau einer Person (Applicants.BookingToken).
 * GET  ?preview=<roundId>    → Vorschau für Admins (angemeldet): Seite wie bei den Eingeladenen, Buchen aus.
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rate-limiter.php';
require_once __DIR__ . '/audition-rounds-lib.php';
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$church = church_identity();

function abPage(int $code, string $title, string $body): never {
    global $e, $church;
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    $logo = $_ENV['APP_LOGO'] ?? '';
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        . '<meta name="robots" content="noindex"><title>' . $e($title) . '</title><style>' . abCss() . '</style></head><body><main class="wrap">'
        . '<header class="brand">' . ($logo ? '<img src="' . $e($logo) . '" alt="">' : '') . '<div><div class="church">' . $e($church['full']) . '</div><div class="dept">Music Ministry</div></div></header>'
        . $body . '</main></body></html>';
    exit;
}

function abCss(): string {
    return <<<CSS
:root{--ink:#1e293b;--muted:#64748b;--line:#e2e8f0;--bg:#f6f4ef;--card:#fff;--accent:#1f3a63;--accent-2:#b08d3c;--ok:#15803d;--ok-bg:#ecfdf3}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1160px;margin:0 auto;padding:24px 16px 48px}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:start}.col{display:flex;flex-direction:column;gap:16px}.col .card{margin-bottom:0}
@media (max-width:860px){.cols{grid-template-columns:1fr}}
.map{border:0;width:100%;height:260px;border-radius:10px;display:block}.maplink{display:inline-block;margin-top:10px;font-weight:600;color:var(--accent);text-decoration:none}
.part{display:inline-block;margin-top:6px;font-size:.8rem;font-weight:700;padding:2px 10px;border-radius:999px;background:#f5e8ff;color:#7e22ce}
.dual{background:#faf5ff;border:1px solid #e9d5ff;color:#6b21a8;border-radius:10px;padding:10px 12px;margin:0 0 12px;font-size:.92rem}
.live{font-size:.8rem;color:var(--muted);margin-top:10px}.slot.just-taken label{animation:flash 1.2s ease 2}@keyframes flash{50%{background:#fee2e2;border-color:#fca5a5}}
.brand{display:flex;align-items:center;gap:14px;margin-bottom:22px}.brand img{height:56px;width:auto}
.church{font-weight:700;font-size:1.05rem;color:var(--accent)}.dept{font-size:.85rem;color:var(--muted);letter-spacing:.04em;text-transform:uppercase}
.hero{grid-column:1/-1;background:linear-gradient(135deg,#1f3a63,#2c5282);color:#fff;border-radius:16px;padding:24px 22px;margin-bottom:18px;box-shadow:0 6px 24px rgba(31,58,99,.18)}
.hero h1{margin:0 0 6px;font-size:1.55rem;line-height:1.25}.hero p{margin:0;opacity:.92}
.facts{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:14px;font-size:.95rem}.facts span{display:inline-flex;gap:6px;align-items:center}
.test{display:inline-block;background:#fde68a;color:#78350f;border-radius:999px;padding:2px 10px;font-size:.75rem;font-weight:700;margin-bottom:8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;margin-bottom:16px}
.card h2{margin:0 0 4px;font-size:1.1rem}.card .sub{color:var(--muted);font-size:.92rem;margin:0 0 14px}
.slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:10px}
.slot{position:relative}.slot input{position:absolute;opacity:0;pointer-events:none}
.slot label{display:block;text-align:center;padding:12px 6px;border:1.5px solid var(--line);border-radius:10px;font-weight:600;cursor:pointer;transition:.15s;background:#fff}
.slot label small{display:block;font-weight:500;color:var(--muted);font-size:.75rem}
.slot input:checked+label{border-color:var(--accent);background:#eef3fb;color:var(--accent);box-shadow:0 0 0 3px rgba(31,58,99,.12)}
.slot label:hover{border-color:#94a3b8}.slot.taken label{background:#f1f5f9;color:#94a3b8;cursor:not-allowed;text-decoration:line-through}
.slot.mine label{border-color:var(--ok);background:var(--ok-bg);color:var(--ok)}
.btn{display:inline-flex;align-items:center;gap:8px;border:0;border-radius:10px;padding:12px 20px;font:600 1rem system-ui,sans-serif;cursor:pointer;text-decoration:none}
.btn-primary{background:var(--accent);color:#fff}.btn-primary:disabled{opacity:.45;cursor:not-allowed}
.btn-ghost{background:#fff;border:1.5px solid var(--line);color:var(--ink)}.btn-sm{padding:7px 12px;font-size:.88rem;border-radius:8px}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px;align-items:center}
.booked{display:flex;gap:16px;align-items:center;background:var(--ok-bg);border:1px solid #bbf7d0;border-radius:12px;padding:16px}
.booked .big{font-size:1.5rem;font-weight:700;color:var(--ok);line-height:1.2}.booked .check{font-size:2rem}
.prog{list-style:none;margin:0;padding:0;counter-reset:p}
.prog li{counter-increment:p;display:grid;grid-template-columns:38px 1fr;gap:12px;padding:14px 0;border-top:1px solid var(--line)}
.prog li:first-child{border-top:0;padding-top:4px}
.prog li::before{content:counter(p);width:30px;height:30px;border-radius:50%;background:#f3ead6;color:#7c5d17;display:grid;place-items:center;font-weight:700}
.prog .t{font-weight:650}.prog .c{color:var(--muted);font-size:.92rem}.prog .n{font-size:.92rem;margin-top:2px}
.files{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.note{font-size:.9rem;color:var(--muted)}textarea{width:100%;min-height:90px;border:1.5px solid var(--line);border-radius:10px;padding:10px;font:inherit}
.flash{border-radius:10px;padding:12px 14px;margin-bottom:16px;font-weight:600}.flash.ok{background:var(--ok-bg);color:var(--ok)}.flash.err{background:#fef2f2;color:#b91c1c}
details summary{cursor:pointer;color:var(--accent);font-weight:600}
footer{color:var(--muted);font-size:.85rem;text-align:center;margin-top:26px}
CSS;
}

// ---------- Vorschau (Admin) ----------
$preview = isset($_GET['preview']);
if ($preview) {
    require_once __DIR__ . '/app-session.php';
    appSessionStart();
    $isAdmin = !empty($_SESSION['user']['permissions']['Admin']);
    session_write_close();
    if (!$isAdmin) abPage(403, 'Preview', '<div class="card"><h2>Preview</h2><p>Please sign in to the app first.</p></div>');
    $pdo = getDB();
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $round = arRound($pdo, (int)$_GET['preview']) ?? abPage(404, 'Preview', '<div class="card"><h2>Audition not found</h2></div>');
    $me = ['id' => 0, 'FirstName' => 'Name', 'LastName' => '', 'VoicePart' => '', 'AuditionAt' => null, 'Email' => '', 'RoundID' => $round['id']];
    $token = str_repeat('0', 48);
}

// ---------- Link prüfen ----------
$token = $preview ? $token : (string)($_REQUEST['k'] ?? '');
if (!$preview) {
$limiter = new RateLimiter();
$rid = $limiter->getIdentifier('audition-book');
if (!$limiter->check($rid)['allowed']) abPage(429, 'Too many attempts', '<div class="card"><h2>Too many attempts</h2><p>Please wait a few minutes and try again.</p></div>');
$invalid = '<div class="card"><h2>This link is not valid</h2><p>Please use the link from your email, or contact the music office.</p></div>';
if (!preg_match('/^[a-f0-9]{48}$/', $token)) { $limiter->recordFailure($rid); abPage(404, 'Link not valid', $invalid); }

$pdo = getDB();
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$st = $pdo->prepare("SELECT * FROM Applicants WHERE BookingToken = ? AND Archived = 0");
$st->execute([$token]);
$me = $st->fetch(PDO::FETCH_ASSOC);
$round = $me && $me['RoundID'] ? arRound($pdo, (int)$me['RoundID']) : null;
if (!$me || !$round) { $limiter->recordFailure($rid); abPage(404, 'Link not valid', $invalid); }
$limiter->recordSuccess($rid);
}

$first = trim((string)$me['FirstName']) ?: 'there';
$name = trim($me['FirstName'] . ' ' . $me['LastName']);
$mySlot = $me['AuditionAt'] && in_array($me['AuditionAt'], $round['Slots'], true) ? $me['AuditionAt'] : null;
$director = (function () {
    require_once __DIR__ . '/config-helper.php';
    $c = AppConfig::instance();
    return trim((string)$c->get('music_director_name', '')) ?: 'the music director';
})();

// ---------- Noten / Kalender ----------
if ($preview && (isset($_GET['f']) || isset($_GET['ics']) || isset($_GET['live']) || $_SERVER['REQUEST_METHOD'] === 'POST')) {
    // In der Vorschau: Noten direkt, sonst nichts
    if (isset($_GET['f']) && in_array((int)$_GET['f'], arProgramFileIds($round), true)) arStreamFile($pdo, (int)$_GET['f']);
    if (isset($_GET['live'])) { header('Content-Type: application/json'); echo json_encode(['taken' => [], 'mine' => null]); exit; }
    abPage(200, 'Preview', '<div class="card"><h2>Preview</h2><p>Booking is switched off in the preview.</p></div>');
}
if (isset($_GET['f'])) {
    $fid = (int)$_GET['f'];
    if (!in_array($fid, arProgramFileIds($round), true)) { http_response_code(404); exit('File not found'); }
    session_write_close();
    arStreamFile($pdo, $fid);
}
if (isset($_GET['ics'])) {
    if (!$mySlot) abPage(404, 'No time booked', '<div class="card"><p>You have not chosen a time yet.</p></div>');
    header('Content-Type: text/calendar; charset=UTF-8');
    header('Content-Disposition: attachment; filename="audition.ics"');
    echo arIcs($round, $mySlot, 'Audition – ' . $church['short']);
    exit;
}

if (isset($_GET['live'])) {
    header('Content-Type: application/json; charset=UTF-8');
    $t = $pdo->prepare("SELECT AuditionAt FROM Applicants WHERE RoundID = ? AND AuditionAt IS NOT NULL AND id <> ? AND Archived = 0");
    $t->execute([(int)$round['id'], (int)$me['id']]);
    echo json_encode(['taken' => array_values(array_intersect($t->fetchAll(PDO::FETCH_COLUMN), $round['Slots'])), 'mine' => $mySlot]);
    exit;
}

/** Mail an den Music Director. */
$mailDirector = function (string $subject, string $html) use ($pdo) {
    try {
        require_once __DIR__ . '/mail-helper.php';
        if ($to = arDirectorEmail($pdo)) sendChurchMail([$to], $subject, $html, strip_tags($html), ['noFamilyCopy' => true]);
    } catch (Throwable $ex) { error_log('[audition-book] notify: ' . $ex->getMessage()); }
};
$log = fn(string $subject, ?string $body = null) => $pdo->prepare("INSERT INTO ApplicantActivity (ApplicantID, Kind, Subject, Body, created_at, created_by) VALUES (?, 'booking', ?, ?, NOW(), 'booking link')")
    ->execute([(int)$me['id'], mb_substr($subject, 0, 255), $body]);

$flash = '';
$closed = !empty($round['Closed']) || arIsPast($round['AuditionDate'] . ' 23:59:00');

// ---------- Buchen ----------
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !$closed) {
    if (!empty($_POST['none'])) {
        $msg = mb_substr(trim((string)($_POST['message'] ?? '')), 0, 2000);
        $log("None of the times work", $msg ?: null);
        $mailDirector("Audition: no time works for $name",
            '<p><strong>' . $e($name) . '</strong> wrote that none of the audition times on ' . $e(arDayText($round['AuditionDate'])) . ' work for them.</p>'
            . ($msg !== '' ? '<blockquote style="border-left:3px solid #cbd5e1;margin:0;padding:4px 12px">' . nl2br($e($msg)) . '</blockquote>' : ''));
        $flash = '<div class="flash ok">Thank you — your message went to ' . $e($director) . '. We will get back to you.</div>';
    } else {
        $slot = (string)($_POST['slot'] ?? '');
        if (!in_array($slot, $round['Slots'], true) || arIsPast($slot)) {
            $flash = '<div class="flash err">Please choose one of the times below.</div>';
        } else {
            $pdo->beginTransaction();
            $pdo->prepare("SELECT id FROM AuditionRounds WHERE id = ? FOR UPDATE")->execute([(int)$round['id']]);
            $t = $pdo->prepare("SELECT COUNT(*) FROM Applicants WHERE RoundID = ? AND AuditionAt = ? AND id <> ? AND Archived = 0");
            $t->execute([(int)$round['id'], $slot, (int)$me['id']]);
            if ((int)$t->fetchColumn() > 0) {
                $pdo->rollBack();
                $flash = '<div class="flash err">Sorry — someone just took that time. Please choose another one.</div>';
            } else {
                $pdo->prepare("UPDATE Applicants SET AuditionAt = ?, BookedAt = ?, Status = IF(Status IN ('new','contacted'), 'audition', Status), modified_at = NOW(), modified_by = 'booking link' WHERE id = ?")
                    ->execute([$slot, arNow(), (int)$me['id']]);
                $pdo->commit();
                $was = $mySlot;
                $mySlot = $slot;
                $when = arDayText($round['AuditionDate']) . ' at ' . arTimeText($slot);
                $log(($was ? 'Changed audition time to ' : 'Booked audition time ') . $when);
                $mailDirector(($was ? 'Audition time changed: ' : 'Audition booked: ') . "$name – " . arTimeText($slot),
                    '<p><strong>' . $e($name) . '</strong>' . ($me['VoicePart'] ? ' (' . $e($me['VoicePart']) . ')' : '') . ' ' . ($was ? 'changed their audition to' : 'booked')
                    . ' <strong>' . $e($when) . '</strong>' . ($was ? ' (before: ' . $e(arTimeText($was)) . ')' : '') . '.</p><p>' . $e($round['Title']) . ($round['IsTest'] ? ' — TEST' : '') . '</p>');
                $flash = '<div class="flash ok">✓ You are booked for ' . $e($when) . '.</div>';
            }
        }
    }
}

// ---------- Seite ----------
$taken = [];
$t = $pdo->prepare("SELECT AuditionAt FROM Applicants WHERE RoundID = ? AND AuditionAt IS NOT NULL AND id <> ? AND Archived = 0");
$t->execute([(int)$round['id'], (int)$me['id']]);
foreach ($t->fetchAll(PDO::FETCH_COLUMN) as $x) $taken[$x] = true;

$day = arDayText($round['AuditionDate']);
$intro = trim((string)$round['Intro']) !== '' ? nl2br($e($round['Intro']))
    : 'Thank you for your interest in singing with us! Please choose a time for your audition below and download the music you will need.';
$hero = ($preview ? '<div class="flash ok">👁 Preview — this is what each invited person sees (with their own name). Booking is switched off here.</div>' : '')
    . '<section class="hero">' . ($round['IsTest'] ? '<span class="test">TEST</span>' : '')
    . '<h1>Hi ' . $e($first) . ' — ' . $e($round['Title']) . '</h1><p>' . $intro . '</p>'
    . '<div class="facts"><span>📅 ' . $e($day) . '</span><span>⏱ ' . (int)$round['SlotMinutes'] . ' minutes</span>'
    . ($round['Location'] ? '<span>📍 ' . $e($round['Location']) . '</span>' : '') . '</div></section>';

$self = $preview ? '?preview=' . (int)$round['id'] : '?k=' . $e($token);
if ($closed) {
    $timeCard = '<section class="card"><h2>Your time</h2>' . ($mySlot
        ? '<div class="booked"><div class="check">✓</div><div><div class="big">' . $e(arTimeText($mySlot)) . '</div><div>' . $e($day) . '</div></div></div>'
        : '<p class="sub">Booking for this audition is closed. Please contact the music office.</p>') . '</section>';
} else {
    $grid = '';
    foreach ($round['Slots'] as $s) {
        $isMine = $s === $mySlot; $isTaken = isset($taken[$s]); $past = arIsPast($s);
        $grid .= '<div class="slot' . ($isTaken || $past ? ' taken' : '') . ($isMine ? ' mine' : '') . '"><input type="radio" name="slot" id="s' . md5($s) . '" value="' . $e($s) . '"'
            . ($isTaken || $past ? ' disabled' : '') . ($isMine ? ' checked' : '') . '><label for="s' . md5($s) . '">' . $e(arTimeText($s))
            . '<small>' . ($isMine ? 'your time' : ($isTaken ? 'taken' : ($past ? 'over' : 'free'))) . '</small></label></div>';
    }
    $form = '<form method="post" action="' . $self . '"><input type="hidden" name="k" value="' . $e($token) . '"><div class="slots">' . $grid . '</div>'
        . '<div class="actions"><button class="btn btn-primary" id="bookBtn" disabled>' . ($mySlot ? 'Change to this time' : 'Book this time') . '</button>'
        . '<span class="note" id="pick">' . ($mySlot ? 'Pick a different time to change it.' : 'Pick a time above.') . '</span></div>'
        . '<div class="live" id="live">● Times update live.</div></form>';
    $timeCard = '<section class="card"><h2>' . ($mySlot ? 'Your time' : 'Choose your time') . '</h2>'
        . ($mySlot ? '<div class="booked"><div class="check">✓</div><div><div class="big">' . $e(arTimeText($mySlot)) . '</div><div>' . $e($day) . '</div>'
            . '<div class="actions" style="margin-top:8px"><a class="btn btn-ghost btn-sm" href="' . $self . '&amp;ics=1">📅 Add to calendar</a></div></div></div>'
            . '<details style="margin-top:14px"><summary>Change my time</summary><div style="margin-top:12px">' . $form . '</div></details>'
            : '<p class="sub">Each audition takes about ' . (int)$round['SlotMinutes'] . ' minutes. Times that are already taken are crossed out.</p>' . $form)
        . '</section>';
}

$dual = arIsDual($me['VoicePart'] ?? '');
$voiceNote = arVoiceNote($round, $me['VoicePart'] ?? '');
$items = '';
foreach ($round['Program'] as $it) {
    $files = '';
    foreach ((array)($it['files'] ?? []) as $f) {
        $icon = preg_match('/record|audio|video/i', (string)$f['label']) ? '🎧' : '⬇';
        $files .= '<a class="btn btn-ghost btn-sm" href="' . $self . '&amp;f=' . (int)$f['id'] . '" target="_blank" rel="noopener">' . $icon . ' ' . $e($f['label']) . '</a>';
    }
    if (!empty($it['secret'])) { $files = ''; $it['composer'] = ''; }   // Vom-Blatt-Stück: nur im Booklet
    $items .= '<li><div><div class="t">' . $e($it['title']) . '</div>' . (!empty($it['composer']) ? '<div class="c">' . $e($it['composer']) . '</div>' : '')
        . (!empty($it['note']) ? '<div class="n">' . $e($it['note']) . '</div>' : '')
        . ($dual && !empty($it['part']) ? '<span class="part">You sing: ' . $e($it['part']) . '</span>' : '')
        . ($files ? '<div class="files">' . $files . '</div>' : '') . '</div></li>';
}
$progCard = $items ? '<section class="card"><h2>What to prepare</h2><p class="sub">Please download the music and prepare these pieces.</p>' . ($voiceNote ? '<div class="dual">🎶 ' . $e($voiceNote) . '</div>' : '') . '<ol class="prog">' . $items . '</ol></section>' : '';

$mapCard = '';
if ($round['MapLat'] !== null && $round['MapLng'] !== null) {
    $ll = rawurlencode(((float)$round['MapLat']) . ',' . ((float)$round['MapLng']));
    $mapCard = '<section class="card"><h2>Where</h2>' . ($round['Location'] ? '<p class="sub">' . $e($round['Location']) . '</p>' : '')
        . '<iframe class="map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Map" src="https://maps.google.com/maps?q=' . $ll . '&amp;z=17&amp;output=embed"></iframe>'
        . '<a class="maplink" href="https://www.google.com/maps/dir/?api=1&amp;destination=' . $ll . '" target="_blank" rel="noopener">🧭 Directions in Google Maps</a></section>';
}

$noneCard = $closed ? '' : '<section class="card"><details><summary>None of these times work for me</summary><form method="post" action="' . $self . '" style="margin-top:12px">'
    . '<input type="hidden" name="k" value="' . $e($token) . '"><input type="hidden" name="none" value="1">'
    . '<textarea name="message" placeholder="Let us know when you could come instead…"></textarea>'
    . '<div class="actions"><button class="btn btn-ghost">Send to ' . $e($director) . '</button></div></form></details></section>';

$liveUrl = json_encode(($preview ? '?preview=' . (int)$round['id'] : '?k=' . $token) . '&live=1');
$script = <<<JS
<script>
(function(){
  var pick=document.getElementById("pick"),btn=document.getElementById("bookBtn"),live=document.getElementById("live");
  document.querySelectorAll(".slot input").forEach(function(r){r.addEventListener("change",function(){if(btn)btn.disabled=false;if(pick)pick.textContent=r.nextElementSibling.firstChild.textContent+" selected";});});
  if(!btn)return;
  // Live: Zeiten, die gerade jemand anderes gebucht hat, sofort sperren
  function refresh(){
    fetch($liveUrl,{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){
      var taken={};(d.taken||[]).forEach(function(t){taken[t]=1;});
      document.querySelectorAll(".slot input").forEach(function(inp){
        var box=inp.parentNode,small=inp.nextElementSibling.querySelector("small"),was=inp.disabled&&box.classList.contains("taken");
        if(box.classList.contains("mine")||small.textContent==="over")return;
        if(taken[inp.value]){
          if(!was){box.classList.add("taken","just-taken");small.textContent="taken";
            if(inp.checked){inp.checked=false;btn.disabled=true;if(pick)pick.textContent="Sorry, someone just booked that time — please pick another one.";}}
          inp.disabled=true;
        }else if(was){inp.disabled=false;box.classList.remove("taken","just-taken");small.textContent="free";}
      });
      if(live)live.textContent="● Times update live · checked "+new Date().toLocaleTimeString([], {hour:"numeric",minute:"2-digit",second:"2-digit"});
    }).catch(function(){});
  }
  setInterval(function(){if(!document.hidden)refresh();},5000);
  document.addEventListener("visibilitychange",function(){if(!document.hidden)refresh();});
})();
</script>
JS;
// CSP der Seite: Inline-Skript erlauben (nur dieses kleine Auswahl-Skript)
header_remove('Content-Security-Policy');
abPage(200, 'Audition – ' . $round['Title'], $flash . $hero
    . '<div class="cols"><div class="col">' . $timeCard . $mapCard . $noneCard . '</div><div class="col">' . $progCard . '</div></div>'
    . '<footer>' . $e($church['full']) . ($church['address'] ? ' · ' . $e($church['address']) : '') . '</footer>' . $script);
