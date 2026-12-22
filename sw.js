/**
 * Service Worker — Cache-First für statische Assets, Network-First für /api/.
 *
 * Wird beim Install installiert, beim Activate werden alte Caches gelöscht.
 * Cache-Name enthält die App-Version → bei Code-Update wird alter Cache verworfen.
 */

// Version aus der Registrierungs-URL (/sw.js?v=APP_VERSION) — ändert sich bei jedem
// Deploy, damit der Cache-Name rotiert und der activate-Handler alte Caches wirklich verwirft.
const CACHE_VERSION = new URL(self.location).searchParams.get('v') || 'v1';
const CACHE_NAME = `church-${CACHE_VERSION}`;

const PRECACHE = [
  '/',
  '/index.php',
  '/manifest.php',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(PRECACHE).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k.startsWith('church-') && k !== CACHE_NAME).map(k => caches.delete(k))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // /api/ und /church-ws/: niemals cachen — immer Network
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/church-ws/')) {
    return; // Default browser fetch
  }

  /* The user manual (/help/) is never cached either: its pages depend on who reads them, and
     its texts change without a new app version (help/ is not part of version.php on purpose,
     so a wording fix does not reload every open browser). */
  if (url.pathname === '/help' || url.pathname.startsWith('/help/')) {
    return;
  }

  /* Pages that carry a secret in their address (practice link, wedding edit link, password reset,
     timesheet link) are never cached: the address would stay in Cache Storage after sign-out. */
  if (url.pathname.startsWith('/practice') || url.pathname.startsWith('/wedding')
      || url.pathname === '/reset-password.php') {
    return;
  }

  // Statische Assets: Cache-First
  if (/\.(js|css|svg|png|jpg|jpeg|woff2?|ttf|webp)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(cached => cached || fetch(req).then(resp => {
        if (resp.ok) {
          const respClone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, respClone));
        }
        return resp;
      }).catch(() => cached))
    );
    return;
  }

  // HTML: Network-First mit Cache-Fallback
  if (req.headers.get('Accept')?.includes('text/html')) {
    event.respondWith(
      fetch(req).then(resp => {
        if (resp.ok) {
          const respClone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, respClone));
        }
        return resp;
      }).catch(() => caches.match(req))
    );
  }
});

// Vom Hauptthread gerufen wenn App-Update erkannt wurde
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'CLEAR_CACHE') {
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))));
  }
});
