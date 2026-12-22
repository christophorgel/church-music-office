/**
 * /src/core/LiturgicalCalculator.js
 *
 * Berechnet alle liturgischen Daten für ein gegebenes Jahr:
 * - Osterdatum (Computus-Algorithmus)
 * - Bewegliche Feste (Aschermittwoch, Pfingsten, Advent, etc.)
 * - Lesejahr-Zyklus (A, B, C)
 * - Datum-zu-Feast Mapping
 */

import { dayOf, addDays, daysBetween, weekdayOf, nextWeekday, prevWeekday, parseDay } from './parish-time.js';


// ============================================================
// KONSTANTEN
// ============================================================

/**
 * Feste Daten im Kirchenjahr (MM-DD Format)
 */
const FIXED_FEASTS = {
    '01-01': { feast: 'Solemnity of Mary', rank: 'SOLEMNITY', color: 'White' },
    '01-06': { feast: 'Epiphany', rank: 'SOLEMNITY', color: 'White' },
    '02-02': { feast: 'Presentation of the Lord', rank: 'FEAST', color: 'White' },
    '03-19': { feast: 'St. Joseph', rank: 'SOLEMNITY', color: 'White' },
    '03-25': { feast: 'Annunciation', rank: 'SOLEMNITY', color: 'White' },
    '06-24': { feast: 'Birth of John the Baptist', rank: 'SOLEMNITY', color: 'White' },
    '06-29': { feast: 'Saints Peter & Paul', rank: 'SOLEMNITY', color: 'Red' },
    '08-06': { feast: 'Transfiguration', rank: 'FEAST', color: 'White' },
    '08-15': { feast: 'Assumption', rank: 'SOLEMNITY', color: 'White' },
    '09-14': { feast: 'Exaltation of the Holy Cross', rank: 'FEAST', color: 'Red' },
    '09-15': { feast: 'Our Lady of Sorrows', rank: 'MEMORIAL', color: 'White' },
    '11-01': { feast: 'All Saints Day', rank: 'SOLEMNITY', color: 'White' },
    '11-02': { feast: 'All Souls Day', rank: 'COMMEMORATION', color: 'Purple' },
    '11-09': { feast: 'Dedication Lateran Basilica', rank: 'FEAST', color: 'White' },
    '12-08': { feast: 'Immaculate Conception', rank: 'SOLEMNITY', color: 'White' },
    '12-12': { feast: 'Our Lady of Guadalupe', rank: 'FEAST', color: 'White' },
    '12-24': { feast: 'The Nativity (Vigil)', rank: 'SOLEMNITY', color: 'White' },
    '12-25': { feast: 'The Nativity (Christmas)', rank: 'SOLEMNITY', color: 'White' },
    '12-26': { feast: 'St. Stephen', rank: 'FEAST', color: 'Red' },
    '12-27': { feast: 'St. John the Evangelist', rank: 'FEAST', color: 'White' },
    '12-28': { feast: 'Holy Innocents', rank: 'FEAST', color: 'Red' },
    '12-31': { feast: 'New Year\'s Eve', rank: 'WEEKDAY', color: 'White' }
};

/**
 * Rang-Hierarchie (höher = wichtiger)
 */
const RANK_PRIORITY = {
    'SOLEMNITY': 10,
    'FEAST': 8,
    'MEMORIAL': 6,
    'OPTIONAL_MEMORIAL': 4,
    'COMMEMORATION': 3,
    'WEEKDAY': 1
};

// ============================================================
// OSTER-BERECHNUNG (Computus)
// ============================================================
// Alle Tage sind 'YYYY-MM-DD'-Strings (parish-time.js): Kalendertage, ohne Date und ohne Zeitzone.

/**
 * Berechnet das Osterdatum nach dem Computus-Algorithmus
 * @param {number} year - Das Jahr
 * @returns {string} - Ostersonntag, 'YYYY-MM-DD'
 */
function computeEaster(year) {
    // Anonymous Gregorian algorithm
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;

    return dayOf(year, month, day);
}

