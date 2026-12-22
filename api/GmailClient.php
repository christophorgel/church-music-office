<?php
/**
 * api/GmailClient.php — Gmail-Versand für die church-App (Profil 'parish_mail').
 *
 * Baut eine RFC-2822-MIME-Mail (multipart/alternative text+html, optional
 * multipart/mixed mit PDF-Anhängen) und sendet sie über die Gmail API:
 *
 *   - Gesamt-MIME < 5 MB  → POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send
 *                           (JSON-Body {"raw": base64url(mime)})
 *   - Gesamt-MIME ≥ 5 MB  → POST https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send
 *                           ?uploadType=media (Content-Type: message/rfc822)
 *
 * Anhänge: lokale Dateipfade ODER URLs (server-seitig geladen, Gesamt-Cap ~20 MB).
 * From-Override via .env GMAIL_FROM (Default: impersonierter Workspace-User); beim im UI verbundenen
 * Konto immer dessen Adresse. Absendername aus Settings → Email Sending (mail_from_name).
 *
 * Nutzung:
 *   $gmail = new GmailClient();                  // GoogleAuth::for('parish_mail')
 *   $result = $gmail->sendMessage([
 *       'to'          => ['a@example.org', 'b@example.org'],
 *       'subject'     => 'Music for Sunday',
 *       'html'        => '<p>…</p>',
 *       'text'        => '…',                    // optional (sonst aus html abgeleitet)
 *       'replyTo'     => 'cantor@example.org', // optional
 *       'from'        => '…',                    // optional (Default GMAIL_FROM / Impersonate)
 *       'attachments' => [
 *           ['path' => '/abs/file.pdf', 'name' => 'file.pdf'],
 *           ['url'  => 'https://…/x.pdf', 'name' => 'x.pdf'],
 *           ['data' => $bytes, 'name' => 'inline.pdf'],
 *       ],
 *   ]);
 */

require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/GoogleAuth.php';

class GmailClient {
    const SEND_URI        = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
    const UPLOAD_SEND_URI = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
    const RAW_LIMIT       = 5 * 1024 * 1024;   // ab hier Upload-Endpoint
    const ATTACH_CAP      = 20 * 1024 * 1024;  // Gesamt-Cap für Anhänge

    /** GoogleAuth (Gemeinde-Konto) oder UserGmailAuth (eigenes Konto, user-gmail.php) */
    private object $auth;

    public function __construct(?object $auth = null) {
        $this->auth = $auth ?? GoogleAuth::for('parish_mail');
    }

    public function isConfigured(): bool {
        return $this->auth->isConfigured();
    }

    /**
     * Versendet eine Mail. Liefert ['ok'=>bool,'id'=>?string,'http'=>int,'error'=>?string].
     * Wirft Exception nur bei Konfigurations-/Build-Fehlern.
     */
    public function sendMessage(array $opts): array {
        $opts['attachments'] = $this->resolveAttachments($opts['attachments'] ?? []);
        if (empty($opts['from'])) {
            $opts['from'] = self::withName($this->auth->getSenderAddress(), $opts['fromName'] ?? mail_from_name());
        }
        $mime = self::buildMime($opts);
        $token = $this->auth->getAccessToken();

        if (strlen($mime) < self::RAW_LIMIT) {
            $body = json_encode(['raw' => self::base64UrlEncode($mime)]);
            [$http, $resp] = $this->post(self::SEND_URI, $body, [
                'Authorization: Bearer ' . $token,
                'Content-Type: application/json; charset=UTF-8',
            ]);
        } else {
            [$http, $resp] = $this->post(self::UPLOAD_SEND_URI, $mime, [
                'Authorization: Bearer ' . $token,
                'Content-Type: message/rfc822',
            ]);
        }

        $data = json_decode((string)$resp, true) ?: [];
        $ok = $http >= 200 && $http < 300;
        return [
            'ok'    => $ok,
            'id'    => $data['id'] ?? null,
            'http'  => $http,
            'error' => $ok ? null : ($data['error']['message'] ?? substr((string)$resp, 0, 300)),
        ];
    }

    // ─────────────── MIME-Builder (pure, unit-testbar) ───────────────

