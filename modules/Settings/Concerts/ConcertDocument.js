/**
 * /modules/Settings/Concerts/ConcertDocument.js — „Facilities Use Document" als PDF (jsPDF, Letter).
 * Aufbau wie das Word-Dokument der Gemeinde: Policy (Abschnitte aus den Einstellungen), dann das
 * Formular (Organisation, Vertreter, Facility, Proben- und Aufführungstermine, Eintritt, Zweck, Equipment,
 * Personal), dann das Agreement mit den berechneten Gebührenzeilen (oder dem Special price des Konzerts, der die
 * berechneten Zeilen ersetzt und den „Fees"-Absatz mit der Mindestgebühr weglässt), COVID-Waiver (abschaltbar) und
 * Unterschriftszeilen. Platzhalter {church}, {churchShort}, {director} kommen aus api/concerts.php (church).
 * Wie in den beiden Word-Vorlagen der Gemeinde: Professional-Gruppen bekommen die erste Klausel mit „there is a charge",
 * Non-professional/Catholic die Fassung „nominal charge" und zusätzlich den Absatz „Fees" nach den Unterschriften ({minFee}).
 */
import { ensureJsPDF } from '/modules/Budget/budget-shared.js';
import { weekdayName } from '/src/core/parish-time.js';

const PT = { W: 612, H: 792, L: 60, R: 552, TOP: 60, BOTTOM: 60 };

export function money(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
export function qtyText(n) {
    const v = Number(n || 0);
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}
/** 'YYYY-MM-DD' → 'Saturday, 12/5/2026' */
export function dayLong(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    return `${weekdayName(`${m[1]}-${m[2]}-${m[3]}`, 'long')}, ${+m[2]}/${+m[3]}/${m[1]}`;
}
/** '19:30' → '7:30 pm'; mit Ende: '7:30 – 10:15 pm' */
export function timeRange(start, end) {
    const f = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); if (!m) return ''; const h = +m[1]; return `${(h % 12) || 12}:${m[2]} ${h >= 12 ? 'pm' : 'am'}`; };
    const s = f(start), e = f(end);
    if (!s) return '';
    if (!e) return s;
    return (s.slice(-2) === e.slice(-2) ? s.slice(0, -3) : s) + ' – ' + e;
}

export function fill(text, vars) {
    return String(text || '').replace(/\{church\}/g, vars.church || '').replace(/\{churchShort\}/g, vars.churchShort || '').replace(/\{director\}/g, vars.director || '').replace(/\{minFee\}/g, vars.minFee || '');
}

export function pdfFileName(concert, org) {
    const clean = (s) => String(s || '').replace(/[^\w\- ]+/g, '').trim();
    return `Facilities Use Document - ${clean(org?.Name || concert.OrgName)} - ${clean(concert.Title)}.pdf`;
}

/**
 * @param {object} d  { policy, church, concert, dates, fees, categories }
 * @returns {Promise<object>} jsPDF-Dokument
 */
