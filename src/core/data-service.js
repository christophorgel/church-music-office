/**
 * /src/core/data-service.js
 * Zentraler Service für Ninox-Daten
 * * Features:
 * 1. Lädt Daten über Share-URLs
 * 2. Cacht Daten im RAM. There is no saved copy in the browser: every start downloads
 *    the tables again, so what is shown never comes from an earlier session.
 * 3. Bietet 'updateLocalRecord' für sofortige UI-Updates
 * 4. Automatische ID-Erkennung basierend auf Tabellenname (z.B. Dienste -> DiensteID)
 */

import { logger } from './logger.js';
import { eventBus, EVENTS } from './event-bus.js';
import { IdbStorage } from './idb-storage.js';
import { apiFetch, ApiError } from './api-client.js';
import { fetchJsonWhileAlive } from './fetch-alive.js';

const CACHE_PREFIX = 'church_data_';

// Lazy import to avoid circular dependency with auth-service
let _authService = null;
async function getAuthService() {
    if (!_authService) {
        const module = await import('./auth-service.js');
        _authService = module.authService;
    }
    return _authService;
}

// Sync version - gets token if authService is already loaded
function getCsrfTokenSync() {
    try {
        // Check if authService is available globally via the already-loaded module
        if (_authService) {
            return _authService.getCsrfToken() || '';
        }
        return '';
    } catch {
        return '';
    }
}

class DataService {
  constructor() {
    this.shareLinks = {};
    this.cache = new Map();   // RAM Cache
    this.loading = new Map(); // table → laufendes Lade-Promise (verhindert doppelte Requests)
    this._initialized = false;
  }

  // table → one reload queued behind the request already under way (see load())
  #followUp = new Map();
  // Tables whose last download failed. Their rows, if any, are from an earlier load.
  #failed = new Set();
  // Counts clear() calls, so a download answered after a clear() is thrown away.
  #epoch = 0;
  /*
   * table (lower case) → the server's counter value (api/table-revisions.php) that the rows in
   * the cache stand for. Set by the download of the table and moved on by own writes
   * (advanceRevision). A different value on the server means: someone changed the table.
   */
  #revisions = new Map();
  // Tables read since resetReadLog(): what the open view may be showing (see wasRead())
  #readLog = new Set();

  /**
   * Removes the copy of the database that earlier versions kept in the browser (IndexedDB
   * `church_cache`, before that localStorage). It is not read anymore: when a download failed,
   * that copy was shown instead, without any sign that it was old.
   * Runs when the page loads, signed in or not, and again on every full clear() (sign-out,
   * expired session), because the delete does not go through while another tab that still
   * runs an older version has the database open.
   */
  async init() {
    if (this._initialized) return;
    this._initialized = true;
    await this.#removeSavedCopy();
  }

  async #removeSavedCopy() {
    try {
      Object.keys(localStorage).forEach(key => {
        if (key.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
      });
    } catch {}
    try { await IdbStorage.destroy(); } catch {}
  }

  // ============================================================
  // KONFIGURATION
  // ============================================================

  setShareLinks(links) {
    // Migration: Ignoriere die alten Ninox-Share-URLs aus dem Login-Response
    // und mappe alle bekannten Tabellen auf den db-proxy. Dadurch laufen
    // dieselben Module gegen MariaDB (gleiche API-Signatur, Format wird
    // beim Load in das alte flache Format konvertiert).
    this.shareLinks = {};
    Object.keys(links || {}).forEach(table => {
      this.shareLinks[table] = `/api/db-proxy.php?table=${encodeURIComponent(table)}`;
    });
    logger.info(`DataService: ${Object.keys(this.shareLinks).length} tables mapped to db-proxy`);
  }

  hasTable(table) { return !!this.shareLinks[table]; }

  getAvailableTables() { return Object.keys(this.shareLinks); }

