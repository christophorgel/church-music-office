/**
 * /src/core/payroll-rules.js
 * Reine Entscheidungsregeln der Section-Leader-Payroll (ohne DOM, ohne Daten laden) —
 * genutzt von Budget (Planung, Auswertung), Choir und UserEditForm, getestet in scripts/tests/test-payroll-rules.mjs.
 */
import { PRIVATE_SERVICE_TYPES } from './rituals.js';

/**
 * Zählt dieser Absences-Eintrag als Abwesenheit (→ kein Fee für den Dienst)?
 * Nur genehmigte Abwesenheiten. Ein offener Antrag (pending) oder ein abgelehnter (denied)
 * ändert nichts an der Bezahlung. Alt-Einträge ohne Status stammen aus der Zeit vor dem
 * Antrags-Workflow und gelten als genehmigt (wie Services, Dashboard, AbsenceModal).
 */
export function absenceBlocksPay(absence) {
    const status = String(absence?.Status ?? '').trim().toLowerCase();
    return status === '' || status === 'approved';
}

/**
 * Hat der Leader für diesen Dienst eine genehmigte Abwesenheit?
 * Feldnamen: DiensteID/BenutzerID (SQL), 'Choir Rehearsals'/'Section Leader' (Alt-Export).
 */
export function isLeaderAbsent(absences, serviceId, leaderId) {
    return (absences || []).some(a =>
        String(a['Choir Rehearsals'] || a.DiensteID) === String(serviceId) &&
        String(a['Section Leader'] || a.BenutzerID) === String(leaderId) &&
        absenceBlocksPay(a)
    );
}

/** Wahr-Werte wie toBool() in Payments.js (1, true, '1', 'true', 'ja', 'y', 'x'). */
function isTrue(v) {
    const s = String(v ?? '').trim().toLowerCase();
    return v === true || v === 1 || s === '1' || s === 'true' || s === 'ja' || s === 'y' || s === 'x';
}

