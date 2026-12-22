/**
 * scripts/tests/test-service-readings.mjs
 * Unit tests for /src/core/service-readings.js: what the liturgical calendar has for a service,
 * which of the service's readings differ from it, and which Gospel verse belongs to the service.
 *
 * Run: node scripts/tests/test-service-readings.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const {
    READING_FIELDS, GOSPEL_VERSE_KEY, sameCitation, calendarReadings, calendarGospelVerse, readingsChanged,
    readingsSignature, ownGospelVerse, verseBelongsToDay,
} = await import(
    'file://' + resolve(here, '../../src/core/service-readings.js')
);

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

const entry = {
    L1_A: 'Is 55:10-11', L1_B: 'Am 7:12-15', L1_C: '',
    Psalm_A: 'Ps 65:10-14', Psalm_B: 'Ps 85:9-14', Psalm_C: null,
    L2_A: 'Rom 8:18-23', L2_B: 'Eph 1:3-14',
    Gospel_A: 'Mt 13:1-23', Gospel_B: 'Mk 6:7-13',
    GospelVerse_A: 'The seed is the word of God.', GospelVerse_B: '',
};

test('the readings are saved under columns of Dienste, and read from columns of the calendar', () => {
    // db-proxy drops a field without a column silently
    const schema = readFileSync(resolve(here, '../../data/schema.sql'), 'utf8');
    const columnsOf = table => {
        const start = schema.indexOf(`CREATE TABLE \`${table}\``);
        assert.ok(start >= 0, `${table} found in data/schema.sql`);
        const block = schema.slice(start, schema.indexOf('ENGINE=', start));
        return new Set([...block.matchAll(/^\s*`([^`]+)` /gm)].map(m => m[1]));
    };
    const dienste = columnsOf('Dienste');
    for (const key of [...READING_FIELDS.map(f => f.dbKey), GOSPEL_VERSE_KEY]) assert.ok(dienste.has(key), `Dienste.${key}`);
    const calendar = columnsOf('LiturgicalCalendar');
    for (const key of [...READING_FIELDS.map(f => f.calendarKey), 'GospelVerse']) {
        for (const cycle of ['A', 'B', 'C']) assert.ok(calendar.has(`${key}_${cycle}`), `LiturgicalCalendar.${key}_${cycle}`);
    }
});

test('citations compare without regard to spacing, case and the kind of dash', () => {
    assert.equal(sameCitation('Mt 13:1-23', ' mt  13:1\u201323 '), true);
    assert.equal(sameCitation(null, ''), true);
    assert.equal(sameCitation('Mt 13:1-23', 'Mt 13:1-9'), false);
    assert.equal(sameCitation('Mt 13:1-23', null), false);
});

test('the calendar gives the readings of the cycle', () => {
    assert.deepEqual(calendarReadings(entry, 'B'), {
        'Lesung 1': 'Am 7:12-15', Psalm: 'Ps 85:9-14', 'Lesung 2': 'Eph 1:3-14', Evangelium: 'Mk 6:7-13',
    });
});

test('a reading the cycle does not have comes from cycle A, the Gospel verse does not', () => {
    const c = calendarReadings(entry, 'C');
    assert.equal(c['Lesung 1'], 'Is 55:10-11');
    assert.equal(c.Evangelium, 'Mt 13:1-23');
    assert.equal(calendarGospelVerse(entry, 'A'), 'The seed is the word of God.');
    assert.equal(calendarGospelVerse(entry, 'C'), '');
    assert.equal(calendarGospelVerse(null, 'A'), '');
});

test('no entry, or one without a Gospel, is nothing to compare with', () => {
    assert.equal(calendarReadings(null, 'A'), null);
    assert.equal(calendarReadings(undefined, 'A'), null);
    assert.equal(calendarReadings({ L1_A: 'Is 1:1', Feast: 'Not filled in yet' }, 'A'), null);
});

test('readings as the calendar has them are not changed', () => {
    const calendar = calendarReadings(entry, 'A');
    const service = { 'Lesung 1': 'Is 55:10-11', Psalm: 'Ps 65:10-14', 'Lesung 2': 'Rom 8:18-23', Evangelium: 'Mt 13:1\u201323' };
    assert.deepEqual(readingsChanged(service, calendar), []);
});

test('a short form and a removed reading count as changed', () => {
    const calendar = calendarReadings(entry, 'A');
    const service = { 'Lesung 1': 'Is 55:10-11', Psalm: 'Ps 65:10-14', 'Lesung 2': null, Evangelium: 'Mt 13:1-9' };
    assert.deepEqual(readingsChanged(service, calendar), ['Lesung 2', 'Evangelium']);
});

test('without a calendar nothing counts as changed', () => {
    assert.deepEqual(readingsChanged({ 'Lesung 1': 'Sir 51:1-8', Evangelium: 'Mt 10:28-33' }, null), []);
});

test('the same readings give the same signature, also under .fields', () => {
    const service = { 'Lesung 1': 'Is 55:10-11', Psalm: ' Ps 65:10-14', 'Lesung 2': null, Evangelium: 'Mt 13:1-9' };
    assert.equal(readingsSignature(service), 'Is 55:10-11|Ps 65:10-14||Mt 13:1-9');
    assert.equal(readingsSignature({ id: 4, fields: service }), readingsSignature(service));
    assert.notEqual(readingsSignature({ ...service, Evangelium: 'Mt 13:1-23' }), readingsSignature(service));
});

test('the verse of the calendar is not stored on the service', () => {
    const calendar = calendarGospelVerse(entry, 'A');
    assert.equal(ownGospelVerse('The seed is the word of God.', calendar), null);
    assert.equal(ownGospelVerse(' the seed is  the word of God. ', calendar), null);
    assert.equal(ownGospelVerse('', calendar), null);
});

test('another verse is the one of the service', () => {
    const calendar = calendarGospelVerse(entry, 'A');
    assert.equal(ownGospelVerse(' I am the way, the truth and the life. ', calendar), 'I am the way, the truth and the life.');
    // Before the calendar is known (and for a day without an entry) the verse shown is the stored one
    assert.equal(ownGospelVerse('I am the way.', ''), 'I am the way.');
    assert.equal(ownGospelVerse('', ''), null);
});

test('a service with the readings of the day shares the verse of the day', () => {
    assert.equal(verseBelongsToDay({ hasCalendar: true, changedKeys: [], storedVerse: null }), true);
    assert.equal(verseBelongsToDay({ hasCalendar: true, changedKeys: [], storedVerse: '  ' }), true);
});

test('readings or a verse of its own, or a day without an entry, keep the verse on the service', () => {
    assert.equal(verseBelongsToDay({ hasCalendar: true, changedKeys: ['Evangelium'], storedVerse: null }), false);
    assert.equal(verseBelongsToDay({ hasCalendar: true, changedKeys: [], storedVerse: 'I am the way.' }), false);
    assert.equal(verseBelongsToDay({ hasCalendar: false, changedKeys: [], storedVerse: null }), false);
});

console.log(`\n${passed} passed`);
