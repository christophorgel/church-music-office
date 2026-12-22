/**
 * /mobile/modules/_shared.js — helpers shared between mobile modules
 */

import { cachedTable, getAppConfig, esc } from '/mobile/app.js';
import {
  parishToday, parseDay, dayParts, addDays, prevWeekday, weekdayName, formatDay, formatClock
} from '/src/core/parish-time.js';

// ─── Service-type defaults (mirrors src/core/service-types.js) ──
const TYPE_LABELS = {
  1:  { name: 'Saturday 5:00 PM',         short: 'Vigil' },
  2:  { name: 'Sunday 7:30 AM',           short: 'Early' },
  3:  { name: 'Sunday 9:30 AM',           short: 'Main' },
  4:  { name: 'Extra Service',            short: 'Extra' },
  5:  { name: 'Choir Rehearsal',          short: 'Rehearsal' },
  6:  { name: 'Section Leader Rehearsal', short: 'SL Rehearsal' },
  7:  { name: 'Funeral Service',          short: 'Funeral' },
  8:  { name: 'Wedding Service',          short: 'Wedding' },
  9:  { name: 'Concert',                  short: 'Concert' },
  10: { name: 'School Mass',              short: 'School' }
};

// OLQA (05.11.2026): Schildchen aus den echten Termintypen (Tabelle ServiceTypes, z. B. 44 = Remembrance Mass).
// Die TYPE_LABELS oben stammen aus der St.-Ignatius-Vorlage (1 = „Vigil") und passen bei OLQA nicht —
// Typ 1 ist jede Messe. Kurzformen für die häufigen Typen, sonst der Name aus ServiceTypes.
const SHORT_LABELS = { 1: 'Mass', 5: 'Rehearsal', 6: 'SL Rehearsal', 7: 'Funeral', 8: 'Wedding', 9: 'Concert', 10: 'School Mass' };
let TYPE_NAMES = null;
/** ServiceTypes einmal laden (vor typeLabel aufrufen); Fehler → nur die Kurzformen. */
export async function ensureTypeNames() {
  if (TYPE_NAMES) return;
  try {
    const rows = await cachedTable('ServiceTypes');
    TYPE_NAMES = new Map((rows || []).map(r => [Number(r.id), String(r.Service || '')]));
  } catch { TYPE_NAMES = new Map(); }
}

export function typeLabel(code) {
  const c = Number(code);
  return SHORT_LABELS[c] || TYPE_NAMES?.get(c) || 'Service';
}

export function typeName(code) {
  const c = Number(code);
  return TYPE_LABELS[c]?.name || `Type ${c}`;
}

// ─── Date helpers (days are the parish's: src/core/parish-time.js) ──
/** Returns parts for an event card (day name, big day number, month) */
export function formatDateParts(iso) {
  if (!iso) return { day: '--', big: '--', month: '', full: '--' };
  const day = parseDay(iso);
  if (!day) return { day: '--', big: '--', month: '', full: iso };
  return {
    day:   weekdayName(day, 'short'),
    big:   String(dayParts(day).date),
    month: formatDay(day, { month: 'short' }),
    full:  formatDay(day, 'full')
  };
}

/** 'HH:MM' → '7:30 AM'; anything else comes back as it is */
export function formatTime(t) {
  if (!t) return '';
  return formatClock(t) || t;
}

/** Saturday-start week — matches desktop logic. The Saturday as 'YYYY-MM-DD', null for a non-day. */
export function getWeekStart(iso) {
  const day = parseDay(iso);
  return day ? prevWeekday(day, 6) : null;
}

export function weekKey(iso) {
  return getWeekStart(iso) ?? String(iso ?? '');
}

export function formatWeekRange(iso) {
  const start = getWeekStart(iso);
  if (!start) return '';
  const end = addDays(start, 6);
  const sd = dayParts(start).date;
  const ed = dayParts(end).date;
  const sm = formatDay(start, { month: 'short' });
  const em = formatDay(end, { month: 'short' });
  return sm === em ? `${sm} ${sd} – ${ed}` : `${sm} ${sd} – ${em} ${ed}`;
}

// ─── Service-window helpers (date range from app config) ────────
export function getDateWindow() {
  const cfg = getAppConfig();
  return {
    start: cfg.availabilityStart || parishToday(),
    end:   cfg.availabilityEnd   || '9999-12-31'
  };
}

