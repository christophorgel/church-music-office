/**
 * scripts/tests/test-academic-year.mjs
 * /src/core/academic-year.js: the season (July 1 – June 30) a day of the parish falls in, for the
 * Budget, the budget planning, the financial report and Insights. The answers must not depend on
 * the zone of the machine (or the browser): the file runs itself once more under several zones.
 *
 * Run: node scripts/tests/test-academic-year.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const self = fileURLToPath(import.meta.url);
const file = resolve(dirname(self), '../../src/core/academic-year.js');
globalThis.appSettings = { timeZone: 'America/Chicago' };
const { academicYear, academicYearStarting } = await import('file://' + file);
const { parishToday } = await import('file://' + resolve(dirname(self), '../../src/core/parish-time.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

test('node loads it: it imports only parish-time.js', () => {
    const imports = [...readFileSync(file, 'utf8').matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map(m => m[1]);
    assert.deepEqual(imports, ['./parish-time.js']);
});

test('June 30 still belongs to the season that began the July before', () => {
    assert.equal(academicYear('2026-06-30').startYear, 2025);
    assert.equal(academicYear('2026-07-01').startYear, 2026);
    assert.equal(academicYear('2026-12-31').startYear, 2026);
    assert.equal(academicYear('2027-01-01').startYear, 2026);
});

test('since, until and label', () => {
    assert.deepEqual(academicYear('2026-10-16'), { since: '2026-07-01', until: '2027-06-30', label: '2026/2027', startYear: 2026 });
    assert.deepEqual(academicYear('2026-06-30'), { since: '2025-07-01', until: '2026-06-30', label: '2025/2026', startYear: 2025 });
    assert.deepEqual(academicYearStarting(2027), { since: '2027-07-01', until: '2028-06-30', label: '2027/2028', startYear: 2027 });
    assert.deepEqual(academicYearStarting('2025'), academicYear('2026-01-15'));
});

test('a day with a midnight time is that day', () => {
    assert.equal(academicYear('2026-07-01T00:00:00').startYear, 2026);
});

test('a moment counts with the day it is in Chicago, not in UTC', () => {
    // 2026-07-01 03:00 UTC is 10 pm on June 30 in Chicago; 06:00 UTC is 1 am on July 1.
    assert.equal(academicYear(new Date('2026-07-01T03:00:00Z')).startYear, 2025);
    assert.equal(academicYear(new Date('2026-07-01T06:00:00Z')).startYear, 2026);
    assert.equal(academicYear(Date.parse('2026-07-01T03:00:00Z')).startYear, 2025);
});

test('without a day: the season of today in the parish', () => {
    assert.deepEqual(academicYear(), academicYear(parishToday()));
    assert.deepEqual(academicYear(''), academicYear(parishToday()));
});

test('a value that is not a day throws instead of guessing', () => {
    assert.throws(() => academicYear('Oct 16'), TypeError);
    assert.throws(() => academicYear('2026-02-30'), TypeError);
    assert.throws(() => academicYear('2026-10-16 20:15:00'), TypeError);
    assert.throws(() => academicYearStarting('next'), TypeError);
});

// The same tests again with the machine in other zones: none of them may depend on it.
if (!process.env.ACADEMIC_YEAR_CHILD) {
    for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Honolulu', 'Europe/Berlin']) {
        const r = spawnSync(process.execPath, [self], { env: { ...process.env, TZ: tz, ACADEMIC_YEAR_CHILD: '1' }, encoding: 'utf8' });
        test(`the same with the machine in ${tz}`, () => {
            assert.equal(r.status, 0, r.stdout + r.stderr);
        });
    }
}

console.log(`\n${passed} passed`);
