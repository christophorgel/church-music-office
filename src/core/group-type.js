/**
 * /src/core/group-type.js
 * Choir oder Ensemble (Choirs.GroupType, Migration 174). Ein Ensemble (z. B. Parish Ensemble 8:30)
 * heisst im Dienst „Ensemble" statt „Choir" und bekommt keine Chorvorschlaege.
 */
import { dataService } from '/src/core/data-service.js';

const idOf = c => String(c?.id ?? c?.ChoirsID ?? c?.ChoirID ?? '');

export function isEnsemble(choir) {
    return String(choir?.GroupType ?? choir?.fields?.GroupType ?? '').toLowerCase() === 'ensemble';
}

/** IDs aller Ensembles (Default: Choirs-Cache). */
export function ensembleIdSet(choirs = dataService.get('Choirs') || []) {
    return new Set(choirs.filter(isEnsemble).map(idOf));
}

/** Nur die echten Chöre einer ID-Liste (für Chorvorschläge). */
export function onlyChoirIds(ids, ens = ensembleIdSet()) {
    return (ids || []).map(String).filter(id => !ens.has(id));
}

/** „Choir", „Ensemble" oder „Choir / Ensemble" (gemischt oder nichts gewählt) für eine ID-Liste. */
export function groupNoun(ids, ens = ensembleIdSet()) {
    const list = (ids || []).map(String);
    if (!list.length) return 'Choir / Ensemble';
    const n = list.filter(id => ens.has(id)).length;
    return n === 0 ? 'Choir' : n === list.length ? 'Ensemble' : 'Choir / Ensemble';
}