/** 'YYYY-MM-DD' aus einem DATE-Wert, sonst ''. */
function isoDay(v) {
    const s = String(v ?? '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * Chor-Mitgliedschaften je Benutzer, mit Enddatum:
 * BenutzerID → Map<ChoirID, bis>, bis = null (aktiv, unbegrenzt) oder 'YYYY-MM-DD'
 * (letzter Tag einer beendeten Mitgliedschaft, ChoirMembers.ActiveUntil).
 * Beendete Mitgliedschaften ohne ActiveUntil (vor Migration 098 oder anders beendet)
 * zählen nie — wie bisher.
 */
export function buildLeaderMemberships(choirMembers) {
    const out = new Map();
    for (const cm of choirMembers || []) {
        const r = cm.fields || cm;
        const bid = String(r.BenutzerID || ''); const cid = String(r.ChoirID || '');
        if (!bid || !cid) continue;
        const until = isTrue(r.Active) ? null : isoDay(r.ActiveUntil);
        if (until === '') continue;
        if (!out.has(bid)) out.set(bid, new Map());
        const mine = out.get(bid);
        // Mehrere Zeilen für denselben Chor: aktiv schlägt beendet, sonst das spätere Ende
        if (!mine.has(cid)) mine.set(cid, until);
        else if (mine.get(cid) !== null && (until === null || until > mine.get(cid))) mine.set(cid, until);
    }
    return out;
}

/**
 * War der Leader am Dienstdatum Mitglied einer der dem Dienst zugeordneten Gruppen?
 * Maßgeblich ist das Datum des Dienstes, nicht der heutige Stand: ein inzwischen
 * ausgeschiedener Leader bleibt für Dienste bis einschließlich ActiveUntil abrechenbar.
 */
export function leaderInChoirsOn(memberships, leaderId, choirIds, dateISO) {
    const mine = memberships?.get(String(leaderId));
    if (!mine || !mine.size) return false;
    const day = isoDay(dateISO);
    return (choirIds || []).some(cid => {
        const key = String(cid);
        if (!mine.has(key)) return false;
        const until = mine.get(key);
        return until === null || (day !== '' && day <= until);
    });
}

/**
 * Felder für das Ein-/Austragen einer Chor-Mitgliedschaft (ChoirMembers).
 * Austragen hält den letzten Tag fest (Standard: heute), damit die Payroll außerhalb der
 * Saison Dienste bis dahin weiter zählt. Wieder eintragen löscht das Enddatum.
 * Genutzt von Choir.js (Aktiv-Umschalter) und UserEditForm.js (Gruppen, Rollen, Ausscheiden).
 */
export function choirMembershipFields(active, untilISO) {
    return active ? { Active: true, ActiveUntil: null } : { Active: false, ActiveUntil: isoDay(untilISO) || null };
}

// ============================================================
// HONORARE: Rollen-Standard + persönlicher Satz, Stipend je Dienst
// ============================================================

/**
 * AppConfig-Schlüssel der Standard-Honorare je Rolle (Settings → General → Payroll).
 * Ein persönlicher Satz (Benutzer.FeeService / FeeRehearsal) geht vor — außer bei Kantor und
 * Organist ist der Standard ausdrücklich 0: dann bezahlt die Gemeinde diese Rolle gar nicht
 * (roleUnpaid). Ausnahme: Section Leader, die als Kantor einspringen, bekommen wie seit jeher
 * ihren Section-Leader-Service-Satz (dutyFee).
 */
export const FEE_DEFAULT_KEYS = {
    sectionLeader: { service: 'payroll_fee_section_leader_service', rehearsal: 'payroll_fee_section_leader_rehearsal' },
    cantor:        { service: 'payroll_fee_cantor_service' },   // Kantoren werden nur für Dienste bezahlt
    organist:      { service: 'payroll_fee_organist_service',       rehearsal: 'payroll_fee_organist_rehearsal' },
};

/**
 * Beerdigung (7), Hochzeit (8), Quinceañera (15): Privatgeschäft zwischen Familie und Musiker,
 * läuft nicht über die Gemeinde → nie Kantor-/Organisten-Zeilen in der Payroll.
 */
export { PRIVATE_SERVICE_TYPES };

/**
 * Ab diesem Tag (AppConfig, 'YYYY-MM-DD') werden Kantoren und Organisten über die Payroll bezahlt.
 * Leer = ohne Stichtag. Dienste davor wurden anders abgerechnet und bekommen keine Zeile.
 */
export const DUTY_PAY_START_KEY = 'payroll_duty_pay_start';

/** Dienste-Spalten der Stipend-Häkchen (NULL = Standard nach Rolle). */
const STIPEND_FIELDS = { cantor: 'CantorStipend', organist: 'OrganistStipend' };

/** Betrag aus DB/AppConfig: leer/ungültig/negativ → null (= nicht gesetzt), sonst Zahl. */
export function feeAmount(v) {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Honorar einer Person für eine Rolle: persönlicher Satz, sonst Rollen-Standard, sonst 0.
 * Ein persönlicher Satz von 0 heißt bewusst „unbezahlt" und schlägt den Standard.
 *
 * @param {object}   person  Benutzer-Zeile
 * @param {string}   role    'sectionLeader' | 'cantor' | 'organist'
 * @param {string}   kind    'service' | 'rehearsal'
 * @param {Function} cfg     key → Wert (configService.get)
 */
export function effectiveFee(person, role, kind, cfg) {
    const own = feeAmount(kind === 'rehearsal' ? person?.FeeRehearsal : person?.FeeService);
    if (own !== null) return own;
    const key = FEE_DEFAULT_KEYS[role]?.[kind];
    return (key && feeAmount(cfg?.(key))) || 0;
}

/** Bezahlt die Gemeinde diese Rolle/Art gar nicht? (Kantor/Organist mit Standard ausdrücklich 0) */
export function roleUnpaid(role, kind, cfg) {
    if (role !== 'cantor' && role !== 'organist') return false;
    const key = FEE_DEFAULT_KEYS[role]?.[kind];
    return !!key && feeAmount(cfg?.(key)) === 0;
}

/** Liegt der Tag vor dem Stichtag für Kantoren-/Organisten-Honorare? */
export function beforeDutyPayStart(dateISO, cfg) {
    const start = isoDay(cfg?.(DUTY_PAY_START_KEY));
    const day = isoDay(dateISO);
    return start !== '' && day !== '' && day < start;
}

/** Standard des Stipend-Häkchens: Staff (fest angestellt) nein, alle anderen ja. */
export function stipendDefault(person) {
    return !isTrue(person?.Staff);
}

/** Wird die Person für diesen Dienst in dieser Rolle bezahlt? Gesetztes Häkchen schlägt den Standard. */
export function stipendApplies(service, role, person) {
    const v = service?.[STIPEND_FIELDS[role]];
    if (v === null || v === undefined || v === '') return stipendDefault(person);
    return isTrue(v);
}

/**
 * Art des Einsatzes für Kantor/Organist: 'service' | 'rehearsal' | null (nicht abrechenbar).
 *  - „No music provided" (NotResponsible) → nie
 *  - Beerdigung, Hochzeit, Quinceañera (PRIVATE_SERVICE_TYPES) → nie, Privatgeschäft
 *  - Proben (5 Chor, 6 Section Leader) → nur Organist 'rehearsal', abgesagte (NoRehearsal) nie
 *  - Kantor in Messen MIT Chor (1–4 + WithChoir) → nie; dort singen die Section Leader
 *  - alles andere → 'service'
 */
export function dutyKind(service, role) {
    if (isTrue(service?.NotResponsible)) return null;
    const auswahl = Number(service?.Auswahl);
    if (PRIVATE_SERVICE_TYPES.includes(auswahl)) return null;
    if (auswahl === 5 || auswahl === 6) return role === 'organist' && !isTrue(service?.NoRehearsal) ? 'rehearsal' : null;
    if (role === 'cantor' && auswahl >= 1 && auswahl <= 4 && isTrue(service?.WithChoir)) return null;
    return 'service';
}

/**
 * Honorar für einen Einsatz: 0, wenn nicht abrechenbar (dutyKind), die Rolle gar nicht bezahlt
 * wird (roleUnpaid) oder der Dienst vor dem Stichtag liegt (beforeDutyPayStart). Sonst der Satz der Person.
 *
 * Section Leader als Kantor (Dienst ohne Chor): immer ihr Section-Leader-Service-Satz — so wurden
 * sie schon vor den Kantor-/Organisten-Honoraren bezahlt; Kantor-Standard 0 und Stichtag gelten
 * für sie nicht. Singen sie zur selben Zeit im Chor, verhindert paidSlots die Doppelzahlung.
 *
 * @param {string} [dateISO] Dienstdatum 'YYYY-MM-DD' (Standard: service.Datum)
 */
export function dutyFee(person, role, service, cfg, dateISO = service?.Datum) {
    const kind = dutyKind(service, role);
    if (!kind) return 0;
    if (role === 'cantor' && isTrue(person?.['Section Leader'])) return effectiveFee(person, 'sectionLeader', 'service', cfg);
    if (roleUnpaid(role, kind, cfg)) return 0;
    if (beforeDutyPayStart(dateISO, cfg)) return 0;
    return effectiveFee(person, role, kind, cfg);
}

/** Zeilen-Label je Rolle und Art — Teil der Beschreibung, darf sich für bestehende Zeilen nicht ändern. */
function dutyLabel(role, kind) {
    if (role !== 'organist') return 'Cantor';
    return kind === 'rehearsal' ? 'Organist Rehearsal' : 'Organist';
}

/** Taucht die Person in der Payroll auf (Section Leader, Kantor oder Organist)? */
export function isPayee(person) {
    return isTrue(person?.['Section Leader']) || isTrue(person?.Kantor) || isTrue(person?.Organist);
}

/**
 * Soll-Zeilen der Kantoren- und Organistendienste eines Monats.
 *
 * @param {object}   o
 * @param {object[]} o.services     Dienste des Monats
 * @param {object[]} o.people       alle Benutzer
 * @param {Function} o.cfg          key → Wert
 * @param {Function} o.isActiveOn   (person, dateISO) → bool (Austritt)
 * @param {Function} o.slotKey      (service) → 'YYYY-MM-DD|HH:MM'
 * @param {Function} o.suffix       (service) → '[DiensteID:HH:MM]'
 * @param {Function} o.dateOf       (service) → 'YYYY-MM-DD'
 * @param {Map}      [o.paidSlots]  String(BenutzerID) → Set<slotKey>, als Section Leader schon bezahlt (Dienste + Proben)
 * @param {object}   o.subIds       { cantor, organist } — Subkategorie-IDs (fehlend → Rolle entfällt)
 * @returns {object[]} [{leaderName, benutzer_id, sub_category_id, date, amount, description, role}]
 */
export function computeDutyLines({ services, people, cfg, isActiveOn, slotKey, suffix, dateOf, paidSlots = new Map(), subIds = {} }) {
    const byId = new Map((people || []).map(p => [String(p.BenutzerID ?? p.id), p]));
    const lines = [];
    for (const service of services || []) {
        for (const [role, field] of [['cantor', 'BenutzerID'], ['organist', 'OrganistID']]) {
            const uid = service?.[field];
            if (!uid || !subIds[role]) continue;
            const person = byId.get(String(uid));
            if (!person) continue;
            const kind = dutyKind(service, role);
            if (!kind) continue;
            const date = dateOf(service);
            if (!date || !isActiveOn(person, date)) continue;
            if (!stipendApplies(service, role, person)) continue;
            // Zur selben Zeit schon als Section Leader bezahlt (singt im Chor) → nicht zusätzlich als
            // Kantor oder Organist. Kantor UND Organist beim selben Dienst werden beide bezahlt.
            if (paidSlots.get(String(uid))?.has(slotKey(service))) continue;
            const amount = dutyFee(person, role, service, cfg, date);
            if (!(amount > 0)) continue;
            const name = `${person.Vorname || ''} ${person.Nachname || ''}`.trim();
            lines.push({
                leaderName: name,
                benutzer_id: person.BenutzerID ?? person.id,
                sub_category_id: String(subIds[role]),
                date,
                amount,
                description: `Payroll: ${name} — ${dutyLabel(role, kind)} (${date}) ${suffix(service)}`,
                role,
            });
        }
    }
    return lines;
}
