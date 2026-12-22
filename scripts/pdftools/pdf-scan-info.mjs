#!/usr/bin/env node
/**
 * scripts/pdftools/pdf-scan-info.mjs — Kennzahlen einer (Scan-)PDF als JSON, fuer scripts/shrink-scans.php.
 *
 *   node pdf-scan-info.mjs datei.pdf [--boxes]
 *
 * Ausgabe:
 *   { ok, pages, fileBytes, imgBytes, dpiMin, dpiMedian, filters:{…}, colorSpaces:{…},
 *     textPages, noImagePages, boxes?: [[breite, hoehe], …] }   // boxes = angezeigte Seitengroesse (Rotate beruecksichtigt)
 *
 * textPages zaehlt Seiten mit Text-Operatoren (BT) — echter Text oder unsichtbare OCR-Ebene.
 * Beides ginge beim Umwandeln in ein reines Bild verloren. noImagePages zaehlt Seiten ohne
 * erkennbares Scan-Bild (auch nicht in Form-XObjects) — Aufbau unklar, lieber auslassen.
 */
import { readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFArray, PDFRef, PDFNumber } from 'pdf-lib';

const file = process.argv[2];
const wantBoxes = process.argv.includes('--boxes');
const done = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(0); };
if (!file) done({ ok: false, error: 'Datei fehlt' });

let doc;
try {
    doc = await PDFDocument.load(readFileSync(file), { ignoreEncryption: true, updateMetadata: false });
} catch (e) { done({ ok: false, error: 'PDF nicht lesbar: ' + e.message }); }

const ctx = doc.context;
const look = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
const num = (o) => { o = look(o); return o instanceof PDFNumber ? o.asNumber() : 0; };
const str = (o) => { o = look(o); if (!o) return ''; return o instanceof PDFArray ? o.asArray().map(x => String(look(x))).join('+') : String(o); };
const R = (n) => PDFName.of(n);

/** Resources einer Seite — auch von den Eltern im Seitenbaum geerbt. */
function resourcesOf(node) {
    for (let n = node, i = 0; n && i < 32; n = look(n.get(R('Parent'))), i++) {
        const r = look(n.get(R('Resources')));
        if (r instanceof PDFDict) return r;
    }
    return null;
}

/** Entpackter Inhalt (nur Flate/ungefiltert) — reicht, um Text-Operatoren zu finden. */
function contentOf(page) {
    const c = look(page.node.get(R('Contents')));
    const parts = c instanceof PDFArray ? c.asArray().map(look) : [c];
    let txt = '';
    for (const s of parts) {
        if (!(s instanceof PDFRawStream)) continue;
        const f = str(s.dict.get(R('Filter')));
        let b = s.contents;
        try {
            if (f.includes('FlateDecode')) b = inflateSync(Buffer.from(b));
            else if (f) continue;
        } catch { continue; }
        txt += Buffer.from(b).toString('latin1');
    }
    return txt;
}

const seen = new Set();
const filters = {}, colorSpaces = {};
let imgBytes = 0, textPages = 0, noImagePages = 0;
const dpis = [], boxes = [];

/** Bilder in einem Resources-Dict (auch in Form-XObjects, bis Tiefe 3). → Liste {w,h} */
function imagesIn(res, depth = 0) {
    const found = [];
    const xo = res ? look(res.get(R('XObject'))) : null;
    if (!(xo instanceof PDFDict) || depth > 3) return found;
    for (const [, ref] of xo.entries()) {
        const s = look(ref);
        if (!(s instanceof PDFRawStream)) continue;
        const sub = String(s.dict.get(R('Subtype')));
        if (sub === '/Form') { found.push(...imagesIn(look(s.dict.get(R('Resources'))), depth + 1)); continue; }
        if (sub !== '/Image') continue;
        const w = num(s.dict.get(R('Width'))), h = num(s.dict.get(R('Height')));
        found.push({ w, h });
        const key = ref instanceof PDFRef ? ref.toString() : null;
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        const flt = str(s.dict.get(R('Filter'))).replace(/\//g, '') || 'none';
        const cs = str(s.dict.get(R('ColorSpace'))).replace(/\//g, '').split(' ')[0] || (String(s.dict.get(R('ImageMask'))) === 'true' ? 'Mask' : '?');
        filters[flt] = (filters[flt] || 0) + 1;
        colorSpaces[cs] = (colorSpaces[cs] || 0) + 1;
        imgBytes += s.contents.length;
    }
    return found;
}

for (const page of doc.getPages()) {
    const { width: pw, height: ph } = page.getMediaBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    if (wantBoxes) boxes.push(rot % 180 === 90 ? [+ph.toFixed(1), +pw.toFixed(1)] : [+pw.toFixed(1), +ph.toFixed(1)]);
    if (/(^|[\s\]>)])BT(\s|$)/.test(contentOf(page))) textPages++;
    const imgs = imagesIn(resourcesOf(page.node));
    if (!imgs.length) { noImagePages++; continue; }
    const big = imgs.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b));
    // Hauptbild der Seite; max/max haelt auch quer eingelegte Scans richtig.
    dpis.push(Math.round(Math.max(big.w, big.h) / (Math.max(pw, ph) / 72)));
}
dpis.sort((a, b) => a - b);

done({
    ok: true,
    pages: doc.getPageCount(),
    fileBytes: statSync(file).size,
    imgBytes,
    dpiMin: dpis[0] ?? 0,
    dpiMedian: dpis.length ? dpis[dpis.length >> 1] : 0,
    filters, colorSpaces, textPages, noImagePages,
    ...(wantBoxes ? { boxes } : {}),
});
