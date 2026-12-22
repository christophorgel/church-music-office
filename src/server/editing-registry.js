/**
 * editing-registry.js — who has which record open in a dialog right now.
 *
 * Kept in memory by the WebSocket server (ws-server.js): browsers announce a record when a
 * dialog for it opens and take the announcement back when it closes, and everyone with the same
 * record open is told who else is there. Nothing is locked, it is only shown.
 *
 * An entry belongs to a connection. When the connection goes away (tab closed, network gone),
 * its entries go with it.
 */

const MAX_PER_CONNECTION = 20;          // a tab has a handful of dialogs open at most
const TABLE = /^[A-Za-z0-9_]{1,64}$/;

class EditingRegistry {
  /** @param {{tables?: string[]}} [options] tables whose records may be announced (default: any) */
  constructor({ tables = null } = {}) {
    this.tables = tables ? new Set(tables) : null;
    this.records = new Map();       // "Table:id" → Map(connectionId → userId)
    this.connections = new Map();   // connectionId → Set("Table:id")
  }

  /** "Table:id" for a valid pair of an allowed table, otherwise null. */
  key(table, id) {
    if (typeof table !== 'string' || !TABLE.test(table)) return null;
    if (this.tables && !this.tables.has(table)) return null;
    // Only a number or its text: anything else a client may send is not an id
    if (typeof id !== 'number' && typeof id !== 'string') return null;
    const n = Number(id);
    if (!Number.isInteger(n) || n < 1) return null;
    return `${table}:${n}`;
  }

  /** Connection `connectionId` of user `userId` has the record open. Returns the key if that is news. */
  start(connectionId, userId, table, id) {
    const key = this.key(table, id);
    if (!key) return null;
    let mine = this.connections.get(connectionId);
    if (!mine) this.connections.set(connectionId, mine = new Set());
    if (mine.has(key) || mine.size >= MAX_PER_CONNECTION) return null;
    mine.add(key);
    let users = this.records.get(key);
    if (!users) this.records.set(key, users = new Map());
    users.set(connectionId, userId);
    return key;
  }

  /** The connection closed its dialog for the record. Returns the key if it had it open. */
  stop(connectionId, table, id) {
    const key = this.key(table, id);
    if (!key || !this.connections.get(connectionId)?.delete(key)) return null;
    this.#remove(key, connectionId);
    return key;
  }

  /** The connection is gone. Returns the keys it had open. */
  drop(connectionId) {
    const mine = this.connections.get(connectionId);
    if (!mine) return [];
    this.connections.delete(connectionId);
    for (const key of mine) this.#remove(key, connectionId);
    return [...mine];
  }

  /** The users who have the record open, each once, in the order they arrived. */
  usersOf(key) {
    return [...new Set(this.records.get(key)?.values() || [])];
  }

  #remove(key, connectionId) {
    const users = this.records.get(key);
    if (!users) return;
    users.delete(connectionId);
    if (!users.size) this.records.delete(key);
  }
}

module.exports = { EditingRegistry };
