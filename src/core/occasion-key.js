/**
 * /src/core/occasion-key.js
 * Kanonischer, lesejahr-unabhaengiger liturgischer Anlass-Schluessel.
 *
 *   'ORDINARY/02'          = 2. Sonntag im Jahreskreis
 *   'ADVENT/01'            = 1. Adventssonntag
 *   'FEAST/CORPUS_CHRISTI' = benanntes Fest
 *
 * Phase 1 nutzt die Ordner-Ableitung (Import aus church/Ademar/),
 * Phase 2 deriveOccasionFromDate() via LiturgicalCalculator fuer die
 * Chorvorschlaege im Service-Modal.
 */

import { LiturgicalCalculator } from '/src/core/LiturgicalCalculator.js';
import { parseDay, addDays, weekdayOf } from '/src/core/parish-time.js';

/**
 * Parst einen Ademar-Ordnernamen wie "2 OT A".
 * @returns {{occasionKey:string, cycle:string, season:string, week:number}|null}
 */
export function parseAdemarFolder(folder) {
    const m = String(folder || '').trim().match(/^(\d{1,2})\s+OT\s+([ABC])$/i);
    if (!m) return null;
    const week = parseInt(m[1], 10);
    return {
        occasionKey: `ORDINARY/${String(week).padStart(2, '0')}`,
        cycle: m[2].toUpperCase(),
        season: 'ORDINARY',
        week,
    };
}

/** Englischer Ordinal-Suffix: 1→1st, 2→2nd, 3→3rd, 4→4th … */
function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * Menschenlesbares Label fuer einen occasion_key (Englisch — /church ist English-only).
 * @param {string} occasionKey
 * @returns {string}
 */
function occasionLabel(occasionKey) {
    const key = String(occasionKey || '');
    const ord = (re, fn) => { const m = key.match(re); return m ? fn(parseInt(m[1], 10)) : null; };
    return (
        ord(/^ORDINARY\/(\d{2})$/, n => `${ordinal(n)} Sunday in Ordinary Time`) ??
        ord(/^ADVENT\/(\d{2})$/, n => `${ordinal(n)} Sunday of Advent`) ??
        ord(/^LENT\/(\d{2})$/, n => `${ordinal(n)} Sunday of Lent`) ??
        ord(/^EASTER\/(\d{2})$/, n => (n === 1 ? 'Easter Sunday' : `${ordinal(n)} Sunday of Easter`)) ??
        (key.match(/^FEAST\/(.+)$/)?.[1].replace(/_/g, ' ') ?? null) ??
        key
    );
}

/**
 * Baut aus einem LiturgicalCalculator-getDateInfo-Eintrag den occasion_key.
 * Deckt Jahreskreis-Sonntage (weekNumber) sowie die Sonntage in Advent/Fastenzeit/
 * Osterzeit (aus dem feast-Namen) ab. Andere Tage → null.
 * @returns {string|null}
 */
function occasionKeyFromInfo(info) {
    if (!info) return null;
    if (info.season === 'ORDINARY' && info.weekNumber) {
        return `ORDINARY/${String(info.weekNumber).padStart(2, '0')}`;
    }
    const feast = String(info.feast || '');
    const pad = (n) => String(n).padStart(2, '0');
    if (info.season === 'LENT') {
        const m = feast.match(/^(\d+)\w*\s+Sunday\s+of\s+Lent$/i);
        if (m) return `LENT/${pad(+m[1])}`;
    } else if (info.season === 'ADVENT') {
        const m = feast.match(/^(\d+)\w*\s+Sunday\s+of\s+Advent$/i);
        if (m) return `ADVENT/${pad(+m[1])}`;
    } else if (info.season === 'EASTER') {
        if (/^Easter\s+Sunday$/i.test(feast)) return 'EASTER/01';
        const m = feast.match(/^(\d+)\w*\s+Sunday\s+of\s+Easter$/i);
        if (m) return `EASTER/${pad(+m[1])}`;
    }
    return null;
}

/**
 * Leitet aus einem Dienst-Datum (YYYY-MM-DD) den liturgischen Anlass + Lesejahr ab.
 * Deckt Jahreskreis sowie die Sonntage in Advent/Fastenzeit/Osterzeit ab (LENT/ADVENT/
 * EASTER haben in WorkLiturgicalOccasion eigene Wochen-Keys). Vigilmessen (Sa) werden
 * auf den Folgesonntag gerollt. Tage ohne passenden Wochen-Key → null.
 *
 * @param {string} iso  'YYYY-MM-DD'
 * @returns {{occasionKey:string, cycle:string, label:string}|null}
 */
export function deriveOccasionFromDate(iso) {
    const start = parseDay(typeof iso === 'string' ? iso.slice(0, 10) : null);
    if (!start) return null;
    try {
        for (let add = 0; add <= 6; add++) {
            const day = addDays(start, add);
            const info = LiturgicalCalculator.getDateInfo(day);
            const occasionKey = occasionKeyFromInfo(info);
            if (occasionKey) {
                const cycle = LiturgicalCalculator.computeCycle(Number(day.slice(0, 4)), day);
                return { occasionKey, cycle, label: occasionLabel(occasionKey) };
            }
            // Nur bis zum naechsten Sonntag rollen (Vigil), danach abbrechen
            if (weekdayOf(day) === 0) break;
        }
    } catch (_) { /* ignore */ }
    return null;
}
