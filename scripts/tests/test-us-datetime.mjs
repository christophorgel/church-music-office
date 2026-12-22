/**
 * scripts/tests/test-us-datetime.mjs
 * /src/core/us-datetime.js: the parsers and formatters behind every typed date (services, users,
 * absences, birthdays). Days are strings, so the answers must not depend on the zone of the
 * machine (or the browser): the file runs itself once more under several zones.
 *
 * Run: node scripts/tests/test-us-datetime.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const self = fileURLToPath(import.meta.url);
const file = resolve(dirname(self), '../../src/core/us-datetime.js');
globalThis.appSettings = { timeZone: 'America/Chicago' };
const us = await import('file://' + file);
const { parishYear } = await import('file://' + resolve(dirname(self), '../../src/core/parish-time.js'));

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

test('parseUsDate: US input to a day', () => {
    assert.equal(us.parseUsDate('10/18/2026'), '2026-10-18');
    assert.equal(us.parseUsDate('1/5/2026'), '2026-01-05');
    assert.equal(us.parseUsDate(' 10-18-2026 '), '2026-10-18');
    assert.equal(us.parseUsDate('10.18.2026'), '2026-10-18');
    assert.equal(us.parseUsDate('2026-10-18'), '2026-10-18');
});

test('parseUsDate: days that do not exist are refused, not rolled over', () => {
    assert.equal(us.parseUsDate('2/29/2027'), null);
    assert.equal(us.parseUsDate('2/29/2028'), '2028-02-29');
    assert.equal(us.parseUsDate('2/30/2028'), null);
    assert.equal(us.parseUsDate('13/1/2026'), null);
    assert.equal(us.parseUsDate('0/1/2026'), null);
    assert.equal(us.parseUsDate('2026-02-31'), null);
});

test('parseUsDate: two-digit years pivot at 50', () => {
    assert.equal(us.parseUsDate('1/5/49'), '2049-01-05');
    assert.equal(us.parseUsDate('1/5/50'), '1950-01-05');
    assert.equal(us.parseUsDate('1/5/00'), '2000-01-05');
});

test('parseUsDate: other years below 1000 are refused (the server takes no year 0)', () => {
    assert.equal(us.parseUsDate('10/16/0099'), null);
    assert.equal(us.parseUsDate('10/16/0026'), null);
    assert.equal(us.parseUsDate('10/16/0000'), null);
    assert.equal(us.parseUsDate('10/16/202'), null);
    assert.equal(us.parseUsDate('0099-10-16'), null);
    assert.equal(us.parseUsDate('10/16/1000'), '1000-10-16');
});

test('parseUsDate: empty and garbage', () => {
    assert.equal(us.parseUsDate(''), null);
    assert.equal(us.parseUsDate(null), null);
    assert.equal(us.parseUsDate('Oct 18'), null);
    assert.equal(us.parseUsDate('10/18'), null);
});

test('formatUsDate: a day as MM/DD/YYYY, nothing for a non-day', () => {
    assert.equal(us.formatUsDate('2026-10-18'), '10/18/2026');
    assert.equal(us.formatUsDate('2026-10-18T00:00:00'), '10/18/2026');
    assert.equal(us.formatUsDate('2026-02-31'), '');
    assert.equal(us.formatUsDate(''), '');
    assert.equal(us.formatUsDate(null), '');
});

test('parseBirthday: with or without a year', () => {
    assert.equal(us.parseBirthday('2/29'), `${us.BIRTHDAY_NO_YEAR}-02-29`);
    assert.equal(us.parseBirthday('1/29/1990'), '1990-01-29');
    assert.equal(us.parseBirthday('13/1'), null);
    assert.equal(us.parseBirthday('2/30'), null);
    assert.equal(us.parseBirthday('2/29/2027'), null);
    assert.equal(us.parseBirthday(`1/1/${us.BIRTHDAY_NO_YEAR}`), null);
    assert.equal(us.parseBirthday(`1/1/${parishYear() + 1}`), null);
    assert.equal(us.parseBirthday(`1/1/${parishYear()}`), `${parishYear()}-01-01`);
});

// The same tests again with the machine in other zones: none of them may depend on it.
if (!process.env.US_DATETIME_CHILD) {
    for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Honolulu']) {
        const r = spawnSync(process.execPath, [self], { env: { ...process.env, TZ: tz, US_DATETIME_CHILD: '1' }, encoding: 'utf8' });
        test(`the same with the machine in ${tz}`, () => {
            assert.equal(r.status, 0, r.stdout + r.stderr);
        });
    }
}

console.log(`\n${passed} passed`);
