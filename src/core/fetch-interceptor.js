/**
 * /src/core/fetch-interceptor.js
 *
 * Patcht window.fetch einmalig:
 *  - Hängt automatisch X-CSRF-Token-Header an alle POST/PUT/DELETE/PATCH
 *    auf same-origin /api/-Endpunkte (sofern noch keiner gesetzt ist)
 *  - Sendet Cookies (credentials) per Default
 *  - Bei 401 → emittet eventBus 'auth:session:expired'
 *  - Nach jedem ERFOLGREICHEN Write auf /api/db-proxy.php → schreibt das Ergebnis
 *    in den dataService-Cache (siehe syncCacheAfterWrite)
 *
 * Damit funktionieren ältere Module die noch keinen CSRF-Header senden,
 * ohne dass jeder Aufruf einzeln gepatcht werden muss.
 */

import { logger } from './logger.js';
import { eventBus } from './event-bus.js';

let installed = false;

// dataService wird lazy geladen — statischer Import würde einen Zyklus bauen
// (data-service → api-client → …) und den Interceptor beim App-Start blockieren.
let _dataService = null;
async function getDataService() {
  if (!_dataService) _dataService = (await import('./data-service.js')).dataService;
  return _dataService;
}

/**
 * Hält den dataService-Cache nach direkten db-proxy-Writes aktuell.
 *
 * Hintergrund: Viele Module schreiben mit rohem fetch auf /api/db-proxy.php und
 * fassen den zentralen Cache nicht an. Gelesen wird aber überall aus ihm — und
 * `load()` geht bei gefülltem Cache gar nicht erst ans Netz. Ein neuer Benutzer
 * fehlte dadurch z. B. in der Choir-Auswahlliste bis zum nächsten App-Start.
 *
 * Der WebSocket (`ws:data:changed`) macht dasselbe für ANDERE Clients, ist aber
 * ein Netzwerk-Roundtrip: für die eigene Änderung zu langsam und nur so verlässlich
 * wie die Verbindung. Hier passiert es lokal, synchron zum Response — wenn der
 * aufrufende Code nach `await fetch(...)` weiterläuft, ist der Cache bereits korrekt.
 *
 * Fehler werden geschluckt: Cache-Pflege darf einen Write nie scheitern lassen.
 */
function advance(ds, table, resp) {
  const revision = Number(resp.headers.get('X-Table-Revision') ?? NaN);
  if (Number.isInteger(revision)) ds.advanceRevision(table, revision);
}

async function syncCacheAfterWrite(url, method, resp) {
  try {
    if (!resp.ok) return;                       // nur bestätigte Writes
    const qs = url.slice(url.indexOf('?') + 1);
    const params = new URLSearchParams(qs);
    const table = params.get('table');
    if (!table) return;
    const id = params.get('id');

    const ds = await getDataService();
    if (!ds.hasTable?.(table)) return;          // Tabelle wird gar nicht gecacht

    const body = await resp.clone().json().catch(() => null);
    if (method === 'DELETE') {
      // Deleting a collection takes its pieces along: the server lists every id it removed
      const ids = Array.isArray(body?.deletedIds) && body.deletedIds.length ? body.deletedIds : (id ? [id] : []);
      for (const gone of ids) ds.removeLocalRecord(table, gone);
      advance(ds, table, resp);
      return;
    }

    // POST/PUT/PATCH: db-proxy liefert den geschriebenen Record zurück
    // (POST: data:[rec] + id, PUT: data:rec). Den übernehmen wir 1:1 — inklusive
    // Spalten-Defaults, die der Client gar nicht kennen kann (z. B. Aktiv=1).
    // Bulk-PUT (?bulk=1) liefert ALLE geschriebenen Records als Liste.
    const recs = body?.bulk && Array.isArray(body.data) ? body.data
      : [Array.isArray(body?.data) ? body.data[0] : body?.data];
    for (const rec of recs) if (rec && rec.id !== undefined) ds.upsertServerRecord(table, rec);

    /* X-Table-Revision: the table's counter after this write, sent only when the write changed
       nothing but the record(s) just taken over. Coming from the value directly below, the
       cache is then complete again and nothing has to be reloaded for this write. */
    advance(ds, table, resp);
  } catch (e) {
    logger.warn('[fetch-interceptor] cache sync after write failed', e);
  }
}

export function installFetchInterceptor(getCsrfToken) {
  if (installed) return;
  installed = true;

  const origFetch = window.fetch.bind(window);

  window.fetch = async function patchedFetch(input, init = {}) {
    let syncUrl = '';      // gesetzt, wenn dieser Call ein db-proxy-Write ist
    let syncMethod = '';
    try {
      const url = typeof input === 'string' ? input : (input?.url || '');
      const isSameOrigin = url.startsWith('/') || url.startsWith(window.location.origin);
      // /src/server/ (file_handler.php) validiert ebenfalls CSRF → mit abdecken
      const isApi = isSameOrigin && ['/api/', '/src/server/'].some(prefix =>
          url.startsWith(prefix) || url.includes(window.location.origin + prefix));
      const method = (init.method || (input?.method) || 'GET').toUpperCase();
      const isWrite = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method);

      if (isApi) {
        // credentials default: same-origin Cookies durchreichen
        if (!init.credentials) init.credentials = 'same-origin';

        if (isWrite) {
          // Header normalisieren auf einfaches Objekt
          const headers = new Headers(init.headers || {});
          // Auch leere/fehlende Token überschreiben — manche Module setzen
          // den Header schon mit '' (leerer String) → würde sonst nie gefüllt.
          const existing = headers.get('X-CSRF-Token');
          if (!existing) {
            const token = (typeof getCsrfToken === 'function') ? getCsrfToken() : '';
            if (token) headers.set('X-CSRF-Token', token);
          }
          init.headers = headers;

          if (url.includes('/api/db-proxy.php')) {
            syncUrl = url;
            syncMethod = method;
          }
        }
      }
    } catch (e) {
      // Sicherheits-Net: bei Fehler im Interceptor lass den Original-Call laufen
      logger.warn('[fetch-interceptor] failed to patch request', e);
    }

    const resp = await origFetch(input, init);

    // Session-Expiry global signalisieren
    if (resp.status === 401) {
      try {
        const cloned = resp.clone();
        const data = await cloned.json().catch(() => null);
        if (data && (data.code === 'AUTH_REQUIRED' || data.code === 'SESSION_EXPIRED')) {
          eventBus.emit('auth:session:expired');
        }
      } catch {}
    }

    // Bewusst awaited: der Aufrufer soll nach seinem `await fetch(...)` einen
    // bereits korrekten Cache vorfinden, sonst rendert er noch den alten Stand.
    if (syncUrl) await syncCacheAfterWrite(syncUrl, syncMethod, resp);

    return resp;
  };

  logger.info('[fetch-interceptor] installiert (CSRF-Auto-Header für /api/*-Writes)');
}
