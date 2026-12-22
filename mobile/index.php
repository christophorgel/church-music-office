<?php
// Chor-App: Name der Kirche aus der Instanz-.env (vorher statisches index.html, 21.09.2026).
require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../version.php';   // APP_VERSION + Import-Map (Cache-Busting der Module, 05.11.2026)
$CHURCH = htmlspecialchars(church_identity()['name'], ENT_QUOTES);
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <meta name="theme-color" content="#1e40af">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="Church">
  <title><?= $CHURCH ?></title>

  <link rel="manifest" href="/manifest.php?app=mobile">
  <link rel="apple-touch-icon" href="/mobile/icon.svg">
  <link rel="stylesheet" href="/mobile/style.css?v=<?= APP_VERSION ?>">
</head>
<body>

  <!-- ── LOGIN ─────────────────────────────────────────────── -->
  <div id="m-login" class="m-login m-hidden">
    <div class="m-login-card">
      <div class="m-login-logo">⛪</div>
      <h1><?= $CHURCH ?></h1>
      <p class="m-login-sub">Choir App</p>
      <form id="m-login-form" autocomplete="on">
        <input type="email"    id="m-username" name="username"
               placeholder="Email" autocomplete="username" inputmode="email" autocapitalize="off">
        <input type="password" id="m-password" name="password"
               placeholder="Password" autocomplete="current-password">
        <div id="m-login-error" class="m-login-error m-hidden"></div>
        <button type="submit" id="m-login-btn">Sign in</button>
        <a href="#" id="m-forgot-link" class="m-forgot-link">Forgot password?</a>
      </form>
      <!-- Passwort vergessen: gleiche Karte statt Modal (Desktop: index.php #forgot-modal), gleicher Endpunkt -->
      <form id="m-forgot-form" class="m-forgot m-hidden" autocomplete="on">
        <h2>Forgot password?</h2>
        <p class="m-forgot-sub">Enter your email and we'll send you a link to reset your password.</p>
        <input type="email" id="m-forgot-identifier" name="email"
               placeholder="Email" autocomplete="username" inputmode="email" autocapitalize="off">
        <div id="m-forgot-msg" class="m-login-error m-hidden"></div>
        <button type="submit" id="m-forgot-btn">Send Reset Link</button>
        <a href="#" id="m-forgot-back" class="m-forgot-link">← Back to sign in</a>
      </form>
    </div>
  </div>

  <!-- ── BOOT LOADING ──────────────────────────────────────── -->
  <div id="m-loading" class="m-loading">
    <div class="m-spinner"></div>
    <p>Loading…</p>
  </div>

  <!-- ── APP SHELL ─────────────────────────────────────────── -->
  <div id="m-app" class="m-app m-hidden">

    <header class="m-header">
      <span class="m-header-logo">⛪</span>
      <span id="m-header-title" class="m-header-title">Dashboard</span>
      <a id="m-help-btn" class="m-header-btn m-help-btn" href="/help/?screen=mobile:dashboard" title="Help" aria-label="Help">?</a>
      <button id="m-logout-btn" class="m-header-btn" title="Sign out">⏻</button>
    </header>

    <main id="m-content" class="m-content"></main>

    <!-- ── BOTTOM TAB BAR (populated by app.js) ───────────── -->
    <nav id="m-tabbar" class="m-tabbar" aria-label="Main navigation"></nav>

  </div>

  <!-- Parish time zone (APP_TIMEZONE) → src/core/parish-time.js: days and times are the parish's, not the phone's -->
  <script>window.appSettings = Object.assign(window.appSettings || {}, { timeZone: <?= json_encode(church_identity()['tz'], JSON_HEX_TAG | JSON_HEX_AMP) ?> });</script>
  <!-- Alle Module über die Import-Map mit ?v=Version: neue Version = neue Adressen, kein alter Safari-Cache (05.11.2026).
       app.js per import statt src, damit auch sie über die Map läuft (sonst zwei Instanzen von app.js). -->
  <script type="importmap"><?= APP_IMPORT_MAP ?></script>
  <script type="module">import '/mobile/app.js';</script>

  <script nomodule>
    document.getElementById('m-loading').innerHTML =
      '<div style="padding:40px;text-align:center;color:#e74c3c;font-family:sans-serif">' +
      '<div style="font-size:2rem;margin-bottom:12px">⚠️</div>' +
      '<p>Your browser does not support this app.<br>Please use Safari 12+ or Chrome 61+.</p></div>';
  </script>
</body>
</html>
