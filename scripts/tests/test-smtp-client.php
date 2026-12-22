<?php
/**
 * scripts/tests/test-smtp-client.php — SmtpMailClient gegen einen lokalen Schein-SMTP-Server.
 *
 * Testet:
 *   1. Pure Hilfen      — dotStuff (RFC 5321), GmailClient::withName
 *   2. Protokoll        — MAIL/RCPT/DATA-Ablauf, Bcc nur im Umschlag, Message-ID, Fehlerpfade
 *   3. Schutz           — kein Passwort über unverschlüsselte Verbindung, STARTTLS fehlt
 *   4. sendChurchMail   — Cc/Bcc geprüft und nur einmal, Bcc nur im Umschlag (über die Mail-Einstellungen)
 *
 * Der Server läuft als eigener PHP-Prozess auf 127.0.0.1 (freier Port), keine echten Mails, keine
 * Dateien im Secrets-Ordner. Braucht eine .env (lokal: APP_SECRETS_PATH=/tmp/x.env mit „X=1").
 *
 * Run: php scripts/tests/test-smtp-client.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

error_reporting(E_ALL);
ini_set('display_errors', '1');

$apiDir = dirname(__DIR__, 2) . '/api';
require_once $apiDir . '/SmtpMailClient.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

/**
 * Startet den Schein-Server (eine Verbindung) → [Prozess, Pipes, Port].
 * $ehlo: Erweiterungszeilen nach „250-fake"; MAIL FROM/RCPT mit „reject" → 553/550.
 * $bind: Adresse des Servers (127.0.0.1 oder [::1]); $delay: Sekunden Pause vor jeder Antwort.
 */
