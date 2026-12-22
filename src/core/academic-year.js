/**
 * /src/core/academic-year.js
 * Akademisches Jahr / Saison (Juli–Juni) — die einzige Quelle für alle Auswertungen.
 *
 * "Dieses Jahr" bedeutet in dieser App IMMER das akademische Jahr (1. Juli – 30. Juni),
 * nicht das Kalenderjahr. Budget, Jahresplanung, Finanzbericht, Jahreskalender und Insights nutzen
 * diesen Helper.
 *
 * Der Stichtag ist ein Tag der Pfarrei ('YYYY-MM-DD', Standard: parishToday()). Ein Date gilt als
 * Moment und zählt mit dem Tag, auf den er in der Pfarrei fällt — nie mit dem Tag des Browsers.
 * Importiert nur ./parish-time.js, damit node-Tests die Datei laden.
 */

import { parishToday, parishNow, parseDay, dayParts, dayOf, addDays } from './parish-time.js';

const ACADEMIC_YEAR_START_MONTH = 7; // Juli (1-basiert)

/** Der Stichtag als 'YYYY-MM-DD': ein Tag bleibt, ein Date/Zeitstempel wird zum Tag der Pfarrei. */
function refDay(ref) {
    if (ref === undefined || ref === null || ref === '') return parishToday();
    if (ref instanceof Date || typeof ref === 'number') return parishNow(ref).day;
    const day = parseDay(ref);
    if (!day) throw new TypeError(`Not a day: ${JSON.stringify(ref)}`);
    return day;
}

/**
 * Das akademische Jahr mit Startjahr y (2026 = 2026/2027).
 * @param {number} startYear
 * @returns {{ since: string, until: string, label: string, startYear: number }}
 *   since = 1. Juli, until = 30. Juni, label "2026/2027"
 */
export function academicYearStarting(startYear) {
    const y = Number(startYear);
    if (!Number.isInteger(y)) throw new TypeError(`Not a year: ${JSON.stringify(startYear)}`);
    return {
        since: dayOf(y, ACADEMIC_YEAR_START_MONTH, 1),                     // 1. Juli
        until: addDays(dayOf(y + 1, ACADEMIC_YEAR_START_MONTH, 1), -1),    // 30. Juni
        label: `${y}/${y + 1}`,
        startYear: y,
    };
}

/**
 * Das akademische Jahr, in dem ein Tag liegt.
 * @param {string|Date|number} [ref] Tag der Pfarrei (default: heute) oder ein Moment
 * @returns {{ since: string, until: string, label: string, startYear: number }}
 */
export function academicYear(ref) {
    const { year, month } = dayParts(refDay(ref));
    return academicYearStarting(month >= ACADEMIC_YEAR_START_MONTH ? year : year - 1);
}
