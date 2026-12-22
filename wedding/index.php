<?php
/**
 * /wedding/index.php — Öffentliches Wedding Music Portal (Kirche aus der Instanz-.env).
 * KEIN Login, KEINE Session — komplett eigenständig (docs/wedding-portal-konzept.md).
 * Daten ausschließlich über /api/wedding-portal.php.
 */
header('X-Content-Type-Options: nosniff');
require_once __DIR__ . '/../api/env-loader.php';
$C = array_map(fn($v) => htmlspecialchars($v, ENT_QUOTES), church_identity());

/** Farben und Logo der Instanz (APP_BRAND_COLOR, APP_LOGO) wie practice/index.php — OLQA-Blau statt Gold, Logo im Kopf. */
$brandCss = '';
if (preg_match('/^#?([0-9a-f]{6})$/i', trim((string)($_ENV['APP_BRAND_COLOR'] ?? '')), $m)) {
    [$r, $g, $b] = array_map('hexdec', str_split($m[1], 2));
    $mix = fn(float $t) => sprintf('#%02X%02X%02X', round($r + (255 - $r) * $t), round($g + (255 - $g) * $t), round($b + (255 - $b) * $t));
    $brandCss = '<style>:root{--gold:#' . strtoupper($m[1]) . ';--gold-dark:#' . strtoupper($m[1]) . ';--brand-rgb:' . "$r,$g,$b"
        . ';--brand-soft:' . $mix(0.92) . ';--brand-hover:' . $mix(0.55) . '}</style>';
}
$logo = trim((string)($_ENV['APP_LOGO'] ?? ''));
if ($logo !== '' && (!preg_match('#^/[A-Za-z0-9_./-]+$#', $logo) || !is_file(__DIR__ . '/..' . $logo))) $logo = '';
header('Referrer-Policy: strict-origin-when-cross-origin');
?><!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    <title>Wedding Music — <?= $C['name'] ?></title>
    <link rel="stylesheet" href="wedding.css?v=6">
    <?= $brandCss ?>
</head>
<body>
    <header class="wp-header">
        <div class="wp-header-inner">
<?php if ($logo !== ''): ?>
            <img class="wp-logo" src="<?= htmlspecialchars($logo, ENT_QUOTES) ?>" alt="<?= $C['full'] ?>">
<?php endif; ?>
            <div class="wp-head-text">
<?php if ($logo === ''): ?>
                <div class="wp-parish"><?= $C['full'] ?></div>
<?php endif; ?>
                <h1>Wedding Ceremony Music</h1>
            </div>
        </div>
    </header>

    <main id="app" class="wp-main">
        <div class="wp-card wp-loading">Loading…</div>
    </main>

<?php if ($C['address'] !== ''): ?>
    <footer class="wp-footer">
        <?= $C['address'] ?>
    </footer>
<?php endif; ?>

    <script>window.appSettings = { timeZone: <?= json_encode(church_identity()['tz'], JSON_HEX_TAG | JSON_HEX_AMP) ?> };</script>
    <script type="module" src="wedding.js?v=12"></script>
</body>
</html>
