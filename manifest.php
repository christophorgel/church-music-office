<?php
/**
 * manifest.php — Web-App-Manifest mit Name und Farbe der Instanz (ersetzt manifest.webmanifest und
 * mobile/manifest.json, 21.09.2026). ?app=mobile liefert das Manifest der Chor-App unter /mobile/.
 */
require_once __DIR__ . '/api/env-loader.php';
header('Content-Type: application/manifest+json; charset=UTF-8');
header('Cache-Control: public, max-age=3600');

$c = church_identity();
$brand = $_ENV['APP_BRAND_COLOR'] ?? '';
$mobile = ($_GET['app'] ?? '') === 'mobile';

$m = $mobile ? [
    'name'             => $c['name'] . ' — Church',
    'short_name'       => 'Church',
    'description'      => 'Mobile app for choir members at ' . $c['name'],
    'start_url'        => '/mobile/',
    'scope'            => '/mobile/',
    'display'          => 'standalone',
    'orientation'      => 'portrait-primary',
    'theme_color'      => $brand ?: '#1e40af',
    'background_color' => '#f4f6f9',
    'lang'             => 'en',
    'icons'            => [['src' => '/mobile/icon.svg', 'sizes' => 'any', 'type' => 'image/svg+xml', 'purpose' => 'any maskable']],
] : [
    'name'             => $c['short'] . ' Music App',
    'short_name'       => 'Church',
    'start_url'        => '/',
    'scope'            => '/',
    'display'          => 'standalone',
    'orientation'      => 'portrait-primary',
    'background_color' => '#ffffff',
    'theme_color'      => $brand ?: '#667eea',
    'description'      => $c['name'] . ' — music ministry management',
    'icons'            => [
        ['src' => '/assets/icon-192.png', 'sizes' => '192x192', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => '/assets/icon-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => '/assets/icon-maskable-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'maskable'],
    ],
];
echo json_encode($m, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
