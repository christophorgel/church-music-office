/**
 * /mobile/app.js — Standalone entry point for the church mobile app
 *
 * Choir-member focused. JEDER bleibt auf der Mobile-Variante (auch Admins) —
 * Desktop ist weiterhin direkt über / erreichbar.
 *
 * Flow:
 *  1. Check session (/api/session.php)
 *  2. Logged in → preload tables → render dashboard
 *  3. Otherwise: show login screen
 */

import { followHelpReturn, helpReturnParam } from '/src/core/help-return.js';
import { MODULES, SHEETS } from '/mobile/tabs.js';

// ─── CSRF ────────────────────────────────────────────────────
const CSRF_KEY = 'church_csrf_token';

function getCsrf() {
  return sessionStorage.getItem(CSRF_KEY) || '';
}
function setCsrf(token) {
  if (token) sessionStorage.setItem(CSRF_KEY, token);
  else sessionStorage.removeItem(CSRF_KEY);
}

/** Patches fetch() so all writing requests carry X-CSRF-Token */
(function patchFetch() {
  const orig = window.fetch;
  window.fetch = function (input, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
      return orig.call(this, input, init);
    }
    const url = typeof input === 'string' ? input : (input?.url || '');
    if (url.startsWith('http') && !url.startsWith(location.origin)) {
      return orig.call(this, input, init);
    }
    const token = getCsrf();
    if (!token) return orig.call(this, input, init);
    const headers = new Headers(init.headers || {});
    headers.set('X-CSRF-Token', token);
    return orig.call(this, input, { ...init, headers });
  };
})();

// ─── API endpoints ───────────────────────────────────────────
const DB  = '/api/db-proxy.php';
const SES = '/api/session.php';
const LGN = '/api/login.php';
const LGO = '/api/logout.php';

// ─── In-memory cache for preloaded tables ────────────────────
const CACHE = {};
const CACHE_TTL_MS = 3 * 60 * 1000;

// church-db-proxy liefert Records verschachtelt: { id, fields: {...} }.
// Die Module erwarten flache Felder + einen <Tabelle>ID-Schlüssel → hier normalisieren.
const ID_ALIAS = {
  Dienste: 'DiensteID',
  Absences: 'AbsencesID',
  Benutzer: 'BenutzerID',
};
function flattenRecord(rec, table) {
  if (!rec || typeof rec !== 'object') return rec;
  const out = (rec.fields && typeof rec.fields === 'object') ? { id: rec.id, ...rec.fields } : { ...rec };
  const alias = ID_ALIAS[table];
  if (alias && out[alias] == null && out.id != null) out[alias] = out.id;
  return out;
}

export async function cachedTable(table) {
  const now = Date.now();
  if (CACHE[table] && (now - CACHE[table].ts) < CACHE_TTL_MS) {
    return CACHE[table].data;
  }
  const res = await fetch(`${DB}?table=${encodeURIComponent(table)}`);
  if (!res.ok) return [];
  const json = await res.json();
  const raw = Array.isArray(json.data) ? json.data : (Array.isArray(json) ? json : []);
  const data = raw.map(r => flattenRecord(r, table));
  CACHE[table] = { data, ts: now };
  return data;
}

export function invalidateCache(table) {
  delete CACHE[table];
}

/** Preload the tables choir members need (Profil kommt separat über /api/me.php) */
async function preloadTables() {
  const tables = ['Dienste', 'Absences', 'ChoirMembers', 'ServiceChoirs'];
  await Promise.allSettled(tables.map(t => cachedTable(t)));
}

// ─── State ───────────────────────────────────────────────────
let currentUser = null;
let currentModule = null;
let appConfig = {};


// ─── Version check ───────────────────────────────────────────
let appVersion = localStorage.getItem('church_mobile_app_version') || '';

