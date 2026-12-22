<?php
/**
 * api/csp-report.php — Empfänger für Content-Security-Policy-Berichte (report-uri in .htaccess).
 *
 * Die Hauptanwendung läuft seit 18.10.2026 mit einer CSP im Report-Only-Modus (Sicherheitsaudit M-2):
 * Der Browser meldet hierher, was eine scharfe Policy blockieren würde, ohne etwas zu blockieren.
 * Protokoll: logs/csp-report.log (eine Zeile je Bericht, Deckel 2 MB, dann neu). Ohne Session, ohne CSRF
 * (Berichte kommen vom Browser ohne Cookie-Kontext). Nichts aus dem Bericht wird interpretiert.
 */
http_response_code(204);
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') exit;
$raw = (string)file_get_contents('php://input', false, null, 0, 16384);
if ($raw === '') exit;
$data = json_decode($raw, true);
$report = $data['csp-report'] ?? (is_array($data) && isset($data[0]['body']) ? $data[0]['body'] : null);
if (!is_array($report)) exit;
$keep = ['document-uri', 'documentURL', 'blocked-uri', 'blockedURL', 'violated-directive', 'effectiveDirective', 'source-file', 'sourceFile', 'line-number', 'lineNumber'];
$line = [];
foreach ($keep as $k) {
    if (isset($report[$k])) $line[$k] = mb_substr(preg_replace('/\s+/', ' ', (string)$report[$k]), 0, 300);
}
if (!$line) exit;
$file = __DIR__ . '/../logs/csp-report.log';
if (!is_dir(dirname($file))) @mkdir(dirname($file), 0755, true);
if (is_file($file) && filesize($file) > 2 * 1048576) @rename($file, $file . '.1');
require_once __DIR__ . '/env-loader.php';
@file_put_contents($file, church_utc_stamp() . 'Z ' . json_encode($line, JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND | LOCK_EX);
