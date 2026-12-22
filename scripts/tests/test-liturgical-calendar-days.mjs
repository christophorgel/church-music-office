/**
 * scripts/tests/test-liturgical-calendar-days.mjs
 * /modules/Services/LiturgicalCalendar.js: Thanksgiving, Advent and the transfer of the
 * Annunciation, as 'YYYY-MM-DD' days. They decide feasts in the plan, the Saturday-evening Mass
 * pairing and the dialogs. The answers must not depend on the zone of the machine (or the
 * browser): the file runs itself once more under several zones.
 *
 * Run: node scripts/tests/test-liturgical-calendar-days.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerAbsoluteImports, repoUrl } from './lib/absolute-imports.mjs';

registerAbsoluteImports();
globalThis.appSettings = { timeZone: 'America/Chicago' };
const self = fileURLToPath(import.meta.url);
const { LiturgicalCalendar: C } = await import(repoUrl('modules/Services/LiturgicalCalendar.js'));
const { LiturgicalCalculator } = await import(repoUrl('src/core/LiturgicalCalculator.js'));
const { addDays, dayOf, weekdayOf } = await import(repoUrl('src/core/parish-time.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('Easter is a padded day, also for years below 1000', () => {
    assert.equal(C.getEasterDate(2026), '2026-04-05');
    assert.equal(C.getEasterDate(2024), '2024-03-31');
    assert.match(C.getEasterDate(202), /^0202-\d{2}-\d{2}$/);
    assert.equal(C.getFeastCodeForDate('0202-10-16'), null);   // a stored three-digit year does not throw
});

test('Holy Week, Easter, Pentecost and Corpus Christi of 2026 (Easter April 5)', () => {
    assert.equal(C.getPalmSunday(2026), '2026-03-29');
    assert.equal(C.getAshWednesday(2026), '2026-02-18');
    const codes = { ASH_WEDNESDAY: '2026-02-18', HOLY_WEDNESDAY: '2026-04-01', HOLY_THURSDAY: '2026-04-02',
        GOOD_FRIDAY: '2026-04-03', HOLY_SATURDAY: '2026-04-04', EASTER_SUNDAY: '2026-04-05' };
    for (const [code, day] of Object.entries(codes)) assert.equal(C.resolveDateCode(code, 2026), day, code);
    const feasts = { '2026-02-18': 'ASH_WEDNESDAY', '2026-04-02': 'HOLY_THURSDAY', '2026-04-03': 'GOOD_FRIDAY',
        '2026-04-04': 'HOLY_SATURDAY', '2026-04-05': 'EASTER_SUNDAY', '2026-05-24': 'PENTECOST', '2026-06-07': 'CORPUS_CHRISTI' };
    for (const [day, code] of Object.entries(feasts)) assert.equal(C.getFeastCodeForDate(day), code, day);
    assert.equal(C.isHolySaturday('2026-04-04'), true);
    assert.equal(C.isHolySaturday('2026-04-03'), false);
});

test('Thanksgiving: the fourth Thursday of November', () => {
    assert.equal(C.getThanksgivingDate(2026), '2026-11-26');
    assert.equal(C.getThanksgivingDate(2029), '2029-11-22');   // November 1 is a Thursday
    assert.equal(C.getThanksgivingDate(2025), '2025-11-27');
    for (let y = 2020; y <= 2040; y++) {
        const t = C.getThanksgivingDate(y);
        assert.equal(weekdayOf(t), 4, `${y}`);
        assert.ok(t >= dayOf(y, 11, 22) && t <= dayOf(y, 11, 28), `${y}: ${t}`);
    }
});

test('isAdvent: from the First Sunday of Advent to December 24', () => {
    assert.equal(C.isAdvent('2022-11-27'), true);    // December 25 is a Sunday
    assert.equal(C.isAdvent('2022-11-26'), false);
    assert.equal(C.isAdvent('2026-11-29'), true);
    assert.equal(C.isAdvent('2026-11-28'), false);
    assert.equal(C.isAdvent('2026-12-24'), true);
    assert.equal(C.isAdvent('2026-12-25'), false);
    assert.equal(C.isAdvent('2026-10-18'), false);
});

test('isAdvent agrees with LiturgicalCalculator.computeAdvent1, 2020-2040', () => {
    for (let y = 2020; y <= 2040; y++) {
        const advent1 = LiturgicalCalculator.computeAdvent1(y);
        assert.equal(weekdayOf(advent1), 0, `${y}`);
        assert.equal(C.isAdvent(advent1), true, `${y}: ${advent1}`);
        assert.equal(C.isAdvent(addDays(advent1, -1)), false, `${y}: the day before ${advent1}`);
        assert.equal(C.isAdvent(dayOf(y, 12, 24)), true, `${y}`);
        assert.equal(C.isAdvent(dayOf(y, 12, 25)), false, `${y}`);
    }
});

test('Annunciation: moved out of Holy Week and the Easter Octave, and off a Lenten Sunday', () => {
    assert.equal(C.resolveDateCode('ANNUNCIATION', 2024), '2024-04-08');   // Easter March 31: Monday after the Octave
    assert.equal(C.resolveDateCode('ANNUNCIATION', 2016), '2016-04-04');   // Good Friday, Easter March 27
    assert.equal(C.resolveDateCode('ANNUNCIATION', 2026), '2026-03-25');   // a Wednesday in Lent
    assert.equal(C.resolveDateCode('ANNUNCIATION', 2012), '2012-03-26');   // Fifth Sunday of Lent, Easter April 8
    assert.equal(C.resolveDateCode('ANNUNCIATION', 2018), '2018-04-09');   // Palm Sunday, Easter April 1
});

test('date codes of Easter and fixed days', () => {
    assert.equal(C.resolveDateCode('ASH_WEDNESDAY', 2026), '2026-02-18');
    assert.equal(C.resolveDateCode('HOLY_SATURDAY', 2026), '2026-04-04');
    assert.equal(C.resolveDateCode('THANKSGIVING', 2026), '2026-11-26');
    assert.equal(C.resolveDateCode('25.12.', 2026), '2026-12-25');
    assert.equal(C.getFeastCodeForDate('2026-06-07'), 'CORPUS_CHRISTI');   // Easter + 63 (USA)
});

// The same tests again with the machine in other zones: none of them may depend on it.
if (!process.env.LITURGICAL_DAYS_CHILD) {
    for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Honolulu']) {
        const r = spawnSync(process.execPath, [self], { env: { ...process.env, TZ: tz, LITURGICAL_DAYS_CHILD: '1' }, encoding: 'utf8' });
        test(`the same with the machine in ${tz}`, () => {
            assert.equal(r.status, 0, r.stdout + r.stderr);
        });
    }
}

console.log(`\n${passed} passed`);
