/**
 * /src/core/archive-completion/pieces-editor.js
 * Stueck-Editor eines Sammelbands: EINE Tabelle fuer alle Stuecke —
 *   • Seite von–bis, Titel, Pflicht- und Kann-Felder der Kategorie des Bandes (rules.js),
 *   • band-weite Felder einmal oben (ALBUM_WIDE_BY_CATEGORY, z. B. Instruments),
 *   • „Set for all"-Zeile, 🪄 KI-Inhaltsverzeichnis (analyze_toc als Hintergrund-Job),
 *   • 🎵 Tunes aus dem Archiv, 👤 Komponist des Bandes → alle Stuecke,
 *   • ganzes Heft rechts daneben (pdf.js), Seiten per Doppelklick zum Loeschen markieren.
 *
 * Zwei Betriebsarten:
 *   mode 'existing' — der Band existiert (Werk-Dialog im Archiv): Speichern schreibt selbst — Band und
 *     bestehende Stuecke per db-proxy-Bulk, neue per promote_collection, vorgemerkte per
 *     delete_pieces, markierte Seiten per delete_pages direkt auf Drive.
 *   mode 'draft' — der Band ist noch nicht angelegt (Einzel-Upload/Bulk-Import): NICHTS wird
 *     geschrieben; „Save all" liefert die Stueckliste an onSave(pieces, meta).
 *
 * Seitenbereiche sind reine Metadaten (alle Stuecke zeigen auf dieselbe PDF des Bandes).
 * Completed je Stueck = rules.isComplete (mit Vererbung vom Band).
 */

import { notify } from '../notifications.js';
import { logger } from '../logger.js';
import { confirm } from '../confirmDialog.js';
import { escapeHtml } from '../utils.js';
import { KEY_OPTIONS, formatDurationForDisplay, formatDurationForNinox } from '../archive-helpers.js';
import { showOccasionEditor } from '../../components/OccasionEditorModal.js';
import {
    requiredFields, optionalFields, albumWideFields, isComplete, INHERIT_FROM_PARENT, INT_FIELDS,
} from './rules.js';
import { workId, childrenOf } from './collections.js';
import { splitOpusFromTitle, mergeOpus } from '../opus.js';
import { matchComposerId, matchTuneId, buildTitleTuneIndex, suggestTuneId, ensureTuneId } from './matching.js';
import { postArchive, analyzeToc } from './server-jobs.js';
import { loadPdfJs, remapPageRange, rotateFileOnDrive, deletePagesOnDrive } from './pdf-tools.js';
import { fetchAssignedMap, suggestAdhoc } from './occasion-panel.js';
import {
    composerOptions, languageOptions, tuneOptions, refrainOptions, difficultyOptions,
    isVariousComposer, VOICING_SUGGESTIONS, INSTRUMENT_SUGGESTIONS,
} from './options.js';
import { ensureCompletionCss } from './styles.js';
import { MASS_PARTS, guessMassPart } from '../mass-parts.js';

const BATCH_WIDTHS = {
    Title: '22%', ComposerID: '14%', LanguageID: '10%', Voicing: '11%',
    Key: '9%', Difficulty: '9%', Duration: '8%', RehearsalsNeeded: '6%',
    AlleluiaRefrain: '16%',
    Instruments: '16%',
    TunesID: '16%',
};

const BATCH_LABELS = {
    Title: 'Title', ComposerID: 'Composer', LanguageID: 'Language', Voicing: 'Voicing',
    Key: 'Key', Difficulty: 'Difficulty', Duration: 'Duration', RehearsalsNeeded: 'Reh.',
    AlleluiaRefrain: 'Refrain',
    Instruments: 'Instruments',
    TunesID: 'Tune',
};

// Felder, die promote_collection fuer neue Stuecke direkt mit anlegt (Whitelist dort).
const PIECE_EXTRA_FIELDS = ['Difficulty', 'Duration', 'Instruments', 'RehearsalsNeeded', 'LanguageID', 'Voicing', 'AlleluiaRefrain'];

/** Feldwert aus einem Control in die DB-Form bringen (Duration → ms, Ganzzahl-Felder → int). */
function pieceFieldValue(field, raw) {
    if (field === 'Duration') return formatDurationForNinox(raw);
    if (INT_FIELDS.includes(field)) {
        if (raw === '' || raw == null) return null;
        const n = parseInt(raw, 10);
        return Number.isNaN(n) ? null : n;
    }
    return (raw === '' || raw == null) ? null : String(raw);
}

const PIECES_VIEWER_KEY = 'complete.piecesViewer';
function piecesViewerOn() {
    try { return localStorage.getItem(PIECES_VIEWER_KEY) !== 'off'; } catch { return true; }
}

// Die Notenvorschau muss nicht scharf sein (ausdruecklicher Nutzerwunsch): gerechnet wird mit
// hoechstens 1 Pixel pro CSS-Pixel und nie breiter als PIECES_VIEW_MAX_PX — der Browser skaliert
// hoch. Das rendert spuerbar schneller und braucht einen Bruchteil des Speichers (Retina: ¼).
const PIECES_VIEW_MAX_PX = 900;

const listOf = (v) => (typeof v === 'function' ? (v() || []) : (v || []));

/**
 * Seitenansicht des ganzen Hefts. Liefert eine kleine API:
 * goTo(n), currentPage(), setRange(von, bis, titel), setMarkers([{page, title}]), deletedPages(), clearDeleted(),
 * total(), onPageClick(n) / onDeletedChange(pages) — vom Editor gesetzt, destroy().
 * Auch die Review-Vorschau in „Add to archive“ (ArchiveImporter) nutzt ihn — dort ohne Loeschmarkierung.
 * @param {Element} overlay  Wurzel mit #cbeVPages, #cbeVPage, #cbeVTotal, #cbeVPiece, .cbe-vbar
 * @param {() => Promise<ArrayBuffer>} getBytes
 * @param {object} [opts]
 * @param {boolean} [opts.markDeletes=true]  Doppelklick markiert eine Seite zum Loeschen
 * @param {() => (true|string)} [opts.canMarkDelete]  Sperre fuers Markieren: Text = Grund (Hinweis), true = erlaubt
 */
function createPiecesViewer(overlay, getBytes, { markDeletes = true, canMarkDelete = null, deleteLabel = '✕ Deleted on save' } = {}) {
    const pagesEl = overlay.querySelector('#cbeVPages');
    const pageInput = overlay.querySelector('#cbeVPage');
    const totalEl = overlay.querySelector('#cbeVTotal');
    const pieceEl = overlay.querySelector('#cbeVPiece');
    const api = { onPageClick: null };
    const rendered = new Map();          // Seite → Canvas (null = Rendern laeuft)
    let doc = null, total = 0, zoom = 1, baseW = 0, baseH = 0, destroyed = false;
    let range = [0, 0], markers = [], pendingGoTo = null, raf = 0;
    const deleted = new Set();           // zum Loeschen markierte Seiten (erst beim Speichern)
    let clickTimer = 0;

    const slotOf = (n) => pagesEl.querySelector(`.cbe-vpage[data-page="${n}"]`);
    const pageWidth = () => Math.max(200, pagesEl.clientWidth - 28) * zoom;

    const renderPage = async (n) => {
        if (destroyed || !doc || rendered.has(n)) return;
        const slot = slotOf(n);
        if (!slot) return;
        rendered.set(n, null);
        try {
            const page = await doc.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: pageWidth() / base.width });
            const dpr = Math.min(1, PIECES_VIEW_MAX_PX / vp.width);   // bewusst grob, s. PIECES_VIEW_MAX_PX
            const c = document.createElement('canvas');
            c.width = Math.ceil(vp.width * dpr);
            c.height = Math.ceil(vp.height * dpr);
            c.style.width = `${Math.ceil(vp.width)}px`;
            c.style.height = `${Math.ceil(vp.height)}px`;
            const ctx = c.getContext('2d');
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, vp.width, vp.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            if (destroyed || !rendered.has(n)) return;             // inzwischen freigegeben
            slot.querySelector('canvas')?.remove();
            slot.prepend(c);
            slot.style.height = c.style.height;                    // echte Seitengroesse uebernehmen
            rendered.set(n, c);
        } catch (err) {
            rendered.delete(n);
            logger.warn('[pieces-editor] page render failed', n, err);
        }
    };
    const releasePage = (n) => { rendered.get(n)?.remove(); rendered.delete(n); };

    const sizeSlots = () => {
        const w = pageWidth();
        const h = baseW ? w * baseH / baseW : w * 1.414;
        pagesEl.querySelectorAll('.cbe-vpage').forEach(sl => { sl.style.width = `${w}px`; sl.style.height = `${h}px`; });
    };

    /** Oberste (mindestens halb) sichtbare Seite. */
    const currentPage = () => {
        const top = pagesEl.scrollTop;
        for (const sl of pagesEl.querySelectorAll('.cbe-vpage')) {
            if (sl.offsetTop + sl.offsetHeight / 2 > top) return Number(sl.dataset.page);
        }
        return total || 1;
    };

    /** Sichtbare (plus eine Bildschirmhoehe) Seiten rendern, weit entfernte freigeben. */
    const sync = () => {
        if (!doc || destroyed) return;
        const top = pagesEl.scrollTop, h = pagesEl.clientHeight, bottom = top + h;
        pagesEl.querySelectorAll('.cbe-vpage').forEach(sl => {
            const n = Number(sl.dataset.page), y1 = sl.offsetTop, y2 = y1 + sl.offsetHeight;
            if (y2 >= top - h && y1 <= bottom + h) renderPage(n);
            else if (rendered.get(n) && (y2 < top - 3 * h || y1 > bottom + 3 * h)) releasePage(n);
        });
        if (document.activeElement !== pageInput) pageInput.value = String(currentPage());
    };

    const decorate = () => {
        pagesEl.querySelectorAll('.cbe-vpage').forEach(sl => {
            const n = Number(sl.dataset.page);
            sl.classList.toggle('is-in-piece', range[0] > 0 && n >= range[0] && n <= range[1]);
            const here = markers.filter(m => m.page === n);
            let tag = sl.querySelector('.cbe-vtag');
            if (here.length) {
                if (!tag) { tag = document.createElement('span'); tag.className = 'cbe-vtag'; sl.appendChild(tag); }
                tag.textContent = '▶ ' + here.map(m => m.title || 'Untitled').join(' · ');
                tag.title = tag.textContent;
            } else {
                tag?.remove();
            }
            const del = deleted.has(n);
            sl.classList.toggle('is-deleted', del);
            let dm = sl.querySelector('.cbe-vdel');
            if (del && !dm) { dm = document.createElement('span'); dm.className = 'cbe-vdel'; dm.textContent = deleteLabel; sl.appendChild(dm); }
            else if (!del) dm?.remove();
        });
    };

    const delCountEl = overlay.querySelector('#cbeVDel');
    const refreshDeleted = () => {
        if (delCountEl) {
            delCountEl.hidden = deleted.size === 0;
            delCountEl.querySelector('.cbe-vdeltext').textContent = `🗑 ${deleted.size} page${deleted.size === 1 ? '' : 's'} marked`;
        }
        decorate();
        api.onDeletedChange?.([...deleted].sort((a, b) => a - b));
    };
    const toggleDeleted = (n) => {
        if (deleted.has(n)) {
            deleted.delete(n);
        } else {
            const allowed = canMarkDelete ? canMarkDelete() : true;
            if (allowed !== true) { notify.info(String(allowed)); return; }
            if (deleted.size + 1 >= total) { notify.warning('At least one page has to stay.'); return; }
            deleted.add(n);
        }
        refreshDeleted();
    };
    api.deletedPages = () => [...deleted].sort((a, b) => a - b);
    api.clearDeleted = () => { deleted.clear(); refreshDeleted(); };
    // Markierungen von aussen setzen (z. B. nach dem Neuladen der Vorschau beim Drehen — die
    // Seitennummern bleiben dabei gleich). Vor dem Laden der PDF gemerkt und danach angewandt.
    let pendingDeleted = null;
    api.setDeleted = (list) => {
        if (!doc) { pendingDeleted = list; return; }
        deleted.clear();
        for (const n of list || []) if (Number.isInteger(n) && n >= 1 && n <= total) deleted.add(n);
        if (deleted.size >= total) deleted.clear();
        refreshDeleted();
    };
    api.total = () => total;
    api.currentPage = () => currentPage();

    api.goTo = (n) => {
        const page = Math.max(1, Math.min(total || Infinity, Number(n) || 1));
        if (!doc) { pendingGoTo = page; return; }
        const sl = slotOf(page);
        if (sl) pagesEl.scrollTo({ top: sl.offsetTop - 10 });
        pageInput.value = String(page);
        sync();
    };
    api.setRange = (a, b, title) => {
        range = [a, b];
        pieceEl.textContent = a ? `${title || 'Untitled'} · p. ${a}${b && b !== a ? '–' + b : ''}` : '';
        pieceEl.title = pieceEl.textContent;
        decorate();
    };
    api.setMarkers = (list) => { markers = list; decorate(); };
    api.destroy = () => {
        destroyed = true;
        cancelAnimationFrame(raf);
        clearTimeout(clickTimer);
        clearTimeout(resizeTimer);
        resizeObs?.disconnect();
        try { doc?.destroy(); } catch { /* bereits zu */ }
    };

    pagesEl.addEventListener('scroll', () => {
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(); });
    });
    // Einfacher Klick = Seitenzahl ins fokussierte From/To-Feld, Doppelklick = zum Loeschen
    // markieren. Der einfache Klick wartet kurz, ob ein zweiter folgt — sonst wuerde jeder
    // Doppelklick nebenbei auch From und To setzen.
    pagesEl.addEventListener('click', (e) => {
        const sl = e.target.closest('.cbe-vpage');
        if (!sl) return;
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => api.onPageClick?.(Number(sl.dataset.page)), 260);
    });
    pagesEl.addEventListener('dblclick', (e) => {
        if (!markDeletes) return;
        const sl = e.target.closest('.cbe-vpage');
        if (!sl) return;
        clearTimeout(clickTimer);
        e.preventDefault();
        toggleDeleted(Number(sl.dataset.page));
    });
    overlay.querySelector('#cbeVDelClear')?.addEventListener('click', () => api.clearDeleted());
    pageInput.addEventListener('change', () => api.goTo(pageInput.value));
    overlay.querySelector('.cbe-vbar').addEventListener('click', (e) => {
        const nav = e.target.closest('[data-vnav]');
        if (nav) { api.goTo(currentPage() + Number(nav.dataset.vnav)); return; }
        const zm = e.target.closest('[data-vzoom]');
        if (zm) {
            const keep = currentPage();
            zoom = Math.min(2.5, Math.max(0.5, zoom * (zm.dataset.vzoom === '1' ? 1.2 : 1 / 1.2)));
            [...rendered.keys()].forEach(releasePage);
            sizeSlots();
            api.goTo(keep);
        }
    });

    // Fenster (oder Spalte) nachtraeglich groesser/kleiner → Seiten neu auf die Breite rechnen,
    // wie beim Zoomen, und auf der aktuellen Seite bleiben. Sonst behielten die Seiten die Breite
    // vom Oeffnen und die Vorschau wuechse nicht mit dem Fenster mit.
    let lastWidth = pagesEl.clientWidth;
    let resizeTimer = 0;
    const resizeObs = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        const w = pagesEl.clientWidth;
        if (!w || Math.abs(w - lastWidth) < 8) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (destroyed) return;
            lastWidth = pagesEl.clientWidth;
            if (!doc) return;                    // noch am Laden: die Seiten bekommen gleich die neue Breite
            const keep = currentPage();
            [...rendered.keys()].forEach(releasePage);
            sizeSlots();
            api.goTo(keep);
        }, 150);
    }) : null;
    resizeObs?.observe(pagesEl);

    (async () => {
        try {
            await loadPdfJs();
            const bytes = await getBytes();
            if (destroyed) return;
            // pdf.js uebernimmt den Puffer in seinen Worker → immer eine Kopie uebergeben.
            doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
            if (destroyed) { doc.destroy(); return; }
            total = doc.numPages;
            totalEl.textContent = String(total);
            pageInput.max = String(total);
            const first = (await doc.getPage(1)).getViewport({ scale: 1 });
            baseW = first.width; baseH = first.height;
            pagesEl.innerHTML = Array.from({ length: total }, (_, i) =>
                `<div class="cbe-vpage" data-page="${i + 1}"><span class="cbe-vnum">${i + 1}</span></div>`).join('');
            sizeSlots();
            decorate();
            if (pendingDeleted) { const p = pendingDeleted; pendingDeleted = null; api.setDeleted(p); }
            if (pendingGoTo) api.goTo(pendingGoTo); else sync();
        } catch (err) {
            logger.error('[pieces-editor] viewer failed:', err);
            pagesEl.innerHTML = '<div class="cbe-vloading">The score could not be loaded.</div>';
        }
    })();

    return api;
}

