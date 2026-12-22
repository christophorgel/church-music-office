<?php
/**
 * api/app-brand.php: the identity of this instance for a page: logo, church name, UI zoom and
 * the brand color palette. Included by index.php and by help/index.php (the user manual), so
 * both show the same church. It sets the $APP_* variables in the including scope and prints
 * nothing.
 */

require_once __DIR__ . '/env-loader.php';

// Logo/Name kommen aus der .env der Instanz (APP_LOGO, APP_NAME, APP_TITLE); ohne Eintrag gilt das neutrale App-Symbol.
$APP_LOGO  = htmlspecialchars($_ENV['APP_LOGO']  ?? '/assets/icon-192.png', ENT_QUOTES);
$APP_NAME  = htmlspecialchars($_ENV['APP_NAME']  ?? 'Church Music', ENT_QUOTES);
// Kurzname neben dem Logo in der Seitenleiste (dort passt ein langer Kirchenname nicht), z. B. APP_BRAND_NAME=OLQA.
$APP_BRAND_NAME = htmlspecialchars($_ENV['APP_BRAND_NAME'] ?? ($_ENV['APP_NAME'] ?? 'Church Music'), ENT_QUOTES);
$APP_TITLE = htmlspecialchars($_ENV['APP_TITLE'] ?? 'St. Ignatius Martyr Austin', ENT_QUOTES);
// APP_LOGO_PLAIN=1: Logo auf weisser Kachel statt Marken-Gold (fuer Logos mit eigenem weissen Grund)
$APP_LOGO_PLAIN = !empty($_ENV['APP_LOGO_PLAIN']);
// UI-Zoom: ganze Oberflaeche verkleinert, wie Browser-Zoom 85 % — seit 21.09.2026 Standard fuer alle
// Instanzen (nur Desktop mit Maus, styles/ui-zoom.css). APP_UI_ZOOM=1 in der .env schaltet ab.
$APP_UI_ZOOM = (float)($_ENV['APP_UI_ZOOM'] ?? 0.85);
if ($APP_UI_ZOOM < 0.5 || $APP_UI_ZOOM > 1.5 || abs($APP_UI_ZOOM - 1) < 0.001) $APP_UI_ZOOM = 0;
$HTML_CLASSES = trim(($APP_LOGO_PLAIN ? 'logo-plain ' : '') . ($APP_UI_ZOOM ? 'ui-zoom' : ''));

// APP_BRAND_COLOR=#303D7A: Markenfarbe der Instanz statt St.-Ignatius-Gold. Aus EINER Farbe wird die
// ganze Palette abgeleitet (gleicher Farbton; Hover dunkler, Flaechen hell) und als --brand-*-Token
// nach theme.css gesetzt — alle Markenfarben im Code verweisen auf diese Token.
$APP_BRAND_CSS = '';
$APP_BRAND_HEX = '#CC9500';
if (preg_match('/^#?([0-9a-f]{6})$/i', trim((string)($_ENV['APP_BRAND_COLOR'] ?? '')), $bm)) {
    $APP_BRAND_HEX = '#' . strtoupper($bm[1]);
    [$br, $bg, $bb] = array_map(fn($i) => hexdec(substr($bm[1], $i, 2)) / 255, [0, 2, 4]);
    $mx = max($br, $bg, $bb); $mn = min($br, $bg, $bb); $l = ($mx + $mn) / 2; $d = $mx - $mn;
    $sat = $d == 0 ? 0 : $d / (1 - abs(2 * $l - 1));
    $hue = $d == 0 ? 0 : ($mx == $br ? fmod(($bg - $bb) / $d, 6) : ($mx == $bg ? ($bb - $br) / $d + 2 : ($br - $bg) / $d + 4)) * 60;
    if ($hue < 0) $hue += 360;
    $hsl = function (float $L, ?float $S = null) use ($hue, $sat): string {   // gleiche Farbe, andere Helligkeit
        $S = $S ?? $sat; $c = (1 - abs(2 * $L - 1)) * $S; $x = $c * (1 - abs(fmod($hue / 60, 2) - 1)); $m = $L - $c / 2;
        [$r, $g, $b] = $hue < 60 ? [$c, $x, 0] : ($hue < 120 ? [$x, $c, 0] : ($hue < 180 ? [0, $c, $x] : ($hue < 240 ? [0, $x, $c] : ($hue < 300 ? [$x, 0, $c] : [$c, 0, $x]))));
        return sprintf('#%02X%02X%02X', round(($r + $m) * 255), round(($g + $m) * 255), round(($b + $m) * 255));
    };
    $APP_BRAND_CSS = ':root{'
        . '--brand-rgb:' . round($br * 255) . ' ' . round($bg * 255) . ' ' . round($bb * 255) . ';'
        . '--brand-gold:' . $APP_BRAND_HEX . ';'
        . '--brand-darker:' . $hsl($l * 0.82) . ';--brand-dark:' . $hsl($l * 0.9) . ';--brand-deep:' . $hsl($l * 0.7) . ';'
        . '--brand-mid:' . $hsl(0.5) . ';--brand-mid2:' . $hsl(0.62) . ';--brand-mid3:' . $hsl(0.66) . ';'
        . '--brand-line:' . $hsl(0.85, min($sat, 0.45)) . ';--brand-soft:' . $hsl(0.92, min($sat, 0.5)) . ';'
        . '--brand-cream:' . $hsl(0.94, min($sat, 0.5)) . ';--brand-softer:' . $hsl(0.96, min($sat, 0.5)) . ';}';
}
