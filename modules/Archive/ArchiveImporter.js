/**
 * /modules/Archive/ArchiveImporter.js
 *
 * „Add to archive" — der EINE Weg, Werke ins Archiv zu bringen (seit 17.09.2026 auch der fruehere
 * „New work"-Assistent, src/components/NewWorkWizard.js, der dafuer entfallen ist).
 * Seit 13.09.2026 (Phase 2 „Complete → Upload") macht der Import die Werke FERTIG — sie muessen
 * nicht mehr durch Complete.
 *
 * Zwei Einstiege auf dem Startbildschirm:
 *   • EINE Datei (Solo): keine Tabelle — Fortschritt als Karte, danach oeffnet das Review direkt;
 *     nach „Create work" schliesst das Fenster und das neue Werk oeffnet sich im Werk-Dialog.
 *     Vor dem Upload: SHA-1 im Browser → gleiche Datei schon im Archiv? (Cancel / Continue / Open).
 *   • MEHRERE Dateien: Tabelle + Review nacheinander, „Done" wartet auf laufende Importe und schliesst.
 *   Alles geht direkt zu Google Drive — den frueheren Server-Ordner /church/scores (samt
 *   „Import from server folder", Voranalyse und „Check later") gibt es seit 18.09.2026 nicht mehr.
 *
 * Ablauf je Datei:
 *   1. Dateien waehlen → je Datei DIREKT zu Google Drive (DriveDirectUpload.uploadToDrive, Staging
 *      „_incoming", Fortschritt/Stopp/Wiederholen je Zeile, kein 8-MB-Limit) → fetch_temp (Temp-Kopie
 *      auf dem Server) → analyze (KI-Basics + Duplikate, grosse Dateien vorher verkleinert,
 *      als Hintergrund-Job).
 *   2. Tabelle: Status je Datei, Duplikat-Warnung, „Review".
 *   3. Review: Vorschau (drehen / Seiten loeschen → edit_temp auf der Temp-Kopie), Duplikat-Box
 *      (Werk oeffnen / Datei anhaengen / trotzdem anlegen / ueberspringen), Werk-Formular
 *      (src/core/archive-completion/work-form.js: Felder + Pflicht je Kategorie, Favorit/Bad,
 *      Sonntage), Modus Einzelwerk / Sammelband (openPiecesEditor draft) / Abschnitte.
 *   4. Import im Hintergrund (runServerJob): Server verschiebt die Staging-Datei ins Werk, legt
 *      Werk/Stuecke mit allen Feldern an (Completed = 1, leere Pflichtfelder nur als Hinweis).
 *   5. „Done": auf laufende Importe warten, Caches neu laden, kurze Meldung, Fenster zu
 *      (keine Zusammenfassungs-Seite mehr, seit 18.09.2026).
 */

import { logger } from '/src/core/logger.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml, normalizeText } from '/src/core/utils.js';
import { confirm as confirmDialog } from '/src/core/confirmDialog.js';
import { categoryParentName, categoryId as catId, categoryDisplayLabel } from '/src/core/archive-helpers.js';
import { computeSha1, uploadToDrive, fetchStagedTemp, discardStagedFile } from '/src/components/DriveDirectUpload.js';
import { postArchive, runServerJob } from '/src/core/archive-completion/server-jobs.js';
import { createWorkForm, FIELD_LABELS } from '/src/core/archive-completion/work-form.js';
import { openPiecesEditor, scorePreviewHtml, mountScorePreview, cachedPdfBytes } from '/src/core/archive-completion/pieces-editor.js';
import { matchComposerId, matchTuneId } from '/src/core/archive-completion/matching.js';
import { composerLabel } from '/src/core/archive-completion/options.js';
import { suggestAdhoc, applyOccasions } from '/src/core/archive-completion/occasion-panel.js';
import { openPdfCropModal } from '/src/components/PdfCropRotate.js';
import { fileTypeKey } from '/src/core/file-type-names.js';

const API = '/api/archive-import.php';
const DUP_API = '/api/archive-duplicates.php';

/** Hoechstens so viele Dateien gleichzeitig hochladen / vorbereiten / analysieren. */
const UPLOAD_CONCURRENCY = 2;
const MAX_FILES = 50;
/** So viele Server-Ordner-PDFs holt ein Klick auf „Import from server folder" in die Liste. */
const FOLDER_BATCH = 50;
const LS_SERVER_CAT = 'archiveImporter.serverCategory';   // zuletzt gewaehlte Kategorie beim Server-Import
/** Wie lange „Finishing imports…" hoechstens stehen bleibt (danach laeuft es im Hintergrund weiter). */
const FINISH_TIMEOUT_MS = 120000;

const FINAL = new Set(['imported', 'attached', 'overwritten', 'skipped', 'removed']);
const REASON_LABELS = {
    same_file: 'identical file',
    same_title_composer: 'same title & composer',
    same_opus_composer: 'same opus no. & composer',
    similar_title: 'similar title',
    same_hymn_edition: 'another edition of this hymn',
};

/**
 * Stile des Importers (und der Vorschau/Formulare, completion.css) laden. Liefert ein Promise, das
 * aufgeloest ist, sobald die Datei(en) da sind — das Fenster geht erst dann auf, sonst blitzt es beim
 * ERSTEN Oeffnen ohne Layout auf. Spaetestens nach 4 s geht es trotzdem weiter (Netzfehler).
 */
let importerCssReady = null;
export function ensureImporterCss() {
    if (importerCssReady) return importerCssReady;
    const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
    const load = (id, href) => new Promise((resolve) => {
        const have = document.getElementById(id);
        if (have) { if (have.sheet) resolve(); else { have.addEventListener('load', resolve, { once: true }); have.addEventListener('error', resolve, { once: true }); } return; }
        const link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        link.href = `${href}?v=${v}`;
        link.onload = link.onerror = () => resolve();
        document.head.appendChild(link);
    });
    importerCssReady = Promise.race([
        Promise.all([
            load('aim-css', '/modules/Archive/ArchiveImporter.css'),
            load('archive-completion-css', '/src/core/archive-completion/completion.css'),
        ]),
        new Promise(r => setTimeout(r, 4000)),
    ]);
    return importerCssReady;
}

