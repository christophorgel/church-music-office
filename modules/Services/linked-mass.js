/**
 * /modules/Services/linked-mass.js
 *
 * Gekoppelte Messen: Mehrere Messen eines Tages teilen sich EINEN Musik-/Liturgieplan.
 * Eine "Hauptmesse" trägt den Plan, die übrigen Messen des Tages erben ihn
 * (öffnen dasselbe Modal, spiegeln Status/Vollständigkeit, erscheinen nicht als
 * eigene Slide-Stationen).
 *
 *   Wochenende (OLQA): Master = ERSTE Messe des Wochenendes (Sa-Vigil 17:00, sonst frueheste
 *                   Sonntagsmesse) ← alle uebrigen Sonntagsmessen (07:00, 08:30, 10:15, 12:00, 17:00).
 *                   Der Master gilt fuer alle Messen; eine Messe mit EIGENEM Eintrag in einem Slot
 *                   behaelt diesen (Override, Dienste-Spalte der Messe selbst). Das Chorstueck nach
 *                   der Kommunion (PostCommunionAnthem) liegt immer an der Chor-Messe.
 *   Ash Wednesday:  Haupt = 19:30 (7:30 PM)  ← ALLE übrigen Messen des Tages (07:00, 12:05, 17:30)
 *   Immaculate Conception (8.12., Holy Day of Obligation an einem Werktag): wie ein Wochenende — Master =
 *                   Vorabendmesse am 7.12. (Mo–Fr ab 15:00), sonst früheste Messe des 8.12. ← alle Messen des
 *                   8.12.; Schulmesse (eigener Typ) bleibt eigenständig. Seit 11.11.2026 (vorher 09:00 als Tageshauptmesse).
 *   Christmas:      24.12. und 25.12. nie gekoppelt — jede Messe hat ihr eigenes Programm (seit 11.11.2026).
 *
 * Alle Wochen-/Festtags-Messen liegen als typCode 1 vor und werden per Uhrzeit
 * unterschieden (die ServiceTypes-DEFAULTS-Map ist nur ein Fallback-Label).
 */

import { parseDay, weekdayOrNone, addDays, eventInstant } from '/src/core/parish-time.js';
import { LiturgicalCalendar } from '/modules/Services/LiturgicalCalendar.js';

const MASS_TYPE = 1;

function feastCode(datum) {
    return datum ? LiturgicalCalendar.getFeastCodeForDate(String(datum).slice(0, 10)) : null;
}

// Der Tag eines Dienstes ('YYYY-MM-DD') oder null
function serviceDay(service) {
    return parseDay(String(service?.datum ?? '').slice(0, 10));
}

// Wochentag eines Dienstes (0 = Sonntag … 6 = Samstag), -1 ohne gültigen Tag
function serviceWeekday(service) {
    return weekdayOrNone(serviceDay(service));
}

function hhmm(service) {
    return (service?.uhrzeit || '').substring(0, 5);
}
/** Werktag mit einer festen Hauptmesse, die den Tagesplan trägt: deren Uhrzeit ('HH:MM'), sonst null.
 *  Aschermittwoch → 19:30. Gegenstück: appLinkedMainMassRow (PHP). */
function dayMainTime(service) {
    if (feastCode(service?.datum) === 'ASH_WEDNESDAY') return '19:30';
    return null;
}

// Weihnachten (24.12. und 25.12.) ist nie gekoppelt: jede Messe hat ihr eigenes Programm (Nutzer 11.11.2026).
// Ausnahme: Fällt der 25.12. auf einen Samstag, ist dessen Messe ab 15:00 die Vigil des Sonntags danach.
function isChristmasMass(service) {
    const md = String(service?.datum || '').slice(5, 10);
    return md === '12-24' || (md === '12-25' && !isSaturdayVigil(service));
}

/** Samstags-Vigil (ab 15:00) — erste Messe des Wochenendes. */
function isSaturdayVigil(s) {
    // Eigenständige Messen (Standalone, z. B. French Mass Sa 18:30) gehören nicht zum Wochenende
    if (s?.standalone) return false;
    return Number(s?.typCode) === MASS_TYPE && serviceWeekday(s) === 6 && hhmm(s) >= '15:00';
}
const plusDays = (iso, n) => addDays(iso, n);

const byDayTime = (a, b) => (String(a.datum).slice(0, 10) + hhmm(a)).localeCompare(String(b.datum).slice(0, 10) + hhmm(b));

/** Messen einer Wochenend-Gruppe (Sonntag bzw. 8.12.), zeitlich sortiert. */
function groupMasses(dayIso, services) {
    return (services || []).filter(s => weekendSunday(s) === dayIso).sort(byDayTime);
}

/** Master des Wochenendes = erste Messe (dort sitzt das Edit-Icon): Vigil am Vorabend, sonst frueheste Messe des Tages. */
function weekendMaster(sundayIso, services) {
    return groupMasses(sundayIso, services)[0] || null;
}