export function inWindow(iso, win) {
  if (!iso) return false;
  return iso >= win.start && iso <= win.end;
}

// ─── Filtering helpers ─────────────────────────────────────────
export function isWithChoir(d) {
  const w = d.WithChoir;
  return w === true || w === 'true' || w === 1 || w === '1';
}

/** Auswahl 1 = open for cantor sign-up (Saturday/Sunday main services) */
export function isCantorService(d) {
  return Number(d.Auswahl) === 1;
}

/**
 * Meine kommenden Dienste (05.11.2026) — für Dashboard und Services gleich: als Kantor (BenutzerID),
 * Organist (OrganistID), Event coordination (CoordinatorID), als Chorleiter eines singenden Chors
 * (ChoirStaff über das Profil, staffChoirs) oder weil einer meiner aktiven Chöre singt
 * (ServiceChoirs ∩ ChoirMembers; mit genehmigter Abwesenheit nicht). Bewusst OHNE das Verfügbarkeits-
 * Fenster (availability_start/_end gilt nur für Abwesenheitsmeldungen — damit war die Liste ab dem
 * Fensterende leer). Liefert [{ d, roles: ['Cantor', 'Organist', …] }] nach Datum/Uhrzeit sortiert.
 */
export async function myUpcomingServices(myId, staffChoirs = []) {
  myId = String(myId || '');
  // Chöre, die ich leite (Profil StaffChoirs aus api/me.php): Funktion je ChoirID
  const staffBy = new Map((staffChoirs || []).map(s => [String(s.choirId), String(s.function || 'director')]));
  if (!myId) return [];
  const [dienste, choirMembers, serviceChoirs, absences] = await Promise.all([
    cachedTable('Dienste'), cachedTable('ChoirMembers'), cachedTable('ServiceChoirs'), cachedTable('Absences'),
  ]);
  const active = v => v === undefined || v === null || v === '' || v === true || v === 'true' || v === 1 || v === '1';
  const myChoirIds = new Set((choirMembers || [])
    .filter(m => String(m.BenutzerID) === myId && active(m.Active)).map(m => String(m.ChoirID)));
  const svcChoirs = new Map();
  (serviceChoirs || []).forEach(sc => {
    const sid = String(sc.DiensteID || ''), cid = String(sc.ChoirID || '');
    if (!sid || !cid) return;
    if (!svcChoirs.has(sid)) svcChoirs.set(sid, new Set());
    svcChoirs.get(sid).add(cid);
  });
  const absentApproved = new Set((absences || [])
    .filter(a => String(a.BenutzerID) === myId && (a.Status || 'approved').toLowerCase() === 'approved')
    .map(a => String(a.DiensteID)));
  const today = parishToday();
  const out = [];
  (dienste || []).forEach(d => {
    if (!d.Datum || String(d.Datum).slice(0, 10) < today) return;
    const id = String(d.DiensteID || d.id || '');
    const roles = [];
    if (String(d.BenutzerID || '') === myId) roles.push('Cantor');
    if (String(d.OrganistID || '') === myId) roles.push('Organist');
    if (String(d.CoordinatorID || '') === myId) roles.push('Event coordination');
    const choirs = svcChoirs.get(id);
    if (choirs) {
      const led = [...staffBy.keys()].find(c => choirs.has(c));
      if (led) roles.push(staffBy.get(led) === 'director' ? 'Director' : 'Choir staff');
      else if (!absentApproved.has(id) && [...myChoirIds].some(c => choirs.has(c))) roles.push('Choir');
    }
    if (roles.length) out.push({ d, roles });
  });
  return out.sort((a, b) => (String(a.d.Datum).slice(0, 10) + (a.d.Uhrzeit || '')).localeCompare(String(b.d.Datum).slice(0, 10) + (b.d.Uhrzeit || '')));
}

/** Rollen-Text für eine Karte: „You are the organist", „Your choir sings" … */
export function rolesText(roles) {
  const t = { Cantor: 'You are the cantor', Organist: 'You are the organist', 'Event coordination': 'You coordinate this event',
    Director: 'You direct the choir', 'Choir staff': 'Your choir sings (staff)', Choir: 'Your choir sings' };
  return roles.map(r => t[r] || r).join(' · ');
}

// Re-export so modules don't need to know about app.js
export { cachedTable, esc };
