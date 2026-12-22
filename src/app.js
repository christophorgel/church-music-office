/**
 * /src/app.js - Haupteinstiegspunkt der Anwendung
 * Version 2.0 - January 2026
 */

import { CONFIG } from '/src/core/config.js';
import { logger } from '/src/core/logger.js';
import { eventBus, EVENTS } from '/src/core/event-bus.js';
import { authService } from '/src/core/auth-service.js';
import { dataService } from '/src/core/data-service.js';
import { fetchJsonWhileAlive, QUIET_MS } from '/src/core/fetch-alive.js';
import { configService } from '/src/core/config-service.js';
import { loadServiceTypes } from '/src/core/service-types.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';
import { moduleLoader } from '/src/core/module-loader.js';
import { wsService } from '/src/core/websocket-service.js';
import { installFetchInterceptor } from '/src/core/fetch-interceptor.js';
import { initAISidebar } from '/src/core/ai-sidebar.js';
import { initReminders } from '/src/core/reminders.js';
import { isAnyModalOpen, modalManager } from '/src/components/modal-manager.js';
import { showMigrationGate } from '/src/core/migration-gate.js';
import { router } from '/src/core/router.js';
import { followHelpReturn, helpReturnParam } from '/src/core/help-return.js';
import { TABS, LEGACY_TABS } from '/src/core/tabs.js';
import { help, initHelpTab } from '/src/core/help-tab.js';
import { startDataSync, checkRevisions, resetDataSync } from '/src/core/data-sync.js';

// Globaler fetch-Interceptor: hängt CSRF-Token automatisch an /api/*-Writes
installFetchInterceptor(() => authService.csrfToken);

// Einmalige Bereinigung: alter `ninox_data_`-Cache-Prefix (Ninox-Legacy).
// Nach erstem Boot mit diesem Code ist nichts mehr zu tun — die Keys werden
// bei der nächsten Datenabfrage unter `church_data_` neu gefüllt.
try {
  let cleaned = 0;
  Object.keys(localStorage).forEach(k => {
    if (k.startsWith('ninox_data_')) { localStorage.removeItem(k); cleaned++; }
  });
  if (cleaned > 0) logger.info(`[migrate] ${cleaned} alte ninox_data_*-Cache-Einträge entfernt`);
} catch {}

// ============================================================
// APP VERSION & AUTO-UPDATE
// ============================================================

const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || Date.now().toString();
/*
 * How long to wait after the WebSocket announces an update before reloading onto it. Twice the
 * server's poll interval (VERSION_INTERVAL in src/server/ws-server.js), so announcements from
 * consecutive polls during one deploy merge into a single reload.
 */
const APP_UPDATE_RELOAD_DELAY_MS = 10000;

/**
 * Prüfe ob Server eine neuere App-Version hat.
 * @returns {true} wenn Reload ausgelöst wurde (Caller soll abbrechen)
 */
async function checkServerVersion() {
  try {
    const resp = await fetch('/api/version.php', { cache: 'no-store' });
    const data = await resp.json();
    if (data.version && data.version !== APP_VERSION) {
      logger.info(`App-Update erkannt: ${APP_VERSION} → ${data.version}, lade Seite neu...`);
      // WICHTIG: localStorage.app_version NICHT vor location.reload() setzen
      // (würde den Version-Check beim nächsten Boot blockieren).
      // Cache-Buster im URL erzwingt einen frischen GET selbst bei Browser-Cache
      location.replace(location.pathname + '?_v=' + Date.now() + helpReturnParam() + location.hash);
      return true;
    }
  } catch (e) {
    logger.warn('Version-Check fehlgeschlagen', e);
  }
  return false;
}

// Bei Tab-Fokus: Version prüfen (Benutzer kommt zurück zum Tab)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && authService.isLoggedIn()) {
    checkServerVersion();
  }
});

// Periodischer Version-Check alle 60s (für Fall, dass Tab im Vordergrund bleibt)
setInterval(() => {
  if (authService.isLoggedIn()) checkServerVersion();
}, 60000);

// ============================================================
// HEARTBEAT — Presence + Session-Keep-Alive + Version-Check
// ============================================================

let _heartbeatTimer = null;
function startHeartbeat() {
  if (_heartbeatTimer) return;
  const tick = async () => {
    if (!authService.isLoggedIn()) return;
    const seq = ++_heartbeatSeq;
    try {
      const r = await fetch('/api/heartbeat.php', { cache: 'no-store' });
      if (r.status === 401) {
        eventBus.emit(EVENTS.AUTH_SESSION_EXPIRED || 'auth:session:expired');
        return;
      }
      const data = await r.json();
      if (data.version && data.version !== APP_VERSION) {
        // Version-Update von Server: harten Reload triggern
        location.replace(location.pathname + '?_v=' + Date.now() + helpReturnParam() + location.hash);
        return;
      }
      // The WebSocket token runs out after an hour; the heartbeat brings the next one
      if (data.wsToken) { authService.wsToken = data.wsToken; wsService.refreshToken(data.wsToken); }
      updatePresenceUI(data.online || [], data.onlineCount || 0);
      eventBus.emit('heartbeat:tick', { online: data.online, count: data.onlineCount });
      // Only the newest answer counts: an older one that arrives late describes an older state
      if (seq > _heartbeatApplied && STATE.dataReady) {
        _heartbeatApplied = seq;
        checkRevisions(data.revisions);
      }
    } catch (e) {
      logger.debug('Heartbeat fehlgeschlagen', e?.message);
    }
  };
  _heartbeatTick = tick;
  tick();
  _heartbeatTimer = setInterval(tick, 30000);
}

