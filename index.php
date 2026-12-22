<?php
/**
 * index.php - St. Ignatius Church Management App
 *
 * Modern, clean design with light theme
 * Auto Cache-Busting via version.php
 */

// ─── Mobile Redirect ────────────────────────────────────────
// Phone users → /mobile/ unless ?desktop=1 explicitly opts out.
// The drawer in the mobile app links back here with ?desktop=1.
if (!isset($_GET['desktop'])) {
    $ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
    $isMobile = preg_match('/Mobile|Android|iPhone|iPod|webOS|BlackBerry|Opera Mini|IEMobile/i', $ua)
             && !preg_match('/iPad|Tablet/i', $ua);
    if ($isMobile) {
        // ?next=/help/… (sign-in on the way to the user manual) travels along; the phone app
        // checks it (src/core/help-return.js) before it follows it.
        $next = is_string($_GET['next'] ?? null) ? $_GET['next'] : '';
        // Link aus der Timesheet-Mail (/?tab=Timesheets) → Reiter „Timesheet" der Handy-App
        $tab = ($_GET['tab'] ?? '') === 'Timesheets' ? 'timesheet' : '';
        $qs = array_filter(['next' => $next, 'tab' => $tab], fn($v) => $v !== '');
        header('Location: /mobile/' . ($qs ? '?' . http_build_query($qs) : ''));
        exit;
    }
}

require_once __DIR__ . '/version.php';
// Instanz-Einstellungen (mehrere Gemeinden im selben Plesk-Abo): Logo, Name, UI-Zoom und
// Markenfarbe kommen aus der .env der Instanz. api/app-brand.php setzt die $APP_*-Variablen,
// auch fuer das Handbuch (help/index.php).
require_once __DIR__ . '/api/env-loader.php';
require_once __DIR__ . '/api/user-invite-config.php';   // USER_INVITE_VALIDITY_DAYS → window.appSettings
require __DIR__ . '/api/app-brand.php';
header('Content-Type: text/html; charset=UTF-8');
?>
<!DOCTYPE html>
<html lang="en"<?= $HTML_CLASSES ? ' class="' . $HTML_CLASSES . '"' : '' ?><?= $APP_UI_ZOOM ? ' style="--uiz: ' . $APP_UI_ZOOM . '"' : '' ?>>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="theme-color" content="<?= $APP_BRAND_HEX ?>">
  <meta name="description" content="<?= $APP_TITLE ?> - Church Management System">
  <meta name="app-version" content="<?= APP_VERSION ?>">

  <title><?= $APP_TITLE ?></title>

  <!-- Main CSS (versioniert) -->
  <link rel="stylesheet" href="/styles/main.css?v=<?= APP_VERSION ?>">
  <!-- iPad-App-Theme: zentrale Design-Tokens (lädt NACH main.css → :root gewinnt) -->
  <link rel="stylesheet" href="/styles/theme.css?v=<?= APP_VERSION ?>">
<?php if ($APP_BRAND_CSS): ?>
  <style id="brand-color"><?= $APP_BRAND_CSS ?></style>
<?php endif; ?>
  <!-- iPad-App-Komponenten (Cards, Accordion, Pills, Progress, Service-Cards, Modals) -->
  <link rel="stylesheet" href="/styles/components.css?v=<?= APP_VERSION ?>">
  <!-- iPad-App-Shell (Sidebar-Navigation + Header) -->
  <link rel="stylesheet" href="/styles/shell.css?v=<?= APP_VERSION ?>">
  <link rel="stylesheet" href="/styles/help-tab.css?v=<?= APP_VERSION ?>">
