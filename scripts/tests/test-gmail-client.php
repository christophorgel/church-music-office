<?php
/**
 * scripts/tests/test-gmail-client.php — Unit-Tests OHNE Live-Google-Calls.
 *
 * Testet:
 *   1. GmailClient::buildMime()  — Header, Boundaries, base64url, Anhang-Encoding
 *   2. GoogleAuth JWT-Assembly   — Header/Claims-Struktur inkl. scope + sub
 *   3. mail-send.php Gate        — statische Prüfung: 409 wenn mail_provider != 'google'
 *
 * Run: php <app>/scripts/tests/test-gmail-client.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

error_reporting(E_ALL);
ini_set('display_errors', '1');

$apiDir = dirname(__DIR__, 2) . '/api';
require_once $apiDir . '/GoogleAuth.php';
require_once $apiDir . '/GmailClient.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

function b64urlDecode(string $s): string {
    return base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4));
}

// ============================================================
// 1) MIME-Builder
// ============================================================
echo "=== 1) GmailClient::buildMime ===\n";

$fakePdf = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF"; // fake PDF bytes
$mime = GmailClient::buildMime([
    'to'          => ['cantor@example.org', 'organist@example.org', 'invalid-address', 'cantor@example.org'],
    'from'        => 'Music Office <music@example.org>',
    'replyTo'     => 'director@example.org',
    'subject'     => 'Music for Trinity Sunday — Übersicht', // Non-ASCII → RFC 2047
    'html'        => '<p>Dear Cantors,</p><p>see attached &amp; enjoy</p>',
    'text'        => "Dear Cantors,\nsee attached & enjoy",
    'attachments' => [
        ['data' => $fakePdf, 'name' => 'Melodie - Holy God (123).pdf', 'mime' => 'application/pdf'],
    ],
]);

// Headers
check('From header present',     str_contains($mime, 'From: Music Office <music@example.org>'));
check('To header (dedup+valid)', str_contains($mime, 'To: cantor@example.org, organist@example.org'));
check('Invalid address dropped', !str_contains($mime, 'invalid-address'));
check('Reply-To header present', str_contains($mime, 'Reply-To: director@example.org'));
check('Subject RFC2047-encoded', (bool)preg_match('/^Subject: =\?UTF-8\?B\?([A-Za-z0-9+\/=]+)\?=\r$/m', $mime));
preg_match('/^Subject: =\?UTF-8\?B\?([A-Za-z0-9+\/=]+)\?=\r$/m', $mime, $sm);
check('Subject decodes correctly', isset($sm[1]) && base64_decode($sm[1]) === 'Music for Trinity Sunday — Übersicht');
check('MIME-Version header',     str_contains($mime, 'MIME-Version: 1.0'));
check('CRLF line endings',       str_contains($mime, "\r\n") && !preg_match('/(?<!\r)\n/', $mime));

// Boundaries / structure
check('multipart/mixed declared',       (bool)preg_match('/Content-Type: multipart\/mixed; boundary="(=_mix_[0-9a-f]{24})"/', $mime, $mixM));
check('multipart/alternative declared', (bool)preg_match('/Content-Type: multipart\/alternative; boundary="(=_alt_[0-9a-f]{24})"/', $mime, $altM));
$mixB = $mixM[1] ?? ''; $altB = $altM[1] ?? '';
check('mixed boundary opens',  $mixB !== '' && substr_count($mime, '--' . $mixB . "\r\n") >= 2);
check('mixed boundary closes', $mixB !== '' && str_contains($mime, '--' . $mixB . '--'));
check('alt boundary closes',   $altB !== '' && str_contains($mime, '--' . $altB . '--'));
check('text/plain part present', str_contains($mime, 'Content-Type: text/plain; charset=UTF-8'));
check('text/html part present',  str_contains($mime, 'Content-Type: text/html; charset=UTF-8'));

// Attachment encoding
check('Attachment part declared', str_contains($mime, 'Content-Type: application/pdf; name="Melodie - Holy God (123).pdf"'));
check('Attachment disposition',   str_contains($mime, 'Content-Disposition: attachment; filename="Melodie - Holy God (123).pdf"'));
check('Attachment base64 CTE',    substr_count($mime, 'Content-Transfer-Encoding: base64') >= 3);
$pdfB64 = base64_encode($fakePdf);
check('Attachment bytes encoded', str_contains(str_replace("\r\n", '', $mime), $pdfB64));

// base64url helper
$sample = "subjects?>>\xfb\xff"; // contains bytes that produce '+' and '/' in plain base64
$b64u = GmailClient::base64UrlEncode($sample);
check('base64url has no +/=', !preg_match('/[+\/=]/', $b64u));
check('base64url round-trip', b64urlDecode($b64u) === $sample);

// HTML-only fallback: text auto-derived
$mime2 = GmailClient::buildMime([
    'to'      => 'solo@example.org',
    'subject' => 'Plain ASCII subject',
    'html'    => 'Hello<br>World</p>',
]);
check('No attachments → multipart/alternative top-level', str_contains($mime2, 'Content-Type: multipart/alternative')
    && !str_contains($mime2, 'multipart/mixed'));
check('Plain ASCII subject NOT encoded', str_contains($mime2, "Subject: Plain ASCII subject\r\n"));
preg_match_all('/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+\/=\r\n]+)/', $mime2, $parts);
$textDecoded = base64_decode(str_replace("\r\n", '', $parts[1][0] ?? ''));
check('Text auto-derived from HTML', str_contains($textDecoded, "Hello\nWorld"));

// Cc/Bcc (Email-Dialog): Gmail liefert an den Bcc-Header und entfernt ihn vor der Zustellung
$mime3 = GmailClient::buildMime([
    'to'  => ['sender@example.org'],
    'cc'  => ['c1@example.org', 'c2@example.org'],
    'bcc' => ['b1@example.org', 'b2@example.org'],
    'subject' => 'x', 'html' => 'y',
]);
check('Cc header with both addresses',  str_contains($mime3, "Cc: c1@example.org, c2@example.org\r\n"));
check('Bcc header with both addresses', str_contains($mime3, "Bcc: b1@example.org, b2@example.org\r\n"));
check('No Cc/Bcc header without Cc/Bcc', !preg_match('/^(Cc|Bcc):/m', $mime2));

// no recipients → Exception
try { GmailClient::buildMime(['to' => ['not-an-email'], 'subject' => 'x', 'html' => 'y']); check('No valid recipients throws', false); }
catch (Exception $e) { check('No valid recipients throws', str_contains($e->getMessage(), 'no valid recipients')); }

// ============================================================
// 2) JWT-Assembly (Service-Account-Modus)
// ============================================================
echo "\n=== 2) GoogleAuth JWT assembly ===\n";

// Wegwerf-RSA-Key nur für den Test (kein echtes Credential)
$keyRes = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
openssl_pkey_export($keyRes, $privPem);
$pubPem = openssl_pkey_get_details($keyRes)['key'];

$fakeSa = [
    'client_email' => 'church-mail-sender@test-project.iam.gserviceaccount.com',
    'private_key'  => $privPem,
    'token_uri'    => 'https://oauth2.googleapis.com/token',
];
$now = 1765432100;
$scope = 'https://www.googleapis.com/auth/gmail.send';
$sub = 'director@example.org';

$claims = GoogleAuth::buildJwtClaims($fakeSa, $scope, $sub, $now);
check('Claims: iss = client_email', $claims['iss'] === $fakeSa['client_email']);
check('Claims: scope = gmail.send', $claims['scope'] === $scope);
check('Claims: aud = token_uri',    $claims['aud'] === 'https://oauth2.googleapis.com/token');
check('Claims: sub = impersonate',  $claims['sub'] === $sub);
check('Claims: exp = iat + 3600',   $claims['exp'] === $now + 3600 && $claims['iat'] === $now);

$jwt = GoogleAuth::buildJwtAssertion($fakeSa, $scope, $sub, $now);
$segments = explode('.', $jwt);
check('JWT has 3 segments', count($segments) === 3);
check('JWT segments are base64url', !preg_match('/[+\/=]/', $jwt));

$header = json_decode(b64urlDecode($segments[0]), true);
check('JWT header alg=RS256, typ=JWT', ($header['alg'] ?? '') === 'RS256' && ($header['typ'] ?? '') === 'JWT');

$decodedClaims = json_decode(b64urlDecode($segments[1]), true);
check('JWT claims round-trip', $decodedClaims == $claims);

// Signature verifies against the throwaway public key
$verified = openssl_verify($segments[0] . '.' . $segments[1], b64urlDecode($segments[2]), $pubPem, OPENSSL_ALGO_SHA256);
check('RS256 signature verifies (openssl_verify)', $verified === 1);

// ohne sub → kein sub-Claim (refresh-token-loser SA-Call)
$claimsNoSub = GoogleAuth::buildJwtClaims($fakeSa, $scope, '', $now);
check('Empty sub omitted from claims', !array_key_exists('sub', $claimsNoSub));

// unbekanntes Profil → Exception
try { GoogleAuth::for('nonexistent'); check('Unknown profile throws', false); }
catch (Exception $e) { check('Unknown profile throws', str_contains($e->getMessage(), 'unknown profile')); }

// ============================================================
// 3) mail-send.php Gate (statische Logik-Prüfung, kein HTTP)
// ============================================================
echo "\n=== 3) mail-send.php (Make.com entfernt 2026-06-12) ===\n";

$src = (string)file_get_contents($apiDir . '/mail-send.php');
check('Auth check present',                 str_contains($src, "isset(\$_SESSION['user'])"));
check('CSRF validation present',            str_contains($src, 'CsrfHelper::validateRequest(true)'));
check('session_write_close before calls',   strpos($src, 'session_write_close()') < strpos($src, '->sendMessage('));
check('No mail bodies in log lines',        !preg_match('/mailSendLog\([^)]*emailBodyHtml/s', $src));
check('SSRF: https + host allowlist',       str_contains($src, "\$scheme !== 'https'") && str_contains($src, 'allowedHosts'));
check('%%TOKEN%% substitution present',     str_contains($src, '%%TOKEN%%') && str_contains($src, 'AUTOMATION_DOWNLOAD_TOKEN'));
check('Recipient policy covers To+Cc+Bcc',  str_contains($src, 'mailSendDisallowedRecipients($allRecipients,')
    && preg_match("/'cc'\\s*=>\\s*\\\$ccRecipients/", $src) && preg_match("/'bcc'\\s*=>\\s*\\\$bccRecipients/", $src));
check('Invalid Cc/Bcc → 400 before sending', str_contains($src, 'if ($invalidRecipients) {')
    && strpos($src, 'if ($invalidRecipients) {') < strpos($src, '->sendMessage('));
check('mail.log: recipients via mailSendRecipientsForLog', str_contains($src, '$logRecipients = mailSendRecipientsForLog($recipients, $ccRecipients, $bccRecipients)')
    && substr_count($src, '$logRecipients') === 3);
check('mail.log DENIED: via mailSendBlockedForLog', str_contains($src, 'mailSendBlockedForLog($blocked, $bccRecipients)')
    && !str_contains($src, "implode(',', \$blocked)"));
check('mail.log errors: Bcc addresses masked', substr_count($src, '$logMaskBcc(') === 2
    && str_contains($src, 'mailSendMaskAddresses($text, $bccRecipients)'));
check('No 409 provider gate (Make removed)', !str_contains($src, 'mail_provider not set to google'));

// Make.com vollständig entfernt: Email.js postet fest an mail-send.php, kein hooks.php mehr
$emailJs = (string)file_get_contents(dirname(__DIR__, 2) . '/modale/Email.js');
check('Email.js posts to /api/mail-send.php', str_contains($emailJs, "fetch('/api/mail-send.php'"));
check('Email.js: no Make.com left',           !str_contains($emailJs, 'Make.com') && !str_contains($emailJs, 'hooks.php'));
check('api/hooks.php removed',                !file_exists($apiDir . '/hooks.php'));

// ============================================================
echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
