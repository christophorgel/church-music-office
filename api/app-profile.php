<?php
/**
 * api/app-profile.php — Eigenes Profil der iPad-App
 * (IPAD-APP-PLAN.md A13, API-Vertrag §3). GET/PUT, Bearer.
 *
 * Jeder eingeloggte User darf NUR sein EIGENES Profil lesen/ändern.
 *   GET → {id, vorname, nachname, email, phone, address, geburtstag, calendarUrl}
 *   PUT → editierbare Felder (vorname, nachname, phone, address, geburtstag) speichern.
 * Email ist read-only (Login-Identität).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

$method = $_SERVER['REQUEST_METHOD'];
if ($method !== 'GET' && $method !== 'PUT') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);
    $uid  = (int)$user['id'];
    $host = (string)($_SERVER['HTTP_HOST'] ?? '');

    if ($method === 'PUT') {
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        $profile = appProfileUpdate($pdo, $uid, $in);
    } else {
        $profile = appProfileGet($pdo, $uid);
    }
    $profile['calendarUrl'] = appCalendarUrl($pdo, $uid, $host);

    // Permissions mitsenden (gleiches Subset wie Login) — die App liest u. a. das
    // Recht MusicEditor hieraus, um den Conductor-Editier-Button freizuschalten.
    $profile['permissions'] = [
        'Dashboard'    => $user['permissions']['Dashboard'],
        'Services'     => $user['permissions']['Services'],
        'Payments'     => false,   // Payments gibt es nicht mehr (Timesheets im Web)
        'Archive'      => $user['permissions']['Archive'],
        'Organist'     => $user['permissions']['Organist'],
        'MusicEditor'  => $user['permissions']['MusicEditor'],
    ];

    echo json_encode($profile, JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-profile] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