function startFakeServer(array $ehlo = ['SIZE 35882577', '8BITMIME'], string $bind = '127.0.0.1', float $delay = 0): array {
    $script = <<<'PHP'
$ehlo = json_decode($argv[1], true);
$srv = stream_socket_server('tcp://' . $argv[2] . ':0', $errno, $errstr);
if (!$srv) { echo "0\n"; exit; }
echo substr(strrchr(stream_socket_get_name($srv, false), ':'), 1), "\n";
$c = @stream_socket_accept($srv, 10);
if (!$c) exit;
$log = [];
$delay = (float)$argv[3];
$say = function ($s) use ($c, $delay) { if ($delay > 0) usleep((int)($delay * 1e6)); @fwrite($c, $s . "\r\n"); };
$say('220 fake.test ESMTP');
while (($line = fgets($c)) !== false) {
    $line = rtrim($line, "\r\n");
    $log[] = $line;
    $cmd = strtoupper(substr($line, 0, 4));
    if ($cmd === 'EHLO') {
        $lines = array_merge(['fake.test'], $ehlo);
        foreach ($lines as $i => $l) $say('250' . ($i === count($lines) - 1 ? ' ' : '-') . $l);
    } elseif ($cmd === 'MAIL') {
        $say(str_contains($line, 'needauth') ? '530 5.7.0 Authentication Required'
            : (str_contains($line, 'notauth') ? '553 5.7.1 Sender not authorized'
            : (str_contains($line, 'reject') ? '553 5.7.1 Sender address not allowed' : '250 OK')));
    } elseif ($cmd === 'RSET') {
        $say('250 Flushed');
    } elseif ($cmd === 'RCPT') {
        $say(str_contains($line, 'reject') ? '550 5.1.1 No such user' : '250 OK');
    } elseif ($cmd === 'DATA') {
        $say('354 Go ahead');
        $data = '';
        while (($l = fgets($c)) !== false && $l !== ".\r\n") $data .= $l;
        $log[] = '<<DATA>>' . base64_encode($data);
        $say('250 2.0.0 queued');
    } elseif ($cmd === 'QUIT') {
        $say('221 bye');
        break;
    } else {
        $say('502 unknown');
    }
}
echo json_encode($log), "\n";
PHP;
    $proc = proc_open([PHP_BINARY, '-r', $script, '--', json_encode($ehlo), $bind, (string)$delay], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $port = (int)trim((string)fgets($pipes[1]));
    return [$proc, $pipes, $port];
}

/** Wartet auf das Serverende → Protokoll-Zeilen (DATA als eigener Eintrag). */
function serverLog(array $srv): array {
    [$proc, $pipes] = $srv;
    $out = stream_get_contents($pipes[1]);
    foreach ($pipes as $p) fclose($p);
    proc_close($proc);
    return json_decode(trim((string)$out), true) ?: [];
}

function dataOf(array $log): string {
    foreach ($log as $l) if (str_starts_with($l, '<<DATA>>')) return base64_decode(substr($l, 8));
    return '';
}

// ============================================================
// 1) Pure Hilfen
// ============================================================
echo "=== 1) Pure helpers ===\n";

check('dotStuff doubles leading dots', SmtpMailClient::dotStuff("a\r\n.b\r\n..c\r\n") === "a\r\n..b\r\n...c\r\n");
check('dotStuff doubles a dot on the first line', SmtpMailClient::dotStuff(".x") === "..x\r\n");
check('dotStuff turns bare LF into CRLF', SmtpMailClient::dotStuff("a\nb\r\n") === "a\r\nb\r\n");
check('dotStuff leaves inner dots alone', SmtpMailClient::dotStuff("a.b\r\n") === "a.b\r\n");

check('withName adds a quoted name', GmailClient::withName('a@b.org', 'St. Ignatius Music') === '"St. Ignatius Music" <a@b.org>');
check('withName without name → bare address', GmailClient::withName('a@b.org', '') === 'a@b.org');
check('withName keeps an existing name', GmailClient::withName('X <a@b.org>', 'Y') === 'X <a@b.org>');
check('withName strips quotes and brackets', GmailClient::withName('a@b.org', 'A "B" <C>') === '"A B C" <a@b.org>');
check('encodeAddress quotes names with specials', GmailClient::encodeAddress('"St. Ignatius Music" <a@b.org>') === '"St. Ignatius Music" <a@b.org>');
check('encodeAddress quotes a comma name', GmailClient::encodeAddress('Smith, John <a@b.org>') === '"Smith, John" <a@b.org>');
check('encodeAddress leaves plain names bare', GmailClient::encodeAddress('"Music" <a@b.org>') === 'Music <a@b.org>');
check('withName result encodes through encodeAddress',
    GmailClient::encodeAddress(GmailClient::withName('a@b.org', 'Hintermüller')) === '=?UTF-8?B?' . base64_encode('Hintermüller') . '?= <a@b.org>');

// ============================================================
// 2) Protokoll gegen den Schein-Server
// ============================================================
echo "\n=== 2) SMTP session ===\n";

$srv = startFakeServer();
check('Fake server started', $srv[2] > 0);
$client = new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']);
check('isConfigured with host/port/from', $client->isConfigured());
$r = $client->sendMessage([
    'to'      => ['a@example.org', 'b@example.org'],
    'cc'      => 'c@example.org',
    'bcc'     => ['hidden@example.org'],
    'from'    => GmailClient::withName('music@example.org', 'Music'),
    'replyTo' => 'office@example.org',
    'subject' => 'Music for Sunday',
    'html'    => '<p>Hello</p>',
    'attachments' => [['data' => '%PDF-1.4 fake', 'name' => 'x.pdf']],
]);
$log = serverLog($srv);
$data = dataOf($log);
check('Send ok', $r['ok'] === true, (string)$r['error']);
check('Envelope sender', in_array('MAIL FROM:<music@example.org>', $log, true));
check('RCPT for to, cc and bcc', count(array_filter($log, fn($l) => str_starts_with($l, 'RCPT TO:'))) === 4
    && in_array('RCPT TO:<hidden@example.org>', $log, true));
check('QUIT after DATA', end($log) === 'QUIT');
check('Bcc not in the headers', $data !== '' && !preg_match('/^Bcc:/mi', $data));
check('Cc header present', (bool)preg_match('/^Cc: c@example\.org\r$/m', $data));
check('From with sender name', str_contains($data, "From: Music <music@example.org>\r\n"));
check('Reply-To header', str_contains($data, "Reply-To: office@example.org\r\n"));
check('Message-ID matches returned id', $r['id'] !== null && str_contains($data, 'Message-ID: <' . $r['id'] . ">\r\n"));
check('Attachment part present', str_contains($data, 'filename="x.pdf"'));

$srv = startFakeServer();
$r = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))
    ->sendMessage(['to' => ['ok@example.org', 'reject@example.org'], 'subject' => 'x', 'html' => 'y']);
