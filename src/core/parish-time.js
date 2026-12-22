/**
 * /src/core/parish-time.js
 * Dates and times of the parish. Every day, month and time of day in the app is the parish's,
 * in its time zone (APP_TIMEZONE, window.appSettings.timeZone). The browser only supplies the
 * current moment, never its own zone, and the server's clock does not stand in either.
 *
 * - A day is a 'YYYY-MM-DD' string, a month 'YYYY-MM', a time of day 'HH:MM'. They are compared,
 *   counted and formatted as strings: no function here takes or returns a Date for a day.
 * - A moment (created_at, LastSeen, CompletedAt, …) meets the parish zone only in parishNow(),
 *   instantDay() and formatInstant().
 *   OLQA: the database clock is NOT UTC. NOW()/CURRENT_TIMESTAMP write the server clock
 *   (window.appSettings.dbTimeZone, Europe/Berlin), PHP date()/gmdate()/church_utc_stamp() write UTC.
 *   So a DATETIME string is read in sourceZone, by default the database clock; pass 'UTC' for
 *   columns PHP writes.
 * - A service (a day and a time) becomes a moment only through eventInstant().
 *
 * Imports nothing, so the phone app and the node tests load it too.
 */

const FALLBACK_ZONE = 'America/Chicago';   // the server's fallback (church_identity() in api/env-loader.php)
const DAY_MS = 86400000;

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = MONTHS_LONG.map(m => m.slice(0, 3));
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_SHORT = WEEKDAYS_LONG.map(w => w.slice(0, 3));

const pad2 = (n) => String(n).padStart(2, '0');

// ============================================================
// THE ZONE
// ============================================================

let warned = false;
const knownZones = new Map();
const partFormatters = new Map();

function isKnownZone(zone) {
    if (!knownZones.has(zone)) {
        let ok = true;
        try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { ok = false; }
        knownZones.set(zone, ok);
    }
    return knownZones.get(zone);
}

/**
 * The parish time zone. Never the browser's: without a usable zone from the server it logs once
 * and uses America/Chicago, as the server does.
 * @returns {string}
 */
export function parishZone() {
    const zone = globalThis.appSettings?.timeZone;
    if (zone && isKnownZone(zone)) return zone;
    if (!warned) {
        warned = true;
        console.error(`[parish-time] No usable parish time zone (${JSON.stringify(zone ?? null)}), using ${FALLBACK_ZONE}`);
    }
    return FALLBACK_ZONE;
}

function wallClock(ms, zone) {
    let fmt = partFormatters.get(zone);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: zone, hourCycle: 'h23',
            year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        });
        partFormatters.set(zone, fmt);
    }
    const p = {};
    for (const { type, value } of fmt.formatToParts(ms)) p[type] = Number(value);
    return { year: p.year, month: p.month, date: p.day, hour: p.hour % 24, minute: p.minute, second: p.second };
}

