import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
const doc = await PDFDocument.load(await readFile(process.argv[2]), { ignoreEncryption: true, updateMetadata: false });
console.log(doc.getPages().map(p => p.getRotation().angle).join(','));
