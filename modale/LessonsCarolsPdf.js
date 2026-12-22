/**
 * /modale/LessonsCarolsPdf.js — „Lessons & Notes" für Lessons and Carols (Diensttyp 45, 13.11.2026).
 * Ein PDF im Stil des Worship Aid (blaues Band, graublaue Balken): der Ablauf mit jeder Lesung (Textstelle +
 * voller Text), dem Stück danach (Titel, Komponist) und den Erklärungstexten zu Prelude, Stücken, Vesper
 * Responsory und Postlude. Kommt bei „Download All" als Nr. 2 hinter das Übersichtsblatt.
 */
import { formatDay } from '/src/core/parish-time.js';

async function loadJsPDF() {
    if (!window.jspdf) await import('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    return window.jspdf.jsPDF;
}

const BLUE = [61, 82, 143], BAR = [182, 189, 208], INK = [20, 20, 20], GREY = [110, 118, 140], TINT = [238, 240, 246];
const PAGE_W = 612, PAGE_H = 792, L = 40, R = 572, BOTTOM = 740;
const ORD = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth'];

// Standardschrift = Latin-1: typografische Zeichen ersetzen, Rest außerhalb Latin-1 weg
const plain = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'")
    .replace(/ /g, ' ').replace(/…/g, '...').replace(/[^\x00-\xFF]/g, '');
const f = (w) => (w && w.fields) ? w.fields : (w || {});
const get = (rec, k) => rec?.fields?.[k] ?? rec?.[k] ?? '';

export async function generateLessonsCarolsPdf(record, { worksData = [], composerData = [], selected = {} } = {}) {
    const jsPDF = await loadJsPDF();
    const pdf = new jsPDF('p', 'pt', 'letter');
    const work = (id) => (worksData || []).find(w => String(f(w).WorksID ?? w.id ?? f(w).id) === String(id));
    const composerOf = (w) => {
        const c = (composerData || []).find(x => String(f(x).ComposerID ?? x.id) === String(f(w).ComposerID));
        if (!c) return '';
        const n = `${f(c).FirstName || ''} ${f(c).LastName || ''}`.trim();
        const b = f(c).BirthYear, d = f(c).DeathYear;
        return n + (b && d ? ` (${b}-${d})` : b ? ` (b. ${b})` : '');
    };
    const pieceOf = (key, dbKey) => {
        const id = selected[key] ?? get(record, dbKey);
        if (!id || Number(id) <= 0) return null;
        const w = work(id);
        return w ? { title: String(f(w).Title || '').replace(/^\d+\.\s*/, ''), composer: composerOf(w) } : null;
    };

    let y = 0;
    const header = () => {
        pdf.setFillColor(...BLUE);
        pdf.rect(L, 30, 190, 46, 'F'); pdf.rect(L + 194, 30, R - L - 194, 46, 'F');
        pdf.setTextColor(255, 255, 255); pdf.setFont('times', 'bold');
        pdf.setFontSize(19); pdf.text('LESSONS & NOTES', L + 12, 60);
        pdf.setFontSize(12.5);
        const day = get(record, 'Datum');
        pdf.text(plain(`${day ? formatDay(day, { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase() : ''} | ${String(get(record, 'Feast') || 'LESSONS AND CAROLS').toUpperCase()}`),
            (L + 194 + R) / 2, 57, { align: 'center' });
        y = 100;
    };
    const ensure = (h) => { if (y + h > BOTTOM) { pdf.addPage(); header(); } };
    const bar = (t) => {
        ensure(40);
        y += 8;
        pdf.setFillColor(...BAR); pdf.rect(L, y - 7, 18, 6, 'F');
        pdf.setFont('times', 'normal'); pdf.setFontSize(11.5); pdf.setTextColor(...BLUE);
        const txt = plain(t).split('').join(' ');
        pdf.text(txt, L + 26, y);
        const w = pdf.getTextWidth(txt);
        pdf.rect(L + 34 + w, y - 7, R - (L + 34 + w), 6, 'F');
        y += 18;
    };
    const para = (t, { size = 10, color = INK, indent = 0, italic = false, gap = 5 } = {}) => {
        pdf.setFont('times', italic ? 'italic' : 'normal'); pdf.setFontSize(size); pdf.setTextColor(...color);
        for (const p of plain(t).split(/\n\s*\n/).map(s => s.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean)) {
            for (const line of pdf.splitTextToSize(p, R - L - indent)) { ensure(size + 3); pdf.text(line, L + indent, y); y += size + 3; }
            y += gap;
        }
    };
    const piece = (label, p, note) => {
        if (!p && !String(note || '').trim()) return;
        ensure(34);
        pdf.setFont('times', 'bold'); pdf.setFontSize(11); pdf.setTextColor(...BLUE);
        pdf.text(plain(label), L, y);
        if (p) {
            pdf.setTextColor(...INK); pdf.text(plain(p.title), L + 130, y, { maxWidth: R - L - 300 });
            pdf.setFont('times', 'italic'); pdf.text(plain(p.composer), R, y, { align: 'right' });
        }
        y += 16;
        if (String(note || '').trim()) {
            const lines = plain(note).split(/\n\s*\n/).flatMap(s => pdf.setFontSize(9.5) && pdf.splitTextToSize(s.replace(/\s*\n\s*/g, ' ').trim(), R - L - 150).concat(['']));
            let i = 0;
            while (i < lines.length) {
                const room = Math.max(1, Math.floor((BOTTOM - y - 10) / 12.5));
                const chunk = lines.slice(i, i + room);
                const h = chunk.length * 12.5 + 8;
                if (y + 30 > BOTTOM) { pdf.addPage(); header(); continue; }
                pdf.setFillColor(...TINT); pdf.rect(L + 130, y - 4, R - L - 130, h, 'F');
                pdf.setFillColor(...BAR); pdf.rect(L + 130, y - 4, 2.5, h, 'F');
                pdf.setFont('times', 'normal'); pdf.setFontSize(9.5); pdf.setTextColor(...INK);
                chunk.forEach((ln, k) => pdf.text(ln, L + 140, y + 7 + k * 12.5));
                y += h + 6; i += chunk.length;
                if (i < lines.length) { pdf.addPage(); header(); }
            }
        }
        y += 4;
    };

    header();
    bar('OPENING');
    piece('Organ Prelude', pieceOf('Prelude', 'Prelude'), get(record, 'PreludeNote'));
    piece('Introit', pieceOf('Introit', 'Introit'), '');
    piece('Processional Hymn', pieceOf('ProcessionalHymn', 'ProcessionalHymn1'), '');
    for (let n = 1; n <= 9; n++) {
        const ref = String(get(record, `Lesson${n}Ref`) || '').trim(), text = String(get(record, `Lesson${n}Text`) || '').trim();
        const p = pieceOf(`Lesson${n}Music`, `Lesson${n}Music`), note = get(record, `Lesson${n}MusicNote`);
        if (!ref && !text && !p) continue;
        bar(`THE ${ORD[n - 1].toUpperCase()} LESSON${ref ? ` - ${ref.toUpperCase()}` : ''}`);
        if (text) para(text, { size: 10 }); else para('(no text entered yet)', { italic: true, color: GREY });
        piece(`After Lesson ${n}`, p, note);
    }
    bar('CLOSING');
    piece('Vesper Responsory', pieceOf('VesperResponsory', 'VesperResponsory'), get(record, 'VesperResponsoryNote'));
    piece('Closing Hymn', pieceOf('HymnClose', 'Closing'), '');
    piece('Organ Postlude', pieceOf('Postlude', 'Postlude'), get(record, 'PostludeNote'));

    const pages = pdf.getNumberOfPages();
    for (let i = 1; i <= pages; i++) { pdf.setPage(i); pdf.setFont('times', 'normal'); pdf.setFontSize(9); pdf.setTextColor(...GREY); pdf.text(String(i), PAGE_W / 2, 770, { align: 'center' }); }
    return pdf.output('blob');
}
