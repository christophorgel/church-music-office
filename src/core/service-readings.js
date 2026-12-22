/**
 * /src/core/service-readings.js
 *
 * The readings of one service. A service gets its readings from the liturgical calendar when it
 * is created (LiturgicalCalendar, one citation per feast and lectionary cycle), and keeps its
 * own copy in Dienste. That copy can be changed in the service dialog: a votive Mass has other
 * readings than the day, and a Sunday may use the short form of a reading.
 *
 * This module says what the calendar has for a service and which of the service's readings
 * differ from it. It reads nothing itself: the caller passes the calendar entry.
 */

/** The readings in the sidebar of the service dialog, in the order they are shown. */
export const READING_FIELDS = [
  { elId: 'L1', dbKey: 'Lesung 1', calendarKey: 'L1', label: '1st Reading' },
  { elId: 'PsalmText', dbKey: 'Psalm', calendarKey: 'Psalm', label: 'Psalm Text' },
  { elId: 'L2', dbKey: 'Lesung 2', calendarKey: 'L2', label: '2nd Reading' },
  { elId: 'Ev', dbKey: 'Evangelium', calendarKey: 'Gospel', label: 'Gospel' },
];

/** The Gospel verse of a service that has one of its own (Dienste), see ownGospelVerse(). */
export const GOSPEL_VERSE_KEY = 'Gospel Verse';

const text = value => (value === null || value === undefined ? '' : String(value).trim());

/** Two citations are the same when they differ only in spacing, case or the kind of dash. */
export function sameCitation(a, b) {
  const plain = value => text(value).replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').toLowerCase();
  return plain(a) === plain(b);
}

/**
 * What the calendar has for a service: Dienste key → citation. A reading without an entry for
 * the cycle falls back to cycle A, as it does when a service is created
 * (PlanGenerator.fetchAndProcessOrdo). Returns null when there is nothing to compare with: no
 * entry for the day, or one without a Gospel (a calendar row that is not filled in yet).
 */
export function calendarReadings(entry, cycle) {
  if (!entry) return null;
  const readings = {};
  for (const { dbKey, calendarKey } of READING_FIELDS) {
    readings[dbKey] = text(entry[`${calendarKey}_${cycle}`]) || text(entry[`${calendarKey}_A`]);
  }
  return readings.Evangelium ? readings : null;
}

/** The Gospel verse the calendar has for the day in this cycle ('' without one). */
export function calendarGospelVerse(entry, cycle) {
  return text(entry?.[`GospelVerse_${cycle}`]);
}

/** The Dienste keys of the readings in `values` that are not what the calendar has. */
export function readingsChanged(values, calendar) {
  if (!calendar) return [];
  return READING_FIELDS.map(f => f.dbKey).filter(key => !sameCitation(values[key], calendar[key]));
}

/** The readings of a service record as one text: the same text means the same readings. */
export function readingsSignature(record) {
  const fields = record?.fields || record || {};
  return READING_FIELDS.map(f => text(fields[f.dbKey])).join('|');
}

/**
 * Whose Gospel verse a service has. A service with the readings of the day shares the verse of
 * the day, kept in the liturgical calendar for every service of that day. A service with
 * readings of its own (a votive Mass) or a verse of its own keeps its verse to itself, as does
 * one on a day the calendar has no entry for.
 */
export function verseBelongsToDay({ hasCalendar, changedKeys, storedVerse }) {
  return !!hasCalendar && !changedKeys.length && !text(storedVerse);
}

/**
 * The Gospel verse to store on the service for the verse the form shows. A service without a
 * verse of its own shows the one of the calendar, and that one is not stored again.
 */
export function ownGospelVerse(shown, calendarVerse) {
  const verse = text(shown);
  if (!verse || sameCitation(verse, calendarVerse)) return null;
  return verse;
}