/**
 * Notenvorschau fuer die Review-Fenster in „Add to archive" (ArchiveImporter): dieselbe Seitenansicht wie im
 * Stueck-Editor — alle Seiten zum Scrollen, grob gerendert. Eine Leiste OBEN: Blaettern/Seite/Zoom
 * links, `toolsHtml` (Drehen, Seiten loeschen …) rechts. Stile: completion.css (.cbe-v*) +
 * ArchiveImporter.css (.aim-score).
 */
export function scorePreviewHtml(toolsHtml = '', { markHint = '' } = {}) {
    return `
        <div class="cbe-inline aim-score" data-pv>
            <div class="cbe-viewer">
                <div class="cbe-vbar">
                    <button type="button" class="cbe-vbtn" data-vnav="-1" title="Previous page">‹</button>
                    <span class="cbe-vpageinfo">Page <input type="number" min="1" class="cbe-vpage-input" id="cbeVPage" value="1"> / <span id="cbeVTotal">…</span></span>
                    <button type="button" class="cbe-vbtn" data-vnav="1" title="Next page">›</button>
                    <button type="button" class="cbe-vbtn" data-vzoom="-1" title="Zoom out">−</button>
                    <button type="button" class="cbe-vbtn" data-vzoom="1" title="Zoom in">+</button>
                    <span class="cbe-vpiece" id="cbeVPiece"></span>
                    ${toolsHtml}
                </div>
                ${markHint ? `<div class="cbe-vhint">${markHint}
                    <span class="cbe-vdelcount" id="cbeVDel" hidden><span class="cbe-vdeltext"></span> <button type="button" class="cbe-vdelclear" id="cbeVDelClear">keep all</button></span></div>` : ''}
                <div class="cbe-vpages" id="cbeVPages"><div class="cbe-vloading">Loading the score…</div></div>
            </div>
        </div>`;
}

/**
 * Vorschau (neu) laden — beim Oeffnen und nach Drehen/Seiten loeschen. Die alte Instanz wird
 * freigegeben, die neue springt an `keepPage`. Liefert den neuen Viewer.
 * Mit `markDeletes` markiert ein Doppelklick eine Seite zum Loeschen (wie im Stueck-Editor);
 * `deleted` setzt Markierungen neu (nach dem Drehen), `onDeletedChange(pages)` meldet Aenderungen.
 */
export function mountScorePreview(pv, getBytes, { previous = null, keepPage = 1, markDeletes = false, canMarkDelete = null, deleted = null, onDeletedChange = null } = {}) {
    ensureCompletionCss();
    previous?.destroy();
    pv.querySelector('#cbeVPages').innerHTML = '<div class="cbe-vloading">Loading the score…</div>';
    pv.querySelector('#cbeVTotal').textContent = '…';
    // Zaehler/„keep all" aus der vorigen Instanz zuruecksetzen — ein Klick-Listener je Instanz
    const oldClear = pv.querySelector('#cbeVDelClear');
    if (oldClear) oldClear.replaceWith(oldClear.cloneNode(true));
    const viewer = createPiecesViewer(pv, getBytes, { markDeletes, canMarkDelete, deleteLabel: '✕ Deleted on import' });
    viewer.onDeletedChange = onDeletedChange;
    if (deleted?.length) viewer.setDeleted(deleted);
    else if (markDeletes) { const c = pv.querySelector('#cbeVDel'); if (c) c.hidden = true; }
    if (keepPage > 1) viewer.goTo(keepPage);
    return viewer;
}

/**
 * PDF-Bytes je URL genau einmal holen (die URL traegt den Dateistand, z. B. &v=bust). Vorschau und
 * Stueck-Editor teilen sich so einen Download; ein Fehlschlag wird beim naechsten Aufruf neu versucht.
 */
export function cachedPdfBytes(urlFn) {
    let hit = null;
    return () => {
        const url = urlFn();
        if (hit?.url !== url) {
            const promise = fetch(url, { credentials: 'same-origin' }).then(res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.arrayBuffer();
            });
            promise.catch(() => { if (hit?.promise === promise) hit = null; });
            hit = { url, promise };
        }
        return hit.promise;
    };
}

/**
 * Stueck-Editor oeffnen.
 *
 * @param {object} o
 * @param {Element} [o.mount]            Container → Editor inline (Karte); fehlt → Overlay an document.body
 * @param {object}  o.album              Band: bestehendes Werk (existing) oder Entwurf { Title, ComposerID, CategoryID, LanguageID, Voicing, Instruments … }
 * @param {'existing'|'draft'} [o.mode='existing']
 * @param {object}  [o.source]           { driveId?, tempFile?, fileName? (String oder () => String), hasPdf?, getPdfBytes?(): Promise<ArrayBuffer>, url?, onChanged?() }
 *                                        driveId/tempFile → 🪄-Erkennung; fileName → Drehen/Seiten loeschen (existing);
 *                                        getPdfBytes oder url → Notenvorschau; onChanged → Datei auf Drive geaendert (Caches verwerfen)
 * @param {Array|Function} o.categories, o.composers, o.tunes, o.works, o.languages   Stammdaten (Array oder () => Array)
 * @param {Array}   [o.pieces]           draft: Startzeilen [{ Title, PageStart, PageEnd, ComposerID, TunesID, … }]
 * @param {string}  [o.status]           Starttext der Statuszeile
 * @param {boolean} [o.canDeletePieces=false]  existing: bestehende Stuecke loeschen / „Not a collection" (Admin)
 * @param {boolean} [o.showLiturgicalYear]     Spalte „Liturgical Year" (Standard: existing = an, draft = aus)
 * @param {boolean} [o.ai=true]          false: keine KI eingerichtet → kein 🪄, keine Sonntags-Vorschlaege je Stueck
 * @param {object}  [o.dataService]      existing: optimisticBulkUpdate (Pflicht) + setLocalData (neue Tunes)
 * @param {Function} [o.onSave]          draft (Pflicht): (pieces, meta) => void|false|Promise — false laesst den Editor offen.
 *                                        pieces = promote_collection-Form [{ title, page, page_end, composer_id|composer,
 *                                        tune_id|tune, key?, fields{}, completed }], meta = { album: {Feld: Wert}, deletedPages: [] }
 * @param {Function} [o.onClose]         ({ saved, inline }) — nach dem Schliessen (inline: nur wenn nicht per controller.save())
 * @param {object}  [o.partsMode]        Orchesterstimmen statt Stücke (13.11.2026, src/core/orchestra-parts.js): nur Seiten + „Instrument"
 *                                        { label: 'Instrument', suggestions: [...], noun: 'part', saveLabel: 'Create part files' }
 * @param {Function} [o.onAfterSave]     existing: nach jedem Speicherlauf (auch teilweise fehlgeschlagen)
 * @param {Function} [o.onWorksCreated]  existing: (rows) neu angelegte Stuecke (WorksID gesetzt)
 * @param {Function} [o.onWorksDeleted]  existing: (ids) geloeschte Stuecke
 * @returns {{ element: Element, isDirty(): boolean, save(): Promise<boolean>, close(): void, destroy(): void }}
 */