async function checkServerVersion() {
  try {
    const resp = await fetch('/api/version.php', { cache: 'no-store' });
    const data = await resp.json();
    if (!data.version) return false;

    if (appVersion && data.version !== appVersion) {
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage('clearCache');
      }
      const regs = await navigator.serviceWorker?.getRegistrations() || [];
      await Promise.all(regs.map(r => r.unregister()));
      const keys = await caches?.keys() || [];
      await Promise.all(keys.map(k => caches.delete(k)));
      localStorage.setItem('church_mobile_app_version', data.version);
      location.replace(location.pathname + '?_r=' + Date.now() + helpReturnParam());
      return true;
    }

    localStorage.setItem('church_mobile_app_version', data.version);
    appVersion = data.version;
  } catch {}
  return false;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentUser) {
    checkServerVersion();
  }
});

// ─── INIT ────────────────────────────────────────────────────
async function init() {
  if (await checkServerVersion()) return;

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/mobile/sw.js').catch(() => {});
  }

  const fallback = setTimeout(() => showLogin(), 8000);

  try {
    const res = await fetch(SES);
    clearTimeout(fallback);

    if (res.ok) {
      const data = await res.json();
      const notice = migrationNotice(data);
      if (notice) { showLogin(); showLoginNotice(notice); return; }
      if (data?.loggedIn) {
        if (followHelpReturn()) return;   // already signed in, on the way to the user manual
        currentUser = data.user;
        setCsrf(data.csrfToken);
        appConfig = {
          churchName: data.churchName || document.title,
          version: data.version || ''
        };

        await preloadTables();
        await loadAppConfig();
        await getMyProfile();

        buildTabBar();
        showApp();
        await navigate(startModule());
        return;
      }
    }
  } catch { clearTimeout(fallback); }

  showLogin();
}

// ─── AUTH ────────────────────────────────────────────────────
async function sha256(text) {
  const enc = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function loginUser(username, password) {
  const legacyHash = await sha256(password);
  const res = await fetch(LGN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: username.trim().toLowerCase(),
      password,
      legacyHash
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || data.message || 'Sign-in failed');
  }
  const notice = migrationNotice(data);
  if (notice) throw new Error(notice);
  return data;
}

/**
 * Database migrations are pending (api/migration-status.php). The desktop app shows an admin
 * which ones. Here nobody gets in until they have run. '' = nothing pending.
 */
function migrationNotice(data) {
  if (data?.updating) return data.message || 'The app is being updated.';
  if (data?.pendingMigrations?.length) {
    return data.migrationsUntracked
      ? 'Database update required. This database has no migration history yet: on the server, run php scripts/migrate.php --baseline if its schema is already current, or php scripts/migrate.php if it is behind (see migrations/README.md). Then sign in again.'
      : 'Database update required. Run the migrations on the server (php scripts/migrate.php), then sign in again.';
  }
  return '';
}

function showLoginNotice(msg) {
  const errDiv = document.getElementById('m-login-error');
  if (!errDiv) return;
  errDiv.textContent = msg;
  errDiv.classList.remove('m-hidden');
}

async function logoutUser() {
  try { await fetch(LGO, { method: 'POST' }); } catch {}
  setCsrf(null);
  try {
    const keys = await caches?.keys() || [];
    await Promise.all(keys.map(k => caches.delete(k)));
    const regs = await navigator.serviceWorker?.getRegistrations() || [];
    await Promise.all(regs.map(r => r.unregister()));
  } catch {}
  Object.keys(CACHE).forEach(k => delete CACHE[k]);
  location.reload();
}

// ─── PERMISSIONS ─────────────────────────────────────────────
function isAdminUser(user) {
  if (!user) return false;
  const perms = user.permissions || {};
  return perms.Admin === true || perms.Admin === 'true' || perms.Admin === 1;
}

function hasPerm(field) {
  if (!currentUser) return false;
  const perms = currentUser.permissions || {};
  const v = perms[field];
  return !!(v === true || v === 'true' || v === 1 || v === '1');
}

