/**
 * /modules/Timesheets/TimesheetPdf.js
 * PDFs der Timesheets: Stundenzettel im Layout des OLQA-Formulars („Music Staff Time Sheet",
 * Stand 9.1.26), Check Requests (Formular aus modules/Budget/CheckRequest.js) und die
 * „Payroll names"-Liste für die Buchhaltung. Unterschriften kommen als PNG aus der DB.
 */

import { ensureJsPDF } from '/modules/Budget/budget-shared.js';
import { drawCheckRequestPage } from '/modules/Budget/CheckRequest.js';
import { parishToday } from '/src/core/parish-time.js';

const FORM_TITLE = 'OLQA Parish / Music Staff Time Sheet';
const ROWS_PER_PAGE = 23;

// ============================================================
// FORMAT
// ============================================================

/** 'YYYY-MM-DD' → '9/13/26' */
export function shortUs(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? `${+m[2]}/${+m[3]}/${m[1].slice(2)}` : '';
}

/** 'YYYY-MM-DD' → '9.26.26' (Dateinamen wie bisher: TS.9.26.26.pdf) */
export function dotted(iso) {
    return shortUs(iso).replace(/\//g, '.');
}

/** 'HH:MM' → '9:45am' */
export function time12(hm) {
    const m = /^(\d{2}):(\d{2})/.exec(String(hm || ''));
    if (!m) return '';
    const h = +m[1];
    return `${(h % 12) || 12}:${m[2]}${h >= 12 ? 'pm' : 'am'}`;
}

export function money(n) {
    if (n === null || n === undefined || n === '') return '';
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function hoursText(n) {
    if (n === null || n === undefined || n === '') return '';
    const v = Math.round(Number(n) * 100) / 100;
    return String(v);
}

const isoDay = (dt) => String(dt || '').slice(0, 10);

// ============================================================
// STUNDENZETTEL
// ============================================================

/**
 * Einen Stundenzettel (ggf. mehrere Seiten) ab der aktuellen Seite zeichnen.
 * @param {object} pdf   jsPDF (pt, letter)
 * @param {object} full  Antwort von api/timesheets.php?action=sheet (sheet, lines, summary, person)
 * @param {object[]} codes PayCodes
 */
function drawTimesheet(pdf, full, codes) {
    const { sheet, person } = full;
    const lines = (full.lines || []).filter(l => !Number(l.Deleted));
    const W = pdf.internal.pageSize.getWidth();
    const L = 36, R = W - 36, FULL = R - L;
    const cols = [66, 226, 56, 64, 64, 64];            // Date, Event, Code, Start, End, Hours
    const xs = cols.reduce((a, w, i) => (a.push(i ? a[i - 1] + cols[i - 1] : L), a), []);
    const RH = 17.5;
    const GRAY = [217, 217, 217];
    const pages = Math.max(1, Math.ceil(lines.length / ROWS_PER_PAGE));

    const cell = (x, y, w, h, text = '', { bold = false, size = 9, align = 'left', fill = null, color = [0, 0, 0] } = {}) => {
        if (fill) { pdf.setFillColor(...fill); pdf.rect(x, y, w, h, 'F'); }
        pdf.setDrawColor(0); pdf.setLineWidth(0.5); pdf.rect(x, y, w, h);
        if (text === '' || text == null) return;
        pdf.setFont('helvetica', bold ? 'bold' : 'normal'); pdf.setFontSize(size); pdf.setTextColor(...color);
        const t = pdf.splitTextToSize(String(text), w - 6);
        const lh = size * 1.1;
        const ty = y + h / 2 - ((t.length - 1) * lh) / 2 + size * 0.35;
        const tx = align === 'center' ? x + w / 2 : align === 'right' ? x + w - 3 : x + 3;
        pdf.text(t, tx, ty, { align });
        pdf.setTextColor(0, 0, 0);
    };
    const field = (label, value, x, y, w) => {
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11);
        pdf.text(label, x, y);
        const lx = x + pdf.getTextWidth(label) + 4;
        pdf.setLineWidth(0.5); pdf.line(lx, y + 2, x + w, y + 2);
        if (value) pdf.text(String(value), lx + 4, y - 1);
    };

    const today = isoDay(sheet.EmployeeSignedAt) || isoDay(sheet.SubmittedAt) || parishToday();
    const name = sheet.legalName || sheet.EmployeeName || sheet.PersonName || '';

    for (let p = 0; p < pages; p++) {
        if (p > 0) pdf.addPage();
        let y = 40;
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(13);
        pdf.text(FORM_TITLE + (pages > 1 ? `  (page ${p + 1} of ${pages})` : ''), W / 2, y, { align: 'center' });
        y += 18;
        field('Employee Name:', name, L, y, 300);
        field('Today’s Date:', shortUs(today), L + 318, y, FULL - 318);
        y += 16;
        field('Pay Period Beg:', shortUs(sheet.StartDate), L, y, 300);
        field('Pay Period End Date', shortUs(sheet.EndDate), L + 318, y, FULL - 318);
        y += 10;

        // Kopf der Tabelle
        const HH = 30;
        const heads = ['Event\nDate', 'Event Name (EX: 10am Mass, 11am Funeral,\n12:30pm Wedding, Choir Rehearsal)', 'Event\nCode', 'Start\nTime', 'End\nTime', 'Total\nHours'];
        heads.forEach((h, i) => cell(xs[i], y, cols[i], HH, h, { bold: true, size: i === 1 ? 8.5 : 9.5, align: 'center', fill: GRAY }));
        y += HH;

        const chunk = lines.slice(p * ROWS_PER_PAGE, (p + 1) * ROWS_PER_PAGE);
        for (let i = 0; i < ROWS_PER_PAGE; i++) {
            const l = chunk[i];
            // Lohnart-Nummer der Gemeinde (207920), ohne Nummer die Bezeichnung des Codes (kleiner)
            const cObj = l ? (codes || []).find(c => c.Code === l.Code) : null;
            const code = l ? (cObj ? (cObj.PayrollCode || cObj.Label) : l.Code) : '';
            const sick = l && (Number(l.Sick) === 1 || l.Code === 'Sick');
            const nameText = l ? (l.EventName + (sick ? ' (SICK LEAVE)' : '') + (l.Note ? ` — ${l.Note}` : '')) : '';
            cell(xs[0], y, cols[0], RH, l ? shortUs(l.EventDate) : '', { size: 9 });
            cell(xs[1], y, cols[1], RH, nameText, { size: nameText.length > 48 ? 7.5 : 9 });
            cell(xs[2], y, cols[2], RH, code, { align: 'center', size: code.length > 8 ? 6.5 : 9.5 });
            cell(xs[3], y, cols[3], RH, l ? time12(l.StartTime) : '', { align: 'center' });
            cell(xs[4], y, cols[4], RH, l ? time12(l.EndTime) : '', { align: 'center' });
            cell(xs[5], y, cols[5], RH, l ? hoursText(l.Hours) : '', { align: 'right' });
            y += RH;
        }

        if (p < pages - 1) {
            pdf.setFont('helvetica', 'italic'); pdf.setFontSize(9);
            pdf.text('Continued on next page', R, y + 12, { align: 'right' });
            continue;
        }

        // Code-Tabelle mit Stunden je Code (nur letzte Seite)
        const summary = full.summary || {};
        const CH = 13.5;
        const cw = [74, 280, 60, 42, 42, 42];
        const cx = cw.reduce((a, w, i) => (a.push(i ? a[i - 1] + cw[i - 1] : L), a), []);
        pdf.setFillColor(0, 0, 0); pdf.rect(L, y, FULL, CH, 'F');
        pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5);
        pdf.text('PAYROLL CODE', cx[0] + 3, y + 9.5); pdf.text('COMMON DESCRIPTIONS', cx[1] + cw[1] / 2, y + 9.5, { align: 'center' });
        pdf.text('EVENT RATE', cx[2] + 3, y + 9.5);
        pdf.setTextColor(0, 0, 0);
        y += CH;
        const person = full.person || {};
        const rates = full.rates || {};   // wirksamer Satz je Code für diese Person (persönlich vor Standard)
        const used = new Set(Object.keys(summary));
        // Nur die Codes dieser Person (06.11.2026, für die Verwaltung): benutzte + die mit eigenem Satz („Event code“
        // in der Employee Database). Hat jemand keine eigenen Sätze, wie bisher alle aktiven, die er sehen darf.
        const hasOwn = Object.values(rates).some(r => r && r.own);
        const rows = (codes || []).filter(c => used.has(c.Code) || (Number(c.Active) && (hasOwn ? !!rates[c.Code]?.own
            : (!c.BenutzerID || Number(c.BenutzerID) === Number(person.BenutzerID)))));
        // Benutzte Codes: Satz aus den Zeilen (z. B. Gruppensatz SNE $125 auf „Other event“), sonst wirksamer Satz des Codes
        const lineRates = new Map();
        for (const l of lines) {
            if (l.Rate === null || l.Rate === undefined || l.Rate === '') continue;
            if (!lineRates.has(l.Code)) lineRates.set(l.Code, new Set());
            lineRates.get(l.Code).add(money(l.Rate) + (l.RateType === 'hour' ? '/hr' : ''));
        }
        for (const c of rows) {
            const s = summary[c.Code]?.count ? summary[c.Code] : null;   // Raten ohne Einträge zählen nicht
            const r = rates[c.Code];
            const val = r ? r.rate : c.Rate;
            const perHour = (r ? r.type : c.RateType) === 'hour';
            const fromLines = lineRates.get(c.Code);
            const rate = fromLines?.size ? [...fromLines].join(' / ') : val !== null && val !== undefined ? money(val) + (perHour ? '/hr' : '') : '$';
            cell(cx[0], y, cw[0], CH, c.PayrollCode || (s ? c.Label : 'pending'), { size: c.PayrollCode || !s ? 8 : 6.5 });
            cell(cx[1], y, cw[1], CH, c.Label + (c.PayrollCode ? '' : ' (payroll code pending)'), { size: 8 });
            cell(cx[2], y, cw[2], CH, rate, { size: 8 });
            cell(cx[3], y, cw[3], CH); cell(cx[4], y, cw[4], CH);
            cell(cx[5], y, cw[5], CH, s ? hoursText(s.hours) : '', { size: 8, align: 'right' });
            y += CH;
        }
        const totalHours = Object.values(summary).reduce((a, s) => a + Number(s.hours || 0), 0);
        cell(cx[0], y, cw[0], 18); cell(cx[1], y, cw[1], 18); cell(cx[2], y, cw[2], 18);
        cell(cx[3], y, cw[3] + cw[4], 18, 'TOTAL HOURS:', { bold: true, size: 10 });
        cell(cx[5], y, cw[5], 18, hoursText(Math.round(totalHours * 100) / 100), { bold: true, align: 'right' });
        y += 18;
        // Endsumme, die die Person bekommt (06.11.2026): Summe der Beträge aller Einträge
        const totalPay = Math.round(lines.reduce((a, l) => a + Number(l.Amount || 0), 0) * 100) / 100;
        cell(cx[0], y, cw[0] + cw[1] + cw[2] + cw[3], 20, 'TOTAL AMOUNT TO BE PAID:', { bold: true, size: 10.5, align: 'right', fill: GRAY });
        cell(cx[4], y, cw[4] + cw[5], 20, money(totalPay), { bold: true, size: 11, align: 'right', fill: GRAY });
        y += 32;

        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10);
        pdf.text('All Timesheets must be signed and dated by Employee & Supervisor.', W / 2, y, { align: 'center' });
        y += 26;

        const sigRow = (label, img, dateISO) => {
            pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11);
            pdf.text(label, L, y);
            const lx = L + 120, lw = 230;
            pdf.setLineWidth(0.5); pdf.line(lx, y + 2, lx + lw, y + 2);
            if (img) {
                try {
                    const pr = pdf.getImageProperties(img);
                    const h = 26, w = Math.min(lw - 10, (pr.width / pr.height) * h);
                    pdf.addImage(img, 'PNG', lx + 6, y - h + 2, w, h);
                } catch { /* Bild defekt */ }
            }
            pdf.text('Date:', L + 390, y);
            pdf.line(L + 420, y + 2, R, y + 2);
            if (dateISO) pdf.text(shortUs(dateISO), L + 426, y - 1);
            y += 28;
        };
        sigRow('Employee Signature:', sheet.EmployeeSignature, sheet.EmployeeSignature ? isoDay(sheet.EmployeeSignedAt) : '');
        sigRow('Supervisor Signature:', sheet.SupervisorSignature, sheet.SupervisorSignature ? isoDay(sheet.ApprovedAt) : '');
        sigRow('Events Dept. Signature:', null, '');
    }
}

