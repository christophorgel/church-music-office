/**
 * scripts/tests/test-parish-time.mjs
 * Unit tests for /src/core/parish-time.js: days, months and times of the parish, whatever zone
 * the machine (or the browser) is in. The file runs itself once more under several zones.
 *
 * Run: node scripts/tests/test-parish-time.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const self = fileURLToPath(import.meta.url);
const file = resolve(dirname(self), '../../src/core/parish-time.js');
const pt = await import('file://' + file);

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

const CHICAGO = 'America/Chicago';
const utc = (iso) => Date.parse(iso);

// The oracle for days: what Intl says about the same calendar day read at UTC midnight.
// The module itself never does this.
const oracleDay = (ms) => new Date(ms).toISOString().slice(0, 10);

globalThis.appSettings = { timeZone: CHICAGO };

test('the node tests and the phone app load this file, so it imports nothing', () => {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /^\s*import\s/m);
});

test('parishZone: the zone from appSettings, never the browser\'s', () => {
    assert.equal(pt.parishZone(), CHICAGO);
    globalThis.appSettings = { timeZone: 'America/Los_Angeles' };
    assert.equal(pt.parishZone(), 'America/Los_Angeles');
    const err = console.error; let logged = '';
    console.error = (m) => { logged += m; };
    try {
        globalThis.appSettings = { timeZone: 'Not/AZone' };
        assert.equal(pt.parishZone(), CHICAGO);
        globalThis.appSettings = {};
        assert.equal(pt.parishZone(), CHICAGO);
    } finally { console.error = err; }
    assert.match(logged, /No usable parish time zone/);
    globalThis.appSettings = { timeZone: CHICAGO };
});

test('parishNow: 8:15 pm in Chicago is still that day, not the UTC day after', () => {
    const now = pt.parishNow(utc('2026-10-17T01:15:00Z'));
    assert.equal(now.day, '2026-10-16');
    assert.equal(now.time, '20:15');
    assert.equal(now.weekday, 5);   // Friday
    assert.equal(pt.parishNow(utc('2026-01-15T05:59:00Z')).day, '2026-01-14');   // winter: CST
    assert.equal(pt.parishNow(utc('2026-01-15T06:00:00Z')).day, '2026-01-15');
    assert.equal(pt.parishNow(utc('2027-01-01T05:30:00Z')).day, '2026-12-31');   // New Year's Eve, 11:30 pm
    assert.equal(pt.parishNow(utc('2026-10-17T01:15:00Z'), 'America/Los_Angeles').time, '18:15');
    const midnight = pt.parishNow(utc('2026-10-17T05:05:00Z'));   // 00:05 CDT: hour 0, not 24
    assert.deepEqual([midnight.day, midnight.time, midnight.hour], ['2026-10-17', '00:05', 0]);
});

test('parishToday / parishMonth / parishYear follow the parish clock', () => {
    const real = Date.now;
    Date.now = () => utc('2027-01-01T05:30:00Z');
    try {
        assert.equal(pt.parishToday(), '2026-12-31');
        assert.equal(pt.parishToday(1), '2027-01-01');
        assert.equal(pt.parishToday(-31), '2026-11-30');
        assert.equal(pt.parishMonth(), '2026-12');
        assert.equal(pt.parishYear(), 2026);
    } finally { Date.now = real; }
});

test('isDay / parseDay: a day, or a day with a midnight after it; a moment is not a day', () => {
    assert.equal(pt.isDay('2028-02-29'), true);
    assert.equal(pt.isDay('2026-02-29'), false);
    assert.equal(pt.isDay('2026-13-01'), false);
    assert.equal(pt.parseDay('2026-10-18'), '2026-10-18');
    assert.equal(pt.parseDay('2026-10-18T00:00:00.000Z'), '2026-10-18');
    assert.equal(pt.parseDay('2026-10-16 20:15:00'), null);
    assert.equal(pt.parseDay('2026-10-17T01:15:00.000Z'), null);
    assert.equal(pt.parseDay(''), null);
    assert.equal(pt.parseDay(null), null);
});

test('addDays / daysBetween / weekdayOf agree with the calendar for 400 years', () => {
    const start = utc('1900-01-01T00:00:00Z');
    for (let i = 0; i < 146097; i += 37) {
        const ms = start + i * 86400000;
        const day = oracleDay(ms);
        assert.equal(pt.addDays('1900-01-01', i), day);
        assert.equal(pt.daysBetween('1900-01-01', day), i);
        assert.equal(pt.weekdayOf(day), new Date(ms).getUTCDay());
    }
    assert.equal(pt.addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(pt.addDays('2028-03-01', -1), '2028-02-29');
});

test('addMonths / addYears clamp to the end of the month', () => {
    assert.equal(pt.addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(pt.addMonths('2028-01-31', 1), '2028-02-29');
    assert.equal(pt.addMonths('2026-12-15', 1), '2027-01-15');
    assert.equal(pt.addMonths('2026-03-31', -1), '2026-02-28');
    assert.equal(pt.addYears('2028-02-29', 3), '2031-02-28');
    assert.equal(pt.addYears('2026-10-16', 3), '2029-10-16');
});

test('weeks: startOfWeek, nextWeekday, prevWeekday', () => {
    assert.equal(pt.startOfWeek('2026-10-18'), '2026-10-12');      // Sunday → its Monday
    assert.equal(pt.startOfWeek('2026-10-18', 0), '2026-10-18');
    assert.equal(pt.nextWeekday('2026-10-16', 5), '2026-10-16');   // Friday → this Friday
    assert.equal(pt.nextWeekday('2026-10-16', 5, { strict: true }), '2026-10-23');
    assert.equal(pt.nextWeekday('2026-10-17', 5), '2026-10-23');
    assert.equal(pt.prevWeekday('2026-10-18', 5), '2026-10-16');
    assert.equal(pt.prevWeekday('2026-10-16', 5, { strict: true }), '2026-10-09');
});

test('months: first and last day, lists, names', () => {
    assert.equal(pt.lastDayOfMonth('2026-02'), '2026-02-28');
    assert.equal(pt.lastDayOfMonth('2026-12'), '2026-12-31');
    assert.equal(pt.firstDayOfMonth('2026-12'), '2026-12-01');
    assert.equal(pt.addMonthsToMonth('2026-11', 3), '2027-02');
    assert.deepEqual(pt.monthsFrom('2026-11', 3), ['2026-11', '2026-12', '2027-01']);
    assert.equal(pt.formatMonth('2026-10'), 'October 2026');
    assert.equal(pt.formatMonth('2026-10', 'short'), 'Oct 2026');
    assert.equal(pt.formatMonth('2026-10', 'name'), 'October');
});

test('formatDay writes every option set the app uses the way Intl does', () => {
    const sets = [
        { month: 'short', day: 'numeric' }, { month: 'short', day: 'numeric', year: 'numeric' },
        { month: 'long', day: 'numeric', year: 'numeric' }, { month: 'long', year: 'numeric' },
        { month: 'short', year: 'numeric' }, { month: 'long' }, { month: 'short' }, { weekday: 'short' },
        { weekday: 'long' }, { weekday: 'short', month: 'short', day: 'numeric' },
        { weekday: 'long', month: 'long', day: 'numeric' }, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },
        { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' },
        { month: 'short', day: '2-digit' }, { year: 'numeric', month: 'numeric', day: 'numeric' },
        { month: '2-digit', day: '2-digit', year: 'numeric' }, { month: 'numeric', day: 'numeric' },
        { month: '2-digit', day: '2-digit', year: '2-digit' }, { day: 'numeric' }, { year: 'numeric' },
    ];
    for (const day of ['2026-10-18', '2026-01-05', '2027-12-31', '2028-02-29']) {
        const ms = utc(day + 'T00:00:00Z');
        for (const o of sets) {
            const want = new Date(ms).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });
            assert.equal(pt.formatDay(day, o), want, `${day} ${JSON.stringify(o)}`);
        }
    }
    assert.equal(pt.formatDay('2026-10-18'), 'Oct 18');
    assert.equal(pt.formatDay('2026-10-18', 'full'), 'Sunday, October 18, 2026');
    assert.equal(pt.formatDay('2026-10-18', 'us'), '10/18/2026');
    assert.equal(pt.formatDay('2026-10-16 20:15:00', 'long'), '');
    assert.equal(pt.weekdayName('2026-10-18'), 'Sun');
    assert.equal(pt.weekdayName('2026-10-18', 'long'), 'Sunday');
});

test('formatDayRange: one year once, two years on both sides', () => {
    assert.equal(pt.formatDayRange('2026-10-16', '2026-12-31'), 'Oct 16 - Dec 31, 2026');
    assert.equal(pt.formatDayRange('2026-12-20', '2027-01-31'), 'Dec 20, 2026 - Jan 31, 2027');
    assert.equal(pt.formatDayRange('2026-12-20', ''), '');
    assert.equal(pt.formatDayRange('2026-11-01', '2026-12-31', ' – '), 'Nov 1 – Dec 31, 2026');
});

test('formatClock', () => {
    assert.equal(pt.formatClock('19:15'), '7:15 PM');
    assert.equal(pt.formatClock('00:05'), '12:05 AM');
    assert.equal(pt.formatClock('12:00:00'), '12:00 PM');
    assert.equal(pt.formatClock(''), '');
});

test('parseInstant / instantDay / formatInstant: stored UTC moments in the parish zone', () => {
    assert.equal(pt.parseInstant('2026-10-17 01:15:00').toISOString(), '2026-10-17T01:15:00.000Z');
    assert.equal(pt.parseInstant('2026-10-16T20:15:00-05:00').toISOString(), '2026-10-17T01:15:00.000Z');
    assert.equal(pt.parseInstant(1791340200).toISOString(), '2026-10-07T02:30:00.000Z');
    assert.equal(pt.instantDay('2026-10-17 01:15:00'), '2026-10-16');
    assert.equal(pt.instantDay(''), '');
    assert.equal(pt.formatInstant('2026-10-17 01:15:00'), 'Oct 16, 2026, 8:15 PM');
    assert.equal(pt.formatInstantUs('2026-10-17 01:15:00'), '10/16/2026 8:15 PM');
});

test('eventInstant: a service\'s day and time through the parish zone, DST included', () => {
    const iso = (ms) => new Date(ms).toISOString();
    assert.equal(iso(pt.eventInstant('2026-10-18', '09:30')), '2026-10-18T14:30:00.000Z');   // CDT
    assert.equal(iso(pt.eventInstant('2026-12-24', '23:00')), '2026-12-25T05:00:00.000Z');   // CST
    assert.equal(iso(pt.eventInstant('2026-03-08', '02:30')), '2026-03-08T08:30:00.000Z');   // gap → 3:30 CDT
    assert.equal(iso(pt.eventInstant('2026-03-08', '03:30')), '2026-03-08T08:30:00.000Z');
    assert.equal(iso(pt.eventInstant('2026-11-01', '01:30')), '2026-11-01T06:30:00.000Z');   // twice → the first
    assert.equal(iso(pt.eventInstant('2026-11-01', '02:00')), '2026-11-01T08:00:00.000Z');
    assert.equal(iso(pt.eventInstant('2026-10-18', '09:30', 'America/Los_Angeles')), '2026-10-18T16:30:00.000Z');
});

test('eventInstant gives the moments of the shared fixture (the server reads it too)', () => {
    const { cases } = JSON.parse(readFileSync(resolve(dirname(self), 'fixtures/event-instants.json'), 'utf8'));
    for (const c of cases) {
        assert.equal(pt.eventInstant(c.day, c.time, c.zone).toISOString(), c.utc.replace('Z', '.000Z'), c.why);
    }
});

test('weekdayOrNone: the weekday of a day, -1 for anything else', () => {
    assert.equal(pt.weekdayOrNone('2026-10-18'), 0);   // Sunday
    assert.equal(pt.weekdayOrNone('2026-10-17'), 6);
    assert.equal(pt.weekdayOrNone('2026-10-18T00:00:00'), 0);
    assert.equal(pt.weekdayOrNone('2026-10-18 09:30:00'), -1);
    assert.equal(pt.weekdayOrNone('2026-02-30'), -1);
    assert.equal(pt.weekdayOrNone(''), -1);
    assert.equal(pt.weekdayOrNone(null), -1);
    assert.equal(pt.weekdayOrNone(undefined), -1);
});

test('bad days fail loudly instead of drifting', () => {
    assert.throws(() => pt.addDays('2026-10-16 20:15:00', 1), TypeError);
    assert.throws(() => pt.weekdayOf('Oct 18'), TypeError);
    assert.throws(() => pt.lastDayOfMonth('2026-13'), TypeError);
});

// The same tests again with the machine in other zones: none of them may depend on it.
if (!process.env.PARISH_TIME_CHILD) {
    for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Honolulu', 'Europe/Berlin']) {
        const r = spawnSync(process.execPath, [self], { env: { ...process.env, TZ: tz, PARISH_TIME_CHILD: '1' }, encoding: 'utf8' });
        test(`the same with the machine in ${tz}`, () => {
            assert.equal(r.status, 0, r.stdout + r.stderr);
        });
    }
}

console.log(`\n${passed} passed`);
