/**
 * /src/components/MusicDownloader.js
 * Batch-Downloads von Musik-PDFs (Token-auth via /src/server/download.php)
 *
 * Verwendung:
 *   import { downloadAllMusic, downloadForWorks, downloadSingleWork } from '/src/components/MusicDownloader.js';
 *
 * WICHTIG:
 * - Kein open download / kein fallback auf direkten Pfad
 * - Genau wie PdfPreview: Token aus Secret + YYYY-MM-DD (sha256)
 * - Download läuft immer über /src/server/download.php?worksId=...&file=...&token=...&download=1
 */

import { dataService } from '/src/core/data-service.js';
import { logger } from '/src/core/logger.js';
import { notify } from '/src/core/notifications.js';
import { authService } from '/src/core/auth-service.js';
import { pathMatchesFileType } from '/src/core/file-type-names.js';
import { parishNow } from '/src/core/parish-time.js';

// ============================================================
// CONFIGURATION
// ============================================================

const DEFAULT_OPTIONS = {
    filesTable: 'Files',
    worksIdField: 'WorksID',
    filePathField: 'FilePath',
    downloadDelay: 500, // ms zwischen Downloads
    preferredTypes: ['melodie', 'cantor', 'chorsatz', 'klavierauszug'],
    downloadScript: '/src/server/download.php',
    verifyWithHead: true,
    headTimeoutMs: 8000
};

// ============================================================
// LOG HELPER
// ============================================================

function logInfo(msg, data) { logger.info(`[MusicDownloader] ${msg}`, data ?? ''); }
function logWarn(msg, data) { logger.warn(`[MusicDownloader] ${msg}`, data ?? ''); }
function logErr(msg, data)  { logger.error(`[MusicDownloader] ${msg}`, data ?? ''); }
function logOk(msg, data)   { logger.success(`[MusicDownloader] ${msg}`, data ?? ''); }

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

// ============================================================
// TOKEN + URL
// ============================================================

function getAuthToken() {
    // Token vom authService holen (wird vom Server generiert)
    return authService.getUploadAuthToken() || '';
}

function basename(path) {
    if (!path) return '';
    return String(path).split('/').pop() || '';
}

function buildSecureDownloadUrl({ worksId, filePath, config }) {
    const fileName = basename(filePath);
    const token = getAuthToken();
    const url =
        `${config.downloadScript}` +
        `?worksId=${encodeURIComponent(worksId)}` +
        `&file=${encodeURIComponent(fileName)}` +
        `&token=${encodeURIComponent(token)}` +
        `&download=1`;
    return { url, fileName, token };
}

// ============================================================
// FILE PICKER
// ============================================================

function findBestFile(files, preferredTypes, { strict = false } = {}) {
    if (!files || files.length === 0) return null;

    const lower = (s) => String(s || '').toLowerCase();

    // bevorzugte Typen (melodie/cantor/...)
    for (const preferred of preferredTypes) {
        const match = files.find(f => pathMatchesFileType(lower(f.fields?.FilePath || f.FilePath), preferred));
        if (match) return match;
    }
    if (strict) return null;   // nur die bevorzugten Typen (z. B. Bulletin: nur Melody)

    // sonst erste pdf
    const pdfFile = files.find(f => lower(f.fields?.FilePath || f.FilePath).endsWith('.pdf'));
    if (pdfFile) return pdfFile;

    return files[0];
}

function getFileName(filePath) {
    return basename(filePath) || 'download.pdf';
}

// ============================================================
// OPTIONAL HEAD VERIFY (um "leere" Downloads zu erkennen)
// ============================================================

async function headCheck(url, timeoutMs) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const res = await fetch(url, { method: 'HEAD', signal: controller.signal, credentials: 'include' });
        const ct = res.headers.get('content-type') || '';
        const cl = res.headers.get('content-length') || '';
        return {
            ok: res.ok,
            status: res.status,
            contentType: ct,
            contentLength: cl
        };
    } catch (e) {
        return { ok: false, status: 0, contentType: '', contentLength: '', error: String(e?.message || e) };
    } finally {
        clearTimeout(t);
    }
}

// ============================================================
// MAIN DOWNLOAD FUNCTIONS
// ============================================================