    /**
     * Baut die komplette RFC-2822-Nachricht.
     * $opts: to[], cc[], bcc[], from, replyTo, subject, html, text,
     *        attachments[] (jeweils ['data'=>bytes,'name'=>string,'mime'=>string])
     */
    public static function buildMime(array $opts): string {
        $to      = self::normalizeAddressList($opts['to'] ?? []);
        if (!$to) throw new Exception('GmailClient: no valid recipients');
        $cc      = self::normalizeAddressList($opts['cc'] ?? []);
        $bcc     = self::normalizeAddressList($opts['bcc'] ?? []);
        $from    = trim((string)($opts['from'] ?? ''));
        $replyTo = trim((string)($opts['replyTo'] ?? ''));
        $subject = (string)($opts['subject'] ?? '');
        $html    = (string)($opts['html'] ?? '');
        $text    = (string)($opts['text'] ?? '');
        if ($text === '' && $html !== '') {
            $text = trim(html_entity_decode(strip_tags(
                str_replace(['<br>', '<br/>', '<br />', '</p>', '</li>'], "\n", $html)
            ), ENT_QUOTES | ENT_HTML5, 'UTF-8'));
        }
        $attachments = $opts['attachments'] ?? [];
        [$html, $inline] = self::embedSignatureImages($html);

        $eol = "\r\n";
        $headers = [];
        if ($from !== '')    $headers[] = 'From: ' . self::encodeAddress($from);
        $headers[] = self::addressHeader('To', $to);
        if ($cc)             $headers[] = self::addressHeader('Cc', $cc);
        if ($bcc)            $headers[] = self::addressHeader('Bcc', $bcc);
        if ($replyTo !== '') $headers[] = 'Reply-To: ' . self::encodeAddress($replyTo);
        $headers[] = 'Subject: ' . self::encodeHeader($subject);
        $headers[] = 'Date: ' . date(DATE_RFC2822);   // parish-time-ok: an RFC 2822 mail header, carries its offset
        $headers[] = 'MIME-Version: 1.0';

        // multipart/alternative-Block (text + html)
        $altBoundary = self::boundary('alt');
        $altPart =
            '--' . $altBoundary . $eol .
            'Content-Type: text/plain; charset=UTF-8' . $eol .
            'Content-Transfer-Encoding: base64' . $eol . $eol .
            chunk_split(base64_encode($text), 76, $eol) .
            '--' . $altBoundary . $eol .
            'Content-Type: text/html; charset=UTF-8' . $eol .
            'Content-Transfer-Encoding: base64' . $eol . $eol .
            chunk_split(base64_encode($html !== '' ? $html : nl2br(htmlspecialchars($text))), 76, $eol) .
            '--' . $altBoundary . '--' . $eol;
        $mainType = 'multipart/alternative; boundary="' . $altBoundary . '"';

        // Signaturbilder eingebettet: multipart/related um den alternative-Block
        if ($inline) {
            $relBoundary = self::boundary('rel');
            $relPart = '--' . $relBoundary . $eol . 'Content-Type: ' . $mainType . $eol . $eol . $altPart . $eol;
            foreach ($inline as $img) {
                $relPart .=
                    '--' . $relBoundary . $eol .
                    'Content-Type: ' . $img['mime'] . '; name="' . $img['name'] . '"' . $eol .
                    'Content-Transfer-Encoding: base64' . $eol .
                    'Content-ID: <' . $img['cid'] . '>' . $eol .
                    'Content-Disposition: inline; filename="' . $img['name'] . '"' . $eol . $eol .
                    chunk_split(base64_encode($img['data']), 76, $eol);
            }
            $relPart .= '--' . $relBoundary . '--' . $eol;
            $altPart = $relPart;
            $mainType = 'multipart/related; boundary="' . $relBoundary . '"';
        }

        if (empty($attachments)) {
            $headers[] = 'Content-Type: ' . $mainType;
            return implode($eol, $headers) . $eol . $eol . $altPart;
        }

        // multipart/mixed: erst alternative-/related-Block, dann Anhänge
        $mixedBoundary = self::boundary('mix');
        $headers[] = 'Content-Type: multipart/mixed; boundary="' . $mixedBoundary . '"';

        $body =
            '--' . $mixedBoundary . $eol .
            'Content-Type: ' . $mainType . $eol . $eol .
            $altPart . $eol;

        foreach ($attachments as $att) {
            $name = self::sanitizeFileName((string)($att['name'] ?? 'attachment.pdf'));
            $mime = (string)($att['mime'] ?? 'application/pdf');
            $data = (string)($att['data'] ?? '');
            if ($data === '') continue;
            $body .=
                '--' . $mixedBoundary . $eol .
                'Content-Type: ' . $mime . '; name="' . $name . '"' . $eol .
                'Content-Transfer-Encoding: base64' . $eol .
                'Content-Disposition: attachment; filename="' . $name . '"' . $eol . $eol .
                chunk_split(base64_encode($data), 76, $eol);
        }
        $body .= '--' . $mixedBoundary . '--' . $eol;

        return implode($eol, $headers) . $eol . $eol . $body;
    }

