/**
 * /modules/Kantoren/PlanGenerator.js
 * Generiert den Dienstplan für einen Monat.
 *
 * REFACTORED: Nutzt jetzt lokale Ninox LiturgicalCalendar Tabelle
 * - Alle Daten (Feast, Color, Rank, Readings) aus einer Quelle
 * - DateCode-basierte Auflösung für bewegliche Feste
 */

import { LiturgicalCalendar } from './LiturgicalCalendar.js';
import { LiturgicalCalculator } from '/src/core/LiturgicalCalculator.js';
import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { configService } from '/src/core/config-service.js';
import { pad2, ymdToString } from '/src/core/utils.js';
import { dayOf, addDays, daysBetween, weekdayOf, nextWeekday, daysInMonth, dayParts } from '/src/core/parish-time.js';
import { SCHOOL_MASS_TITLE } from '/src/core/service-types.js';

// Vorbelegung fuer NEU erzeugte Schulgottesdienste (ServiceType 10). Ein leerer Einstellungswert
// heisst „nicht vorbelegen"; bestehende Dienste werden hiervon nie angefasst.
// Gloria akzeptiert auch die Sentinels (-1 spoken, -2 omitted) — genau dafuer ist das Feld da.
function schoolServiceDefaults(serviceType) {
    if (serviceType !== 10) return {};
    const out = {};
    const gloria = String(configService.get('school_default_gloria', '') || '').trim();
    const gospel = String(configService.get('school_default_gospel', '') || '').trim();
    if (gloria !== '') out.Gloria = Number(gloria);
    if (gospel !== '') out.Gospel = Number(gospel);
    return out;
}

// Feast-Titel fuer Schulgottesdienste: "School Mass (<feast>)". Ist der Titel schon gewrappt
// (Template-Feast wie "School Mass (Holy Week)" oder das alte "Schoolservice (...)"), bleibt er stehen.
function schoolMassFeast(feast) {
    if (feast.startsWith(SCHOOL_MASS_TITLE) || feast.startsWith('Schoolservice')) return feast;
    return `${SCHOOL_MASS_TITLE} (${feast})`;
}

const ORDO_CACHE = new Map();
let liturgicalData = null;
// Hinweis: Daten kommen aus dem lokalen dataService-Cache (IndexedDB),
// nicht mehr vom Ninox-Share-Link.

