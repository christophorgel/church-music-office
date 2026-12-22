/**
 * /src/core/readings-overview.js
 *
 * The AI overview of a service's readings (Dienste.ReadingsSummary): what the day is about, as
 * shown in the readings sidebar of the service dialog and used by the organ and hymn tune
 * suggestions. It is written for the readings the service has, so it has to be written again
 * when those change.
 */

import { dataService } from '/src/core/data-service.js';
import { logger } from '/src/core/logger.js';

const value = (record, key) => record?.fields?.[key] ?? record?.[key] ?? '';

/** Stores the overview on the service: on the server, then in the cache and in `record`. Rejects when the server refuses. */
async function storeOverview(serviceId, record, text) {
    const res = await fetch(`/api/db-proxy.php?table=Dienste&id=${encodeURIComponent(serviceId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ fields: { ReadingsSummary: text } }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dataService.updateLocalRecord('Dienste', serviceId, { ReadingsSummary: text });
    if (record) {
        if (record.fields) record.fields.ReadingsSummary = text;
        else record.ReadingsSummary = text;
    }
}

/**
 * Has the overview written again for the readings the service has. The server writes it from
 * the stored service (api/readings-overview-generate.php), not from what this browser knows of
 * it: someone else or the assistant may have changed a reading since the dialog was filled.
 * Resolves to the text the server stored, or to '' when none was written (nothing to write one
 * from, or the AI returned nothing). Rejects when the request fails.
 */
export async function generateReadingsOverview(serviceId, record) {
    const res = await fetch('/api/readings-overview-generate.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ids: [Number(serviceId)], force: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    const text = String(data.texts?.[serviceId] || '').trim();
    if (!text) return '';

    // What the server stored, into the cache and into `record`
    dataService.updateLocalRecord('Dienste', serviceId, { ReadingsSummary: text });
    if (record) {
        if (record.fields) record.fields.ReadingsSummary = text;
        else record.ReadingsSummary = text;
    }
    return text;
}

/** Removes an overview that no longer fits the readings of the service. Resolves to false when that failed. */
export async function clearReadingsOverview(serviceId, record) {
    try {
        await storeOverview(serviceId, record, null);
        return true;
    } catch (e) {
        logger.warn('readings-overview: clear failed', e);
        return false;
    }
}
