/**
 * /src/components/FileUploader.js
 * Reusable File Upload Component with Drag & Drop
 *
 * Features:
 * - Drag & Drop support with visual feedback
 * - Auto-upload on drop
 * - Click to select files
 * - File type selection
 * - Progress indicator
 * - Configurable allowed types
 */

import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml } from '/src/core/utils.js';
import { modalManager } from '/src/components/modal-manager.js';
import { computeSha1, uploadToDrive, attachStagedFile, discardStagedFile } from '/src/components/DriveDirectUpload.js';
import { fileTypeKey, fileTypeFromFileName, fileTypeFromPdfText } from '/src/core/file-type-names.js';
import { loadPdfLib } from '/src/core/archive-completion/pdf-tools.js';

// Seit 13.09.2026 (Phase 3a): Dateien gehen DIREKT vom Browser zu Google Drive (Staging-Ordner
// _incoming, resumable in Chunks — kein 8-MB-Limit mehr) und werden danach per attach ins Werk
// verschoben (DriveDirectUpload.js / api/drive-upload.php). Vor dem Hochladen: SHA-1 gegen das
// Archiv prüfen (api/archive-duplicates.php) und warnen, wenn dieselbe Datei schon an einem
// anderen Werk hängt. file_handler.php?action=upload_file wird nicht mehr benutzt.

const DUPLICATES_API = '/api/archive-duplicates.php';

// Bilder (JPG/PNG) werden seit 24.10.2026 vor dem Hochladen zu einer einseitigen PDF (Letter, Bild
// eingepasst, Hoch-/Querformat nach Bild). Der Umweg über ein Canvas übernimmt die EXIF-Drehung von
// Handyfotos, die pdf-lib sonst ignorieren würde.
const IMAGE_TO_PDF = /\.(jpe?g|png)$/i;

function isConvertibleImage(file) {
    return /^image\/(jpeg|png)$/i.test(file?.type || '') || IMAGE_TO_PDF.test(file?.name || '');
}

export async function imageFileToPdf(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width; canvas.height = bmp.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);   // transparente PNGs auf Weiß
        ctx.drawImage(bmp, 0, 0);
        const jpg = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('image encode failed')), 'image/jpeg', 0.92));
        await loadPdfLib();
        const { PDFDocument } = window.PDFLib;
        const doc = await PDFDocument.create();
        const img = await doc.embedJpg(await jpg.arrayBuffer());
        const landscape = bmp.width > bmp.height;
        const [W, H] = landscape ? [792, 612] : [612, 792];
        const M = 18;
        const k = Math.min((W - 2 * M) / bmp.width, (H - 2 * M) / bmp.height);
        const w = bmp.width * k, h = bmp.height * k;
        doc.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
        const name = file.name.replace(/\.[^.]+$/, '') + '.pdf';
        return new File([await doc.save()], name, { type: 'application/pdf', lastModified: Date.now() });
    } finally {
        bmp.close?.();
    }
}

/**
 * Werke, an denen genau diese Datei (SHA-1) schon hängt — ohne die Stücke des eigenen Bandes
 * (die teilen sich die Band-PDF absichtlich).
 * @returns {Promise<Array>} Kandidaten aus archiveFindDuplicates (reason same_file)
 */
async function findWorksWithSameFile(sha1, workId, { signal } = {}) {
    if (!sha1) return [];
    try {
        const res = await fetch(DUPLICATES_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sha1, includeFiles: false, limit: 10 }),
            signal,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        return (data.candidates || []).filter(c =>
            (c.reason === 'same_file' || (c.reasons || []).includes('same_file'))
            && String(c.parentWorkId || '') !== String(workId));
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        // Die Prüfung ist ein Hinweis, kein Tor: fällt sie aus, wird trotzdem hochgeladen.
        logger.warn('[FileUploader] duplicate check failed:', err);
        return [];
    }
}

/**
 * Text der ersten Seite(n) einer abgelegten PDF (pdf.js) — für den Typ-Vorschlag vor dem Hochladen
 * (14.12.2026): Partitur, Einzelstimme oder Chorsatz. Scans ohne Text liefern ''. Nie ein Fehler.
 */
async function readPdfText(file, pages = 1) {
    try {
        if (!/\.pdf$/i.test(file?.name || '') || file.size > 80 * 1024 * 1024) return '';
        const { loadPdfJs } = await import('/src/core/archive-completion/pdf-tools.js');
        await loadPdfJs();
        const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        let text = '';
        for (let i = 1; i <= Math.min(pages, doc.numPages); i++) {
            const c = await (await doc.getPage(i)).getTextContent();
            text += ' ' + c.items.map(it => it.str).join(' ');
        }
        doc.destroy?.();
        return text;
    } catch (err) {
        logger.warn('[FileUploader] reading the PDF text failed:', err);
        return '';
    }
}