async function downloadForWorks(worksIds, options = {}) {
    const config = { ...DEFAULT_OPTIONS, ...options };

    if (!worksIds || worksIds.length === 0) {
        notify.info('No works selected for download');
        return { success: 0, failed: 0 };
    }

    const uniqueIds = [...new Set(worksIds.map(String))];

    logInfo(`Preparing downloads for WorksIDs: ${uniqueIds.length}`, uniqueIds);
    notify.info(`Preparing ${uniqueIds.length} files...`);

    let filesTable = [];
    try {
        filesTable = await dataService.load(config.filesTable);
    } catch (e) {
        logErr('Failed to load Files table', e);
        notify.error('Could not load Files table');
        return { success: 0, failed: uniqueIds.length };
    }

    if (!filesTable || filesTable.length === 0) {
        notify.warning('No files table available');
        return { success: 0, failed: uniqueIds.length };
    }

    // Queue bauen
    const downloadQueue = [];

    for (const worksId of uniqueIds) {
        const workFiles = filesTable.filter(f => {
            const fWorkId = String(f.fields?.[config.worksIdField] || f[config.worksIdField]);
            return fWorkId === String(worksId);
        });

        logInfo(`WorksID ${worksId} -> files found: ${workFiles.length}`);

        if (workFiles.length === 0) continue;

        const bestFile = findBestFile(workFiles, config.preferredTypes);
        if (!bestFile) continue;

        const filePath = bestFile.fields?.[config.filePathField] || bestFile[config.filePathField];
        if (!filePath) continue;

        const entry = {
            worksId: String(worksId),
            filePath: String(filePath),
            fileName: getFileName(filePath)
        };

        logInfo(`WorksID ${worksId} -> selected file:`, entry);
        downloadQueue.push(entry);
    }

    logInfo(`Download queue length: ${downloadQueue.length}`);

    if (downloadQueue.length === 0) {
        notify.warning('No PDF files found for selection');
        return { success: 0, failed: uniqueIds.length };
    }

    notify.info(`Starting ${downloadQueue.length} downloads...`);

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < downloadQueue.length; i++) {
        const file = downloadQueue[i];

        if (i > 0) {
            logInfo(`Delay ${config.downloadDelay}ms before next download`);
            await sleep(config.downloadDelay);
        }

        try {
            logInfo('Resolving secure URL for:', file);

            const { url, fileName, token } = buildSecureDownloadUrl({ worksId: file.worksId, filePath: file.filePath, config });

            logInfo('Secure URL generated', { worksId: file.worksId, fileName, tokenPreview: token.slice(0, 8) + '…', url });

            if (config.verifyWithHead) {
                const head = await headCheck(url, config.headTimeoutMs);
                logInfo('HEAD check result', { worksId: file.worksId, fileName, ...head });

                // Wenn Server HTML oder 401/404 zurückgibt, spar dir den Download -> das sind die "leeren Dateien"
                const looksPdf = (head.contentType || '').toLowerCase().includes('pdf');
                const hasBytes = head.contentLength ? Number(head.contentLength) > 200 : true; // wenn kein content-length: nicht hart blocken

                if (!head.ok || (!looksPdf && head.status !== 405) || !hasBytes) {
                    // status 405: manche Server erlauben kein HEAD -> dann nicht blocken
                    logWarn('Skipping download due to HEAD verification', { worksId: file.worksId, fileName, head });
                    failCount++;
                    continue;
                }
            }

            // Download triggern
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);

            successCount++;
            logOk(`SUCCESS: ${fileName}`);

        } catch (e) {
            failCount++;
            logWarn(`FAILED: ${file.fileName}`, e);
        }
    }

    logInfo(`Done. success=${successCount}, failed=${failCount}`);

    if (successCount > 0) notify.success(`Downloaded ${successCount} file${successCount > 1 ? 's' : ''}`);
    if (failCount > 0) notify.warning(`${failCount} file${failCount > 1 ? 's' : ''} could not be downloaded`);

    return { success: successCount, failed: failCount };
}

// ============================================================
// BLOB / TEXT DOWNLOADS + GEORDNETES SERVICE-BUNDLE
// ============================================================

// Dateinamen-sichere Variante eines Labels (Slashes etc. raus).
function safeFileLabel(s) {
    return String(s || 'File').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'File';
}

function extOf(filePath) {
    const m = /(\.[a-z0-9]+)$/i.exec(String(filePath || ''));
    return m ? m[1].toLowerCase() : '.pdf';
}

