/**
 * scripts/tests/test-format-instant.mjs
 * parseInstant / formatInstant / formatInstantUs (src/core/parish-time.js): a moment stored in UTC is
 * shown as wall-clock time in the parish time zone (window.appSettings.timeZone), not the browser's.
 *
 * Run:  node scripts/tests/test-format-instant.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
process.env.TZ = 'Europe/Berlin';   // the "browser" sits somewhere else
globalThis.appSettings = { timeZone: 'America/Chicago' };
const { parseInstant, formatInstant, formatInstantUs } = await import(pathToFileURL(resolve(here, '../../src/core/parish-time.js')).href);

let count = 0;
const test = (name, fn) => { fn(); count++; console.log(`  ok - ${name}`); };

test('a DATETIME string is read as UTC', () => {
    assert.equal(parseInstant('2026-10-07 02:30:00').toISOString(), '2026-10-07T02:30:00.000Z');
    assert.equal(parseInstant('2026-10-07T02:30:00').toISOString(), '2026-10-07T02:30:00.000Z');
});
test('epoch seconds and Date pass through', () => {
    assert.equal(parseInstant(1791340200).toISOString(), '2026-10-07T02:30:00.000Z');
    assert.equal(parseInstant('1791340200').toISOString(), '2026-10-07T02:30:00.000Z');
    const d = new Date('2026-10-07T02:30:00Z');
    assert.equal(parseInstant(d), d);
});
test('nothing and nonsense give null / empty string', () => {
    for (const v of [null, undefined, '', 'garbage']) {
        assert.equal(parseInstant(v), null);
        assert.equal(formatInstant(v), '');
        assert.equal(formatInstantUs(v), '');
    }
});
test('summer: shown in Chicago daylight time, the evening before', () => {
    assert.equal(formatInstant('2026-10-07 02:30:00'), 'Oct 6, 2026, 9:30 PM');
    assert.equal(formatInstantUs('2026-10-07 02:30:00'), '10/06/2026 9:30 PM');
});
test('winter: shown in Chicago standard time', () => {
    assert.equal(formatInstant('2026-01-15 18:05:00'), 'Jan 15, 2026, 12:05 PM');
});
test('options are passed on, the zone name included', () => {
    assert.match(formatInstant(1791340200, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }), /^9:30 PM CDT$/);
});
test('another parish zone', () => {
    globalThis.appSettings.timeZone = 'America/Los_Angeles';
    assert.equal(formatInstantUs('2026-10-07 02:30:00'), '10/06/2026 7:30 PM');
});
// Never the browser's zone (Berlin here): without a usable parish zone it is America/Chicago, as on the server
const quiet = (fn) => { const err = console.error; console.error = () => {}; try { fn(); } finally { console.error = err; } };
test('an unknown zone name falls back to America/Chicago instead of throwing', () => quiet(() => {
    globalThis.appSettings.timeZone = 'Not/AZone';
    assert.equal(formatInstant('2026-10-07 02:30:00'), 'Oct 6, 2026, 9:30 PM');
}));
test('a page without appSettings uses America/Chicago, not the browser zone', () => quiet(() => {
    globalThis.appSettings = {};
    assert.equal(formatInstant('2026-10-07 02:30:00'), 'Oct 6, 2026, 9:30 PM');
}));

// OLQA: NOW() schreibt die Uhr der DB (Europe/Berlin), PHP gmdate() UTC
test('OLQA: a DB string is read in dbTimeZone (summer, CEST)', () => {
    globalThis.appSettings = { timeZone: 'America/Los_Angeles', dbTimeZone: 'Europe/Berlin' };
    assert.equal(parseInstant('2026-10-08 07:30:17').toISOString(), '2026-10-08T05:30:17.000Z');
    assert.equal(formatInstantUs('2026-10-08 07:30:17'), '10/07/2026 10:30 PM');
});
test('OLQA: winter (CET) and the DST switch nights', () => {
    globalThis.appSettings = { timeZone: 'America/Los_Angeles', dbTimeZone: 'Europe/Berlin' };
    assert.equal(parseInstant('2026-01-15 18:05:00').toISOString(), '2026-01-15T17:05:00.000Z');
    assert.equal(parseInstant('2026-03-29 03:30:00').toISOString(), '2026-03-29T01:30:00.000Z');
    assert.equal(parseInstant('2026-10-25 04:00:00').toISOString(), '2026-10-25T03:00:00.000Z');
});
test('OLQA: an explicit UTC source (gmdate, UTC_TIMESTAMP) is not shifted', () => {
    globalThis.appSettings = { timeZone: 'America/Los_Angeles', dbTimeZone: 'Europe/Berlin' };
    assert.equal(parseInstant('2026-10-08 05:30:00', 'UTC').toISOString(), '2026-10-08T05:30:00.000Z');
    assert.equal(formatInstantUs('2026-10-08 05:30:00', 'UTC'), '10/07/2026 10:30 PM');
});

console.log(`${count} tests passed`);
