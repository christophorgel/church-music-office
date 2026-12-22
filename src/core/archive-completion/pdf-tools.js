/**
 * /src/core/archive-completion/pdf-tools.js
 * PDF-Werkzeuge rund um Notendateien: EIN Loader fuer pdf.js und pdf-lib (auch von
 * src/components/PdfCropRotate.js genutzt), Seitenbereiche nach dem Loeschen umrechnen,
 * Dialog „Seiten loeschen" (clientseitig, eigenstaendige Werke) und die Server-Jobs, die
 * direkt auf Google Drive drehen/loeschen (grosse Baende, keine 8-MB-Upload-Grenze).
 */

import { notify } from '../notifications.js';
import { logger } from '../logger.js';
import { confirm } from '../confirmDialog.js';
import { runServerJob } from './server-jobs.js';

// ---- CDN-Loader (pdf-lib zum Schreiben, pdf.js zum Rendern/Inhaltserkennen) ----
export const PDFLIB_CDN   = 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js';
export const PDFJS_CDN    = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
let pdfLibPromise = null, pdfJsPromise = null;

function loadScript(src, onload) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => { try { onload?.(); } catch (_) {} resolve(); };
        s.onerror = () => reject(new Error(`${src} load failed`));
        document.head.appendChild(s);
    });
}

/** pdf-lib (window.PDFLib) einmalig laden. */
export function loadPdfLib() {
    if (window.PDFLib) return Promise.resolve();
    return (pdfLibPromise ||= loadScript(PDFLIB_CDN).catch((err) => { pdfLibPromise = null; throw err; }));
}

/** pdf.js (window.pdfjsLib, Worker gesetzt) einmalig laden. */
export function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    return (pdfJsPromise ||= loadScript(PDFJS_CDN, () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; })
        .catch((err) => { pdfJsPromise = null; throw err; }));
}

// ---- Datei-URLs + Speichern ----

/** Download-URL einer Werk-Datei; full = ganze Datei statt Seitenbereich des Stuecks. */
export function scoreDownloadUrl(worksId, fileName, { full = false } = {}) {
    if (!fileName) return null;
    const u = `/src/server/download.php?worksId=${encodeURIComponent(worksId)}&file=${encodeURIComponent(fileName)}`;
    return full ? u + '&full=1' : u;
}

/** Geaenderte Bytes hochladen → /api/pdf-rotate-save.php ueberschreibt die Datei (Drive oder lokal). */
export async function savePdfBytes(worksId, fileName, bytes) {
    const fd = new FormData();
    fd.append('worksId', String(worksId));
    fd.append('file', fileName);
    fd.append('pdf', new Blob([bytes], { type: 'application/pdf' }), 'edited.pdf');
    const up = await fetch('/api/pdf-rotate-save.php', { method: 'POST', credentials: 'same-origin', body: fd });
    const d = await up.json().catch(() => ({ error: `HTTP ${up.status}` }));
    if (!up.ok || d.error) throw new Error(d.error || `HTTP ${up.status}`);
}

/**
 * Seitenbereich nach dem Loeschen von Seiten: jede verbleibende Seite rueckt um die Zahl
 * der geloeschten Seiten VOR ihr nach vorn. Ein Stueck behaelt seine uebrigen Seiten —
 * neuer Start = erste verbleibende Seite im Bereich, neues Ende = letzte verbleibende.
 * end = null („bis Heftende") bleibt null. Liefert null, wenn vom Bereich nichts bleibt.
 * Alle Seitenzahlen 1-basiert.
 */
export function remapPageRange(start, end, deleted, total) {
    const gone = new Set(deleted);
    const shift = (pg) => pg - deleted.filter(d => d < pg).length;
    const last = end == null ? total : end;
    let a = start;
    while (a <= last && gone.has(a)) a++;
    if (a > last) return null;
    if (end == null) return { start: shift(a), end: null };
    let b = end;
    while (b >= a && gone.has(b)) b--;
    return { start: shift(a), end: shift(b) };
}

// ---- Server-Jobs direkt auf Drive ----

/** Ganze Datei eines Werks auf Drive drehen (Job). Ergebnis wie runServerJob: { ok } | { error, unknown? }. */
export function rotateFileOnDrive({ workId, file, delta, expectedPages = 0 }, opts = {}) {
    return runServerJob({ action: 'rotate_pdf', work_id: Number(workId), file, delta, expected_pages: expectedPages }, opts);
}

/** Seiten (1-basiert) aus der Datei eines Werks auf Drive loeschen (Job); expectedPages = Seitenzahl vorher. */
export function deletePagesOnDrive({ workId, file, pages, expectedPages }, opts = {}) {
    return runServerJob({ action: 'delete_pages', work_id: Number(workId), file, pages, expected_pages: expectedPages }, opts);
}

// ============================================================
// SEITEN LOESCHEN — Dialog fuer eigenstaendige Werke
// ============================================================

