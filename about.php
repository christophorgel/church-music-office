<?php
/**
 * about.php — öffentliche Startseite der App (04.10.2026). Google verlangt für die Prüfung von „Sign in with
 * Google“ eine Startseite ohne Login, die die App beschreibt, den App-Namen des Zustimmungsfensters trägt
 * („OLQA Music“) und auf die Datenschutzerklärung (privacy.php) verlinkt.
 */
require_once __DIR__ . '/api/env-loader.php';
$c = church_identity();
$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$appName = 'OLQA Music';   // = App-Name im Google-Zustimmungsfenster (Google Auth Platform → Branding)
header('Content-Type: text/html; charset=UTF-8');
?><!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title><?= $e($appName) ?> — music ministry app of <?= $e($c['full']) ?></title>
<meta name="description" content="<?= $e($appName) ?> is the music ministry app of <?= $e($c['full']) ?>: service planning, musician scheduling, sheet music and email.">
<style>
  :root { --ink: #1f2937; --muted: #64748b; --brand: #313c7a; --bg: #f8fafc; --card: #fff; --line: #e2e8f0; }
  body { font: 16px/1.6 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: var(--ink); background: var(--bg); margin: 0; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 16px 60px; }
  header { display: flex; align-items: center; gap: 16px; margin-bottom: 24px; }
  header img { width: 72px; height: 72px; object-fit: contain; border-radius: 12px; background: #fff; border: 1px solid var(--line); }
  h1 { font-size: 2rem; margin: 0; color: var(--brand); } .sub { margin: 2px 0 0; color: var(--muted); }
  h2 { font-size: 1.15rem; margin: 30px 0 8px; }
  ul { padding-left: 20px; } li { margin: 4px 0; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px 20px; margin-top: 24px; }
  .btn { display: inline-block; padding: 10px 18px; border-radius: 8px; background: var(--brand); color: #fff; text-decoration: none; font-weight: 600; }
  a { color: #1d4ed8; } footer { margin-top: 36px; color: var(--muted); font-size: .9rem; }
</style>
</head>
<body>
<main>
  <header>
    <img src="<?= $e($_ENV['APP_LOGO'] ?? '') ?>" alt="" onerror="this.remove()">
    <div>
      <h1><?= $e($appName) ?></h1>
      <p class="sub">The music ministry app of <?= $e($c['full']) ?><?= $c['city'] ? ' · ' . $e($c['city']) : '' ?></p>
    </div>
  </header>

  <p><?= $e($appName) ?> helps the music ministry of <?= $e($c['full']) ?> organize the music for Masses, weddings,
  funerals and other services. It is used by the music director, parish staff, cantors, organists and choir members
  who have been given an account.</p>

  <h2>What the app does</h2>
  <ul>
    <li>Plans the music for each service and builds the sheet music packets for cantors, organists and choirs.</li>
    <li>Schedules cantors and organists, records availability and absences, and tracks choir attendance.</li>
    <li>Keeps the parish music library (scores, hymns, recordings) in one place.</li>
    <li>Sends emails to the people involved — for example a request to a cantor for a wedding, or the music for Sunday.</li>
  </ul>

  <h2>Sign in with Google and Gmail</h2>
  <p>Members can sign in with their Google account instead of a password. With their permission, emails they write in
  the app are sent from their own Gmail address (Google permission <code>gmail.send</code>), so replies reach them
  directly and the email appears in their “Sent” folder. The app cannot read, change or delete any email. Details are
  in our <a href="/privacy.php">Privacy Policy</a>.</p>

  <div class="card">
    <strong>Already have an account?</strong>
    <p style="margin:6px 0 12px">Sign in with your email and password or with Google.</p>
    <a class="btn" href="/">Sign in to <?= $e($appName) ?></a>
  </div>

  <footer>
    <?= $e($c['full']) ?> · Music Office · <?php $m = $_ENV['APP_CONTACT_EMAIL'] ?? ''; if ($m !== '') { ?><a href="mailto:<?= $e($m) ?>"><?= $e($m) ?></a><?php } ?>
    · <a href="/privacy.php">Privacy Policy</a>
  </footer>
</main>
</body>
</html>
