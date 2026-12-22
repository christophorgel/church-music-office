#!/usr/bin/env node
/**
 * scripts/pdftools/parts-sheets.mjs — Deckblatt einer Musiker-Mappe und Stimmen-Übersicht (16.11.2026,
 * api/ensemble-parts-lib.php).
 *
 * Aufruf: node parts-sheets.mjs --stdin  mit JSON
 *   { kind: "cover", out, church, title, when, person, instrument, rows: [{ section, title, composer, part, page }] }
 *     part = Name der Stimme oder "" (keine Stimme → „—“), page = Seite in der Mappe (0 = keine)
 *     dazu optional (13.12.2026, Musiker-Anweisungen): notes: [Text] (allgemein, oben), rows[].note (unter dem Stück, grün)
 *   { kind: "info", out, church, title, when, person, notes: [Text], rows: [{ section, title, note }] }
 *     Infoblatt vorn in Organist-/Cantor-/Choir-Mappen (api/generate-service-scores.php)
 *   { kind: "overview", out, church, title, when, columns: [{ label, sub }], rows: [{ section, title, cells: [bool] }] }
 * Ausgabe: { ok: true } oder { ok: false, error }
 */
import { writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';

const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(o.ok ? 0 : 1); };
async function readStdin() { const c = []; for await (const x of process.stdin) c.push(x); return Buffer.concat(c).toString('utf8'); }

const GREEN = rgb(0.05, 0.42, 0.22);
const INK = rgb(0.12, 0.16, 0.23), MUTED = rgb(0.42, 0.47, 0.55), LINE = rgb(0.85, 0.87, 0.9), ACCENT = rgb(0.16, 0.3, 0.55), SHADE = rgb(0.95, 0.96, 0.98);