/**
 * Orchestra / Instrumental Part als PDF hochgeladen (egal über welches Ablagefeld): Stimmen gleich erkennen —
 * ein Instrument → eintragen, mehrere → Aufteilen-Fenster (src/core/orchestra-parts.js, 13.11.2026).
 */
async function autoOrchestraParts(file) {
    try {
        if (!/\.pdf$/i.test(file.FileName || '')) return;
        const types = dataService.get('FileTypes') || await dataService.load('FileTypes').catch(() => []);
        const ft = (types || []).find(t => String(t.TypeID ?? t.id) === String(file.FileTypes));
        if (!/^(orchestra|instrumental part)$/i.test(String(ft?.Type || ''))) return;
        // Abwarten (16.11.2026): sonst zeichnet der Scores-Dialog die Liste neu, bevor die Datei
        // umbenannt ist → alter Name, „Instrument?" und 404 beim Öffnen.
        const m = await import('/src/core/orchestra-parts.js');
        await m.openSplit(file, () => window.dispatchEvent(new CustomEvent('filesData-updated')), { auto: true });
    } catch (e) { logger.warn('[FileUploader] orchestra parts', e); }
}

/**
 * Eine Datei an ein Werk hängen: SHA-1 → Duplikat-Prüfung → Direkt-Upload zu Drive → attach.
 * @param {File} file
 * @param {object} o { workId, fileTypeId, title, signal, onProgress({phase,percent}),
 *                     onDuplicate(candidates) → Promise<boolean> (true = trotzdem anhängen) }
 * @returns {Promise<{filesId, filename, typeId, row}|null>} null = abgebrochen (Duplikat)
 */
export async function uploadFileToWork(file, { workId, fileTypeId = null, title = '', signal, onProgress, onDuplicate } = {}) {
    const report = (phase, percent) => { try { onProgress?.({ phase, percent }); } catch { /* nur Anzeige */ } };
    if (isConvertibleImage(file)) {
        report('convert', 0);
        try { file = await imageFileToPdf(file); }
        catch (err) { logger.warn('[FileUploader] image → PDF failed, uploading the image as is:', err); }
    }
    report('hash', 0);
    const sha1 = await computeSha1(file, { signal, onProgress: e => report('hash', Math.round(e.percent * 0.1)) });

    report('check', 10);
    const dups = await findWorksWithSameFile(sha1, workId, { signal });
    if (dups.length && onDuplicate && !(await onDuplicate(dups))) return null;

    let staged = null;
    try {
        staged = await uploadToDrive(file, {
            sha1, signal,
            onProgress: e => report(e.phase === 'finish' ? 'finish' : 'upload', 10 + Math.round(e.percent * 0.85)),
        });
        report('attach', 97);
        const res = await attachStagedFile(staged.fileId, workId, fileTypeId, title);
        const row = res.file || {};
        const id = row.id ?? row.FilesID;
        // attach schreibt direkt (nicht über db-proxy) → Cache gezielt ergänzen.
        dataService.addLocalRecord('Files', {
            ...row,
            id, FilesID: id,
            WorksID: Number(row.WorksID ?? workId),
            FileTypes: row.FileTypes != null ? Number(row.FileTypes) : (fileTypeId != null ? Number(fileTypeId) : null),
            FileName: row.FileName || res.fileName,
            FilePath: row.FilePath || res.fileName,
        });
        window.dispatchEvent(new CustomEvent('filesData-updated'));
        // Im Scores-Fenster gewählte Besetzung (13.12.2026, src/core/work-scorings.js) — vor dem Aufteilen,
        // damit die aufgeteilten Stimmen die Fassung erben
        try { const ws = await import('/src/core/work-scorings.js'); await ws.assignUploadedFile(workId, id); } catch { /* Zuordnung optional */ }
        report('parts', 99);
        await autoOrchestraParts({ ...row, id, FilesID: id, FileName: row.FileName || res.fileName, FileTypes: row.FileTypes ?? fileTypeId });
        report('done', 100);
        return { filesId: id, filename: res.fileName || row.FileName, typeId: fileTypeId, row };
    } catch (err) {
        // Hochgeladen, aber nicht angehängt → Staging-Datei nicht liegen lassen.
        if (staged?.fileId) discardStagedFile(staged.fileId).catch(() => {});
        throw err;
    }
}

