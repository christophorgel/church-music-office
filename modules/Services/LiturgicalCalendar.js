/**
 * /modules/Kantoren/LiturgicalCalendar.js
 * Berechnet bewegliche Feiertage und Zeiträume (Fastenzeit, Karwoche).
 */

import { dayOf, addDays, daysBetween, weekdayOf, nextWeekday } from '/src/core/parish-time.js';
import { LiturgicalCalculator } from '/src/core/LiturgicalCalculator.js';

export const LiturgicalCalendar = {

    // --- OSTERFORMEL (Gauss) ---
    getEasterDate(year) {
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
    },

    // --- FEITERTAGE BERECHNEN ---
    getAshWednesday(year) {
        const easter = this.getEasterDate(year);
        return addDays(easter, -46);
    },

    getPalmSunday(year) {
        const easter = this.getEasterDate(year);
        return addDays(easter, -7);
    },

    getThanksgivingDate(year) {
        // Erster Donnerstag im November + 3 Wochen
        const firstThursday = nextWeekday(dayOf(year, 11, 1), 4);
        return addDays(firstThursday, 21);
    },

    // --- ZEITRÄUME PRÜFEN ---

    // Prüft "Fastenzeit" (Aschermittwoch bis Ostern)
    // Wir nutzen das für Stations of the Cross (Freitags)
    isLent(isoDate) {
        const year = parseInt(isoDate.slice(0, 4));
        const ashWed = this.getAshWednesday(year);
        const easter = this.getEasterDate(year);
        return isoDate >= ashWed && isoDate < easter;
    },

    // Prüft "Karwoche" (Palmsonntag bis Ostern)
    isHolyWeek(isoDate) {
        const year = parseInt(isoDate.slice(0, 4));
        const palmSun = this.getPalmSunday(year);
        const easter = this.getEasterDate(year);
        return isoDate >= palmSun && isoDate < easter;
    },

    isHolySaturday(isoDate) {
        const year = parseInt(isoDate.slice(0, 4));
        const easterISO = this.getEasterDate(year);
        const holySaturday = addDays(easterISO, -1);
        return isoDate === holySaturday;
    },

    isAdvent(isoDate) {
        const year = parseInt(isoDate.slice(0, 4));
        // 1. Advent = 4. Sonntag vor Weihnachten (zwischen 27.11 und 03.12)
        const advent1ISO = LiturgicalCalculator.computeAdvent1(year);
        const christmasEve = dayOf(year, 12, 24);
        return isoDate >= advent1ISO && isoDate <= christmasEve;
    },

    isChoirSeason(isoDate) {
        const year = parseInt(isoDate.slice(0, 4));
        const month = parseInt(isoDate.slice(5, 7));
        const easterISO = this.getEasterDate(year);
        const endOfSeasonISO = addDays(easterISO, 63); // Sonntag nach Fronleichnam

        if (month >= 9) return true;
        if (month < 9) return isoDate <= endOfSeasonISO;
        return false;
    },

    // --- FEAST CODE FÜR EIN DATUM ---
    // Rückgabe: 'ASH_WEDNESDAY' | 'HOLY_THURSDAY' | 'GOOD_FRIDAY' | 'HOLY_SATURDAY' | 'EASTER_SUNDAY' | 'PENTECOST' | 'CORPUS_CHRISTI' | 'OUR_LADY_OF_SORROWS' | 'CHRISTMAS' | null
    // Verwendet von Layout-Feldern mit visibleWhen.feast (z.B. Sequenz, Distribution of Ashes,
    // Mass of the Lord's Supper am Gründonnerstag, Lord's Passion am Karfreitag) und vom
    // PlanGenerator (kein reguläre Vorabendmesse am Karsamstag → Osternacht ersetzt sie).
    // CHRISTMAS gilt nur für den 25.12. (die plan-tragende 12am-Hauptmesse) — die Vigil-Messen
    // am 24.12. (4/6/8pm) öffnen via linked-mass dieselbe Hauptmesse und erben so das Template,
    // ohne dass eine etwaige Vormittagsmesse am 24.12. (4. Adventssonntag) fälschlich Weihnachten wird.
    getFeastCodeForDate(isoDate) {
        if (!isoDate) return null;
        const year = parseInt(isoDate.slice(0, 4));
        if (!Number.isFinite(year)) return null;

        const easter = this.getEasterDate(year);
        if (isoDate === addDays(easter, -46)) return 'ASH_WEDNESDAY';
        if (isoDate === addDays(easter, -3)) return 'HOLY_THURSDAY';
        if (isoDate === addDays(easter, -2)) return 'GOOD_FRIDAY';
        if (isoDate === addDays(easter, -1)) return 'HOLY_SATURDAY';
        if (isoDate === easter) return 'EASTER_SUNDAY';
        if (isoDate === addDays(easter, 49)) return 'PENTECOST';
        // USA: Fronleichnam wird auf den Sonntag (Ostern + 63) verlegt, nicht Do (+60).
        if (isoDate === addDays(easter, 63)) return 'CORPUS_CHRISTI';
        if (isoDate === `${year}-09-15`) return 'OUR_LADY_OF_SORROWS';
        if (isoDate === `${year}-12-25`) return 'CHRISTMAS';
        return null;
    },

    // --- DATE CODE PARSER ---
    resolveDateCode(dateCode, year) {
        if (!dateCode) return null;
        const code = String(dateCode).trim();
        const easterISO = this.getEasterDate(year);

        if (code.includes('ASH_WEDNESDAY')) return addDays(easterISO, -46);
        if (code.includes('HOLY_WEDNESDAY')) return addDays(easterISO, -4);
        if (code.includes('HOLY_THURSDAY')) return addDays(easterISO, -3);
        if (code.includes('GOOD_FRIDAY')) return addDays(easterISO, -2);
        if (code.includes('HOLY_SATURDAY')) return addDays(easterISO, -1);
        if (code.includes('EASTER_SUNDAY')) return easterISO;
        if (code.includes('THANKSGIVING')) return this.getThanksgivingDate(year);

        if (code.includes('ANNUNCIATION')) {
            const march25 = `${year}-03-25`;
            const diffDays = daysBetween(easterISO, march25);   // March 25 minus Easter, in days
            // March 25 falls in Holy Week (Easter-7) or Easter Octave (Easter+7) → transfer to Easter+8
            if (diffDays >= -7 && diffDays <= 7) return addDays(easterISO, 8);
            // March 25 falls on a Lenten Sunday → transfer to March 26
            if (weekdayOf(march25) === 0) return `${year}-03-26`;
            return march25;
        }

        const fixedMatch = code.match(/^(\d{2})\.(\d{2})\./);
        if (fixedMatch) {
            const day = fixedMatch[1];
            const month = fixedMatch[2];
            return `${year}-${month}-${day}`;
        }
        return null;
    }
};