// Einen In-Memory-Blob unter gegebenem Dateinamen herunterladen.
function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ============================================================
// MINIMALER ZIP-WRITER (STORE, ohne Kompression)
// ============================================================
// PDFs sind bereits komprimiert — STORE genügt und braucht keine Fremd-Library.

const CRC32_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(data) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) c = CRC32_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

/** ZIP entry time (MS-DOS date and time, a wall clock without a zone): the parish's clock. */
function dosDateTime(at = Date.now()) {
    const p = parishNow(at);
    return {
        time: (p.hour << 11) | (p.minute << 5) | Math.floor(p.second / 2),
        date: (((p.year - 1980) & 0x7F) << 9) | (p.month << 5) | p.date,
    };
}

/**
 * Baut aus [{ name, data: Uint8Array }] einen ZIP-Blob (STORE, UTF-8-Dateinamen).
 */
function buildZipBlob(entries) {
    const enc = new TextEncoder();
    const { time, date } = dosDateTime();
    const parts = [];
    const central = [];
    let offset = 0;

    const u16 = (v) => new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF]);
    const u32 = (v) => new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]);

    for (const e of entries) {
        const nameBytes = enc.encode(e.name);
        const crc = crc32(e.data);
        const size = e.data.length;
        // Local File Header (Flag Bit 11 = UTF-8-Namen)
        const local = [
            u32(0x04034B50), u16(20), u16(0x0800), u16(0), u16(time), u16(date),
            u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0),
        ];
        const localLen = 30 + nameBytes.length;
        parts.push(...local, nameBytes, e.data);
        central.push({ nameBytes, crc, size, offset });
        offset += localLen + size;
    }

    const cdStart = offset;
    for (const c of central) {
        parts.push(
            u32(0x02014B50), u16(20), u16(20), u16(0x0800), u16(0), u16(time), u16(date),
            u32(c.crc), u32(c.size), u32(c.size), u16(c.nameBytes.length), u16(0), u16(0),
            u16(0), u16(0), u32(0), u32(c.offset), c.nameBytes,
        );
        offset += 46 + c.nameBytes.length;
    }
    parts.push(
        u32(0x06054B50), u16(0), u16(0), u16(central.length), u16(central.length),
        u32(offset - cdStart), u32(cdStart), u16(0),
    );

    return new Blob(parts, { type: 'application/zip' });
}

/**
 * Geordnetes Service-Bundle als EINE ZIP-Datei herunterladen; Inhalt fortlaufend NUMMERIERT:
 *   „01. Overview.pdf", „02. Opening Hymn.pdf", „03. Gloria.pdf" …
 * Nur Items mit echtem Inhalt bekommen eine Nummer (übersprungene Slots zählen NICHT mit).
 *
 * items: geordnetes Array aus:
 *   { kind:'works', worksId, label, preferredTypes?, strictTypes? }   → beste Datei aus der Files-Tabelle
 *                                                       (strictTypes: nur preferredTypes, sonst nichts)
 *   { kind:'blob',  blob, label, ext }                  → fertiger Blob (z. B. Übersichts-PDF)
 *   { kind:'text',  text, label }                       → .txt (leerer Text wird übersprungen)
 *
 * options:
 *   zipName     — Dateiname der ZIP (Default 'Service-Music.zip')
 *   onProgress  — (txt, pct) → Fortschrittsanzeige (z. B. showGenerateProgress-Overlay)
 */
