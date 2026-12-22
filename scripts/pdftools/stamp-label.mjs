#!/usr/bin/env node
/**
 * scripts/pdftools/stamp-label.mjs
 *
 * Setzt einen Hinweis-Kasten (weiss, roter Rand, roter Text) oben auf die ERSTE Seite einer PDF —
 * z. B. „ONLY Sun 12pm" auf einem Stueck, das in einer gemeinsamen Wochenend-Mappe nur fuer eine
 * Messe gilt (api/generate-service-scores.php). Der Kasten sitzt an der Aussenkante der gedruckten
 * Mappe: side "left" auf linken Seiten, "right" auf rechten. Seitendrehung (/Rotate) wird
 * beruecksichtigt, damit der Kasten auf der SICHTBAREN Seite oben steht. Der Seiteninhalt bleibt
 * unangetastet (pdf-lib haengt nur einen Content-Stream an).
 *
 * Mehrere Kästen (seit 16.10.2026): "labels": [{ "text", "color": "red"|"blue" }, …] stehen untereinander —
 * rot für „ONLY …", blau für Steh-/Sitz-Hinweise der Choir-Mappe. "text" allein = ein roter Kasten (alter Aufruf).
 *
 * Lange Hinweise (seit 13.12.2026, Musiker-Anweisungen): Text bis 300 Zeichen wird umbrochen (Kasten höchstens
 * ~60 % der Seitenbreite), Farbe "green" = Anweisung an den Musiker (api/service-piece-notes-lib.php).
 *
 * Aufruf:  node stamp-label.mjs --stdin   mit JSON { "in": "...", "out": "...", "labels": [...] | "text": "ONLY Sun 12pm", "side": "left"|"right" }
 * Ausgabe: { "ok": true } oder { "ok": false, "error": "…" }
 */

import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';

const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(o.ok ? 0 : 1); };

async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
}