export const PlanGenerator = {

    async generateMonthPlan(year, month) {
        logger.info(`PlanGenerator: Starting for ${month}/${year}`);

        // Load all required data
        const [templatesRaw, existingServicesRaw, choirsRaw] = await Promise.all([
            dataService.load('ServiceTemplates'),
            dataService.load('Dienste'),
            dataService.load('Choirs')
        ]);

        // Flatten templates
        const templates = (templatesRaw || [])
            .map(t => t.fields || t)
            .filter(t => t.Active !== false && t.Active !== 0);

        // Sort: recurring first (by DayOfWeek+Time), then date-based
        templates.sort((a, b) => {
            const modeA = a.Mode === 'recurring' ? 0 : 1;
            const modeB = b.Mode === 'recurring' ? 0 : 1;
            if (modeA !== modeB) return modeA - modeB;
            if (a.Mode === 'recurring') {
                const dayDiff = (a.DayOfWeek || 0) - (b.DayOfWeek || 0);
                if (dayDiff !== 0) return dayDiff;
                return (a.Time || '').localeCompare(b.Time || '');
            }
            return (a.Name || '').localeCompare(b.Name || '');
        });

        logger.info(`PlanGenerator: Loaded ${templates.length} active ServiceTemplates`);

        // Choirs flatten
        const allChoirs = (choirsRaw || []).map(c => {
            const r = c.fields || c;
            return { ...r, _recordId: String(c.id || r.id || r.ChoirsID) };
        });

        // Choirs with weekly rehearsals
        const weeklyChoirs = allChoirs
            .filter(c => c.RehearsalType === 'weekly' && c.RehearsalDay !== null && c.RehearsalDay !== '');

        // Choirs with weekly service assignments
        const serviceChoirs = allChoirs
            .filter(c => c.ServiceType === 'weekly' && c.ServiceDay !== null && c.ServiceDay !== '');

        logger.info(`PlanGenerator: Found ${serviceChoirs.length} choirs with weekly services`);

        const existingKeys = new Set();
        (existingServicesRaw || []).forEach(s => {
            const d = s.fields?.Datum || s.Datum;
            const t = s.fields?.Uhrzeit || s.Uhrzeit;
            // '15:00' und '15:00:00' sind dieselbe Zeit (im Probenfenster gespeicherte Zeiten haben keine Sekunden)
            if (d && t) existingKeys.add(`${d.slice(0, 10)}|${t.length === 5 ? t + ':00' : t.slice(0, 8)}`);
        });

        const newServices = [];
        const lastDay = daysInMonth(year, month);
        let schoolMassThisWeek = false;

        for (let day = 1; day <= lastDay; day++) {
            const isoDate = dayOf(year, month, day);
            const dow = weekdayOf(isoDate);

            if (dow === 1) schoolMassThisWeek = false;

            // Pre-block school service if a date-based holiday template (SchoolMassRule=1) falls on this day
            for (const tpl of templates) {
                if (tpl.Mode !== 'date' || !tpl.SchoolMassRule || !tpl.DateCode) continue;
                const targetISO = LiturgicalCalendar.resolveDateCode(tpl.DateCode, year);
                if (targetISO === isoDate) { schoolMassThisWeek = true; break; }
            }

            // --- SERVICE TEMPLATES ---
            for (const tpl of templates) {
                const mode = tpl.Mode || 'recurring';

                if (mode === 'recurring') {
                    // Check DayOfWeek
                    if (Number(tpl.DayOfWeek) !== dow) continue;

                    // Monatlich: n-ter / letzter Wochentag im Monat (Recurrence monthly-1 … monthly-last)
                    const mRec = /^monthly-(\d|last)$/.exec(String(tpl.Recurrence || ''));
                    if (mRec) {
                        if (mRec[1] === 'last' ? day + 7 <= lastDay : Math.ceil(day / 7) !== Number(mRec[1])) continue;
                    }

                    // Check Season
                    if (!this.isInTemplateSeason(isoDate, tpl, year, month)) continue;

                    // SchoolMassRule: max 1x/week
                    if (tpl.SchoolMassRule && schoolMassThisWeek) continue;

                } else if (mode === 'date') {
                    // Resolve DateCode
                    if (!tpl.DateCode) continue;
                    const targetISO = LiturgicalCalendar.resolveDateCode(tpl.DateCode, year);
                    if (targetISO !== isoDate) continue;

                    // SkipWeekend (except Christmas)
                    if (tpl.SkipWeekend !== false) {
                        const isWeekend = (dow === 0 || dow === 6);
                        const isFixedDate = tpl.DateCode.includes('.');
                        const isChristmas = tpl.DateCode.includes('24.12') || tpl.DateCode.includes('25.12');
                        if (isFixedDate && isWeekend && !isChristmas) continue;
                        // Vorabendmesse eines Festtags (Ordo offset > 0, z. B. 7.12. fuer den 8.12.): faellt der
                        // Festtag selbst auf ein Wochenende, entfaellt auch sie (8.12. am Samstag → keine Vigil am Freitag).
                        const vigilOffset = Number(tpl.OrdoOffset) || 0;
                        if (isFixedDate && !isChristmas && vigilOffset > 0) {
                            const feastDow = weekdayOf(addDays(isoDate, vigilOffset));
                            if (feastDow === 0 || feastDow === 6) continue;
                        }
                    }
                } else {
                    continue;
                }

                // Good Friday: keine Stations of the Cross (ServiceType 14). Die Feier vom
                // Leiden und Sterben Christi ersetzt am Karfreitag selbst die Kreuzwegandacht.
                // Greift für die wiederkehrende Fastenzeit-Freitags-Vorlage.
                if (Number(tpl.ServiceType) === 14 && LiturgicalCalendar.getFeastCodeForDate(isoDate) === 'GOOD_FRIDAY') continue;

                // Karsamstag: keine reguläre Samstags-Vorabendmesse (17:00) — die Osternacht
                // ersetzt sie. Greift NUR für die wiederkehrende Samstags-Vigil (recurring); die
                // Holy-Saturday-Datums-Vorlagen (Lauds, Easter Vigil) bleiben unberührt.
                if (mode === 'recurring' && Number(tpl.ServiceType) === 1 && LiturgicalCalendar.getFeastCodeForDate(isoDate) === 'HOLY_SATURDAY') continue;

                // Regel „Skip the Christmas break" (z. B. Schoolservice): 24.12. bis Epiphany-Sonntag nichts
                if (mode === 'recurring' && (tpl.SkipChristmasBreak === true || tpl.SkipChristmasBreak === 1 || tpl.SkipChristmasBreak === '1') && this.inChristmasBreak(isoDate)) continue;

                // Time + duplicate check
                const time = (tpl.Time || '10:00:00').slice(0, 8);
                const timeKey = time.length === 5 ? time + ':00' : time;
                if (existingKeys.has(`${isoDate}|${timeKey}`)) continue;

                // Build service
                const newSvc = {
                    Datum: isoDate,
                    Uhrzeit: timeKey,
                    Auswahl: Number(tpl.ServiceType) || 1,
                    Bemerkung: tpl.Bemerkung || '',
                    WithChoir: tpl.WithChoir === true,
                    NoRehearsal: false,
                    // Standard-Organist der Vorlage (Settings → Recurring Services)
                    ...(Number(tpl.DefaultOrganistID) > 0 ? { OrganistID: Number(tpl.DefaultOrganistID) } : {}),
                    ...(tpl.IsGhost ? { Status: 'ghost' } : {}),
                    // License report: only an explicit yes is carried over. Without it the
                    // service has no value and the default of its service type applies.
                    ...(tpl.Livestreamed === true || Number(tpl.Livestreamed) === 1 ? { Livestreamed: true } : {}),
                    // Eigenständige Messe (z. B. French Mass Sa 18:30): nicht Teil des Wochenend-Zyklus
                    ...(Number(tpl.Standalone) === 1 || tpl.Standalone === true ? { Standalone: 1 } : {}),
                    // Schulgottesdienst-Vorbelegung: Gloria entfällt, die Gospel Acclamation ist
                    // immer dieselbe. Werte kommen aus den Einstellungen (Music Defaults), damit
                    // sie ohne Code-Änderung austauschbar sind. Leer = keine Vorbelegung.
                    ...schoolServiceDefaults(Number(tpl.ServiceType) || 1)
                };

                // SchoolMassRule tracking
                if (tpl.SchoolMassRule || Number(newSvc.Auswahl) === 10) {
                    schoolMassThisWeek = true;
                }

                // --- ORDO ---
                if (tpl.UseOrdo !== false) {
                    let ordoDate = isoDate;

                    // OrdoOffset (e.g. +1 for Saturday Vigil → Sunday readings)
                    const offset = Number(tpl.OrdoOffset) || 0;
                    if (offset !== 0) {
                        ordoDate = addDays(isoDate, offset);
                    }

                    // Ordo override (date-specific, e.g. "08.05.")
                    if (tpl.Ordo && tpl.Ordo.includes('.')) {
                        const [oDay, oMonth] = tpl.Ordo.split('.');
                        ordoDate = ymdToString(year, oMonth, oDay);
                    }

                    const ordoIndex = tpl.OrdoArray ? parseInt(tpl.OrdoArray) : 1;
                    const ordoData = await this.fetchAndProcessOrdo(ordoDate, ordoIndex);
                    Object.assign(newSvc, ordoData);
                }

                // Feast override from template
                if (tpl.Feast) {
                    // For school services, wrap feast name
                    if (Number(newSvc.Auswahl) === 10) {
                        newSvc.Feast = schoolMassFeast(tpl.Feast === 'auto' ? (newSvc.Feast || 'Weekday') : tpl.Feast);
                    } else {
                        newSvc.Feast = tpl.Feast;
                    }
                } else if (Number(newSvc.Auswahl) === 10 && newSvc.Feast) {
                    // Auto-wrap for school services without explicit feast
                    newSvc.Feast = schoolMassFeast(newSvc.Feast || 'Weekday');
                }

                // Auto-Detect Choir (Frequency-aware)
                if (newSvc.WithChoir && serviceChoirs.length > 0) {
                    this.autoAssignChoir(newSvc, isoDate, timeKey, dow, serviceChoirs);
                    // Feste an Werktagen (Holy Thursday, Good Friday …) passen zu keinem regulären
                    // Chortermin → Hauptchor(e) nehmen: fester Dienst-Tag, kein Wochen-Rhythmus.
                    if (!newSvc._choirIds?.length) {
                        // Chöre mit eigener Messe (z. B. Parish Ensemble 8:30, Sunday Night Ensemble 5 PM)
                        // gehören nur zu dieser Messe, nicht zu den Festen.
                        const hasOwnMass = (c) => templates.some(t => (t.Mode || 'recurring') === 'recurring'
                            && Number(t.DayOfWeek) === Number(c.ServiceDay)
                            && String(t.Time || '').slice(0, 5) === String(c.ServiceTime || '').slice(0, 5));
                        const main = serviceChoirs.filter(c => c.ServiceDay !== null && c.ServiceDay !== undefined && c.ServiceDay !== '' && !c.ServiceFrequency && !hasOwnMass(c));
                        if (main.length) {
                            newSvc._choirIds = main.map(c => c._recordId || c.ChoirsID || c.id);
                            const w = main.find(c => c.WarmUpTime)?.WarmUpTime;
                            if (w) newSvc.WarmUp = w;
                        }
                    }
                }
                // Einsingzeit aus der Vorlage hat Vorrang (z. B. Holy Thursday 18:45, Good Friday 12:30)
                if (newSvc.WithChoir && tpl.WarmUpTime) newSvc.WarmUp = String(tpl.WarmUpTime).slice(0, 8);

                newServices.push(newSvc);
                existingKeys.add(`${isoDate}|${timeKey}`);
            }

            // --- CHOIR REHEARSALS (unchanged, driven by Choirs table) ---
            const isHolyWeek = LiturgicalCalendar.isHolyWeek(isoDate);
            for (const choir of weeklyChoirs) {
                const rehearsalDay = parseInt(choir.RehearsalDay);
                if (dow !== rehearsalDay) continue;
                if (isHolyWeek) continue;

                if (!this.isInChoirSeason(isoDate, choir)) continue;

                const time = (choir.RehearsalTime || '19:15:00').slice(0, 8);
                const timeKey = time.length === 5 ? time + ':00' : time;
                if (existingKeys.has(`${isoDate}|${timeKey}`)) continue;

                const choirName = choir.Name || 'Choir';
                const dur = parseInt(choir.RehearsalDuration);
                let endTime = null;
                if (dur > 0) {
                    const m = (parseInt(timeKey.slice(0, 2)) * 60 + parseInt(timeKey.slice(3, 5)) + dur) % 1440;
                    endTime = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
                }
                newServices.push({
                    Datum: isoDate,
                    Uhrzeit: timeKey,
                    EndTime: endTime,
                    Auswahl: 5,
                    Feast: `${choirName} Rehearsal`,
                    Bemerkung: '',
                    _choirIds: [choir._recordId || choir.id]
                });
                existingKeys.add(`${isoDate}|${timeKey}`);
            }
        }
        return newServices;
    },

    /**
     * Check if date falls within a ServiceTemplate's season
     */
    isInTemplateSeason(isoDate, tpl, year, month) {
        const season = tpl.Season || 'year-round';

        switch (season) {
            case 'year-round':
                return true;
            case 'school-year': {
                const startMonth = configService.getNumber('school_year_start', 9);
                const endMonth = configService.getNumber('school_year_end', 5);
                // School year wraps around year boundary (e.g. Sep-May)
                if (startMonth > endMonth) {
                    return month >= startMonth || month <= endMonth;
                }
                return month >= startMonth && month <= endMonth;
            }
            case 'lent':
                return LiturgicalCalendar.isLent(isoDate);
            case 'advent':
                return LiturgicalCalendar.isAdvent(isoDate);
            case 'custom': {
                const start = tpl.SeasonStart;
                const end = tpl.SeasonEnd;
                if (!start && !end) return true;
                if (start && !end) return isoDate >= start;
                if (!start && end) return isoDate <= end;
                if (start <= end) return isoDate >= start && isoDate <= end;
                // Wraps around year boundary
                const mmdd = isoDate.slice(5);
                return mmdd >= start.slice(5) || mmdd <= end.slice(5);
            }
            default:
                return true;
        }
    },

    /**
     * Auto-assign matching choir to a service (frequency-aware)
     */
    autoAssignChoir(newSvc, isoDate, time, dow, serviceChoirs) {
        const timeShort = time.substring(0, 5);

        const allMatching = serviceChoirs.filter(choir => {
            const choirDay = parseInt(choir.ServiceDay);
            const choirTime = (choir.ServiceTime || '').substring(0, 5);
            if (choirDay !== dow || choirTime !== timeShort) return false;
            return this.isInChoirSeason(isoDate, choir);
        });

        const dayOfMonth = parseInt(isoDate.slice(8, 10));
        const weekIndex = Math.floor((dayOfMonth - 1) / 7) + 1;

        const baseChoirs = allMatching.filter(c => !c.ServiceFrequency);
        const weekChoir = allMatching.find(c => c.ServiceFrequency === String(weekIndex));

        let selected;
        if (weekChoir) {
            // Supplemental=1 → ergänzt base-chöre (z.B. Section Leaders)
            // Supplemental=0/null → ersetzt base-chöre (z.B. One & Done)
            selected = weekChoir.Supplemental ? [...baseChoirs, weekChoir] : [weekChoir];
        } else {
            selected = baseChoirs;
        }

        if (selected.length > 0) {
            newSvc._choirIds = selected.map(c => c._recordId || c.ChoirsID || c.id);
            const warmUp = selected.find(c => c.WarmUpTime)?.WarmUpTime;
            if (warmUp) newSvc.WarmUp = warmUp;
            logger.info(`PlanGenerator: Auto-assigned [${selected.map(c => c.Name).join(', ')}] to ${isoDate} ${time}`);
        }
    },

    /**
     * Berechnet das liturgische Jahr (A, B, C)
     * Das liturgische Jahr beginnt am 1. Advent des Vorjahres
     */
    getLiturgicalYear(isoDate) {
        const [y, m, d] = isoDate.split('-').map(Number);

        // Advent beginnt am 4. Sonntag vor Weihnachten (zwischen 27.11 und 3.12)
        // Für die Berechnung: Jahr % 3 bestimmt den Zyklus
        // Aber: Vor Advent gehört das Datum noch zum vorherigen liturgischen Jahr

        // Einfache Näherung: Vor Dezember → aktuelles Jahr, ab Dezember → nächstes Jahr für Zyklus
        let liturgicalYear = y;
        if (m >= 12) {
            // Ab Advent (ca. Ende November) beginnt das neue liturgische Jahr
            liturgicalYear = y + 1;
        }

        // Zyklus: 2026 → A, 2027 → B, 2028 → C, 2029 → A, ...
        const cycle = ['C', 'A', 'B'][liturgicalYear % 3];
        return cycle;
    },

    /**
     * Lädt LiturgicalCalendar Daten aus dem lokalen dataService-Cache.
     * Vorher: synchroner Ninox-Share-URL-Fetch (~4 Sek). Jetzt: IndexedDB-Hit (~10ms).
     */
    async loadLiturgicalData() {
        if (liturgicalData) return liturgicalData;
        try {
            const data = await dataService.load('LiturgicalCalendar');
            liturgicalData = (data || []).map(r => r.fields ? { id: r.id, ...r.fields } : r);
            logger.info(`PlanGenerator: LiturgicalCalendar loaded (${liturgicalData.length} entries from cache)`);
        } catch (e) {
            logger.error('PlanGenerator: Failed to load LiturgicalCalendar', e.message);
            liturgicalData = [];
        }
        return liturgicalData;
    },

    /**
     * Update a GospelVerse in the in-memory cache after saving via API.
     * Prevents stale cache from overwriting saved values on next modal open.
     */
    updateCachedGospelVerse(litCalId, cycle, value) {
        if (!liturgicalData) return;
        const entry = liturgicalData.find(e =>
            String(e.LiturgicalCalendarID || e.id) === String(litCalId)
        );
        if (entry) {
            entry[`GospelVerse_${cycle}`] = value;
            logger.info(`PlanGenerator: Updated cached GospelVerse_${cycle} for entry ${litCalId}`);
        }
    },

    /**
     * Findet den passenden LiturgicalCalendar-Eintrag für ein Datum
     */
    findLiturgicalEntry(isoDate, data) {
        const [year, month, day] = isoDate.split('-').map(Number);

        // 1. Prüfe FIXED dates (MM-DD Format)
        const mmdd = `${pad2(month)}-${pad2(day)}`;
        let fixedMatch = data.find(e => e.DateType === 'FIXED' && e.DateCode === mmdd);

        // 2. Prüfe bewegliche Feste (EASTER+X, ADVENT+X)
        const easterDate = LiturgicalCalculator.computeEaster(year);
        const adventDate = LiturgicalCalculator.computeAdvent1(year);

        // Abstand in Tagen zu Ostern und zum 1. Advent
        const easterOffset = daysBetween(easterDate, isoDate);
        const adventOffset = daysBetween(adventDate, isoDate);

        let moveableMatch = null;

        // EASTER-basierte Codes (bis +70 um Corpus Christi Sun EASTER+63 einzuschließen)
        if (easterOffset >= -46 && easterOffset <= 70) {
            const easterCode = easterOffset >= 0 ? `EASTER+${easterOffset}` : `EASTER${easterOffset}`;
            // Ostersonntag steht als „EASTER" in der Tabelle (nicht „EASTER+0")
            moveableMatch = data.find(e => e.DateCode === easterCode || (easterOffset === 0 && e.DateCode === 'EASTER'));
        }

        // ADVENT-basierte Codes — auch VOR dem 1. Advent: Christ the King steht als „ADVENT-7"
        // in der Tabelle (bis 25.09.2026 nur ADVENT+X geprueft → fiel auf „Sunday in Ordinary Time")
        if (!moveableMatch && adventOffset >= -7 && adventOffset <= 27) {
            const adventCode = `ADVENT${adventOffset >= 0 ? '+' : ''}${adventOffset}`;
            moveableMatch = data.find(e => e.DateCode === adventCode);
        }

        // Benannte Codes: Holy Family (CHRISTMAS_SUNDAY), Baptism of the Lord (EPIPHANY_SUNDAY),
        // Thanksgiving — Datum je Jahr berechnen (Regeln der USCCB, wie scripts/fetch-usccb-readings.php)
        let namedMatch = null;
        for (const code of this.namedDateCodes(isoDate, year)) {
            namedMatch = data.find(e => e.DateCode === code);
            if (namedMatch) break;
        }

        // 3. Prüfe Sonntage im Jahreskreis ZUERST (haben hohe Priorität!)
        const dow = weekdayOf(isoDate);
        let sundayMatch = null;
        if (dow === 0) {
            const otInfo = this.getOTWeekInfo(isoDate, year);
            if (otInfo) {
                // Sonntage haben DateType=SUNDAY_OT und DateCode=OT_WEEK_X
                const sundayCode = `OT_WEEK_${otInfo.week}`;
                sundayMatch = data.find(e => e.DateType === 'SUNDAY_OT' && e.DateCode === sundayCode);
            }
        }

        // 4. Prüfe OT weekdays (DateType=WEEKDAY, DateCode=OT_WEEK_X_Y)
        if (!sundayMatch && !moveableMatch && dow !== 0) {
            const otInfo = this.getOTWeekInfo(isoDate, year);
            if (otInfo && otInfo.dayOfWeek > 0) {
                const otCode = `OT_WEEK_${otInfo.week}_${otInfo.dayOfWeek}`;
                moveableMatch = data.find(e => e.DateType === 'WEEKDAY' && e.DateCode === otCode);
            }
        }

        // Priorisierung nach liturgischer Rangordnung:
        // Sonntage > Optional Memorials, Memorials
        // Nur SOLEMNITY und manche FEAST können Sonntage verdrängen
        const rankPriority = {
            'SOLEMNITY': 10,
            'SUNDAY': 9,        // Sonntage haben sehr hohe Priorität!
            'FEAST': 8,
            'MEMORIAL': 5,
            'OPTIONAL_MEMORIAL': 3,
            'WEEKDAY': 1
        };

        // Feste des Herrn, die den Sonntag ersetzen (Christ the King, Holy Family, Baptism of the Lord)
        const replacesSunday = (e) => e && dow === 0 && ['ADVENT-7', 'CHRISTMAS_SUNDAY', 'EPIPHANY_SUNDAY'].includes(e.DateCode);
        if (replacesSunday(moveableMatch)) return moveableMatch;
        if (replacesSunday(namedMatch)) return namedMatch;

        // Sammle alle gefundenen Matches
        const candidates = [fixedMatch, moveableMatch, namedMatch, sundayMatch].filter(Boolean);

        if (candidates.length === 0) return null;
        if (candidates.length === 1) return candidates[0];

        // Wähle den mit höchster Priorität
        return candidates.reduce((best, current) => {
            const bestPrio = rankPriority[best.Rank] || 0;
            const currentPrio = rankPriority[current.Rank] || 0;
            return currentPrio > bestPrio ? current : best;
        });
    },

    /**
     * Weihnachtsferien der Schule: 24.12. bis einschliesslich Epiphany-Sonntag (USA: Sonntag 2.–8.1.).
     * Der letzte Termin liegt damit in der Woche des 4. Advents, danach geht es nach Epiphany weiter.
     */
    inChristmasBreak(isoDate) {
        const [year, month, day] = isoDate.split('-').map(Number);
        if (month === 12) return day >= 24;
        if (month !== 1) return false;
        const epiphany = dayParts(nextWeekday(dayOf(year, 1, 2), 0)).date;     // Sonntag zwischen 2. und 8.1.
        return day <= epiphany;
    },

    /**
     * Benannte DateCodes, die auf dieses Datum fallen (USCCB-Regeln):
     * CHRISTMAS_SUNDAY = Sonntag 26.–31.12., sonst (Weihnachten ist Sonntag) der 30.12.;
     * EPIPHANY_SUNDAY = Baptism of the Lord: Sonntag nach Epiphanie (So 2.–8.1.), bei Epiphanie am 7./8.1. der Montag danach;
     * THANKSGIVING = 4. Donnerstag im November.
     */
    namedDateCodes(isoDate, year) {
        const codes = [];
        const [, month, day] = isoDate.split('-').map(Number);
        const dow = weekdayOf(isoDate);
        if (month === 12 && day >= 26) {
            const xmasSunday = weekdayOf(dayOf(year, 12, 25)) === 0;
            if ((dow === 0 && !xmasSunday) || (xmasSunday && day === 30)) codes.push('CHRISTMAS_SUNDAY');
        }
        if (month === 1 && day <= 14) {
            const epiDay = 2 + ((7 - weekdayOf(dayOf(year, 1, 2))) % 7);          // Sonntag zwischen 2. und 8.1.
            const baptismDay = epiDay >= 7 ? epiDay + 1 : epiDay + 7;
            if (day === baptismDay) codes.push('EPIPHANY_SUNDAY');
        }
        if (month === 11 && isoDate === LiturgicalCalendar.getThanksgivingDate(year)) codes.push('THANKSGIVING');
        return codes;
    },

    /**
     * Berechnet die Woche im Jahreskreis (Ordinary Time)
     */
    getOTWeekInfo(isoDate, year) {
        const dow = weekdayOf(isoDate); // 0=Sunday, 1=Monday, ...

        // OT wird unterbrochen durch Lent/Easter, also kompliziert
        // Vereinfachte Version: Zähle Wochen seit Taufe des Herrn (der Sonntag ab dem 6. Januar)
        const baptismSunday = nextWeekday(dayOf(year, 1, 6), 0);

        // Wenn Datum vor Taufe des Herrn oder nach Advent → kein OT
        const advent1 = LiturgicalCalculator.computeAdvent1(year);
        if (isoDate < baptismSunday || isoDate >= advent1) return null;

        // Wenn in Fastenzeit/Osterzeit → kein OT
        const easter = LiturgicalCalculator.computeEaster(year);
        const ashWednesday = addDays(easter, -46);
        const pentecost = addDays(easter, 49);

        if (isoDate >= ashWednesday && isoDate <= pentecost) return null;

        // Berechne Woche
        let weekNum;
        if (isoDate < ashWednesday) {
            // OT Teil 1 (nach Epiphanie bis Aschermittwoch)
            weekNum = Math.floor(daysBetween(baptismSunday, isoDate) / 7) + 1;
        } else {
            // OT Teil 2 (nach Pfingsten bis Advent)
            // Rückwärts zählen: Christkönig ist immer Woche 34
            const christKing = addDays(advent1, -7);
            weekNum = 34 - Math.floor(daysBetween(isoDate, christKing) / 7);
        }

        if (weekNum < 1 || weekNum > 34) return null;

        // dayOfWeek: 1=Monday ... 6=Saturday (Sonntage sind separat)
        const dayOfWeek = dow === 0 ? 0 : dow; // 0 für Sonntag

        return { week: weekNum, dayOfWeek };
    },

    /**
     * Holt liturgische Daten aus lokaler LiturgicalCalendar Tabelle
     */
    seasonalWeekdayName(y, m, d) {
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const iso = dayOf(y, m, d);
        const day = dayNames[weekdayOf(iso)];
        const ord = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)] || 'th');
        const diff = (a, b) => daysBetween(b, a);   // Tage von b bis a
        const easterOff = diff(iso, LiturgicalCalculator.computeEaster(y));
        if (easterOff >= -46 && easterOff <= -43) return `${day} after Ash Wednesday`;
        if (easterOff >= -42 && easterOff <= -8) return `${day} of the ${ord(Math.floor((easterOff + 42) / 7) + 1)} Week of Lent`;
        if (easterOff >= -7 && easterOff <= -1) return `${day} of Holy Week`;
        if (easterOff >= 1 && easterOff <= 6) return `Easter ${day}`;
        if (easterOff >= 7 && easterOff <= 48) return `${day} of the ${ord(Math.floor(easterOff / 7) + 1)} Week of Easter`;
        const adventOff = diff(iso, LiturgicalCalculator.computeAdvent1(y));
        if (adventOff >= 0 && adventOff <= 27 && !(m === 12 && d >= 25)) return `${day} of the ${ord(Math.floor(adventOff / 7) + 1)} Week of Advent`;
        return `${day} in Ordinary Time`;
    },

    async fetchAndProcessOrdo(isoDate, preferIndex = 1) {
        const cacheKey = `${isoDate}_idx${preferIndex}`;
        if (ORDO_CACHE.has(cacheKey)) return ORDO_CACHE.get(cacheKey);

        const [y, m, d] = isoDate.split('-').map(Number);
        const isSunday = weekdayOf(dayOf(y, m, d)) === 0;
        const cycle = this.getLiturgicalYear(isoDate);

        // Standardwerte
        let result = {
            Feast: '',
            Farbe: '',
            Rang: isSunday ? 'FEAST OF THE LORD' : '',
            Jahreskreis: cycle,
            'Lesung 1': '',
            'Lesung 2': '',
            Evangelium: '',
            Psalm: ''
        };

        try {
            const data = await this.loadLiturgicalData();
            const entry = this.findLiturgicalEntry(isoDate, data);

            if (entry) {
                result.Feast = entry.Feast || '';
                result.Farbe = entry.Color || '';
                result.Rang = entry.Rank || (isSunday ? 'FEAST OF THE LORD' : '');

                // Lesungen basierend auf Zyklus
                const suffix = `_${cycle}`; // _A, _B, _C
                result['Lesung 1'] = entry[`L1${suffix}`] || entry.L1_A || '';
                result['Lesung 2'] = entry[`L2${suffix}`] || entry.L2_A || '';
                result.Evangelium = entry[`Gospel${suffix}`] || entry.Gospel_A || '';
                result.Psalm = entry[`Psalm${suffix}`] || entry.Psalm_A || '';

                logger.debug(`PlanGenerator: Found ${entry.Feast} for ${isoDate}`);
            }
        } catch (e) {
            logger.warn(`PlanGenerator: Error fetching ordo for ${isoDate}`, e.message);
        }

        // Fallback: Wenn kein Feast gefunden — Name nach Kirchenjahreszeit. Die Tabelle hat in
        // Fastenzeit/Osterzeit/Advent nur einzelne Werktage (z. B. Freitage); bis 06.10.2026 wurde
        // jeder andere Werktag pauschal „… in Ordinary Time" (Schulmesse Do. in der Fastenzeit 2027).
        if (!result.Feast) result.Feast = this.seasonalWeekdayName(y, m, d);

        ORDO_CACHE.set(cacheKey, result);
        return result;
    },

    /**
     * Prüft ob ein Datum in der Season eines Chors liegt
     * Wenn keine Season definiert ist (SeasonStart/SeasonEnd leer), gilt das ganze Jahr
     */
    isInChoirSeason(isoDate, choir) {
        if (choir.IgnoreSeason) return true;

        const rawStart = choir.SeasonStart;
        let rawEnd = choir.SeasonEnd;

        if (!rawStart && !rawEnd) return true;

        // 'CORPUS_CHRISTI' → Easter+63 des aktuellen liturgischen Jahres
        if (rawEnd === 'CORPUS_CHRISTI') {
            const y = parseInt(isoDate.slice(0, 4));
            const m = parseInt(isoDate.slice(5, 7));
            // Sep-Dez → nächstes Jahr (Saison endet im Folgejahr)
            const targetYear = m >= 9 ? y + 1 : y;
            const easterISO = LiturgicalCalendar.getEasterDate(targetYear);
            rawEnd = addDays(easterISO, 63);
        }

        const seasonStart = rawStart;
        const seasonEnd = rawEnd;

        if (seasonStart && !seasonEnd) return isoDate >= seasonStart;
        if (!seasonStart && seasonEnd) return isoDate <= seasonEnd;

        if (seasonStart <= seasonEnd) {
            return isoDate >= seasonStart && isoDate <= seasonEnd;
        } else {
            const mmdd = isoDate.slice(5);
            // .slice(5) funktioniert für 'YYYY-MM-DD' und für 'MM-DD' (gibt '' zurück)
            const startMmdd = seasonStart.length > 5 ? seasonStart.slice(5) : seasonStart;
            const endMmdd = seasonEnd.length > 5 ? seasonEnd.slice(5) : seasonEnd;
            return mmdd >= startMmdd || mmdd <= endMmdd;
        }
    }
};