try {
    const a = JSON.parse(await readStdin());
    const doc = await PDFDocument.create();
    const reg = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    // Nur Zeichen, die Helvetica (WinAnsi) kennt
    const safe = (s) => [...String(s ?? '')].map(ch => { try { reg.encodeText(ch); return ch; } catch { return '?'; } }).join('');
    const fit = (s, font, size, max) => { s = safe(s); if (font.widthOfTextAtSize(s, size) <= max) return s; while (s.length > 1 && font.widthOfTextAtSize(s + '…', size) > max) s = s.slice(0, -1); return s + '…'; };
    const text = (pg, s, x, y, size, font = reg, color = INK, max = 9999) => pg.drawText(fit(s, font, size, max), { x, y, size, font, color });
    // Zeilenumbrüche der Hinweise bleiben (15.12.2026): jede Zeile für sich umbrechen
    const wrapLines = (s, font, size, max) => String(s ?? '').split(/\r?\n/).flatMap(p => wrapOne(p, font, size, max));
    const wrapOne = (s, font, size, max) => {
        const out = []; let cur = '';
        for (const wd of safe(s).split(/\s+/).filter(Boolean)) { const t = cur ? cur + ' ' + wd : wd; if (cur && font.widthOfTextAtSize(t, size) > max) { out.push(cur); cur = wd; } else cur = t; }
        if (cur) out.push(cur);
        return out;
    };
    /** Allgemeine Hinweise als grüner Kasten; liefert das neue y. */
    const notesBlock = (pg, notes, L, R, y) => {
        const lines = [];
        for (const n of notes || []) wrapLines(n, reg, 11, R - L - 28).forEach((ln, i) => lines.push((i ? '   ' : '•  ') + ln));
        if (!lines.length) return y;
        const h = 30 + lines.length * 15;
        pg.drawRectangle({ x: L, y: y - h + 12, width: R - L, height: h, color: rgb(0.93, 0.98, 0.95), borderColor: GREEN, borderWidth: 1 });
        text(pg, 'INSTRUCTIONS', L + 12, y - 4, 9, bold, GREEN);
        let yy = y - 22;
        for (const ln of lines) { text(pg, ln, L + 12, yy, 11, reg, INK); yy -= 15; }
        return y - h - 14;
    };

    if (a.kind === 'cover') {
        let pg = doc.addPage([612, 792]);
        const L = 54, R = 558;
        text(pg, a.church || '', L, 730, 10, reg, MUTED);
        text(pg, a.instrument || '', L, 680, 30, bold, ACCENT, R - L);
        text(pg, a.person || '', L, 648, 18, reg, INK, R - L);
        pg.drawLine({ start: { x: L, y: 630 }, end: { x: R, y: 630 }, thickness: 1, color: LINE });
        text(pg, a.title || '', L, 604, 15, bold, INK, R - L);
        text(pg, a.when || '', L, 584, 11, reg, MUTED, R - L);

        let y = 540;
        y = notesBlock(pg, a.notes, L, R, y);
        text(pg, 'MUSIC IN THIS MASS', L, y, 9, bold, MUTED); y -= 20;
        const cSec = L, cTitle = L + 120, cPart = L + 360, cPage = R - 30;
        const head = () => {
            text(pg, 'Section', cSec, y, 8, bold, MUTED); text(pg, 'Piece', cTitle, y, 8, bold, MUTED);
            text(pg, 'Your part', cPart, y, 8, bold, MUTED); text(pg, 'Page', cPage, y, 8, bold, MUTED);
            y -= 8; pg.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.6, color: LINE }); y -= 16;
        };
        // Folgeseite statt Abschneiden (15.12.2026): lange Messen passen nicht auf ein Blatt
        const more = () => {
            text(pg, 'Continued on the next page', L, 48, 8, reg, MUTED);
            pg = doc.addPage([612, 792]);
            text(pg, `${a.instrument || ''} — ${a.title || ''} (continued)`, L, 740, 11, bold, INK, R - L);
            y = 712; head();
        };
        head();
        for (const r of a.rows || []) {
            const need = (r.composer ? 26 : 20) + (r.note ? wrapLines(r.note, reg, 9, R - cTitle).length * 12 + 4 : 0);
            if (y - need < 64) more();
            const has = !!r.part;
            text(pg, r.section || '', cSec, y, 9.5, reg, MUTED, cTitle - cSec - 8);
            text(pg, r.title || '', cTitle, y, 10, has ? bold : reg, has ? INK : MUTED, cPart - cTitle - 10);
            if (r.composer) text(pg, r.composer, cTitle, y - 11, 7.5, reg, MUTED, cPart - cTitle - 10);
            text(pg, has ? r.part : (r.tacet ? 'tacet (no instruments)' : '— no part'), cPart, y, 9.5, has ? reg : reg, has ? INK : MUTED, cPage - cPart - 8);
            if (has && r.page) text(pg, String(r.page), cPage, y, 9.5, reg, INK);
            y -= r.composer ? 26 : 20;
            if (r.note) for (const ln of wrapLines(r.note, reg, 9, R - cTitle)) { if (y < 64) more(); text(pg, ln, cTitle, y + 4, 9, reg, GREEN); y -= 12; }
            if (r.note) y -= 4;
        }
        text(pg, 'Pieces without a part are not included in this file.', L, 48, 8, reg, MUTED);
    } else if (a.kind === 'info') {
        const pg = doc.addPage([612, 792]);
        const L = 54, R = 558;
        text(pg, a.church || '', L, 730, 10, reg, MUTED);
        text(pg, 'Instructions', L, 680, 30, bold, GREEN, R - L);
        text(pg, a.person || '', L, 648, 18, reg, INK, R - L);
        pg.drawLine({ start: { x: L, y: 630 }, end: { x: R, y: 630 }, thickness: 1, color: LINE });
        text(pg, a.title || '', L, 604, 15, bold, INK, R - L);
        text(pg, a.when || '', L, 584, 11, reg, MUTED, R - L);
        let y = notesBlock(pg, a.notes, L, R, 540);
        if ((a.rows || []).length) { text(pg, 'BY PIECE', L, y, 9, bold, MUTED); y -= 8; pg.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.6, color: LINE }); y -= 16; }
        for (const r of a.rows || []) {
            if (y < 70) break;
            text(pg, r.section || '', L, y, 9.5, reg, MUTED, 110);
            text(pg, r.title || '', L + 120, y, 10, bold, INK, R - L - 120); y -= 13;
            for (const ln of wrapLines(r.note || '', reg, 10, R - L - 120)) { if (y < 60) break; text(pg, ln, L + 120, y, 10, reg, GREEN); y -= 13; }
            y -= 8;
        }
    } else if (a.kind === 'overview') {
        const cols = a.columns || [], rows = a.rows || [];
        const W = 792, H = 612, L = 36, R = W - 36;
        const labelW = Math.min(250, Math.max(170, R - L - cols.length * 34));
        const cw = Math.max(18, Math.min(60, (R - L - labelW) / Math.max(1, cols.length)));
        const headH = 96, rowH = 20;
        let pg, y;
        const header = () => {
            pg = doc.addPage([W, H]);
            text(pg, a.church || '', L, H - 40, 9, reg, MUTED);
            text(pg, 'Instrumental parts — ' + (a.title || ''), L, H - 62, 15, bold, INK, R - L);
            text(pg, a.when || '', L, H - 80, 10, reg, MUTED, R - L);
            const top = H - 100;
            // Spaltenköpfe senkrecht
            cols.forEach((c, i) => {
                const x = L + labelW + i * cw + cw / 2 + 3;
                pg.drawText(fit(c.label, bold, 8, headH - 16), { x, y: top - headH + 8, size: 8, font: bold, color: c.booked === false ? MUTED : INK, rotate: degrees(90) });
                if (c.sub) pg.drawText(fit(c.sub, reg, 6.5, headH - 16), { x: x + 8, y: top - headH + 8, size: 6.5, font: reg, color: MUTED, rotate: degrees(90) });
            });
            y = top - headH - 4;
            pg.drawLine({ start: { x: L, y }, end: { x: L + labelW + cols.length * cw, y }, thickness: 0.8, color: INK });
        };
        header();
        rows.forEach((r, ri) => {
            if (y - rowH < 40) header();
            const yb = y - rowH;
            if (ri % 2 === 0) pg.drawRectangle({ x: L, y: yb, width: labelW + cols.length * cw, height: rowH, color: SHADE });
            text(pg, r.section || '', L + 4, yb + 6.5, 7.5, reg, MUTED, 70);
            text(pg, r.title || '', L + 78, yb + 6.5, 9, reg, INK, labelW - 84);
            (r.cells || []).forEach((on, i) => {
                const cx = L + labelW + i * cw + cw / 2;
                if (on) text(pg, 'X', cx - 3.5, yb + 6, 10, bold, ACCENT);
            });
            y = yb;
        });
        for (let i = 0; i <= cols.length; i++) {
            const x = L + labelW + i * cw;
            pg.drawLine({ start: { x, y: y }, end: { x, y: H - 100 - headH - 4 }, thickness: 0.4, color: LINE });
        }
        pg.drawLine({ start: { x: L, y }, end: { x: L + labelW + cols.length * cw, y }, thickness: 0.8, color: INK });
        text(pg, 'X = this voice gets music for the piece.', L, 24, 7.5, reg, MUTED);
    } else throw new Error('unknown kind');
    await writeFile(a.out, await doc.save());
    done({ ok: true });
} catch (e) {
    done({ ok: false, error: e.message });
}