$log = serverLog($srv);
check('Rejected recipient → not ok', $r['ok'] === false);
check('Error names the recipient and code', str_contains((string)$r['error'], 'reject@example.org') && str_contains((string)$r['error'], '(550)'), (string)$r['error']);
check('Nothing sent after a rejected recipient', !in_array('DATA', $log, true));

$srv = startFakeServer();
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))->testConnection();
$log = serverLog($srv);
check('testConnection ok without login', $t['ok'] === true, (string)$t['error']);
check('testConnection checks the sender, then resets', in_array('MAIL FROM:<music@example.org>', $log, true) && in_array('RSET', $log, true));
check('testConnection sends nothing', !array_filter($log, fn($l) => preg_match('/^(RCPT|DATA)/', $l)));

$srv = startFakeServer();
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'reject@example.org']))->testConnection();
serverLog($srv);
check('Rejected sender → testConnection fails', $t['ok'] === false && str_contains((string)$t['error'], 'refused the sender address') && str_contains((string)$t['error'], '(553)'), (string)$t['error']);

$srv = startFakeServer();
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'needauth@example.org']))->testConnection();
serverLog($srv);
check('530 at MAIL FROM → asks for a login', $t['ok'] === false && str_contains((string)$t['error'], 'requires a login') && str_contains((string)$t['error'], '(530)'), (string)$t['error']);

$srv = startFakeServer();
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'notauth@example.org']))->testConnection();
serverLog($srv);
check('"Sender not authorized" stays a sender rejection', $t['ok'] === false && str_contains((string)$t['error'], 'refused the sender address'), (string)$t['error']);

// Obergrenze für den ganzen Vorgang: jede Antwort kommt nach 0,7 s, erlaubt sind 2 s insgesamt
class ShortBudgetSmtpClient extends SmtpMailClient { const TEST_BUDGET = 2; }
$srv = startFakeServer(['8BITMIME'], '127.0.0.1', 0.7);
$t0 = microtime(true);
$t = (new ShortBudgetSmtpClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))->testConnection();
$took = microtime(true) - $t0;
serverLog($srv);
check('Slow server stops at the overall budget', $t['ok'] === false && $took < 3.5, sprintf('%.1fs: %s', $took, (string)$t['error']));
check('Budget timeout says "took too long", not a sender problem', str_contains((string)$t['error'], 'took too long'), (string)$t['error']);

// Senden: ohne 'budget' keine Obergrenze (große Mails), mit 'budget' schon
$srv = startFakeServer(['8BITMIME'], '127.0.0.1', 0.4);
$r = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))
    ->sendMessage(['to' => ['a@example.org'], 'subject' => 'x', 'html' => 'y']);
serverLog($srv);
check('Send without budget completes on a slow server', $r['ok'] === true, (string)$r['error']);
$srv = startFakeServer(['8BITMIME'], '127.0.0.1', 0.4);
$r = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))
    ->sendMessage(['to' => ['a@example.org'], 'subject' => 'x', 'html' => 'y', 'budget' => 1]);
serverLog($srv);
check('Send with a budget stops early', $r['ok'] === false && str_contains((string)$r['error'], 'took too long'), (string)$r['error']);

$srv = startFakeServer(['8BITMIME'], '[::1]');
if ($srv[2] > 0) {
    $t = (new SmtpMailClient(['host' => '::1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'music@example.org']))->testConnection();
    serverLog($srv);
    check('IPv6 host connects', $t['ok'] === true, (string)$t['error']);
} else {
    serverLog($srv);
    echo "  SKIP  IPv6 host connects (no IPv6 loopback)\n";
}

$many = array_map(fn($i) => "member$i@example.org", range(1, 60));
$mime = GmailClient::buildMime(['to' => $many, 'subject' => 'x', 'html' => 'y']);
$longest = max(array_map('strlen', explode("\r\n", $mime)));
check('60 recipients: no header line over 998 chars', $longest <= 998, "longest=$longest");
check('Short To list stays on one line', GmailClient::addressHeader('To', ['a@x.org', 'b@x.org']) === 'To: a@x.org, b@x.org');

// ============================================================
// 3) Schutz
// ============================================================
echo "\n=== 3) Safety ===\n";

$srv = startFakeServer();
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'starttls', 'username' => 'u', 'password' => 'secret', 'from_email' => 'm@example.org']))->testConnection();
$log = serverLog($srv);
check('Missing STARTTLS → error', $t['ok'] === false && str_contains((string)$t['error'], 'does not offer STARTTLS'), (string)$t['error']);
check('No login attempted without TLS', !array_filter($log, fn($l) => str_starts_with($l, 'AUTH')));
check('Password never on the wire', !array_filter($log, fn($l) => str_contains($l, 'secret') || str_contains($l, base64_encode('secret'))));