<?php if ($APP_UI_ZOOM): ?>
  <link rel="stylesheet" href="/styles/ui-zoom.css?v=<?= APP_VERSION ?>">
  <script>
    // UI-Zoom: schrumpft 100vh in diesem Browser unter CSS-zoom mit? Zwei unsichtbare Leisten
    // vergleichen — eine per top/bottom:0 (immer volle Hoehe), eine per 100vh. Das Verhaeltnis
    // ist unabhaengig davon, wie der Browser Koordinaten unter zoom meldet. → --vhfix
    (function () {
      var h = document.documentElement, a = document.createElement('div'), b = document.createElement('div');
      a.style.cssText = 'position:fixed;top:0;bottom:0;left:0;width:1px;visibility:hidden;pointer-events:none';
      b.style.cssText = 'position:fixed;top:0;height:100vh;left:0;width:1px;visibility:hidden;pointer-events:none';
      h.appendChild(a); h.appendChild(b);
      var r = a.getBoundingClientRect().height / b.getBoundingClientRect().height;
      h.removeChild(a); h.removeChild(b);
      h.style.setProperty('--vhfix', (isFinite(r) && r > 0.5 && r < 2 ? r : 1).toFixed(4));
    })();
    // Zoom haengt an der Fensterbreite (nur Desktop) — beim Wechsel neu messen
    matchMedia('(min-width: 1025px) and (hover: hover) and (pointer: fine)').addEventListener('change', function () {
      var h = document.documentElement, a = document.createElement('div'), b = document.createElement('div');
      a.style.cssText = 'position:fixed;top:0;bottom:0;left:0;width:1px;visibility:hidden;pointer-events:none';
      b.style.cssText = 'position:fixed;top:0;height:100vh;left:0;width:1px;visibility:hidden;pointer-events:none';
      h.appendChild(a); h.appendChild(b);
      var r = a.getBoundingClientRect().height / b.getBoundingClientRect().height;
      h.removeChild(a); h.removeChild(b);
      h.style.setProperty('--vhfix', (isFinite(r) && r > 0.5 && r < 2 ? r : 1).toFixed(4));
    });
  </script>
<?php endif; ?>
  <!-- Einheitliches Seiten-Layout aller Module (Toolbar-Karte, Filterzeile, Tabelle) -->
  <link rel="stylesheet" href="/styles/module-layout.css?v=<?= APP_VERSION ?>">

  <!-- Import Map: Alle ES-Module auf versionierte URLs mappen (Cache-Busting) -->
  <script type="importmap"><?= APP_IMPORT_MAP ?></script>

  <!-- Modulepreload: Core-Module vorab laden -->
  <link rel="modulepreload" href="/src/core/config.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/logger.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/utils.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/auth-service.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/module-loader.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/event-bus.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/data-service.js?v=<?= APP_VERSION ?>">
  <link rel="modulepreload" href="/src/core/notifications.js?v=<?= APP_VERSION ?>">

  <!-- Favicon -->
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⛪</text></svg>">

  <!-- PWA -->
  <link rel="manifest" href="/manifest.php">
  <meta name="theme-color" content="<?= $APP_BRAND_HEX ?>">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="Church">
  <script>
    // Service Worker registrieren (nur HTTPS / localhost)
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js?v=<?= APP_VERSION ?>').catch(() => {});
      });
    }
  </script>

  <!-- Noto Music: echte Notensymbole (Warm-up-Noteneditor) -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Music&display=swap">
  
  <!-- Custom Styles -->
  <style>
    /* Version Info */
    .login-version {
      margin-top: 20px;
      font-size: 12px;
      color: #64748b;
      text-align: center;
    }
    .login-version .version-number {
      font-weight: 600;
      color: #475569;
    }
    .login-version .version-date {
      color: #94a3b8;
    }
    
    /* Forgot Password Modal */
    .forgot-modal {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.5);
      align-items: center;
      justify-content: center;
      z-index: 1000;
      padding: 20px;
    }
    .forgot-modal.active {
      display: flex;
      /* Auf niedrigen Fenstern nicht oben/unten abschneiden: passt die Box nicht,
         rutscht sie an den oberen Rand und das Overlay scrollt. */
      overflow-y: auto;
      align-items: safe center;
    }
    .forgot-modal-box {
      background: white;
      border-radius: 12px;
      padding: 32px;
      width: 100%;
      max-width: 400px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.2);
      max-height: 100%;
      overflow-y: auto;
    }
    .forgot-modal-header {
      text-align: center;
      margin-bottom: 24px;
    }
    .forgot-modal-header .icon {
      font-size: 40px;
      margin-bottom: 12px;
    }
    .forgot-modal-header h2 {
      font-size: 20px;
      font-weight: 600;
      color: #1e3a5f;
      margin: 0 0 8px 0;
    }
    .forgot-modal-header p {
      font-size: 14px;
      color: #64748b;
      margin: 0;
    }
    .forgot-modal .form-group {
      margin-bottom: 20px;
    }
    .forgot-modal .form-group label {
      display: block;
      font-size: 14px;
      font-weight: 500;
      color: #475569;
      margin-bottom: 6px;
    }
    .forgot-modal .form-group input {
      width: 100%;
      padding: 12px 14px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 15px;
      box-sizing: border-box;
    }
    .forgot-modal .form-group input:focus {
      outline: none;
      border-color: #3b82f6;
      box-shadow: 0 0 0 3px rgba(59,130,246,0.1);
    }
    .forgot-modal-buttons {
      display: flex;
      gap: 12px;
    }
    .forgot-modal-buttons .btn {
      flex: 1;
      padding: 12px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      border: none;
    }
    .forgot-modal-buttons .btn-cancel {
      background: #f1f5f9;
      color: #475569;
    }
    .forgot-modal-buttons .btn-cancel:hover {
      background: #e2e8f0;
    }
    .forgot-modal-buttons .btn-submit {
      background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
      color: white;
    }
    .forgot-modal-buttons .btn-submit:hover:not(:disabled) {
      background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
    }
    .forgot-modal-buttons .btn-submit:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .forgot-modal .alert {
      padding: 12px;
      border-radius: 8px;
      font-size: 13px;
      margin-bottom: 16px;
    }
    .forgot-modal .alert-error {
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #dc2626;
    }
    .forgot-modal .alert-success {
      background: #f0fdf4;
      border: 1px solid #bbf7d0;
      color: #16a34a;
    }
  </style>
