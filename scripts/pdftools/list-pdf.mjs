// scripts/pdftools/list-pdf.mjs — schlichte Listen-PDF (Letter) aus JSON auf stdin (23.10.2026).
// Eingabe: { out, title, subtitle, items:[{ title, composer, time }], footer }  → stdout {"ok":true} oder {"ok":false,"error":…}
// Genutzt von api/rehearsal-folders-lib.php (Reihenfolge der Stücke für die Klaviermappe).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { writeFileSync } from 'fs';

const read = async () => { let s = ''; for await (const c of process.stdin) s += c; return JSON.parse(s); };
// Standard-Schriften können nur WinAnsi — typografische Zeichen ersetzen, Rest entfernen
const clean = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/…/g, '...').normalize('NFC').replace(/[^\x20-\x7E -ÿ]/g, '');

try {
    const inp = await read();
    const doc = await PDFDocument.create();
    const reg = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const W = 612, H = 792, M = 54;
    let page = doc.addPage([W, H]);
    let y = H - M;
    const text = (t, x, size, font, color = rgb(0, 0, 0)) => page.drawText(clean(t), { x, y, size, font, color });
    const fit = (t, font, size, max) => { let s = clean(t); while (s && font.widthOfTextAtSize(s, size) > max) s = s.slice(0, -2); return s; };

    text(inp.title || 'Rehearsal', M, 20, bold); y -= 24;
    if (inp.subtitle) { text(inp.subtitle, M, 12, reg, rgb(0.3, 0.3, 0.3)); y -= 30; } else y -= 10;
    page.drawLine({ start: { x: M, y: y + 12 }, end: { x: W - M, y: y + 12 }, thickness: 0.8, color: rgb(0.7, 0.7, 0.7) });
    y -= 10;

    (inp.items || []).forEach((it, i) => {
        if (y < M + 40) { page = doc.addPage([W, H]); y = H - M; }
        text(`${i + 1}.`, M, 14, bold);
        text(fit(it.title, bold, 14, W - 2 * M - 120), M + 28, 14, bold);
        if (it.time) text(it.time, W - M - reg.widthOfTextAtSize(clean(it.time), 11), 11, reg, rgb(0.35, 0.35, 0.35));
        y -= 17;
        if (it.composer) { text(fit(it.composer, reg, 11, W - 2 * M - 28), M + 28, 11, reg, rgb(0.35, 0.35, 0.35)); y -= 15; }
        y -= 12;
    });
    if (!(inp.items || []).length) { text('No pieces are planned for this rehearsal yet.', M, 12, reg); y -= 20; }
    if (inp.footer) page.drawText(clean(inp.footer), { x: M, y: M - 20, size: 8, font: reg, color: rgb(0.5, 0.5, 0.5) });

    writeFileSync(inp.out, await doc.save());
    process.stdout.write(JSON.stringify({ ok: true }));
} catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message || e) }));
}