/*
 * Moments at which a change may have been missed: the tab comes back to the front, the network
 * comes back, the WebSocket reconnects. Ask for the table counters right away instead of
 * waiting for the next heartbeat.
 */
let _heartbeatTick = null;
let _heartbeatSeq = 0;
let _heartbeatApplied = 0;
function heartbeatNow() {
  if (_heartbeatTick && authService.isLoggedIn() && STATE.dataReady) _heartbeatTick();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') heartbeatNow();
});
window.addEventListener('online', heartbeatNow);
eventBus.on('ws:connect', heartbeatNow);

// Tab schließen/verlassen → Präsenz sofort beenden (IsOffline=1), ohne auf den 90s-Timeout zu warten.
// sendBeacon läuft auch während des Entladens zuverlässig durch (anders als fetch).
window.addEventListener('pagehide', () => {
  if (authService.isLoggedIn()) {
    try { navigator.sendBeacon('/api/presence-offline.php'); } catch {}
  }
});

function updatePresenceUI(users, count) {
  const badge = document.getElementById('presence-badge');
  if (!badge) return;
  badge.style.display = count > 0 ? 'inline-flex' : 'none';
  const countEl = badge.querySelector('.presence-count');
  if (countEl) countEl.textContent = count;
  const list = badge.querySelector('#presence-list');
  if (list) {
    list.innerHTML = users.length
      ? users.map(u => `
          <div class="presence-list-item">
            <span class="presence-list-dot"></span>
            <span>${escapeHtml(u.Vorname || '')} ${escapeHtml(u.Nachname || '')}</span>
          </div>
        `).join('')
      : '<div class="presence-list-empty">No one online</div>';
  }
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}


// ============================================================
// 1. DOM REFERENCES
// ============================================================