  /**
   * Konvertiert das Ninox-API-Format ({id, fields: {...}}) in das alte
   * flache Format das die Module erwarten ({TableNameID, ...fields}).
   *
   * Historisch hatten nicht alle Ninox-Tabellen den {Tablename}ID-Alias —
   * FileTypes hieß z.B. `TypeID`. Diese Sonderfälle werden zusätzlich gesetzt,
   * damit Legacy-Consumer (FileUploader, PdfAnnotator, ModalBehaviors) weiter
   * funktionieren.
   */
  #ninoxToFlat(table, records) {
    if (!Array.isArray(records)) return [];
    const idField = `${table}ID`;
    const legacyAlias = DataService.#PK_LEGACY_ALIAS[table]; // z.B. 'TypeID' für FileTypes
    return records.map(r => {
      // Schon flach? (Backwards-Compat)
      if (r && r.fields === undefined && (r[idField] !== undefined || r.id !== undefined)) {
        if (legacyAlias && r[legacyAlias] === undefined && r.id !== undefined) {
          r[legacyAlias] = r.id;
        }
        return r;
      }
      const fields = (r && r.fields) ? r.fields : {};
      const flat = {
        [idField]: r.id,
        id: r.id,
        sequence: r.sequence,   // Sortierfeld (Ninox) — sonst nicht im flachen Format verfügbar
        ...fields,
        _meta: {
          createdAt: r.createdAt,
          createdBy: r.createdBy,
          modifiedAt: r.modifiedAt,
          modifiedBy: r.modifiedBy,
        },
      };
      if (legacyAlias && flat[legacyAlias] === undefined) flat[legacyAlias] = r.id;
      return flat;
    });
  }

  static #PK_LEGACY_ALIAS = {
    FileTypes: 'TypeID',
  };

  // ============================================================
  // LADEN (LOAD)
  // ============================================================

  /**
   * Lädt Daten: RAM → Netzwerk.
   *
   * A failed download is tried once more. If it still fails, the rows from the last successful
   * load of this session are returned (none at startup), the table counts as not loaded
   * (isLoaded()) and DATA_STALE is emitted, so the app can say so instead of showing old rows
   * as current.
   */
  async load(table, forceRefresh = false) {
    this.#readLog.add(table);
    return this.#load(table, forceRefresh);
  }

  /**
   * Downloads `table` again because it changed on the server (data-sync.js). Same as
   * load(table, true), but not counted as the open view reading the table.
   */
  refresh(table) {
    return this.#load(table, true);
  }

  async #load(table, forceRefresh) {
    // 1. RAM Check
    if (!forceRefresh && this.cache.has(table)) {
      return this.cache.get(table);
    }

    // 2. Netzwerk Request
    const shareUrl = this.shareLinks[table];
    if (!shareUrl) {
      logger.warn(`DataService: No share link for "${table}"`);
      return [];
    }

    if (this.loading.has(table)) {
      // Laufenden Request teilen statt zu pollen
      if (!forceRefresh) return this.loading.get(table);
      /*
       * A forced reload wants the rows as they are now, and the request under way may have
       * been answered before the change that caused it. Load once more when it is done;
       * everyone who asks in the meantime shares that one follow-up.
       */
      if (!this.#followUp.has(table)) {
        this.#followUp.set(table, this.loading.get(table).then(() => {
          this.#followUp.delete(table);
          return this.#load(table, true);
        }));
      }
      return this.#followUp.get(table);
    }

    const epoch = this.#epoch;
    const promise = (async () => {
      try {
        logger.info(`DataService: Fetching "${table}"...`);
        const fetched = await this.#fetchTable(shareUrl);
        if (epoch !== this.#epoch) return [];   // cleared meanwhile (sign-out, next user)

        // null = this user has no access to the table (or it does not exist): nothing to show
        const records = this.#ninoxToFlat(table, fetched?.rows || []);
        this.#saveToCache(table, records);
        this.#failed.delete(table);
        this.#setRevision(table, fetched?.revision ?? null);

        eventBus.emit(EVENTS.DATA_LOADED, { table, count: records.length });
        return records;
      } catch (error) {
        if (epoch !== this.#epoch) return [];
        logger.error(`DataService: Failed to load "${table}"`, error);
        this.#failed.add(table);
        eventBus.emit(EVENTS.DATA_STALE, { table });
        return this.cache.get(table) || [];
      } finally {
        if (this.loading.get(table) === promise) this.loading.delete(table);
      }
    })();
    this.loading.set(table, promise);
    return promise;
  }

  /**
   * One table from db-proxy, with a second attempt after a network error or a 5xx/429.
   * Returns null for 403/404 (no access, no such table), where trying again changes nothing,
   * otherwise { rows, revision }: revision is the table's counter from X-Table-Revision, which
   * the server reads before the rows (null when it sends none).
   */
  async #fetchTable(url) {
    for (let attempt = 0; ; attempt++) {
      try {
        // Same-origin Cookies sind für /api/* Pflicht
        // Gives up when the server goes quiet (src/core/fetch-alive.js), which counts as a failed attempt
        const { response, data } = await fetchJsonWhileAlive(url, { credentials: 'same-origin' });
        if (response.status === 403 || response.status === 404) return null;
        if (!response.ok) {
          const err = new Error(`HTTP ${response.status}`);
          err.final = response.status === 401;   // signed out: the second attempt fails the same way
          throw err;
        }
        const header = response.headers?.get?.('X-Table-Revision');
        const revision = header === null || header === undefined || header === '' ? null : Number(header);
        return { rows: Array.isArray(data) ? data : [], revision: Number.isInteger(revision) ? revision : null };
      } catch (error) {
        if (attempt >= 1 || error.final) throw error;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    }
  }

  /** true once the table has been downloaded in this session and its last download succeeded. */
  isLoaded(table) {
    return this.cache.has(table) && !this.#failed.has(table);
  }

  /** Counter value the cached rows of `table` stand for, null when not known. */
  revisionOf(table) {
    return this.#revisions.get(table.toLowerCase()) ?? null;
  }

  #setRevision(table, revision) {
    if (revision === null) this.#revisions.delete(table.toLowerCase());
    else this.#revisions.set(table.toLowerCase(), revision);
  }

  /**
   * Moves `table` on to counter value `to` after its change has been taken into the cache: an
   * own write (the server returns the value it produced) or single records fetched after a
   * notice. Only from the value directly below (`from`, by default to - 1): a larger step
   * means there are changes in between that the cache does not have.
   */
  advanceRevision(table, to, from = to - 1) {
    if (!Number.isInteger(to) || this.revisionOf(table) !== from) return false;
    this.#setRevision(table, to);
    return true;
  }

  /**
   * Loaded tables whose counter on the server (`serverRevisions`: lower-case table → value, a
   * table without writes is missing) is not the one the cache stands for.
   */
  outdatedTables(serverRevisions) {
    const out = [];
    for (const table of this.cache.keys()) {
      const mine = this.revisionOf(table);
      if (mine === null) continue;
      const revision = serverRevisions[table.toLowerCase()] ?? 0;
      if (revision !== mine) out.push({ table, revision });   // also lower: a restored database
    }
    return out;
  }

  /** Starts a new list of tables that have been read (a tab is being opened). */
  resetReadLog() {
    this.#readLog.clear();
  }

  /** true when `table` was read since resetReadLog(): the open view may be showing its rows. */
  wasRead(table) {
    return this.#readLog.has(table);
  }

  /** Tables whose last download failed. */
  failedTables() {
    return [...this.#failed];
  }

  /**
   * Tables the server leaves out for this user (preload's `skipped`): kept as empty, so a
   * later load() does not ask for them and get a 403.
   */
  markUnavailable(tables) {
    for (const table of tables || []) {
      if (!this.cache.has(table)) this.cache.set(table, []);
    }
  }

  /**
   * Lade mehrere Tabellen parallel
   */
  async loadMultiple(tables) {
    const results = {};
    const promises = tables.map(async (table) => {
      results[table] = await this.load(table);
    });
    await Promise.all(promises);
    return results;
  }

  async loadAll() {
    return this.loadMultiple(Object.keys(this.shareLinks));
  }

  // ============================================================
  // UPDATE (Die zentrale Logik)
  // ============================================================

  /**
   * Aktualisiert einen Datensatz lokal (RAM + Storage).
   * Sollte aufgerufen werden, sobald der User etwas ändert.
   * * @param {string} table - Name der Tabelle (z.B. "Dienste")
   * @param {string|number} id - Die ID des Datensatzes
   * @param {object} updates - Die geänderten Felder
   */
  updateLocalRecord(table, id, updates) {
    const records = this.#rows(table);
    
    if (!records) {
      logger.warn(`DataService: Update failed, table "${table}" not loaded.`);
      return false;
    }

    // KONVENTION: ID Feld heißt immer "Tabellenname" + "ID"
    // Beispiel: Tabelle "Dienste" -> Feld "DiensteID"
    const dynamicIdField = `${table}ID`;

    // Wir suchen den Datensatz. '==' nutzen für String/Number Vergleich
    const index = records.findIndex(r => 
      r[dynamicIdField] == id ||  // Priorität 1: Deine Konvention (DiensteID)
      r.id == id ||               // Priorität 2: Standard Ninox 'id'
      r._id == id                 // Priorität 3: Interne ID
    );

    if (index === -1) {
      logger.warn(`DataService: Record ${id} not found in "${table}". Expected ID field: "${dynamicIdField}"`);
      // Debugging: Zeige Keys des ersten Eintrags, falls vorhanden
      if(records.length > 0) {
        logger.debug('Available keys in first record:', Object.keys(records[0]));
      }
      return false;
    }

    // Merge: Alter Datensatz + Updates
    const oldRecord = records[index];
    const newRecord = { ...oldRecord, ...updates };
    
    // Array aktualisieren
    records[index] = newRecord;

    // ALLES speichern
    this.#saveToCache(table, records);

    logger.debug(`DataService: Updated local record ${id} in "${table}"`, updates);

    // Event feuern (falls UI neu zeichnen muss)
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, record: newRecord });

    return true;
  }

  /**
   * Fügt einen frisch angelegten Datensatz in den Cache ein.
   * Gegenstück zu updateLocalRecord — für Module, die selbst per fetch schreiben
   * (z. B. Settings/Users über db-proxy) und den zentralen Cache sonst stehen lassen.
   * Ohne das sieht ein neuer Record erst nach dem nächsten App-Start etwas davon,
   * weil load() bei vorhandenem Cache gar nicht erst ans Netz geht.
   *
   * Der Alias `${table}ID` wird mitgeschrieben: genau die Form, die #ninoxToFlat
   * beim Laden erzeugt. Fehlt er, fällt der Record durch jeden Filter, der darauf prüft.
   */
  addLocalRecord(table, record) {
    const idField = `${table}ID`;
    const id = record?.id ?? record?.[idField];
    if (id === undefined || id === null || id === '') {
      logger.warn(`DataService: addLocalRecord("${table}") without id — skipped`);
      return false;
    }

    const records = this.#rows(table);
    if (!records) {
      // Tabelle nie geladen → nichts zu ergänzen, der nächste load() holt sie ohnehin frisch.
      return false;
    }

    const full = { ...record, [idField]: id, id };
    const index = records.findIndex(r => r[idField] == id || r.id == id || r._id == id);
    if (index === -1) {
      records.push(full);
    } else {
      records[index] = { ...records[index], ...full };   // Doppel-Insert bleibt idempotent
    }

    this.#saveToCache(table, records);
    logger.debug(`DataService: Added local record ${id} to "${table}"`);
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, record: full, action: 'create' });

    return true;
  }

  /**
   * Entfernt einen gelöschten Datensatz aus dem Cache.
   * Gegenstück zu addLocalRecord — gleiche Begründung: Module, die selbst per fetch
   * löschen, würden den Record sonst bis zum nächsten App-Start weiter anzeigen.
   * NUR nach einem bestätigten Server-Delete aufrufen, sonst verschwindet ein noch
   * existierender Record aus der UI.
   */
  removeLocalRecord(table, id) {
    const records = this.#rows(table);
    if (!records) return false;

    const idField = `${table}ID`;
    const keep = records.filter(r => r[idField] != id && r.id != id && r._id != id);
    if (keep.length === records.length) return false;   // war nie im Cache

    // In place, nicht ersetzen: Module halten dieselbe Array-Referenz und würden
    // den gelöschten Datensatz sonst weiter anzeigen (siehe #dedupeById).
    records.length = 0;
    for (const r of keep) records.push(r);
    this.#saveToCache(table, records);
    logger.debug(`DataService: Removed local record ${id} from "${table}"`);
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, action: 'delete' });

    return true;
  }

  /**
   * Übernimmt einen Datensatz im SERVER-Format ({id, fields:{…}}) in den Cache.
   * db-proxy.php gibt bei POST/PUT den frisch geschriebenen Record komplett zurück —
   * inklusive Spalten-Defaults und serverseitiger Normalisierung. Den zu übernehmen
   * ist genauer, als die gesendeten Felder lokal nachzubilden.
   * Wird vom fetch-interceptor nach jedem erfolgreichen Write aufgerufen.
   */
  upsertServerRecord(table, record) {
    if (!record || record.id === undefined || record.id === null) return false;
    const [flat] = this.#ninoxToFlat(table, [record]);
    return this.addLocalRecord(table, flat);
  }

  // ============================================================
  // CACHE TOOLS
  // ============================================================

  get(table) {
    this.#readLog.add(table);
    return this.#rows(table);
  }

  /* The rows for this class's own bookkeeping (taking over a saved or fetched record). Not a
     read by the open view, so it does not go into the read log: get() and load() do that. */
  #rows(table) {
    // Nur RAM, gefüllt durch den Download beim Start.
    return this.cache.has(table) ? this.cache.get(table) : null;
  }

  has(table) {
    return this.cache.has(table);
  }

  clear(table = null) {
    if (table) {
      this.cache.delete(table);
      this.#failed.delete(table);
      this.#setRevision(table, null);
      logger.debug(`DataService: Cleared cache for "${table}"`);
    } else {
      // Downloads still under way belong to the session that is being cleared: drop their result.
      this.#epoch++;
      this.loading.clear();
      this.#followUp.clear();
      this.#failed.clear();
      this.#revisions.clear();
      this.cache.clear();
      this.#removeSavedCopy();
      logger.debug('DataService: Cache completely cleared');
    }
  }

  getStats() {
    const stats = {};
    this.cache.forEach((data, table) => {
      stats[table] = data.length;
    });
    return stats;
  }

  // ============================================================
  // API METHODS (mit CSRF-Token)
  // ============================================================

  /**
   * Prüft ob ein geworfener ApiError eine abgelaufene Session anzeigt.
   * Der `fetch-interceptor` emittet `auth:session:expired` bereits global,
   * aber wir behalten das hier als Fallback und als explizites "null/false statt
   * schlucken".
   * @private
   */
  #isSessionExpired(err) {
    if (!(err instanceof ApiError)) return false;
    if (err.status === 401 || err.code === 'AUTH_REQUIRED' || err.code === 'SESSION_EXPIRED') {
      eventBus.emit(EVENTS.AUTH_SESSION_EXPIRED);
      return true;
    }
    return false;
  }

  /**
   * Erstellt einen neuen Datensatz
   * @param {string} table - Name der Tabelle
   * @param {object} fields - Die Felder des neuen Datensatzes
   * @returns {Promise<object|null>} - Der erstellte Datensatz oder null bei Fehler
   */
  async create(table, fields) {
    try {
      const result = await apiFetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrfTokenSync()
        },
        body: JSON.stringify({ fields })
      });

      // addLocalRecord statt blindem push: der fetch-interceptor hat den Record nach
      // dem 201 in aller Regel schon eingetragen — ein push würde ihn verdoppeln.
      // addLocalRecord merged in dem Fall und ergänzt den Alias `${table}ID`.
      const newRecord = { id: result.id || result.data?.id, ...fields };
      this.addLocalRecord(table, newRecord);

      logger.debug(`DataService: Created record in "${table}"`, newRecord);
      return result;
    } catch (error) {
      if (this.#isSessionExpired(error)) return null;
      logger.error(`DataService: Create failed for "${table}"`, error);
      return null;
    }
  }

  /**
   * Aktualisiert einen Datensatz auf dem Server und lokal
   * @param {string} table - Name der Tabelle
   * @param {string|number} id - Die ID des Datensatzes
   * @param {object} fields - Die zu aktualisierenden Felder
   * @returns {Promise<boolean>} - true bei Erfolg
   */
  async update(table, id, fields) {
    try {
      await apiFetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrfTokenSync()
        },
        body: JSON.stringify({ fields })
      });

      this.updateLocalRecord(table, id, fields);
      logger.debug(`DataService: Updated record ${id} in "${table}"`, fields);
      return true;
    } catch (error) {
      if (this.#isSessionExpired(error)) return false;
      logger.error(`DataService: Update failed for "${table}/${id}"`, error);
      return false;
    }
  }

  /**
   * Mehrere Records einer Tabelle in EINER Anfrage ändern (db-proxy ?bulk=1, eine
   * Transaktion: alles oder nichts). Für Sammelbände — einzelne PUTs pro Stück laufen
   * bei großen Bänden ins Rate-Limit von db-proxy (60 Writes/Minute → 429).
   * @param {string} table
   * @param {Array<{id: string|number, fields: object}>} updates
   * @returns {Promise<boolean>} - true bei Erfolg
   */
  async bulkUpdate(table, updates) {
    if (!updates?.length) return true;
    try {
      await apiFetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}&bulk=1`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrfTokenSync()
        },
        body: JSON.stringify({ updates })
      });
      for (const u of updates) this.updateLocalRecord(table, u.id, u.fields);
      logger.debug(`DataService: Bulk-updated ${updates.length} records in "${table}"`);
      return true;
    } catch (error) {
      if (this.#isSessionExpired(error)) return false;
      logger.error(`DataService: Bulk update failed for "${table}" (${updates.length} records)`, error);
      return false;
    }
  }

  /**
   * Löscht einen Datensatz auf dem Server und lokal
   * @param {string} table - Name der Tabelle
   * @param {string|number} id - Die ID des Datensatzes
   * @returns {Promise<boolean>} - true bei Erfolg
   */
  async delete(table, id) {
    try {
      await apiFetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          'X-CSRF-Token': getCsrfTokenSync()
        }
      });

      // Lokalen Cache aktualisieren (idempotent — der fetch-interceptor war meist schon dran)
      this.removeLocalRecord(table, id);

      logger.debug(`DataService: Deleted record ${id} from "${table}"`);
      return true;
    } catch (error) {
      if (this.#isSessionExpired(error)) return false;
      logger.error(`DataService: Delete failed for "${table}/${id}"`, error);
      return false;
    }
  }

  // ============================================================
  // LOKALE CACHE-MANIPULATION
  // ============================================================

  // addLocalRecord steht weiter oben bei updateLocalRecord. Die frühere zweite
  // Definition an dieser Stelle hat die obere überschrieben (spätere Klassen-Methode
  // gewinnt) und war ein blindes push: ohne Dublettenprüfung, ohne den `${table}ID`-Alias
  // und ohne DATA_UPDATED-Event.

  /**
   * Ersetzt den kompletten lokalen Tabellen-Cache.
   * Für Module, die ihre Daten selbst fetchen/patchen (Budget, Payments, Todo …) —
   * NICHT direkt localStorage beschreiben, das liest niemand.
   */
  setLocalTable(table, data) {
    if (!Array.isArray(data)) return;
    this.#dedupeById(table, data);      // bereinigt data IN PLACE
    this.#saveToCache(table, data);
  }

  /**
   * Entfernt doppelte IDs aus einer Tabellen-Liste (letzter Eintrag gewinnt, Felder gemergt).
   *
   * Nötig, weil Module beim Anlegen typischerweise `items.push(...)` machen oder
   * `[...items, ...neu]` bauen — `items` ist aber die Cache-Liste selbst, in der der
   * fetch-interceptor den Server-Record schon eingetragen hat. Ohne Dedupe stünde jede
   * neue Zeile zweimal drin (in Payments z. B. jede erzeugte Payroll-Zeile). Das Mergen
   * erhält beides: die Alias-Felder des Servers (`${table}ID`) und die UI-Felder, die
   * sich das Modul selbst dazugebaut hat.
   *
   * WICHTIG — die Liste wird IN PLACE bereinigt und zurückgegeben, nie ersetzt:
   * Module halten dieselbe Array-Referenz in ihrer eigenen Variable (`items` in Payments,
   * `payees` in CheckRequest) und rendern daraus. Gäbe es hier ein neues Array, wäre nur
   * der Cache sauber und die Modul-Ansicht zeigte die Dubletten weiter — genau bis zum
   * nächsten Reload, was den Fehler schwer auffindbar macht.
   */
  #dedupeById(table, data) {
    const idField = `${table}ID`;
    const byId = new Map();
    const out = [];
    let dupes = 0;
    for (const rec of data) {
      const id = rec?.id ?? rec?.[idField];
      if (id === undefined || id === null || id === '') { out.push(rec); continue; }
      const key = String(id);
      const prev = byId.get(key);
      if (prev) {
        out[prev.pos] = { ...prev.rec, ...rec };
        byId.set(key, { rec: out[prev.pos], pos: prev.pos });
        dupes++;
      } else {
        byId.set(key, { rec, pos: out.length });
        out.push(rec);
      }
    }
    if (dupes) {
      data.length = 0;
      for (const rec of out) data.push(rec);
      logger.debug(`DataService: ${dupes} Dublette(n) in "${table}" zusammengeführt`);
    }
    return data;
  }

  /**
   * Ersetzt eine temporäre ID durch die echte Server-ID
   */
  replaceLocalId(table, tempId, realId) {
    const records = this.#rows(table);
    if (!records) return false;

    const dynamicIdField = `${table}ID`;
    const index = records.findIndex(r =>
      r[dynamicIdField] == tempId || r.id == tempId
    );

    if (index === -1) return false;

    records[index].id = realId;
    records[index][dynamicIdField] = realId;
    if (records[index].fields) {
      records[index].fields.id = realId;
    }

    this.#saveToCache(table, records);
    logger.debug(`DataService: Replaced ID ${tempId} → ${realId} in "${table}"`);
    return true;
  }

  /**
   * Setzt den gesamten Cache für eine Tabelle (RAM + Storage).
   * Alias auf setLocalTable — beide Namen sind im Code verbreitet, die Logik
   * (inkl. Dubletten-Schutz) darf es nur einmal geben.
   */
  setLocalData(table, data) {
    if (!Array.isArray(data)) return;
    this.setLocalTable(table, data);
    logger.debug(`DataService: Set local data for "${table}" (${data.length} records)`);
  }

  // ============================================================
  // OPTIMISTIC UI — sofortiger UI-Update + Async Server-Sync
  // ============================================================

  /**
   * Optimistic Create: fügt sofort einen lokalen Record mit temp-ID ein,
   * postet danach zum Server und ersetzt die temp-ID durch die echte.
   * Bei Fehler: lokaler Record wird entfernt + Promise rejected.
   *
   * Usage:
   *   const tempId = dataService.optimisticCreate('Dienste', {Datum: '...'});
   *   renderContent();  // sofortiges UI-Update
   *   try { const realId = await dataService.optimisticCreate.commit(tempId); }
   *   catch (e) { renderContent(); notify.error(...); }
   */
  optimisticCreate(table, fields) {
    const tempId = 'tmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const idField = `${table}ID`;
    const tempRecord = { id: tempId, [idField]: tempId, ...fields, _optimistic: true };
    const records = this.#rows(table) || [];
    records.push(tempRecord);
    this.#saveToCache(table, records);
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id: tempId, action: 'create-pending' });

    // Promise-API: Caller awaitet das tatsächliche Speichern
    const commitPromise = (async () => {
      const result = await this.create(table, fields);
      if (!result) {
        // Rollback
        const cur = this.#rows(table) || [];
        this.#saveToCache(table, cur.filter(r => r.id !== tempId));
        eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id: tempId, action: 'rollback' });
        throw new Error(`optimisticCreate("${table}") failed`);
      }
      const realId = result.id || result.data?.[0]?.id || result.data?.id;
      this.replaceLocalId(table, tempId, realId);
      return realId;
    })();

    return { tempId, commit: commitPromise };
  }

  /**
   * Optimistic Update: setzt sofort die neuen Felder lokal, sendet PUT,
   * bei Fehler: rollback auf den vorherigen Zustand.
   */
  async optimisticUpdate(table, id, fields) {
    const records = this.#rows(table);
    if (!records) return await this.update(table, id, fields);

    const idField = `${table}ID`;
    const idx = records.findIndex(r => r[idField] == id || r.id == id);
    if (idx === -1) return await this.update(table, id, fields);

    const previous = { ...records[idx] };
    records[idx] = { ...records[idx], ...fields, _optimistic: true };
    this.#saveToCache(table, records);
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, action: 'update-pending' });

    const ok = await this.update(table, id, fields);
    if (!ok) {
      const cur = this.#rows(table) || [];
      const cIdx = cur.findIndex(r => r[idField] == id || r.id == id);
      if (cIdx !== -1) cur[cIdx] = previous;
      this.#saveToCache(table, cur);
      eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, action: 'rollback' });
      throw new Error(`optimisticUpdate("${table}/${id}") failed`);
    }
    // _optimistic flag entfernen
    const final = this.#rows(table) || [];
    const fIdx = final.findIndex(r => r[idField] == id || r.id == id);
    if (fIdx !== -1) {
      delete final[fIdx]._optimistic;
      this.#saveToCache(table, final);
    }
    return true;
  }

  /**
   * Optimistic Bulk Update: wie optimisticUpdate, aber für viele Records in einer Anfrage.
   * Der Server schreibt alles oder nichts — bei Fehler wird deshalb auch lokal ALLES
   * zurückgesetzt und der Promise rejected.
   * @param {string} table
   * @param {Array<{id: string|number, fields: object}>} updates
   */
  async optimisticBulkUpdate(table, updates) {
    if (!updates?.length) return true;
    const idField = `${table}ID`;
    const find = (list, id) => list.findIndex(r => r[idField] == id || r.id == id);
    const records = this.#rows(table);
    const previous = [];
    if (records) {
      for (const u of updates) {
        const idx = find(records, u.id);
        if (idx === -1) continue;
        previous.push({ id: u.id, rec: { ...records[idx] } });
        records[idx] = { ...records[idx], ...u.fields, _optimistic: true };
      }
      if (previous.length) {
        this.#saveToCache(table, records);
        eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, action: 'update-pending' });
      }
    }

    const ok = await this.bulkUpdate(table, updates);
    const cur = this.#rows(table) || [];
    if (!ok) {
      for (const p of previous) {
        const idx = find(cur, p.id);
        if (idx !== -1) cur[idx] = p.rec;
      }
      this.#saveToCache(table, cur);
      eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, action: 'rollback' });
      throw new Error(`optimisticBulkUpdate("${table}", ${updates.length} records) failed`);
    }
    for (const u of updates) {
      const idx = find(cur, u.id);
      if (idx !== -1) delete cur[idx]._optimistic;
    }
    this.#saveToCache(table, cur);
    return true;
  }

  /**
   * Optimistic Delete: entfernt den Record sofort lokal,
   * bei Server-Fehler: stellt ihn wieder her.
   */
  async optimisticDelete(table, id) {
    const records = this.#rows(table);
    if (!records) return await this.delete(table, id);

    const idField = `${table}ID`;
    const idx = records.findIndex(r => r[idField] == id || r.id == id);
    if (idx === -1) return await this.delete(table, id);

    const removed = records[idx];
    records.splice(idx, 1);
    this.#saveToCache(table, records);
    eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, action: 'delete-pending' });

    const ok = await this.delete(table, id);
    if (!ok) {
      const cur = this.#rows(table) || [];
      cur.push(removed);
      this.#saveToCache(table, cur);
      eventBus.emit(EVENTS.DATA_UPDATED || 'data:updated', { table, id, action: 'rollback' });
      throw new Error(`optimisticDelete("${table}/${id}") failed`);
    }
    return true;
  }

  // ============================================================
  // INTERNE HELFER
  // ============================================================

  #saveToCache(table, data) {
    this.cache.set(table, data); // RAM only, the UI reads from here
  }

  /**
   * Batch-Preload: füllt mehrere Tabellen in einem Rutsch (api/preload.php).
   * payload = { Tabelle: [NinoxRecords…] } — gleiche Pipeline wie load().
   * revisions = the counters preload.php read in the same snapshot as the rows (lower-case
   * table → value, no entry = 0). Without them (older server) the tables have no known value.
   */
  primeTables(payload, revisions = null) {
    let n = 0;
    for (const [table, records] of Object.entries(payload || {})) {
      if (!Array.isArray(records)) continue;
      const flat = this.#ninoxToFlat(table, records);
      this.#saveToCache(table, flat);
      this.#failed.delete(table);
      this.#setRevision(table, revisions ? (revisions[table.toLowerCase()] ?? 0) : null);
      eventBus.emit(EVENTS.DATA_LOADED, { table, count: flat.length });
      n++;
    }
    return n;
  }
}

export const dataService = new DataService();

export default dataService;