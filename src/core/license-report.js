/**
 * /src/core/license-report.js
 * Pure rules for the weekly license report (Insights → Licensing): which pieces were used in a
 * Monday-to-Sunday week, in how many services (reprint) and in how many livestreamed ones (podcast).
 * No DOM, no data loading and no absolute imports, so it runs under Node
 * (scripts/tests/test-license-report.mjs). Days come from ./parish-time.js.
 *
 * Input rows are raw Dienste / Works / ServiceTypes records as db-proxy delivers them
 * (tinyint(1) arrives as true/false/null, older caches may hold 1/0).
 */

// OLQA: wirksame Lizenz + Gemeindegesang aus der gemeinsamen Regel (src/core/license-info.js)
import { effectiveSource, isCongregational, entryOf } from './license-info.js';
import {
    parishNow, addDays as addDay, startOfWeek, formatDay as formatParishDay,
    weekdayName as parishWeekdayName, formatDayRange,
} from './parish-time.js';

/** Works.LicenseSource values. An empty source means "unknown". */
export const LICENSE_SOURCES = [
    { value: 'onelicense',    label: 'OneLicense' },
    { value: 'ccli',          label: 'CCLI' },
    { value: 'public-domain', label: 'Public domain' },
    { value: 'not-required',  label: 'No license needed' },
    { value: 'other',         label: 'Other' },
];
export const UNKNOWN_SOURCE = '';

/** Filter values of the piece list next to the sources themselves. */
export const FILTER_REPORT = 'report';     // what has to be entered: OneLicense and unknown
export const FILTER_ALL = 'all';
export const FILTER_UNKNOWN = 'unknown';
const REPORT_SOURCES = new Set(['onelicense', UNKNOWN_SOURCE]);

/** Every Dienste column that holds a Works id (guarded against data/schema.sql in the test). */
export const SERVICE_WORK_COLUMNS = [
    'Prelude', 'Processional', 'Introit', 'Opening Hymn', 'ProclamationOfTheBirth',
    'Kyrie', 'Gloria', 'PsalmNumber', 'Gospel', 'SequenceWorkID',
    'ChildrenDismissalWorkID', 'OCIADismissalWorkID',
    'Offertory', 'Holy', 'Mystery', 'Amen', 'Agnus',
    // OLQA: CommunionAntiphon nie — davon werden keine Noten abgedruckt (nicht meldepflichtig)
    'Communion', 'PostCommunionAnthem', 'HymnAfterCommunion',
    'Closing', 'Recessional', 'Postlude',
    'DistributionOfAshes', 'Text',
    // Weddings, funerals
    'Procession of the Bride', 'Presentation of the Flowers', 'Song of Farewell',
    // Rehearsals, concerts
    'ChoirPiece1', 'ChoirPiece2', 'ChoirPiece3', 'ChoirPiece4', 'ChoirPiece5', 'ChoirPiece6', 'ChoirPiece7',
    'ChoirPiece8', 'ChoirPiece9', 'ChoirPiece10', 'ChoirPiece11', 'ChoirPiece12', 'ChoirPiece13', 'ChoirPiece14', 'ChoirPiece15', 'ChoirPiece16', 'ChoirPiece17', 'ChoirPiece18', 'ChoirPiece19', 'ChoirPiece20', 'SLPiece1', 'SLPiece2', 'SLPiece3',
    // Holy Thursday
    'PresentationHolyOils', 'WashingOfFeet1', 'WashingOfFeet2', 'WashingOfFeet3', 'UniversalPrayers',
    'ProcessionalHymn1', 'ProcessionalHymn2', 'ProcessionalHymn3', 'ProcessionalHymn4', 'TantumErgo',
    // Good Friday
    'Passion', 'ShowingOfTheHolyCross',
    'AdorationOfTheHolyCross1', 'AdorationOfTheHolyCross2', 'AdorationOfTheHolyCross3', 'AdorationOfTheHolyCross4',
    // Easter Vigil
    'VigilPsalm1', 'VigilPsalm2', 'VigilPsalm3', 'SolemnAlleluia', 'LitanyOfTheSaints',
    'BlessingOfWater', 'RiteOfBaptism', 'SprinklingRite', 'VigilHymn',
    // Tenebrae, Lauds, Vespers
    'TenebraePsalm1', 'TenebraeAnthem1', 'TenebraePsalm2', 'TenebraeAnthem2', 'TenebraePsalm3', 'TenebraeAnthem3',
    'NuncDimittis',
    // Lessons and Carols
    'Lesson1Music', 'Lesson2Music', 'Lesson3Music', 'Lesson4Music', 'Lesson5Music', 'Lesson6Music', 'Lesson7Music', 'Lesson8Music', 'Lesson9Music', 'VesperResponsory',
    'LaudsIntroduction', 'LaudsPsalm1', 'LaudsPsalm2', 'LaudsCanticle',
    'VesperPsalm1', 'VesperPsalm2', 'VesperCanticle', 'Magnificat',
];