const DOM = {
  loginContainer: document.getElementById('login-container'),
  loginForm: document.getElementById('login-form'),
  loginError: document.getElementById('login-error'),
  loadingOverlay: document.getElementById('loading-overlay'),
  dataLoadError: document.getElementById('data-load-error'),
  loadingTitle: document.getElementById('loading-title'),
  loadingStatus: document.getElementById('loading-status'),
  progressFill: document.getElementById('progress-fill'),
  progressText: document.getElementById('progress-text'),
  app: document.getElementById('app'),
  tabMenu: document.getElementById('tab-menu'),
  tabContent: document.getElementById('tab-content'),
  adminEmailBtn: document.getElementById('admin-email-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  adminModeBadge: document.getElementById('admin-mode-badge')
};

// ============================================================
// 2. STATE MANAGEMENT
// ============================================================

const STATE = {
  user: null,
  userTabs: [],
  currentTab: null,
  requestedTab: null,     // tab of the latest loadTab call (currentTab only follows once it has loaded)
  currentModule: null,    // JS module of currentTab, for applyRoute on Back/Forward
  currentCssLink: null,
  dataReady: false        // every table of this session is downloaded (set by startApp)
};

// ============================================================
// 3. TAB CONFIGURATION
// ============================================================

// Sidebar-Gruppen (iPad-App-Stil). Reihenfolge = Anzeige. Leeres Label = ohne Überschrift.
const NAV_GROUPS = [
  { id: 'home',     label: '' },          // Dashboard eigenständig, ganz oben
  { id: 'liturgy',  label: 'Liturgy' },
  { id: 'planning', label: 'Planning' },
  { id: 'more',     label: 'More' }
];


// ============================================================
// 4. UI FUNCTIONS
// ============================================================

// Modul-Titel oben in der Leiste: „St. Ignatius Martyr · Services". Die Kopfzeile IN den
// Modulen entfaellt dafuer (styles/components.css) — das spart dort jeweils eine Zeile.
// Basis ist immer der Kirchenname; er kommt aus den Einstellungen (window.setChurchName)
// und wird beim ersten Aufruf aus der Leiste uebernommen, falls die Config noch laedt.
function setTopbarTitle(label) {
  const el = document.getElementById('app-church-name');
  if (!el) return;
  if (!STATE._churchName) STATE._churchName = (el.textContent || '').split(' · ')[0].trim();
  if (label !== undefined) STATE._tabLabel = label || '';
  const base = window.appSettings?.churchName || STATE._churchName || '';
  el.textContent = STATE._tabLabel ? `${base} · ${STATE._tabLabel}` : base;
}
// index.php ruft das, nachdem der Kirchenname gesetzt wurde (Einstellungen laden spaeter).
window.__applyTopbarTitle = () => setTopbarTitle();

function showLoading(title = 'Loading...', status = 'Please wait') {
  if (DOM.loadingTitle) DOM.loadingTitle.textContent = title;
  if (DOM.loadingStatus) DOM.loadingStatus.textContent = status;
  if (DOM.progressFill) DOM.progressFill.style.width = '0%';
  if (DOM.progressText) DOM.progressText.textContent = '0%';
  if (DOM.loadingOverlay) DOM.loadingOverlay.style.display = 'flex';
}

function hideLoading() {
  if (DOM.loadingOverlay) DOM.loadingOverlay.style.display = 'none';
  if (DOM.loadingOverlay) DOM.loadingOverlay.classList.remove('has-error');
  if (DOM.dataLoadError) DOM.dataLoadError.style.display = 'none';
}

/**
 * Tables could not be downloaded: say so on the loading screen and wait. The app does not open
 * on its own with tables missing. Resolves to 'retry', or to 'continue' when the user chooses
 * to go on without them, which is only offered when the server answered for the other tables
 * (a single table that keeps failing must not lock everyone out).
 */
function askToRetryDownload(notLoaded, total) {
  logger.error('[Startup] not loaded:', notLoaded.join(', '));
  const partial = notLoaded.length < total;
  if (DOM.loadingTitle) DOM.loadingTitle.textContent = 'Could not load data';
  if (DOM.loadingStatus) DOM.loadingStatus.textContent = '';
  DOM.dataLoadError.querySelector('#data-load-error-text').textContent = partial
    ? `These tables could not be loaded: ${notLoaded.join(', ')}. Without them, parts of the app are empty.`
    : 'The server could not be reached. Nothing is shown until the data has been downloaded.';
  const retryBtn = DOM.dataLoadError.querySelector('[data-action="retry"]');
  const continueBtn = DOM.dataLoadError.querySelector('[data-action="continue"]');
  continueBtn.style.display = partial ? '' : 'none';
  DOM.loadingOverlay.classList.add('has-error');
  DOM.dataLoadError.style.display = 'block';
  return new Promise(resolve => {
    const answer = (choice) => () => {
      DOM.loadingOverlay.classList.remove('has-error');
      DOM.dataLoadError.style.display = 'none';
      resolve(choice);
    };
    retryBtn.onclick = answer('retry');
    continueBtn.onclick = answer('continue');
  });
}

/**
 * A table could not be refreshed while the app is running (DATA_STALE): a bar at the top says
 * so until a retry works. Its rows are the ones from the last successful load.
 */
function showStaleDataBar() {
  if (!STATE.dataReady) return;   // during startup the loading screen reports it
  let bar = document.getElementById('data-stale-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'data-stale-bar';
    bar.className = 'data-stale-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>Some data could not be refreshed and may be out of date.</span> <button type="button" class="btn btn-secondary">Retry</button>';
    bar.querySelector('button').addEventListener('click', async () => {
      const tables = dataService.failedTables();
      await Promise.all(tables.map(t => dataService.load(t, true)));
      tables.filter(t => dataService.isLoaded(t))
        .forEach(table => eventBus.emit(EVENTS.DATA_UPDATED, { table, source: 'retry' }));
    });
    document.body.appendChild(bar);
  }
  bar.style.display = 'flex';
}

function hideStaleDataBarWhenFresh() {
  if (dataService.failedTables().length) return;
  const bar = document.getElementById('data-stale-bar');
  if (bar) bar.style.display = 'none';
}

/**
 * Someone else changed `table` and the cache has the new rows (source 'ws' or 'revision'). The
 * open view is not rebuilt under the user's hands: it would lose filters, scroll position and
 * selection. If it has read that table, a pill offers to refresh it. Modules that redraw on
 * DATA_UPDATED themselves name those tables in their `liveTables` export and get no pill.
 */
function onRemoteDataUpdate({ table, source } = {}) {
  if ((source !== 'ws' && source !== 'revision') || !table || !STATE.currentTab) return;
  if (!dataService.wasRead(table)) return;
  if (STATE.currentModule?.liveTables?.includes(table)) return;
  let pill = document.getElementById('newer-data-pill');
  if (!pill) {
    pill = document.createElement('button');
    pill.id = 'newer-data-pill';
    pill.type = 'button';
    pill.className = 'newer-data-pill';
    pill.textContent = 'Newer data available · Refresh';
    pill.addEventListener('click', () => {
      // The view behind an open dialog is not replaced (same rule as Cmd+R in handleKeyboard)
      if (isAnyModalOpen()) { notify.info('Close the open dialog first, then refresh.'); return; }
      reloadCurrentTab();
    });
    document.body.appendChild(pill);
  }
  pill.style.display = 'block';
}

function hideNewerDataPill() {
  const pill = document.getElementById('newer-data-pill');
  if (pill) pill.style.display = 'none';
}

/**
 * Downloads every table of this user: one batch (api/preload.php), then one request each for
 * whatever the batch did not bring. Returns the tables that are still not loaded.
 */
async function downloadTables() {
  const tables = Object.keys(dataService.shareLinks || {});
  const tLoad = performance.now();
  let primed = 0;
  try {
    /* A server that goes quiet ends the batch (src/core/fetch-alive.js) and the loading screen
       gets to its Retry. Twice the usual patience: the batch is built table by table, and a
       large one takes the server a while before its bytes come. */
    const { response: res, data: d } = await fetchJsonWhileAlive(
      '/api/preload.php?tables=' + encodeURIComponent(tables.join(',')), { credentials: 'same-origin' }, 2 * QUIET_MS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    primed = dataService.primeTables(d.tables || {}, d.revisions || null);
    // Left out on purpose (no access, table gone): nothing to load, asking again only gets a 403.
    dataService.markUnavailable(d.skipped || []);
    if (d.skipped?.length) logger.warn('[Startup] preload skipped:', d.skipped.join(', '));
    if (d.failed?.length) logger.warn('[Startup] preload failed for:', d.failed.join(', '));
  } catch (e) {
    logger.warn('[Startup] batch preload failed — falling back to per-table loads', e);
  }
  const missing = tables.filter(t => !dataService.isLoaded(t));
  await Promise.all(missing.map(table => dataService.load(table, true)));
  logger.info(`[Startup] preload done ${Math.round(performance.now() - tLoad)}ms (${primed} Tabellen im Batch)`);
  return tables.filter(t => !dataService.isLoaded(t));
}

function updateProgress(message, percent) {
  if (DOM.loadingStatus) DOM.loadingStatus.textContent = message;
  if (DOM.progressFill) DOM.progressFill.style.width = `${percent}%`;
  if (DOM.progressText) DOM.progressText.textContent = `${percent}%`;
}

function showLoginError(message) {
  if (DOM.loginError) {
    DOM.loginError.textContent = message;
    DOM.loginError.style.display = 'block';
    setTimeout(() => {
      DOM.loginError.style.display = 'none';
    }, 5000);
  }
}

// ============================================================
// 5. TAB MANAGEMENT
// ============================================================

function initTabs() {
  const permissions = authService.getPermissions();
  
  logger.info("Empfangene Berechtigungen vom Server:", permissions);

  // Je Benutzer ausgeblendete Menüpunkte (Benutzer.HiddenTabs, z. B. Assistent ohne Auditions/Uploads)
  const hidden = new Set((authService.getUser()?.hiddenTabs || []).map(k => String(k).toLowerCase()));
  STATE.userTabs = TABS.filter(tab => {
    if (tab.key !== 'Dashboard' && hidden.has(tab.key.toLowerCase())) return false;
    if (tab.permission === '*') return true;   // fuer alle angemeldeten Benutzer
    // permission: ein Recht oder eine Liste (eines davon genügt)
    const wanted = (Array.isArray(tab.permission) ? tab.permission : [tab.permission]).map(p => p.toLowerCase());
    return Object.keys(permissions).some(key => wanted.includes(key.toLowerCase()) && permissions[key] === true);
  });

  // Dashboard immer nach vorne sortieren
  STATE.userTabs.sort((a, b) => (a.key === 'Dashboard' ? -1 : b.key === 'Dashboard' ? 1 : 0));

  renderTabMenu();

  /* Where to start: the link in the address bar (#/<Tab>/…, src/core/router.js), else the older
     deep link ?tab=<Key> (mail and push links, e.g. /?tab=Payments), else the tab used last.
     ?tab= is taken out of the URL afterwards, the #/ route replaces it. */
  const params = new URLSearchParams(location.search);
  let linkedTab = params.get('tab');
  if (linkedTab) {
    params.delete('tab');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
  // A tab that merged into another one (LEGACY_TABS in src/core/tabs.js): the old link opens the new tab at the right view
  const legacy = LEGACY_TABS[router.current().tab] || (!router.current().tab && linkedTab ? LEGACY_TABS[linkedTab] : null) || null;
  if (legacy) {
    router.openTab(legacy.key);
    router.setPath(legacy.key, legacy.path);
  }
  if (linkedTab && LEGACY_TABS[linkedTab]) linkedTab = LEGACY_TABS[linkedTab].key;
  const lastTab = localStorage.getItem(CONFIG.session.storageKeys.lastTab);
  const initialTab = [router.current().tab, linkedTab, lastTab].map(k => findUserTab(k)).filter(t => t && !t.href).map(t => t.key).find(Boolean)
    || STATE.userTabs[0]?.key;

  if (initialTab) {
    loadTab(initialTab);
  } else {
    DOM.tabContent.innerHTML = `
      <div class="no-tabs-message">
        <h3>No modules available</h3>
        <p>You do not have permission for any modules.</p>
      </div>
    `;
  }
}

/** Tab the user may open, by key. Case-insensitive, so a link typed by hand works as well. */
function findUserTab(key) {
  if (!key) return null;
  const wanted = String(key).toLowerCase();
  return STATE.userTabs.find(t => t.key.toLowerCase() === wanted) || null;
}

function renderTabMenu() {
  DOM.tabMenu.innerHTML = '';

  // Gruppiert nach NAV_GROUPS (Reihenfolge der Gruppen + innerhalb wie STATE.userTabs).
  NAV_GROUPS.forEach(group => {
    const tabsInGroup = STATE.userTabs.filter(t => (t.group || 'admin') === group.id);
    if (!tabsInGroup.length) return;   // leere Gruppe nicht zeigen

    const groupEl = document.createElement('div');
    groupEl.className = 'nav-group';

    if (group.label) {
      const labelEl = document.createElement('div');
      labelEl.className = 'nav-group-label';
      labelEl.textContent = group.label;
      groupEl.appendChild(labelEl);
    }

    tabsInGroup.forEach(tab => {
      const btn = document.createElement('button');
      btn.className = 'tab-btn';
      btn.setAttribute('data-tab', tab.key);
      btn.title = tab.label;
      btn.innerHTML = `<span class="nav-icon" aria-hidden="true">${tab.icon || '•'}</span><span class="nav-label"></span>`;
      btn.querySelector('.nav-label').textContent = tab.label;
      // href (z. B. Practice, 05.11.2026): Menüpunkt öffnet eine eigene Seite in einem neuen Tab statt eines Moduls
      btn.onclick = tab.href ? () => window.open(tab.href, '_blank', 'noopener') : () => loadTab(tab.key);
      groupEl.appendChild(btn);
    });

    DOM.tabMenu.appendChild(groupEl);
  });

  setupSidebarToggle();
  setupTabScroll();   // null-safe No-Op in der Sidebar (Pfeile existieren nicht mehr)
}

// Sidebar ein-/ausklappen (collapsed = nur Icons). Zustand in localStorage.
function setupSidebarToggle() {
  const toggle = document.getElementById('sidebar-toggle');
  const app = DOM.app;
  if (!toggle || !app) return;

  if (localStorage.getItem('sidebar_collapsed') === '1') {
    app.classList.add('sidebar-collapsed');
  }

  if (!toggle._wired) {
    toggle._wired = true;
    toggle.addEventListener('click', () => {
      const collapsed = app.classList.toggle('sidebar-collapsed');
      try { localStorage.setItem('sidebar_collapsed', collapsed ? '1' : '0'); } catch { /* quota */ }
    });
  }

  // Echte Sidebar-Breite global verfügbar machen — für Modale, die an <body> hängen
  // (außerhalb .app-container) und sich trotzdem zur Content-Fläche zentrieren sollen.
  const sidebar = document.getElementById('app-sidebar');
  if (sidebar && !sidebar._widthObserved && typeof ResizeObserver !== 'undefined') {
    sidebar._widthObserved = true;
    const setW = () => document.documentElement.style.setProperty('--sidebar-w', Math.round(sidebar.getBoundingClientRect().width) + 'px');
    new ResizeObserver(setW).observe(sidebar);
    setW();
  }
}

// Horizontal scroll affordance for the tab strip when it overflows the header.
function setupTabScroll() {
  const nav = DOM.tabMenu;
  const wrap = document.getElementById('tab-nav-wrap');
  const left = document.getElementById('tab-nav-left');
  const right = document.getElementById('tab-nav-right');
  if (!nav || !wrap || !left || !right) return;

  const update = () => {
    const overflow = nav.scrollWidth - nav.clientWidth;
    const canLeft = nav.scrollLeft > 2;
    const canRight = nav.scrollLeft < overflow - 2;
    left.hidden = !canLeft;
    right.hidden = !canRight;
    wrap.classList.toggle('can-left', canLeft);
    wrap.classList.toggle('can-right', canRight);
  };

  if (!nav._scrollWired) {
    nav._scrollWired = true;
    const step = () => Math.max(160, Math.round(nav.clientWidth * 0.7));
    left.addEventListener('click', () => nav.scrollBy({ left: -step(), behavior: 'smooth' }));
    right.addEventListener('click', () => nav.scrollBy({ left: step(), behavior: 'smooth' }));
    nav.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
  }
  // Defer until layout settles so scrollWidth is accurate.
  requestAnimationFrame(update);
  setTimeout(update, 200);
}

// Keep the active tab visible within the scrollable strip.
function scrollActiveTabIntoView() {
  const active = DOM.tabMenu?.querySelector('.tab-btn.active');
  if (active) active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// Drei-Pane: Module mit eigener Sidebar (Choir, Settings) → globale Sidebar auf Icon-Rail
// einklappen (Icon-Rail + Modul-Sidebar + Content). Die manuelle User-Präferenz
// (localStorage 'sidebar_collapsed') wird NICHT überschrieben, nur temporär überlagert.
function applyGlobalSidebarForTab(tabKey) {
  if (!DOM.app) return;
  const tab = STATE.userTabs.find(t => t.key === tabKey) || TABS.find(t => t.key === tabKey);
  const userCollapsed = localStorage.getItem('sidebar_collapsed') === '1';
  // ownSidebar (Choir/Settings) ODER collapseNav (z.B. Absences, für seniorenfreundliche, fokussierte Ansicht)
  DOM.app.classList.toggle('sidebar-collapsed', !!tab?.ownSidebar || !!tab?.collapseNav || userCollapsed);
  // Hub-Module mit eigener Sidebar randlos + voll-höhe: Modul-Sidebar klebt bündig an
  // der Icon-Rail, der Content füllt alles (kein tab-content-Padding, kein Window-Scroll).
  DOM.app.classList.toggle('module-fills', !!tab?.ownSidebar);
}

/* Bumped on every loadTab call. A load that was overtaken by a newer one (double-click on a tab,
   click during the restore of the last tab) must stop after each await: otherwise it runs its
   module init on the newer load's DOM and every handler gets wired twice (e.g. the service
   dialog opening twice per click). */
let _tabLoadSeq = 0;

async function loadTab(tabKey, { fromRoute = false } = {}) {
  const seq = ++_tabLoadSeq;
  const superseded = () => seq !== _tabLoadSeq;
  help.beginLoad(tabKey);   // the help panel takes only what this load's module declares
  logger.info(`Loading tab: ${tabKey}`);

  const tab = STATE.userTabs.find(t => t.key === tabKey);
  if (!tab) {
    logger.error(`Tab not found: ${tabKey}`);
    return;
  }

  setTopbarTitle(tab.label);

  // The view is built from scratch: what it reads from here on is what it shows
  hideNewerDataPill();
  dataService.resetReadLog();

  /* Address bar: a tab opened by the user adds a history entry, one opened from the address bar
     (link, Back/Forward) or reloaded does not. The module restores its view from `route`. */
  router.openTab(tab.key, { push: !fromRoute && !!STATE.requestedTab && STATE.requestedTab !== tab.key });
  STATE.requestedTab = tab.key;
  const route = router.routeFor(tab.key);

  // Admin-Vorschau „User View" (Services) endet mit jedem Tab-Wechsel — sonst bliebe z. B. das
  // Archiv fuer den Admin schreibgeschuetzt. Services startet ohnehin mit ausgeschalteter Vorschau.
  authService.setUserViewSimulation?.(false);

  // SOFORT: Loading-Overlay zeigen bevor irgendwas passiert
  moduleLoader.show(`Loading ${tab.label}...`);
  moduleLoader.resetModules();

  if (STATE.currentCssLink) {
    STATE.currentCssLink.remove();
    STATE.currentCssLink = null;
  }

  try {
    // `dir`: Modulordner, falls er nicht /modules/<key> heißt (modules/ selbst ist für die App nicht beschreibbar)
    const modDir = `/modules/${tab.dir || tab.key}`;
    const htmlPath = `${modDir}/${tab.key}.php`;
    const resp = await fetch(htmlPath);
    if (superseded()) return;

    if (!resp.ok) {
      // Session expired - show login screen
      if (resp.status === 401) {
        handleSessionExpired();
        return;
      }
      throw new Error(`HTTP ${resp.status}`);
    }

    const html = await resp.text();
    if (superseded()) return;
    DOM.tabContent.innerHTML = html;

    const cssPath = `${modDir}/${tab.key}.css`;
    try {
      const cssResp = await fetch(cssPath, { method: 'HEAD' });
      if (superseded()) return;
      if (cssResp.ok) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = `${cssPath}?v=${APP_VERSION}`;
        document.head.appendChild(link);
        STATE.currentCssLink = link;
      }
    } catch (e) {
      // CSS optional
    }

    try {
      const jsModule = await import(`${modDir}/${tab.key}.js?v=${APP_VERSION}`);
      if (superseded()) return;
      STATE.currentModule = jsModule;
      if (typeof jsModule.default === 'function') {
        await jsModule.default(route);
        logger.info(`${tab.key} initialized`);
      }
      // Modul ist fertig - Overlay ausblenden
      moduleLoader.setModuleReady();
    } catch (e) {
      logger.warn(`JS module not found: ${tab.key}`, e);
      // Auch bei Modulen ohne JS das Overlay ausblenden
      moduleLoader.setModuleReady();
    }

    if (superseded()) return;
    STATE.currentTab = tabKey;
    localStorage.setItem(CONFIG.session.storageKeys.lastTab, tabKey);

    DOM.tabMenu.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabKey);
    });
    scrollActiveTabIntoView();
    applyGlobalSidebarForTab(tabKey);

    eventBus.emit(EVENTS.TAB_CHANGED, { tab: tabKey });
    openLinkedWork(route);

  } catch (error) {
    if (superseded()) return;
    logger.error(`Tab load error: ${tabKey}`, error);
    moduleLoader.hide();
    DOM.tabContent.innerHTML = `
      <div class="error-message">
        <h3>Error loading module</h3>
        <p>${error.message}</p>
      </div>
    `;
  }
}

