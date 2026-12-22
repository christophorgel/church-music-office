#!/usr/bin/env node
// scripts/pdftools/merge-pages.mjs — PDFs verlustfrei zu einer Datei zusammenfuegen (Streams werden nur kopiert).
//   node merge-pages.mjs ziel.pdf teil1.pdf teil2.pdf …
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';

const [out, ...parts] = process.argv.slice(2);
if (!out || !parts.length) { console.error('Aufruf: merge-pages.mjs ziel.pdf teil.pdf …'); process.exit(1); }
const doc = await PDFDocument.create();
for (const p of parts) {
    const src = await PDFDocument.load(readFileSync(p));
    for (const pg of await doc.copyPages(src, src.getPageIndices())) doc.addPage(pg);
}
writeFileSync(out, await doc.save({ useObjectStreams: true }));
