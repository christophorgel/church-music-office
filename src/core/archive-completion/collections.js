/**
 * /src/core/archive-completion/collections.js
 * Sammelband-Struktur: Stueck (ParentWorkID) ↔ Band. Reine Funktionen, die Werke/Dateien
 * kommen als Parameter herein — kein globaler Zustand, kein DOM.
 *
 * ParentWorkID = Stueck eines Sammelbands, in jeder Kategorie. (Bis 12.09.2026 hingen in
 * HymnTune auch „Editionen" eines Liedes daran; die sind aufgeloest — Ausgaben desselben
 * Liedes ergeben sich jetzt aus gleichem Titel + gleicher Tune.)
 */

/** Werk-ID — je nach Ladeweg `WorksID` oder `id`. */
export function workId(w) {
    return w?.WorksID ?? w?.id;
}

/** Stueck eines Sammelbands? */
export function isPiece(w) {
    return !!w?.ParentWorkID;
}

/**
 * IDs (als String) aller Werke, an denen Stuecke haengen. Als Index gedacht: ein
 * childrenOf()-Scan pro Karte waere O(works²) — in Organ (Literature) allein sind das
 * 14.866 Werke, davon 728 Baende mit zusammen 11.602 Untereintraegen.
 */
export function buildCollectionIndex(works) {
    const idx = new Set();
    for (const w of works || []) {
        if (isPiece(w)) idx.add(String(w.ParentWorkID));
    }
    return idx;
}

/**
 * Sammelband = hat Untereintraege ODER ist per Hand als solcher gekennzeichnet
 * (IsCollection = 1, fuer frisch eingescannte Hefte ohne Stuecke). Struktur schlaegt Flag.
 * @param {object} work
 * @param {Set<string>|Array} indexOrWorks  Index aus buildCollectionIndex() oder die Werk-Liste
 */
export function isCollection(work, indexOrWorks) {
    if (!work) return false;
    if (Number(work.IsCollection) === 1) return true;
    const idx = indexOrWorks instanceof Set ? indexOrWorks : buildCollectionIndex(indexOrWorks);
    return idx.has(String(workId(work)));
}

/** Haupteintrag eines Sammelbands (kein Stueck, aber Sammelband). */
export function isAlbum(work, indexOrWorks) {
    return !!work && !work.ParentWorkID && isCollection(work, indexOrWorks);
}

/** Untereintraege eines Sammelbands — in Seitenreihenfolge (so steht es auch im Heft). */
export function childrenOf(work, works) {
    const pid = String(workId(work));
    return (works || [])
        .filter(w => isPiece(w) && String(w.ParentWorkID) === pid)
        .sort((a, b) => (Number(a.PageStart) || 0) - (Number(b.PageStart) || 0));
}

/** Map Band-ID (String) → Stuecke in Seitenreihenfolge — fuer viele Baende auf einmal. */
export function childrenIndex(works) {
    const map = new Map();
    for (const w of works || []) {
        if (!isPiece(w)) continue;
        const k = String(w.ParentWorkID);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(w);
    }
    for (const list of map.values()) list.sort((a, b) => (Number(a.PageStart) || 0) - (Number(b.PageStart) || 0));
    return map;
}

/**
 * Teil eines Sammelbands? (eigener Seitenbereich ODER hat Unter-Stuecke) → Seiten loeschen /
 * Split gesperrt, weil das Aendern der Seitenzahl die Geschwister-Seitenbereiche zerstoeren wuerde.
 */
export function isCollectionMember(work, works) {
    if (isPiece(work)) return true;
    const wid = String(workId(work));
    return (works || []).some(w => isPiece(w) && String(w.ParentWorkID) === wid);
}

/** Drive-Datei-ID des Werks ('' wenn keine) — der Server braucht fuer Sammelband-Aktionen eine Drive-Quelle. */
export function workDriveFileId(work, files) {
    const wid = String(workId(work));
    const f = (files || []).find(x => String(x.WorksID) === wid && x.drive_file_id);
    return f ? String(f.drive_file_id) : '';
}