/** ?work=<id> in the link: open that archive entry on top of the tab, whichever tab it is. */
async function openLinkedWork(route) {
  const workId = route?.params?.work;
  if (!workId) return;
  const seq = _tabLoadSeq;
  try {
    const { openWorkDetailById } = await import('/src/core/ModalLayoutRenderer.js');
    if (seq !== _tabLoadSeq) return;   // another tab was opened in the meantime
    await openWorkDetailById(workId);
  } catch (e) {
    logger.warn(`Linked archive entry ${workId} could not be opened`, e);
  }
}

/** Back/Forward, or a link pasted into the address bar of the running app. */
function handleRouteChange() {
  if (!authService.isLoggedIn() || DOM.app.style.display === 'none') return;
  /* An open dialog keeps its view, as with the tab shortcuts (handleKeyboard): the tab must not
     change underneath it, and closing it here could discard what was typed into it. */
  if (isAnyModalOpen()) {
    router.stay();
    notify.info('Close the open dialog first.');
    return;
  }
  const tab = findUserTab(router.current().tab);
  if (!tab) {
    router.restore();   // a tab this person can't see: the address bar goes back to the view on screen
    return;
  }
  router.accept();
  const mod = STATE.currentModule;
  if (tab.key === STATE.currentTab && tab.key === STATE.requestedTab && typeof mod?.applyRoute === 'function') {
    const route = router.routeFor(tab.key);
    Promise.resolve(mod.applyRoute(route))
      .then(() => openLinkedWork(route))
      .catch(e => logger.warn(`Route could not be applied: ${tab.key}`, e));
    return;
  }
  loadTab(tab.key, { fromRoute: true });
}