// Inject CSS once
function injectCSS() {
    if (document.getElementById('file-uploader-css')) return;
    const style = document.createElement('style');
    style.id = 'file-uploader-css';
    style.textContent = `
        .file-uploader-dropzone {
            border: 2px dashed #ccc;
            border-radius: 8px;
            padding: 24px;
            text-align: center;
            cursor: pointer;
            transition: all 0.2s ease;
            background: #fafafa;
        }
        .file-uploader-dropzone:hover {
            border-color: #7c3aed;
            background: #f5f3ff;
        }
        .file-uploader-dropzone.drag-over {
            border-color: #7c3aed;
            background: #ede9fe;
            transform: scale(1.02);
        }
        .file-uploader-dropzone.uploading {
            pointer-events: none;
            opacity: 0.7;
        }
        .file-uploader-icon {
            font-size: 32px;
            margin-bottom: 8px;
        }
        .file-uploader-text {
            color: #666;
            font-size: 14px;
            margin-bottom: 4px;
        }
        .file-uploader-hint {
            color: #999;
            font-size: 12px;
        }
        .file-uploader-progress {
            margin-top: 12px;
            display: none;
        }
        .file-uploader-progress.active {
            display: block;
        }
        .file-uploader-progress-bar {
            height: 4px;
            background: #e0e0e0;
            border-radius: 2px;
            overflow: hidden;
        }
        .file-uploader-progress-fill {
            height: 100%;
            background: #7c3aed;
            width: 0%;
            transition: width 0.3s ease;
        }
        .file-uploader-status {
            margin-top: 6px;
            font-size: 12px;
            color: #666;
        }
        .file-uploader-status.success {
            color: #16a34a;
        }
        .file-uploader-status.error {
            color: #dc2626;
        }
        .file-uploader-type-row {
            display: flex;
            align-items: center;
            gap: 8px;
            justify-content: flex-end;
        }
        .file-uploader-type-row label {
            font-size: 12px;
            color: #666;
        }
        .file-uploader-type-row select {
            padding: 6px 10px;
            border: 1px solid #ddd;
            border-radius: 4px;
            font-size: 13px;
            background: #fff;
        }
        /* Nachfrage nach dem Ablegen: welche Dateien, welcher Typ. */
        .file-uploader-confirm[hidden] { display: none; }
        .file-uploader-confirm {
            border: 1px solid #e5e7eb;
            border-radius: 8px;
            padding: 12px 14px;
            background: #fafafa;
        }
        .file-uploader-confirm-head {
            font-size: 12px;
            font-weight: 600;
            color: #6b7280;
            text-transform: uppercase;
            letter-spacing: .03em;
            margin-bottom: 8px;
        }
        .file-uploader-picked {
            display: flex;
            flex-direction: column;
            gap: 6px;
            margin-bottom: 10px;
        }
        /* Eine Zeile je Datei: Name links, Typ rechts — auch bei einer einzelnen Datei. */
        .file-uploader-pick {
            display: flex;
            align-items: center;
            gap: 8px;
            background: #fff;
            border: 1px solid #e5e7eb;
            border-radius: 6px;
            padding: 6px 8px;
        }
        .file-uploader-pick-name {
            flex: 1;
            min-width: 0;
            font-size: 12.5px;
            color: #374151;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .file-uploader-pick-hint { flex-shrink: 0; font-size: 12px; color: #16a34a; }
        .file-uploader-pick-type {
            flex-shrink: 0;
            padding: 4px 8px;
            border: 1px solid #d1d5db;
            border-radius: 5px;
            font-size: 12.5px;
            background: #fff;
            max-width: 45%;
        }
        .file-uploader-btn {
            padding: 6px 12px;
            border: 1px solid #d1d5db;
            border-radius: 6px;
            background: #fff;
            font-size: 13px;
            cursor: pointer;
        }
        .file-uploader-btn:hover { background: #f3f4f6; }
        .file-uploader-btn.is-go {
            background: #7c3aed;
            border-color: #7c3aed;
            color: #fff;
        }
        .file-uploader-btn.is-go:hover { background: #6d28d9; }
        /* Kompakt: eingebettet unter einer Dateiliste, nicht als eigener Dialog. */
        .file-uploader-compact .file-uploader-dropzone { padding: 14px; }
        .file-uploader-compact .file-uploader-icon { font-size: 22px; margin-bottom: 4px; }
        .file-uploader-compact .file-uploader-text { font-size: 13px; }
        .file-uploader-hidden-input {
            display: none;
        }
        .file-uploader-dup {
            margin-top: 12px;
            padding: 10px 12px;
            border: 1px solid var(--amber, #f59e0b);
            background: var(--amber-bg, #fffbeb);
            color: var(--amber-text, #92400e);
            border-radius: 8px;
            font-size: 13px;
            text-align: left;
        }
        .file-uploader-dup[hidden] { display: none !important; }
        .file-uploader-dup ul { margin: 6px 0 8px; padding-left: 18px; }
        .file-uploader-dup a { color: inherit; font-weight: 600; }
        .file-uploader-dup-actions { display: flex; gap: 8px; justify-content: flex-end; }
    `;
    document.head.appendChild(style);
}

const esc = s => {
    const d = document.createElement('div');
    d.textContent = s || '';
    return d.innerHTML;
};

