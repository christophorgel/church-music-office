/**
 * /src/core/cantor-availability.js — Wofür ein Kantor zur Verfügung steht (seit 30.09.2026).
 * Benutzer.CantorAvailability (JSON) wird im Benutzerformular (Reiter „Roles“) gepflegt:
 *   weddings / funerals: false = nicht anfragen; masses: 'all' | 'evening' (ab EVENING_FROM) | 'none'; note;
 *   busy: feste Sperrzeiten je Wochentag [{ days: [1,2,3,4], from: '07:30', to: '14:30' }] (0 = So … 6 = Sa),
 *         z. B. Unterricht — gilt für ALLE Dienste; im 📞-Fenster erscheint die Person dann gar nicht.
 * Genutzt in Services (Kantor-Auswahl, 📞-Anfragen) und in der automatischen Einteilung (Availability).
 */
import { SVC_FUNERAL, SVC_WEDDING } from './rituals.js';
import { weekdayOf } from './parish-time.js';

const EVENING_FROM = '16:00';   // „Abendmessen“ = Beginn ab 4 pm

const DEFAULTS = { weddings: true, funerals: true, masses: 'all', note: '', busy: [] };
/** So lange belegt ein Dienst den Kantor ab Beginn (für den Abgleich mit den Sperrzeiten). */
const SERVICE_MINUTES = 60;
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };

function parseBusy(list) {
    return (Array.isArray(list) ? list : []).map(b => ({
        days: [...new Set((Array.isArray(b?.days) ? b.days : []).map(Number).filter(d => d >= 0 && d <= 6))].sort(),
        from: String(b?.from || ''), to: String(b?.to || ''),
    })).filter(b => b.days.length && HHMM.test(b.from) && HHMM.test(b.to) && b.from < b.to);
}

/** „Mon–Thu 7:30 am–2:30 pm“ */
function describeBusy(b) {
    const d = b.days;
    const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
    const days = run ? `${DAY_SHORT[d[0]]}–${DAY_SHORT[d[d.length - 1]]}` : d.map(x => DAY_SHORT[x]).join(', ');
    const t = (v) => { let [h, m] = v.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return m ? `${h}:${String(m).padStart(2, '0')} ${ap}` : `${h} ${ap}`; };
    return `${days} ${t(b.from)}–${t(b.to)}`;
}

export function parseCantorAvailability(v) {
    let o = v;
    if (typeof v === 'string') { try { o = JSON.parse(v); } catch { o = null; } }
    if (!o || typeof o !== 'object') return { ...DEFAULTS };
    return {
        weddings: o.weddings !== false,
        funerals: o.funerals !== false,
        masses: ['all', 'evening', 'none'].includes(o.masses) ? o.masses : 'all',
        note: String(o.note || ''),
        busy: parseBusy(o.busy),
    };
}

/** JSON für die DB — null, wenn alles Standard ist. */
export function serializeCantorAvailability(p) {
    const a = parseCantorAvailability(p);
    if (a.weddings && a.funerals && a.masses === 'all' && !a.note.trim() && !a.busy.length) return null;
    return JSON.stringify({ weddings: a.weddings, funerals: a.funerals, masses: a.masses,
        ...(a.note.trim() ? { note: a.note.trim() } : {}), ...(a.busy.length ? { busy: a.busy } : {}) });
}

/**
 * Fällt der Dienst in eine feste Sperrzeit? ('' = nein). Ein Dienst belegt SERVICE_MINUTES ab Beginn,
 * eine Beerdigung um 2 pm kollidiert also auch mit „bis 2:30 pm“.
 * service: { datum|Datum, uhrzeit|Uhrzeit }
 */
export function cantorBusyReason(pref, service) {
    const a = parseCantorAvailability(pref);
    if (!a.busy.length) return '';
    const iso = String(service?.datum ?? service?.Datum ?? '').slice(0, 10);
    const time = String(service?.uhrzeit ?? service?.Uhrzeit ?? '').slice(0, 5);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !HHMM.test(time)) return '';
    const dow = weekdayOf(iso);
    const start = toMin(time), end = start + SERVICE_MINUTES;
    const hit = a.busy.find(b => b.days.includes(dow) && start < toMin(b.to) && end > toMin(b.from));
    return hit ? `busy ${describeBusy(hit)}` : '';
}

/**
 * Warum jemand für diesen Dienst nicht in Frage kommt ('' = passt).
 * service: { typCode|Auswahl, uhrzeit|Uhrzeit, datum|Datum }
 */
export function cantorUnavailableReason(pref, service) {
    const busy = cantorBusyReason(pref, service);
    if (busy) return busy;
    const a = parseCantorAvailability(pref);
    const typ = Number(service?.typCode ?? service?.Auswahl);
    const time = String(service?.uhrzeit ?? service?.Uhrzeit ?? '').slice(0, 5);
    if (typ === SVC_FUNERAL) return a.funerals ? '' : 'no funerals';
    if (typ === SVC_WEDDING) return a.weddings ? '' : 'no weddings';
    if (a.masses === 'none') return 'no masses';
    if (a.masses === 'evening' && time && time < EVENING_FROM) return 'evening masses only';
    return '';
}