function reloadCurrentTab() {
  if (STATE.currentTab) {
    loadTab(STATE.currentTab);
  }
}

function nextTab() {
  const currentIndex = STATE.userTabs.findIndex(t => t.key === STATE.currentTab);
  const nextIndex = (currentIndex + 1) % STATE.userTabs.length;
  loadTab(STATE.userTabs[nextIndex].key);
}

function previousTab() {
  const currentIndex = STATE.userTabs.findIndex(t => t.key === STATE.currentTab);
  const prevIndex = currentIndex === 0 ? STATE.userTabs.length - 1 : currentIndex - 1;
  loadTab(STATE.userTabs[prevIndex].key);
}

// ============================================================
// 6. EVENT HANDLERS
// ============================================================

async function handleLogin(e) {
  e.preventDefault();

  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;

  if (!username || !password) {
    showLoginError('Please enter your email and password');
    return;
  }

  DOM.loginContainer.style.display = 'none';
  showLoading('Signing in...', 'Authenticating...');

  authService.onProgress(({ message, percent }) => {
    updateProgress(message, percent);
  });

  const result = await authService.login(username, password);

  if (result.success) {
    stopWaitingForUpdate();

    // Version-Check: Server-Version mit Client vergleichen
    // Falls Code auf dem Server geändert wurde → Seite neu laden
    // damit neue JS/CSS und Import Map geladen werden
    if (await checkServerVersion()) return;

    // Signed in on the way to the user manual (/?next=/help/…): go on to that page.
    if (followHelpReturn()) return;

    STATE.user = result.user;

    await waitForMigrations();
    await startApp();
    notify.success(`Welcome, ${result.user.vorname || result.user.email}!`);
  } else {
    hideLoading();
    DOM.loginContainer.style.display = 'flex';
    
    showLoginError(result.error);
  }
}

