/**
 * scripts/tests/test-liturgical-calculator.mjs
 * /src/core/LiturgicalCalculator.js: Easter, Advent, the seasons and the Sundays of the year, as
 * 'YYYY-MM-DD' days. The answers must not depend on the zone of the machine (or the browser): the
 * file runs itself once more under several zones.
 *
 * Run: node scripts/tests/test-liturgical-calculator.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const self = fileURLToPath(import.meta.url);
const { LiturgicalCalculator: L, liturgicalSeason } = await import('file://' + resolve(dirname(self), '../../src/core/LiturgicalCalculator.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('Easter and the First Sunday of Advent', () => {
    assert.equal(L.computeEaster(2026), '2026-04-05');
    assert.equal(L.computeEaster(2027), '2027-03-28');
    assert.equal(L.computeEaster(2038), '2038-04-25');
    assert.equal(L.computeAdvent1(2026), '2026-11-29');
    assert.equal(L.computeAdvent1(2027), '2027-11-28');
    assert.equal(L.computeAdvent1(2022), '2022-11-27');   // Christmas on a Sunday
});

test('seasons in 2026 (the days that used to come out wrong west of UTC)', () => {
    assert.equal(liturgicalSeason('2026-02-17'), 'ORDINARY');    // the day before Ash Wednesday
    assert.equal(liturgicalSeason('2026-02-18'), 'LENT');        // Ash Wednesday
    assert.equal(liturgicalSeason('2026-04-04'), 'LENT');        // Holy Saturday
    assert.equal(liturgicalSeason('2026-04-05'), 'EASTER');      // Easter Sunday
    assert.equal(liturgicalSeason('2026-05-24'), 'EASTER');      // Pentecost
    assert.equal(liturgicalSeason('2026-05-25'), 'ORDINARY');
    assert.equal(liturgicalSeason('2026-11-28'), 'ORDINARY');
    assert.equal(liturgicalSeason('2026-11-29'), 'ADVENT');      // First Sunday of Advent
    assert.equal(liturgicalSeason('2026-12-24'), 'ADVENT');
});

test('the Christmas season: Dec 25-31 and Jan 1 to the Baptism of the Lord', () => {
    for (const d of ['2026-12-25', '2026-12-27', '2026-12-31', '2026-01-01', '2026-01-11']) {
        assert.equal(liturgicalSeason(d), 'CHRISTMAS', d);
    }
    assert.equal(liturgicalSeason('2026-01-12'), 'ORDINARY');
});

test('Baptism of the Lord: the Sunday after Epiphany, Monday Jan 7 when Epiphany is a Sunday', () => {
    const baptism = (y) => Object.entries(L.computeMoveableFeasts(y)).find(([, f]) => f.feast === 'Baptism of the Lord')[0];
    assert.equal(baptism(2026), '2026-01-11');
    assert.equal(baptism(2019), '2019-01-07');
});

test('Holy Family: the Sunday after Christmas, Dec 30 when Christmas is a Sunday', () => {
    const holyFamily = (y) => Object.entries(L.computeMoveableFeasts(y)).find(([, f]) => f.feast === 'Holy Family')[0];
    assert.equal(holyFamily(2026), '2026-12-27');
    assert.equal(holyFamily(2022), '2022-12-30');   // Christmas on a Sunday
    assert.equal(holyFamily(2023), '2023-12-31');   // Christmas on a Monday
});

test('Sundays in Ordinary Time run up to the 34th, Christ the King', () => {
    const cal = L.getYearCalendar(2026);
    assert.equal(cal['2026-01-18'].feast, '2nd Sunday in Ordinary Time');
    assert.equal(cal['2026-11-22'].feast, 'Christ the King');
    assert.equal(cal['2026-11-15'].feast, '33rd Sunday in Ordinary Time');
    assert.equal(cal['2026-06-07'].feast, 'Most Holy Body & Blood');
});

test('the reading cycle changes on the First Sunday of Advent, before 2026 too', () => {
    assert.equal(L.computeCycle(2026), 'A');
    assert.equal(L.computeCycle(2026, '2026-11-28'), 'A');
    assert.equal(L.computeCycle(2026, '2026-11-29'), 'B');
    assert.equal(L.computeCycle(2025), 'C');
    assert.equal(L.computeCycle(2024), 'B');
});

test('not a day, no season', () => {
    assert.equal(liturgicalSeason(''), '');
    assert.equal(liturgicalSeason('2026-02-30'), '');
});

if (!process.env.LIT_CALC_CHILD) {
    for (const tz of ['America/Chicago', 'Asia/Tokyo', 'Pacific/Honolulu', 'Europe/Berlin']) {
        const r = spawnSync(process.execPath, [self], { env: { ...process.env, TZ: tz, LIT_CALC_CHILD: '1' }, encoding: 'utf8' });
        test(`the same with the machine in ${tz}`, () => assert.equal(r.status, 0, r.stdout + r.stderr));
    }
}

console.log(`\n${passed} passed`);