/** Eigener Benutzer-Datensatz (Kantor/Section-Leader-Flags, id, Name …). */
let cachedProfile = null;
async function getMyProfile() {
  if (cachedProfile) return cachedProfile;
  // Self-Endpoint — liest die eigene Zeile per Session-ID (keine ACL-Abhängigkeit)
  try {
    const res = await fetch('/api/me.php', { credentials: 'same-origin' });
    if (res.ok) {
      const u = await res.json();
      if (u && (u.id || u.BenutzerID)) cachedProfile = u;
    }
  } catch { /* Fallback unten */ }
  // Fallback: Minimal-Profil aus der Session, falls me.php nicht erreichbar
  if (!cachedProfile && currentUser) {
    cachedProfile = {
      id: currentUser.id,
      BenutzerID: currentUser.id,
      Vorname: currentUser.vorname,
      Nachname: currentUser.nachname,
      Email: currentUser.email,
    };
  }
  return cachedProfile;
}

function isKantor(profile) {
  if (!profile) return false;
  const v = profile.Kantor;
  return v === true || v === 'true' || v === 1 || v === '1';
}

function isModuleEnabled(mod) {
  if (!MODULES.some(m => m.key === mod.key)) return false;
  if (mod.needs === 'practice') return (cachedProfile?.PracticeChoirs || []).length > 0;
  return !mod.perm || isAdminUser(currentUser) || hasPerm(mod.perm);
}

/** Start-Reiter: ?tab=timesheet (z. B. Link aus der Timesheet-Mail über index.php), sonst Dashboard. */
function startModule() {
  const want = new URLSearchParams(location.search).get('tab') || '';
  const mod = MODULES.find(m => m.key === want);
  return mod && isModuleEnabled(mod) ? mod.key : 'dashboard';
}

// ─── App config (date-range etc., loaded from AppConfig key/value table) ──
async function loadAppConfig() {
  try {
    const rows = await cachedTable('AppConfig');
    const map = {};
    (rows || []).forEach(r => {
      const key = r.Key || r.key;
      const val = r.Value ?? r.value ?? '';
      if (key) map[key] = val;
    });
    appConfig.availabilityStart = map.availability_start || '';
    appConfig.availabilityEnd   = map.availability_end   || '';
  } catch {
    // Fall through with defaults — empty range = show all upcoming
  }
}

export function getAppConfig() { return appConfig; }
// ─── Bottom tab bar ──────────────────────────────────────────
function buildTabBar() {
  const bar = document.getElementById('m-tabbar');
  if (!bar) return;
  bar.innerHTML = '';
  MODULES.filter(isModuleEnabled).forEach(mod => {
    const btn = document.createElement('button');
    btn.className = 'm-tab';
    btn.dataset.module = mod.key;
    btn.innerHTML = `<span class="m-tab-ico">${mod.icon}</span><span class="m-tab-label">${esc(mod.label)}</span>`;
    btn.addEventListener('click', () => navigate(mod.key));
    bar.appendChild(btn);
  });
}

/** Address of the manual page for a tab or sheet of this app (help/index.php finds the page). */
function helpLink(moduleName) {
  return '/help/?screen=' + encodeURIComponent('mobile:' + moduleName);
}

// ─── Navigation ──────────────────────────────────────────────
export async function navigate(moduleName) {
  const moduleDef = MODULES.find(m => m.key === moduleName);
  if (!moduleDef || !isModuleEnabled(moduleDef)) return;

  const content = document.getElementById('m-content');
  content.innerHTML = '<div class="m-center"><div class="m-spinner-sm"></div></div>';
  content.scrollTop = 0;

  document.querySelectorAll('.m-tab[data-module]').forEach(btn =>
    btn.classList.toggle('active', btn.dataset.module === moduleName)
  );

  document.getElementById('m-header-title').textContent =
    `${moduleDef.icon} ${moduleDef.label}`;

  currentModule = moduleName;
  // The "?" in the header leads to the manual page for the tab on screen.
  document.getElementById('m-help-btn')?.setAttribute('href', helpLink(moduleName));

  try {
    const mod = await import(`/mobile/modules/${moduleName}.js`);
    await mod.render(content, { user: currentUser, profile: cachedProfile });
  } catch (e) {
    content.innerHTML =
      `<div class="m-error">Failed to load module:<br>${esc(e.message)}</div>`;
  }
}

