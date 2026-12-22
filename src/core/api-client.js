/**
 * /src/core/api-client.js — schlanker Wrapper um window.fetch.
 *
 * Was der Interceptor (`fetch-interceptor.js`) NICHT macht, aber oft gewünscht:
 *   - Timeout (hart abbrechen, default 30s)
 *   - Auto-Retry bei 5xx / Network-Errors (nur GET, 1×, 1s Backoff)
 *   - JSON-Parsing + einheitlicher Fehler-Typ `ApiError`
 *   - Optional: Toast-Benachrichtigung bei Fehler
 *
 * Designentscheidungen:
 *   - Kein Retry für POST/PUT/DELETE (Seiten-Effekte → keine Doppel-Writes).
 *   - Session-Expiry läuft weiterhin über den Interceptor + eventBus.
 *   - Schreibt nichts über CSRF — das macht der Interceptor.
 *
 * Usage:
 *   const data = await apiFetch('/api/db-proxy.php?table=Dienste');
 *   const { id } = await apiFetch('/api/db-proxy.php?table=Mietkosten', {
 *     method: 'POST',
 *     headers: { 'Content-Type': 'application/json' },
 *     body: JSON.stringify({ fields: { Verwendung: 'x' } }),
 *     toast: true,   // bei Fehler `notify.error(...)`
 *   });
 */

import { logger } from './logger.js';
import { notify } from './notifications.js';

const DEFAULT_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
    /**
     * @param {string} message
     * @param {{status?: number, code?: string, data?: any}} [info]
     */
    constructor(message, info = {}) {
        super(message);
        this.name = 'ApiError';
        this.status = info.status ?? 0;
        this.code   = info.code   ?? null;
        this.data   = info.data   ?? null;
    }
}

/**
 * @param {string} url
 * @param {RequestInit & { timeout?: number, retries?: number, toast?: boolean, parseJson?: boolean }} [opts]
 */
export async function apiFetch(url, opts = {}) {
    const {
        timeout    = DEFAULT_TIMEOUT_MS,
        retries    = null,   // null = auto: 1 für GET, 0 sonst
        toast      = false,
        parseJson  = true,
        ...fetchOpts
    } = opts;

    const method = (fetchOpts.method || 'GET').toUpperCase();
    const maxRetries = retries !== null ? retries : (method === 'GET' ? 1 : 0);

    let lastErr = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeout);

        try {
            const resp = await fetch(url, { ...fetchOpts, signal: ac.signal });
            clearTimeout(timer);

            if (resp.ok) {
                return parseJson ? await resp.json().catch(() => ({})) : resp;
            }

            // Fehler-Response → JSON parsen (best-effort) und ApiError werfen
            const data = await resp.json().catch(() => null);
            const err = new ApiError(
                (data && data.error) || `HTTP ${resp.status}`,
                { status: resp.status, code: data?.code, data }
            );

            // Retry nur 5xx auf GET (und Netzwerk, s.u.)
            if (resp.status >= 500 && attempt < maxRetries) {
                lastErr = err;
                await delay(500 * (attempt + 1));
                continue;
            }

            if (toast) notify.error(err.message);
            throw err;

        } catch (e) {
            clearTimeout(timer);

            // ApiError aus dem ok-Zweig weiterwerfen
            if (e instanceof ApiError) throw e;

            // Netzwerk / Abort → wrappen, evtl. retry
            const isTimeout = e.name === 'AbortError';
            lastErr = new ApiError(
                isTimeout ? 'Request timeout' : 'Network error',
                { status: 0, code: isTimeout ? 'TIMEOUT' : 'NETWORK' }
            );
            logger.warn(`[apiFetch] ${method} ${url} attempt ${attempt+1}: ${lastErr.message}`);

            if (attempt < maxRetries) {
                await delay(500 * (attempt + 1));
                continue;
            }

            if (toast) notify.error(lastErr.message);
            throw lastErr;
        }
    }

    // Unreachable, aber TypeScript/strict happy
    throw lastErr ?? new ApiError('Unknown error');
}

function delay(ms) {
    return new Promise(r => setTimeout(r, ms));
}
