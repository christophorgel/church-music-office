<?php
/**
 * api/SmtpMailClient.php — Mailversand über einen SMTP-Server, Gegenstück zu GmailClient und
 * MsGraphMailClient mit GLEICHER Schnittstelle: sendMessage([...]) → ['ok','id','http','error'].
 * Aktiv, wenn Settings → Email Sending „SMTP server" gewählt ist (mail-helper.php churchMailClient()).
 *
 * Zugang (mail-credentials.php mail_smtp_config()): host, port, security, username, password, from_email.
 *   security: 'starttls' (meist Port 587), 'ssl' (implizites TLS, meist 465) oder 'none' (nur ohne
 *   Anmeldung — ein Passwort geht nie unverschlüsselt raus). Zertifikate werden immer geprüft.
 *   Gmail/Google Workspace: smtp.gmail.com, 587, starttls, Konto-Adresse + App-Passwort.
 *
 * Die Nachricht baut GmailClient::buildMime (gleiche MIME wie beim Gmail-Versand); Bcc steht nur im
 * Umschlag (RCPT TO), nie im Header. Anhänge: wie GmailClient (path / url / data).
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/mail-credentials.php';
require_once __DIR__ . '/GmailClient.php';

class SmtpMailClient {
    const TIMEOUT      = 30;    // Sekunden pro Antwort
    const DATA_TIMEOUT = 120;   // Antwort nach dem Nachrichtentext (große Anhänge)
    /*
     * Obergrenze für den ganzen Vorgang (Sekunden), nur für die Wege aus Settings → Email Sending:
     * die Seite wartet 180 s auf die Antwort, der Server muss vorher fertig sein, sonst meldet sie
     * einen Fehler, während der Vorgang im Hintergrund doch noch speichert. Normale Sends (Kantor-
     * Mails mit großen PDFs, Cron) haben keine Obergrenze — nur die Wartezeit je Schritt — sonst
     * käme eine zugestellte Mail als „fehlgeschlagen" zurück und würde doppelt verschickt.
     */
    const TEST_BUDGET = 60;

    private array $cfg;
    /** @var resource|null */
    private $sock = null;
    private float $deadline = 0;

    public function __construct(?array $cfg = null) {
        $this->cfg = $cfg ?? mail_smtp_config();
    }

    public function isConfigured(): bool {
        return trim((string)($this->cfg['host'] ?? '')) !== ''
            && (int)($this->cfg['port'] ?? 0) > 0
            && filter_var((string)($this->cfg['from_email'] ?? ''), FILTER_VALIDATE_EMAIL);
    }

    /** Wie GmailClient::resolveAttachments — damit Aufrufer (mail-send.php) alle Clients gleich nutzen. */
    public function resolveAttachments(array $attachments): array {
        return GmailClient::resolveAttachments($attachments);
    }

    public function sendMessage(array $opts): array {
        try {
            if (!$this->isConfigured()) throw new Exception('SMTP not configured (Settings → Email Sending)');
            $to  = GmailClient::normalizeAddressList($opts['to'] ?? []);
            if (!$to) throw new Exception('SmtpMailClient: no valid recipients');
            $cc  = GmailClient::normalizeAddressList($opts['cc'] ?? []);
            $bcc = GmailClient::normalizeAddressList($opts['bcc'] ?? []);
            $fromEmail = trim((string)$this->cfg['from_email']);

            $messageId = bin2hex(random_bytes(16)) . '@' . (substr(strrchr($fromEmail, '@'), 1) ?: 'localhost');
            $mime = 'Message-ID: <' . $messageId . ">\r\n" . GmailClient::buildMime([
                'to'          => $to,
                'cc'          => $cc,
                'from'        => !empty($opts['from']) ? $opts['from'] : GmailClient::withName($fromEmail, $opts['fromName'] ?? mail_from_name()),
                'replyTo'     => $opts['replyTo'] ?? '',
                'subject'     => $opts['subject'] ?? '',
                'html'        => $opts['html'] ?? '',
                'text'        => $opts['text'] ?? '',
                'attachments' => $this->resolveAttachments($opts['attachments'] ?? []),
            ]);

            try {
                // $opts['budget']: Obergrenze in Sekunden (Testmail aus den Settings), sonst keine
                $this->deadline = !empty($opts['budget']) ? microtime(true) + (float)$opts['budget'] : 0;
                $this->open();
                $this->command('MAIL FROM:<' . $fromEmail . '>', [250]);
                foreach (array_unique(array_merge($to, $cc, $bcc)) as $rcpt) {
                    $this->command('RCPT TO:<' . $rcpt . '>', [250, 251], 'Recipient ' . $rcpt . ' rejected');
                }
                $this->command('DATA', [354]);
                $this->write(self::dotStuff($mime) . ".\r\n");
                $this->expect([250], 'Message rejected', self::DATA_TIMEOUT);
                $this->quit();
            } finally {
                $this->close();
            }
            return ['ok' => true, 'id' => $messageId, 'http' => 250, 'error' => null];
        } catch (Throwable $e) {
            return ['ok' => false, 'id' => null, 'http' => 0, 'error' => $e->getMessage()];
        }
    }

    /**
     * Verbindung, Anmeldung und Absender prüfen, ohne etwas zu senden (MAIL FROM, dann RSET)
     * → ['ok' => bool, 'error' => ?string]. Fängt Server ab, die die Absenderadresse ablehnen.
     */
    public function testConnection(): array {
        try {
            $this->deadline = microtime(true) + static::TEST_BUDGET;
            $this->open();
            try {
                $this->command('MAIL FROM:<' . trim((string)($this->cfg['from_email'] ?? '')) . '>', [250], 'The server refused the sender address');
            } catch (Exception $e) {
                /*
                 * 530 / 5.7.0 „Authentication required" ohne Benutzername: kein Problem der Adresse,
                 * sondern fehlende Anmeldung. „Sender not authorized" (5.7.1) bleibt eine Absender-Ablehnung.
                 */
                $msg = $e->getMessage();
                $noLogin = trim((string)($this->cfg['username'] ?? '')) === '';
                if ($noLogin && (preg_match('/\(530\)$/', $msg) || preg_match('/\b5\.7\.0\b|authentication required/i', $msg))) {
                    throw new Exception('The server requires a login — enter the username and password. '
                        . substr($e->getMessage(), strlen('The server refused the sender address: ')));
                }
                throw $e;
            }
            $this->command('RSET', [250]);
            $this->quit();
            return ['ok' => true, 'error' => null];
        } catch (Throwable $e) {
            return ['ok' => false, 'error' => $e->getMessage()];
        } finally {
            $this->close();
        }
    }

    // ─────────────── Protokoll ───────────────

    /** Verbinden, EHLO, ggf. STARTTLS, Anmeldung. */
    private function open(): void {
        $host     = trim((string)($this->cfg['host'] ?? ''));
        $port     = (int)($this->cfg['port'] ?? 0);
        $security = (string)($this->cfg['security'] ?? 'starttls');
        $user     = (string)($this->cfg['username'] ?? '');
        if (!in_array($security, MAIL_SMTP_SECURITY, true)) throw new Exception('Unknown SMTP security setting');
        if ($user !== '' && $security === 'none') {
            throw new Exception('Refusing to send the SMTP password over an unencrypted connection — choose STARTTLS or SSL/TLS');
        }

        $ctx = stream_context_create(['ssl' => [
            'peer_name' => $host, 'verify_peer' => true, 'verify_peer_name' => true, 'SNI_enabled' => true,
        ]]);
        $addr = filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) ? '[' . $host . ']' : $host;
        $remote = ($security === 'ssl' ? 'ssl://' : 'tcp://') . $addr . ':' . $port;
        $sock = @stream_socket_client($remote, $errno, $errstr, $this->waitFor(self::TIMEOUT), STREAM_CLIENT_CONNECT, $ctx);
        if (!$sock) {
            // Bei ssl:// bleibt $errstr bei Zertifikatsfehlern meist leer
            $why = $errstr !== '' ? $errstr : ($security === 'ssl' ? 'TLS handshake failed — check the certificate, or try STARTTLS on port 587' : '');
            throw new Exception("Could not connect to $host:$port" . ($why !== '' ? " ($why)" : ''));
        }
        $this->sock = $sock;
        $this->expect([220], 'Server did not greet' . ($security !== 'ssl' && $port === 465 ? ' (port 465 usually needs SSL/TLS)' : ''));

        $ext = $this->ehlo();
        if ($security === 'starttls') {
            if (!isset($ext['STARTTLS'])) throw new Exception("$host:$port does not offer STARTTLS — try SSL/TLS (usually port 465)");
            $this->command('STARTTLS', [220]);
            if (!@stream_socket_enable_crypto($this->sock, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) {
                throw new Exception('TLS handshake with ' . $host . ' failed (certificate or protocol)');
            }
            $ext = $this->ehlo();
        }
        if ($user !== '') $this->auth($user, (string)($this->cfg['password'] ?? ''), (string)($ext['AUTH'] ?? ''), $host);
    }

    /** EHLO → Erweiterungen ['STARTTLS' => '', 'AUTH' => 'PLAIN LOGIN', …]. */
    private function ehlo(): array {
        $lines = $this->command('EHLO ' . self::heloName(), [250]);
        $ext = [];
        foreach (array_slice($lines, 1) as $l) {
            // „AUTH PLAIN LOGIN" und die alte Schreibweise „AUTH=PLAIN LOGIN"
            $parts = preg_split('/[ =]/', trim(substr($l, 4)), 2);
            $key = strtoupper($parts[0]);
            $ext[$key] = trim(($ext[$key] ?? '') . ' ' . ($parts[1] ?? ''));
        }
        return $ext;
    }

    private function auth(string $user, string $pass, string $mechanisms, string $host): void {
        $mechs = array_map('strtoupper', preg_split('/\s+/', trim($mechanisms)) ?: []);
        $failed = 'SMTP login failed';
        if (preg_match('/(^|\.)(gmail|googlemail)\.com$/i', $host)) {
            $failed .= ' (Gmail needs an app password: myaccount.google.com/apppasswords)';
        }
        if (in_array('PLAIN', $mechs, true)) {
            $this->command('AUTH PLAIN ' . base64_encode("\0" . $user . "\0" . $pass), [235], $failed);
        } elseif (in_array('LOGIN', $mechs, true)) {
            $this->command('AUTH LOGIN', [334]);
            $this->command(base64_encode($user), [334], $failed);
            $this->command(base64_encode($pass), [235], $failed);
        } else {
            throw new Exception('The server offers no supported login method (PLAIN or LOGIN)');
        }
    }

    private function quit(): void {
        try { $this->command('QUIT', [221]); } catch (Throwable $e) { /* Verbindung ist ohnehin fertig */ }
    }

    private function close(): void {
        if ($this->sock) @fclose($this->sock);
        $this->sock = null;
    }

    /**
     * Befehl senden, Antwort prüfen → Antwortzeilen. Die Standardmeldung nennt nur das Befehlswort;
     * Zeilen mit Anmeldedaten bringen immer ihre eigene $failMsg mit.
     */
    private function command(string $line, array $okCodes, string $failMsg = ''): array {
        $this->write($line . "\r\n");
        return $this->expect($okCodes, $failMsg !== '' ? $failMsg : 'SMTP ' . strtok($line, ' :') . ' failed');
    }

    /** Wartezeit für den nächsten Schritt: $max, aber nie über die Obergrenze des Vorgangs hinaus. */
    private function waitFor(int $max): float {
        if ($this->deadline <= 0) return $max;
        $left = $this->deadline - microtime(true);
        if ($left <= 0) throw new Exception('The SMTP server took too long to respond');
        return max(0.01, min($max, $left));   // 0 hieße für PHP „ohne Zeitlimit"
    }

    private function expect(array $okCodes, string $failMsg, int $timeout = self::TIMEOUT): array {
        $wait = $this->waitFor($timeout);
        stream_set_timeout($this->sock, (int)$wait, (int)(($wait - (int)$wait) * 1e6));
        $lines = [];
        while (true) {
            $l = fgets($this->sock, 4096);
            if ($l === false) {
                $meta = stream_get_meta_data($this->sock);
                if (!empty($meta['timed_out']) && $this->deadline > 0 && microtime(true) >= $this->deadline) {
                    throw new Exception('The SMTP server took too long to respond');
                }
                throw new Exception($failMsg . ': ' . (!empty($meta['timed_out']) ? 'server timed out' : 'connection closed'));
            }
            $lines[] = rtrim($l, "\r\n");
            if (strlen($l) < 4 || $l[3] !== '-') break;   // letzte Zeile: „250 …" statt „250-…"
        }
        $code = (int)substr($lines[0], 0, 3);
        if (!in_array($code, $okCodes, true)) {
            throw new Exception($failMsg . ': ' . implode(' ', array_map(fn($x) => trim(substr($x, 4)), $lines)) . " ($code)");
        }
        return $lines;
    }

    private function write(string $data): void {
        for ($off = 0, $len = strlen($data); $off < $len; $off += $n) {
            $wait = $this->waitFor(self::TIMEOUT);
            stream_set_timeout($this->sock, (int)$wait, (int)(($wait - (int)$wait) * 1e6));
            $n = @fwrite($this->sock, substr($data, $off, 65536));
            if ($n === false || $n === 0) throw new Exception('Connection to the SMTP server was lost while sending');
        }
    }

    // ─────────────── Hilfen (pure, unit-testbar) ───────────────

    /** Punkt am Zeilenanfang verdoppeln (RFC 5321 4.5.2), CRLF am Ende sicherstellen. */
    public static function dotStuff(string $mime): string {
        $mime = preg_replace('/(?<!\r)\n/', "\r\n", $mime) ?? $mime;
        $mime = preg_replace('/^\./m', '..', $mime) ?? $mime;
        return str_ends_with($mime, "\r\n") ? $mime : $mime . "\r\n";
    }

    /** Name für EHLO: Host der App-URL, sonst der Rechnername. */
    private static function heloName(): string {
        $host = parse_url(church_identity()['url'], PHP_URL_HOST);
        return is_string($host) && $host !== '' ? $host : (gethostname() ?: 'localhost');
    }
}
