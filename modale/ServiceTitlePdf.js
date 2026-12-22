/**
 * /modale/ServiceTitlePdf.js
 * Generates a Title-Page PDF for cantor emails
 * Contains service overview: feast, schedule, cantors, music selections, notes
 *
 * Pattern: jsPDF → Blob (same as Payments module)
 */

import { configService } from '/src/core/config-service.js';
import { dataService } from '/src/core/data-service.js';
import { formatDay, weekdayName, formatClock, parishToday, parseDay, weekdayOf, weekdayOrNone, addDays } from '/src/core/parish-time.js';
import { isSentinelValue, sentinelLabel, FREE_TEXT_SENTINEL } from '/src/core/MusicFieldRegistry.js';
import { SVC_FUNERAL, SVC_WEDDING, SVC_QUINCEANERA } from '/src/core/rituals.js';
import { setOneLicenseHymnals, setWorkIndex, effectiveSource, isCongregational, copyrightBlock, compactCredit, entryOf } from '/src/core/license-info.js';

// ============================================================
// jsPDF LOADER (shared pattern with Payments, ChoirScheduleExporter)
// ============================================================

let pdfLibPromise = null;

function loadJsPDF() {
    if (pdfLibPromise) return pdfLibPromise;

    pdfLibPromise = new Promise(async (resolve, reject) => {
        try {
            if (!window.jspdf) {
                await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
            }
            const jsPDF = window.jspdf.jsPDF;
            window.jsPDF = window.jsPDF || jsPDF;

            if (typeof jsPDF.prototype.autoTable === 'undefined') {
                await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js');
            }
            resolve(jsPDF);
        } catch (e) {
            pdfLibPromise = null;
            reject(e);
        }
    });
    return pdfLibPromise;
}

// ============================================================
// HELPERS
// ============================================================

function getField(record, key) {
    return record?.fields?.[key] ?? record?.[key] ?? '';
}

// "Sunday, October 18, 2026"
function formatDateLong(isoDate) {
    return formatDay(isoDate, 'full');
}

// TBD-Fallback für leere Zeiten; sonst zentrales `formatClock`.
const formatTime12 = (t) => formatClock(t) || 'TBD';

// "Sun"
function formatDayShort(isoDate) {
    return weekdayName(isoDate, 'short');
}

function findBenutzerName(benutzerId, benutzerData) {
    if (!benutzerId) return 'TBD';
    const b = (benutzerData || []).find(u => {
        const id = u.fields?.BenutzerID ?? u.BenutzerID ?? u.fields?.id ?? u.id;
        return String(id) === String(benutzerId);
    });
    if (!b) return 'TBD';
    const vorname = b.fields?.Vorname ?? b.Vorname ?? '';
    const nachname = b.fields?.Nachname ?? b.Nachname ?? '';
    return `${vorname} ${nachname}`.trim() || 'TBD';
}

function resolveWork(worksId, worksData) {
    if (!worksId) return null;
    return (worksData || []).find(w =>
        String(w.WorksID || w.Id || w.id) === String(worksId)
    ) || null;
}

function resolveComposerName(composerId, composerData) {
    if (!composerId) return '';
    const c = (composerData || []).find(x => String(x.ComposerID) === String(composerId));
    if (!c) return '';
    const last = (c.LastName || '').trim();
    const first = (c.FirstName || '').trim();
    if (last === 'Anonymous') return 'Anonymous';
    return last && first ? `${last}, ${first}` : last || first || '';
}

function resolveHymnalInfo(work, hymnalsData) {
    const hymnalNumber = (work?.HymnalNumber || work?.['Hymnal Number'] || '').toString().trim();
    const hymnalsId = work?.HymnalsID || work?.fields?.HymnalsID;

    let hymnalName = '';
    if (hymnalsId) {
        const hymnal = (hymnalsData || []).find(h => String(h.HymnalsID) === String(hymnalsId));
        hymnalName = (hymnal?.Name || '').trim();
    }

    if (hymnalNumber && hymnalName) return `# ${hymnalNumber} (${hymnalName})`;
    if (hymnalNumber) return `# ${hymnalNumber}`;
    if (hymnalName) return hymnalName;
    return '-';
}

// ============================================================
// PDF ORDER for Title Page (same as EMAIL_PDF_ORDER in ServiceMailHelper)
// ============================================================

// Mass Parts: in der Tabelle steht die Messvertonung statt des Einzelteils
const MASS_PART_KEYS = new Set(['Kyrie', 'Gloria', 'Holy', 'MysteryOfFaith', 'Amen', 'Agnus']);

const TITLE_PDF_ORDER = [
    'Processional',
    'ProcessionBride',
    'HymnOpen',
    'Kyrie',
    'SprinklingRiteSeason',
    'Gloria',
    'Psalm',
    'Sequence',
    'Alleluia',
    'LitanyOfTheSaints',
    'HymnOffertory',
    'Holy',
    'MysteryOfFaith',
    'Amen',
    'Agnus',
    'HymnCommunion',
    'PostCommunionAnthem',
    'HymnAfterCommunion',
    'SongOfFarewell',
    'PresentationFlowers',
    'HymnClose',
    'Recessional'
];

/** Reihenfolge ergänzen: Layout-Slots, die TITLE_PDF_ORDER nicht kennt, hinter ihren Vorgänger im Layout. */
function withLayoutSlots(base, musicFields) {
    const out = [...base];
    const dbOf = (k) => musicFields?.[k]?.dbKey || k;
    const seen = new Set(out.filter(k => musicFields?.[k]).map(dbOf));   // gleiche DB-Spalte nur einmal (VigilGloria = Gloria)
    let prev = null;
    for (const [key, def] of Object.entries(musicFields || {})) {
        if (def?.isDismissal) continue;                 // Dismissals setzt der Aufrufer selbst ein
        if (!out.includes(key) && !seen.has(dbOf(key))) {
            seen.add(dbOf(key));
            const at = prev ? out.indexOf(prev) : -1;
            out.splice(at + 1, 0, key);
        }
        prev = key;
    }
    return out;
}