// ─── Full-screen sheet (z.B. Abwesenheit aus dem Dashboard) ───────────────────
export async function openSheet(moduleName, title) {
  document.getElementById('m-sheet')?.remove();
  const sheet = document.createElement('div');
  sheet.id = 'm-sheet';
  sheet.className = 'm-sheet';
  sheet.innerHTML = `
    <div class="m-sheet-head">
      <button class="m-sheet-close" aria-label="Close">‹</button>
      <span class="m-sheet-title">${esc(title || '')}</span>
      ${SHEETS.some(s => s.key === moduleName) ? `<a class="m-sheet-help" href="${esc(helpLink(moduleName))}" aria-label="Help">?</a>` : ''}
    </div>
    <div class="m-sheet-body" id="m-sheet-body"><div class="m-center"><div class="m-spinner-sm"></div></div></div>`;
  document.body.appendChild(sheet);
  const close = () => sheet.remove();
  sheet.querySelector('.m-sheet-close').addEventListener('click', close);
  try {
    const mod = await import(`/mobile/modules/${moduleName}.js`);
    await mod.render(sheet.querySelector('#m-sheet-body'), { user: currentUser, profile: cachedProfile });
  } catch (e) {
    sheet.querySelector('#m-sheet-body').innerHTML = `<div class="m-error">${esc(e.message)}</div>`;
  }
}

// ─── UI helpers ──────────────────────────────────────────────
function showLogin() {
  document.getElementById('m-loading').classList.add('m-hidden');
  document.getElementById('m-app').classList.add('m-hidden');
  document.getElementById('m-login').classList.remove('m-hidden');
  setTimeout(() => document.getElementById('m-username')?.focus(), 80);
}

function showApp() {
  document.getElementById('m-loading').classList.add('m-hidden');
  document.getElementById('m-login').classList.add('m-hidden');
  document.getElementById('m-app').classList.remove('m-hidden');
}