async function handleLogout() {
  if (await confirm({ title: 'Sign out', message: 'Do you really want to sign out?', confirmText: 'Sign out' })) {
    authService.logout();
  }
}

/**
 * Handle session expired - show login screen without reload
 */
function handleSessionExpired() {
  logger.info('Session expired, showing login screen');

  // Reset state
  STATE.user = null;
  STATE.currentTab = null;
  STATE.requestedTab = null;
  STATE.dataReady = false;

  // The tables belong to the session that just ended; whoever signs in next downloads their own.
  resetDataSync();
  dataService.clear();
  hideNewerDataPill();
  /* The WebSocket connection was registered for that session's user, with the dialogs they had
     open. Whoever signs in next gets a connection of their own (startApp → wsService.connect). */
  wsService.disconnect();
  // …and so does the note that some of them could not be refreshed
  const staleBar = document.getElementById('data-stale-bar');
  if (staleBar) staleBar.style.display = 'none';

  // Clear auth service user
  authService.user = null;

  /* Dialogs of that session go too: one left open lies on top of the sign-in form. Only those of
     the modal manager; overlays that open without it (bindEscapeClose, PDF crop) stay. */
  modalManager.closeAll();

  // Hide app, show login
  DOM.app.style.display = 'none';
  DOM.loginContainer.style.display = 'flex';

  // Hide any loading overlays
  hideLoading();
  moduleLoader.hide();

  // Show notification
  notify.warning('Your session has expired. Please sign in again.');

  // Clear password field if exists
  const passwordField = document.getElementById('password');
  if (passwordField) {
    passwordField.value = '';
  }
}