/**
 * Berechnet den ersten Adventssonntag
 * @param {number} year - Das Jahr
 * @returns {string} - 1. Advent, 'YYYY-MM-DD'
 */
function computeAdvent1(year) {
    // 1. Advent = 4. Sonntag vor Weihnachten = der Sonntag zwischen 27. Nov und 3. Dez
    return addDays(prevWeekday(dayOf(year, 12, 25), 0, { strict: true }), -21);
}

/**
 * Berechnet das Lesejahr (A, B, C)
 * Zyklus beginnt am 1. Advent
 * @param {number} year - Das Jahr
 * @param {string} day - Optional: Spezifischer Tag 'YYYY-MM-DD'
 * @returns {string} - 'A', 'B', oder 'C'
 */
function computeCycle(year, day = null) {
    let liturgicalYear = year;

    if (day && day >= computeAdvent1(year)) {
        liturgicalYear = year + 1;
    }

    // 2026 → A, 2027 → B, 2028 → C
    const cycles = ['A', 'B', 'C'];
    return cycles[(((liturgicalYear - 2026) % 3) + 3) % 3];
}

// ============================================================
// BEWEGLICHE FESTE
// ============================================================

/**
 * Berechnet alle beweglichen Feste für ein Jahr
 * @param {number} year - Das Jahr
 * @returns {Object} - Map von ISO-Datum zu Fest-Info
 */