/**
 * 8.12. (Immaculate Conception) an einem Werktag — wie ein Wochenende: die Vorabendmesse am 7.12.
 * (Mo–Fr, ab 15:00, nicht Standalone) und alle Messen des 8.12. bilden eine Gruppe. Liefert den 8.12. (ISO)
 * oder null. Fällt der 8.12. auf einen Samstag, gehören dessen Messen ab 15:00 zum Sonntag.
 */
function holyDayGroup(service) {
    const iso = String(service?.datum || '').slice(0, 10);
    if (!iso || Number(service?.typCode) !== MASS_TYPE) return null;
    const dow = weekdayOrNone(iso);
    const md = iso.slice(5);
    if (md === '12-08' && dow !== 0 && !(dow === 6 && isSaturdayVigil(service))) return iso;
    if (md === '12-07' && dow >= 1 && dow <= 5 && hhmm(service) >= '15:00' && !service?.standalone) return plusDays(iso, 1);
    return null;
}

/** Gruppentag (ISO) der Messe: Sonntag des Wochenendes bzw. 8.12. — oder null. */
function weekendSunday(service) {
    if (isChristmasMass(service)) return null;
    const hd = holyDayGroup(service);
    if (hd) return hd;
    const iso = String(service?.datum || '').slice(0, 10);
    if (!iso || Number(service?.typCode) !== MASS_TYPE) return null;
    const dow = weekdayOrNone(iso);
    if (dow === 0) return iso;
    if (dow === 6 && isSaturdayVigil(service)) return plusDays(iso, 1);
    return null;
}

/** Eine Messe gilt eine Stunde nach Beginn als vorbei (Pfarrei-Zeit, eventInstant). */
const MASS_OVER_AFTER_MIN = 60;
function massIsOver(s, now) {
    const day = serviceDay(s);
    if (!day) return false;
    const end = eventInstant(day, hhmm(s) || '00:00').getTime() + MASS_OVER_AFTER_MIN * 60000;
    return end <= (now instanceof Date ? now.getTime() : Number(now));
}

/**
 * OLQA: Traegt diese Zeile das Edit-Icon des Wochenendes? Das Icon oeffnet immer den Master und
 * wandert mit der Zeit: an der naechsten Messe des Wochenendes, die noch nicht vorbei ist (Sa 17:00 →
 * So 07:00 → 08:30 …), damit es nicht mit der Samstagszeile aus der Liste verschwindet. Ist alles
 * vorbei, bleibt es an der letzten Messe stehen. Nur Messen im Monat der Zeile zaehlen (Monatswechsel
 * Sa 31.10. / So 1.11.). Nicht-Wochenend-Dienste → null (normales Verhalten).
 */
export function isWeekendEditAnchor(service, services, now = new Date()) {
    const sun = weekendSunday(service);
    if (!sun || dayMainTime(service)) return null;
    const month = String(service.datum).slice(0, 7);
    const masses = groupMasses(sun, services).filter(s => String(s.datum).slice(0, 7) === month);
    const anchor = masses.find(s => !massIsOver(s, now)) || masses[masses.length - 1];
    return anchor?.id === service.id;
}

/** Trägt dieser Dienst selbst den Tagesplan (Hauptmesse)? */
export function isMainPlanMass(service, services = null) {
    if (!service || Number(service.typCode) !== MASS_TYPE) return false;
    const dayMain = dayMainTime(service);
    if (dayMain) return hhmm(service) === dayMain;
    const sun = weekendSunday(service);
    if (!sun) return false;
    if (!services) return serviceDay(service) !== sun;   // ohne Liste: die Vigil am Vorabend
    return weekendMaster(sun, services)?.id === service.id;
}

/** Ist dieser Dienst eine an eine Hauptmesse gekoppelte Neben-Messe? */
export function isLinkedSecondaryMass(service, services = null) {
    if (!service || Number(service.typCode) !== MASS_TYPE) return false;
    const time = hhmm(service);
    // Ash Wednesday: alles außer der Hauptmesse des Tages hängt an ihr.
    const dayMain = dayMainTime(service);
    if (dayMain) return time !== dayMain;
    const sun = weekendSunday(service);
    if (!sun) return false;
    if (!services) return serviceDay(service) === sun;
    const master = weekendMaster(sun, services);
    return !!master && master.id !== service.id;
}

/**
 * Findet die plan-tragende Hauptmesse für eine gekoppelte Neben-Messe.
 * @param {object} service     Der (potenziell gekoppelte) Dienst.
 * @param {Array}  services    Alle bekannten Dienste (state.services).
 * @returns {object|null}      Hauptmesse oder null (wenn nicht gekoppelt / nicht gefunden).
 */
