/**
 * /src/core/choir-season.js
 * Eine Quelle der Wahrheit für die Chorsaison. Saison-Definition kommt aus dem „Church Choir":
 * SeasonStart (z.B. 09-01) → SeasonEnd (z.B. CORPUS_CHRISTI = Ostern + 63 Tage, auf Sonntag
 * verlegter US-Termin). Saison: 1. Sept → Corpus Christi (Folgejahr); dazwischen Pause.
 */

import { LiturgicalCalculator } from './LiturgicalCalculator.js';
import { addDays } from './parish-time.js';

/** Corpus Christi (USA, auf Sonntag verlegt) = Ostern + 63 Tage, 'YYYY-MM-DD'. */
export function corpusChristiISO(year) {
    return addDays(LiturgicalCalculator.computeEaster(year), 63);
}

/** Saison-Konfig aus den (rohen) Choir-Records lesen: { startMD, endKey }. */
function getSeasonConfig(choirs) {
    const list = (choirs || []).map(c => c.fields || c);
    const cc = list.find(r => /church choir/i.test(r.Name || ''))
        || list.find(r => r.SeasonStart && !(r.IgnoreSeason === true || r.IgnoreSeason === 1));
    const start = String(cc?.SeasonStart || '09-01').slice(-5);   // MM-DD (akzeptiert YYYY-MM-DD oder MM-DD)
    return { startMD: start, endKey: String(cc?.SeasonEnd || 'CORPUS_CHRISTI') };
}

