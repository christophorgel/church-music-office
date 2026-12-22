<?php
/**
 * api/security-headers.php
 * Zentrale Security Headers + Session-Cookie-Hardening für alle API Endpoints.
 *
 * Muss VOR appSessionStart() eingebunden werden, damit der Cookie-Name und
 * session_set_cookie_params() greifen. appSessionStart() setzt beides zur Not selbst.
 */

// Prevent MIME-type sniffing
header('X-Content-Type-Options: nosniff');

// Prevent clickjacking
header('X-Frame-Options: DENY');

// XSS Protection (legacy browsers)
header('X-XSS-Protection: 1; mode=block');

// Referrer Policy
header('Referrer-Policy: strict-origin-when-cross-origin');

// Cache Control für API-Responses
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

// Prevent caching of sensitive data
header('Expires: Thu, 01 Jan 1970 00:00:00 GMT');

// ────────────────────────────────────────────────────────────
// Session-Cookie: Name je Instanz + HttpOnly/Secure/SameSite (zentral in app-session.php)
// ────────────────────────────────────────────────────────────
require_once __DIR__ . '/app-session.php';
appSessionConfigure();