try {
    const spec = JSON.parse(process.argv[2] === '--stdin' ? await readStdin() : (process.argv[2] || '{}'));
    const labels = (Array.isArray(spec.labels) ? spec.labels : [{ text: spec.text, color: 'red' }])
        .map(l => ({ text: String(l?.text || '').trim().slice(0, 600), color: ['blue', 'green'].includes(l?.color) ? l.color : 'red' }))
        .filter(l => l.text);
    if (!spec.in || !spec.out || !labels.length) done({ ok: false, error: 'in, out and labels are required' });

    const doc = await PDFDocument.load(await readFile(spec.in), { ignoreEncryption: true });
    const page = doc.getPage(0);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const reg = await doc.embedFont(StandardFonts.Helvetica);

    // Sichtbare Seite (nach /Rotate) — Kasten dort oben links/rechts, dann in Seitenkoordinaten umrechnen
    const box = page.getCropBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    const visW = (rot === 90 || rot === 270) ? box.height : box.width;
    const visH = (rot === 90 || rot === 270) ? box.width : box.height;

    const size = Math.max(10, Math.min(14, visW / 45));
    const padX = size * 0.6, padY = size * 0.45, margin = size * 1.2, gap = size * 0.4;
    const h = size + 2 * padY;

    // sichtbarer Punkt → Seitenkoordinaten (CropBox-Ursprung beachten)
    const toPage = (x, y) => {
        switch (rot) {
            case 90:  return [box.x + y, box.y + box.height - x];
            case 180: return [box.x + box.width - x, box.y + box.height - y];
            case 270: return [box.x + box.width - y, box.y + x];
            default:  return [box.x + x, box.y + y];
        }
    };
    const COLORS = { red: rgb(0.8, 0.05, 0.05), blue: rgb(0.12, 0.23, 0.37), green: rgb(0.05, 0.42, 0.22) };
    // Nur Zeichen, die Helvetica (WinAnsi) kennt
    const safe = (s) => [...s].map(ch => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
    const maxTextW = visW * 0.6 - 2 * padX;
    const wrap = (s) => String(s).split(/\r?\n/).flatMap(p => wrapOne(p)).filter(Boolean);   // Zeilenumbrüche bleiben (15.12.2026)
    const wrapOne = (s) => {
        const words = safe(s).split(/\s+/); const lines = []; let cur = '';
        for (const wd of words) {
            const t = cur ? cur + ' ' + wd : wd;
            if (cur && font.widthOfTextAtSize(t, size) > maxTextW) { lines.push(cur); cur = wd; } else cur = t;
        }
        if (cur) lines.push(cur);
        return lines;
    };
    const lineH = size * 1.2;
    // Lange grüne Anweisungen (mehr als 2 Zeilen) verdecken die Noten (15.12.2026, Christoph): eigene Seite VOR dem Stück,
    // die Notenseite bleibt unverändert und in voller Größe. Kurze Anweisungen bleiben als Kasten oben auf der Seite.
    const greens = labels.filter(l => l.color === 'green');
    if (greens.reduce((n, l) => n + wrap(l.text).length, 0) > 2) {
        const pg = doc.insertPage(0, [visW, visH]);
        const big = 13, bLine = big * 1.35, L = 54, W = visW - 2 * L;
        const bWrap = (t) => String(t).split(/\r?\n/).flatMap(par => { const ws = safe(par).split(/\s+/); const out = []; let cur = '';
            for (const wd of ws) { const tt = cur ? cur + ' ' + wd : wd; if (cur && reg.widthOfTextAtSize(tt, big) > W - 24) { out.push(cur); cur = wd; } else cur = tt; }
            out.push(cur); return out; });
        let y = visH - 64;
        pg.drawText('INSTRUCTIONS', { x: L, y, size: 10, font, color: COLORS.green }); y -= 14;
        if (spec.title) { pg.drawText(safe(String(spec.title)).slice(0, 90), { x: L, y: y - 8, size: 16, font, color: rgb(0.1, 0.1, 0.12) }); y -= 30; }
        for (const g of greens) {
            const ls = bWrap(g.text); const bh = ls.length * bLine + 20;
            pg.drawRectangle({ x: L, y: y - bh, width: W, height: bh, color: rgb(0.93, 0.98, 0.95), borderColor: COLORS.green, borderWidth: 1.2 });
            ls.forEach((t, k) => pg.drawText(t, { x: L + 12, y: y - 14 - big * 0.8 - k * bLine, size: big, font: reg, color: rgb(0.1, 0.1, 0.12) }));
            y -= bh + 12;
        }
        pg.drawText('The music follows on the next page.', { x: L, y: 40, size: 9, font: reg, color: rgb(0.45, 0.45, 0.5) });
        labels.splice(0, labels.length, ...labels.filter(l => l.color !== 'green'));
    }
    let top = visH - margin;                                         // Oberkante des nächsten Kastens (sichtbar)
    labels.forEach((l) => {
        const lines = wrap(l.text);
        const w = Math.max(...lines.map(t => font.widthOfTextAtSize(t, size))) + 2 * padX;
        const bh = h + (lines.length - 1) * lineH;
        const vx = spec.side === 'left' ? margin : visW - margin - w;   // sichtbare Koordinaten (unten links = 0,0)
        const vy = top - bh;
        const [rx, ry] = toPage(vx, vy);
        const c = COLORS[l.color];
        page.drawRectangle({ x: rx, y: ry, width: w, height: bh, rotate: degrees(rot), color: rgb(1, 1, 1), borderColor: c, borderWidth: 1.4 });
        lines.forEach((t, k) => {
            const [tx, ty] = toPage(vx + padX, vy + padY + size * 0.22 + (lines.length - 1 - k) * lineH);
            page.drawText(t, { x: tx, y: ty, size, font, color: c, rotate: degrees(rot) });
        });
        top = vy - gap;
    });

    await writeFile(spec.out, await doc.save());
    done({ ok: true });
} catch (e) {
    done({ ok: false, error: e?.message || String(e) });
}
