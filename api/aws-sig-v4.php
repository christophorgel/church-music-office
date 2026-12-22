<?php
/**
 * api/aws-sig-v4.php — AWS Signature Version 4 für PHP (ohne SDK).
 *
 * Genug für Bedrock-Runtime-Calls (POST /model/{id}/invoke).
 *
 * Spec: https://docs.aws.amazon.com/general/latest/gr/sigv4_signing.html
 */

class AwsSigV4 {
    public string $accessKey;
    public string $secretKey;
    public string $region;
    public string $service;

    public function __construct(string $accessKey, string $secretKey, string $region, string $service) {
        $this->accessKey = $accessKey;
        $this->secretKey = $secretKey;
        $this->region    = $region;
        $this->service   = $service;
    }

    /**
     * Signiert einen Request und gibt die finalen Headers zurück.
     *
     * @param string $method   HTTP-Method (GET, POST, ...)
     * @param string $url      Volle URL inkl. Query-String
     * @param array  $headers  Request-Headers (key => value), ohne Authorization
     * @param string $body     Request-Body (Raw-String)
     * @return array           Headers inkl. Authorization, x-amz-date, x-amz-content-sha256
     */
    public function sign(string $method, string $url, array $headers, string $body = ''): array {
        $parsed = parse_url($url);
        $host   = $parsed['host'];
        $path   = $parsed['path'] ?? '/';
        $query  = $parsed['query'] ?? '';

        $now    = gmdate('Ymd\THis\Z');   // parish-time-ok: AWS SigV4 signs in UTC
        $date   = substr($now, 0, 8);

        $headers['host']                 = $host;
        $headers['x-amz-date']           = $now;
        $headers['x-amz-content-sha256'] = hash('sha256', $body);

        // Headers für Signing kanonisieren — alphabetisch + lowercase
        $signed = [];
        $canonHeaders = '';
        $headersLower = [];
        foreach ($headers as $k => $v) {
            $headersLower[strtolower($k)] = trim($v);
        }
        ksort($headersLower);
        foreach ($headersLower as $k => $v) {
            $signed[] = $k;
            $canonHeaders .= "$k:$v\n";
        }
        $signedHeaders = implode(';', $signed);

        // Canonical Request
        $canonRequest = $method . "\n"
            . $this->canonicalUri($path) . "\n"
            . $this->canonicalQuery($query) . "\n"
            . $canonHeaders . "\n"
            . $signedHeaders . "\n"
            . $headers['x-amz-content-sha256'];

        // String To Sign
        $credentialScope = "$date/{$this->region}/{$this->service}/aws4_request";
        $stringToSign = "AWS4-HMAC-SHA256\n"
            . $now . "\n"
            . $credentialScope . "\n"
            . hash('sha256', $canonRequest);

        // Signing Key (key derivation)
        $kDate    = hash_hmac('sha256', $date, "AWS4{$this->secretKey}", true);
        $kRegion  = hash_hmac('sha256', $this->region, $kDate, true);
        $kService = hash_hmac('sha256', $this->service, $kRegion, true);
        $kSigning = hash_hmac('sha256', 'aws4_request', $kService, true);

        $signature = hash_hmac('sha256', $stringToSign, $kSigning);

        $authHeader = "AWS4-HMAC-SHA256 Credential={$this->accessKey}/{$credentialScope}, "
            . "SignedHeaders={$signedHeaders}, Signature={$signature}";

        $headers['Authorization'] = $authHeader;
        return $headers;
    }

    private function canonicalUri(string $path): string {
        if ($path === '') return '/';
        // AWS Spec für Non-S3-Services: Path wird DOUBLE-encoded für die Canonical Request.
        // Wenn der Path bereits %XX-Sequenzen enthält (vom URL-Builder), müssen sie nochmal
        // encoded werden — d.h. `%3A` → `%253A`. Nicht decoden + reencoden.
        $segments = explode('/', $path);
        $encoded = array_map('rawurlencode', $segments);
        return implode('/', $encoded);
    }

    private function canonicalQuery(string $query): string {
        if ($query === '') return '';
        $params = [];
        parse_str($query, $params);
        ksort($params);
        $parts = [];
        foreach ($params as $k => $v) {
            $parts[] = rawurlencode($k) . '=' . rawurlencode((string)$v);
        }
        return implode('&', $parts);
    }
}
