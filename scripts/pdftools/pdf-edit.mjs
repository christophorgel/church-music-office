#!/usr/bin/env node
/**
 * scripts/pdftools/pdf-edit.mjs
 *
 * Verlustfreies Bearbeiten einer PDF: Seiten DREHEN, UMSORTIEREN, ZUSCHNEIDEN und/oder LOESCHEN.
 * pdf-lib schreibt die Datei zwar neu, laesst die Bild-/Content-Streams aber
 * unangetastet (nur /Rotate bzw. die Seiten-Reihenfolge im /Pages-Baum aendern
 * sich) — es gibt also KEINEN Qualitaetsverlust, anders als beim Neurastern.
 *
 * Aufruf:
 *   node pdf-edit.mjs '<json>'      oder      node pdf-edit.mjs --stdin
 *
 * Eingabe (JSON):
 *   {
 *     "in":  "/pfad/quelle.pdf",
 *     "out": "/pfad/ziel.pdf",
 *     "rotate": { "1": 90, "2": 180 },   // 1-basierte Seite → RELATIVE Drehung in Grad (0/90/180/270)
 *     "rotateAll": 90,                   // jede Seite ohne eigenen rotate-Eintrag so drehen (ganze Datei)
 *     "order":  [3, 1, 2],               // 1-basierte Seiten der QUELLE in neuer Reihenfolge (optional)
 *     "delete": [3, 17],                 // 1-basierte Seiten LOESCHEN (optional, nicht mit order/rotate)
 *     "crop":   { "1": [x, y, w, h] },   // 1-basierte Seite → neue CropBox in PDF-Punkten (optional,
 *                                        //   nicht mit order/rotate; mit delete kombinierbar — Zuschnitt zuerst)
 *     "expectPages": 150                 // Sicherung: Quelle muss genau so viele Seiten haben (optional)
 *   }
 *
 * Ausgabe (JSON auf stdout):
 *   { "ok": true, "pages": 12, "pagesAfter": 12, "rotated": 3, "reordered": false, "removed": 0, "cropped": 0, "bytes": 123456 }
 *   { "ok": false, "error": "…" }
 */

import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, degrees } from 'pdf-lib';

function fail(msg) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(msg) }) + '\n');
    process.exit(1);
}

async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString('utf8');
}

const raw = process.argv[2] === '--stdin' ? await readStdin() : (process.argv[2] || '');
let spec;
try { spec = JSON.parse(raw); } catch (e) { fail('Invalid JSON argument: ' + e.message); }
if (!spec || !spec.in || !spec.out) fail('in/out missing');

let src;
try { src = await readFile(spec.in); } catch (e) { fail('Source not readable: ' + e.message); }

let doc;
try {
    // ignoreEncryption: manche Scanner setzen ein leeres Owner-Passwort — Inhalt ist trotzdem frei.
    doc = await PDFDocument.load(src, { ignoreEncryption: true, updateMetadata: false });
} catch (e) { fail('PDF not readable: ' + e.message); }

const total = doc.getPageCount();
if (total === 0) fail('PDF has 0 pages');

// Sicherung: der Aufrufer hat die Datei mit dieser Seitenzahl gesehen. Weicht sie ab
// (Datei inzwischen geaendert, Loeschen schon einmal gelaufen), wird NICHTS veraendert.
if (spec.expectPages != null && parseInt(spec.expectPages, 10) !== total) {
    fail(`Page count mismatch: expected ${spec.expectPages}, file has ${total}`);
}

// ── 0a. Zuschneiden ─────────────────────────────────────────────────────────
// Setzt nur die CropBox der Seite (sichtbarer Ausschnitt) — Bild- und Content-Streams bleiben
// unangetastet. Seitennummern = Quelle; darum VOR dem Loeschen.
let cropped = 0;
const crop = spec.crop && typeof spec.crop === 'object' ? spec.crop : {};
if (Object.keys(crop).length) {
    if (spec.order || Object.keys(spec.rotate || {}).length || spec.rotateAll) fail('crop cannot be combined with order/rotate');
    const pagesC = doc.getPages();
    for (const [key, box] of Object.entries(crop)) {
        const n = parseInt(key, 10);
        if (!Number.isInteger(n) || n < 1 || n > total) fail('crop: page outside the PDF');
        const [x, y, w, h] = Array.isArray(box) ? box.map(Number) : [];
        if (![x, y, w, h].every(Number.isFinite) || w <= 1 || h <= 1) fail(`crop: invalid frame for page ${n}`);
        pagesC[n - 1].setCropBox(x, y, w, h);
        cropped++;
    }
}

