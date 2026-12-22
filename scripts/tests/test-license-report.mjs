/**
 * scripts/tests/test-license-report.mjs
 * Unit tests for /src/core/license-report.js (weekly license report: counts, linked Masses, weeks).
 *
 * Run: node scripts/tests/test-license-report.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const {
    SERVICE_WORK_COLUMNS, MASS_PART_COLUMNS, NOT_INHERITED_COLUMNS, FREE_TEXT_COLUMNS, LICENSE_SOURCES,
    weekRange, addDays, lastCompletedWeekStart, hasTakenPlace, isReportableType, isLivestreamed,
    collectWeek, weekStatus, zonedNow, formatDay, weekdayName, weekLabel, sourceOf, matchesSourceFilter,
    rowTitle, sortRows, groupFreeText, linkShape, FILTER_REPORT, FILTER_ALL, FILTER_UNKNOWN,
} = await import('file://' + resolve(root, 'src/core/license-report.js'));

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

// ── Weeks ──
test('weekRange: Monday to Sunday', () => {
    assert.deepEqual(weekRange('2026-09-30'), { start: '2026-09-28', end: '2026-10-04' });
    assert.deepEqual(weekRange('2026-09-28'), { start: '2026-09-28', end: '2026-10-04' });
    assert.deepEqual(weekRange('2026-10-04'), { start: '2026-09-28', end: '2026-10-04' });
    assert.deepEqual(weekRange('2026-10-05'), { start: '2026-10-05', end: '2026-10-11' });
});
test('weekRange: across a year end', () => {
    assert.deepEqual(weekRange('2027-01-01'), { start: '2026-12-28', end: '2027-01-03' });
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});
test('lastCompletedWeekStart: a Sunday still belongs to the running week', () => {
    assert.equal(lastCompletedWeekStart('2026-10-04'), '2026-09-21');
    assert.equal(lastCompletedWeekStart('2026-10-05'), '2026-09-28');
});
test('zonedNow: the parish clock, not UTC and not the browser', () => {
    const utc = new Date('2026-10-05T03:30:00Z');
    assert.deepEqual(zonedNow('America/Chicago', utc), { today: '2026-10-04', time: '22:30' });
    assert.deepEqual(zonedNow('Europe/Berlin', utc), { today: '2026-10-05', time: '05:30' });
    assert.deepEqual(zonedNow('America/Chicago', new Date('2026-12-01T06:05:00Z')), { today: '2026-12-01', time: '00:05' });
});
test('formatDay, weekdayName, weekLabel', () => {
    assert.equal(formatDay('2026-10-05 21:21:25'), 'Oct 5, 2026');
    assert.equal(formatDay('2026-10-05', false), 'Oct 5');
    assert.equal(formatDay(''), '');
    assert.equal(weekdayName('2026-10-04'), 'Sun');
    assert.equal(weekdayName('2026-10-05'), 'Mon');
    assert.equal(weekLabel('2026-09-28', '2026-10-04'), 'Sep 28 – Oct 4, 2026');
    assert.equal(weekLabel('2026-12-28', '2027-01-03'), 'Dec 28, 2026 – Jan 3, 2027');
});
test('hasTakenPlace: a service today without a time, or without a clock, counts as held', () => {
    assert.equal(hasTakenPlace({ Datum: '2026-10-04', Uhrzeit: null }, '2026-10-04', '08:00'), true);
    assert.equal(hasTakenPlace({ Datum: '2026-10-04', Uhrzeit: '19:00:00' }, '2026-10-04', undefined), true);
    assert.equal(hasTakenPlace({ Datum: null, Uhrzeit: '19:00:00' }, '2026-10-04', '08:00'), false);
});
test('hasTakenPlace: past, today by time, future', () => {
    assert.equal(hasTakenPlace({ Datum: '2026-10-03', Uhrzeit: '17:00:00' }, '2026-10-04', '08:00'), true);
    assert.equal(hasTakenPlace({ Datum: '2026-10-04', Uhrzeit: '09:30:00' }, '2026-10-04', '08:00'), false);
    assert.equal(hasTakenPlace({ Datum: '2026-10-04', Uhrzeit: '09:30:00' }, '2026-10-04', '09:30'), true);
    assert.equal(hasTakenPlace({ Datum: '2026-10-05', Uhrzeit: '07:00:00' }, '2026-10-04', '23:59'), false);
});

// ── Flags ──
test('isReportableType: missing key or missing type counts as reportable', () => {
    assert.equal(isReportableType(undefined), true);
    assert.equal(isReportableType({ id: 1 }), true);
    assert.equal(isReportableType({ id: 1, LicenseReportable: true }), true);
    assert.equal(isReportableType({ id: 5, LicenseReportable: false }), false);
    assert.equal(isReportableType({ id: 5, LicenseReportable: 0 }), false);
});
test('isLivestreamed: explicit value wins, unset falls back to the type', () => {
    const yes = { LivestreamDefault: true }, no = { LivestreamDefault: 0 };
    assert.equal(isLivestreamed({ Livestreamed: null }, yes), true);
    assert.equal(isLivestreamed({}, yes), true);
    assert.equal(isLivestreamed({ Livestreamed: false }, yes), false);
    assert.equal(isLivestreamed({ Livestreamed: 0 }, yes), false);
    assert.equal(isLivestreamed({ Livestreamed: true }, no), true);
    assert.equal(isLivestreamed({ Livestreamed: 1 }, no), true);
    assert.equal(isLivestreamed({ Livestreamed: null }, no), false);
    assert.equal(isLivestreamed({ Livestreamed: null }, undefined), false);
});

// ── The weekend from the plan: vigil (own Holy, livestreamed) + 07:30 + 09:30 (anthem) ──
const TYPES = [
    { id: 1, Service: 'Mass', LicenseReportable: true, LivestreamDefault: false },
    { id: 5, Service: 'Choir Rehearsal', LicenseReportable: false, LivestreamDefault: false },
    { id: 8, Service: 'Wedding', LicenseReportable: true, LivestreamDefault: true },
];
// OLQA: Reprint nur für Gemeindegesang (license-info.js) — die Test-Stücke sind Lieder (Kategorie 4)
const WORKS = [
    { id: 10, Title: 'Opening' }, { id: 20, Title: 'Holy A' }, { id: 21, Title: 'Holy B' },
    { id: 30, Title: 'Amen' }, { id: 40, Title: 'Anthem' }, { id: 50, Title: 'Dismissal' },
].map(w => ({ ...w, CategoryID: 4 }));
const main = {
    id: 3, Datum: '2026-10-04', Uhrzeit: '09:30:00', Auswahl: 1,
    'Opening Hymn': 10, Holy: 20, Amen: 30, PostCommunionAnthem: 40, ChildrenDismissalWorkID: 50, Kyrie: -1,
};
const vigil = { id: 1, Datum: '2026-10-03', Uhrzeit: '17:00:00', Auswahl: 1, Livestreamed: true, Holy: 21 };
const early = { id: 2, Datum: '2026-10-04', Uhrzeit: '07:30:00', Auswahl: 1 };
const weekend = [vigil, early, main];
const linkedIds = new Set([1, 2]);
const linking = {
    isLinked: s => linkedIds.has(s.id),
    mainOf: s => (linkedIds.has(s.id) ? main : null),
};
const collect = (services, extra = {}) => collectWeek({
    services, works: WORKS, serviceTypes: TYPES, weekStart: '2026-09-28', today: '2026-10-05', nowTime: '10:00',
    ...linking, ...extra,
});
const rowOf = (result, workId) => result.rows.find(r => r.workId === String(workId));

test('worked example: reprint and podcast counts', () => {
    const r = collect(weekend);
    assert.deepEqual([rowOf(r, 10).reprint, rowOf(r, 10).podcast], [3, 1], 'opening hymn');
    assert.deepEqual([rowOf(r, 20).reprint, rowOf(r, 20).podcast], [2, 0], 'Holy of the 09:30');
    assert.deepEqual([rowOf(r, 21).reprint, rowOf(r, 21).podcast], [1, 1], 'Holy of the vigil');
    assert.deepEqual([rowOf(r, 30).reprint, rowOf(r, 30).podcast], [3, 1], 'Amen is inherited');
    assert.deepEqual([rowOf(r, 40).reprint, rowOf(r, 40).podcast], [1, 0], 'anthem only at the 09:30');
    assert.deepEqual([rowOf(r, 50).reprint, rowOf(r, 50).podcast], [1, 0], 'dismissal only at the 09:30');
    assert.deepEqual(rowOf(r, 10).serviceIds, ['1', '2', '3']);
    assert.equal(r.rows.length, 6, 'the spoken Kyrie is not a piece');
});
test('service entries: linked, own Mass parts, livestream', () => {
    const r = collect(weekend);
    const [v, e, m] = r.services;
    assert.deepEqual([v.id, v.linked, v.mainId, v.ownMassParts, v.livestreamed, v.livestreamExplicit], ['1', true, '3', ['Holy'], true, true]);
    assert.deepEqual([e.id, e.linked, e.ownMassParts, e.livestreamed, e.livestreamExplicit], ['2', true, [], false, false]);
    assert.deepEqual([m.id, m.linked, m.mainId, m.ownMassParts], ['3', false, null, []]);
});
test('own Mass parts are named only where they differ from the main Mass', () => {
    // The Year Calendar wrote one setting onto all three Masses, then the 09:30 got another Holy and lost its Gloria
    const changedMain = { ...main, Holy: 22, Gloria: null, Agnus: 61 };
    const filled = { Holy: 20, Gloria: 62, Agnus: '61', Amen: 30 };
    const r = collect([{ ...vigil, ...filled }, { ...early, ...filled }, changedMain],
        { mainOf: s => (linkedIds.has(s.id) ? changedMain : null) });
    const [v, e, m] = r.services;
    assert.deepEqual(v.ownMassParts, ['Gloria', 'Holy'], 'the same Amen and Agnus are not named');
    assert.deepEqual(e.ownMassParts, ['Gloria', 'Holy']);
    assert.deepEqual(m.ownMassParts, []);
    assert.equal(rowOf(r, 20).reprint, 2, 'the count still follows the own Mass parts');
});
test('a spoken Mass part of a linked Mass is named next to a sung one at the main Mass', () => {
    const r = collect([{ ...vigil, Holy: -1 }, early, main]);
    assert.deepEqual(r.services[0].ownMassParts, ['Holy']);
});
test('a linked Mass without its main Mass has no own Mass parts to name', () => {
    const r = collect([vigil], { mainOf: () => null });
    assert.deepEqual(r.services[0].ownMassParts, []);
});
test('a linked Mass keeps its own sentinel in a Mass part', () => {
    const spokenVigil = { ...vigil, Holy: -1 };
    const r = collect([spokenVigil, early, main]);
    assert.deepEqual([rowOf(r, 20).reprint, rowOf(r, 20).podcast], [2, 0]);
    assert.equal(rowOf(r, 21), undefined);
});
// OLQA: anders als church-app gilt der eigene Eintrag einer Wochenendmesse in JEDEM Feld („only this Mass")
test('OLQA: a linked Mass uses its own entry in any slot', () => {
    const r = collect([{ ...vigil, 'Opening Hymn': 21, Holy: null }, early, main]);
    assert.deepEqual([rowOf(r, 10).reprint, rowOf(r, 20).reprint, rowOf(r, 21).reprint], [2, 3, 1]);
});
test('linked Mass without a main Mass: counted from its own entries and flagged', () => {
    const r = collect([{ ...vigil, 'Opening Hymn': 10 }], { mainOf: () => null });
    assert.equal(rowOf(r, 10).reprint, 1);
    assert.equal(rowOf(r, 21).reprint, 1);
    assert.equal(r.services[0].mainMissing, true);
});
test('main Mass outside the week still carries the plan', () => {
    const lateMain = { ...main, id: 9, Datum: '2026-10-05' };
    const r = collect([vigil, lateMain], { mainOf: s => (s.id === 1 ? lateMain : null) });
    assert.equal(r.services.length, 1);
    assert.deepEqual([rowOf(r, 10).reprint, rowOf(r, 10).podcast], [1, 1]);
});

test('a standalone Mass is not flagged as missing its main Mass', () => {
    const r = collect(weekend);
    assert.deepEqual(r.services.map(e => e.mainMissing), [false, false, false]);
});
test('a linked Mass shows the free text of its main Mass, not its own', () => {
    const textMain = { ...main, Prelude: -8, PreludeText: 'Improvisation on HYFRYDOL' };
    const textVigil = { ...vigil, PreludeText: 'left over from an old plan' };
    const r = collect([textVigil, early, textMain], { mainOf: s => (linkedIds.has(s.id) ? textMain : null) });
    assert.deepEqual(r.freeText.map(f => [f.serviceId, f.text]), [
        ['1', 'Improvisation on HYFRYDOL'], ['2', 'Improvisation on HYFRYDOL'], ['3', 'Improvisation on HYFRYDOL'],
    ]);
});
test('every Mass part and both dismissals follow their rule', () => {
    const fullMain = { ...main, Mystery: 60, Agnus: 61, Gloria: 62, OCIADismissalWorkID: 51 };
    const r = collect([{ ...vigil, Mystery: 70, Agnus: 71, Gloria: 72, Kyrie: 73, Amen: 74 }, fullMain],
        { mainOf: s => (linkedIds.has(s.id) ? fullMain : null) });
    for (const own of [70, 71, 72, 73, 74, 21]) assert.equal(rowOf(r, own).reprint, 1, `own Mass part ${own}`);
    for (const inherited of [60, 61, 62, 30, 20]) assert.equal(rowOf(r, inherited).reprint, 1, `main Mass part ${inherited}`);
    assert.equal(rowOf(r, 51).reprint, 1, 'OCIA dismissal only at the main Mass');
    assert.equal(rowOf(r, 50).reprint, 1, 'children dismissal only at the main Mass');
});
test('services are listed by date and time, whatever order the rows come in', () => {
    const r = collect([main, vigil, early]);
    assert.deepEqual(r.services.map(e => e.id), ['1', '2', '3']);
    assert.deepEqual(rowOf(r, 10).serviceIds, ['1', '2', '3']);
});
test('the week starts on its Monday and ends on its Sunday', () => {
    const at = (id, Datum) => ({ id, Datum, Uhrzeit: '12:00:00', Auswahl: 1, 'Opening Hymn': 10 });
    const r = collect([at(21, '2026-09-27'), at(22, '2026-09-28'), at(23, '2026-10-04'), at(24, '2026-10-05')], { today: '2026-10-06' });
    assert.deepEqual(r.services.map(e => e.id), ['22', '23']);
});
test('a partly reported week: the open counts leave out what is already reported', () => {
    const r = collect([vigil, { ...early, ReportedAt: '2026-10-05 09:00:00' }, { ...main, ReportedAt: '2026-10-05 09:00:00' }]);
    const opening = rowOf(r, 10);
    assert.deepEqual([opening.reprint, opening.podcast, opening.reprintOpen, opening.podcastOpen], [3, 1, 1, 1]);
    assert.deepEqual(opening.openServiceIds, ['1']);
    assert.deepEqual([rowOf(r, 40).reprint, rowOf(r, 40).reprintOpen], [1, 0], 'the anthem was reported with the 09:30');
    assert.deepEqual(weekStatus(r.services).state, 'partial');
});
test('a partly reported week: an open service that was not livestreamed adds no podcast', () => {
    const r = collect([{ ...vigil, ReportedAt: '2026-10-05 09:00:00' }, early, main]);
    const opening = rowOf(r, 10);
    assert.deepEqual([opening.reprint, opening.podcast, opening.reprintOpen, opening.podcastOpen], [3, 1, 2, 0]);
    assert.deepEqual(opening.openServiceIds, ['2', '3']);
});

// ── What counts ──
test('a piece in two slots counts once per service', () => {
    const r = collect([{ ...main, Closing: 10 }], { mainOf: () => null, isLinked: () => false });
    assert.equal(rowOf(r, 10).reprint, 1);
});
test('rehearsals, tentative and future services are left out', () => {
    const rehearsal = { id: 4, Datum: '2026-09-30', Uhrzeit: '19:00:00', Auswahl: 5, ChoirPiece1: 40 };
    const ghost = { id: 5, Datum: '2026-10-01', Uhrzeit: '12:00:00', Auswahl: 1, Status: 'ghost', 'Opening Hymn': 10 };
    const r = collect([rehearsal, ghost, main], { today: '2026-10-04', nowTime: '08:00' });
    assert.equal(r.services.length, 0);
    assert.deepEqual(r.upcoming.map(s => s.id), [3], 'the 09:30 has not started yet');
    assert.equal(r.rows.length, 0);
});
test('a type without the reportable key and a service without a type count', () => {
    const r = collectWeek({
        services: [{ id: 7, Datum: '2026-10-01', Uhrzeit: '12:00:00', Auswahl: null, 'Opening Hymn': 10 },
                   { id: 8, Datum: '2026-10-02', Uhrzeit: '12:00:00', Auswahl: 99, 'Opening Hymn': 10 }],
        works: WORKS, serviceTypes: [{ id: 1, Service: 'Mass' }], weekStart: '2026-09-28', today: '2026-10-05',
    });
    assert.equal(rowOf(r, 10).reprint, 2);
});
test('type default livestream applies when the service has no value', () => {
    const wedding = { id: 6, Datum: '2026-10-03', Uhrzeit: '14:00:00', Auswahl: 8, Processional: 10 };
    assert.equal(rowOf(collect([wedding]), 10).podcast, 1);
    assert.equal(rowOf(collect([{ ...wedding, Livestreamed: false }]), 10).podcast, 0);
});
test('free text needs the free-text value in the slot, a leftover text alone is not one', () => {
    const svc = extra => ({ id: 13, Datum: '2026-10-01', Uhrzeit: '18:00:00', Auswahl: 1, ...extra });
    assert.deepEqual(collect([svc({ Prelude: 10, PreludeText: 'left over' })]).freeText, []);
    assert.deepEqual(collect([svc({ Prelude: null, PreludeText: 'left over' })]).freeText, []);
    assert.deepEqual(collect([svc({ Prelude: -4, PreludeText: 'left over' })]).freeText, []);
    assert.deepEqual(collect([svc({ Postlude: -8, PostludeText: 'Toccata, improvised' })]).freeText,
        [{ serviceId: '13', column: 'Postlude', text: 'Toccata, improvised' }]);
});
test('zero is no piece, a tentative service in any spelling stays out, flags may come as text', () => {
    const svc = extra => ({ id: 14, Datum: '2026-10-01', Uhrzeit: '18:00:00', Auswahl: 1, 'Opening Hymn': 10, ...extra });
    assert.equal(collect([svc({ Closing: 0, Communion: '0' })]).rows.length, 1);
    assert.equal(collect([svc({ Status: 'Ghost' })]).services.length, 0);
    assert.equal(rowOf(collect([svc({ Livestreamed: '1' })]), 10).podcast, 1);
    assert.equal(rowOf(collect([svc({ Livestreamed: 'true' })]), 10).podcast, 1);
    assert.equal(rowOf(collect([svc({ Livestreamed: '0' })]), 10).podcast, 0);
});
test('free text, deleted works and services without pieces', () => {
    const vespers = {
        id: 11, Datum: '2026-10-01', Uhrzeit: '18:00:00', Auswahl: 1,
        Prelude: -8, PreludeText: ' Improvisation on Veni Creator ', Postlude: -8, PostludeText: '', Closing: 999,
    };
    const silent = { id: 12, Datum: '2026-10-02', Uhrzeit: '07:00:00', Auswahl: 1 };
    const r = collect([vespers, silent]);
    assert.deepEqual(r.freeText, [{ serviceId: '11', column: 'Prelude', text: 'Improvisation on Veni Creator' }]);
    assert.equal(rowOf(r, 999).work, null);
    assert.deepEqual(r.services.map(s => [s.id, s.pieceCount]), [['11', 1], ['12', 0]]);
});

// ── Week status ──
test('weekStatus', () => {
    const entries = stamps => stamps.map(reportedAt => ({ reportedAt }));
    assert.equal(weekStatus([]).state, 'empty');
    assert.equal(weekStatus(entries([null, null])).state, 'open');
    assert.deepEqual(weekStatus(entries(['2026-10-05 09:00:00', null])), {
        state: 'partial', total: 2, reported: 1, outstanding: 1, latest: '2026-10-05 09:00:00',
    });
    const done = weekStatus(entries(['2026-10-05 09:00:00', '2026-10-06 08:00:00']));
    assert.deepEqual([done.state, done.latest], ['reported', '2026-10-06 08:00:00']);
});

// ── The piece list: filter, order, grouping ──
const piece = (workId, work) => ({ workId: String(workId), work });
test('matchesSourceFilter: "to report" is OneLicense and unknown', () => {
    const one = piece(1, { LicenseSource: 'onelicense' }), none = piece(2, { LicenseSource: null });
    const pd = piece(3, { LicenseSource: 'public-domain' }), gone = piece(4, null);
    const pass = filter => [one, none, pd, gone].filter(r => matchesSourceFilter(r, filter)).map(r => r.workId);
    assert.deepEqual(pass(FILTER_REPORT), ['1', '2', '4']);
    assert.deepEqual(pass(FILTER_ALL), ['1', '2', '3', '4']);
    assert.deepEqual(pass(FILTER_UNKNOWN), ['2', '4']);
    assert.deepEqual(pass('public-domain'), ['3']);
    assert.equal(sourceOf(null), '');
});
test('sortRows: pieces without a source first, then by title', () => {
    const rows = [
        piece(1, { Title: 'Zion', LicenseSource: 'onelicense' }), piece(2, { Title: 'amen', LicenseSource: 'ccli' }),
        piece(3, { Title: 'Holy' }), piece(4, { Title: '  ' }), piece(5, null),
    ];
    assert.deepEqual(sortRows(rows).map(r => r.workId), ['3', '4', '2', '5', '1']);
    assert.deepEqual(rows.map(r => r.workId), ['1', '2', '3', '4', '5'], 'the input stays as it was');
    assert.equal(rowTitle(rows[3]), 'Untitled');
    assert.equal(rowTitle(rows[4]), 'Unknown work #5');
});
test('groupFreeText: one line per text and slot', () => {
    assert.deepEqual(groupFreeText([
        { serviceId: '1', column: 'Prelude', text: 'Improvisation' },
        { serviceId: '2', column: 'Prelude', text: 'Improvisation' },
        { serviceId: '2', column: 'Postlude', text: 'Improvisation' },
        { serviceId: '3', column: 'Prelude', text: 'Chorale prelude' },
    ]), [
        { column: 'Prelude', text: 'Improvisation', serviceIds: ['1', '2'] },
        { column: 'Postlude', text: 'Improvisation', serviceIds: ['2'] },
        { column: 'Prelude', text: 'Chorale prelude', serviceIds: ['3'] },
    ]);
});
test('linkShape: the shape linked-mass.js compares on', () => {
    assert.deepEqual(linkShape({ id: 4, Datum: '2026-10-03 00:00:00', Uhrzeit: '17:00:00', Auswahl: null }),
        { id: '4', datum: '2026-10-03', uhrzeit: '17:00', typCode: 1, standalone: false });
    assert.deepEqual(linkShape({ id: 9, Datum: '2026-10-03', Uhrzeit: null, Auswahl: '8' }),
        { id: '9', datum: '2026-10-03', uhrzeit: '', typCode: 8, standalone: false });
    // OLQA: French Mass (Standalone) ist nicht Teil des Wochenend-Plans
    assert.equal(linkShape({ id: 5, Datum: '2026-10-03', Uhrzeit: '18:30:00', Auswahl: 1, Standalone: 1 }).standalone, true);
});

// ── Slot list against the schema and the form renderer ──
const schema = readFileSync(resolve(root, 'data/schema.sql'), 'utf8');
const dienste = schema.slice(schema.indexOf('CREATE TABLE `Dienste`'));
const dienstBlock = dienste.slice(0, dienste.indexOf('ENGINE='));
const bigintColumns = [...dienstBlock.matchAll(/^\s*`([^`]+)` bigint/gm)].map(m => m[1]);
// `Choir Anthem`: legacy column of the removed "Offertory – Choir" field, dropped by migration 195
const NOT_A_SLOT = ['Auswahl', 'BenutzerID', 'OrganistID', 'Choir Anthem'];

// The concert form has fields for pieces 8 to 10, the columns are added separately. Until then
// the rows simply have no value there.
const FORM_ONLY = ['ChoirPiece8', 'ChoirPiece9', 'ChoirPiece10', 'ChoirPiece11', 'ChoirPiece12', 'ChoirPiece13', 'ChoirPiece14', 'ChoirPiece15', 'ChoirPiece16', 'ChoirPiece17', 'ChoirPiece18', 'ChoirPiece19', 'ChoirPiece20'];

// data/schema.sql is the OLQA schema since 18.10.2026 (scripts/dump-schema.sh), so the two column
// checks run. They are skipped only if the file is not an OLQA dump (e.g. no Dienste.Prelude).
const OLQA_SCHEMA_STALE = !/^\s*`Prelude` bigint/m.test(dienstBlock);
if (OLQA_SCHEMA_STALE) console.log('  skip - schema.sql is not the OLQA schema (column checks)');
if (!OLQA_SCHEMA_STALE) test('every slot column is a bigint column of Dienste', () => {
    for (const col of SERVICE_WORK_COLUMNS) {
        assert.ok(bigintColumns.includes(col) || FORM_ONLY.includes(col), `${col} is not a bigint column`);
    }
    assert.equal(new Set(SERVICE_WORK_COLUMNS).size, SERVICE_WORK_COLUMNS.length, 'no duplicates');
});
if (!OLQA_SCHEMA_STALE) test('every bigint column of Dienste is a slot or known not to be one', () => {
    for (const col of bigintColumns) {
        assert.ok(SERVICE_WORK_COLUMNS.includes(col) || NOT_A_SLOT.includes(col),
            `Dienste.${col}: add it to SERVICE_WORK_COLUMNS or to NOT_A_SLOT in this test`);
    }
});
test('the form renderer knows no slot this list lacks', () => {
    const renderer = readFileSync(resolve(root, 'src/core/ModalLayoutRenderer.js'), 'utf8');
    const start = renderer.indexOf('const MUSIC_SLOT_KEYS = [');
    assert.ok(start > 0, 'MUSIC_SLOT_KEYS not found');
    // Comments inside the literal contain apostrophes ("Lord's Supper").
    const literal = renderer.slice(start, renderer.indexOf('];', start)).replace(/\/\/.*$/gm, '');
    const keys = [...literal.matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.ok(keys.length > 50, 'MUSIC_SLOT_KEYS parsed');
    for (const key of keys) assert.ok(SERVICE_WORK_COLUMNS.includes(key), `${key} is missing in SERVICE_WORK_COLUMNS`);
});
test('helper lists only name real slots', () => {
    for (const col of [...MASS_PART_COLUMNS, ...NOT_INHERITED_COLUMNS, ...Object.keys(FREE_TEXT_COLUMNS)]) {
        assert.ok(SERVICE_WORK_COLUMNS.includes(col), col);
    }
    if (!OLQA_SCHEMA_STALE) for (const textCol of Object.values(FREE_TEXT_COLUMNS)) assert.ok(dienstBlock.includes('`' + textCol + '`'), textCol);
    assert.ok(LICENSE_SOURCES.every(s => s.value.length <= 32), 'fits Works.LicenseSource');
});

test('OLQA: a standalone Mass (French Mass) is not in the report', () => {
    const svc = (id, extra = {}) => ({ id, Datum: '2026-10-03', Uhrzeit: '18:30:00', Auswahl: 1, Gloria: 100 + id, ...extra });
    const week = collectWeek({
        services: [svc(1), svc(2, { Standalone: 1 })], works: [], serviceTypes: [{ id: 1, LicenseReportable: 1 }],
        weekStart: '2026-09-28', today: '2026-10-05', nowTime: '12:00',
    });
    const ids = JSON.stringify(week);
    assert.ok(ids.includes('101') && !ids.includes('102'), 'standalone left out');
});

test('OLQA: a choir piece is not reported at all', () => {
    const week = collectWeek({
        services: [{ id: 1, Datum: '2026-10-04', Uhrzeit: '10:15:00', Auswahl: 1, Livestreamed: 1, Offertory: 70, 'Opening Hymn': 71 }],
        works: [{ id: 70, Title: 'Anthem', CategoryID: 1 }, { id: 71, Title: 'Hymn', CategoryID: 4 }],
        serviceTypes: [{ id: 1, LicenseReportable: 1 }], weekStart: '2026-09-28', today: '2026-10-05', nowTime: '12:00',
    });
    const by = Object.fromEntries(week.rows.map(r => [r.workId, [r.reprint, r.podcast]]));
    assert.deepEqual(by, { 71: [1, 1] });
});

test('OLQA: a Mass setting is one entry; a part with its own, different line is its own entry', async () => {
    const { setWorkIndex } = await import('file://' + resolve(root, 'src/core/license-info.js'));
    const works = [
        { id: 100, Title: 'Mass of X', CategoryID: 22, CopyrightText: '© 2010 GIA' },
        { id: 101, Title: 'Holy', CategoryID: 22, ParentWorkID: 100 },
        { id: 102, Title: 'Lamb of God', CategoryID: 22, ParentWorkID: 100, CopyrightText: '© 2010  GIA' },
        { id: 103, Title: 'Amen', CategoryID: 22, ParentWorkID: 100, CopyrightText: 'Music: Danish Amen' },
    ];
    setWorkIndex(works);
    const week = collectWeek({
        services: [{ id: 1, Datum: '2026-10-04', Uhrzeit: '10:15:00', Auswahl: 1, Livestreamed: 1, Holy: 101, Agnus: 102, Amen: 103 }],
        works, serviceTypes: [{ id: 1, LicenseReportable: 1 }], weekStart: '2026-09-28', today: '2026-10-05', nowTime: '12:00',
    });
    setWorkIndex([]);
    assert.deepEqual(Object.fromEntries(week.rows.map(r => [r.workId, r.reprint])), { 100: 1, 103: 1 });
});

console.log(`\n${passed} tests passed`);