</head>
<body>
<?php if (function_exists('church_is_test') && church_is_test()): ?>
  <!-- Testumgebung (APP_ENV=test): gleiche Daten wie Live, Mails nur an TEST_MAIL_TO -->
  <div style="position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:100000;padding:2px 14px;border-radius:0 0 8px 8px;background:#dc2626;color:#fff;font:700 12px/1.6 system-ui,sans-serif;letter-spacing:.08em;pointer-events:none;">TEST SYSTEM — same data as live</div>
<?php endif; ?>

  <!-- ======================================
       LOGIN PAGE
       ====================================== -->
  <div id="login-container" class="login-page" style="display: none;">
    <div class="login-card">
      <div class="login-header">
        <span class="login-logo"><img src="<?= $APP_LOGO ?>?v=<?= APP_VERSION ?>" alt="<?= $APP_NAME ?>"></span>
        <h1 id="login-church-name"><?= $APP_NAME ?></h1>
        <p class="subtitle">Church Music Management System</p>
      </div>
      
      <form id="login-form" class="login-form">
        <div class="form-group">
          <label for="username">Email</label>
          <input 
            type="text" 
            id="username" 
            name="username" 
            placeholder="Enter your email"
            autocomplete="username" 
            inputmode="email"
            autocapitalize="off"
            spellcheck="false"
            required
            autofocus
          >
        </div>
        
        <div class="form-group">
          <label for="password">Password</label>
          <input 
            type="password" 
            id="password" 
            name="password" 
            placeholder="••••••••"
            autocomplete="current-password" 
            required
          >
        </div>
        
        <button type="submit" class="btn btn-primary">
          <span class="btn-text">Sign In</span>
          <span class="btn-loader" style="display: none;">
            <svg class="spinner" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" />
            </svg>
          </span>
        </button>
        
        <div id="login-error" class="alert alert-error" style="display: none;"></div>
        
        <!-- Forgot Password Link -->
        <div style="text-align: center; margin-top: 12px;">
          <a href="#" id="forgot-password-link" style="color: #3b82f6; font-size: 13px; text-decoration: none;">
            Forgot password?
          </a>
        </div>
      </form>

      <!-- Sign in with Google (api/google-signin.php, seit 04.10.2026) — passt zum Benutzer über
           Google-Adresse oder Login-Adresse; dabei wird auch das Senden vom eigenen Konto erlaubt. -->
      <style>
        .gsi-divider { display:flex; align-items:center; gap:10px; margin:18px 0 12px; color:#94a3b8; font-size:12px; }
        .gsi-divider::before, .gsi-divider::after { content:''; flex:1; height:1px; background:#e2e8f0; }
        .gsi-btn { display:flex; align-items:center; justify-content:center; gap:10px; width:100%; box-sizing:border-box;
          padding:10px 14px; border:1px solid #dadce0; border-radius:8px; background:#fff; color:#3c4043;
          font:500 14px/1.2 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; text-decoration:none; cursor:pointer; }
        .gsi-btn:hover { background:#f8fafc; border-color:#c6cbd1; }
        .gsi-btn svg { width:18px; height:18px; flex-shrink:0; }
      </style>
      <div class="gsi-divider">or</div>
      <a class="gsi-btn" id="google-signin-btn" href="/api/google-signin.php?action=login">
        <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
        <span>Sign in with Google</span>
      </a>

      <!-- Version Info (dynamisch aus DB) -->
      <div class="login-version">
        Version: <span class="version-number" id="app-version">...</span> 
        <span class="version-date" id="app-version-date"></span>
        <div class="login-author">by Christoph Hintermüller</div>
        <div class="login-author"><a href="/about.php" style="color:inherit">About OLQA Music</a> · <a href="/privacy.php" style="color:inherit">Privacy</a></div>
      </div>
    </div>
  </div>

  <!-- ======================================
       LOADING OVERLAY
       ====================================== -->
  <div id="loading-overlay" class="loading-overlay" style="display: none;">
    <div class="loading-content">
      <span class="loading-logo"><img src="<?= $APP_LOGO ?>?v=<?= APP_VERSION ?>" alt=""></span>
      <div class="loading-spinner"></div>
      <h2 id="loading-title">Loading...</h2>
      <p id="loading-status">Please wait</p>
      
      <div class="progress-container">
        <div class="progress-bar">
          <div id="progress-fill" class="progress-fill" style="width: 0%"></div>
        </div>
        <span id="progress-text" class="progress-text">0%</span>
      </div>

      <div id="data-load-error" class="data-load-error" style="display: none;">
        <p id="data-load-error-text"></p>
        <button type="button" class="btn btn-primary" data-action="retry">Retry</button>
        <button type="button" class="btn btn-secondary" data-action="continue">Continue without it</button>
      </div>
    </div>
  </div>

  <!-- ======================================
       MAIN APP
       ====================================== -->
  <div id="app" class="app-container" style="display: none;">
    
    <!-- ======================================
         SIDEBAR-NAVIGATION (iPad-App-Stil)
         ====================================== -->
    <aside class="app-sidebar" id="app-sidebar">
      <div class="sidebar-brand">
        <span class="brand-logo"><img src="<?= $APP_LOGO ?>?v=<?= APP_VERSION ?>" alt="" class="brand-logo-img"></span>
        <span class="brand-name"><?= $APP_BRAND_NAME ?></span>
      </div>
      <nav id="tab-menu" class="tab-navigation" aria-label="Main navigation"><!-- gruppierte Nav wird per JS injiziert --></nav>
    </aside>

    <!-- ======================================
         HAUPTSPALTE: Topbar + Content
         ====================================== -->
    <div class="app-main">

      <!-- Topbar (behält id/class app-header für Sticky-Offset-Messungen in Archive/Settings) -->
      <header class="app-header app-topbar" id="app-header">
        <button class="sidebar-toggle" id="sidebar-toggle" type="button" aria-label="Toggle navigation">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="3" y1="6" x2="21" y2="6"></line>
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>
        <h1 id="app-church-name" class="topbar-title"><?= $APP_NAME ?></h1>

        <div class="header-actions">
          <button id="help-tab-btn" class="help-tab-btn" type="button" title="Help" aria-expanded="false" aria-controls="help-panel" hidden>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10"></circle>
              <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5"></path>
              <line x1="12" y1="17.5" x2="12" y2="17.51"></line>
            </svg>
            <span>Help</span>
          </button>
          <button id="reminders-bell" class="reminders-bell" title="Notifications" style="display:none">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
            </svg>
            <span class="reminders-bell-badge" id="reminders-bell-badge">0</span>
            <div class="reminders-dropdown" id="reminders-dropdown"></div>
          </button>
          <div id="presence-badge" class="presence-badge" title="Currently online" style="display:none">
            <span class="presence-dot"></span>
            <span class="presence-count">0</span>
            <div class="presence-list" id="presence-list"></div>
          </div>
          <button id="logout-btn" class="btn btn-logout" title="Sign Out">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <polyline points="16 17 21 12 16 7"></polyline>
              <line x1="21" y1="12" x2="9" y2="12"></line>
            </svg>
            <span>Sign Out</span>
          </button>
        </div>
        <!-- Help for the screen on view (src/core/help-tab.js): hangs from the top bar, over the page -->
        <div id="help-panel" class="help-panel" role="region" aria-labelledby="help-panel-title" hidden></div>
      </header>

      <!-- Main Content Area -->
      <main id="tab-content" class="tab-content">
        <!-- Module werden hier geladen -->
      </main>

      <footer class="app-footer">
        &copy; <?= church_now()->format('Y') ?> Christoph Hintermüller
      </footer>
    </div>
    
    <!-- Admin Email Button (bottom-right) -->
    <div class="user-info" id="admin-email-btn" style="display:none" title="Compose Email">
      <span>✉️</span>
    </div>

    <!-- AI-Assistant Sidebar (rechts angedockt) -->
    <button id="ai-toggle" class="ai-toggle" title="AI-Assistant" style="display:none">
      <span class="ai-toggle-icon">✨</span>
    </button>
    <aside id="ai-sidebar" class="ai-sidebar" aria-hidden="true">
      <header class="ai-sidebar-header">
        <h3>AI Assistant</h3>
        <div class="ai-sidebar-tabs">
          <button class="ai-tab active" data-ai-tab="chat">Chat</button>
          <button class="ai-tab" data-ai-tab="search">Search</button>
          <button class="ai-tab" data-ai-tab="insights">Insights</button>
        </div>
        <button class="ai-sidebar-close" aria-label="Close">&times;</button>
      </header>
      <div class="ai-sidebar-body">
        <div class="ai-pane active" data-ai-pane="chat">
          <div class="ai-chat-messages" id="ai-chat-messages">
            <div class="ai-message ai-message-bot">
              <div class="ai-message-bubble">
                Hi! I'm your music director assistant. Ask me about your services,
                choir members, repertoire — or ask me for suggestions.
              </div>
            </div>
          </div>
          <form class="ai-chat-input" id="ai-chat-form">
            <textarea
              id="ai-chat-input"
              placeholder="Ask me anything…"
              rows="2"
              autocomplete="off"></textarea>
            <button type="submit" class="ai-send-btn" title="Send">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
            </button>
          </form>
        </div>
        <div class="ai-pane" data-ai-pane="search">
          <div class="ai-search-intro">
            Searches all tables in natural language.<br>
            <em>e.g. "all Easter hymns we didn't sing last year"</em>
          </div>
          <form class="ai-search-form" id="ai-search-form">
            <input type="text" id="ai-search-input" placeholder="What are you looking for?" autocomplete="off" />
            <button type="submit" class="ai-send-btn">Search</button>
          </form>
          <div class="ai-search-results" id="ai-search-results"></div>
        </div>
        <div class="ai-pane" data-ai-pane="insights">
          <div class="ai-insights-loading">Loading insights…</div>
          <div class="ai-insights-cards" id="ai-insights-cards"></div>
        </div>
      </div>
    </aside>
  </div>

  <!-- ======================================
       SCRIPTS
       ====================================== -->
  
  <!-- Forgot Password Modal -->
  <div id="forgot-modal" class="forgot-modal">
    <div class="forgot-modal-box">
      <div class="forgot-modal-header">
        <div class="icon">📧</div>
        <h2>Forgot Password?</h2>
        <p>Enter your email and we'll send you a reset link.</p>
      </div>
      
      <div id="forgot-error" class="alert alert-error" style="display: none;"></div>
      <div id="forgot-success" class="alert alert-success" style="display: none;"></div>
      
      <form id="forgot-form">
        <div class="form-group">
          <label for="forgot-identifier">Email</label>
          <input 
            type="text" 
            id="forgot-identifier" 
            placeholder="Enter your email"
            inputmode="email"
            autocapitalize="off"
            spellcheck="false"
            required
          >
        </div>
        
        <div class="forgot-modal-buttons">
          <button type="button" class="btn btn-cancel" id="forgot-cancel">Cancel</button>
          <button type="submit" class="btn btn-submit" id="forgot-submit">Send Reset Link</button>
        </div>
      </form>
    </div>
  </div>
  
  <script>
    // Global state
    window.appSettings = {
      version: '...',
      versionDate: '',
      // Gültigkeit des Admin-Einladungslinks (api/user-invite-config.php)
      inviteValidityDays: <?= (int)USER_INVITE_VALIDITY_DAYS ?>,
      // Parish time zone (APP_TIMEZONE) → src/core/parish-time.js
      timeZone: <?= json_encode(church_identity()['tz'], JSON_HEX_TAG | JSON_HEX_AMP) ?>,
      // Uhr der DB: NOW() schreibt Serverzeit, PHP date() UTC → parseInstant() (church_db_timezone())
      dbTimeZone: <?= json_encode(church_db_timezone(), JSON_HEX_TAG | JSON_HEX_AMP) ?>,
    };
    
    // Function to set version info
    window.setVersionInfo = function(version, date) {
      window.appSettings.version = version;
      window.appSettings.versionDate = date;

      const versionEl = document.getElementById('app-version');
      const dateEl = document.getElementById('app-version-date');

      if (versionEl) versionEl.textContent = version || '2.0';
      if (dateEl) {
        if (date) {
          dateEl.textContent = '(Stand ' + date + ')';
        } else {
          dateEl.textContent = '';
        }
      }
    };

    // Function to set church name
    window.setChurchName = function(name) {
      window.appSettings.churchName = name;
      const loginEl = document.getElementById('login-church-name');
      const appEl = document.getElementById('app-church-name');
      if (loginEl) loginEl.textContent = name;
      if (appEl) appEl.textContent = name;
      // Modul-Titel („Kirche · Services") wieder anhaengen — die Einstellungen laden spaeter
      // als der erste Tab, sonst stuende oben nur noch der Kirchenname.
      if (typeof window.__applyTopbarTitle === 'function') window.__applyTopbarTitle();
      document.title = name + ' - Church Management';
    };
    
    // ============================================
    // Forgot Password Modal Logic
    // ============================================
    
    document.addEventListener('DOMContentLoaded', function() {
      const forgotLink = document.getElementById('forgot-password-link');
      const forgotModal = document.getElementById('forgot-modal');
      const forgotForm = document.getElementById('forgot-form');
      const forgotCancel = document.getElementById('forgot-cancel');
      const forgotSubmit = document.getElementById('forgot-submit');
      const forgotError = document.getElementById('forgot-error');
      const forgotSuccess = document.getElementById('forgot-success');
      const forgotIdentifier = document.getElementById('forgot-identifier');
      
      // Open modal
      forgotLink.addEventListener('click', function(e) {
        e.preventDefault();
        forgotModal.classList.add('active');
        forgotIdentifier.focus();
        // Reset state
        forgotError.style.display = 'none';
        forgotSuccess.style.display = 'none';
        forgotIdentifier.value = '';
        forgotSubmit.disabled = false;
        forgotSubmit.textContent = 'Send Reset Link';
      });
      
      // Close modal
      forgotCancel.addEventListener('click', function() {
        forgotModal.classList.remove('active');
      });
      
      // Close on backdrop click
      forgotModal.addEventListener('click', function(e) {
        if (e.target === forgotModal) {
          forgotModal.classList.remove('active');
        }
      });
      
      // Close on ESC
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && forgotModal.classList.contains('active')) {
          forgotModal.classList.remove('active');
        }
      });
      
      // Submit form
      forgotForm.addEventListener('submit', async function(e) {
        e.preventDefault();
        
        const identifier = forgotIdentifier.value.trim();
        
        if (!identifier) {
          forgotError.textContent = 'Please enter your email.';
          forgotError.style.display = 'block';
          return;
        }
        
        forgotError.style.display = 'none';
        forgotSuccess.style.display = 'none';
        forgotSubmit.disabled = true;
        forgotSubmit.textContent = 'Sending...';
        
        try {
          const response = await fetch('/api/app-password-reset.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: identifier })
          });
          
          const data = await response.json();
          
          if (data.success) {
            forgotSuccess.innerHTML = '✅ ' + (data.message || 'If an account exists, you will receive an email shortly.');
            forgotSuccess.style.display = 'block';
            forgotIdentifier.disabled = true;
            forgotSubmit.textContent = 'Email Sent!';
            
            // Close modal after 3 seconds
            setTimeout(function() {
              forgotModal.classList.remove('active');
              forgotIdentifier.disabled = false;
            }, 3000);
          } else {
            forgotError.textContent = data.error || 'An error occurred. Please try again.';
            forgotError.style.display = 'block';
            forgotSubmit.disabled = false;
            forgotSubmit.textContent = 'Send Reset Link';
          }
        } catch (error) {
          console.error('Password reset request error:', error);
          forgotError.textContent = 'Connection error. Please try again.';
          forgotError.style.display = 'block';
          forgotSubmit.disabled = false;
          forgotSubmit.textContent = 'Send Reset Link';
        }
      });
    });
  </script>
  <script type="module" src="/src/app.js?v=<?= APP_VERSION ?>"></script>
</body>
</html>