/**
 * /src/core/choir-octavo.js
 * A piece filed outside Choir that has an Octavo file is a choir piece too (since 2026-12-01):
 * a hymn setting with orchestra, an anthem with brass. It then also appears wherever the app
 * asks for the pieces of the category Choir (Archive filter, the piece fields of a service,
 * the practice page: api/practice-lib.php, ppChoirWorkSql).
 *
 * Not for hymns and liturgy: nearly every hymn tune has an Octavo, and the Choir list would
 * more than double. Their categories are left out here.
 *
 * No imports, so the tests can load it in Node.
 */

const lc = (s) => String(s ?? '').trim().toLowerCase();

/** Is this file type name the choir score? ("Chorsatz" is the name before 09/2026.) */
export function isOctavoTypeName(name) {
    return ['octavo', 'chorsatz'].includes(lc(name));
}

/**
 * Does the Octavo rule apply to a piece of this category? Not to Choir itself (nothing to add),
 * not to HymnTune, not to Liturgy and its subcategories ("Liturgy (Communion)" …).
 */
export function octavoRuleAppliesToCategory(categoryName) {
    const n = lc(categoryName);
    if (!n) return false;
    if (n === 'choir' || n === 'hymntune' || n === 'gregorian chant') return false;
    if (n === 'liturgy' || /^liturgy\s*[(+\-–:]/.test(n)) return false;
    return true;
}

/**
 * IDs (as strings) of the pieces that count as choir pieces because of an Octavo file.
 *
 * @param {Object}   o
 * @param {Array}    o.works       pieces
 * @param {Array}    o.files       Files rows (WorksID, FileTypes = id of the type)
 * @param {Array}    o.fileTypes   FileTypes rows (id | TypeID | FileTypesID, Type)
 * @param {Array}    o.categories  Category rows (id | CategoryID, Category)
 * @param {Function} [o.workId]        reads the id of a piece
 * @param {Function} [o.workCategory]  reads the category id of a piece
 * @returns {Set<string>}
 */
export function octavoChoirWorkIds({ works, files, fileTypes, categories, workId, workCategory } = {}) {
    const idOf = workId || ((w) => w?.id ?? w?.WorksID);
    const catOf = workCategory || ((w) => w?.CategoryID);
    const octavoTypes = new Set((fileTypes || [])
        .filter(t => isOctavoTypeName(t?.Type))
        .map(t => String(t.id ?? t.TypeID ?? t.FileTypesID)));
    const out = new Set();
    if (!octavoTypes.size) return out;
    const withOctavo = new Set();
    for (const f of (files || [])) {
        if (octavoTypes.has(String(f?.FileTypes ?? ''))) withOctavo.add(String(f.WorksID));
    }
    if (!withOctavo.size) return out;
    const applies = new Map((categories || []).map(c => [String(c?.CategoryID ?? c?.id ?? ''), octavoRuleAppliesToCategory(c?.Category)]));
    for (const w of (works || [])) {
        const id = String(idOf(w) ?? '');
        if (id && withOctavo.has(id) && applies.get(String(catOf(w) ?? '')) === true) out.add(id);
    }
    return out;
}