function handleKeyboard(e) {
  if (DOM.app.style.display === 'none') return;
  // Texteingaben (auch contenteditable-Editoren) behalten ihre Systemkürzel (Cmd+←/→ = Zeilenanfang/-ende)
  if (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  // Bei offenem Modal kein Tab-Wechsel/-Reload dahinter; Cmd+R lädt dann die Seite (Warnung per beforeunload)
  if (isAnyModalOpen()) return;

  if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowLeft') {
    e.preventDefault();
    previousTab();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowRight') {
    e.preventDefault();
    nextTab();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
    e.preventDefault();
    reloadCurrentTab();
  }
}

// ============================================================
// 7. INITIALIZATION
// ============================================================

/**
 * An admin signed in while database migrations are pending (api/migration-status.php): hold the
 * app back and show which ones, until they have run. Returns at once when nothing is pending.
 */
async function waitForMigrations() {
  if (!authService.pendingMigrations?.length) return;
  hideLoading();
  DOM.loginContainer.style.display = 'none';
  DOM.app.style.display = 'none';
  const status = { pending: authService.pendingMigrations, untracked: authService.migrationsUntracked };
  await showMigrationGate(status, {
    recheck: async () => {
      const { loggedIn, pending, untracked } = await authService.fetchMigrationStatus();
      // Session gone in the meantime: back to the sign-in screen.
      if (!loggedIn) { window.location.reload(); return null; }
      return { pending, untracked };
    },
    signOut: () => authService.logout(),
  });
  authService.pendingMigrations = [];
}

/**
 * Sign-in screen of someone kept out while migrations are pending: once they have run, reload,
 * which brings them back into the app (their session was kept). Stops when the session is gone
 * or someone signs in here (handleLogin), so the reload never lands on a running app.
 */
let _updateDoneTimer = null;
function reloadWhenUpdateDone() {
  _updateDoneTimer = setInterval(async () => {
    try {
      const { loggedIn, updating } = await authService.fetchMigrationStatus();
      if (updating || !_updateDoneTimer) return;
      stopWaitingForUpdate();
      if (loggedIn) window.location.reload();
    } catch { /* server not reachable right now: next round */ }
  }, 30000);
}

function stopWaitingForUpdate() {
  clearInterval(_updateDoneTimer);
  _updateDoneTimer = null;
}