const isAbort = (e) => !!e && (e.name === 'AbortError' || e.aborted === true || /abort/i.test(e.message || ''));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((b || 0) / 1024))} KB`);
/** Titel-Vorschlag aus dem Dateinamen (ohne KI). */
const titleFromFilename = (n) => String(n || '').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();

/**
 * Overlay oeffnen: an body haengen, ueber den modal-manager (Backdrop, ESC, Stapel, 4vh).
 * Alles Aufraeumen gehoert in onClose — es laeuft bei X, ESC und programmatischem Schliessen.
 * @returns {() => void} close
 */
function openLayer(el, { onClose, closeOnEsc = true } = {}) {
    // Overlay-Grundform inline (wie NewWorkWizard): beim ERSTEN Oeffnen ist ArchiveImporter.css noch
    // nicht geladen — ohne position:fixed laege das Overlay hinter der grauen Abdunklung des
    // modal-managers, und clampIntoView hielte es fuer ein Box-Modal und verschoebe es.
    el.style.position = 'fixed';
    el.style.inset = '0';
    el.style.display = 'flex';
    el.style.justifyContent = 'center';
    document.body.appendChild(el);
    modalManager.open(el, {
        closeOnBackdrop: false,
        closeOnEsc,
        // Eigene Geometrie aus dem CSS behalten (wie „Add to archive" selbst) statt fester Pixel-Maße
        // des Fensters darunter — sonst waechst z. B. das Review nicht mit, wenn man das
        // Browserfenster nachtraeglich vergroessert.
        anchorToPrevious: false,
        onClose: () => {
            try { onClose?.(); } catch (err) { logger.error('[ArchiveImporter] onClose failed', err); }
            el.remove();
        },
    });
    return () => modalManager.close(el);
}

let importerOpening = false;
export function openArchiveImporter(opts = {}) {
    // Doppel-Oeffnen (Doppelklick auf den Knopf) verhindern.
    if (document.querySelector('.aim-backdrop.aim-main') || importerOpening) return;
    // Erst die Stile laden (im Hintergrund), dann das Fenster oeffnen — nie ohne Layout.
    importerOpening = true;
    ensureImporterCss().then(() => { importerOpening = false; openArchiveImporterNow(opts); });
}

function openArchiveImporterNow(opts = {}) {
    if (document.querySelector('.aim-backdrop.aim-main')) return;

    let { categories = [], composers = [], works = [], files = [], fileTypes = [], onComplete } = opts;
    let tunes = dataService.get('Tunes') || [];
    let languages = dataService.get('Language') || [];
    let hymnals = dataService.get('Hymnals') || [];
    let lookups = null;
    let occasionCatalog = [];
    let rows = [];
    let rowSeq = 0;
    const createdWorks = [];
    const bgTasks = [];       // laufende Importe (finish wartet darauf — endlich lang)
    const enrichTasks = [];   // Sonntage je Stueck, GIA-Aufnahme (darauf wartet niemand)
    const uploadQueue = [];
    let activeUploads = 0;
    let refreshQueued = false;
    let closed = false;
    let view = 'start';       // 'start' | 'table' | 'finishing' | 'closing'
    // Solo: EINE Datei bzw. „ohne Datei" — statt Tabelle eine Fortschrittskarte, Review oeffnet direkt,
    // nach dem Anlegen schliesst das Fenster und das Werk oeffnet sich (wie der fruehere „New work").
    let solo = null;

    // ── Stammdaten nachladen (Tunes/Sprachen braucht das Formular) ──
    Promise.all([dataService.load('Tunes'), dataService.load('Language'), dataService.load('Hymnals')])
        .then(([t, l, h]) => { tunes = t || tunes; languages = l || languages; hymnals = h || hymnals; })
        .catch(err => logger.warn('[ArchiveImporter] tunes/languages/hymnals', err));

    // ── Haupt-Overlay ──
    const backdrop = document.createElement('div');
    backdrop.className = 'aim-backdrop aim-main';
    backdrop.innerHTML = `
        <div class="aim-modal" role="dialog" aria-label="Add to archive">
            <div class="aim-head"><h3>Add to archive</h3><button type="button" class="aim-x" title="Close">&times;</button></div>
            <div class="aim-body" data-body></div>
            <div class="aim-foot" data-foot hidden></div>
        </div>`;
    const body = backdrop.querySelector('[data-body]');
    const foot = backdrop.querySelector('[data-foot]');
    openLayer(backdrop, { closeOnEsc: false, onClose: cleanup });
    backdrop.querySelector('.aim-x').onclick = () => requestClose();

    // ESC am Haupt-Overlay: nur wenn es oben liegt — mit Rueckfrage, falls noch Arbeit offen ist.
    const onKey = (e) => {
        if (e.key !== 'Escape' || closed) return;
        const top = modalManager.stack?.[modalManager.stack.length - 1]?.element;
        if (top !== backdrop || document.querySelector('.cbe-overlay, #occ-ed-overlay')) return;
        e.preventDefault();
        requestClose();
    };
    // Capture-Phase: hier ist das Review o. ae. noch das oberste Fenster — der modal-manager
    // schliesst es erst danach (Bubble). Sonst liefe ein ESC durch bis zum Haupt-Overlay.
    document.addEventListener('keydown', onKey, true);

    async function requestClose() {
        if (closed) return;
        const open = rows.filter(r => !FINAL.has(r.status) && (r.status !== 'importing' && r.status !== 'attaching') && r.status !== 'unknown'
            && (r.stagedFileId || r.tempFile || r.file));
        const importing = rows.filter(r => (r.status === 'importing' || r.status === 'attaching')).length;
        if (open.length || importing) {
            const ok = await confirmDialog({
                title: 'Close the import?',
                message: open.length ? (solo ? 'The new work has not been created yet.' : `${plural(open.length, 'file')} ${open.length === 1 ? 'is' : 'are'} not imported yet.`) : 'Imports are still running.',
                details: `${open.length ? 'Uploaded copies of files that are not imported are discarded. ' : ''}${importing ? `${plural(importing, 'import')} keep running on the server.` : ''}`,
                confirmText: 'Close', cancelText: 'Keep working', danger: open.length > 0,
            });
            if (!ok) return;
        }
        modalManager.close(backdrop);
    }

    function cleanup() {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        uploadQueue.length = 0;
        const temps = [];
        for (const r of rows) {
            r.abort?.abort();
            if (FINAL.has(r.status) || (r.status === 'importing' || r.status === 'attaching') || r.status === 'unknown') continue;
            if (r.stagedFileId) discardStagedFile(r.stagedFileId).catch(() => {});
            if (r.tempFile) temps.push(r.tempFile);
        }
        if (temps.length) postArchive({ action: 'delete_temp', temp_files: temps }).catch(() => {});
        if (createdWorks.length || refreshQueued) {
            // Ohne „Done" geschlossen: Caches trotzdem frisch laden, bevor das Archiv neu zeichnet.
            (view === 'closing' ? Promise.resolve() : reloadCaches()).finally(() => onComplete?.(createdWorks));
        }
    }

    // ── Stammdaten ──
    let lookupsLoading = null;
    function loadLookups() {
        lookupsLoading ||= fetchLookups();
        return lookupsLoading;
    }
    async function fetchLookups() {
        try {
            const r = await fetch(`${API}?action=lookups`, { credentials: 'same-origin' });
            lookups = r.ok ? await r.json() : null;
        } catch (e) { lookups = null; }
        if (!lookups) lookupsLoading = null;   // naechster Aufruf versucht es erneut
        lookups ||= { default_filetype: 6 };
        try {
            const r = await fetch('/api/occasion-suggest.php?action=occasions', { credentials: 'same-origin' });
            occasionCatalog = r.ok ? ((await r.json()).occasions || []) : [];
        } catch (e) { occasionCatalog = []; }
        return lookups;
    }

    /** KI fuer diese Instanz eingerichtet? Ohne: kein Analyse-Lauf, Felder von Hand (Lookups unbekannt → ja). */
    const aiOn = () => lookups?.ai_available !== false;

    const catById = (id) => categories.find(c => String(catId(c)) === String(id)) || null;
    const catName = (id) => (catById(id)?.Category || '').trim().toLowerCase();
    const catLabel = (id) => { const c = catById(id); return c ? categoryDisplayLabel(c).replace(/^↳\s*/, '') : '—'; };
    // Orgel-Rubrik (alle Unterrubriken) — dort gibt es keine Chor-Abschnitte.
    const isOrganFamily = (id) => { const c = catById(id); return !!c && (catName(id) === 'organ' || (categoryParentName(c) || '').toLowerCase() === 'organ'); };
    // Sonntags-Abgleich per KI: Chor, HymnTune und — seit 18.09.2026 — die ganze Liturgy-Familie
    // (Communion, Introit, Offertory, Gregorian Chant … sind an bestimmte Sonntage gebunden).
    // Bei Sammelbaenden bekommt nach dem Import jedes Stueck seinen eigenen Abgleich (runImport).
    const isLitCat = (id) => {
        const c = catById(id);
        if (!c) return false;
        const n = catName(id);
        return ['choir', 'hymntune'].includes(n) || (categoryParentName(c) || '').toLowerCase() === 'liturgy';
    };
    const isChoir = (id) => catName(id) === 'choir';
    /** Standard-Dateityp nach Rubrik (wie der Server, aiDefaultFileType): Chor → Octavo, HymnTune → Melody, sonst Full Score. */
    const fileTypeIdByName = (name) => {
        const f = fileTypes.find(x => fileTypeKey(x.Type || x.name) === name);
        return f ? Number(f.id ?? f.FileTypesID ?? f.FileTypeID) : null;
    };
    const defaultFileTypeFor = (catId) => {
        const want = { choir: 'chorsatz', hymntune: 'melodie' }[catName(catId)];
        return (want && fileTypeIdByName(want)) || lookups?.default_filetype || 6;
    };
    const ftOptions = (sel) => fileTypes.map(f => {
        const id = f.id ?? f.FileTypesID ?? f.FileTypeID;
        return `<option value="${escapeHtml(String(id))}"${String(id) === String(sel) ? ' selected' : ''}>${escapeHtml(f.Type || f.name || '')}</option>`;
    }).join('');
    const composerName = (id) => { const c = composers.find(x => String(x.ComposerID ?? x.id) === String(id)); return c ? composerLabel(c) : ''; };
    const tempThumbUrl = (r, page = 1, w = 900) => `${API}?action=temp_thumb&tempFile=${encodeURIComponent(r.tempFile)}&page=${page}&w=${w}${r.bust ? `&v=${r.bust}` : ''}`;

    async function openWork(workId, o = {}) {
        try {
            const { openWorkDetailById } = await import('/src/core/ModalLayoutRenderer.js');
            if (!(dataService.get('Works') || []).some(w => String(w.id ?? w.WorksID) === String(workId))) await dataService.load('Works', true);
            await openWorkDetailById(workId, o);
        } catch (err) {
            logger.error('[ArchiveImporter] open work failed', err);
            notify.error('Could not open the work');
        }
    }

    // ════════════════════════════════════════════════════════
    // START: Dropzone, Server-Ordner, Vorab-Analyse
    // ════════════════════════════════════════════════════════
    function showDropzone() {
        view = 'start';
        solo = null;
        body.innerHTML = `
            <div class="aim-drop" data-drop tabindex="0">
                <div class="aim-drop-icon">📄</div>
                <div class="aim-drop-title">Drag PDF files here or click to choose</div>
                <div class="aim-drop-hint aim-muted" data-drop-hint>${dropHint()}</div>
            </div>
            <input type="file" accept=".pdf,application/pdf" multiple hidden data-file>`;
        foot.hidden = true;
        const dz = body.querySelector('[data-drop]');
        const fi = body.querySelector('[data-file]');
        const pdfsOf = (list) => [...list].filter(f => /\.pdf$/i.test(f.name));
        dz.onclick = () => fi.click();
        dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
        dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('is-over'); });
        dz.addEventListener('dragleave', e => { e.preventDefault(); dz.classList.remove('is-over'); });
        dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('is-over'); addFiles(pdfsOf(e.dataTransfer.files)); });
        fi.addEventListener('change', () => addFiles(pdfsOf(fi.files)));

    }

    /** Hinweis im Startbildschirm — haengt davon ab, ob KI eingerichtet ist (Lookups). */
    function dropHint() {
        return `One file opens straight in the review; several files are listed and reviewed one by one. Files go straight to Google Drive (no size limit). ${aiOn() ? 'The AI suggests title, composer and category and checks for duplicates' : 'Duplicates are checked; you fill in title, composer and category'} — you review every work before it is created.`;
    }

    // ════════════════════════════════════════════════════════
    // DATEIEN: Upload → Temp-Kopie → Analyse
    // ════════════════════════════════════════════════════════
    function newRow(extra) {
        return { uid: ++rowSeq, status: 'queued', progress: 0, duplicates: [], bust: 0, ...extra };
    }

    async function addFiles(list) {
        if (!list.length) { notify.warning('Only PDF files can be imported here'); return; }
        const open = rows.filter(r => !FINAL.has(r.status)).length;
        if (open + list.length > MAX_FILES) {
            notify.warning(`At most ${MAX_FILES} files at once`);
            list = list.slice(0, Math.max(0, MAX_FILES - open));
            if (!list.length) return;
        }
        const fresh = !rows.some(r => !FINAL.has(r.status));
        await loadLookups();
        for (const f of list) {
            const r = newRow({ file: f, filename: f.name, size: f.size });
            rows.push(r);
            uploadQueue.push(r);
        }
        // Genau eine Datei auf leerem Tisch → Solo (Karte statt Tabelle, Review oeffnet direkt).
        solo = fresh && list.length === 1 ? rows[rows.length - 1] : null;
        renderTable();
        pumpUploads();
    }

    function pumpUploads() {
        while (!closed && activeUploads < UPLOAD_CONCURRENCY && uploadQueue.length) {
            const r = uploadQueue.shift();
            if (r.status === 'removed') continue;
            activeUploads++;
            processRow(r).finally(() => { activeUploads--; pumpUploads(); });
        }
    }

    /** Eine Datei durchziehen; setzt dort fort, wo sie stehen geblieben ist (Wiederholen). */
    async function processRow(r) {
        r.error = '';
        r.abort = new AbortController();
        const signal = r.abort.signal;
        try {
            // Gleiche Datei schon im Archiv? VOR dem Upload pruefen (SHA-1 im Browser). Treffer →
            // Zeile wartet auf die Entscheidung (Continue anyway / Remove bzw. Solo: Open existing).
            if (!r.sourceFile && !r.stagedFileId && !r.sameFileChecked) {
                r.status = 'checking';
                r.progress = 0;
                updateRow(r);
                if (!r.sha1) r.sha1 = await computeSha1(r.file, { signal, onProgress: (p) => { r.progress = p.percent; scheduleRowUpdate(r); } });
                const same = await findSameFile(r.sha1, signal);
                r.sameFileChecked = true;
                if (same.length) {
                    r.sameFile = same;
                    r.status = 'samefile';
                    markBatchDuplicates();
                    renderTableOrRow(r);
                    return;
                }
            }
            if (!r.sourceFile && !r.stagedFileId) {
                r.status = 'uploading';
                updateRow(r);
                const up = await uploadToDrive(r.file, {
                    signal, sha1: r.sha1 || undefined,
                    onProgress: (p) => { r.phase = p.phase; r.progress = p.percent; scheduleRowUpdate(r); },
                });
                r.stagedFileId = up.fileId;
                r.sha1 = up.sha1;
            }
            if (!r.sourceFile && !r.tempFile) {
                r.status = 'preparing';
                updateRow(r);
                const t = await fetchStagedTemp(r.stagedFileId, { signal });
                r.tempFile = t.tempFile;
                r.sha1 = t.sha1 || r.sha1;
                r.pageCount = t.pageCount;
            }
            r.status = 'analyzing';
            updateRow(r);
            const job = r.sourceFile
                ? { action: 'analyze_folder', file: r.sourceFile }
                : { action: 'analyze', tempFile: r.tempFile, filename: r.filename, stagedFileId: r.stagedFileId };
            const d = await runServerJob(job, { signal, pollMs: 2000 });
            if (d.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            if (d.code === 'TEMP_MISSING') { r.tempFile = ''; r.pdfBytes = null; }   // Retry holt sie neu von Drive
            if (d.error) throw new Error(d.error);
            const res = (d.results || [])[0];
            if (!res) throw new Error('No analysis result');
            applyAnalysis(r, res);
            r.status = 'pending';
            prefetchOccasions(r);
            prefetchPreviews(openReviewRow());
        } catch (e) {
            if (closed || r.status === 'removed') return;
            if (isAbort(e) && r.skipAi && r.tempFile) byHand(r);
            else if (isAbort(e)) { r.status = 'stopped'; r.error = 'Stopped'; }
            else { r.status = 'error'; r.error = e.message || 'Failed'; logger.error('[ArchiveImporter] file failed', r.filename, e); }
        } finally {
            r.abort = null;
            r.skipAi = false;
        }
        markBatchDuplicates();
        renderTableOrRow(r);
        if (solo === r && r.status === 'pending') openReview(r, false);
    }

    /** „Fill in by hand": ohne (fertige) KI-Analyse ins Review, Dateiname als Titel-Vorschlag. */
    function byHand(r) {
        applyAnalysis(r, { title: titleFromFilename(r.filename), pageCount: r.pageCount });
        r.aiSkipped = true;
        r.status = 'pending';
        r.error = '';
        r.dupUnchecked = true;     // Duplikate prueft erst das Review (Titel aus dem Dateinamen)
    }

    /** Analyse fehlgeschlagen/gestoppt, Datei liegt aber schon bereit → trotzdem von Hand weiter. */
    function continueByHand(r) {
        if (!['error', 'stopped'].includes(r.status) || !r.tempFile) return;   // Doppelklick
        byHand(r);
        markBatchDuplicates();
        renderTableOrRow(r);
        prefetchPreviews(openReviewRow());
        if (solo === r) openReview(r, false);
    }

    /** Dateien mit identischem Inhalt (SHA-1) im Archiv. Fehler → [] (Upload geht weiter). */
    async function findSameFile(sha1, signal) {
        if (!sha1) return [];
        try {
            const res = await fetch(DUP_API, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', signal,
                body: JSON.stringify({ sha1, limit: 5, includeFiles: 0 }),
            });
            const d = await res.json().catch(() => null);
            if (!res.ok || !d?.ok) throw new Error(d?.error || `HTTP ${res.status}`);
            return (d.candidates || []).filter(c => c.reason === 'same_file' || (c.reasons || []).includes('same_file'));
        } catch (e) {
            if (isAbort(e)) throw e;
            logger.warn('[ArchiveImporter] same-file check failed', e);
            return [];
        }
    }

    /** Gleiche Datei gefunden, trotzdem weiter: Upload + Analyse wie gewohnt. */
    function continueSameFile(r) {
        r.status = 'queued';
        r.sameFile = null;
        uploadQueue.push(r);
        renderTableOrRow(r);
        pumpUploads();
    }


    function applyAnalysis(r, res) {
        Object.assign(r, {
            title: res.title || '', composer: res.composer || '', opus: res.opus || '', categoryId: res.categoryId || null,
            tune: res.tune || '', tuneId: res.tune_id || null, voicing: res.voicing || '', publisher: res.publisher || '',
            key: res.key || '',                  // Tonart („G-Major", „d-minor") — Vorschlag der KI
            copyright: res.copyright || '',      // Copyright-Zeile vom Blatt (api/license-credits-lib.php) — Vorschlag
            licenseSource: res.license_source || '',
            languageId: res.languageId || null,
            subtitle: res.subtitle || '',        // bis zu 2 Zeilen unter dem Titel (Sonntag/Fest)   // z. B. aus der Vorab-Analyse des Server-Ordners (englische Titel → English)
            isCollection: !!res.isCollection, confidence: res.confidence || '', thumb: res.thumb || '',
            pageCount: res.pageCount || r.pageCount || 1,
            shrunk: res.shrunk || null,
            duplicates: Array.isArray(res.duplicates) ? res.duplicates : [],
            exactDuplicate: !!res.exactDuplicate, hasStrong: !!res.hasStrong,
            aiError: res.error || '',
            // Vorab-Analyse aus dem Server-Ordner: fertige Sonntags-Vorschlaege (Psalmen & Co.)
            occasionSuggestions: Array.isArray(res.occasionSuggestions) ? res.occasionSuggestions : [],
            lyricsOrigin: res.lyricsOrigin || '',
        });
        // Server hat keine KI eingerichtet (Lookups fehlgeschlagen oder veraltet) → Oberflaeche ohne KI
        if (res.ai === false && lookups) lookups.ai_available = false;
        // Server hat die Temp-Kopie verkleinert → diese Fassung importieren, nicht die hochgeladene
        if (res.shrunk) r.tempEdited = true;
        if (res.tempFile) r.tempFile = res.tempFile;
        if (res.sha1) r.sha1 = res.sha1;
        if (res.filename && !r.filename) r.filename = res.filename;
    }

    // Vorschau der Temp-PDF je Zeile — dieselben Bytes fuer Vorladen und Review (cachedPdfBytes
    // laedt je URL genau einmal; die URL traegt den Bearbeitungsstand r.bust). &preview=1: leichte
    // Kopie zum Anschauen, der erste Abruf baut sie auf dem Server.
    function rowPdfBytes(r) {
        r.pdfBytes ||= cachedPdfBytes(() => `${API}?action=temp_pdf&tempFile=${encodeURIComponent(r.tempFile)}&v=${r.bust}&preview=1`);
        return r.pdfBytes;
    }
    const PREVIEW_PREFETCH_AHEAD = 4;
    /** Zeile, deren Review gerade offen ist (oder null). */
    function openReviewRow() {
        const el = document.querySelector('.aim-backdrop[data-review-uid]');
        return el ? rows.find(x => String(x.uid) === el.dataset.reviewUid) || null : null;
    }
    /** Vorschauen der naechsten offenen Dateien schon im Hintergrund laden (nicht die gerade offene). */
    function prefetchPreviews(current = null) {
        const pend = pendingRows().filter(x => x.tempFile && x !== current);
        const start = current ? Math.max(0, pend.findIndex(x => x.uid > current.uid)) : 0;
        for (const x of pend.slice(start, start + PREVIEW_PREFETCH_AHEAD)) rowPdfBytes(x)().catch(() => {});
    }

    // Vergleichsform fuer Titel/Komponist: klein, ohne Akzente/Satzzeichen.
    const normText = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ').trim();
    /** Gleicher Komponist? Per ID, sonst per Namen (gemeinsames Namenswort ab 3 Buchstaben, z. B. „Stopford"). */
    function sameComposer(a, b) {
        if (a.composerId && b.composerId) return String(a.composerId) === String(b.composerId);
        const ta = normText(a.composer).split(' ').filter(t => t.length >= 3);
        const tb = new Set(normText(b.composer).split(' ').filter(t => t.length >= 3));
        return ta.length > 0 && ta.some(t => tb.has(t));
    }
    /** Titel/Komponist einer Zeile: im Review die aktuellen Formularwerte, sonst die KI-Analyse. */
    const workOf = (r) => r.reviewWork || { title: r.title, composerId: null, composer: r.composer };

    // Gleiche Datei zweimal in dieser Auswahl — oder dasselbe Werk (Titel + Komponist), das in dieser
    // Sitzung gerade importiert wird/wurde → Hinweis an der spaeteren Zeile. Die Server-Pruefung
    // kennt ein Werk erst, wenn sein Import fertig ist; das hier greift sofort.
    function markBatchDuplicates() {
        const seen = new Map();
        const done = rows.filter(x => x.importedWork && ['importing', 'imported'].includes(x.status));
        for (const r of rows) {
            r.batchDuplicateOf = '';
            r.batchDuplicateKind = '';
            r.batchDuplicateRow = null;
            if (r.status === 'removed') continue;
            if (r.sha1) {
                if (seen.has(r.sha1)) { r.batchDuplicateOf = seen.get(r.sha1); r.batchDuplicateKind = 'file'; continue; }
                seen.set(r.sha1, r.filename);
            }
            if (r.status !== 'pending') continue;
            const w = workOf(r);
            const t = normText(w.title);
            if (!t) continue;
            const hit = done.find(x => x !== r && normText(x.importedWork.title) === t && sameComposer(x.importedWork, w));
            if (hit) {
                const iw = hit.importedWork;
                r.batchDuplicateOf = `${iw.title}${iw.composer ? ` — ${iw.composer}` : ''}`;
                r.batchDuplicateKind = 'work';
                r.batchDuplicateRow = hit;      // „Add this file to it" haengt die Datei an dessen Werk
            }
        }
    }

    // Sonntags-Vorschlaege fuer Chor/HymnTune schon im Hintergrund holen (beim Review sofort da).
    // Aus dem Server-Ordner bringen Psalmen & Co. ihre Vorschlaege schon aus der Vorab-Analyse mit.
    function prefetchOccasions(r) {
        if (r.occasionSuggestions?.length && !r.litCache) {
            r.litCache = { suggestions: r.occasionSuggestions, origin: r.lyricsOrigin || 'preanalysis', lyrics: '' };
            return;
        }
        if (!aiOn() || !isLitCat(r.categoryId) || r.litCache || !r.title || r.isCollection) return;
        suggestAdhoc({ title: r.title, composer: r.composer || '', voicing: r.voicing || '', filename: r.sourceFile || r.filename || '', subtitle: r.subtitle || '' })
            .then(d => { if (!d.error) r.litCache = { suggestions: d.suggestions || [], origin: d.lyrics_origin, lyrics: d.lyrics || '' }; })
            .catch(() => { /* beim Oeffnen wird live nachgeladen */ });
    }

    // ════════════════════════════════════════════════════════
    // TABELLE
    // ════════════════════════════════════════════════════════
    const BUSY = ['queued', 'checking', 'uploading', 'preparing', 'analyzing'];
    const pendingRows = () => rows.filter(r => r.status === 'pending' && !r.deferred);
    const busyRows = () => rows.filter(r => BUSY.includes(r.status));
    /**
     * „Skip →"-Dateien (r.deferred) sind aus Liste und Review verschwunden, bis keine andere Datei
     * mehr zu pruefen ist oder noch analysiert wird — dann kommen sie alle zurueck. true = zurueckgeholt.
     */
    function releaseDeferred() {
        if (!rows.some(r => r.deferred)) return false;
        if (rows.some(r => !r.deferred && (r.status === 'pending' || BUSY.includes(r.status)))) return false;
        rows.forEach(r => { r.deferred = false; });
        notify.info('All other scores are done — here are the ones you skipped');
        return true;
    }

    function renderTable() {
        if (closed) return;
        view = 'table';
        if (solo) { renderSolo(); return; }
        releaseDeferred();
        const visible = rows.filter(r => r.status !== 'removed' && !r.deferred);
        body.innerHTML = `
            <div class="toolbar-card">
                <div class="toolbar-row">
                    <div class="toolbar-group">
                        <button type="button" class="btn btn-primary" data-review>🔍 Review</button>
                    </div>
                    <span class="aim-muted" data-counts></span>
                </div>
            </div>
            <div class="aim-table-wrap">
                <table class="data-table">
                    <thead><tr><th style="width:52px"></th><th>File</th><th>Title</th><th>Composer</th><th>Category</th><th>Check</th><th></th></tr></thead>
                    <tbody data-rows>${visible.map(rowHtml).join('')}</tbody>
                </table>
            </div>`;
        foot.hidden = false;
        foot.innerHTML = `<span class="aim-foot-status" data-foot-status></span><button type="button" class="btn btn-secondary" data-done>Done</button>`;
        body.querySelector('[data-review]').onclick = startReview;
        foot.querySelector('[data-done]').onclick = () => finish();
        body.querySelector('[data-rows]').addEventListener('click', onTableClick);
        refreshToolbar();
    }

    function refreshToolbar() {
        if (view !== 'table') return;
        if (releaseDeferred()) { renderTable(); return; }   // letzte andere Datei fertig → Uebersprungene zurueck
        const pending = pendingRows().length;
        const busy = busyRows().length;
        const importing = rows.filter(r => (r.status === 'importing' || r.status === 'attaching')).length;
        const btn = body.querySelector('[data-review]');
        if (btn) { btn.disabled = !pending; btn.textContent = `🔍 Review${pending ? ` (${pending})` : ''}`; }
        const counts = body.querySelector('[data-counts]');
        if (counts) {
            const done = rows.filter(r => ['imported', 'attached', 'overwritten'].includes(r.status)).length;
            counts.textContent = [busy && `${busy} in progress`, pending && `${pending} ready to review`, importing && `${importing} importing`, done && `${done} done`]
                .filter(Boolean).join(' · ') || 'Review works one by one — the next one opens automatically.';
        }
        const st = foot.querySelector('[data-foot-status]');
        if (st) st.textContent = busy ? 'You can start reviewing now — the rest are uploaded and analyzed in the background.' : '';
    }

    let rafRows = new Set();
    let rafId = 0;
    function scheduleRowUpdate(r) {
        rafRows.add(r);
        if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; const list = [...rafRows]; rafRows = new Set(); list.forEach(updateRow); });
    }
    function updateRow(r) {
        if (view !== 'table' || closed) return;
        if (solo) { if (r === solo) renderSolo(); return; }
        const tr = body.querySelector(`tr[data-uid="${r.uid}"]`);
        if (!tr) return;
        if (r.status === 'removed') tr.remove();
        else tr.outerHTML = rowHtml(r);
        refreshToolbar();
    }
    function renderTableOrRow(r) {
        if (view !== 'table') return;
        updateRow(r);
        // Batch-Duplikate koennen andere Zeilen betreffen
        rows.filter(x => x !== r && x.batchDuplicateOf).forEach(updateRow);
    }

    function statusHtml(r) {
        switch (r.status) {
            case 'queued': return '<span class="aim-muted">Waiting…</span>';
            case 'checking': return `<div class="ip-progress"><div class="ip-progress-fill" style="width:${r.progress || 0}%"></div></div><span class="aim-muted">Checking the archive ${r.progress || 0}%</span>`;
            case 'samefile': return `<span class="ip-pill tint-red" title="${escapeHtml((r.sameFile || []).map(c => c.title).join(' · '))}">⚠ Already in the archive: ${escapeHtml(((r.sameFile || [])[0]?.title || '').slice(0, 40))}</span>`;
            case 'uploading': return `<div class="ip-progress"><div class="ip-progress-fill" style="width:${r.progress || 0}%"></div></div><span class="aim-muted">${r.phase === 'hash' ? 'Checking file' : r.phase === 'finish' ? 'Finishing upload' : 'Uploading'} ${r.progress || 0}%</span>`;
            case 'preparing': return '<span class="aim-spin"></span><span class="aim-muted">Preparing…</span>';
            case 'analyzing': return `<span class="aim-spin"></span><span class="aim-muted">${aiOn() ? 'AI analysis…' : 'Checking for duplicates…'}</span>`;
            case 'pending': return `<span class="ip-pill tint-blue">Ready to review</span>${r.shrunk ? `<span class="ip-pill tint-slate" title="Shrunk before the import — same pages, same picture">−${r.shrunk.pct}% size</span>` : ''}${r.confidence && r.confidence !== 'high' ? `<span class="ip-pill tint-amber" title="AI confidence">${escapeHtml(r.confidence)}</span>` : ''}${r.error ? `<span class="ip-pill tint-red" title="${escapeHtml(r.error)}">⚠ last import failed</span>` : ''}`;
            case 'importing': return '<span class="aim-spin"></span><span class="aim-muted">Importing…</span>';
            case 'imported': {
                const res = r.result || {};
                // „incomplete" = leere Pflichtfelder (Hinweis) — fertig (Completed) ist jedes angelegte Werk
                const incomplete = res.kind === 'collection'
                    ? (res.children || []).filter(c => (c.missing || []).length).length
                    : ((res.missing || []).length ? 1 : 0);
                return `<span class="ip-pill tint-green">✓ Imported</span>${incomplete ? `<span class="ip-pill tint-amber">${res.kind === 'collection' ? `${incomplete} incomplete` : 'incomplete'}</span>` : ''}`;
            }
            case 'attaching': return '<span class="aim-spin"></span><span class="aim-muted">Adding to existing work…</span>';
            case 'attached': return '<span class="ip-pill tint-green">✓ Added to existing work</span>';
            case 'overwritten': return '<span class="ip-pill tint-green">✓ Replaced existing file</span>';
            case 'skipped': return '<span class="ip-pill tint-slate">Skipped</span>';
            case 'stopped': return '<span class="ip-pill tint-slate">Stopped</span>';
            case 'unknown': return `<span class="ip-pill tint-red" title="${escapeHtml(r.error || '')}">⚠ Not confirmed — check the archive</span>`;
            case 'error': return `<span class="ip-pill tint-red" title="${escapeHtml(r.error || '')}">⚠ ${escapeHtml((r.error || 'Failed').slice(0, 60))}</span>`;
            default: return '';
        }
    }

    function dupSummaryHtml(r) {
        if (r.batchDuplicateOf) return r.batchDuplicateKind === 'work'
            ? `<span class="ip-pill tint-red" title="Just imported in this session: ${escapeHtml(r.batchDuplicateOf)}">⚠ Just imported: ${escapeHtml(r.batchDuplicateOf.slice(0, 28))}</span>`
            : `<span class="ip-pill tint-red" title="Same file as ${escapeHtml(r.batchDuplicateOf)}">⚠ Same file twice</span>`;
        const real = (r.duplicates || []).filter(c => !c.info);
        if (real.length) {
            const top = real[0];
            const strong = !top.info && top.score >= 85;
            return `<button type="button" class="ip-pill ${strong ? 'tint-red' : 'tint-amber'}" data-act="compare" title="${escapeHtml(`${top.title}${top.composer ? ' — ' + top.composer : ''} (${REASON_LABELS[top.reason] || top.reason})`)}" style="border:none;cursor:pointer">⚠ ${strong ? 'Possible duplicate' : 'Similar'}: ${escapeHtml((top.title || '').slice(0, 28))}</button>`;
        }
        if ((r.duplicates || []).length) return '<span class="ip-pill tint-blue" title="Same title and tune exist — another edition">ℹ other edition</span>';
        return r.status === 'pending' && !r.dupUnchecked ? '<span class="aim-muted">no duplicate</span>' : '';
    }

    function rowHtml(r) {
        const done = FINAL.has(r.status);
        const draftFields = r.draft?.payload?.fields;
        const title = draftFields?.Title ?? r.title ?? '';
        const comp = draftFields?.ComposerID ? composerName(draftFields.ComposerID) : (r.draft?.payload?.composerName || r.composer || '');
        const cat = draftFields?.CategoryID ?? r.categoryId;
        const missing = r.status === 'imported' && r.result && r.result.kind !== 'collection' && (r.result.missing || []).length
            ? `<span class="aim-missing">missing: ${escapeHtml(r.result.missing.map(f => FIELD_LABELS[f] || f).join(', '))}</span>` : '';
        const thumb = r.thumb ? `<img class="aim-thumb" alt="" src="data:image/jpeg;base64,${r.thumb}">`
            : r.tempFile && !['queued', 'uploading', 'preparing'].includes(r.status) ? `<img class="aim-thumb" alt="" loading="lazy" src="${escapeHtml(tempThumbUrl(r, 1, 120))}">` : '<span class="aim-muted">📄</span>';
        let actions = '';
        if (r.status === 'pending') actions = '<button type="button" class="btn btn-primary btn-sm" data-act="review">Review</button>';
        else if (r.status === 'samefile') actions = '<button type="button" class="btn btn-secondary btn-sm" data-act="continue" title="Upload and review it anyway">Continue</button>';
        else if (['checking', 'uploading', 'preparing', 'analyzing', 'queued'].includes(r.status)) actions = '<button type="button" class="btn btn-secondary btn-sm" data-act="stop">Stop</button>';
        else if (['error', 'stopped'].includes(r.status)) actions = `${r.tempFile ? '<button type="button" class="btn btn-secondary btn-sm" data-act="manual" title="Review it without the AI analysis">Fill in by hand</button>' : ''}<button type="button" class="btn btn-secondary btn-sm" data-act="retry">Retry</button>`;
        else if (r.status === 'imported' && r.result?.workId) actions = '<button type="button" class="btn btn-secondary btn-sm" data-act="open">Open</button>';
        const removable = !done && (r.status !== 'importing' && r.status !== 'attaching') && r.status !== 'unknown';
        return `
            <tr data-uid="${r.uid}" class="${done ? 'is-done' : ''}">
                <td>${thumb}</td>
                <td class="aim-file"><span class="aim-fname" title="${escapeHtml(r.filename || '')}">${escapeHtml(r.filename || '')}</span><div class="aim-status">${statusHtml(r)}</div></td>
                <td class="aim-title-cell">${escapeHtml(title)}${missing}</td>
                <td>${escapeHtml(comp)}</td>
                <td>${cat ? escapeHtml(catLabel(cat)) : ''}</td>
                <td class="aim-check">${dupSummaryHtml(r)}</td>
                <td class="aim-actions">${actions}${removable ? '<button type="button" class="aim-rm" data-act="remove" title="Remove this file">&times;</button>' : ''}</td>
            </tr>`;
    }

    // ── Solo: Fortschrittskarte statt Tabelle ──
    let soloShown = '';       // zuletzt gezeichneter Zustand — bei gleichem Status nur Balken/Text auffrischen
    function renderSolo() {
        const r = solo;
        if (!r || closed) return;
        const key = `${r.status}|${r.error || ''}`;
        if (key === soloShown && body.querySelector('[data-solo]')) { updateSoloBar(r); return; }
        soloShown = key;
        const order = ['checking', 'uploading', 'preparing', 'analyzing', 'pending'];
        const sameHit = r.status === 'samefile';
        // Fehler/Stopp: die Phase, in der es haengen blieb (vor dem Upload = Pruefung, danach je nach Stand)
        const stuckAt = r.tempFile ? 3 : r.stagedFileId ? 2 : r.sameFileChecked ? 1 : 0;
        const at = r.status === 'queued' ? 0 : sameHit ? 0 : ['error', 'stopped'].includes(r.status) ? stuckAt : order.indexOf(r.status);
        const failed = ['error', 'stopped'].includes(r.status) || sameHit;
        const item = (key2, label) => {
            const i = order.indexOf(key2);
            const state = failed && i === at ? 'is-error' : at > i || r.status === 'pending' ? 'is-done' : i === at ? 'is-active' : '';
            const icon = state === 'is-done' ? '✓' : state === 'is-error' ? '⚠' : state === 'is-active' ? '<span class="aim-spin"></span>' : '•';
            return `<li class="${state}"><span class="aim-ph-icon">${icon}</span><span>${label}</span></li>`;
        };
        const same = r.status === 'samefile' ? `
            <div class="aim-dup is-strong">
                <div class="aim-dup-head">⚠ This file is already in the archive.</div>
                <p class="aim-solo-sub">“${escapeHtml(r.filename)}” is byte-for-byte identical to the file of:</p>
                <ul class="aim-solo-list">${(r.sameFile || []).map(c => `<li><strong>“${escapeHtml(c.title || '')}”</strong>${c.composer ? ` — ${escapeHtml(c.composer)}` : ''} <span class="aim-dup-meta">· ${escapeHtml(c.category || '')}${c.parentTitle ? ` · piece in “${escapeHtml(c.parentTitle)}”` : ''}</span></li>`).join('')}</ul>
            </div>` : '';
        body.innerHTML = `
            <div class="aim-solo" data-solo>
                <div class="ip-card aim-solo-card">
                    <div class="aim-solo-file"><span class="aim-solo-name" title="${escapeHtml(r.filename)}">📄 ${escapeHtml(r.filename)}</span><span class="aim-muted">${fmtSize(r.size)}</span></div>
                    ${r.status === 'samefile' ? '' : '<div class="ip-progress"><div class="ip-progress-fill" data-solo-fill style="width:0%"></div></div><div class="aim-muted" data-solo-text></div>'}
                    <ul class="aim-phases">
                        ${item('checking', 'Check the archive for the same file')}
                        ${item('uploading', 'Upload to Google Drive')}
                        ${item('preparing', 'Prepare preview')}
                        ${item('analyzing', aiOn() ? 'AI reads title, composer and category' : 'Check the archive for duplicates')}
                    </ul>
                    ${same}
                    ${failed && !sameHit ? `<div class="aim-dup is-strong">⚠ ${escapeHtml(r.error || 'Stopped')}</div>` : ''}
                </div>
            </div>`;
        foot.hidden = false;
        const btn = (attr, label, cls = 'btn-secondary') => `<button type="button" class="btn ${cls}" ${attr}>${label}</button>`;
        let buttons = '';
        if (r.status === 'samefile') buttons = btn('data-solo-cancel', 'Cancel') + btn('data-solo-go', 'Continue anyway') + btn('data-solo-open', 'Open existing work', 'btn-primary');
        else if (failed) buttons = btn('data-solo-cancel', 'Choose another file') + (r.tempFile ? btn('data-solo-manual', 'Fill in by hand') : '') + btn('data-solo-retry', 'Retry', 'btn-primary');
        else if (r.status === 'pending') buttons = btn('data-solo-cancel', 'Discard') + btn('data-solo-review', 'Open review', 'btn-primary');
        else if ((r.status === 'importing' || r.status === 'attaching')) buttons = '<span class="aim-spin"></span>';
        else buttons = btn('data-solo-cancel', 'Cancel upload') + (r.status === 'analyzing' && aiOn() ? btn('data-solo-skipai', 'Skip AI — fill in by hand') : '');
        const footStatus = r.status === 'samefile' ? 'Nothing has been uploaded yet.'
            : failed && r.tempFile ? 'The file is uploaded — you can still fill in the fields by hand.'
            : r.status === 'analyzing' && aiOn() ? 'AI values are only suggestions — you check every field next.' : '';
        foot.innerHTML = `<span class="aim-foot-status">${footStatus}</span>${buttons}`;
        foot.querySelector('[data-solo-cancel]')?.addEventListener('click', () => cancelSolo(r));
        foot.querySelector('[data-solo-go]')?.addEventListener('click', () => continueSameFile(r));
        foot.querySelector('[data-solo-open]')?.addEventListener('click', () => {
            const c = (r.sameFile || [])[0];
            r.status = 'removed';          // nichts hochgeladen → ohne Rueckfrage schliessen
            modalManager.close(backdrop);
            if (c) openWork(c.parentWorkId || c.workId);
        });
        foot.querySelector('[data-solo-retry]')?.addEventListener('click', () => { r.status = 'queued'; uploadQueue.push(r); renderSolo(); pumpUploads(); });
        foot.querySelector('[data-solo-review]')?.addEventListener('click', () => openReview(r, false));
        foot.querySelector('[data-solo-manual]')?.addEventListener('click', () => continueByHand(r));
        foot.querySelector('[data-solo-skipai]')?.addEventListener('click', () => { r.skipAi = true; r.abort?.abort(); });
        updateSoloBar(r);
    }

    function updateSoloBar(r) {
        const fill = body.querySelector('[data-solo-fill]');
        const txt = body.querySelector('[data-solo-text]');
        if (!fill || !txt) return;
        const determinate = ['checking', 'uploading'].includes(r.status);
        fill.style.width = `${determinate ? (r.progress || 0) : 100}%`;
        fill.parentElement.classList.toggle('is-indeterminate', !determinate && !['error', 'stopped', 'pending'].includes(r.status));
        txt.textContent = r.status === 'checking' ? `Reading the file… ${r.progress || 0}%`
            : r.status === 'uploading' ? (r.phase === 'finish' ? 'Finishing upload…' : `Uploading… ${r.progress || 0}%`)
            : r.status === 'preparing' ? 'Preparing preview…'
            : r.status === 'analyzing' ? (aiOn() ? 'AI analysis… (usually 10–40 seconds)' : 'Checking for duplicates…')
            : r.status === 'pending' ? 'Ready — the review opens.' : r.status === 'queued' ? 'Waiting…' : '';
    }

    /** Solo abbrechen: Upload verwerfen, zurueck zum Startbildschirm. */
    async function cancelSolo(r) {
        if (r.stagedFileId) {
            const ok = await confirmDialog({ title: 'Cancel the upload?', message: 'The uploaded file is discarded.', confirmText: 'Cancel upload', cancelText: 'Keep going', danger: true });
            if (!ok || closed) return;
        }
        await removeRow(r);
        solo = null;
        soloShown = '';
        showDropzone();
    }

    async function onTableClick(e) {
        const btn = e.target.closest('[data-act]');
        const tr = e.target.closest('tr[data-uid]');
        if (!btn || !tr) return;
        const r = rows.find(x => String(x.uid) === tr.dataset.uid);
        if (!r) return;
        const act = btn.dataset.act;
        if (act === 'review') openReview(r, false);
        else if (act === 'compare') openCompare(r, (r.duplicates || []).find(c => !c.info), null);
        else if (act === 'open') openWork(r.result.workId);
        else if (act === 'continue') continueSameFile(r);
        else if (act === 'manual') continueByHand(r);
        else if (act === 'stop') {
            const i = uploadQueue.indexOf(r);
            if (i > -1) { uploadQueue.splice(i, 1); r.status = 'stopped'; updateRow(r); }
            r.abort?.abort();
        } else if (act === 'retry') {
            r.status = 'queued';
            uploadQueue.push(r);
            updateRow(r);
            pumpUploads();
        } else if (act === 'remove') {
            await removeRow(r);
        }
    }

    /**
     * Datei aus dem Import entfernen (× in der Tabelle, „Delete"/← im Review). Es entsteht nichts;
     * die hochgeladene Kopie wird verworfen. Ohne Rückfrage (Nutzerwunsch 23.09.2026): beim
     * Durchgehen hunderter Noten ist jeder zusätzliche Klick einer zu viel. Kommt die Datei aus dem
     * Server-Ordner, wird sie dort ebenfalls entfernt (Papierkorb .deleted/) — sonst taucht sie
     * beim naechsten Oeffnen wieder auf (Nutzerwunsch 24.09.2026).
     */
    async function removeRow(r) {
        r.abort?.abort();
        r.pdfBytes = null;
        if (r.stagedFileId) discardStagedFile(r.stagedFileId).catch(() => {});
        if (r.tempFile) postArchive({ action: 'delete_temp', tempFile: r.tempFile }).catch(() => {});
        if (r.sourceFile) postArchive({ action: 'delete_folder_file', file: r.sourceFile }).catch(err => {
            logger.error('[ArchiveImporter] delete_folder_file', err);
            notify.error(`“${r.filename}” could not be removed from the server folder`);
        });
        const i = uploadQueue.indexOf(r);
        if (i > -1) uploadQueue.splice(i, 1);
        r.status = 'removed';
        markBatchDuplicates();
        updateRow(r);
        return true;
    }

    /**
     * Darf diese Pfeiltaste die Karte entscheiden, obwohl der Cursor in einem Feld steht?
     * Im Textfeld gehoert die Taste so lange dem Cursor, wie er sich in die Richtung noch
     * bewegen kann — am Ende angekommen, entscheidet der naechste Druck. (Gleiche Regel wie
     * im Complete-Deck.)
     */
    function arrowLeavesField(el, key) {
        if (!el) return true;
        const tag = el.tagName;
        if (el.isContentEditable) return false;
        if (tag === 'SELECT' || tag === 'TEXTAREA') return false;
        if (tag !== 'INPUT') return true;
        if (!/^(text|search|url|tel|email|number|password)$/i.test(el.type || 'text')) return true;
        let start, end;
        try { start = el.selectionStart; end = el.selectionEnd; } catch { return true; }
        if (start === null || end === null) return true;
        if (start !== end) return false;
        return key === 'ArrowLeft' ? start === 0 : end === (el.value || '').length;
    }

    // ════════════════════════════════════════════════════════
    // REVIEW
    // ════════════════════════════════════════════════════════
    function startReview() {
        const p = pendingRows();
        if (!p.length) { notify.info('No more files to review'); return; }
        openReview(p[0], true);
    }

    /** Analyse → Formular-Entwurf (KI-Werte hellblau als Vorbefuellung). */
    function initialWork(r) {
        const names = String(r.composer || '').split(';').map(s => s.trim()).filter(Boolean);
        const ids = names.map(n => matchComposerId(n, composers));
        const allMatched = names.length > 0 && ids.every(Boolean);
        const tuneId = r.tuneId || matchTuneId(r.tune, tunes);
        const work = {
            Title: r.title || '', CategoryID: r.categoryId || '', Opus: r.opus || '', Publisher: r.publisher || '',
            Voicing: r.voicing || '', Key: r.key || '', TunesID: tuneId || null, tuneName: tuneId ? '' : (r.tune || ''),
            LanguageID: r.languageId || '',
            ComposerID: allMatched ? ids[0] : null, AdditionalComposers: allMatched ? ids.slice(1) : [],
            composerName: allMatched ? '' : (r.composer || ''),
            CopyrightText: r.copyright || '', LicenseSource: r.licenseSource || '',
        };
        work._suggested = ['Title', 'CategoryID', 'Opus', 'Publisher', 'Voicing', 'Key', 'LanguageID', 'ComposerID', 'TunesID', 'CopyrightText', 'LicenseSource']
            .filter(k => (k === 'ComposerID' ? (work.ComposerID || work.composerName) : k === 'TunesID' ? (work.TunesID || work.tuneName) : work[k]));
        return work;
    }

    function openReview(r, sequential) {
        if (r.status !== 'pending') return;
        if (document.querySelector(`.aim-backdrop[data-review-uid="${r.uid}"]`)) return;   // schon offen
        const isSolo = solo === r;
        const order = pendingRows();
        const draft = r.draft || { mode: r.isCollection && (r.pageCount || 1) > 1 ? 'collection' : 'single', pieces: null, sections: null, payload: null, dupDecision: '' };
        if ((r.pageCount || 1) <= 1) draft.mode = 'single';
        r.draft = draft;
        let viewer = null;      // Notenvorschau (scrollen, grob gerendert — wie Complete / Stueck-Editor)
        let advancing = false;
        let busy = 0;           // laufende Temp-Bearbeitung → Import gesperrt
        let form = null;
        const reviewAbort = new AbortController();

        const lb = document.createElement('div');
        lb.className = 'aim-backdrop';
        lb.dataset.reviewUid = String(r.uid);
        const status0 = r.aiError ? `AI analysis failed: ${escapeHtml(r.aiError)} — please fill in the fields.`
            : !aiOn() ? `${r.shrunk ? `File shrunk by ${r.shrunk.pct}% before the import (same pages, same picture) — ` : ''}Fill in the fields.`
            : r.shrunk ? `File shrunk by ${r.shrunk.pct}% before the import (same pages, same picture) — AI values are suggestions (blue).`
            : r.aiSkipped ? 'Fill in the fields — or use 🔍 Re-analyze on a page with the title.'
            : 'AI values are suggestions (blue) — check every field.';
        lb.innerHTML = `
            <div class="aim-modal aim-modal--review" role="dialog" aria-label="Review">
                <div class="aim-head">
                    <h3>Review: ${escapeHtml(r.filename)} ${sequential ? `<span class="aim-sub">(${order.indexOf(r) + 1}/${order.length})</span>` : ''}</h3>
                    <button type="button" class="aim-x" title="Close">&times;</button>
                </div>
                <div class="aim-body">
                    <div data-dupbox></div>
                    <div class="aim-rev">
                        <div class="aim-rev-videos" data-videos></div>
                        <div class="aim-rev-left">
                            ${scorePreviewHtml(`
                                <button type="button" class="cbe-vbtn" data-rot="-90" title="Rotate all pages left">⟲</button>
                                <button type="button" class="cbe-vbtn" data-rot="90" title="Rotate all pages right">⟳</button>
                                <button type="button" class="cbe-vbtn" data-crop title="Crop / trim the pages — with preview (like in Complete)">✂️ Crop</button>
                                <button type="button" class="cbe-vbtn" data-pages title="Delete pages from this file">🗑 Pages</button>
                                ${aiOn() ? '<button type="button" class="cbe-vbtn" data-reanalyze title="Read title & composer again from the page at the top of the preview">🔍 Re-analyze</button>' : ''}`,
                                { markHint: 'Double-click a page to delete it on import.' })}
                        </div>
                        <div class="aim-rev-right">
                            <div class="subnav aim-mode" data-modes></div>
                            <div class="aim-mode-area ip-card" data-modearea></div>
                            <div class="ip-card aim-formcard" data-form></div>
                        </div>
                    </div>
                </div>
                <div class="aim-foot">
                    <span class="aim-foot-status" data-status>${status0}</span>
                    <span class="aim-muted aim-keyhint">← delete · → import</span>
                    <button type="button" class="btn btn-secondary" data-cancel>Close</button>
                    ${sequential ? '<button type="button" class="btn btn-secondary" data-skip>Skip →</button>' : ''}
                    <button type="button" class="btn btn-danger" data-delete-file title="Delete this file — nothing is imported (←)">🗑 Delete</button>
                    <button type="button" class="btn btn-primary" data-import title="${isSolo ? 'Create the work' : 'Import this file (→)'}">${isSolo ? 'Create work' : 'Import →'}</button>
                </div>
            </div>`;
        const $ = (sel) => lb.querySelector(sel);
        const setStatus = (t) => { const s = $('[data-status]'); if (s) s.textContent = t; };
        let creating = false;
        let suggest = null;
        const close = openLayer(lb, {
            onClose: () => {
                document.removeEventListener('keydown', onReviewKey, true);
                reviewAbort.abort();
                viewer?.destroy();
                viewer = null;
                saveDraft();
                suggest?.destroy();
                form?.destroy();
                if (advancing) return;
                renderTable();
            },
        });
        const tryClose = () => {
            if (creating) { notify.info('The work is being created — one moment please.'); return; }
            close();
        };

        // Pfeil rechts = importieren, Pfeil links = Datei weg (Nutzerwunsch 23.09.2026). Beides
        // passiert sofort: der Import laeuft im Hintergrund weiter, das Review springt zur
        // naechsten Datei. Offene Dialoge (Stueck-Tabelle, Zuschneiden, Rueckfrage) haben Vorrang.
        const onReviewKey = (e) => {
            if (closed || !lb.isConnected || creating || busy) return;
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            if (document.querySelector('.cbe-overlay, #cbeOverlay, #occ-ed-overlay, #cropModalOverlay, .confirm-dialog-backdrop[open]')) return;
            if (!arrowLeavesField(document.activeElement, e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'ArrowRight') { doImport(); return; }
            (async () => {
                await removeRow(r);
                notify.success('File deleted');
                advance();
            })();
        };
        document.addEventListener('keydown', onReviewKey, true);
        $('.aim-x').onclick = () => tryClose();
        $('[data-cancel]').onclick = () => tryClose();

        /** Naechste offene Datei nach r oeffnen; sonst zur Tabelle. Solo: Fenster zu, Werk oeffnen. */
        const advance = () => {
            advancing = true;
            close();
            if (isSolo) { finishSolo(r); return; }
            if (sequential) releaseDeferred();
            const open = x => x.status === 'pending' && !x.deferred && x !== r;
            const next = sequential ? rows.find(x => open(x) && rows.indexOf(x) > rows.indexOf(r)) || rows.find(open) : null;
            renderTable();
            if (next) openReview(next, true);
            else if (sequential) notify.success(busyRows().length ? 'All analyzed files reviewed — the rest are still being prepared' : 'All files reviewed');
        };
        // „Skip →": die Datei verschwindet aus der Liste und kommt erst wieder, wenn alle uebrigen
        // (auch die noch analysiert werden) durch sind — dann ans Ende (releaseDeferred). Beim
        // Server-Ordner auch dort ans Ende, fuer das naechste Oeffnen.
        $('[data-skip]')?.addEventListener('click', () => {
            const i = rows.indexOf(r);
            if (i > -1) { rows.splice(i, 1); rows.push(r); }
            r.deferred = true;
            if (r.sourceFile) postArchive({ action: 'skip_folder', file: r.sourceFile }).catch(err => logger.warn('[ArchiveImporter] skip_folder', err));
            advance();
        });

        // ---- Vorschau ----
        // Alle Seiten untereinander zum Scrollen, per pdf.js bewusst grob gerendert. Nach Drehen /
        // Seiten loeschen neu laden (neuer Dateistand = neue URL) und an die bisherige Stelle springen.
        // Leichte Vorschau-Kopie (nur Anschauen), meist schon vorgeladen — Drehen/Seiten loeschen laufen auf dem Server am Original
        const pdfBytes = rowPdfBytes(r);
        prefetchPreviews(r);
        const currentPage = () => viewer?.currentPage() || 1;
        // Doppelklick markiert Seiten zum Loeschen (wie im Stueck-Editor); geloescht wird erst beim
        // Import bzw. bevor Stueck-Editor/Abschnitts-Erkennung mit Seitennummern arbeiten.
        let marked = [];
        const MARK_BLOCKED = 'This file has pieces with page ranges — delete pages in the pieces editor (double-click a page there).';
        /** keepMarks: Seitennummern unveraendert (Drehen) → Markierungen behalten; sonst verwerfen. */
        const reloadPreview = (keepPage = 1, { keepMarks = false } = {}) => {
            if (reviewAbort.signal.aborted) return;
            if (!keepMarks && marked.length) { marked = []; notify.info('The pages marked for deletion were cleared — the page numbers changed. Mark them again if needed.'); }
            viewer = mountScorePreview($('[data-pv]'), pdfBytes, {
                previous: viewer, keepPage: Math.min(keepPage, r.pageCount || keepPage),
                markDeletes: true,
                canMarkDelete: () => (draft.pieces?.length ? MARK_BLOCKED : true),
                deleted: keepMarks ? marked : null,
                onDeletedChange: (pages) => {
                    marked = pages;
                    setStatus(pages.length ? `${plural(pages.length, 'page')} (${pages.join(', ')}) will be deleted on import.` : 'No pages marked for deletion.');
                },
            });
        };
        reloadPreview(1);

        /**
         * Markierte Seiten jetzt loeschen (vor Import, Stueck-Editor, Abschnitts-Erkennung).
         * true = erledigt oder nichts zu tun; false = Fehler (Aufrufer bricht ab).
         */
        const applyMarkedDeletes = async () => {
            if (!marked.length) return true;
            const pages = marked.slice();
            setBusy(true, `Deleting ${plural(pages.length, 'marked page')}…`);
            const d = await runServerJob({ action: 'edit_temp', tempFile: r.tempFile, delete: pages, expected_pages: r.pageCount || 0 }, { signal: reviewAbort.signal });
            if (reviewAbort.signal.aborted) return false;
            setBusy(false);
            if (d.error) { notify.error(`Could not delete the marked pages: ${d.error}`); return false; }
            r.tempEdited = true;
            r.pageCount = d.pages_after || r.pageCount;
            r.bust++;
            r.thumb = '';
            marked = [];
            draft.sections = null;
            renderModeArea();
            reloadPreview(1);
            return true;
        };

        const setBusy = (on, text) => {
            busy += on ? 1 : -1;
            $('[data-pv]')?.classList.toggle('is-busy', busy > 0);
            lb.querySelectorAll('[data-rot], [data-crop], [data-pages], [data-import], [data-delete-file]').forEach(b => { b.disabled = busy > 0; });
            if (text) setStatus(text);
        };
        /** Anlegen laeuft (Solo): alles sperren, Status zeigen. */
        const setCreating = (on, text) => {
            creating = !!on;
            lb.querySelector('.aim-modal').classList.toggle('is-creating', creating);
            lb.querySelectorAll('.aim-foot button, [data-dupbox] button, .cbe-vbar button, [data-modes] button, [data-pieces], [data-detect]').forEach(b => { b.disabled = creating; });
            if (text !== undefined) setStatus(text);
        };

        lb.querySelectorAll('[data-rot]').forEach(b => {
            b.onclick = async () => {
                const delta = Number(b.dataset.rot);
                const keep = currentPage();
                setBusy(true, `Rotating all pages ${delta < 0 ? 'left' : 'right'}…`);
                const d = await runServerJob({ action: 'edit_temp', tempFile: r.tempFile, rotate: delta, expected_pages: r.pageCount || 0 }, { signal: reviewAbort.signal });
                if (reviewAbort.signal.aborted) return;
                setBusy(false);
                if (d.error) { notify.error(`Could not rotate: ${d.error}`); setStatus(d.unknown ? 'Could not confirm the rotation — the preview shows the current file.' : `Rotating failed: ${d.error}`); r.bust++; reloadPreview(keep, { keepMarks: true }); return; }
                r.tempEdited = true;
                r.bust++;
                r.thumb = '';            // Tabelle nimmt dann das frische Vorschaubild
                reloadPreview(keep, { keepMarks: true });
                setStatus('All pages rotated — the rotated file is imported.');
            };
        });

        // ✂️ Zuschneiden wie in Complete (PdfCropRotate): das Fenster liefert nur Rahmen + Löschliste,
        // der Server wendet sie verlustfrei auf die Arbeitskopie an (edit_temp → pdf-edit.mjs).
        $('[data-crop]').onclick = () => {
            if (draft.pieces?.length) { notify.info('This file has pieces with page ranges — crop it after the import in the archive.'); return; }
            openPdfCropModal({
                pdfUrl: `${API}?action=temp_pdf&tempFile=${encodeURIComponent(r.tempFile)}&v=${r.bust}`,
                onApplySpec: async ({ crop, delete: del }) => {
                    const keep = currentPage();
                    setBusy(true, del.length ? `Cropping, deleting ${plural(del.length, 'page')}…` : 'Cropping…');
                    const d = await runServerJob({ action: 'edit_temp', tempFile: r.tempFile, crop, delete: del, expected_pages: r.pageCount || 0 }, { signal: reviewAbort.signal });
                    if (reviewAbort.signal.aborted) return false;
                    setBusy(false);
                    if (d.error) { notify.error(`Could not crop: ${d.error}`); return false; }
                    r.tempEdited = true;
                    r.pageCount = d.pages_after || r.pageCount;
                    r.bust++;
                    r.thumb = '';
                    if (del.length) { draft.sections = null; renderModeArea(); }
                    reloadPreview(Math.min(keep, r.pageCount));
                    setStatus(del.length ? `Cropped, ${plural(del.length, 'page')} deleted — the edited file is imported.` : 'Cropped — the edited file is imported.');
                    notify.success('Cropped');
                    return true;
                },
            });
        };

        $('[data-pages]').onclick = () => {
            if (draft.pieces?.length) { notify.info('This file has pieces with page ranges — delete pages in the pieces editor (double-click a page there).'); return; }
            openPagesDialog(r, marked, async (pages) => {
                const keep = currentPage();
                setBusy(true, `Deleting ${plural(pages.length, 'page')}…`);
                const d = await runServerJob({ action: 'edit_temp', tempFile: r.tempFile, delete: pages, expected_pages: r.pageCount || 0 }, { signal: reviewAbort.signal });
                if (reviewAbort.signal.aborted) return false;
                setBusy(false);
                if (d.error) { notify.error(`Could not delete pages: ${d.error}`); return false; }
                r.tempEdited = true;
                r.pageCount = d.pages_after || r.pageCount;
                r.bust++;
                r.thumb = '';
                draft.sections = null;   // Abschnitts-Seiten stimmen nicht mehr
                marked = [];             // die Doppelklick-Markierungen waren im Dialog vorausgewaehlt
                renderModeArea();
                reloadPreview(Math.min(keep, r.pageCount));
                setStatus(`${plural(pages.length, 'page')} deleted — the shortened file is imported.`);
                return true;
            });
        };

        if (aiOn()) $('[data-reanalyze]').onclick = async (ev) => {
            const b = ev.currentTarget;
            b.disabled = true;
            const page = currentPage();
            setStatus(`Reading page ${page}…`);
            const d = await runServerJob({ action: 'reanalyze', tempFile: r.tempFile, page }, { signal: reviewAbort.signal });
            if (reviewAbort.signal.aborted) return;
            b.disabled = false;
            if (d.error) { notify.error(`Analysis failed: ${d.error}`); setStatus('Re-analysis failed.'); return; }
            const patch = { _suggested: [] };
            if (d.title) { patch.Title = d.title; patch._suggested.push('Title'); }
            if (d.opus) { patch.Opus = d.opus; patch._suggested.push('Opus'); }
            if (d.composer) {
                const cid = matchComposerId(d.composer, composers);
                if (cid) patch.ComposerID = cid; else patch.composerName = d.composer;
                patch._suggested.push('ComposerID');
            }
            if (!d.title && !d.composer) { setStatus('No additional details found — try another page.'); return; }
            applyToForm(form, patch);
            setStatus('Re-analyzed — please check the blue fields.');
        };

        // ---- Duplikate ----
        function renderDupBox() {
            const box = $('[data-dupbox]');
            if (!box) return;
            const cands = r.duplicates || [];
            const real = cands.filter(c => !c.info);
            if (!cands.length && !r.batchDuplicateOf) { box.innerHTML = ''; return; }
            const strong = !!r.batchDuplicateOf || real.some(c => c.score >= 85);
            const cls = strong ? 'is-strong' : real.length ? '' : 'is-info';
            const head = r.batchDuplicateOf ? (r.batchDuplicateKind === 'work'
                    ? `⚠ “${escapeHtml(r.batchDuplicateOf)}” was just imported in this session — same title and composer.`
                    : `⚠ The same file was added twice (“${escapeHtml(r.batchDuplicateOf)}”).`)
                : strong ? '⚠ This work is probably already in the archive.'
                : real.length ? '⚠ Similar works are already in the archive.' : 'ℹ Other editions of this hymn exist (same title and tune).';
            box.innerHTML = `
                <div class="aim-dup ${cls}">
                    <div class="aim-dup-head">${head}</div>
                    <ul class="aim-dup-list">
                        ${cands.map((c, i) => `
                            <li class="aim-dup-item">
                                <span class="aim-dup-title">“${escapeHtml(c.title)}”${c.composer ? ` <span class="aim-dup-meta">— ${escapeHtml(c.composer)}</span>` : ''}
                                    <span class="aim-dup-meta">· ${escapeHtml(c.category || '')}${c.parentTitle ? ` · piece in “${escapeHtml(c.parentTitle)}”` : ''}</span></span>
                                <span class="ip-pill ${c.info ? 'tint-blue' : c.score >= 85 ? 'tint-red' : 'tint-amber'}">${escapeHtml(REASON_LABELS[c.reason] || c.reason)}</span>
                                ${(c.files || []).length ? `<button type="button" class="btn btn-secondary btn-sm" data-dup-compare="${i}" title="Both scores side by side">Compare</button>`
                                    : '<span class="ip-pill tint-blue" title="The existing entry has no score file (e.g. from the OLQA music plans) — nothing to compare. Add this file to it.">no score yet</span>'}
                                ${(c.files || []).length && !c.parentWorkId && !c.isCollection ? `<button type="button" class="btn btn-secondary btn-sm" data-dup-replace="${i}" title="Do not create a new work — replace the existing file of this work with the new one">Replace file</button>` : '<span></span>'}
                                <button type="button" class="btn ${(c.files || []).length ? 'btn-secondary' : 'btn-primary'} btn-sm" data-dup-attach="${i}" title="Do not create a new work — add this file to the existing one">${(c.files || []).length ? 'Add file to this work' : 'Add this file to it'}</button>
                                <button type="button" class="btn btn-danger btn-sm" data-dup-delete="${i}" title="Delete this work from the archive (with its files)">Delete</button>
                            </li>`).join('')}
                    </ul>
                    ${real.length || r.batchDuplicateOf ? `<div class="aim-dup-actions">
                        ${r.batchDuplicateKind === 'work' && r.batchDuplicateRow ? '<button type="button" class="btn btn-primary btn-sm" data-dup-attach-batch title="Do not create a new work — add this file to the work just imported">Add this file to it</button>' : ''}
                        ${draft.dupDecision === 'import'
                            ? '<span class="aim-dup-choice">✓ You chose to create a new work anyway.</span> <button type="button" class="btn-link" data-dup-undo>undo</button>'
                            : '<button type="button" class="btn btn-secondary btn-sm" data-dup-anyway>Create a new work anyway</button>'}
                        <button type="button" class="btn btn-secondary btn-sm" data-dup-skip>Skip this file</button>
                    </div>` : ''}
                </div>`;
            box.querySelectorAll('[data-dup-delete]').forEach(b => { b.onclick = async () => {
                const c = cands[+b.dataset.dupDelete];
                if (!await deleteExistingWork(c)) return;
                r.duplicates = (r.duplicates || []).filter(x => x !== c && x.parentWorkId !== c.workId);
                if (!r.duplicates.some(x => !x.info && x.score >= 85)) draft.dupDecision = '';
                renderDupBox();
            }; });
            box.querySelectorAll('[data-dup-replace]').forEach(b => { b.onclick = async () => { if (await replaceExistingFile(r, cands[+b.dataset.dupReplace])) advance(); }; });
            box.querySelectorAll('[data-dup-compare]').forEach(b => { b.onclick = () => { noteReviewFileType(); openCompare(r, cands[+b.dataset.dupCompare], () => advance()); }; });
            box.querySelectorAll('[data-dup-attach]').forEach(b => { b.onclick = async () => { noteReviewFileType(); if (await attachToExisting(r, cands[+b.dataset.dupAttach], { background: !isSolo })) advance(); }; });
            box.querySelector('[data-dup-attach-batch]')?.addEventListener('click', () => { noteReviewFileType(); attachToBatchWork(); });
            box.querySelector('[data-dup-anyway]')?.addEventListener('click', () => { draft.dupDecision = 'import'; renderDupBox(); });
            box.querySelector('[data-dup-undo]')?.addEventListener('click', () => { draft.dupDecision = ''; renderDupBox(); });
            box.querySelector('[data-dup-skip]')?.addEventListener('click', async () => { if (await skipFile(r)) advance(); });
        }

        /** Formularwerte fuer den Sitzungs-Abgleich merken (markBatchDuplicates) und die Box aktualisieren. */
        function noteReviewWork(fields) {
            const hints = form?.getHints?.() || {};
            r.reviewWork = {
                title: fields.Title || '', composerId: fields.ComposerID || null,
                composer: fields.ComposerID ? composerName(fields.ComposerID) : (hints.composerName || r.composer || ''),
            };
            const before = r.batchDuplicateOf;
            markBatchDuplicates();
            if (before !== r.batchDuplicateOf) { if (!r.batchDuplicateOf) draft.dupDecision = ''; renderDupBox(); }
        }

        let dupTimer = 0;
        let lastDupKey = '';
        async function recheckDuplicates(fields) {
            const hints = form.getHints();
            const composer = fields.ComposerID ? composerName(fields.ComposerID) : (hints.composerName || '');
            const key = [fields.Title, fields.ComposerID, composer, fields.Opus, fields.CategoryID, fields.TunesID].join('|');
            if (key === lastDupKey || !fields.Title) return;
            lastDupKey = key;
            const d = await postArchive({
                action: 'check_duplicate', title: fields.Title, composer, composerId: fields.ComposerID || 0,
                opus: fields.Opus || '', categoryId: fields.CategoryID || 0, tuneId: fields.TunesID || 0, sha1: r.sha1 || '',
            }, { signal: reviewAbort.signal }).catch(err => ({ error: err.message }));
            if (reviewAbort.signal.aborted || d.error) return;
            r.duplicates = d.matches || [];
            r.hasStrong = !!d.hasStrong;
            r.dupUnchecked = false;
            renderDupBox();
        }

        // ---- Modus: Einzelwerk / Sammelband / Abschnitte ----
        const canSplit = (r.pageCount || 1) > 1;
        function renderModes() {
            const cat = form?.getFields().CategoryID ?? r.categoryId;
            const modes = [['single', 'Single work']];
            if (canSplit) modes.push(['collection', '📚 Collection']);
            // Abschnitte gibt es nur per KI-Erkennung (detect_sections)
            if (canSplit && !isOrganFamily(cat) && aiOn()) modes.push(['sections', '✂ Sections']);
            if (!modes.some(([m]) => m === draft.mode)) {
                draft.mode = 'single';
                if (form?.isCollection()) form.setCollection(false);
                renderModeArea();
            }
            $('[data-modes]').innerHTML = modes.map(([m, label]) =>
                `<button type="button" class="subtab${draft.mode === m ? ' is-active' : ''}" data-mode="${m}">${label}</button>`).join('');
            $('[data-modes]').querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => setMode(b.dataset.mode); });
        }
        function setMode(mode) {
            draft.mode = mode;
            form?.setCollection(mode === 'collection');
            renderModes();
            renderModeArea();
            renderFileType();
        }

        // ---- Dateityp der importierten Datei (Feld „File type" im Formular, neben Publisher) ----
        // Folgt der Rubrik (Chor → Chorsatz, HymnTune → Melodie), bis man ihn selbst waehlt.
        // Bei „Sections" hat jeder Abschnitt seinen eigenen Typ (im Abschnittsbereich) → Feld aus.
        const currentFileType = () => draft.fileTypeManual && draft.fileType
            ? draft.fileType : defaultFileTypeFor(form?.getFields().CategoryID ?? r.categoryId);
        /** Dateityp aus dem Feld fuer „Add file to this work" merken (Sections: keiner → Dialog fragt). */
        /**
         * Datei an das Werk haengen, das in dieser Sitzung gerade importiert wurde (gleicher Titel +
         * Komponist). Laeuft dessen Import noch, wartet das Anhaengen im Hintergrund darauf.
         */
        async function attachToBatchWork() {
            const hit = r.batchDuplicateRow;
            if (!hit) return;
            const created = async () => {
                while (hit.status === 'importing') await new Promise(res => setTimeout(res, 500));
                return hit.status === 'imported' && hit.result?.workId
                    ? { workId: hit.result.workId, title: hit.result.title || hit.importedWork?.title || '' } : null;
            };
            const failed = () => `“${hit.importedWork?.title || hit.filename}” was not created — create a new work or skip this file`;
            if (hit.status !== 'importing' || isSolo) {
                const cand = await created();
                if (!cand) { notify.error(failed()); return; }
                if (await attachToExisting(r, cand, { background: !isSolo })) advance();
                return;
            }
            r.status = 'attaching';
            r.error = '';
            bgTasks.push((async () => {
                const cand = await created();
                if (!cand) {
                    r.status = 'pending';
                    r.error = failed();
                    notify.error(r.error);
                    if (view === 'table') updateRow(r);
                    return false;
                }
                return attachToExisting(r, cand);
            })());
            advance();
        }
        function noteReviewFileType() {
            r.reviewFileType = draft.mode !== 'sections' && fileTypes.length ? currentFileType() : null;
        }
        /** Formular neu zeichnen, wenn sich die Sichtbarkeit des Felds aendert (Moduswechsel). */
        function renderFileType() {
            const shown = !!form?.element?.querySelector('[data-wf-ft]');
            if (shown === (draft.mode !== 'sections' && fileTypes.length > 0)) return;
            form?.refresh();
        }

        function renderModeArea() {
            const area = $('[data-modearea]');
            if (!area) return;
            if (draft.mode === 'collection') {
                const pieces = draft.pieces || [];
                const incomplete = pieces.filter(p => !p.completed).length;
                area.innerHTML = `
                    <div class="aim-mode-row">
                        <strong>${pieces.length ? plural(pieces.length, 'piece') : 'No pieces yet'}</strong>
                        ${incomplete ? `<span class="ip-pill tint-amber">${incomplete} incomplete</span>` : pieces.length ? '<span class="ip-pill tint-green">all complete</span>' : ''}
                        <button type="button" class="btn btn-primary btn-sm" data-pieces>📚 ${pieces.length ? 'Edit pieces' : 'Add pieces'}</button>
                    </div>
                    <div class="aim-muted">One entry for the whole volume plus one entry per piece (page range). Pieces take the category of the collection; empty language and voicing come from the collection.</div>`;
                $('[data-pieces]').onclick = () => openPieces();
            } else if (draft.mode === 'sections') {
                const secs = draft.sections;
                area.innerHTML = `
                    <div class="aim-mode-row">
                        <button type="button" class="btn btn-secondary btn-sm" data-detect>✂ ${secs ? 'Detect again' : 'Detect sections'}</button>
                        <span class="aim-muted">One work — score, parts and assembly edition as separate files.</span>
                    </div>
                    ${secs ? secs.map((s, k) => `
                        <div class="aim-sec${s.excluded ? ' is-excluded' : ''}" data-sec="${k}">
                            <span class="aim-muted">p. ${s.startPage}${s.endPage !== s.startPage ? '–' + s.endPage : ''}</span>
                            <input type="text" class="field-input" data-sec-label value="${escapeHtml(s.label || '')}" placeholder="Label">
                            <select class="field-select" data-sec-ft>${ftOptions(s.fileType || lookups?.default_filetype)}</select>
                            <button type="button" class="aim-rm" data-sec-toggle title="${s.excluded ? 'Include' : 'Leave out'}">${s.excluded ? '↺' : '×'}</button>
                        </div>`).join('') : ''}`;
                $('[data-detect]').onclick = async (ev) => {
                    const b = ev.currentTarget;
                    if (!await applyMarkedDeletes()) return;
                    b.disabled = true;
                    setStatus('Detecting sections…');
                    const d = await runServerJob({ action: 'detect_sections', tempFile: r.tempFile }, { signal: reviewAbort.signal });
                    if (reviewAbort.signal.aborted) return;
                    b.disabled = false;
                    if (d.error) { notify.error(`Detection failed: ${d.error}`); setStatus('Detection failed.'); return; }
                    draft.sections = (d.sections || []).map(s => ({ ...s, fileType: currentFileType(), excluded: false }));
                    renderModeArea();
                    setStatus(`${plural(draft.sections.length, 'section')} detected — check labels and file types.`);
                };
                area.querySelectorAll('[data-sec]').forEach(el => {
                    const s = draft.sections[+el.dataset.sec];
                    el.querySelector('[data-sec-label]').oninput = (e) => { s.label = e.target.value; };
                    el.querySelector('[data-sec-ft]').onchange = (e) => { s.fileType = parseInt(e.target.value, 10) || s.fileType; };
                    el.querySelector('[data-sec-toggle]').onclick = () => { s.excluded = !s.excluded; renderModeArea(); };
                });
            } else {
                area.innerHTML = '';
            }
        }

        async function openPieces() {
            if (!await applyMarkedDeletes()) return;
            const f = form.getFields();
            const album = { ...f, IsCollection: 1, Title: f.Title || r.title || 'Collection' };
            const startRows = (draft.pieces || []).map(p => ({
                Title: p.title, PageStart: p.page, PageEnd: p.page_end, ComposerID: p.composer_id || null, _composerName: p.composer_id ? '' : (p.composer || ''),
                TunesID: p.tune_id || null, _tuneName: p.tune_id ? '' : (p.tune || ''), Key: p.key || null, ...(p.fields || {}),
                _occasions: p.occasions, _occAuto: p.occAuto,
            }));
            openPiecesEditor({
                mode: 'draft',
                album,
                source: { tempFile: r.tempFile, getPdfBytes: pdfBytes },
                categories, composers, tunes: () => tunes, works: () => dataService.get('Works') || works, languages: () => languages,
                pieces: startRows,
                draftSundays: isLitCat(f.CategoryID),        // Sonntage je Stueck schon im Review
                ai: aiOn(),
                status: startRows.length ? '' : aiOn() ? 'No pieces yet — detect them with 🪄 (AI table of contents) or add them by hand.' : 'No pieces yet — add them by hand.',
                onSave: async (pieces, meta) => {
                    if (meta.deletedPages?.length) {
                        const d = await runServerJob({ action: 'edit_temp', tempFile: r.tempFile, delete: meta.deletedPages, expected_pages: r.pageCount || 0 });
                        if (d.error) { notify.error(`Could not delete the pages: ${d.error}`); return false; }
                        r.tempEdited = true;
                        r.pageCount = d.pages_after || r.pageCount;
                        r.bust++;
                        r.thumb = '';
                        reloadPreview(Math.min(currentPage(), r.pageCount));
                    }
                    draft.pieces = pieces;
                    const albumPatch = Object.fromEntries(Object.entries(meta.album || {}).filter(([, v]) => v != null && v !== ''));
                    if (Object.keys(albumPatch).length) applyToForm(form, albumPatch);
                    renderModeArea();
                    setStatus(`${plural(pieces.length, 'piece')} ready — they are created with the import.`);
                    return true;
                },
            });
        }

        // ---- Formular ----
        form = createWorkForm({
            mount: $('[data-form]'),
            work: draft.payload ? { ...draft.payload.fields, composerName: draft.payload.composerName, tuneName: draft.payload.tuneName }
                : initialWork(r),
            categories, composers, tunes: () => tunes, languages: () => languages, hymnals: () => hymnals, works: () => dataService.get('Works') || works,
            dataService,
            isCollection: draft.mode === 'collection',
            occasions: {
                catalog: occasionCatalog,
                filename: r.sourceFile || r.filename || '',
                subtitle: r.subtitle || '',
                cache: r.litCache || null,
                enabledFor: (id) => isLitCat(id),
                onLoaded: (c) => { r.litCache = c; },
                ai: aiOn(),
            },
            fileType: {
                options: () => fileTypes.map(f => ({ id: f.id ?? f.FileTypesID ?? f.FileTypeID, label: f.Type || f.name || '' })),
                get: () => currentFileType(),
                set: (id) => { draft.fileType = id; draft.fileTypeManual = !!id; },
                note: () => (draft.fileTypeManual ? 'chosen by you' : 'from the category'),
                hidden: () => draft.mode === 'sections' || !fileTypes.length,
            },
            recordings: {
                // eigene Spalte links neben den Noten, Bild ueber dem Titel (wie die Complete-Seitenspalte)
                mount: $('[data-videos]'),
                layout: 'column',
                // wie Complete: „Titel Nachname choir" — bei Orgelliteratur ohne „choir"
                queryFor: (f, last) => `${f.Title} ${last}${isOrganFamily(f.CategoryID) ? '' : ' choir'}`,
            },
            onChange: (fields) => {
                noteReviewWork(fields);
                clearTimeout(dupTimer); dupTimer = setTimeout(() => recheckDuplicates(fields), 450);
            },
            onCategoryChange: () => { renderModes(); renderFileType(); suggest?.hide(); },
        });
        suggest = bindHymnSuggest($('[data-form]'), form, setStatus);

        function saveDraft() {
            if (!form) return;
            try { draft.payload = form.getImportPayload(); } catch (err) { logger.warn('[ArchiveImporter] draft', err); }
        }

        // Beim Oeffnen gleich neu pruefen: Werke, die seit der Analyse importiert wurden (auch in
        // dieser Sitzung), kennt die Analyse noch nicht.
        noteReviewWork(form.getFields());
        recheckDuplicates(form.getFields());
        renderDupBox();
        renderModes();
        renderModeArea();
        renderFileType();

        // ---- Delete: diese Datei verwerfen, weiter zur naechsten ----
        $('[data-delete-file]').onclick = async () => {
            if (busy) return;
            await removeRow(r);              // ohne Rückfrage — siehe removeRow
            notify.success('File deleted');
            advance();
        };

        // ---- Import ----
        // Nur ueber „Import" im Review — „Apply" im Stueck-Editor fuehrt bewusst zurueck ins Review
        // (Nutzer will den Haupteintrag vor dem Import noch einmal sehen, 17.09.2026).
        async function doImport() {
            if (busy || creating || !lb.isConnected || r.status !== 'pending') return;
            const v = form.validate({ mark: true });
            const fields = form.getFields();
            if (!fields.Title) { notify.error('Title required'); return; }
            if (!fields.CategoryID) { notify.error('Pick a category'); return; }

            const real = (r.duplicates || []).filter(c => !c.info);
            const strong = !!r.batchDuplicateOf || real.some(c => c.score >= 85);
            if (strong && draft.dupDecision !== 'import') {
                const top = real[0];
                const ok = await confirmDialog({
                    title: 'Possible duplicate',
                    message: r.batchDuplicateOf ? (r.batchDuplicateKind === 'work'
                        ? `“${r.batchDuplicateOf}” was just imported in this session — same title and composer.`
                        : `The same file was added twice (“${r.batchDuplicateOf}”).`)
                        : `“${top.title}”${top.composer ? ` — ${top.composer}` : ''} is already in the archive (${REASON_LABELS[top.reason] || top.reason}).`,
                    details: 'Create a new work anyway? To add the file to the existing work instead, use “Add file to this work”.',
                    confirmText: 'Create anyway', cancelText: 'Go back',
                });
                if (!ok) return;
                draft.dupDecision = 'import';
                renderDupBox();
            }

            const mode = draft.mode;
            if (mode === 'collection' && !(draft.pieces || []).length) {
                const ok = await confirmDialog({
                    title: 'No pieces yet',
                    message: 'Create the collection without pieces?',
                    details: 'You can add the pieces later in the archive. Or open “Add pieces” first.',
                    confirmText: 'Create without pieces', cancelText: 'Add pieces',
                });
                if (!ok) { openPieces(); return; }
            }
            if (!v.ok) {
                const ok = await confirmDialog({
                    title: 'Required fields missing',
                    message: `Still missing: ${v.labels.join(', ')}.`,
                    details: 'You can import now — the work is saved as incomplete and shows up as “incomplete”. Or fill in the fields first.',
                    confirmText: 'Import as incomplete', cancelText: 'Keep editing',
                });
                if (!ok) return;
            }

            const meta = {
                mode, title: fields.Title, categoryId: fields.CategoryID, publisher: fields.Publisher || '',
                occasions: mode === 'single' && isLitCat(fields.CategoryID) ? form.getOccasions() : [],
                links: mode === 'single' ? form.getLinks() : [],
                // Sammelband: im Stueck-Editor gepruefte Sonntage (occasions undefined = KI nach dem Import)
                pieceSundays: mode === 'collection' ? (draft.pieces || []).map(p => ({ title: p.title, occasions: p.occasions })) : [],
            };
            saveDraft();

            // Per Doppelklick markierte Seiten jetzt loeschen. Bei erkannten Abschnitten verschoebe das
            // deren Seitenbereiche — dann erst neu erkennen lassen.
            if (marked.length && mode === 'sections' && (draft.sections || []).length) {
                notify.warning('Pages are marked for deletion — detect the sections again first (the page numbers change).');
                return;
            }
            if (!await applyMarkedDeletes()) return;

            const payload = form.getImportPayload();
            const base = {
                ...payload,
                tempFile: r.tempFile || '', stagedFileId: r.stagedFileId || '', tempEdited: !!r.tempEdited,
                sourceFile: r.sourceFile || '',   // aus dem Server-Ordner: Datei danach dort löschen, Werk als OLQA-Archiv markieren
                async: true,
            };
            let job;
            if (mode === 'collection') {
                job = { action: 'import_collection', ...base, fileType: currentFileType(), pieces: draft.pieces || [] };
            } else if (mode === 'sections' && (draft.sections || []).filter(s => !s.excluded).length > 1) {
                job = { action: 'import', ...base, sections: draft.sections.filter(s => !s.excluded).map(s => ({ startPage: s.startPage, endPage: s.endPage, label: s.label, fileType: s.fileType })) };
            } else {
                job = { action: 'import', ...base, fileType: currentFileType() };
            }
            r.status = 'importing';
            r.error = '';
            // Ab jetzt zaehlt dieses Werk als „in dieser Sitzung importiert" (Duplikat-Abgleich der uebrigen Dateien)
            noteReviewWork(fields);
            r.importedWork = { ...r.reviewWork };
            markBatchDuplicates();
            if (view === 'table') rows.filter(x => x !== r && x.batchDuplicateKind === 'work').forEach(updateRow);
            if (isSolo) {
                // Solo: auf das Anlegen warten, dann Fenster zu + Werk oeffnen (finishSolo)
                setCreating(true, 'Creating the work…');
                await runImport(r, job, meta);
                if (!lb.isConnected) return;
                if (r.status === 'imported') { advance(); return; }
                setCreating(false, r.status === 'unknown' ? 'The server did not confirm — check the archive before creating this work again.' : `Could not create the work: ${r.error || 'unknown error'}`);
                return;
            }
            bgTasks.push(runImport(r, job, meta));
            advance();
        }
        $('[data-import]').onclick = () => doImport();
    }

    /** Werte ins Formular schreiben — vorher den Fokus aus dem Formular nehmen: work-form zeichnet bei
     *  setValues neu, und das entfernte, fokussierte Feld feuerte sonst noch „change" mit dem ALTEN Wert. */
    function applyToForm(form, patch, { refocus = '' } = {}) {
        if (!form) return;
        const a = document.activeElement;
        if (a && form.element.contains(a)) a.blur();
        form.setValues(patch);
        if (refocus) form.element.querySelector(`[data-wf="${refocus}"]`)?.focus();
    }

    // ---- HymnTune: Titel-Vorschlaege aus dem Bestand (Titel + Tune + Komponist uebernehmen) ----
    const tuneName = (id) => { const t = tunes.find(x => String(x.TunesID ?? x.id) === String(id)); return t ? (t.Tune || '') : ''; };
    function hymnSuggestions(query) {
        const q = normalizeText(query);
        if (q.length < 2) return [];
        const groups = new Map();
        for (const w of (dataService.get('Works') || works)) {
            if (catName(w.CategoryID) !== 'hymntune' || !w.Title || w.ParentWorkID) continue;
            const t = normalizeText(w.Title);
            const pos = t.indexOf(q);
            if (pos < 0) continue;
            const key = `${t}|${w.TunesID || ''}`;
            const g = groups.get(key) || { title: w.Title, tuneId: w.TunesID || '', composerId: w.ComposerID || '', count: 0, starts: pos === 0 };
            g.count++;
            if (!g.composerId && w.ComposerID) g.composerId = w.ComposerID;
            groups.set(key, g);
        }
        return [...groups.values()].sort((a, b) => (b.starts - a.starts) || a.title.localeCompare(b.title)).slice(0, 8);
    }

    /** Vorschlagsliste unter dem Titelfeld (nur Kategorie HymnTune). */
    function bindHymnSuggest(card, form, setStatus) {
        if (!card || !form) return null;
        const box = document.createElement('div');
        box.className = 'aim-suggest';
        box.hidden = true;
        card.appendChild(box);
        let items = [];
        let active = -1;
        const isTitle = (el) => el?.matches?.('[data-wf="Title"]');
        const hide = () => { box.hidden = true; box.innerHTML = ''; items = []; active = -1; };
        const place = (inp) => {
            const cr = card.getBoundingClientRect();
            const ir = inp.getBoundingClientRect();
            box.style.top = `${ir.bottom - cr.top + 2}px`;
            box.style.left = `${ir.left - cr.left}px`;
            box.style.width = `${ir.width}px`;
        };
        const render = (inp) => {
            if (catName(form.getFields().CategoryID) !== 'hymntune') return hide();
            items = hymnSuggestions(inp.value);
            if (!items.length) return hide();
            active = -1;
            box.innerHTML = `<div class="aim-suggest-head">Existing hymns — pick one to take over title, tune and composer</div>` + items.map((it, i) => {
                const meta = [tuneName(it.tuneId), it.composerId ? composerName(it.composerId) : '', `${it.count} ${it.count === 1 ? 'entry' : 'entries'}`].filter(Boolean).join(' · ');
                return `<div class="aim-suggest-item" data-i="${i}"><span class="aim-suggest-title">${escapeHtml(it.title)}</span><span class="aim-suggest-meta">${escapeHtml(meta)}</span></div>`;
            }).join('');
            place(inp);
            box.hidden = false;
        };
        const highlight = () => box.querySelectorAll('.aim-suggest-item').forEach((el, i) => el.classList.toggle('is-active', i === active));
        const pick = (i) => {
            const it = items[i];
            if (!it) return;
            const patch = { Title: it.title };
            if (it.tuneId) patch.TunesID = it.tuneId;
            if (it.composerId) patch.ComposerID = it.composerId;
            hide();
            applyToForm(form, patch, { refocus: 'Title' });
            setStatus('Taken over from the existing hymn — title, tune and composer.');
        };
        const onInput = (e) => { if (isTitle(e.target)) render(e.target); };
        const onKey = (e) => {
            if (!isTitle(e.target) || box.hidden) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); highlight(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); highlight(); }
            else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(active); }
            // ESC schliesst nur die Liste, nicht das Review (modal-manager lauscht am document)
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
        };
        const onBlur = (e) => { if (isTitle(e.target)) hide(); };
        card.addEventListener('input', onInput);
        card.addEventListener('keydown', onKey);
        card.addEventListener('focusout', onBlur);
        // mousedown statt click: sonst schliesst der blur die Liste, bevor der Klick ankommt
        box.addEventListener('mousedown', (e) => {
            const el = e.target.closest('[data-i]');
            e.preventDefault();
            if (el) pick(Number(el.dataset.i));
        });
        return {
            hide,
            destroy: () => { card.removeEventListener('input', onInput); card.removeEventListener('keydown', onKey); card.removeEventListener('focusout', onBlur); box.remove(); },
        };
    }

    /**
     * Solo fertig (angelegt, angehaengt, ersetzt, uebersprungen, geloescht): Fenster schliessen; bei einem
     * Werk die Caches neu laden und das Werk oeffnen — neu angelegt im Bearbeiten-Modus (fehlende Felder).
     */
    async function finishSolo(r) {
        solo = null;
        const res = r.result;
        const done = ['imported', 'attached', 'overwritten'].includes(r.status) && res?.workId;
        if (!done) { modalManager.close(backdrop); return; }
        await reloadCaches();
        view = 'closing';                  // cleanup laedt die Caches dann nicht noch einmal
        if (r.status === 'imported') {
            const kids = (res.children || []).filter(c => (c.missing || []).length).length;
            const bits = [];
            if ((res.missing || []).length) bits.push(`still missing: ${res.missing.map(f => FIELD_LABELS[f] || f).join(', ')}`);
            if (kids) bits.push(`${plural(kids, 'piece')} incomplete`);
            if (bits.length) notify.warning(`“${res.title}” created — ${bits.join(' · ')}`);
            else notify.success(`“${res.title}” created${(res.children || []).length ? ` with ${plural(res.children.length, 'piece')}` : ''}`);
        }
        if (enrichTasks.length) Promise.allSettled(enrichTasks).then(() => reloadCaches(['Works'])).catch(() => {});
        modalManager.close(backdrop);
        await openWork(res.workId, { editMode: r.status === 'imported' });
    }

    async function runImport(r, job, meta) {
        const res = await runServerJob(job, { pollMs: 2000 });
        if (res.error || !res.ok) {
            if (res.unknown) {
                r.status = 'unknown';
                r.error = 'The server did not confirm the import. Check the archive before importing this file again.';
            } else {
                r.status = 'pending';
                r.error = res.error || 'Import failed';
            }
            r.importedWork = null;
            markBatchDuplicates();
            notify.error(`Import of “${meta.title}” failed: ${res.error || 'unknown error'}`);
            logger.error('[ArchiveImporter] import failed', r.filename, res);
            if (view === 'table') updateRow(r);
            return;
        }
        const workId = res.work_id || res.album_id;
        r.status = 'imported';
        r.pdfBytes = null;   // Vorschau-Bytes freigeben
        r.result = {
            kind: meta.mode === 'collection' ? 'collection' : 'single', workId, title: meta.title,
            completed: Number(res.completed) === 1, missing: res.missing || [], children: res.children || [],
        };
        createdWorks.push({ WorksID: workId, CategoryID: meta.categoryId, ComposerID: res.composer_id || null });
        refreshQueued = true;
        if (view === 'table') updateRow(r);

        // Anreicherung: laeuft weiter, blockiert „Done" nicht.
        enrichTasks.push((async () => {
            // Im Review gewaehlte YouTube-Aufnahmen → External Links des neuen Werks
            for (const url of (meta.links || [])) {
                if (!res.work_id) break;
                try {
                    const lr = await fetch('/api/db-proxy.php?table=ExternalLinks', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
                        body: JSON.stringify({ fields: { WorksID: res.work_id, Url: url } }),
                    });
                    if (!lr.ok) throw new Error(`HTTP ${lr.status}`);
                } catch (err) { logger.warn('[ArchiveImporter] add link', err); notify.warning(`A recording link for “${meta.title}” could not be saved`); }
            }
            if (meta.occasions.length && res.work_id) {
                try { await applyOccasions(res.work_id, meta.occasions); }
                catch (err) { logger.warn('[ArchiveImporter] apply occasions', err); notify.warning(`Sundays for “${meta.title}” could not be saved`); }
            }
            // Chorbuch: Sonntage PRO STUECK (je Eintrag ein eigener KI-Abgleich, nacheinander).
            if (meta.mode === 'collection' && isLitCat(meta.categoryId) && r.result.children.length) {
                const reviewed = meta.pieceSundays || [];
                for (const [i, ch] of r.result.children.entries()) {
                    // Im Review gepruefte Sonntage haben Vorrang (auch „keine" = bewusst leer)
                    const pr = (reviewed[i] && reviewed[i].title === ch.title) ? reviewed[i]
                        : reviewed.find(x => x.title === ch.title);
                    if (pr && Array.isArray(pr.occasions)) {
                        if (pr.occasions.length) {
                            try { await applyOccasions(ch.work_id, pr.occasions); }
                            catch (err) { logger.warn('[ArchiveImporter] apply piece occasions', err); }
                        }
                        continue;
                    }
                    if (!aiOn()) continue;
                    try {
                        const d = await suggestAdhoc({ title: ch.title || '', composer: ch.composer || '' });
                        const occ = (d.suggestions || []).filter(s => s && s.occasion_key && s.confidence !== 'low');
                        if (occ.length) await applyOccasions(ch.work_id, occ.map(s => ({ occasion_key: s.occasion_key, cycle: s.cycle || null, confidence: s.confidence || null, reason: s.reason || null })));
                    } catch (err) { /* einzelnes Stueck bleibt unzugeordnet */ }
                }
            }
            // GIA-Chorstueck → Demo-Aufnahme (Server prueft Publisher + verifiziert streng)
            if (isChoir(meta.categoryId) && res.work_id && /gia/i.test(meta.publisher)) {
                await postArchive({ action: 'fetch_recording', work_id: res.work_id }).catch(() => {});
            }
        })().catch(err => logger.error('[ArchiveImporter] enrichment failed', err)));
    }

    async function skipFile(r) {
        const fromFolder = !!r.sourceFile;
        const ok = await confirmDialog({
            title: 'Skip this file',
            message: `Skip “${r.filename}”?`,
            details: fromFolder
                ? 'Nothing is created. The file stays in the upload folder and moves to the end of the queue.'
                : 'Nothing is created. The uploaded copy is deleted.',
            confirmText: 'Skip', danger: !fromFolder,
        });
        if (!ok) return false;
        if (r.stagedFileId) discardStagedFile(r.stagedFileId).catch(() => {});
        if (r.tempFile) postArchive({ action: 'delete_temp', tempFile: r.tempFile }).catch(() => {});
        if (fromFolder) postArchive({ action: 'skip_folder', file: r.sourceFile }).catch(err => logger.error('[ArchiveImporter] skip_folder', err));
        r.status = 'skipped';
        r.pdfBytes = null;
        r.skippedAsDuplicate = (r.duplicates || []).some(c => !c.info) || !!r.batchDuplicateOf;
        notify.info(fromFolder ? 'Skipped — moved to the end of the upload folder queue' : 'File skipped');
        return true;
    }

    // ---- Datei an vorhandenes Werk haengen / vorhandene Datei ersetzen ----
    /**
     * Datei an ein vorhandenes Werk haengen. Im Review (background: true) laeuft das wie Import und
     * Delete: sofort weiter zur naechsten Datei, der Server-Job im Hintergrund. Schlaegt er fehl,
     * steht die Datei wieder offen in der Liste. Der Server entfernt danach die Quelldatei aus dem
     * Server-Ordner (attachToWork → aiRemoveSourceFile).
     */
    async function attachToExisting(r, cand, { background = false } = {}) {
        const target = cand.parentWorkId || cand.workId;
        const targetTitle = cand.parentTitle || cand.title;
        // Im Review steht der Dateityp schon im Feld „File type" → ohne Rueckfrage nehmen.
        // Nur wenn keiner gewaehlt ist (z. B. Modus „Sections"), fragt der Dialog nach.
        const ft = r.reviewFileType
            || await pickFileType(cand.parentWorkId ? `The file is added to the collection “${cand.parentTitle}”.` : '', defaultFileTypeFor(cand.categoryId));
        if (ft === null) return false;
        const run = async () => {
            const d = await runServerJob({ action: 'attach', tempFile: r.tempFile || '', stagedFileId: r.stagedFileId || '', sourceFile: r.sourceFile || '', work_id: target, file_type: ft, async: true });
            if (d.error || !d.ok) {
                r.status = 'pending';
                r.error = `Could not add the file to “${targetTitle}”: ${d.error || 'unknown error'}`;
                notify.error(r.error);
                if (view === 'table') updateRow(r);
                return false;
            }
            r.status = 'attached';
            r.pdfBytes = null;
            r.result = { kind: 'attached', workId: target, title: targetTitle };
            refreshQueued = true;
            notify.success(`File added to “${targetTitle}”`);
            if (/gia/i.test(r.publisher || '')) enrichTasks.push(postArchive({ action: 'fetch_recording', work_id: target, publisher: 'GIA' }).catch(() => {}));
            if (view === 'table') updateRow(r);
            return true;
        };
        if (background) {
            r.status = 'attaching';
            r.error = '';
            bgTasks.push(run());
            return true;
        }
        notify.info('Adding the file…');
        return run();
    }

    function pickFileType(note = '', preselect = null) {
        return new Promise((resolve) => {
            let value = null;
            const lb = document.createElement('div');
            lb.className = 'aim-backdrop';
            lb.innerHTML = `
                <div class="aim-modal aim-modal--small" role="dialog" aria-label="File type">
                    <div class="aim-head"><h3>Add as which file type?</h3><button type="button" class="aim-x" title="Close">&times;</button></div>
                    <div class="aim-body">
                        <div class="field-group"><label for="aimFtSel">File type</label>
                            <select id="aimFtSel" class="field-select">${ftOptions(preselect || lookups?.default_filetype)}</select></div>
                        ${note ? `<p class="aim-muted">${escapeHtml(note)}</p>` : ''}
                    </div>
                    <div class="aim-foot"><button type="button" class="btn btn-secondary" data-c>Cancel</button><button type="button" class="btn btn-primary" data-ok>Add file</button></div>
                </div>`;
            const close = openLayer(lb, { onClose: () => resolve(value) });
            lb.querySelector('.aim-x').onclick = close;
            lb.querySelector('[data-c]').onclick = close;
            lb.querySelector('[data-ok]').onclick = () => { value = parseInt(lb.querySelector('#aimFtSel').value, 10) || lookups?.default_filetype || 6; close(); };
        });
    }

    function openCompare(r, cand, onResolved) {
        if (!cand) return;
        const exFile = (cand.files || [])[0];
        const lb = document.createElement('div');
        lb.className = 'aim-backdrop';
        lb.innerHTML = `
            <div class="aim-modal aim-modal--compare" role="dialog" aria-label="Compare">
                <div class="aim-head"><h3>Compare with the archive</h3><button type="button" class="aim-x" title="Close">&times;</button></div>
                <div class="aim-body">
                    <div class="aim-compare">
                        <div class="aim-compare-col is-new" data-col-new>
                            <h5>New: ${escapeHtml(r.title || r.filename)}</h5>
                            ${r.tempFile ? scorePreviewHtml() : '<div class="aim-center">The uploaded copy has expired</div>'}
                        </div>
                        <div class="aim-compare-col is-existing" data-col-ex>
                            <h5>In the archive: ${escapeHtml(cand.title)}${cand.composer ? ` — ${escapeHtml(cand.composer)}` : ''}${cand.parentTitle ? ` <span class="aim-muted">(piece in “${escapeHtml(cand.parentTitle)}”)</span>` : ''}</h5>
                            ${exFile ? scorePreviewHtml() : '<div class="aim-center">No preview</div>'}
                            <div class="aim-muted" style="padding:6px 12px">${(cand.files || []).map(f => escapeHtml(f.name)).join(', ') || 'No files'}</div>
                        </div>
                    </div>
                </div>
                <div class="aim-foot">
                    <span class="aim-foot-status"></span>
                    <button type="button" class="btn btn-secondary" data-skip>Skip this file</button>
                    ${exFile?.id && !cand.parentWorkId && !cand.isCollection ? '<button type="button" class="btn btn-secondary" data-over>Replace file</button>' : ''}
                    <button type="button" class="btn btn-primary" data-attach>Add file to this work</button>
                </div>
            </div>`;
        // Beide Noten nebeneinander zum Durchscrollen (gleiche Vorschau wie im Review, grob gerendert).
        const viewers = [];
        const close = openLayer(lb, { onClose: () => { viewers.forEach(v => v.destroy()); if (view === 'table') renderTable(); } });
        const $ = (s) => lb.querySelector(s);
        $('.aim-x').onclick = close;
        if (r.tempFile) {
            viewers.push(mountScorePreview($('[data-col-new] [data-pv]'),
                cachedPdfBytes(() => `${API}?action=temp_pdf&tempFile=${encodeURIComponent(r.tempFile)}&v=${r.bust}&preview=1`)));
        }
        if (exFile) {
            // Stueck im Sammelband: nur seine Seiten zeigen — download.php schneidet den Bereich des Stuecks
            // aus der Band-PDF aus, wenn man es mit der Werk-ID des STUECKS anfragt. Hat das Stueck keine
            // eigene Files-Zeile (aeltere Baende), gibt es 404 → dann doch der ganze Band.
            const urlFor = (wid) => `/src/server/download.php?worksId=${encodeURIComponent(wid)}&file=${encodeURIComponent(exFile.name)}&preview=1`;
            const pieceBytes = cachedPdfBytes(() => urlFor(cand.workId));
            const albumBytes = cachedPdfBytes(() => urlFor(cand.parentWorkId || cand.workId));
            const exBytes = cand.parentWorkId ? () => pieceBytes().catch(() => albumBytes()) : albumBytes;
            viewers.push(mountScorePreview($('[data-col-ex] [data-pv]'), exBytes));
        }
        const done = () => { close(); onResolved?.(); };
        $('[data-skip]').onclick = async () => { if (await skipFile(r)) done(); };
        $('[data-attach]').onclick = async () => { if (await attachToExisting(r, cand)) done(); };
        $('[data-over]')?.addEventListener('click', async () => { if (await replaceExistingFile(r, cand)) done(); });
    }

    /**
     * Altes Werk aus dem Archiv loeschen (Dubletten-Liste im Review) — gleicher Weg wie der Loeschen-Knopf
     * im Werk-Dialog (behaviors/archive.js): db-proxy DELETE nimmt Stuecke eines Bandes und die Dateien mit.
     * Die neue Datei bleibt im Review und kann danach normal importiert werden. true = geloescht.
     */
    async function deleteExistingWork(cand) {
        const allWorks = dataService.get('Works') || [];
        const childCount = allWorks.filter(w => String(w.ParentWorkID) === String(cand.workId)).length;
        const ok = await confirmDialog({
            title: 'Delete work',
            message: `Delete “${cand.title}”${cand.composer ? ` — ${cand.composer}` : ''} from the archive?`,
            details: (cand.parentWorkId ? `It is a piece in “${cand.parentTitle}” — only this piece is deleted, the collection stays. ` : '')
                + (childCount > 0 ? `This collection has ${plural(childCount, 'piece')} — they are deleted too. ` : '')
                + 'The work cannot be restored; its files move to the Google Drive trash.',
            confirmText: 'Delete', danger: true,
        });
        if (!ok) return false;
        try {
            const res = await fetch(`/api/db-proxy.php?table=Works&id=${encodeURIComponent(cand.workId)}`, { method: 'DELETE', credentials: 'same-origin' });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || `HTTP ${res.status}`);
            }
            const result = await res.json().catch(() => ({}));
            const gone = new Set((result.deletedIds || [cand.workId]).map(String));
            dataService.setLocalData('Works', allWorks.filter(w => !gone.has(String(w.WorksID ?? w.id))));
            window.dispatchEvent(new CustomEvent('worksData-deleted', { detail: { WorksID: cand.workId } }));
            refreshQueued = true;
            notify.success(gone.size > 1 ? `${gone.size} entries deleted` : `“${cand.title}” deleted`);
            return true;
        } catch (err) {
            logger.error('[ArchiveImporter] delete work failed', err);
            notify.error(`Could not delete: ${err.message}`);
            return false;
        }
    }

    /** Vorhandene Datei eines Archiv-Werks durch die neue ersetzen (kein neues Werk). true = ersetzt. */
    async function replaceExistingFile(r, cand) {
        const exFile = (cand.files || [])[0];
        if (!exFile?.id) { notify.error('This work has no file to replace'); return false; }
        // Stueck im Sammelband: die Datei gehoert dem ganzen Band — Ersetzen zerstoerte die Seiten aller Stuecke.
        if (cand.parentWorkId) { notify.error('This is a piece in a collection — its file belongs to the whole collection and cannot be replaced here'); return false; }
        // Keine Rueckfrage mehr (Nutzerwunsch 27.09.2026): der Klick auf „Replace" ist die Entscheidung;
        // die alte Datei landet ohnehin im Drive-Papierkorb.
        if (!r.tempFile) { notify.error('The uploaded copy has expired — please upload the file again.'); return false; }
        const d = await runServerJob({ action: 'overwrite', tempFile: r.tempFile, stagedFileId: r.stagedFileId || '', sourceFile: r.sourceFile || '', work_id: cand.workId, existing_file_id: exFile.id, async: true });
        if (d.error || !d.ok) { notify.error(`Could not replace the file: ${d.error || 'unknown error'}`); return false; }
        r.status = 'overwritten';
        r.result = { kind: 'overwritten', workId: cand.workId, title: cand.title };
        refreshQueued = true;
        notify.success(`File in “${cand.title}” replaced`);
        return true;
    }

    // ---- Seiten loeschen (Temp-Kopie, serverseitig) ----
    function openPagesDialog(r, preset, onApply) {
        const marked = new Set(preset || []);     // im Review schon per Doppelklick markierte Seiten
        const total = r.pageCount || 1;
        const lb = document.createElement('div');
        lb.className = 'aim-backdrop';
        lb.innerHTML = `
            <div class="aim-modal aim-modal--pages" role="dialog" aria-label="Delete pages">
                <div class="aim-head"><h3>🗑 Delete pages</h3><span class="aim-muted" data-count></span><button type="button" class="aim-x" title="Close">&times;</button></div>
                <div class="aim-body">
                    <p class="aim-muted" style="margin-top:0">Click the pages to leave out. The file is shortened before the import — the upload on Google Drive stays untouched until then.</p>
                    <div class="aim-pages-grid">
                        ${Array.from({ length: total }, (_, i) => `<button type="button" class="aim-page" data-page="${i + 1}"><img alt="" loading="lazy" src="${escapeHtml(tempThumbUrl(r, i + 1, 240))}"><span>p. ${i + 1}</span></button>`).join('')}
                    </div>
                </div>
                <div class="aim-foot"><button type="button" class="btn btn-secondary" data-c>Cancel</button><button type="button" class="btn btn-danger" data-ok disabled>Delete pages</button></div>
            </div>`;
        const close = openLayer(lb);
        const okBtn = lb.querySelector('[data-ok]');
        const refresh = () => {
            lb.querySelector('[data-count]').textContent = `${marked.size} marked · ${total - marked.size} remaining`;
            okBtn.disabled = marked.size === 0 || marked.size >= total;
        };
        lb.querySelector('.aim-x').onclick = close;
        lb.querySelector('[data-c]').onclick = close;
        lb.querySelector('.aim-pages-grid').addEventListener('click', (e) => {
            const b = e.target.closest('[data-page]');
            if (!b) return;
            const n = Number(b.dataset.page);
            if (marked.has(n)) marked.delete(n); else marked.add(n);
            b.classList.toggle('is-marked', marked.has(n));
            refresh();
        });
        okBtn.onclick = async () => {
            const pages = [...marked].sort((a, b) => a - b);
            okBtn.disabled = true;
            okBtn.textContent = 'Deleting…';
            const ok = await onApply(pages);
            if (ok) close();
            else { okBtn.textContent = 'Delete pages'; refresh(); }
        };
        refresh();
    }

    // ════════════════════════════════════════════════════════
    // ABSCHLUSS
    // ════════════════════════════════════════════════════════
    async function finish() {
        if (busyRows().length) {
            const ok = await confirmDialog({
                title: 'Files still in progress',
                message: `${plural(busyRows().length, 'file')} ${busyRows().length === 1 ? 'is' : 'are'} still being uploaded or analyzed.`,
                details: 'Finish now? Those files are not imported.',
                confirmText: 'Finish now', cancelText: 'Wait',
            });
            if (!ok) return;
        }
        const open = bgTasks.slice();
        if (open.length) {
            view = 'finishing';
            let settled = 0;
            body.innerHTML = `<div class="aim-center">
                <span class="aim-spin aim-spin--lg"></span>
                <div data-fin>Finishing imports… (0/${open.length})</div>
                <button type="button" class="btn btn-secondary" data-fin-skip style="margin-top:14px">Close now</button>
                <div class="aim-muted" style="margin-top:6px">Imports keep running on the server.</div>
            </div>`;
            foot.hidden = true;
            const tick = () => { const t = body.querySelector('[data-fin]'); if (t) t.textContent = `Finishing imports… (${settled}/${open.length})`; };
            const tracked = open.map(p => Promise.allSettled([p]).then(() => { settled++; tick(); }));
            const escape = new Promise(res => { body.querySelector('[data-fin-skip]').onclick = res; });
            const deadline = new Promise(res => setTimeout(res, FINISH_TIMEOUT_MS));
            await Promise.race([Promise.all(tracked), escape, deadline]);
        }
        if (closed) return;
        await reloadCaches();
        if (enrichTasks.length) {
            Promise.allSettled(enrichTasks).then(() => reloadCaches(['Works'])).catch(() => {});
        }
        // Keine Zusammenfassungs-Seite mehr (Nutzerwunsch 18.09.2026): kurze Meldung, dann zu.
        // Liegen noch nicht importierte Dateien in der Liste, fragt requestClose wie beim X nach.
        notifyResult();
        view = 'closing';                  // cleanup laedt die Caches dann nicht noch einmal
        await requestClose();
        if (!closed) renderTable();        // „Keep working" → zurueck zur Liste
    }

    /** Ergebnis als kurze Meldung: angelegt / angehaengt / fehlgeschlagen. */
    function notifyResult() {
        const imported = rows.filter(r => r.status === 'imported');
        const attached = rows.filter(r => r.status === 'attached' || r.status === 'overwritten').length;
        const failed = rows.filter(r => ['error', 'unknown'].includes(r.status) || (r.status === 'pending' && r.error)).length;
        const pieces = imported.reduce((n, r) => n + (r.result?.children || []).length, 0);
        const incomplete = imported.filter(r => (r.result?.missing || []).length
            || (r.result?.children || []).some(c => (c.missing || []).length)).length;
        const bits = [];
        if (imported.length) bits.push(`${plural(imported.length, 'work')} imported${pieces ? ` (+ ${plural(pieces, 'piece')})` : ''}`);
        if (attached) bits.push(`${plural(attached, 'file')} added to existing works`);
        if (incomplete) bits.push(`${incomplete} with empty required fields`);
        if (failed) bits.push(`${failed} failed`);
        if (!bits.length) return;
        (failed ? notify.warning : notify.success)(bits.join(' · '));
    }

    async function reloadCaches(tables = ['Works', 'Files', 'Composer', 'Tunes']) {
        if (!refreshQueued && !createdWorks.length) return;
        try { await Promise.all(tables.map(t => dataService.load(t, true))); }
        catch (e) { logger.warn('[ArchiveImporter] reload caches', e); }
        if (tables.includes('Works')) window.dispatchEvent(new CustomEvent('worksData-updated'));
        if (tables.includes('Files')) window.dispatchEvent(new CustomEvent('filesData-updated'));
        if (tables.includes('Composer')) window.dispatchEvent(new CustomEvent('composerData-updated'));
    }

    showDropzone();
    loadLookups().then(() => {
        const hint = view === 'start' && body.querySelector('[data-drop-hint]');
        if (hint) hint.textContent = dropHint();
    });
}