// ============================================================
// CHECK REQUEST
// ============================================================

/** 'Street, City, ST 12345' → {street, city, state, zip} (sonst alles in street). */
function splitUsAddress(addr) {
    const s = String(addr || '').replace(/\s*\n\s*/g, ', ').trim();
    const m = /^(.*?),\s*([^,]+?),?\s+([A-Za-z]{2})\.?,?\s*(\d{5}(?:-\d{4})?)$/.exec(s);
    if (m) return { street: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] };
    return { street: s, city: '', state: '', zip: '' };
}

/** Daten für drawCheckRequestPage aus einem Check-Request-Zettel. */
function checkRequestData(full, directorName) {
    const { sheet, person } = full;
    const lines = (full.lines || []).filter(l => !Number(l.Deleted));
    const reason = lines.map(l => `${l.EventName}${Number(l.Sick) === 1 || l.Code === 'Sick' ? ' (sick leave)' : ''} ${shortUs(l.EventDate)}`).join('; ');
    // Office use: je Konto/Class Code eine Zeile
    const groups = new Map();
    for (const l of lines) {
        const key = `${l.Acct || ''}|${l.ClassCode || ''}`;
        const g = groups.get(key) || { acct: l.Acct || '', cls: l.ClassCode || '', amount: 0, n: 0 };
        g.amount += Number(l.Amount || 0); g.n += 1;
        groups.set(key, g);
    }
    const date = isoDay(sheet.ApprovedAt) || parishToday();
    return {
        date,
        needed: '',
        requester: sheet.RequesterName || directorName || '',   // Gruppenleiter, der angefordert hat
        payee: { name: sheet.legalName || sheet.EmployeeName || '', ...splitUsAddress(person?.Address) },
        reason: `${reason} (pay period ${shortUs(sheet.StartDate)} – ${shortUs(sheet.EndDate)})`,
        delivery: 'mail_above',
        sendTo: {},
        lines: [...groups.values()].map(g => ({ acct: g.acct, cls: g.cls, amount: Math.round(g.amount * 100) / 100, notes: g.n > 1 ? `${g.n} events` : '' })),
        supervisorApproval: sheet.SupervisorSignature ? { image: sheet.SupervisorSignature, date: isoDay(sheet.ApprovedAt) } : null,
    };
}

