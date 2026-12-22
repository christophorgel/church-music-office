/**
 * /src/core/liturgical-date.js
 *
 * Liturgisches Datum eines Dienstes: Die Samstags-Vorabendmesse (Messe, Sa ab 15:00) feiert
 * schon den Sonntag → Lesungen, USCCB-Link, Gospel Verse, Reading Number, Anlass und
 * Festtags-Felder richten sich nach dem Sonntag. Ausnahme: Karsamstag (Osternacht bleibt
 * HOLY_SATURDAY). Anzeige, Mails und Kalender nutzen weiter das echte Datum.
 */
import { LiturgicalCalendar } from '/modules/Services/LiturgicalCalendar.js';
import { isDay, weekdayOf, addDays } from '/src/core/parish-time.js';

const MASS_TYPE = 1;

function liturgicalDate(datum, uhrzeit, typCode) {
    const iso = String(datum || '').slice(0, 10);
    if (!isDay(iso) || Number(typCode) !== MASS_TYPE) return iso;
    if (weekdayOf(iso) !== 6 || String(uhrzeit || '').slice(0, 5) < '15:00') return iso;
    if (LiturgicalCalendar.getFeastCodeForDate(iso) === 'HOLY_SATURDAY') return iso;
    return addDays(iso, 1);
}

/** Dasselbe fuer einen Dienste-Datensatz (Felder Datum/Uhrzeit/Auswahl, auch unter .fields). */
export function liturgicalDateOfRecord(rec) {
    const f = rec?.fields || rec || {};
    return liturgicalDate(f.Datum ?? rec?.datum, f.Uhrzeit ?? rec?.uhrzeit, f.Auswahl ?? rec?.typCode);
}
