/**
 * /src/core/archive-completion/matching.js
 * Namen abgleichen: KI-/Import-Namen → vorhandene Komponisten und Melodien (Tunes), Tune-
 * Vorschlag aus gleichnamigen Werken des Archivs. Reine Funktionen; nur ensureTuneId /
 * createTuneRecord schreiben (db-proxy) — Abhaengigkeiten kommen als Parameter.
 */

/** Name fuer den Abgleich: klein, ohne Akzente und Satzzeichen („Dvořák" → „dvorak"). */
export function matchKey(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Titel-Schluessel: wie matchKey, dazu ohne vorangestellte Nummer („12. Joy to the World"). */
export function titleKey(title) {
    return matchKey(title).replace(/^\d+\s+/, '');
}

/**
 * KI-Komponist („Nachname, Vorname" oder „Vorname Nachname"; bei „A; B" zaehlt A) →
 * vorhandene Komponisten-ID, nur bei eindeutigem Treffer, sonst null.
 */
export function matchComposerId(name, composers) {
    const raw = String(name || '').split(';')[0].trim();
    if (!raw) return null;
    let last, first;
    if (raw.includes(',')) [last, first = ''] = raw.split(',');
    else { const parts = raw.split(/\s+/); last = parts.pop(); first = parts.join(' '); }
    const lk = matchKey(last), fFull = matchKey(first), fk = fFull.split(' ')[0] || '';
    const hits = (composers || []).filter(c => matchKey(c.LastName) === lk);
    // Mehrere gleichen Nachnamens: gestuft, und immer nur ein EINDEUTIGER Treffer zaehlt —
    // bei „Bach, J." (Johann Sebastian UND Johann Christian) lieber nichts als der falsche.
    //   1. voller Vorname („Johann Sebastian"), 2. Initialen ab zwei Buchstaben („J. S.",
    //   „C. P. E."), 3. Anfang des ersten Vornamens („Carl").
    const initials = (v) => matchKey(v).split(' ').filter(Boolean).map(w => w[0]).join('');
    const fi = initials(first);
    const unique = (list) => (list.length === 1 ? list[0] : null);
    const pick = hits.length === 1 ? hits[0]
        : unique(fFull ? hits.filter(c => matchKey(c.FirstName) === fFull) : [])
        || unique(fi.length > 1 ? hits.filter(c => initials(c.FirstName).startsWith(fi)) : [])
        || unique(fk ? hits.filter(c => matchKey(c.FirstName).startsWith(fk)) : []);
    return pick ? (pick.ComposerID ?? pick.id) : null;
}

/** KI-Melodiename → vorhandene Tune-ID (exakter Name, Akzente egal), sonst null. */
export function matchTuneId(name, tunes) {
    const k = matchKey(name);
    if (!k) return null;
    const t = (tunes || []).find(x => matchKey(x.Tune) === k);
    return t ? (t.TunesID ?? t.id) : null;
}

/**
 * Index Titel-Schluessel → Map(TunesID → Anzahl) ueber alle Werke mit Tune. Einmal bauen,
 * dann suggestTuneId() beliebig oft (bei ~30.000 Werken je Aufruf neu waere zu teuer).
 */
export function buildTitleTuneIndex(works) {
    const idx = new Map();
    for (const w of works || []) {
        if (!w.TunesID) continue;
        const wk = titleKey(w.Title);
        if (!wk) continue;
        const counts = idx.get(wk) || new Map();
        counts.set(String(w.TunesID), (counts.get(String(w.TunesID)) || 0) + 1);
        idx.set(wk, counts);
    }
    return idx;
}

/**
 * Titel → Tune aus dem eigenen Archiv: dieselbe Hymne steht oft schon mit Melodie da
 * („Joy to the World" → ANTIOCH). Vorgeschlagen wird nur eine eindeutige Mehrheit — bei
 * Gleichstand wird nicht geraten. Liefert die TunesID als String oder null.
 * @param {string} title
 * @param {Map|Array} indexOrWorks  Index aus buildTitleTuneIndex() oder die Werk-Liste
 */
export function suggestTuneId(title, indexOrWorks) {
    const k = titleKey(title);
    if (!k) return null;
    const idx = indexOrWorks instanceof Map ? indexOrWorks : buildTitleTuneIndex(indexOrWorks);
    const counts = idx.get(k);
    if (!counts) return null;
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return null;
    return ranked[0][0];
}

/**
 * Melodie ueber db-proxy anlegen. Nimmt sie in `tunes` auf (falls uebergeben) und meldet den
 * neuen Stand an dataService.setLocalData('Tunes', tunes) (falls uebergeben).
 * @returns {Promise<number|string>} neue TunesID — wirft bei Fehler
 */
export async function createTuneRecord(name, { tunes = null, dataService = null, fetchImpl = globalThis.fetch } = {}) {
    const clean = String(name || '').trim();
    const res = await fetchImpl('/api/db-proxy.php?table=Tunes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ fields: { Tune: clean } })
    });
    if (!res.ok) throw new Error(`Tune "${clean}" could not be created`);
    const result = await res.json();
    const newId = result.data?.id || result.id || result.TunesID;
    if (!newId) throw new Error('no id returned');
    if (Array.isArray(tunes)) {
        tunes.push({ TunesID: newId, id: newId, Tune: clean });
        dataService?.setLocalData?.('Tunes', tunes);
    }
    return newId;
}

/** Tune per Name finden oder anlegen (derselbe Weg wie „➕ New tune" auf der Karte). */
export async function ensureTuneId(name, deps = {}) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const hit = matchTuneId(clean, deps.tunes);
    if (hit) return hit;
    return createTuneRecord(clean, deps);
}
