/**
 * src/core/orchestra-parts.js — Orchesterstimmen im Archiv (13.11.2026), Server: api/orchestra-parts.php.
 * - editInstrument: Instrument einer Orchestra-/Instrumental-Part-Datei setzen (Dateiname „… - Violin I (id).pdf").
 * - openSplit: eine PDF mit mehreren Stimmen auslesen (KI liest die Kopfzeile jeder Seite), Stimmen prüfen/korrigieren
 *   und je Stimme eine eigene Datei mit Instrument anlegen.
 */
import { notify } from '/src/core/notifications.js';
import { modalManager } from '/src/components/modal-manager.js';
import { dataService } from '/src/core/data-service.js';
import { escapeHtml as esc } from '/src/core/utils.js';

const API = '/api/orchestra-parts.php';
export const INSTRUMENTS = ['Full Score', 'Violin I', 'Violin II', 'Viola', 'Violoncello', 'Contrabass', 'Flute', 'Flute 2', 'Piccolo', 'Oboe', 'Oboe 2', 'English Horn',
    'Clarinet in Bb', 'Clarinet in Bb 2', 'Bass Clarinet', 'Bassoon', 'Bassoon 2', 'Horn in F 1', 'Horn in F 2', 'Horn in F 3-4', 'Trumpet in Bb 1', 'Trumpet in Bb 2',
    'Trumpet in C', 'Trombone 1', 'Trombone 2', 'Bass Trombone', 'Tuba', 'Percussion', 'Harp', 'Piano', 'Organ', 'Celesta', 'C Instrument', 'Bb Instrument', 'Eb Instrument', 'All parts'];

async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
const datalist = (id) => `<datalist id="${id}">${INSTRUMENTS.map(i => `<option value="${esc(i)}"></option>`).join('')}</datalist>`;

function patchCache(fileId, fields) {
    try {
        const cache = dataService.get('Files') || [];
        cache.forEach(f => { if (String(f.FilesID || f.id) === String(fileId)) Object.assign(f, fields); });
        dataService.setLocalData('Files', cache);
    } catch { /* Cache egal */ }
}

/** Neu angelegte Zeilen (dieselbe Datei für ein weiteres Instrument) in den Files-Cache. */
function addToCache(rows) {
    if (!rows?.length) return;
    try { const cache = dataService.get('Files') || []; rows.forEach(c => cache.push({ ...c, FilesID: c.id, FilePath: c.FileName })); dataService.setLocalData('Files', cache); } catch { /* Cache egal */ }
}

/** Auswahlliste der Instrumente (PartInstruments), einmal je Seitenaufruf geladen. */
let _instr = null;
export async function loadInstruments(force = false) {
    if (_instr && !force) return _instr;
    try { _instr = (await post({ action: 'instruments' })).instruments.map(i => i.Name); } catch { _instr = INSTRUMENTS.filter(i => i !== 'All parts' && i !== 'Full Score'); }
    return _instr;
}

/** Knopf → Dropdown der Instrumente (+ „Neues Instrument…"); Auswahl speichert sofort. */
export async function editInstrument(btn, file, onSaved) {
    const list = await loadInstruments();
    const cur = file.Instrument || '';
    const sel = document.createElement('select');
    sel.className = 'field-select';
    sel.style.cssText = 'max-width:220px;padding:2px 6px;';
    sel.innerHTML = `<option value="">– Instrument –</option>
        ${cur && !list.includes(cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ''}
        ${list.map(n => `<option value="${esc(n)}"${n === cur ? ' selected' : ''}>${esc(n)}</option>`).join('')}
        <option value="__new__">➕ New instrument…</option>
        ${cur ? '<option value="__also__">⧉ Same file also for…</option>' : ''}`;
    btn.replaceWith(sel);
    sel.focus();
    let done = false;
    const finish = async (save) => {
        if (done) return; done = true;
        let v = sel.value;
        if (save && v === '__also__') { alsoFor(sel, btn, file, list, onSaved); return; }
        if (v === '__new__') { v = (window.prompt('Name of the new instrument (e.g. "Trumpet in Bb 3"):') || '').trim(); if (v) _instr = null; }
        if (!save || !v || v === cur) { sel.replaceWith(btn); return; }
        try {
            const d = await post({ action: 'set_instrument', fileId: file.FilesID || file.id, instrument: v });
            patchCache(file.FilesID || file.id, { Instrument: d.instrument || null, FileName: d.fileName, FilePath: d.fileName });
            addToCache(d.linked);
            Object.assign(file, { Instrument: d.instrument || null, FileName: d.fileName, FilePath: d.fileName });
            notify.success('Instrument saved');
            onSaved?.();
        } catch (e) { notify.error(e.message); sel.replaceWith(btn); }
    };
    sel.addEventListener('change', () => finish(true));
    sel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
    sel.addEventListener('blur', () => setTimeout(() => finish(false), 200));
}

