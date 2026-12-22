/**
 * /src/core/warmup-location.js — Ort des Einsingens je Chor (Choirs.WarmUpLocation + WarmUpLocationExceptions,
 * Migration 168). Gleiche Regel wie api/warmup-location-lib.php: Ausnahme für das Datum, sonst Standard-Ort.
 */

/** Ausnahmen-JSON → { 'YYYY-MM-DD': 'Church' } */
function parseWarmUpExceptions(raw) {
    try { const o = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); return o && typeof o === 'object' ? o : {}; }
    catch { return {}; }
}

/** Ort für einen Chor an einem Tag ('' = keiner). choir = Zeile aus Choirs (flach oder .fields). */
function warmUpLocationForChoir(choir, isoDate) {
    const f = choir?.fields || choir || {};
    const ex = parseWarmUpExceptions(f.WarmUpLocationExceptions);
    const d = String(isoDate || '').slice(0, 10);
    return String(ex[d] || f.WarmUpLocation || '').trim();
}

/** Erster hinterlegter Ort unter den Chören eines Termins. */
export function warmUpLocation(choirIds, isoDate, choirs = []) {
    for (const id of choirIds || []) {
        const c = (choirs || []).find(x => String(x.id ?? x.fields?.id) === String(id));
        const loc = c ? warmUpLocationForChoir(c, isoDate) : '';
        if (loc) return loc;
    }
    return '';
}

/** Textfeld „11/15/2026 = Church“ (eine Zeile je Tag) ⇄ JSON. Akzeptiert auch YYYY-MM-DD. */
export function exceptionsToText(raw) {
    return Object.entries(parseWarmUpExceptions(raw)).sort(([a], [b]) => a.localeCompare(b))
        .map(([d, loc]) => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y} = ${loc}`; }).join('\n');
}
export function textToExceptions(text) {
    const out = {};
    for (const line of String(text || '').split('\n')) {
        const m = line.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s*[=:\-–]?\s*(.+)$/) || line.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*[=:\-–]?\s*(.+)$/);
        if (!m) continue;
        let y, mo, d;
        if (m[1].length === 4) [y, mo, d] = [m[1], m[2], m[3]]; else [mo, d, y] = [m[1], m[2], m[3].length === 2 ? '20' + m[3] : m[3]];
        out[`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`] = m[4].trim();
    }
    return Object.keys(out).length ? JSON.stringify(out) : null;
}