/**
 * Create a file uploader with drag & drop
 * @param {Object} config
 * @param {HTMLElement} config.container - Container element for the uploader
 * @param {number} config.workId - WorksID for the upload
 * @param {string} config.title - Work title (for filename)
 * @param {Array} config.fileTypes - Array of {TypeID, Type} objects
 * @param {Array} config.allowedTypes - Array of allowed type names ['Full Score', 'Octavo', etc.]
 * @param {number} config.defaultTypeId - Default file type ID
 * @param {string} config.accept - File accept attribute (default: '.pdf,.jpg,.png')
 * @param {Function} config.onUploadComplete - Callback after successful upload
 * @param {Function} config.onError - Callback on error
 * @param {string} config.accentColor - Accent color for hover states (default: '#7c3aed')
 */
export function createFileUploader(config) {
    const {
        container,
        workId,
        title,
        fileTypes = [],
        allowedTypes = [],
        excludeTypes = [],
        defaultTypeId = 2,
        accept = '.pdf,.jpg,.png,.dorico,.mid,.midi,.musicxml,.xml,.mxl',
        onUploadComplete,
        onError,
        accentColor = '#7c3aed'
    } = config;

    injectCSS();

    // Filter and sort file types (exclude single-upload types that already have a file)
    const allowedKeys = allowedTypes.map(fileTypeKey);
    const excludeKeys = excludeTypes.map(fileTypeKey);
    const filteredTypes = fileTypes
        .filter(ft => ft.Type && (allowedKeys.length === 0 || allowedKeys.includes(fileTypeKey(ft.Type))))
        .filter(ft => !excludeKeys.includes(fileTypeKey(ft.Type)))
        .sort((a, b) => {
            if (allowedKeys.length === 0) return 0;
            return allowedKeys.indexOf(fileTypeKey(a.Type)) - allowedKeys.indexOf(fileTypeKey(b.Type));
        });

    // Build type options HTML — FileTypes-PK heißt je nach Loader id oder TypeID
    const ftId = (ft) => ft.id ?? ft.TypeID ?? ft.FileTypesID;
    const typeOptionsHtml = filteredTypes
        .map(ft => `<option value="${ftId(ft)}"${ftId(ft) === defaultTypeId ? ' selected' : ''}>${esc(ft.Type)}</option>`)
        .join('');

    // Der Dateityp wird erst NACH dem Ablegen abgefragt, also muss der Datei-Dialog von
    // vornherein alles annehmen, was irgendein Typ erlaubt (inkl. Audio).
    const AUDIO_ACCEPT = '.mp3,.m4a,.wav,.ogg,.aac,.mp4,.m4v,.mov,.webm';
    const acceptAll = accept + ',' + AUDIO_ACCEPT.split(',').filter(e => !accept.includes(e)).join(',');

    // Create uploader HTML
    container.innerHTML = `
        <div class="file-uploader-dropzone" id="dropzone">
            <div class="file-uploader-icon">📄</div>
            <div class="file-uploader-text">Drop files here or click to select</div>
            <div class="file-uploader-hint">PDF, JPG, PNG, Dorico accepted — no size limit</div>
            <div class="file-uploader-progress" id="progress">
                <div class="file-uploader-progress-bar">
                    <div class="file-uploader-progress-fill" id="progress-fill"></div>
                </div>
                <div class="file-uploader-status" id="status">Uploading...</div>
            </div>
        </div>
        ${filteredTypes.length > 0 ? `
        <div class="file-uploader-confirm" id="confirm-panel" hidden>
            <div class="file-uploader-confirm-head">Which type is this?</div>
            <div class="file-uploader-picked" id="picked-files"></div>
            <div class="file-uploader-type-row">
                <button type="button" class="file-uploader-btn" id="pick-cancel">Cancel</button>
                <button type="button" class="file-uploader-btn is-go" id="pick-go">Upload</button>
            </div>
        </div>
        ` : ''}
        <div class="file-uploader-dup" id="dup-panel" hidden></div>
        <input type="file" class="file-uploader-hidden-input" id="file-input" multiple accept="${acceptAll}">
    `;

    // Apply accent color
    const style = document.createElement('style');
    style.textContent = `
        #${container.id} .file-uploader-dropzone:hover,
        #${container.id} .file-uploader-dropzone.drag-over {
            border-color: ${accentColor};
        }
        #${container.id} .file-uploader-dropzone.drag-over {
            background: ${accentColor}15;
        }
        #${container.id} .file-uploader-progress-fill {
            background: ${accentColor};
        }
    `;
    container.appendChild(style);

    const dropzone = container.querySelector('#dropzone');
    const fileInput = container.querySelector('#file-input');
    const progress = container.querySelector('#progress');
    const progressFill = container.querySelector('#progress-fill');
    const statusEl = container.querySelector('#status');
    const hintEl = container.querySelector('.file-uploader-hint');
    const dupPanel = container.querySelector('#dup-panel');
    let abortCtrl = null;

    /** Warnung „Datei hängt schon an …" im Uploader; true = trotzdem anhängen. */
    function askDuplicate(file, candidates) {
        return new Promise(resolve => {
            const own = candidates.filter(c => String(c.workId) === String(config.workId));
            const others = candidates.filter(c => String(c.workId) !== String(config.workId));
            const item = c => `<li><a href="#" data-open-work="${escapeHtml(String(c.workId))}">${escapeHtml(c.title || 'Untitled')}</a>`
                + `${c.composer ? ' — ' + escapeHtml(c.composer) : ''}${c.category ? ` <small>(${escapeHtml(c.category)})</small>` : ''}`
                + `${c.parentTitle ? ` <small>in “${escapeHtml(c.parentTitle)}”</small>` : ''}</li>`;
            dupPanel.innerHTML = `
                <strong>⚠ “${escapeHtml(file.name)}” is already in the archive.</strong>
                ${own.length ? '<div>This exact file is already attached to this work.</div>' : ''}
                ${others.length ? `<div>The same file belongs to:</div><ul>${others.map(item).join('')}</ul>` : ''}
                <div class="file-uploader-dup-actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-dup="cancel">Cancel</button>
                    <button type="button" class="btn btn-primary btn-sm" data-dup="attach">Attach anyway</button>
                </div>`;
            dupPanel.hidden = false;
            const done = (val) => { dupPanel.hidden = true; dupPanel.innerHTML = ''; dupPanel.onclick = null; resolve(val); };
            dupPanel.onclick = async (e) => {
                const link = e.target.closest('[data-open-work]');
                if (link) {
                    e.preventDefault();
                    const { openWorkDetailById } = await import('/src/core/ModalLayoutRenderer.js');
                    openWorkDetailById(link.dataset.openWork);
                    return;
                }
                const btn = e.target.closest('[data-dup]');
                if (btn) done(btn.dataset.dup === 'attach');
            };
            if (abortCtrl) abortCtrl.signal.addEventListener('abort', () => done(false), { once: true });
        });
    }

    if (hintEl) hintEl.textContent = `${accept.split(',').map(a => a.replace('.', '').toUpperCase()).join(', ')}, MP3, MP4 accepted — no size limit`;

    // ── Abgelegt → Typ abfragen → hochladen ──────────────────────────────────
    // Jede Datei bekommt ihre eigene Typ-Auswahl (auch bei nur einer Datei und auch, wenn
    // nur ein Typ erlaubt ist) — der Typ laesst sich hier vor dem Hochladen noch aendern.
    const confirmPanel = container.querySelector('#confirm-panel');
    const pickedEl = container.querySelector('#picked-files');
    let pendingFiles = [];

    function askForType(files) {
        if (!confirmPanel) { handleFiles(files); return; }   // keine Typen hinterlegt
        pendingFiles = files;
        // Audio/Video: Stimme im Namen („03. Soprano.mp3") → „Rehearsal Track", sonst „Recording".
        // MIDI und MusicXML (.musicxml/.xml/.mxl) sind immer „Midi" (Übe-Dateien für den Stimmen-Player).
        const typeByName = name => filteredTypes.find(ft => fileTypeKey(ft.Type) === fileTypeKey(name));
        // .dorico ist immer „Dorico“ — auch in Rubriken, die den Typ sonst nicht anbieten.
        const mediaType = f => {
            if (/\.dorico$/i.test(f.name)) return doricoType();
            if (/\.(midi?|musicxml|xml|mxl)$/i.test(f.name)) return typeByName('Midi') || null;
            if (!/\.(mp3|m4a|wav|ogg|aac|mp4|m4v|mov|webm)$/i.test(f.name)) return null;
            const isPart = /\b(sopran[oi]?|alt[oi]?|tenor[ei]?|bass[oi]?|bar[iy]tone?|piano only|balanced voices?)\b/i.test(f.name)
                && !/\b(full|complete|performance|entire)\b/i.test(f.name);
            return (isPart && typeByName('Rehearsal Track')) || typeByName('Recording');
        };
        // PDF & Co.: Typ aus dem Verlags-Dateinamen vorschlagen („…-Inst Parts.pdf", „…-Choral.pdf") —
        // nur, wenn die Rubrik diesen Typ anbietet; sonst bleibt der Standardtyp (01.12.2026).
        const nameType = f => {
            const guess = fileTypeFromFileName(f.name);
            return guess ? (typeByName(guess) || null) : null;
        };
        const optionsFor = f => {
            const t = mediaType(f) || nameType(f);
            if (!t) return typeOptionsHtml;
            const base = typeOptionsHtml.replace(' selected', '');
            return filteredTypes.includes(t)
                ? base.replace(`value="${ftId(t)}"`, `value="${ftId(t)}" selected`)
                : base + `<option value="${ftId(t)}" selected>${esc(t.Type)}</option>`;
        };
        pickedEl.innerHTML = files.map((f, i) => `
            <div class="file-uploader-pick">
                <span class="file-uploader-pick-name" title="${escapeHtml(f.name)}">📄 ${esc(f.name)}</span>
                <span class="file-uploader-pick-hint" data-hint="${i}"></span>
                <select class="file-uploader-pick-type" data-i="${i}">${optionsFor(f)}</select>
            </div>`).join('');
        confirmPanel.hidden = false;
        dropzone.hidden = true;
        pickedEl.querySelector('select')?.focus();
        analyseContents(files, f => !mediaType(f) && !nameType(f), typeByName);
    }

    /**
     * PDFs, deren Name nichts verrät, lesen und den Typ aus dem Inhalt vorschlagen (14.12.2026):
     * viele Instrumente → Full Score, Chorstimmen → Octavo, ein Instrument → Instrumental Part.
     * Ändert nur Auswahlfelder, die der Nutzer noch nicht angefasst hat; „Upload" wartet solange.
     */
    async function analyseContents(files, needs, typeByName) {
        const todo = files.map((f, i) => ({ f, i })).filter(({ f }) => /\.pdf$/i.test(f.name) && needs(f));
        if (!todo.length) return;
        const goBtn = container.querySelector('#pick-go');
        const touched = new Set();
        pickedEl.addEventListener('change', e => { const i = e.target?.dataset?.i; if (i != null) touched.add(String(i)); });
        if (goBtn) { goBtn.disabled = true; goBtn.dataset.label ||= goBtn.textContent; goBtn.textContent = 'Analysing…'; }
        const hint = (i, t) => { const h = pickedEl.querySelector(`[data-hint="${i}"]`); if (h) h.textContent = t; };
        todo.forEach(({ i }) => hint(i, '🔍'));
        const stop = setTimeout(() => { if (goBtn) { goBtn.disabled = false; goBtn.textContent = goBtn.dataset.label; } }, 15000);
        await Promise.all(todo.map(async ({ f, i }) => {
            const guess = fileTypeFromPdfText(await readPdfText(f));
            const t = guess ? typeByName(guess) : null;
            const sel = pickedEl.querySelector(`.file-uploader-pick-type[data-i="${i}"]`);
            if (!t || !sel || touched.has(String(i))) { hint(i, ''); return; }
            const id = String(ftId(t));
            if (![...sel.options].some(o => o.value === id)) sel.insertAdjacentHTML('beforeend', `<option value="${id}">${esc(t.Type)}</option>`);
            sel.value = id;
            hint(i, '✓');
            sel.title = 'Recognised from the contents of the PDF';
        }));
        clearTimeout(stop);
        if (goBtn) { goBtn.disabled = false; goBtn.textContent = goBtn.dataset.label; }
    }

    /** Typ „Dorico“ aus allen Dateitypen (nicht nur den erlaubten der Rubrik). */
    function doricoType() {
        return fileTypes.find(ft => fileTypeKey(ft.Type) === 'dorico') || null;
    }

    /** Gewaehlter Typ der i-ten Datei aus der Nachfrage. */
    function pickedTypeId(i) {
        const sel = pickedEl?.querySelector(`.file-uploader-pick-type[data-i="${i}"]`);
        return sel ? parseInt(sel.value, 10) : defaultTypeId;
    }

    function cancelPick() {
        pendingFiles = [];
        if (confirmPanel) confirmPanel.hidden = true;
        dropzone.hidden = false;
        fileInput.value = '';
    }

    container.querySelector('#pick-cancel')?.addEventListener('click', cancelPick);
    container.querySelector('#pick-go')?.addEventListener('click', () => {
        const files = pendingFiles;
        const types = files.map((_, i) => pickedTypeId(i));
        pendingFiles = [];
        if (confirmPanel) confirmPanel.hidden = true;
        dropzone.hidden = false;
        if (files.length) handleFiles(files, types);
    });

    // Click to open file dialog
    dropzone.addEventListener('click', () => {
        if (!dropzone.classList.contains('uploading')) {
            fileInput.click();
        }
    });

    // File input change
    fileInput.addEventListener('change', () => {
        if (fileInput.files.length > 0) {
            askForType([...fileInput.files]);
        }
    });

    // Drag & Drop events
    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
    });

    dropzone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
    });

    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');

        const files = [...e.dataTransfer.files];
        if (files.length > 0) {
            askForType(files);
        }
    });

    // Handle single or multiple files — types[i] ist der in der Nachfrage gewaehlte Typ.
    function handleFiles(files, types = []) {
        if (files.length === 1) uploadFile(files[0], types[0]);
        else uploadFilesSequentially(files, types);
    }

    // Sequential multi-file upload
    async function uploadFilesSequentially(files, types = []) {
        const total = files.length;
        let successCount = 0;
        abortCtrl = new AbortController();

        dropzone.classList.add('uploading');
        progress.classList.add('active');

        for (let i = 0; i < total; i++) {
            const file = files[i];
            statusEl.textContent = `Uploading ${i + 1}/${total}: ${file.name}`;
            statusEl.className = 'file-uploader-status';
            progressFill.style.width = `${((i) / total) * 100}%`;

            try {
                const r = await uploadSingleFile(file, ({ percent }) => {
                    progressFill.style.width = `${((i + percent / 100) / total) * 100}%`;
                }, types[i]);
                if (r) successCount++;
                progressFill.style.width = `${((i + 1) / total) * 100}%`;
            } catch (err) {
                if (err?.name === 'AbortError') break;
                logger.error(`[FileUploader] Failed ${file.name}:`, err);
                statusEl.textContent = `Failed: ${file.name} — ${err.message}`;
                statusEl.classList.add('error');
                await new Promise(r => setTimeout(r, 1500));
            }
        }

        progressFill.style.width = '100%';
        statusEl.textContent = `${successCount}/${total} files uploaded!`;
        statusEl.className = 'file-uploader-status';
        statusEl.classList.add('success');
        if (successCount && onUploadComplete) onUploadComplete({ count: successCount });

        setTimeout(() => resetUploader(), 2000);
    }

    // Prevent default drag behavior on document
    const preventDefaults = (e) => {
        e.preventDefault();
        e.stopPropagation();
    };
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
        dropzone.addEventListener(eventName, preventDefaults);
    });

    // Core upload for a single file — returns a promise, no UI reset.
    // null = vom Nutzer abgebrochen (Duplikat-Warnung).
    async function uploadSingleFile(file, onFileProgress, chosenTypeId = null) {
        const typeId = chosenTypeId || defaultTypeId;
        const typeObj = filteredTypes.find(t => ftId(t) === typeId) || fileTypes.find(t => ftId(t) === typeId);
        const typeName = typeObj ? typeObj.Type : 'Document';

        // Validate file type
        const ext = file.name.split('.').pop().toLowerCase();
        const currentAccept = fileInput.getAttribute('accept') || accept;
        const acceptedExts = currentAccept.split(',').map(a => a.replace('.', '').toLowerCase());
        if (!acceptedExts.includes(ext)) {
            throw new Error(`Invalid file type: .${ext}`);
        }

        const result = await uploadFileToWork(file, {
            workId: parseInt(config.workId, 10),
            fileTypeId: typeId || null,
            title: config.title || '',
            signal: abortCtrl?.signal,
            onProgress: onFileProgress,
            onDuplicate: (cands) => askDuplicate(file, cands),
        });
        return result ? { ...result, typeName } : null;
    }

    const PHASE_TEXT = { convert: 'Converting image to PDF…', hash: 'Checking file…', check: 'Checking the archive…', upload: 'Uploading to Google Drive…', finish: 'Finishing…', attach: 'Attaching to the work…', parts: 'Reading the instrument…', done: 'Done' };

    // Single-file upload with full UI feedback
    async function uploadFile(file, chosenTypeId = null) {
        dropzone.classList.add('uploading');
        progress.classList.add('active');
        progressFill.style.width = '0%';
        statusEl.textContent = 'Uploading...';
        statusEl.className = 'file-uploader-status';

        abortCtrl = new AbortController();
        try {
            const result = await uploadSingleFile(file, ({ phase, percent }) => {
                progressFill.style.width = `${percent}%`;
                statusEl.textContent = PHASE_TEXT[phase] ? `${PHASE_TEXT[phase]}${phase === 'upload' ? ` ${percent}%` : ''}` : 'Uploading…';
            }, chosenTypeId);
            if (!result) {                       // Duplikat-Warnung → abgebrochen
                statusEl.textContent = 'Upload cancelled';
                setTimeout(() => resetUploader(), 1200);
                return;
            }
            progressFill.style.width = '100%';
            statusEl.textContent = 'Upload complete!';
            statusEl.classList.add('success');

            if (onUploadComplete) onUploadComplete(result);

            setTimeout(() => resetUploader(), 1500);
        } catch (error) {
            if (error?.name === 'AbortError') { resetUploader(); return; }
            logger.error('[FileUploader] Upload error:', error);
            showError(error.message || 'Upload failed');
            if (onError) onError(error);
        }
    }

    function showError(message) {
        progressFill.style.width = '100%';
        progressFill.style.background = '#dc2626';
        statusEl.textContent = message;
        statusEl.classList.add('error');
        progress.classList.add('active');

        setTimeout(() => {
            resetUploader();
        }, 3000);
    }

    function resetUploader() {
        pendingFiles = [];
        if (confirmPanel) confirmPanel.hidden = true;
        dropzone.hidden = false;
        dropzone.classList.remove('uploading');
        progress.classList.remove('active');
        progressFill.style.width = '0%';
        progressFill.style.background = '';
        statusEl.textContent = '';
        statusEl.className = 'file-uploader-status';
        fileInput.value = '';
    }

    return {
        reset: resetUploader,
        /** Laufenden Upload abbrechen (Dialog geschlossen). */
        abort: () => { abortCtrl?.abort(); },
        isBusy: () => dropzone.classList.contains('uploading'),
        setWorkId: (id) => { config.workId = id; },
        setTitle: (t) => { config.title = t; }
    };
}

