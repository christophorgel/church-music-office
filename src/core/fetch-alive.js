/**
 * /src/core/fetch-alive.js
 *
 * A download that gives up when the server goes quiet. The tables are downloaded at every
 * start, and a server that accepts the request and then says nothing (a hung PHP worker, a
 * connection that is only half there) would otherwise leave the loading screen waiting for as
 * long as the browser does, which is minutes or for good.
 *
 * Quiet means: no answer, or no further bytes of it, for `quietMs`. A download that keeps
 * coming is never cut off, however long it takes on a slow line.
 */

export const QUIET_MS = 30000;

/**
 * @returns {Promise<{response: Response, data: any}>} `data` is the parsed JSON body of an OK
 *   answer, undefined otherwise. Rejects when the server went quiet, like a network error.
 */
export async function fetchJsonWhileAlive(url, init = {}, quietMs = QUIET_MS) {
  const abort = new AbortController();
  let timer = null;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(new Error(`No data from the server for ${Math.round(quietMs / 1000)} s`)), quietMs);
  };
  alive();
  try {
    const response = await fetch(url, { ...init, signal: abort.signal });
    if (!response.ok) return { response, data: undefined };
    alive();
    const reader = response.body?.getReader?.();
    if (!reader) return { response, data: await response.json() };

    const decoder = new TextDecoder();
    const parts = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return { response, data: JSON.parse(parts.join('')) };
  } finally {
    clearTimeout(timer);
  }
}
