<?php
/**
 * api/MsGraphMailClient.php — Mailversand über Microsoft 365 (Microsoft Graph), Gegenstueck zu
 * GmailClient mit GLEICHER Schnittstelle: sendMessage([...]) → ['ok','id','http','error'].
 * Aktiv, wenn die Instanz MAIL_PROVIDER=microsoft setzt (mail-helper.php churchMailClient()).
 *
 * Anmeldung — zwei Wege, automatisch gewaehlt:
 *   1. DELEGIERT („senden in meinem Namen"): ist das Postfach ueber api/ms-oauth.php verbunden
 *      (ms-mail-token.json), sendet die App als dieses Konto (/me/sendMail) und erneuert den Zugang
 *      per Refresh-Token selbst. Braucht nur delegiertes Mail.Send + offline_access — meist ohne
 *      Admin-Zustimmung (OLQA: Postfach liegt im Verzeichnis der Dioezese Orange, 21.09.2026).
 *   2. ANWENDUNG (Client Credentials): ohne verbundenes Postfach; braucht Anwendungs-Mail.Send mit
 *      Admin-Zustimmung, idealerweise per Exchange-RBAC auf das Absender-Postfach beschraenkt.
 *   .env: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_MAIL_FROM (Absender-Postfach),
 *         optional MS_MAIL_FROM_NAME, MAIL_REPLY_TO, MS_REDIRECT_URI
 *
 * Versand: Gesamtgroesse < 3 MB → ein Aufruf POST /users/{from}/sendMail. Groesser (z. B.
 * zusammengefuegte Service-PDFs) → Entwurf anlegen, Anhaenge einzeln bzw. per Upload-Session in
 * Teilen hochladen, dann /send. (Graph nimmt in einem JSON-Aufruf nur ~4 MB an.)
 * Anhaenge: wie GmailClient (path / url / data) — Aufloesung ueber GmailClient::resolveAttachments.
 */
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/GmailClient.php';

class MsGraphMailClient {
    const GRAPH        = 'https://graph.microsoft.com/v1.0';
    const INLINE_LIMIT = 3 * 1024 * 1024;   // darunter: ein sendMail-Aufruf
    const ATTACH_SMALL = 3 * 1024 * 1024;   // Anhang darunter: direkt am Entwurf, sonst Upload-Session
    const CHUNK        = 3 * 1024 * 1024 + 327680;   // Vielfaches von 320 KiB (Graph-Vorgabe)
    const DELEGATED_SCOPE = 'offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read';

    private string $tenant;
    private string $clientId;
    private string $secret;
    private string $from;

    public function __construct() {
        $this->tenant   = trim((string)($_ENV['MS_TENANT_ID'] ?? ''));
        $this->clientId = trim((string)($_ENV['MS_CLIENT_ID'] ?? ''));
        $this->secret   = trim((string)($_ENV['MS_CLIENT_SECRET'] ?? ''));
        $this->from     = trim((string)($_ENV['MS_MAIL_FROM'] ?? ''));
    }

    public function isConfigured(): bool {
        return $this->tenant !== '' && $this->clientId !== '' && $this->secret !== ''
            && filter_var($this->from, FILTER_VALIDATE_EMAIL);
    }

    /** Wie GmailClient::resolveAttachments — damit Aufrufer (mail-send.php) beide Clients gleich nutzen. */
    public function resolveAttachments(array $attachments): array {
        return GmailClient::resolveAttachments($attachments);
    }

