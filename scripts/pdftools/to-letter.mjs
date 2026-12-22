#!/usr/bin/env node
/**
 * scripts/pdftools/to-letter.mjs
 *
 * Bringt jede Seite einer PDF auf US Letter (612 × 792 pt), seit 24.10.2026 für alle erzeugten
 * Noten-Mappen (api/PdfMerger.php). Seit 28.11.2026 IMMER Letter hochkant: Hochformat wird
 * proportional eingepasst und mittig gesetzt; Querformat (z. B. eine Melodie 519 × 445 pt) wird
 * nicht gedreht, sondern mit Rand (0,5 in) auf die Blattbreite eingepasst und vertikal mittig
 * gesetzt (Abstand nach oben). Keine Querseiten in Mappen — Nutzerwunsch: „Das darf niemals passieren.“
 * Vektoriell per pdf-lib embedPage.
 * Eine Seitendrehung (/Rotate) wird eingerechnet, die neue Seite hat keine Drehung mehr.
 * Seiten, die schon Letter sind (±3 pt), werden unverändert übernommen. Ist keine Seite
 * anders, bleibt die Datei, wie sie ist ({ ok: true, changed: 0 }).
 *
 * Aufruf:  node to-letter.mjs --stdin   mit JSON { "in": "...", "out": "..." }
 * Ausgabe: { "ok": true, "changed": <Seiten> } oder { "ok": false, "error": "…" }
 */

import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, degrees } from 'pdf-lib';

const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(o.ok ? 0 : 1); };
const LW = 612, LH = 792, TOL = 3, MARGIN = 36;

async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
}

try {
    const { in: inPath, out: outPath } = JSON.parse(await readStdin());
    const src = await PDFDocument.load(await readFile(inPath), { ignoreEncryption: true, updateMetadata: false });
    const pages = src.getPages();
    const plan = pages.map((p) => {
        const box = p.getCropBox();
        const rot = ((p.getRotation().angle % 360) + 360) % 360;
        const side = rot === 90 || rot === 270;
        const vw = side ? box.height : box.width, vh = side ? box.width : box.height;
        const land = vw > vh;
        const [tw, th] = [LW, LH];                                   // immer hochkant
        const m = land ? MARGIN : 0;                                 // Querinhalt: Rand rundum
        const ok = Math.abs(vw - tw) <= TOL && Math.abs(vh - th) <= TOL && rot === 0;
        return { box, rot, vw, vh, tw, th, m, ok };
    });
    const changed = plan.filter(x => !x.ok).length;
    if (!changed) done({ ok: true, changed: 0 });

    const out = await PDFDocument.create();
    for (let i = 0; i < pages.length; i++) {
        const x = plan[i];
        if (x.ok) {
            const [cp] = await out.copyPages(src, [i]);
            out.addPage(cp);
            continue;
        }
        const emb = await out.embedPage(pages[i], {
            left: x.box.x, bottom: x.box.y, right: x.box.x + x.box.width, top: x.box.y + x.box.height,
        });
        const s = Math.min((x.tw - 2 * x.m) / x.vw, (x.th - 2 * x.m) / x.vh);
        const sw = x.box.width * s, sh = x.box.height * s;          // Inhalt unrotiert, skaliert
        const vw = x.vw * s, vh = x.vh * s;                          // sichtbar, skaliert
        const ox = (x.tw - vw) / 2, oy = (x.th - vh) / 2;
        // /Rotate dreht im Uhrzeigersinn, pdf-lib rotate gegen den Uhrzeigersinn um (x, y)
        const at = { 0: [ox, oy, 0], 90: [ox, oy + sw, -90], 180: [ox + sw, oy + sh, 180], 270: [ox + sh, oy, 90] }[x.rot];
        const page = out.addPage([x.tw, x.th]);
        page.drawPage(emb, { x: at[0], y: at[1], width: sw, height: sh, rotate: degrees(at[2]) });
    }
    await writeFile(outPath, await out.save({ useObjectStreams: false }));
    done({ ok: true, changed });
} catch (e) {
    done({ ok: false, error: String(e?.message || e) });
}