async function startApp() {
  logger.group('🚀 Starting App');

  DOM.loginContainer.style.display = 'none';
  DOM.app.style.display = 'flex';

  showLoading('Syncing Data', 'Downloading all database tables...');

  // Nothing from an earlier sign-in on this page stays: everything below is downloaded again.
  STATE.dataReady = false;
  resetDataSync();
  dataService.clear();

  // WebSocket-Verbindung aufbauen (Echtzeit-Sync + App-Update-Broadcast)
  const wsUser = authService.getUser();
  if (wsUser?.id) {
    wsService.connect(wsUser.id, authService.wsToken || '');
  }

  // Heartbeat-Loop (Presence + Session-Keep-Alive + Version-Check)
  startHeartbeat();

  // A table changed on the server (WebSocket notice or moved counter): src/core/data-sync.js
  // brings the cache up to date, and the open view is told that it may be showing older rows.
  startDataSync(() => STATE.user?.id ?? authService.getUser()?.id ?? null);
  if (!STATE._remoteUpdateListenerAdded) {
    STATE._remoteUpdateListenerAdded = true;
    eventBus.on(EVENTS.DATA_UPDATED, onRemoteDataUpdate);
    /* AppConfig: configService keeps its own copy of the values, and some of them are written
       by the server. It reads them again whenever the table was brought up to date. */
    eventBus.on(EVENTS.DATA_UPDATED, ({ table, source } = {}) => {
      if (table !== 'AppConfig' || !['ws', 'revision', 'own'].includes(source)) return;
      configService.load(true).catch(e => logger.warn('[sync] AppConfig could not be read again', e));
    });
  }

  /*
   * App update announced over the WebSocket: reload onto the new code, the same way the
   * heartbeat does. The session is kept, nobody has to sign in again. The server announces
   * the first changed file, so wait a moment for the rest of the deploy (remaining files,
   * migrations) before reloading. Registered once.
   */
  if (!STATE._appUpdateListenerAdded) {
    STATE._appUpdateListenerAdded = true;
    eventBus.on('app:updated', () => {
      logger.info('App update announced, reloading shortly');
      clearTimeout(STATE._appUpdateTimer);
      STATE._appUpdateTimer = setTimeout(() => {
        if (authService.isLoggedIn()) checkServerVersion();
      }, APP_UPDATE_RELOAD_DELAY_MS);
    });
  }

  try {
    const t0 = performance.now();
    logger.info('[Startup] dataService.init() …');
    await dataService.init();
    logger.info(`[Startup] init done ${Math.round(performance.now() - t0)}ms`);

    // Batch-Preload: ALLE Tabellen in EINEM Request (statt 35 einzelner GETs).
    // Fallback auf Einzel-Loads, falls preload.php nicht erreichbar ist.
    logger.info('[Startup] batch preload …');
    const total = Object.keys(dataService.shareLinks || {}).length;
    let notLoaded = await downloadTables();
    while (notLoaded.length) {
      if (await askToRetryDownload(notLoaded, total) === 'continue') break;
      showLoading('Syncing Data', 'Downloading all database tables...');
      notLoaded = await downloadTables();
    }
    STATE.dataReady = true;
    if (notLoaded.length) showStaleDataBar();

    logger.info('[Startup] configService.load() …');
    await configService.load();
    logger.info('[Startup] loadServiceTypes() …');
    await loadServiceTypes();
    logger.success(`[Startup] All preloaded in ${Math.round(performance.now() - t0)}ms`);
  } catch (error) {
    logger.error('Preload failed', error);
  }

  const user = authService.getUser();
  // ✉ nur mit eigenem Google-Konto oder erlaubtem Standardkonto (api/user-gmail.php, user_mail_sender())
  if (DOM.adminEmailBtn && user && authService.isAdmin() && authService.canSendEmail() && (user.gmail?.connected || user.gmail?.standard)) {
    DOM.adminEmailBtn.style.display = '';
    DOM.adminEmailBtn.addEventListener('click', async () => {
      const { showEmailModal } = await import('/modale/Email.js');
      const webhookUrl = configService.get('kantor_webhook', '');
      await showEmailModal({ subject: '', recipients: [], bodyText: '', webhookUrl, customData: { StatusHook: 'OnlyMail' } });
    });
  }

  // Rückkehr von „Connect Google“ (api/google-signin.php?action=connect)
  if (new URLSearchParams(location.search).get('gmail') === 'connected') {
    history.replaceState(null, '', location.pathname);
    import('/src/core/notifications.js').then(({ notify }) => notify.success(`Sending from ${user?.gmail?.email || 'your Google account'} is set up`));
  }

  initTabs();
  initAISidebar();
  initReminders();
  initHelpTab();
  hideLoading();

  logger.info('✅ App ready');
  logger.groupEnd();
}

async function init() {
  logger.group('⛪ Church App Initialization');

  const usernameInput = document.getElementById('username');
  if (usernameInput) {
    usernameInput.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      e.target.value = e.target.value.toLowerCase();
      e.target.setSelectionRange(pos, pos);
    });
  }

  if (DOM.loginForm) {
    DOM.loginForm.addEventListener('submit', handleLogin);
  }
  if (DOM.logoutBtn) {
    DOM.logoutBtn.addEventListener('click', handleLogout);
  }
  document.addEventListener('keydown', handleKeyboard);
  window.addEventListener('popstate', handleRouteChange);

  // A table that cannot be refreshed is reported, and the report goes away once it loads again
  eventBus.on(EVENTS.DATA_STALE, showStaleDataBar);
  eventBus.on(EVENTS.DATA_LOADED, hideStaleDataBarWhenFresh);

  // Listen for session expired events
  eventBus.on(EVENTS.AUTH_SESSION_EXPIRED, handleSessionExpired);

  // Whatever an older version saved in this browser goes now, before and without any sign-in
  dataService.init();

  // Prüfe bestehende Session
  const isLoggedIn = await authService.init();

  if (isLoggedIn) {
    if (followHelpReturn()) return;   // already signed in, on the way to the user manual
    STATE.user = authService.getUser();
    logger.info('Session active, starting app');
    await waitForMigrations();
    await startApp();
  } else {
    logger.info('No session, showing login');
    DOM.loginContainer.style.display = 'flex';
    DOM.app.style.display = 'none';
    // Signed in, but kept out while migrations are pending: say so, and leave it on screen.
    if (authService.updatingMessage && DOM.loginError) {
      DOM.loginError.textContent = authService.updatingMessage;
      DOM.loginError.style.display = 'block';
      reloadWhenUpdateDone();
    }
  }

  logger.groupEnd();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

export { loadTab, reloadCurrentTab, STATE };