export function findLinkedMainMass(service, services) {
    if (!isLinkedSecondaryMass(service, services)) return null;
    const serviceDate = serviceDay(service);
    if (!serviceDate) return null;
    const list = services || [];

    // Ash Wednesday: Hauptmesse desselben Tages (19:30).
    const dayMain = dayMainTime(service);
    if (dayMain) {
        return list.find(s =>
            String(s.datum).slice(0, 10) === String(service.datum).slice(0, 10) &&
            Number(s.typCode) === MASS_TYPE &&
            hhmm(s) === dayMain
        ) || null;
    }


    // Wochenende: alle uebrigen Messen → Master (erste Messe, Sa-Vigil)
    const sun = weekendSunday(service);
    const master = sun ? weekendMaster(sun, list) : null;
    return master && master.id !== service.id ? master : null;
}

/**
 * OLQA: alle Messen des Wochenendes, zu dem dieser Master (erste Messe) gehoert — fuer die Messe-Leiste
 * im Plan-Fenster. [{id, datum, uhrzeit, hasChoir}] in zeitlicher Reihenfolge, sonst null.
 */
export function weekendMasses(master, services) {
    const sun = weekendSunday(master);
    if (!sun || !isMainPlanMass(master, services)) return null;
    const list = groupMasses(sun, services);
    if (list.length < 2) return null;
    return list
        .map(s => ({ id: s.id, datum: String(s.datum).slice(0, 10), uhrzeit: hhmm(s), hasChoir: !!(s.withChoir || (s.choirIds && s.choirIds.length)),
                     oneAndDone: !!s.oneAndDone }));
}


/**
 * Prelude-Konzert + Messe (13.11.2026, Christmette: Konzert 22:15, Mass during the Night 23:00): zwei Einträge im
 * Kalender, im Dialog aber eine Seitenleiste wie am Wochenende. Ein Konzert (Typ 9) gehört zu einer Messe (Typ 1–4)
 * am selben Tag, die 0–3 Stunden nach ihm beginnt und mindestens einen Chor mit ihm teilt (so bleiben Vermietungen
 * wie Carols by Candlelight außen vor). → [{ id, uhrzeit, kind: 'concert'|'mass' }] oder null.
 */
export function linkedPreludeConcert(service, services) {
    const day = (s) => String(s?.datum || '').slice(0, 10);
    const mins = (s) => { const [h, m] = hhmm(s).split(':').map(Number); return h * 60 + (m || 0); };
    const isMass = (s) => Number(s?.typCode) >= 1 && Number(s?.typCode) <= 4;
    const isConcert = (s) => Number(s?.typCode) === 9;
    const choirs = (s) => (s?.choirIds || []).map(String);
    const pairOf = (concert, mass) => mass && concert && day(mass) === day(concert)
        && mins(mass) - mins(concert) >= 0 && mins(mass) - mins(concert) <= 180
        && choirs(concert).some(c => choirs(mass).includes(c));
    const base = (s) => String(s?.feast || '').toLowerCase().split('(')[0].replace(/\s+/g, ' ').trim();
    const feastMatch = (x, y) => { const a = base(x), c = base(y); return !!a && !!c && (a.startsWith(c) || c.startsWith(a)); };
    const massAfter = (c) => (services || []).filter(s => isMass(s) && day(s) === day(c) && pairOf(c, s)).sort((a, b) => mins(a) - mins(b))[0] || null;
    let concert = null, mass = null;
    if (isConcert(service)) {
        concert = service;
        mass = massAfter(service);
    } else if (isMass(service)) {
        // Jede Messe des Festes (am Tag des Konzerts oder am Folgetag) bekommt die Leiste — nicht nur die direkt danach
        const prev = addDays(day(service), -1);
        for (const c of (services || []).filter(s => isConcert(s) && (day(s) === day(service) || day(s) === prev))) {
            const m = massAfter(c);
            if (m && (String(m.id) === String(service.id) || feastMatch(m, service))) { concert = c; mass = m; break; }
        }
    }
    if (!concert || !mass) return null;
    // Alle Messen desselben Festes am Tag des Konzerts und am Folgetag (Weihnachten: Vorabend, Nacht, Tag) — 13.11.2026
    const sameFeast = (s) => feastMatch(s, mass);
    const next = addDays(day(concert), 1);
    const masses = (services || []).filter(s => isMass(s) && (day(s) === day(concert) || day(s) === next) && (s.id === mass.id || sameFeast(s)));
    const items = [...masses.map(s => ({ id: s.id, datum: day(s), uhrzeit: hhmm(s), kind: 'mass' })),
                   { id: concert.id, datum: day(concert), uhrzeit: hhmm(concert), kind: 'concert' }];
    return items.sort((a, b2) => (a.datum + a.uhrzeit).localeCompare(b2.datum + b2.uhrzeit));
}