/** Zweite Auswahl: dieselbe Datei zusätzlich für ein anderes Instrument (eigene Zeile, z. B. Trumpet II) — 17.11.2026 */
function alsoFor(sel, btn, file, list, onSaved) {
    const cur = file.Instrument || '';
    const s2 = document.createElement('select');
    s2.className = 'field-select';
    s2.style.cssText = sel.style.cssText;
    s2.innerHTML = `<option value="">– also for –</option>${list.filter(n => n !== cur).map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
    sel.replaceWith(s2);
    s2.focus();
    let done = false;
    const end = async (save) => {
        if (done) return; done = true;
        const v = s2.value;
        if (!save || !v) { s2.replaceWith(btn); return; }
        try {
            const d = await post({ action: 'link_instrument', fileId: file.FilesID || file.id, instrument: v });
            addToCache(d.created);
            notify.success(d.created?.length ? `Also listed as ${v}` : 'Already listed');
            onSaved?.();
        } catch (e) { notify.error(e.message); s2.replaceWith(btn); }
    };
    s2.addEventListener('change', () => end(true));
    s2.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); } });
    s2.addEventListener('blur', () => setTimeout(() => end(false), 200));
}

/** Vergleichsschlüssel: „Trumpet I in Bb" = „Trumpet in Bb 1" (römische Ziffern, Reihenfolge, „in" egal). */
function instrKey(s) {
    return String(s || '').toLowerCase().replace(/[.,()-]/g, ' ')
        .replace(/\biv\b/g, '4').replace(/\biii\b/g, '3').replace(/\bii\b/g, '2').replace(/\bi\b/g, '1')
        .split(/\s+/).filter(t => t && t !== 'in' && t !== 'part').sort().join(' ');
}

/** Seitenergebnisse → Stimmen: neue Stimme, sobald ein anderes Instrument dasteht; Seiten ohne Angabe gehören zur vorigen. */
function groupParts(pages) {
    const parts = [];
    for (const p of pages) {
        const cur = parts[parts.length - 1];
        if (cur && (!p.instrument || instrKey(p.instrument) === cur.key)) { cur.to = p.page; continue; }
        parts.push({ instrument: p.instrument || '', key: instrKey(p.instrument), from: p.page, to: p.page });
    }
    return parts.map(({ key, ...rest }) => rest);
}

export async function openSplit(file, onDone, { auto = false } = {}) {
    const fileId = file.FilesID || file.id;
    // 1) Kleines Fenster mittig: Seiten werden gelesen
    const el = document.createElement('div');
    el.className = 'modal op-modal';
    el.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;';
    el.innerHTML = `<div style="background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.25);width:440px;max-width:100%;padding:18px 20px;">
        <div style="font-weight:600;margin-bottom:4px;">✂️ Instrument parts</div>
        <div style="font-size:12px;color:#64748b;margin-bottom:12px;">${esc(file.FileName)}</div>
        <div data-status style="font-size:14px;color:#334155;">Loading the file…</div>
        <div style="text-align:right;margin-top:14px;"><button type="button" class="btn btn-secondary" data-act="close">Cancel</button></div></div>`;
    document.body.appendChild(el);
    modalManager.open(el, { closeOnBackdrop: false, anchorToPrevious: false, onClose: (x) => x.remove() });
    let cancelled = false;
    const close = () => { try { modalManager.close(el); } catch { el.remove(); } };
    el.querySelector('[data-act="close"]').onclick = () => { cancelled = true; close(); };
    const status = (t) => { const s = el.querySelector('[data-status]'); if (s) s.textContent = t; };

    let parts = [], pages = 0;
    try {
        const p = await post({ action: 'prepare', fileId });
        pages = p.pages;
        const res = new Array(pages);
        let next = 1, doneN = 0;
        const failed = []; let lastErr = null;
        const worker = async () => {
            while (!cancelled && next <= pages) {
                const pg = next++;
                let last = null;
                for (let attempt = 0; attempt < 2 && !res[pg - 1]; attempt++) {
                    try { res[pg - 1] = await post({ action: 'detect', fileId, page: pg }); }
                    catch (err) { last = err; await new Promise(r => setTimeout(r, 1500)); }
                }
                if (!res[pg - 1]) { failed.push(pg); lastErr = last; res[pg - 1] = { page: pg, instrument: '', firstPage: false }; }
                doneN++; status(`🤖 Reading the instrument on each page… ${doneN} / ${pages}`);
            }
        };
        status(`🤖 Reading the instrument on each page… 0 / ${pages}`);
        await Promise.all([worker(), worker(), worker()]);
        if (cancelled) return;
        if (failed.length) {   // nicht still als „kein Instrument" werten — sonst landet alles in einer Stimme
            status(`Could not read ${failed.length} of ${pages} pages (${lastErr?.message || 'error'}). Please try again in a moment.`);
            return;
        }
        parts = groupParts(res.filter(Boolean).sort((a, b) => a.page - b.page));
    } catch (err) { status('Could not read the file: ' + err.message); return; }

    // Nach dem Hochladen: nur EIN Instrument → einfach eintragen, kein Aufteilen nötig
    if (auto && parts.length <= 1) {
        const instr = parts[0]?.instrument || '';
        if (instr && !file.Instrument) {
            try {
                const d = await post({ action: 'set_instrument', fileId, instrument: instr });
                patchCache(fileId, { Instrument: d.instrument || null, FileName: d.fileName, FilePath: d.fileName });
                addToCache(d.linked);
                notify.success(`Instrument recognised: ${instr}`);
            } catch (err) { notify.error(err.message); }
        }
        close();
        onDone?.([]);
        return;
    }
    close();

    // 2) Derselbe Editor wie beim Sammelband — nur mit Instrumenten statt Stücktiteln, Noten rechts daneben
    const { openPiecesEditor } = await import('/src/core/archive-completion/pieces-editor.js');
    const list = await loadInstruments();
    const options = ['Full Score', ...list];
    const byKey = new Map(options.map(n => [instrKey(n), n]));
    const toOption = (name) => (name ? (byKey.get(instrKey(name)) || name) : '');   // „Trumpet I in Bb" → „Trumpet in Bb 1"
    const url = `/src/server/download.php?worksId=${encodeURIComponent(file.WorksID)}&file=${encodeURIComponent(file.FileName)}`;
    openPiecesEditor({
        mode: 'draft',
        album: { Title: String(file.FileName || '').replace(/\.pdf$/i, '') },
        source: { url, hasPdf: true },
        categories: [], composers: [], tunes: [], works: [], languages: [],
        ai: false,
        partsMode: { label: 'Instrument', noun: 'part', options, saveLabel: 'Create part files', onNewOption: () => { _instr = null; } },
        pieces: parts.map(p => ({ Title: toOption(p.instrument), PageStart: p.from, PageEnd: p.to })),
        status: `${pages} pages · ${parts.length} part${parts.length === 1 ? '' : 's'} found — “Full Score” becomes a full-score file; double-click a page to leave it out. Then “Create part files”.`,
        onSave: async (pieces, meta = {}) => {
            const list = pieces.map(p => ({ instrument: String(p.title || '').trim(), from: Number(p.page), to: Number(p.page_end || p.page) }))
                .filter(p => p.instrument && p.from >= 1);
            if (!list.length) { notify.warning('Enter at least one instrument'); return false; }
            const d = await post({ action: 'split', fileId, parts: list, deletedPages: meta.deletedPages || [] });
            try {
                const cache = dataService.get('Files') || [];
                cache.forEach(f => { if (String(f.FilesID || f.id) === String(fileId) && !f.Instrument && /^(orchestra|instrumental part)\b/i.test(String(f.FileName || ''))) f.Instrument = 'All parts'; });
                for (const c of d.created) cache.push({ ...c, FilesID: c.id, FilePath: c.FileName });
                dataService.setLocalData('Files', cache);
            } catch { /* Cache egal */ }
            notify.success(`${d.created.length} part file${d.created.length === 1 ? '' : 's'} created`);
            onDone?.(d.created);
        },
    });
}
