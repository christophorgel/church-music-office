/**
 * scripts/tests/test-warmup-rules.mjs
 * Unit-Tests für /src/core/warmup-rules.js (getWarmUpSchedule / formatWarmUpSchedule).
 *
 * Run: node scripts/tests/test-warmup-rules.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { getWarmUpSchedule, formatWarmUpSchedule } = await import(
    'file://' + resolve(here, '../../src/core/warmup-rules.js')
);

const choirMap = {
    4:  { name: 'Church Choir',    warmUpTime: '08:45:00' },
    11: { name: 'Section Leaders', warmUpTime: '08:30:00' },
    17: { name: 'Schola (Mens)',   warmUpTime: '10:00' },
};

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

// ── 1) Dual-Kombination: Section Leaders + Church Choir ──
test('dual: SL + Church Choir → gestaffelt 08:30 / 09:15', () => {
    const s = getWarmUpSchedule([11, 4], choirMap, '');
    assert.equal(s.isDual, true);
    assert.equal(s.entries.length, 2);
    const sl = s.entries.find(e => e.name === 'Section Leaders');
    const cc = s.entries.find(e => e.name === 'Church Choir');
    assert.equal(sl.time, '08:30');
    assert.equal(cc.time, '09:15');
});

test('dual: Formatierung "SL 08:30 · Choir 09:15"', () => {
    const s = getWarmUpSchedule([11, 4], choirMap, '');
    assert.equal(formatWarmUpSchedule(s), 'SL 08:30 · Choir 09:15');
});

test('dual: Dritt-Chor (Schola) behält Default-WarmUpTime', () => {
    const s = getWarmUpSchedule([11, 4, 17], choirMap, '');
    assert.equal(s.isDual, true);
    const schola = s.entries.find(e => e.name === 'Schola (Mens)');
    assert.equal(schola.time, '10:00');
});

test('dual: Service-WarmUp überschreibt die Staffel-Zeiten NICHT', () => {
    const s = getWarmUpSchedule([4, 11], choirMap, '07:00');
    assert.equal(s.entries.find(e => e.name === 'Section Leaders').time, '08:30');
    assert.equal(s.entries.find(e => e.name === 'Church Choir').time, '09:15');
});

// ── 2) Einzel-Chor ──
test('single: Church Choir ohne Service-WarmUp → Default 08:45', () => {
    const s = getWarmUpSchedule([4], choirMap, '');
    assert.equal(s.isDual, false);
    assert.equal(s.entries.length, 1);
    assert.equal(s.entries[0].time, '08:45');
});

test('single: Service-WarmUp hat Vorrang vor Chor-Default', () => {
    const s = getWarmUpSchedule([4], choirMap, '09:00');
    assert.equal(s.isDual, false);
    assert.equal(s.entries[0].time, '09:00');
    assert.equal(formatWarmUpSchedule(s), 'Warm-up 09:00');
});

test('single: nur Section Leaders → kein Dual', () => {
    const s = getWarmUpSchedule([11], choirMap, '');
    assert.equal(s.isDual, false);
    assert.equal(s.entries[0].time, '08:30');
});

// ── 3) Leer ──
test('empty: keine Chöre → isDual false, keine Einträge, leerer String', () => {
    const s = getWarmUpSchedule([], choirMap, '');
    assert.equal(s.isDual, false);
    assert.equal(s.entries.length, 0);
    assert.equal(formatWarmUpSchedule(s), '');
});

test('empty: null/undefined Eingaben crashen nicht', () => {
    const s = getWarmUpSchedule(null, null, '');
    assert.equal(s.isDual, false);
    assert.equal(s.entries.length, 0);
    assert.equal(formatWarmUpSchedule(null), '');
});

console.log(`\n${passed} tests passed (warmup-rules)`);