export function openPiecesEditor(o = {}) {
    ensureCompletionCss();
    const mode = o.mode === 'draft' ? 'draft' : 'existing';
    const draft = mode === 'draft';
    const work = o.album || {};
    const source = o.source || {};
    const inline = o.mount || null;
    const categories = () => listOf(o.categories);
    const composers = () => listOf(o.composers);
    const tunes = () => listOf(o.tunes);
    const allWorks = () => listOf(o.works);
    const languages = () => listOf(o.languages);
    const ctx = () => ({ categories: categories() });

    if (!inline) document.getElementById('cbeOverlay')?.remove();

    const kids = draft ? (o.pieces || []) : childrenOf(work, allWorks());
    const driveId = source.driveId || '';
    const aiOn = o.ai !== false;         // false: keine KI eingerichtet → kein 🪄, keine Sonntags-Vorschlaege
    const canDetect = aiOn && !!(driveId || (draft && source.tempFile));
    // Neue Stuecke brauchen im Bestand eine Drive-Quelle (promote_collection); ein Entwurf nicht.
    const canAddRows = draft || !!driveId;
    const parts = o.partsMode || null;   // Orchesterstimmen: Titel = Instrument, keine weiteren Felder
    const albumFields = parts ? [] : albumWideFields(work, ctx());
    // Titel zuerst, dann die Pflichtfelder der Kategorie, dann die Kann-Felder — ohne die
    // band-weiten Felder, die stehen einmal oben.
    const required = requiredFields(work, ctx());
    const requiredSet = new Set(required);
    const fields = parts ? ['Title'] : [...new Set(['Title', ...required, ...optionalFields(work, ctx())])]
        .filter(f => BATCH_LABELS[f] && !albumFields.includes(f));
    const albumComposer = work.ComposerID && !isVariousComposer(work.ComposerID, composers()) ? work.ComposerID : null;
    // Messvertonung (OLQA): statt freiem Titel eine feste Auswahl der Messteile (Works.MassPart);
    // gespeichert wird die Rolle UND derselbe Text als Titel.
    const massMode = (categories() || []).some(c => String(c.id ?? c.CategoryID) === String(work.CategoryID)
        && String(c.Category || c.fields?.Category || '').trim().toLowerCase() === 'liturgy (mass settings)');
    const fieldLabel = (f) => (parts && f === 'Title' ? (parts.label || 'Instrument') : massMode && f === 'Title' ? 'Mass Part' : BATCH_LABELS[f]);

    // Auswahllisten einmal je Oeffnen bauen (vorher je Zelle).
    const optCache = {};
    const optionsFor = (field) => {
        if (optCache[field]) return optCache[field];
        if (field === 'ComposerID') optCache[field] = composerOptions(composers());
        else if (field === 'LanguageID') optCache[field] = languageOptions(languages());
        else if (field === 'Key') optCache[field] = KEY_OPTIONS;
        else if (field === 'Difficulty') optCache[field] = difficultyOptions();
        else if (field === 'AlleluiaRefrain') optCache[field] = refrainOptions(categories(), allWorks());
        else if (field === 'TunesID') optCache[field] = tuneOptions(tunes());
        return optCache[field] || null;
    };

    /** Ein Eingabe-Control der Tabelle — gleiche Typen wie auf der Karte. */
    const batchCell = (field, value) => {
        const v = value === null || value === undefined ? '' : String(value);
        if (massMode && field === 'Title') {
            const cur = MASS_PARTS.includes(v) ? v : (guessMassPart(v) || '');
            return `<select class="cbe-input" data-field="Title">
            <option value="">–</option>
            ${MASS_PARTS.map(pt => `<option value="${escapeHtml(pt)}"${pt === cur ? ' selected' : ''}>${escapeHtml(pt)}</option>`).join('')}
        </select>`;
        }
        const opts = optionsFor(field);
        if (opts) {
            return `<select class="cbe-input" data-field="${field}">
            <option value="">–</option>
            ${opts.map(op => `<option value="${escapeHtml(String(op.value))}"${String(op.value) === v ? ' selected' : ''}>${escapeHtml(op.label)}</option>`).join('')}
        </select>`;
        }
        if (field === 'Instruments') return `<input class="cbe-input" type="text" list="cbeInstrumentList" data-field="Instruments" value="${escapeHtml(v)}">`;
        if (field === 'Voicing') return `<input class="cbe-input" type="text" list="cbeVoicingList" data-field="Voicing" value="${escapeHtml(v)}">`;
        if (field === 'Duration') return `<input class="cbe-input" type="text" inputmode="numeric" data-field="Duration" value="${escapeHtml(formatDurationForDisplay(value))}" placeholder="4:30">`;
        if (field === 'RehearsalsNeeded') return `<input class="cbe-input" type="number" min="0" data-field="RehearsalsNeeded" value="${escapeHtml(v)}">`;
        if (parts && field === 'Title') {
            // Auswahlliste der Instrumente (PartInstruments); ein erkannter Name, der noch fehlt, steht als „neu" dabei
            const opts = parts.options || [];
            const known = !v || opts.some(o => o === v);
            return `<select class="cbe-input" data-field="Title">
                <option value="">– ${escapeHtml(parts.label || 'Instrument')} –</option>
                ${known ? '' : `<option value="${escapeHtml(v)}" selected>➕ ${escapeHtml(v)} (new)</option>`}
                ${opts.map(o => `<option value="${escapeHtml(o)}"${o === v ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}
                <option value="__new__">➕ New instrument…</option>
            </select>`;
        }
        return `<input class="cbe-input" type="text" data-field="${escapeHtml(field)}" value="${escapeHtml(v)}">`;
    };

    // Tune-Vorschlaege aus dem Archiv: Index erst beim ersten Bedarf.
    let titleTuneIdx = null;
    const suggestTune = (title) => suggestTuneId(title, titleTuneIdx ||= buildTitleTuneIndex(allWorks()));

    // Bestehende Stuecke loeschen = Works loeschen → Admin-Recht (table-acl, delete_pieces).
    const canDeletePieces = !draft && !!o.canDeletePieces;
    // Entwurf (Import-Review): Sonntage je Stueck schon vor dem Anlegen zeigen + aendern (o.draftSundays)
    const showLit = draft ? !!o.draftSundays : (o.showLiturgicalYear ?? true);
    const rowHtml = (row, isNew) => {
        const val = (f) => (row && row[f] != null ? row[f] : null);
        const pg = (f) => (val(f) != null ? escapeHtml(String(val(f))) : '');
        return `
            <tr ${isNew ? 'class="is-new" data-new="1"' : `data-id="${escapeHtml(String(workId(row)))}"`}>
                <td><input class="cbe-input cbe-pg" type="number" min="1" data-pg="PageStart" value="${pg('PageStart')}"></td>
                <td><input class="cbe-input cbe-pg" type="number" min="1" data-pg="PageEnd" value="${pg('PageEnd')}"></td>
                <td class="cbe-col-opus"><input class="cbe-input cbe-opus" type="text" data-opus value="${escapeHtml(String(val('Opus') ?? val('opus') ?? ''))}" placeholder="BWV …" title="Opus / catalogue number — shown in front of the title"></td>
                ${fields.map(f => `<td>${batchCell(f, massMode && f === 'Title' ? (val('MassPart') || val('Title')) : val(f))}</td>`).join('')}
                ${showLit ? `<td class="cbe-lit">${isNew && draft
                    ? '<span class="cbe-lit-val is-none">—</span><button type="button" class="cbe-lit-edit" title="Edit the Sundays for this piece (saved with the import)">✏️</button>'
                    : isNew
                    ? '<span class="cbe-lit-val is-none" title="Available after saving">—</span>'
                    : '<span class="cbe-lit-val">…</span><button type="button" class="cbe-lit-edit" title="Edit assigned Sundays for this piece">✏️</button>'}</td>` : ''}
                <td>${isNew ? '<button type="button" class="cbe-del" title="Remove this row">🗑️</button>'
                    : canDeletePieces ? '<button type="button" class="cbe-del" title="Delete this piece (on Save all) — the PDF is not changed">🗑️</button>' : ''}</td>
            </tr>`;
    };

    const albumHtml = albumFields.length ? `
        <div class="cbe-album">
            <span class="cbe-album-label">For the whole collection:</span>
            ${albumFields.map(f => `
                <label class="cbe-album-label" for="cbeAlbum_${f}">${escapeHtml(BATCH_LABELS[f] || f)}</label>
                <input class="cbe-input" id="cbeAlbum_${f}" data-album="${f}" type="text"${f === 'Instruments' ? ' list="cbeInstrumentList"' : ''} value="${escapeHtml(work[f] == null ? '' : String(work[f]))}">`).join('')}
            <span class="cbe-album-hint">${draft ? 'Applied to the collection and to every piece.' : 'Saved on the collection and on every piece.'}</span>
        </div>` : '';

    // Notenvorschau rechts — nur wenn es eine Notendatei gibt.
    const getPdfBytes = source.getPdfBytes || (source.url ? async () => {
        const res = await fetch(source.url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
    } : null);
    const hasPdf = !!getPdfBytes && (source.hasPdf ?? true);
    // Dateiname erst beim Klick lesen (Funktion erlaubt) — die Karte kann inzwischen eine andere Datei zeigen.
    const fileNameOf = () => (typeof source.fileName === 'function' ? source.fileName() : source.fileName);
    const canRotate = !draft && !!driveId && !!fileNameOf();
    const viewerOn = hasPdf && piecesViewerOn();
    const viewerHtml = hasPdf ? `
        <div class="cbe-viewer" id="cbeViewer">
            <div class="cbe-vbar">
                <button type="button" class="cbe-vbtn" data-vnav="-1" title="Previous page">‹</button>
                <span class="cbe-vpageinfo">Page <input type="number" min="1" class="cbe-vpage-input" id="cbeVPage" value="1"> / <span id="cbeVTotal">…</span></span>
                <button type="button" class="cbe-vbtn" data-vnav="1" title="Next page">›</button>
                <button type="button" class="cbe-vbtn" data-vzoom="-1" title="Zoom out">−</button>
                <button type="button" class="cbe-vbtn" data-vzoom="1" title="Zoom in">+</button>
                ${canRotate ? `<button type="button" class="cbe-vbtn" data-vrot="-90" title="Rotate the whole file left — saved on Google Drive">⟲</button>
                <button type="button" class="cbe-vbtn" data-vrot="90" title="Rotate the whole file right — saved on Google Drive">⟳</button>` : ''}
                <span class="cbe-vdelcount" id="cbeVDel" hidden><span class="cbe-vdeltext"></span> <button type="button" class="cbe-vdelclear" id="cbeVDelClear">keep all</button></span>
                <span class="cbe-vpiece" id="cbeVPiece"></span>
            </div>
            <div class="cbe-vhint">Click into “From” or “To”, then click a page to take its number. Double-click a page to delete it from the PDF (on save).</div>
            <div class="cbe-vpages" id="cbeVPages"><div class="cbe-vloading">Loading the score…</div></div>
        </div>` : '';

    const pageHint = `Page = physical page in the PDF.${aiOn ? ' AI suggestions are only a starting point — check every row before saving.' : ''}`;
    const hintText = draft || driveId
        ? pageHint
        : 'This collection has no Drive file — existing pieces can be edited, new ones cannot be added.';

    const overlay = document.createElement('div');
    overlay.id = inline ? 'cbeInline' : 'cbeOverlay';
    overlay.className = inline ? 'cbe-inline' : 'cbe-overlay';
    overlay.innerHTML = `
        <div class="cbe-modal${hasPdf ? ' has-viewer' : ''}${hasPdf && !viewerOn ? ' viewer-off' : ''}">
            <div class="cbe-head">
                <h3>${parts ? '✂️' : '📚'} ${inline ? 'Contents' : escapeHtml(work.Title || 'Collection')} — <span id="cbeCount">${kids.length}</span> ${parts ? (parts.noun || 'part') + 's' : 'pieces'}</h3>
                ${hasPdf ? `<button type="button" class="cbe-vtoggle" id="cbeVToggle">🎼 ${viewerOn ? 'Hide' : 'Show'} score</button>` : ''}
                ${inline ? '' : '<button type="button" class="cbe-close" title="Close">&times;</button>'}
            </div>
            <div class="cbe-split">
            <div class="cbe-body">
                ${albumHtml}
                <div class="cbe-tools">
                    ${canDetect ? '<button type="button" class="cmp-mini-btn cmp-ai-btn" id="cbeAi">🪄 Detect pieces with AI</button>' : ''}
                    ${fields.includes('TunesID') ? '<button type="button" class="cmp-mini-btn" id="cbeTunes" title="Take the melody from other works with the same title — instant, no AI">🎵 Suggest tunes from the archive</button>' : ''}
                    ${fields.includes('ComposerID') ? `<button type="button" class="cmp-mini-btn" id="cbeComposerAll" title="Give every piece the composer of the collection — ${draft ? 'applied with “Save all”' : 'saved with “Save all” or when you move on'}">👤 Composer of collection → all pieces</button>` : ''}
                    ${canDeletePieces && (kids.length || Number(work.IsCollection) === 1)
                        ? '<button type="button" class="cmp-mini-btn" id="cbeNotCollection" title="This is one work (e.g. a suite), not a collection: delete all pieces and make it a single work again — the PDF is not changed">🚫 Not a collection</button>' : ''}
                    <span class="cmp-muted">${hintText}</span>
                </div>
                <table class="cbe-table${kids.some(k => String(k.Opus || '').trim()) ? ' has-opus' : ''}">
                    <thead>
                        <tr>
                            <th class="cbe-col-pg">From</th>
                            <th class="cbe-col-pg">To</th>
                            <th class="cbe-col-opus">Opus</th>
                            ${fields.map(f => `<th style="width:${parts ? '70%' : (BATCH_WIDTHS[f] || 'auto')}">${escapeHtml(fieldLabel(f))}${requiredSet.has(f) || f === 'Title' ? ' <span class="cbe-req">*</span>' : ''}</th>`).join('')}
                            ${showLit ? '<th class="cbe-col-lit">Liturgical Year</th>' : ''}
                            <th class="cbe-col-del"></th>
                        </tr>
                        <tr class="cbe-fillrow">
                            <th class="cbe-fill-label" colspan="2" title="Pick a value here and it drops into every row below">Set for all ↓</th>
                            <th class="cbe-col-opus"></th>
                            ${fields.map(f => `<th>${f === 'Title' ? '' : batchCell(f, '')}</th>`).join('')}
                            ${showLit ? '<th class="cbe-lit-fill">per piece →</th>' : ''}
                            <th></th>
                        </tr>
                    </thead>
                    <tbody class="cbe-rows">
                        ${kids.map(k => rowHtml(k, draft)).join('')}
                    </tbody>
                </table>
                ${canAddRows ? `<button type="button" class="cbe-addrow" id="cbeAddRow">＋ Add ${parts ? (parts.noun || 'part') : 'piece'}</button>` : ''}
                ${parts ? `<datalist id="cbePartsList">${(parts.suggestions || []).map(v => `<option value="${escapeHtml(v)}"></option>`).join('')}</datalist>` : ''}
                <datalist id="cbeVoicingList">
                    ${VOICING_SUGGESTIONS.map(v => `<option value="${escapeHtml(v)}"></option>`).join('')}
                </datalist>
                <datalist id="cbeInstrumentList">
                    ${INSTRUMENT_SUGGESTIONS.map(v => `<option value="${escapeHtml(v)}"></option>`).join('')}
                </datalist>
            </div>
            ${viewerHtml}
            </div>
            <div class="cbe-foot">
                <span class="cbe-status" id="cbeStatus"></span>
                <button type="button" class="cbe-cancel" id="cbeCancel">${inline ? 'Discard changes' : draft ? 'Cancel' : 'Close'}</button>
                <button type="button" class="cbe-save" id="cbeSave" disabled>${parts?.saveLabel || (draft ? 'Apply' : 'Save all')}</button>
            </div>
        </div>`;
    (inline || document.body).appendChild(overlay);

    const statusEl = overlay.querySelector('#cbeStatus');
    const saveBtn = overlay.querySelector('#cbeSave');
    const rowsEl = overlay.querySelector('.cbe-rows');
    const countEl = overlay.querySelector('#cbeCount');
    const setStatus = (t) => { statusEl.textContent = t; };
    setStatus(o.status || (kids.length
        ? (draft ? 'Check pages, titles and fields — then “Apply”.' : 'Edit pages, titles and fields — then “Save all”.')
        : canAddRows ? (canDetect ? 'No pieces yet — detect them with 🪄 or add them by hand.' : 'No pieces yet — add them by hand.') : 'No pieces yet.'));

    let dirty = false;
    let savedAnything = false;
    let closed = false;
    let rerenderOnClose = true;           // inline: Speichern vor dem Weiterschalten meldet kein onClose
    const markDirty = () => { dirty = true; saveBtn.disabled = false; };
    if (parts) overlay.addEventListener('change', (e) => {
        const sel = e.target;
        if (!sel.matches?.('select[data-field="Title"]') || sel.value !== '__new__') return;
        const name = (window.prompt('Name of the new instrument (e.g. "Trumpet in Bb 3"):') || '').trim();
        if (!name) { sel.value = ''; return; }
        const opt = document.createElement('option'); opt.value = name; opt.textContent = `➕ ${name} (new)`;
        sel.insertBefore(opt, sel.options[1] || null); sel.value = name;
        parts.onNewOption?.(name);
    }, true);
    // Entwurf mit vorbelegten Stuecken: sofort uebernehmbar.
    if (draft && kids.length) saveBtn.disabled = false;
    const refreshCount = () => { countEl.textContent = String(rowsEl.querySelectorAll('tr').length); };
    let viewerRef = null;                 // Notenvorschau (erst beim Einblenden erzeugt)
    let refreshMarkers = () => {};        // Startseiten-Schilder in der Vorschau nachziehen

    const close = () => {
        if (inline) {
            // Aufrufer baut die Karte frisch auf (neue Zeilen, Zaehler) und raeumt diese Tabelle ab.
            // Beim Speichern vor dem Weiterschalten nicht: da zieht gleich die naechste Karte ein.
            if (rerenderOnClose) o.onClose?.({ saved: savedAnything, inline: true });
            return;
        }
        if (closed) return;
        closed = true;
        window.removeEventListener('keydown', onKey, true);
        viewerRef?.destroy();
        overlay.remove();
        o.onClose?.({ saved: savedAnything, inline: false });
    };
    // ESC schliesst NUR diesen Dialog. Der Handler haengt in der Capture-Phase am window und
    // laeuft damit vor allen document-Handlern — sonst schliesst der modal-manager
    // (ESC → closeTop) zuerst das, was hinter dem Dialog liegt.
    const onKey = (e) => {
        if (e.key !== 'Escape') return;
        // Darueber liegende Dialoge (Anlass-Editor, Rueckfrage) bedienen ihr ESC selbst.
        if (document.querySelector('#occ-ed-overlay, .confirm-dialog-backdrop[open]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        tryClose();
    };
    const tryClose = async () => {
        if (dirty && !await confirm({
            title: 'Discard changes?',
            message: 'The table has unsaved changes. Close anyway?',
            confirmText: 'Discard', cancelText: 'Keep editing',
        })) return;
        dirty = false;
        close();
    };
    overlay.querySelector('#cbeCancel').onclick = tryClose;
    if (!inline) {
        window.addEventListener('keydown', onKey, true);
        overlay.querySelector('.cbe-close').onclick = tryClose;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) tryClose(); });
    }

    // Leere Pflichtfelder markieren (Kann-Felder bleiben neutral). Bei neuen Zeilen zaehlt der Titel mit.
    const markEmpty = () => rowsEl.querySelectorAll('[data-field]').forEach(el => {
        const f = el.dataset.field;
        el.classList.toggle('is-empty', el.value === '' && (requiredSet.has(f) || f === 'Title'));
    });

    const rowTitle = (tr) => (tr.querySelector('[data-field="Title"]')?.value || '').trim();
    // Leer = nichts Eigenes eingetragen. Vom Band uebernommene Werte (Sprache/Besetzung,
    // INHERIT_FROM_PARENT) zaehlen nicht — sonst bliebe die leere Startzeile nach „🪄 Detect"
    // oben stehen, nur weil sie die Sprache des Bandes geerbt hat.
    const inheritedValue = (f) => (INHERIT_FROM_PARENT.includes(f) && work[f] != null ? String(work[f]).trim() : null);
    const rowIsBlank = (tr) => !rowTitle(tr) && !tr.querySelector('[data-pg="PageStart"]').value
        && [...tr.querySelectorAll('[data-field]')].every(el => el.value === '' || el.value === inheritedValue(el.dataset.field));

    // Sprache/Besetzung vom Band vorbelegen (INHERIT_FROM_PARENT) — nur leere Zellen.
    const inheritInto = (scope) => {
        const hits = [];
        for (const f of INHERIT_FROM_PARENT) {
            if (!fields.includes(f)) continue;
            const pv = work[f];
            if (pv === null || pv === undefined || String(pv).trim() === '') continue;
            let n = 0;
            scope.querySelectorAll(`[data-field="${f}"]`).forEach(el => {
                if (el.value !== '') return;
                el.value = String(pv);
                if (el.value !== '') n++;          // nur zaehlen, wenn der Wert im Control existiert
            });
            if (n) hits.push(`${BATCH_LABELS[f]} (${n}×)`);
        }
        return hits;
    };

    /** KI-Namen ohne Treffer an einer Zeile vermerken (Komponist/Tune). */
    const applyAiNames = (tr, p) => {
        const comp = tr.querySelector('[data-field="ComposerID"]');
        if (comp && !comp.value) {
            if (p._composerName) {
                // KI-Name ohne eindeutigen Treffer: der Server legt ihn beim Speichern an bzw. ordnet ihn zu.
                tr.dataset.composerName = p._composerName;
                comp.options[0].textContent = `– AI: ${p._composerName}`;
                comp.title = `Not in the composer list yet — “${p._composerName}” is created when you save, or pick one here.`;
            } else if (albumComposer) {
                comp.value = String(albumComposer);
            }
        }
        const tune = tr.querySelector('[data-field="TunesID"]');
        if (tune && !tune.value && p._tuneName) {
            tr.dataset.tuneName = p._tuneName;
            tune.options[0].textContent = `– AI: ${p._tuneName}`;
        }
    };

    // ── Duplikat-Warnung je Stueck ────────────────────────────────────────────
    // Fragt api/archive-duplicates.php (nur lesend) mit Titel + Komponist/Tune ab und haengt
    // eine Pille unter das Titelfeld. Geschwister desselben Bandes fallen ueber excludeWorkId
    // raus (die Lib nimmt auch dessen Kinder heraus); ein Entwurf hat noch keinen Band.
    const DUP_API = '/api/archive-duplicates.php';
    const albumId = draft ? 0 : Number(workId(work) || 0);
    const dupLast = new WeakMap();       // tr → zuletzt geprueftes Titel/Komponist-Paar
    const dupTimer = new WeakMap();
    const dupQueue = [];
    let dupRunning = 0;

    const dupBoxOf = (tr) => {
        const cell = tr.querySelector('[data-field="Title"]')?.closest('td');
        if (!cell) return null;
        return cell.querySelector('.cbe-dup')
            || cell.appendChild(Object.assign(document.createElement('div'), { className: 'cbe-dup' }));
    };

    const dupPump = () => {
        while (dupRunning < 2 && dupQueue.length) {
            const tr = dupQueue.shift();
            if (!tr.isConnected) continue;
            dupRunning++;
            runDupCheck(tr).catch(() => {}).finally(() => { dupRunning--; dupPump(); });
        }
    };
    const queueDupCheck = (tr) => { if (parts) return; if (tr && !dupQueue.includes(tr)) dupQueue.push(tr); dupPump(); };   // Stimmen: kein Archiv-Abgleich
    const scheduleDupCheck = (tr, wait = 600) => {
        if (!tr || parts) return;   // Orchesterstimmen: Instrument ist kein Werktitel — kein Archiv-Abgleich
        clearTimeout(dupTimer.get(tr));
        dupTimer.set(tr, setTimeout(() => queueDupCheck(tr), wait));
    };

    async function runDupCheck(tr) {
        const box = dupBoxOf(tr);
        if (!box) return;
        const title = (tr.querySelector('[data-field="Title"]')?.value || '').trim();
        const composerId = tr.querySelector('[data-field="ComposerID"]')?.value || '';
        const tuneId = tr.querySelector('[data-field="TunesID"]')?.value || '';
        const opus = (tr.querySelector('[data-opus]')?.value || '').trim();   // „Praeludium in C" gibt es bei Bach oft — die BWV-Nummer entscheidet
        const key = `${title}|${composerId}|${tuneId}|${opus}`;
        if (title.length < 3 || tr.classList.contains('is-removing')) {
            box.innerHTML = ''; dupLast.set(tr, key); return;
        }
        if (dupLast.get(tr) === key) return;
        dupLast.set(tr, key);

        const p = new URLSearchParams({ title, limit: '5', includeFiles: '0' });
        if (composerId) p.set('composerId', composerId);
        if (tuneId) p.set('tuneId', tuneId);
        if (opus) p.set('opus', opus);
        if (work.CategoryID) p.set('categoryId', String(work.CategoryID));
        if (albumId) p.set('excludeWorkId', String(albumId));

        let cands = [];
        try {
            const res = await fetch(`${DUP_API}?${p.toString()}`, { credentials: 'same-origin' });
            if (!res.ok) return;
            const d = await res.json();
            cands = Array.isArray(d.candidates) ? d.candidates : [];
        } catch { return; }
        if (!tr.isConnected || dupLast.get(tr) !== key) return;   // inzwischen weitergetippt

        // c.info = nur Hinweis (andere Ausgabe derselben Hymne), keine Warnung.
        const real = cands.filter(c => !c.info
            && (!albumId || String(c.parentWorkId || '') !== String(albumId)));
        if (!real.length) { box.innerHTML = ''; return; }
        const strong = real.some(c => Number(c.score) >= 85);
        const line = (c) => `${c.title || ''}${c.composer ? ' — ' + c.composer : ''}`
            + `${c.category ? ' · ' + c.category : ''}${c.parentTitle ? ' · piece in "' + c.parentTitle + '"' : ''}`;
        box.innerHTML = `<span class="ip-pill ${strong ? 'tint-red' : 'tint-amber'}" title="${
            escapeHtml('Already in the archive:\n' + real.map(line).join('\n'))
        }">⚠ ${strong ? 'Possible duplicate' : 'Similar'}: ${
            escapeHtml(String(real[0].title || '').slice(0, 30))}</span>`;
    }

    // ── Opus: nie im Titel ─────────────────────────────────────────────────────
    // Eigene Spalte „Opus" vor dem Titel (seit 09.10.2026, Nutzerwunsch): sichtbar, sobald eine Zeile ein
    // Opus hat (KI-Erkennung, bestehende Stücke oder „BWV 531, Titel" im Titelfeld getippt — das wandert
    // dann in die Spalte). Beim Speichern geht der Spaltenwert mit; der Server setzt dieselbe Regel
    // ohnehin durch (api/opus-lib.php).
    const rowOpus = (tr) => (tr?.querySelector('[data-opus]')?.value || '').trim();
    const showOpusColumn = () => overlay.querySelector('.cbe-table')?.classList.add('has-opus');
    const setRowOpus = (tr, opus) => {
        if (!tr || !opus) return;
        const el = tr.querySelector('[data-opus]');
        if (!el) return;
        el.value = mergeOpus(el.value, opus);
        showOpusColumn();
        scheduleDupCheck(tr, 300);
    };
    const takeOpusFromTitle = (tr) => {
        const el = tr?.querySelector('[data-field="Title"]');
        if (!el) return;
        const { title, opus } = splitOpusFromTitle(el.value);
        if (!opus) return;
        el.value = title;
        setRowOpus(tr, opus);
    };

    // --- Entwurf: Sonntage je Stueck (vor dem Import sichtbar + aenderbar) -------------
    // tr._occ = Map(occasion_key → Set('ALL'|'A'|'B'|'C')), tr._occAuto = noch KI-Vorschlag
    // (wird bei Titelaenderung neu geholt; nach ✏️ bleibt die eigene Wahl stehen).
    let occCatalog = null;
    const occLabelMap = async () => {
        if (occCatalog) return occCatalog;
        try {
            const r = await fetch('/api/occasion-suggest.php?action=occasions', { credentials: 'same-origin' });
            occCatalog = new Map(((r.ok ? await r.json() : {}).occasions || []).map(x => [x.key || x.occasion_key, x.label || x.key]));
        } catch { occCatalog = new Map(); }
        return occCatalog;
    };
    const occToMap = (list) => {
        const m = new Map();
        for (const x of list || []) {
            if (!x?.occasion_key) continue;
            if (!m.has(x.occasion_key)) m.set(x.occasion_key, new Set());
            m.get(x.occasion_key).add(x.cycle ? String(x.cycle).toUpperCase() : 'ALL');
        }
        return m;
    };
    const occFromMap = (m, auto) => [...(m || new Map())].flatMap(([key, cycles]) => [...cycles].map(c => ({
        occasion_key: key, cycle: c === 'ALL' ? null : c, confidence: 'high',
        reason: auto ? 'AI suggestion checked in the import review' : 'Set in the import review',
    })));
    const renderDraftLit = async (tr) => {
        const el = tr.querySelector('.cbe-lit-val');
        if (!el) return;
        const labels = await occLabelMap();
        const list = [...(tr._occ || new Map())].flatMap(([key, cycles]) =>
            [...cycles].map(c => `${labels.get(key) || key}${c !== 'ALL' ? ` (${c})` : ''}`));
        el.classList.toggle('is-none', !list.length);
        el.textContent = list.length ? (list.length > 1 ? `${list[0]} +${list.length - 1}` : list[0]) : '—';
        el.title = list.join('\n');
    };
    let occQueue = Promise.resolve();
    const suggestSundays = (tr) => {
        if (!draft || !showLit || !tr || !aiOn) return;
        if (tr._occ && !tr._occAuto) return;             // eigene Auswahl nicht ueberschreiben
        const title = rowTitle(tr);
        if (!title) return;
        const el = tr.querySelector('.cbe-lit-val');
        if (el) el.textContent = '…';
        // nacheinander, damit ein erkannter Band mit 40 Stuecken den Server nicht flutet
        occQueue = occQueue.then(async () => {
            if (!tr.isConnected || rowTitle(tr) !== title) return;
            try {
                const d = await suggestAdhoc({ title, filename: String(work.Title || ''), composer: '' });
                const occ = (d.suggestions || []).filter(s => s && s.occasion_key && s.confidence !== 'low');
                if (tr._occ && !tr._occAuto) return;
                tr._occ = occToMap(occ);
                tr._occAuto = true;
            } catch (err) { logger.warn('[pieces-editor] Sunday suggestion failed', err); }
            renderDraftLit(tr);
        });
    };

    /** Neue Zeile anhaengen; p = Vorbelegung (z. B. aus der KI). */
    const addRow = (p = {}) => {
        rowsEl.insertAdjacentHTML('beforeend', rowHtml(p, true));
        const tr = rowsEl.lastElementChild;
        applyAiNames(tr, p);
        inheritInto(tr);
        scheduleDupCheck(tr, 0);
        return tr;
    };

    // Entwurfszeilen: KI-Namen der Vorbelegung uebernehmen (bestehende Stuecke haben keine).
    if (draft) [...rowsEl.querySelectorAll('tr')].forEach((tr, i) => {
        applyAiNames(tr, kids[i] || {}); queueDupCheck(tr);
        // Sonntage: schon gewaehlte zurueckholen, sonst vorschlagen lassen
        if (showLit && Array.isArray(kids[i]?._occasions)) { tr._occ = occToMap(kids[i]._occasions); tr._occAuto = !!kids[i]._occAuto; renderDraftLit(tr); }
        else suggestSundays(tr);
    });
    if (!kids.length && canAddRows) addRow();            // leere Startzeile zum direkten Eintippen
    markEmpty();
    refreshCount();
    const inherited = inheritInto(rowsEl);
    if (inherited.length && kids.length) {
        markEmpty();
        markDirty();
        setStatus(`Taken from the collection: ${inherited.join(', ')} — review, then save.`);
    }

    // "Set for all": ein Wert oben fuellt die ganze Spalte (auch neue Zeilen).
    overlay.querySelector('.cbe-fillrow').addEventListener('change', (e) => {
        const src = e.target.closest('[data-field]');
        if (!src) return;
        const field = src.dataset.field;
        const targets = rowsEl.querySelectorAll(`[data-field="${field}"]`);
        targets.forEach(el => { el.value = src.value; });
        markEmpty();
        markDirty();
        setStatus(`${BATCH_LABELS[field]} set for all ${targets.length} pieces — not saved yet.`);
    });

    overlay.querySelector('.cbe-body').addEventListener('input', (e) => {
        if (e.target.closest('[data-album]')) { markDirty(); setStatus('Unsaved changes.'); }
        if (e.target.dataset?.field === 'Title' || e.target.matches('[data-opus]')) scheduleDupCheck(e.target.closest('tr'), 900);
    });
    rowsEl.addEventListener('change', (e) => {
        if (!e.target.closest('[data-field], [data-pg]')) return;
        e.target.closest('tr')?.classList.remove('is-invalid');
        e.target.classList.remove('is-suggested');
        if (e.target.dataset.field === 'Title') { takeOpusFromTitle(e.target.closest('tr')); suggestSundays(e.target.closest('tr')); }
        if (['Title', 'ComposerID', 'TunesID'].includes(e.target.dataset.field)) {
            scheduleDupCheck(e.target.closest('tr'), 300);
        }
        markEmpty();
        markDirty();
        setStatus('Unsaved changes.');
    });
    rowsEl.addEventListener('click', (e) => {
        const del = e.target.closest('.cbe-del');
        if (del) {
            const tr = del.closest('tr');
            if (tr.dataset.id) {
                // Bestehendes Stueck: nur vormerken — geloescht wird mit „Save all" (nach Rueckfrage).
                const on = tr.classList.toggle('is-removing');
                tr.querySelectorAll('input, select, textarea').forEach(el => { el.disabled = on; });
                del.title = on ? 'Keep this piece' : 'Delete this piece (on Save all) — the PDF is not changed';
                refreshMarkers(); markDirty();
                setStatus(on ? 'Piece marked for deletion — it is deleted on Save all.' : 'Unsaved changes.');
                return;
            }
            tr.remove(); refreshCount(); refreshMarkers(); markDirty(); return;
        }
        const lit = e.target.closest('.cbe-lit-edit');
        if (lit && draft) {
            const tr = lit.closest('tr');
            const copy = new Map([...(tr._occ || new Map())].map(([k, s]) => [k, new Set(s)]));
            showOccasionEditor(null, (m) => { tr._occ = m || copy; tr._occAuto = false; renderDraftLit(tr); markDirty(); }, { draft: copy });
        } else if (lit) showOccasionEditor(lit.closest('tr').dataset.id, () => loadLit());
    });
    overlay.querySelector('#cbeAddRow')?.addEventListener('click', () => {
        const tr = addRow();
        refreshCount(); markEmpty(); markDirty(); refreshMarkers();
        tr.querySelector('[data-pg="PageStart"]').focus();
    });

    // 👤 Komponist des Bandes in alle Stuecke (nur in der Tabelle — gespeichert mit „Save all" bzw.
    // automatisch beim Weiterschalten). Massgeblich ist der Komponist, der JETZT am Band steht.
    overlay.querySelector('#cbeComposerAll')?.addEventListener('click', () => {
        const cid = work.ComposerID;
        if (!cid) { notify.warning('Set the composer of the collection first.'); return; }
        if (isVariousComposer(cid, composers())) { notify.warning('The collection has several composers — pick them per piece.'); return; }
        let n = 0;
        rowsEl.querySelectorAll('tr:not(.is-removing) [data-field="ComposerID"]').forEach(sel => {
            if (String(sel.value) === String(cid) || ![...sel.options].some(op => op.value === String(cid))) return;
            sel.value = String(cid);
            sel.classList.remove('is-suggested');
            n++;
        });
        markEmpty();
        if (n) {
            markDirty();
            setStatus(`Composer of the collection set on ${n} piece${n === 1 ? '' : 's'} — ${draft ? 'applied with “Apply”' : 'saved with “Save all” or when you move on'}.`);
        } else {
            setStatus('All pieces already have the composer of the collection.');
        }
    });

    // „Kein Sammelband" (z. B. eine Suite): alle Stuecke weg, Kennzeichen aus → wieder ein
    // Einzelwerk. Ein Aufruf, eine Transaktion (delete_pieces mit dissolve, nur Admin).
    overlay.querySelector('#cbeNotCollection')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const n = childrenOf(work, allWorks()).length;
        if (!await confirm({
            title: 'Not a collection',
            message: `Make “${work.Title || 'this work'}” a single work again?`,
            details: `${n ? `All ${n} piece${n === 1 ? '' : 's'} are deleted, with their Sundays and links. ` : ''}`
                + `${dirty ? 'Unsaved changes in this table are discarded. ' : ''}The score PDF is not changed.`,
            confirmText: n ? `Delete ${n} piece${n === 1 ? '' : 's'}` : 'Make it a single work',
            danger: n > 0,
        })) return;
        btn.disabled = true;
        setStatus('Turning this into a single work…');
        const data = await postArchive({ action: 'delete_pieces', work_id: Number(workId(work)), dissolve: true })
            .catch(err => ({ error: err?.message || 'Network error' }));
        if (data.error || !data.ok) {
            btn.disabled = false;
            notify.error(data.error || 'Could not change the collection');
            setStatus(`Failed: ${data.error || 'unknown error'} — nothing was changed.`);
            return;
        }
        work.IsCollection = 0;              // vor onWorksDeleted: der Cache uebernimmt den neuen Stand gleich mit
        o.onWorksDeleted?.(data.deleted || []);
        notify.success(n ? `Single work again — ${n} piece${n === 1 ? '' : 's'} deleted` : 'Single work again');
        dirty = false;
        savedAnything = true;               // onClose zeichnet die Karte dahinter als Einzelwerk neu
        close();
    });

    // --- Tunes: aus dem Archiv (gleicher Titel) oder aus der KI ------------------
    // Vorschlaege sind hellblau markiert (is-suggested) — gespeichert wird erst mit „Save all".
    const setTune = (sel, tid) => {
        if (!sel || !tid || ![...sel.options].some(op => op.value === String(tid))) return false;
        sel.value = String(tid);
        sel.classList.add('is-suggested');
        return true;
    };
    /** KI-Melodiename ohne Treffer in der Liste: anzeigen, beim Speichern anlegen. */
    const tuneFromAi = (tr, name) => {
        const sel = tr.querySelector('[data-field="TunesID"]');
        if (!sel || sel.value || !name) return false;
        tr.dataset.tuneName = name;
        sel.options[0].textContent = `– AI: ${name}`;
        return true;
    };
    overlay.querySelector('#cbeTunes')?.addEventListener('click', () => {
        let filled = 0, open = 0;
        rowsEl.querySelectorAll('tr').forEach(tr => {
            const sel = tr.querySelector('[data-field="TunesID"]');
            if (!sel || sel.value || rowIsBlank(tr)) return;
            if (setTune(sel, suggestTune(rowTitle(tr)))) filled++; else open++;
        });
        if (filled) { markEmpty(); markDirty(); }
        setStatus(filled
            ? `${filled} tune${filled === 1 ? '' : 's'} taken from other works with the same title${open ? ` — ${open} still open (try 🪄 or pick by hand)` : ''}. Please check, then save.`
            : `No matching titles with a tune in the archive${open ? ` for the ${open} open pieces` : ''}.`);
    });

    // --- 🪄 Inhaltsverzeichnis: Vorab-Scan (sofort) oder KI ---------------------
    const aiBtn = overlay.querySelector('#cbeAi');
    aiBtn?.addEventListener('click', async () => {
        aiBtn.disabled = true;
        setStatus('Starting the detection…');
        try {
            const tocSource = driveId ? { driveId } : { tempFile: source.tempFile };
            const data = await analyzeToc(tocSource, { massSetting: massMode, onProgress: (st) => setStatus(st.total
                ? `Reading pages ${Math.min(st.done + 1, st.total)}–${Math.min(st.done + 25, st.total)} of ${st.total}… (you can keep working in the table)`
                : 'Preparing the pages…') });
            if (!overlay.isConnected) return;                 // Dialog inzwischen geschlossen
            if (data.error) { notify.error(data.error); setStatus(data.error); return; }
            const pieces = (Array.isArray(data.pieces) ? data.pieces : [])
                .filter(p => p && String(p.title || '').trim() && Number(p.page) >= 1)
                .sort((a, b) => Number(a.page) - Number(b.page));
            if (!pieces.length) { notify.warning('No pieces detected — please add them by hand.'); setStatus('No pieces detected.'); return; }
            // Leere neue Zeilen weg. Steht eine Startseite schon als Zeile da, wird sie nicht
            // doppelt angelegt — dort fuellt die KI nur LEERE Zellen nach (Tune, Komponist).
            // Platzhalter (ohne Titel und Startseite) immer weg — auch wenn etwas vom Band vorbelegt ist
            rowsEl.querySelectorAll('tr[data-new]').forEach(tr => {
                if (rowIsBlank(tr) || (!rowTitle(tr) && !tr.querySelector('[data-pg="PageStart"]').value)) tr.remove();
            });
            const byPage = new Map([...rowsEl.querySelectorAll('tr')]
                .map(tr => [tr.querySelector('[data-pg="PageStart"]').value, tr]).filter(([pg]) => pg));
            // Bis-Seite = Seite vor dem naechsten Stueck (KI-Treffer UND schon vorhandene Zeilen).
            // Das letzte Stueck laeuft bis zur letzten PDF-Seite — ausser der Band wurde nur
            // teilweise gelesen (truncated): dann koennen dahinter noch Stuecke kommen.
            const starts = [...new Set([...pieces.map(p => Number(p.page)), ...[...byPage.keys()].map(Number)])].sort((a, b) => a - b);
            const lastPage = data.truncated ? 0 : (Number(data.pages) || viewerRef?.total() || 0);
            const endFor = (pg) => {
                const nx = starts.find(st => st > pg);
                return nx ? nx - 1 : (lastPage >= pg ? lastPage : null);
            };
            let added = 0, enriched = 0, skippedNoPart = 0;
            pieces.forEach((p) => {
                const aiTuneId = matchTuneId(p.tune, tunes());
                const tr = byPage.get(String(p.page));
                if (tr) {
                    let n = 0;
                    const sel = tr.querySelector('[data-field="TunesID"]');
                    if (sel && !sel.value) {
                        // Reihenfolge: KI-Tune aus der Liste → KI-Name (neu anlegen) → Archiv per Titel.
                        const ok = aiTuneId ? setTune(sel, aiTuneId)
                            : p.tune ? tuneFromAi(tr, p.tune)
                            : setTune(sel, suggestTune(p.title || rowTitle(tr)));
                        if (ok) n++;
                    }
                    const comp = tr.querySelector('[data-field="ComposerID"]');
                    if (comp && !comp.value && p.composer) {
                        const cid = matchComposerId(p.composer, composers());
                        if (cid) { comp.value = String(cid); n++; }
                    }
                    if (n) enriched++;
                    return;
                }
                // Messvertonung: Stuecke ohne festen Messteil (z. B. Preface Dialogue) gar nicht anlegen
                if (massMode && !(p.mass_part || guessMassPart(p.title))) { skippedNoPart++; return; }
                const end = Number(p.page_end) || endFor(Number(p.page));
                const tuneId = aiTuneId || (p.tune ? null : suggestTune(p.title));
                const cid = matchComposerId(p.composer, composers());
                // Messvertonung: die KI-Rolle (aus dem Notentext) schlaegt die Titel-Erkennung
                const newTr = addRow({ Title: massMode && p.mass_part ? String(p.mass_part) : String(p.title).trim(), ComposerID: cid, _composerName: cid ? '' : (p.composer || ''),
                         PageStart: Number(p.page), PageEnd: end, TunesID: tuneId, _tuneName: tuneId ? '' : (p.tune || ''), Key: p.key || null });
                if (p.opus) setRowOpus(newTr, p.opus);
                suggestSundays(newTr);
                added++;
            });
            refreshCount(); markEmpty(); refreshMarkers();
            if (added || enriched) markDirty();
            const src = data.cached ? 'taken from the scan analysis' : 'detected by AI';
            const parts = [];
            if (added) parts.push(`${added} new piece${added === 1 ? '' : 's'} ${src}`);
            if (enriched) parts.push(`${enriched} existing row${enriched === 1 ? '' : 's'} completed (tune / composer)`);
            if (skippedNoPart) parts.push(`${skippedNoPart} skipped (no Mass Part, e.g. Preface Dialogue)`);
            setStatus(parts.length ? `${parts.join(', ')} — please check every row, then save.`
                                   : 'Nothing new — all detected pieces are already in the table.');
            if (data.truncated) notify.warning(`Large volume: only the first ${data.evaluated} pages were evaluated.`);
        } catch (err) {
            logger.error('[pieces-editor] analyze_toc failed:', err);
            notify.error('Detecting the pieces failed.');
            setStatus('Detecting the pieces failed.');
        } finally {
            aiBtn.disabled = false;
        }
    });

    // --- Liturgical Year: zugewiesene Sonntage je (gespeichertem) Stueck -----------
    const renderLit = (tr, list) => {
        const el = tr.querySelector('.cbe-lit-val');
        if (!el) return;
        if (!list || !list.length) {
            el.textContent = '—';
            el.classList.add('is-none');
            el.removeAttribute('title');
            return;
        }
        const labels = list.map(x => `${x.label}${x.cycle ? ` (${x.cycle})` : ''}`);
        el.textContent = labels.length > 1 ? `${labels[0]} +${labels.length - 1}` : labels[0];
        el.classList.remove('is-none');
        el.title = labels.join('\n');
    };
    const loadLit = async () => {
        const trs = [...rowsEl.querySelectorAll('tr[data-id]')];
        if (!trs.length) return;
        try {
            const map = await fetchAssignedMap(trs.map(tr => tr.dataset.id));
            trs.forEach(tr => renderLit(tr, map[String(tr.dataset.id)]));
        } catch (err) {
            logger.error('[pieces-editor] batch occasions failed:', err);
            rowsEl.querySelectorAll('tr[data-id] .cbe-lit-val').forEach(el => { el.textContent = '?'; });
        }
    };
    if (showLit) loadLit();

    // --- Notenvorschau: aktive Zeile ↔ Seiten ----------------------------------
    let activeTr = null;
    let lastPageInput = null;             // zuletzt fokussiertes From/To — Ziel fuer Seiten-Klicks
    const setActiveRow = (tr, jump) => {
        if (!tr || !tr.isConnected) return;
        if (activeTr !== tr) { activeTr?.classList.remove('is-active'); tr.classList.add('is-active'); activeTr = tr; }
        if (!viewerRef) return;
        const a = parseInt(tr.querySelector('[data-pg="PageStart"]').value, 10) || 0;
        const b = parseInt(tr.querySelector('[data-pg="PageEnd"]').value, 10) || a;
        viewerRef.setRange(a, Math.max(a, b), rowTitle(tr));
        if (jump && a) viewerRef.goTo(a);
    };
    const ensureViewer = () => {
        if (viewerRef || !hasPdf) return;
        viewerRef = createPiecesViewer(overlay, getPdfBytes);
        refreshMarkers = () => viewerRef?.setMarkers([...rowsEl.querySelectorAll('tr:not(.is-removing)')]
            .map(tr => ({ page: parseInt(tr.querySelector('[data-pg="PageStart"]').value, 10) || 0, title: rowTitle(tr) }))
            .filter(m => m.page));
        viewerRef.onPageClick = (n) => {
            if (!lastPageInput || !lastPageInput.isConnected) return;
            lastPageInput.value = String(n);
            lastPageInput.dispatchEvent(new Event('change', { bubbles: true }));
            // Nach „From" direkt ins „To" derselben Zeile — naechster Klick setzt das Ende.
            if (lastPageInput.dataset.pg === 'PageStart') {
                const to = lastPageInput.closest('tr').querySelector('[data-pg="PageEnd"]');
                to.focus();
                lastPageInput = to;
            }
        };
        viewerRef.onDeletedChange = (pages) => {
            markDirty();
            setStatus(pages.length
                ? `${pages.length} page${pages.length === 1 ? '' : 's'} (${pages.join(', ')}) will be deleted from the PDF when you save — page numbers are adjusted automatically.`
                : 'No pages marked for deletion.');
        };
        refreshMarkers();
        const start = activeTr || rowsEl.querySelector('tr');
        if (start && start.querySelector('[data-pg="PageStart"]').value) setActiveRow(start, true);
    };
    rowsEl.addEventListener('focusin', (e) => {
        if (e.target.matches('[data-pg]')) lastPageInput = e.target;
        else lastPageInput = null;
        const tr = e.target.closest('tr');
        if (tr && tr !== activeTr) setActiveRow(tr, true);
    });
    rowsEl.addEventListener('click', (e) => {
        const tr = e.target.closest('tr');
        if (tr && tr !== activeTr) setActiveRow(tr, true);
    });
    rowsEl.addEventListener('change', (e) => {
        if (!e.target.matches('[data-pg], [data-field="Title"]')) return;
        refreshMarkers();
        const tr = e.target.closest('tr');
        if (tr === activeTr) setActiveRow(tr, false);
    });
    // ⟲ ⟳: ganze Datei drehen — direkt auf Drive (Server-Job, keine 8-MB-Upload-Grenze).
    // Seitenzahlen und Reihenfolge bleiben, die Stueck-Seiten stimmen also weiter.
    let rotating = false;
    overlay.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-vrot]');
        if (!b || rotating) return;
        if (viewerRef?.deletedPages().length) { notify.warning('Save or clear the pages marked for deletion first.'); return; }
        const delta = Number(b.dataset.vrot);
        rotating = true;
        overlay.querySelectorAll('[data-vrot]').forEach(x => { x.disabled = true; });
        setStatus(`Rotating the whole file ${delta < 0 ? 'left' : 'right'} on Google Drive…`);
        const res = await rotateFileOnDrive({ workId: workId(work), file: fileNameOf(), delta, expectedPages: viewerRef?.total() || 0 });
        rotating = false;
        if (!overlay.isConnected) return;
        overlay.querySelectorAll('[data-vrot]').forEach(x => { x.disabled = false; });
        if (res.error || !res.ok) {
            if (res.unknown) source.onChanged?.();
            notify.error(res.error || 'Could not rotate the file');
            setStatus(res.unknown ? 'Could not confirm the rotation — reload the card to see the current file.'
                                  : `Rotating failed: ${res.error || 'unknown error'} — nothing was changed.`);
            return;
        }
        // Gedrehte Datei neu laden: Vorschau-Element frisch klonen (wirft die Listener der alten
        // Vorschau weg) und neu aufbauen — die aktive Zeile bleibt, die Vorschau springt wieder hin.
        source.onChanged?.();
        const had = !!viewerRef;
        viewerRef?.destroy();
        viewerRef = null;
        const oldV = overlay.querySelector('#cbeViewer');
        if (oldV) {
            const freshV = oldV.cloneNode(true);
            freshV.querySelector('#cbeVPages').innerHTML = '<div class="cbe-vloading">Loading the score…</div>';
            oldV.replaceWith(freshV);
        }
        if (had) ensureViewer();
        notify.success('Rotated — saved on Google Drive');
        setStatus('The whole file was rotated on Google Drive.');
    });
    overlay.querySelector('#cbeVToggle')?.addEventListener('click', (e) => {
        const modal = overlay.querySelector('.cbe-modal');
        const off = modal.classList.toggle('viewer-off');
        e.currentTarget.textContent = `🎼 ${off ? 'Show' : 'Hide'} score`;
        try { localStorage.setItem(PIECES_VIEWER_KEY, off ? 'off' : 'on'); } catch { /* egal */ }
        if (!off) ensureViewer();
    });
    if (viewerOn) ensureViewer();

    /**
     * Neue Seitenzahlen aller Zeilen nach dem Loeschen markierter Seiten (remapPageRange).
     * null = ein Stueck haette keine Seite mehr (Zeilen rot markiert, Meldung gezeigt).
     */
    const planPageRemap = (delPages, total) => {
        const plan = [];
        const lost = [];
        for (const tr of rowsEl.querySelectorAll('tr')) {
            if (rowIsBlank(tr) || tr.classList.contains('is-removing')) continue;   // wird ohnehin geloescht
            const sEl = tr.querySelector('[data-pg="PageStart"]');
            const eEl = tr.querySelector('[data-pg="PageEnd"]');
            const start = parseInt(sEl.value, 10);
            const endRaw = eEl.value === '' ? null : parseInt(eEl.value, 10);
            const end = Number.isNaN(endRaw) ? null : endRaw;
            if (!(start >= 1)) continue;
            const r = remapPageRange(start, end, delPages, total);
            if (!r) { lost.push(rowTitle(tr) || `page ${start}`); tr.classList.add('is-invalid'); continue; }
            plan.push({ tr, sEl, eEl, r, changed: r.start !== start || (r.end ?? null) !== end });
        }
        if (lost.length) {
            notify.error(`${lost.length} piece${lost.length === 1 ? '' : 's'} would lose all pages: ${lost.slice(0, 3).join(', ')}${lost.length > 3 ? ' …' : ''}`);
            setStatus('Unmark those pages or remove the piece rows first — nothing was changed.');
            return null;
        }
        return plan;
    };

    /**
     * Markierte Seiten aus der Heft-PDF loeschen (existing, direkt auf Drive) und die Seitenzahlen
     * ALLER Zeilen umrechnen. Bricht ab, BEVOR etwas geschrieben wird, wenn ein Stueck dabei keine
     * Seite mehr haette. Danach stehen die neuen Seitenzahlen in den Feldern und gehen mit
     * dem normalen Speichern raus; die Markierungen sind weg (ein zweiter Versuch loescht
     * also nicht noch einmal).
     */
    const deleteMarkedPages = async (delPages) => {
        const total = viewerRef.total();
        const plan = planPageRemap(delPages, total);
        if (!plan) return false;
        const moved = plan.filter(p => p.changed).length;
        if (!await confirm({
            title: 'Delete pages',
            message: `Delete ${delPages.length} page${delPages.length === 1 ? '' : 's'} (${delPages.join(', ')}) from the PDF?`,
            details: `The pages are removed from the score file (Drive keeps the previous version). Page numbers of ${moved} piece${moved === 1 ? '' : 's'} are adjusted automatically.`,
            confirmText: 'Delete & save', danger: true,
        })) return false;

        // Geloescht wird DIREKT auf Google Drive: der Browser schickt nur die Seitennummern (keine
        // 8-MB-Upload-Grenze), der Server kuerzt die Datei verlustfrei (pdf-lib) und prueft vorher,
        // dass sie noch `total` Seiten hat — nie doppelt, nie in einer inzwischen geaenderten Fassung.
        saveBtn.disabled = true;
        const label = `${delPages.length} page${delPages.length === 1 ? '' : 's'}`;
        setStatus(`Deleting ${label} directly on Google Drive…`);
        const res = await deletePagesOnDrive({ workId: workId(work), file: fileNameOf(), pages: delPages, expectedPages: total });
        if (res.error || !res.ok) {
            logger.error('[pieces-editor] deleting pages failed:', res);
            saveBtn.disabled = false;
            if (res.unknown) {
                // Ausgang offen: frisch laden lassen statt eine veraltete Fassung anzuzeigen.
                source.onChanged?.();
                notify.error('Could not confirm the deletion.');
                setStatus('Could not confirm whether the pages were deleted — close and reopen this dialog to check before saving again.');
            } else {
                notify.error(res.error || 'Could not delete the pages');
                setStatus(`Deleting failed: ${res.error || 'unknown error'} — nothing was changed.`);
            }
            return false;
        }
        // PDF ist gekuerzt: neue Seitenzahlen eintragen, Markierungen weg, Vorschau-Caches verwerfen.
        for (const p of plan) {
            p.sEl.value = String(p.r.start);
            if (p.r.end != null) p.eEl.value = String(p.r.end);
        }
        source.onChanged?.();
        viewerRef.clearDeleted();
        savedAnything = true;
        notify.success(`${delPages.length} page${delPages.length === 1 ? '' : 's'} deleted`);
        return true;
    };

    /** Neue Zeile → promote_collection-Form. pageOverride = umgerechnete Seiten (Entwurf mit geloeschten Seiten). */
    const buildPiece = (tr, albumVals, pageOverride = null) => {
        const get = (f) => { const el = tr.querySelector(`[data-field="${f}"]`); return el ? pieceFieldValue(f, el.value) : null; };
        const piece = {
            title: rowTitle(tr),
            page: pageOverride ? pageOverride.start : parseInt(tr.querySelector('[data-pg="PageStart"]').value, 10),
            page_end: pageOverride ? (pageOverride.end ?? null) : (parseInt(tr.querySelector('[data-pg="PageEnd"]').value, 10) || null),
            fields: {},
        };
        if (rowOpus(tr)) piece.opus = rowOpus(tr);
        const cid = get('ComposerID');
        if (cid) piece.composer_id = cid;
        else if (tr.dataset.composerName) piece.composer = tr.dataset.composerName;
        if (fields.includes('TunesID')) {
            const tid = get('TunesID');
            if (tid) piece.tune_id = tid;
            else if (tr.dataset.tuneName) piece.tune = tr.dataset.tuneName;
            else piece.tune_id = null;                      // bewusst keiner → nicht aus dem Titel raten
        } else {
            piece.tune_id = null;                           // Kategorie ohne Melodie-Feld
        }
        if (fields.includes('Key')) { const k = get('Key'); if (k) piece.key = k; }
        for (const f of PIECE_EXTRA_FIELDS) {
            if (!fields.includes(f)) continue;
            const v = get(f);
            if (v !== null) piece.fields[f] = v;
        }
        for (const f of albumFields) if (albumVals[f] != null) piece.fields[f] = albumVals[f];
        // Erledigt nur, wenn alle Pflichtfelder stehen (Sprache/Voicing duerfen vom Band kommen).
        // Ein Komponist, der erst als KI-Name existiert, zaehlt noch nicht — das Stueck kommt zur
        // Kontrolle ins Deck.
        const probe = {
            CategoryID: work.CategoryID, Title: piece.title,
            ComposerID: piece.composer_id ?? (piece.composer ? null : albumComposer),
            Key: piece.key ?? null, TunesID: piece.tune_id ?? null, ...piece.fields,
        };
        piece.completed = isComplete(probe, { categories: categories(), parent: work }) ? 1 : 0;
        // Sonntage aus dem Review (Entwurf) — nach dem Import genau so gespeichert
        if (draft && showLit && tr._occ) { piece.occasions = occFromMap(tr._occ, tr._occAuto); piece.occAuto = !!tr._occAuto; }
        return piece;
    };

    // --- Speichern --------------------------------------------------------------
    // true = alles gespeichert (oder nichts zu tun); jede andere Rueckkehr = nicht gespeichert.
    const runSave = async () => {
        rowsEl.querySelectorAll('tr.is-invalid').forEach(tr => tr.classList.remove('is-invalid'));

        // Band-weite Felder: am Band speichern und (gefuellt) in jedes Stueck schreiben.
        const albumVals = {};
        const albumPatch = {};
        for (const f of albumFields) {
            const el = overlay.querySelector(`[data-album="${f}"]`);
            const val = pieceFieldValue(f, el ? el.value.trim() : '');
            albumVals[f] = val;
            if (String(val ?? '') !== String(work[f] ?? '')) albumPatch[f] = val;
        }

        // Neue Zeilen: komplett leere ignorieren, sonst Titel + Startseite Pflicht.
        const newTrs = [...rowsEl.querySelectorAll('tr[data-new]')].filter(tr => !rowIsBlank(tr));
        const invalid = newTrs.filter(tr => !rowTitle(tr) || !(parseInt(tr.querySelector('[data-pg="PageStart"]').value, 10) >= 1));
        if (invalid.length) {
            invalid.forEach(tr => tr.classList.add('is-invalid'));
            setStatus(`${invalid.length} new row${invalid.length === 1 ? '' : 's'} need a title and a start page.`);
            notify.warning('Every new piece needs a title and a start page.');
            return;
        }

        // ---- Entwurf: nichts schreiben, Stueckliste an den Aufrufer --------------------
        if (draft) {
            const delPages = viewerRef?.deletedPages() || [];
            let remap = null;
            if (delPages.length) {
                const plan = planPageRemap(delPages, viewerRef.total());
                if (!plan) return;
                remap = new Map(plan.map(p => [p.tr, p.r]));
            }
            const pieces = newTrs.map(tr => buildPiece(tr, albumVals, remap?.get(tr) || null))
                .sort((a, b) => a.page - b.page);
            saveBtn.disabled = true;
            let result;
            try {
                result = await o.onSave?.(pieces, { album: albumVals, deletedPages: delPages });
            } catch (err) {
                logger.error('[pieces-editor] draft onSave failed:', err);
                notify.error(err?.message || 'Could not apply the pieces');
                result = false;
            }
            if (result === false) { saveBtn.disabled = false; return; }
            dirty = false;
            savedAnything = true;
            close();
            return true;
        }

        // ---- Bestand ------------------------------------------------------------------
        if (newTrs.length && !driveId) { notify.error('No Drive file on this collection — new pieces cannot be added.'); return; }

        // Zum Loeschen vorgemerkte Stuecke: einmal nachfragen, BEVOR irgendetwas gespeichert wird.
        const removeTrs = [...rowsEl.querySelectorAll('tr.is-removing[data-id]')];
        if (removeTrs.length) {
            const names = removeTrs.map(tr => rowTitle(tr) || `page ${tr.querySelector('[data-pg="PageStart"]').value}`);
            if (!await confirm({
                title: 'Delete pieces',
                message: `Delete ${removeTrs.length} piece${removeTrs.length === 1 ? '' : 's'} from this collection?`,
                details: `${names.slice(0, 5).join(', ')}${names.length > 5 ? ' …' : ''}. Their Sundays and links are removed too; the score PDF of the collection is not changed.`,
                confirmText: 'Delete & save', danger: true,
            })) return;
        }

        // Zum Loeschen markierte Seiten: zuerst die PDF kuerzen und alle Seitenzahlen umrechnen.
        const delPages = viewerRef?.deletedPages() || [];
        if (delPages.length && !await deleteMarkedPages(delPages)) return;
        if (newTrs.length && Number(work.IsCollection) !== 1) albumPatch.IsCollection = 1;

        // Bestehende Stuecke: geaenderte Felder + Seiten + band-weite Werte.
        const jobs = [];
        const works = allWorks();
        for (const tr of rowsEl.querySelectorAll('tr[data-id]:not(.is-removing)')) {
            const kid = works.find(w => String(workId(w)) === String(tr.dataset.id));
            if (!kid) continue;
            const patch = {};
            for (const f of fields) {
                const el = tr.querySelector(`[data-field="${f}"]`);
                if (!el) continue;
                const val = pieceFieldValue(f, el.value);
                if (massMode && f === 'Title') {
                    // Nur bei geaenderter Rolle: Rolle + Titel setzen (bestehende Titel bleiben sonst)
                    if (val && val !== (kid.MassPart || guessMassPart(kid.Title) || '')) { patch.MassPart = val; patch.Title = val; }
                    else if (val && !kid.MassPart) patch.MassPart = val;
                    continue;
                }
                const cur = kid[f] === undefined ? null : kid[f];
                if (String(val === null ? '' : val) !== String(cur === null ? '' : cur)) patch[f] = val;
            }
            {   // Opus-Spalte: geaendert oder geleert → mitschreiben
                const op = rowOpus(tr);
                if (op !== String(kid.Opus || '').trim()) patch.Opus = op;
            }
            for (const pgField of ['PageStart', 'PageEnd']) {
                const raw = tr.querySelector(`[data-pg="${pgField}"]`).value;
                const n = raw === '' ? null : parseInt(raw, 10);
                const val = Number.isNaN(n) ? null : n;
                if (String(val ?? '') !== String(kid[pgField] ?? '')) patch[pgField] = val;
            }
            for (const f of albumFields) {
                if (albumVals[f] != null && String(kid[f] ?? '') !== String(albumVals[f])) patch[f] = albumVals[f];
            }
            // KI-Tune, den es noch nicht gibt: jetzt anlegen (wie „➕ New tune" auf der Karte).
            const tuneSel = tr.querySelector('[data-field="TunesID"]');
            if (tuneSel && !tuneSel.value && tr.dataset.tuneName) {
                try {
                    const tid = await ensureTuneId(tr.dataset.tuneName, { tunes: tunes(), dataService: o.dataService });
                    if (tid && String(tid) !== String(kid.TunesID ?? '')) patch.TunesID = tid;
                } catch (err) {
                    logger.error('[pieces-editor] creating tune failed:', tr.dataset.tuneName, err);
                    tr.classList.add('is-failed');
                }
            }
            if (Object.keys(patch).length) jobs.push({ kid, tr, patch });
        }

        // Neue Stuecke → EIN Aufruf an promote_collection.
        const newPieces = newTrs.map(tr => buildPiece(tr, albumVals)).sort((a, b) => a.page - b.page);

        if (!jobs.length && !newPieces.length && !removeTrs.length && !Object.keys(albumPatch).length) {
            // Nichts (mehr) zu speichern — z. B. nur Seiten geloescht: Dialog einfach schliessen.
            dirty = false; close(); return true;
        }

        saveBtn.disabled = true;
        let failed = 0;
        const notes = [];

        // 1+2) Band und bestehende Stuecke in EINER Anfrage (db-proxy ?bulk=1, eine Transaktion —
        // alles oder nichts). Einzeln waren das bei grossen Baenden dutzende PUTs, und ab
        // 60 Writes/Minute antwortet db-proxy mit 429: der Rest blieb dann ungespeichert.
        let ok = 0;
        const hasAlbumPatch = Object.keys(albumPatch).length > 0;
        const targets = [
            ...(hasAlbumPatch ? [{ obj: work, patch: albumPatch }] : []),
            ...jobs.map(j => ({ obj: j.kid, patch: j.patch })),
        ];
        if (targets.length) {
            setStatus(`Saving ${targets.length} entr${targets.length === 1 ? 'y' : 'ies'}…`);
            const prevs = targets.map(t => Object.fromEntries(Object.keys(t.patch).map(k => [k, t.obj[k]])));
            targets.forEach(t => Object.assign(t.obj, t.patch));
            try {
                await o.dataService.optimisticBulkUpdate('Works', targets.map(t => ({ id: workId(t.obj), fields: t.patch })));
                jobs.forEach(j => { j.tr.classList.remove('is-failed'); j.tr.classList.add('is-saved'); });
                ok = jobs.length;
            } catch (err) {
                targets.forEach((t, i) => Object.assign(t.obj, prevs[i]));
                jobs.forEach(j => j.tr.classList.add('is-failed'));
                failed++;
                if (hasAlbumPatch) notes.push('collection fields not saved');
                if (jobs.length) notes.push(`${jobs.length} piece${jobs.length === 1 ? '' : 's'} not saved`);
                logger.error('[pieces-editor] saving collection + pieces failed:', err);
            }
        }

        // 2b) Vorgemerkte Stuecke loeschen — EIN Aufruf (nur Admin; die Band-PDF bleibt unberuehrt).
        let removed = 0;
        if (removeTrs.length) {
            const ids = removeTrs.map(tr => Number(tr.dataset.id));
            setStatus(`Deleting ${ids.length} piece${ids.length === 1 ? '' : 's'}…`);
            const data = await postArchive({ action: 'delete_pieces', work_id: Number(workId(work)), ids })
                .catch(err => ({ error: err?.message || 'Network error' }));
            if (data.error || !data.ok) {
                failed++;
                removeTrs.forEach(tr => tr.classList.add('is-failed'));
                notes.push(data.error || 'pieces not deleted');
                logger.error('[pieces-editor] delete_pieces failed:', data);
            } else {
                const gone = data.deleted || ids;
                o.onWorksDeleted?.(gone);
                removeTrs.forEach(tr => tr.remove());
                removed = gone.length;
            }
        }

        // 3) Neue Stuecke
        let created = [];
        if (newPieces.length) {
            setStatus(`Creating ${newPieces.length} new piece${newPieces.length === 1 ? '' : 's'}…`);
            try {
                const data = await postArchive({ action: 'promote_collection', work_id: Number(workId(work)), append: true, pieces: newPieces });
                if (data.error || !data.ok) throw new Error(data.error || 'Creating the pieces failed');
                created = (data.children || []).map(r => ({ ...r, WorksID: r.id }));
                o.onWorksCreated?.(created);
            } catch (err) {
                failed++;
                newTrs.forEach(tr => tr.classList.add('is-failed'));
                notes.push(err.message || 'new pieces not created');
                logger.error('[pieces-editor] promote_collection failed:', err);
            }
        }

        if (ok || removed || created.length || (Object.keys(albumPatch).length && !notes.includes('collection fields not saved'))) savedAnything = true;
        o.onAfterSave?.({ savedAnything });
        titleTuneIdx = null;                  // neue Titel/Tunes → Archiv-Vorschlaege neu aufbauen

        if (failed) {
            dirty = true;
            saveBtn.disabled = false;
            notify.error(`Some changes could not be saved${notes.length ? ': ' + notes.join('; ') : ''}`);
            setStatus('Not everything was saved — the red rows still hold your input.');
            return;
        }

        const done = created.filter(r => Number(r.Completed) === 1).length;
        const parts = [];
        if (ok) parts.push(`${ok} updated`);
        if (removed) parts.push(`${removed} deleted`);
        if (created.length) parts.push(`${created.length} created${created.length - done ? ` (${created.length - done} still missing required fields)` : ''}`);
        if (Object.keys(albumPatch).length) parts.push('collection updated');
        notify.success(parts.join(', ') || 'Saved');
        dirty = false;
        // Gespeichert → Dialog zu. onClose zeichnet die Karte dahinter neu (savedAnything).
        // Bei Fehlern (oben) bleibt er offen, die roten Zeilen halten die Eingaben.
        close();
        return true;
    };
    saveBtn.onclick = () => runSave();

    return {
        element: overlay,
        isDirty: () => dirty,
        /** Speichern ohne onClose-Rueckmeldung (inline: vor dem Weiterschalten). true = gespeichert. */
        save: async () => {
            rerenderOnClose = false;
            try { return (await runSave()) === true; }
            finally { rerenderOnClose = true; }
        },
        /** Schliessen mit Rueckfrage bei ungespeicherten Aenderungen. */
        close: () => tryClose(),
        /** Abbauen ohne Rueckfrage (inline: Karte wird ersetzt). */
        destroy: () => {
            if (dirty) notify.warning('Unsaved changes in the table were discarded.');
            viewerRef?.destroy();
            viewerRef = null;
            if (!inline && !closed) {
                closed = true;
                window.removeEventListener('keydown', onKey, true);
                overlay.remove();
            }
        },
    };
}