// ============================================================
// PAYROLL NAMES
// ============================================================

function drawPayrollNames(pdf, { period, sheets, people, methods, churchShort = 'OLQA' }) {
    const W = pdf.internal.pageSize.getWidth();
    const L = 54;
    let y = 60;
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15);
    pdf.text(`${churchShort} Payroll Names for Accounting`, W / 2, y, { align: 'center' });
    y += 18;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11);
    pdf.text(`Pay period ${shortUs(period.StartDate)} – ${shortUs(period.EndDate)}`, W / 2, y, { align: 'center' });
    y += 30;
    const byUser = new Map(people.map(p => [String(p.BenutzerID), p]));
    for (const [key, m] of Object.entries(methods)) {
        const inGroup = sheets.filter(s => s.PayMethod === key);
        if (!inGroup.length) continue;
        if (y > 700) { pdf.addPage(); y = 60; }
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11);
        pdf.text(m.group, L, y);
        y += 16;
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11);
        for (const s of inGroup) {
            const p = byUser.get(String(s.BenutzerID)) || {};
            const name = s.legalName || p.name || s.EmployeeName || s.PersonName;
            const extra = [];
            if (p.Employer) extra.push(p.Employer);
            if (key === 'ap') extra.push(money(s.total));
            else extra.push(`${hoursText(s.hours)} h`);
            pdf.text(`${name}${extra.length ? ` (${extra.join(', ')})` : ''}`, L + 12, y);
            y += 15;
            if (y > 740) { pdf.addPage(); y = 60; }
        }
        y += 12;
    }
}

