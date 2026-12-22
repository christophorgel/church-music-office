/**
 * /src/core/idb-storage.js
 *
 * The app used to keep a copy of every table in IndexedDB (`church_cache`). That copy is not
 * read or written anymore (see DataService.init()); what is left here removes it from
 * browsers that still have one.
 */

const DB_NAME = 'church_cache';

class IdbStorage {
  /** Deletes the database. Resolves in every case, also when another tab still has it open. */
  static async destroy() {
    return new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
}

export { IdbStorage };