export function showToast(msg, type = 'info') {
  const color = { info: '#1e40af', warn: '#d97706', error: '#dc2626', ok: '#059669' }[type] || '#1e40af';
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = `position:fixed;bottom:calc(var(--safe-bot)+24px);left:50%;
    transform:translateX(-50%);padding:10px 18px;border-radius:10px;background:${color};
    color:white;font-size:.88rem;font-weight:500;z-index:300;box-shadow:0 4px 14px rgba(0,0,0,.2);
    white-space:nowrap;animation:m-fade-in .15s ease;max-width:90vw;`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

export function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ─── Reason prompt (for absence requests) ────────────────────
export function promptReason(title = 'Request Absence', subtitle = 'Please provide a reason:') {
  return new Promise(resolve => {
    const existing = document.getElementById('m-reason-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'm-reason-overlay';
    overlay.className = 'm-reason-overlay';
    overlay.innerHTML = `
      <div class="m-reason-box">
        <h3>${esc(title)}</h3>
        <p>${esc(subtitle)}</p>
        <input type="text" class="m-reason-input" id="m-reason-input"
               placeholder="e.g. Family event, vacation, illness..." maxlength="200" autofocus>
        <div class="m-reason-actions">
          <button class="m-btn m-btn-secondary" id="m-reason-cancel">Cancel</button>
          <button class="m-btn m-btn-primary" id="m-reason-submit">Request</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const input = overlay.querySelector('#m-reason-input');
    const submit = overlay.querySelector('#m-reason-submit');
    const cancel = overlay.querySelector('#m-reason-cancel');

    const close = (val) => { overlay.remove(); resolve(val); };

    submit.addEventListener('click', () => {
      const val = input.value.trim();
      if (!val) { input.style.borderColor = '#dc2626'; input.focus(); return; }
      close(val);
    });
    cancel.addEventListener('click', () => close(null));
    overlay.addEventListener('click', e => { if (e.target === overlay) close(null); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        const val = input.value.trim();
        if (val) close(val);
      } else if (e.key === 'Escape') close(null);
    });
    setTimeout(() => input.focus(), 50);
  });
}

// ─── EVENTS ──────────────────────────────────────────────────
// Passwort vergessen: Link unter dem Anmelde-Button blendet das zweite Formular derselben Karte ein.
// Endpunkt wie am Desktop (/api/app-password-reset.php); source=mobile → der Link in der Mail führt zurück zu /mobile/.
(function initForgotPassword() {
  const loginForm  = document.getElementById('m-login-form');
  const forgotForm = document.getElementById('m-forgot-form');
  const link       = document.getElementById('m-forgot-link');
  const back       = document.getElementById('m-forgot-back');
  const input      = document.getElementById('m-forgot-identifier');
  const btn        = document.getElementById('m-forgot-btn');
  const msg        = document.getElementById('m-forgot-msg');
  if (!loginForm || !forgotForm || !link || !back || !input || !btn || !msg) return;

  const showMsg = (text, ok = false) => {
    msg.textContent = text;
    msg.classList.toggle('is-success', ok);
    msg.classList.remove('m-hidden');
  };

  link.addEventListener('click', e => {
    e.preventDefault();
    input.value = document.getElementById('m-username')?.value.trim() || '';
    input.disabled = false;
    btn.disabled = false;
    btn.textContent = 'Send Reset Link';
    msg.classList.add('m-hidden');
    loginForm.classList.add('m-hidden');
    forgotForm.classList.remove('m-hidden');
    setTimeout(() => input.focus(), 80);
  });

  const backToLogin = () => {
    forgotForm.classList.add('m-hidden');
    loginForm.classList.remove('m-hidden');
    setTimeout(() => document.getElementById('m-username')?.focus(), 80);
  };
  back.addEventListener('click', e => { e.preventDefault(); backToLogin(); });

  forgotForm.addEventListener('submit', async e => {
    e.preventDefault();
    const identifier = input.value.trim();
    if (!identifier) { showMsg('Please enter your email.'); input.focus(); return; }

    btn.disabled = true;
    btn.textContent = 'Sending…';
    msg.classList.add('m-hidden');
    try {
      const res  = await fetch('/api/app-password-reset.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, source: 'mobile' })
      });
      const data = await res.json();
      if (data.success) {
        showMsg('✅ ' + (data.message || 'If an account exists, you will receive an email shortly.'), true);
        input.disabled = true;
        btn.textContent = 'Email Sent!';
        setTimeout(backToLogin, 4000);
      } else {
        showMsg(data.error || 'An error occurred. Please try again.');
        btn.disabled = false;
        btn.textContent = 'Send Reset Link';
      }
    } catch (err) {
      console.error('Password reset request error:', err);
      showMsg('Connection error. Please try again.');
      btn.disabled = false;
      btn.textContent = 'Send Reset Link';
    }
  });
})();

document.getElementById('m-login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = document.getElementById('m-login-btn');
  const errDiv = document.getElementById('m-login-error');
  const user = document.getElementById('m-username').value.trim();
  const pass = document.getElementById('m-password').value;

  btn.disabled = true;
  btn.textContent = '…';
  errDiv.classList.add('m-hidden');

  try {
    const data = await loginUser(user, pass);

    currentUser = data.user;
    setCsrf(data.csrfToken);
    appConfig = {
      churchName: data.churchName || document.title,
      version: data.version || ''
    };

    Object.keys(CACHE).forEach(k => delete CACHE[k]);
    try {
      const keys = await caches?.keys() || [];
      await Promise.all(keys.map(k => caches.delete(k)));
    } catch {}

    if (await checkServerVersion()) return;

    // Signed in on the way to the user manual (/mobile/?next=/help/…): go on to that page.
    if (followHelpReturn()) return;

    await preloadTables();
    await loadAppConfig();
    await getMyProfile();

    buildTabBar();
    showApp();
    await navigate(startModule());
  } catch (err) {
    errDiv.textContent = err.message;
    errDiv.classList.remove('m-hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

document.getElementById('m-logout-btn').addEventListener('click', () => {
  if (confirm('Sign out?')) logoutUser();
});

// ─── START ───────────────────────────────────────────────────
init();