function computeMoveableFeasts(year) {
    const easter = computeEaster(year);
    const feasts = {};
    const e = (days) => addDays(easter, days);

    // Fastenzeit & Ostern
    feasts[e(-46)] = { feast: 'Ash Wednesday', rank: 'SPECIAL', color: 'Purple', season: 'LENT' };
    feasts[e(-42)] = { feast: '1st Sunday of Lent', rank: 'SUNDAY', color: 'Purple', season: 'LENT' };
    feasts[e(-35)] = { feast: '2nd Sunday of Lent', rank: 'SUNDAY', color: 'Purple', season: 'LENT' };
    feasts[e(-28)] = { feast: '3rd Sunday of Lent', rank: 'SUNDAY', color: 'Purple', season: 'LENT' };
    feasts[e(-21)] = { feast: '4th Sunday of Lent', rank: 'SUNDAY', color: 'Rose', season: 'LENT' };
    feasts[e(-14)] = { feast: '5th Sunday of Lent', rank: 'SUNDAY', color: 'Purple', season: 'LENT' };
    feasts[e(-7)] = { feast: 'Palm Sunday', rank: 'SOLEMNITY', color: 'Red', season: 'HOLY_WEEK' };
    feasts[e(-3)] = { feast: 'Holy Thursday', rank: 'TRIDUUM', color: 'White', season: 'HOLY_WEEK' };
    feasts[e(-2)] = { feast: 'Good Friday', rank: 'TRIDUUM', color: 'Red', season: 'HOLY_WEEK' };
    feasts[e(-1)] = { feast: 'Holy Saturday', rank: 'TRIDUUM', color: 'White', season: 'HOLY_WEEK' };
    feasts[easter] = { feast: 'Easter Sunday', rank: 'SOLEMNITY', color: 'White', season: 'EASTER' };

    // Osterzeit
    feasts[e(7)] = { feast: '2nd Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(14)] = { feast: '3rd Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(21)] = { feast: '4th Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(28)] = { feast: '5th Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(35)] = { feast: '6th Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(39)] = { feast: 'Ascension of the Lord', rank: 'SOLEMNITY', color: 'White', season: 'EASTER' };
    feasts[e(42)] = { feast: '7th Sunday of Easter', rank: 'SUNDAY', color: 'White', season: 'EASTER' };
    feasts[e(49)] = { feast: 'Pentecost Sunday', rank: 'SOLEMNITY', color: 'Red', season: 'EASTER' };

    // Nach Pfingsten
    feasts[e(56)] = { feast: 'Trinity Sunday', rank: 'SOLEMNITY', color: 'White', season: 'ORDINARY' };
    // USA: Fronleichnam auf den Sonntag (Ostern + 63) verlegt, nicht Do (+60).
    feasts[e(63)] = { feast: 'Most Holy Body & Blood', rank: 'SOLEMNITY', color: 'White', season: 'ORDINARY' };

    // Advent
    const advent1 = computeAdvent1(year);
    feasts[advent1] = { feast: '1st Sunday of Advent', rank: 'SUNDAY', color: 'Purple', season: 'ADVENT' };
    feasts[addDays(advent1, 7)] = { feast: '2nd Sunday of Advent', rank: 'SUNDAY', color: 'Purple', season: 'ADVENT' };
    feasts[addDays(advent1, 14)] = { feast: '3rd Sunday of Advent', rank: 'SUNDAY', color: 'Rose', season: 'ADVENT' };
    feasts[addDays(advent1, 21)] = { feast: '4th Sunday of Advent', rank: 'SUNDAY', color: 'Purple', season: 'ADVENT' };

    // Weihnachtszeit
    feasts[computeHolyFamilySunday(year)] = { feast: 'Holy Family', rank: 'FEAST', color: 'White', season: 'CHRISTMAS' };

    // Taufe des Herrn (Sonntag nach Epiphanie, oder 7. Januar wenn Epiphanie am Sonntag)
    feasts[computeBaptismOfLord(year)] = { feast: 'Baptism of the Lord', rank: 'FEAST', color: 'White', season: 'CHRISTMAS' };

    // Christ the King (letzter Sonntag vor Advent)
    feasts[addDays(advent1, -7)] = { feast: 'Christ the King', rank: 'SOLEMNITY', color: 'White', season: 'ORDINARY' };

    return feasts;
}

/**
 * Berechnet den Sonntag der Heiligen Familie
 * (Sonntag in der Weihnachtsoktav, oder 30. Dez wenn Weihnachten am Sonntag)
 * @returns {string} 'YYYY-MM-DD'
 */
function computeHolyFamilySunday(year) {
    const christmas = dayOf(year, 12, 25);
    // Weihnachten ist Sonntag → Heilige Familie am 30. Dezember, sonst der Sonntag danach
    return weekdayOf(christmas) === 0 ? dayOf(year, 12, 30) : nextWeekday(christmas, 0);
}

/**
 * Berechnet alle Sonntage im Jahreskreis (Ordinary Time)
 * @param {number} year - Das Jahr
 * @returns {Object} - Map von ISO-Datum zu Fest-Info
 */
function computeOrdinaryTimeSundays(year) {
    const feasts = {};
    const easter = computeEaster(year);
    const advent1 = computeAdvent1(year);
    const baptism = computeBaptismOfLord(year);
    const sunday = (n) => ({
        feast: `${getOrdinal(n)} Sunday in Ordinary Time`, rank: 'SUNDAY', color: 'Green', season: 'ORDINARY', weekNumber: n,
    });

    // Erste Phase: Nach Taufe des Herrn bis Aschermittwoch
    const ashWednesday = addDays(easter, -46);
    let sundayNum = 2; // Beginnt mit 2nd Sunday OT
    for (let d = addDays(baptism, 7); d < ashWednesday; d = addDays(d, 7)) {
        feasts[d] = sunday(sundayNum++);
    }

    // Zweite Phase: Nach Pfingsten bis Christ the King. Trinity = Pfingsten + 7, Corpus Christi
    // (USA) = Pfingsten + 14 (So); der erste reguläre Sonntag folgt erst danach: Pfingsten + 21.
    // Die Wochennummer zählt rückwärts von Christ the King (immer Woche 34).
    const pentecost = addDays(easter, 49);
    const christKing = addDays(advent1, -7);
    const first = addDays(pentecost, 21);
    sundayNum = 34 - Math.ceil(daysBetween(first, christKing) / 7);
    for (let d = first; d < christKing; d = addDays(d, 7)) {
        feasts[d] = sunday(sundayNum++);
    }

    return feasts;
}

/** Taufe des Herrn: der Sonntag nach Epiphanie (6. Jan), am 7. wenn der 6. ein Sonntag ist. */
function computeBaptismOfLord(year) {
    const epiphany = dayOf(year, 1, 6);
    return weekdayOf(epiphany) === 0 ? dayOf(year, 1, 7) : nextWeekday(epiphany, 0);
}

function getOrdinal(n) {
    const ordinals = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th',
        '11th', '12th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th',
        '21st', '22nd', '23rd', '24th', '25th', '26th', '27th', '28th', '29th', '30th',
        '31st', '32nd', '33rd', '34th'];
    return ordinals[n] || `${n}th`;
}