// Vespers (typCode 16): eigener Ablauf. Objekte { part, text } sind feste liturgische Teile
// ohne Musik-Auswahl — sie stehen immer auf dem Blatt, damit der Ablauf vollständig ist.
const VESPER_TITLE_PDF_ORDER = [
    'Prelude',
    { part: 'Opening', text: 'O God, come to my assistance; O Lord, make haste to help me' },
    'HymnOpen',
    'VesperPsalm1',
    'VesperPsalm2',
    'VesperCanticle',
    'Magnificat',
    { part: 'Intercessions' },
    { part: "Lord's Prayer" },
    { part: 'Closing Prayer' },
    { part: 'Blessing' },
    'HymnClose',
    'Postlude'
];

// ============================================================
// MAIN EXPORT
// ============================================================

/**
 * Generate a Title-Page PDF for cantor emails
 * @param {Object} serviceRecord - Full service record (the 9:30am Sunday, or the main service)
 * @param {Array} weekendServices - All weekend services (Sat 5pm, Sun 7:30am, Sun 9:30am)
 * @param {Object} musicFields - Music field definitions { fieldKey: { dbKey, label, ... } }
 * @param {Array} worksData - All Works records
 * @param {Array} benutzerData - All Benutzer records
 * @param {Array} composerData - All Composer records
 * @param {{role?: 'cantor'|'organist'|'choir'|'oneanddone'}} [options] - Empfänger-Rolle → Unterzeile
 * @returns {Promise<{blob: Blob, fileName: string}>}
 */
