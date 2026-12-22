/**
 * src/core/ModalArchiveCompletion.js — Vollstaendigkeit + Schnellaktionen im Archiv-Werk-Dialog.
 * (Phase 3a „Complete → Upload", 13.09.2026; aufgerufen aus ModalLayoutRenderer.showArchiveDetail)
 *
 *   • Leiste unter dem Kopf: Hinweis „All required fields" bzw. „Missing: Key, Difficulty" (rules.js,
 *     live bei jeder Eingabe und beim Kategorie-Wechsel), ✓ Done (Works.Completed — manueller Haken,
 *     bei leeren Pflichtfeldern mit Rueckfrage), ★ Favorite / 👎 Bad (Works.Preferred/Disliked,
 *     schliessen sich aus), alle speichern sofort.
 *   • Felder nach Kategorie-Regel: vom Layout gerenderte Felder, die die Kategorie ausblendet
 *     (HIDDEN_BY_CATEGORY), werden versteckt; Pflichtfelder bekommen ein *; fehlende sind rot.
 *     Pflicht-/Kann-Felder, die das Layout gar nicht kennt (z. B. Language/Voicing bei Liturgy),
 *     werden als einfache Felder nachgeruestet — sonst koennte der Dialog das Werk nie
 *     vollstaendig machen.
 *   • openPiecesEditor() — „Analyze / split into pieces" (Stueck-Editor im Modus 'existing').
 *   • Rechte Spalte (Phase 4, aus dem abgeloesten Complete-Modul uebernommen):
 *       – 🎬 Recording suggestions: YouTube-Treffer (api/youtube-search.php), nur wenn das Werk
 *         weder eine Aufnahme (Files.FileTypes 12) noch einen External Link hat. Gespeichert wird
 *         erst mit „Use as link" (→ ExternalLinks, addArchiveLink aus behaviors/archive.js).
 *         Im Bearbeiten-Modus sucht der Dialog selbst, sonst auf Knopfdruck (YouTube-Kontingent).
 *
 * Works.Completed ist der manuelle Haken „fertig" — die Pflichtfelder sind nur Hinweis, keine Sperre.
 */

import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { authService } from '/src/core/auth-service.js';
import { confirm } from '/src/core/confirmDialog.js';
import { formatDurationForNinox } from '/src/core/archive-helpers.js';
import * as rules from '/src/core/archive-completion/rules.js';

const API_BASE = '/api/db-proxy.php';

export const FIELD_LABELS = {
    Title: 'Title', ComposerID: 'Composer', LanguageID: 'Language', Voicing: 'Voicing',
    Key: 'Key', Difficulty: 'Difficulty', Duration: 'Duration', RehearsalsNeeded: 'Rehearsals needed',
    AlleluiaRefrain: 'Alleluia Refrain', TunesID: 'Tune', Instruments: 'Instruments',
};

// Felder, die der Dialog selbst nachruesten kann (dbKey → Feldtyp in generateFieldHtml).
// AlleluiaRefrain/TunesID brauchen eigene Behaviors (Suche/Dropdown) — die bleiben dem Layout.
const INJECTABLE = {
    LanguageID: 'archive-language',
    Voicing: 'archive-instrumentation',
    Key: 'archive-key',
    Difficulty: 'archive-difficulty',
    Duration: 'archive-duration',
    RehearsalsNeeded: 'archive-rehearsals-needed',
    Instruments: 'archive-instruments-text',
};

const idOf = (w) => w?.WorksID ?? w?.id ?? w?.Id;
const catIdOf = (c) => c?.CategoryID ?? c?.id;

/** Partitur-PDFs eines Werks (ohne Aufnahmen/MIDI), Drive-Dateien zuerst. */
function scorePdfsFor(workId, files) {
    const wid = String(workId);
    return (files || [])
        .filter(f => String(f.WorksID) === wid
            && Number(f.FileTypes) !== 12 && Number(f.FileTypes) !== 14
            && String(f.FilePath || f.FileName || '').toLowerCase().endsWith('.pdf'))
        .sort((a, b) => (b.drive_file_id ? 1 : 0) - (a.drive_file_id ? 1 : 0));
}