/** Minutes the zone is ahead of UTC at moment ms (Chicago: -300 in summer, -360 in winter). */
function offsetMinutes(ms, zone) {
    const w = wallClock(ms, zone);
    const asUtc = Date.UTC(w.year, w.month - 1, w.date, w.hour, w.minute, w.second);
    return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

// ============================================================
// NOW
// ============================================================

/**
 * The parish wall clock at a moment (now by default).
 * @param {number|Date} [at] - epoch ms or a Date
 * @param {string} [zone]
 * @returns {{day:string, time:string, year:number, month:number, date:number, weekday:number, hour:number, minute:number, second:number}}
 */
export function parishNow(at = Date.now(), zone = parishZone()) {
    const ms = at instanceof Date ? at.getTime() : Number(at);
    const w = wallClock(ms, zone);
    const day = dayOf(w.year, w.month, w.date);
    return { ...w, day, time: `${pad2(w.hour)}:${pad2(w.minute)}`, weekday: weekdayOf(day) };
}

/** Today in the parish, 'YYYY-MM-DD', optionally shifted by whole days. */
export function parishToday(offsetDays = 0) {
    const today = parishNow().day;
    return offsetDays ? addDays(today, offsetDays) : today;
}

/** This month in the parish, 'YYYY-MM'. */
export function parishMonth() {
    return parishNow().day.slice(0, 7);
}

/** This year in the parish. */
export function parishYear() {
    return parishNow().year;
}

// ============================================================
// DAYS (pure calendar arithmetic, no zone involved)
// ============================================================

// Days since 1970-01-01 and back (H. Hinnant, "chrono-compatible low-level date algorithms").
function dayNumber(y, m, d) {
    y -= m <= 2 ? 1 : 0;
    const era = Math.floor(y / 400);
    const yoe = y - era * 400;
    const doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

function civilFrom(n) {
    const z = n + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const date = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const month = mp < 10 ? mp + 3 : mp - 9;
    return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, date };
}

const dayFromNumber = (n) => { const c = civilFrom(n); return dayOf(c.year, c.month, c.date); };

/** Days in a month (month 1-12). */
export function daysInMonth(year, month) {
    if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Is s a real calendar day written 'YYYY-MM-DD'? */
export function isDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
    if (!m) return false;
    const month = Number(m[2]), date = Number(m[3]);
    return month >= 1 && month <= 12 && date >= 1 && date <= daysInMonth(Number(m[1]), month);
}

/**
 * The day in a stored value: 'YYYY-MM-DD', or a day with a midnight time after it
 * ('2026-10-18T00:00:00.000Z', as older rows have). Anything else, a moment like
 * '2026-10-16 20:15:00' included, is not a day: use instantDay() for those.
 * @returns {string|null}
 */
export function parseDay(value) {
    const s = String(value ?? '');
    const day = s.slice(0, 10);
    if (!isDay(day)) return null;
    const rest = s.slice(10);
    return rest === '' || /^T00:00(:00(\.0+)?)?(Z|[+-]00:?00)?$/.test(rest) ? day : null;
}

/** 'YYYY-MM-DD' from year, month (1-12) and date. */
export function dayOf(year, month, date) {
    return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(date)}`;
}

/** { year, month (1-12), date } of a day. */
export function dayParts(day) {
    const [year, month, date] = String(day).slice(0, 10).split('-').map(Number);
    return { year, month, date };
}

function requireDay(day) {
    const d = parseDay(day);
    if (!d) throw new TypeError(`Not a day: ${JSON.stringify(day)}`);
    return d;
}

function numberOf(day) {
    const { year, month, date } = dayParts(requireDay(day));
    return dayNumber(year, month, date);
}

/** The day n days later (n may be negative). */
export function addDays(day, n) {
    return dayFromNumber(numberOf(day) + n);
}

/** The same date n months later, at most the last day of that month (Jan 31 + 1 → Feb 28/29). */
export function addMonths(day, n) {
    const { year, month, date } = dayParts(requireDay(day));
    const total = year * 12 + (month - 1) + n;
    const y = Math.floor(total / 12), m = total - y * 12 + 1;
    return dayOf(y, m, Math.min(date, daysInMonth(y, m)));
}

/** The same date n years later (Feb 29 → Feb 28). */
export function addYears(day, n) {
    return addMonths(day, 12 * n);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a, b) {
    return numberOf(b) - numberOf(a);
}

/** Weekday of a day, 0 = Sunday … 6 = Saturday. */
export function weekdayOf(day) {
    return (((numberOf(day) + 4) % 7) + 7) % 7;
}

/** Weekday of a value that may not be a day (parseDay() rules): 0 = Sunday … 6 = Saturday, -1 if it is none. */
export function weekdayOrNone(value) {
    const day = parseDay(value);
    return day ? weekdayOf(day) : -1;
}

/** The first day of the week the day is in; weeks start on firstWeekday (1 = Monday). */
export function startOfWeek(day, firstWeekday = 1) {
    return addDays(day, -((weekdayOf(day) - firstWeekday + 7) % 7));
}

/** The next given weekday on or after the day (strict: after it). */
export function nextWeekday(day, weekday, { strict = false } = {}) {
    const ahead = (weekday - weekdayOf(day) + 7) % 7;
    return addDays(day, ahead === 0 && strict ? 7 : ahead);
}

/** The last given weekday on or before the day (strict: before it). */
export function prevWeekday(day, weekday, { strict = false } = {}) {
    const back = (weekdayOf(day) - weekday + 7) % 7;
    return addDays(day, back === 0 && strict ? -7 : -back);
}

// ============================================================
// MONTHS
// ============================================================

function monthParts(ym) {
    const [year, month] = String(ym).split('-').map(Number);
    if (!year || !month || month < 1 || month > 12) throw new TypeError(`Not a month: ${JSON.stringify(ym)}`);
    return { year, month };
}

/** 'YYYY-MM-01' of a month. */
export function firstDayOfMonth(ym) {
    const { year, month } = monthParts(ym);
    return dayOf(year, month, 1);
}

/** The last day of a month ('2026-02' → '2026-02-28'). */
export function lastDayOfMonth(ym) {
    const { year, month } = monthParts(ym);
    return dayOf(year, month, daysInMonth(year, month));
}

/** The month n months later. */
export function addMonthsToMonth(ym, n) {
    return addMonths(firstDayOfMonth(ym), n).slice(0, 7);
}

/** count months starting with ym: ['2026-10', '2026-11', …]. */
export function monthsFrom(ym, count) {
    return Array.from({ length: count }, (_, i) => addMonthsToMonth(ym, i));
}

/** 'October 2026' ('long'), 'Oct 2026' ('short') or 'October' ('name'). */
export function formatMonth(ym, style = 'long') {
    const { year, month } = monthParts(ym);
    if (style === 'name') return MONTHS_LONG[month - 1];
    return `${(style === 'short' ? MONTHS_SHORT : MONTHS_LONG)[month - 1]} ${year}`;
}

// ============================================================
// FORMATTING A DAY (en-US, the way Intl writes it, without a Date)
// ============================================================

const DAY_STYLES = {
    short: { month: 'short', day: 'numeric' },                                   // Oct 18
    medium: { month: 'short', day: 'numeric', year: 'numeric' },                 // Oct 18, 2026
    long: { month: 'long', day: 'numeric', year: 'numeric' },                    // October 18, 2026
    weekday: { weekday: 'short', month: 'short', day: 'numeric' },               // Sun, Oct 18
    'weekday-long': { weekday: 'long', month: 'long', day: 'numeric' },          // Sunday, October 18
    full: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },   // Sunday, October 18, 2026
    us: { month: '2-digit', day: '2-digit', year: 'numeric' },                   // 10/18/2026
};

/**
 * A day as text: a style name from DAY_STYLES, or Intl-style options
 * ({ weekday, month, day, year } with 'short' / 'long' / 'numeric' / '2-digit').
 * @returns {string} '' for anything that is not a day
 */
export function formatDay(day, style = 'short') {
    const d = parseDay(day);
    if (!d) return '';
    const o = typeof style === 'string' ? (DAY_STYLES[style] ?? DAY_STYLES.short) : (style || {});
    const { year, month, date } = dayParts(d);
    const wd = o.weekday ? (o.weekday === 'long' ? WEEKDAYS_LONG : WEEKDAYS_SHORT)[weekdayOf(d)] : '';
    const yearText = o.year === '2-digit' ? pad2(year % 100) : String(year);
    const dateText = o.day === '2-digit' ? pad2(date) : String(date);

    let text;
    if (o.month === 'numeric' || o.month === '2-digit') {
        const monthText = o.month === '2-digit' ? pad2(month) : String(month);
        text = [monthText, o.day ? dateText : null, o.year ? yearText : null].filter(Boolean).join('/');
    } else if (o.month) {
        const name = (o.month === 'long' ? MONTHS_LONG : MONTHS_SHORT)[month - 1];
        if (o.day && o.year) text = `${name} ${dateText}, ${yearText}`;
        else if (o.day) text = `${name} ${dateText}`;
        else if (o.year) text = `${name} ${yearText}`;
        else text = name;
    } else {
        text = [o.day ? dateText : null, o.year ? yearText : null].filter(Boolean).join(', ');
    }
    return wd ? (text ? `${wd}, ${text}` : wd) : text;
}

/** 'Sun' / 'Sunday'. */
export function weekdayName(day, style = 'short') {
    return parseDay(day) ? (style === 'long' ? WEEKDAYS_LONG : WEEKDAYS_SHORT)[weekdayOf(day)] : '';
}

/**
 * 'Oct 16 - Dec 31, 2026'; with both years when they differ ('Dec 20, 2026 - Jan 31, 2027').
 * separator goes between the two days (' – ' for the en dash of the availability periods).
 */
export function formatDayRange(from, to, separator = ' - ') {
    const a = parseDay(from), b = parseDay(to);
    if (!a || !b) return '';
    const sameYear = a.slice(0, 4) === b.slice(0, 4);
    return `${formatDay(a, sameYear ? 'short' : 'medium')}${separator}${formatDay(b, 'medium')}`;
}

/** 'HH:MM' → '7:15 PM'. */
export function formatClock(time) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(time ?? ''));
    if (!m) return '';
    const h = Number(m[1]);
    return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
}

// ============================================================
// MOMENTS
// ============================================================

/** The zone a DATETIME string without offset is read in by default: the database clock (OLQA). */
export function dbZone() {
    const zone = globalThis.appSettings?.dbTimeZone;
    return zone && isKnownZone(zone) ? zone : 'UTC';
}

/**
 * A moment as a Date: epoch seconds, a Date, an ISO string with Z or an offset, or a DATETIME
 * from the database ('YYYY-MM-DD HH:MM:SS'). OLQA: such a string is wall-clock time in sourceZone —
 * the database clock (dbZone(), Europe/Berlin) for NOW()/CURRENT_TIMESTAMP columns by default,
 * 'UTC' for the ones PHP writes.
 * @param {number|string|Date} instant
 * @param {string} [sourceZone]
 * @returns {Date|null}
 */
export function parseInstant(instant, sourceZone = dbZone()) {
    if (instant == null || instant === '') return null;
    let d;
    if (instant instanceof Date) d = instant;
    else if (typeof instant === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(instant)) {
        const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(instant);
        if (zoned) d = new Date(instant.replace(' ', 'T'));
        else {
            const wall = new Date(instant.slice(0, 19).replace(' ', 'T') + 'Z').getTime();
            if (Number.isNaN(wall) || sourceZone === 'UTC' || !isKnownZone(sourceZone)) d = new Date(wall);
            else {
                // Wall time in sourceZone → moment; second step for days with a clock change
                let ms = wall - offsetMinutes(wall, sourceZone) * 60000;
                ms = wall - offsetMinutes(ms, sourceZone) * 60000;
                d = new Date(ms);
            }
        }
    } else d = new Date(Number(instant) * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** The parish day of a moment ('2026-10-17 01:15:00' UTC → '2026-10-16'). '' when there is none. */
export function instantDay(instant, sourceZone) {
    const d = parseInstant(instant, sourceZone);
    return d ? parishNow(d).day : '';
}

/**
 * A moment as parish wall-clock time: "Sep 28, 2026, 4:44 PM".
 * @param {number|string|Date} instant - see parseInstant
 * @param {object} options - Intl.DateTimeFormat options
 * @param {string} [sourceZone] - see parseInstant
 */
export function formatInstant(instant, options = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }, sourceZone) {
    const d = parseInstant(instant, sourceZone);
    return d ? d.toLocaleString('en-US', { ...options, timeZone: parishZone() }) : '';
}

/** Like formatInstant, in the numeric style of the tables: "09/28/2026 4:44 PM". */
export function formatInstantUs(instant, sourceZone) {
    const date = formatInstant(instant, { month: '2-digit', day: '2-digit', year: 'numeric' }, sourceZone);
    return date ? `${date} ${formatInstant(instant, { hour: 'numeric', minute: '2-digit' }, sourceZone)}` : '';
}

/**
 * The moment a day and a time of day happen in the parish, as a Date. On the night clocks spring
 * forward a time that does not exist moves forward by the gap (2:30 → 3:30 CDT); on the night they
 * fall back a time that happens twice is the first one (1:30 CDT). In US zones PHP's DateTime
 * (church_event_instant()) does the same; east of UTC it takes the second one of a repeated hour.
 * @returns {Date}
 */
export function eventInstant(day, time = '00:00', zone = parishZone()) {
    const { year, month, date } = dayParts(requireDay(day));
    const [hour, minute] = String(time || '00:00').split(':').map(Number);
    const naive = Date.UTC(year, month - 1, date, hour || 0, minute || 0);
    const before = naive - offsetMinutes(naive - DAY_MS, zone) * 60000;
    const after = naive - offsetMinutes(naive + DAY_MS, zone) * 60000;
    const shows = (ms) => { const w = wallClock(ms, zone); return Date.UTC(w.year, w.month - 1, w.date, w.hour, w.minute) === naive; };
    const valid = [before, after].filter(shows);
    // In the gap in spring: the wall time before the change, read with the old offset
    return new Date(valid.length ? Math.min(...valid) : before);
}
