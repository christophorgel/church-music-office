/**
 * /modules/Settings/Scholars/ScholarDocument.js — PDFs des Scholars-Programms (jsPDF, Letter, Schrift times).
 *  - buildProgramPdf: „Choral Scholars Program" wie das Dokument der Gemeinde (Briefkopf: Kirche, Adresse, Telefon;
 *    INTRODUCTION, EXPECTATIONS mit nummerierten Unterpunkten und a./b./c.-Listen), optional der Anhang
 *    „Guidelines and Procedures" und ein Unterschriftenblock (Scholar, Eltern, Datum). Text aus Scholars → Settings.
 *    Briefkopf mit dem Gemeindelogo aus dem App-Kopf (.brand-logo-img, wie Budget/CheckRequest.js); ohne Logo zentriert.
 *  - buildApplicationPdf: „Application for Choral Scholars Program" — leer (Linien) oder mit den Daten eines Scholars.
 * Platzhalter werden vom Aufrufer gefüllt (fill aus Scholars.js, Werte von api/scholars.php).
 */
import { ensureJsPDF } from '/modules/Budget/budget-shared.js';
import { parishNow } from '/src/core/parish-time.js';

const PT = { W: 612, H: 792, L: 66, R: 546, TOP: 56, BOTTOM: 60 };
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

let logoCache; // { url, type } | null — einmal je Sitzung laden
/** Gemeindelogo als Data-URL (Quelle: <img class="brand-logo-img"> im App-Kopf). null wenn nicht ladbar. */
async function loadLogo() {
    if (logoCache !== undefined) return logoCache;
    logoCache = null;
    const src = document.querySelector('.brand-logo-img')?.getAttribute('src');
    if (!src) return null;
    try {
        const blob = await (await fetch(src, { credentials: 'same-origin' })).blob();
        const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
        logoCache = { url, type: blob.type.includes('png') ? 'PNG' : 'JPEG' };
    } catch { /* kein Logo → Briefkopf nur mit Text */ }
    return logoCache;
}

function cleanName(s) { return String(s || '').replace(/[^\w\- ]+/g, '').trim(); }
export function programFileName(church, season) { return `${cleanName(church.churchShort || 'Parish')} Choral Scholars Program ${String(season || '').replace('-', '-')}.pdf`.replace(/\s+/g, ' '); }
export function applicationFileName(scholar) { return scholar ? `Choral Scholars Application - ${cleanName(scholar.Name)}.pdf` : 'Choral Scholars Application Form.pdf'; }