/**
 * Im geoeffneten Dialog verdrahten.
 * @param {object} o
 * @param {Element} o.modal, o.header (Kopfzeile), o.left (linke Feldspalte)
 * @param {Function} [o.setEditMode]  (bool) — Bearbeiten ein/aus (Klick auf ein fehlendes Feld)
 * @param {string}  o.prefix  CSS-Praefix des Layouts (z. B. 'cdm')
 * @param {object}  o.layout, o.record (Werk, wird bei Aenderungen mitgefuehrt)
 * @param {Function} o.renderField  (type) => HTML — generateFieldHtml des Renderers
 */
export function mountArchiveCompletion(o) {
    const { modal, prefix: p, record: rec } = o;
    const wId = idOf(rec);
    const canEdit = authService.canEditArchive();
    let categoryId = rec.CategoryID != null ? String(rec.CategoryID) : '';
    const originalCategoryId = categoryId;

    const categories = () => dataService.get('Category') || [];
    const works = () => dataService.get('Works') || [];

    // ── Leiste ────────────────────────────────────────────────────────────
    // Haengt in KEINEM Archiv-Dialog mehr im Modal: ★ Favorite / 👎 Bad / Done stehen als Haken
    // im Bearbeiten-Modus (ModalLayoutRenderer), angezeigt wird nur, was gesetzt ist. Die
    // Leiste wird trotzdem gebaut — die Regel-Logik schreibt ihren Stand hinein.
    const showStrip = false;
    const strip = document.createElement('div');
    strip.className = 'adc-strip';
    strip.innerHTML = `
        <div class="adc-status" aria-live="polite"></div>
        <div class="adc-actions">
            ${canEdit ? `
            <button type="button" class="adc-toggle adc-done" data-adc="done" aria-pressed="false" title="Mark this work as done — saved immediately">✓ Done</button>
            <button type="button" class="adc-toggle" data-adc="fav" aria-pressed="false" title="Favorite (★) — saved immediately">★ Favorite</button>
            <button type="button" class="adc-toggle" data-adc="bad" aria-pressed="false" title="Bad (👎) — saved immediately">👎 Bad</button>` : ''}
        </div>`;
    if (showStrip) o.header.insertAdjacentElement('afterend', strip);
    const statusEl = strip.querySelector('.adc-status');

    // ── Formular lesen ────────────────────────────────────────────────────
    const fieldValue = (el) => {
        if (el.type === 'checkbox') return el.checked ? 1 : 0;
        const v = String(el.value ?? '').trim();
        if (el.dataset.dbKey === 'Duration') return v ? formatDurationForNinox(v) : null;
        return v === '' ? null : v;
    };
    const inputsFor = (key) => [...modal.querySelectorAll(`[data-db-key="${CSS.escape(key)}"]`)];
    const wrapperOf = (el) => el.closest(`.${p}-field`);

    const probe = () => {
        const w = { ...rec, CategoryID: categoryId || null };
        modal.querySelectorAll('[data-db-key]').forEach(el => { w[el.dataset.dbKey] = fieldValue(el); });
        return w;
    };
    const ruleCtx = () => {
        const all = works();
        const parentId = rec.ParentWorkID;
        const parent = parentId ? all.find(w => String(idOf(w)) === String(parentId)) || null : null;
        const hasKids = !parentId && all.some(w => String(w.ParentWorkID || '') === String(wId));
        return { categories: categories(), parent, isCollection: hasKids };
    };

    // ── Felder nachruesten / ein- und ausblenden ─────────────────────────
    let injectBox = null;
    const ensureField = (key) => {
        if (!INJECTABLE[key] || inputsFor(key).length) return;
        if (!injectBox) {
            injectBox = document.createElement('div');
            injectBox.className = `adc-rule-fields ${p}-row-2`;
            // Platzhalter direkt unter den Layout-Feldern (generateArchiveDialogHtml), sonst ans Ende links
            const slot = modal.querySelector('.adc-rule-slot');
            if (slot) slot.replaceWith(injectBox);
            else (o.left || modal).appendChild(injectBox);
        }
        const tmp = document.createElement('div');
        tmp.innerHTML = o.renderField(INJECTABLE[key]);
        const wrap = tmp.firstElementChild;
        if (!wrap) return;
        const label = wrap.querySelector('label');
        if (label) label.textContent = FIELD_LABELS[key] || key;
        wrap.dataset.adcInjected = key;
        const editing = modal.classList.contains('edit-mode');
        wrap.querySelectorAll('input, select, textarea').forEach(el => { el.disabled = !editing; });
        injectBox.appendChild(wrap);
    };

    const apply = () => {
        const w = probe();
        const ctx = ruleCtx();
        const album = rules.isAlbum(w, ctx);
        const hidden = new Set(rules.hiddenFields(w, ctx));
        const required = new Set(album ? rules.cardRequiredFields(w, ctx) : rules.requiredFields(w, ctx));
        const shown = new Set(album
            ? [...required, ...rules.INHERIT_FROM_PARENT, ...rules.albumWideFields(w, ctx)]
            : [...rules.requiredFields(w, ctx), ...rules.optionalFields(w, ctx)]);
        shown.forEach(k => { if (!hidden.has(k)) ensureField(k); });

        const missing = rules.missingRequired(w, ctx);
        const missingSet = new Set(missing);

        modal.querySelectorAll('[data-db-key]').forEach(el => {
            const key = el.dataset.dbKey;
            const wrap = wrapperOf(el);
            if (!wrap || wrap.closest('.adc-strip')) return;
            const isInjected = !!wrap.dataset.adcInjected;
            wrap.hidden = hidden.has(key) || (isInjected && !shown.has(key));
            wrap.classList.toggle('adc-required', required.has(key));
            wrap.classList.toggle('adc-missing', missingSet.has(key));
        });
        if (injectBox) injectBox.hidden = ![...injectBox.children].some(c => !c.hidden);

        // Status-Pille
        if (!missing.length) {
            statusEl.innerHTML = `<span class="adc-pill is-complete" title="All required fields for this category are filled">All required fields</span>`;
        } else {
            statusEl.innerHTML = `<span class="adc-pill is-missing">Missing:</span> ${missing.map(k =>
                `<button type="button" class="adc-miss" data-adc-field="${escapeHtml(k)}" title="Go to field">${escapeHtml(FIELD_LABELS[k] || k)}</button>`).join('')}`;
        }
        const cat = categories().find(c => String(catIdOf(c)) === categoryId);
        if (cat) statusEl.insertAdjacentHTML('beforeend',
            `<span class="adc-rule-cat" title="Field rules of this category">${escapeHtml(cat.Category || '')}${album ? ' · collection' : rec.ParentWorkID ? ' · piece' : ''}</span>`);
    };

    // ── Favorit / schlecht ───────────────────────────────────────────────
    const syncToggles = () => {
        const done = Number(rec.Completed) === 1 || rec.Completed === true;
        strip.querySelector('[data-adc="done"]')?.setAttribute('aria-pressed', String(done));
        const fav = Number(rec.Preferred) === 1 || rec.Preferred === true;
        const bad = Number(rec.Disliked) === 1 || rec.Disliked === true;
        strip.querySelector('[data-adc="fav"]')?.setAttribute('aria-pressed', String(fav));
        strip.querySelector('[data-adc="bad"]')?.setAttribute('aria-pressed', String(bad));
        const cb = modal.querySelector('#dm-preferred');
        if (cb) cb.checked = fav;
        const view = modal.querySelector('.dm-preferred-view');
        if (view) view.textContent = fav ? '★ Yes' : '–';
    };
    let toggleBusy = false;
    /** Leere Pflichtfelder → Rueckfrage „trotzdem fertig?". true = weitermachen. */
    const confirmDoneDespiteMissing = async () => {
        const missing = rules.missingRequired(probe(), ruleCtx());
        if (!missing.length) return true;
        return confirm({
            title: 'Mark as done?',
            message: `Still empty: ${missing.map(k => FIELD_LABELS[k] || k).join(', ')}.`,
            details: 'The work will count as done anyway. You can fill these fields in later.',
            confirmText: 'Mark as done',
        });
    };
    const setVerdict = async (kind, force) => {
        if (toggleBusy) return false;
        const fav = Number(rec.Preferred) === 1 || rec.Preferred === true;
        const bad = Number(rec.Disliked) === 1 || rec.Disliked === true;
        const done = Number(rec.Completed) === 1 || rec.Completed === true;
        let fields;
        if (kind === 'done') {
            const next = force === undefined ? !done : !!force;
            if (next === done) return true;
            if (next && !await confirmDoneDespiteMissing()) return false;
            fields = { Completed: next ? 1 : 0 };
        } else {
            fields = kind === 'fav'
                ? { Preferred: fav ? 0 : 1, Disliked: 0 }
                : { Disliked: bad ? 0 : 1, Preferred: 0 };
        }
        toggleBusy = true;
        try {
            const res = await fetch(`${API_BASE}?table=Works&id=${encodeURIComponent(wId)}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || `HTTP ${res.status}`);
            }
            Object.assign(rec, fields);
            syncToggles();
            window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } }));
            if (kind === 'done') notify.success(fields.Completed ? '✓ Marked as done' : 'Marked as open again');
            return true;
        } catch (err) {
            logger.error('[archive-completion] toggle failed:', err);
            notify.error('Could not save');
            return false;
        } finally {
            toggleBusy = false;
        }
    };

    strip.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-adc]');
        if (btn?.dataset.adc === 'fav' || btn?.dataset.adc === 'bad' || btn?.dataset.adc === 'done') { setVerdict(btn.dataset.adc); return; }
        const miss = e.target.closest('[data-adc-field]');
        if (miss) {
            if (canEdit && !modal.classList.contains('edit-mode')) o.setEditMode?.(true);
            const el = inputsFor(miss.dataset.adcField).find(x => !wrapperOf(x)?.hidden);
            const target = el?.type === 'hidden' ? wrapperOf(el)?.querySelector('input:not([type=hidden])') : el;
            if (target) { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => target.focus(), 150); }
        }
    });

    // Live: Eingaben, Auswahl, und Widgets, die versteckte Inputs per Klick setzen (Tune, Refrain)
    let raf = 0;
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(apply); };
    modal.addEventListener('input', schedule);
    modal.addEventListener('change', schedule);
    modal.addEventListener('click', (e) => { if (!e.target.closest('.adc-strip')) schedule(); });

    syncToggles();
    apply();

    // Rechte Spalte: Aufnahme-Vorschlaege (Fehler dort duerfen die Leiste nicht kippen)
    let extras = null;
    if (canEdit) {
        try {
            extras = mountWorkExtras({ modal, prefix: p, layout: o.layout, record: rec, categoryId: () => categoryId });
        } catch (err) {
            logger.error('[archive-completion] work extras failed:', err);
        }
    }

    return {
        refresh: apply,
        /** Kategorie wechseln OHNE neues Layout (gleiches Modal-Layout) — Felder/Regeln live. */
        setCategory(id) { categoryId = id == null ? '' : String(id); apply(); extras?.refresh(); },
        categoryId: () => categoryId,
        categoryChanged: () => categoryId !== originalCategoryId,
        /** Nach dem Speichern: Server-Stand uebernehmen. */
        afterSave(fields) { Object.assign(rec, fields); syncToggles(); apply(); extras?.refresh(); },
    };
}

/**
 * Kategorie eines Sammelbands geaendert → Stuecke ziehen mit (Regel: Stuecke tragen die Kategorie
 * des Bandes). Aus Complete uebernommen: mitgezogen wird nur, was die ALTE Kategorie des Bandes
 * geteilt hat — Stuecke, die bewusst woanders liegen (Gregorian-Chant-Band → Liturgy (Introit) …),
 * bleiben. Alles in EINER Bulk-Anfrage (Rate-Limit 60 Writes/Min).
 * @returns {Promise<number>} Anzahl umgehaengter Stuecke
 */
export async function moveCollectionPieces({ albumId, newCategoryId, oldCategoryId }) {
    if (!albumId || newCategoryId == null || String(newCategoryId) === String(oldCategoryId ?? '')) return 0;
    const pieces = (dataService.get('Works') || []).filter(w => String(w.ParentWorkID || '') === String(albumId));
    const kids = pieces.filter(w => String(w.CategoryID ?? '') === String(oldCategoryId ?? ''));
    const own = pieces.length - kids.length;
    if (own) notify.info(`${own} piece${own === 1 ? '' : 's'} keep their own category`);
    if (!kids.length) return 0;
    try {
        await dataService.optimisticBulkUpdate('Works', kids.map(k => ({ id: idOf(k), fields: { CategoryID: Number(newCategoryId) } })));
    } catch (err) {
        logger.error('[archive-completion] moving collection pieces failed:', err);
        notify.warning(`${kids.length} piece(s) of the collection kept their old category`);
        return 0;
    }
    notify.success(`${kids.length} piece${kids.length === 1 ? '' : 's'} of the collection moved along`);
    return kids.length;
}

// ============================================================
// RECHTE SPALTE: AUFNAHME-VORSCHLAEGE (YouTube)
// ============================================================

const RECORDING_FILE_TYPE = 12;          // Files.FileTypes „Recording"
// Session-Cache Suchbegriff → Treffer: Dialog erneut oeffnen sucht nicht noch einmal
// (api/youtube-search.php cacht zusaetzlich 30 Tage serverseitig).
const ytCache = new Map();

/** Suchbegriff: Titel + Nachname des Komponisten + Besetzung der Rubrik (choir/organ/piano). */
function ytQueryFor(w, categories) {
    const comp = (dataService.get('Composer') || []).find(c => String(c.ComposerID ?? c.id) === String(w.ComposerID));
    const keys = rules.categoryRuleKeys(w, categories);
    const scoring = ['choir', 'organ', 'piano'].find(k => keys.some(x => x === k || x.startsWith(k + ' ')));
    return `${w.Title || ''} ${comp?.LastName || ''} ${scoring || ''}`.replace(/\s+/g, ' ').trim();
}

/**
 * Aufnahme-Vorschlaege in die rechte Spalte des Werk-Dialogs haengen.
 * („Set as Choir Anthem" ist hier raus — zugewiesen wird im Dienst-Dialog.)
 * @returns {{refresh: Function}}
 */
function mountWorkExtras({ modal, prefix: p, layout, record: rec, categoryId }) {
    const right = modal.querySelector(`.${p}-right`);
    if (!right) return { refresh() {} };
    const wId = idOf(rec);
    const probeWork = () => ({ ...rec, CategoryID: categoryId() || rec.CategoryID });

    // ── 🎬 Recording suggestions ────────────────────────────────────────
    const yt = document.createElement('div');
    yt.className = `${p}-field adc-extra adc-yt`;
    yt.hidden = true;
    yt.innerHTML = `
        <div class="adc-extra-head">
            <label>Recording suggestions</label>
            <button type="button" class="btn btn-secondary btn-sm" data-adc-yt="search">🎬 Search YouTube</button>
        </div>
        <div class="adc-yt-results" aria-live="polite"></div>`;
    const linksField = right.querySelector(`.${p}-links`)?.closest(`.${p}-field`);
    if (linksField) linksField.after(yt); else right.prepend(yt);
    const results = yt.querySelector('.adc-yt-results');
    const searchBtn = yt.querySelector('[data-adc-yt="search"]');

    const hasLinkOrRecording = () =>
        (dataService.get('ExternalLinks') || []).some(l => String(l.WorksID) === String(wId) && l.Url)
        || (dataService.get('Files') || []).some(f => String(f.WorksID) === String(wId) && Number(f.FileTypes) === RECORDING_FILE_TYPE);

    let shownQuery = null;      // Suchbegriff der angezeigten Treffer
    const renderItems = (items) => {
        if (!items.length) { results.innerHTML = '<p class="adc-muted">No videos found.</p>'; return; }
        results.innerHTML = items.map(it => `
            <div class="adc-yt-item">
                <button type="button" class="adc-yt-player" data-vid="${escapeHtml(it.videoId)}" title="Play">
                    <img src="${escapeHtml(it.thumbnail)}" alt="" loading="lazy"><span class="adc-yt-play">▶</span>
                </button>
                <div class="adc-yt-meta">
                    <span class="adc-yt-title" title="${escapeHtml(it.channel || '')}">${escapeHtml(it.title)}</span>
                    <button type="button" class="btn btn-secondary btn-sm" data-adc-yt="use" data-url="${escapeHtml(it.url)}">✓ Use as link</button>
                </div>
            </div>`).join('');
    };
    const search = async () => {
        const q = ytQueryFor(probeWork(), dataService.get('Category') || []);
        if (!q || !rec.Title) { results.innerHTML = '<p class="adc-muted">Needs a title first.</p>'; return; }
        shownQuery = q;
        searchBtn.hidden = true;
        if (ytCache.has(q)) { renderItems(ytCache.get(q)); return; }
        results.innerHTML = '<p class="adc-muted">Searching YouTube…</p>';
        try {
            const res = await fetch(`/api/youtube-search.php?q=${encodeURIComponent(q)}&max=3`, { credentials: 'same-origin' });
            const d = await res.json().catch(() => ({}));
            if (!yt.isConnected || shownQuery !== q) return;
            if (!res.ok || d.error) throw new Error(d.error || `HTTP ${res.status}`);
            const items = Array.isArray(d.items) ? d.items : [];
            ytCache.set(q, items);
            renderItems(items);
        } catch (err) {
            logger.error('[archive-completion] youtube search failed:', err);
            if (!yt.isConnected) return;
            shownQuery = null;
            searchBtn.hidden = false;
            results.innerHTML = `<p class="adc-muted">${escapeHtml(err.message || 'Search failed.')}</p>`;
        }
    };
    // Sammelband: keine Aufnahme-Vorschlaege am Haupteintrag — eine Aufnahme gehoert zum Stueck,
    // nicht zum Band (Nutzerwunsch 09.10.2026). Die Stuecke bekommen ihre Vorschlaege weiterhin.
    const isAlbum = () => Number(rec.IsCollection) === 1
        || (dataService.get('Works') || []).some(w => String(w.ParentWorkID || '') === String(wId));
    const refreshYt = () => {
        const show = !!layout?.hasLinks && !isAlbum() && !hasLinkOrRecording();
        yt.hidden = !show;
        if (!show) return;
        const q = ytQueryFor(probeWork(), dataService.get('Category') || []);
        if (shownQuery && shownQuery !== q) { shownQuery = null; results.innerHTML = ''; searchBtn.hidden = false; }
        // Automatisch nur beim Bearbeiten (wie frueher die Karte in Complete) — beim blossen
        // Durchsehen des Archivs wuerde sonst jedes geoeffnete Werk das YouTube-Kontingent belasten.
        if (!shownQuery && modal.classList.contains('edit-mode')) search();
    };

    yt.addEventListener('click', async (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.adcYt === 'search') { search(); return; }
        if (btn.classList.contains('adc-yt-player')) {
            const vid = btn.dataset.vid;
            if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid || '')) return;
            btn.outerHTML = `<div class="adc-yt-player is-playing"><iframe src="https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&rel=0&modestbranding=1&playsinline=1" allow="autoplay; encrypted-media" allowfullscreen title="YouTube video"></iframe></div>`;
            return;
        }
        if (btn.dataset.adcYt === 'use') {
            btn.disabled = true;
            const { addArchiveLink } = await import('/src/core/behaviors/archive.js');
            const ok = await addArchiveLink({ modal, prefix: p, workId: wId, url: btn.dataset.url });
            if (ok) notify.success('Link added');
            else btn.disabled = false;
        }
    });
    // Link manuell hinzugefuegt/geloescht (behaviors/archive.js) → Vorschlaege ein-/ausblenden
    modal.addEventListener('archive-links-changed', refreshYt);
    // Bearbeiten ein → automatisch suchen
    let wasEdit = modal.classList.contains('edit-mode');
    new MutationObserver(() => {
        const isEdit = modal.classList.contains('edit-mode');
        if (isEdit !== wasEdit) { wasEdit = isEdit; if (isEdit) refreshYt(); }
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });

    const refresh = () => { refreshYt(); };
    refresh();
    return { refresh };
}

/**
 * Stueck-Editor (openPiecesEditor, Modus 'existing') fuer ein Werk mit PDF oeffnen:
 * 🪄 Inhaltsverzeichnis per KI (analyze_toc als Job), Seiten drehen/loeschen, speichern.
 * @param {object} o  { record, onSaved({ saved }) }
 */
export async function openArchivePiecesEditor({ record, onSaved } = {}) {
    const wId = idOf(record);
    if (record?.ParentWorkID) { notify.warning('This is a piece of a collection — open the collection itself.'); return null; }
    const files = dataService.get('Files') || [];
    const pdfs = scorePdfsFor(wId, files);
    if (!pdfs.length) { notify.warning('No score PDF on this work.'); return null; }
    const file = pdfs[0];
    const fileName = (file.FilePath || file.FileName || '').split('/').pop();

    let mod;
    try {
        mod = await import('/src/core/archive-completion/pieces-editor.js');
    } catch (err) {
        logger.error('[archive-completion] pieces editor load failed:', err);
        notify.error('Could not open the pieces editor');
        return null;
    }
    const { scoreDownloadUrl } = await import('/src/core/archive-completion/pdf-tools.js');
    let bytesCache = null;
    const categories = dataService.get('Category') || [];
    return mod.openPiecesEditor({
        mode: 'existing',
        album: record,
        source: {
            driveId: file.drive_file_id || '',
            fileName: () => fileName,
            hasPdf: true,
            getPdfBytes: async () => {
                if (bytesCache) return bytesCache;
                const res = await fetch(scoreDownloadUrl(wId, fileName, { full: true }), { credentials: 'same-origin' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                bytesCache = await res.arrayBuffer();
                return bytesCache;
            },
            onChanged: () => { bytesCache = null; },
        },
        categories: () => dataService.get('Category') || categories,
        composers: () => dataService.get('Composer') || [],
        tunes: () => dataService.get('Tunes') || [],
        works: () => dataService.get('Works') || [],
        languages: () => dataService.get('Language') || [],
        canDeletePieces: authService.isAdmin() && authService.canDeleteWork(record, dataService.get('Works') || []),   // Assistent: keine Orgelbände
        showLiturgicalYear: !rules.categoryRuleKeys(record, categories).includes('organ (literature)'),
        dataService,
        onWorksCreated: (rows) => {
            // Neue Stuecke kommen aus archive-import.php (nicht db-proxy) → Cache gezielt ergaenzen.
            for (const r of rows || []) dataService.addLocalRecord('Works', r);
            window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } }));
        },
        onWorksDeleted: (ids) => {
            for (const id of ids || []) dataService.removeLocalRecord('Works', id);
            window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } }));
        },
        onAfterSave: () => window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: wId } })),
        onClose: ({ saved }) => onSaved?.({ saved }),
    });
}
