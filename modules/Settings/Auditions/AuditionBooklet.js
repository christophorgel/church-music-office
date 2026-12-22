/**
 * /modules/Settings/Auditions/AuditionBooklet.js — Audition-Booklet als EIN PDF (seit 08.10.2026).
 *
 * Für einen Audition-Tag (AuditionRounds.js → „📘 Booklet"):
 *   1. Deckblatt mit Zeitplan (alle Zeiten mit Namen, Stimme, Telefon, E-Mail; Eingeladene ohne Zeit darunter)
 *   2. je Person in Zeit-Reihenfolge: Bewertungsbogen (Programm mit Notizzeilen + 🙂😐🙁 zum Ankreuzen) und ihr Lebenslauf
 *      (PDF direkt, Foto als Seite, Word/Text als Textseiten)
 *   3. die Noten des Programms (nur PDFs; Aufnahmen bleiben draußen), auch die nur fürs Booklet (secret, z. B. Vom-Blatt-Stück)
 * Gebaut im Browser mit pdf-lib; Daten aus api/auditions.php (round, cv, cv_text, round_file).
 */
import { loadPdfLib } from '/src/core/archive-completion/pdf-tools.js';
import { formatClock, formatDay } from '/src/core/parish-time.js';

const API = '/api/auditions.php';
const W = 612, H = 792, M = 54;   // US Letter, 0.75" Rand
const NAVY = [0.12, 0.23, 0.39], GREY = [0.39, 0.45, 0.55], LINE = [0.85, 0.87, 0.9];

// Slots sind Wanduhrzeit der Pfarrei ('YYYY-MM-DD HH:MM'), kein Zeitpunkt
const fmtTime = (s) => formatClock(String(s ?? '').slice(11, 16));
const fmtDay = (d) => formatDay(String(d ?? '').slice(0, 10), 'full');
const fullName = (p) => `${p.FirstName || ''} ${p.LastName || ''}`.trim() || 'Unnamed';
// Standardschriften von pdf-lib können nur WinAnsi — alles andere ersetzen
const clean = (s) => String(s ?? '').replace(/[‐-–]/g, '-').replace(/—/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/…/g, '...').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF€]/g, '');

/**
 * Booklet bauen und herunterladen. opts = { cvs, sheets, music, unbooked } (alle true = alles).
 * onProgress(text) für die Anzeige im Knopf.
 */
