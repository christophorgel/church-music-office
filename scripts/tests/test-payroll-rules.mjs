/**
 * scripts/tests/test-payroll-rules.mjs
 * Unit-Tests für /src/core/payroll-rules.js (Abwesenheits-Regel, Chor-Mitgliedschaft am Dienstdatum).
 *
 * Run: node scripts/tests/test-payroll-rules.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const {
    absenceBlocksPay, isLeaderAbsent, buildLeaderMemberships, leaderInChoirsOn, choirMembershipFields,
    feeAmount, effectiveFee, stipendApplies, dutyKind, dutyFee, isPayee, computeDutyLines,
    roleUnpaid, beforeDutyPayStart,
} = await import(
    'file://' + resolve(here, '../../src/core/payroll-rules.js')
);

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
}

// ── Abwesenheiten: nur genehmigte kosten den Fee ──
const abs = (Status, extra = {}) => ({ DiensteID: 100, BenutzerID: 7, Status, ...extra });

test('genehmigt → abwesend', () => {
    assert.equal(isLeaderAbsent([abs('approved')], 100, 7), true);
});
test('Groß-/Kleinschreibung und Leerzeichen egal', () => {
    assert.equal(isLeaderAbsent([abs(' Approved ')], 100, 7), true);
});
test('offener Antrag (pending) → wird bezahlt', () => {
    assert.equal(isLeaderAbsent([abs('pending')], 100, 7), false);
});
test('abgelehnt (denied) → wird bezahlt', () => {
    assert.equal(isLeaderAbsent([abs('denied')], 100, 7), false);
});
test('Alt-Eintrag ohne Status → gilt als genehmigt', () => {
    assert.equal(isLeaderAbsent([abs(null)], 100, 7), true);
    assert.equal(isLeaderAbsent([abs('')], 100, 7), true);
    assert.equal(isLeaderAbsent([{ DiensteID: 100, BenutzerID: 7 }], 100, 7), true);
});
test('abgelehnt + später genehmigt (zwei Einträge) → abwesend', () => {
    assert.equal(isLeaderAbsent([abs('denied'), abs('approved')], 100, 7), true);
});
test('anderer Dienst / anderer Leader zählt nicht', () => {
    assert.equal(isLeaderAbsent([abs('approved')], 101, 7), false);
    assert.equal(isLeaderAbsent([abs('approved')], 100, 8), false);
});
test('IDs als String oder Zahl', () => {
    assert.equal(isLeaderAbsent([abs('approved', { DiensteID: '100', BenutzerID: '7' })], 100, '7'), true);
});
test('Alt-Feldnamen (Choir Rehearsals / Section Leader)', () => {
    assert.equal(isLeaderAbsent([{ 'Choir Rehearsals': 100, 'Section Leader': 7, Status: 'approved' }], 100, 7), true);
    assert.equal(isLeaderAbsent([{ 'Choir Rehearsals': 100, 'Section Leader': 7, Status: 'pending' }], 100, 7), false);
});
test('unbekannter Status → wird bezahlt', () => {
    assert.equal(absenceBlocksPay({ Status: 'cancelled' }), false);
});
test('leere/fehlende Liste', () => {
    assert.equal(isLeaderAbsent(null, 100, 7), false);
    assert.equal(isLeaderAbsent([], 100, 7), false);
});

// ── Chor-Mitgliedschaft am Dienstdatum (Payroll außerhalb der Saison) ──
const cm = (ChoirID, Active, ActiveUntil = null, BenutzerID = 7) => ({ BenutzerID, ChoirID, Active, ActiveUntil });

test('aktive Mitgliedschaft zählt an jedem Datum', () => {
    const m = buildLeaderMemberships([cm(4, true)]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-12'), true);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2030-01-01'), true);
});
test('ausgeschieden: zählt bis einschließlich ActiveUntil', () => {
    const m = buildLeaderMemberships([cm(4, false, '2026-07-31')]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-12'), true);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-31'), true);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-08-01'), false);
});
test('beendet ohne ActiveUntil (Altbestand) zählt nicht', () => {
    const m = buildLeaderMemberships([cm(4, false, null)]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-12'), false);
});
test('Active als 0/1/String wie aus der DB', () => {
    assert.equal(leaderInChoirsOn(buildLeaderMemberships([cm(4, 1)]), 7, [4], '2026-07-12'), true);
    assert.equal(leaderInChoirsOn(buildLeaderMemberships([cm(4, '0', '2026-07-31')]), 7, ['4'], '2026-07-12'), true);
    assert.equal(leaderInChoirsOn(buildLeaderMemberships([cm(4, 0)]), 7, [4], '2026-07-12'), false);
});
test('Chor nicht dem Dienst zugeordnet → zählt nicht', () => {
    const m = buildLeaderMemberships([cm(4, true)]);
    assert.equal(leaderInChoirsOn(m, 7, [5, 6], '2026-07-12'), false);
    assert.equal(leaderInChoirsOn(m, 7, [], '2026-07-12'), false);
});
test('mehrere Zeilen je Chor: aktiv schlägt beendet', () => {
    const m = buildLeaderMemberships([cm(4, false, '2026-03-31'), cm(4, true)]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2027-01-01'), true);
    const m2 = buildLeaderMemberships([cm(4, true), cm(4, false, '2026-03-31')]);
    assert.equal(leaderInChoirsOn(m2, 7, [4], '2027-01-01'), true);
});
test('mehrere beendete Zeilen je Chor: das spätere Ende zählt', () => {
    const m = buildLeaderMemberships([cm(4, false, '2026-07-31'), cm(4, false, '2026-03-31')]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-15'), true);
});
test('anderer Leader / unbekannter Leader', () => {
    const m = buildLeaderMemberships([cm(4, true, null, 8)]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-12'), false);
    assert.equal(leaderInChoirsOn(m, '8', [4], '2026-07-12'), true);
});
test('Records mit fields-Hülle und ohne IDs', () => {
    const m = buildLeaderMemberships([{ fields: cm(4, true) }, { BenutzerID: 7 }]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-12'), true);
});
test('ActiveUntil als DATETIME-String', () => {
    const m = buildLeaderMemberships([cm(4, false, '2026-07-31 00:00:00')]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-31'), true);
});
test('ungültiges Dienstdatum bei beendeter Mitgliedschaft → zählt nicht', () => {
    const m = buildLeaderMemberships([cm(4, false, '2026-07-31')]);
    assert.equal(leaderInChoirsOn(m, 7, [4], ''), false);
});

// ── Ein-/Austragen: Felder für ChoirMembers ──
test('austragen hält den letzten Tag fest', () => {
    assert.deepEqual(choirMembershipFields(false, '2026-09-22'), { Active: false, ActiveUntil: '2026-09-22' });
});
test('wieder eintragen löscht das Enddatum', () => {
    assert.deepEqual(choirMembershipFields(true, '2026-09-22'), { Active: true, ActiveUntil: null });
});
test('ausgetragen am Tag X zählt für Dienste bis X', () => {
    const f = choirMembershipFields(false, '2026-07-20');
    const m = buildLeaderMemberships([{ BenutzerID: 7, ChoirID: 4, ...f }]);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-19'), true);
    assert.equal(leaderInChoirsOn(m, 7, [4], '2026-07-21'), false);
});
test('ungültiges Datum → kein Enddatum', () => {
    assert.deepEqual(choirMembershipFields(false, ''), { Active: false, ActiveUntil: null });
});

// ── Honorare: persönlicher Satz vor Rollen-Standard ──
const cfgOf = (o) => (k) => o[k];
const CFG = cfgOf({
    payroll_fee_cantor_service: '60',
    payroll_fee_organist_service: '90', payroll_fee_organist_rehearsal: '40',
    wedding_fee_cantor: '200', wedding_fee_organist: '300',
});

test('feeAmount: leer/ungültig/negativ → null, 0 bleibt 0', () => {
    assert.equal(feeAmount(null), null);
    assert.equal(feeAmount(''), null);
    assert.equal(feeAmount('  '), null);
    assert.equal(feeAmount('abc'), null);
    assert.equal(feeAmount(-5), null);
    assert.equal(feeAmount(0), 0);
    assert.equal(feeAmount('75'), 75);
});
test('effectiveFee: ohne persönlichen Satz → Rollen-Standard', () => {
    assert.equal(effectiveFee({}, 'cantor', 'service', CFG), 60);
    assert.equal(effectiveFee({ FeeService: null }, 'organist', 'rehearsal', CFG), 40);
});
test('effectiveFee: persönlicher Satz schlägt Standard, auch 0 (= unbezahlt)', () => {
    assert.equal(effectiveFee({ FeeService: 80 }, 'cantor', 'service', CFG), 80);
    assert.equal(effectiveFee({ FeeService: 0 }, 'cantor', 'service', CFG), 0);
    assert.equal(effectiveFee({ FeeRehearsal: '30' }, 'organist', 'rehearsal', CFG), 30);
});
test('effectiveFee: kein Standard gesetzt → 0', () => {
    assert.equal(effectiveFee({}, 'sectionLeader', 'service', CFG), 0);
    assert.equal(effectiveFee({}, 'cantor', 'service', undefined), 0);
});

// ── Stipend-Häkchen je Dienst ──
test('stipendApplies: Standard — Staff nein, alle anderen ja', () => {
    assert.equal(stipendApplies({}, 'cantor', { Staff: 0 }), true);
    assert.equal(stipendApplies({}, 'cantor', { Staff: true }), false);
    assert.equal(stipendApplies({ OrganistStipend: null }, 'organist', { Staff: 1 }), false);
});
test('stipendApplies: gesetztes Häkchen schlägt den Standard', () => {
    assert.equal(stipendApplies({ CantorStipend: true }, 'cantor', { Staff: true }), true);
    assert.equal(stipendApplies({ OrganistStipend: 0 }, 'organist', { Staff: 0 }), false);
    assert.equal(stipendApplies({ OrganistStipend: false }, 'organist', {}), false);
    // Häkchen der anderen Rolle zählt nicht
    assert.equal(stipendApplies({ OrganistStipend: true }, 'cantor', { Staff: true }), false);
});

// ── Art des Einsatzes ──
test('dutyKind: Proben nur für Organisten, abgesagte Proben, No music provided', () => {
    assert.equal(dutyKind({ Auswahl: 5 }, 'organist'), 'rehearsal');
    assert.equal(dutyKind({ Auswahl: 6 }, 'organist'), 'rehearsal');
    assert.equal(dutyKind({ Auswahl: 5 }, 'cantor'), null);
    assert.equal(dutyKind({ Auswahl: 6 }, 'cantor'), null);
    assert.equal(dutyKind({ Auswahl: 5, NoRehearsal: true }, 'organist'), null);
    assert.equal(dutyKind({ Auswahl: 8, NotResponsible: 1 }, 'organist'), null);
});
test('dutyKind: Kantor in Messe mit Chor nie, Organist schon', () => {
    assert.equal(dutyKind({ Auswahl: 3, WithChoir: true }, 'cantor'), null);
    assert.equal(dutyKind({ Auswahl: 3, WithChoir: true }, 'organist'), 'service');
    assert.equal(dutyKind({ Auswahl: 3 }, 'cantor'), 'service');
    assert.equal(dutyKind({ Auswahl: 10 }, 'cantor'), 'service');
});
test('dutyKind: Beerdigung, Hochzeit, Quinceañera sind Privatgeschäft → nie', () => {
    for (const a of [7, 8, 15]) {
        assert.equal(dutyKind({ Auswahl: a }, 'cantor'), null);
        assert.equal(dutyKind({ Auswahl: a }, 'organist'), null);
    }
});

// ── Honorar je Einsatz ──
test('dutyFee: Hochzeit usw. nie, auch mit gesetzten wedding_fee_*', () => {
    assert.equal(dutyFee({}, 'cantor', { Auswahl: 8 }, CFG), 0);
    assert.equal(dutyFee({ FeeService: 350 }, 'organist', { Auswahl: 8 }, CFG), 0);
    assert.equal(dutyFee({}, 'organist', { Auswahl: 7 }, CFG), 0);
});
test('dutyFee: Dienst und Probe nutzen den jeweiligen Satz', () => {
    assert.equal(dutyFee({}, 'organist', { Auswahl: 3 }, CFG), 90);
    assert.equal(dutyFee({}, 'organist', { Auswahl: 5 }, CFG), 40);
});
test('roleUnpaid: Kantor-/Organisten-Standard 0 → Rolle unbezahlt, auch mit persönlichem Satz', () => {
    const cfg = cfgOf({ payroll_fee_cantor_service: '0', payroll_fee_organist_service: '90' });
    assert.equal(roleUnpaid('cantor', 'service', cfg), true);
    assert.equal(roleUnpaid('organist', 'service', cfg), false);
    assert.equal(roleUnpaid('cantor', 'service', cfgOf({})), false);      // leer ≠ 0
    assert.equal(roleUnpaid('sectionLeader', 'service', cfgOf({ payroll_fee_section_leader_service: '0' })), false);
    assert.equal(dutyFee({ FeeService: 70 }, 'cantor', { Auswahl: 3 }, cfg), 0);
    assert.equal(dutyFee({ FeeService: 70 }, 'organist', { Auswahl: 3 }, cfg), 70);
});
test('dutyFee: Section Leader als Kantor → Section-Leader-Satz, trotz Kantor-Standard 0 und Stichtag', () => {
    const cfg = cfgOf({ payroll_fee_cantor_service: '0', payroll_duty_pay_start: '2026-10-01' });
    const sl = { 'Section Leader': 1, Kantor: 1, FeeService: 70 };
    assert.equal(dutyFee(sl, 'cantor', { Auswahl: 3 }, cfg, '2026-09-13'), 70);
    assert.equal(dutyFee(sl, 'cantor', { Auswahl: 3, WithChoir: 1 }, cfg, '2026-09-13'), 0);   // Messe mit Chor
    assert.equal(dutyFee(sl, 'cantor', { Auswahl: 8 }, cfg, '2026-09-13'), 0);                 // Hochzeit
    assert.equal(dutyFee({ 'Section Leader': 1 }, 'cantor', { Auswahl: 3 },
        cfgOf({ payroll_fee_section_leader_service: '65' })), 65);                               // Standard-SL-Satz
});
test('beforeDutyPayStart: Stichtag für Kantoren/Organisten', () => {
    const cfg = cfgOf({ ...{ payroll_fee_organist_service: '90' }, payroll_duty_pay_start: '2026-10-01' });
    assert.equal(beforeDutyPayStart('2026-09-30', cfg), true);
    assert.equal(beforeDutyPayStart('2026-10-01', cfg), false);
    assert.equal(beforeDutyPayStart('2026-09-30', cfgOf({})), false);    // kein Stichtag
    assert.equal(dutyFee({}, 'organist', { Auswahl: 3, Datum: '2026-09-27' }, cfg), 0);
    assert.equal(dutyFee({}, 'organist', { Auswahl: 3, Datum: '2026-10-04' }, cfg), 90);
});

test('isPayee: Section Leader, Kantor oder Organist', () => {
    assert.equal(isPayee({ 'Section Leader': 1 }), true);
    assert.equal(isPayee({ Kantor: true }), true);
    assert.equal(isPayee({ Organist: '1' }), true);
    assert.equal(isPayee({ Pianist: 1, Chor: 1 }), false);
});

// ── Soll-Zeilen Kantor/Organist ──
const people = [
    { BenutzerID: 1, Vorname: 'Ann', Nachname: 'Cantor', Kantor: 1 },
    { BenutzerID: 2, Vorname: 'Olga', Nachname: 'Organ', Organist: 1, FeeService: 110 },
    { BenutzerID: 3, Vorname: 'Mia', Nachname: 'Director', Organist: 1, Kantor: 1, Staff: 1 },
    { BenutzerID: 4, Vorname: 'Sam', Nachname: 'Leader', 'Section Leader': 1, Kantor: 1, FeeService: 70 },
];
const svc = (id, Auswahl, extra = {}) => ({ DiensteID: id, Datum: '2026-10-04', Uhrzeit: '09:30:00', Auswahl, ...extra });
const run = (services, extra = {}) => computeDutyLines({
    services, people, cfg: CFG,
    isActiveOn: () => true,
    slotKey: s => `${s.Datum}|${s.Uhrzeit.slice(0, 5)}`,
    suffix: s => `[${s.DiensteID}:${s.Uhrzeit}]`,
    dateOf: s => s.Datum,
    subIds: { cantor: 11, organist: 12 },
    ...extra,
});

test('Kantor ohne Section-Leader-Rolle wird bezahlt (Rollen-Standard)', () => {
    const [l] = run([svc(100, 3, { BenutzerID: 1 })]);
    assert.equal(l.amount, 60);
    assert.equal(l.sub_category_id, '11');
    assert.equal(l.description, 'Payroll: Ann Cantor — Cantor (2026-10-04) [100:09:30:00]');
});
test('Organist: Service und Probe, persönlicher Satz', () => {
    const lines = run([svc(100, 3, { OrganistID: 2, WithChoir: 1 }), svc(101, 5, { OrganistID: 2, Uhrzeit: '19:00:00' })]);
    assert.deepEqual(lines.map(l => [l.amount, l.sub_category_id, l.description]), [
        [110, '12', 'Payroll: Olga Organ — Organist (2026-10-04) [100:09:30:00]'],
        [40, '12', 'Payroll: Olga Organ — Organist Rehearsal (2026-10-04) [101:19:00:00]'],
    ]);
});
test('Staff: standardmäßig nicht bezahlt, mit Häkchen schon', () => {
    assert.equal(run([svc(100, 3, { OrganistID: 3, BenutzerID: 3 })]).length, 0);
    const lines = run([svc(102, 3, { OrganistID: 3, OrganistStipend: 1, BenutzerID: 3 })]);
    assert.deepEqual(lines.map(l => [l.role, l.amount]), [['organist', 90]]);
});
test('Hochzeit mit Stipend-Häkchen → trotzdem keine Zeile (Privatgeschäft)', () => {
    assert.equal(run([svc(102, 8, { OrganistID: 2, OrganistStipend: 1, BenutzerID: 1, CantorStipend: 1 })]).length, 0);
});
test('Stichtag: Dienste davor bekommen keine Kantor-/Organisten-Zeile', () => {
    const cfg = (k) => (k === 'payroll_duty_pay_start' ? '2026-10-05' : CFG(k));
    assert.equal(run([svc(100, 3, { OrganistID: 2 })], { cfg }).length, 0);
    assert.equal(run([{ ...svc(104, 3, { OrganistID: 2 }), Datum: '2026-10-11' }], { cfg }).length, 1);
});
test('Kantor-Standard 0: reine Kantoren unbezahlt, Section Leader als Kantor weiter mit 70', () => {
    const cfg = (k) => (k === 'payroll_fee_cantor_service' ? '0' : CFG(k));
    const [l] = run([svc(100, 3, { BenutzerID: 4 })], { cfg });
    assert.equal(l.amount, 70);
    assert.equal(l.description, 'Payroll: Sam Leader — Cantor (2026-10-04) [100:09:30:00]');
    assert.equal(run([svc(100, 3, { BenutzerID: 1, OrganistID: 2 })], { cfg }).map(l => l.role).join(), 'organist');
});
test('Stichtag gilt nicht für Section Leader als Kantor', () => {
    const cfg = (k) => (k === 'payroll_duty_pay_start' ? '2026-10-05' : k === 'payroll_fee_cantor_service' ? '0' : CFG(k));
    assert.deepEqual(run([svc(100, 3, { BenutzerID: 4, OrganistID: 2 })], { cfg }).map(l => [l.role, l.amount]), [['cantor', 70]]);
});
test('Häkchen aus → kein Honorar, auch für Nicht-Staff', () => {
    assert.equal(run([svc(100, 3, { BenutzerID: 1, CantorStipend: 0 })]).length, 0);
});
test('Section Leader zur selben Zeit schon bezahlt → keine Kantor-Zeile', () => {
    const paidSlots = new Map([['4', new Set(['2026-10-04|09:30'])]]);
    assert.equal(run([svc(100, 3, { BenutzerID: 4 })], { paidSlots }).length, 0);
    assert.equal(run([svc(100, 3, { BenutzerID: 4 })]).length, 1);
});
test('Section Leader zur selben Zeit schon bezahlt → auch keine Organist-Zeile (Dienst und Probe)', () => {
    const paidSlots = new Map([['4', new Set(['2026-10-04|09:30', '2026-10-04|19:00'])]]);
    assert.equal(run([svc(100, 3, { OrganistID: 4, WithChoir: 1 })], { paidSlots }).length, 0);
    assert.equal(run([svc(101, 5, { OrganistID: 4, Uhrzeit: '19:00:00' })], { paidSlots }).length, 0);
});
test('Kantor und Organist derselbe Mensch beim selben Dienst → beide Rollen bezahlt', () => {
    const lines = run([svc(100, 3, { BenutzerID: 1, OrganistID: 1 })], { people: [{ ...people[0], Organist: 1 }] });
    assert.deepEqual(lines.map(l => l.role), ['cantor', 'organist']);
});
test('Kantor bei einer Probe (z. B. Alt-Eintrag) → keine Zeile', () => {
    assert.equal(run([svc(103, 5, { BenutzerID: 1, Uhrzeit: '19:00:00' })]).length, 0);
});
test('fehlende Subkategorie, Austritt, unbekannte Person, 0-Honorar → keine Zeile', () => {
    assert.equal(run([svc(100, 3, { OrganistID: 2 })], { subIds: { cantor: 11 } }).length, 0);
    assert.equal(run([svc(100, 3, { BenutzerID: 1 })], { isActiveOn: () => false }).length, 0);
    assert.equal(run([svc(100, 3, { BenutzerID: 99 })]).length, 0);
    assert.equal(run([svc(100, 3, { BenutzerID: 1 })], { cfg: () => '' }).length, 0);
});

console.log(`\n${passed} passed`);