/** A linked Mass keeps its own Mass parts when it has any (a vigil can have its own Mass setting). */
export const MASS_PART_COLUMNS = ['Kyrie', 'Gloria', 'Holy', 'Mystery', 'Amen', 'Agnus'];

/** Sung only at the Mass that carries the plan, so a linked Mass never inherits them. */
// OLQA: PostCommunionAnthem (gelegentliches Chorstück nach der Kommunion) nur in der Chormesse
export const NOT_INHERITED_COLUMNS = ['PostCommunionAnthem', 'ChildrenDismissalWorkID', 'OCIADismissalWorkID'];

/** Slots that can hold free text (sentinel -8) with the text in a sibling column. */
export const FREE_TEXT_COLUMNS = { Prelude: 'PreludeText', Postlude: 'PostludeText' };
const FREE_TEXT_SENTINEL = -8;

const MASS_PARTS = new Set(MASS_PART_COLUMNS);
const NOT_INHERITED = new Set(NOT_INHERITED_COLUMNS);

const isOn = v => v === true || v === 1 || v === '1' || v === 'true';
const isUnset = v => v === null || v === undefined || v === '';
const dayOf = v => String(v || '').slice(0, 10);
const timeOf = v => String(v || '').slice(0, 5);
const idOf = r => String(r?.id ?? '');

/** The day n days later. A stored value with a time after the day counts by its day. */
export function addDays(iso, days) {
    return addDay(dayOf(iso), days);
}

/** Monday and Sunday of the reporting week that contains the date. */
export function weekRange(iso) {
    const start = startOfWeek(dayOf(iso), 1);
    return { start, end: addDay(start, 6) };
}

/** Monday of the most recent week that is completely over. */
export function lastCompletedWeekStart(today) {
    return addDays(weekRange(today).start, -7);
}

/**
 * Date and time in a time zone as { today: 'YYYY-MM-DD', time: 'HH:MM' }. "Has this service
 * taken place" is a question about the parish clock, not about the clock of the browser.
 * Without a zone it is the parish zone of parish-time.js.
 */
export function zonedNow(timeZone, date = new Date()) {
    const now = timeZone ? parishNow(date, timeZone) : parishNow(date);
    return { today: now.day, time: now.time };
}

/**
 * 'YYYY-MM-DD…' → 'Oct 5, 2026'. Works on the string, so no time zone can shift the day.
 * ReportedAt ('2026-10-05 21:21:25') is still parish wall time, so its first ten characters are its day.
 */
export function formatDay(iso, withYear = true) {
    return formatParishDay(dayOf(iso), withYear ? 'medium' : 'short');
}
/** 'YYYY-MM-DD…' → 'Mon'. */
export function weekdayName(iso) {
    return parishWeekdayName(dayOf(iso));
}
/** 'Sep 28 – Oct 4, 2026', with both years when the week crosses a year end. */
export function weekLabel(start, end) {
    return formatDayRange(dayOf(start), dayOf(end), ' – ');
}

/** Has the service already taken place? A service today without a time counts as held. */
export function hasTakenPlace(service, today, nowTime) {
    const date = dayOf(service.Datum);
    if (!date) return false;
    if (date !== today) return date < today;
    const time = timeOf(service.Uhrzeit);
    return !time || !nowTime || time <= nowTime;
}

/** Service type of a service. A service without a type is a Mass (type 1), as in Services. */
export const serviceTypeId = s => Number(s?.Auswahl || 1);

/** A type row from before the migration has no LicenseReportable and counts as reportable. */
export function isReportableType(type) {
    if (!type || isUnset(type.LicenseReportable)) return true;
    return isOn(type.LicenseReportable);
}

/** Explicit value on the service, otherwise the default of its service type. */
export function isLivestreamed(service, type) {
    if (!isUnset(service?.Livestreamed)) return isOn(service.Livestreamed);
    return isOn(type?.LivestreamDefault);
}

/**
 * The plan of a service: slot column → { value, source } where source is the row the value
 * (and a free text) comes from. `main` is the Mass that carries the plan of a linked Mass, or null.
 */