    public function sendMessage(array $opts): array {
        try {
            if (!$this->isConfigured()) throw new Exception('Microsoft mail not configured (MS_TENANT_ID/MS_CLIENT_ID/MS_CLIENT_SECRET/MS_MAIL_FROM)');
            $to = GmailClient::normalizeAddressList($opts['to'] ?? []);
            if (!$to) throw new Exception('MsGraphMailClient: no valid recipients');
            $attachments = $this->resolveAttachments($opts['attachments'] ?? []);

            $message = [
                'subject'      => (string)($opts['subject'] ?? ''),
                'body'         => ($opts['html'] ?? '') !== ''
                    ? ['contentType' => 'HTML', 'content' => (string)$opts['html']]
                    : ['contentType' => 'Text', 'content' => (string)($opts['text'] ?? '')],
                'toRecipients' => self::recipients($to),
            ];
            foreach (['cc' => 'ccRecipients', 'bcc' => 'bccRecipients'] as $k => $gk) {
                $list = GmailClient::normalizeAddressList($opts[$k] ?? []);
                if ($list) $message[$gk] = self::recipients($list);
            }
            $replyTo = trim((string)($opts['replyTo'] ?? ($_ENV['MAIL_REPLY_TO'] ?? '')));
            if ($replyTo !== '' && filter_var($replyTo, FILTER_VALIDATE_EMAIL)) $message['replyTo'] = self::recipients([$replyTo]);
            $name = trim((string)($opts['fromName'] ?? ($_ENV['MS_MAIL_FROM_NAME'] ?? '')));
            if ($name !== '') $message['from'] = ['emailAddress' => ['address' => $this->from, 'name' => $name]];

            // Delegiert: als das verbundene Konto (/me); sonst App-Modus im Namen des Absender-Postfachs
            $user = !empty(self::delegatedToken()['refresh_token']) ? '/me' : '/users/' . rawurlencode($this->from);
            $size = array_sum(array_map(fn($a) => strlen($a['data']), $attachments));

            if ($size < self::INLINE_LIMIT) {
                if ($attachments) $message['attachments'] = array_map([self::class, 'fileAttachment'], $attachments);
                [$http, $data] = $this->call('POST', "$user/sendMail", ['message' => $message, 'saveToSentItems' => true]);
                return $this->result($http, $data);
            }

            // Grosse Anhaenge: Entwurf → Anhaenge → senden
            [$http, $draft] = $this->call('POST', "$user/messages", $message);
            if ($http >= 300 || empty($draft['id'])) return $this->result($http, $draft);
            $mid = rawurlencode($draft['id']);
            foreach ($attachments as $a) {
                if (strlen($a['data']) < self::ATTACH_SMALL) {
                    [$h, $d] = $this->call('POST', "$user/messages/$mid/attachments", self::fileAttachment($a));
                    if ($h >= 300) return $this->result($h, $d);
                    continue;
                }
                [$h, $sess] = $this->call('POST', "$user/messages/$mid/attachments/createUploadSession", ['AttachmentItem' => [
                    'attachmentType' => 'file', 'name' => $a['name'], 'size' => strlen($a['data']), 'contentType' => $a['mime'],
                ]]);
                if ($h >= 300 || empty($sess['uploadUrl'])) return $this->result($h, $sess);
                $len = strlen($a['data']);
                for ($off = 0; $off < $len; $off += self::CHUNK) {
                    $chunk = substr($a['data'], $off, self::CHUNK);
                    $end = $off + strlen($chunk) - 1;
                    [$h, $d] = $this->raw('PUT', $sess['uploadUrl'], $chunk, [
                        'Content-Type: application/octet-stream',
                        'Content-Length: ' . strlen($chunk),
                        "Content-Range: bytes $off-$end/$len",
                    ]);
                    if ($h >= 300) return $this->result($h, $d);
                }
            }
            [$http, $data] = $this->call('POST', "$user/messages/$mid/send", null);
            return $this->result($http, $data + ['id' => $draft['id']]);
        } catch (Throwable $e) {
            return ['ok' => false, 'id' => null, 'http' => 0, 'error' => $e->getMessage()];
        }
    }

    // ─────────────── Hilfen ───────────────

    private static function recipients(array $addresses): array {
        return array_map(fn($a) => ['emailAddress' => ['address' => $a]], $addresses);
    }

    private static function fileAttachment(array $a): array {
        return [
            '@odata.type'  => '#microsoft.graph.fileAttachment',
            'name'         => $a['name'],
            'contentType'  => $a['mime'],
            'contentBytes' => base64_encode($a['data']),
        ];
    }

    private function result(int $http, array $data): array {
        $ok = $http >= 200 && $http < 300;
        $err = $ok ? null : ($data['error']['message'] ?? ('HTTP ' . $http));
        if (!$ok && $http === 403 && empty(self::delegatedToken()['refresh_token'])) {
            $err .= ' — mailbox not connected yet: open /api/ms-oauth.php?action=connect as an admin';
        }
        return ['ok' => $ok, 'id' => $data['id'] ?? null, 'http' => $http, 'error' => $err];
    }

    /** Graph-Aufruf mit JSON; null-Body = leerer POST. → [http, array] */
    private function call(string $method, string $path, ?array $body): array {
        $headers = ['Authorization: Bearer ' . $this->token()];
        if ($body !== null) $headers[] = 'Content-Type: application/json';
        [$http, $resp] = $this->raw($method, self::GRAPH . $path,
            $body !== null ? json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : '', $headers);
        return [$http, json_decode((string)$resp, true) ?: []];
    }