    /**
     * Signaturbilder (api/signature-image.php?f=<hash>.<ext>) als eingebettete Bilder (cid:) statt Link:
     * Outlook, Gmail & Co. zeigen verlinkte Bilder erst nach „Bilder laden“ (Nutzerwunsch 08.10.2026).
     * Liefert [html mit cid:-Verweisen, [['cid','name','mime','data'], …]]; fehlt die Datei, bleibt der Link.
     */
    public static function embedSignatureImages(string $html): array {
        $inline = [];
        if ($html === '' || stripos($html, 'signature-image.php') === false) return [$html, $inline];
        $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
        $dir = ($inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data') . '/signatures';
        $types = ['png' => 'image/png', 'jpg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp'];
        $html = preg_replace_callback(
            '#(<img\b[^>]*?\bsrc\s*=\s*["\'])[^"\']*/api/signature-image\.php\?f=([a-f0-9]{32})\.(png|jpg|gif|webp)(["\'])#i',
            function ($m) use (&$inline, $dir, $types) {
                $name = strtolower($m[2] . '.' . $m[3]);
                $cid = 'sig-' . strtolower($m[2]) . '@church-management';
                if (!isset($inline[$cid])) {
                    $data = is_file("$dir/$name") ? (string)@file_get_contents("$dir/$name") : '';
                    if ($data === '') return $m[0];
                    $inline[$cid] = ['cid' => $cid, 'name' => $name, 'mime' => $types[strtolower($m[3])], 'data' => $data];
                }
                return $m[1] . 'cid:' . $cid . $m[4];
            },
            $html
        );
        return [$html, array_values($inline)];
    }

    public static function base64UrlEncode(string $data): string {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    /** RFC-2047-Encoding für Non-ASCII-Header (Subject). */
    public static function encodeHeader(string $value): string {
        if (preg_match('/^[\x20-\x7E]*$/', $value)) return $value;
        return '=?UTF-8?B?' . base64_encode($value) . '?=';
    }

    /**
     * Adress-Header "Anzeigename <email>" kodieren: nur der Anzeigename wird
     * RFC-2047-kodiert (z. B. „Hintermüller"), die Adresse bleibt unangetastet.
     */
    public static function encodeAddress(string $value): string {
        $value = trim($value);
        if (preg_match('/^"?(.*?)"?\s*<([^>]+)>$/', $value, $m)) {
            $name = trim($m[1]);
            if ($name === '') return '<' . $m[2] . '>';
            // ASCII-Namen mit Sonderzeichen („St. Ignatius", „Smith, John") in Anführungszeichen (RFC 5322)
            if (preg_match('/^[\x20-\x7E]*$/', $name) && preg_match('/[()<>\[\]:;@\\\\,."]/', $name)) {
                return '"' . addcslashes($name, '"\\') . '" <' . $m[2] . '>';
            }
            return self::encodeHeader($name) . ' <' . $m[2] . '>';
        }
        return self::encodeHeader($value);   // reine Adresse oder Name ohne <>
    }

    /**
     * Adress-Header; lange Listen (viele Empfänger) eine Adresse pro Zeile gefaltet, weil SMTP
     * höchstens 998 Zeichen pro Zeile erlaubt. Kurze Listen bleiben einzeilig wie bisher.
     */
    public static function addressHeader(string $name, array $list): string {
        $line = $name . ': ' . implode(', ', $list);
        return strlen($line) <= 900 ? $line : $name . ': ' . implode(",\r\n ", $list);
    }

    /** „Name <adresse>", wenn ein Name gesetzt ist und die Adresse noch keinen trägt. */
    public static function withName(string $address, string $name): string {
        $address = trim($address);
        $name = trim(str_replace(['"', '<', '>', "\r", "\n"], '', $name));
        if ($name === '' || $address === '' || str_contains($address, '<')) return $address;
        return '"' . $name . '" <' . $address . '>';
    }

    // ─────────────── Anhänge auflösen (path / url / data) ───────────────

    /**
     * Normalisiert Anhänge auf ['data','name','mime'] und lädt URL-Anhänge
     * server-seitig (https only, Gesamt-Cap self::ATTACH_CAP).
     * Public, damit Aufrufer (z. B. mail-send.php) die Bytes vor dem Versand
     * weiterverarbeiten können (PDF-Merge).
     */
    public static function resolveAttachments(array $attachments): array {   // static: auch MsGraphMailClient nutzt sie
        $resolved = [];
        $total = 0;
        foreach ($attachments as $att) {
            $data = null;
            $name = (string)($att['name'] ?? '');
            try {
                if (!empty($att['data'])) {
                    $data = (string)$att['data'];
                } elseif (!empty($att['path'])) {
                    if (!is_file($att['path'])) throw new Exception('File not found on the server');
                    $data = (string)file_get_contents($att['path']);
                    if ($name === '') $name = basename((string)$att['path']);
                } elseif (!empty($att['url'])) {
                    $data = self::fetchUrl((string)$att['url'], self::ATTACH_CAP - $total);
                    if ($name === '') {
                        $path = parse_url((string)$att['url'], PHP_URL_PATH) ?? '';
                        $name = basename($path) ?: 'attachment.pdf';
                    }
                }
            } catch (Throwable $e) {
                // Nichts überspringen: präzise melden WELCHER Anhang WARUM fehlschlug → Aufrufer
                // bricht den Versand ab (mail-send.php → 502 mit dieser Meldung).
                $label = $name !== '' ? $name : (string)($att['url'] ?? $att['path'] ?? 'attachment');
                throw new Exception('Attachment “' . $label . '” could not be loaded: ' . $e->getMessage());
            }
            if ($data === null || $data === '') continue;
            $total += strlen($data);
            if ($total > self::ATTACH_CAP) {
                throw new Exception('Attachments exceed total size cap (' . (self::ATTACH_CAP / 1048576) . ' MB)');
            }
            $resolved[] = [
                'data' => $data,
                'name' => $name !== '' ? $name : 'attachment.pdf',
                'mime' => (string)($att['mime'] ?? 'application/pdf'),
            ];
        }
        return $resolved;
    }

    /** Lädt eine URL (https only) mit Größen-Cap. */
    private static function fetchUrl(string $url, int $maxBytes): string {
        if (stripos($url, 'https://') !== 0) {
            throw new Exception('Attachment URL must be https');
        }
        $buf = '';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS      => 3,
            CURLOPT_TIMEOUT        => 60,
            CURLOPT_WRITEFUNCTION  => function ($c, $chunk) use (&$buf, $maxBytes) {
                $buf .= $chunk;
                if (strlen($buf) > $maxBytes) return -1; // abort: cap exceeded
                return strlen($chunk);
            },
        ]);
        $ok   = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);
        if (strlen($buf) > $maxBytes) {
            throw new Exception('Attachment download exceeds size cap');
        }
        if (!$ok || $http < 200 || $http >= 300) {
            $reason = $http === 404 ? 'File not found on the server (HTTP 404)'
                    : ('HTTP ' . $http . ($err ? ', ' . $err : ''));
            throw new Exception($reason);
        }
        return $buf;
    }

    private static function sanitizeFileName(string $name): string {
        $name = preg_replace('/[^A-Za-z0-9 _\-\.\(\)]/', '_', $name) ?? 'attachment.pdf';
        return $name !== '' ? $name : 'attachment.pdf';
    }

    /** @param mixed $list string|array */
    public static function normalizeAddressList($list): array {
        if (is_string($list)) $list = preg_split('/[,;]+/', $list) ?: [];
        $out = [];
        foreach ((array)$list as $addr) {
            $addr = trim((string)$addr);
            if ($addr !== '' && filter_var($addr, FILTER_VALIDATE_EMAIL)) $out[] = $addr;
        }
        return array_values(array_unique($out));
    }

    private static function boundary(string $prefix): string {
        return '=_' . $prefix . '_' . bin2hex(random_bytes(12));
    }

    private function post(string $url, string $body, array $headers): array {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_TIMEOUT        => 120,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);
        if ($err && !$resp) {
            return [0, json_encode(['error' => ['message' => 'cURL: ' . $err]])];
        }
        return [$http, (string)$resp];
    }
}