/** Gemeinsame Zeichenhilfen für ein jsPDF-Dokument. */
function painter(pdf) {
    let y = PT.TOP;
    const font = (style = 'normal', size = 10.5) => { pdf.setFont('times', style); pdf.setFontSize(size); };
    const need = (h) => { if (y + h > PT.H - PT.BOTTOM) { pdf.addPage(); y = PT.TOP; } };
    const para = (text, { style = 'normal', size = 10.5, gap = 7, indent = 0, hang = 0, align = 'left' } = {}) => {
        font(style, size);
        const width = PT.R - PT.L - indent;
        for (const block of String(text || '').split(/\n{2,}/)) {
            const lines = pdf.splitTextToSize(block.replace(/\s*\n\s*/g, ' ').trim(), width);
            const lh = size * 1.3;
            lines.forEach((line, i) => {
                need(lh);
                pdf.text(line, align === 'center' ? PT.W / 2 : PT.L + indent + (i ? hang : 0), y, { align });
                y += lh;
            });
            y += gap;
        }
    };
    /** „a.  Text" mit hängendem Einzug */
    const item = (marker, text, { indent = 24, size = 10.5, gap = 3 } = {}) => {
        font('normal', size);
        const mw = 18;
        const lines = pdf.splitTextToSize(String(text || '').trim(), PT.R - PT.L - indent - mw);
        const lh = size * 1.3;
        need(lh);
        pdf.text(marker, PT.L + indent, y);
        lines.forEach((line) => { need(lh); pdf.text(line, PT.L + indent + mw, y); y += lh; });
        y += gap;
    };
    const heading = (text, { size = 11.5, before = 6, after = 4, upper = false, indent = 0 } = {}) => {
        need(size * 2 + before);
        y += before; font('bold', size); pdf.text(upper ? String(text).toUpperCase() : String(text), PT.L + indent, y); y += size * 1.1 + after;
    };
    /** Briefkopf: Logo links, Kirche/Adresse/Telefon daneben; ohne Logo zentriert. Darunter eine Linie. */
    const header = (church, logo) => {
        const phone = church.phone && !String(church.address || '').includes(church.phone) ? church.phone : '';
        const sub = [church.address, phone].filter(Boolean).join('  ·  ');
        if (logo) {
            const size = 48, top = y - 10;
            let w = size, h = size;
            try { const pr = pdf.getImageProperties(logo.url); if (pr.width && pr.height) { if (pr.width >= pr.height) h = size * pr.height / pr.width; else w = size * pr.width / pr.height; } } catch { /* Standardmaße */ }
            try { pdf.addImage(logo.url, logo.type, PT.L, top + (size - h) / 2, w, h); } catch { /* Bild defekt → nur Text */ }
            const tx = PT.L + size + 14;
            const ty = top + size / 2 + (sub ? -1 : 5);
            font('bold', 15); pdf.text(church.church || '', tx, ty);
            if (sub) { font('normal', 9.5); pdf.setTextColor(80); pdf.text(sub, tx, ty + 14); pdf.setTextColor(0); }
            y = top + size + 10;
        } else {
            font('bold', 15); pdf.text(church.church || '', PT.W / 2, y, { align: 'center' }); y += 16;
            font('normal', 9.5); pdf.setTextColor(80);
            if (sub) { pdf.text(sub, PT.W / 2, y, { align: 'center' }); y += 12; }
            pdf.setTextColor(0);
        }
        pdf.setDrawColor(120); pdf.setLineWidth(0.6); pdf.line(PT.L, y + 2, PT.R, y + 2); y += 18;
    };
    const footer = (text) => {
        const n = pdf.getNumberOfPages();
        for (let i = 1; i <= n; i++) {
            pdf.setPage(i); font('normal', 8.5); pdf.setTextColor(120);
            pdf.text(text, PT.L, PT.H - 30);
            pdf.text(`Page ${i} of ${n}`, PT.R, PT.H - 30, { align: 'right' });
            pdf.setTextColor(0);
        }
    };
    return { font, need, para, item, heading, header, footer, get y() { return y; }, set y(v) { y = v; } };
}

/** Abschnitte rendern: Hauptüberschriften groß, sub=true nummeriert; „- "-Zeilen werden a., b., c. … */
function renderSections(p, sections, fill, startNo = 1) {
    let no = startNo;
    for (const s of sections || []) {
        const text = fill(s.text || '');
        if (s.sub) {
            if (s.heading) p.heading(`${no}.  ${fill(s.heading)}`, { size: 11, before: 4, after: 3, indent: 6 });
            no++;
            renderBody(p, text, 24);
        } else {
            if (s.heading) p.heading(fill(s.heading), { size: 11.5, before: 8, after: 5, upper: true });
            renderBody(p, text, 0);
        }
    }
    return no;
}

function renderBody(p, text, indent) {
    const lines = String(text || '').split('\n');
    let buf = []; let letter = 0;
    const flush = () => { if (buf.length) { p.para(buf.join('\n'), { indent }); buf = []; } };
    for (const raw of lines) {
        const m = /^\s*[-•*]\s+(.*)$/.exec(raw);
        if (m) { flush(); p.item(`${LETTERS[letter % 26]}.`, m[1], { indent: indent || 24 }); letter++; }
        else { if (raw.trim() === '' && buf.length) { buf.push(''); } else if (raw.trim() !== '') buf.push(raw); }
    }
    flush();
    if (letter) p.y += 3;
}

/**
 * Programmbeschreibung.
 * @param {object} d { program, church, fill(text), season, scholar? }
 */
