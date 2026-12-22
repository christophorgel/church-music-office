/**
 * scripts/tests/test-olqa-parish-time.mjs — OLQA-Ergänzung zu src/core/parish-time.js: ein DATETIME ohne
 * Offset ist auf der Uhr der Datenbank (window.appSettings.dbTimeZone, Europe/Berlin), außer der Aufrufer
 * sagt 'UTC' (Spalten, die PHP schreibt). Läuft unter jeder Zone des Rechners gleich.
 *   node scripts/tests/test-olqa-parish-time.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

globalThis.appSettings = { timeZone: 'America/Los_Angeles', dbTimeZone: 'Europe/Berlin' };
const pt = await import('../../src/core/parish-time.js');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log(`  ok - ${name}`); };

t('dbZone() is the database clock', () => assert.equal(pt.dbZone(), 'Europe/Berlin'));
t('DATETIME without offset is read on the DB clock', () =>
    assert.equal(pt.parseInstant('2026-10-17 01:30:00').toISOString(), '2026-10-16T23:30:00.000Z'));
t('sourceZone UTC for columns PHP writes', () =>
    assert.equal(pt.parseInstant('2026-10-17 01:30:00', 'UTC').toISOString(), '2026-10-17T01:30:00.000Z'));
t('an offset in the string wins', () =>
    assert.equal(pt.parseInstant('2026-10-17T01:30:00Z').toISOString(), '2026-10-17T01:30:00.000Z'));
t('Berlin DST end (Oct 25, 02:30 happens twice) resolves to a moment', () =>
    assert.ok(pt.parseInstant('2026-10-25 02:30:00') instanceof Date));
t('winter time: 2026-12-01 10:00 Berlin = 09:00 UTC', () =>
    assert.equal(pt.parseInstant('2026-12-01 10:00:00').toISOString(), '2026-12-01T09:00:00.000Z'));
t('instantDay on the DB clock: Oct 17 08:00 Berlin is Oct 16 in LA', () =>
    assert.equal(pt.instantDay('2026-10-17 08:00:00'), '2026-10-16'));
t('instantDay in UTC: Oct 17 08:00 UTC is Oct 17 in LA', () =>
    assert.equal(pt.instantDay('2026-10-17 08:00:00', 'UTC'), '2026-10-17'));
t('formatInstant shows parish wall time', () =>
    assert.equal(pt.formatInstant('2026-10-17 01:30:00', { hour: 'numeric', minute: '2-digit' }), '4:30 PM'));
t('formatInstantUs with UTC source', () =>
    assert.equal(pt.formatInstantUs('2026-10-17 01:30:00', 'UTC'), '10/16/2026 6:30 PM'));
t('unknown dbTimeZone falls back to UTC', () => {
    const keep = globalThis.appSettings.dbTimeZone;
    globalThis.appSettings.dbTimeZone = 'Not/AZone';
    try { assert.equal(pt.parseInstant('2026-10-17 01:30:00').toISOString(), '2026-10-17T01:30:00.000Z'); }
    finally { globalThis.appSettings.dbTimeZone = keep; }
});

// Gleiches Ergebnis unter anderen Zonen des Rechners (Browser in Tokyo, Honolulu, Berlin)
if (!process.env.OLQA_PT_CHILD) {
    for (const zone of ['UTC', 'Asia/Tokyo', 'Pacific/Honolulu', 'Europe/Berlin']) {
        execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, TZ: zone, OLQA_PT_CHILD: '1' }, stdio: 'pipe' });
        passed++;
        console.log(`  ok - same results with the machine in ${zone}`);
    }
}
console.log(`\n${passed} passed`);