    private function raw(string $method, string $url, string $body, array $headers): array {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST  => $method,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 120,
        ]);
        $resp = curl_exec($ch);
        $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err  = curl_error($ch);
        curl_close($ch);
        if ($resp === false) throw new Exception('Graph request failed: ' . $err);
        return [$http, (string)$resp];
    }

    // ─────────────── Delegiert (verbundenes Postfach) ───────────────

    /** Gespeicherter Zugang des verbundenen Postfachs ([] wenn keins). */
    public static function delegatedToken(): array {
        $f = church_secret_path('ms-mail-token.json');
        return is_file($f) ? (json_decode((string)file_get_contents($f), true) ?: []) : [];
    }

    public static function saveDelegatedToken(array $tok, string $account): void {
        $old = self::delegatedToken();
        $f = church_secret_path('ms-mail-token.json');
        file_put_contents($f, json_encode([
            'access_token'  => $tok['access_token'],
            'refresh_token' => $tok['refresh_token'] ?? ($old['refresh_token'] ?? ''),   // Microsoft rotiert ihn
            'expires_at'    => time() + (int)($tok['expires_in'] ?? 3600),
            'account'       => $account !== '' ? $account : ($old['account'] ?? ''),
            'connected_at'  => $old['connected_at'] ?? church_now()->format('c'),
        ]));
        @chmod($f, 0600);
    }

    /** Token-Endpunkt des Mandanten (Client-Geheimnis der Instanz) → Antwort oder Exception. */
    public static function tokenRequest(array $fields): array {
        $ch = curl_init('https://login.microsoftonline.com/' . rawurlencode((string)($_ENV['MS_TENANT_ID'] ?? '')) . '/oauth2/v2.0/token');
        curl_setopt_array($ch, [
            CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30,
            CURLOPT_POSTFIELDS => http_build_query($fields + [
                'client_id' => (string)($_ENV['MS_CLIENT_ID'] ?? ''), 'client_secret' => (string)($_ENV['MS_CLIENT_SECRET'] ?? ''),
            ]),
        ]);
        $resp = json_decode((string)curl_exec($ch), true) ?: [];
        curl_close($ch);
        if (empty($resp['access_token'])) {
            throw new Exception('Microsoft login failed: ' . ($resp['error_description'] ?? $resp['error'] ?? 'no token'));
        }
        return $resp;
    }

    /** Zugangs-Token: verbundenes Postfach bevorzugt (erneuert sich selbst), sonst App-Token. */
    private function token(): string {
        $d = self::delegatedToken();
        if (!empty($d['refresh_token'])) {
            if (!empty($d['access_token']) && ($d['expires_at'] ?? 0) > time() + 120) return $d['access_token'];
            try {
                $tok = self::tokenRequest(['grant_type' => 'refresh_token', 'refresh_token' => $d['refresh_token'], 'scope' => self::DELEGATED_SCOPE]);
            } catch (Throwable $e) {
                throw new Exception($e->getMessage() . ' — reconnect the mailbox: /api/ms-oauth.php?action=connect');
            }
            self::saveDelegatedToken($tok, '');
            return $tok['access_token'];
        }
        return $this->appToken();
    }

    /** App-Token (Client Credentials), zwischengespeichert bis kurz vor Ablauf. */
    private function appToken(): string {
        $cache = church_secret_path('ms-graph-token.json');
        $t = is_file($cache) ? (json_decode((string)file_get_contents($cache), true) ?: []) : [];
        if (!empty($t['access_token']) && ($t['expires_at'] ?? 0) > time() + 120 && ($t['client_id'] ?? '') === $this->clientId) {
            return $t['access_token'];
        }
        $ch = curl_init('https://login.microsoftonline.com/' . rawurlencode($this->tenant) . '/oauth2/v2.0/token');
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => http_build_query([
                'client_id' => $this->clientId, 'client_secret' => $this->secret,
                'scope' => 'https://graph.microsoft.com/.default', 'grant_type' => 'client_credentials',
            ]),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = json_decode((string)curl_exec($ch), true) ?: [];
        curl_close($ch);
        if (empty($resp['access_token'])) {
            throw new Exception('Microsoft login failed: ' . ($resp['error_description'] ?? $resp['error'] ?? 'no token'));
        }
        @file_put_contents($cache, json_encode([
            'access_token' => $resp['access_token'], 'client_id' => $this->clientId,
            'expires_at' => time() + (int)($resp['expires_in'] ?? 3600),
        ]));
        @chmod($cache, 0600);
        return $resp['access_token'];
    }
}