$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => 9, 'security' => 'none', 'username' => 'u', 'password' => 'p', 'from_email' => 'm@example.org']))->testConnection();
check('Password with security=none refused', $t['ok'] === false && str_contains((string)$t['error'], 'unencrypted'), (string)$t['error']);

$closed = stream_socket_server('tcp://127.0.0.1:0');
$closedPort = (int)parse_url('tcp://' . stream_socket_get_name($closed, false), PHP_URL_PORT);
fclose($closed);
$t = (new SmtpMailClient(['host' => '127.0.0.1', 'port' => $closedPort, 'security' => 'none', 'from_email' => 'm@example.org']))->testConnection();
check('Closed port → could not connect', $t['ok'] === false && str_contains((string)$t['error'], 'Could not connect'), (string)$t['error']);

check('Missing from address → not configured', !(new SmtpMailClient(['host' => 'x.org', 'port' => 587]))->isConfigured());

// ============================================================
// 4) sendChurchMail: Cc/Bcc über die Mail-Einstellungen der Instanz
// ============================================================
echo "\n=== 4) sendChurchMail ===\n";

$secrets = sys_get_temp_dir() . '/church-smtp-test-' . bin2hex(random_bytes(4));
mkdir($secrets, 0700);
putenv("CHURCH_TEST_SECRETS_DIR=$secrets");
putenv('CHURCH_MAIL_LOG_OFF=1');
// Auf der Testinstanz (APP_ENV=test) leitet TestMailGuard jede Mail an TEST_MAIL_TO um; hier geht es um
// den echten Versandweg, also für diesen Abschnitt ohne Testmodus.
$appEnv = $_ENV['APP_ENV'] ?? getenv('APP_ENV');
unset($_ENV['APP_ENV']);
putenv('APP_ENV');
$srv = startFakeServer();
file_put_contents("$secrets/mail-settings.json", json_encode(['provider' => 'smtp',
    'smtp' => ['host' => '127.0.0.1', 'port' => $srv[2], 'security' => 'none', 'from_email' => 'm@example.org']]));
require_once $apiDir . '/mail-helper.php';
$r = sendChurchMail(['director@example.org'], 'Invitation', '<p>Hi</p>', 'Hi',
    ['kind' => 'test', 'bcc' => ['ona@example.org', 'not an address', ' ONA@example.org ', 'don@example.org', 'DIRECTOR@example.org']]);
$log = serverLog($srv);
$rcpts = array_values(array_map(fn($l) => strtolower(trim(substr($l, 8))), array_filter($log, fn($l) => str_starts_with($l, 'RCPT TO:'))));
$data = dataOf($log);
check('sendChurchMail with Bcc: sent', $r['ok'] === true, (string)($r['error'] ?? ''));
check('Bcc: each valid address once, invalid ones dropped', $rcpts === ['<director@example.org>', '<ona@example.org>', '<don@example.org>'], implode(' ', $rcpts));
check('Bcc: To header only the To address', (bool)preg_match('/^To: director@example\.org\r?$/m', $data));
check('Bcc: no Bcc header in the message', !preg_match('/^Bcc:/mi', $data));
check('mailValidAddresses: trimmed, valid, once regardless of case', mailValidAddresses([' a@x.org', 'A@X.org', 'nope', 'b@x.org']) === ['a@x.org', 'b@x.org']);
@unlink("$secrets/mail-settings.json");
@rmdir($secrets);
if ($appEnv !== false && $appEnv !== null) { $_ENV['APP_ENV'] = $appEnv; putenv("APP_ENV=$appEnv"); }

// ============================================================
echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