export function servicePlan(service, main) {
    const plan = {};
    for (const col of SERVICE_WORK_COLUMNS) {
        let source = service;
        if (main && !NOT_INHERITED.has(col)) {
            // OLQA: jede Wochenendmesse kann jedes Feld selbst belegen („only this Mass", wkShowMass in
            // ModalLayoutRenderer.js) — eigener Eintrag vor Master, nicht nur bei den Messteilen
            const own = !isUnset(service[col]);
            if (!own) source = main;
        }
        plan[col] = { value: source[col], source };
    }
    return plan;
}

/**
 * Collects one reporting week.
 *
 * @param {object}   o
 * @param {Array}    o.services      all Dienste rows (the Mass carrying a plan can lie outside the week)
 * @param {Array}    o.works         all Works rows
 * @param {Array}    o.serviceTypes  all ServiceTypes rows
 * @param {string}   o.weekStart     Monday, 'YYYY-MM-DD'
 * @param {string}   o.today         today in the parish, 'YYYY-MM-DD'
 * @param {string}   [o.nowTime]     current time in the parish, 'HH:MM'
 * @param {function} [o.mainOf]      (service) → the Dienste row carrying its plan, or null
 * @param {function} [o.isLinked]    (service) → true when the service is a linked Mass
 * @returns {{ start, end, rows, freeText, services, upcoming }}
 *   rows:     [{ workId, work, reprint, podcast, serviceIds, reprintOpen, podcastOpen, openServiceIds }]
 *             work is null for a deleted Works row. The *Open values count only services
 *             without a reported mark: what is left to enter in a partly reported week.
 *   freeText: [{ serviceId, column, text }]
 *   services: services that count, in order of date and time. ownMassParts names the Mass parts
 *             a linked Mass is counted with that differ from those of its main Mass.
 *   upcoming: reportable services of the week that have not taken place yet
 */
export function collectWeek({ services, works, serviceTypes, weekStart, today, nowTime, mainOf, isLinked }) {
    const end = addDays(weekStart, 6);
    const typeById = new Map((serviceTypes || []).map(t => [Number(t.ServiceTypesID ?? t.id), t]));
    const workById = new Map((works || []).map(w => [idOf(w), w]));

    const inWeek = (services || [])
        .filter(s => {
            const d = dayOf(s.Datum);
            return d >= weekStart && d <= end;
        })
        .filter(s => String(s.Status || '').toLowerCase() !== 'ghost')
        .filter(s => isReportableType(typeById.get(serviceTypeId(s))))
        // OLQA: eigenständige Messen (French Mass Sa 18:30) kommen ohne Musik aus — keine Meldung
        .filter(s => !(Number(s.Standalone) === 1 || s.Standalone === true))
        .sort((a, b) => (dayOf(a.Datum) + timeOf(a.Uhrzeit)).localeCompare(dayOf(b.Datum) + timeOf(b.Uhrzeit)));

    const rowByWork = new Map();
    const freeText = [];
    const counted = [];
    const upcoming = [];

    for (const s of inWeek) {
        if (!hasTakenPlace(s, today, nowTime)) { upcoming.push(s); continue; }

        const type = typeById.get(serviceTypeId(s)) || null;
        const linked = isLinked ? !!isLinked(s) : false;
        const main = (mainOf && mainOf(s)) || null;
        const plan = servicePlan(s, main);
        const livestreamed = isLivestreamed(s, type);

        const pieces = new Set();
        for (const col of SERVICE_WORK_COLUMNS) {
            const { value, source } = plan[col];
            const n = Number(value);
            if (n > 0) { pieces.add(String(n)); continue; }
            const textCol = FREE_TEXT_COLUMNS[col];
            const text = textCol ? String(source[textCol] || '').trim() : '';
            if (n === FREE_TEXT_SENTINEL && text) freeText.push({ serviceId: idOf(s), column: col, text });
        }

        // OLQA: Teile eines Sammelbands (Messteile) zählen unter ihrem Band — eine Messe ist EIN Eintrag,
        // auch wenn mehrere Teile im Gottesdienst vorkommen; ein Teil mit abweichender Zeile bleibt eigen.
        const entries = new Set();
        for (const workId of pieces) {
            // OLQA: gemeldet wird nur Gemeindegesang — Chor- und Orgelwerke gar nicht (Nutzerentscheidung
            // 06.10.2026). Ein gelöschtes Werk bleibt drin, damit es auffällt.
            const known = workById.get(workId);
            if (known && !isCongregational(known)) continue;
            const entry = known ? entryOf(known) : null;
            entries.add(entry ? idOf(entry) : workId);
        }
        for (const workId of entries) {
            let row = rowByWork.get(workId);
            if (!row) {
                row = {
                    workId, work: workById.get(workId) || null,
                    reprint: 0, podcast: 0, serviceIds: [],
                    reprintOpen: 0, podcastOpen: 0, openServiceIds: [],
                };
                rowByWork.set(workId, row);
            }
            row.reprint++;
            if (livestreamed) row.podcast++;
            row.serviceIds.push(idOf(s));
            if (!s.ReportedAt) {
                row.reprintOpen++;
                if (livestreamed) row.podcastOpen++;
                row.openServiceIds.push(idOf(s));
            }
        }

        counted.push({
            id: idOf(s),
            service: s,
            type,
            livestreamed,
            livestreamExplicit: !isUnset(s.Livestreamed),
            reportedAt: s.ReportedAt || null,
            linked,
            mainId: main ? idOf(main) : null,
            // A linked Mass whose main Mass was not found is counted from its own entries.
            mainMissing: linked && !main,
            // Only the Mass parts that differ: the Year Calendar writes a Mass setting onto linked
            // Masses too, and a part that matches the main Mass counts the same either way.
            ownMassParts: main
                ? MASS_PART_COLUMNS.filter(col => !isUnset(s[col]) && (isUnset(main[col]) || String(s[col]) !== String(main[col])))
                : [],
            pieceCount: pieces.size,
        });
    }

    return { start: weekStart, end, rows: [...rowByWork.values()], freeText, services: counted, upcoming };
}