export async function buildProgramPdf(d) {
    const jsPDF = await ensureJsPDF();
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
    const p = painter(pdf);
    const prog = d.program;
    p.header(d.church, await loadLogo());
    p.font('bold', 13.5); pdf.text(String(d.fill(prog.title || 'Choral Scholars Program')).toUpperCase(), PT.W / 2, p.y, { align: 'center' }); p.y += 8;
    p.font('normal', 10); pdf.setTextColor(90); p.y += 10; pdf.text(`Season ${String(d.season || '').replace('-', '/')}`, PT.W / 2, p.y, { align: 'center' }); pdf.setTextColor(0); p.y += 12;
    renderSections(p, prog.sections, d.fill);
    if (prog.guidelinesEnabled && (prog.guidelines || []).length) {
        pdf.addPage(); p.y = PT.TOP;
        p.heading(d.fill(prog.guidelinesTitle || 'Guidelines and Procedures'), { size: 12, before: 0, after: 6, upper: true });
        renderSections(p, prog.guidelines, d.fill);
    }
    if (prog.signatureEnabled) {
        p.need(150);
        p.y += 16;
        pdf.setDrawColor(160); pdf.setLineWidth(0.5); pdf.line(PT.L, p.y, PT.R, p.y); p.y += 16;
        p.heading('Acknowledgement', { size: 11, before: 0, after: 4, upper: true });
        p.para(d.fill(prog.signatureText || ''), { gap: 4 });
        const s = d.scholar;
        if (s) { p.font('normal', 10.5); p.need(16); pdf.text(`Scholar: ${s.Name || ''}${s.VoiceLabel ? ` (${s.VoiceLabel})` : ''}`, PT.L, p.y); p.y += 16; }
        p.y += 22;
        pdf.setDrawColor(0); pdf.setLineWidth(0.8);
        const sig = (label, x, w) => { pdf.line(x, p.y, x + w, p.y); p.font('normal', 9); pdf.text(label, x, p.y + 12); };
        p.need(70);
        sig('Scholar', PT.L, 220); sig('Date', PT.L + 250, 110);
        p.y += 40;
        sig('Parent or guardian', PT.L, 220); sig('Date', PT.L + 250, 110);
        p.y += 20;
    }
    p.footer(`${d.church.churchShort || ''} · Choral Scholars Program · ${String(d.season || '').replace('-', '/')}`);
    return pdf;
}

/**
 * Bewerbungsformular — leer oder vorausgefüllt.
 * @param {object} d { church, season, scholar|null, voiceLabel? }
 */