// ============================================================
// SAMMEL-PDFs EINES ZEITRAUMS
// ============================================================

/**
 * Baut die Dateien für die Buchhaltung aus api/timesheets.php?action=export.
 * Nur genehmigte Zettel mit Einträgen.
 * @returns {Promise<{name:string, pdf:object}[]>}
 */
export async function buildPeriodFiles(exp) {
    const JsPDF = await ensureJsPDF();
    const approved = exp.sheets.filter(f => f.sheet.Status === 'approved' && f.lines.some(l => !Number(l.Deleted)));
    const end = dotted(exp.period.EndDate);
    const files = [];

    const ts = approved.filter(f => f.sheet.Kind === 'timesheet');
    if (ts.length) {
        const pdf = new JsPDF('p', 'pt', 'letter');
        ts.forEach((f, i) => { if (i) pdf.addPage(); drawTimesheet(pdf, f, exp.codes); });
        files.push({ name: `TS.${end}.pdf`, pdf });
    }
    const cr = approved.filter(f => f.sheet.Kind === 'check_request');
    if (cr.length) {
        const pdf = new JsPDF('p', 'pt', 'letter');
        for (let i = 0; i < cr.length; i++) {
            if (i) pdf.addPage();
            await drawCheckRequestPage(pdf, checkRequestData(cr[i], exp.director));
        }
        files.push({ name: `CHECK REQUESTS ${end}.pdf`, pdf });
    }
    if (approved.length) {
        const pdf = new JsPDF('p', 'pt', 'letter');
        drawPayrollNames(pdf, {
            period: exp.period,
            people: exp.people,
            methods: exp.methods,
            sheets: approved.map(f => ({
                ...f.sheet,
                hours: f.lines.filter(l => !Number(l.Deleted)).reduce((a, l) => a + Number(l.Hours || 0), 0),
                total: f.lines.filter(l => !Number(l.Deleted)).reduce((a, l) => a + Number(l.Amount || 0), 0),
            })).sort((a, b) => String(a.legalName).localeCompare(String(b.legalName))),
        });
        files.push({ name: `Payroll names ${end}.pdf`, pdf });
    }
    return files;
}