export async function buildFacilitiesPdf(d) {
    const jsPDF = await ensureJsPDF();
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
    const vars = d.church || {};
    const pol = d.policy;
    const c = d.concert;
    let y = PT.TOP;

    const font = (style = 'normal', size = 10.5) => { pdf.setFont('times', style); pdf.setFontSize(size); };
    const need = (h) => { if (y + h > PT.H - PT.BOTTOM) { pdf.addPage(); y = PT.TOP; } };
    const para = (text, { style = 'normal', size = 10.5, gap = 7, indent = 0, align = 'left' } = {}) => {
        font(style, size);
        const width = PT.R - PT.L - indent;
        for (const block of String(text || '').split(/\n{2,}/)) {
            const lines = pdf.splitTextToSize(block.replace(/\s*\n\s*/g, ' ').trim(), width);
            const lh = size * 1.28;
            for (const line of lines) {
                need(lh);
                pdf.text(line, align === 'center' ? PT.W / 2 : PT.L + indent, y, { align });
                y += lh;
            }
            y += gap;
        }
    };
    const heading = (text, size = 12, before = 4) => { need(size * 2 + before); y += before; font('bold', size); pdf.text(text, PT.L, y); y += size * 1.5; };
    const line = (label, value, opts = {}) => {
        // „LABEL: Wert" mit Umbruch des Werts unter dem Label
        font('bold', 10.5);
        const lw = pdf.getTextWidth(label) * 1.04 + 5;   // jsPDF misst Times bold etwas zu schmal — bei langen Labels klebte der Wert dran
        font('normal', 10.5);
        const lines = pdf.splitTextToSize(String(value || '—'), PT.R - PT.L - lw);
        need(13 * lines.length + 4);
        font('bold', 10.5); pdf.text(label, PT.L, y);
        font('normal', 10.5); pdf.text(lines, PT.L + lw, y);
        y += 13 * lines.length + (opts.gap ?? 6);
    };

    // ---------------- Policy
    font('bold', 15); pdf.text(fill(pol.title, vars), PT.W / 2, y, { align: 'center' }); y += 20;
    if (pol.subtitle) { font('bold', 12.5); pdf.text(fill(pol.subtitle, vars), PT.W / 2, y, { align: 'center' }); y += 16; }
    font('normal', 11); pdf.text(vars.church || '', PT.W / 2, y, { align: 'center' }); y += 22;
    for (const s of pol.sections || []) {
        if (s.heading) heading(fill(s.heading, vars), 12, 2);
        para(fill(s.text, vars));
    }

    // ---------------- Formular
    pdf.addPage(); y = PT.TOP;
    font('bold', 12.5); pdf.text(String(vars.church || '').toUpperCase(), PT.W / 2, y, { align: 'center' }); y += 14;
    font('bold', 11); pdf.text('AGREEMENT FOR FACILITY USE', PT.W / 2, y, { align: 'center' }); y += 26;
    const org = d.org || {};
    line('NAME OF ORGANIZATION:', org.Name || c.OrgName);
    line('NAME OF ORGANIZATION REPRESENTATIVE/LEADER:', [org.ContactName || c.ContactName, org.ContactTitle || c.ContactTitle].filter(Boolean).join(', '));
    line('FACILITY TO BE USED:', c.Facility);
    y += 4;
    const dates = (d.dates || []).slice().sort((a, b) => (a.Day + a.Start).localeCompare(b.Day + b.Start));
    const rehearsals = dates.filter(x => x.Kind !== 'performance');
    const performances = dates.filter(x => x.Kind === 'performance');
    const dateRow = (label, x) => {
        need(16);
        font('bold', 10.5); pdf.text(label, PT.L, y);
        const lw = pdf.getTextWidth(label + '  ');   // Breite in der fetten Schrift messen, sonst klebt das Datum am Label
        font('normal', 10.5);
        // Notiz eines Set-up-Termins: hinter dem Datum, wenn sie vor die TIME-Spalte passt, sonst in einer eigenen Zeile darunter
        const note = x.Kind === 'setup' && x.Note ? String(x.Note) : '';
        const fits = !note || pdf.getTextWidth(`${dayLong(x.Day)} (${note})`) < 300 - lw - 10;
        pdf.text(dayLong(x.Day) + (note && fits ? ` (${note})` : ''), PT.L + lw, y);
        font('bold', 10.5); pdf.text('TIME:', PT.L + 300, y);
        font('normal', 10.5); pdf.text(timeRange(x.Start, x.End) + '.', PT.L + 300 + pdf.getTextWidth('TIME: ') + 4, y);
        y += 15;
        if (note && !fits) { need(14); font('italic', 10); pdf.text(pdf.splitTextToSize(note, PT.R - PT.L - lw)[0], PT.L + lw, y - 2); y += 13; }
    };
    if (!rehearsals.length) line('REHEARSAL DATE(S):', '—');
    for (const x of rehearsals) dateRow(x.Kind === 'setup' ? 'SET-UP DATE:' : 'REHEARSAL DATE:', x);
    y += 4;
    if (!performances.length) line('PERFORMANCE DATE:', '—');
    for (const x of performances) dateRow('PERFORMANCE DATE:', x);
    y += 6;
    line('IS AN ADMISSION FEE CHARGED?', c.AdmissionFee == 1 ? `Yes${c.AdmissionAmount ? `  Amount: ${c.AdmissionAmount}` : ''}` : 'No');
    line('PURPOSE OF USE (Type of Activity):', c.Purpose);
    line('SPECIAL EQUIPMENT NEEDS:', c.Equipment);
    line('SPECIAL PERSONNEL NEEDED:', c.Personnel || 'N/A');

    // ---------------- Agreement
    const ag = pol.agreement || {};
    y += 10;
    heading(fill(ag.title, vars), 12.5, 6);
    para(fill(ag.intro, vars));
    // Gebührenzeilen
    const fees = d.fees || { lines: [], extra: [], total: 0 };
    const professional = (fees.category || 'professional') === 'professional';
    para(fill(professional || !ag.clause1Standard ? ag.clause1 : ag.clause1Standard, vars), { indent: 0 });
    para(fill(ag.feesIntro, vars), { gap: 3 });
    const sp = fees.special || null;
    if (sp) {
        // Special price: ein vereinbarter Preis statt der berechneten Zeilen (covered)
        para(String(sp.text || 'Special price for this event').replace(/[.\s]+$/, '') + '.', { gap: 1, indent: 18 });
        para(`Agreed price: ${money(sp.amount)}.`, { gap: 5, indent: 36 });
    }
    for (const l of fees.lines) {
        if (sp && l.covered) continue;
        if (!l.qty && !l.amount) continue;   // Zeilen ohne Menge fallen weg (z. B. keine Proben)
        para(l.label + '.', { gap: 1, indent: 18 });
        para(`${l.qtyLabel}:  ${qtyText(l.qty)}  at ${money(l.rate)} = ${money(l.amount)}.`, { gap: 5, indent: 36 });
    }
    for (const x of fees.extra || []) para(`${x.label}: ${money(x.amount)}.`, { gap: 5, indent: 36 });
    font('bold', 10.5); need(16); pdf.text(`${sp ? 'Total Fee' : 'Total Estimated Fee'}: ${money(fees.total)}.`, PT.L + 36, y); y += 18;
    for (const cl of ag.clauses || []) para(fill(cl, vars));
    if (ag.covidEnabled) {
        heading(fill(ag.covidTitle, vars), 11, 4);
        para(fill(ag.covidText, vars));
    }
    para(fill(ag.closing, vars));

    // Unterschriften
    // Vertreter der Gruppe: Unterschrift/Titel, Name in Druckbuchstaben/Datum. Darunter die Gegenzeichnung der Kirche.
    need(175);
    y += 18;
    pdf.setDrawColor(0); pdf.setLineWidth(0.8);
    const sigRow = (left, right) => {
        pdf.line(PT.L, y, PT.L + 260, y); pdf.line(PT.L + 300, y, PT.R, y);
        font('normal', 9.5); y += 12; pdf.text(left, PT.L, y); pdf.text(right, PT.L + 300, y);
    };
    sigRow('Signature', 'Title');
    y += 26; sigRow('Printed name', 'Date');
    y += 24; font('bold', 10.5); pdf.text(`Accepted for ${vars.church || 'the Church'}:`, PT.L, y);
    y += 30; sigRow([vars.director, vars.directorTitle].filter(Boolean).join(', ') || 'Signature', 'Date');

    // „Fees"-Absatz der Standardvorlage (nur Non-professional / Catholic), {minFee} = Pauschale je Aufführung
    // Bei einem Special price entfällt er: seine Mindestgebühr widerspräche dem vereinbarten Preis.
    if (!professional && ag.feesNote && !sp) {
        const perf = (fees.lines || []).find(l => l.key === 'performance');
        y += 16;
        if (ag.feesNoteTitle) heading(fill(ag.feesNoteTitle, vars), 12, 4);
        para(fill(ag.feesNote, { ...vars, minFee: money(perf ? perf.rate : 0) }));
    }

    // Fußzeile mit Seitenzahl
    const n = pdf.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
        pdf.setPage(i); font('normal', 8.5); pdf.setTextColor(120);
        pdf.text(`${vars.churchShort || ''} · Facility Use for Musical Events · ${org.Name || c.OrgName || ''} — ${c.Title || ''}`, PT.L, PT.H - 30);
        pdf.text(`Page ${i} of ${n}`, PT.R, PT.H - 30, { align: 'right' });
        pdf.setTextColor(0);
    }
    return pdf;
}