export async function downloadServiceBundle(items, options = {}) {
    const config = { ...DEFAULT_OPTIONS, ...options };
    const list = Array.isArray(items) ? items : [];
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

    // Files-Tabelle nur laden, wenn überhaupt works-Items dabei sind.
    let filesTable = [];
    if (list.some(it => it?.kind === 'works')) {
        try {
            filesTable = await dataService.load(config.filesTable, true); // frisch (evtl. heute hochgeladen)
        } catch (e) {
            logErr('Failed to load Files table', e);
            notify.error('Could not load Files table');
            return { success: 0, failed: 0 };
        }
    }

    // 1) Auflösen — pro Item den konkreten Download bestimmen; Leere überspringen.
    const resolved = [];
    for (const it of list) {
        if (!it) continue;
        if (it.kind === 'works') {
            if (!it.worksId) continue;
            const workFiles = filesTable.filter(f => {
                const fWorkId = String(f.fields?.[config.worksIdField] || f[config.worksIdField]);
                return fWorkId === String(it.worksId);
            });
            const best = findBestFile(workFiles, it.preferredTypes || config.preferredTypes, { strict: !!it.strictTypes });
            const filePath = best?.fields?.[config.filePathField] || best?.[config.filePathField];
            if (!filePath) { logWarn(`No file for WorksID ${it.worksId} (${it.label})`); continue; }
            const { url } = buildSecureDownloadUrl({ worksId: it.worksId, filePath, config });
            resolved.push({ type: 'url', label: it.label, ext: extOf(filePath), url });
        } else if (it.kind === 'blob' && it.blob) {
            resolved.push({ type: 'blob', label: it.label, ext: it.ext || '.pdf', blob: it.blob });
        } else if (it.kind === 'text') {
            if (!String(it.text || '').trim()) continue;
            resolved.push({ type: 'text', label: it.label, ext: '.txt', text: it.text });
        }
    }

    if (resolved.length === 0) {
        notify.warning('Nothing found to download');
        return { success: 0, failed: 0 };
    }

    // 2) Alle Inhalte laden (nummerierte Namen) — Fortschritt pro Datei melden.
    const zipEntries = [];
    let success = 0, failed = 0, n = 0, i = 0;
    for (const r of resolved) {
        i++;
        const pct = 5 + Math.round((i - 1) / resolved.length * 85);
        onProgress(`Loading ${safeFileLabel(r.label)} (${i}/${resolved.length})…`, pct);
        const fileName = `${String(n + 1).padStart(2, '0')}. ${safeFileLabel(r.label)}${r.ext}`;
        try {
            let blob;
            if (r.type === 'url') {
                // Als Blob holen und SELBST benennen. (Der vom Server gesetzte
                // Content-Disposition-Dateiname wäre sonst der falsche Name im ZIP.)
                const resp = await fetch(r.url, { credentials: 'include' });
                if (!resp.ok) { logWarn('Skip (HTTP)', { fileName, status: resp.status }); failed++; continue; }
                const ct = (resp.headers.get('content-type') || '').toLowerCase();
                if (r.ext === '.pdf' && !ct.includes('pdf') && !ct.includes('octet-stream')) {
                    logWarn('Skip (kein PDF)', { fileName, ct }); failed++; continue;   // HTML-Fehlerseite o. Ä.
                }
                blob = await resp.blob();
                if (blob.size <= 200) { logWarn('Skip (leer)', { fileName, size: blob.size }); failed++; continue; }
            } else if (r.type === 'blob') {
                blob = r.blob;
            } else {
                blob = new Blob([r.text], { type: 'text/plain;charset=utf-8' });
            }
            zipEntries.push({ name: fileName, data: new Uint8Array(await blob.arrayBuffer()) });
            n++;
            success++;
            logOk(`LOADED: ${fileName}`);
        } catch (e) {
            failed++;
            logWarn(`FAILED: ${fileName}`, e);
        }
    }

    if (zipEntries.length === 0) {
        notify.warning('No files could be loaded');
        return { success: 0, failed };
    }

    // 3) ZIP bauen und als EINE Datei herunterladen.
    onProgress('Creating ZIP…', 95);
    const zipName = options.zipName || 'Service-Music.zip';
    downloadBlob(buildZipBlob(zipEntries), zipName);
    onProgress('Done', 100);

    notify.success(`Downloaded ${zipName} (${success} file${success > 1 ? 's' : ''})`);
    if (failed > 0) notify.warning(`${failed} file${failed > 1 ? 's' : ''} could not be included`);
    return { success, failed };
}

/**
 * Download alle ausgewählten WorksIDs aus den DOM-Selects
 */
async function downloadAllMusic(musicFields, selectPrefix = 'details', options = {}) {
    const worksIds = [];

    for (const fieldKey of Object.keys(musicFields)) {
        const select = document.getElementById(`${selectPrefix}${fieldKey}`);
        if (select && select.value) worksIds.push(select.value);
    }

    if (worksIds.length === 0) {
        notify.info('No music selected');
        return { success: 0, failed: 0 };
    }

    return downloadForWorks(worksIds, options);
}

/**
 * Download eine einzelne WorksID
 */
async function downloadSingleWork(worksId, options = {}) {
    const result = await downloadForWorks([worksId], options);
    return result.success > 0;
}

// UTILS export (optional)

