<?php
/**
 * api/timesheet-link.php — Persönlicher Link aus der Payroll-Erinnerung (seit 30.09.2026).
 *
 * GET ?k=<Token> → seit 19.11.2026 nur noch Weiterleitung auf /timesheet/?k=<Token> (eigene Seite, kein App-Login).
 * Die meisten Mitarbeiter haben kein Passwort, deshalb der Link. Sicherheit:
 *  - Token 32 Zufallsbytes, in TimesheetLinks steht nur der SHA-256-Hash (payroll-reminder-lib.php)
 *  - gilt für eine Person und einen Zeitraum; verfällt beim Abschicken oder zur Frist (kalifornische Zeit):
 *    Erinnerung bis Sa 12:00, nach „Return“ bis Mo 17:00 (payroll-reminder-lib.php prIssueLink)
 *  - die Sitzung ist eingeschränkt (scope 'timesheets'): keine Rechte außer Timesheets, über db-proxy
 *    nur lesen; Admins bekommen nie eine Link-Sitzung (sie melden sich normal an)
 *  - Fehlversuche laufen über den Rate-Limiter wie der Login
 */
require_once __DIR__ . '/security-headers.php';
require_once __DIR__ . '/app-session.php';
require_once __DIR__ . '/env-loader.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/config-helper.php';
require_once __DIR__ . '/permissions.php';
require_once __DIR__ . '/tenant-context.php';
require_once __DIR__ . '/timesheets-lib.php';
require_once __DIR__ . '/rate-limiter.php';

header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

function tlPage(int $code, string $title, string $msg): never {
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    $e = fn($v) => htmlspecialchars($v, ENT_QUOTES, 'UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
        . $e($title) . '</title></head><body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 16px;color:#1e293b">'
        . '<h1 style="font-size:1.3rem">' . $e($title) . '</h1><p style="line-height:1.5">' . $e($msg) . '</p>'
        . '<p><a href="/" style="color:#1e3a5f">Go to the sign-in page</a></p></body></html>';
    exit;
}

// Ein unbehandelter Fehler (z. B. Datenbank) zeigt die Seite statt einer leeren Antwort
set_exception_handler(function (Throwable $e): void {
    error_log('[timesheet-link.php] ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    tlPage(500, 'Something went wrong', 'Please try again in a moment, or sign in.');
});

$token = (string)($_GET['k'] ?? '');
// Seit 19.11.2026 öffnet der Link die eigene Timesheet-Seite (/timesheet/) — keine Anmeldung in der App mehr.
if (!preg_match('/^[a-f0-9]{64}$/', $token)) tlPage(404, 'Link not valid', 'This link is not valid. Please use the link from your latest email.');
header('Location: /timesheet/?k=' . $token);
exit;