// ── 0b. Loeschen ────────────────────────────────────────────────────────────
// Nur ueber eine AUSDRUECKLICHE Liste — nie als Nebenwirkung einer Reihenfolge (siehe unten).
// Nicht mit order/rotate kombinierbar: deren Seitennummern beziehen sich auf die Quelle.
let removed = 0;
const del = Array.isArray(spec.delete) ? [...new Set(spec.delete.map(n => parseInt(n, 10)))] : [];
if (del.length) {
    if (!del.every(n => Number.isInteger(n) && n >= 1 && n <= total)) fail('delete: page outside the PDF');
    if (del.length >= total) fail('delete: at least one page must remain');
    if (spec.order || Object.keys(spec.rotate || {}).length || spec.rotateAll) fail('delete cannot be combined with order/rotate');
    del.sort((a, b) => b - a).forEach(n => doc.removePage(n - 1));   // absteigend → Indizes bleiben gueltig
    removed = del.length;
}

// ── 1. Umsortieren ──────────────────────────────────────────────────────────
// Die Reihenfolge muss eine echte Permutation aller Seiten sein — sonst wird sie
// verworfen, damit niemals Seiten verschwinden.
let reordered = false;
const order = Array.isArray(spec.order) ? spec.order.map(n => parseInt(n, 10)) : null;
if (order && order.length === total) {
    const seen = new Set(order);
    const valid = seen.size === total && order.every(n => Number.isInteger(n) && n >= 1 && n <= total);
    if (valid && order.some((n, i) => n !== i + 1)) {
        const pages = doc.getPages();
        // Erst alle Seiten aus dem Baum nehmen, dann in Zielreihenfolge wieder einfuegen.
        for (let i = total - 1; i >= 0; i--) doc.removePage(i);
        for (const n of order) doc.addPage(pages[n - 1]);
        reordered = true;
    }
}

// ── 2. Drehen ───────────────────────────────────────────────────────────────
// Schluessel der rotate-Map beziehen sich auf die QUELL-Seitennummern; nach einem
// Umsortieren muessen sie also mitwandern.
let rotated = 0;
const rot = spec.rotate && typeof spec.rotate === 'object' ? spec.rotate : {};
const finalOrder = reordered ? order : Array.from({ length: total }, (_, i) => i + 1);
const pages = doc.getPages();
for (let i = 0; i < pages.length; i++) {
    const srcPage = finalOrder[i];
    const delta = ((parseInt(rot[String(srcPage)] ?? rot[srcPage] ?? spec.rotateAll ?? 0, 10) % 360) + 360) % 360;
    if (delta === 0 || delta % 90 !== 0) continue;
    const cur = pages[i].getRotation().angle || 0;
    pages[i].setRotation(degrees(((cur + delta) % 360 + 360) % 360));
    rotated++;
}

if (!rotated && !reordered && !removed && !cropped) {
    // Nichts zu tun → Datei NICHT neu schreiben (Bytes bleiben bit-identisch).
    process.stdout.write(JSON.stringify({ ok: true, pages: total, rotated: 0, reordered: false, bytes: src.length, unchanged: true }) + '\n');
    process.exit(0);
}

let bytes;
try {
    bytes = await doc.save({ useObjectStreams: true });
    await writeFile(spec.out, bytes);
} catch (e) { fail('Write failed: ' + e.message); }

process.stdout.write(JSON.stringify({ ok: true, pages: total, pagesAfter: doc.getPageCount(), rotated, reordered, removed, cropped, bytes: bytes.length }) + '\n');