export async function buildApplicationPdf(d) {
    const jsPDF = await ensureJsPDF();
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
    const p = painter(pdf);
    const s = d.scholar || null;
    p.header(d.church, await loadLogo());
    p.font('bold', 13.5); pdf.text('APPLICATION FOR CHORAL SCHOLARS PROGRAM', PT.W / 2, p.y, { align: 'center' }); p.y += 8;
    p.font('normal', 10); pdf.setTextColor(90); p.y += 10; pdf.text(`Season ${String(d.season || '').replace('-', '/')}`, PT.W / 2, p.y, { align: 'center' }); pdf.setTextColor(0); p.y += 20;

    const W = PT.R - PT.L;
    /** Eine Zeile mit mehreren Feldern: [{label, value, w (Anteil)}] */
    const row = (fields) => {
        p.need(36);
        let x = PT.L;
        const gap = 14;
        const totalGap = gap * (fields.length - 1);
        for (const f of fields) {
            const w = (W - totalGap) * f.w;
            p.font('normal', 10.5);
            const v = String(f.value ?? '').trim();
            if (v) pdf.text(pdf.splitTextToSize(v, w - 2)[0] || '', x + 2, p.y + 12);
            pdf.setDrawColor(90); pdf.setLineWidth(0.6); pdf.line(x, p.y + 16, x + w, p.y + 16);
            p.font('normal', 7.5); pdf.setTextColor(100); pdf.text(f.label, x, p.y + 26); pdf.setTextColor(0);
            x += w + gap;
        }
        p.y += 36;
    };
    /** Mehrzeiliges Feld: Beschriftung, dann n Linien (Text darauf verteilt) */
    const area = (label, value, lines = 2) => {
        p.need(14 + lines * 18);
        p.font('bold', 10); pdf.text(label, PT.L, p.y); p.y += 4;
        p.font('normal', 10.5);
        const txt = String(value ?? '').trim();
        const wrapped = txt ? pdf.splitTextToSize(txt, W - 4) : [];
        const n = Math.max(lines, wrapped.length);
        for (let i = 0; i < n; i++) {
            p.need(18);
            if (wrapped[i]) pdf.text(wrapped[i], PT.L + 2, p.y + 12);
            pdf.setDrawColor(90); pdf.setLineWidth(0.6); pdf.line(PT.L, p.y + 15, PT.R, p.y + 15);
            p.y += 18;
        }
        p.y += 8;
    };
    const fmtDay = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${+m[2]}/${+m[3]}/${m[1]}` : ''; };
    const age = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); if (!m || +m[1] < 1920) return ''; const t = parishNow(); let a = t.year - +m[1]; if (t.month < +m[2] || (t.month === +m[2] && t.date < +m[3])) a--; return String(a); };

    row([{ label: 'Name', value: s?.Name, w: 0.5 }, { label: 'Age', value: s ? age(s.Birthday) : '', w: 0.15 }, { label: 'Birthday', value: s ? fmtDay(s.Birthday) : '', w: 0.35 }]);
    row([{ label: 'Address', value: s?.Address, w: 0.46 }, { label: 'City', value: s?.City, w: 0.26 }, { label: 'State', value: s?.State, w: 0.1 }, { label: 'Zip code', value: s?.Zip, w: 0.18 }]);
    row([{ label: 'Email', value: s?.Email, w: 0.55 }, { label: 'Phone', value: s?.Phone, w: 0.45 }]);
    row([{ label: 'School attending', value: s?.School, w: 0.5 }, { label: 'Grade', value: s?.Grade, w: 0.15 }, { label: 'Voice part', value: d.voiceLabel || '', w: 0.35 }]);
    row([{ label: 'Parents’ names', value: s?.ParentNames, w: 1 }]);
    row([{ label: 'Parents’ emails', value: s?.ParentEmails, w: 0.55 }, { label: 'Parents’ phones', value: s?.ParentPhones, w: 0.45 }]);
    row([{ label: 'Choir director at school (name, email)', value: s ? [s.ChoralTeacher, s.ChoralTeacherEmail].filter(Boolean).join(', ') : '', w: 1 }]);
    area('High School musical experience', s?.ExperienceHS, 2);
    area('Musical experience prior to high school', s?.ExperiencePrior, 2);
    area('Voice or instrument study (teacher, years)', s?.Study, 2);
    area('Comments', s?.Comments, 3);
    p.need(60);
    p.y += 6;
    pdf.setDrawColor(0); pdf.setLineWidth(0.8);
    pdf.line(PT.L, p.y + 14, PT.L + 220, p.y + 14); pdf.line(PT.L + 250, p.y + 14, PT.L + 360, p.y + 14);
    p.font('normal', 9); pdf.text('Signature of applicant', PT.L, p.y + 26); pdf.text('Date', PT.L + 250, p.y + 26);
    p.y += 40;
    p.font('normal', 9); pdf.setTextColor(90);
    p.para(`Please return this form to ${d.church.director || 'the Director of Music Ministries'}${d.church.directorEmail ? ` (${d.church.directorEmail})` : ''}${d.church.directorPhone ? `, ${d.church.directorPhone}` : ''}, in person, by email or by mail. You will then be contacted to arrange an audition.`, { size: 9, gap: 0 });
    pdf.setTextColor(0);
    p.footer(`${d.church.churchShort || ''} · Choral Scholars Program · Application`);
    return pdf;
}

export function pdfBase64(pdf) {
    const bin = pdf.output('arraybuffer');
    let s = ''; const bytes = new Uint8Array(bin);
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