// ============================================================
// HAUPTFUNKTIONEN
// ============================================================

/**
 * Gibt alle liturgischen Daten für ein Jahr zurück
 * @param {number} year - Das Jahr
 * @returns {Object} - Map von ISO-Datum zu Fest-Info
 */
function getYearCalendar(year) {
    const calendar = {};

    // 1. Bewegliche Feste
    const moveable = computeMoveableFeasts(year);
    Object.assign(calendar, moveable);

    // 2. Sonntage im Jahreskreis
    const ordinarySundays = computeOrdinaryTimeSundays(year);
    Object.assign(calendar, ordinarySundays);

    // 3. Feste Feiertage
    for (const [mmdd, feast] of Object.entries(FIXED_FEASTS)) {
        const isoDate = `${year}-${mmdd}`;
        // Nur hinzufügen wenn nicht schon ein höherrangiges Fest existiert
        if (!calendar[isoDate] || RANK_PRIORITY[feast.rank] > RANK_PRIORITY[calendar[isoDate].rank]) {
            calendar[isoDate] = { ...feast, season: getSeason(isoDate, year) };
        }
    }

    return calendar;
}

/**
 * Bestimmt die liturgische Jahreszeit für einen Tag 'YYYY-MM-DD' (der Weihnachtszeit gehören
 * der 25.–31. Dezember und der 1. Januar bis zur Taufe des Herrn).
 */
function getSeason(isoDate, year) {
    const day = parseDay(isoDate);
    if (!day) return '';
    const easter = computeEaster(year);
    const ashWednesday = addDays(easter, -46);
    const pentecost = addDays(easter, 49);

    if (day >= dayOf(year, 12, 25) || day <= computeBaptismOfLord(year)) return 'CHRISTMAS';
    if (day >= computeAdvent1(year)) return 'ADVENT';
    if (day >= ashWednesday && day < easter) return 'LENT';
    if (day >= easter && day <= pentecost) return 'EASTER';
    return 'ORDINARY';
}

/**
 * Holt liturgische Daten für ein spezifisches Datum
 * @param {string} isoDate - Datum im ISO-Format (YYYY-MM-DD)
 * @returns {Object|null} - Fest-Info oder null
 */
function getDateInfo(isoDate) {
    const year = parseInt(isoDate.slice(0, 4));
    const calendar = getYearCalendar(year);
    return calendar[isoDate] || null;
}

// ============================================================
// EXPORT
// ============================================================

export const LiturgicalCalculator = {
    computeEaster,
    computeAdvent1,
    computeCycle,
    computeMoveableFeasts,
    computeOrdinaryTimeSundays,
    getYearCalendar,
    getDateInfo,
    getSeason,
    FIXED_FEASTS,
    RANK_PRIORITY
};

/**
 * Schnell-Helper für Render-Schleifen: gibt die liturgische Jahreszeit
 * für ein YYYY-MM-DD zurück (ADVENT/CHRISTMAS/LENT/EASTER/ORDINARY) oder ''.
 * @param {string} iso
 * @returns {string}
 */
export function liturgicalSeason(iso) {
    if (!iso || typeof iso !== 'string' || iso.length < 10) return '';
    const year = parseInt(iso.slice(0, 4), 10);
    if (!year) return '';
    try {
        return getSeason(iso, year) || '';
    } catch {
        return '';
    }
}

export default LiturgicalCalculator;
