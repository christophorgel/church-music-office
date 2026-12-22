/**
 * /src/core/meeting-templates.js — Wiederkehrende Meetings (Settings → Recurring Services, Mode 'meeting').
 *
 * Die Termine werden als echte Zeilen in `Meetings` angelegt (api/meeting-templates.php), damit Services,
 * App und Kalender-Feed sie ohne Sonderlogik zeigen. Hier: Termine ausrechnen (Saison wie der
 * PlanGenerator) und den Abgleich anstossen — nach dem Speichern einer Vorlage (rebuild) und beim
 * Oeffnen von Services als Admin (Horizont verlaengern, bis Ende des uebernaechsten Jahres).
 */
import { PlanGenerator } from '/modules/Services/PlanGenerator.js';
import { parishToday, parishYear, addDays, nextWeekday, daysBetween, daysInMonth, dayParts } from './parish-time.js';

export const RECURRENCES = [
    ['weekly', 'Every week'],
    ['biweekly', 'Every 2 weeks'],
    ['monthly-1', '1st of the month'],
    ['monthly-2', '2nd of the month'],
    ['monthly-3', '3rd of the month'],
    ['monthly-4', '4th of the month'],
    ['monthly-last', 'Last of the month'],
];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINAL = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', last: 'Last' };

const on = (v) => v === true || v === 1 || v === '1' || v === 'true';
/** Bis hierhin werden Termine angelegt: Ende des uebernaechsten Jahres (wie die Jahresauswahl in Services). */
function meetingHorizon() {
    return `${parishYear() + 2}-12-31`;
}

/** Erster Tag >= iso mit diesem Wochentag. */
export function firstWeekday(iso, dow) {
    return nextWeekday(iso, dow);
}

/** „Every Tuesday", „Every other Tuesday", „1st Tuesday of the month" … */
export function recurrenceLabel(rec, dow) {
    const day = DAY_NAMES[Number(dow)];
    if (!day) return '';
    const r = rec || 'weekly';
    if (r === 'biweekly') return `Every other ${day}`;
    const m = /^monthly-(\d|last)$/.exec(r);
    if (m) return `${ORDINAL[m[1]]} ${day} of the month`;
    return `Every ${day}`;
}

/** Termine einer Meeting-Vorlage zwischen from und to (inkl.), aufsteigend. */
export function meetingDates(tpl, from, to) {
    const dow = Number(tpl.DayOfWeek);
    if (tpl.DayOfWeek === null || tpl.DayOfWeek === undefined || tpl.DayOfWeek === '' || !(dow >= 0 && dow <= 6)) return [];
    const rec = tpl.Recurrence || 'weekly';
    const start = String(tpl.StartDate || '').slice(0, 10);
    const anchor = firstWeekday(start || from, dow);          // „alle 2 Wochen" zaehlt ab dem ersten Termin
    const out = [];
    for (let iso = firstWeekday(start && start > from ? start : from, dow); iso <= to; iso = addDays(iso, 7)) {
        const { year, month, date: day } = dayParts(iso);
        if (rec === 'biweekly' && (daysBetween(anchor, iso) / 7) % 2 !== 0) continue;
        const m = /^monthly-(\d|last)$/.exec(rec);
        if (m) {
            if (m[1] === 'last' ? day + 7 <= daysInMonth(year, month) : Math.ceil(day / 7) !== Number(m[1])) continue;
        }
        if (!PlanGenerator.isInTemplateSeason(iso, tpl, year, month)) continue;
        out.push(iso);
    }
    return out;
}

/**
 * Termine einer Vorlage in `Meetings` abgleichen.
 * rebuild: Vorlage geaendert → kuenftige Termine neu ausrichten. remove: kuenftige Termine loeschen.
 * @returns {Promise<{added:number, removed:number, updated:number}>}
 */
export async function syncMeetingTemplate(tpl, { rebuild = false, remove = false } = {}) {
    const id = tpl.ServiceTemplatesID ?? tpl.id;
    // Ab heute: der Server rechnet selbst ab heute in der Pfarrei (church_today())
    const from = parishToday();
    const until = meetingHorizon();
    const body = remove
        ? { template_id: id, remove: true }
        : { template_id: id, until, rebuild, dates: meetingDates(tpl, from, until) };
    const res = await fetch('/api/meeting-templates.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

/** Aktive Meeting-Vorlagen, deren Termine noch nicht bis zum Horizont reichen, verlaengern. Liefert die Zahl neuer Termine. */
export async function extendMeetingTemplates(templates) {
    const until = meetingHorizon();
    let added = 0;
    for (const raw of templates || []) {
        const t = raw.fields ? { id: raw.id, ...raw.fields } : raw;
        if (t.Mode !== 'meeting' || !on(t.Active)) continue;
        if (String(t.MeetingsUntil || '').slice(0, 10) >= until) continue;
        added += (await syncMeetingTemplate(t)).added || 0;
    }
    return added;
}