/** Reporting state of a week from its counted services. */
export function weekStatus(services) {
    const total = services.length;
    const reported = services.filter(s => s.reportedAt).length;
    const state = total === 0 ? 'empty' : reported === 0 ? 'open' : reported === total ? 'reported' : 'partial';
    const latest = services.map(s => String(s.reportedAt || '')).sort().pop() || null;
    return { state, total, reported, outstanding: total - reported, latest };
}

/** License source of a work, '' when it has none (or the work is gone). */
// OLQA: ohne eigenen Eintrag zählt das Gesangbuch-/Werk-Häkchen „Report to OneLicense" bzw. eine
// Copyright-Zeile ohne © (gemeinfrei) — src/core/license-info.js
export const sourceOf = work => effectiveSource(work) || UNKNOWN_SOURCE;

/** Does a piece row belong to the chosen filter (FILTER_* or a LICENSE_SOURCES value)? */
export function matchesSourceFilter(row, filter) {
    const source = sourceOf(row.work);
    if (filter === FILTER_ALL) return true;
    if (filter === FILTER_REPORT) return REPORT_SOURCES.has(source);
    if (filter === FILTER_UNKNOWN) return source === UNKNOWN_SOURCE;
    return source === filter;
}

/** Display title of a piece row. A deleted work keeps its id so it stays traceable. */
export function rowTitle(row) {
    return row.work ? (String(row.work.Title || '').trim() || 'Untitled') : `Unknown work #${row.workId}`;
}

/**
 * Piece rows in display order: pieces without a source first (they need a decision before the
 * week can be reported), then by title.
 */
export function sortRows(rows) {
    const rank = r => (r.work && sourceOf(r.work) === UNKNOWN_SOURCE ? 0 : 1);
    return [...rows].sort((a, b) => rank(a) - rank(b)
        || rowTitle(a).localeCompare(rowTitle(b), 'en', { sensitivity: 'base' }));
}

/** Linked Masses share a prelude, so the same text shows once with all its services. */
export function groupFreeText(entries) {
    const groups = new Map();
    for (const e of entries) {
        const key = `${e.column}\n${e.text}`;
        if (!groups.has(key)) groups.set(key, { column: e.column, text: e.text, serviceIds: [] });
        groups.get(key).serviceIds.push(e.serviceId);
    }
    return [...groups.values()];
}

/**
 * A raw Dienste row in the shape modules/Services/linked-mass.js works on
 * ({ id, datum, uhrzeit, typCode }), as the Services module maps it.
 */
export function linkShape(service) {
    return { id: idOf(service), datum: dayOf(service.Datum), uhrzeit: timeOf(service.Uhrzeit), typCode: serviceTypeId(service),
        // OLQA: eigenständige Messe (French Mass Sa 18:30) gehört nicht zum Wochenend-Plan (linked-mass.js)
        standalone: Number(service.Standalone) === 1 || service.Standalone === true };
}
