/**
 * Unit tests for /modules/Services/linked-mass.js — Immaculate Conception (8.12.) as a weekend-like group:
 * the vigil Mass on 7.12. (Mon–Fri, from 15:00) is the master, all Masses of 8.12. are linked to it
 * (since 11.11.2026, before: 09:00 as main Mass of the day). Normal weekends must stay unchanged.
 */
import assert from 'node:assert/strict';
import { registerAbsoluteImports } from './lib/absolute-imports.mjs';

registerAbsoluteImports();
const { findLinkedMainMass, isLinkedSecondaryMass, isMainPlanMass, weekendMasses } =
    await import('/modules/Services/linked-mass.js');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok -', name); };
const m = (id, datum, uhrzeit, extra = {}) => ({ id, datum, uhrzeit, typCode: 1, ...extra });

// 2026: 7.12. = Monday, 8.12. = Tuesday
const vigil = m(1, '2026-12-07', '17:30:00');
const early = m(2, '2026-12-08', '06:30:00');
const nine = m(3, '2026-12-08', '09:00:00');
const school = m(4, '2026-12-08', '10:30:00', { typCode: 10 });
const noon = m(5, '2026-12-08', '12:30:00');
const evening = m(6, '2026-12-08', '17:30:00');
const morning7 = m(7, '2026-12-07', '08:00:00');   // weekday Mass on 7.12., not part of the group
const all = [vigil, early, nine, school, noon, evening, morning7];

test('the vigil on 7.12. is the master of 8.12.', () => {
    assert.equal(isMainPlanMass(vigil, all), true);
    assert.equal(isLinkedSecondaryMass(vigil, all), false);
    assert.equal(findLinkedMainMass(vigil, all), null);
});

test('all Masses of 8.12. (incl. 09:00) are linked to the vigil', () => {
    for (const s of [early, nine, noon, evening]) {
        assert.equal(isLinkedSecondaryMass(s, all), true, s.uhrzeit);
        assert.equal(findLinkedMainMass(s, all)?.id, 1, s.uhrzeit);
        assert.equal(isMainPlanMass(s, all), false, s.uhrzeit);
    }
});

test('school Mass and a morning Mass on 7.12. stay on their own', () => {
    for (const s of [school, morning7]) {
        assert.equal(isLinkedSecondaryMass(s, all), false);
        assert.equal(findLinkedMainMass(s, all), null);
    }
});

test('the mass bar of the master lists the vigil and the Masses of 8.12. in order', () => {
    assert.deepEqual(weekendMasses(vigil, all).map(x => x.id), [1, 2, 3, 5, 6]);
});

test('without a vigil the earliest Mass of 8.12. is the master', () => {
    const list = [early, nine, noon];
    assert.equal(isMainPlanMass(early, list), true);
    assert.equal(findLinkedMainMass(nine, list)?.id, 2);
});

test('a standalone Mass on the evening of 7.12. is not the vigil', () => {
    const sa = m(8, '2026-12-07', '18:30:00', { standalone: true });
    assert.equal(findLinkedMainMass(nine, [sa, early, nine])?.id, 2);
    assert.equal(isLinkedSecondaryMass(sa, [sa, early, nine]), false);
});

test('8.12. on a Sunday is a normal weekend (Saturday vigil 7.12. is master)', () => {
    const sat = m(10, '2024-12-07', '17:00:00');   // 2024: 8.12. = Sunday
    const sun = m(11, '2024-12-08', '10:15:00');
    assert.equal(findLinkedMainMass(sun, [sat, sun])?.id, 10);
});

test('8.12. on a Monday: Sunday 7.12. evening belongs to the weekend, 8.12. has its own group', () => {
    // 2025: 7.12. = Sunday, 8.12. = Monday
    const sat = m(20, '2025-12-06', '17:00:00');
    const sun17 = m(21, '2025-12-07', '17:00:00');
    const mon9 = m(22, '2025-12-08', '09:00:00');
    const mon12 = m(23, '2025-12-08', '12:30:00');
    const list = [sat, sun17, mon9, mon12];
    assert.equal(findLinkedMainMass(sun17, list)?.id, 20);
    assert.equal(isMainPlanMass(mon9, list), true);
    assert.equal(findLinkedMainMass(mon12, list)?.id, 22);
});

test('normal weekend unchanged: Saturday vigil master, Sunday Masses linked', () => {
    const sat = m(30, '2026-11-14', '17:00:00');
    const s7 = m(31, '2026-11-15', '07:00:00');
    const s10 = m(32, '2026-11-15', '10:15:00');
    const list = [s10, sat, s7];
    assert.equal(isMainPlanMass(sat, list), true);
    assert.equal(findLinkedMainMass(s10, list)?.id, 30);
    assert.deepEqual(weekendMasses(sat, list).map(x => x.id), [30, 31, 32]);
    assert.equal(isMainPlanMass(sat), true);
    assert.equal(isLinkedSecondaryMass(s7), true);
});

test('Christmas 2026: no Mass on 24.12. or 25.12. is linked', () => {
    const list = [m(40, '2026-12-24', '16:00:00'), m(41, '2026-12-24', '16:30:00'), m(42, '2026-12-24', '19:00:00'),
        m(43, '2026-12-24', '23:00:00'), m(44, '2026-12-25', '08:00:00'), m(45, '2026-12-25', '10:00:00'), m(46, '2026-12-25', '12:00:00')];
    for (const s of list) {
        assert.equal(isLinkedSecondaryMass(s, list), false, s.datum + ' ' + s.uhrzeit);
        assert.equal(findLinkedMainMass(s, list), null);
        assert.equal(isMainPlanMass(s, list), false);
        assert.equal(weekendMasses(s, list), null);
    }
});

test('25.12. on a Sunday (2022): Saturday 24.12. evening is not its vigil', () => {
    const sat = m(50, '2022-12-24', '17:00:00');
    const sun = m(51, '2022-12-25', '10:15:00');
    assert.equal(findLinkedMainMass(sun, [sat, sun]), null);
    assert.equal(isLinkedSecondaryMass(sat), false);
});

test('25.12. on a Saturday (2027): its evening Mass is the vigil of Holy Family Sunday', () => {
    const xmasDay = m(60, '2027-12-25', '10:00:00');
    const satEve = m(61, '2027-12-25', '17:00:00');
    const sun = m(62, '2027-12-26', '10:15:00');
    const list = [xmasDay, satEve, sun];
    assert.equal(findLinkedMainMass(xmasDay, list), null);
    assert.equal(isMainPlanMass(satEve, list), true);
    assert.equal(findLinkedMainMass(sun, list)?.id, 61);
});

console.log(`\n${n} tests passed`);