export async function generateServiceTitlePdf(serviceRecord, weekendServices, musicFields, worksData, benutzerData, composerData, options = {}) {
    const jsPDFCtor = await loadJsPDF();
    const pdf = new jsPDFCtor('p', 'pt', 'letter');   // US Letter (24.10.2026), wie alle Noten-Mappen

    // Load Hymnals data for hymnal number column
    const hymnalsData = dataService.get('Hymnals') || await dataService.load('Hymnals').catch(() => []);
    setOneLicenseHymnals(hymnalsData);
    setWorkIndex(worksData);   // Messteile/Verse erben Lizenz + Copyright vom Sammelband
    // OLQA Copyright-Liste fürs Bulletin (options.withCopyright, Seite 2): Titel → { line, source }
    const acknowledgments = new Map();
    const CREDIT_SOURCES = new Set(['onelicense', 'ccli', 'other']);

    const W = pdf.internal.pageSize.getWidth();   // 612
    const H = pdf.internal.pageSize.getHeight();   // 792
    const M = 50; // margin
    const contentW = W - 2 * M;

    const ACCENT_COLOR = [0, 102, 153]; // Dark teal
    let y = M;

    // ============================================================
    // HEADER
    // ============================================================

    const churchName = configService.get('church_full_name', 'St. Ignatius Martyr Catholic Church');

    pdf.setFontSize(18);
    pdf.setFont(undefined, 'bold');
    pdf.setTextColor(0, 0, 0);
    pdf.text(churchName, W / 2, y, { align: 'center' });
    y += 18;

    // Subtitle (above accent line) — muss zum Empfänger des Pakets passen. Ohne `role`
    // (z.B. „Download All") bleibt es neutral.
    const ROLE_SUBTITLE = {
        cantor:   'Music for Cantors',
        organist: 'Music for Organists',
        choir:    'Music for the Choir',
        oneanddone: 'Music for the One & Done Choir',
        guest:    'Music for Guest Singers'
    };
    const subtitle = ROLE_SUBTITLE[String(options.role || '').toLowerCase()] || 'Music Overview';

    pdf.setFontSize(11);
    pdf.setFont(undefined, 'normal');
    pdf.setTextColor(100, 100, 100);
    pdf.text(subtitle, W / 2, y, { align: 'center' });
    y += 10;

    // Accent line (below subtitle)
    pdf.setDrawColor(...ACCENT_COLOR);
    pdf.setLineWidth(2);
    pdf.line(M, y, W - M, y);
    y += 24;

    // ============================================================
    // FEAST / SUNDAY NAME
    // ============================================================

    const feast = getField(serviceRecord, 'Feast') || 'Service';
    pdf.setFontSize(16);
    pdf.setFont(undefined, 'bold');
    pdf.setTextColor(...ACCENT_COLOR);
    pdf.text(feast, W / 2, y, { align: 'center' });
    y += 22;

    // Date
    const datum = getField(serviceRecord, 'Datum');
    // Wochenende (Sa-Vorabend + Sonntagsmessen): Blatt trägt den SONNTAG (Nutzerwunsch 30.09.2026)
    const headerDate = (() => {
        const iso = String(datum || '').slice(0, 10);
        if (weekdayOrNone(iso) !== 6) return iso;
        const sun = addDays(iso, 1);
        return (weekendServices || []).some(s => String(getField(s, 'Datum') || '').slice(0, 10) === sun) ? sun : iso;
    })();
    pdf.setFontSize(11);
    pdf.setFont(undefined, 'normal');
    pdf.setTextColor(60, 60, 60);
    pdf.text(formatDateLong(headerDate), W / 2, y, { align: 'center' });
    y += 28;

    // ============================================================
    // CANTOR SCHEDULE + READINGS (side by side)
    // ============================================================

    const colLeft = M;
    const colRight = M + contentW / 2 + 10;
    const colW = contentW / 2 - 10;
    const sectionStartY = y;

    // --- LEFT COLUMN: Cantor Schedule ---
    pdf.setFontSize(12);
    pdf.setFont(undefined, 'bold');
    pdf.setTextColor(0, 0, 0);
    pdf.text('Schedule', colLeft, y);
    y += 6;

    pdf.setDrawColor(...ACCENT_COLOR);
    pdf.setLineWidth(1);
    pdf.line(colLeft, y, colLeft + 100, y);
    y += 14;

    // Alle Messen des Wochenendes (options.fullSchedule), die dieser Mappe fett — daneben der Organist
    const inPackage = new Set((weekendServices || []).map(s => String(getField(s, 'id') || s.id || '')));
    const scheduleSource = options.fullSchedule?.length ? options.fullSchedule : weekendServices;
    const sorted = [...(scheduleSource || [])].sort((a, b) => {
        const dateA = getField(a, 'Datum');
        const dateB = getField(b, 'Datum');
        const cmp = dateA.localeCompare(dateB);
        if (cmp !== 0) return cmp;
        return (getField(a, 'Uhrzeit') || '').localeCompare(getField(b, 'Uhrzeit') || '');
    });

    const colCantor = colLeft + 78, colOrganist = colLeft + 78 + (colW - 78) / 2;
    // Zu lang fuer die Spalte → Nachname abkuerzen („Christoph H."), notfalls abschneiden
    const fit = (txt, w) => {
        const t = String(txt || '');
        if (pdf.getTextWidth(t) <= w) return t;
        const parts = t.split(/\s+/);
        const short = parts.length > 1 ? `${parts.slice(0, -1).join(' ')} ${parts[parts.length - 1][0]}.` : t;
        return pdf.getTextWidth(short) <= w ? short : (pdf.splitTextToSize(short, w)[0] || '');
    };
    pdf.setFontSize(8);
    pdf.setFont(undefined, 'normal');
    pdf.setTextColor(120, 120, 120);
    pdf.text('Cantor', colCantor, y - 2);
    pdf.text('Organist', colOrganist, y - 2);
    y += 11;
    pdf.setFontSize(9.5);
    for (const svc of sorted) {
        const svcDatum = getField(svc, 'Datum');
        const svcZeit = getField(svc, 'Uhrzeit');
        const dayStr = formatDayShort(svcDatum);
        const timeStr = formatTime12(svcZeit);
        const cantorName = getField(svc, 'BenutzerID') ? findBenutzerName(getField(svc, 'BenutzerID'), benutzerData) : '\u2013';
        const organistName = getField(svc, 'OrganistID') ? findBenutzerName(getField(svc, 'OrganistID'), benutzerData) : '\u2013';
        const mine = !options.fullSchedule?.length || inPackage.has(String(getField(svc, 'id') || svc.id || ''));

        pdf.setTextColor(...(mine ? [0, 0, 0] : [130, 130, 130]));
        pdf.setFont(undefined, 'bold');
        pdf.text(`${dayStr} ${timeStr}`, colLeft + 6, y);
        pdf.setFont(undefined, mine ? 'bold' : 'normal');
        pdf.text(fit(cantorName, colOrganist - colCantor - 6), colCantor, y);
        pdf.text(fit(organistName, colLeft + colW - colOrganist), colOrganist, y);
        y += 14;
    }
    pdf.setTextColor(0, 0, 0);
    const leftEndY = y;

    // Service-Typ: Vesper → eigene Readings + Tabellen-Reihenfolge, Funeral → Board unten.
    const typCode = Number(
        getField(serviceRecord, 'TypCode') ||
        getField(serviceRecord, 'Auswahl') ||
        getField(serviceRecord, 'typ_code') ||
        0
    );
    // Lessons and Carols (typCode 45): bei jedem Stück nach einer Lesung die Textstelle dazuschreiben
    if (typCode === 45) {
        musicFields = Object.fromEntries(Object.entries(musicFields || {}).map(([k, d]) => {
            const m = /^Lesson(\d+)Music$/.exec(k);
            const ref = m ? String(getField(serviceRecord, `Lesson${m[1]}Ref`) || '').trim() : '';
            return [k, ref ? { ...d, label: `${d.label} (${ref})` } : d];
        }));
    }
    // Begrüßung durch den Kantor (Hochzeit/Quince/Beerdigung): Text dieser Feier (Dienste.CantorWelcome),
    // sonst der Standardtext aus Settings → General. Eigene Seite im Cantor-PDF, Zeile im Ablauf (Beerdigung).
    const welcomeKind = typCode === SVC_FUNERAL ? 'funeral' : (typCode === SVC_WEDDING || typCode === SVC_QUINCEANERA) ? 'wedding' : '';
    const welcome = welcomeKind
        ? (String(getField(serviceRecord, 'CantorWelcome') || '').trim() || String(configService.get(`cantor_welcome_${welcomeKind}`, '') || '').trim())
        : '';

    // --- RIGHT COLUMN: Readings ---
    // Vesper: die von Hand eingetragenen Textstellen aus der Seitenleiste statt der
    // Messlesungen, die der Planer in Lesung 1/2/Evangelium einträgt.
    const readingRows = (typCode === 45
        ? Array.from({ length: 9 }, (_, i) => [`Lesson ${i + 1}`, getField(serviceRecord, `Lesson${i + 1}Ref`)])
        : typCode === 16
        ? [
            ['1st Psalm', getField(serviceRecord, 'VesperPsalm1Ref')],
            ['2nd Psalm', getField(serviceRecord, 'VesperPsalm2Ref')],
            ['3rd Psalm (Canticle)', getField(serviceRecord, 'VesperCanticleRef')],
            ['Reading', getField(serviceRecord, 'VesperReading')]
        ]
        : [
            ['1st Reading', getField(serviceRecord, 'Lesung 1')],
            ['2nd Reading', getField(serviceRecord, 'Lesung 2')],
            ['Gospel', getField(serviceRecord, 'Evangelium')]
        ]).map(([label, v]) => [label, String(v || '').trim()]).filter(([, v]) => v);
    const readingNo = typCode === 16 ? '' : String(getField(serviceRecord, 'ReadingNumber') || '').trim();
    const hasReadings = readingRows.length > 0 || readingNo;

    let rightEndY = sectionStartY;
    if (hasReadings) {
        let ry = sectionStartY;

        pdf.setFontSize(12);
        pdf.setFont(undefined, 'bold');
        pdf.setTextColor(0, 0, 0);
        pdf.text('Readings', colRight, ry);
        ry += 6;

        pdf.setDrawColor(...ACCENT_COLOR);
        pdf.setLineWidth(1);
        pdf.line(colRight, ry, colRight + 60, ry);
        ry += 14;

        // Reading Number — fett hervorgehoben
        if (readingNo) {
            pdf.setFontSize(11);
            pdf.setFont(undefined, 'bold');
            pdf.setTextColor(0, 0, 0);
            pdf.text(`Reading No. ${readingNo}`, colRight + 6, ry);
            ry += 16;
        }

        pdf.setFontSize(10);
        pdf.setFont(undefined, 'bold');
        pdf.setTextColor(60, 60, 60);

        // Werte-Spalte hinter dem längsten Label (mind. 64pt wie bisher bei der Messe).
        const valueX = colRight + 6 + Math.max(64, ...readingRows.map(([l]) => pdf.getTextWidth(`${l}:`) + 6));
        for (const [label, value] of readingRows) {
            pdf.setFont(undefined, 'bold');
            pdf.text(`${label}:`, colRight + 6, ry);
            pdf.setFont(undefined, 'normal');
            pdf.text(value, valueX, ry);
            ry += 16;
        }
        rightEndY = ry;
    }

    y = Math.max(leftEndY, rightEndY) + 18;

    // ============================================================
    // MUSIC SELECTIONS TABLE
    // ============================================================

    pdf.setFontSize(12);
    pdf.setFont(undefined, 'bold');
    pdf.setTextColor(0, 0, 0);
    pdf.text('Music Selections', M, y);
    y += 6;

    pdf.setDrawColor(...ACCENT_COLOR);
    pdf.setLineWidth(1);
    pdf.line(M, y, M + 110, y);
    y += 10;

    // Build table rows
    const tableBody = [];
    let hasDismissalRow = false;
    // OneLicense: Stuecke mit wirksamer Lizenz OneLicense (src/core/license-info.js — eigene Lizenz,
    // sonst Werk-/Gesangbuch-Häkchen; bei der Gospel Acclamation auch der verknuepfte Gemeinderuf)
    // bekommen ein † am Titel; die Fussnote listet sie zum Melden auf.
    const reportTitles = [];
    const reportSources = new Set();

    // Dismissals gibt es nur in der 8:30-Messe (OLQA) — dort gespeichert, nicht am Master.
    const dismissalSource = (() => {
        const datum = String(getField(serviceRecord, 'Datum') || '').slice(0, 10);
        if (!datum) return null;
        if (!parseDay(datum)) return null;
        const sun = weekdayOf(datum) === 6 ? addDays(datum, 1) : datum;      // Sa-Vigil → Sonntag
        return (dataService.get('Dienste') || []).find(r => String(getField(r, 'Datum') || '').slice(0, 10) === sun
            && String(getField(r, 'Uhrzeit') || '').slice(0, 5) === '08:30' && Number(getField(r, 'Auswahl')) === 1) || null;
    })();
    // Gemeinsame OLQA-Wochenend-Mappe: options.slotVariants[dbKey] = [{ value, note }] — ein Slot mit
    // unterschiedlichen Stuecken je Messe bekommt eine Zeile pro Stueck, mit „ONLY …" (rot).
    // „Download All" am OLQA-Wochenende: options.deviations[dbKey] = [{ label: 'Sun 10:15am', value }] —
    // die Master-Messe ist der Standard, jede Abweichung steht als rote Zeile direkt darunter.
    const deviationRows = new Set();
    const pushFieldRow = (fieldKey, fieldDef) => {
        const variants = options.slotVariants?.[fieldDef.dbKey || fieldKey];
        if (variants) { for (const v of variants) pushFieldRowValue(fieldKey, fieldDef, v.value, v.note); return; }
        const devs = options.deviations?.[fieldDef.dbKey || fieldKey];
        const before = tableBody.length;
        pushFieldRowValue(fieldKey, fieldDef);
        if (!devs?.length) return;
        if (tableBody.length === before) tableBody.push([fieldDef.label || fieldKey, '\u2013', '', '-']);   // Standard: nichts
        for (const d of devs) {
            const n = tableBody.length;
            if (d.value !== null && d.value !== undefined && d.value !== '') pushFieldRowValue(fieldKey, fieldDef, d.value, '', true);
            if (tableBody.length === n) tableBody.push(['', 'none', '', '']);
            const row = tableBody[tableBody.length - 1];
            row[0] = '';
            row[1] = `${d.label}: ${row[1]}`;
            deviationRows.add(tableBody.length - 1);
        }
    };
    const pushFieldRowValue = (fieldKey, fieldDef, forcedId = null, note = '', isDeviation = false) => {
        const dbKey = fieldDef.dbKey || fieldKey;
        const src = fieldDef.isDismissal && dismissalSource ? dismissalSource : serviceRecord;
        const worksId = forcedId ?? src[dbKey] ?? src.fields?.[dbKey];
        if (!worksId) {
            // Messen: Offertory und Dismissals stehen immer auf dem Blatt, leer mit „–"
            if (typCode === 1 && (fieldKey === 'HymnOffertory' || fieldDef.isDismissal)) {
                tableBody.push([fieldDef.label || fieldKey, '\u2013', '', '-']);
            }
            return;
        }
        const only = note ? ` \u2014 ${note}` : '';
        // Freitext (-8): der eingetragene Text statt eines Werks (Spalte laut freeTextDbKey).
        if (String(worksId) === String(FREE_TEXT_SENTINEL)) {
            const key = fieldDef.freeTextDbKey;
            const txt = key ? String(serviceRecord[key] ?? serviceRecord.fields?.[key] ?? '').trim() : '';
            if (txt) tableBody.push([fieldDef.label || fieldKey, txt + only, '', '-']);
            return;
        }
        // Sentinel (spoken/omitted): kein Werk, nur der Status-Text in der Tabelle.
        if (isSentinelValue(worksId)) {
            tableBody.push([fieldDef.label || fieldKey, sentinelLabel(worksId) + only, '', '-']);
            return;
        }
        const work = resolveWork(worksId, worksData);
        if (!work) return;
        // Mass Parts: unter „Title" die Messvertonung (Sammelband, z. B. „Mass of Spirit and Grace")
        // statt nochmals „Holy" — der Teil steht schon in der ersten Spalte.
        const parentId = MASS_PART_KEYS.has(fieldKey) ? (work.ParentWorkID ?? work.fields?.ParentWorkID) : null;
        const setting = parentId ? resolveWork(parentId, worksData) : null;
        const title = (setting && (setting.Title || setting.fields?.Title)) || work.Title || work.fields?.Title || '';
        const composerId = work.ComposerID || work.fields?.ComposerID;
        const composer = resolveComposerName(composerId, composerData);
        const baseLabel = fieldDef.label || fieldKey;
        // Dismissals werden mit einem Stern markiert; die Fußnote unter der Tabelle
        // erklärt, dass sie nur beim 9:30-Sonntagsgottesdienst gesungen werden.
        const label = fieldDef.isDismissal ? `${baseLabel} *` : baseLabel;
        if (fieldDef.isDismissal) hasDismissalRow = true;
        const hymnalInfo = resolveHymnalInfo(work, hymnalsData);
        // † = urheberrechtlich geschützt, beim Lizenzgeber zu melden (Nutzer 07.10.2026: alle, nicht nur OneLicense):
        // Gemeindegesang mit Lizenz OneLicense, CCLI oder eigener Erlaubnis — auch ohne vollständige Angabe:
        // ein Lied aus einem meldepflichtigen Gesangbuch (Gather) wird immer gemeldet (Nutzer 07.10.2026).
        // Die Copyright-Seite druckt dagegen nur Zeilen mit ©; das Fehlende fragt das To-do der Assistenz ab.
        const flagged = (w) => !!w && isCongregational(w) && CREDIT_SOURCES.has(effectiveSource(w));
        const refrainId = work.AlleluiaRefrain ?? work.fields?.AlleluiaRefrain;
        const refrain = refrainId ? resolveWork(refrainId, worksData) : null;
        const report = flagged(work) || flagged(refrain);
        // Copyright-Liste: nur abgedruckter Gemeindegesang mit lizenzpflichtigem Rechteinhaber
        const addAck = (w, fallbackName) => {
            if (!w || !isCongregational(w)) return;
            // Eine Messe = ein Eintrag mit dem Messnamen; ein Teil mit abweichender Zeile eigener Eintrag
            const entry = entryOf(w);
            const ef = entry.fields || entry, wf = w.fields || w;
            const name = entry !== w ? (ef.Title || fallbackName)
                : (setting && w !== setting ? `${(setting.fields || setting).Title}: ${wf.Title}` : fallbackName);
            if (acknowledgments.has(name)) return;
            const credW = entry;
            const src = effectiveSource(credW) || effectiveSource(w);
            // mit Zeilenumbrüchen wie gespeichert (z. B. „Spiritus Editions" ⏎ „“Psalm …” by …")
            // Kurzform (compactCredit); ohne © oder ohne Lizenz wird nichts gedruckt — das fragt das To-do der Assistenz ab
            const short = CREDIT_SOURCES.has(src) ? compactCredit(copyrightBlock(credW) || copyrightBlock(w), src) : '';
            if (short) acknowledgments.set(name, { line: short, source: src });
        };
        addAck(work, work.Title || work.fields?.Title || title);
        if (refrain) addAck(refrain, `${title} (refrain: ${refrain.Title || refrain.fields?.Title || ''})`);
        if (report && !reportTitles.includes(title)) reportTitles.push(title);
        for (const w of [work, refrain]) if (flagged(w)) reportSources.add(effectiveSource(w));
        tableBody.push([label, (report ? `${title} †` : title) + only, composer, hymnalInfo]);
    };

    // Dismissal-Fields nach Kind indexieren
    const dismissalByKind = { children: null, ocia: null };
    for (const [fieldKey, fieldDef] of Object.entries(musicFields)) {
        if (!fieldDef?.isDismissal) continue;
        const dbKey = fieldDef.dbKey || '';
        const kind = dbKey.startsWith('OCIA') ? 'ocia' : 'children';
        dismissalByKind[kind] = { fieldKey, fieldDef };
    }
    // Map: nach welchem Standard-Field welche Dismissal-Art einfügen
    const INSERT_AFTER = { Gloria: 'children', Alleluia: 'ocia' };

    // Taufe an diesem Wochenende (Baptism-Flag im YearCalendar): Eintrag direkt nach
    // der Gospel Acclamation — sie wird während des Taufritus wiederholt — plus Fußnote,
    // an welcher Messe die Taufe stattfindet.
    const baptismServices = (weekendServices || []).filter(s => Number(getField(s, 'Baptism')) === 1);
    if (!baptismServices.length && Number(getField(serviceRecord, 'Baptism')) === 1) {
        baptismServices.push(serviceRecord);
    }
    let hasBaptismRow = false;
    const pushBaptismRow = () => {
        if (hasBaptismRow || !baptismServices.length) return;
        // Die Gospel Acclamation liegt in der Spalte `Gospel` (Layout-dbKey), nicht in `Alleluia`.
        const alleluiaDbKey = musicFields['Alleluia']?.dbKey || 'Gospel';
        const alleluiaId = serviceRecord[alleluiaDbKey] ?? serviceRecord.fields?.[alleluiaDbKey];
        const work = (alleluiaId && !isSentinelValue(alleluiaId)) ? resolveWork(alleluiaId, worksData) : null;
        const title = work ? (work.Title || work.fields?.Title || '') : '';
        tableBody.push([
            'Baptism **',
            title ? `${title} — Gospel Acclamation repeated` : 'Gospel Acclamation repeated',
            '',
            '-'
        ]);
        hasBaptismRow = true;
    };

    // Feste Reihenfolge + alle übrigen Musik-Slots des Layouts (Introit, Post-Communion Anthem, Hymn after
    // Communion, Karwochen-Slots …) an ihrer Layout-Stelle. Vorher fehlten sie ganz — auch als rote
    // Abweichung der Sonntagsmessen (30.09.2026). Leere Slots erscheinen weiterhin nicht.
    const order = typCode === 16 ? VESPER_TITLE_PDF_ORDER
        : Object.values(musicFields || {}).some(d => d?.layoutOrder) ? Object.keys(musicFields)   // Lessons and Carols
        : withLayoutSlots(TITLE_PDF_ORDER, musicFields);
    // Begrüßung durch den Kantor im Ablauf (24.10.2026): Beerdigung vor dem Prelude bzw. der Procession,
    // Hochzeit/Quince vor der Procession of the Bride (nach dem Prelude)
    // Beerdigung (25.10.2026): Begrüßung/Announcements vor dem Prelude, ohne Prelude-Feld vor der Procession
    // Hochzeit/Quince (20.11.2026): Begrüßung immer an erster Stelle, vor dem Prelude
    const welcomeBefore = !welcome ? null : welcomeKind === 'funeral' ? (musicFields?.Prelude ? 'Prelude' : 'Processional') : null;
    let welcomeDone = false;
    const pushWelcomeRow = () => {
        if (welcomeDone || !welcome) return;
        tableBody.push(['Cantor Welcome', 'Welcome by the cantor (text on the Welcome page of the Cantor PDF)', '', '-']);
        welcomeDone = true;
    };
    if (welcome && welcomeKind !== 'funeral') pushWelcomeRow();
    for (const entry of order) {
        if (entry === welcomeBefore) pushWelcomeRow();
        if (typeof entry === 'object') {
            tableBody.push([entry.part, entry.text || '', '', '-']);
            continue;
        }
        const fieldKey = entry;
        const fieldDef = musicFields[fieldKey];
        const _rowsBefore = tableBody.length;
        if (fieldDef) pushFieldRow(fieldKey, fieldDef);
        // Heiligabend: die Opening Hymn umrahmt die Blessing of the Crèche — Strophen 1–3, Segnung, letzte Strophe
        if (fieldKey === 'HymnOpen' && String(getField(serviceRecord, 'Datum') || '').slice(5, 10) === '12-24'
            && /vigil mass|during the night|midnight/i.test(String(getField(serviceRecord, 'Feast') || ''))) {
            const hymnRow = tableBody.length > _rowsBefore ? tableBody[_rowsBefore] : ['Opening Hymn', '\u2013', '', '-'];
            if (tableBody.length === _rowsBefore) tableBody.push(hymnRow);
            const withLabel = (row, label) => Array.isArray(row) ? [label, ...row.slice(1)] : row;
            const base = Array.isArray(hymnRow) ? String(hymnRow[0] || 'Opening Hymn') : 'Opening Hymn';
            tableBody[_rowsBefore] = withLabel(hymnRow, `${base} (verses 1-3)`);
            tableBody.push(['Blessing of the Creche', '', '', '-']);
            tableBody.push(withLabel(hymnRow, `${base} (last verse)`));
        }
        // Nach Gloria → Children's Dismissal, nach Alleluia → OCIA Dismissal
        const insertKind = INSERT_AFTER[fieldKey];
        if (insertKind && dismissalByKind[insertKind]) {
            const { fieldKey: dKey, fieldDef: dDef } = dismissalByKind[insertKind];
            pushFieldRow(dKey, dDef);
            dismissalByKind[insertKind] = null; // verhindert doppelten Insert
        }
        if (fieldKey === 'Alleluia') pushBaptismRow();
    }
    // Fallback: falls Anker-Field (Gloria/Alleluia) nicht im Layout, am Ende anhängen
    for (const kind of ['children', 'ocia']) {
        if (dismissalByKind[kind]) {
            pushFieldRow(dismissalByKind[kind].fieldKey, dismissalByKind[kind].fieldDef);
        }
    }
    pushBaptismRow();   // Fallback: Layout ohne Alleluia-Anker

    if (tableBody.length > 0) {
        pdf.autoTable({
            head: [['Part', 'Title', 'Composer', 'Number']],
            body: tableBody,
            startY: y,
            margin: { left: M, right: M },
            theme: 'grid',
            styles: {
                fontSize: 9,
                cellPadding: 5,
                textColor: [40, 40, 40],
                lineColor: [200, 200, 200],
                lineWidth: 0.5
            },
            headStyles: {
                fillColor: ACCENT_COLOR,
                textColor: [255, 255, 255],
                fontStyle: 'bold',
                fontSize: 9
            },
            columnStyles: {
                0: { cellWidth: 80, fontStyle: 'bold' },
                1: { cellWidth: 'auto' },
                2: { cellWidth: 95 },
                3: { cellWidth: 85, halign: 'center' }
            },
            alternateRowStyles: {
                fillColor: [245, 248, 250]
            },
            // Stuecke, die nur fuer einen Teil der Messen gelten („— ONLY Sun 12pm"), rot
            didParseCell: (data) => {
                if (data.section === 'body' && deviationRows.has(data.row.index)) data.cell.styles.textColor = [200, 15, 15];
                if (data.section !== 'body' || data.column.index !== 1) return;
                const raw = String(data.cell.raw || '');
                if (/ \u2014 ONLY /.test(raw)) data.cell.styles.textColor = [200, 15, 15];
                // OneLicense-Kreuz: aus dem Text nehmen und in didDrawCell rot + fett dahinter setzen
                if (raw.includes(' \u2020')) {
                    data.cell.text = data.cell.text.map(t => t.replace(' \u2020', ''));
                    data.cell.__dagger = true;
                }
            },
            didDrawCell: (data) => {
                if (!data.cell.__dagger) return;
                const lines = data.cell.text;
                const last = lines[lines.length - 1] || '';
                const fs = data.cell.styles.fontSize;
                pdf.setFontSize(fs);
                pdf.setFont(undefined, data.cell.styles.fontStyle || 'normal');
                const x = data.cell.x + data.cell.padding('left') + pdf.getTextWidth(last) + 2;
                const lh = fs * 1.15;
                const yText = data.cell.y + data.cell.padding('top') + (lines.length - 1) * lh + fs * 0.85;
                pdf.setFont(undefined, 'bold');
                pdf.setTextColor(200, 15, 15);
                pdf.text('\u2020', x, yText);
                pdf.setTextColor(40, 40, 40);
                pdf.setFont(undefined, 'normal');
            }
        });
        y = pdf.lastAutoTable.finalY + 12;

        // Fußnote: Standard-Messe und rote Abweichungen (Download All am OLQA-Wochenende)
        if (deviationRows.size) {
            pdf.setFontSize(8.5);
            pdf.setFont(undefined, 'italic');
            pdf.setTextColor(200, 15, 15);
            pdf.text(`Standard = ${options.standardLabel || 'Master Mass'}. Red lines: Masses that differ from the standard.`, M, y);
            pdf.setTextColor(0, 0, 0);
            y += 14;
        }

        // Fußnote: Dismissals nur bei 9:30-Sonntagsgottesdienst
        if (hasDismissalRow) {
            pdf.setFontSize(8.5);
            pdf.setFont(undefined, 'italic');
            pdf.setTextColor(100, 100, 100);
            pdf.text('* Dismissals are sung only at the Sunday 8:30 AM service.', M, y);
            y += 14;
        }

        // Fußnote: an welcher Messe die Taufe stattfindet (Alleluia-Wiederholung im Taufritus)
        if (hasBaptismRow) {
            const when = baptismServices
                .map(s => `${formatDayShort(getField(s, 'Datum'))} ${formatTime12(getField(s, 'Uhrzeit'))}`)
                .join(', ');
            pdf.setFontSize(8.5);
            pdf.setFont(undefined, 'italic');
            pdf.setTextColor(100, 100, 100);
            pdf.text(`** Baptism at ${when} — the Gospel Acclamation is repeated during the Baptismal Rite.`, M, y);
            y += 14;
        }

        // Fußnote: an OneLicense zu melden
        // … im Kasten, damit es beim Durchblaettern nicht untergeht
        if (reportTitles.length) {
            const pad = 7;
            pdf.setFontSize(8.5);
            pdf.setFont(undefined, 'bold');
            // Welche Stuecke, zeigt das rote † in der Tabelle
            const to = [reportSources.has('onelicense') && 'ONE LICENSE', reportSources.has('ccli') && 'CCLI',
                reportSources.has('other') && 'publisher'].filter(Boolean).join(' / ');
            const lines = [`\u2020 Copyrighted - report to license holder (${to})`];
            const boxH = lines.length * 11 + 2 * pad - 3;
            pdf.setDrawColor(150, 60, 20);
            pdf.setFillColor(253, 246, 240);
            pdf.setLineWidth(0.8);
            pdf.roundedRect(M, y - 2, contentW, boxH, 3, 3, 'FD');
            pdf.setTextColor(150, 60, 20);
            pdf.text(lines, M + pad, y + pad + 5);
            y += boxH + 10;
            pdf.setFont(undefined, 'normal');
        }
    } else {
        pdf.setFontSize(10);
        pdf.setFont(undefined, 'italic');
        pdf.setTextColor(150, 150, 150);
        pdf.text('No music selections assigned yet.', M + 10, y + 5);
        y += 24;
    }

    // ============================================================
    // NOTES (Bemerkung)
    // ============================================================

    const notes = (getField(serviceRecord, 'Bemerkung') || '').trim();
    if (notes) {
        y += 6;
        pdf.setFontSize(12);
        pdf.setFont(undefined, 'bold');
        pdf.setTextColor(0, 0, 0);
        pdf.text('Notes', M, y);
        y += 6;

        pdf.setDrawColor(...ACCENT_COLOR);
        pdf.setLineWidth(1);
        pdf.line(M, y, M + 45, y);
        y += 12;

        pdf.setFontSize(10);
        pdf.setFont(undefined, 'normal');
        pdf.setTextColor(60, 60, 60);

        // Wrap long notes text within content width
        const splitLines = pdf.splitTextToSize(notes, contentW - 10);
        pdf.text(splitLines, M + 6, y);
        y += splitLines.length * 13;
    }

    // Kasten „Post numbers on hymn tune board“ (früher bei Beerdigungen) entfällt seit 25.10.2026 —
    // bei Funerals und Weddings nicht mehr gewünscht, andere Dienste hatten ihn nie.

    // ============================================================
    // FOOTER
    // ============================================================

    pdf.setFontSize(8);
    pdf.setFont(undefined, 'normal');
    pdf.setTextColor(160, 160, 160);
    const today = formatDay(parishToday(), 'long');
    // nicht in den Melde-Kasten schreiben, wenn die Tabelle bis unten reicht
    pdf.text(`Generated ${today}`, W / 2, y > H - 40 ? H - 12 : H - 30, { align: 'center' });

    // ============================================================
    // CANTOR WELCOME (eigene Seite, nur in der Cantor-Mappe von Hochzeit/Quince/Beerdigung)
    // ============================================================

    if (welcome && String(options.role || '').toLowerCase() === 'cantor') {
        pdf.addPage();
        let wy = M + 10;
        pdf.setFontSize(18);
        pdf.setFont(undefined, 'bold');
        pdf.setTextColor(...ACCENT_COLOR);
        pdf.text('Welcome', W / 2, wy, { align: 'center' });
        wy += 10;
        pdf.setDrawColor(...ACCENT_COLOR);
        pdf.setLineWidth(1.5);
        pdf.line(W / 2 - 60, wy, W / 2 + 60, wy);
        wy += 34;
        // Standardschrift kennt –, “ ” ‘ ’ nicht
        const plainW = (s) => s.replace(/[–—]/g, '-').replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'").replace(/…/g, '...');
        pdf.setFontSize(15);
        pdf.setFont(undefined, 'normal');
        pdf.setTextColor(20, 20, 20);
        const LH = 22;
        for (const para of plainW(welcome).split(/\n/)) {
            const lines = para.trim() ? pdf.splitTextToSize(para, contentW) : [''];
            for (const ln of lines) {
                if (wy > H - M) { pdf.addPage(); wy = M + 10; }
                pdf.text(ln, M, wy);
                wy += LH;
            }
        }
    }

    // ============================================================
    // OLQA: COPYRIGHT-LISTE FÜRS BULLETIN (Seite 2, nur Download All / Download Bulletin)
    // ============================================================

    // Kurz und nach Lizenz gruppiert (Nutzer 07.10.2026): Überschrift je Lizenz mit Nummer und einmal
    // „All rights reserved", darunter eine Zeile je Stück: „Titel – © Jahr Rechteinhaber".
    if (options.withCopyright && acknowledgments.size) {
        pdf.addPage();
        let cy = M;
        pdf.setFontSize(14);
        pdf.setFont(undefined, 'bold');
        pdf.setTextColor(0, 0, 0);
        pdf.text('Copyright acknowledgments - for the bulletin', M, cy);
        cy += 8;
        pdf.setDrawColor(...ACCENT_COLOR);
        pdf.setLineWidth(1);
        pdf.line(M, cy, M + 110, cy);
        cy += 20;
        const ensure = (h) => { if (cy + h > H - 50) { pdf.addPage(); cy = M; } };
        // Die PDF-Standardschrift kennt –, “ ” ‘ ’ nicht (würden verschluckt: „1835–1917" → „18351917")
        const plain = (t) => String(t || '').replace(/[–—]/g, '-').replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'");
        const ol = configService.get('onelicense_number', ''), cc = configService.get('ccli_number', '');
        const groups = [
            ['onelicense', `Reprinted under ONE LICENSE #${ol}. All rights reserved.`],
            ['ccli', `CCLI License #${cc}`],
            ['other', 'Used with permission'],
        ];
        for (const [src, heading] of groups) {
            const items = [...acknowledgments].filter(([, a]) => a.source === src);
            if (!items.length) continue;
            ensure(30);
            pdf.setFontSize(10);
            pdf.setFont(undefined, 'bold');
            pdf.setTextColor(0, 0, 0);
            pdf.text(plain(heading), M, cy);
            cy += 14;
            pdf.setFontSize(9.5);
            for (const [name, a] of items) {
                // Titel nicht doppelt: „When the Lord Appears - “When the Lord Appears” by …" → „… - by …"
                const q = /^[“"](.+?)[”"]\s+(by\b.*)$/.exec(a.line);
                const text = q && q[1].trim().toLowerCase() === String(name).trim().toLowerCase() ? q[2] : a.line;
                const lines = pdf.splitTextToSize(plain(`${name} - ${text}`), contentW);
                ensure(lines.length * 11.5 + 2);
                pdf.setFont(undefined, 'normal');
                pdf.setTextColor(40, 40, 40);
                pdf.text(lines, M, cy);
                cy += lines.length * 11.5 + 2;
            }
            cy += 10;
        }
    }

    // ============================================================
    // OUTPUT
    // ============================================================

    const dateSlug = headerDate || datum || 'unknown';
    const roleSlug = String(options.role || '').toLowerCase();
    const fileName = `Title-Page_${roleSlug ? `${roleSlug}_` : ''}${dateSlug}.pdf`;

    return {
        blob: pdf.output('blob'),
        fileName
    };
}
