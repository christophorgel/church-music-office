/**
 * /src/core/data-sync.js
 *
 * Keeps the downloaded tables current while the app is open. Two sources say that a table
 * changed on the server:
 *
 *  - the WebSocket notice `ws:data:changed` (fast, but only some endpoints send it and it can
 *    get lost),
 *  - the counter per table that every heartbeat brings (api/table-revisions.php): complete,
 *    at most one heartbeat late.
 *
 * DataService knows which counter value its rows of a table stand for. A notice at or below
 * that value is already in the cache. A notice exactly one above it, for one record, is taken
 * over by fetching that record. Everything else reloads the table.
 *
 * A change is announced as DATA_UPDATED with `source`: 'ws' or 'revision' for a change by
 * someone else, 'own' when every notice behind it names the signed-in user (a save of this
 * person that went past the cache, here or in another tab). The app offers its "Newer data"
 * pill for the first two only.
 */

import { logger } from './logger.js';
import { eventBus, EVENTS } from './event-bus.js';
import { dataService } from './data-service.js';

// Notices for one table are collected this long before anything is fetched: the server sends
// one per written row, and a run of them must not turn into a run of downloads.
const NOTICE_WINDOW_MS = 600;
// More single records than this in one window: one table download is cheaper.
const MAX_SINGLE_RECORDS = 5;
// A counter that moved without a notice: wait this long (plus up to as much again, so that not
// every browser asks at once) for the notice to arrive before reloading the table.
const REVISION_WAIT_MS = 1500;

/**
 * What to do with the notices collected for one table.
 * @param {number|null} loaded - counter value the cached rows stand for (null = not known)
 * @param {Array<{id:any, revision:any}>} notices
 * @returns {{ignore:true} | {reload:true} | {records:Array, from:number, to:number}}
 *
 * One counter value named for several records (a delete that took several rows at once) is not
 * a one-record step: the table is reloaded.
 */
export function planSync(loaded, notices) {
  const counted = n => Number.isInteger(n.revision);
  const open = notices.filter(n => !(counted(n) && loaded !== null && n.revision <= loaded));
  if (!open.length) return { ignore: true };
  if (loaded === null || open.some(n => !counted(n) || n.id === null || n.id === undefined)) return { reload: true };

  const byRevision = new Map();
  for (const n of open) {
    if (byRevision.has(n.revision) && String(byRevision.get(n.revision).id) !== String(n.id)) return { reload: true };
    byRevision.set(n.revision, n);
  }
  const revisions = [...byRevision.keys()].sort((a, b) => a - b);
  const gapless = revisions.every((r, i) => r === loaded + 1 + i);
  if (!gapless || revisions.length > MAX_SINGLE_RECORDS) return { reload: true };

  const ids = [...new Set(revisions.map(r => String(byRevision.get(r).id)))];
  return { records: ids, from: loaded, to: revisions[revisions.length - 1] };
}

const pending = new Map();        // table → { notices: [], timer }
const revisionTimers = new Map(); // table → timer of a reload caused by a moved counter
let started = false;
let currentUserId = () => null;

function announce(table, source) {
  eventBus.emit(EVENTS.DATA_UPDATED, { table, source });
}

async function reloadTable(table, source) {
  await dataService.refresh(table);
  // refresh() keeps the old rows when the download fails and marks the table: nothing newer to announce
  if (!dataService.isLoaded(table)) return;
  announce(table, source);
}

/** Fetches single records and moves the table on to counter value `to`. false = reload instead. */
async function takeRecords(table, { records, from, to }) {
  for (const id of records) {
    const resp = await fetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
    if (resp.status === 404) { dataService.removeLocalRecord(table, id); continue; }
    if (!resp.ok) return false;
    dataService.upsertServerRecord(table, await resp.json());
  }
  // Someone else moved the table on in the meantime (own write, reload): only step from `from`.
  return dataService.advanceRevision(table, to, from) || dataService.revisionOf(table) >= to;
}

async function settle(table) {
  const entry = pending.get(table);
  pending.delete(table);
  if (!entry || !dataService.has(table)) return;
  try {
    const plan = planSync(dataService.revisionOf(table), entry.notices);
    if (plan.ignore) return;
    const source = sourceOf(entry.notices, currentUserId());
    if (plan.records && await takeRecords(table, plan)) { announce(table, source); return; }
    await reloadTable(table, source);
  } catch (e) {
    logger.warn(`[sync] "${table}" could not be refreshed`, e);
  }
}

/** 'own' when every notice names `me` as the one who saved, otherwise 'ws'. */
export function sourceOf(notices, me) {
  const mine = n => me !== null && me !== undefined && n.userId !== null && n.userId !== undefined && String(n.userId) === String(me);
  return notices.length && notices.every(mine) ? 'own' : 'ws';
}

function onNotice({ table, id, revision, userId } = {}) {
  if (!table) return;
  let entry = pending.get(table);
  if (!entry) pending.set(table, entry = { notices: [], timer: null });
  entry.notices.push({ id, revision, userId });
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => settle(table), NOTICE_WINDOW_MS);
}

/**
 * Counters from the server (heartbeat). Tables whose counter is not the one the cache stands
 * for are reloaded, unless a notice brings them up to date first.
 */
export function checkRevisions(serverRevisions) {
  if (!serverRevisions) return;
  for (const { table, revision } of dataService.outdatedTables(serverRevisions)) {
    if (revisionTimers.has(table)) continue;
    const wait = REVISION_WAIT_MS + Math.random() * REVISION_WAIT_MS;
    revisionTimers.set(table, setTimeout(async () => {
      revisionTimers.delete(table);
      if (dataService.revisionOf(table) === revision) return;   // caught up meanwhile
      try {
        await reloadTable(table, 'revision');
      } catch (e) {
        logger.warn(`[sync] "${table}" could not be refreshed`, e);
      }
    }, wait));
  }
}

/** Drops everything that is scheduled (sign-out, next sign-in). */
export function resetDataSync() {
  pending.forEach(e => clearTimeout(e.timer));
  pending.clear();
  revisionTimers.forEach(t => clearTimeout(t));
  revisionTimers.clear();
}

/** Registers the WebSocket listener, once. `getUserId` returns the id of the signed-in user. */
export function startDataSync(getUserId) {
  if (typeof getUserId === 'function') currentUserId = getUserId;
  if (started) return;
  started = true;
  eventBus.on('ws:data:changed', onNotice);
}