export async function buildAuditionBooklet(roundId, opts = {}, onProgress = () => {}) {
    const o = { cvs: true, sheets: true, music: true, unbooked: false, ...opts };
    onProgress('Loading…');
    await loadPdfLib();
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const res = await fetch(`${API}?action=round&id=${roundId}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const { round: r, people } = data;

    const doc = await PDFDocument.create();
    doc.setTitle(clean(`${r.Title} - ${fmtDay(r.AuditionDate)}`));
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const col = (c) => rgb(c[0], c[1], c[2]);

    // ---- kleine Zeichenhilfen (y von oben gerechnet) ----
    let page, y;
    const newPage = () => { page = doc.addPage([W, H]); y = M; return page; };
    const text = (t, x, size = 10, f = font, color = [0.1, 0.1, 0.12]) => page.drawText(clean(t), { x, y: H - y - size, size, font: f, color: col(color) });
    const wrap = (t, size, f, width) => {
        const out = [];
        for (const para of clean(t).split(/\n/)) {
            let line = '';
            for (const w of para.split(/\s+/)) {
                const test = line ? `${line} ${w}` : w;
                if (f.widthOfTextAtSize(test, size) > width && line) { out.push(line); line = w; } else line = test;
            }
            out.push(line);
        }
        return out;
    };
    const para = (t, size = 10, f = font, color, x = M, width = W - 2 * M) => {
        for (const ln of wrap(t, size, f, width)) {
            if (y + size > H - M) newPage();
            text(ln, x, size, f, color); y += size * 1.35;
        }
    };
    const hr = (yy = y, c = LINE) => page.drawLine({ start: { x: M, y: H - yy }, end: { x: W - M, y: H - yy }, thickness: 0.7, color: col(c) });
    const fit = (t, size, f, width) => { let s = clean(t); while (s && f.widthOfTextAtSize(s, size) > width) s = s.slice(0, -1); return s; };

    /** Drei Gesichter (gut/neutral/schlecht) nebeneinander, Mitte des ersten bei (cx, cyTop von oben). */
    const smileys = (cx, cyTop) => {
        const faces = [
            { fill: [0.86, 0.97, 0.89], line: [0.09, 0.64, 0.29], mouth: 'M -4 2.5 Q 0 6.5 4 2.5' },   // gut, grün
            { fill: [1.0, 0.97, 0.8], line: [0.85, 0.65, 0.05], mouth: 'M -4 4 L 4 4' },               // neutral, gelb
            { fill: [1.0, 0.89, 0.89], line: [0.86, 0.15, 0.15], mouth: 'M -4 6 Q 0 2 4 6' },          // schlecht, rot
        ];
        faces.forEach((f, k) => {
            const x = cx + k * 26, yy = H - cyTop;
            page.drawCircle({ x, y: yy, size: 9, color: col(f.fill), borderColor: col(f.line), borderWidth: 1 });
            page.drawCircle({ x: x - 3, y: yy + 2.5, size: 1, color: col(f.line) });
            page.drawCircle({ x: x + 3, y: yy + 2.5, size: 1, color: col(f.line) });
            page.drawSvgPath(f.mouth, { x, y: yy, borderColor: col(f.line), borderWidth: 1 });
        });
    };

    const slots = r.Slots || [];
    const byTime = new Map(people.filter(p => p.AuditionAt).map(p => [p.AuditionAt, p]));
    const booked = people.filter(p => p.AuditionAt).sort((a, b) => String(a.AuditionAt).localeCompare(String(b.AuditionAt)));
    const open = people.filter(p => !p.AuditionAt);

    // ---- 1. Deckblatt + Zeitplan ----
    newPage();
    text('AUDITIONS', M, 9, bold, GREY); y += 16;
    text(r.Title, M, 22, bold, NAVY); y += 30;
    text(fmtDay(r.AuditionDate), M, 12, font); y += 17;
    if (r.Location) { para(r.Location, 10, font, GREY); }
    y += 14;
    // Tabelle
    const cols = [{ k: 'Time', w: 56 }, { k: 'Name', w: 128 }, { k: 'Voice', w: 76 }, { k: 'Phone', w: 82 }, { k: 'Email', w: W - 2 * M - 342 }];
    const row = (vals, f = font, size = 9.5, color) => {
        let x = M;
        vals.forEach((v, i) => { text(fit(v, size, f, cols[i].w - 6), x, size, f, color); x += cols[i].w; });
        y += 20; hr(y - 6);
    };
    row(cols.map(c => c.k), bold, 9, GREY);
    for (const s of slots) {
        const p = byTime.get(s);
        row(p ? [fmtTime(s), fullName(p), p.VoicePart || '', p.Phone || '', p.Email || ''] : [fmtTime(s), '- free -', '', '', ''], p ? font : font, 9.5, p ? undefined : GREY);
    }
    if (open.length) {
        y += 14;
        text(`Invited, no time chosen yet (${open.length})`, M, 10, bold, NAVY); y += 18;
        for (const p of open) row(['', fullName(p), p.VoicePart || '', p.Phone || '', p.Email || '']);
    }
    // Programm kurz
    if ((r.Program || []).length) {
        y += 14;
        if (y > H - M - 120) newPage();
        text('Program', M, 10, bold, NAVY); y += 18;
        r.Program.forEach((it, i) => para(`${i + 1}. ${it.title}${it.workTitle && it.workTitle !== it.title ? `: ${it.workTitle}` : ''}${it.composer ? ` (${it.composer})` : ''}${it.note ? ` - ${it.note}` : ''}`, 9.5));
    }

    // ---- 2. je Person: Bewertungsbogen + Lebenslauf ----
    const list = o.unbooked ? [...booked, ...open] : booked;
    for (const [i, p] of list.entries()) {
        onProgress(`Person ${i + 1} of ${list.length}…`);
        if (o.sheets) {
            newPage();
            text(p.AuditionAt ? fmtTime(p.AuditionAt) : 'No time yet', M, 11, bold, GREY); y += 18;
            text(fullName(p), M, 22, bold, NAVY); y += 28;
            para([p.VoicePart, p.Phone, p.Email].filter(Boolean).join('   |   '), 10, font, GREY);
            y += 10; hr(); y += 16;
            for (const [n, it] of (r.Program || []).entries()) {
                if (y > H - M - 80) newPage();
                const piece = it.workTitle && it.workTitle !== it.title ? `${it.title}: ${it.workTitle}` : it.title;
                text(`${n + 1}. ${piece}${it.composer ? ` - ${it.composer}` : ''}`, M, 11, bold);
                // Bewertung rechts: 🙂 grün · 😐 gelb · 🙁 rot zum Ankreuzen (Nutzerwunsch statt 1–5)
                smileys(W - M - 3 * 26 + 4, y + 7);
                y += 20;
                if (it.note) { text(it.note, M + 14, 8.5, font, GREY); y += 13; }
                for (let l = 0; l < 2; l++) { y += 16; hr(y, LINE); }
                y += 14;
            }
            if (y > H - M - 120) newPage();
            text('Overall', M, 11, bold); smileys(W - M - 3 * 26 + 4, y + 7); y += 6;
            for (let l = 0; l < 4; l++) { y += 18; hr(y, LINE); }
        }
        if (!o.cvs || !Number(p.HasCv)) continue;
        try {
            const mime = String(p.CvMime || '');
            if (/pdf/.test(mime)) {
                const bytes = await (await fetch(`${API}?action=cv&id=${p.id}`, { credentials: 'same-origin' })).arrayBuffer();
                const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
                (await doc.copyPages(src, src.getPageIndices())).forEach(pg => doc.addPage(pg));
            } else if (/image\/(jpeg|png)/.test(mime)) {
                const bytes = await (await fetch(`${API}?action=cv&id=${p.id}`, { credentials: 'same-origin' })).arrayBuffer();
                const img = /png/.test(mime) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
                const s = Math.min((W - 2 * M) / img.width, (H - 2 * M) / img.height);
                newPage().drawImage(img, { x: (W - img.width * s) / 2, y: H - M - img.height * s, width: img.width * s, height: img.height * s });
            } else {
                const t = await (await fetch(`${API}?action=cv_text&id=${p.id}`, { credentials: 'same-origin' })).json();
                newPage();
                text(`CV - ${fullName(p)}`, M, 13, bold, NAVY); y += 22;
                para(t.text || '(The CV could not be read.)', 9.5);
            }
        } catch (e) {
            newPage(); text(`CV of ${fullName(p)} could not be added (${e.message}).`, M, 10, font, GREY);
        }
    }

    // ---- 3. Noten ----
    if (o.music) {
        const files = (r.Program || []).flatMap((it, n) => (it.files || []).map(f => ({ ...f, piece: `${n + 1}. ${it.title}${it.workTitle && it.workTitle !== it.title ? `: ${it.workTitle}` : ''}` })))
            .filter(f => !/record|audio|video/i.test(f.label));
        if (files.length) {
            newPage();
            text('Audition music', M, 22, bold, NAVY); y += 32;
            for (const f of files) para(`${f.piece} - ${f.label}`, 11);
            for (const [k, f] of files.entries()) {
                onProgress(`Music ${k + 1} of ${files.length}…`);
                try {
                    const resp = await fetch(`${API}?action=round_file&roundId=${r.id}&fileId=${f.id}`, { credentials: 'same-origin' });
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    const src = await PDFDocument.load(await resp.arrayBuffer(), { ignoreEncryption: true });
                    (await doc.copyPages(src, src.getPageIndices())).forEach(pg => doc.addPage(pg));
                } catch (e) { newPage(); text(`${f.piece} (${f.label}) could not be added (${e.message}).`, M, 10, font, GREY); }
            }
        }
    }

    // Seitenzahlen
    const pages = doc.getPages();
    pages.forEach((pg, i) => pg.drawText(`${i + 1} / ${pages.length}`, { x: pg.getWidth() - M - 30, y: 24, size: 8, font, color: col(GREY) }));

    onProgress('Saving…');
    const bytes = await doc.save();
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Auditions ${r.AuditionDate}.pdf`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return { pages: pages.length, people: list.length };
}
