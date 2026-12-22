/**
 * /src/core/form-changes.js
 *
 * A dialog that saves its whole form writes every field back, also the ones its user never
 * touched, with whatever the form showed when it was opened. If someone else changed one of
 * those fields in the meantime, that change is silently undone.
 *
 * So a dialog reads its form once right after filling it from the record (formBase), and on
 * save sends only the fields that read differently now (changedFields). Both sides are read
 * with the same code, which is why they compare exactly: a field nobody touched reads the same,
 * whatever way the record stores it.
 */

/** Empty input and "no value" are the same thing to a form. */
function normal(value) {
  if (value === undefined || value === null || value === '') return null;
  return value;
}

/** true when two values read from a form mean the same. Lists (tag ids) compare by content. */
export function sameFormValue(a, b) {
  a = normal(a);
  b = normal(b);
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

/**
 * The fields of `now` that differ from `base`. A field `base` does not know (added to the form
 * later) counts as changed when it has a value.
 */
export function changedFields(now, base) {
  const changed = {};
  for (const [key, value] of Object.entries(now)) {
    if (!sameFormValue(value, base ? base[key] : undefined)) changed[key] = value;
  }
  return changed;
}

/**
 * A value the form shows only because the layout suggests it (a default piece for an empty
 * slot) is not stored yet. In the baseline it counts as empty, so the first save sends it.
 */
export function unsetDefaults(base, defaultedKeys) {
  for (const key of defaultedKeys) if (key in base) base[key] = null;
  return base;
}

/**
 * Fresh copy of one record from the server, taken into the cache. A dialog calls this before
 * it shows the record, so that it starts from the stored state and not from whatever the cache
 * had. Resolves to 'ok', to 'gone' when the record does not exist anymore (and removes it from
 * the cache), or to 'offline' when the server did not answer in time: the dialog then opens
 * with the cached record, as before.
 */
export async function refreshRecord(dataService, table, id, timeoutMs = 4000) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const resp = await fetch(`/api/db-proxy.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`, {
      credentials: 'same-origin', signal: abort.signal,
    });
    if (resp.status === 404) { dataService.removeLocalRecord(table, id); return 'gone'; }
    if (!resp.ok) return 'offline';
    dataService.upsertServerRecord(table, await resp.json());
    return 'ok';
  } catch {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}
