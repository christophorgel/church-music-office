/**
 * /src/core/archive-completion/options.js
 * Auswahllisten und Schreibhilfen fuer Werk-Felder ({ value, label }-Listen). Reine
 * Funktionen, die Stammdaten kommen als Parameter herein.
 */

import { categoryId } from '../archive-helpers.js';
import { workId } from './collections.js';

export const VOICING_SUGGESTIONS = ['SATB', 'SAB', 'SA', 'SB', 'SSA', 'SSAA', 'TTBB', 'TB', 'Unison', '2-part', 'SATB div.', 'SATB + organ', 'SATB a cappella'];

// Vorschlaege fuer das Instruments-Feld (Organ +/Piano +). Freitext bleibt moeglich —
// die Liste ist nur eine Schreibhilfe, keine Auswahl.
export const INSTRUMENT_SUGGESTIONS = [
    'Trumpet', 'Trumpet (2)', 'Brass Quartet', 'Brass Quintet', 'Trombone', 'Horn',
    'Flute', 'Oboe', 'Clarinet', 'Violin', 'Viola', 'Cello', 'Double Bass',
    'String Quartet', 'Timpani', 'Percussion', 'Handbells', 'Soprano solo', 'Cantor',
];

// Name der Unterrubrik, in der die Alleluia-Rufe (Refrains) liegen. Dieselbe Quelle wie im
// Detail-Modal (ModalLayoutRenderer): die Rubrik IST der Filter, kein Tag noetig.
const REFRAIN_CATEGORY = 'liturgy (alleluia refrain)';

/** Anzeigename eines Komponisten-Datensatzes („Nachname, Vorname"). */
export function composerLabel(c) {
    const last = (c?.LastName || '').trim();
    const first = (c?.FirstName || '').trim();
    if (last && first && last !== 'Anonymous') return `${last}, ${first}`;
    if (last) return last;
    if (first) return first;
    return 'Unknown';
}

/** Komponisten nach Nachname. */
export function composerOptions(composers) {
    return [...(composers || [])]
        .sort((a, b) => (a.LastName || '').localeCompare(b.LastName || ''))
        .map(c => ({ value: c.ComposerID ?? c.id, label: composerLabel(c) }));
}

/** Anzeigename per ID; leer, wenn die ID ins Leere zeigt. */
export function composerNameById(id, composers) {
    const c = (composers || []).find(x => String(x.ComposerID ?? x.id) === String(id));
    return c ? composerLabel(c) : '';
}

/** Der Sammel-Komponist „Various Composers" ist kein echter Komponist eines Stuecks. */
export function isVariousComposer(id, composers) {
    return id != null && /various/i.test(composerNameById(id, composers));
}

/** Choralmelodien fuer das Tune-Feld, alphabetisch. */
export function tuneOptions(tunes) {
    return [...(tunes || [])]
        .map(t => ({ value: t.TunesID ?? t.id, label: (t.Tune || '').trim() }))
        .filter(o => o.label)
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}

export function languageOptions(languages) {
    return [...(languages || [])]
        .sort((a, b) => (a.Language || '').localeCompare(b.Language || ''))
        .map(l => ({ value: l.LanguageID ?? l.id, label: l.Language || '—' }));
}

/** Auswaehlbare Alleluia-Refrains — alles, was in der Refrain-Rubrik liegt. */
export function refrainOptions(categories, works) {
    const cat = (categories || []).find(c => (c.Category || '').trim().toLowerCase() === REFRAIN_CATEGORY);
    if (!cat) return [];
    const cid = String(categoryId(cat));
    return (works || [])
        .filter(w => String(w.CategoryID) === cid)
        .sort((a, b) => (a.Title || '').localeCompare(b.Title || ''))
        .map(w => ({ value: workId(w), label: w.Title || 'Untitled' }));
}

export function difficultyOptions() {
    return [{ value: '1', label: 'Easy' }, { value: '2', label: 'Medium' }, { value: '3', label: 'Hard' }];
}