/**
 * Show upload modal with drag & drop
 * @param {Object} options
 * @param {number} options.workId - WorksID
 * @param {string} options.title - Work title
 * @param {Array} options.fileTypes - FileTypes data
 * @param {Array} options.allowedTypes - Allowed type names
 * @param {number} options.defaultTypeId - Default type ID
 * @param {string} options.accentColor - Modal accent color
 * @param {Function} options.onUploadComplete - Callback after upload
 * @param {Function} options.onClose - Callback when modal closes
 */
export function showUploadModal(options) {
    const {
        workId,
        title,
        fileTypes = [],
        allowedTypes = [],
        excludeTypes = [],
        defaultTypeId = 2,
        accentColor = '#7c3aed',
        onUploadComplete,
        onClose
    } = options;

    injectCSS();

    // Inject modal CSS
    if (!document.getElementById('upload-modal-css')) {
        const style = document.createElement('style');
        style.id = 'upload-modal-css';
        style.textContent = `
            /* Abdunklung liefert der modal-manager (gemeinsamer Backdrop); Position/4vh: components.css */
            .upload-modal-backdrop {
                position: fixed;
                inset: 0;
                display: none;
                align-items: center;
                justify-content: center;
                z-index: 1100;
            }
            .upload-modal-backdrop.modal-active { display: flex; }
            .upload-modal-box {
                background: var(--color-bg-elevated, #fff);
                border-radius: 12px;
                width: 420px;
                max-width: 90vw;
                box-shadow: 0 20px 60px rgba(0,0,0,0.3);
                overflow: hidden;
                /* Nie höher als das Overlay — sonst schneidet die Zentrierung die
                   Box bei vielen Dateien oben UND unten ab. Nur der Body scrollt. */
                max-height: 100%;
                display: flex;
                flex-direction: column;
            }
            .upload-modal-header {
                padding: 16px 20px;
                border-bottom: 1px solid #eee;
                display: flex;
                justify-content: space-between;
                align-items: center;
            }
            .upload-modal-header h3 {
                margin: 0;
                font-size: 16px;
                font-weight: 600;
            }
            .upload-modal-close {
                background: none;
                border: none;
                font-size: 24px;
                cursor: pointer;
                color: #666;
                padding: 0;
                line-height: 1;
            }
            .upload-modal-close:hover {
                color: #333;
            }
            .upload-modal-header {
                flex: 0 0 auto;
            }
            .upload-modal-body {
                padding: 20px;
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
            }
        `;
        document.head.appendChild(style);
    }

    const modal = document.createElement('div');
    modal.className = 'upload-modal-backdrop';
    modal.innerHTML = `
        <div class="upload-modal-box">
            <div class="upload-modal-header">
                <h3>Upload Document</h3>
                <button class="upload-modal-close">&times;</button>
            </div>
            <div class="upload-modal-body" id="uploader-container"></div>
        </div>
    `;

    document.body.appendChild(modal);

    const container = modal.querySelector('#uploader-container');
    container.id = 'uploader-' + Date.now();

    const uploader = createFileUploader({
        container,
        workId,
        title,
        fileTypes,
        allowedTypes,
        excludeTypes,
        defaultTypeId,
        accentColor,
        onUploadComplete: (result) => {
            if (onUploadComplete) onUploadComplete(result);
            setTimeout(() => closeModal(), 500);
        },
        onError: () => {}
    });

    let closed = false;
    function closeModal() {
        if (closed) return;
        modalManager.close(modal);          // → onClose räumt auf
    }
    function onClosed() {
        if (closed) return;
        closed = true;
        uploader.abort?.();                 // laufenden Upload abbrechen (Staging-Datei wird verworfen)
        modal.remove();
        if (onClose) onClose();
    }

    // Close button
    modal.querySelector('.upload-modal-close').onclick = closeModal;

    // modal-manager: ESC + X schließen, KEIN Schließen per Backdrop-Klick (Upload liefe sonst ins Leere).
    // Über einem offenen Dialog (Archiv-Detail) nicht noch einmal abdunkeln.
    modalManager.open(modal, {
        closeOnBackdrop: false,
        closeOnEsc: true,
        transparentBackdrop: modalManager.count > 0,
        onClose: onClosed,
    });

    return { close: closeModal, uploader };
}

export default { createFileUploader, showUploadModal };