/**
 * Alle Zettel eines Zeitraums in EINER PDF zum Ausdrucken (05.12.2026): jeder Status, nur Zettel mit Einträgen,
 * erst Stundenzettel, dann Check Requests, je alphabetisch nach Name. Jeder Zettel beginnt auf einer neuen Seite.
 * @returns {Promise<{pdf:object, count:number, unapproved:number, name:string}|null>}
 */
export async function buildPrintAllPdf(exp) {
    const JsPDF = await ensureJsPDF();
    const nameOf = (f) => String(f.sheet.legalName || f.sheet.EmployeeName || f.sheet.PersonName || '');
    const withLines = exp.sheets.filter(f => f.lines.some(l => !Number(l.Deleted)))
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const ordered = [...withLines.filter(f => f.sheet.Kind !== 'check_request'), ...withLines.filter(f => f.sheet.Kind === 'check_request')];
    if (!ordered.length) return null;
    const pdf = new JsPDF('p', 'pt', 'letter');
    for (let i = 0; i < ordered.length; i++) {
        if (i) pdf.addPage();
        const f = ordered[i];
        if (f.sheet.Kind === 'check_request') await drawCheckRequestPage(pdf, checkRequestData(f, exp.director));
        else drawTimesheet(pdf, f, exp.codes);
    }
    return { pdf, count: ordered.length, unapproved: ordered.filter(f => f.sheet.Status !== 'approved').length,
             name: `All forms ${dotted(exp.period.StartDate)} - ${dotted(exp.period.EndDate)}.pdf` };
}

/** Ein einzelner Zettel als PDF (Vorschau/Download). */
export async function buildSheetPdf(full, codes, directorName) {
    const JsPDF = await ensureJsPDF();
    const pdf = new JsPDF('p', 'pt', 'letter');
    if (full.sheet.Kind === 'check_request') await drawCheckRequestPage(pdf, checkRequestData(full, directorName));
    else drawTimesheet(pdf, full, codes);
    return pdf;
}
