/**
 * /src/core/service-choirs.js
 * Zentraler Helper für Multi-Choir-per-Service via Junction-Tabelle ServiceChoirs
 */

import { dataService } from '/src/core/data-service.js';

/**
 * Alle Choir-IDs für einen Service aus dem Cache holen
 * @param {string|number} diensteId
 * @returns {string[]}
 */
export function getChoirIdsForService(diensteId) {
    const all = dataService.get('ServiceChoirs') || [];
    return all
        .filter(r => String(r.DiensteID ?? r.fields?.DiensteID) === String(diensteId))
        .map(r => String(r.ChoirID ?? r.fields?.ChoirID));
}

/**
 * Choir-Zuordnungen für einen Service setzen (Diff: löscht entfernte, erstellt neue)
 * @param {string|number} diensteId
 * @param {string[]} newChoirIds
 */
export async function setChoirsForService(diensteId, newChoirIds) {
    const all = dataService.get('ServiceChoirs') || [];
    const existing = all.filter(r =>
        String(r.DiensteID ?? r.fields?.DiensteID) === String(diensteId)
    );

    const existingMap = new Map();
    for (const r of existing) {
        const cid = String(r.ChoirID ?? r.fields?.ChoirID);
        const rid = r.id ?? r.ServiceChoirsID ?? r.fields?.ServiceChoirsID;
        existingMap.set(cid, rid);
    }

    const newSet = new Set(newChoirIds.map(String));

    // Entfernte löschen
    for (const [cid, rid] of existingMap) {
        if (!newSet.has(cid)) {
            await dataService.delete('ServiceChoirs', rid);
        }
    }

    // Neue erstellen
    for (const choirId of newChoirIds) {
        if (!existingMap.has(String(choirId))) {
            await dataService.create('ServiceChoirs', {
                DiensteID: Number(diensteId),
                ChoirID: Number(choirId)
            });
        }
    }
}

/**
 * Lookup-Map bauen: diensteId -> [choirId, ...]
 * Einmal nach dem Laden aufrufen
 */
export function buildServiceChoirMap() {
    const all = dataService.get('ServiceChoirs') || [];
    const map = {};
    for (const r of all) {
        const did = String(r.DiensteID ?? r.fields?.DiensteID);
        const cid = String(r.ChoirID ?? r.fields?.ChoirID);
        if (!map[did]) map[did] = [];
        map[did].push(cid);
    }
    return map;
}
